const path = require("path");
const crypto = require("crypto");
const fs = require("fs/promises");
const {EventEmitter} = require("events");
const {ACTIVE_PHASES, allowedDialogueActions} = require("./smart-memory-domain");
const {finalCheckStages} = require("./workflow-settings");

const SECTION_NAMES = Object.freeze(["core", "plan", "workflow", "checks", "models", "memory", "history", "result"]);

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function statusForTask(detail) {
  return detail?.status || detail?.phase || "unknown";
}

function currentPassLabel(detail) {
  if (detail?.capacityWait) return `Техническая очередь · позиция ${detail.capacityWait.position || "—"}`;
  if(detail?.pendingTransition)return detail.pendingTransition.status==="retrying"?`Фиксация результата · автоматический повтор ${Number(detail.pendingTransition.attempt||0)}`:"Фиксация результата";
  const current=detail?.lightweightFlow?.current;
  if(current){
    if(current.kind==="final-auditor"){const audit=(detail.lightweightFlow.audits||[]).find(item=>item.auditId===current.auditId);return auditLabel(audit||{auditId:current.auditId});}
    const labels={"analysis":"Анализ задачи","plan-author":"Автор плана","plan-reviewer":"Рецензент плана","step-executor":"Исполнение шага","step-verifier":"Приёмка шага","final-auditor":"Финальный аудит","repair-planner":"Проектирование исправлений","repair-plan-reviewer":"Рецензия плана исправлений","repair-executor":"Исполнение исправления","repair-verifier":"Приёмка исправления","complete":"Готово"};
    return [labels[current.kind]||current.kind,current.stepId||current.auditId||null].filter(Boolean).join(" · ");
  }
  if (detail?.phase === "analysis") return `Анализ · ${Number(detail.completedParts?.filter(item => String(item.contractId || "").startsWith("PC-03")).length || 0) + 1}`;
  if (detail?.phase === "implementation") return detail.cursor?.stepId ? `Шаг ${detail.cursor.stepId}` : "Внедрение целиком";
  if (detail?.phase === "step-verification") return `Проверка шага · слой ${detail.cursor?.verificationLayer || "A"}`;
  if (detail?.phase === "final-verification") return `Финальная проверка · слой ${detail.cursor?.verificationLayer || "A"}`;
  if (detail?.phase === "waiting-overlap") return `Ожидание · ${detail.overlap?.blockers?.length || 0} блокировок`;
  return detail?.phaseLabel || "—";
}

function sequenceStatus(status) {
  const value = String(status || "pending").trim().toLowerCase();
  if (["completed", "accepted", "pass", "resolved"].includes(value)) return "completed";
  if (["running", "active", "working", "checking", "reviewing", "revising", "drafting", "planning"].includes(value)) return "running";
  if (["failed", "blocked", "rejected"].includes(value)) return "failed";
  return "pending";
}

function auditLabel(audit){
  const names={functional:"Проверка работоспособности",spec:"Проверка соответствия требованиям",safety:"Проверка безопасности и целостности",performance:"Проверка производительности и ресурсов"};
  if(audit?.kind==="verification-whole")return "Дополнительная проверка по плану проверки";
  if(audit?.kind==="verification-item")return `Дополнительная проверка: ${audit.check?.title||audit.auditId}`;
  return names[audit?.auditId]||`Финальная проверка: ${audit?.auditId}`;
}

