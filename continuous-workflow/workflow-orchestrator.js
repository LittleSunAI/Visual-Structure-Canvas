const {EventEmitter} = require("events");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs/promises");
const {PromptContractRegistry} = require("./prompt-contract-registry");
const {WorkflowCoordinator} = require("./workflow-coordinator");
const {classifyFailure, retryDelay} = require("./workflow-failure-policy");
const {ResultReconcilerRegistry} = require("./result-reconciler-registry");
const {normalizeSettings, stepVerificationPasses, verificationPasses, finalCheckStages} = require("./workflow-settings");
const {readJson, writeJsonAtomic} = require("./workflow-store");
const {isActivePhase, stableId, timestamp} = require("./smart-memory-domain");
const {normalizeStepIds, readyPlanLeaves, immutableExecutionSnapshot,validateJsonPlanArtifact,jsonGroupPath}=require("./workflow-plan");
const transferManifest = require("../idea-architect/transfer-manifest");
const productionContracts = require("./production-runtime-contracts");
const {productionPrompt} = require("./workflow-prompts");
const executionLoop = require("../operation-state/workflow-execution-loop");
const {createLocalStepLoop,recordLocalPlanCheck,reviseLocalStep} = require("./workflow-step-check");
const {createFileEffect, transitionFileEffects, appendFileEffects} = require("./execution-state");
const {
  FLOW_OWNER, OPERATIONS, AUTHOR_OPERATIONS, REVIEW_OPERATIONS, createFlow, begin: beginLightweightFlow,
  resumeFlow, markOperationRunning, applyAuthorResult, applyReviewResult, validateAuthorResult,
  validateReviewResult, phaseForFlow, contextKeyFor, roleForOperation, normalizeAuditorIds
} = require("./lightweight-execution");
const {schemaForOperation, staticInstructionsForOperation, turnPromptForOperation, continuationPromptForOperation, readLightweightInstructions} = require("./lightweight-prompts");
const {materializeAttachedJsonPlan}=require("./attached-json-plan");

const LAYERS = Object.freeze(["A", "B", "C"]);
const FINAL_STAGE_CONTRACT = Object.freeze({SPEC:"PC-21",FUNCTIONAL:"PC-22",SAFETY:"PC-23",PERFORMANCE:"PC-24"});
const ANALYSIS_CONTRACTS = Object.freeze(["PC-02", "PC-03A", "PC-03B"]);
const PLAN_WRITING_CONTRACTS = new Set(["PC-02", "PC-03A", "PC-03B", "PC-19"]);
const LIGHTWEIGHT_PLAN_WRITERS = new Set([OPERATIONS.PLAN_AUTHOR, OPERATIONS.REPAIR_PLANNER]);
const LIGHTWEIGHT_MUTATORS = new Set([OPERATIONS.STEP_EXECUTOR, OPERATIONS.REPAIR_EXECUTOR]);
const MAX_AUTOMATIC_OPERATION_RETRIES = 3;
const PENDING_TRANSITION_MAX_ATTEMPTS = 60;
const EXECUTION_OBSERVATION_FAILURE_LIMIT = 3;
const START_CONFIRMATION_TIMEOUT_MS = 120000;
const EXECUTION_CONFIRMATION_TIMEOUT_MS = 600000;
const TERMINAL_COMMIT_GRACE_MS = 30000;
const PROVIDER_SWITCH_ACTIVE_PHASES = new Set(["analysis", "implementation", "step-verification", "final-verification"]);

