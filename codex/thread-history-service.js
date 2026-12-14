const {makeThreadTitle, validateThreadTitle} = require("./thread-title-service");
const {userError} = require("./errors");
const {parseLifecycleMarker, lifecycleVisibleText} = require("./lifecycle-control");
const {activityFromItem, activityTexts} = require("./activity-progress");
const {decodeReplyTurnInput} = require("./reply-context");

const TASK_STATUS_LABELS = Object.freeze({
  queued: "В очереди",
  running: "В работе",
  "human-check": "Проверка пользователем",
  paused: "Пауза",
  "needs-attention": "Требует внимания",
  failed: "Требует внимания",
  completed: "Готово",
  cancelled: "Закрыто",
  stopped: "Закрыто"
});

function taskThreadIds(task) {
  return [...new Set([...(task?.threadIds || []), task?.threadId, task?.activeThreadId].map(value => String(value || "").trim()).filter(Boolean))];
}

function threadWord(count) {
  const value = Math.abs(Number(count) || 0) % 100;
  const tail = value % 10;
  if (value > 10 && value < 20) return "связанных потоков";
  if (tail === 1) return "связанный поток";
  if (tail >= 2 && tail <= 4) return "связанных потока";
  return "связанных потоков";
}

function groupTaskThreads(threads = [], tasks = [], {archived = false, searchTerm = ""} = {}) {
  const taskByThread = new Map();
  for (const task of tasks || []) for (const threadId of taskThreadIds(task)) taskByThread.set(threadId, task);
  const projected = (threads || []).filter(thread => !taskByThread.has(String(thread?.id || "")));
  const query = String(searchTerm || "").trim().toLowerCase();
  return query ? projected.filter(item => `${item.name || ""} ${item.preview || ""} ${item.taskId || ""}`.toLowerCase().includes(query)) : projected;
}

function toMessage(item, turnCreatedAt = null, identity = null) {
  const message=toPresentationMessage(item,turnCreatedAt);
  if(!message||identity===null)return message;
  const binding=require('./native-message-binding');
  return {...message,...binding.make({threadId:identity.threadId,turnId:identity.turnId,itemId:item.id,source:'native-history-parent',provenance:'native-parent',...(!binding.validId(item.id)?{reason:'native-item-not-recorded'}:!binding.validId(identity.threadId)?{reason:'parent-thread-not-recorded'}:!binding.validId(identity.turnId)?{reason:'parent-turn-not-recorded'}:{})})};
}

function toPresentationMessage(item, turnCreatedAt = null) {
  const createdAt = item.createdAt || turnCreatedAt || null;
  if (item.type === "agentMessage") {
    const kind = parseLifecycleMarker(item.text);
    const commentary = item.phase === "commentary";
    return {id: item.id, role: "assistant", text: kind ? lifecycleVisibleText(kind) : (item.text || ""), createdAt, ...(commentary ? {commentary: true, progressMessage: true} : {}), ...(kind ? {structuredControl: true} : {})};
  }
  const activity = activityFromItem(item);
  if (activity) {
    const texts = activityTexts(activity, "completed");
    if (!texts.conciseText && !texts.detailedText) return null;
    return {
      id: `activity-${item.id}`,
      role: "assistant",
      text: texts.detailedText || texts.conciseText,
      conciseText: texts.conciseText,
      detailedText: texts.detailedText,
      createdAt,
      progressMessage: true,
      activityProgress: true,
      activityType: activity.activityType
    };
  }
  if (item.type !== "userMessage") return null;
  const rawText = (item.content || []).filter(input => input.type === "text").map(input => input.text || "").join("\n").trim();
  const reply = decodeReplyTurnInput(rawText);
  const text = reply?.text || rawText;
  return text ? {id: item.id, role: "user", text, createdAt, ...(reply ? {replyTo: reply.replyTo} : {})} : null;
}