function buildWorkflowSequence(detail) {
  const flow=detail?.lightweightFlow;
  if(flow){
    const parts=[];
    const hasPlan=flow.usePlan!==false&&flow.plan?.status!=="skipped";
    const implementationMode=flow.implementationMode||detail?.settings?.implementationMode||"whole";
    if(hasPlan&&flow.analysis?.required)for(let pass=1;pass<=Number(flow.analysis.totalPasses||1);pass+=1){const completed=(flow.analysis.passes||[]).some(item=>item.pass===pass),active=!completed&&flow.current?.kind==="analysis"&&Number(flow.current.analysisPass||1)===pass;parts.push({id:`analysis-${pass}`,label:`Анализ задачи · проход ${pass}`,phase:"analysis",status:completed?"completed":active?"running":"pending",pass});}
    if(hasPlan){
      parts.push({id:"plan",label:"Составление и рецензия плана",phase:"analysis",status:sequenceStatus(flow.plan.status)});
      const executionSteps=new Map((flow.steps||[]).map(step=>[String(step.stepId||""),step]));
      const wholeExecution=executionSteps.get("whole-implementation")||null;
      const planSteps=Array.isArray(detail?.steps)?detail.steps:[];
      if(planSteps.length){
        for(const step of planSteps){
          const execution=implementationMode==="steps"?executionSteps.get(String(step.id||"")):wholeExecution;
          parts.push({id:`step-${step.id||step.number}`,label:`Шаг ${step.number}: ${step.title||step.text||"Без названия"}`,phase:"implementation",status:sequenceStatus(execution?.status||step.status),stepId:step.id||null});
        }
      }else for(const step of flow.steps||[])parts.push({id:`step-${step.stepId}`,label:step.title||step.stepId,phase:"implementation",status:sequenceStatus(step.status),stepId:step.stepId});
    }else{
      for(const step of flow.steps||[])parts.push({id:`step-${step.stepId}`,label:step.title||"Прямое выполнение поручения",phase:"implementation",status:sequenceStatus(step.status),stepId:step.stepId});
    }
    const placedCycles=new Set();
    for(const audit of flow.audits||[]){
      parts.push({id:`audit-${audit.auditId}`,label:auditLabel(audit),phase:"verification",status:sequenceStatus(audit.status),auditId:audit.auditId});
      for(const cycle of (flow.fixCycles||[]).filter(item=>item.auditId===audit.auditId)){placedCycles.add(cycle.fixCycleId);for(const step of cycle.steps||[])parts.push({id:`${cycle.fixCycleId}-${step.stepId}`,label:`Исправление: ${step.title||step.stepId}`,phase:"implementation",status:sequenceStatus(step.status),stepId:step.stepId,fixCycleId:cycle.fixCycleId});}
    }
    for(const cycle of (flow.fixCycles||[]).filter(item=>!placedCycles.has(item.fixCycleId)))for(const step of cycle.steps||[])parts.push({id:`${cycle.fixCycleId}-${step.stepId}`,label:`Исправление: ${step.title||step.stepId}`,phase:"implementation",status:sequenceStatus(step.status),stepId:step.stepId,fixCycleId:cycle.fixCycleId});
    return parts;
  }
  const settings = detail?.settings || {};
  const parts = [];
  const add = (id, label, phase, status = "pending", extra = {}) => parts.push({id, label, phase, status, ...extra});
  const usePlan=settings.usePlan!==false;
  if (usePlan && settings.planSource !== "attached") add("plan", "Составление и рецензия плана", "analysis");
  if (usePlan&&settings.implementationMode === "steps" && Array.isArray(detail?.steps) && detail.steps.length) {
    for (const step of detail.steps) {
      const status = step.status === "completed" ? "completed" : step.status === "active" ? "active" : "pending";
      add(`implementation-${step.id || step.number}`, `Шаг ${step.number}: ${step.title || step.text || "Без названия"}`, "implementation", status, {stepId: step.id || null});
    }
  } else add("implementation", usePlan?"Внедрение":"Прямое выполнение поручения", "implementation", ["implementation", "step-verification"].includes(detail?.phase) ? "active" : "pending");
  for (const stage of finalCheckStages(settings)) {
    const auditId=stage.toLowerCase();
    if(auditId==="functional"&&settings.useVerificationPlan)add("verification-plan", "Дополнительная проверка по плану проверки", "verification");
    add(`audit-${auditId}`,auditLabel({auditId}),"verification");
  }
  const current = String(detail?.phase || "");
  for (const item of parts) if ((item.phase === current) || (current === "final-verification" && item.phase === "verification")) item.status = "active";
  return parts;
}

function buildChecksProjection(detail) {
  if(detail?.lightweightFlow){
    const flow=detail.lightweightFlow,items=[];
    for(const audit of flow.audits||[])items.push({id:`audit-${audit.auditId}`,title:auditLabel(audit),state:audit.status,evidence:(audit.issues||[]).map(issue=>issue.evidence),settingsRevision:null,modelProfile:null});
    for(const defect of flow.defects||[])items.push({id:defect.defectId,title:defect.problem,state:defect.status,evidence:[defect.evidence],scope:clone(defect.scope),basis:defect.basis});
    return {items,pendingHumanChecks:clone(detail?.pendingHumanChecks||[]),activeHumanCheck:clone(detail?.activeHumanCheck||null)};
  }
  const completed = (detail?.completedParts || []).map(part => ({
    id: part.partId || `${part.contractId || "check"}-${part.settingsRevision || ""}`,
    contractId: part.contractId || null,
    title: part.partId || part.contractId || "Проверка",
    state: "completed",
    evidence: clone(part.evidence || []),
    settingsRevision: part.settingsRevision || null,
    modelProfile: clone(part.modelProfile || null)
  }));
  const active = detail?.activePart ? [{
    id: detail.activePart.partId || "active-check",
    contractId: detail.activePart.contractId || null,
    title: detail.activePart.partId || "Текущая проверка",
    state: ACTIVE_PHASES.has(detail.phase) ? "running" : "waiting",
    evidence: [],
    settingsRevision: detail.activePart.settingsRevision || null,
    modelProfile: clone(detail.partSnapshot?.modelProfile || null)
  }] : [];
  return {items: [...completed, ...active], pendingHumanChecks: clone(detail?.pendingHumanChecks || []), activeHumanCheck: clone(detail?.activeHumanCheck || null)};
}

