const fs = require("fs/promises");
const path = require("path");
const {runtimeProjection} = require("./runtime-projection");
const {projectTaskMaterialLibrary} = require("../codex/material-library-projection");

const TRANSIENT_PROJECTION_READ_ERRORS = new Set(["EBUSY", "EACCES", "EPERM"]);
const EXECUTION_OBSERVATION_FRESH_MS = 150000;
const OBSERVED_ACTIVE_PHASES = new Set(["analysis", "implementation", "step-verification", "named-verification", "final-verification"]);

async function readProjectionText(file, {cache, readFile = fs.readFile, wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)), attempts = 3} = {}) {
  let lastError = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const value = await readFile(file, "utf8");
      if (cache) cache.set(file, value);
      return value;
    } catch (error) {
      if (error?.code === "ENOENT") return "";
      if (!TRANSIENT_PROJECTION_READ_ERRORS.has(error?.code)) throw error;
      lastError = error;
      if (attempt + 1 < attempts) await wait(8 * (attempt + 1));
    }
  }
  if (cache?.has(file)) return cache.get(file);
  if (lastError && TRANSIENT_PROJECTION_READ_ERRORS.has(lastError.code)) return "";
  throw lastError;
}

const PHASE_LABELS = Object.freeze({
  discussion: "Обсуждение", analysis: "Анализ и план", implementation: "Внедрение",
  "step-verification": "Проверка шага", "named-verification": "Именованная проверка",
  "waiting-overlap": "Ожидание пересечения", "final-verification": "Финальная проверка",
  paused: "Пауза", "needs-attention": "Требует внимания", completed: "Готово", closed: "Закрыто"
});

function statusForPhase(phase) {
  if (["analysis", "implementation", "step-verification", "named-verification", "final-verification"].includes(phase)) return "running";
  if (phase === "waiting-overlap") return "waiting";
  if (phase === "needs-attention") return "needs-attention";
  if (phase === "completed") return "completed";
  if (phase === "closed") return "closed";
  return phase;
}

function statusForState(state, at = Date.now()) {
  const phase=state?.phase;
  if(state?.runStatus==="RECOVERING")return "recovering";
  if(phase==="waiting-overlap")return "waiting";
  if(OBSERVED_ACTIVE_PHASES.has(phase)){
    if(state?.pendingTransition)return "confirming";
    const turnId=String(state?.activeTurnId||""),observed=Date.parse(state?.lastObservedAt||"");
    if(turnId&&!turnId.startsWith("starting-")&&Number.isFinite(observed)&&at-observed<=EXECUTION_OBSERVATION_FRESH_MS)return "running";
    return "confirming";
  }
  return statusForPhase(phase);
}

function usageFromEvents(events) {
  return (events || []).reduce((total, event) => {
    const usage = event.usage || {};
    total.inputTokens += Number(usage.inputTokens || 0); total.outputTokens += Number(usage.outputTokens || 0); total.totalTokens += Number(usage.totalTokens || 0); total.durationMs += Number(event.durationMs || 0); total.turns += 1;
    return total;
  }, {inputTokens: 0, outputTokens: 0, totalTokens: 0, durationMs: 0, turns: 0});
}

function isCompletedTurnEvent(event) {
  return event?.type === "workflow.turn.completed" || event?.type === "workflow.lightweight.operation.completed";
}

class WorkflowProjection {
  constructor({store, plan, operationProjection = null}) { Object.assign(this, {store, plan, operationProjection}); this.eventCaches = new Map(); this.textSnapshots = new Map(); }

  async readText(file) {
    const value = await readProjectionText(file, {cache: this.textSnapshots});
    if (this.textSnapshots.size > 64) this.textSnapshots.delete(this.textSnapshots.keys().next().value);
    return value;
  }

  async events(projectRoot, taskId) {
    const file = path.join(this.store.paths(projectRoot).events, "workflow.jsonl");
    const stat = await fs.stat(file).catch(error => error?.code === "ENOENT" ? null : Promise.reject(error));
    const revision = stat ? `${stat.size}:${stat.mtimeMs}` : "missing";
    let cache = this.eventCaches.get(file);
    if (!cache || cache.revision !== revision) {
      const promise = fs.readFile(file, "utf8").catch(error => error?.code === "ENOENT" ? "" : Promise.reject(error)).then(raw => {
        const grouped = new Map();
        for (const line of raw.split(/\r?\n/u).filter(Boolean)) { let event = null; try { event = JSON.parse(line); } catch (_) {} if (!event?.taskId) continue; const values = grouped.get(event.taskId) || []; values.push(event); if (values.length > 300) values.shift(); grouped.set(event.taskId, values); }
        return grouped;
      });
      cache = {revision, promise}; this.eventCaches.set(file, cache);
      if (this.eventCaches.size > 8) this.eventCaches.delete(this.eventCaches.keys().next().value);
    }
    return [...((await cache.promise).get(taskId) || [])];
  }

