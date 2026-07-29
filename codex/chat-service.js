const {EventEmitter} = require("events");
const fs = require("fs/promises");
const path = require("path");
const {createChatState, isChatBusy} = require("./chat-state");
const {toCodexError, userError} = require("./errors");
const {CodexThreadService} = require("./thread-service");
const {MessageStreamService} = require("./message-stream-service");
const {buildTurnRequest} = require("./turn-request-builder");

function id(role) { return `${role}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`; }
function draft() { return {threadId: null, title: "Новый чат", messages: [], status: "idle", activeTurnId: null, hasUnreadUpdates: false, stream: null, projectPath: null}; }

class CodexChatService extends EventEmitter {
  constructor({connectionService, projectContextService, config, settingsService, modelCatalogService, permissionPolicyService, attachmentService, canvasContextService, approvalService, registry, historyService, eventRouter}) {
    super(); Object.assign(this, {connectionService, projectContextService, config, settingsService, modelCatalogService, permissionPolicyService, attachmentService, canvasContextService, approvalService, registry, historyService, eventRouter});
    this.runtimes = new Map(); this.activeThreadId = null; this.draft = draft(); this.history = {threads: [], nextCursor: null, archived: false, searchTerm: ""}; this.view = "conversation"; this.sessionAccessMode = null; this.projectRestorePromise = Promise.resolve();
    this.state = createChatState("disconnected", projectContextService.getContext());
    projectContextService.on("changed", () => { this.projectRestorePromise = this.restoreProject().catch(() => this.createNewChatDraft()); });
    connectionService.on("rpc-ready", rpc => rpc.on("notification", notification => this.eventRouter.route(notification)));
    connectionService.on("status", status => { if (status.phase === "error") this.runtimes.forEach(runtime => { if (runtime.stream?.active) this.failRuntime(runtime, userError("app_server_stopped", "Codex App Server остановлен.", status.error?.technicalMessage || "Connection failed.")); }); });
    eventRouter.on("event", (runtime, notification) => runtime.stream?.handleNotification(notification));
    approvalService.on("changed", () => this.publish());
  }
  getAccessMode() { return this.sessionAccessMode || this.settingsService.getSettings().accessMode; }
  getDirectSettingsSnapshot() { return {settings: this.settingsService.getSettings(), sessionAccessMode: this.sessionAccessMode}; }
  async restoreDirectSettingsSnapshot(snapshot) {
    if (!snapshot?.settings) return this.publish();
    await this.settingsService.update(snapshot.settings);
    this.sessionAccessMode = snapshot.sessionAccessMode || null;
    return this.publish();
  }
  async waitForProjectContext() { await this.projectRestorePromise; }
  active() { return this.activeThreadId ? this.runtimes.get(this.activeThreadId) || this.draft : this.draft; }
  isActiveBusy() { return this.active().status === "running"; }
  phaseFor(runtime) { return runtime.status === "running" ? "generating" : runtime.status === "error" ? "error" : "ready"; }
  getState() {
    const active = this.active(); const phase = this.phaseFor(active);
    return {...this.state, phase, view: this.view, activeThreadId: this.activeThreadId, currentThreadTitle: active.title, messages: active.messages.map(message => ({...message, attachments: message.attachments?.map(item => ({...item}))})), error: active.error ? {...active.error} : null,
      hasActiveTurn: Boolean(active.stream?.active), modelCatalog: this.modelCatalogService.getState(), accessMode: this.getAccessMode(), attachments: this.attachmentService.list(), approvals: this.approvalService.list(), history: {...this.history, threads: this.history.threads.map(thread => ({...thread})), runningThreadIds: [...this.runtimes.values()].filter(item => item.status === "running").map(item => item.threadId)}};
  }
  publish() { this.state = createChatState(this.phaseFor(this.active()), {...this.state, currentProjectDirectory: this.projectContextService.getContext().currentProjectDirectory, updatedAt: new Date().toISOString()}); const snapshot = this.getState(); this.emit("state", snapshot); return snapshot; }
  addMessage(runtime, role, text, details = {}) { const message = {id: id(role), role, text, createdAt: new Date().toISOString(), ...details}; runtime.messages.push(message); return message; }
  replaceMessage(runtime, messageId, patch) { runtime.messages = runtime.messages.map(message => message.id === messageId ? {...message, ...patch} : message); }
  runtimeFromThread(thread, messages = []) { return {threadId: thread.id, title: thread.name || thread.preview || "Новый чат", messages, status: "idle", activeTurnId: null, hasUnreadUpdates: false, stream: null, projectPath: this.projectContextService.getContext().currentProjectDirectory || null, error: null}; }
  async ensureConnected() { await this.connectionService.ensureAuthenticated(); await this.settingsService.load(); if (this.modelCatalogService.status === "idle") await this.modelCatalogService.refresh(); }
  async loadModels() { await this.settingsService.load(); const load = this.modelCatalogService.refresh(); this.publish(); await load; return this.publish(); }
  async updateSettings(patch) {
    if (this.isActiveBusy()) return this.reportError(userError("settings_busy", "Нельзя менять настройки во время ответа Codex.", "Settings changed during active turn."));
    await this.settingsService.load();
    if (patch.accessMode === "fullAccess") { if (!patch.confirmFullAccess) return this.reportError(userError("full_access_confirmation", "Полный доступ требует отдельного подтверждения.", "Full access confirmation missing.")); this.sessionAccessMode = "fullAccess"; }
    else { this.sessionAccessMode = null; await this.settingsService.update(patch); }
    const catalog = this.modelCatalogService.getState(); const model = catalog.models.find(item => item.id === (patch.modelId || catalog.selectedModelId));
    if (patch.modelId !== undefined || patch.reasoningEffort !== undefined) await this.settingsService.update({modelId: model?.id || null, reasoningEffort: this.modelCatalogService.resolveEffort(model, patch.reasoningEffort === undefined ? catalog.selectedReasoningEffort : patch.reasoningEffort)});
    if (patch.accessMode !== undefined) await this.createNewChatDraft("Режим доступа изменён. Следующее сообщение начнёт отдельный разговор.");
    return this.publish();
  }
  async createNewChatDraft(note = null) { if (this.isActiveBusy()) return this.reportError(userError("chat_busy", "Дождитесь завершения ответа или остановите его.", "Cannot switch active draft while a turn is running.")); this.activeThreadId = null; this.draft = draft(); this.draft.projectPath = this.projectContextService.getContext().currentProjectDirectory || null; this.attachmentService.clear(); await this.registry.setActive(this.draft.projectPath, null); if (note) this.addMessage(this.draft, "system", note); this.view = "conversation"; return this.publish(); }
  async loadHistory({archived = this.history.archived, cursor = null, searchTerm = this.history.searchTerm} = {}) { try { await this.ensureConnected(); const page = await this.historyService.list({archived, cursor, searchTerm}); this.history = {threads: cursor ? [...this.history.threads, ...page.threads] : page.threads, nextCursor: page.nextCursor, archived, searchTerm: searchTerm || ""}; return this.publish(); } catch (error) { return this.reportError(error); } }
  async openThread(threadId) { try { if (this.activeThreadId === threadId) { this.view = "conversation"; return this.publish(); } await this.ensureConnected(); let runtime = this.runtimes.get(threadId); if (!runtime) { const read = await this.historyService.read(threadId); runtime = this.runtimeFromThread(read.thread, read.messages); this.runtimes.set(threadId, runtime); this.eventRouter.register(runtime); } await this.historyService.resume(threadId); this.activeThreadId = threadId; runtime.hasUnreadUpdates = false; await this.registry.setActive(runtime.projectPath, threadId); this.view = "conversation"; return this.publish(); } catch (error) { return this.reportError(error); } }
  async restoreProject() { const projectPath = this.projectContextService.getContext().currentProjectDirectory || null; const record = await this.registry.get(projectPath); if (!record.activeThreadId) return this.createNewChatDraft(); try { return await this.openThread(record.activeThreadId); } catch (_) { this.activeThreadId = null; this.draft = draft(); this.draft.projectPath = projectPath; this.addMessage(this.draft, "system", "Предыдущий чат больше недоступен. Начните новый разговор или откройте историю."); return this.publish(); } }
  async ensureRuntimeForFirstMessage(policy, modelId) { if (this.activeThreadId) return this.active(); const result = await new CodexThreadService({rpc: this.connectionService.getRpc(), config: this.config}).start(policy, modelId); const runtime = this.runtimeFromThread(result.thread); runtime.projectPath = this.projectContextService.getContext().currentProjectDirectory || null; this.runtimes.set(runtime.threadId, runtime); this.eventRouter.register(runtime); this.activeThreadId = runtime.threadId; await this.registry.add(runtime.projectPath, runtime.threadId); return runtime; }
  async prepareCanvasContext(snapshot) {
    if (!snapshot || !this.canvasContextService) return {package: null, prompt: "", warnings: []};
    const built = this.canvasContextService.build(snapshot), ready = [];
    for (const material of built.materialCandidates) {
      const sourcePath = await this.resolveCanvasMaterialPath(material);
      if (!sourcePath) { built.warnings.push(`Материал «${material.name}» не найден или находится вне папки проекта и не был добавлен.`); continue; }
      try {
        const staged = await this.attachmentService.stageFile(sourcePath, {origin: "capsule", ownerCapsuleId: material.ownerCapsuleId, ownerCapsuleTitle: material.ownerCapsuleTitle, relativePath: material.relativePath});
        ready.push({...material, id: staged.id});
      } catch (error) { built.warnings.push(`Материал «${material.name}» не был добавлен: ${toCodexError(error).userMessage}`); }
    }
    built.package.materials = ready.map(({sourcePath, ...material}) => material);
    return {package: built.package, prompt: this.canvasContextService.prompt(built.package), warnings: built.warnings};
  }
  async resolveCanvasMaterialPath(material) {
    const projectRoot = this.projectContextService.getContext().currentProjectDirectory;
    const relativePath = String(material.relativePath || "").replace(/\\/g, "/");
    let candidate = material.sourcePath || "";
    if (projectRoot && /^(?:documents|capsules\/documents)\//i.test(relativePath) && !relativePath.split("/").includes("..")) candidate = path.resolve(projectRoot, ...relativePath.split("/"));
    if (!candidate) return null;
    try {
      const info = await fs.lstat(candidate);
      if (!info.isFile() || info.isSymbolicLink()) return null;
      if (projectRoot && candidate !== material.sourcePath) {
        const root = path.resolve(projectRoot).toLowerCase(), resolved = path.resolve(candidate).toLowerCase();
        if (!resolved.startsWith(root + path.sep.toLowerCase())) return null;
      }
      return candidate;
    } catch (_) { return null; }
  }
  async sendMessage(value) {
    const payload = typeof value === "object" && value ? value : {text: value};
    const text = String(payload.text || "").trim(); if (!text && !this.attachmentService.list().length && !(payload.canvasContext?.selectedCapsuleIds || []).length) return this.reportError(userError("empty_message", "Введите сообщение, выберите капсулу или добавьте вложение.", "Chat message is empty."));
    const activeBefore = this.active(); if (activeBefore.status === "running") return this.publish();
    try { await this.ensureConnected(); const context = await this.prepareCanvasContext(payload.canvasContext); const policy = this.permissionPolicyService.build(this.getAccessMode()); const catalog = this.modelCatalogService.getState(); const model = catalog.models.find(item => item.id === catalog.selectedModelId) || null; const runtime = await this.ensureRuntimeForFirstMessage(policy, model?.id); const prepared = await this.attachmentService.prepareForTurn({threadId: runtime.threadId}); const request = buildTurnRequest({threadId: runtime.threadId, text, model, effort: catalog.selectedReasoningEffort, policy, attachments: prepared, canvasContextText: context.prompt});
      const attachments = this.attachmentService.list(); this.addMessage(runtime, "user", text || "Контекст Canvas", {attachments, canvasContext: context.package, warnings: context.warnings}); this.attachmentService.clear();
      if (runtime.title === "Новый чат") { runtime.title = require("./thread-title-service").makeThreadTitle(text); this.historyService.setInitialName(runtime.threadId, text).catch(() => {}); }
      const requestedTimeout = Number(payload.turnTimeoutMs);
      const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
        ? Math.min(requestedTimeout, this.config.taskTurnTimeoutMs || requestedTimeout)
        : (this.config.turnTimeoutMs || this.config.rpcTimeoutMs);
      const assistant = this.addMessage(runtime, "assistant", "", {streaming: true}); const stream = new MessageStreamService({rpc: this.connectionService.getRpc(), timeoutMs}); runtime.stream = stream; runtime.status = "running"; stream.on("delta", ({text: delta}) => { this.replaceMessage(runtime, assistant.id, {text: delta}); if (runtime.threadId !== this.activeThreadId) runtime.hasUnreadUpdates = true; this.publish(); });
      this.publish(); const started = await stream.start(request); runtime.activeTurnId = started.turnId; this.eventRouter.bindTurn(runtime.threadId, started.turnId); const response = await started.completion; this.replaceMessage(runtime, assistant.id, {text: response || "(Codex не вернул текстовый ответ.)", streaming: false}); runtime.status = "idle"; runtime.activeTurnId = null; runtime.stream = null; if (runtime.threadId !== this.activeThreadId) runtime.hasUnreadUpdates = true; return {...this.publish(),lastTurn:{threadId:runtime.threadId,turnId:started.turnId,modelId:model?.id||null,reasoningEffort:catalog.selectedReasoningEffort||null,usage:stream.lastUsage||null}};
    } catch (error) { return this.failRuntime(this.active(), error); }
  }
  taskAttachmentsForTurn(attachments = []) {
    return attachments.map(item => {
      const stagedPath = item?.snapshotPath || item?.sourcePath;
      const name = String(item?.name || path.basename(stagedPath || "attachment"));
      const extension = path.extname(name).toLowerCase();
      return {
        name,
        extension,
        kind: [".png", ".jpg", ".jpeg", ".webp"].includes(extension) ? "image" : "document",
        size: Number(item?.size || 0),
        stagedPath,
        extractedPath: null,
        origin: "task-snapshot"
      };
    }).filter(item => item.stagedPath && path.isAbsolute(item.stagedPath));
  }
  async sendTaskMessage(value, options = {}) {
    const payload = typeof value === "object" && value ? value : {text: value};
    const text = String(payload.text || "").trim();
    if (!text) throw userError("empty_task", "У задачи нет текста для Codex.", "Task message is empty.");
    let runtime = null;
    try {
      await this.ensureConnected();
      const policy = this.permissionPolicyService.build(options.accessMode || "readOnly", {cwd: options.workingDirectory || null});
      const catalog = this.modelCatalogService.getState();
      const model = this.modelCatalogService.resolveModel(options.modelId || catalog.selectedModelId);
      const effort = this.modelCatalogService.resolveEffort(model, options.reasoningEffort || catalog.selectedReasoningEffort);
      const startedThread = await new CodexThreadService({rpc: this.connectionService.getRpc(), config: this.config}).start(policy, model?.id);
      runtime = this.runtimeFromThread(startedThread.thread);
      runtime.projectPath = this.projectContextService.getContext().currentProjectDirectory || null;
      this.runtimes.set(runtime.threadId, runtime);
      this.eventRouter.register(runtime);
      const attachments = this.taskAttachmentsForTurn(options.attachments);
      const request = buildTurnRequest({threadId: runtime.threadId, text, model, effort, policy, attachments});
      this.addMessage(runtime, "user", "Служебная задача Центра управления", {attachments});
      const assistant = this.addMessage(runtime, "assistant", "", {streaming: true});
      const timeout = Number(options.turnTimeoutMs);
      const stream = new MessageStreamService({rpc: this.connectionService.getRpc(), timeoutMs: Number.isFinite(timeout) && timeout > 0 ? Math.min(timeout, this.config.taskTurnTimeoutMs || timeout) : (this.config.taskTurnTimeoutMs || this.config.turnTimeoutMs)});
      runtime.stream = stream;
      runtime.status = "running";
      stream.on("delta", ({text: delta}) => this.replaceMessage(runtime, assistant.id, {text: delta}));
      const started = await stream.start(request);
      runtime.activeTurnId = started.turnId;
      this.eventRouter.bindTurn(runtime.threadId, started.turnId);
      const abort = () => stream.interrupt().catch(() => {});
      if (options.signal?.aborted) abort();
      else options.signal?.addEventListener("abort", abort, {once: true});
      const response = await started.completion;
      options.signal?.removeEventListener("abort", abort);
      this.replaceMessage(runtime, assistant.id, {text: response || "(Codex не вернул текстовый ответ.)", streaming: false});
      runtime.status = "idle";
      runtime.activeTurnId = null;
      runtime.stream = null;
      return {threadId: runtime.threadId, messages: runtime.messages.map(message => ({...message})), phase: "ready", modelId: model?.id || null, reasoningEffort: effort || null, usage: stream.lastUsage || null};
    } catch (error) {
      if (runtime?.stream) runtime.stream.cancel(error);
      throw error;
    } finally {
      if (runtime?.threadId) {
        this.eventRouter.remove(runtime.threadId);
        this.runtimes.delete(runtime.threadId);
      }
    }
  }
  async stopActiveTurn() { const runtime = this.active(); if (!runtime.stream?.active) return this.publish(); try { await runtime.stream.interrupt(); } catch (error) { return this.failRuntime(runtime, error); } runtime.status = "idle"; runtime.activeTurnId = null; runtime.stream = null; const message = runtime.messages.find(item => item.streaming); if (message) this.replaceMessage(runtime, message.id, {streaming: false, stopped: true}); return this.publish(); }
  async addAttachments(paths) { try { await this.attachmentService.stageFiles(paths); return this.publish(); } catch (error) { return this.reportError(error); } }
  async addClipboardImage(dataUrl) { try { await this.attachmentService.stageClipboardImage(dataUrl); return this.publish(); } catch (error) { return this.reportError(error); } }
  async removeAttachment(id) { this.attachmentService.remove(id); return this.publish(); }
  async clearAttachments() { this.attachmentService.clear(); return this.publish(); }
  takeAttachmentsForManagedTask() {
    const attachments = this.attachmentService.takeForTask();
    this.publish();
    return attachments;
  }
  async renameActive(title) { const runtime = this.active(); if (!runtime.threadId) return this.reportError(userError("draft_chat", "Сначала отправьте первое сообщение в новом чате.", "Draft has no thread id.")); try { runtime.title = await this.historyService.setName(runtime.threadId, title); return this.publish(); } catch (error) { return this.reportError(error); } }
  async archiveActive() { const runtime = this.active(); if (!runtime.threadId) return this.createNewChatDraft(); try { await this.historyService.archive(runtime.threadId); await this.registry.clearActive(runtime.projectPath, runtime.threadId); this.runtimes.delete(runtime.threadId); this.eventRouter.remove(runtime.threadId); return this.createNewChatDraft("Чат архивирован."); } catch (error) { return this.reportError(error); } }
  async unarchiveThread(id) { try { await this.historyService.unarchive(id); return this.loadHistory({archived: true}); } catch (error) { return this.reportError(error); } }
  async deleteActive() { const runtime = this.active(); if (!runtime.threadId) return this.createNewChatDraft(); if (runtime.status === "running") return this.reportError(userError("chat_busy", "Сначала остановите активный ответ.", "Cannot delete a running thread.")); try { await this.historyService.delete(runtime.threadId); await this.registry.remove(runtime.projectPath, runtime.threadId); this.runtimes.delete(runtime.threadId); this.eventRouter.remove(runtime.threadId); return this.createNewChatDraft("Чат удалён."); } catch (error) { return this.reportError(error); } }
  async decideApproval(id, decision) { try { await this.approvalService.decide(id, decision); return this.publish(); } catch (error) { return this.reportError(error); } }
  reportError(error) { return this.failRuntime(this.active(), error); }
  failRuntime(runtime, error) { const normalized = toCodexError(error); if (runtime?.stream) runtime.stream.cancel(normalized); if (runtime) { runtime.status = "error"; runtime.error = {code: normalized.code, userMessage: normalized.userMessage, technicalMessage: normalized.technicalMessage, recoverable: normalized.recoverable}; runtime.stream = null; runtime.activeTurnId = null; const streaming = runtime.messages?.find(item => item.streaming); if (streaming) this.replaceMessage(runtime, streaming.id, {streaming: false, stopped: true}); } return this.publish(); }
  async renameThread(threadId, title) {
    if (!threadId) return this.reportError(userError("thread_not_found", "Чат не найден.", "Thread id is missing."));
    try {
      const name = await this.historyService.setName(threadId, title);
      const runtime = this.runtimes.get(threadId);
      if (runtime) runtime.title = name;
      this.history.threads = this.history.threads.map(thread => thread.id === threadId ? {...thread, name} : thread);
      return this.publish();
    } catch (error) { return this.reportError(error); }
  }
  async archiveThread(threadId) {
    if (!threadId) return this.reportError(userError("thread_not_found", "Чат не найден.", "Thread id is missing."));
    if (threadId === this.activeThreadId) {
      const next = await this.archiveActive();
      if (next?.phase === "error") return next;
      this.history.threads = this.history.threads.filter(thread => thread.id !== threadId);
      return this.publish();
    }
    try {
      await this.historyService.archive(threadId);
      this.runtimes.delete(threadId);
      this.eventRouter.remove(threadId);
      this.history.threads = this.history.threads.filter(thread => thread.id !== threadId);
      return this.publish();
    } catch (error) { return this.reportError(error); }
  }
  async deleteThread(threadId) {
    if (!threadId) return this.reportError(userError("thread_not_found", "Чат не найден.", "Thread id is missing."));
    if (threadId === this.activeThreadId) {
      const next = await this.deleteActive();
      if (next?.phase === "error") return next;
      this.history.threads = this.history.threads.filter(thread => thread.id !== threadId);
      return this.publish();
    }
    const runtime = this.runtimes.get(threadId);
    if (runtime?.status === "running") return this.reportError(userError("chat_busy", "Сначала остановите ответ Codex.", "Cannot delete a running thread."));
    try {
      await this.historyService.delete(threadId);
      await this.registry.remove(this.projectContextService.getContext().currentProjectDirectory || null, threadId);
      this.runtimes.delete(threadId);
      this.eventRouter.remove(threadId);
      this.history.threads = this.history.threads.filter(thread => thread.id !== threadId);
      return this.publish();
    } catch (error) { return this.reportError(error); }
  }
  async dispose() { await this.attachmentService.cleanup(); }
}
module.exports = {CodexChatService};