function buildCapabilities(detail) {
  const phase = String(detail?.phase || "");
  const active = ACTIVE_PHASES.has(phase);
  const allowed = new Set(allowedDialogueActions(phase));
    if(detail?.lightweightFlow){const flow=detail.lightweightFlow,taskState=flow.taskState,implementationMode=flow.implementationMode||detail?.settings?.implementationMode||"whole",hasAcceptedStepPlan=flow.usePlan!==false&&flow.plan?.status==="accepted"&&implementationMode==="steps",humanCheck=Boolean(detail?.activeHumanCheck),canReanalyze=taskState==="paused"&&!humanCheck&&flow.usePlan!==false&&flow.planSource==="generated"&&flow.plan?.status!=="accepted",failedTransition=detail?.pendingTransition,recoverableFailedRepairPlan=phase==="needs-attention"&&taskState==="failed"&&failedTransition?.status==="failed"&&failedTransition?.operation?.kind==="repair-plan-reviewer"&&String(failedTransition?.lastError?.code||detail?.error?.code||"")==="LIGHTWEIGHT_PROTOCOL_ERROR"&&/accepted repair plan has no steps|опубликованный план не содержит исполнимых шагов|repair plan references unknown or resolved defect DEF-[A-Za-z0-9-]+/iu.test(String(failedTransition?.lastError?.message||detail?.error?.message||""));return {selectCurrent:true,start:phase==="discussion",continue:(taskState==="paused"||recoverableFailedRepairPlan)&&!humanCheck,restart:true,close:true,pauseAfterTurn:taskState==="running",interrupt:taskState==="running",updateStep:false,updateRoute:["idle","paused"].includes(taskState)&&!humanCheck,selectStep:taskState==="paused"&&!humanCheck&&hasAcceptedStepPlan,verifyScope:false,reanalyze:canReanalyze,resolveHumanCheck:humanCheck,commentHumanCheck:humanCheck};}
  return {
    selectCurrent: true,
    start: allowed.has("start"),
    continue: allowed.has("continue"),
    restart: allowed.has("restart"),
    close: allowed.has("close"),
    pauseAfterTurn: active,
    interrupt: active,
    updateStep: phase === "paused",
    updateRoute: phase === "discussion" || phase === "paused" || phase === "needs-attention",
    selectStep: allowed.has("select-step"),
    verifyScope: allowed.has("verify-scope"),
    reanalyze: allowed.has("reanalyze"),
    resolveHumanCheck: phase === "paused" && Boolean(detail?.activeHumanCheck),
    commentHumanCheck: phase === "paused" && Boolean(detail?.activeHumanCheck)
  };
}

function cardFromDetail(detail) {
  if (!detail) return null;
  return {
    id: detail.taskId || detail.id,
    taskId: detail.taskId || detail.id,
    runId: detail.runId || null,
    title: detail.title || "Без названия",
    taskRevision: detail.revision ?? null,
    runRevision: detail.runRevision ?? null,
    phase: detail.phase || null,
    phaseLabel: detail.phaseLabel || detail.phase || "—",
    settings: clone(detail.settings || null),
    status: statusForTask(detail),
    canonicalStage: detail.canonicalStage || null,
    runStatus: detail.runStatus || null,
    operationSummary: clone(detail.operation || null),
    attentionFlags: {error: Boolean(detail.error), recoveryRequired: Boolean(detail.recovery?.required), unresolvedSources: Number(detail.unresolvedSources?.length || 0)},
    waitSummary: clone(detail.capacityWait || detail.overlap || null),
    recoverySummary: clone(detail.recovery || null),
    planProgress: clone(detail.planProgress || null),
    checkProgress: {completed: Number(detail.completedParts?.length || 0), pendingHuman: Number(detail.pendingHumanChecks?.length || 0)},
    currentStage: detail.activePart?.contractId || detail.phase || null,
    currentPassLabel: detail.currentPassLabel || currentPassLabel(detail),
    currentModel: clone(detail.partSnapshot?.modelProfile || null),
    usageSummary: clone(detail.usage || null),
    updatedAt: detail.updatedAt || null,
    allowedCommands: buildCapabilities(detail),
    projectionHealth: {state: "live", errors: []}
  };
}