  async task(projectRoot, taskRecord) {
    const current = await this.store.getTask(projectRoot, taskRecord.taskId);
    if (!current) return null;
    const {task, state, paths} = current;
    const steps = await this.plan.steps(paths.plan).catch(() => []);
    const planMarkdown = await this.plan.read(paths.plan);
    const [basisMarkdown, addendumMarkdown] = await Promise.all([
      this.readText(paths.taskBasis),
      this.readText(paths.taskAddendum)
    ]);
    const completedIds = new Set(state.completedParts.filter(part => ["PC-05", "PC-15"].includes(part.contractId)).map(part => part.partId));
    const events = await this.events(projectRoot, task.taskId);
    const timeline = await this.store.timeline(projectRoot).projection({taskId: task.taskId}).catch(() => []);
    const ledger = typeof this.store.readExecutionLedger === "function"
      ? await this.store.readExecutionLedger(projectRoot, task.taskId).catch(() => null)
      : null;
    const sources = task.sourceSet.members.map(source => ({...source, active: !source.removedAt, unresolved: Boolean(source.unresolvedReason)}));
    const phase = state.phase;
    const operation=this.operationProjection?await this.operationProjection.forTask(projectRoot,task.taskId).catch(()=>null):null;
    const projection = {
      id: task.taskId, taskId: task.taskId, runId: task.selectedRunId, revision: task.revision, runRevision: state.revision, operation,
      implementationPackageId:task.implementationHandoff?.packageId||null,
      implementationSessionId:task.implementationHandoff?.implementationSessionId||null,
      implementationPlanDescriptor:task.implementationHandoff?.preplanned?{packageId:task.implementationHandoff.packageId,profile:task.implementationHandoff.planProfile||null,canonicalDocument:task.implementationHandoff.canonicalDocument||null,canonicalHash:task.implementationHandoff.canonicalHash||null}:null,
      projectId: task.projectId, title: task.title, status: statusForState(state), phase, phaseLabel: PHASE_LABELS[phase] || phase,
      selected: false, threadId: null, workerNavigation: false, dialogContextId:task.dialogContextId||null,dialogContextDiagnostic: task.dialogContextId ? {contextId:task.dialogContextId,registeredInOrdinaryHistory:false} : null,
      createdAt: task.createdAt, updatedAt: state.updatedAt || task.updatedAt,
      settings: task.settingsBaseline, settingsHistory: task.settingsHistory,
      requirements: task.requirements, sourceSetRevision: task.sourceSet.revision, sources, unresolvedSources: sources.filter(source => source.unresolved),
      selectedCapsuleIds: sources.filter(source => source.active && source.kind === "capsule").map(source => source.locator.value),
      selectedGroupIds: sources.filter(source => source.active && source.kind === "group").map(source => source.locator.value),
      sourcePaths: sources.filter(source => source.active && source.kind === "file").map(source => source.locator.value), outputDocuments: [],
      planRevision: state.planRevision || null,
      planPath: paths.plan, planFormat:path.extname(paths.plan).toLowerCase()===".json"?"json":"markdown",planMarkdown, eventPath: path.join(this.store.paths(projectRoot).events,"workflow.jsonl"),
      foundation: {
        mode: state.foundation?.mode || "pending",
        refs: state.foundation?.refs || [],
        taskInputPath: paths.taskInput,
        basisPath: basisMarkdown ? paths.taskBasis : null,
        addendumPath: addendumMarkdown ? paths.taskAddendum : null,
        basisMarkdown,
        addendumMarkdown,
        unrestrictedSourceReading: true
      },
      steps: steps.map(step => {const tracked=(state.planSteps||[]).find(item=>item.stepId===step.id),rawStatus=tracked?.status||(completedIds.has(step.id)?"completed":step.id===state.cursor.stepId?"active":"pending"),status=rawStatus==="pending"?"future":rawStatus==="verification"?"active":rawStatus;return {...step,status,editable:false,selectable:phase==="paused"};}),
      planProgress:{total:(state.planSteps?.length?state.planSteps:steps).length,completed:(state.planSteps||[]).filter(step=>step.status==="completed").length,currentStepId:state.cursor.stepId||null},
      cursor: state.cursor, activePart: state.activePart, partSnapshot: state.partSnapshot,
      lightweightFlow: state.lightweightFlow ? JSON.parse(JSON.stringify(state.lightweightFlow)) : null,
      pendingTransition: state.pendingTransition ? JSON.parse(JSON.stringify(state.pendingTransition)) : null,
      runtimeProjection: runtimeProjection({task, state, ledger: ledger || {}}),
      workerContextDiagnostics: Object.entries(state.workerContexts || {}).map(([key, value]) => ({key, contextId:value?.contextId||null,kind:value?.kind||null,replacementOf:value?.replacementOf||null,createdAt:value?.createdAt||null})),
      resumePhase: state.resumePhase, recovery: state.recovery, retry: state.retry,
      overlap: {mapRevision: state.coordination.mapRevision, leaseId: state.coordination.claimLeaseId, blockers: state.coordination.waitingFor},
      capacityWait: state.coordination.capacityWait || null,
      pendingRestart: state.pendingIntent?.action === "restart" ? {intentId:state.pendingIntent.intentId,taskId:task.taskId,runId:state.runId,createdAt:state.pendingIntent.createdAt,phase:state.phase} : null,
      completedParts: state.completedParts, result: state.result, error: state.error,
      pendingHumanChecks:state.pendingHumanChecks||[],activeHumanCheck:state.activeHumanCheck||null,humanCheckResults:state.humanCheckResults||{},
      activeTurnId: state.activeTurnId || null, dispatchGeneration: state.dispatchGeneration, lastObservedAt:state.lastObservedAt||null,
      statusCapsules: timeline.filter(item => item.kind === "status"), timeline,
      events, turns: events.filter(isCompletedTurnEvent), usage: usageFromEvents(events.filter(isCompletedTurnEvent)),
      pauseAfterCurrentTurn: Boolean(state.pauseAfterCurrentTurn), runIds: task.runIds,
      routeState: Object.fromEntries(Object.keys(task.settingsBaseline.routes || {}).map(routeId => [routeId, {editable: phase === "discussion" && !state.activePart, actual: state.partSnapshot?.modelProfile || null}])),
      stepCheckProfileState:{configured:task.settingsBaseline.stepCheckProfile||task.settingsBaseline.routes.execution,editable:phase === "discussion" && !state.activePart,actual:state.phase==="step-verification"?state.partSnapshot?.modelProfile||null:null},
      settingsSnapshots: state.completedParts.map(part => ({partId: part.partId, contractId:part.contractId,settingsRevision: part.settingsRevision || null,settings:part.settings||null,modelProfile:part.modelProfile||null,toolProfile:part.toolProfile||null,promptVersions:part.promptVersions||null})),
      taskMemoryPath: null, taskMemoryMarkdown: ""
    };
    projection.materialLibrary=projectTaskMaterialLibrary(projection);
    return projection;
  }