function withoutContext(contexts,key){const next={...(contexts||{})};delete next[key];return next;}
function clone(value){return value==null?value:JSON.parse(JSON.stringify(value));}
function runtimeLedgerRecord(value){if(!value)return null;const {collection: _collection,dedupeKey: _dedupeKey,...record}=value;return record;}
function transientTransitionError(error){return ["EBUSY","EPERM","EACCES","EMFILE","ENFILE"].includes(String(error?.code||"").toUpperCase());}
function isQuotaPause(flow){
  if(flow?.taskState!=="paused"||!flow.pause?.canResume)return false;
  const code=String(flow.pause.code||"").toLowerCase(),failureClass=String(flow.pause.class||"").toLowerCase(),reason=String(flow.pause.reason||"");
  return failureClass==="quota"||["usage_limit_exceeded","quota_exceeded"].includes(code)||/usage[_ -]?limit|hit your usage limit|quota.exceed/iu.test(reason);
}
function transitionRetryDelay(attempt){return Math.min(5000,100*(2**Math.min(6,Math.max(0,Number(attempt||1)-1))));}
function documentKey(value){return String(value||"").replace(/\\/gu,"/").replace(/^\.\//u,"").toLowerCase();}
async function materialSetHash(documents=[]){
  const records=[];
  for(const document of [...documents].sort((left,right)=>String(left?.sourcePath||"").localeCompare(String(right?.sourcePath||""),"en"))){
    const sourcePath=path.resolve(String(document?.sourcePath||"")),content=await fs.readFile(sourcePath);
    records.push({sourcePath:sourcePath.toLowerCase(),name:String(document?.name||path.basename(sourcePath)),contentHash:`sha256:${crypto.createHash("sha256").update(content).digest("hex")}`});
  }
  return `sha256:${crypto.createHash("sha256").update(JSON.stringify(records),"utf8").digest("hex")}`;
}
function parseStepAssignment(step,currentGroup){
  let parsed=null;try{parsed=JSON.parse(String(step?.text||""));}catch(_){parsed=null;}
  const group=parsed?.group||currentGroup?{number:Number(parsed?.group?.number||currentGroup?.group_number||step?.groupNumber||0)||null,title:String(parsed?.group?.title||currentGroup?.title||"").trim(),purpose:String(parsed?.group?.purpose||currentGroup?.purpose||"").trim()}:null;
  const assigned=parsed?.step||null;
  return {group,step:assigned||{number:null,title:String(step?.title||"").trim(),implementation:String(step?.text||"").trim(),grounds:Array.isArray(step?.grounds)?clone(step.grounds):[],protect:""}};
}

function compactCheckpoint(state, eventLogPath) {
  const completed = Array.isArray(state.completedParts) ? state.completedParts : [];
  const counts = {};
  for (const part of completed) counts[part.contractId] = Number(counts[part.contractId] || 0) + 1;
  const latest = completed.at(-1);
  return {
    completedPartCount: completed.length,
    counts,
    completedStepIds: (state.planSteps || []).filter(step => step.status === "completed").map(step => step.stepId),
    latest: latest ? {
      partId: latest.partId,
      contractId: latest.contractId,
      changed: Boolean(latest.changed),
      summary: String(latest.summary || "").slice(0, 240),
      completedAt: latest.completedAt || null
    } : null,
    eventLogPath
  };
}

function compactActivityReceipts(turn, projectRoot) {
  return (turn?.activities || []).slice(-24).map(activity => {
    const kind = String(activity?.activityType || activity?.type || "other");
    if (kind === "tool") return {kind, tool: String(activity.tool || activity.name || "unknown"), status: String(activity.status || "unknown")};
    if (kind === "file-change") return {kind, status: String(activity.status || "unknown"), paths: (activity.paths || []).map(value => {
      const resolved = path.resolve(String(value));
      const relative = path.relative(projectRoot, resolved);
      return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative : String(value);
    })};
    if (kind === "command" || kind === "test") return {kind, status: String(activity.status || "unknown"), ...(activity.commandKind ? {commandKind: String(activity.commandKind)} : {}), ...(Number.isInteger(activity.exitCode) ? {exitCode: activity.exitCode} : {}), ...(activity.outcome ? {outcome: String(activity.outcome)} : {}), ...(Number.isInteger(activity.testCount) ? {testCount: activity.testCount} : {}), ...(Number.isInteger(activity.failedTestCount) ? {failedTestCount: activity.failedTestCount} : {})};
    return {kind, status: String(activity?.status || "unknown")};
  });
}

function foundationPackage(current) {
  const directSources = current.task.sourceSet.members
    .filter(source => !source.removedAt)
    .map(source => ({
      sourceId: source.sourceId,
      role: source.role,
      unresolvedReason: source.unresolvedReason || null
    }));
  const persisted = current.state.foundation || null;
  return {
    mode: persisted?.mode || (directSources.some(source => source.role === "required" && !source.unresolvedReason) ? "direct" : "pending"),
    taskInput: {
      path: current.paths.taskInput,
      format: "jsonl",
      originalMessageId: current.task.intent.originalMessageId,
      messageCount: Number(current.task.conversationCursor || 0) + 1
    },
    directSources,
    basis: {path: current.paths.taskBasis, exists: persisted?.mode === "basis"},
    addendum: {path: current.paths.taskAddendum, exists: persisted?.mode === "addendum"},
    refs: persisted?.refs || [],
    unrestrictedSourceReading: true
  };
}

function modeForContract(id) {
  if (["PC-02", "PC-03A", "PC-03B", "PC-04", "PC-19"].includes(id)) return "analysis";
  if (["PC-07", "PC-08", "PC-09", "PC-10", "PC-11", "PC-12", "PC-13", "PC-16", "PC-18", "PC-20", "PC-21", "PC-22", "PC-23", "PC-24"].includes(id)) return "verification";
  return "implementation";
}

function routeFor(task, contractId, phase = null) {
  const routes = task.settingsBaseline.routes;
  if (phase === "step-verification" || contractId === "PC-07") return task.settingsBaseline.stepCheckProfile || routes.execution;
  if (modeForContract(contractId) === "analysis") return routes.analysisPlan;
  if (modeForContract(contractId) === "verification") return routes.verification;
  return routes.execution;
}

function layersFor(level) { return LAYERS.slice(0, ({none: 0, quick: 1, work: 2, full: 3})[level] || 0); }

function productionStageForContract(contractId) {
  if (["PC-01", "PC-02", "PC-03A", "PC-03B", "PC-19"].includes(contractId)) return "PLAN";
  if (contractId === "PC-14") return "RECOVERY";
  if (["PC-11", "PC-12", "PC-13", "PC-21", "PC-22", "PC-23", "PC-24"].includes(contractId)) return "PERFORMANCE";
  return "EXECUTION";
}

function readLineValues(text, labels) {
  for (const label of labels) {
    const value = String(text || "").match(new RegExp(`^${label}:\\s*(.+)$`, "imu"))?.[1];
    if (value) return value.split(/[,;]/u).map(item => item.trim()).filter(Boolean);
  }
  return [];
}

function targetValuesForStep(step) {
  const explicit = readLineValues(step?.text, ["Targets", "Файлы", "Область"]).map(value => {
    const quoted = String(value).match(/`([^`]+)`/u)?.[1];
    if (quoted) return quoted.trim();
    return String(value).replace(/\s+(?:в|in)\s+(?:product\s+root|корне(?:вом|я)\s+проекта).*/iu, "").trim();
  }).filter(Boolean);
  if (explicit.length) return explicit;
  const title = String(step?.title || "");
  const quoted = [...title.matchAll(/`([^`]+)`/gu)].map(match => match[1].trim());
  const bare = title.match(/[a-z0-9_.-]+(?:\/[a-z0-9_.-]+)*\.[a-z0-9_-]+/giu) || [];
  return [...new Set([...quoted, ...bare].filter(value => value && !/\s/u.test(value) && (value.includes("/") || /\.[a-z0-9_-]+$/iu.test(value))))];
}

function lightweightChanged(turn = {}) {
  const stats = turn.codeStats || {};
  if (["filesChanged", "filesCreated", "filesDeleted", "linesAdded", "linesDeleted", "patchesApplied"].some(key => Number(stats[key] || 0) > 0)) return true;
  return (turn.activities || []).some(activity => /(?:write|edit|patch|create|delete|rename|move|apply|file-change)/iu.test(String(activity?.type || activity?.activityType || activity?.kind || activity?.name || "")));
}

function canonicalStageForLightweight(flow) {
  const kind = flow?.current?.kind;
  if ([OPERATIONS.ANALYSIS, OPERATIONS.PLAN_AUTHOR, OPERATIONS.PLAN_REVIEWER, OPERATIONS.REPAIR_PLANNER, OPERATIONS.REPAIR_PLAN_REVIEWER].includes(kind)) return "PLAN";
  if ([OPERATIONS.STEP_EXECUTOR, OPERATIONS.STEP_VERIFIER, OPERATIONS.REPAIR_EXECUTOR, OPERATIONS.REPAIR_VERIFIER].includes(kind)) return "EXECUTION";
  if (kind === OPERATIONS.FINAL_AUDITOR) {const value=String(flow.current.auditId||"").toUpperCase();return ["SPEC","FUNCTIONAL","SAFETY","PERFORMANCE"].includes(value)?value:"SPEC";}
  if (kind === OPERATIONS.COMPLETE) return "COMPLETE";
  return "DISCUSSION";
}

function runStatusForLightweight(flow) {
  if(flow?.taskState==="paused"){
    const reason=String(flow.pause?.reason||"").toLowerCase();
    return ["user","human-check","emergency-interrupt"].includes(reason)?"PAUSED_USER":"PAUSED_SYSTEM";
  }
  return ({idle: "PAUSED_USER", running: "ACTIVE", completed: "TERMINAL", failed: "NEEDS_ATTENTION"})[flow?.taskState] || "PAUSED_USER";
}

function defectIdsFromStep(step) {
  return [...new Set((String(step?.text || "").match(/\bDEF-[A-Za-z0-9-]+\b/gu) || []).map(String).filter(value=>value.toUpperCase()!=="DEF-ID"))];
}

class WorkflowOrchestrator extends EventEmitter {
  constructor({store, plan, humanCheck = null, chatService, managedAccessService = null, onChanged = null, promptRegistry = new PromptContractRegistry(), reconcilerRegistry = new ResultReconcilerRegistry(), maxConcurrentTurns = 4, transferControl = transferManifest, runTurn = null}) {
    super();
    Object.assign(this, {store, plan, humanCheck, chatService, promptRegistry, reconcilerRegistry});
    this.onChanged = typeof onChanged === "function" ? onChanged : () => {};
    this.running = new Map();
    this.runningDetails = new WeakMap();
    this.coordinators = new Map();
    this.maxConcurrentTurns = Math.max(1, Number(maxConcurrentTurns) || 4);
    this.capacityByProject = new Map();
    this.transitionRetryTimers = new Map();
    this.executionObservationFailures = new Map();
    this.executionTerminalObservations = new Map();
    this.executionObservationScans = new Map();
    this.transferControl = transferControl;
    this.managedAccessService = managedAccessService;
    if (runTurn !== null && typeof runTurn !== "function") throw new TypeError("Native Managed turn runner must be a function.");
    this.runTurn = runTurn;
  }

  sendManagedTurn(options) {
    if (options?.instructionScope !== "continuous-managed" || typeof options.projectRoot !== "string" || !path.isAbsolute(options.projectRoot)) throw Object.assign(new Error("Managed turn requires explicit instruction scope and absolute native project root."), {code: "TARGET_MISMATCH"});
    const request = {...options, statistics: {...(options.statistics || {}), projectRoot: options.projectRoot, taskId: options.taskId || null, runId: options.runId || null, text: options.displayText || options.text || ""}};
    const invoke = () => this.chatService.sendManagedTurn({...request, instructionScope: "continuous-managed", projectRoot: request.projectRoot});
    return this.runTurn ? this.runTurn(request, invoke) : invoke();
  }

  changed(projectRoot, taskId) { try { this.onChanged({projectRoot, taskId}); } catch (_) {} try { this.emit("changed", {projectRoot, taskId}); } catch (_) {} }
  runKey(projectRoot, taskId) { return `${path.resolve(projectRoot).toLowerCase()}::${taskId}`; }
  scheduleTransitionRetry(projectRoot,taskId,delayMs){const key=this.runKey(projectRoot,taskId),existing=this.transitionRetryTimers.get(key);if(existing)clearTimeout(existing);const timer=setTimeout(()=>{if(this.transitionRetryTimers.get(key)===timer)this.transitionRetryTimers.delete(key);const active=this.running.get(key);if(active){active.finally(()=>this.scheduleTransitionRetry(projectRoot,taskId,0)).catch(()=>{});return;}this.dispatch(projectRoot,taskId).catch(()=>{});},Math.max(0,Number(delayMs)||0));timer.unref?.();this.transitionRetryTimers.set(key,timer);}
  async event(projectRoot, event) { try { await this.store.appendEvent(projectRoot, event); } catch (_) {} }

  executionObservationKey(projectRoot, taskId, generation, turnId) {
    return `${this.runKey(projectRoot, taskId)}::${generation}::${turnId || "starting"}`;
  }

  clearExecutionObservations(projectRoot, taskId) {
    const prefix=`${this.runKey(projectRoot,taskId)}::`;
    for(const records of [this.executionObservationFailures,this.executionTerminalObservations])for(const key of records.keys())if(key.startsWith(prefix))records.delete(key);
  }

  async recordExecutionObservation(projectRoot, taskId, {generation, turnId, observedAt = timestamp()} = {}) {
    const current=await this.store.getTask(projectRoot,taskId);
    if(!current||Number(current.state.dispatchGeneration)!==Number(generation)||String(current.state.activeTurnId||"")!==String(turnId||""))return false;
    if(current.state.lastObservedAt===observedAt)return true;
    try{
      await this.store.updateState(projectRoot,taskId,state=>({...state,lastObservedAt:observedAt}),current.state.revision);
      this.changed(projectRoot,taskId);return true;
    }catch(error){if(String(error?.message||"").includes("уже изменилось"))return false;throw error;}
  }

  async recoverUnconfirmedExecution(projectRoot, taskId, expected, reason) {
    const current=await this.store.getTask(projectRoot,taskId);
    if(!current||current.state.pendingTransition||Number(current.state.dispatchGeneration)!==Number(expected.generation)||String(current.state.activeTurnId||"")!==String(expected.turnId||""))return false;
    const flow=current.state.lightweightFlow;
    if(flow?.owner!==FLOW_OWNER)return false;
    const paused=clone(flow),at=timestamp(),mutating=current.state.partSnapshot?.mutating===true;
    paused.taskState="paused";paused.current={...paused.current,status:"paused",updatedAt:at};paused.pause={reason,operation:clone(paused.current),canResume:true,pausedAt:at};paused.updatedAt=at;
    try{
      await this.store.updateState(projectRoot,taskId,state=>{
        const fileEffects=mutating?(state.fileEffects||[]).map(effect=>effect.stepId===paused.current?.stepId&&effect.state==="started"?{...effect,state:"unknown",evidence:[{message:reason}]}:effect):state.fileEffects;
        const patch=this.lightweightStatePatch({...state,fileEffects,lastObservedAt:null,recovery:{required:true,reason:"executor-unconfirmed"},recoveryState:"RECONCILING"},paused,{clearActive:true});
        return {...patch,runStatus:"RECOVERING"};
      },current.state.revision);
      await this.event(projectRoot,{type:"workflow.lightweight.execution.unconfirmed",taskId,runId:current.task.selectedRunId,generation:expected.generation,turnId:expected.turnId||null,message:reason});
      this.changed(projectRoot,taskId);return true;
    }catch(error){if(String(error?.message||"").includes("уже изменилось"))return false;throw error;}
  }

  async observeTaskExecution(projectRoot, taskId) {
    const current=await this.store.getTask(projectRoot,taskId);
    if(!current||current.state.pendingTransition||!isActivePhase(current.state.phase)||current.state.lightweightFlow?.owner!==FLOW_OWNER){this.clearExecutionObservations(projectRoot,taskId);return null;}
    const generation=Number(current.state.dispatchGeneration||0),turnId=String(current.state.activeTurnId||""),key=this.executionObservationKey(projectRoot,taskId,generation,turnId);
    if(!turnId)return null;
    if(turnId.startsWith("starting-")){
      const age=Date.now()-Date.parse(current.state.updatedAt||0),failures=(this.executionObservationFailures.get(key)||0)+1;this.executionObservationFailures.set(key,failures);
      if(Number.isFinite(age)&&age>START_CONFIRMATION_TIMEOUT_MS&&failures>=EXECUTION_OBSERVATION_FAILURE_LIMIT){this.executionObservationFailures.delete(key);await this.recoverUnconfirmedExecution(projectRoot,taskId,{generation,turnId},"Запуск исполнителя не был подтверждён; текущий шаг сохранён для сверки.");}
      return {outcome:"starting",generation,turnId};
    }
    const contextKey=current.state.lightweightFlow.current?.contextKey,threadId=current.state.workerContexts?.[contextKey]?.contextId||null;
    let observation;
    try{observation=threadId&&typeof this.chatService.observeManagedTurn==="function"?await this.chatService.observeManagedTurn(threadId,turnId):{outcome:"indeterminate"};}
    catch(_){observation={outcome:"indeterminate"};}
    if(observation?.outcome==="active"){
      this.executionObservationFailures.delete(key);
      this.executionTerminalObservations.delete(key);
      await this.recordExecutionObservation(projectRoot,taskId,{generation,turnId,observedAt:observation.observedAt||timestamp()});
      return observation;
    }
    if(observation?.outcome==="terminal"){
      this.executionObservationFailures.delete(key);
      await this.recordExecutionObservation(projectRoot,taskId,{generation,turnId,observedAt:null});
      const firstObservedAt=this.executionTerminalObservations.get(key)||Date.now();
      this.executionTerminalObservations.set(key,firstObservedAt);
      if(Date.now()-firstObservedAt<TERMINAL_COMMIT_GRACE_MS)return observation;
      this.executionTerminalObservations.delete(key);
      const result=observation.result==="success"?"Ход завершился, но Canvas не зафиксировал его результат; нужна сверка текущего шага.":observation.result==="stopped"?"Исполнитель подтвердил остановку; текущий шаг сохранён для сверки.":"Исполнитель завершился с ошибкой; текущий шаг сохранён для сверки.";
      await this.recoverUnconfirmedExecution(projectRoot,taskId,{generation,turnId},result);return observation;
    }
    const failures=(this.executionObservationFailures.get(key)||0)+1;this.executionObservationFailures.set(key,failures);
    const confirmed=Date.parse(current.state.lastObservedAt||current.state.updatedAt||0),age=Date.now()-confirmed;
    if(failures>=EXECUTION_OBSERVATION_FAILURE_LIMIT&&Number.isFinite(age)&&age>EXECUTION_CONFIRMATION_TIMEOUT_MS){this.executionObservationFailures.delete(key);await this.recoverUnconfirmedExecution(projectRoot,taskId,{generation,turnId},"Не удалось подтвердить живого исполнителя; текущий шаг сохранён для безопасной сверки.");}
    return observation;
  }

  async observeActiveTurns(projectRoot) {
    const key=path.resolve(projectRoot).toLowerCase(),existing=this.executionObservationScans.get(key);
    if(existing)return existing;
    const scan=(async()=>{const tasks=await this.store.listTasks(projectRoot),results=await Promise.allSettled(tasks.map(task=>this.observeTaskExecution(projectRoot,task.taskId)));return results.filter(result=>result.status==="fulfilled").map(result=>result.value).filter(Boolean);})()
      .finally(()=>{if(this.executionObservationScans.get(key)===scan)this.executionObservationScans.delete(key);});
    this.executionObservationScans.set(key,scan);
    return scan;
  }

  coordinator(projectRoot) {
    const key = path.resolve(projectRoot).toLowerCase();
    if (!this.coordinators.has(key)) {
      const file = path.join(this.store.paths(projectRoot).settings, "workflow-coordination.json");
      this.coordinators.set(key, new WorkflowCoordinator({projectRoot, loadMap: () => readJson(file, null), saveMap: value => writeJsonAtomic(file, value)}));
    }
    return this.coordinators.get(key);
  }

  startLeaseHeartbeat(projectRoot, leaseId, owner = {}) {
    if (!leaseId) return {ready:Promise.resolve(), assertActive() {}, async stop() {}};
    const coordinator = this.coordinator(projectRoot);
    const intervalMs = Math.max(250, Math.floor(coordinator.leaseTtlMs / 3));
    let stopped = false, failure = null, pending = Promise.resolve(), timer = null;
    const renew = async () => {
      if (stopped || failure) return;
      try { await coordinator.renew(leaseId, owner); }
      catch (error) { failure = error; clearInterval(timer); }
    };
    pending = renew();
    timer = setInterval(() => { pending = pending.then(renew, renew); }, intervalMs);
    timer.unref?.();
    return {
      ready:pending,
      assertActive() {
        if (failure) throw Object.assign(new Error("Mutating owner lease heartbeat failed; reconcile before accepting the turn."), {code:"RECONCILE_REQUIRED", cause:failure});
      },
      async stop() { stopped = true; clearInterval(timer); await pending.catch(() => {}); }
    };
  }

  async start(projectRoot, input = {}) {
    const created = await this.store.createTask(projectRoot, input);
    await this.event(projectRoot, {type: "workflow.task.created", taskId: created.task.taskId, runId: created.task.selectedRunId});
    this.changed(projectRoot, created.task.taskId);
    if (input.startImmediately !== false) await this.startLifecycle(projectRoot, created.task.taskId);
    return (await this.store.getTask(projectRoot, created.task.taskId)).task;
  }

  async preflightTaskAccess(projectRoot, taskId) {
    let current = await this.store.getTask(projectRoot, taskId);
    if (!current) throw new Error("Задача не найдена.");
    const comparable=value=>process.platform==="win32"?path.resolve(value).toLowerCase():path.resolve(value);
    const expectedRoot=path.resolve(projectRoot),taskRoot=path.resolve(current.task.projectRoot||projectRoot);
    if(comparable(expectedRoot)!==comparable(taskRoot))throw Object.assign(new Error("Задача связана с другим корнем проекта."),{code:"MANAGED_PROJECT_ROOT_MISMATCH"});
    const rootInfo=await fs.stat(expectedRoot).catch(()=>null);
    if(!rootInfo?.isDirectory())throw Object.assign(new Error("Корень проекта недоступен. Откройте проект повторно и продолжите задачу."),{code:"MANAGED_PROJECT_ROOT_UNAVAILABLE"});
    if(!this.managedAccessService)return current;
    const verdict=await this.managedAccessService.verifyTaskAccess({projectId:current.task.projectId,projectRoot:expectedRoot,task:current.task});
    if(!verdict.ok)throw Object.assign(new Error(verdict.message||"Доступ Smart Memory недействителен."),{code:verdict.code||"MANAGED_ACCESS_INVALID"});
    if(verdict.legacyDowngrade){
      const at=timestamp(),settings=normalizeSettings({...current.task.settingsBaseline,accessMode:"workspaceWrite",updatedAt:at}),revision=(current.task.settingsHistory.at(-1)?.revision||0)+1;
      await this.store.updateTask(projectRoot,taskId,{accessMode:"workspaceWrite",accessGrantRef:verdict.grantRef,settingsBaseline:settings,settingsHistory:[...current.task.settingsHistory,{revision,messageId:"managed-access-legacy-migration",settings,scope:"access-migration",createdAt:at}]},current.task.revision);
      await this.event(projectRoot,{type:"workflow.access.legacy-downgraded",taskId,runId:current.task.selectedRunId,from:"fullAccess",to:"workspaceWrite"});
      current=await this.store.getTask(projectRoot,taskId);
    }else if(verdict.rebind||JSON.stringify(current.task.accessGrantRef||null)!==JSON.stringify(verdict.grantRef||null)){
      await this.store.updateTask(projectRoot,taskId,{accessGrantRef:verdict.grantRef},current.task.revision);
      current=await this.store.getTask(projectRoot,taskId);
    }
    return current;
  }

  async holdForAccessFailure(projectRoot, current, error) {
    const latest=await this.store.getTask(projectRoot,current.task.taskId);
    if(!latest)return null;
    const resumePhase=latest.state.phase==="needs-attention"?(latest.state.resumePhase||"implementation"):latest.state.phase;
    await this.store.updateState(projectRoot,latest.task.taskId,state=>({...state,phase:"needs-attention",resumePhase,activeTurnId:null,error:{class:"access",retryable:false,evidence:[{kind:String(error?.code||"managed-access"),message:String(error?.message||"Доступ Smart Memory недействителен.")}]}}));
    this.changed(projectRoot,latest.task.taskId);
    return null;
  }

  async commitTransfer(projectRoot, taskId, {route = "PROJECT", thinkerWorkspaceId, ideaLineageId, manifests = {}, directOrder = null, expectedTaskRevision = null} = {}) {
    const current = await this.store.getTask(projectRoot, taskId);
    if (!current) throw new Error("Task not found.");
    if (expectedTaskRevision != null && current.task.revision !== expectedTaskRevision) throw Object.assign(new Error("TaskRecord changed before transfer commit."), {code: "REVISION_CONFLICT"});
    const normalizedRoute = String(route).toUpperCase();
    if (!["PROJECT", "DIRECT"].includes(normalizedRoute)) throw Object.assign(new Error(`Unknown transfer route: ${route}.`), {code: "PROTOCOL_ERROR"});
    if (normalizedRoute === "DIRECT" && (!directOrder || typeof directOrder !== "object" || Array.isArray(directOrder))) throw Object.assign(new Error("DIRECT transfer requires DirectOrder."), {code: "PROTOCOL_ERROR"});
    if(normalizedRoute==="PROJECT")for(const level of ["IDEA","TECH","PLAN"])if(!manifests?.[level])throw Object.assign(new Error(`PROJECT transfer requires ${level} manifest.`),{code:"MISSING_SOURCE"});
    for (const [level, manifest] of Object.entries(manifests || {})) {
      this.transferControl.validateManifest(manifest);
      if (manifest.level !== level) throw Object.assign(new Error(`Manifest key ${level} does not match level ${manifest.level}.`), {code: "PROTOCOL_ERROR"});
    }
    const updated = await this.store.updateTask(projectRoot, taskId, {
      thinkerWorkspaceId: thinkerWorkspaceId || current.task.thinkerWorkspaceId,
      ideaLineageId: ideaLineageId || current.task.ideaLineageId,
      transferRevision: current.task.transferRevision + 1,
      transferRoute: normalizedRoute,
      directOrder: normalizedRoute === "DIRECT" ? JSON.parse(JSON.stringify(directOrder)) : null,
      documentManifests: JSON.parse(JSON.stringify(manifests || {}))
    }, current.task.revision);
    await this.event(projectRoot, {type: "workflow.transfer.committed", taskId, runId: updated.selectedRunId, transferRevision: updated.transferRevision, route: normalizedRoute});
    this.changed(projectRoot, taskId);
    return updated;
  }

  gateDocumentScope(task, level, options = {}) {
    const manifest = task?.documentManifests?.[level];
    if (!manifest) throw Object.assign(new Error(`Missing ${level} manifest.`), {code: "MISSING_SOURCE"});
    return this.transferControl.evaluateGate({manifest, ...options});
  }

  assignDocumentScope(task, level, options = {}) {
    const manifest = task?.documentManifests?.[level];
    if (!manifest) throw Object.assign(new Error(`Missing ${level} manifest.`), {code: "MISSING_SOURCE"});
    return this.transferControl.createAssignment({manifest, ...options});
  }

  async ensureExecutionSnapshot(projectRoot, current, dag) {
    const existing = await this.store.readExecutionSnapshot(projectRoot, current.task.taskId);
    if (existing) {
      if (existing.transferRevision !== current.task.transferRevision || existing.ideaLineageId !== current.task.ideaLineageId || existing.thinkerWorkspaceId !== current.task.thinkerWorkspaceId) throw Object.assign(new Error("Execution snapshot binding is stale."), {code: "STALE_BINDING"});
      return existing;
    }
    const baseline = await this.store.readProjectBaseline(projectRoot);
    const snapshot = immutableExecutionSnapshot({task: current.task, manifests: current.task.documentManifests || {}, planDag: dag, baseline});
    return this.store.createExecutionSnapshot(projectRoot, current.task.taskId, snapshot);
  }

  async startLifecycle(projectRoot, taskId) {
    let current = await this.preflightTaskAccess(projectRoot, taskId);
    if (!current) throw new Error("Задача не найдена.");
    if (current.state.phase !== "discussion") throw new Error("Запуск разрешён только из discussion.");
    await this.store.refreshTaskInput(projectRoot, taskId);
    await this.store.materializeTaskBasis(projectRoot, taskId);
    await this.store.materializeTaskAddendum(projectRoot, taskId);
    await this.resolveFoundation(projectRoot, taskId);
    current=await this.store.getTask(projectRoot,taskId);
    const settings=current.task.settingsBaseline||{},usePlan=current.task.transferRoute!=="DIRECT"&&settings.usePlan!==false;
    const useVerificationPlan=usePlan&&Boolean(settings.useVerificationPlan);
    const planSource=usePlan&&settings.planSource==="attached"?"attached":"generated";
    let planBinding=null,acceptedSteps=null,verificationChecks=[];
    if(usePlan&&planSource==="attached"){
      if(!current.task.implementationHandoff)throw Object.assign(new Error("Прикреплённый план выбран, но в текущем пакете он отсутствует. Вернитесь в настройки и выберите создание нового плана."),{code:"ATTACHED_PLAN_MISSING"});
      if(settings.planChoicePackageId&&settings.planChoicePackageId!==current.task.implementationHandoff.packageId)throw Object.assign(new Error("Выбранный прикреплённый план относится к другому пакету. Выберите текущий план заново."),{code:"ATTACHED_PLAN_STALE"});
      planBinding=await materializeAttachedJsonPlan(current.task.implementationHandoff,current.paths,{requireVerificationPlan:useVerificationPlan});
      const dag=await this.plan.dag(current.paths.plan,{strict:true});acceptedSteps=dag.leaves.map(step=>({stepId:step.id,title:step.title,text:step.text,dependencies:step.dependencies||[],groupNumber:step.groupNumber,groupDocument:step.groupDocument}));
      if(useVerificationPlan&&planBinding.verificationPlanPath)verificationChecks=JSON.parse(await fs.readFile(planBinding.verificationPlanPath,"utf8")).checks||[];
      const published=await this.store.publishPlanRevision(projectRoot,taskId,await this.plan.read(current.paths.plan),{expectedRunRevision:current.state.revision,plan:this.plan});
      current=await this.store.getTask(projectRoot,taskId);planBinding={...planBinding,revision:published.revision};
    }else if(usePlan)planBinding={schemaVersion:"PlanBinding.v1",source:"generated",packageId:null,implementationSessionId:current.task.implementationHandoff?.implementationSessionId||null,profile:settings.planDecompositionMode||"standard",canonicalHash:null,artifactSetHash:null,planPath:current.paths.plan,verificationPlanPath:useVerificationPlan?current.paths.verificationPlan:null,createdAt:timestamp()};
    else planBinding={schemaVersion:"PlanBinding.v1",source:"none",packageId:current.task.implementationHandoff?.packageId||null,implementationSessionId:current.task.implementationHandoff?.implementationSessionId||null,profile:null,canonicalHash:null,artifactSetHash:null,planPath:null,verificationPlanPath:null,createdAt:timestamp()};
    let flow = createFlow({
      auditorIds: settings.finalChecks,
      implementationMode: settings.implementationMode,
      stepCheckEnabled: settings.stepCheckEnabled,
      usePlan,planSource,acceptedSteps,planBinding,useVerificationPlan,verificationChecks,
      maxCorrectionCycles:settings.maxCorrectionCycles,
      finalVerificationMode:settings.finalVerificationMode,
      visualVerificationMode:settings.visualVerificationMode
    });
    if(planBinding?.revision)flow.plan.acceptedRevision=planBinding.revision;
    flow = beginLightweightFlow(flow);
    const phase = phaseForFlow(flow);
    await this.store.updateState(projectRoot, taskId, state => this.lightweightStatePatch({...state,planBinding}, flow, {phase, clearActive:true}));
    await this.event(projectRoot, {type: "workflow.started", taskId, phase, owner:FLOW_OWNER});
    this.changed(projectRoot, taskId);
    this.dispatch(projectRoot, taskId).catch(() => {});
    return (await this.store.getTask(projectRoot, taskId)).task;
  }

  dispatch(projectRoot, taskId, _options = {}) {
    const key = this.runKey(projectRoot, taskId);
    if (this.running.has(key)) return this.running.get(key);
    const detail = {projectId: this.store.paths(projectRoot).projectId, projectRoot, taskId, runId: null};
    const operation = this.dispatchLoop(projectRoot, taskId, detail).finally(() => { if (this.running.get(key) === operation) this.running.delete(key); });
    this.runningDetails.set(operation, detail);
    this.running.set(key, operation);
    return operation;
  }

  requestDispatch(projectRoot, taskId, {supersede = false} = {}) {
    const key=this.runKey(projectRoot,taskId),active=this.running.get(key);
    // An interrupted provider request can reach a durable terminal state while the
    // local send promise never unwinds. Once interruptManagedTurn has returned and
    // the persisted generation has been invalidated, the old callbacks are fenced
    // by dispatchGeneration and it is safe to detach that stale local promise.
    if(active&&supersede){this.running.delete(key);active.catch(()=>{});return this.dispatch(projectRoot,taskId,{supersede:true});}
    if(!active)return this.dispatch(projectRoot,taskId,supersede?{supersede:true}:undefined);
    active.finally(()=>{this.dispatch(projectRoot,taskId).catch(()=>{});}).catch(()=>{});
    return active;
  }

  executionActivityReadonly() {
    return [...this.running.values()].flatMap(promise => {
      const detail = this.runningDetails.get(promise);
      if (!detail) return [];
      return [{projectId: detail.projectId, ownerType: "smart-memory", ownerId: detail.taskId, taskId: detail.taskId, ...(detail.runId ? {runId: detail.runId, commandFingerprint: require("./runtime-contract").managedRunAdmissionFingerprint({projectId: detail.projectId, sourceRoot: detail.projectRoot, taskId: detail.taskId, runId: detail.runId})} : {}), status: "running"}];
    });
  }

  async dispatchLoop(projectRoot, taskId, activity = null) {
    const current = await this.store.getTask(projectRoot, taskId);
    if (activity && current?.task?.taskId === taskId && current.state?.runId === current.task.selectedRunId) activity.runId = current.state.runId;
    if (!current) return null;
    if (current.state.lightweightFlow?.owner !== FLOW_OWNER) {
      if (!isActivePhase(current.state.phase)) return current.task;
      throw Object.assign(new Error("Активная задача не содержит LightweightExecutionFlow.v1. Старые запуски не продолжаются: создайте новую задачу."), {code:"LEGACY_WORKFLOW_UNSUPPORTED"});
    }
    return this.dispatchLightweightLoop(projectRoot, taskId);
  }

  lightweightOperation(kind, input = {}) {
    return {
      operationId: stableId("op"), kind, role:roleForOperation(kind), contextKey:contextKeyFor(kind,input),
      stepId:input.stepId||null,auditId:input.auditId||null,fixCycleId:input.fixCycleId||null,
      attempt:1,status:"pending",createdAt:timestamp(),updatedAt:timestamp()
    };
  }

  lightweightStatePatch(state, flow, {phase = null, clearActive = false} = {}) {
    const actualPhase=phase||phaseForFlow(flow),resumeFlowView={...flow,taskState:"running"};
    const cursor={stepId:flow.current?.stepId||null,verificationLayer:flow.current?.auditId?String(flow.current.auditId).toUpperCase():null};
    const planSteps=(flow.steps||[]).map(step=>({stepId:step.stepId,status:step.status==="accepted"?"completed":step.status==="checking"?"verification":step.status==="pending"?"pending":"active"}));
    const completed=flow.taskState==="completed";
    const executionState=flow.taskState==="completed"?"completed":flow.taskState==="failed"?"failed":flow.taskState==="paused"?"paused":flow.taskState==="running"?"running":"idle";
    const execution={...(state.execution||{}),state:executionState,phase:actualPhase,cursor,
      pause:executionState==="paused"?{reason:String(flow.pause?.reason||flow.pause?.class||"system"),checkpoint:clone(state.pauseResume||null),canResume:flow.pause?.canResume!==false}:null,
      failure:executionState==="failed"?{reason:String(flow.failure?.class||flow.failure?.code||"unknown"),error:clone(flow.failure||null)}:null};
    return {
      ...state,lightweightFlow:flow,phase:actualPhase,resumePhase:actualPhase==="paused"?phaseForFlow(resumeFlowView):null,
      pauseAfterCurrentTurn:flow.taskState==="running"?Boolean(state.pauseAfterCurrentTurn):false,
      canonicalStage:canonicalStageForLightweight(flow),runStatus:runStatusForLightweight(flow),cursor,execution,
      planSteps:planSteps.length?planSteps:state.planSteps||[],
      finalTests:{...(state.finalTests||{}),order:(flow.audits||[]).map(audit=>String(audit.auditId).toUpperCase()),checkers:(flow.audits||[]).map(audit=>({stage:String(audit.auditId).toUpperCase(),status:String(audit.status).toUpperCase(),candidateRevision:audit.candidateVersion??null}))},
      fixState:flow.fixCycles?.length?{fixCycleId:flow.fixCycles.at(-1).fixCycleId,status:String(flow.fixCycles.at(-1).status||"planning").toUpperCase()}:null,
      error:flow.taskState==="failed"?flow.failure:null,
      result:completed?{...(state.result||{}),planRevision:flow.plan.acceptedRevision||state.planRevision||null,evidence:(state.completedParts||[]).flatMap(item=>item.evidence||[]),completedAt:timestamp()}:state.result,
      ...(clearActive?{activePart:null,partSnapshot:null,activeTurnId:null,lastObservedAt:null}:{})
    };
  }

  async dispatchLightweightLoop(projectRoot, taskId) {
    while(true){
      let current=await this.store.getTask(projectRoot,taskId);if(!current)return null;
      if(current.state.lightweightFlow?.owner!==FLOW_OWNER)throw Object.assign(new Error("LightweightExecutionFlow.v1 отсутствует."),{code:"LIGHTWEIGHT_FLOW_REQUIRED"});
      const flow=current.state.lightweightFlow;
      const operationRetryWait=Math.max(0,Date.parse(current.state.retry?.nextAt||0)-Date.now());
      if(flow.taskState==="running"&&operationRetryWait>0){this.scheduleTransitionRetry(projectRoot,taskId,operationRetryWait);return current.task;}
      if(flow.taskState!=="running")return current.task;
      const pending=current.state.pendingTransition;
      if(pending){
        if(pending.status==="failed")return current.task;
        const waitMs=Math.max(0,Date.parse(pending.nextAttemptAt||0)-Date.now());if(waitMs>0){this.scheduleTransitionRetry(projectRoot,taskId,waitMs);return current.task;}
        const outcome={accepted:true,operation:clone(pending.operation),result:clone(pending.result),changed:Boolean(pending.changed),generation:pending.generation,turn:{turnId:pending.turnId,usage:clone(pending.usage||null)},transitionId:pending.transitionId};
        try{current=await this.acceptLightweightOutcome(projectRoot,taskId,outcome);}
        catch(error){
          const latest=await this.store.getTask(projectRoot,taskId);if(!latest)return null;if(error?.code==="CONTROL_STATE_CHANGED"||latest.state.lightweightFlow?.taskState!=="running")return latest.task;const attempt=Number(pending.attempt||0)+1;
          if(transientTransitionError(error)&&attempt<PENDING_TRANSITION_MAX_ATTEMPTS){const delay=transitionRetryDelay(attempt),nextAttemptAt=new Date(Date.now()+delay).toISOString();await this.store.updateState(projectRoot,taskId,state=>({...state,pendingTransition:{...state.pendingTransition,status:"retrying",attempt,nextAttemptAt,lastError:{code:error.code||null,message:String(error.message||error)},updatedAt:timestamp()}}));await this.event(projectRoot,{type:"workflow.lightweight.transition.retry",taskId,runId:latest.task.selectedRunId,transitionId:pending.transitionId,operationKind:pending.operation?.kind||null,attempt,nextAttemptAt,code:error.code||null});this.changed(projectRoot,taskId);this.scheduleTransitionRetry(projectRoot,taskId,delay);return latest.task;}
          const failedFlow=clone(latest.state.lightweightFlow);failedFlow.taskState="failed";failedFlow.current.status="failed";failedFlow.failure={class:"transition-commit",code:error.code||null,message:String(error.message||error),transitionId:pending.transitionId,failedAt:timestamp()};await this.store.updateState(projectRoot,taskId,state=>this.lightweightStatePatch({...state,pendingTransition:{...state.pendingTransition,status:"failed",attempt,nextAttemptAt:null,lastError:{code:error.code||null,message:String(error.message||error)},updatedAt:timestamp()}},failedFlow,{clearActive:true}));await this.event(projectRoot,{type:"workflow.lightweight.transition.failed",taskId,runId:latest.task.selectedRunId,transitionId:pending.transitionId,operationKind:pending.operation?.kind||null,attempt,code:error.code||null,message:String(error.message||error)});this.changed(projectRoot,taskId);return latest.task;
        }
        if(!current||current.state.lightweightFlow.taskState!=="running")return current?.task||null;
        if(current.state.pauseAfterCurrentTurn)return this.pauseNow(projectRoot,taskId,current.state.phase);
        continue;
      }
      if(flow.taskState!=="running"||flow.current.kind===OPERATIONS.COMPLETE||current.state.activeTurnId)return current.task;
      if(current.state.pauseAfterCurrentTurn)return this.pauseNow(projectRoot,taskId,current.state.phase);
      try{await this.store.assertRequiredSourcesAvailable(projectRoot,current.task);await this.assertFrozenPlan(current);}catch(error){
        const paused={...flow,taskState:"paused",pause:{reason:String(error.message||error),operation:clone(flow.current),canResume:true,pausedAt:timestamp()}};
        await this.store.updateState(projectRoot,taskId,state=>this.lightweightStatePatch(state,paused,{clearActive:true}));this.changed(projectRoot,taskId);return (await this.store.getTask(projectRoot,taskId)).task;
      }
      const outcome=await this.runLightweightOperation(projectRoot,current);
      if(!outcome?.accepted)return (await this.store.getTask(projectRoot,taskId))?.task||null;
      if(outcome.retryOnly)continue;
      continue;
    }
  }

  lightweightRepairPlanPath(current, fixCycleId) { return path.join(current.paths.repairPlans,`${fixCycleId}.md`); }

  async retryCurrentLightweightAudit(projectRoot,current,rootHash,reason){
    const flow=clone(current.state.lightweightFlow);flow.candidateVersion+=1;flow.candidateRootHash=rootHash;const audit=flow.audits.find(item=>item.auditId===flow.current.auditId);if(!audit)throw new Error("Текущая проверка не найдена.");audit.status="running";audit.candidateVersion=null;audit.issues=[];flow.current=this.lightweightOperation(OPERATIONS.FINAL_AUDITOR,{auditId:audit.auditId,candidateVersion:flow.candidateVersion});
    await this.store.updateState(projectRoot,current.task.taskId,state=>{if(state.runId!==current.state.runId||state.dispatchGeneration!==current.state.dispatchGeneration||state.lightweightFlow?.taskState!=="running"||state.lightweightFlow.current?.operationId!==current.state.lightweightFlow.current?.operationId)throw Object.assign(new Error("Managed audit retry checkpoint changed."),{code:"CONTROL_STATE_CHANGED"});const workerContexts=Object.fromEntries(Object.entries(state.workerContexts||{}).filter(([key])=>key!==flow.current.contextKey));return this.lightweightStatePatch({...state,workerContexts,activePart:null,partSnapshot:null,activeTurnId:null},flow,{clearActive:true});});
    await this.event(projectRoot,{type:"workflow.lightweight.audit.retried",taskId:current.task.taskId,runId:current.task.selectedRunId,reason,rootHash,candidateVersion:flow.candidateVersion});this.changed(projectRoot,current.task.taskId);
  }

  lightweightTaskAssignment(current){
    return {title:current.task.title,instruction:current.task.intent?.text||current.task.title,requirements:current.task.requirements?.revisions?.at(-1)?.items||[]};
  }

  async lightweightRoleDocuments(current,{grounds=[],all=false}={}){
    const requested=new Set((grounds||[]).map(item=>documentKey(item?.document||item)).filter(Boolean)),candidates=[],blockedPlanPaths=new Set((current.task.implementationHandoff?.documents||[]).filter(document=>documentKey(document.relativePath||document.name).startsWith("plan/")&&document.sourcePath).map(document=>path.resolve(String(document.sourcePath)).toLowerCase()));
    const add=(sourcePath,name,keys=[])=>{if(!sourcePath||!path.isAbsolute(String(sourcePath)))return;const aliases=[name,path.basename(String(sourcePath)),...keys].map(documentKey).filter(Boolean);if(all||aliases.some(alias=>requested.has(alias)))candidates.push({sourcePath:path.resolve(String(sourcePath)),name:String(name||path.basename(String(sourcePath)))});};
    for(const document of current.task.implementationHandoff?.documents||[]){
      const relative=documentKey(document.relativePath||document.name);if(relative.startsWith("plan/"))continue;
      add(document.sourcePath,document.name||path.basename(String(document.sourcePath||relative)),[document.relativePath]);
    }
    const special=[["task-basis.md",current.paths.taskBasis],["task-addendum.md",current.paths.taskAddendum]];
    for(const [name,file] of special)add(file,name,[name]);
    const documentSources=(current.task.sourceSet?.members||[]).filter(source=>!source.removedAt&&!source.unresolvedReason&&source.locator?.scheme==="document-id");
    const documentIndex=documentSources.length?await this.store.storage.readDocumentIndex(current.task.projectRoot):null;
    const documentStore=documentSources.length?path.resolve(this.store.storage.pathsFor(current.task.projectRoot).store):null;
    for(const source of current.task.sourceSet?.members||[]){
      if(source.removedAt||source.unresolvedReason)continue;
      if(source.locator?.scheme==="document-id"){
        const documentId=String(source.locator.value||""),standalone=(documentIndex?.standaloneDocuments||[]).find(item=>item.documentId===documentId),linked=(documentIndex?.documents||[]).find(item=>item.documentId===documentId||item.id===documentId),document=standalone||linked;
        if(!document||standalone?.tombstone||document.available===false)continue;
        let file=null;
        if(document.blob){const candidate=path.resolve(documentStore,...String(document.blob).split("/"));if(candidate===documentStore||candidate.startsWith(`${documentStore}${path.sep}`))file=candidate;}
        else if(document.location==="project"&&document.relativePath){const root=path.resolve(current.task.projectRoot),candidate=path.resolve(root,...String(document.relativePath).split("/"));if(candidate===root||candidate.startsWith(`${root}${path.sep}`))file=candidate;}
        else if(document.location==="external"&&document.absolutePath)file=path.resolve(document.absolutePath);
        if(file&&!blockedPlanPaths.has(path.resolve(file).toLowerCase()))add(file,document.displayName||path.basename(String(file||documentId)),[source.sourceId,documentId,document.logicalPath,document.relativePath]);
        continue;
      }
      if(!["project-path","external-path"].includes(source.locator?.scheme))continue;
      const file=source.locator.scheme==="project-path"?path.resolve(current.task.projectRoot,source.locator.value):path.resolve(source.locator.value);
      if(source.locator.scheme==="project-path"){const root=path.resolve(current.task.projectRoot);if(file!==root&&!file.startsWith(`${root}${path.sep}`))continue;}
      if(blockedPlanPaths.has(file.toLowerCase()))continue;
      add(file,path.basename(file),[source.sourceId,source.locator.value]);
    }
    const seen=new Set(),available=[];
    for(const candidate of candidates){const key=candidate.sourcePath.toLowerCase();if(seen.has(key))continue;const info=await fs.stat(candidate.sourcePath).catch(()=>null);if(!info?.isFile())continue;seen.add(key);available.push({...candidate,size:info.size});}
    return available;
  }

  async lightweightMainPlanDocuments(current){
    const candidates=[{sourcePath:current.paths.plan,name:"PLAN.json"}],plan=await fs.readFile(current.paths.plan,"utf8").then(JSON.parse).catch(()=>null);
    for(const group of plan?.groups||[])if(Number.isInteger(Number(group.number)))candidates.push({sourcePath:jsonGroupPath(current.paths.plan,Number(group.number)),name:`group-${String(group.number).padStart(2,"0")}.json`});
    const seen=new Set(),available=[];
    for(const candidate of candidates){const resolved=path.resolve(candidate.sourcePath),key=resolved.toLowerCase();if(seen.has(key))continue;const info=await fs.stat(resolved).catch(()=>null);if(!info?.isFile())continue;seen.add(key);available.push({...candidate,sourcePath:resolved,size:info.size});}
    return available;
  }

  async lightweightPayload(current) {
    const flow=current.state.lightweightFlow,op=flow.current,settings=current.task.settingsBaseline||{},task=this.lightweightTaskAssignment(current),sources=(current.task.sourceSet?.members||[]).filter(item=>!item.removedAt),foundation=clone(current.state.foundation||null);
    const planningPolicy={planDecompositionMode:settings.planDecompositionMode||"standard",plannerChecksEnabled:Boolean(settings.useVerificationPlan),finalChecks:[...(settings.finalChecks||["functional"])],visualVerificationMode:settings.visualVerificationMode||"off",analysisInstructions:settings.analysisInstructions||"",verificationInstructions:settings.verificationInstructions||""};
    if(op.kind===OPERATIONS.ANALYSIS){const focus=["требования, источники и наблюдаемая цель","фактическая архитектура, зависимости и ограничения","риски внедрения, проверяемые границы и полнота будущего плана"][Math.max(0,Number(op.analysisPass||1)-1)]||"дополнительные существенные аспекты задачи";return {task,sources,foundation,projectRoot:current.task.projectRoot,taskInputPath:current.paths.taskInput,basisPath:current.paths.taskBasis,analysisPass:op.analysisPass,totalAnalysisPasses:flow.analysis.totalPasses,focus,previousAnalysis:flow.analysis.passes||[],policy:planningPolicy,roleDocuments:await this.lightweightRoleDocuments(current,{all:true}),expected:`Содержательный анализ: ${focus}`};}
    if(op.kind===OPERATIONS.PLAN_AUTHOR){const artifactPath=this.lightweightPlanningArtifactPath(current,op);return {task,sources,foundation,implementationDocuments:(current.task.implementationHandoff?.documents||[]).filter(item=>!documentKey(item.relativePath).startsWith("plan/")).map(item=>({relativePath:item.relativePath,name:item.name})),projectRoot:current.task.projectRoot,taskInputPath:current.paths.taskInput,analysis:flow.analysis,planningStage:op.planningStage||flow.plan.stage,groupNumber:op.groupNumber,planningArtifactPath:artifactPath,planGroups:flow.plan.groups||[],reviewIssues:flow.plan.reviewIssues||[],policy:planningPolicy,roleDocuments:await this.lightweightRoleDocuments(current,{all:true}),expected:op.planningStage==="map"?"Карта групп PLAN.json":op.planningStage==="group"?`Полностью заполненная группа ${op.groupNumber}`:op.planningStage==="verification"?"План финальной проверки VERIFICATION_PLAN.json":"Исправленный полный JSON-план"};}
    if(op.kind===OPERATIONS.PLAN_REVIEWER){const stage=op.planningStage||flow.plan.stage;return {task,sources,foundation,implementationDocuments:(current.task.implementationHandoff?.documents||[]).filter(item=>!documentKey(item.relativePath).startsWith("plan/")).map(item=>({relativePath:item.relativePath,name:item.name})),projectRoot:current.task.projectRoot,planningStage:stage,groupNumber:op.groupNumber,planningArtifactPath:stage==="group"?jsonGroupPath(current.paths.plan,op.groupNumber):stage==="verification"?current.paths.verificationPlan:current.paths.plan,planGroups:flow.plan.groups||[],policy:planningPolicy,roleDocuments:await this.lightweightRoleDocuments(current,{all:true}),expected:stage==="map"?"Независимая рецензия карты групп":stage==="group"?`Независимая рецензия группы ${op.groupNumber}`:stage==="verification"?"Независимая рецензия плана финальной проверки":"Независимая проверка связности и покрытия всего JSON-плана"};}
    if([OPERATIONS.STEP_EXECUTOR,OPERATIONS.STEP_VERIFIER].includes(op.kind)){
      const step=flow.steps.find(item=>item.stepId===op.stepId),defects=flow.defects.filter(defect=>(step?.reviseDefectIds||[]).includes(defect.defectId)&&defect.status!=="resolved");
      let currentGroup=null;if(step?.groupDocument)try{currentGroup=JSON.parse(await fs.readFile(step.groupDocument,"utf8"));}catch(error){throw Object.assign(new Error(`Не удалось открыть JSON текущей группы: ${error.message}`),{code:"PLAN_GROUP_UNAVAILABLE"});}
      const assignment=parseStepAssignment(step,currentGroup),grounds=assignment.step?.grounds||[],roleDocuments=await this.lightweightRoleDocuments(current,{grounds,all:op.stepId==="whole-implementation"||op.stepId==="direct-implementation"});
      const interruptedTargets=(current.state.fileEffects||[]).filter(effect=>effect.stepId===op.stepId&&effect.state==="unknown").map(effect=>effect.target);
      const executorPart=[...(current.state.completedParts||[])].reverse().find(part=>part.partId===op.stepId&&part.contractId==="LW:step-executor");
      return {task,projectRoot:current.task.projectRoot,taskInputPath:current.paths.taskInput,assignment,revisionDefects:defects,...(op.kind===OPERATIONS.STEP_VERIFIER?{executorResult:{summary:step?.lastSummary||"",changed:Boolean(step?.lastChanged),receipts:executorPart?.receipts||[]}}:{}),policy:{implementationInstructions:settings.implementationInstructions||"",verificationInstructions:settings.verificationInstructions||""},roleDocuments,...(interruptedTargets.length?{interruption:{mustInspectActualProjectBeforeChanging:true,targets:interruptedTargets}}:{}),expected:op.kind===OPERATIONS.STEP_EXECUTOR?"Фактическое выполнение только этого шага":"Независимая приёмка только этого шага"};
    }
    if(op.kind===OPERATIONS.FINAL_AUDITOR){const audit=flow.audits.find(item=>item.auditId===op.auditId)||null,isVerification=String(audit?.kind||"").startsWith("verification-");const verificationUnit=audit?.kind==="verification-item"?audit.check:audit?.kind==="verification-whole"?{checks:audit.checks||[]}:null;const grounds=verificationUnit?.checks?verificationUnit.checks.flatMap(check=>check.technical_references||[]):verificationUnit?.technical_references||[];const roleDocuments=isVerification?await this.lightweightRoleDocuments(current,{grounds}):[...await this.lightweightRoleDocuments(current,{all:true}),...await this.lightweightMainPlanDocuments(current)];const completedWork=(current.state.completedParts||[]).filter(part=>["LW:step-executor","LW:repair-executor"].includes(part.contractId)).slice(-12).map(part=>({partId:part.partId,summary:part.summary,changed:Boolean(part.changed),receipts:part.receipts||[],completedAt:part.completedAt}));return {task,projectRoot:current.task.projectRoot,auditKind:isVerification?"verification-plan":"ordinary",...(isVerification?{verificationUnit}:{auditDirection:audit?.kind==="direction"?op.auditId:"whole",auditDirections:audit?.directions||null}),candidateVersion:flow.candidateVersion,completedWork,openDefects:flow.defects.filter(defect=>defect.status!=="resolved"),policy:{finalChecks:[...(settings.finalChecks||["functional"])],finalVerificationMode:settings.finalVerificationMode||"whole",visualVerificationMode:settings.visualVerificationMode||"off",verificationInstructions:settings.verificationInstructions||""},roleDocuments,expected:audit?.kind==="verification-item"?`Дополнительная проверка пункта ${audit.check?.number||op.auditId}: ${audit.check?.title||""}`:audit?.kind==="verification-whole"?"Отдельная проверка всего VERIFICATION_PLAN.json":audit?.kind==="whole-final"?"Единая обычная финальная проверка выбранных направлений":`Обычный финальный аудит направления ${op.auditId}`};}
    const cycle=flow.fixCycles.find(item=>item.fixCycleId===op.fixCycleId)||flow.fixCycles.at(-1),repairPlanPath=this.lightweightRepairPlanPath(current,cycle.fixCycleId),repairBase={task,projectRoot:current.task.projectRoot,policy:{planDecompositionMode:settings.planDecompositionMode||"standard",analysisInstructions:settings.analysisInstructions||"",implementationInstructions:settings.implementationInstructions||"",verificationInstructions:settings.verificationInstructions||""},roleDocuments:await this.lightweightRoleDocuments(current,{all:true})};
    const targetDefects=flow.defects.filter(defect=>cycle.defectIds.includes(defect.defectId)&&defect.status!=="resolved");
    if(op.kind===OPERATIONS.REPAIR_PLANNER)return {...repairBase,repairPlanPath,acceptedMainPlanPath:current.paths.plan,openDefects:targetDefects,reviewIssues:cycle.reviewIssues||[],previousFixCycles:flow.fixCycles.filter(item=>item.fixCycleId!==cycle.fixCycleId),expected:"Полный отдельный ремонтный план"};
    if(op.kind===OPERATIONS.REPAIR_PLAN_REVIEWER)return {...repairBase,repairPlanPath,openDefects:targetDefects,reviewIssues:cycle.reviewIssues||[],expected:"Независимая рецензия всего ремонтного плана"};
    const step=cycle.steps.find(item=>item.stepId===op.stepId),defects=flow.defects.filter(defect=>(step?.coveredDefectIds||[]).includes(defect.defectId)||(step?.reviseDefectIds||[]).includes(defect.defectId));
    const interruptedTargets=(current.state.fileEffects||[]).filter(effect=>effect.stepId===op.stepId&&effect.state==="unknown").map(effect=>effect.target);
    return {...repairBase,...(cycle.strategy==="direct"?{}:{repairPlanPath}),fixCycleId:cycle.fixCycleId,step,defects,...(interruptedTargets.length?{interruption:{mustInspectActualProjectBeforeChanging:true,targets:interruptedTargets}}:{}),expected:op.kind===OPERATIONS.REPAIR_EXECUTOR?(cycle.strategy==="direct"?"Исправление конкретных замечаний в том же исполнительном контексте":"Фактическое выполнение одного ремонтного шага"):"Независимая приёмка одного ремонтного шага"};
  }

  lightweightRoute(task, kind) {
    if([OPERATIONS.ANALYSIS,OPERATIONS.PLAN_AUTHOR,OPERATIONS.REPAIR_PLANNER].includes(kind))return task.settingsBaseline.routes.analysisPlan;
    if(kind===OPERATIONS.STEP_VERIFIER||kind===OPERATIONS.REPAIR_VERIFIER)return task.settingsBaseline.stepCheckProfile||task.settingsBaseline.routes.verification;
    if([OPERATIONS.PLAN_REVIEWER,OPERATIONS.FINAL_AUDITOR,OPERATIONS.REPAIR_PLAN_REVIEWER].includes(kind))return task.settingsBaseline.routes.verification;
    return task.settingsBaseline.routes.execution;
  }

  async lightweightClaims(projectRoot,current) {
    const flow=current.state.lightweightFlow,op=flow.current;if(!LIGHTWEIGHT_MUTATORS.has(op.kind))return {acquired:true,lease:null,claims:[]};
    const cycle=flow.fixCycles.find(item=>item.fixCycleId===op.fixCycleId),step=op.kind===OPERATIONS.REPAIR_EXECUTOR?cycle?.steps?.find(item=>item.stepId===op.stepId):flow.steps.find(item=>item.stepId===op.stepId);
    const claims=this.claimsForStep(step||{text:"",title:""}),coordinator=this.coordinator(projectRoot),existing=current.state.coordination?.claimLeaseId;
    if(existing){try{const renewed=await coordinator.renew(existing,{taskId:current.task.taskId,runId:current.task.selectedRunId});return {acquired:true,lease:renewed.lease,claims:renewed.lease.claims};}catch(_){await coordinator.abandon(existing,{reason:"lost"}).catch(()=>{});}}
    const acquired=await coordinator.acquire({taskId:current.task.taskId,runId:current.task.selectedRunId,partId:op.stepId,claims});
    if(!acquired.acquired){await this.store.updateState(projectRoot,current.task.taskId,state=>({...state,phase:"waiting-overlap",resumePhase:phaseForFlow(flow),coordination:{...state.coordination,waitingFor:acquired.blockers,waitingSince:acquired.waitingSince}}));this.changed(projectRoot,current.task.taskId);}
    else await this.store.updateState(projectRoot,current.task.taskId,state=>({...state,coordination:{...state.coordination,claimLeaseId:acquired.lease.leaseId,mapRevision:acquired.mapRevision,waitingFor:[],waitingSince:null}}));
    return {...acquired,claims:acquired.lease?.claims||claims};
  }

  lightweightPlanningArtifactPath(current,op=current.state.lightweightFlow.current){
    if(op.kind===OPERATIONS.REPAIR_PLANNER)return this.lightweightRepairPlanPath(current,op.fixCycleId);
    if(op.planningStage==="group")return jsonGroupPath(current.paths.plan,op.groupNumber);
    if(op.planningStage==="verification")return current.paths.verificationPlan;
    return current.paths.plan;
  }

  async validateLightweightPlanArtifact(current, kind) {
    const op=current.state.lightweightFlow.current,file=this.lightweightPlanningArtifactPath(current,op);
    if(kind===OPERATIONS.REPAIR_PLANNER){const dag=await this.plan.dag(file,{strict:false});if(!dag.leaves.length)throw Object.assign(new Error("Опубликованный план не содержит исполнимых шагов."),{code:"INVALID_PLAN"});const cycle=current.state.lightweightFlow.fixCycles.find(item=>item.fixCycleId===op.fixCycleId),covered=new Set(dag.leaves.flatMap(defectIdsFromStep)),allowed=new Set([...(cycle?.defectIds||[]),...(cycle?.reviewIssues||[]).map(issue=>issue.defectId).filter(Boolean)]);for(const defectId of cycle?.defectIds||[])if(!covered.has(defectId))throw Object.assign(new Error(`Опубликованный план не покрывает ${defectId}.`),{code:"INVALID_PLAN"});for(const defectId of covered)if(!allowed.has(defectId))throw Object.assign(new Error(`Опубликованный план ссылается на неизвестный DEF-ID ${defectId}.`),{code:"INVALID_PLAN"});return {file,dag};}
    let value;try{value=JSON.parse(await fs.readFile(file,"utf8"));}catch(error){throw Object.assign(new Error(`${path.basename(file)} содержит некорректный JSON: ${error.message}`),{code:"INVALID_PLAN"});}
    validateJsonPlanArtifact(value,{file});
    if(op.planningStage==="verification")this.validateVerificationPlanCapabilities(value);
    if(op.planningStage==="group"&&Number(value.group_number)!==Number(op.groupNumber))throw Object.assign(new Error(`Ожидалась группа ${op.groupNumber}, получена группа ${value.group_number}.`),{code:"INVALID_PLAN"});
    return {file,value};
  }

  validateVerificationPlanCapabilities(value){
    for(const check of value?.checks||[]){
      const procedure=String(check?.procedure||"");
      const asksForInteractiveAutomation=/(?:\bCUA\b|computer[- ]use|target-window|SendInput|Windows UI Automation)/iu.test(procedure);
      const treatsCaptureAsPersistent=/(?:capture_project_screenshot|screenshot renderer)/iu.test(procedure)&&/(?:open|window|окн|renderer|interactive|интерактив)/iu.test(procedure);
      if(asksForInteractiveAutomation&&treatsCaptureAsPersistent)throw Object.assign(new Error(`Пункт проверки ${check.number} использует capture_project_screenshot как постоянное интерактивное окно, но этот инструмент создаёт один PNG и закрывает скрытый renderer.`),{code:"INVALID_PLAN"});
    }
    return value;
  }

  allowedGeneratedGrounds(current){
    const allowed=new Set(["task-basis.md","task-addendum.md"]);
    for(const source of current.task.sourceSet?.members||[]){if(source.removedAt)continue;if(source.sourceId)allowed.add(String(source.sourceId));const locator=source.locator?.value;if(locator)allowed.add(path.basename(String(locator)));}
    for(const ref of current.state.foundation?.refs||[]){if(ref?.sourceId)allowed.add(String(ref.sourceId));if(ref?.path)allowed.add(path.basename(String(ref.path)));}
    for(const document of current.task.implementationHandoff?.documents||[]){if(document.relativePath)allowed.add(String(document.relativePath).replace(/\\/gu,"/"));if(document.name)allowed.add(String(document.name));if(document.sourcePath)allowed.add(path.basename(String(document.sourcePath)));}
    return allowed;
  }

  validateGeneratedReferences(current,references,label){
    const allowed=this.allowedGeneratedGrounds(current);
    for(const reference of references||[]){const document=String(typeof reference==="string"?reference:reference?.document||"").trim();if(!document||!allowed.has(document))throw Object.assign(new Error(`${label} ссылается на неизвестное основание: ${document||"<empty>"}.`),{code:"INVALID_PLAN"});}
  }

  validateGeneratedPlanGrounds(current,dag){
    for(const step of dag.leaves||[])this.validateGeneratedReferences(current,step.grounds||[],`Шаг ${step.id}`);
  }

  async generatedPlanFingerprint(current){
    const files=[current.paths.plan];
    const plan=JSON.parse(await fs.readFile(current.paths.plan,"utf8"));
    for(const group of plan.groups||[])files.push(jsonGroupPath(current.paths.plan,group.number));
    if(current.state.lightweightFlow.useVerificationPlan||current.state.planBinding?.verificationPlanPath)files.push(current.paths.verificationPlan);
    const records=[];for(const file of files){const content=await fs.readFile(file);records.push([path.relative(current.paths.planRoot,file).replace(/\\/gu,"/"),`sha256:${crypto.createHash("sha256").update(content).digest("hex")}`]);}
    const canonicalHash=records.find(([relative])=>relative==="PLAN.json")?.[1]||null,artifactSetHash=`sha256:${crypto.createHash("sha256").update(JSON.stringify(records)).digest("hex")}`;
    return {canonicalHash,artifactSetHash};
  }

  async assertFrozenPlan(current){
    const binding=current.state.planBinding;if(!binding||binding.source==="none"||!binding.canonicalHash)return;
    const content=await fs.readFile(current.paths.plan),canonicalHash=`sha256:${crypto.createHash("sha256").update(content).digest("hex")}`;
    if(canonicalHash!==binding.canonicalHash)throw Object.assign(new Error("Принятый PLAN.json изменился после начала запуска."),{code:"FROZEN_PLAN_CHANGED"});
    const expectedArtifactSetHash=binding.source==="attached"?binding.planArtifactSetHash:binding.artifactSetHash;
    if(expectedArtifactSetHash){const fingerprint=await this.generatedPlanFingerprint(current);if(fingerprint.artifactSetHash!==expectedArtifactSetHash)throw Object.assign(new Error("Набор принятого JSON-плана изменился после начала запуска."),{code:"FROZEN_PLAN_CHANGED"});}
  }

  async runLightweightOperation(projectRoot, initial) {
    const releaseCapacity=await this.acquireCapacity(projectRoot,initial.task.taskId);
    try{
      let current=await this.preflightTaskAccess(projectRoot,initial.task.taskId),flow=current.state.lightweightFlow,op=flow.current;
      this.assertDispatchCheckpoint(current.state, initial.state);
      const mutating=LIGHTWEIGHT_MUTATORS.has(op.kind),planWriter=LIGHTWEIGHT_PLAN_WRITERS.has(op.kind);
      if(mutating&&!['workspaceWrite','fullAccess'].includes(current.task.accessMode)){const paused={...flow,taskState:"paused",pause:{reason:"Для шага нужен доступ на запись в проект.",operation:clone(op),canResume:true,pausedAt:timestamp()}};await this.store.updateState(projectRoot,current.task.taskId,state=>this.lightweightStatePatch(state,paused,{clearActive:true}));return {accepted:false};}
      const claimed=await this.lightweightClaims(projectRoot,current);if(!claimed.acquired)return {accepted:false};current=await this.store.getTask(projectRoot,current.task.taskId);this.assertDispatchCheckpoint(current?.state,initial.state);flow=current.state.lightweightFlow;op=flow.current;
      let auditRootHash=null;
      if(op.kind===OPERATIONS.FINAL_AUDITOR){const fingerprint=await executionLoop.fingerprintProjectRoot(current.task.projectRoot);auditRootHash=fingerprint.rootHash;if(flow.candidateRootHash&&flow.candidateRootHash!==auditRootHash){await this.retryCurrentLightweightAudit(projectRoot,current,auditRootHash,"candidate-changed-before-auditor");return {accepted:true,retryOnly:true};}flow={...flow,candidateRootHash:auditRootHash};}
      const generation=current.state.dispatchGeneration+1,runningFlow=markOperationRunning(flow),payload=await this.lightweightPayload({...current,state:{...current.state,lightweightFlow:runningFlow}}),roleDocuments=payload.roleDocuments||[],promptPayload={...payload};delete promptPayload.roleDocuments;const route=this.lightweightRoute(current.task,op.kind),settingsRevision=current.task.settingsHistory.at(-1)?.revision??null,executionAccessMode=planWriter?"workflowArtifactWrite":mutating?current.task.accessMode:"readOnly";
      const savedContextRecord=current.state.workerContexts?.[op.contextKey]||null,roleMaterialSetHash=await materialSetHash(roleDocuments);
      const replaceContextForMaterials=Boolean(savedContextRecord?.contextId&&savedContextRecord?.materialSetHash&&savedContextRecord.materialSetHash!==roleMaterialSetHash);
      const replaceContextForRole=Boolean(savedContextRecord?.contextId&&savedContextRecord.kind!==op.role);
      if(replaceContextForRole||replaceContextForMaterials){
        // A direct repair may intentionally retain the executor's context key,
        // but the native owner still includes its role. Replace only a known
        // accepted context after independent terminal/process proof.
        const previous=[...(current.state.completedParts||[])].reverse().find(part=>part.threadId===savedContextRecord.contextId);
        const knownTransition=!replaceContextForRole||savedContextRecord.kind==="step-executor"&&op.kind===OPERATIONS.REPAIR_EXECUTOR&&flow.fixCycles.some(cycle=>cycle.fixCycleId===op.fixCycleId&&cycle.strategy==="direct")&&flow.steps.some(step=>step.stepId===previous?.partId&&contextKeyFor(OPERATIONS.STEP_EXECUTOR,{stepId:step.stepId})===op.contextKey);
        const pendingEffects=(current.state.fileEffects||[]).filter(effect=>["started","unknown"].includes(effect.state));
        // A quota-interrupted write remains logically unknown until an independent
        // pass. An accepted later turn of this same executor may hand its direct
        // repair those earlier effects; replacement still needs native terminal
        // and process proof and must explicitly inspect the actual project.
        const earlierOwnedUnknown=effect=>{
          const match=/^effect:[^:]+:([1-9][0-9]*):[1-9][0-9]*$/u.exec(String(effect.effectId||""));
          return replaceContextForRole&&knownTransition&&previous?.contractId==="LW:step-executor"&&Number.isSafeInteger(previous.generation)&&effect.state==="unknown"&&effect.stepId===previous.partId&&match&&Number.isSafeInteger(Number(match[1]))&&Number(match[1])<previous.generation;
        };
        // Read-only verification must be able to inspect unresolved writes even
        // after its materials change; an active write still blocks replacement.
        const readonlyReconciliation=replaceContextForMaterials&&!replaceContextForRole&&!mutating&&!planWriter&&[OPERATIONS.FINAL_AUDITOR,OPERATIONS.STEP_VERIFIER,OPERATIONS.REPAIR_VERIFIER].includes(op.kind);
        const directRepairMaterialReplacement=replaceContextForMaterials&&!replaceContextForRole&&op.kind===OPERATIONS.REPAIR_EXECUTOR&&flow.fixCycles.some(cycle=>cycle.fixCycleId===op.fixCycleId&&cycle.strategy==='direct'&&cycle.steps.some(step=>step.stepId===op.stepId))&&flow.steps.some(step=>contextKeyFor(OPERATIONS.STEP_EXECUTOR,{stepId:step.stepId})===op.contextKey);
        const priorWriters=new Map();
        const acceptedWriterFor=effect=>{
          if(!directRepairMaterialReplacement||effect.state!=='unknown')return null;
          const match=/^effect:[^:]+:([1-9][0-9]*):[1-9][0-9]*$/u.exec(String(effect.effectId||''));
          if(!match||!Number.isSafeInteger(Number(match[1])))return null;
          return [...(current.state.completedParts||[])].reverse().find(part=>part.contextKey===op.contextKey&&part.partId===effect.stepId&&['LW:step-executor','LW:repair-executor'].includes(part.contractId)&&['step-executor','repair-executor'].includes(part.role)&&part.threadId&&part.turnId&&Number.isSafeInteger(part.generation)&&Number(match[1])<part.generation)||null;
        };
        for(const effect of pendingEffects){const writer=acceptedWriterFor(effect);if(writer)priorWriters.set(writer.threadId,writer);}
        if(!knownTransition||!savedContextRecord.materialSetHash||!previous?.turnId||previous.role!==savedContextRecord.kind||previous.contextKey!==op.contextKey||pendingEffects.some(effect=>!(readonlyReconciliation&&effect.state==="unknown")&&!earlierOwnedUnknown(effect)&&!acceptedWriterFor(effect))||typeof this.chatService.assertManagedContextReplaceable!=="function")throw Object.assign(new Error("Previous managed context ownership or effects are not confirmed."),{code:"MANAGED_CONTEXT_REPLACEMENT_UNCONFIRMED"});
        if(pendingEffects.length)promptPayload.interruption={...(promptPayload.interruption||{}),mustInspectActualProjectBeforeChanging:true,targets:[...new Set([...(promptPayload.interruption?.targets||[]),...pendingEffects.map(effect=>effect.target)])]};
        await this.chatService.assertManagedContextReplaceable({projectRoot,threadId:savedContextRecord.contextId,taskId:current.task.taskId,role:savedContextRecord.kind,expectedTurnId:previous.turnId});
        for(const writer of priorWriters.values())if(writer.threadId!==savedContextRecord.contextId)await this.chatService.assertManagedContextReplaceable({projectRoot,threadId:writer.threadId,taskId:current.task.taskId,role:writer.role,expectedTurnId:writer.turnId});
        const latest=await this.store.getTask(projectRoot,current.task.taskId);this.assertDispatchCheckpoint(latest?.state,current.state);
      }
      const contextRecord=replaceContextForRole||replaceContextForMaterials?null:savedContextRecord;
      const requireVisualEvidence=op.kind===OPERATIONS.FINAL_AUDITOR&&flow.visualVerificationMode!=="off"&&Boolean(payload.verificationUnit?.requires_visual_evidence||(payload.verificationUnit?.checks||[]).some(check=>check?.requires_visual_evidence));
      const planned=mutating?(claimed.claims||[]).filter(claim=>["write","exclusive"].includes(claim.mode)).map((claim,index)=>createFileEffect({effectId:`effect:${op.operationId}:${generation}:${index+1}`,target:claim.value||"project",stepId:op.stepId})):[];
      await this.store.updateState(projectRoot,current.task.taskId,state=>{this.assertDispatchCheckpoint(state,current.state);return this.lightweightStatePatch({...state,dispatchGeneration:generation,activePart:{partId:op.stepId||op.auditId||op.kind,kind:op.kind,planRevision:state.planRevision||null},partSnapshot:{taskId:current.task.taskId,runId:current.task.selectedRunId,partId:op.stepId||op.auditId||op.kind,generation,mutating,modelProfile:route,settingsRevision,accessMode:executionAccessMode,operationKind:op.kind,coordinationClaims:claimed.claims||[]},activeTurnId:`starting-${generation}`,lastObservedAt:null,fileEffects:appendFileEffects(state.fileEffects||[],planned)},runningFlow);});
      this.changed(projectRoot,current.task.taskId);
      let contextId=contextRecord?.contextId||null,appliedInstructionHash=contextRecord?.instructionHash||null,attachmentsForTurn=contextId&&contextRecord?.materialSetHash===roleMaterialSetHash?[]:roleDocuments,modelInvoked=false,lastTurn=null,validationError=null;const nativeTurnReceipts=[];
      const planArtifactPath=planWriter?this.lightweightPlanningArtifactPath(current,op):null;
      if(planArtifactPath)await fs.mkdir(path.dirname(planArtifactPath),{recursive:true});
      const planArtifactBefore=planArtifactPath?await fs.readFile(planArtifactPath,"utf8").catch(error=>error?.code==="ENOENT"?"":Promise.reject(error)):null;
      const heartbeat=this.startLeaseHeartbeat(projectRoot,mutating?(current.state.coordination?.claimLeaseId||claimed.lease?.leaseId||null):null,{taskId:current.task.taskId,runId:current.task.selectedRunId});await heartbeat.ready;
      try{
        const instructionSet=current.task.instructionSet??null;
        const part=readLightweightInstructions(instructionSet);
        const protocolAttemptLimit=op.kind===OPERATIONS.PLAN_AUTHOR?7:2;
        for(let protocolAttempt=0;protocolAttempt<protocolAttemptLimit;protocolAttempt+=1){
          heartbeat.assertActive();
          const sameStepContinuation=Boolean(contextId&&(
            promptPayload.interruption?.mustInspectActualProjectBeforeChanging||
            op.kind===OPERATIONS.STEP_EXECUTOR&&(promptPayload.revisionDefects||[]).length||
            op.kind===OPERATIONS.STEP_VERIFIER&&(promptPayload.revisionDefects||[]).length
          ));
          const text=protocolAttempt===0
            ?(sameStepContinuation?continuationPromptForOperation(op.kind,promptPayload,instructionSet):turnPromptForOperation(op.kind,promptPayload,instructionSet))
            :part("retry",{error:validationError.message});
          const developerInstructions=staticInstructionsForOperation(op.kind,promptPayload,instructionSet);
          const controlPlaneRequired=[OPERATIONS.ANALYSIS,OPERATIONS.PLAN_AUTHOR,OPERATIONS.PLAN_REVIEWER,OPERATIONS.REPAIR_PLANNER,OPERATIONS.REPAIR_PLAN_REVIEWER].includes(op.kind);
          const visualModeAllowsEvidence=flow.visualVerificationMode!=="off";
          const verificationUnitNeedsVisual=visualModeAllowsEvidence&&Boolean(promptPayload.verificationUnit?.requires_visual_evidence||(promptPayload.verificationUnit?.checks||[]).some(check=>check?.requires_visual_evidence));
          const ordinaryAuditMayNeedVisual=op.kind===OPERATIONS.FINAL_AUDITOR&&promptPayload.auditKind==="ordinary"&&flow.visualVerificationMode!=="off";
          const disabledToolNames=flow.visualVerificationMode==="off"||op.kind===OPERATIONS.FINAL_AUDITOR&&!verificationUnitNeedsVisual&&!ordinaryAuditMayNeedVisual?["capture_project_screenshot"]:[];
          lastTurn=await this.sendManagedTurn({instructionScope:"continuous-managed",userRulesLocale:instructionSet?.locale,role:op.role,taskId:current.task.taskId,runId:current.task.selectedRunId,threadId:contextId,isolateThread:!contextId,hiddenContext:true,taskTitle:`${current.task.title} · ${op.role}`,mode:[OPERATIONS.ANALYSIS,OPERATIONS.PLAN_AUTHOR,OPERATIONS.REPAIR_PLANNER].includes(op.kind)?"analysis":REVIEW_OPERATIONS.has(op.kind)?"verification":"implementation",text,displayText:promptPayload.expected,developerInstructions,appliedInstructionHash,outputSchema:schemaForOperation(op.kind),statusOnly:false,workflowPlanPath:planArtifactPath,disabledToolNames,modelId:route.modelId,reasoningEffort:route.reasoningEffort,accessMode:executionAccessMode,projectRoot,workingDirectory:planWriter?path.dirname(planArtifactPath):current.task.projectRoot,...(controlPlaneRequired?{controlPlaneRoot:current.paths.store}:{}),attachments:attachmentsForTurn,readableAttachments:roleDocuments,agentMode:current.task.settingsBaseline.agentMode||"solo",applyProjectRulesToSmartMemory:current.task.settingsBaseline.applyProjectRulesToSmartMemory===true,
            onStarting:async()=>{const latest=await this.store.getTask(projectRoot,current.task.taskId);this.assertDispatchCheckpoint(latest?.state,{...current.state,dispatchGeneration:generation},{starting:true});},
            onThreadSelected:async selected=>{contextId=selected;const latest=await this.store.getTask(projectRoot,current.task.taskId);if(latest?.state.dispatchGeneration===generation)await this.store.updateState(projectRoot,current.task.taskId,state=>{this.assertDispatchCheckpoint(state,{...current.state,dispatchGeneration:generation},{starting:true});return {...state,workerContexts:{...state.workerContexts,[op.contextKey]:{contextId:selected,kind:op.role,createdAt:contextRecord?.createdAt||timestamp(),replacementOf:savedContextRecord?.contextId||null,instructionHash:null,materialSetHash:null,lastOperationKind:op.kind,lastPartId:op.stepId||op.auditId||null}}};});},
            onInstructionApplied:async ({hash})=>{appliedInstructionHash=hash;const latest=await this.store.getTask(projectRoot,current.task.taskId);if(latest?.state.dispatchGeneration===generation)await this.store.updateState(projectRoot,current.task.taskId,state=>{this.assertDispatchCheckpoint(state,{...current.state,dispatchGeneration:generation},{starting:true});const existing=state.workerContexts?.[op.contextKey]||{};return {...state,workerContexts:{...state.workerContexts,[op.contextKey]:{...existing,instructionHash:hash}}};});},
             onStarted:async turnId=>{
               modelInvoked=true;
               const latest=await this.store.getTask(projectRoot,current.task.taskId);
               if(latest?.state.dispatchGeneration!==generation)return false;
               await this.store.updateState(projectRoot,current.task.taskId,state=>{this.assertDispatchCheckpoint(state,{...current.state,dispatchGeneration:generation},{starting:true});const existing=state.workerContexts?.[op.contextKey]||{},effectPrefix=`effect:${op.operationId}:${generation}:`;return {...state,activeTurnId:turnId,lastObservedAt:timestamp(),fileEffects:transitionFileEffects(state.fileEffects||[],"started",effect=>String(effect.effectId||"").startsWith(effectPrefix)).map(effect=>String(effect.effectId||"").startsWith(effectPrefix)?{...effect,nativeTurn:{runId:state.runId,operationId:op.operationId,generation,contextKey:op.contextKey,threadId:contextId,turnId}}:effect),workerContexts:{...state.workerContexts,[op.contextKey]:{...existing,materialSetHash:roleMaterialSetHash,lastOperationKind:op.kind,lastPartId:op.stepId||op.auditId||null}}};});
               await this.store.markTaskRunning(projectRoot,current.task.taskId).catch(()=>null);
               return true;
             }
          });
          nativeTurnReceipts.push({threadId:lastTurn.threadId,turnId:lastTurn.turnId,modelId:lastTurn.modelId??null,reasoningEffort:lastTurn.reasoningEffort??null});
          appliedInstructionHash=lastTurn.staticInstructionHash||appliedInstructionHash;
          attachmentsForTurn=[];
          try{
            const normalizedAuthorResult=AUTHOR_OPERATIONS.has(op.kind)?validateAuthorResult(lastTurn.structuredOutput):null;
            if(!normalizedAuthorResult)validateReviewResult(lastTurn.structuredOutput,{projectRoot:current.task.projectRoot,requireVisualEvidence,finalAudit:op.kind===OPERATIONS.FINAL_AUDITOR,visualVerificationMode:flow.visualVerificationMode});
            if(planWriter&&normalizedAuthorResult?.status==="completed")await this.validateLightweightPlanArtifact(await this.store.getTask(projectRoot,current.task.taskId),op.kind);
            validationError=null;break;
          }catch(error){validationError=error;if(protocolAttempt+1===protocolAttemptLimit)throw Object.assign(new Error(`Роль ${op.role} не вернула технически полный результат после ${protocolAttemptLimit} попыток: ${error.message}`),{code:"LIGHTWEIGHT_PROTOCOL_ERROR"});}
        }
        heartbeat.assertActive();const latest=await this.store.getTask(projectRoot,current.task.taskId);if(!latest||latest.state.dispatchGeneration!==generation)return {accepted:false};
        if(op.kind===OPERATIONS.FINAL_AUDITOR){const after=await executionLoop.fingerprintProjectRoot(current.task.projectRoot);if(after.rootHash!==auditRootHash){await this.retryCurrentLightweightAudit(projectRoot,latest,after.rootHash,"candidate-changed-during-auditor");return {accepted:true,retryOnly:true};}}
        const planArtifactAfter=planArtifactPath?await fs.readFile(planArtifactPath,"utf8").catch(error=>error?.code==="ENOENT"?"":Promise.reject(error)):null,effectiveChanged=lightweightChanged(lastTurn)||(planWriter&&planArtifactAfter!==planArtifactBefore);
        const transitionId=stableId("transition");
        await this.store.updateState(projectRoot,current.task.taskId,state=>{this.assertDispatchCheckpoint(state,{...current.state,dispatchGeneration:generation},{starting:true});const effectPrefix=`effect:${op.operationId}:${generation}:`;return {...state,activeTurnId:null,lastObservedAt:null,acceptedTurnCheckpoint:lastTurn.turnId,retry:{consecutiveFailures:0,attempt:0,nextAt:null},fileEffects:transitionFileEffects(state.fileEffects||[],effectiveChanged?"committed":"rejected",effect=>String(effect.effectId||"").startsWith(effectPrefix)),completedParts:[...(state.completedParts||[]),{partId:op.stepId||op.auditId||op.kind,contractId:`LW:${op.kind}`,operationId:op.operationId,generation,role:op.role,contextKey:op.contextKey,threadId:lastTurn.threadId,turnId:lastTurn.turnId,usageCollectionVersion:1,nativeTurnReceipts:clone(nativeTurnReceipts),...(op.kind===OPERATIONS.FINAL_AUDITOR?{candidateVersion:flow.candidateVersion,candidateRootHash:auditRootHash}:{}),settingsRevision,modelProfile:clone(route),actualModelProfile:{modelId:lastTurn.modelId??null,reasoningEffort:lastTurn.reasoningEffort??null},accessMode:executionAccessMode,promptVersions:{instructionHash:appliedInstructionHash||null},summary:lastTurn.structuredOutput?.summary||lastTurn.structuredOutput?.verdict||"completed",changed:effectiveChanged,evidence:clone(lastTurn.structuredOutput?.evidence||[]),receipts:compactActivityReceipts(lastTurn,current.task.projectRoot),contextCompacted:lastTurn.contextCompacted===true,completedAt:timestamp()}],pendingTransition:{schemaVersion:"PendingTransition.v1",transitionId,operation:clone(op),result:clone(lastTurn.structuredOutput),changed:Boolean(effectiveChanged),generation,turnId:lastTurn.turnId,usage:clone(lastTurn.usage||null),status:"pending",attempt:0,nextAttemptAt:null,lastError:null,createdAt:timestamp(),updatedAt:timestamp()}};});
        await this.event(projectRoot,{type:"workflow.lightweight.operation.completed",taskId:current.task.taskId,runId:current.task.selectedRunId,operationKind:op.kind,stepId:op.stepId,auditId:op.auditId,generation,turnId:lastTurn.turnId,usage:lastTurn.usage||null,contextCompacted:lastTurn.contextCompacted===true});
        return {accepted:true,operation:op,result:lastTurn.structuredOutput,changed:effectiveChanged,generation,turn:lastTurn,transitionId};
      }catch(error){
        return this.handleLightweightOperationFailure(projectRoot,current.task.taskId,{op,generation,modelInvoked,mutating},error);
      }finally{await heartbeat.stop();}
    }catch(error){
      return this.handleLightweightOperationFailure(projectRoot,initial.task.taskId,{op:initial.state.lightweightFlow?.current||null,generation:null,modelInvoked:false,mutating:false},error);
    }finally{releaseCapacity();}
  }

  async handleLightweightOperationFailure(projectRoot,taskId,{op=null,generation=null,modelInvoked=false,mutating=false}={},error){
    try {
    const latest=await this.store.getTask(projectRoot,taskId);
    if(!latest||error?.code==="CONTROL_STATE_CHANGED"||latest.state.lightweightFlow?.taskState!=="running"||(generation!==null&&latest.state.dispatchGeneration!==generation))return {accepted:false};
    const failedFlow=clone(latest.state.lightweightFlow),operation=op||failedFlow.current,decision=classifyFailure(error),attempt=Number(latest.state.retry?.attempt||0)+1;
    const unknownEffects=modelInvoked&&mutating?(latest.state.fileEffects||[]).map(effect=>effect.stepId===operation?.stepId?{...effect,state:"unknown",evidence:[{message:String(error.message||error)}]}:effect):latest.state.fileEffects;
    if(decision.retryable&&attempt<=MAX_AUTOMATIC_OPERATION_RETRIES){
      const delay=retryDelay(decision,attempt,{maxMs:10_000}),nextAt=new Date(Date.now()+delay).toISOString();
      failedFlow.current.status="pending";failedFlow.current.updatedAt=timestamp();
      await this.store.updateState(projectRoot,taskId,state=>{if(state.runId!==latest.state.runId||state.dispatchGeneration!==latest.state.dispatchGeneration||state.lightweightFlow?.taskState!=="running")throw Object.assign(new Error("Managed failure checkpoint changed."),{code:"CONTROL_STATE_CHANGED"});return this.lightweightStatePatch({...state,activeTurnId:null,activePart:null,partSnapshot:null,fileEffects:unknownEffects,retry:{consecutiveFailures:attempt,attempt,nextAt}},failedFlow,{clearActive:true});});
      await this.event(projectRoot,{type:"workflow.lightweight.operation.retry",taskId,operationKind:operation?.kind||null,attempt,maxAttempts:MAX_AUTOMATIC_OPERATION_RETRIES,delay,nextAt,class:decision.class});
      this.changed(projectRoot,taskId);this.scheduleTransitionRetry(projectRoot,taskId,delay);return {accepted:false,retryScheduled:true};
    }
    const exhausted=decision.retryable&&attempt>MAX_AUTOMATIC_OPERATION_RETRIES;
    const reason=exhausted?`Автоматическое восстановление остановлено после ${MAX_AUTOMATIC_OPERATION_RETRIES} неудачных повторов. ${String(error.message||error)}`:String(error.message||error);
    failedFlow.taskState="paused";failedFlow.current.status="paused";failedFlow.pause={reason,code:String(error?.code||"")||null,class:decision.class,operation:clone(failedFlow.current),canResume:true,pausedAt:timestamp()};
    await this.store.updateState(projectRoot,taskId,state=>{if(state.runId!==latest.state.runId||state.dispatchGeneration!==latest.state.dispatchGeneration||state.lightweightFlow?.taskState!=="running")throw Object.assign(new Error("Managed failure checkpoint changed."),{code:"CONTROL_STATE_CHANGED"});return this.lightweightStatePatch({...state,activeTurnId:null,fileEffects:unknownEffects,retry:{consecutiveFailures:attempt,attempt,nextAt:null}},failedFlow,{clearActive:true});});
    await this.event(projectRoot,{type:"workflow.lightweight.operation.paused",taskId,operationKind:operation?.kind||null,code:error.code||null,class:decision.class,attempt,exhausted,message:String(error.message||error)});this.changed(projectRoot,taskId);return {accepted:false,error};
    } catch (failure) {
      if (failure?.code === "CONTROL_STATE_CHANGED") return {accepted: false};
      throw failure;
    }
  }

  async acceptLightweightOutcome(projectRoot, taskId, outcome) {
    let current=await this.store.getTask(projectRoot,taskId);if(!current)return null;
    if(current.state.lightweightFlow?.taskState!=="running")return current;
    const acceptedGeneration=current.state.dispatchGeneration,acceptedRunId=current.state.runId;
    const op=outcome.operation,unknownFileEffects=(current.state.fileEffects||[]).some(effect=>effect.state==="unknown"),lastFinalAuditPass=op.kind===OPERATIONS.FINAL_AUDITOR&&outcome.result.verdict==="pass"&&(current.state.lightweightFlow.audits||[]).every(audit=>audit.auditId===op.auditId||audit.status==="pass"),reconcilesUnknownFileEffects=outcome.result.verdict==="pass"&&([OPERATIONS.STEP_VERIFIER,OPERATIONS.REPAIR_VERIFIER].includes(op.kind)||lastFinalAuditPass),meta={changed:outcome.changed,projectRoot:current.task.projectRoot,hasUnknownFileEffects:unknownFileEffects&&!reconcilesUnknownFileEffects};let effectiveOutcome=outcome,localPlanRejection=null;
    if(op.kind===OPERATIONS.PLAN_REVIEWER&&outcome.result.verdict==="pass"){
      const stage=op.planningStage||current.state.lightweightFlow.plan.stage||"map",requirements=current.task.requirements.revisions.at(-1)?.items||[];
      try{
        if(stage==="map"){
          const value=validateJsonPlanArtifact(JSON.parse(await fs.readFile(current.paths.plan,"utf8")),{file:current.paths.plan});for(const item of value.coverage||[])this.validateGeneratedReferences(current,item.technical_references||[],`Покрытие требования ${item.requirement}`);meta.planGroups=value.groups;
        }else if(stage==="group"){
          const file=jsonGroupPath(current.paths.plan,op.groupNumber),value=validateJsonPlanArtifact(JSON.parse(await fs.readFile(file,"utf8")),{file}),expected=current.state.lightweightFlow.plan.groups.find(group=>Number(group.number)===Number(op.groupNumber));if(Number(value.group_number)!==Number(op.groupNumber)||!expected||value.title!==expected.title||value.purpose!==expected.purpose)throw Object.assign(new Error(`Группа ${op.groupNumber} не соответствует принятой карте PLAN.json.`),{code:"INVALID_PLAN"});
        }else if(stage==="whole"){
          const dag=await this.plan.dag(current.paths.plan,{strict:true});this.validateGeneratedPlanGrounds(current,dag);meta.steps=dag.leaves.map(step=>({stepId:step.id,title:step.title,text:step.text,dependencies:step.dependencies||[],groupNumber:step.groupNumber,groupDocument:step.groupDocument}));
          if(!current.state.lightweightFlow.useVerificationPlan){const published=await this.store.publishPlanRevision(projectRoot,taskId,await this.plan.read(current.paths.plan),{expectedRunRevision:current.state.revision,plan:this.plan,transitionId:outcome.transitionId,validationOptions:{requirementIds:requirements.map(item=>item.id).filter(Boolean),sourceIds:current.task.sourceSet.members.filter(item=>!item.removedAt&&item.role==="required").map(item=>item.sourceId),foundation:current.state.foundation||null,semantic:true}});current=await this.store.getTask(projectRoot,taskId);meta.planRevision=published.revision;}
        }else if(stage==="verification"){
          const value=validateJsonPlanArtifact(JSON.parse(await fs.readFile(current.paths.verificationPlan,"utf8")),{file:current.paths.verificationPlan});this.validateVerificationPlanCapabilities(value);for(const check of value.checks||[])this.validateGeneratedReferences(current,check.technical_references||[],`Пункт проверки ${check.number}`);meta.verificationChecks=value.checks||[];
          if(current.state.lightweightFlow.usePlan){const dag=await this.plan.dag(current.paths.plan,{strict:true});this.validateGeneratedPlanGrounds(current,dag);meta.steps=dag.leaves.map(step=>({stepId:step.id,title:step.title,text:step.text,dependencies:step.dependencies||[],groupNumber:step.groupNumber,groupDocument:step.groupDocument}));const published=await this.store.publishPlanRevision(projectRoot,taskId,await this.plan.read(current.paths.plan),{expectedRunRevision:current.state.revision,plan:this.plan,transitionId:outcome.transitionId,validationOptions:{requirementIds:requirements.map(item=>item.id).filter(Boolean),sourceIds:current.task.sourceSet.members.filter(item=>!item.removedAt&&item.role==="required").map(item=>item.sourceId),foundation:current.state.foundation||null,semantic:true}});current=await this.store.getTask(projectRoot,taskId);meta.planRevision=published.revision;}
        }else throw Object.assign(new Error(`Неизвестная стадия JSON-плана: ${stage}.`),{code:"INVALID_PLAN"});
        if(meta.planRevision&&current.state.planBinding?.source==="generated"){
          const fingerprint=await this.generatedPlanFingerprint(current),binding={...current.state.planBinding,...fingerprint,revision:meta.planRevision,acceptedAt:timestamp()};
          await this.store.updateState(projectRoot,taskId,state=>{if(state.runId!==acceptedRunId||state.dispatchGeneration!==acceptedGeneration||state.lightweightFlow?.taskState!=="running"||state.lightweightFlow.current?.operationId!==op.operationId)throw Object.assign(new Error("Managed plan binding stopped before commit."),{code:"CONTROL_STATE_CHANGED"});return {...state,planBinding:binding};});current=await this.store.getTask(projectRoot,taskId);meta.planBinding=binding;
        }
      }catch(error){
        if(!["INVALID_PLAN","ENOENT","SyntaxError"].includes(String(error?.code||error?.name||"")))throw error;
        localPlanRejection={basis:"Кодовая проверка PlanContract",problem:String(error.message||error),expected:"Исправить и заново опубликовать полный план так, чтобы каждый шаг ссылался на действующее адресуемое основание и проходил PlanContract.",evidence:"Backend отклонил план на границе публикации принятой ревизии.",scope:{kind:"project",value:"основной план"},severity:"blocking"};
        effectiveOutcome={...outcome,result:{verdict:"revise",issues:[localPlanRejection],reason:""}};
      }
    }
    if(op.kind===OPERATIONS.REPAIR_PLAN_REVIEWER&&outcome.result.verdict==="pass"){
      const file=this.lightweightRepairPlanPath(current,op.fixCycleId),dag=await this.plan.dag(file,{strict:false});meta.steps=dag.leaves.map(step=>({stepId:step.id,title:step.title,text:step.text,dependencies:step.dependencies||[],coveredDefectIds:defectIdsFromStep(step)}));
    }
    const latestFlow=current.state.lightweightFlow;if(meta.planBinding)latestFlow.planBinding=clone(meta.planBinding);const result=AUTHOR_OPERATIONS.has(op.kind)?applyAuthorResult(latestFlow,effectiveOutcome.result,meta):applyReviewResult(latestFlow,effectiveOutcome.result,meta);let nextFlow=result.flow,humanGate=null;
    if(nextFlow.taskState==="completed"&&current.task.settingsBaseline.verificationParticipation==="user_ai"){
      const key=`result-candidate-${nextFlow.candidateVersion}`;
      const previousDecision=current.state.humanCheckResults?.[key];
      if(!previousDecision||previousDecision.status==="commented"){
        const check={key,title:"Проверка итога пользователем",action:"Проверьте готовый результат. Если есть замечание, опишите его — задача вернётся к исправлению.",expected:"Результат соответствует поручению и работает в реальном сценарии."};
        nextFlow={...nextFlow,taskState:"paused",pause:{reason:"human-check",operation:clone(nextFlow.current),canResume:false,pausedAt:timestamp()},current:{...nextFlow.current,status:"paused",updatedAt:timestamp()},updatedAt:timestamp()};
        humanGate={pendingHumanChecks:[check],activeHumanCheck:check};
      }
    }
    const resetContextKey=result.directive==="replace-context"?nextFlow.current.contextKey:null;
    await this.store.updateState(projectRoot,taskId,state=>{
      if(state.runId!==acceptedRunId||state.dispatchGeneration!==acceptedGeneration||state.lightweightFlow?.taskState!=="running")throw Object.assign(new Error("Managed transition stopped before commit."),{code:"CONTROL_STATE_CHANGED"});
      const workerContexts={...(state.workerContexts||{})};if(resetContextKey)delete workerContexts[resetContextKey];
      if(state.pendingTransition?.transitionId!==outcome.transitionId)throw Object.assign(new Error("Pending transition binding changed before commit."),{code:"STALE_TRANSITION"});
      const verifierAccepted=[OPERATIONS.STEP_VERIFIER,OPERATIONS.REPAIR_VERIFIER].includes(op.kind)&&effectiveOutcome.result.verdict==="pass",finalAuditAccepted=lastFinalAuditPass&&effectiveOutcome.result.verdict==="pass",fileEffects=verifierAccepted?transitionFileEffects(state.fileEffects||[],"committed",effect=>effect.stepId===op.stepId&&effect.state==="unknown"):finalAuditAccepted?transitionFileEffects(state.fileEffects||[],"committed",effect=>effect.state==="unknown"):state.fileEffects;
      return this.lightweightStatePatch({...state,...(meta.planBinding?{planBinding:meta.planBinding}:{}),...(humanGate||{}),workerContexts,fileEffects,activePart:null,partSnapshot:null,activeTurnId:null,pendingTransition:null},nextFlow,{clearActive:true});
    });
    const uncheckedImplementationAccepted=op.kind===OPERATIONS.STEP_EXECUTOR&&nextFlow.current?.kind!==OPERATIONS.STEP_VERIFIER;
    if(uncheckedImplementationAccepted||[OPERATIONS.STEP_VERIFIER,OPERATIONS.REPAIR_VERIFIER].includes(op.kind)&&outcome.result.verdict==="pass"||nextFlow.taskState==="completed")await this.releaseLease(projectRoot,await this.store.getTask(projectRoot,taskId));
    if(localPlanRejection)await this.event(projectRoot,{type:"workflow.lightweight.plan.validation-revise",taskId,runId:current.task.selectedRunId,transitionId:outcome.transitionId,code:"INVALID_PLAN",message:localPlanRejection.problem});
    if(nextFlow.taskState==="completed")await this.event(projectRoot,{type:"workflow.completed",taskId,owner:FLOW_OWNER});
    this.changed(projectRoot,taskId);return this.store.getTask(projectRoot,taskId);
  }

  async prepare(projectRoot, current) {
    if (current.state.phase === "analysis" && !current.state.foundation) {
      await this.store.refreshTaskInput(projectRoot,current.task.taskId);
      await this.store.materializeTaskBasis(projectRoot,current.task.taskId);
      await this.resolveFoundation(projectRoot,current.task.taskId);
      current=await this.store.getTask(projectRoot,current.task.taskId);
    }
    const {task, state, paths} = current;
    if (state.recovery?.required) return this.prepared(current, "PC-14", {partId: state.activePart?.partId || `recovery-${state.phase}`, action: "Установить actual result после interruption/failure и безопасно восстановить текущую часть.", contextKey: `recovery:${state.activePart?.partId || state.phase}`, expectedOutcome: "recovery reconciliation"});
    if(state.phase==="analysis"&&state.fixState?.status==="PENDING"){
      const ledger=await this.store.readExecutionLedger(projectRoot,task.taskId),batch=runtimeLedgerRecord((ledger.findingBatches||[]).find(item=>item.batchId===state.fixState.findingBatchRef));
      if(!batch)throw Object.assign(new Error("FINDING_FIX requires a durable complete FindingBatch."),{code:"RECONCILE_REQUIRED"});
      return this.prepared(current,"PC-19",{partId:`finding-fix-${batch.batchId}`,action:"Create the minimal canonical PLAN revision that resolves the complete FindingBatch without returning findings to the old worker.",packageAction:`FINDING_FIX\n${JSON.stringify(batch)}`,contextKey:`finding-fix:${batch.batchId}`,expectedOutcome:"new FIX PLAN revision",findingBatch:batch,mutating:false});
    }
    if (state.phase === "analysis") {
      const stage = Math.max(0, Number(state.analysisStage || 0));
      const contractId = ANALYSIS_CONTRACTS[Math.min(stage, 2)];
      await this.store.refreshTaskInput(projectRoot, task.taskId);
      const action = contractId === "PC-02"
        ? `Прочитай ${current.paths.taskInput} и required SourceSet относительно ${current.task.projectRoot}, исследуй actual state. Вызови publish_workflow_plan с planJson: JSON.stringify(plan); связывай узлы только через key. Затем перечитай ${current.paths.plan} и ответь complete.`
        : `Перечитай ${current.paths.taskInput}, required SourceSet относительно ${current.task.projectRoot} и ${current.paths.plan}. Проверь план по текущему контракту; опубликуй полный итог через publish_workflow_plan с planJson: JSON.stringify(plan), сохрани node key, перечитай ${current.paths.plan} и ответь complete.`;
      return this.prepared(current, contractId, {partId: `analysis-${stage + 1}`, action, contextKey: `analysis:${stage + 1}`, expectedOutcome: "valid plan revision"});
    }
    if (state.phase === "implementation") {
      if (task.settingsBaseline.implementationMode === "whole") {
        const dag=await this.plan.dag(paths.plan,{strict:task.transferRevision>0&&Object.keys(task.documentManifests||{}).length>0});
        const executionSnapshot=await this.ensureExecutionSnapshot(projectRoot,current,dag);
        return this.prepared(current,"PC-06",{partId:"whole-implementation",action:"Execute the active PLAN.",packageAction:"Execute all ready PLAN leaves according to their dependency closure.",contextKey:`whole:${task.selectedRunId}`,expectedOutcome:"whole implementation",executionSnapshot,workType:task.transferRoute==="DIRECT"?"W-DIRECT":"W-EXECUTE",mutating:true,claims:[{kind:"unknown",mode:"write",value:"project"}]});
      }
      if (task.settingsBaseline.implementationMode !== "whole") {
        const strictDag = task.transferRevision > 0 && Object.keys(task.documentManifests || {}).length > 0;
        const dag = await this.plan.dag(paths.plan, {strict: strictDag});
        if (!dag.leaves.length) throw Object.assign(new Error("Active plan has no executable leaves."), {code: "INVALID_TASK"});
        const completed = (state.planSteps || []).filter(item => item.status === "completed").map(item => item.stepId);
        const requested = state.cursor.stepId && dag.leaves.some(node => node.id === state.cursor.stepId) ? state.cursor.stepId : null;
        const step = readyPlanLeaves(dag, completed, requested)[0] || readyPlanLeaves(dag, completed)[0] || null;
        if (!step) {
          if (dag.leaves.every(node => completed.includes(node.id))) return null;
          throw Object.assign(new Error("No PLAN leaf is ready; dependency closure is incomplete."), {code: "DEPENDENCY_BLOCKED"});
        }
        const executionSnapshot = await this.ensureExecutionSnapshot(projectRoot, current, dag);
        const leafContract = `${step.text}\n\nExecution leaf contract:\nResult: ${step.result}\nDependencies: ${step.dependencies.join(", ") || "none"}\nConstraints: ${step.constraints.join("; ")}\nPrescribed Checks: ${step.prescribedChecks.join("; ")}\nCompletion Criterion: ${step.completionCriterion}`;
        const revising=state.localStepLoop?.stepId===step.id&&state.localStepLoop?.status==="REVISE";
        return this.prepared(current, revising||state.postIntersection ? "PC-15" : "PC-05", {partId: step.id, action: revising ? "Revise the current PLAN leaf from its local check evidence." : state.postIntersection ? "Continue the current PLAN leaf." : "Execute the current PLAN leaf.", packageAction: leafContract, contextKey: revising?state.localStepLoop.workerContextKey:`step:${step.id}:${state.stepExecutionGeneration || 1}`, expectedOutcome: step.result || step.title, executionSnapshot, planLeaf: step, workType:revising?"W-REVISE":task.transferRoute==="DIRECT"?"W-DIRECT":"W-EXECUTE", mutating: true, claims: this.claimsForStep(step)});
      }
      if (task.settingsBaseline.implementationMode === "whole") return this.prepared(current, "PC-06", {partId: "whole-implementation", action: "Выполни план.", packageAction:"Выполни весь active plan.", contextKey: `whole:${task.selectedRunId}`, expectedOutcome: "whole implementation", mutating: true, claims: [{kind: "unknown", mode: "write", value: "project"}]});
      const steps = await this.plan.steps(paths.plan);
      if (!steps.length) throw Object.assign(new Error("Active plan не содержит semantic steps."), {code: "INVALID_TASK"});
      const index = state.cursor.stepId ? steps.findIndex(step => step.id === state.cursor.stepId) : 0;
      const step = steps[index < 0 ? 0 : index];
      if (!step) return null;
      return this.prepared(current, state.postIntersection ? "PC-15" : "PC-05", {partId: step.id, action: state.postIntersection?"Продолжи текущий шаг.":"Выполни текущий шаг.",packageAction:step.text, contextKey: `step:${step.id}:${state.stepExecutionGeneration || 1}`, expectedOutcome: step.title, mutating: true, claims: this.claimsForStep(step)});
    }
    if (state.phase === "step-verification") {
      if(state.localStepLoop?.status==="PLAN_CHECK"){
        const steps=await this.plan.steps(paths.plan),step=steps.find(item=>item.id===state.localStepLoop.stepId);
        return this.prepared(current,"PC-20",{partId:state.localStepLoop.stepId,action:"Run the prescribed local PLAN-check read-only against the exact resultVersion.",packageAction:step?.text||"Local PLAN-check",contextKey:`local-check:${state.localStepLoop.stepId}:${state.localStepLoop.resultVersion}`,expectedOutcome:"local PLAN-check",localStepLoop:state.localStepLoop,mutating:false,claims:[]});
      }
      const layer = state.cursor.verificationLayer || "A";
      const contractId = state.recheckFor ? "PC-10" : ({A: "PC-07", B: "PC-08", C: "PC-09"})[layer];
      const steps = await this.plan.steps(paths.plan), step = steps.find(item => item.id === state.cursor.stepId);
      return this.prepared(current, contractId, {partId: state.activeVerificationPartId || state.cursor.stepId, action: state.recheckFor ? "Исправь и проверь снова." : "Проверь текущий шаг.", packageAction:step?.text || "Проверь текущий шаг по active plan.", contextKey: state.stepContextKey, expectedOutcome: `step verification ${layer}`, mutating: true, claims: state.partSnapshot?.coordinationClaims || [{kind: "unknown", mode: "write", value: "project"}]});
    }
    if (state.phase === "final-verification") {
      const stage = executionLoop.FINAL_STAGES.includes(state.cursor.verificationLayer) ? state.cursor.verificationLayer : "SPEC";
      const ledger=await this.store.readExecutionLedger(projectRoot,task.taskId),candidate=runtimeLedgerRecord((ledger.candidateSnapshots||[]).find(item=>item.candidateId===state.candidateSnapshotRef)),pipeline=runtimeLedgerRecord((ledger.finalPipelines||[]).find(item=>item.pipelineId===state.finalTests?.pipelineId));
      if(!candidate||!pipeline){const layer=state.cursor.verificationLayer||"A",contractId=state.recheckFor?"PC-10":({A:"PC-11",B:"PC-12",C:"PC-13"})[layer];return this.prepared(current,contractId,{partId:`final-${layer}`,action:state.recheckFor?"Исправь и проверь снова.":"Проверь итоговый результат.",contextKey:`final:${task.selectedRunId}`,expectedOutcome:`final verification ${layer}`,mutating:true,claims:[{kind:"unknown",mode:"write",value:"project"}]});}
      const liveFingerprint=await executionLoop.fingerprintProjectRoot(current.task.projectRoot);
      if(liveFingerprint.rootHash!==candidate.projectFingerprint.rootHash){await this.store.enterSafeHold(projectRoot,task.taskId,{reason:"candidate-root-changed-before-final-check",evidenceRefs:[candidate.projectFingerprint.rootHash,liveFingerprint.rootHash]});throw Object.assign(new Error("Candidate root changed before final check."),{code:"RECONCILE_REQUIRED"});}
      const attemptId=`checker:${pipeline.pipelineId}:${stage}:${state.dispatchGeneration+1}`,started=executionLoop.beginChecker(pipeline,{candidate,stage,attemptId,risk:{availableProfiles:["NORMAL","HIGH","CRITICAL"]}});
      if(started.status==="BLOCKED"){await this.store.updateState(projectRoot,task.taskId,value=>({...value,phase:"needs-attention",resumePhase:"final-verification",runStatus:"BLOCKED",error:{class:"checker-profile-unavailable",retryable:false,evidence:[{kind:"risk-profile",message:`Required ${started.checkers[started.currentIndex].riskProfile.requiredClass} checker profile is unavailable.`}]}}));return null;}
      await this.store.updateExecutionLedger(projectRoot,task.taskId,value=>({...value,finalPipelines:(value.finalPipelines||[]).map(item=>item.pipelineId===started.pipelineId?started:item)}));
      const contractId=FINAL_STAGE_CONTRACT[stage];
      return this.prepared(current, contractId, {partId: `final-${stage.toLowerCase()}`, action: `Run fresh read-only ${stage} checker against the exact CandidateSnapshot.`, contextKey: `final:${pipeline.pipelineId}:${stage}:${attemptId}`, expectedOutcome: `final verification ${stage}`, finalStage:stage,finalCheckerAttemptId:attemptId,candidateSnapshot:candidate,pipelineId:pipeline.pipelineId, mutating: false, claims: []});
    }
    if (state.phase === "named-verification") return this.prepared(current, state.recheckFor ? "PC-10" : "PC-18", {partId: state.namedVerification.id, action: state.namedVerification.scope, contextKey: `named:${state.namedVerification.id}`, expectedOutcome: state.namedVerification.expectedResult, savedResumeCheckpoint:state.namedVerification.savedResumeCheckpoint,mutating: true, claims: state.namedVerification.claims || [{kind: "unknown", mode: "write", value: "project"}]});
    return null;
  }

  prepared(current, contractId, spec) {
    const settingsRevision = current.task.settingsHistory.at(-1)?.revision || 1;
    const evidenceRetry=current.state.evidenceRetryReason?{attempt:Number(current.state.evidenceRetryAttempts||0),reason:String(current.state.evidenceRetryReason),instruction:"Выполни фактическую работу: исправь результат текущей части по указанной ошибке и проверь его."}:null;
    const baseAction=current.state.continuationRequested&&contractId!=="PC-14"&&!PLAN_WRITING_CONTRACTS.has(contractId)?"Продолжи.":spec.action;
    const action=evidenceRetry?`${evidenceRetry.instruction} ${baseAction}`:baseAction;
    const allowedTools = PLAN_WRITING_CONTRACTS.has(contractId)
      ? "product-read-only; publish_workflow_plan writes exact PartPackage.plan.path"
      : spec.mutating ? "scoped-write" : "read-only";
    const partPackage = {taskId: current.task.taskId, runId: current.task.selectedRunId, transfer:{projectId:current.task.projectId,thinkerWorkspaceId:current.task.thinkerWorkspaceId,ideaLineageId:current.task.ideaLineageId,transferRevision:current.task.transferRevision,route:current.task.transferRoute}, execution:spec.executionSnapshot?{snapshotHash:spec.executionSnapshot.snapshotHash,planLeaf:spec.planLeaf||null,documentBindings:spec.executionSnapshot.documentBindings,baseline:spec.executionSnapshot.baseline}:null, partId: spec.partId, generation: current.state.dispatchGeneration + 1, phase: current.state.phase, workspaceRoot:current.task.projectRoot, requirementsRevision: current.task.requirements.activeRevision, sourceSetRevision: current.task.sourceSet.revision, planRevision: current.state.planRevision || null, settingsRevision, requirements: current.task.requirements.revisions.at(-1)?.items || [], sourceSet: current.task.sourceSet.members.filter(item => !item.removedAt), foundation:foundationPackage(current), plan: {path: current.paths.plan, activePart:spec.packageAction||spec.action, decompositionMode:current.task.settingsBaseline.planDecompositionMode||"standard"}, verificationPolicy:{stepCheckEnabled:Boolean(current.task.settingsBaseline.stepCheckEnabled),finalChecks:finalCheckStages(current.task.settingsBaseline),plannerChecksEnabled:Boolean(current.task.settingsBaseline.plannerChecksEnabled),participation:current.task.settingsBaseline.verificationParticipation||"ai"}, invariants: ["preserve unrelated user changes", "no implicit source snapshots", "orchestrator owns lifecycle", "foundation references guide navigation but never restrict relevant source reading"], actualResult: {checkpoint:compactCheckpoint(current.state,path.join(current.paths.events,"workflow.jsonl")), recovery: current.state.recovery, postIntersection: current.state.postIntersection || null}, continuation: {expectedOutcome: spec.expectedOutcome, resumePhase: current.state.resumePhase,savedResumeCheckpoint:spec.savedResumeCheckpoint||null,evidenceRetry}, coordination: {claims: spec.claims || [], waitingFor: current.state.coordination.waitingFor, scopeExpansion:current.state.coordination.expansionRequired||null}, allowedTools, outputSchema: this.promptRegistry.descriptor(contractId).schema};
    if(spec.candidateSnapshot)partPackage.execution={candidateSnapshot:spec.candidateSnapshot,pipelineId:spec.pipelineId,checkerStage:spec.finalStage};
    if(spec.workType)partPackage.workType=spec.workType;
    const route = routeFor(current.task, contractId, current.state.phase);
    const assembled = this.promptRegistry.assemble({phaseContractId: contractId, partPackage, modelProfile: route, toolProfile: this.promptRegistry.descriptor(contractId).tools,phaseInstructionSet:current.task.phaseInstructionSet});
    return {...spec,action, contractId, route, partPackage, assembled, mode: modeForContract(contractId)};
  }

  async resolveFoundation(projectRoot, taskId, {persist = true} = {}) {
    const before = await this.store.getTask(projectRoot, taskId);
    const hasRequiredDirect = before.task.sourceSet.members.some(source => source.role === "required" && !source.removedAt && !source.unresolvedReason);
    if (!hasRequiredDirect) await this.store.materializeTaskBasis(projectRoot, taskId);
    else await this.store.materializeTaskAddendum(projectRoot, taskId);
    const descriptor = await this.store.foundationDescriptor(projectRoot, taskId, {refreshInput: true});
    const usableDirect = descriptor.directSources.filter(source => source.role === "required" && !source.unresolvedReason);
    if (descriptor.basis.exists && descriptor.addendum.exists) {
      const error = new Error("Анализ создал одновременно task-basis.md и task-addendum.md. Нужен один минимальный режим основания.");
      error.code = "INVALID_TASK";
      throw error;
    }
    if (descriptor.mode === "addendum" && !usableDirect.length) {
      const error = new Error("task-addendum.md допустим только вместе с существующим required source документа идеи.");
      error.code = "INVALID_TASK";
      throw error;
    }
    if (descriptor.mode === "pending") {
      const error = new Error("Для chat-only задачи анализ обязан создать task-basis.md.");
      error.code = "INVALID_TASK";
      throw error;
    }
    const refs = [
      ...usableDirect.map(source => ({kind: "source", sourceId: source.sourceId, locator: source.locator})),
      ...(descriptor.mode === "basis" ? [{kind: "basis", path: descriptor.basis.path}] : []),
      ...(descriptor.mode === "addendum" ? [{kind: "addendum", path: descriptor.addendum.path}] : [])
    ];
    const foundation = {
      mode: descriptor.mode,
      refs,
      taskInputPath: descriptor.taskInput.path,
      sourceSetRevision: (await this.store.getTask(projectRoot, taskId)).task.sourceSet.revision,
      updatedAt: timestamp()
    };
    if (persist) {
      const current = await this.store.getTask(projectRoot, taskId);
      const previous = current.state.foundation || null;
      const stablePrevious = previous ? {...previous, updatedAt: undefined} : null;
      const stableNext = {...foundation, updatedAt: undefined};
      if (JSON.stringify(stablePrevious) !== JSON.stringify(stableNext)) await this.store.updateState(projectRoot, taskId, state => ({...state, foundation}));
    }
    return foundation;
  }

  claimsForStep(step) {
    const values = targetValuesForStep(step);
    return values.length ? values.map(value => ({kind: /[\\/.]/u.test(value) ? "file" : "component", mode: "write", value, semanticParents: readLineValues(step.text, ["Компоненты", "Semantic parents"])})) : [{kind: "unknown", mode: "write", value: "project"}];
  }

  capacityBucket(projectRoot) {
    const key = path.resolve(projectRoot).toLowerCase();
    if (!this.capacityByProject.has(key)) this.capacityByProject.set(key, {active: 0, waiters: []});
    return this.capacityByProject.get(key);
  }

  async acquireCapacity(projectRoot, taskId) {
    const bucket = this.capacityBucket(projectRoot);
    if (bucket.active < this.maxConcurrentTurns) {
      bucket.active += 1;
      return () => this.releaseCapacity(projectRoot);
    }
    let resolveSlot;
    const slot = new Promise(resolve => { resolveSlot = resolve; });
    const waiter = {taskId, waitingSince: timestamp(), resolve: resolveSlot};
    bucket.waiters.push(waiter);
    await this.store.updateState(projectRoot, taskId, state => ({...state, coordination: {...state.coordination, capacityWait: {waitingSince: waiter.waitingSince, position: bucket.waiters.findIndex(item => item === waiter) + 1}}}));
    this.changed(projectRoot, taskId);
    await slot;
    const current = await this.store.getTask(projectRoot, taskId);
    if (current) await this.store.updateState(projectRoot, taskId, state => ({...state, coordination: {...state.coordination, capacityWait: null}}));
    this.changed(projectRoot, taskId);
    return () => this.releaseCapacity(projectRoot);
  }

  releaseCapacity(projectRoot) {
    const bucket = this.capacityBucket(projectRoot);
    bucket.active = Math.max(0, bucket.active - 1);
    while (bucket.active < this.maxConcurrentTurns && bucket.waiters.length) {
      const waiter = bucket.waiters.shift();
      bucket.active += 1;
      waiter.resolve();
    }
  }

  async acquireClaims(projectRoot, current, prepared) {
    if (!prepared.mutating) return {acquired: true, lease: null, claims: []};
    const expansion=current.state.coordination.expansionRequired||null,existingLeaseId=current.state.coordination.claimLeaseId||null;
    if (existingLeaseId&&!expansion) {
      try {
        const renewed=await this.coordinator(projectRoot).renew(existingLeaseId,{taskId:current.task.taskId,runId:current.task.selectedRunId});
        return {acquired:true,lease:renewed.lease,claims:current.state.partSnapshot?.coordinationClaims||prepared.claims||[]};
      } catch(error) {
        await this.store.enterSafeHold(projectRoot,current.task.taskId,{reason:"mutation-owner-lease-invalid-before-dispatch",evidenceRefs:[existingLeaseId,String(error?.code||"RECONCILE_REQUIRED")]});
        return {acquired:false,reconcileRequired:true};
      }
    }
    const repeatedExpansion=Boolean(expansion&&Number(current.state.coordination.partScopeExpansionCount||0)>=3);
    const claims=repeatedExpansion
      ? [{kind:"unknown",mode:"write",value:"project",confidence:"low",reason:"repeated-remap-unbounded-scope"}]
      : await this.freshOverlapClaims(projectRoot,current,prepared);
    if(repeatedExpansion)await this.event(projectRoot,{type:"workflow.coordination.project-fallback",taskId:current.task.taskId,runId:current.task.selectedRunId,partId:prepared.partId,reason:"repeated-remap"});
    const coordinator=this.coordinator(projectRoot);
    const result = existingLeaseId&&expansion
      ? await coordinator.expand({leaseId:existingLeaseId,taskId:current.task.taskId,runId:current.task.selectedRunId,partId:prepared.partId,claims})
      : await coordinator.acquire({taskId: current.task.taskId, runId: current.task.selectedRunId, partId: prepared.partId, claims});
    if (!result.acquired) {
      await this.store.updateState(projectRoot, current.task.taskId, state => ({...state, resumePhase: state.phase, phase: "waiting-overlap", coordination: {...state.coordination, claimLeaseId:result.releasedPreviousLease?null:state.coordination.claimLeaseId, mapRevision: result.mapRevision, waitingFor: result.blockers, waitingSince:result.waitingSince||state.coordination.waitingSince||timestamp()}}));
      await this.status(projectRoot, current, prepared, {state: "waiting", title: "Ожидание пересечения", detail: result.blockers.map(item => item.partId).join(", ")});
      this.changed(projectRoot, current.task.taskId);
      return result;
    }
    if (result.lease) await this.store.updateState(projectRoot, current.task.taskId, state => ({...state, coordination: {...state.coordination, mapRevision: result.mapRevision, claimLeaseId: result.lease.leaseId, waitingFor: [], expansionRequired:null, scopeExpansionCount:Number(state.coordination.scopeExpansionCount||0)+(expansion?1:0),partScopeExpansionCount:Number(state.coordination.partScopeExpansionCount||0)+(expansion?1:0)}}));
    return {...result,claims:result.claims||result.lease?.claims||claims};
  }

  async freshOverlapClaims(projectRoot,current,prepared){
    const coordinator=this.coordinator(projectRoot),map=await coordinator.map(),otherLeases=(map.leases||[]).filter(item=>!item.releasedAt&&item.taskId!==current.task.taskId);
    const otherTasks=[];
    for(const task of await this.store.listTasks(projectRoot)){if(task.taskId===current.task.taskId)continue;const candidate=await this.store.getTask(projectRoot,task.taskId);if(candidate&&isActivePhase(candidate.state.phase))otherTasks.push({taskId:task.taskId,runId:task.selectedRunId,phase:candidate.state.phase,activePart:candidate.state.activePart,sourceSetRevision:task.sourceSet.revision,planRevision:candidate.state.planRevision||null});}
    if(!otherLeases.length&&!otherTasks.length&&!current.state.coordination.expansionRequired)return prepared.claims||[];
    const partPackage={...prepared.partPackage,partId:`overlap:${prepared.partId}`,generation:current.state.dispatchGeneration+1,outputSchema:"OverlapAnalysisResult",candidateClaims:prepared.claims||[],otherTasks,activeLeases:otherLeases.map(item=>({taskId:item.taskId,runId:item.runId,partId:item.partId,claims:item.claims}))};
    const route=routeFor(current.task,"PC-04"),assembled=this.promptRegistry.assemble({phaseContractId:"PC-04",partPackage,modelProfile:route,toolProfile:"overlap-read",phaseInstructionSet:current.task.phaseInstructionSet});
    try{
      const turn=await this.sendManagedTurn({instructionScope:"continuous-managed",role:"overlap-analyzer",userRulesLocale:current.task.phaseInstructionSet?.locale,taskId:current.task.taskId,runId:current.task.selectedRunId,isolateThread:true,hiddenContext:true,taskTitle:`${current.task.title} · overlap`,mode:"analysis",text:"Проведи fresh overlap analysis перед первой mutation этой части.",displayText:"Overlap analysis",developerInstructions:assembled.developerInstructions,outputSchema:assembled.outputSchema,modelId:route.modelId,reasoningEffort:route.reasoningEffort,accessMode:"readOnly",projectRoot,workingDirectory:projectRoot,controlPlaneRoot:current.paths.store,agentMode:"solo"});
      const overlap=this.promptRegistry.validate("PC-04",turn.structuredOutput,turn);
      await this.event(projectRoot,{type:"workflow.overlap.analyzed",taskId:current.task.taskId,runId:current.task.selectedRunId,partId:prepared.partId,claims:(overlap.claims||[]).length});
      return (overlap.claims||[]).length?overlap.claims:(prepared.claims||[]);
    }catch(error){
      await this.event(projectRoot,{type:"workflow.overlap.fallback",taskId:current.task.taskId,partId:prepared.partId,class:classifyFailure(error).class});
      return [{kind:"unknown",mode:"write",value:"project",confidence:"low",reason:"overlap-analysis-unproven"}];
    }
  }

  async runPrepared(projectRoot, initial, prepared) {
    const releaseCapacity = await this.acquireCapacity(projectRoot, initial.task.taskId);
    try {
      const latest = await this.store.getTask(projectRoot, initial.task.taskId);
      const dispatchable = latest && (isActivePhase(latest.state.phase) || ["PC-16","PC-19"].includes(prepared.contractId) && latest.state.phase === "paused");
      if (!dispatchable || latest.state.activeTurnId) return {accepted: false};
      return await this.runPreparedWithCapacity(projectRoot, latest, prepared);
    } finally { releaseCapacity(); }
  }

  async runPreparedWithCapacity(projectRoot, initial, prepared) {
    try { initial=await this.preflightTaskAccess(projectRoot,initial.task.taskId); }
    catch(error){await this.holdForAccessFailure(projectRoot,initial,error);return {accepted:false};}
    if(prepared.mutating&&!['workspaceWrite','fullAccess'].includes(initial.task.accessMode)){
      await this.store.updateState(projectRoot,initial.task.taskId,state=>({...state,phase:"needs-attention",resumePhase:state.phase,error:{class:"access",retryable:false,evidence:[{kind:"access-mode",message:"Для этого шага нужен доступ на запись в проект. Измените режим доступа и продолжите ту же задачу."}]}}));
      this.changed(projectRoot,initial.task.taskId);
      return {accepted:false};
    }
    const claims = await this.acquireClaims(projectRoot, initial, prepared);
    if (!claims.acquired) return {accepted: false};
    if(prepared.mutating){
      const grantedClaims=claims.claims||prepared.claims||[];
      const partPackage={...prepared.partPackage,coordination:{...prepared.partPackage.coordination,claims:grantedClaims,scopeExpansion:null}};
      const assembled=this.promptRegistry.assemble({phaseContractId:prepared.contractId,partPackage,modelProfile:prepared.route,toolProfile:this.promptRegistry.descriptor(prepared.contractId).tools,phaseInstructionSet:current.task.phaseInstructionSet});
      prepared={...prepared,claims:grantedClaims,partPackage,assembled};
    }
    const current = await this.store.getTask(projectRoot, initial.task.taskId);
    const workingRoot = await this.store.workingRoot(projectRoot);
    const generation = current.state.dispatchGeneration + 1;
    const contextRecord = current.state.workerContexts?.[prepared.contextKey] || null;
    const contextId = contextRecord?.contextId || null;
    const recipientRole = productionContracts.roleForContract(prepared.contractId);
    const stage = productionStageForContract(prepared.contractId);
    const sameAssignmentContext = Boolean(contextId && contextRecord?.lastPurposeCode === prepared.contractId && contextRecord?.lastPartId === prepared.partId);
    const reopening = !contextId && (Number(current.state.evidenceContextResets || 0) > 0 || /^fresh-context-/u.test(String(current.state.evidenceRetryReason || "")));
    const activationMode = contextId ? (sameAssignmentContext ? "CONTINUE" : "ACTIVATE") : reopening ? "REOPEN" : "BOOTSTRAP";
    const interaction = ["ADVISOR", "THINKER"].includes(recipientRole) ? {autonomyMode: current.task.settingsBaseline.autonomyMode || "COLLABORATIVE", modeRevision: Number(current.task.settingsBaseline.modeRevision || 0)} : null;
    const productionEntry = this.promptRegistry.resolveProductionEntry({recipientRole, trigger: {purposeCode: prepared.contractId, stage}, mode: activationMode});
    const bootSessionId = `boot:${current.task.selectedRunId}:${current.task.transferRevision}`;
    const assignmentId = `assignment:${current.task.taskId}:${prepared.partId}:${generation}`;
    const attemptId = `attempt:${assignmentId}`;
    const assignmentPackage = productionContracts.createAssignmentPackage({
      assignmentId, taskId: current.task.taskId, runId: current.task.selectedRunId,
      transferRevision: current.task.transferRevision, recipientRole,
      purposeCode: prepared.contractId, stage,
      scopeRef: `scope:${prepared.partId}`, stepId: prepared.planLeaf?.id || (prepared.partId && prepared.partId !== "whole-implementation" ? prepared.partId : null),
      instruction: prepared.action || prepared.expectedOutcome, expectedOutcome: prepared.expectedOutcome,
      baselineRevision: String(prepared.candidateSnapshot?.parentBaselineRevision ?? prepared.executionSnapshot?.baseline?.revision ?? current.state.revision),
      candidateRevision: prepared.candidateSnapshot ? String(prepared.candidateSnapshot.candidateRevision) : prepared.executionSnapshot?.snapshotHash || null,
      references: {roots: [current.task.projectRoot], sourceRefs: (current.task.sourceSet?.members || []).filter(item => !item.removedAt).map(item => `${item.sourceId}@${item.locator?.scheme || "unknown"}:${item.locator?.value || "unresolved"}`), evidenceRefs: [], findingRefs: [], subtreeRefs: []},
      rights: {readRoots: [current.task.projectRoot], writeClaims: (prepared.claims || []).filter(claim => ["write", "exclusive"].includes(claim?.mode)), externalGrant: null, toolProfile: prepared.assembled.versions.toolProfile || "read-only", mutability: prepared.mutating ? "MUTATING" : "READ_ONLY"},
      sideEffectPolicy: {class: prepared.mutating ? "PROJECT_FILES" : "READ_ONLY", ...(prepared.mutating?{preImageRef:prepared.executionSnapshot?.snapshotHash||`baseline:${current.state.revision}`}:{}) , irreversible: false},
      continuation: {contextKey: prepared.contextKey, attemptPolicy: contextId ? "SAME_CONTEXT" : "REPLACEMENT_ALLOWED", replacementOf: null, resumeFrom: current.state.completedParts.at(-1)?.partId || null},
      contractBundle: {role: {id: recipientRole, version: 1}, stage: {id: stage, version: 1}, work: {id: prepared.contractId, version: productionEntry.version}, event: null},
      promptBuild: {mode: activationMode, contextProfileHash: productionContracts.hash({contextId, recipientRole, interaction}), staticBundleHash: productionContracts.hash(prepared.assembled.versions), dynamicBlockHash: productionContracts.hash({action: prepared.action, expectedOutcome: prepared.expectedOutcome}), appliedContractIds: [prepared.contractId]},
      outputSchemaId: "ModelOutput.v1", interaction
    });
    const activation = productionPrompt({entry: productionEntry, assignment: assignmentPackage, mode: activationMode, phaseInstructionSet:current.task.phaseInstructionSet, dynamic: {action: prepared.action, expectedOutcome: prepared.expectedOutcome}, resume: {reason: current.state.evidenceRetryReason || "checkpoint", checkpointRefs: current.state.completedParts.at(-1)?.partId ? [current.state.completedParts.at(-1).partId] : []}});
    const phaseInstructions=require('./phase-instruction-parts');
    const phasePart=phaseInstructions.resolve(current.task.phaseInstructionSet);
    const activationEnvelope = `# ${prepared.contractId}\n${activation.prompt}\n\n# ModelActivationView.v1\n${JSON.stringify(activation.view)}\n\n# ModelOutput.v1 boundary\n${phasePart('activation-boundary')}`;
    const activationInstructions = ["BOOTSTRAP", "REOPEN"].includes(activationMode) ? `${prepared.assembled.developerInstructions}\n\n${activationEnvelope}` : activationMode === "ACTIVATE" ? `# ${prepared.contractId}\n${prepared.assembled.phaseText??this.promptRegistry.descriptor(prepared.contractId).text}\n\n${activationEnvelope}` : activationEnvelope;
    const promptSnapshotId = activation.view.activationHash;
    const invokeKey = productionContracts.hash({taskId: current.task.taskId, runId: current.task.selectedRunId, transferRevision: current.task.transferRevision, partId: prepared.partId, purposeCode: prepared.contractId, scopeRef: assignmentPackage.scopeRef, baselineRevision: assignmentPackage.inputBindings.baselineRevision, candidateRevision: assignmentPackage.inputBindings.candidateRevision, activationHash: activation.view.activationHash});
    const attempt = {schema: "Attempt.v1", attemptId, assignmentId, taskId: current.task.taskId, runId: current.task.selectedRunId, generation, bootSessionId, contextId, invokeKey, promptSnapshotRef: `ledger://promptSnapshots/${promptSnapshotId}`, status: "PREPARED", createdAt: timestamp(), updatedAt: timestamp()};
    const promptSnapshot = {schema: "PromptSnapshot.v1", promptSnapshotId, assignmentId, contractId: productionEntry.contractId, contractVersion: productionEntry.version, staticCoreHash: productionEntry.staticCoreHash, activationHash: activation.view.activationHash, activation: activation.view, builderTrace: {mode: activationMode, appliedContractIds: assignmentPackage.promptBuild.appliedContractIds, contextProfileHash: assignmentPackage.promptBuild.contextProfileHash, staticBundleHash: assignmentPackage.promptBuild.staticBundleHash, dynamicBlockHash: assignmentPackage.promptBuild.dynamicBlockHash}, telemetry: {staticChars: activationMode === "CONTINUE" ? 0 : activationInstructions.length - JSON.stringify(activation.view).length, dynamicChars: activation.view.budget.charsUsed, maxDynamicChars: activation.view.budget.maxChars, observedUsage: null}};
    await this.store.appendExecutionLedger(projectRoot, current.task.taskId, {collection: "assignments", assignmentId, invokeKey, package: assignmentPackage, status: "PREPARED"}, {dedupeKey: `assignment:${assignmentId}`});
    await this.store.appendExecutionLedger(projectRoot, current.task.taskId, {collection: "promptSnapshots", ...promptSnapshot}, {dedupeKey: `prompt:${promptSnapshotId}`});
    await this.store.appendExecutionLedger(projectRoot, current.task.taskId, {collection: "dispatchIntents", intentId: `intent:${assignmentId}`, assignmentId, attemptId, invokeKey, generation, status: "INTENDED"}, {dedupeKey: `intent:${assignmentId}`});
    await this.store.appendExecutionLedger(projectRoot, current.task.taskId, {collection: "attempts", ...attempt}, {dedupeKey: `attempt:${attemptId}`});
    const snapshot = {taskId: current.task.taskId, runId: current.task.selectedRunId, transferRevision:current.task.transferRevision, ideaLineageId:current.task.ideaLineageId, executionSnapshotHash:prepared.executionSnapshot?.snapshotHash||null, partId: prepared.partId, generation, assignmentId, attemptId, bootSessionId, requirementRevision: current.task.requirements.activeRevision, sourceSetRevision: current.task.sourceSet.revision, planRevision: current.state.planRevision || null, settingsRevision: current.task.settingsHistory.at(-1)?.revision || 1, settings: JSON.parse(JSON.stringify(current.task.settingsBaseline)), promptVersions: {...prepared.assembled.versions, productionPromptRegistry: "PromptRegistryEntry.v1", activationHash: activation.activationHash}, modelProfile: prepared.route, toolProfile: prepared.assembled.versions.toolProfile, mutating: Boolean(prepared.mutating), expectedOutcome: prepared.expectedOutcome, capabilities: prepared.assembled.versions.toolProfile, checkpoint: current.state.completedParts.at(-1) || null, coordinationClaims: prepared.claims || [], assignmentPackageRef: `ledger://assignments/${assignmentId}`};
    const plannedFileEffects = prepared.mutating ? (prepared.claims || []).filter(claim => ["write", "exclusive"].includes(claim?.mode)).map((claim, index) => createFileEffect({effectId:`effect:${assignmentId}:${index+1}`, target:claim.value || claim.path || claim.kind || "project", stepId:prepared.partId})) : [];
    await this.store.updateState(projectRoot, current.task.taskId, state => ({...state, activePart: {partId: prepared.partId, kind: prepared.mode === "analysis" ? "analysis" : state.phase.includes("verification") ? "verification" : prepared.partId === "whole-implementation" ? "whole" : "step", planRevision: state.planRevision || null}, partSnapshot: snapshot, dispatchGeneration: generation, activeTurnId: `starting-${generation}`, fileEffects: appendFileEffects(state.fileEffects || [], plannedFileEffects), error: null}));
    await this.status(projectRoot, current, prepared, {state: "running", title: prepared.expectedOutcome, detail: prepared.contractId});
    this.changed(projectRoot, current.task.taskId);
    let activeGeneration = generation;
    let modelInvoked = false;
    const leaseHeartbeat = this.startLeaseHeartbeat(projectRoot, current.state.coordination?.claimLeaseId || claims.lease?.leaseId || null,{taskId:current.task.taskId,runId:current.task.selectedRunId});
    try {
      await leaseHeartbeat.ready;
      leaseHeartbeat.assertActive();
      prepared.assembled = {...prepared.assembled, developerInstructions: activationInstructions};
      let result = await this.sendManagedTurn({instructionScope:"continuous-managed", role: prepared.role || prepared.contractId || prepared.mode, userRulesRole:recipientRole, userRulesLocale:current.task.phaseInstructionSet?.locale, taskId: current.task.taskId, runId: current.task.selectedRunId, threadId: contextId, isolateThread: !contextId, hiddenContext: true, taskTitle: `${current.task.title} · ${prepared.partId}`, mode: prepared.mode, text: prepared.action || prepared.expectedOutcome, displayText: prepared.expectedOutcome, developerInstructions: prepared.assembled.developerInstructions, outputSchema: prepared.assembled.modelOutputSchema, statusOnly:false, workflowPlanPath:PLAN_WRITING_CONTRACTS.has(prepared.contractId)?current.paths.plan:null, modelId: prepared.route.modelId, reasoningEffort: prepared.route.reasoningEffort, accessMode: PLAN_WRITING_CONTRACTS.has(prepared.contractId)?"workflowArtifactWrite":prepared.mutating?current.task.accessMode:"readOnly", projectRoot, workingDirectory: prepared.mode==="analysis"?path.dirname(current.paths.plan):workingRoot, controlPlaneRoot: current.paths.store, agentMode: current.task.settingsBaseline.agentMode,
        onThreadSelected: async id => { const latest = await this.store.getTask(projectRoot, current.task.taskId); if (latest?.state.dispatchGeneration === generation) await this.store.updateState(projectRoot, current.task.taskId, state => ({...state, workerContexts: {...state.workerContexts, [prepared.contextKey]: {contextId: id, kind: prepared.contextKey.split(":")[0], createdAt: timestamp(), replacementOf: contextId || null, lastPurposeCode: prepared.contractId, lastPartId: prepared.partId, lastAssignmentId: assignmentId}}})); },
        onStarted: async turnId => { modelInvoked = true; const latest = await this.store.getTask(projectRoot, current.task.taskId); if (latest?.state.dispatchGeneration === generation) { await this.store.updateState(projectRoot, current.task.taskId, state => ({...state, activeTurnId: turnId, fileEffects: transitionFileEffects(state.fileEffects || [], "started", effect => effect.stepId === prepared.partId), workerContexts: state.workerContexts?.[prepared.contextKey] ? {...state.workerContexts, [prepared.contextKey]: {...state.workerContexts[prepared.contextKey], lastPurposeCode: prepared.contractId, lastPartId: prepared.partId, lastAssignmentId: assignmentId}} : state.workerContexts})); await this.store.updateExecutionLedger(projectRoot, current.task.taskId, ledger => ({...ledger, assignments:(ledger.assignments||[]).map(item=>item.assignmentId===assignmentId?{...item,status:"DISPATCHED"}:item), dispatchIntents:(ledger.dispatchIntents||[]).map(item=>item.attemptId===attemptId?{...item,status:"INVOKED",turnId}:item), attempts:(ledger.attempts||[]).map(item=>item.attemptId===attemptId?{...item,status:"RUNNING",turnId,updatedAt:timestamp()}:item)})); } }
      });
      leaseHeartbeat.assertActive();
      if(current.task.implementationHandoff)await this.store.assertRequiredSourcesAvailable(projectRoot,current.task);
      const latest = await this.store.getTask(projectRoot, current.task.taskId);
      if (!latest || latest.state.dispatchGeneration !== generation) return {accepted: false};
      const modeChanged = interaction && Number(latest.task.settingsBaseline?.modeRevision || 0) !== Number(snapshot.settings?.modeRevision || 0);
      if (latest.task.transferRevision !== snapshot.transferRevision || latest.task.ideaLineageId !== snapshot.ideaLineageId || modeChanged || (snapshot.executionSnapshotHash && (await this.store.readExecutionSnapshot(projectRoot, current.task.taskId))?.snapshotHash !== snapshot.executionSnapshotHash)) {
        await this.store.updateState(projectRoot, current.task.taskId, state => ({...state, phase:"needs-attention", resumePhase:state.phase, activeTurnId:null, error:{class:"stale-binding",retryable:false,evidence:[{kind:"execution-snapshot",message:"Late result does not match the active transfer or execution snapshot."}]}}));
        return {accepted:false};
      }
      await this.store.updateExecutionLedger(projectRoot, current.task.taskId, ledger => ({...ledger, promptSnapshots: (ledger.promptSnapshots || []).map(item => item.promptSnapshotId === promptSnapshotId ? {...item, telemetry: {...item.telemetry, observedUsage: result.usage || null}} : item)}));
      let structured = result.structuredOutput, acceptedGeneration=generation;
      let boundaryModelOutput = null;
      try {
        if (structured?.schema === "ModelOutput.v1") {
          boundaryModelOutput = this.promptRegistry.validateModelOutput(structured, recipientRole);
          structured = productionContracts.legacyResultFromModelOutput(boundaryModelOutput, recipientRole, prepared.contractId);
        }
        structured=this.promptRegistry.validate(prepared.contractId, structured, {...result,coordinationClaims:prepared.claims||[]});
      }
      catch (protocolError) {
        if(protocolError?.code==="WORK_INCOMPLETE"){
          const latestIncomplete=await this.store.getTask(projectRoot,current.task.taskId),attempts=Number(latestIncomplete?.state.evidenceRetryAttempts||0)+1;
          if(attempts>3){
            await this.store.updateState(projectRoot,current.task.taskId,state=>({...state,activeTurnId:null,activePart:null,partSnapshot:null,error:null,evidenceRetryAttempts:0,evidenceRetryReason:"fresh-context-after-work-incomplete",evidenceContextResets:Number(state.evidenceContextResets||0)+1,workerContexts:withoutContext(state.workerContexts,prepared.contextKey)}));
            await this.event(projectRoot,{type:"workflow.context.replaced",taskId:current.task.taskId,runId:current.task.selectedRunId,partId:prepared.partId,contractId:prepared.contractId,reason:"work-incomplete",attempts});
            await this.status(projectRoot,current,prepared,{state:"running",title:prepared.expectedOutcome,detail:"Canvas заменяет зациклившийся worker и продолжает"});this.changed(projectRoot,current.task.taskId);return {accepted:true,retryOnly:true,contextReplaced:true};
          }
          await this.store.updateState(projectRoot,current.task.taskId,state=>({...state,activeTurnId:null,acceptedTurnCheckpoint:result.turnId,activePart:null,partSnapshot:null,continuationRequested:false,evidenceRetryAttempts:attempts,evidenceRetryReason:String(protocolError.message||"work-incomplete")}));
          await this.event(projectRoot,{type:"workflow.work-incomplete",taskId:current.task.taskId,runId:current.task.selectedRunId,partId:prepared.partId,contractId:prepared.contractId,generation,attempt:attempts});
          await this.status(projectRoot,current,prepared,{state:"running",title:prepared.expectedOutcome,detail:"Повтор: нужна фактическая работа"});this.changed(projectRoot,current.task.taskId);
          return {accepted:true,retryOnly:true};
        }
        if (protocolError?.code !== "PROTOCOL_ERROR") throw protocolError;
        const originalTurn = result;
        result = await this.repairProtocol(projectRoot, current.task.taskId, prepared, protocolError);
        leaseHeartbeat.assertActive();
        acceptedGeneration=result.dispatchGeneration;
        activeGeneration=acceptedGeneration;
        boundaryModelOutput = null;
        structured = result.structuredOutput;
        result={...result,activities:originalTurn.activities,codeStats:originalTurn.codeStats};
        structured=this.promptRegistry.validate(prepared.contractId, structured, {...result,coordinationClaims:prepared.claims||[]});
      }
      const modelOutput = boundaryModelOutput || this.promptRegistry.normalizeModelOutput(structured, recipientRole);
      const receipts = productionContracts.createTurnReceipts({attemptId, scopeRef: assignmentPackage.scopeRef, activities: result.activities || [], codeStats: result.codeStats || {}});
      for (const receipt of receipts) await this.store.appendExecutionLedger(projectRoot, current.task.taskId, {collection: "receipts", ...receipt}, {dedupeKey: `receipt:${receipt.receiptId}`});
      const authoritative = this.promptRegistry.createAuthoritativeResultRecord({assignment: assignmentPackage, attempt: {...attempt, generation: acceptedGeneration}, modelOutput, receipts, modelOutputRef: `ledger://attempts/${attemptId}/model-output`, reducerEventRef: `event://workflow/${current.task.taskId}/${acceptedGeneration}`});
      await this.store.appendExecutionLedger(projectRoot, current.task.taskId, {collection: "authoritativeResults", ...authoritative.record, grants: authoritative.grants}, {dedupeKey: `result:${authoritative.record.recordId}`});
      await this.store.updateExecutionLedger(projectRoot, current.task.taskId, ledger => ({...ledger, attempts: (ledger.attempts || []).map(item => item.attemptId === attemptId ? {...item, status: "COMMITTED", modelOutputRef: authoritative.record.modelOutputRef, receiptRefs: authoritative.record.receiptRefs, acceptedStatus: authoritative.record.acceptedStatus, updatedAt: timestamp()} : item)}));
      if (structured.status !== "completed") {
        const decision = {class: structured.status === "uncertain" ? "ambiguous-external" : "invalid-task", retryable: false, blocker: structured.blocker, evidence: [{message: structured.summary}]};
        await this.store.updateState(projectRoot, current.task.taskId, state => ({...state, phase: "needs-attention", resumePhase: state.phase, activeTurnId: null, error: decision}));
        await this.status(projectRoot, current, prepared, {state: "needs-attention", title: "Требуется внимание", detail: structured.summary});
        this.changed(projectRoot, current.task.taskId);
        return {accepted: false, result: structured, transport: result};
      }
      if(structured.phaseOutcome==="coordination-expansion-required"){
        const expansionEvidence=[...(structured.checks||[]),...(structured.artifacts||[])];
        await this.store.updateState(projectRoot,current.task.taskId,state=>({...state,activeTurnId:null,acceptedTurnCheckpoint:result.turnId,activePart:null,coordination:{...state.coordination,expansionRequired:{requestedAt:timestamp(),generation:acceptedGeneration,evidence:expansionEvidence}}}));
        await this.event(projectRoot,{type:"workflow.coordination.expansion-required",taskId:current.task.taskId,runId:current.task.selectedRunId,partId:prepared.partId,generation:acceptedGeneration});
        await this.status(projectRoot,current,prepared,{state:"waiting",title:"Уточнение области",detail:"Оркестратор перестраивает claims"});
        this.changed(projectRoot,current.task.taskId);
        return {accepted:true,retryOnly:true,remap:true,result:structured,transport:result};
      }
      if(["PC-02","PC-03A","PC-03B","PC-19"].includes(prepared.contractId)){
        try {
          const candidate=await this.plan.read(current.paths.plan),previousRevision=Number(latest.state.planRevision||0),previous=previousRevision?await this.plan.read(path.join(current.paths.planRevisions,`${previousRevision}.md`)):"",requirements=current.task.requirements.revisions.at(-1)?.items||[];
          const foundation=prepared.contractId==="PC-19"?(latest.state.foundation||null):await this.resolveFoundation(projectRoot,current.task.taskId);
          this.plan.validator.assert(normalizeStepIds(candidate,previous),{requirementIds:requirements.map(item=>item.id).filter(Boolean),sourceIds:current.task.sourceSet.members.filter(item=>!item.removedAt&&item.role==="required").map(item=>item.sourceId),foundation,semantic:true});
        } catch (artifactError) {
          if (["PC-02","PC-03A","PC-03B"].includes(prepared.contractId) && ["INVALID_PLAN","INVALID_TASK"].includes(String(artifactError?.code || ""))) {
            return this.scheduleEvidenceRetry(projectRoot,current,prepared,result,artifactError);
          }
          throw artifactError;
        }
      }
      const reconciliationHints = prepared.contractId === "PC-14" ? structured.idempotencyEvidence : structured.reconcilerHints;
      if (prepared.contractId === "PC-14" || (Array.isArray(reconciliationHints) && reconciliationHints.length)) structured.reconciliation = await this.reconcileHints(projectRoot, reconciliationHints);
      const completedPart = {partId: prepared.partId, contractId: prepared.contractId, generation:acceptedGeneration, turnId: result.turnId, summary: structured.summary, changed: structured.changed, evidence: [...(structured.checks || []), ...(structured.artifacts || []), ...(structured.reconciliation?.evidence || [])], reconciliation: structured.reconciliation || null, contextCompacted:result.contextCompacted===true,settingsRevision:snapshot.settingsRevision,settings:snapshot.settings,promptVersions:snapshot.promptVersions,modelProfile:snapshot.modelProfile,toolProfile:snapshot.toolProfile, completedAt: timestamp()};
      await this.store.updateState(projectRoot, current.task.taskId, state => ({...state, activeTurnId: null, acceptedTurnCheckpoint: result.turnId, continuationRequested:false,evidenceRetryAttempts:0,evidenceRetryReason:null,evidenceContextResets:0,retry: {consecutiveFailures: 0, attempt: 0, nextAt: null},coordination:{...state.coordination,capacityWait:null}, fileEffects: transitionFileEffects(state.fileEffects || [], structured.changed ? "committed" : "rejected", effect => effect.stepId === prepared.partId), completedParts: [...state.completedParts, completedPart]}));
      await this.event(projectRoot, {type: "workflow.turn.completed", taskId: current.task.taskId, runId: current.task.selectedRunId, partId: prepared.partId, contractId: prepared.contractId, generation:acceptedGeneration, turnId: result.turnId, modelId: result.modelId, usage: result.usage || null,contextCompacted:result.contextCompacted===true});
      await this.status(projectRoot, current, prepared, {state: "completed", title: prepared.expectedOutcome, detail: structured.summary});
      return {accepted: true, result: structured, transport: result};
    } catch (error) { return this.handleFailure(projectRoot, current.task.taskId, prepared, activeGeneration, error, {modelInvoked}); }
    finally { await leaseHeartbeat.stop(); }
  }

  async scheduleEvidenceRetry(projectRoot,current,prepared,result,error) {
    const latest=await this.store.getTask(projectRoot,current.task.taskId),attempts=Number(latest?.state.evidenceRetryAttempts||0)+1;
    if(attempts>3){
      await this.store.updateState(projectRoot,current.task.taskId,state=>({...state,activeTurnId:null,activePart:null,partSnapshot:null,error:null,evidenceRetryAttempts:0,evidenceRetryReason:"fresh-context-after-artifact-incomplete",evidenceContextResets:Number(state.evidenceContextResets||0)+1,workerContexts:withoutContext(state.workerContexts,prepared.contextKey)}));
      await this.event(projectRoot,{type:"workflow.context.replaced",taskId:current.task.taskId,runId:current.task.selectedRunId,partId:prepared.partId,contractId:prepared.contractId,reason:"artifact-incomplete",attempts,message:String(error?.message||error).slice(0,300)});
      await this.status(projectRoot,current,prepared,{state:"running",title:prepared.expectedOutcome,detail:"Canvas заменяет worker и повторяет обязательный артефакт"});this.changed(projectRoot,current.task.taskId);
      return {accepted:true,retryOnly:true,contextReplaced:true};
    }
    const reason=String(error?.message||error||"Обязательный артефакт не завершён.").slice(0,1200);
    await this.store.updateState(projectRoot,current.task.taskId,state=>({...state,activeTurnId:null,acceptedTurnCheckpoint:result.turnId,activePart:null,partSnapshot:null,continuationRequested:false,evidenceRetryAttempts:attempts,evidenceRetryReason:reason}));
    await this.event(projectRoot,{type:"workflow.artifact-incomplete",taskId:current.task.taskId,runId:current.task.selectedRunId,partId:prepared.partId,contractId:prepared.contractId,attempt:attempts,reason});
    await this.status(projectRoot,current,prepared,{state:"running",title:prepared.expectedOutcome,detail:"Повтор: артефакт не завершён"});
    this.changed(projectRoot,current.task.taskId);
    return {accepted:true,retryOnly:true};
  }

  async repairProtocol(projectRoot, taskId, prepared, protocolError) {
    const current=await this.store.getTask(projectRoot,taskId),contextId=current?.state.workerContexts?.[prepared.contextKey]?.contextId;
    if(!current||!contextId)throw protocolError;
    const generation=current.state.dispatchGeneration+1;
    const repairPackage={...prepared.partPackage,generation,partId:prepared.partId,outputSchema:prepared.assembled.resultSchema,protocolRepair:{error:String(protocolError.message||protocolError),noMutation:true}};
    const repair=this.promptRegistry.assemble({phaseContractId:"PC-17",partPackage:repairPackage,modelProfile:prepared.route,toolProfile:"protocol-repair",phaseInstructionSet:current.task.phaseInstructionSet});
    await this.store.updateState(projectRoot,taskId,state=>({...state,dispatchGeneration:generation,activeTurnId:`starting-${generation}`,partSnapshot:{...state.partSnapshot,generation,promptVersions:repair.versions}}));
    const phaseInstructions=require('./phase-instruction-parts');
    const phasePart=phaseInstructions.resolve(current.task.phaseInstructionSet);
    const result=await this.sendManagedTurn({instructionScope:"continuous-managed",role:"protocol-repair",userRulesLocale:current.task.phaseInstructionSet?.locale,taskId,runId:current.task.selectedRunId,threadId:contextId,isolateThread:false,hiddenContext:true,disableDynamicTools:true,taskTitle:`${current.task.title} · protocol repair`,mode:prepared.mode,text:phasePart('repair-input'),displayText:"Protocol repair",developerInstructions:`${repair.developerInstructions}\n\n${phaseInstructions.render(phasePart,'repair-result',{schema:prepared.assembled.resultSchema})}`,outputSchema:prepared.assembled.outputSchema,modelId:prepared.route.modelId,reasoningEffort:prepared.route.reasoningEffort,accessMode:"readOnly",projectRoot,workingDirectory:projectRoot,controlPlaneRoot:current.paths.store,agentMode:"solo",onStarted:async turnId=>{const latest=await this.store.getTask(projectRoot,taskId);if(latest?.state.dispatchGeneration===generation)await this.store.updateState(projectRoot,taskId,state=>({...state,activeTurnId:turnId}));}});
    await this.event(projectRoot,{type:"workflow.protocol.repaired",taskId,partId:prepared.partId,generation,turnId:result.turnId});
    return {...result,dispatchGeneration:generation};
  }

  async handleFailure(projectRoot, taskId, prepared, generation, error, meta = {}) {
    const latest = await this.store.getTask(projectRoot, taskId);
    if (!latest || latest.state.dispatchGeneration !== generation) return {accepted: false};
    const decision = classifyFailure(error), attempt = Number(latest.state.retry?.attempt || 0) + 1, delay = decision.retryable ? retryDelay(decision, attempt) : null;
    if (delay != null && attempt<=MAX_AUTOMATIC_OPERATION_RETRIES) {
      const recoveryRequired=Boolean(prepared.mutating);
      const nextAt=new Date(Date.now()+delay).toISOString();
      await this.store.updateState(projectRoot, taskId, state => ({...state, activeTurnId: null, retry: {consecutiveFailures: state.retry.consecutiveFailures + 1, attempt, nextAt}, recovery: {required: recoveryRequired, reason: recoveryRequired ? decision.class : null}, coordination:{...state.coordination,capacityWait:{reason:decision.class,attempt,nextAt}}, error: null}));
      await this.event(projectRoot, {type: "workflow.retry.scheduled", taskId, partId: prepared.partId, attempt, delay, class: decision.class});
      await this.status(projectRoot,latest,prepared,{state:"waiting",title:"Временная техническая пауза",detail:`Canvas автоматически продолжит попытку ${attempt + 1}.`});
      this.changed(projectRoot,taskId);
      await new Promise(resolve => setTimeout(resolve, delay));
      return {accepted: true, retryOnly: true};
    }
    const heldMutationLease=Boolean(latest.state.coordination?.claimLeaseId);
    const recoveryRequired=Boolean(prepared.mutating||heldMutationLease||decision.class==="cancelled");
    const preInvocationHold = prepared?.mutating && !meta.modelInvoked && String(error?.code || decision.evidence?.[0]?.code || "") === "RECONCILE_REQUIRED";
    await this.store.updateState(projectRoot, taskId, state => preInvocationHold
      ? ({...state, resumePhase: state.phase, phase: "paused", activeTurnId: null, error: null, recovery: {required: false, reason: null}, recoveryState: "IDLE", execution: {...state.execution, state: "paused", pause: {reason: "lease-heartbeat", checkpoint: state.pauseResume || null, canResume: true}}})
      : ({...state, resumePhase: state.phase, phase: "needs-attention", activeTurnId: null, error: decision, fileEffects: meta.modelInvoked ? (state.fileEffects || []).map(effect => effect.stepId === prepared.partId ? {...effect, state: "unknown", evidence: [{message: decision.class}]} : effect) : state.fileEffects, recovery: {required: recoveryRequired, reason: recoveryRequired?decision.class:null},recoveryState:recoveryRequired?"RECONCILING":"IDLE", execution: {...state.execution, state: "failed", failure: {reason: decision.class, error: decision}}}));
    if (preInvocationHold) await this.abandonLease(projectRoot, await this.store.getTask(projectRoot, taskId), "pre-invocation-heartbeat");
    await this.event(projectRoot, {type: "workflow.turn.failed", taskId, partId: prepared.partId, class: decision.class, retryable: false});
    this.changed(projectRoot, taskId); return {accepted: false};
  }

  async handleAdvanceFailure(projectRoot,taskId,prepared,error){
    const decision=classifyFailure(error),current=await this.store.getTask(projectRoot,taskId);if(!current)return;
    const provider=decision.evidence?.[0]||{};
    await this.store.updateState(projectRoot,taskId,state=>({...state,phase:"needs-attention",resumePhase:state.phase,activeTurnId:null,recovery:{required:true,reason:"accepted-turn-transition-failed"},recoveryState:"RECONCILING",error:{...decision,retryable:false}}));
    await this.event(projectRoot,{type:"workflow.transition.failed",taskId,runId:current.task.selectedRunId,partId:prepared.partId,contractId:prepared.contractId,class:decision.class,code:provider.code||null,message:String(provider.message||error?.message||error).slice(0,500)});this.changed(projectRoot,taskId);
  }

  async reconcileHints(projectRoot, hints) {
    if (!Array.isArray(hints) || !hints.length) return {outcome: "uncertain", evidence: [], reason: "No deterministic reconciliation hints were persisted."};
    const results = [];
    for (const hint of hints) {
      const kind = String(hint?.kind || ""), expected = {...(hint?.expected || hint || {})};
      if (["file", "binary"].includes(kind) && expected.path) {
        expected.path = path.isAbsolute(expected.path) ? path.resolve(expected.path) : path.resolve(projectRoot, expected.path);
        const relative = path.relative(path.resolve(projectRoot), expected.path);
        if (relative.startsWith("..") || path.isAbsolute(relative)) { results.push({outcome: "uncertain", evidence: [], reason: "Reconciler hint escapes the managed project root."}); continue; }
      }
      results.push(await this.reconcilerRegistry.reconcile(kind, expected));
    }
    const evidence = results.flatMap(item => item.evidence || []);
    if (results.some(item => item.outcome === "uncertain")) return {outcome: "uncertain", evidence, reason: results.find(item => item.outcome === "uncertain")?.reason || "Contradictory reconciliation evidence."};
    if (results.some(item => item.outcome === "partial")) return {outcome: "partial", evidence};
    if (results.every(item => item.outcome === "complete")) return {outcome: "complete", evidence};
    if (results.every(item => item.outcome === "absent")) return {outcome: "absent", evidence};
    return {outcome: "uncertain", evidence, reason: "Reconciliation outcomes disagree."};
  }

  async advance(projectRoot, taskId, prepared, result) {
    const current = await this.store.getTask(projectRoot, taskId); if (!current) return;
    if (prepared.contractId === "PC-14") {
      const recoveryOutcome = String(result.reconciliation?.outcome || "uncertain").toLowerCase();
      if (recoveryOutcome === "uncertain") {
        await this.store.updateState(projectRoot, taskId, state => ({...state, phase: "needs-attention", resumePhase: state.phase, activeTurnId: null, error: {class: "ambiguous-external", retryable: false, evidence: result.idempotencyEvidence || [], message: result.summary}}));
        return;
      }
      await this.store.updateState(projectRoot, taskId, state => ({...state, recovery: {required: false, reason: null}, recoveryState:"IDLE",runStatus:state.phase==="needs-attention"?"NEEDS_ATTENTION":state.runStatus,activePart: null, partSnapshot: null}));
      const recovered = await this.store.getTask(projectRoot, taskId);
      if (recoveryOutcome === "complete") return this.advanceRecoveredPart(projectRoot, recovered, result);
      return;
    }
    if(current.state.phase==="analysis"&&prepared.contractId==="PC-19"&&current.state.fixState?.status==="PENDING"){
      const markdown=await this.plan.read(current.paths.plan),requirements=current.task.requirements.revisions.at(-1)?.items||[],foundation=current.state.foundation||await this.resolveFoundation(projectRoot,taskId),latest=await this.store.getTask(projectRoot,taskId);
      await this.store.publishPlanRevision(projectRoot,taskId,markdown,{expectedRunRevision:latest.state.revision,plan:this.plan,validationOptions:{requirementIds:requirements.map(item=>item.id).filter(Boolean),sourceIds:current.task.sourceSet.members.filter(item=>!item.removedAt&&item.role==="required").map(item=>item.sourceId),foundation,semantic:true}});
      await this.store.archiveExecutionSnapshot(projectRoot,taskId);
      await this.store.updateState(projectRoot,taskId,state=>{const first=(state.planSteps||[]).find(step=>!step.dispatchOnly&&step.status!=="completed")||(state.planSteps||[]).find(step=>!step.dispatchOnly);return {...state,phase:"implementation",canonicalStage:"EXECUTION",runStatus:"ACTIVE",fixState:{...state.fixState,status:"PLANNED"},candidateSnapshotRef:null,finalTests:{order:[...executionLoop.FINAL_STAGES],checkers:[]},cursor:{stepId:first?.stepId||null,verificationLayer:null},activePart:null,partSnapshot:null,workerContexts:{}};});
      return;
    }
    if (current.state.phase === "analysis") {
      const stage = Number(current.state.analysisStage || 0), lastStage = 2;
      const markdown = await this.plan.read(current.paths.plan), requirements = current.task.requirements.revisions.at(-1)?.items || [];
      const foundation=await this.resolveFoundation(projectRoot,taskId),withFoundation=await this.store.getTask(projectRoot,taskId);
      await this.store.publishPlanRevision(projectRoot, taskId, markdown, {expectedRunRevision: withFoundation.state.revision, plan: this.plan, validationOptions: {requirementIds: requirements.map(item => item.id).filter(Boolean), sourceIds: current.task.sourceSet.members.filter(item => !item.removedAt && item.role === "required").map(item => item.sourceId), foundation, semantic: true}});
      if (stage < lastStage) await this.store.updateState(projectRoot, taskId, state => ({...state, analysisStage: stage + 1, canonicalStage:["IDEA","TECH","PLAN"][stage+1]||"PLAN",runStatus:"ACTIVE",activePart: null, partSnapshot: null}));
      else await this.store.updateState(projectRoot, taskId, state => {const first=(state.planSteps||[]).find(step=>!step.dispatchOnly);return {...state, phase: "implementation", analysisStage: null, cursor: {stepId:first?.stepId||null, verificationLayer: null}, planSteps:(state.planSteps||[]).map(step=>step.stepId===first?.stepId?{...step,status:"active"}:step), activePart: null, partSnapshot: null};});
      return;
    }
    if (current.state.phase === "implementation") {
      if(result.phaseOutcome==="implementation-needs-fix"){
        const attempts=Number(current.state.implementationFixAttempts||0)+1;
        if(attempts>8){await this.store.updateState(projectRoot,taskId,state=>({...state,implementationFixAttempts:0,activePart:null,partSnapshot:null,error:null,workerContexts:withoutContext(state.workerContexts,prepared.contextKey)}));await this.event(projectRoot,{type:"workflow.context.replaced",taskId,partId:prepared.partId,contractId:prepared.contractId,reason:"implementation-fix-loop",attempts});return;}
        await this.store.updateState(projectRoot,taskId,state=>({...state,implementationFixAttempts:attempts,activePart:null,partSnapshot:null}));
        return;
      }
      await this.store.updateState(projectRoot,taskId,state=>({...state,implementationFixAttempts:0}));
      if (current.task.settingsBaseline.implementationMode === "steps") {
        if(current.task.transferRevision>0){
          const generation=current.state.completedParts.at(-1)?.generation||current.state.dispatchGeneration,resultVersion=`result:${prepared.partId}:${generation}`;
          const localStepLoop=prepared.workType==="W-REVISE"&&current.state.localStepLoop
            ?reviseLocalStep(current.state.localStepLoop,{resultVersion,evidenceRefs:(result.checks||[]).map(item=>typeof item==="string"?item:executionLoop.hash(item))})
            :createLocalStepLoop({stepId:prepared.partId,assignmentId:`assignment:${taskId}:${prepared.partId}:${generation}`,workerContextKey:prepared.contextKey,resultVersion,generation,prescribedChecks:prepared.planLeaf?.prescribedChecks?.length?prepared.planLeaf.prescribedChecks:[prepared.planLeaf?.completionCriterion||"Completion criterion"]});
          await this.store.updateState(projectRoot, taskId, state => ({...state, phase: "step-verification", cursor: {stepId: prepared.partId, verificationLayer: "PLAN"}, planSteps:(state.planSteps||[]).map(step=>step.stepId===prepared.partId?{...step,status:"verification"}:step), localStepLoop,activeVerificationPartId: prepared.partId, stepContextKey: prepared.contextKey, activePart: null, recheckFor: null}));
        }else{
          const steps=await this.plan.steps(current.paths.plan),index=steps.findIndex(step=>step.id===prepared.partId);
          if(result.changed&&stepVerificationPasses(current.task.settingsBaseline))await this.store.updateState(projectRoot,taskId,state=>({...state,phase:"step-verification",cursor:{stepId:prepared.partId,verificationLayer:"A"},planSteps:(state.planSteps||[]).map(step=>step.stepId===prepared.partId?{...step,status:"verification"}:step),activeVerificationPartId:prepared.partId,stepContextKey:prepared.contextKey,activePart:null,recheckFor:null}));else await this.afterStepClean(projectRoot,current,steps,index);
        }
      }
      else await this.beginFinalVerification(projectRoot, current);
      return;
    }
    if (["step-verification", "final-verification", "named-verification"].includes(current.state.phase)) {
      if(current.state.phase==="step-verification"&&prepared.localStepLoop){
        const failed=["findings","fixed-needs-recheck"].includes(result.phaseOutcome),evidence=(result.checks||[]).map(item=>typeof item==="string"?item:executionLoop.hash(item));
        const checked=recordLocalPlanCheck(current.state.localStepLoop,{status:failed?"FAIL":"PASS",resultVersion:current.state.localStepLoop.resultVersion,attemptId:`plan-check:${prepared.partId}:${current.state.dispatchGeneration}`,evidenceRefs:evidence.length?evidence:[`result:${prepared.partId}:${current.state.dispatchGeneration}`]});
        await this.store.appendExecutionLedger(projectRoot,taskId,{collection:"stepEvents",eventId:checked.acceptedEventId||`plan-check-fail:${checked.assignmentId}:${checked.resultVersion}`,type:checked.status,stepId:checked.stepId,assignmentId:checked.assignmentId,resultVersion:checked.resultVersion,evidenceRefs:checked.evidenceRefs},{dedupeKey:checked.acceptedEventId||`plan-check-fail:${checked.assignmentId}:${checked.resultVersion}`});
        if(failed){await this.store.updateState(projectRoot,taskId,state=>({...state,phase:"implementation",cursor:{stepId:checked.stepId,verificationLayer:null},localStepLoop:checked,activePart:null,partSnapshot:null,recheckFor:null}));return;}
        await this.store.updateState(projectRoot,taskId,state=>({...state,localStepLoop:checked,activePart:null,partSnapshot:null}));
        const steps=await this.plan.steps(current.paths.plan),index=steps.findIndex(step=>step.id===checked.stepId);await this.afterStepClean(projectRoot,await this.store.getTask(projectRoot,taskId),steps,index);return;
      }
      if (result.phaseOutcome === "fixed-needs-recheck") {
        const attempts=Number(current.state.verificationFixAttempts||0)+1;
        if(attempts>8){await this.store.updateState(projectRoot,taskId,state=>({...state,verificationFixAttempts:0,activePart:null,partSnapshot:null,error:null,recheckFor:["continue-fix-and-recheck"],workerContexts:withoutContext(state.workerContexts,prepared.contextKey)}));await this.event(projectRoot,{type:"workflow.context.replaced",taskId,partId:prepared.partId,contractId:prepared.contractId,reason:"verification-fix-loop",attempts});return;}
        await this.store.updateState(projectRoot, taskId, state => ({...state, verificationFixAttempts:attempts,recheckFor:["continue-fix-and-recheck"], activePart: null})); return;
      }
      await this.store.updateState(projectRoot,taskId,state=>({...state,verificationFixAttempts:0}));
      await this.advanceVerificationLayer(projectRoot, await this.store.getTask(projectRoot,taskId),result,prepared);
    }
  }

  async advanceRecoveredPart(projectRoot, current, result) {
    if (!current) return;
    if (current.state.phase === "implementation") {
      if (current.task.settingsBaseline.implementationMode === "steps") {
        const steps = await this.plan.steps(current.paths.plan), index = steps.findIndex(step => step.id === current.state.cursor.stepId || step.id === current.state.activePart?.partId);
        if (result.changed && stepVerificationPasses(current.task.settingsBaseline)) return this.store.updateState(projectRoot, current.task.taskId, state => ({...state, phase: "step-verification", cursor: {stepId: steps[Math.max(0,index)]?.id || state.cursor.stepId, verificationLayer: "A"}, activePart: null, partSnapshot: null, recheckFor: null}));
        return this.afterStepClean(projectRoot, current, steps, Math.max(0,index));
      }
      return this.beginFinalVerification(projectRoot, current);
    }
    if (["step-verification","final-verification","named-verification"].includes(current.state.phase)) {
      if (result.changed) return this.store.updateState(projectRoot, current.task.taskId, state => ({...state, recheckFor:["recovery-change"], activePart:null, partSnapshot:null}));
      return this.advanceVerificationLayer(projectRoot, current);
    }
    if (current.state.phase === "analysis") {
      const stage=Number(current.state.analysisStage||0),lastStage=2,requirements=current.task.requirements.revisions.at(-1)?.items||[],markdown=await this.plan.read(current.paths.plan);
      const foundation=await this.resolveFoundation(projectRoot,current.task.taskId),withFoundation=await this.store.getTask(projectRoot,current.task.taskId);
      await this.store.publishPlanRevision(projectRoot,current.task.taskId,markdown,{expectedRunRevision:withFoundation.state.revision,plan:this.plan,validationOptions:{requirementIds:requirements.map(item=>item.id).filter(Boolean),sourceIds:current.task.sourceSet.members.filter(item=>!item.removedAt&&item.role==="required").map(item=>item.sourceId),foundation,semantic:true}});
      if(stage<lastStage)return this.store.updateState(projectRoot,current.task.taskId,state=>({...state,analysisStage:stage+1,activePart:null,partSnapshot:null}));
      return this.store.updateState(projectRoot,current.task.taskId,state=>{const first=(state.planSteps||[]).find(step=>!step.dispatchOnly);return {...state,phase:"implementation",analysisStage:null,cursor:{stepId:first?.stepId||null,verificationLayer:null},planSteps:(state.planSteps||[]).map(step=>step.stepId===first?.stepId?{...step,status:"active"}:step),activePart:null,partSnapshot:null};});
    }
  }

  async afterStepClean(projectRoot, current, steps, index) {
    await this.releaseLease(projectRoot, current);
    const dag=await this.plan.dag(current.paths.plan,{strict:current.task.transferRevision>0&&Object.keys(current.task.documentManifests||{}).length>0});
    const completed=(current.state.planSteps||[]).filter(step=>step.status==="completed").map(step=>step.stepId);
    const finishedId=steps[index]?.id||current.state.cursor.stepId;
    if(finishedId&&!completed.includes(finishedId))completed.push(finishedId);
    const next=readyPlanLeaves(dag,completed)[0]||null;
    if(next) await this.store.updateState(projectRoot, current.task.taskId, state => ({...state, phase: "implementation", cursor: {stepId: next.id, verificationLayer: null}, planSteps:(state.planSteps||[]).map(step=>step.stepId===finishedId?{...step,status:"completed"}:step.stepId===next.id?{...step,status:"active"}:step), localStepLoop:null,activePart: null, partSnapshot: null, recheckFor: null, stepExecutionGeneration: Number(state.stepExecutionGeneration || 1) + 1, coordination: {...state.coordination, claimLeaseId: null,partScopeExpansionCount:0}, postIntersection: false}));
    else {
      if(!dag.leaves.every(leaf=>completed.includes(leaf.id)))throw Object.assign(new Error("PLAN dependency closure cannot make progress."),{code:"DEPENDENCY_BLOCKED"});
      await this.store.updateState(projectRoot,current.task.taskId,state=>({...state,localStepLoop:null,planSteps:(state.planSteps||[]).map(step=>step.stepId===finishedId?{...step,status:"completed"}:step)}));
      await this.beginFinalVerification(projectRoot, await this.store.getTask(projectRoot, current.task.taskId));
    }
  }

  async beginFinalVerification(projectRoot, current) {
    await this.releaseLease(projectRoot, current);
    const selectedStages=finalCheckStages(current.task.settingsBaseline);
    if(current.task.transferRevision<=0){
      if(!verificationPasses(current.task.settingsBaseline))return this.complete(projectRoot,current.task.taskId);
      await this.store.updateState(projectRoot,current.task.taskId,state=>({...state,phase:"final-verification",cursor:{stepId:state.cursor.stepId,verificationLayer:"A"},activePart:null,partSnapshot:null,recheckFor:null,coordination:{...state.coordination,claimLeaseId:null,partScopeExpansionCount:0}}));return;
    }
    if(!selectedStages.length)return this.complete(projectRoot,current.task.taskId);
    const latest=await this.store.getTask(projectRoot,current.task.taskId),ledger=await this.store.readExecutionLedger(projectRoot,current.task.taskId),executionSnapshot=await this.store.readExecutionSnapshot(projectRoot,current.task.taskId),baseline=await this.store.readProjectBaseline(projectRoot);
    if(!executionSnapshot)throw Object.assign(new Error("Execution Gate requires an immutable execution snapshot."),{code:"RECONCILE_REQUIRED"});
    const projectFingerprint=await executionLoop.fingerprintProjectRoot(latest.task.projectRoot),candidateRevision=(ledger.candidateSnapshots||[]).length+1,bootSessionId=`boot:${latest.task.selectedRunId}:${latest.task.transferRevision}`;
    const mutationReceipts=(ledger.receipts||[]).filter(item=>item.kind==="mutation").map(item=>item.receiptId),sideEffectReceipts=(ledger.receipts||[]).filter(item=>item.kind==="side-effect").map(item=>item.receiptId);
    const candidate=executionLoop.createCandidateSnapshot({candidateId:`candidate:${latest.task.selectedRunId}:${candidateRevision}`,candidateRevision,taskId:latest.task.taskId,runId:latest.task.selectedRunId,transferRevision:latest.task.transferRevision,executionSnapshotRef:executionSnapshot.snapshotHash,parentBaselineRevision:Number(executionSnapshot.baseline?.revision??baseline.revision??0),mutationOwnerEpoch:Number(baseline.ownerEpoch||0),projectFingerprint,changedTargetReceipts:mutationReceipts,sideEffectReceipts,documentBindings:executionSnapshot.documentBindings||{},generation:latest.state.dispatchGeneration,bootSessionId});
    const pipeline=executionLoop.createFinalPipelineAttempt({pipelineId:`pipeline:${latest.task.selectedRunId}:${candidateRevision}`,runId:latest.task.selectedRunId,candidate,generation:candidate.generation,bootSessionId,order:selectedStages});
    await this.store.appendExecutionLedger(projectRoot,latest.task.taskId,{collection:"candidateSnapshots",...candidate},{dedupeKey:`candidate:${candidate.candidateId}`});
    await this.store.appendExecutionLedger(projectRoot,latest.task.taskId,{collection:"finalPipelines",...pipeline},{dedupeKey:`pipeline:${pipeline.pipelineId}`});
    const firstStage=selectedStages[0];
    await this.store.updateState(projectRoot, latest.task.taskId, state => ({...state, phase: "final-verification", canonicalStage:firstStage,runStatus:"ACTIVE",candidateSnapshotRef:candidate.candidateId,finalTests:{order:selectedStages,checkers:[],pipelineId:pipeline.pipelineId},cursor: {stepId: state.cursor.stepId, verificationLayer: firstStage}, activePart: null, partSnapshot: null, recheckFor: null, coordination: {...state.coordination, claimLeaseId: null,partScopeExpansionCount:0}}));
  }

  async advanceVerificationLayer(projectRoot, current, result = null, prepared = null) {
    const state = current.state;
    if(state.phase==="final-verification"&&prepared?.finalStage){
      const ledger=await this.store.readExecutionLedger(projectRoot,current.task.taskId),candidate=runtimeLedgerRecord((ledger.candidateSnapshots||[]).find(item=>item.candidateId===state.candidateSnapshotRef)),pipeline=runtimeLedgerRecord((ledger.finalPipelines||[]).find(item=>item.pipelineId===state.finalTests?.pipelineId));
      if(!candidate||!pipeline)throw Object.assign(new Error("Final pipeline durable state is missing."),{code:"RECONCILE_REQUIRED"});
      const liveFingerprint=await executionLoop.fingerprintProjectRoot(current.task.projectRoot);
      if(liveFingerprint.rootHash!==candidate.projectFingerprint.rootHash){
        const stalePipeline={...pipeline,status:"STALE",checkers:pipeline.checkers.map(item=>item.status==="PASS"?{...item,status:"STALE"}:item),updatedAt:timestamp()};
        await this.store.updateExecutionLedger(projectRoot,current.task.taskId,value=>({...value,finalPipelines:(value.finalPipelines||[]).map(item=>item.pipelineId===stalePipeline.pipelineId?stalePipeline:item)}));
        await this.store.enterSafeHold(projectRoot,current.task.taskId,{reason:"candidate-root-changed-after-final-check",evidenceRefs:[candidate.projectFingerprint.rootHash,liveFingerprint.rootHash]});
        return;
      }
      const findingOutcome=["findings","fixed-needs-recheck"].includes(result?.phaseOutcome),resultRef=`result:${current.task.taskId}:${prepared.finalCheckerAttemptId}`;
      let findingBatch=null;
      if(findingOutcome){
        const evidence=(result?.checks||[]).map(item=>typeof item==="string"?item:executionLoop.hash(item));
        findingBatch=executionLoop.createFindingBatch({pipelineId:pipeline.pipelineId,candidateId:candidate.candidateId,candidateRevision:candidate.candidateRevision,checkerStage:prepared.finalStage,attemptId:prepared.finalCheckerAttemptId,findings:[{criterion:`${prepared.finalStage} checker criteria`,evidenceRefs:evidence.length?evidence:[resultRef],severity:["SAFETY","PERFORMANCE"].includes(prepared.finalStage)?"HIGH":"MEDIUM",causeLevel:"IMPLEMENTATION",summary:result?.summary||`${prepared.finalStage} checker failed.`}]});
        await this.store.appendExecutionLedger(projectRoot,current.task.taskId,{collection:"findingBatches",...findingBatch},{dedupeKey:`finding-batch:${findingBatch.batchId}`});
      }
      const accepted=executionLoop.acceptCheckerResult(pipeline,{candidate,stage:prepared.finalStage,attemptId:prepared.finalCheckerAttemptId,verdict:findingOutcome?"FAIL":"PASS",resultRef,findingBatch,generation:candidate.generation,bootSessionId:candidate.bootSessionId});
      if(!accepted.accepted)throw Object.assign(new Error("Late final checker result was rejected."),{code:"STALE_BINDING"});
      await this.store.updateExecutionLedger(projectRoot,current.task.taskId,value=>({...value,finalPipelines:(value.finalPipelines||[]).map(item=>item.pipelineId===accepted.pipeline.pipelineId?accepted.pipeline:item)}));
      if(findingOutcome){await this.store.updateState(projectRoot,current.task.taskId,value=>({...value,phase:"analysis",canonicalStage:prepared.finalStage,runStatus:"ACTIVE",fixState:{fixCycleId:`fix:${accepted.pipeline.pipelineId}`,findingBatchRef:findingBatch.batchId,impactRoot:null,status:"PENDING"},activePart:null,partSnapshot:null,workerContexts:{}}));return;}
      if(accepted.pipeline.status==="COMPLETE"){
        executionLoop.completeGate(accepted.pipeline,{candidateId:candidate.candidateId,candidateRevision:candidate.candidateRevision,rootHash:candidate.projectFingerprint.rootHash,baselineRevision:candidate.parentBaselineRevision,generation:candidate.generation,bootSessionId:candidate.bootSessionId});
        await this.releaseLease(projectRoot,current);return this.complete(projectRoot,current.task.taskId);
      }
      const nextStage=accepted.pipeline.order[accepted.pipeline.currentIndex];
      await this.store.updateState(projectRoot,current.task.taskId,value=>({...value,canonicalStage:nextStage,cursor:{...value.cursor,verificationLayer:nextStage},activePart:null,partSnapshot:null,recheckFor:null,finalTests:{...value.finalTests,checkers:accepted.pipeline.checkers}}));return;
    }
    if (state.phase === "named-verification") { await this.releaseLease(projectRoot, current); await this.store.updateState(projectRoot, current.task.taskId, value => ({...value, phase: "paused", resumePhase: value.namedVerification.savedResumeCheckpoint.phase, cursor: value.namedVerification.savedResumeCheckpoint.cursor, namedVerification: null, activePart: null, partSnapshot: null, recheckFor: null, coordination: {...value.coordination, claimLeaseId: null,partScopeExpansionCount:0}})); return; }
    const level = state.phase === "step-verification" ? (stepVerificationPasses(current.task.settingsBaseline)?"quick":"none") : current.task.settingsBaseline.verificationLevel, enabled = layersFor(level), currentIndex=LAYERS.indexOf(state.cursor.verificationLayer), nextLayer=enabled.find(layer=>LAYERS.indexOf(layer)>currentIndex)||null;
    if (nextLayer) { await this.store.updateState(projectRoot, current.task.taskId, value => ({...value, cursor: {...value.cursor, verificationLayer: nextLayer}, activePart: null, recheckFor: null})); return; }
    if (state.phase === "step-verification") { const steps = await this.plan.steps(current.paths.plan), stepIndex = steps.findIndex(step => step.id === state.cursor.stepId); return this.afterStepClean(projectRoot, current, steps, stepIndex); }
    await this.releaseLease(projectRoot, current); return this.complete(projectRoot, current.task.taskId);
  }

  async reconcileVerificationPolicy(projectRoot,current){
    if(!current||current.state.activeTurnId||current.state.activePart||!["step-verification","final-verification"].includes(current.state.phase))return false;
    if(current.state.phase==="final-verification"&&current.state.candidateSnapshotRef)return false;
    const level=current.state.phase==="step-verification"?(stepVerificationPasses(current.task.settingsBaseline)?"quick":"none"):current.task.settingsBaseline.verificationLevel,enabled=layersFor(level),layer=current.state.cursor.verificationLayer;
    if(enabled.includes(layer))return false;
    if(current.state.phase==="step-verification"){
      const steps=await this.plan.steps(current.paths.plan),index=steps.findIndex(step=>step.id===current.state.cursor.stepId);
      await this.afterStepClean(projectRoot,current,steps,index);
    }else{
      await this.releaseLease(projectRoot,current);
      await this.complete(projectRoot,current.task.taskId);
    }
    this.changed(projectRoot,current.task.taskId);
    return true;
  }

  async releaseLease(projectRoot, current) {
    const leaseId = current?.state?.coordination?.claimLeaseId; if (!leaseId) return;
    await this.coordinator(projectRoot).release(leaseId, {successful: true, reason: "part-and-verification-clean"});
    await this.store.updateState(projectRoot, current.task.taskId, state => ({...state, coordination: {...state.coordination, claimLeaseId: null, waitingFor: [],partScopeExpansionCount:0}}));
    await this.wakeWaiters(projectRoot);
  }

  async abandonLease(projectRoot,current,reason){
    if(!current)return null;
    const state=await this.store.updateState(projectRoot,current.task.taskId,async state=>{
      await this.assertNativeLifecycleCheckpoint(projectRoot,current.task.taskId,state,current.state);
      const leaseId=state.coordination?.claimLeaseId;
      if(leaseId)await this.coordinator(projectRoot).abandon(leaseId,{reason});
      return {...state,coordination:{...state.coordination,claimLeaseId:null,waitingFor:[],waitingSince:null,expansionRequired:null}};
    });
    await this.wakeWaiters(projectRoot);return state;
  }

  async wakeWaiters(projectRoot) {
    const tasks=await this.store.listTasks(projectRoot),byId=new Map(tasks.map(task=>[task.taskId,task]));
    const map=await this.coordinator(projectRoot).map(),ordered=(map.waiters||[]).slice().sort((left,right)=>String(left.waitingSince).localeCompare(String(right.waitingSince))||String(left.waiterKey).localeCompare(String(right.waiterKey)));
    const remaining=tasks.filter(task=>!ordered.some(waiter=>waiter.taskId===task.taskId));
    const resumed = [];
    for (const task of [...ordered.map(waiter=>byId.get(waiter.taskId)).filter(Boolean),...remaining]) {
      const current = await this.store.getTask(projectRoot, task.taskId); if (current?.state.phase !== "waiting-overlap") continue;
      const blockers = current.state.coordination.waitingFor || [], ownerResults = [];
      for (const blocker of blockers) {
        const owner = await this.store.getTask(projectRoot, blocker.taskId);
        const completed = owner?.state.completedParts?.filter(part => part.partId === blocker.partId).map(part => ({taskId: blocker.taskId, runId: blocker.runId, partId: blocker.partId, contractId: part.contractId, summary: part.summary, changed: part.changed, evidence: part.evidence || [], completedAt: part.completedAt})) || [];
        ownerResults.push(...completed);
      }
      await this.store.updateState(projectRoot, task.taskId, state => ({...state, phase: state.resumePhase || "implementation", resumePhase: null, postIntersection: {blockers, ownerResults, mustRereadActualState: true, releasedAt: timestamp()}, coordination: {...state.coordination, waitingFor: [],waitingSince:null}}));
      resumed.push(this.dispatch(projectRoot, task.taskId).catch(() => {}));
    }
    if (resumed.length) await Promise.all(resumed);
  }

  async complete(projectRoot, taskId) {
    const current = await this.store.getTask(projectRoot, taskId); if (!current) return null;
    if(this.humanCheck&&current.task.settingsBaseline.plannerChecksEnabled&&current.task.settingsBaseline.verificationParticipation==="user_ai"){
      const pending=await this.humanCheck.pending(current.paths.plan,current.state.humanCheckResults||{});
      if(pending.length){await this.store.updateState(projectRoot,taskId,state=>({...state,phase:"paused",resumePhase:"completed",...this.humanCheck.activate(pending),activePart:null,partSnapshot:null,error:null}));this.changed(projectRoot,taskId);return (await this.store.getTask(projectRoot,taskId)).task;}
    }
    await this.store.updateState(projectRoot, taskId, state => ({...state, phase: "completed", canonicalStage:"COMPLETE",runStatus:"TERMINAL",resumePhase: null, activePart: null, partSnapshot: null, cursor: {...state.cursor, verificationLayer: null}, planSteps:(state.planSteps||[]).map(step=>({...step,status:"completed"})), result: {requirementsRevision: current.task.requirements.activeRevision, sourceSetRevision: current.task.sourceSet.revision, planRevision: state.planRevision || null, settingsRevision:current.task.settingsHistory.at(-1)?.revision||1, evidence: state.completedParts.flatMap(item => item.evidence || []), completedAt: timestamp()}, error: null}));
    await this.event(projectRoot, {type: "workflow.completed", taskId}); this.changed(projectRoot, taskId); return (await this.store.getTask(projectRoot, taskId)).task;
  }

  async status(projectRoot, current, prepared, presentation) { try { await this.store.timeline(projectRoot).upsertStatus({capsuleId: `status:${current.task.selectedRunId}:${prepared.partId}`, taskId: current.task.taskId, taskLabel: current.task.title, runId: current.task.selectedRunId, partId: prepared.partId, presentation}); } catch (_) {} }

  controlCenterAdapter({base, catalog, stopNative, confirmStopReadonly} = {}) {
    const {invariant} = require("../multi-project/errors");
    invariant(typeof base?.detail === "function" && typeof catalog?.resolveReadonly === "function" && typeof stopNative === "function" && typeof confirmStopReadonly === "function", "INVALID_CONTROL", "Managed bridge needs native read/stop/confirmation owners.");
    const identity = value => JSON.stringify([value.projectId,value.projectUuid,value.sourceRoot,value.workingRoot,value.canvasStoreRoot,value.namespace,value.contextEpoch,value.accessMode,value.accessRevision,value.policyRevision]);
    const targetKeys = ["projectId","taskId","runId","taskRevision","runRevision"];
    const valid = request => {
      invariant(request.ownerType === "smart-memory" && request.nativeKind === "managed-task" && request.ownerId === request.taskId && typeof request.taskId === "string" && typeof request.runId === "string", "TARGET_MISMATCH", "Exact Managed task/run required.");
      const target = request.managedTarget;
      invariant(target && Object.keys(target).length === targetKeys.length && targetKeys.every(key => Object.hasOwn(target,key)) && target.projectId === request.projectId && target.taskId === request.taskId && target.runId === request.runId && Number.isSafeInteger(target.taskRevision) && target.taskRevision > 0 && Number.isSafeInteger(target.runRevision) && target.runRevision > 0 && request.expectedRevision === target.runRevision && request.expectedNativeRevision === target.runRevision, "TARGET_MISMATCH", "Captured native Managed revisions required.");
      invariant(["pause","stop"].includes(request.action) && typeof request.assertCurrent === "function", "ACTION_NOT_ALLOWED", "Managed bridge requires addressed pause/stop authority.");
    };
    const prepare = async original => {
      // Freeze external payload before the first asynchronous guard. Functions
      // remain trusted callbacks; renderer paths or extra target keys grant nothing.
      const request = {...original, managedTarget: clone(original.managedTarget)};
      valid(request);
      const host = await request.assertCurrent(), context = await catalog.resolveReadonly(request.projectId), captured = identity(context);
      invariant(context.projectId === request.projectId, "TARGET_MISMATCH", "Managed native project differs.");
      const input = {commandId:request.commandId,action:request.action === "stop" ? "interrupt" : "pause",binding:crypto.createHash("sha256").update(JSON.stringify([host,captured,request.nativeKind,request.ownerId,request.managedTarget,request.expectedNativeRevision])).digest("hex"),projectId:context.projectId,taskId:request.taskId,runId:request.runId,expectedTaskRevision:request.managedTarget.taskRevision,expectedRunRevision:request.managedTarget.runRevision};
      const effectGuard = async () => invariant(identity(await catalog.resolveReadonly(context.projectId)) === captured, "TARGET_MISMATCH", "Managed native project binding changed after accepted intent.");
      return {request,context,host,captured,input,effectGuard};
    };
    const ack = (receipt,replayed) => ({nativeConfirmation:receipt.stopProof ? "original-stop-confirmed" : "intent-committed",nativeConfirmed:Boolean(receipt.stopProof),effectScope:{projectId:receipt.projectId,taskId:receipt.taskId,runId:receipt.runId},controlReceipt:{commandId:receipt.commandId,revision:receipt.revision,replayed}});
    const bridge = {...base,
      detail: async request => {
        const value = await base.detail(request);
        invariant(value.ownerType === "smart-memory" && value.nativeKind === "managed-task" && value.taskId === value.ownerId && typeof value.runId === "string", "TARGET_MISMATCH", "Native Managed detail binding missing.");
        const context = await catalog.resolveReadonly(value.projectId), current = await this.store.getTaskReadonly(context.sourceRoot,value.taskId,{runId:value.runId,signal:request.signal});
        invariant(current?.state && current.task.projectId === value.projectId && current.task.runIds.includes(value.runId) && current.state.revision === value.revision && current.task.revision === value.taskRevision, "CENTER_READ_CHANGED", "Managed detail changed while capturing controls.");
        const running = current.task.selectedRunId === value.runId && current.state.lightweightFlow?.owner === FLOW_OWNER && current.state.lightweightFlow.taskState === "running" && isActivePhase(current.state.phase);
        return {...value,controlRevision:current.state.revision,managedTarget:{projectId:value.projectId,taskId:value.taskId,runId:value.runId,taskRevision:current.task.revision,runRevision:current.state.revision},allowedActions:running ? [...(current.state.pauseAfterCurrentTurn ? [] : ["pause"]),"stop"] : []};
      },
      findCommand: async original => {
        const {context,input} = await prepare(original), receipt = await this.store.controlReceiptReadonly(context.sourceRoot,input);
        return receipt ? {commandId:receipt.commandId} : null;
      },
      command: async original => {
        const {request,context,input,host,captured,effectGuard} = await prepare(original);
        const result = await this.controlIntentExact(context.sourceRoot,input,{replayOnly:request.replayOnly === true,assertCurrent:async () => {
          invariant(await request.assertCurrent() === host && identity(await catalog.resolveReadonly(context.projectId)) === captured, "TARGET_MISMATCH", "Managed host/project binding changed before commit.");
          const latest = await bridge.detail(request);
          invariant(latest.allowedActions.includes(request.action), "ACTION_NOT_ALLOWED", "Managed native action is no longer available.");
          invariant(latest.taskId === input.taskId && latest.runId === input.runId && latest.taskRevision === input.expectedTaskRevision && latest.revision === request.expectedNativeRevision, "STALE_REVISION", "Managed native source changed before commit.");
        }});
        const receipt = result.receipt;
        if (receipt.action === "pause" || receipt.stopProof) return ack(receipt,result.replayed);
        try {
          await effectGuard();
          await stopNative(context,clone(receipt),{assertCurrent:effectGuard});
          // This trusted callback must only observe evidence. It runs inside the
          // existing native project writer and must never call a writer/stop.
          const settled = await this.store.settleControlStopExact(context.sourceRoot,input,{assertCurrent:effectGuard,confirmEffect:value=>confirmStopReadonly(context,value)});
          return ack(settled.receipt,result.replayed);
        } catch (error) {
          return {...ack(receipt,result.replayed),nativeConfirmed:false,error:{code:error.code || "NATIVE_STOP_UNCONFIRMED"}};
        }
      }
    };
    return bridge;
  }

  controlIntentExact(projectRoot, input, options = {}) {
    return this.#publishControlIntent(projectRoot, input, options, false);
  }

  interruptRunExact(projectRoot, input, options = {}) {
    return this.#publishControlIntent(projectRoot, input, options, true);
  }

  async #publishControlIntent(projectRoot, input, options, wholeRun) {
    input = clone(input);
    // Store freezes the request before waiting on its native project writer.
    const publish = wholeRun ? this.store.interruptRunExact.bind(this.store) : this.store.controlIntentExact.bind(this.store);
    const result = await publish(projectRoot, input, state => {
      if (state.lightweightFlow?.owner !== FLOW_OWNER) throw Object.assign(new Error("Legacy Managed control is unavailable."), {code: "LEGACY_WORKFLOW_UNSUPPORTED"});
      if (["completed", "closed"].includes(state.phase)) {
        // An accepted whole-run Stop may arrive after natural completion. Record
        // its original command without reviving/pausing the terminal run. Physical
        // completion still requires independent full-owner proof in Main.
        if (wholeRun && input.action === "interrupt") return state;
        throw Object.assign(new Error("Managed run already terminal."), {code: "CONTROL_NOT_APPLICABLE"});
      }
      if (input.action === "pause" && (state.activeTurnId || state.pendingTransition)) return {...state, pauseAfterCurrentTurn: true};
      const flow = clone(state.lightweightFlow);
      flow.taskState = "paused";
      flow.pause = {reason: input.action === "interrupt" ? "emergency-interrupt" : "user", operation: clone(flow.current), canResume: true, pausedAt: timestamp()};
      flow.current.status = "paused";
      const fileEffects = input.action === "interrupt" && state.partSnapshot?.mutating === true
        ? (state.fileEffects || []).map(effect => effect.stepId === flow.current.stepId && effect.state === "started" ? {...effect, state: "unknown", evidence: [{message: "Interrupted native turn requires actual project reconciliation."}]} : effect)
        : state.fileEffects;
      return this.lightweightStatePatch({...state, pauseAfterCurrentTurn: false, dispatchGeneration: state.dispatchGeneration + (input.action === "interrupt" ? 1 : 0), fileEffects}, flow, {clearActive: true});
    }, options);
    if (!result.replayed) { try { this.changed(projectRoot, result.receipt.taskId); } catch (error) { return {...result, notificationError: String(error.message || error)}; } }
    return result;
  }

  assertDispatchCheckpoint(state, expected, {starting = false} = {}) {
    const flow = state?.lightweightFlow, previous = expected?.lightweightFlow;
    if (!state || state.runId !== expected.runId || state.dispatchGeneration !== expected.dispatchGeneration || flow?.owner !== FLOW_OWNER || flow.taskState !== "running" || !isActivePhase(state.phase) || flow.current?.operationId !== previous?.current?.operationId || (starting ? !state.activeTurnId : Boolean(state.activeTurnId) || state.pauseAfterCurrentTurn)) throw Object.assign(new Error("Managed dispatch checkpoint changed."), {code: "CONTROL_STATE_CHANGED"});
  }

  async setPauseAfterCurrentTurn(projectRoot, taskId, enabled = true) {
    const current=await this.store.getTask(projectRoot,taskId);
    if(!current)throw new Error("Задача не найдена.");
    if(["completed","closed"].includes(current.state.phase))return current.state;
    if(enabled&&!current.state.pendingTransition&&!current.state.activeTurnId)return this.pauseNow(projectRoot,taskId,current.state.phase);
    const state=await this.store.updateState(projectRoot,taskId,value=>({...value,pauseAfterCurrentTurn:Boolean(enabled)}));
    this.changed(projectRoot,taskId);
    return state;
  }
  async pauseNow(projectRoot, taskId, phase = null) {
    const current=await this.store.getTask(projectRoot,taskId);if(!current)throw new Error("Задача не найдена.");
    if(current.state.lightweightFlow?.owner!==FLOW_OWNER)throw Object.assign(new Error("Старый запуск нельзя поставить на паузу: создайте новую задачу."),{code:"LEGACY_WORKFLOW_UNSUPPORTED"});
    const flow=clone(current.state.lightweightFlow);flow.taskState="paused";flow.pause={reason:"user",operation:clone(flow.current),canResume:true,pausedAt:timestamp()};flow.current.status="paused";const state=await this.store.updateState(projectRoot,taskId,value=>this.lightweightStatePatch({...value,pauseAfterCurrentTurn:false},flow,{clearActive:true}));this.changed(projectRoot,taskId);return state;
  }
  async interrupt(projectRoot, taskId) {
    const current=await this.store.getTask(projectRoot,taskId);if(!current)throw new Error("Задача не найдена.");if(["completed","closed","paused"].includes(current.state.phase))return current.task;
    if(current.state.lightweightFlow?.owner!==FLOW_OWNER)throw Object.assign(new Error("Старый запуск нельзя продолжать после прерывания: создайте новую задачу."),{code:"LEGACY_WORKFLOW_UNSUPPORTED"});
    const flow=clone(current.state.lightweightFlow),contextId=current.state.workerContexts?.[flow.current.contextKey]?.contextId||null,mutating=current.state.partSnapshot?.mutating===true;flow.taskState="paused";flow.pause={reason:"emergency-interrupt",operation:clone(flow.current),canResume:true,pausedAt:timestamp()};flow.current.status="paused";await this.store.updateState(projectRoot,taskId,state=>this.lightweightStatePatch({...state,dispatchGeneration:state.dispatchGeneration+1,fileEffects:mutating?(state.fileEffects||[]).map(effect=>effect.stepId===flow.current.stepId&&effect.state==="started"?{...effect,state:"unknown",evidence:[{message:"Ход прерван после запуска модели; тот же исполнитель сначала сверит фактический проект."}]}:effect):state.fileEffects},flow,{clearActive:true}));this.changed(projectRoot,taskId);if(contextId)await this.chatService.interruptManagedTurn(contextId).catch(()=>false);return (await this.store.getTask(projectRoot,taskId)).task;
  }
  async recoverAcceptedPlanTransition(projectRoot,current){
    const state=current?.state,analysisContracts=["PC-02","PC-03A","PC-03B"],last=[...(state?.completedParts||[])].reverse().find(part=>analysisContracts.includes(part?.contractId)),code=String(state?.error?.evidence?.[0]?.code||""),reason=String(state?.recovery?.reason||""),stage=Math.max(0,Number(state?.analysisStage||0)),checkpointStage=analysisContracts.indexOf(last?.contractId);
    const failedTransition=state?.phase==="needs-attention"&&reason==="accepted-turn-transition-failed"&&code==="INVALID_PLAN";
    const interruptedTransition=new Set(["paused","needs-attention"]).has(state?.phase)&&reason==="application-shutdown"&&checkpointStage===stage;
    if(state?.resumePhase!=="analysis"||checkpointStage<0||(!failedTransition&&!interruptedTransition))return false;
    const previousRevision=Number(state.planRevision||0),previous=previousRevision?await this.plan.read(path.join(current.paths.planRevisions,`${previousRevision}.md`)):"",candidate=normalizeStepIds(await this.plan.read(current.paths.plan),previous),requirements=current.task.requirements.revisions.at(-1)?.items||[],foundation=state.foundation||await this.resolveFoundation(projectRoot,current.task.taskId);
    try{this.plan.validator.assert(candidate,{requirementIds:requirements.map(item=>item.id).filter(Boolean),sourceIds:current.task.sourceSet.members.filter(item=>!item.removedAt&&item.role==="required").map(item=>item.sourceId),foundation,semantic:true});}catch(error){if(interruptedTransition)return false;throw error;}
    const latest=await this.store.getTask(projectRoot,current.task.taskId);
    await this.store.publishPlanRevision(projectRoot,current.task.taskId,candidate,{expectedRunRevision:latest.state.revision,plan:this.plan,validationOptions:{requirementIds:requirements.map(item=>item.id).filter(Boolean),sourceIds:current.task.sourceSet.members.filter(item=>!item.removedAt&&item.role==="required").map(item=>item.sourceId),foundation,semantic:true}});
    const lastStage=2;
    await this.store.updateState(projectRoot,current.task.taskId,value=>{
      const base={...value,resumePhase:null,activeTurnId:null,activePart:null,partSnapshot:null,continuationRequested:true,pendingIntent:null,error:null,recovery:{required:false,reason:null},recoveryState:"IDLE",runStatus:"ACTIVE"};
      if(stage<lastStage)return {...base,phase:"analysis",analysisStage:stage+1,canonicalStage:["IDEA","TECH","PLAN"][stage+1]||"PLAN"};
      const first=(value.planSteps||[]).find(step=>!step.dispatchOnly);
      return {...base,phase:"implementation",analysisStage:null,canonicalStage:"EXECUTION",cursor:{stepId:first?.stepId||null,verificationLayer:null},planSteps:(value.planSteps||[]).map(step=>step.stepId===first?.stepId?{...step,status:"active"}:step)};
    });
    await this.event(projectRoot,{type:"workflow.transition.recovered",taskId:current.task.taskId,runId:current.task.selectedRunId,partId:last.partId,contractId:last.contractId,reason:"canonical-plan-revalidated"});
    return true;
  }

  async resumeReplayableAnalysisAfterShutdown(projectRoot,current){
    const state=current?.state;
    if(!new Set(["paused","needs-attention"]).has(state?.phase)||state?.resumePhase!=="analysis"||state?.recovery?.reason!=="application-shutdown")return false;
    await this.store.updateState(projectRoot,current.task.taskId,value=>({...value,phase:"analysis",resumePhase:null,activeTurnId:null,activePart:null,partSnapshot:null,continuationRequested:true,pendingIntent:null,error:null,recovery:{required:false,reason:null},recoveryState:"IDLE",runStatus:"ACTIVE",canonicalStage:["IDEA","TECH","PLAN"][Math.max(0,Number(value.analysisStage||0))]||"PLAN"}));
    await this.event(projectRoot,{type:"workflow.analysis.resumed",taskId:current.task.taskId,runId:current.task.selectedRunId,reason:"replayable-after-application-shutdown"});
    return true;
  }

  async recoverFailedLightweightTransition(projectRoot,current){
    const state=current?.state,pending=state?.pendingTransition,flow=state?.lightweightFlow,operation=pending?.operation;
    const repairPlanTransition=state?.phase==="needs-attention"&&flow?.taskState==="failed"&&pending?.status==="failed"&&operation?.kind===OPERATIONS.REPAIR_PLAN_REVIEWER&&String(pending?.lastError?.code||flow?.failure?.code||"")==="LIGHTWEIGHT_PROTOCOL_ERROR",message=String(pending?.lastError?.message||flow?.failure?.message||"");
    const replayableReviewDefectReference=repairPlanTransition&&/repair plan references unknown or resolved defect DEF-[A-Za-z0-9-]+/iu.test(message);
    if(replayableReviewDefectReference){const next=clone(flow);next.taskState="running";next.pause=null;next.failure=null;next.current={...clone(operation),status:"pending",updatedAt:timestamp()};await this.store.updateState(projectRoot,current.task.taskId,value=>this.lightweightStatePatch({...value,pendingTransition:{...value.pendingTransition,status:"pending",attempt:0,nextAttemptAt:null,lastError:null,updatedAt:timestamp()},error:null,retry:{consecutiveFailures:0,attempt:0,nextAt:null},recovery:{required:false,reason:null},recoveryState:"IDLE"},next,{clearActive:true}));await this.event(projectRoot,{type:"workflow.lightweight.transition.recovered",taskId:current.task.taskId,runId:current.task.selectedRunId,transitionId:pending.transitionId,operationKind:operation.kind,reason:"repair-plan-review-defects-reclassified",fixCycleId:operation.fixCycleId});this.changed(projectRoot,current.task.taskId);return true;}
    const invalidAcceptedRepairPlan=repairPlanTransition&&/accepted repair plan has no steps|опубликованный план не содержит исполнимых шагов/iu.test(message);
    if(!invalidAcceptedRepairPlan)return false;
    const next=clone(flow),cycle=next.fixCycles.find(item=>item.fixCycleId===operation.fixCycleId);if(!cycle)return false;
    const issue={basis:"Кодовая проверка ремонтного плана",problem:"Опубликованный ремонтный план не содержит распознаваемых исполнимых разделов `## Шаг N`.",expected:"Исправить тот же ремонтный план: каждый исполнимый leaf должен быть разделом `## Шаг N` со stable `sm-step-id` и полным контрактом шага.",evidence:String(pending.lastError?.message||flow.failure?.message||"Accepted repair plan has no steps."),scope:{kind:"file",value:path.basename(this.lightweightRepairPlanPath(current,operation.fixCycleId))},severity:"blocking"};
    cycle.status="planning";cycle.planStatus="revising";cycle.steps=[];cycle.reviewIssues=[...(cycle.reviewIssues||[]).filter(item=>item.problem!==issue.problem),issue];next.taskState="running";next.pause=null;next.failure=null;next.current=this.lightweightOperation(OPERATIONS.REPAIR_PLANNER,{fixCycleId:operation.fixCycleId});
    await this.store.updateState(projectRoot,current.task.taskId,value=>this.lightweightStatePatch({...value,pendingTransition:null,error:null,retry:{consecutiveFailures:0,attempt:0,nextAt:null},recovery:{required:false,reason:null},recoveryState:"IDLE"},next,{clearActive:true}));
    await this.event(projectRoot,{type:"workflow.lightweight.transition.recovered",taskId:current.task.taskId,runId:current.task.selectedRunId,transitionId:pending.transitionId,operationKind:operation.kind,reason:"invalid-accepted-repair-plan",fixCycleId:operation.fixCycleId});
    this.changed(projectRoot,current.task.taskId);return true;
  }

  assertNativeInterruptionSettled(state) {
    if ((state?.nativeControls?.receipts || []).some(receipt => receipt.action === "interrupt" && !receipt.stopProof)) throw Object.assign(new Error("Остановка исходного рабочего хода ещё не подтверждена."), {code: "NATIVE_STOP_UNCONFIRMED"});
  }

  async assertNativeLifecycleCheckpoint(projectRoot,taskId,state,expected=state){
    this.assertNativeInterruptionSettled(state);
    if(state?.nativeControls)await this.store.assertNativeControlStopsReadonly(projectRoot,taskId);
    if(!state||state.runId!==expected?.runId||state.revision!==expected.revision||state.dispatchGeneration!==expected.dispatchGeneration||state.lightweightFlow?.current?.operationId!==expected.lightweightFlow?.current?.operationId)throw Object.assign(new Error("Managed lifecycle checkpoint changed."),{code:"CONTROL_STATE_CHANGED"});
  }

  async continue(projectRoot, taskId, {selectCurrent=true} = {}) {
    let before=await this.store.getTask(projectRoot,taskId);if(!before)throw new Error("Задача не найдена.");
    if(before.state.nativeControls)await this.store.assertNativeControlStopsReadonly(projectRoot,taskId);
    this.assertNativeInterruptionSettled(before.state);
    if(before.state.lightweightFlow?.owner!==FLOW_OWNER)throw Object.assign(new Error("Старые задачи не мигрируются и не продолжаются. Создайте новую задачу."),{code:"LEGACY_WORKFLOW_UNSUPPORTED"});
    if(before.state.activeHumanCheck)throw Object.assign(new Error("Сначала завершите ожидающую проверку результата."),{code:"HUMAN_CHECK_REQUIRED"});
    const resumable=before.state.lightweightFlow.taskState==="paused",recoverableTransition=before.state.phase==="needs-attention"&&before.state.lightweightFlow.taskState==="failed"&&before.state.pendingTransition?.status==="failed";
    if(!resumable&&!recoverableTransition)return before.task;
    // Access validation is deliberately first: a failed preflight must not migrate or
    // otherwise advance the durable execution checkpoint.
    before=await this.preflightTaskAccess(projectRoot,taskId);
    if(recoverableTransition){if(!await this.recoverFailedLightweightTransition(projectRoot,before))return before.task;if(selectCurrent)await this.store.setCurrentTask(projectRoot,taskId);this.requestDispatch(projectRoot,taskId);return (await this.store.getTask(projectRoot,taskId)).task;}
    const supersede=before.state.lightweightFlow.pause?.reason==="emergency-interrupt";
    const flow=resumeFlow(before.state.lightweightFlow);await this.store.updateState(projectRoot,taskId,async state=>{if(state.nativeControls)await this.store.assertNativeControlStopsReadonly(projectRoot,taskId);this.assertNativeInterruptionSettled(state);if(state.revision!==before.state.revision||state.runId!==before.state.runId||state.dispatchGeneration!==before.state.dispatchGeneration||state.lightweightFlow?.taskState!=="paused"||state.lightweightFlow.current?.operationId!==before.state.lightweightFlow.current?.operationId)throw Object.assign(new Error("Managed resume checkpoint changed."),{code:"CONTROL_STATE_CHANGED"});return this.lightweightStatePatch({...state,pauseAfterCurrentTurn:false,pendingIntent:null,error:null,retry:{consecutiveFailures:0,attempt:0,nextAt:null},recovery:{required:false,reason:null},recoveryState:"IDLE"},flow,{clearActive:true});});
    if(selectCurrent)await this.store.setCurrentTask(projectRoot,taskId);this.requestDispatch(projectRoot,taskId,{supersede});this.changed(projectRoot,taskId);return (await this.store.getTask(projectRoot,taskId)).task;
  }

  async prepareForProviderSwitch(projectRoot, trigger = null) {
    const affected=[],tasks=[],loaded=[];
    const triggerTaskId=String(trigger?.taskId||"").trim(),triggerRunId=String(trigger?.runId||"").trim(),triggerError=String(trigger?.error||"");
    const exactActiveTaskIds=Array.isArray(trigger?.activeTaskIds)?new Set(trigger.activeTaskIds.map(value=>String(value).trim()).filter(Boolean)):null;
    const workflowState=await this.store.getWorkflowState(projectRoot);
    for(const task of await this.store.listTasks(projectRoot)){const current=await this.store.getTask(projectRoot,task.taskId);if(current)loaded.push(current);}
    let lastRunningTaskId=String(workflowState.lastRunningTaskId||"").trim();
    if(!lastRunningTaskId){
      const legacyCandidate=loaded.filter(current=>PROVIDER_SWITCH_ACTIVE_PHASES.has(current.state.phase)||isQuotaPause(current.state.lightweightFlow)).sort((left,right)=>Date.parse(right.state.lightweightFlow?.current?.updatedAt||right.state.updatedAt||0)-Date.parse(left.state.lightweightFlow?.current?.updatedAt||left.state.updatedAt||0))[0]||null;
      lastRunningTaskId=legacyCandidate?.task.taskId||"";
      if(lastRunningTaskId)await this.store.markTaskRunning(projectRoot,lastRunningTaskId);
    }
    const resumeTaskId=triggerTaskId||lastRunningTaskId||String(workflowState.selectedTaskId||"").trim()||null;
    for(const current of loaded){
      const task=current.task;
      if(current.state.lightweightFlow?.owner!==FLOW_OWNER)continue;
      const isTrigger=Boolean(triggerTaskId&&task.taskId===triggerTaskId&&(!triggerRunId||current.task.selectedRunId===triggerRunId));
      const activelyAffected=PROVIDER_SWITCH_ACTIVE_PHASES.has(current.state.phase)&&(!exactActiveTaskIds||exactActiveTaskIds.has(task.taskId));
      const pauseReason=String(current.state.lightweightFlow.pause?.reason||"");
      const triggerPause=Boolean(isTrigger&&current.state.phase==="paused"&&current.state.lightweightFlow.taskState==="paused"&&String(trigger?.errorCode||"").toLowerCase()==="usage_limit_exceeded"&&(!triggerError||pauseReason===triggerError));
      const rememberedQuotaPause=Boolean(!exactActiveTaskIds&&!triggerTaskId&&task.taskId===resumeTaskId&&current.state.phase==="paused"&&isQuotaPause(current.state.lightweightFlow));
      if(!activelyAffected&&!triggerPause&&!rememberedQuotaPause)continue;
      const flow=clone(current.state.lightweightFlow);flow.taskState="paused";flow.current.status="paused";flow.pause={reason:"provider-account-switch",operation:clone(flow.current),canResume:true,pausedAt:timestamp()};
      await this.store.updateState(projectRoot,task.taskId,state=>({...this.lightweightStatePatch({...state,dispatchGeneration:Number(state.dispatchGeneration||0)+1,workerContexts:{},fileEffects:state.partSnapshot?.mutating?(state.fileEffects||[]).map(effect=>effect.stepId===flow.current.stepId&&effect.state==="started"?{...effect,state:"unknown",evidence:[{message:"Смена провайдера после запуска модели; требуется сверка фактического проекта."}]}:effect):state.fileEffects},flow,{clearActive:true}),error:{class:"provider-switch",retryable:false,evidence:[{kind:"account-generation",message:"Codex-аккаунт меняется; текущая операция сохранена и будет продолжена."}]}}));
      await this.event(projectRoot,{type:"workflow.provider-switch.prepared",taskId:task.taskId,runId:current.task.selectedRunId,hadActivePart:Boolean(current.state.partSnapshot),owner:FLOW_OWNER,triggered:isTrigger});this.changed(projectRoot,task.taskId);affected.push(task.taskId);tasks.push({taskId:task.taskId,runId:current.task.selectedRunId,operationId:flow.current?.operationId||null,triggered:isTrigger,triggerError:isTrigger?triggerError:null});
    }
    return {projectRoot,taskIds:affected,tasks,resumeTaskId};
  }

  async resumeAfterProviderSwitch(checkpoint) {
    const projectRoot=checkpoint?.projectRoot,taskIds=checkpoint?.taskIds||[];
    if(!projectRoot)return [];
    const entries=new Map((checkpoint?.tasks||[]).map(entry=>[entry.taskId,entry]));
    const resumed=[];
    for(const taskId of taskIds){
      const current=await this.store.getTask(projectRoot,taskId);
      const entry=entries.get(taskId)||null;
      if(!current||!["needs-attention","paused"].includes(current.state.phase)||(entry?.runId&&current.task.selectedRunId!==entry.runId))continue;
      if(entry?.operationId&&current.state.lightweightFlow?.current?.operationId!==entry.operationId)continue;
      const providerSwitchPause=current.state.error?.class==="provider-switch";
      const triggerPause=Boolean(entry?.triggered&&current.state.phase==="paused"&&current.state.lightweightFlow?.taskState==="paused"&&entry.triggerError&&current.state.lightweightFlow.pause?.reason===entry.triggerError);
      if(!providerSwitchPause&&!triggerPause)continue;
      await this.continue(projectRoot,taskId,{selectCurrent:false});resumed.push(taskId);
      await this.event(projectRoot,{type:"workflow.provider-switch.resumed",taskId,runId:current.task.selectedRunId});
    }
    const resumeTaskId=String(checkpoint?.resumeTaskId||"").trim();
    if(resumeTaskId&&resumed.includes(resumeTaskId))await this.store.setCurrentTask(projectRoot,resumeTaskId);
    else if(resumed.length===1)await this.store.setCurrentTask(projectRoot,resumed[0]);
    return resumed;
  }

  async resumeProviderSwitchTasks(projectRoot){
    if(!projectRoot)return [];
    const taskIds=[];
    for(const task of await this.store.listTasks(projectRoot)){const current=await this.store.getTask(projectRoot,task.taskId);if(["needs-attention","paused"].includes(current?.state.phase)&&current.state.error?.class==="provider-switch")taskIds.push(task.taskId);}
    return this.resumeAfterProviderSwitch({projectRoot,taskIds});
  }
  async continueCurrent(projectRoot) { const current = await this.store.getCurrentTask(projectRoot); if (!current) throw new Error("Нет выбранной задачи."); return this.continue(projectRoot, current.task.taskId); }
  async selectCurrent(projectRoot, taskId) { const selected = await this.store.setCurrentTask(projectRoot, taskId); this.changed(projectRoot, taskId); return selected; }
  async restart(projectRoot, taskId, options = {}) { let current = await this.store.getTask(projectRoot, taskId); this.assertNativeInterruptionSettled(current?.state); if(current?.state?.nativeControls)await this.store.assertNativeControlStopsReadonly(projectRoot,taskId); if (current?.state.activeTurnId) { await this.interrupt(projectRoot, taskId); current=await this.store.getTask(projectRoot,taskId); } await this.coordinator(projectRoot).cancelWaiter({taskId,runId:current?.task.selectedRunId}); await this.abandonLease(projectRoot,current,"explicit-restart"); await this.store.restartTask(projectRoot, taskId, options); if (options.startImmediately !== false) await this.startLifecycle(projectRoot, taskId); return (await this.store.getTask(projectRoot, taskId)).task; }
  async restartCurrent(projectRoot, options = {}) { const current = await this.store.getCurrentTask(projectRoot); if (!current) throw new Error("Нет выбранной задачи."); return this.restart(projectRoot, current.task.taskId, options); }

  // Explicit native close uses a strict original-run CAS at the lifecycle commit.
  // No coordinator/physical stop is invoked while the project writer is held.
  async closeRunExact(projectRoot, taskId, input) {
    const {assertCurrent, ...expectedTarget} = {...input};
    let closing;
    const closed = await this.store.updateState(projectRoot, taskId, async state => {
      this.assertNativeInterruptionSettled(state);
      if (state.nativeControls) await this.store.assertNativeControlStopsReadonly(projectRoot, taskId);
      closing = clone(state);
      if (state.activeTurnId) {
        if (state.lightweightFlow?.owner !== FLOW_OWNER) throw Object.assign(new Error("Legacy Managed control is unavailable."), {code: "LEGACY_WORKFLOW_UNSUPPORTED"});
        const flow = clone(state.lightweightFlow);
        flow.taskState = "paused";
        flow.pause = {reason: "emergency-interrupt", operation: clone(flow.current), canResume: true, pausedAt: timestamp()};
        flow.current.status = "paused";
        const fileEffects = state.partSnapshot?.mutating === true ? (state.fileEffects || []).map(effect => effect.stepId === flow.current.stepId && effect.state === "started" ? {...effect, state: "unknown", evidence: [{message: "Interrupted native turn requires actual project reconciliation."}]} : effect) : state.fileEffects;
        state = this.lightweightStatePatch({...state, dispatchGeneration: state.dispatchGeneration + 1, fileEffects}, flow, {clearActive: true});
      }
      return {...state, phase: "closed", resumePhase: null, pauseAfterCurrentTurn: false, activePart: null, partSnapshot: null};
    }, null, {expectedTarget, assertCurrent});
    const committed = {...expectedTarget, expectedRunRevision: closed.revision};
    if (assertCurrent) await assertCurrent();
    const contextId = closing.workerContexts?.[closing.lightweightFlow?.current?.contextKey]?.contextId;
    if (closing.activeTurnId && contextId) await this.chatService.interruptManagedTurn(contextId).catch(() => false);
    await this.coordinator(projectRoot).cancelWaiter({taskId, runId: expectedTarget.runId});
    if (closing.coordination?.claimLeaseId) await this.coordinator(projectRoot).abandon(closing.coordination.claimLeaseId, {reason: "explicit-close"});
    await this.store.updateState(projectRoot, taskId, state => ({...state, coordination: {...state.coordination, claimLeaseId: null, waitingFor: [], waitingSince: null, expansionRequired: null}}), null, {expectedTarget: committed, assertCurrent});
    const selected = await this.store.getWorkflowState(projectRoot);
    if (selected.selectedTaskId === taskId) await this.store.setCurrentTask(projectRoot, null, {expectedCurrent: {...expectedTarget, taskId}});
    await this.wakeWaiters(projectRoot);
    this.changed(projectRoot, taskId);
    return (await this.store.getTaskReadonly(projectRoot, taskId, {runId: expectedTarget.runId})).task;
  }

  async close(projectRoot, taskId, expected = null) { if (expected) return this.closeRunExact(projectRoot, taskId, expected); let current = await this.store.getTask(projectRoot, taskId); this.assertNativeInterruptionSettled(current?.state); if(current?.state?.nativeControls)await this.store.assertNativeControlStopsReadonly(projectRoot,taskId); if (!current) throw new Error("Задача не найдена."); if (current.state.activeTurnId) { await this.interrupt(projectRoot, taskId); current=await this.store.getTask(projectRoot,taskId); } await this.coordinator(projectRoot).cancelWaiter({taskId,runId:current.task.selectedRunId}); const abandoned=await this.abandonLease(projectRoot,current,"explicit-close"); await this.store.updateState(projectRoot, taskId, async state => {await this.assertNativeLifecycleCheckpoint(projectRoot,taskId,state,abandoned);return {...state, phase: "closed", resumePhase: null, pauseAfterCurrentTurn:false, activePart: null, partSnapshot: null};}); const selected = await this.store.getWorkflowState(projectRoot); if (selected.selectedTaskId === taskId) await this.store.setCurrentTask(projectRoot, null); this.changed(projectRoot, taskId); return (await this.store.getTask(projectRoot, taskId)).task; }

  async selectStep(projectRoot, taskId, stepId) {
    let current=await this.store.getTask(projectRoot,taskId);if(!current||current.state.phase!=="paused")throw new Error("Шаг выбирается только в paused.");await this.assertNativeLifecycleCheckpoint(projectRoot,taskId,current.state);current=await this.preflightTaskAccess(projectRoot,taskId);await this.assertNativeLifecycleCheckpoint(projectRoot,taskId,current.state);
    if(current.state.lightweightFlow?.owner!==FLOW_OWNER)throw Object.assign(new Error("Старые задачи не поддерживаются."),{code:"LEGACY_WORKFLOW_UNSUPPORTED"});
    if(current.state.lightweightFlow.usePlan===false||current.state.lightweightFlow.implementationMode!=="steps"||current.state.lightweightFlow.plan?.status!=="accepted")throw Object.assign(new Error("Выбор шага доступен только для принятого плана с пошаговым внедрением."),{code:"PLAN_STEP_SELECTION_UNAVAILABLE"});
    const flow=clone(current.state.lightweightFlow),step=flow.steps.find(item=>item.stepId===stepId);if(!step)throw new Error("Шаг не найден.");if(step.status==="accepted")throw new Error("Принятый шаг нельзя запустить повторно выбором позиции.");const abandoned=await this.abandonLease(projectRoot,current,"manual-step-selection");flow.taskState="running";flow.pause=null;step.status="working";flow.current=this.lightweightOperation(OPERATIONS.STEP_EXECUTOR,{stepId});await this.store.updateState(projectRoot,taskId,async state=>{await this.assertNativeLifecycleCheckpoint(projectRoot,taskId,state,abandoned);return this.lightweightStatePatch(state,flow,{clearActive:true});});this.dispatch(projectRoot,taskId).catch(()=>{});return (await this.store.getTask(projectRoot,taskId)).task;
  }
  async verifyScope() { throw Object.assign(new Error("Именованная проверка старого lifecycle отключена. Используйте настроенные независимые финальные аудиты лёгкого контура."),{code:"COMMAND_NOT_SUPPORTED"}); }
  async reanalyze(projectRoot,taskId){
    let current=await this.store.getTask(projectRoot,taskId);
    if(!current||current.state.lightweightFlow?.owner!==FLOW_OWNER||current.state.lightweightFlow.taskState!=="paused")throw new Error("Повторный анализ запускается только для приостановленной задачи лёгкого контура.");
    await this.assertNativeLifecycleCheckpoint(projectRoot,taskId,current.state);
    const previous=current.state.lightweightFlow;
    if(previous.usePlan===false||previous.planSource!=="generated"||previous.plan?.status==="accepted")throw Object.assign(new Error("Повторный анализ доступен только до принятия авторского плана."),{code:"REANALYSIS_UNAVAILABLE"});
    current=await this.preflightTaskAccess(projectRoot,taskId);
    await this.coordinator(projectRoot).cancelWaiter({taskId,runId:current.task.selectedRunId});
    const abandoned=await this.abandonLease(projectRoot,current,"explicit-reanalysis");
    const settings=current.task.settingsBaseline;
    const flow=beginLightweightFlow(createFlow({auditorIds:settings.finalChecks,implementationMode:settings.implementationMode,stepCheckEnabled:settings.stepCheckEnabled,usePlan:true,planSource:"generated",acceptedSteps:null,planBinding:current.state.planBinding||previous.planBinding,useVerificationPlan:previous.useVerificationPlan,verificationChecks:previous.verificationChecks,maxCorrectionCycles:previous.maxCorrectionCycles,finalVerificationMode:previous.finalVerificationMode,visualVerificationMode:previous.visualVerificationMode}));
    await this.store.updateState(projectRoot,taskId,async state=>{await this.assertNativeLifecycleCheckpoint(projectRoot,taskId,state,abandoned);return this.lightweightStatePatch({...state,workerContexts:{},error:null,coordination:{...state.coordination,mapRevision:null,waitingFor:[],waitingSince:null}},flow,{clearActive:true});});
    this.dispatch(projectRoot,taskId).catch(()=>{});this.changed(projectRoot,taskId);
    return (await this.store.getTask(projectRoot,taskId)).task;
  }
  async changePlan(projectRoot,taskId,payload={}) {
    const current=await this.store.getTask(projectRoot,taskId);
    if(!current||current.state.phase!=="paused")throw new Error("Change-plan запускается только из paused.");
    await this.assertNativeLifecycleCheckpoint(projectRoot,taskId,current.state);
    const checkpoint={phase:current.state.resumePhase||"implementation",cursor:current.state.cursor};
    const request=String(payload.request||payload.delta||payload.description||"").trim();
    if(!request)throw new Error("Нужно явно описать изменение будущего плана.");
    if(current.state.lightweightFlow?.owner!==FLOW_OWNER)throw Object.assign(new Error("Старые задачи не поддерживаются."),{code:"LEGACY_WORKFLOW_UNSUPPORTED"});
    if(current.state.lightweightFlow.usePlan===false||current.state.lightweightFlow.planSource!=="generated")throw Object.assign(new Error("Изменение плана доступно только для ещё не принятого авторского плана."),{code:"PLAN_CHANGE_UNAVAILABLE"});
    if(current.state.lightweightFlow.plan?.status==="accepted"||current.state.planBinding?.canonicalHash)throw Object.assign(new Error("Источник и содержимое плана заморожены для этого запуска. Измените настройки и начните новый запуск."),{code:"PLAN_FROZEN_NEW_RUN_REQUIRED"});
    const flow=clone(current.state.lightweightFlow);flow.taskState="running";flow.pause=null;flow.plan.status="revising";flow.plan.preserveAcceptedSteps=true;flow.plan.manualChangeRequest=request;flow.plan.reviewIssues=[{basis:"Явный запрос пользователя изменить будущий план",problem:"Текущий будущий план ещё не учитывает новый запрос",expected:request,evidence:"Команда change-plan",scope:{kind:"project",value:"будущая часть основного плана"}}];flow.current=this.lightweightOperation(OPERATIONS.PLAN_AUTHOR);
    const abandoned=await this.abandonLease(projectRoot,current,"plan-revision");await this.store.updateState(projectRoot,taskId,async state=>{await this.assertNativeLifecycleCheckpoint(projectRoot,taskId,state,abandoned);return this.lightweightStatePatch(state,flow,{clearActive:true});});this.dispatch(projectRoot,taskId).catch(()=>{});this.changed(projectRoot,taskId);return (await this.store.getTask(projectRoot,taskId)).task;
  }
  async updateFutureStep(projectRoot, taskId) { const current = await this.store.getTask(projectRoot, taskId); if (!current) throw new Error("Задача не найдена."); throw Object.assign(new Error("Принятый JSON-план нельзя менять внутри запущенной задачи. Измените настройки и начните новый запуск."),{code:"PLAN_FROZEN_NEW_RUN_REQUIRED"}); }
  async updateFutureRoute(projectRoot, taskId, routeId, route) { const current = await this.store.getTask(projectRoot, taskId); if (!current) throw new Error("Задача не найдена."); if (current.state.activeTurnId) throw new Error("Нельзя менять модель started part."); const stepProfile=routeId==="stepCheckProfile",settings=stepProfile?{...current.task.settingsBaseline,stepCheckProfile:{...(current.task.settingsBaseline.stepCheckProfile||current.task.settingsBaseline.routes.execution),...route}}:{...current.task.settingsBaseline, routes: {...current.task.settingsBaseline.routes, [routeId]: {...current.task.settingsBaseline.routes[routeId], ...route}}}; return this.store.updateTask(projectRoot, taskId, {settingsBaseline: settings, settingsHistory: [...current.task.settingsHistory, {revision: current.task.settingsHistory.at(-1).revision + 1, messageId: "ui-route-change", settings, createdAt: timestamp()}]}, current.task.revision); }
  async updateFutureSettings(projectRoot,taskId,settings){
    const updated=await this.store.updateFutureSettings(projectRoot,taskId,settings);
    this.changed(projectRoot,taskId);
    return updated;
  }
  async resolveHumanCheck(projectRoot,taskId,action) {
    const current=await this.store.getTask(projectRoot,taskId);if(!current?.state.activeHumanCheck)throw new Error("Нет ожидающей проверки пользователя.");
    if(!new Set(["passed","skipped"]).has(action))throw new Error("Неизвестное решение проверки.");
    const check=current.state.activeHumanCheck,flow=clone(current.state.lightweightFlow),results={...(current.state.humanCheckResults||{}),[check.key]:{status:action,resolvedAt:timestamp()}};
    flow.taskState="completed";flow.pause=null;flow.current={...flow.current,status:"completed",updatedAt:timestamp()};flow.updatedAt=timestamp();
    await this.store.updateState(projectRoot,taskId,state=>this.lightweightStatePatch({...state,pendingHumanChecks:[],activeHumanCheck:null,humanCheckResults:results},flow,{clearActive:true}));
    await this.event(projectRoot,{type:"workflow.completed",taskId,owner:FLOW_OWNER,humanDecision:action});this.changed(projectRoot,taskId);return (await this.store.getTask(projectRoot,taskId)).task;
  }
  async commentOnHumanCheck(projectRoot,taskId,comment) {
    const text=String(comment||"").trim();if(!text)throw new Error("Напишите замечание.");
    const current=await this.store.getTask(projectRoot,taskId);if(!current?.state.activeHumanCheck)throw new Error("Нет ожидающей проверки пользователя.");
    const check=current.state.activeHumanCheck,flow=clone(current.state.lightweightFlow),audit=flow.audits.find(item=>item.auditId==="functional");if(!audit)throw new Error("В задаче нет финальной проверки.");
    flow.taskState="running";flow.pause=null;audit.status="running";flow.current=this.lightweightOperation(OPERATIONS.FINAL_AUDITOR,{auditId:audit.auditId,candidateVersion:flow.candidateVersion});
    const issue={basis:"Фактическая приёмка результа пользователем",problem:text,expected:"Устранить замечание пользователя и подтвердить работоспособность исправленного результата.",evidence:"Явное замечание пользователя в окне приёмки.",scope:{kind:"project",value:"итог задачи"},severity:"error"};
    const next=applyReviewResult(flow,{verdict:"revise",issues:[issue]}).flow,results={...(current.state.humanCheckResults||{}),[check.key]:{status:"commented",comment:text,resolvedAt:timestamp()}};
    await this.store.updateState(projectRoot,taskId,state=>this.lightweightStatePatch({...state,pendingHumanChecks:[],activeHumanCheck:null,humanCheckResults:results},next,{clearActive:true}));
    this.dispatch(projectRoot,taskId).catch(()=>{});this.changed(projectRoot,taskId);return (await this.store.getTask(projectRoot,taskId)).task;
  }

  async waitForTurnStart(projectRoot, taskId, {previousGeneration = -1, timeoutMs = 8000} = {}) { const deadline = Date.now() + timeoutMs; while (Date.now() < deadline) { const current = await this.store.getTask(projectRoot, taskId); if (!current) return {kind: "error", message: "Задача не найдена."}; if (current.state.phase === "waiting-overlap") return {kind: "queued", task: current.task, state: current.state, blockers: current.state.coordination.waitingFor}; if (current.state.phase === "completed") return {kind: "completed", task: current.task, state: current.state}; if (current.state.lightweightFlow?.taskState==="paused") return {kind:"error",task:current.task,state:current.state,message:current.state.lightweightFlow.pause?.reason||"Задача приостановлена."}; if (current.state.phase === "needs-attention") return {kind: "error", task: current.task, state: current.state, message: current.state.error?.evidence?.[0]?.message || "Требуется внимание."}; if (current.state.dispatchGeneration > previousGeneration && current.state.activeTurnId && !String(current.state.activeTurnId).startsWith("starting-")) return {kind: "started", task: current.task, state: current.state, turnId: current.state.activeTurnId}; await new Promise(resolve => setTimeout(resolve, 50)); } return {kind: "error", message: "Canvas не получил подтверждение запуска хода."}; }
}

module.exports = {WorkflowOrchestrator, modeForContract, routeFor, layersFor, targetValuesForStep};

