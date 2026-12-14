"use strict";

const {EventEmitter} = require("events");
const fs = require("fs/promises");
const crypto = require("crypto");
const {
  selectLimitWindow,
  selectShortestLimitWindow,
  selectWeeklyLimitWindow,
  compareLimitWindows,
  mergeRateLimitUpdate
} = require("./rate-limit-math");
const {writeJsonAtomic} = require("./usage-statistics-store");
const {notifyObservers} = require("../multi-project/notify-observers");

const AUTOMATIC_READ_COOLDOWN_MS = 2 * 60_000;
const SAFETY_READ_INTERVAL_MS = 20 * 60_000;
const FOCUS_STALE_MS = 5 * 60_000;
const TURN_EVENT_WAIT_MS = 15_000;
const ERROR_BACKOFF_MS = Object.freeze([10, 20, 40, 60].map(minutes => minutes * 60_000));

function jsonCopy(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value, (_key, item) => typeof item === "bigint" ? Number(item) : item));
}

function numberOrNull(value) {
  if(!['number','string'].includes(typeof value)||typeof value==='string'&&!value.trim())return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

function tokenBreakdown(value) {
  if (!value || typeof value !== "object") return null;
  const inputTokens = numberOrNull(value.inputTokens ?? value.input_tokens ?? value.promptTokens ?? value.prompt_tokens);
  const outputTokens = numberOrNull(value.outputTokens ?? value.output_tokens ?? value.completionTokens ?? value.completion_tokens);
  const totalTokens = numberOrNull(value.totalTokens ?? value.total_tokens) ??
    (inputTokens !== null && outputTokens !== null ? numberOrNull(inputTokens + outputTokens) : null);
  if (inputTokens === null && outputTokens === null && totalTokens === null) return null;
  return {
    inputTokens,
    cachedInputTokens: numberOrNull(value.cachedInputTokens ?? value.cached_input_tokens),
    cacheWriteInputTokens: numberOrNull(value.cacheWriteInputTokens ?? value.cache_write_input_tokens),
    outputTokens,
    reasoningOutputTokens: numberOrNull(value.reasoningOutputTokens ?? value.reasoning_output_tokens),
    totalTokens
  };
}

function normalizeThreadUsage(value) {
  const wrapped = value?.tokenUsage || value?.usage || value;
  if (!wrapped || typeof wrapped !== "object") return null;
  const last = tokenBreakdown(wrapped.last || wrapped.lastTokenUsage || wrapped);
  const total = tokenBreakdown(wrapped.total || wrapped.totalTokenUsage) || (wrapped.last || wrapped.lastTokenUsage ? null : last);
  const modelContextWindow = numberOrNull(wrapped.modelContextWindow ?? value?.modelContextWindow);
  if (!last && !total && !modelContextWindow) return null;
  // Existing displays may still show flat legacy usage. Native task aggregates
  // must distinguish an explicit per-turn counter from a possibly cumulative one.
  const counterBasis=last&&(wrapped.last||wrapped.lastTokenUsage||wrapped.counterBasis==='explicit-last')?'explicit-last':wrapped.counterBasis==='thread-last-unbound'?'thread-last-unbound':wrapped.counterBasis==='total-only'?'total-only':last?'legacy-flat':'total-only';
  return {last, total, modelContextWindow,counterBasis};
}

function compactText(value, limit = 120) {
  const text = String(value || "").replace(/```[\s\S]*?```/gu, " ").replace(/\s+/gu, " ").trim();
  return text.length <= limit ? text : `${text.slice(0, Math.max(1, limit - 1)).trimEnd()}…`;
}

function taskTitle(value) {
  return compactText(String(value || "").split(/\r?\n/u).find(line => line.trim()) || "Запрос Codex", 86);
}

function taskContext(canvasContext, attachments = []) {
  const capsules = Array.isArray(canvasContext?.capsules) ? canvasContext.capsules : [];
  const groups = Array.isArray(canvasContext?.groups) ? canvasContext.groups : [];
  return {
    capsules: capsules.slice(0, 24).map(item => ({id: String(item?.id || ""), title: compactText(item?.title || "Капсула", 54)})).filter(item => item.id),
    groups: groups.slice(0, 16).map(item => ({id: String(item?.id || ""), title: compactText(item?.title || "Группа", 54)})).filter(item => item.id),
    files: (attachments || []).slice(0, 24).map(item => compactText(item?.name || item?.title || item?.relativePath || "Файл", 72)).filter(Boolean)
  };
}

function activityCategories(activities = []) {
  const labels = new Map([
    ["read", "чтение"], ["search", "поиск"], ["git", "проверка"],
    ["test", "проверка"], ["verification", "проверка"], ["build", "сборка"],
    ["command", "команды"]
  ]);
  const result = [];
  for (const activity of activities || []) {
    let label = null;
    if (activity?.activityType === "file-change") label = "изменение файлов";
    else if (activity?.activityType === "web-search") label = "поиск";
    else if (activity?.activityType === "command") label = labels.get(activity.commandKind) || "команды";
    else if (activity?.activityType === "tool") label = "инструменты";
    if (label && !result.includes(label)) result.push(label);
  }
  return result.slice(0, 5);
}

function unavailableError(error) {
  const text = `${error?.code || ""} ${error?.message || ""} ${error?.technicalMessage || ""}`.toLowerCase();
  return /method not found|unsupported|not available|api key|authentication|unauthori[sz]ed|-32601/u.test(text);
}

class UsageStatisticsService extends EventEmitter {
  constructor({
    connectionService,
    store,
    accountFilePath,
    isAppActive = () => true,
    accountGeneration = () => 0,
    now = () => Date.now(),
    automaticReadCooldownMs = AUTOMATIC_READ_COOLDOWN_MS,
    safetyReadIntervalMs = SAFETY_READ_INTERVAL_MS,
    focusStaleMs = FOCUS_STALE_MS,
    turnEventWaitMs = TURN_EVENT_WAIT_MS,
    setTimer = setTimeout,
    clearTimer = clearTimeout
  }) {
    super();
    this.connectionService = connectionService;
    this.store = store;
    this.accountFilePath = accountFilePath;
    this.isAppActive = isAppActive;
    this.accountGeneration = accountGeneration;
    this.accessEvidenceSequence = 0;
    this.now = now;
    this.automaticReadCooldownMs = automaticReadCooldownMs;
    this.safetyReadIntervalMs = safetyReadIntervalMs;
    this.focusStaleMs = focusStaleMs;
    this.turnEventWaitMs = turnEventWaitMs;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.rpc = null;
    this.rpcNotificationHandler = notification => this.handleNotification(notification);
    this.account = {status: "loading", response: null, selected: null, updatedAt: null, source: null, error: null};
    this.reset = {status: "idle", message: null, outcome: null};
    this.pendingReset = null;
    this.pending = new Map();
    this.turns = new Map();
    this.activeHandles = new Set();
    this.eventVersion = 0;
    this.lastAutomaticReadAt = 0;
    this.readPromise = null;
    this.accountWriteQueue = Promise.resolve();
    this.safetyTimer = null;
    this.errorBackoffIndex = 0;
    this.recoveredProjects = new Set();
    connectionService.on("rpc-ready", rpc => this.attachRpc(rpc));
    connectionService.on("status", status => this.handleConnectionStatus(status));
  }

  async initialize(projectRoot = null) {
    try {
      const saved = JSON.parse(await fs.readFile(this.accountFilePath, "utf8"));
      if (saved?.response) {
        this.account = {
          status: "ready",
          response: saved.response,
          selected: selectLimitWindow(saved.response),
          updatedAt: saved.updatedAt || null,
          source: "cache",
          error: null
        };
      }
    } catch (_) {}
    await this.ensureProject(projectRoot);
    if (this.connectionService.rpc) this.attachRpc(this.connectionService.rpc);
    this.scheduleSafetyRead();
    return this.getState(projectRoot, null);
  }

  async ensureProject(projectRoot) {
    const loaded = this.store.buckets.has(this.store.key(projectRoot));
    await this.store.load(projectRoot);
    await this.recoverProject(projectRoot);
    if (!loaded) this.emit("changed");
  }

  async recoverProject(projectRoot) {
    const projectKey = this.store.key(projectRoot);
    if (this.recoveredProjects.has(projectKey)) return;
    this.recoveredProjects.add(projectKey);
    const threads = this.store.cachedThreads(projectRoot);
    for (const [threadId, entry] of Object.entries(threads)) {
      for (const task of entry?.tasks || []) {
        if (!task?.completedAt || task?.spend?.kind !== "updating" || !task?._internal?.limitBaseline || !task.turnId) continue;
        const handle = {
          id: `recovered:${task.turnId}`,
          projectRoot,
          threadId,
          turnId: task.turnId,
          title: task.title,
          context: task.context,
          modelId: task.modelId,
          reasoningEffort: task.reasoningEffort,
          ...this.nativeTaskBinding(task.taskId,task.runId),
          ...(task.usageObservedAt?{usageObservedAt:task.usageObservedAt}:{}),
          startedAt: task.startedAt,
          completedAt: task.completedAt,
          baseline: task._internal.limitBaseline,
          baselineVersion: this.eventVersion,
          overlap: Boolean(task._internal.overlap),
          spendResolved: false,
          usage: task.usage || null,
          timer: null
        };
        this.pending.set(handle.id, handle);
        this.turns.set(handle.turnId, handle.id);
        // Millisecond timestamps can be equal even when the cached sample was
        // captured immediately before completion. Equality is not proof of a
        // post-turn observation, so require a strictly newer sample.
        const freshAfterTurn = this.account.selected && this.account.updatedAt && Date.parse(this.account.updatedAt) > Date.parse(handle.completedAt);
        if (freshAfterTurn) await this.resolveSpend(handle);
      }
    }
    if ([...this.pending.values()].some(handle => handle.projectRoot === projectRoot && handle.completedAt && !handle.spendResolved)) {
      this.readRateLimits({reason:"after-turn"}).catch(() => {});
    }
  }

  attachRpc(rpc) {
    if (!rpc || this.rpc === rpc) return;
    if (this.rpc) this.rpc.off("notification", this.rpcNotificationHandler);
    this.rpc = rpc;
    rpc.on("notification", this.rpcNotificationHandler);
    this.readRateLimits({reason: "startup", force: true}).catch(() => {});
  }

  handleConnectionStatus(status = {}) {
    if (status.phase === "authenticated") {
      this.readRateLimits({reason: "authenticated", force: true}).catch(() => {});
      return;
    }
    if (status.phase === "authentication_required") {
      this.account = {...this.account, status: "unavailable", error: "Лимиты доступны после входа через ChatGPT."};
      this.emit("changed");
      return;
    }
    if (status.phase === "error" || status.phase === "stopped") {
      this.account = {...this.account, status: "offline", error: "Codex App Server недоступен."};
      this.emit("changed");
    }
  }

  handleNotification({method, params = {}} = {}) {
    if (method === "account/rateLimits/updated") {
      notifyObservers(this,"provider-evidence",{kind:"update",response:jsonCopy(params),rpc:this.rpc,accountGeneration:Number(this.accountGeneration()),sequence:++this.accessEvidenceSequence});
      const merged = mergeRateLimitUpdate(this.account.response || {}, params);
      this.applyRateLimits(merged, "event").catch(() => {});
      return;
    }
    if (method === "thread/tokenUsage/updated") {
      this.applyTokenUsage(params.threadId, params.turnId, params.tokenUsage).catch(() => {});
    }
  }

  async persistAccount() {
    const value = {schemaVersion: 1, updatedAt: this.account.updatedAt, response: jsonCopy(this.account.response)};
    this.accountWriteQueue = this.accountWriteQueue.catch(() => {}).then(() => writeJsonAtomic(this.accountFilePath, value));
    await this.accountWriteQueue;
  }

  async applyRateLimits(response, source) {
    this.eventVersion += 1;
    this.account = {
      status: selectLimitWindow(response) ? "ready" : "unavailable",
      response: jsonCopy(response),
      selected: selectLimitWindow(response),
      updatedAt: new Date(this.now()).toISOString(),
      source,
      error: null
    };
    this.errorBackoffIndex = 0;
    // Account-cache I/O must not delay resolving a completed turn. On Windows
    // an antivirus/indexer can briefly hold the JSON target, so run the two
    // independent atomic writes concurrently and expose the in-memory result
    // as soon as resolveSpend starts.
    const accountPersistence = this.persistAccount().catch(() => {});
    const updates = [];
    for (const handle of this.pending.values()) {
      if (handle.completedAt && handle.baselineVersion < this.eventVersion && !handle.spendResolved) {
        updates.push(this.resolveSpend(handle));
      }
    }
    await Promise.allSettled([accountPersistence, ...updates]);
    this.emit("changed");
    this.scheduleSafetyRead();
  }

  scheduleSafetyRead(delay = this.safetyReadIntervalMs) {
    if (this.safetyTimer) this.clearTimer(this.safetyTimer);
    this.safetyTimer = this.setTimer(() => {
      this.safetyTimer = null;
      if (!this.isAppActive()) return this.scheduleSafetyRead();
      this.readRateLimits({reason: "safety"}).catch(() => {});
    }, Math.max(1, delay));
    this.safetyTimer?.unref?.();
  }

  async onAppFocus() {
    const age = this.account.updatedAt ? this.now() - Date.parse(this.account.updatedAt) : Number.MAX_SAFE_INTEGER;
    if (age > this.focusStaleMs) await this.readRateLimits({reason: "focus"});
  }

  async readRateLimits({reason = "automatic", force = false} = {}) {
    if (!this.rpc) return null;
    const automatic = !["startup", "authenticated", "reset"].includes(reason);
    if (!force && automatic && this.now() - this.lastAutomaticReadAt < this.automaticReadCooldownMs) return null;
    if (this.readPromise) {
      if (force && reason === "reset" || this.readIdentity?.rpc!==this.rpc || this.readIdentity?.generation!==Number(this.accountGeneration())) {
        await this.readPromise;
        return this.readRateLimits({reason, force});
      }
      return this.readPromise;
    }
    if (automatic) this.lastAutomaticReadAt = this.now();
    if (!this.account.response) {
      this.account = {...this.account, status: "loading", error: null};
      this.emit("changed");
    }
    const identity={rpc:this.rpc,generation:Number(this.accountGeneration()),sequence:++this.accessEvidenceSequence};
    this.readIdentity=identity;
    const operation = (async () => {
      try {
        const response = await identity.rpc.request("account/rateLimits/read", {});
        notifyObservers(this,"provider-evidence",{kind:"read",response:jsonCopy(response),rpc:identity.rpc,accountGeneration:identity.generation,sequence:identity.sequence});
        await this.applyRateLimits(response, reason);
        return response;
      } catch (error) {
        if (unavailableError(error)) {
          this.account = {...this.account, status: "unavailable", error: "Лимиты недоступны для текущего способа входа."};
        } else {
          this.account = {...this.account, status: this.account.response ? "stale" : "error", error: "Не удалось обновить лимиты."};
          const delay = ERROR_BACKOFF_MS[Math.min(this.errorBackoffIndex, ERROR_BACKOFF_MS.length - 1)];
          this.errorBackoffIndex += 1;
          this.scheduleSafetyRead(delay);
        }
        this.emit("changed");
        return null;
      }
    })();
    this.readPromise = operation;
    try { return await operation; } finally { if (this.readPromise === operation) this.readPromise = null; }
  }

  async beginTurn({projectRoot = null, threadId, text, canvasContext = null, attachments = [], modelId = null, reasoningEffort = null, taskId = null, runId = null,issuedSettings=null} = {}) {
    const issued=require('./turn-request-builder').verifiedOrdinaryIssuedSettings(issuedSettings,{threadId:String(threadId||''),modelId,reasoningEffort});
    if (!this.account.selected) await this.readRateLimits({reason:"turn-baseline"});
    const handle = {
      id: crypto.randomUUID(),
      projectRoot,
      threadId: String(threadId || ""),
      turnId: null,
      title: taskTitle(text),
      context: taskContext(canvasContext, attachments),
      modelId,
      reasoningEffort,
      ...(issued?{issuedSettings:issued}:{}),
      ...(this.nativeTaskBinding(taskId,runId)),
      startedAt: new Date(this.now()).toISOString(),
      baseline: this.account.selected ? jsonCopy(this.account.selected) : null,
      baselineVersion: this.eventVersion,
      overlap: this.activeHandles.size > 0,
      completedAt: null,
      spendResolved: false,
      usage: null,
      timer: null
    };
    if (handle.overlap) {
      for (const id of this.activeHandles) {
        const other = this.pending.get(id);
        if (other) other.overlap = true;
      }
    }
    this.pending.set(handle.id, handle);
    this.activeHandles.add(handle.id);
    return handle;
  }

  async bindTurn(handle, turnId) {
    if (!handle || !this.pending.has(handle.id) || !turnId) return null;
    handle.turnId = String(turnId);
    this.turns.set(handle.turnId, handle.id);
    // Persist an already-known native target once at ACK, not on each token.
    // A saved running row is attribution, never proof of live execution.
    if(handle.taskId&&handle.runId||handle.issuedSettings)await this.persistHandle(handle,{status:"running"});
    this.emit("transient",{projectRoot:handle.projectRoot,threadId:handle.threadId,turnId:handle.turnId});
    return handle;
  }

  taskFromHandle(handle, patch = {}) {
    return {
      threadId: handle.threadId,
      turnId: handle.turnId,
      title: handle.title,
      startedAt: handle.startedAt,
      completedAt: handle.completedAt,
      durationMs: handle.completedAt ? Math.max(0, Date.parse(handle.completedAt) - Date.parse(handle.startedAt)) : null,
      context: jsonCopy(handle.context),
      modelId: handle.modelId,
      reasoningEffort: handle.reasoningEffort,
      ...(handle.issuedSettings?{issuedSettings:jsonCopy(handle.issuedSettings)}:{}),
      ...this.nativeTaskBinding(handle.taskId,handle.runId),
      usage: jsonCopy(handle.usage),
      ...(handle.usageObservedAt?{usageObservedAt:handle.usageObservedAt}:{}),
      spend: jsonCopy(handle.spend || {kind: "updating", percent: null}),
      _internal: {limitBaseline: jsonCopy(handle.baseline), overlap: Boolean(handle.overlap)},
      ...patch
    };
  }

  async persistHandle(handle, patch = {}) {
    if (!handle?.turnId) return null;
    return this.store.upsert(handle.projectRoot, this.taskFromHandle(handle, patch));
  }

  nativeTaskBinding(taskId,runId) {
    const valid=value=>typeof value==="string"&&value.length>0&&value.length<=250&&!/[\r\n\0]/u.test(value);
    return valid(taskId)&&valid(runId)?{taskId,runId}:{};
  }

  async applyTokenUsage(threadId, turnId, usageValue) {
    const handleId = this.turns.get(String(turnId || ""));
    const handle = handleId ? this.pending.get(handleId) : null;
    if (!handle || handle.threadId !== String(threadId || "")) return;
    const usage = normalizeThreadUsage(usageValue);
    if (!usage) return;
    handle.usage = usage;
    handle.usageObservedAt=new Date(this.now()).toISOString();
    if(handle.completedAt)await this.persistHandle(handle);
    this.emit("transient",{projectRoot:handle.projectRoot,threadId:handle.threadId,turnId:handle.turnId});
  }

  async completeTurn(handle, {status = "completed", response = "", error = "", errorCode = null, activities = [], codeStats = {}, usage = null, managed = false, taskId = null, runId = null} = {}) {
    if (!handle || !this.pending.has(handle.id)) return null;
    if(!handle.taskId&&!handle.runId)Object.assign(handle,this.nativeTaskBinding(taskId,runId));
    handle.completedAt = new Date(this.now()).toISOString();
    this.activeHandles.delete(handle.id);
    if (!handle.turnId) {
      this.pending.delete(handle.id);
      this.emit("changed");
      return null;
    }
    if (!handle.usage && usage) handle.usage = normalizeThreadUsage(usage);
    const categories = activityCategories(activities);
    const resultSummary = status === "completed"
      ? (compactText(response, 140) || "Ответ получен")
      : status === "stopped" ? "Ответ остановлен"
        : (compactText(error, 140) || "Ответ завершился ошибкой");
    await this.persistHandle(handle, {
      status,
      resultSummary,
      activities: categories,
      codeStats: {
        files: Math.max(0, Number(codeStats?.files) || 0),
        additions: Math.max(0, Number(codeStats?.additions) || 0),
        deletions: Math.max(0, Number(codeStats?.deletions) || 0)
      }
    });
    if (handle.baselineVersion < this.eventVersion) await this.resolveSpend(handle);
    if (!handle.spendResolved) {
      handle.timer = this.setTimer(() => {
        handle.timer = null;
        this.readRateLimits({reason: "after-turn"}).catch(() => {});
      }, this.turnEventWaitMs);
      handle.timer?.unref?.();
    }
    this.emit("changed");
    this.emit("turn-terminal",{status,error,errorCode,projectRoot:handle.projectRoot,threadId:handle.threadId,turnId:handle.turnId,managed:Boolean(managed),taskId:handle.taskId??taskId,runId:handle.runId??runId});
    return this.taskFromHandle(handle, {status, resultSummary, activities: categories, codeStats});
  }

  async resolveSpend(handle) {
    if (!handle || handle.spendResolved) return;
    if (handle.timer) { this.clearTimer(handle.timer); handle.timer = null; }
    handle.spend = handle.overlap
      ? {kind: "overlap", percent: null}
      : compareLimitWindows(handle.baseline, this.account.selected);
    handle.spendResolved = handle.spend.kind !== "updating";
    await this.persistHandle(handle);
    if (handle.spendResolved) {
      this.turns.delete(handle.turnId);
      this.pending.delete(handle.id);
    }
    this.emit("changed");
  }

  async deleteThread(projectRoot, threadId) {
    await this.store.removeThread(projectRoot, threadId);
    this.emit("changed");
  }

  resetCredits() {
    const summary = this.account.response?.rateLimitResetCredits;
    const availableCount = Math.max(0, Number(summary?.availableCount) || 0);
    const credits = Array.isArray(summary?.credits) ? summary.credits : [];
    const available = credits.find(credit => credit?.status === "available") || null;
    return {availableCount, creditId: available?.id || null};
  }

  async consumeResetCredit() {
    if (this.reset.status === "running") return this.getResetState();
    const credits = this.resetCredits();
    if (!credits.availableCount) {
      this.reset = {status: "unavailable", outcome: "noCredit", message: "Доступных сбросов больше нет."};
      this.emit("changed");
      return this.getResetState();
    }
    if (!this.pendingReset) this.pendingReset = {idempotencyKey: crypto.randomUUID(), creditId: credits.creditId};
    const params = {idempotencyKey: this.pendingReset.idempotencyKey, ...(this.pendingReset.creditId ? {creditId: this.pendingReset.creditId} : {})};
    this.reset = {status: "running", outcome: null, message: "Сбрасываем лимит…"};
    this.emit("changed");
    try {
      let result = null;
      let lastError = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try { result = await this.rpc.request("account/rateLimitResetCredit/consume", params); break; }
        catch (error) { lastError = error; if (attempt === 0) await new Promise(resolve => this.setTimer(resolve, 250)); }
      }
      if (!result) throw lastError;
      const outcome = result.outcome;
      if (["reset", "alreadyRedeemed"].includes(outcome)) {
        await this.readRateLimits({reason: "reset", force: true});
        const remaining = this.account.selected?.remainingPercent;
        this.reset = {status: "success", outcome, message: `Лимит сброшен${remaining === null || remaining === undefined ? "" : ` · осталось ${Math.round(remaining * 10) / 10}%`}`};
      } else if (outcome === "nothingToReset") {
        this.reset = {status: "unavailable", outcome, message: "Сейчас нет подходящего лимита для сброса."};
      } else {
        this.reset = {status: "unavailable", outcome: "noCredit", message: "Доступных сбросов больше нет."};
      }
      this.pendingReset = null;
    } catch (_) {
      this.reset = {status: "error", outcome: null, message: "Не удалось сбросить лимит. Повтор использует ту же попытку."};
    }
    this.emit("changed");
    return this.getResetState();
  }

  getResetState() {
    return {...this.reset, ...this.resetCredits()};
  }

  accountSnapshotReadonly() {
    // Unlike getState(), this reads only the owner's current observation. It
    // must never ensure a project, recover turns, request limits or set timers.
    const response=this.account.response||{},issues=[],source=response.rateLimitsByLimitId;
    const entries=source&&typeof source==='object'&&!Array.isArray(source)&&Object.keys(source).length?Object.entries(source):response.rateLimits?[['default',response.rateLimits]]:[];
    if(entries.length>64)issues.push({code:'ACCOUNT_LIMIT_WINDOWS_PARTIAL'});
    const snapshots=Object.create(null);
    for(const [id,value]of entries.slice(0,64)){
      if(!value||typeof value!=='object'||Array.isArray(value)){issues.push({code:'ACCOUNT_LIMIT_SAMPLE_INVALID'});continue;}
      const snapshot={limitId:String(value.limitId||id).slice(0,160),limitName:typeof value.limitName==='string'?value.limitName.slice(0,160):null};
      for(const slot of ['primary','secondary']){const window=value[slot];if(!window){snapshot[slot]=null;continue;}if(typeof window.usedPercent!=='number'||!Number.isFinite(window.usedPercent)||window.usedPercent<0||window.usedPercent>100){issues.push({code:'ACCOUNT_LIMIT_SAMPLE_INVALID'});snapshot[slot]=null;continue;}snapshot[slot]={usedPercent:window.usedPercent,windowDurationMins:typeof window.windowDurationMins==='number'&&Number.isFinite(window.windowDurationMins)&&window.windowDurationMins>0?window.windowDurationMins:undefined,resetsAt:Number.isSafeInteger(window.resetsAt)&&window.resetsAt>=0?window.resetsAt:undefined};}
      snapshots[id]=snapshot;
    }
    const safe={rateLimitsByLimitId:snapshots},updatedAt=this.account.updatedAt||null,stamp=Date.parse(updatedAt||''),age=Number.isFinite(stamp)?this.now()-stamp:null;
    if(!entries.length)issues.push({code:'ACCOUNT_LIMIT_SAMPLE_NOT_OBSERVED'});
    return {scope:'shared-provider-account',status:this.account.status,source:this.account.source||null,updatedAt,stale:age===null||age<0||age>this.safetyReadIntervalMs+this.focusStaleMs||this.account.source==='cache',sampleGenerationKnown:false,shortRateLimit:selectShortestLimitWindow(safe),weeklyRateLimit:selectWeeklyLimitWindow(safe),rateLimit:selectLimitWindow(safe),coverage:{complete:!issues.length,issues}};
  }

  getState(projectRoot, threadId) {
    this.ensureProject(projectRoot).catch(() => {});
    const tasks = this.store.cachedList(projectRoot, threadId).map(task => { const {_internal, ...visible} = task; return visible; });
    const projectKey=this.store.key(projectRoot),targetThread=String(threadId||"");
    for(const handle of this.pending.values()){
      if(this.store.key(handle.projectRoot)!==projectKey||handle.threadId!==targetThread||!handle.turnId)continue;
      const {_internal,...live}=this.taskFromHandle(handle,{status:handle.completedAt?"completed":"running",resultSummary:handle.completedAt?"Ответ получен":"Выполняется…"});
      const index=tasks.findIndex(task=>task.turnId===handle.turnId);
      if(index>=0)tasks[index]={...tasks[index],...live};else tasks.push(live);
    }
    tasks.sort((left,right)=>Date.parse(right.startedAt||0)-Date.parse(left.startedAt||0));
    const latest = tasks[0] || null;
    const latestUsage = latest?.usage || null;
    const threadTotalTokens = latestUsage?.total?.totalTokens ?? tasks.reduce((sum, task) => sum + (Number(task?.usage?.last?.totalTokens) || 0), 0);
    const updatedAge = this.account.updatedAt ? this.now() - Date.parse(this.account.updatedAt) : Number.MAX_SAFE_INTEGER;
    const shortWindow = selectShortestLimitWindow(this.account.response || {});
    const weeklyWindow = selectWeeklyLimitWindow(this.account.response || {});
    return {
      shortRateLimit: {
        status: this.account.status,
        remainingPercent: shortWindow?.remainingPercent ?? null,
        resetsAt: shortWindow?.resetsAt ?? null,
        windowDurationMins: shortWindow?.windowDurationMins ?? null,
        limitId: shortWindow?.limitId ?? null,
        limitName: shortWindow?.limitName ?? null,
        updatedAt: this.account.updatedAt,
        stale: updatedAge > this.safetyReadIntervalMs + this.focusStaleMs,
        error: this.account.error
      },
      weeklyRateLimit: {
        status: this.account.status,
        remainingPercent: weeklyWindow?.remainingPercent ?? null,
        resetsAt: weeklyWindow?.resetsAt ?? null,
        windowDurationMins: weeklyWindow?.windowDurationMins ?? null,
        limitId: weeklyWindow?.limitId ?? null,
        limitName: weeklyWindow?.limitName ?? null,
        updatedAt: this.account.updatedAt,
        stale: updatedAge > this.safetyReadIntervalMs + this.focusStaleMs,
        error: this.account.error
      },
      rateLimit: {
        status: this.account.status,
        remainingPercent: this.account.selected?.remainingPercent ?? null,
        resetsAt: this.account.selected?.resetsAt ?? null,
        windowDurationMins: this.account.selected?.windowDurationMins ?? null,
        limitId: this.account.selected?.limitId ?? null,
        limitName: this.account.selected?.limitName ?? null,
        updatedAt: this.account.updatedAt,
        stale: updatedAge > this.safetyReadIntervalMs + this.focusStaleMs,
        error: this.account.error
      },
      lastSpend: latest?.spend || {kind: latest ? "updating" : "empty", percent: null},
      thread: {
        threadId: threadId || null,
        totalTokens: threadTotalTokens || 0,
        contextTokens: latestUsage?.last?.inputTokens ?? null,
        modelContextWindow: latestUsage?.modelContextWindow ?? null,
        tasks
      },
      reset: this.getResetState()
    };
  }

  async dispose() {
    if (this.safetyTimer) this.clearTimer(this.safetyTimer);
    for (const handle of this.pending.values()) if (handle.timer) this.clearTimer(handle.timer);
    if (this.rpc) this.rpc.off("notification", this.rpcNotificationHandler);
    await Promise.allSettled([this.accountWriteQueue, ...this.store.writeQueues.values()]);
  }
}

module.exports = {
  UsageStatisticsService,
  normalizeThreadUsage,
  tokenBreakdown,
  activityCategories,
  taskContext,
  AUTOMATIC_READ_COOLDOWN_MS,
  SAFETY_READ_INTERVAL_MS,
  FOCUS_STALE_MS,
  TURN_EVENT_WAIT_MS,
  ERROR_BACKOFF_MS
};