class ThreadHistoryService {
  constructor({rpcProvider, registry, projectContextService, taskProvider = null}) { Object.assign(this, {rpcProvider, registry, projectContextService}); this.taskProvider = typeof taskProvider === "function" ? taskProvider : async () => []; }
  rpc() { const rpc = this.rpcProvider(); if (!rpc) throw userError("app_server_stopped", "Codex App Server не запущен.", "Thread history needs an RPC connection."); return rpc; }
  projectPath() { return this.projectContextService.getContext().currentProjectDirectory || null; }
  codexWorkingDirectory() {
    const context = this.projectContextService.getContext();
    return context.codexWorkingDirectory || context.currentProjectDirectory || null;
  }
  async list({archived = false, cursor = null, searchTerm = null, includeAvailable = false} = {}) {
    const projectPath = this.projectPath(); const codexWorkingDirectory = this.codexWorkingDirectory(); const registry = await this.registry.get(projectPath);
    // Canvas normally shows chats already associated with this project. During
    // recovery the saved id itself can be stale, so the caller may explicitly
    // request all Codex Desktop chats in the current project scope.
    const params = {cursor, limit: 30, sortKey: "recency_at", sortDirection: "desc", archived};
    // Include legacy project-root threads while scoping new threads to the
    // managed directory that owns AGENTS.md, .codex and repository skills.
    if (projectPath && codexWorkingDirectory && projectPath !== codexWorkingDirectory) {
      params.cwd = [projectPath, codexWorkingDirectory];
    } else if (codexWorkingDirectory || projectPath) {
      params.cwd = codexWorkingDirectory || projectPath;
    }
    if (searchTerm) params.searchTerm = searchTerm;
    const response = await this.rpc().request("thread/list", params);
    const registeredIds = registry.threadIds.slice(0, params.limit);
    const registered = new Set(registeredIds);
    const threads = includeAvailable ? [...(response.data || [])] : (response.data || []).filter(thread => registered.has(thread.id));
    // The App Server can omit an existing thread when its recorded cwd differs
    // from the active project cwd. The local registry is the ownership record,
    // so recover only its missing IDs. Do this on the first page only: later
    // pages are appended by the caller and must not duplicate recovered chats.
    if (!cursor && !includeAvailable) {
      const listedIds = new Set(threads.map(thread => thread.id));
      const missingIds = registeredIds.filter(threadId => !listedIds.has(threadId));
      const recovered = await Promise.all(missingIds.map(async threadId => {
        try {
          const response = await this.rpc().request("thread/read", {threadId, includeTurns: false});
          return response.thread || null;
        } catch (_) {
          return null;
        }
      }));
      threads.push(...recovered.filter(Boolean));
    }
    const tasks = projectPath ? await this.taskProvider(projectPath).catch(() => []) : [];
    return {threads: groupTaskThreads(threads, tasks, {archived, searchTerm}), nextCursor: response.nextCursor || null};
  }
  async read(threadId) {
    const response = await this.rpc().request("thread/read", {threadId, includeTurns: true});
    const messages = (response.thread.turns || []).flatMap(turn => {
      const startedAt = turn.startedAt || turn.completedAt || null;
      const completedAt = turn.completedAt || turn.startedAt || null;
      const validId=require('./native-message-binding').validId;
      const identity=response.thread.id===threadId&&validId(response.thread.id)?{threadId:response.thread.id,turnId:validId(turn.id)?turn.id:null}:{};
      return (turn.items || []).map(item => toMessage(item, item.type === "userMessage" ? startedAt : completedAt,identity)).filter(Boolean);
    });
    return {thread: response.thread, messages};
  }
  async readDiscussionReadonly(threadId,options){
    return require('./native-discussion-export').readNativeDiscussionReadonly({rpc:this.rpc(),threadId,...options});
  }
  async resume(threadId, options = {}) {
    const params = {threadId};
    const cwd = this.codexWorkingDirectory();
    if (options.cwd || cwd) params.cwd = options.cwd || cwd;
    if (Array.isArray(options.dynamicTools)) params.dynamicTools = options.dynamicTools;
    if (Object.prototype.hasOwnProperty.call(options, "developerInstructions")) {
      params.developerInstructions = String(options.developerInstructions || "");
    }
    if (options.model) params.model = options.model;
    if (options.config && typeof options.config === "object") params.config = options.config;
    if (Array.isArray(options.runtimeWorkspaceRoots) && options.runtimeWorkspaceRoots.length) params.runtimeWorkspaceRoots = [...options.runtimeWorkspaceRoots];
    if (options.permissionProfileId) params.permissions = options.permissionProfileId;
    return this.rpc().request("thread/resume", params);
  }
  async setName(threadId, title) { const name = validateThreadTitle(title); await this.rpc().request("thread/name/set", {threadId, name}); return name; }
  async setInitialName(threadId, text) { const name = makeThreadTitle(text); await this.rpc().request("thread/name/set", {threadId, name}); return name; }
  async archive(threadId) { return this.rpc().request("thread/archive", {threadId}); }
  async unarchive(threadId) { return this.rpc().request("thread/unarchive", {threadId}); }
  async delete(threadId) { return this.rpc().request("thread/delete", {threadId}); }
}
module.exports = {ThreadHistoryService, groupTaskThreads, taskThreadIds, toMessage};