  async summary(projectRoot, taskRecord) {
    const current = await this.store.getTask(projectRoot, taskRecord.taskId);
    if (!current) return null;
    const {task, state} = current;
    const [events, operation] = await Promise.all([
      this.events(projectRoot, task.taskId),
      this.operationProjection ? this.operationProjection.forTask(projectRoot, task.taskId).catch(() => null) : null
    ]);
    const sources = task.sourceSet.members.filter(source => !source.removedAt);
    const phase = state.phase;
    return {
      id: task.taskId, taskId: task.taskId, runId: task.selectedRunId, revision: task.revision, runRevision: state.revision,
      projectId: task.projectId, title: task.title, phase, phaseLabel: PHASE_LABELS[phase] || phase, status: statusForState(state),
      implementationPackageId:task.implementationHandoff?.packageId||null, implementationSessionId:task.implementationHandoff?.implementationSessionId||null,
      implementationPlanDescriptor:task.implementationHandoff?.preplanned?{packageId:task.implementationHandoff.packageId,profile:task.implementationHandoff.planProfile||null,canonicalDocument:task.implementationHandoff.canonicalDocument||null,canonicalHash:task.implementationHandoff.canonicalHash||null}:null,
      settings: task.settingsBaseline, operation, activePart: state.activePart, partSnapshot: state.partSnapshot,
      lightweightFlow: state.lightweightFlow ? JSON.parse(JSON.stringify(state.lightweightFlow)) : null,
      pendingTransition: state.pendingTransition ? JSON.parse(JSON.stringify(state.pendingTransition)) : null,
      error: state.error, recovery: state.recovery, unresolvedSources: sources.filter(source => source.unresolvedReason),
      capacityWait: state.coordination?.capacityWait || null,
      overlap: {mapRevision: state.coordination?.mapRevision || null, leaseId: state.coordination?.claimLeaseId || null, blockers: state.coordination?.waitingFor || []},
      planProgress: {total: state.planSteps?.length || 0, completed: (state.planSteps || []).filter(step => step.status === "completed").length, currentStepId: state.cursor?.stepId || null},
      completedParts: state.completedParts || [], pendingHumanChecks: state.pendingHumanChecks || [],
      usage: usageFromEvents(events.filter(isCompletedTurnEvent)), lastObservedAt:state.lastObservedAt||null, updatedAt: state.updatedAt || task.updatedAt
    };
  }