class ControlCenterControlPlane extends EventEmitter {
  constructor({store, projection, commandGateway = null, projectIdForRoot = null} = {}) {
    super();
    if (!store || !projection) throw new TypeError("ControlCenterControlPlane requires store and projection");
    this.store = store;
    this.projection = projection;
    this.commandGateway = commandGateway;
    this.projectIdForRoot = projectIdForRoot;
    this.sessions = new Map();
    this.projectSequences = new Map();
    this.projectEpochs = new Map();
    this.commandResults = new Map();
    this.commandQueues = new Map();
    this.snapshotRefreshes = new Map();
    this.snapshotRefreshPending = new Map();
  }

  async openSession(projectRoot) {
    const root = path.resolve(String(projectRoot || ""));
    if (!root || root === path.parse(root).root) throw new Error("Control Center requires a connected project.");
    const base = this.store.paths(root);
    const projectId = String(this.projectIdForRoot?.(root) || base.projectId || root);
    const epoch = this.projectEpochs.get(projectId) || 1;
    this.projectEpochs.set(projectId, epoch);
    const session = {centerSessionId: crypto.randomUUID(), projectId, projectRoot: root, epoch, createdAt: new Date().toISOString(), sequence: this.projectSequences.get(projectId) || 0};
    this.sessions.set(session.centerSessionId, session);
    if(typeof this.store.listTasks==="function")this.store.listTasks(root).then(tasks=>{for(const task of tasks)this.refreshSnapshot(root,task.taskId,{publish:false}).catch(()=>{});}).catch(()=>{});
    return clone(session);
  }

  closeSession(centerSessionId) {
    const id = String(centerSessionId || "");
    for (const key of this.commandResults.keys()) if (key.startsWith(`${id}:`)) this.commandResults.delete(key);
    return this.sessions.delete(id);
  }

  session(centerSessionId) {
    const session = this.sessions.get(String(centerSessionId || ""));
    if (!session) throw Object.assign(new Error("Control Center session is no longer available."), {code: "CENTER_SESSION_EXPIRED"});
    return session;
  }

  async readSnapshot(projectRoot,taskId){
    if(typeof this.store.readControlCenterSnapshot!=="function")return null;
    const [snapshot,current]=await Promise.all([this.store.readControlCenterSnapshot(projectRoot,taskId).catch(()=>null),typeof this.store.getTask==="function"?this.store.getTask(projectRoot,taskId).catch(()=>null):null]);
    if(!snapshot?.detail)return null;
    const live=Boolean(current&&Number(snapshot.taskRevision)===Number(current.task.revision)&&Number(snapshot.runRevision)===Number(current.state.revision));
    return {value:clone(snapshot.detail),freshness:live?"live":"stale",warnings:live?[]:["Показан последний целостный снимок; backend готовит более новую ревизию."],snapshotGeneratedAt:snapshot.generatedAt};
  }

  refreshSnapshot(projectRoot,taskId,{publish=true}={}){
    if(typeof this.store.writeControlCenterSnapshot!=="function")return Promise.resolve(null);
    const root=path.resolve(projectRoot),key=`${root.toLowerCase()}::${taskId}`,existing=this.snapshotRefreshes.get(key);
    if(existing){
      this.snapshotRefreshPending.set(key,Boolean(this.snapshotRefreshPending.get(key)||publish));
      return existing;
    }
    const operation=(async()=>{const detail=await this.projection.detail(root,taskId);if(!detail)return null;const snapshot=await this.store.writeControlCenterSnapshot(root,taskId,detail);if(publish&&snapshot&&snapshot.writeChanged!==false){const projectId=String(this.projectIdForRoot?.(root)||this.store.paths(root).projectId||root),sequence=(this.projectSequences.get(projectId)||0)+1;this.projectSequences.set(projectId,sequence);const epoch=Math.max(1,...[...this.sessions.values()].filter(session=>session.projectId===projectId).map(session=>session.epoch));this.emit("changed",{projectId,epoch,sequence,taskId,invalidatedSections:[...SECTION_NAMES],reason:"snapshot-ready",at:new Date().toISOString()});}return snapshot;})().finally(()=>{
      if(this.snapshotRefreshes.get(key)!==operation)return;
      this.snapshotRefreshes.delete(key);
      if(!this.snapshotRefreshPending.has(key))return;
      const nextPublish=this.snapshotRefreshPending.get(key);
      this.snapshotRefreshPending.delete(key);
      this.refreshSnapshot(root,taskId,{publish:nextPublish}).catch(()=>{});
    });
    this.snapshotRefreshes.set(key,operation);return operation;
  }

