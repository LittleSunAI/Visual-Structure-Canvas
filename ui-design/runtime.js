"use strict";
const {part:instructionPart}=require("./instruction-parts");

const {EventEmitter} = require("events");
const crypto = require("crypto");
const {ROLES} = require("./task-store");

// An addressed FIFO per role. The application owns delivery, never the selected UI tab.
class UiDesignRuntime extends EventEmitter {
  constructor({store, runTurn, steerTurn, interruptTurn, reconcileTurn, stopTurn=null, inspectTurn=null, queueAdapter=null} = {}) {
    super(); this.store = store; this.runTurn = runTurn; this.steerTurn = steerTurn;
    this.interruptTurn = interruptTurn; this.reconcileTurn = reconcileTurn;this.queueAdapter=queueAdapter;
    this.stopTurn=stopTurn;this.inspectTurn=inspectTurn;
    this.active = new Map(); this.pumping = new Map(); this.wakeAgain = new Set();
  }
  key(taskId, role) { return `${taskId}/${role}`; }
  changed(taskId) { this.emit("changed", {projectId: this.store.projectId, taskId}); }
  async enqueue(taskId, role, text, {materialIds = [], parentJobId = null, questionId = null, source = "user", eventId = null, scope = null, expectedImplementation = null, sourceJobId = null,assertCurrent} = {}) {
    if (!ROLES.includes(role) || !String(text).trim()) throw new Error("Нужны роль и текст поручения.");
    const saved = await this.store.mutate(taskId, state => {
      if((['worker','advisor'].includes(source)&&parentJobId&&state.jobs.find(job=>job.id===parentJobId)?.cancelRequested)||(sourceJobId&&state.jobs.find(job=>job.id===sourceJobId)?.cancelRequested))return null;
      if(expectedImplementation&&(state.implementation?.status!=="running"||state.implementation.runId!==expectedImplementation.runId||state.implementation.handoffId!==expectedImplementation.handoffId))return null;
      if (eventId && state.jobs.some(item => item.eventId === eventId)) return state.jobs.find(item => item.eventId === eventId);
      if (materialIds.some(value => !state.materials.some(item => item.id === value))) throw new Error("Материал поручения не найден.");
      const inherited=parentJobId&&state.jobs.find(item=>item.id===parentJobId)?.scope;
      const assigned=scope?require("./job-scope").captureScope(state,scope):inherited?structuredClone(inherited):null;
      if(state.plan?.acceptedBy&&state.plan.units.length>1&&["layout","designer","reviewer"].includes(role)&&!assigned)throw Object.assign(new Error("Выдайте цельный экран из принятого плана."),{code:"UI_DESIGN_SCOPE_REQUIRED"});
      const job = {id: "job-" + crypto.randomUUID(), role, text: String(text), materialIds: [...materialIds], parentJobId, questionId, source, eventId, status: "queued", createdAt: this.store.clock(), threadId: state.chats[role].threadId, turnId: null, amendments: []};
      if(assigned)job.scope=assigned;
      state.jobs.push(job); return job;
    },{assertCurrent});
    if(!saved.result)return saved;
    this.changed(taskId); void this.pump(taskId, role).catch(error => this.emit("runtime-error", {taskId, role, message: error.message}));
    return saved;
  }
  async pump(taskId, role) {
    const key = this.key(taskId, role);
    if (this.pumping.has(key)) {this.wakeAgain.add(key); return this.pumping.get(key);}
    this.wakeAgain.delete(key);
    const pumping = this.drain(taskId, role).finally(() => {
      if (this.pumping.get(key) === pumping) this.pumping.delete(key);
      if (this.wakeAgain.delete(key)) void this.pump(taskId, role).catch(error => this.emit("runtime-error", {taskId, role, message: error.message}));
    });
    this.pumping.set(key, pumping); return pumping;
  }
  async drain(taskId, role) {
    const key = this.key(taskId, role);
    while (!this.active.has(key)) {
      const selected = await this.store.mutate(taskId, state => {
        if (this.suspended || state.hold || require("./assistant-gates").holds(state) || state.jobs.some(item => item.role === role && ["dispatching", "running", "stopping", "reconciling"].includes(item.status))) return null;
        const job = state.jobs.find(item => item.role === role && item.status === "queued" && !item.cancelRequested && require("./job-scope").dependenciesReady(state,item.scope));
        if (!job) return null;
        job.status = "dispatching"; return job;
      });
      const job = selected.result; if (!job) break;
      const controller = new AbortController(); this.active.set(key, {jobId: job.id, controller}); this.changed(taskId);
      try {
        const before = await this.store.read(taskId);
        if (before.hold) controller.abort();
        const latest = before.jobs.find(item => item.id === job.id);
        if (controller.signal.aborted) throw Object.assign(new Error("Пауза"), {code: "turn_interrupted"});
        const execute=()=>this.runSelected(taskId,latest,controller);
        if(this.queueAdapter)await this.queueAdapter.execute(this,{taskId,role,job:latest,signal:controller.signal},execute);else await execute();
      } catch (error) {
        await this.store.mutate(taskId, state => {
          const saved = state.jobs.find(item => item.id === job.id);
          saved.error = String(error.userMessage || error.message || error); saved.errorCode = error.code || "error"; saved.errorAccountGeneration = error.accountGeneration ?? null;
          saved.errorDetail = String(error.technicalMessage || error.message || "").slice(0, 3000);
          saved.status = saved.status==="cancelled" ? "cancelled" : state.hold ? "paused" : this.suspended || ["turn_interrupted", "UI_DESIGN_PAUSED", "UI_ASSISTANT_WAIT", "ADMISSION_CLOSED", "PROVIDER_ACCESS_BLOCKED", "GLOBAL_PAUSE", "PROJECT_PAUSE", "TASK_PAUSE", "PAUSE_PENDING", "application_closing", "account_switch_interrupted", "connection_closed", "rpc_closed", "rpc_timeout", "usage_limit_exceeded"].includes(error.code) ? "waiting" : "error";
        });
      } finally { this.active.delete(key); this.changed(taskId);await this.queueAdapter?.settled(this,taskId,job.id); }
    }
  }
  async runSelected(taskId,job,controller){
    await this.store.mutate(taskId, saved => {const current = saved.jobs.find(item => item.id === job.id); current.planRevisionAtDispatch ??= saved.plan?.revision || 0;});
    const role=job.role,state=await this.store.read(taskId);
    if(!require("./job-scope").isCurrent(state,state.jobs.find(j=>j.id===job.id)?.scope))throw Object.assign(new Error("Основа выданной страницы изменилась до запуска; сохранено прежнее поручение."),{code:"UI_DESIGN_SCOPE_STALE"});
    if(!require("./job-scope").dependenciesReady(state,state.jobs.find(j=>j.id===job.id)?.scope))throw Object.assign(new Error("Назначенный экран ожидает принятой проверки зависимостей."),{code:"UI_DESIGN_PAGE_WAIT"});
    if(state.hold||require("./assistant-gates").holds(state)||state.jobs.find(item=>item.id===job.id)?.cancelRequested||this.suspended||controller.signal.aborted)throw Object.assign(new Error("Пауза или отмена поручения"),{code:"UI_DESIGN_PAUSED"});
    const result=await this.runTurn({taskId,role,job:state.jobs.find(item=>item.id===job.id),state,signal:controller.signal,
      onThreadSelected:threadId=>this.store.mutate(taskId,saved=>{const current=saved.jobs.find(item=>item.id===job.id);current.threadId=threadId;saved.chats[role].threadId=threadId;}),
      onStarting:async()=>{const latest=await this.store.read(taskId);if(latest.hold||require("./assistant-gates").holds(latest)||latest.jobs.find(item=>item.id===job.id)?.cancelRequested||this.suspended||controller.signal.aborted)throw Object.assign(new Error("Пауза"),{code:"turn_interrupted"});await this.queueAdapter?.dispatching(this,taskId,job.id);},
      onStarted:async({threadId,turnId,settingsSnapshot})=>{await this.store.mutate(taskId,saved=>{const current=saved.jobs.find(item=>item.id===job.id);current.threadId=threadId;current.turnId=turnId;if(settingsSnapshot)current.settingsSnapshot={threadId,turnId,settings:structuredClone(settingsSnapshot)};else delete current.settingsSnapshot;current.status=saved.hold?"stopping":"running";saved.chats[role].threadId=threadId;});await this.queueAdapter?.recordExecutionContext?.(this,taskId,job.id);this.changed(taskId);}});
    await this.finish(taskId,job.id,result);return result;
  }
  async executeQueued(taskId,jobId){
    const state=await this.store.read(taskId),job=state.jobs.find(item=>item.id===jobId),key=this.key(taskId,job.role);
    if(this.active.has(key))throw Object.assign(new Error("UI role is already active"),{code:"UI_DESIGN_BUSY"});
    const controller=new AbortController();this.active.set(key,{jobId,controller});
    try{await this.store.mutate(taskId,saved=>{require("./assistant-gates").assertUnheld(saved);const current=saved.jobs.find(item=>item.id===jobId);current.status="dispatching";current.turnId=null;});return await this.runSelected(taskId,job,controller);}
    catch(error){await this.store.mutate(taskId,saved=>{const current=saved.jobs.find(item=>item.id===jobId);current.error=String(error.message);current.errorCode=error.code||"error";if(current.status!=="cancelled")current.status=saved.hold?"paused":"waiting";});throw error;}
    finally{this.active.delete(key);this.changed(taskId);}
  }
  async suspendJob(taskId,jobId,expected=null){
    const state=await this.store.read(taskId),job=state.jobs.find(item=>item.id===jobId),active=this.active.get(this.key(taskId,job.role));
    if(expected&&(expected.active?active!==expected.active:active||job.threadId!==expected.threadId||job.turnId!==expected.turnId))return;
    // Capture native terminal descendants before abort can interrupt their root.
    try{if(job.threadId&&job.turnId){if(this.stopTurn)await this.stopTurn(taskId,jobId,{threadId:job.threadId,turnId:job.turnId});else await this.interruptTurn?.(job.threadId,job.turnId);}}
    finally{if(active?.jobId===jobId&&this.active.get(this.key(taskId,job.role))===active)active.controller.abort();}
  }
  async finish(taskId, jobId, result) {
    const outcome = result?.structuredOutput || result?.outcome;
    if (!outcome || !["complete", "ask", "wait", "error"].includes(outcome.outcome)) throw new Error("Ход завершился без подтверждённого итога поручения.");
    const saved = await this.store.mutate(taskId, state => {
      const job = state.jobs.find(item => item.id === jobId);
      if (!job || job.status === "complete") return null;
      for(const key of ["error","errorCode","errorDetail","errorAccountGeneration"])delete job[key];
      job.result = structuredClone(outcome); job.modelId = result.modelId; job.reasoningEffort = result.reasoningEffort;
      if(job.scope)job.resultCurrent=require("./job-scope").isCurrent(state,job.scope);
      job.evidence = {threadId:result.threadId||job.threadId||null,turnId:result.turnId||job.turnId||null,recordedAt:this.store.clock(),instructionDelivery: result.instructionDelivery || null, activities: (result.activities || []).map(item => Object.fromEntries(["id", "type", "kind", "activityType", "itemType", "tool", "toolName", "name", "status", "title", "commandKind"].filter(key => typeof item[key] === "string").map(key => [key, item[key].slice(0, 1000)])))};
      if(['explicit-last','thread-last-unbound','total-only','legacy-flat'].includes(result.usage?.counterBasis))job.evidence.usage={counterBasis:result.usage.counterBasis,...Object.fromEntries(['inputTokens','outputTokens','cachedInputTokens','cacheWriteInputTokens','reasoningOutputTokens','totalTokens'].map(key=>[key,typeof result.usage[key]==='number'&&Number.isSafeInteger(result.usage[key])&&result.usage[key]>=0?result.usage[key]:null]))};
      if (result.threadId) { job.threadId = result.threadId; state.chats[job.role].threadId = result.threadId; }
      if(result.turnId)job.turnId=result.turnId;
      job.status = outcome.outcome === "complete" ? "complete" : outcome.outcome === "ask" ? "question" : outcome.outcome === "wait" ? "waiting" : "error";
      require("./assistant-gates").reach(state,job);
      state.chats[job.role].messages.push({id: crypto.randomUUID(), role: "assistant", text: outcome.summary || "", jobId, at: this.store.clock()});
      if (outcome.outcome === "ask") {
        const question = {id: "question-" + crypto.randomUUID(), jobId, role: job.role, text: outcome.summary, choices: outcome.choices || [], needsUser: outcome.needsUser === true, status: "open"};
        state.questions.push(question);
      }
      return {job: structuredClone(job), hold: state.hold};
    });
    if (!saved.result) return;
    const {job, hold} = saved.result;
    // Completed receipt survives a pause, but cannot admit an advisor turn under that pause.
    const current = await this.store.read(taskId);
    const automaticQuestion = job.status === "question" && current.settings.choiceOwner === "advisor" && !outcome.needsUser;
    if (!job.cancelRequested && job.role !== "advisor" && !automaticQuestion && ["complete", "question", "waiting", "error"].includes(job.status)) {
      await this.enqueue(taskId, "advisor", instructionPart(current,'workerResult',{role:job.role,job:job.id,summary:outcome.summary,status:job.status,refs:(outcome.resultRefs || []).join(", ")}), {parentJobId: job.id, source: "worker", eventId: "result-" + job.id + "-" + (job.turnId || "receipt")});
    }
    this.changed(taskId);
    if (!hold) await this.deliverAutomaticQuestions(taskId);
  }
  async deliverAutomaticQuestions(taskId) {
    const state = await this.store.read(taskId);
    if (state.hold || state.settings.choiceOwner !== "advisor") return;
    for (const question of state.questions.filter(item => item.status === "open" && !item.needsUser && !state.jobs.find(job=>job.id===item.jobId)?.cancelRequested)) {
      await this.enqueue(taskId, "advisor", instructionPart(state,'independentQuestion',{question:question.id,text:question.text}), {questionId: question.id, source: "worker", eventId: "question-" + question.id});
    }
  }
  async wakePreparedPages(taskId){
    const state=await this.store.read(taskId);if(state.hold||this.suspended)return;
    for(const role of ROLES)void this.pump(taskId,role).catch(error=>this.emit("runtime-error",{taskId,role,message:error.message}));
  }
  async answer(taskId, questionId, text,{expectedQuestionRevision=null,assertCurrent}={}) {
    const saved = await this.store.mutate(taskId, state => {
      const question = state.questions.find(item => item.id === questionId && item.status === "open");
      if (!question) throw new Error("Вопрос уже закрыт или не найден.");
      if(expectedQuestionRevision&&crypto.createHash("sha256").update(JSON.stringify(question)).digest("hex")!==expectedQuestionRevision)throw Object.assign(Error("Вопрос UI изменился."),{code:"ADVISOR_QUESTION_STALE"});
      question.status = "answered"; question.answer = String(text);
      const original = state.jobs.find(item => item.id === question.jobId); original.status = "complete";
      const reply={id:"job-"+crypto.randomUUID(),role:question.role,text:instructionPart(state,'questionAnswer',{question:questionId,text:text,original:original.text}),materialIds:[...(original.materialIds||[])],parentJobId:original.id,questionId:null,source:"answer",eventId:"answer-"+questionId,status:"queued",createdAt:this.store.clock(),threadId:state.chats[question.role].threadId,turnId:null,amendments:[],...(original.scope?{scope:structuredClone(original.scope)}:{})};state.jobs.push(reply);
      return {reply};
    },{assertCurrent});
    this.changed(taskId);void this.pump(taskId,saved.result.reply.role).catch(error=>this.emit("runtime-error",{taskId,message:error.message}));return {state:saved.state,result:saved.result.reply};
  }
  async amend(taskId, jobId, text, {sourceJobId=null}={}) {
    const saved = await this.store.mutate(taskId, state => {
      if(sourceJobId&&state.jobs.find(job=>job.id===sourceJobId)?.cancelRequested)throw Object.assign(new Error("Исходное поручение отменено."),{code:'UI_DESIGN_PAUSED'});
      const job = state.jobs.find(item => item.id === jobId); if (!job) throw new Error("Поручение не найдено.");
      const amendment = {id: crypto.randomUUID(), text: String(text), delivered: false}; job.amendments.push(amendment);
      return {job: structuredClone(job), amendment,scopeCurrent:require("./job-scope").isCurrent(state,job.scope)};
    });
    const {job, amendment,scopeCurrent} = saved.result;
    if (scopeCurrent&&["queued", "paused", "waiting"].includes(job.status) && !job.turnId) { this.changed(taskId); return saved; }
    let delivered = false;
    if (scopeCurrent&&job.status === "running" && job.threadId && job.turnId && this.steerTurn) {
      try { const delivery=await require("./context-delivery").buildUiRoleContext({store:this.store,state:await this.store.read(taskId),role:job.role,job:{...job,amendments:[amendment]}});delivered = await this.steerTurn({taskId, role: job.role, threadId: job.threadId, expectedTurnId: job.turnId, text: instructionPart(saved.state,'steerAmendment',{text:delivery.amendmentText})}); }
      catch { /* A completed turn or unsupported steer uses the same-role next turn. */ }
    }
    await this.store.mutate(taskId, state => { state.jobs.find(item => item.id === jobId).amendments.find(item => item.id === amendment.id).delivered = Boolean(delivered); });
    if (!delivered) await this.enqueue(taskId, job.role, instructionPart(saved.state,'repeatAmendment',{job:jobId,text:text,original:job.text}), {parentJobId: job.id, materialIds: job.materialIds, source: "amendment", sourceJobId, eventId: "amendment-" + amendment.id,...(!scopeCurrent&&job.scope?{scope:{screenId:job.scope.screenId,partIds:job.scope.partIds}}:{})});
    this.changed(taskId); return saved;
  }
  async pause(taskId) {
    if(this.queueAdapter&&!this.queueAdapter.isNative())return this.queueAdapter.pauseTask(this,taskId);
    await this.store.mutate(taskId, state => {
      state.hold = true;
      for (const job of state.jobs) if (["dispatching", "running"].includes(job.status)) job.status = "stopping";
    });
    const state = await this.store.read(taskId);
    for (const job of state.jobs.filter(item => item.status === "stopping" && item.threadId && item.turnId)) {
      try { await this.suspendJob(taskId,job.id); }
      catch (error) { await this.store.mutate(taskId, saved => { saved.jobs.find(item => item.id === job.id).error = "Остановка ещё не подтверждена: " + error.message; }); }
    }
    for (const [key, active] of this.active) if (key.startsWith(taskId + "/")) active.controller.abort();
    this.changed(taskId); return this.store.read(taskId);
  }
  async recover(taskId, {resume = false, resourceAvailable = false} = {}) {
    if(require("./assistant-gates").holds(await this.store.read(taskId)))return;
    const delegated=Boolean(this.queueAdapter&&!this.queueAdapter.isNative());
    if(delegated)await this.queueAdapter.recoverTask(this,taskId,{resume});
    const state = await this.store.read(taskId);
    // The native queue boundary already committed an explicit Resume. A hold
    // observed after it returns is a later pause, never permission to clear it.
    if (state.hold && (!resume||delegated)) return state;
    for (const job of state.jobs.filter(item => !item.cancelRequested && ["dispatching", "running", "stopping", "paused", "waiting", "reconciling"].includes(item.status))) {
      if (this.active.has(this.key(taskId, job.role))) continue;
      if(await this.queueAdapter?.retains(this,taskId,job))continue;
      if (job.status === "waiting" && job.result?.outcome === "wait" && !job.errorCode) {
        // A completed model turn waiting for a delegated worker is already represented
        // by that worker and its addressed return message. Restart must not replay it.
        const index = state.jobs.findIndex(item => item.id === job.id);
        if (state.jobs.some(item => item.parentJobId === job.id && item.role !== "advisor") || state.jobs.slice(index + 1).some(item => item.role === job.role)) continue;
        if (!resume && !resourceAvailable) continue;
        await this.store.mutate(taskId, saved => {const target = saved.jobs.find(item => item.id === job.id); target.status = "queued"; target.turnId = null;});
        continue;
      }
      let observation = job.threadId && job.turnId ? await this.reconcileTurn?.(job.threadId, job.turnId) : {status: "not-started"};
      if (!observation) observation = {status: "unknown"};
      if (observation.status === "completed" && observation.result) { await this.finish(taskId, job.id, observation.result); continue; }
      await this.store.mutate(taskId, saved => {
        const target = saved.jobs.find(item => item.id === job.id);
        if (["active", "unknown"].includes(observation.status)) { target.status = "reconciling"; target.error = "Проверяем прежний ход; повторный запуск не выполняется."; }
        else { target.status = "queued"; target.threadId = saved.chats[target.role].threadId; target.turnId = null; }
      });
    }
    if (resume&&!delegated) await this.store.mutate(taskId, saved => {saved.hold = false;});
    this.changed(taskId);
    for (const role of ROLES) void this.pump(taskId, role).catch(error => this.emit("runtime-error", {taskId, role, message: error.message}));
    return this.store.read(taskId);
  }
}
module.exports = {UiDesignRuntime};