  async core(projectRoot, taskRecord) {
    const current = await this.store.getTask(projectRoot, taskRecord.taskId);
    if (!current) return null;
    const base = await this.summary(projectRoot, current.task);
    const {task, state} = current, phase = state.phase;
    const ledger = typeof this.store.readExecutionLedger === "function" ? await this.store.readExecutionLedger(projectRoot, task.taskId).catch(() => null) : null;
    return {...base,
      sourceSetRevision: task.sourceSet.revision, planRevision: state.planRevision || null, cursor: state.cursor,
      activeTurnId: state.activeTurnId || null, dispatchGeneration: state.dispatchGeneration, lastObservedAt:state.lastObservedAt||null, pauseAfterCurrentTurn: Boolean(state.pauseAfterCurrentTurn),
      resumePhase: state.resumePhase, retry: state.retry, runIds: task.runIds,
      pendingRestart: state.pendingIntent?.action === "restart" ? {intentId:state.pendingIntent.intentId,taskId:task.taskId,runId:state.runId,createdAt:state.pendingIntent.createdAt,phase:state.phase} : null,
      pendingTransition: state.pendingTransition ? JSON.parse(JSON.stringify(state.pendingTransition)) : null,
      runtimeProjection: runtimeProjection({task, state, ledger: ledger || {}}),
      routeState: Object.fromEntries(Object.keys(task.settingsBaseline.routes || {}).map(routeId => [routeId, {editable: phase === "discussion" && !state.activePart, actual: state.partSnapshot?.modelProfile || null}])),
      stepCheckProfileState: {configured:task.settingsBaseline.stepCheckProfile||task.settingsBaseline.routes.execution,editable:phase === "discussion" && !state.activePart,actual:state.phase==="step-verification"?state.partSnapshot?.modelProfile||null:null}
    };
  }