  markChanged(projectRoot, {taskId = null, invalidatedSections = SECTION_NAMES, reason = "upstream-change"} = {}) {
    const projectId = String(this.projectIdForRoot?.(path.resolve(projectRoot)) || this.store.paths(projectRoot).projectId || path.resolve(projectRoot));
    const sequence = (this.projectSequences.get(projectId) || 0) + 1;
    this.projectSequences.set(projectId, sequence);
    const epoch = Math.max(1, ...[...this.sessions.values()].filter(session => session.projectId === projectId).map(session => session.epoch));
    const event = {projectId, epoch, sequence, taskId: taskId || null, invalidatedSections: [...new Set(invalidatedSections)].filter(section => SECTION_NAMES.includes(section)), reason, at: new Date().toISOString()};
    this.emit("changed", event);
    if(typeof this.store.writeControlCenterSnapshot==="function"){
      if(taskId)this.refreshSnapshot(projectRoot,taskId,{publish:true}).catch(()=>{});
      else this.store.listTasks(projectRoot).then(tasks=>{for(const task of tasks)this.refreshSnapshot(projectRoot,task.taskId,{publish:true}).catch(()=>{});}).catch(()=>{});
    }
    return event;
  }

  async consistentTaskRead(session, taskId, reader, attempts = 3) {
    if (typeof this.store.getTask !== "function") return {value: await reader({taskId}), freshness: "live", warnings: []};
    let last = null;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const before = await this.store.getTask(session.projectRoot, taskId);
      if (!before) return {value: null, freshness: "live", warnings: []};
      const revisions = `${before.task.revision}:${before.state.revision}`;
      last = await reader(before.task);
      const after = await this.store.getTask(session.projectRoot, taskId);
      if (after && revisions === `${after.task.revision}:${after.state.revision}`) return {value: last, freshness: "live", warnings: []};
    }
    return {value: last, freshness: "stale", warnings: ["Состояние задачи изменилось во время чтения; показан последний целостный снимок."]};
  }

  async detail(centerSessionId, taskId) {
    const session = this.session(centerSessionId);
    const id=String(taskId||""),stored=await this.readSnapshot(session.projectRoot,id),project=typeof this.store.readControlCenterSnapshot==="function"?((_root,task)=>this.projection.detail(_root,task.taskId)):(typeof this.projection.core==="function"?this.projection.core.bind(this.projection):((_root,task)=>this.projection.detail(_root,task.taskId)));
    const read=stored||await this.consistentTaskRead(session,id,task=>project(session.projectRoot,task));
    if (!read.value) return null;
    if(!stored&&typeof this.store.writeControlCenterSnapshot==="function")await this.store.writeControlCenterSnapshot(session.projectRoot,id,read.value).catch(()=>{});
    else if(stored?.freshness==="stale")this.refreshSnapshot(session.projectRoot,id,{publish:true}).catch(()=>{});
    return this.enrichDetail(session, read.value, read);
  }

  enrichDetail(session, detail, read = {freshness: "live", warnings: []}) {
    const enriched = {...detail, schemaVersion: 3, centerSessionId: session.centerSessionId, projectId: detail.projectId || session.projectId, projectRoot: session.projectRoot, generatedAt: new Date().toISOString(), snapshotGeneratedAt:read.snapshotGeneratedAt||null, freshness: read.freshness, warnings: clone(read.warnings || [])};
    enriched.workflowSequence = buildWorkflowSequence(enriched);
    enriched.checksProjection = buildChecksProjection(enriched);
    enriched.allowedCommands = buildCapabilities(enriched);
    enriched.currentPassLabel = currentPassLabel(enriched);
    enriched.projectionHealth = {state: read.freshness, errors: []};
    return enriched;
  }

  async overview(centerSessionId) {
    const session = this.session(centerSessionId);
    const tasks = await this.store.listTasks(session.projectRoot);
    const state = await this.store.getWorkflowState(session.projectRoot);
    const project = typeof this.projection.summary === "function" ? this.projection.summary.bind(this.projection) : (_root, task) => this.projection.detail(_root, task.taskId);
    const settled = await Promise.allSettled(tasks.map(async task=>{const stored=await this.readSnapshot(session.projectRoot,task.taskId);if(stored){if(stored.freshness==="stale")this.refreshSnapshot(session.projectRoot,task.taskId,{publish:true}).catch(()=>{});return stored;}const read=await this.consistentTaskRead(session,task.taskId,currentTask=>project(session.projectRoot,currentTask));this.refreshSnapshot(session.projectRoot,task.taskId,{publish:true}).catch(()=>{});return read;}));
    const cards = [];
    const errors = [];
    settled.forEach((result, index) => {
      if (result.status === "fulfilled" && result.value?.value) { const card = cardFromDetail(result.value.value); card.projectionHealth = {state: result.value.freshness, errors: []}; card.warnings = clone(result.value.warnings || []); cards.push(card); }
      else errors.push({taskId: tasks[index]?.taskId || null, message: String(result.reason?.message || result.reason || "Projection failed")});
    });
    const counts = {running: 0, confirming:0, recovering:0, waiting: 0, capacityWaiting: 0, paused: 0, attention: 0, completed: 0, discussion: 0, closed: 0};
    for (const card of cards) {
      if (card.waitSummary?.capacityWait || card.waitSummary?.kind === "capacity") counts.capacityWaiting += 1;
      if (Object.prototype.hasOwnProperty.call(counts, card.status)) counts[card.status] += 1;
      else if (card.status === "needs-attention") counts.attention += 1;
    }
    const sequence = this.projectSequences.get(session.projectId) || 0;
    session.sequence = sequence;
    const usage = cards.reduce((total, card) => {
      const value = card.usageSummary || {};
      total.inputTokens += Number(value.inputTokens || 0); total.outputTokens += Number(value.outputTokens || 0); total.totalTokens += Number(value.totalTokens || 0); total.durationMs += Number(value.durationMs || 0);
      return total;
    }, {inputTokens: 0, outputTokens: 0, totalTokens: 0, durationMs: 0});
    const statistics = {tasksByStatus: {...counts}, phases: Object.fromEntries(cards.reduce((map, card) => map.set(card.phase, (map.get(card.phase) || 0) + 1), new Map())), operations: {active: cards.filter(card => ["starting", "running", "stopping", "indeterminate"].includes(card.operationSummary?.state)).length}, waits: {capacity: counts.capacityWaiting, overlap: cards.filter(card => card.waitSummary?.kind === "overlap").length, human: cards.reduce((sum, card) => sum + Number(card.checkProgress?.pendingHuman || 0), 0)}, recovery: cards.filter(card => card.recoverySummary?.required).length, turns: cards.reduce((sum, card) => sum + Number(card.usageSummary?.turns || 0), 0), checks: {completed: cards.reduce((sum, card) => sum + Number(card.checkProgress?.completed || 0), 0), pendingHuman: cards.reduce((sum, card) => sum + Number(card.checkProgress?.pendingHuman || 0), 0)}, usage};
    return {schemaVersion: 3, centerSessionId: session.centerSessionId, projectId: session.projectId, projectRoot: session.projectRoot, epoch: session.epoch, projectionRevision: sequence, generatedAt: new Date().toISOString(), freshness: errors.length ? (cards.length ? "degraded" : "unavailable") : "live", warnings: errors.length ? ["Часть задач не удалось спроецировать."] : [], sequence, selectedTaskId: state.selectedTaskId || null, currentTaskId: state.selectedTaskId || null, newTaskSlot: Boolean(state.newTaskSlot), tasks: cards.map(card => ({...card, selected: card.taskId === state.selectedTaskId})), counts, statistics, projectionHealth: {state: errors.length ? (cards.length ? "degraded" : "error") : "live", errors}};
  }

  async section(centerSessionId, taskId, section, options = {}) {
    if (!SECTION_NAMES.includes(section)) throw new Error(`Unknown Control Center section: ${section}`);
    const session = this.session(centerSessionId);
    const id=String(taskId||""),stored=await this.readSnapshot(session.projectRoot,id);
    const read=stored||await this.consistentTaskRead(session,id,task=>this.projection.detail(session.projectRoot,task.taskId));
    if (!read.value) return null;
    if(!stored&&typeof this.store.writeControlCenterSnapshot==="function")await this.store.writeControlCenterSnapshot(session.projectRoot,id,read.value).catch(()=>{});
    else if(stored?.freshness==="stale")this.refreshSnapshot(session.projectRoot,id,{publish:true}).catch(()=>{});
    const detail = this.enrichDetail(session, read.value, read);
    const meta = {schemaVersion: 3, projectId: session.projectId, projectRoot: session.projectRoot, epoch: session.epoch, projectionRevision: `${detail.revision ?? ""}:${detail.runRevision ?? ""}:${detail.planRevision ?? ""}`, generatedAt: new Date().toISOString(), freshness: detail.freshness || "live", warnings: clone(detail.warnings || [])};
    switch (section) {
      case "core": return {...meta, ...cardFromDetail(detail)};
      case "plan": return {...meta, planPath: detail.planPath, planFormat:detail.planFormat||"json",planMarkdown: detail.planMarkdown, steps: clone(detail.steps || []), progress: clone(detail.planProgress || {})};
      case "workflow": return {...meta, sequence: clone(detail.workflowSequence), phase: detail.phase, cursor: clone(detail.cursor), runtime: clone(detail.runtimeProjection), operation: clone(detail.operation), turns: clone(detail.turns || [])};
      case "checks": return {...meta, ...clone(detail.checksProjection)};
      case "models": return {...meta, settings: clone(detail.settings), routes: clone(detail.routeState), stepCheck: clone(detail.stepCheckProfileState)};
      case "memory": return {...meta, requirements: clone(detail.requirements), sources: clone(detail.sources), sourcePaths: clone(detail.sourcePaths), settingsHistory: clone(detail.settingsHistory), sourceSetRevision: detail.sourceSetRevision, planRevision: detail.planRevision, planPath: detail.planPath};
      case "history": { const limit = Math.max(1, Math.min(200, Number(options.limit) || 50)), offset = Math.max(0, Number(options.cursor) || 0), events = [...(detail.events || [])].reverse(), page = events.slice(offset, offset + limit), next = offset + page.length; return {...meta, eventPath: detail.eventPath, events: clone(page), turns: clone((detail.turns || []).slice(-limit).reverse()), timeline: clone((detail.timeline || []).slice(-limit).reverse()), nextCursor: next < events.length ? String(next) : null, hasMore: next < events.length, total: events.length}; }
      case "result": return {...meta, status: detail.status, result: clone(detail.result), error: clone(detail.error), humanChecks: clone(detail.humanCheckResults)};
      default: return null;
    }
  }

  async resolveMaterial(centerSessionId, taskId, reference = {}) {
    const session = this.session(centerSessionId);
    const current = await this.store.getTask(session.projectRoot, String(taskId || ""));
    if (!current) throw Object.assign(new Error("Task is no longer available."), {code: "TASK_NOT_FOUND"});
    let candidate = null;
    if (reference.kind === "plan") candidate = current.paths.plan;
    else if (reference.kind === "source") {
      const source = current.task.sourceSet.members.find(item => item.sourceId === String(reference.sourceId || "") && !item.removedAt);
      if (!source || source.unresolvedReason) throw Object.assign(new Error("Source is unavailable."), {code: "SOURCE_UNAVAILABLE"});
      if (source.locator?.scheme === "project-path") candidate = path.resolve(session.projectRoot, source.locator.value);
      else if (source.locator?.scheme === "external-path") candidate = path.resolve(source.locator.value);
      else throw Object.assign(new Error("This source type cannot be opened as a file."), {code: "SOURCE_NOT_FILE"});
    } else throw Object.assign(new Error("Unknown Control Center material reference."), {code: "MATERIAL_REFERENCE_INVALID"});
    const info = await fs.lstat(candidate);
    if (!info.isFile() || info.isSymbolicLink()) throw Object.assign(new Error("Material must be a regular non-symbolic-link file."), {code: "MATERIAL_UNSAFE"});
    if (reference.kind === "source") {
      const source = current.task.sourceSet.members.find(item => item.sourceId === String(reference.sourceId || ""));
      if (source.locator?.scheme === "project-path") { const relative = path.relative(path.resolve(session.projectRoot), candidate); if (relative.startsWith("..") || path.isAbsolute(relative)) throw Object.assign(new Error("Project source escapes the managed project root."), {code: "MATERIAL_UNSAFE"}); }
    }
    return {path: candidate};
  }

  async command(centerSessionId, request = {}) {
    const taskId = String(request.taskId || "");
    const session = this.session(centerSessionId);
    const queueKey = `${session.projectId}:${taskId}`;
    const previous = this.commandQueues.get(queueKey) || Promise.resolve();
    const current = previous.catch(() => {}).then(() => this._command(centerSessionId, request));
    const queued = current.finally(() => { if (this.commandQueues.get(queueKey) === queued) this.commandQueues.delete(queueKey); }).catch(() => {});
    this.commandQueues.set(queueKey, queued);
    return current;
  }

  async _command(centerSessionId, request = {}) {
    const session = this.session(centerSessionId);
    const taskId = String(request.taskId || "");
    const envelopeSessionId = String(request.centerSessionId || "");
    const commandId = String(request.commandId || "");
    const type = String(request.type || "");
    if (!envelopeSessionId || envelopeSessionId !== session.centerSessionId) throw Object.assign(new Error("Control Center command session does not match its transport session."), {code: "COMMAND_SESSION_MISMATCH"});
    if (!commandId || !taskId || !type || typeof this.commandGateway !== "function") throw Object.assign(new Error("Control Center command envelope is incomplete."), {code: "COMMAND_INVALID"});
    if (request.payload != null && (typeof request.payload !== "object" || Array.isArray(request.payload))) throw Object.assign(new Error("Control Center command payload must be an object."), {code: "COMMAND_INVALID"});
    const commandKey = `${session.centerSessionId}:${commandId}`;
    const signatureRequest = {...request}; delete signatureRequest.commandId;
    const commandSignature = JSON.stringify(signatureRequest);
    const previous = this.commandResults.get(commandKey);
    if (previous) {
      if (previous.signature !== commandSignature) throw Object.assign(new Error("Control Center command id is already used for another request."), {code: "COMMAND_ID_CONFLICT"});
      return clone(previous.result);
    }
    const current = typeof this.projection.core==="function"?await this.projection.core(session.projectRoot,{taskId}):await this.projection.detail(session.projectRoot,taskId);
    if (!current) throw new Error("Task is no longer available.");
    if (request.expectedTaskRevision != null && Number(request.expectedTaskRevision) !== Number(current.revision)) throw Object.assign(new Error("Task revision conflict."), {code: "REVISION_CONFLICT"});
    if (request.expectedRunRevision != null && Number(request.expectedRunRevision) !== Number(current.runRevision)) throw Object.assign(new Error("Run revision conflict."), {code: "REVISION_CONFLICT"});
    const capabilityName = {"select-current":"selectCurrent","open-task-chat":"selectCurrent",start:"start",continue:"continue","pause-after-turn":"pauseAfterTurn",interrupt:"interrupt",restart:"restart","resolve-restart":"restart",close:"close","human-check":"resolveHumanCheck","human-comment":"commentHumanCheck","update-step":"updateStep","update-route":"updateRoute","select-step":"selectStep","verify-scope":"verifyScope",reanalyze:"reanalyze"}[type];
    if (!capabilityName || buildCapabilities(current)[capabilityName] !== true) throw Object.assign(new Error("Command is not allowed in the current task state."), {code: "COMMAND_NOT_ALLOWED"});
    const result = await this.commandGateway(session.projectRoot, {...request, ...(request.payload || {}), taskId, commandId, type});
    const after = await (typeof this.projection.core==="function"?this.projection.core(session.projectRoot,{taskId}):this.projection.detail(session.projectRoot,taskId)).catch(() => null);
    const resultStatus = ["accepted", "completed", "rejected", "revision-conflict", "indeterminate"].includes(result?.status) ? result.status : "completed";
    const response = {commandId, status: resultStatus, taskRevision: after?.revision ?? current.revision ?? null, runRevision: after?.runRevision ?? current.runRevision ?? null, planRevision: after?.planRevision ?? current.planRevision ?? null, operationId: result?.operationId || after?.operation?.operationId || null, message: result?.message || null, result};
    this.commandResults.set(commandKey, {signature: commandSignature, result: response});
    return clone(response);
  }
}

module.exports = {ControlCenterControlPlane, SECTION_NAMES, buildWorkflowSequence, buildChecksProjection, buildCapabilities, currentPassLabel};
