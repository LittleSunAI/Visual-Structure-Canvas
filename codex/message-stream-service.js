const {EventEmitter} = require("events");
const {userError, isAuthenticationRequiredMessage} = require("./errors");
const {activityFromItem} = require("./activity-progress");
const nativeBinding = require("./native-message-binding");

function codeStatsFromDiff(value) {
  const lines = String(value || "").split(/\r?\n/);
  const files = new Set();
  let additions = 0, deletions = 0;
  for (const line of lines) {
    const header = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (header) files.add(header[2]);
    else if (/^\+\+\+ b\//.test(line)) files.add(line.slice(6));
    if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
    else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
  }
  return {files: files.size, additions, deletions};
}

function mergeUsage(current, next) {
  if (!next) return current || null;
  if(current?.counterBasis==='explicit-last'&&next.counterBasis!=='explicit-last')return {...current,modelContextWindow:next.modelContextWindow||current.modelContextWindow||null};
  return {
    ...(current || {}),
    ...next,
    modelContextWindow: next.modelContextWindow || current?.modelContextWindow || null
  };
}

function turnFailureError(turn = {}) {
  const technicalMessage = String(turn.error?.message || `Turn ended with ${turn.status || "unknown"}.`);
  if (turn.status === "interrupted") {
    return userError("turn_interrupted", "Ответ Codex остановлен.", technicalMessage);
  }
  if (isAuthenticationRequiredMessage(technicalMessage)) {
    return userError("authentication_required", "Войдите через ChatGPT, чтобы продолжить работу с Codex.", technicalMessage);
  }
  const rawErrorInfo=turn.error?.codexErrorInfo || turn.error?.codex_error_info || turn.error?.code || "";
  const errorInfo = String(typeof rawErrorInfo==="object"?(rawErrorInfo.type||rawErrorInfo.code||JSON.stringify(rawErrorInfo)):rawErrorInfo).toLowerCase();
  if (/usagelimitexceeded|usage[_ -]?limit[_ -]?exceeded|rate[_ -]?limit[_ -]?exceeded/.test(errorInfo+" "+technicalMessage)) {
    const error=userError("usage_limit_exceeded", "Лимит текущего Codex-аккаунта исчерпан.", technicalMessage);
    error.codexErrorInfo=rawErrorInfo;return error;
  }
  if (errorInfo === "server_overloaded" || /selected model is at capacity|server[_ -]?overloaded|model.+capacity/i.test(technicalMessage)) {
    return userError(
      "server_overloaded",
      "Выбранная модель сейчас перегружена. Выберите другую модель и повторите запрос.",
      technicalMessage
    );
  }
  return userError("turn_failed", "Ответ Codex завершился ошибкой.", technicalMessage);
}

class MessageStreamService extends EventEmitter {
  constructor({rpc, timeoutMs, beforeStart = null, beforePrepare = null, onStarted = null, onCompleted = null, beforeInterrupt = null, interruptCheckpointTimeoutMs = 1500}) {
    super();
    this.rpc = rpc;
    this.timeoutMs = timeoutMs;
    if(beforeStart!==null&&typeof beforeStart!=="function")throw new TypeError("beforeStart must be a trusted dispatch guard.");
    this.beforeStart=beforeStart;
    if(beforePrepare!==null&&typeof beforePrepare!=="function"||onStarted!==null&&typeof onStarted!=="function")throw new TypeError("Dispatch checkpoints must be trusted callbacks.");
    if(onCompleted!==null&&typeof onCompleted!=="function")throw new TypeError("Terminal checkpoint must be a trusted callback.");
    if(beforeInterrupt!==null&&typeof beforeInterrupt!=="function")throw new TypeError("Process checkpoint must be a trusted callback.");
    this.beforeInterrupt=beforeInterrupt;
    this.interruptCheckpointTimeoutMs=Math.max(10,Number(interruptCheckpointTimeoutMs)||1500);
    this.beforePrepare=beforePrepare;this.onStarted=onStarted;this.onCompleted=onCompleted;
    this.active = null;
    this.lastUsage = null;
    this.contextCompacted = false;
    this.messages = [];
    this.activities = [];
    this.codeStats = {files: 0, additions: 0, deletions: 0};
  }

  normalizeUsage(value) {
    const wrapped = value?.usage || value?.tokenUsage || value?.tokens || value;
    // Current app-server builds publish `thread/tokenUsage/updated` with
    // `{tokenUsage:{total,last,modelContextWindow}}`. A stage needs the cost
    // of its latest turn, while older builds put counters directly on usage.
    const source = wrapped?.last || wrapped?.lastTokenUsage ||
      wrapped?.total || wrapped?.totalTokenUsage || wrapped;
    if (!source || typeof source !== "object") return null;
    const number = (...keys) => {
      for (const key of keys) {
        const raw = source[key];
        // Missing counters must stay unknown. Number(null) and Number("") are 0,
        // which would make an incomplete provider report look like exact usage.
        if (raw === null || raw === undefined || typeof raw === "boolean" ||
          (typeof raw === "string" && !raw.trim())) continue;
        const candidate = Number(raw);
        if ((typeof raw==='number'||typeof raw==='string')&&Number.isSafeInteger(candidate) && candidate >= 0) return candidate;
      }
      return null;
    };
    const inputTokens = number("inputTokens", "input_tokens", "promptTokens", "prompt_tokens");
    const outputTokens = number("outputTokens", "output_tokens", "completionTokens", "completion_tokens");
    const totalTokens = number("totalTokens", "total_tokens") ?? (inputTokens !== null && outputTokens !== null&&Number.isSafeInteger(inputTokens+outputTokens) ? inputTokens + outputTokens : null);
    if (inputTokens === null && outputTokens === null && totalTokens === null) return null;
    const cachedInputTokens = number("cachedInputTokens", "cached_input_tokens");
    const cacheWriteInputTokens = number("cacheWriteInputTokens", "cache_write_input_tokens");
    const reasoningOutputTokens = number("reasoningOutputTokens", "reasoning_output_tokens");
    const contextSource = wrapped && typeof wrapped === "object" ? wrapped : value;
    const modelContextWindow = Number(contextSource?.modelContextWindow ?? value?.modelContextWindow);
    return {
      counterBasis:wrapped?.last||wrapped?.lastTokenUsage?'explicit-last':wrapped?.total||wrapped?.totalTokenUsage?'total-only':'legacy-flat',
      inputTokens,
      outputTokens,
      totalTokens,
      cachedInputTokens,
      ...(cacheWriteInputTokens === null ? {} : {cacheWriteInputTokens}),
      reasoningOutputTokens,
      modelContextWindow: Number.isFinite(modelContextWindow) && modelContextWindow > 0 ? modelContextWindow : null
    };
  }

  async start(params) {
    this.contextCompacted = false;
    this.nativeStartIdentity = null;
    // Persist native intent first. The final guard runs after this wait.
    try {
      if(this.beforePrepare)await this.beforePrepare(params);
      const guard=this.beforeStart?.(params);
      if(guard&&typeof guard.then==="function"){Promise.resolve(guard).catch(()=>{});throw userError("DISPATCH_GUARD_ASYNC","Проверка допуска должна завершиться перед отправкой без отложенного результата.");}
      if(guard===false)throw userError("ADMISSION_CLOSED","Выполнение сейчас приостановлено.");
    } catch(error) {error.nativeNotDispatched=true;error.nativeEffectUnknown=false;throw error;}
    let turnResult;
    try{turnResult=await this.rpc.request("turn/start",params);}
    catch(error){error.nativeNotDispatched=error.rpcNotSent===true||error.rpcRequestRejected===true;error.nativeEffectUnknown=!error.nativeNotDispatched;error.nativeThreadId=params.threadId;throw error;}
    const {threadId} = params;
    if(!turnResult?.turn?.id)throw Object.assign(userError("turn_protocol_error","Не удалось подтвердить запуск ответа Codex.","The turn/start response has no turn identity."),{nativeEffectUnknown:true,nativeThreadId:threadId});
    const turnId = turnResult.turn.id;
    const completion = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const active = this.active;
        if (!active || active.turnId !== turnId || active.settled) return;
        const timeoutError = userError("turn_timeout", "Codex не завершил ответ вовремя.", `Timed out waiting for turn ${turnId}.`);
        // A local timeout must also stop the App Server writer. Otherwise the UI
        // becomes idle while the thread remains busy and the next resume fails
        // with "already has an active writer".
        active.timeoutError = timeoutError;
        active.timeoutRequested = true;
        Promise.resolve(this.interrupt())
          .catch(() => {})
          .finally(() => {
            this.rejectActive(active, timeoutError);
          });
      }, this.timeoutMs);
      this.nativeStartIdentity=Object.freeze({threadId,turnId});
      this.active = {threadId, turnId, nativeItemBindings:new Map(), text: "", items: new Map(), itemMeta: new Map(), order: [], activityEvents: new Set(), completedActivities: new Map(), resolve, reject, timer, settled: false, timeoutRequested: false};
    });
    if(this.onStarted){
      completion.catch(()=>{});
      try{await this.onStarted({request:params,threadId,turnId});}
      catch(error){
        error.nativeEffectUnknown=true;error.nativeThreadId=threadId;error.nativeTurnId=turnId;
        this.rejectActive(this.active,error);throw error;
      }
    }
    // A command may make sequential native turns. Persist authoritative
    // completion before its caller can start the next one on the same lease.
    const checkpointTerminal=async status=>{
      try{await this.onCompleted?.({request:params,threadId,turnId,status});}
      catch(error){Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:threadId,nativeTurnId:turnId});throw error;}
    };
    const terminalCompletion=completion.then(async value=>{await checkpointTerminal("completed");return value;},async error=>{
      if(error.nativeTerminalConfirmed)await checkpointTerminal(error.code==="turn_interrupted"?"interrupted":"failed");
      throw error;
    });
    return {threadId, turnId, completion:terminalCompletion};
  }

  rejectActive(active, error) {
    if (!active || this.active !== active || active.settled) return false;
    active.settled = true;
    active.nativeItemBindings?.clear();
    this.active = null;
    clearTimeout(active.timer);
    error.nativeThreadId=active.threadId;error.nativeTurnId=active.turnId;
    if(error.nativeTerminalConfirmed!==true)error.nativeEffectUnknown=true;
    active.reject(error);
    return true;
  }

  resolveActive(active, value) {
    if (!active || this.active !== active || active.settled) return false;
    active.settled = true;
    active.nativeItemBindings?.clear();
    this.active = null;
    clearTimeout(active.timer);
    active.resolve(value);
    return true;
  }

  // Lookup lifetime and cap belong to this invocation, never to a global latest turn.
  publicItemBinding(params, item = params.item, parent = false) {
    const active=this.active;
    if(!active)return nativeBinding.make({source:'stream-notification',provenance:'unconfirmed-event',reason:'no-active-invocation'});
    const threads=[params.threadId,params.thread?.id,params.turn?.threadId,params.turn?.thread?.id].filter(value=>value!==undefined&&value!==null);
    const turns=[params.turnId,params.turn?.id].filter(value=>value!==undefined&&value!==null);
    const ids=[item?.id,...(!parent?[params.itemId]:[])].filter(value=>value!==undefined&&value!==null);
    const consistent=(values,expected)=>values.every(value=>nativeBinding.validId(value)&&(expected===undefined||value===expected))&&new Set(values).size<=1;
    if(!consistent(threads,active.threadId)||!consistent(turns,active.turnId)||!consistent(ids))return nativeBinding.make({source:'stream-notification',provenance:'unconfirmed-event',reason:'conflicting-native-identities'});
    const itemId=ids[0],explicit=turns.length>0;
    const previous=itemId&&active.nativeItemBindings.get(itemId);
    if(!explicit&&!previous)return nativeBinding.make({threadId:threads[0],source:'stream-notification',provenance:'unconfirmed-event',reason:'event-turn-not-recorded',eventThreadId:threads[0]});
    const binding=nativeBinding.make({threadId:active.threadId,turnId:active.turnId,itemId,source:'stream-notification',provenance:explicit?(parent?'native-parent':'explicit-event-turn'):'previous-explicit-item',eventThreadId:threads[0],eventTurnId:turns[0],...(!itemId?{reason:'native-item-not-recorded'}:{})});
    if(itemId&&explicit){
      active.nativeItemBindings.set(itemId,binding);
      while(active.nativeItemBindings.size>1000)active.nativeItemBindings.delete(active.nativeItemBindings.keys().next().value);
    }
    return binding;
  }

  optionalNativeIdentity(itemId,nativeIdentity) {
    // Metadata-only repeats must not change presentation or fail a native turn.
    for(const listener of this.rawListeners('nativeIdentity')){
      try{const pending=listener.call(this,{itemId,nativeIdentity});if(pending&&typeof pending.then==='function')Promise.resolve(pending).catch(()=>{});}catch{}
    }
  }

  optionalPublicItem(params,item,stage,parent=false) {
    // No ordinary/Work capture and no raw payload in diagnostics. Optional
    // observers are isolated from both legacy events and mandatory checkpoints.
    if(!this.listenerCount('publicActivity'))return;
    for(const listener of this.rawListeners('publicActivity')){
      try{const pending=listener.call(this,{item,stage,nativeIdentity:this.publicItemBinding(params,item,parent),eventTimes:{nativeEventAt:params.createdAt??params.timestamp,nativeTurnStartedAt:params.turn?.startedAt,nativeTurnCompletedAt:params.turn?.completedAt}});pending?.catch?.(()=>{});}catch{}
    }
  }

  optionalPublicTail(params) {
    if(!this.listenerCount('publicActivity'))return;
    const items=Array.isArray(params.turn?.items)?params.turn.items:[];
    if(items.length>100)for(const listener of this.rawListeners('publicActivity')){
      try{listener.call(this,{sourceItemLimit:true})?.catch?.(()=>{});}catch{}
    }
    for(let index=Math.max(0,items.length-100);index<items.length;index++)this.optionalPublicItem(params,items[index],'completed',true);
  }

  handleNotification({method, params = {}}) {
    if (!this.active) return;
    const eventTurnId = params.turnId || params.turn?.id || null;
    const eventThreadId = params.threadId || params.turn?.threadId || null;
    if (eventThreadId && eventThreadId !== this.active.threadId) return;
    if (eventTurnId && eventTurnId !== this.active.turnId) return;
    if (!eventTurnId && eventThreadId !== this.active.threadId) return;
    const publicIdentity = this.publicItemBinding(params);
    if(method==='item/started'||method==='item/completed')this.optionalPublicItem(params,params.item,method==='item/started'?'started':'completed');
    if(method==='turn/completed')this.optionalPublicTail(params);
    const usage = this.normalizeUsage(params.turn?.usage || params.usage || params.tokenUsage);
    if(usage?.counterBasis==='explicit-last'&&!eventTurnId)usage.counterBasis='thread-last-unbound';
    this.emit("evidence", {method, turnId: this.active.turnId, threadId: this.active.threadId, at: new Date().toISOString()});
    if (usage) this.lastUsage = mergeUsage(this.lastUsage, usage);
    if ((method === "item/started" || method === "item/completed") && params.item?.type === "contextCompaction") {
      this.contextCompacted = true;
    }
    if (method === "turn/diff/updated") {
      this.codeStats = codeStatsFromDiff(params.diff || params.unifiedDiff || params.text || "");
      this.emit("codeStats", {...this.codeStats});
      return;
    }
    if (method === "item/started") {
      if (params.item?.type === "agentMessage") {
        const itemId = String(params.item.id || `agent-${this.active.order.length + 1}`);
        this.active.itemMeta.set(itemId, {phase: params.item.phase || null});
      } else {
        const activity = activityFromItem(params.item);
        const itemId = String(params.item?.id || params.itemId || `activity-${Date.now()}`);
        const eventKey = `started:${itemId}`;
        if (activity && !this.active.activityEvents.has(eventKey)) {
          this.active.activityEvents.add(eventKey);
          this.emit("activity", {turnId: this.active.turnId, itemId, stage: "started", activity, nativeIdentity: publicIdentity});
        }else if(activity&&publicIdentity.turnId)this.optionalNativeIdentity(itemId,publicIdentity);
      }
      return;
    }
    if (method === "item/agentMessage/delta") {
      const delta = String(params.delta || "");
      const itemId = String(params.itemId || params.item?.id || `agent-${this.active.order.length || 1}`);
      if (!this.active.items.has(itemId)) {
        this.active.items.set(itemId, "");
        this.active.order.push(itemId);
      }
      const phase = params.item?.phase || this.active.itemMeta.get(itemId)?.phase || null;
      this.active.itemMeta.set(itemId, {phase});
      const text = `${this.active.items.get(itemId)}${delta}`;
      this.active.items.set(itemId, text);
      this.active.text = this.active.order.map(id => this.active.items.get(id) || "").join("\n");
      this.emit("message", {turnId: this.active.turnId, itemId, text, index: this.active.order.indexOf(itemId), phase, nativeIdentity: publicIdentity});
      this.emit("delta", {turnId: this.active.turnId, text: this.active.text});
      return;
    }
    if (method === "item/completed" && params.item?.type === "agentMessage") {
      const itemId = String(params.item.id || `agent-${this.active.order.length + 1}`);
      const text = String(params.item.text || "");
      const phase = params.item.phase || this.active.itemMeta.get(itemId)?.phase || null;
      if (!this.active.items.has(itemId)) this.active.order.push(itemId);
      this.active.items.set(itemId, text);
      this.active.itemMeta.set(itemId, {phase});
      this.active.text = this.active.order.map(id => this.active.items.get(id) || "").join("\n");
      this.emit("message", {turnId: this.active.turnId, itemId, text, index: this.active.order.indexOf(itemId), phase, completed: true, nativeIdentity: publicIdentity});
      return;
    }
    if (method === "item/completed") {
      const activity = activityFromItem(params.item);
      const itemId = String(params.item?.id || params.itemId || `activity-${Date.now()}`);
      const eventKey = `completed:${itemId}`;
      if (activity && !this.active.activityEvents.has(eventKey)) {
        this.active.activityEvents.add(eventKey);
        this.active.completedActivities.set(itemId, activity);
        this.emit("activity", {turnId: this.active.turnId, itemId, stage: "completed", activity, nativeIdentity: publicIdentity});
      }else if(activity&&publicIdentity.turnId)this.optionalNativeIdentity(itemId,publicIdentity);
      return;
    }
    if (method !== "turn/completed") return;
    const active = this.active;
    const turn = params?.turn;
    if (!turn || typeof turn !== "object") {
      this.rejectActive(active, userError("turn_protocol_error", "Не удалось подтвердить завершение ответа Codex.", "The turn/completed notification did not contain a valid turn object."));
      return;
    }
    if (turn.id && String(turn.id) !== String(active.turnId)) return;
    this.lastUsage = mergeUsage(this.lastUsage, usage);
    if (turn.status !== "completed") {
      const error=active.timeoutError||turnFailureError(turn);
      if(["failed","interrupted"].includes(turn.status)){error.nativeTerminalConfirmed=true;error.nativeEffectUnknown=false;}
      this.rejectActive(active,error);
      return;
    }
    const completedItems = Array.isArray(turn.items) ? turn.items : [];
    if (completedItems.some(item => item?.type === "contextCompaction")) this.contextCompacted = true;
    const completedMessages = completedItems.filter(item => item.type === "agentMessage").map((item, index) => ({id: String(item.id || `agent-${index + 1}`), text: String(item.text || ""), phase: item.phase || null, nativeIdentity:this.publicItemBinding(params,item,true)}));
    if (completedMessages.length) {
      for (const [index, item] of completedMessages.entries()) {
        if (!active.items.has(item.id)) active.order.push(item.id);
        active.items.set(item.id, item.text);
        active.itemMeta.set(item.id, {phase: item.phase});
        this.emit("message", {turnId: active.turnId, itemId: item.id, text: item.text, index, phase: item.phase, completed: true, nativeIdentity: item.nativeIdentity});
      }
    }
    this.messages = active.order.map(id => ({id, text: String(active.items.get(id) || "").trim(), phase: active.itemMeta.get(id)?.phase || null})).filter(item => item.text);
    for (const [index, item] of completedItems.entries()) {
      const activity = activityFromItem(item);
      if (!activity) continue;
      const itemId = String(item?.id || `completed-activity-${index + 1}`);
      if (!active.completedActivities.has(itemId)) active.completedActivities.set(itemId, activity);
    }
    this.activities = [...active.completedActivities.values()];
    const finalMessages = this.messages.filter(item => item.phase === "final_answer");
    const answerMessages = finalMessages.length ? finalMessages : this.messages.filter(item => item.phase !== "commentary");
    const finalText = (answerMessages.length ? answerMessages : this.messages).map(item => item.text).join("\n").trim();
    this.resolveActive(active, finalText);
  }

  async interrupt() {
    const active=this.active;
    if (!active) return false;
    if(active.interruptPromise)return active.interruptPromise;
    const pending=(async()=>{
      const {threadId,turnId}=active;
      // Preserve descendant identities when available, but an unavailable or
      // stalled proof must never veto the exact native interruption. Failure
      // remains explicit to the caller; it is not evidence of process release.
      let checkpointError=null,timer;
      try{
        if(this.beforeInterrupt)await Promise.race([
          Promise.resolve().then(()=>this.beforeInterrupt({threadId,turnId})),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error("Не получено подтверждение процессов перед остановкой."),{code:"NATIVE_STOP_UNCONFIRMED"})),this.interruptCheckpointTimeoutMs);})
        ]);
      }catch(error){checkpointError=error;}finally{clearTimeout(timer);}
      if(this.active!==active||active.settled)return false;
      await this.rpc.request("turn/interrupt", {threadId, turnId});
      if(checkpointError)throw checkpointError;
      return true;
    })();
    active.interruptPromise=pending;
    try{return await pending;}finally{if(active.interruptPromise===pending)delete active.interruptPromise;}
  }

  cancel(error) {
    if (!this.active) return;
    const active = this.active;
    this.rejectActive(active, error);
  }
}

module.exports = {MessageStreamService, activityFromItem, codeStatsFromDiff, mergeUsage, turnFailureError};