  async sectionInput(projectRoot, taskRecord, section) {
    const current = await this.store.getTask(projectRoot, taskRecord.taskId);
    if (!current) return null;
    const {task, state, paths} = current, phase = state.phase;
    const base = {id:task.taskId,taskId:task.taskId,runId:task.selectedRunId,revision:task.revision,runRevision:state.revision,projectId:task.projectId,title:task.title,phase,phaseLabel:PHASE_LABELS[phase]||phase,status:statusForState(state),settings:task.settingsBaseline,cursor:state.cursor,activePart:state.activePart,partSnapshot:state.partSnapshot,activeTurnId:state.activeTurnId||null,lastObservedAt:state.lastObservedAt||null,lightweightFlow:state.lightweightFlow?JSON.parse(JSON.stringify(state.lightweightFlow)):null,pendingTransition:state.pendingTransition?JSON.parse(JSON.stringify(state.pendingTransition)):null,completedParts:state.completedParts||[],pendingHumanChecks:state.pendingHumanChecks||[],activeHumanCheck:state.activeHumanCheck||null};
    if (section === "plan" || section === "workflow") {
      const steps = await this.plan.steps(paths.plan).catch(() => []);
      const completedIds = new Set((state.completedParts || []).filter(part => ["PC-05","PC-15"].includes(part.contractId)).map(part => part.partId));
      base.steps = steps.map(step => {const tracked=(state.planSteps||[]).find(item=>item.stepId===step.id),rawStatus=tracked?.status||(completedIds.has(step.id)?"completed":step.id===state.cursor.stepId?"active":"pending"),status=rawStatus==="pending"?"future":rawStatus==="verification"?"active":rawStatus;return {...step,status,editable:false,selectable:phase==="paused"};});
      base.planProgress = {total:(state.planSteps?.length?state.planSteps:steps).length,completed:(state.planSteps||[]).filter(step=>step.status==="completed").length,currentStepId:state.cursor.stepId||null};
      base.planRevision = state.planRevision || null; base.planPath = paths.plan;base.planFormat=path.extname(paths.plan).toLowerCase()===".json"?"json":"markdown";
      if (section === "plan") base.planMarkdown = await this.plan.read(paths.plan);
    }
    if (section === "workflow") {
      const [events, ledger, operation] = await Promise.all([this.events(projectRoot,task.taskId),typeof this.store.readExecutionLedger==="function"?this.store.readExecutionLedger(projectRoot,task.taskId).catch(()=>null):null,this.operationProjection?this.operationProjection.forTask(projectRoot,task.taskId).catch(()=>null):null]);
      base.events=events;base.turns=events.filter(isCompletedTurnEvent);base.runtimeProjection=runtimeProjection({task,state,ledger:ledger||{}});base.operation=operation;
    } else if (section === "models") {
      base.routeState=Object.fromEntries(Object.keys(task.settingsBaseline.routes||{}).map(routeId=>[routeId,{editable:phase === "discussion" && !state.activePart,actual:state.partSnapshot?.modelProfile||null}]));
      base.stepCheckProfileState={configured:task.settingsBaseline.stepCheckProfile||task.settingsBaseline.routes.execution,editable:phase === "discussion" && !state.activePart,actual:state.phase==="step-verification"?state.partSnapshot?.modelProfile||null:null};
    } else if (section === "memory") {
      const sources=task.sourceSet.members.map(source=>({...source,active:!source.removedAt,unresolved:Boolean(source.unresolvedReason)}));Object.assign(base,{requirements:task.requirements,sourceSetRevision:task.sourceSet.revision,sources,sourcePaths:sources.filter(source=>source.active&&source.kind==="file").map(source=>source.locator.value),settingsHistory:task.settingsHistory,planRevision:state.planRevision||null,planPath:paths.plan});
    } else if (section === "history") {
      const [events,timeline]=await Promise.all([this.events(projectRoot,task.taskId),this.store.timeline(projectRoot).projection({taskId:task.taskId}).catch(()=>[])]);Object.assign(base,{events,turns:events.filter(isCompletedTurnEvent),timeline,eventPath:path.join(this.store.paths(projectRoot).events,"workflow.jsonl")});
    } else if (section === "result") Object.assign(base,{result:state.result,error:state.error,humanCheckResults:state.humanCheckResults||{}});
    return base;
  }

  async overview(projectRoot) {
    const [tasks, workflowState] = await Promise.all([this.store.listTasks(projectRoot), this.store.getWorkflowState(projectRoot)]);
    const projected = (await Promise.all(tasks.map(task => this.task(projectRoot, task)))).filter(Boolean);
    for (const item of projected) item.selected = item.taskId === workflowState.selectedTaskId;
    const counts = {running: 0, confirming:0, recovering:0, waiting: 0, capacityWaiting: 0, paused: 0, attention: 0, completed: 0, discussion: 0, closed: 0};
    for (const item of projected) {
      if (item.capacityWait) counts.capacityWaiting += 1;
      if (item.status === "running") counts.running += 1;
      else if (item.status === "waiting") counts.waiting += 1;
      else if (item.status === "needs-attention") counts.attention += 1;
      else if (Object.prototype.hasOwnProperty.call(counts, item.status)) counts[item.status] += 1;
    }
    return {schemaVersion: 2, selectedTaskId: workflowState.selectedTaskId || null, currentTaskId: workflowState.selectedTaskId || null, newTaskSlot: Boolean(workflowState.newTaskSlot), tasks: projected, counts};
  }

  async detail(projectRoot, taskId) {
    const task = (await this.store.listTasks(projectRoot)).find(item => item.taskId === taskId);
    if (!task) return null;
    const detail = await this.task(projectRoot, task);
    const state = await this.store.getWorkflowState(projectRoot);
    detail.selected = state.selectedTaskId === taskId;
    return detail;
  }

  async activeForThread() { return null; }
}

module.exports = {WorkflowProjection, PHASE_LABELS, statusForPhase, statusForState, readProjectionText, EXECUTION_OBSERVATION_FRESH_MS};
