"use strict";

const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
const {normalizeExecutionState} = require("./execution-state");

function last(items, predicate = () => true) {
  return [...(Array.isArray(items) ? items : [])].reverse().find(predicate) || null;
}

function publicAssignment(value) {
  if (!value) return null;
  const packageValue = value.package && typeof value.package === "object" ? value.package : null;
  const source = packageValue ? {
    ...packageValue,
    assignmentId: value.assignmentId || packageValue.assignmentId,
    status: value.status || packageValue.status,
    createdAt: value.createdAt || packageValue.createdAt,
    updatedAt: value.updatedAt || packageValue.updatedAt
  } : value;
  const rights = source.rights || {};
  return {
    assignmentId: source.assignmentId || null,
    taskId: source.taskId || null,
    runId: source.runId || null,
    transferRevision: source.transferRevision ?? null,
    recipientRole: source.recipientRole || source.role || null,
    purposeCode: source.purposeCode || null,
    stage: source.stage || null,
    scopeRef: source.scopeRef || null,
    stepId: source.stepId || null,
    expectedOutcome: source.expectedOutcome || null,
    status: source.status || null,
    mutability: rights.mutability || source.mutability || "READ_ONLY",
    toolProfile: rights.toolProfile || null,
    createdAt: source.createdAt || null,
    updatedAt: source.updatedAt || null
  };
}

function publicAttempt(value) {
  if (!value) return null;
  return {
    attemptId: value.attemptId || null,
    assignmentId: value.assignmentId || null,
    taskId: value.taskId || null,
    runId: value.runId || null,
    generation: value.generation ?? null,
    bootSessionId: value.bootSessionId || null,
    contextId: value.contextId || null,
    turnId: value.turnId || null,
    status: value.status || null,
    resultRef: value.resultRef || value.modelOutputRef || null,
    createdAt: value.createdAt || null,
    updatedAt: value.updatedAt || null
  };
}

function pendingDelta(ledger) {
  const records = (ledger?.memoryRecords || []).filter(item => {
    const status = String(item.status || item.state || item.kind || "").toUpperCase();
    return status.includes("PENDING") || item.pending === true || item.pendingDelta != null;
  });
  return {
    status: records.length ? "PENDING" : "NONE",
    count: records.length,
    refs: records.map(item => item.recordId || item.memoryRecordId || item.ref || null).filter(Boolean),
    revisions: records.map(item => item.revision ?? item.transferRevision ?? null).filter(value => value != null)
  };
}

function runtimeProjection({task, state, ledger = {}} = {}) {
  if (!task || !state) return null;
  const assignments = ledger.assignments || [];
  const attempts = ledger.attempts || [];
  const currentAssignmentId = state.partSnapshot?.assignmentId || null;
  const currentAttemptId = state.partSnapshot?.attemptId || null;
  const assignment = last(assignments, item => item.assignmentId === currentAssignmentId)
    || last(assignments, item => item.runId === state.runId && item.taskId === task.taskId);
  const attempt = last(attempts, item => item.attemptId === currentAttemptId)
    || (assignment && last(attempts, item => item.assignmentId === assignment.assignmentId));
  const candidate = last(ledger.candidateSnapshots, item => item.candidateId === state.candidateSnapshotRef)
    || last(ledger.candidateSnapshots, item => item.runId === state.runId);
  const pipeline = last(ledger.finalPipelines, item => item.pipelineId === state.finalTests?.pipelineId)
    || last(ledger.finalPipelines, item => item.runId === state.runId);
  const findingBatches = (ledger.findingBatches || []).filter(item => !pipeline || item.pipelineId === pipeline.pipelineId);
  const incidents = (ledger.incidents || []).filter(item => item.runId === state.runId || item.taskId === task.taskId);
  const lightweight = state.lightweightFlow?.owner === "lightweight-dispatcher" ? clone(state.lightweightFlow) : null;
  const verdicts = (lightweight?.audits || pipeline?.checkers || state.finalTests?.checkers || []).map(checker => ({
    stage: checker.auditId || checker.stage || null,
    status: checker.status || "NOT_STARTED",
    attemptId: checker.attemptId || null,
    resultRef: checker.resultRef || null,
    findingBatchRef: checker.findingBatchRef || null,
    candidateId: pipeline?.candidateId || candidate?.candidateId || null,
    candidateRevision: pipeline?.candidateRevision || candidate?.candidateRevision || null,
    rootHash: pipeline?.rootHash || candidate?.projectFingerprint?.rootHash || null
  }));
  const evidence = (ledger.authoritativeResults || []).filter(item => {
    if (item.runId !== state.runId) return false;
    return Boolean(item.acceptedStatus || item.resultRef || item.receiptRefs?.length);
  }).slice(-40).map(item => ({
    recordId: item.recordId || null,
    assignmentId: item.assignmentId || null,
    attemptId: item.attemptId || null,
    acceptedStatus: item.acceptedStatus || null,
    receiptRefs: clone(item.receiptRefs || []),
    reducerEventRef: item.reducerEventRef || null,
    committedAt: item.committedAt || item.createdAt || null
  }));
  const wait = {
    phase: state.phase === "waiting-overlap" ? "OVERLAP" : null,
    overlap: clone(state.coordination?.waitingFor || []),
    capacity: clone(state.coordination?.capacityWait || null),
    human: clone(state.activeHumanCheck || null),
    pendingIntent: clone(state.pendingIntent || null)
  };
  const conflict = {
    active: Boolean(wait.overlap.length || state.error?.class === "stale-binding" || state.error?.class === "conflict"),
    blockers: clone(wait.overlap),
    error: clone(state.error || null)
  };
  const safeHold = state.recoveryState === "SAFE_HOLD" || state.lastContinuationMarker?.kind === "safe-hold";
  const execution = normalizeExecutionState(state.execution, state, {ledger});
  const fileEffects = Array.isArray(state.fileEffects) ? state.fileEffects.map(clone) : [];
  const resultSnapshot = state.result ? {
    ...clone(state.result),
    ref: state.resultRef || null,
    immutable: Boolean(state.result.immutable || state.phase === "completed"),
    candidateId: candidate?.candidateId || state.candidateSnapshotRef || null,
    candidateRevision: candidate?.candidateRevision || null
  } : null;
  return {
    schemaVersion: 1,
    readOnly: true,
    source: lightweight ? "LightweightExecutionFlow.v1" : "RunState.v3+ExecutionLedger.v1",
    identity: {taskId: task.taskId, runId: state.runId, projectId: task.projectId},
    assignment: publicAssignment(assignment),
    attempt: publicAttempt(attempt),
    transfer: {
      revision: Number(task.transferRevision || 0),
      route: task.transferRoute || null,
      thinkerWorkspaceId: task.thinkerWorkspaceId || null,
      ideaLineageId: task.ideaLineageId || null,
      sourceRevision: task.sourceSet?.revision ?? null,
      pendingDelta: pendingDelta(ledger)
    },
    state: {
      phase: state.phase || null,
      canonicalStage: state.canonicalStage || null,
      runStatus: state.runStatus || null,
      lifecycle: lightweight?.taskState || execution.state,
      execution: clone(execution),
      lightweight: lightweight ? {owner:lightweight.owner,current:clone(lightweight.current),plan:clone(lightweight.plan),steps:clone(lightweight.steps),audits:clone(lightweight.audits),defects:clone(lightweight.defects),fixCycles:clone(lightweight.fixCycles),candidateVersion:lightweight.candidateVersion,pause:clone(lightweight.pause)} : null,
      fileEffects,
      gate: clone(state.gateState),
      recovery: {state: state.recoveryState || "IDLE", required: Boolean(state.recovery?.required), reason: state.recovery?.reason || null},
      wait,
      conflict,
      safeHold
    },
    revisions: {
      task: task.revision ?? null,
      run: state.revision ?? null,
      transfer: task.transferRevision ?? null,
      requirements: task.requirements?.activeRevision ?? null,
      sourceSet: task.sourceSet?.revision ?? null,
      plan: state.planRevision ?? null,
      documents: clone(state.documentRevisions || {}),
      baseline: clone(state.projectBaseline || null)
    },
    candidate: candidate ? clone(candidate) : null,
    pipeline: lightweight ? {owner:lightweight.owner,current:clone(lightweight.current),candidateVersion:lightweight.candidateVersion,fixCycles:clone(lightweight.fixCycles)} : pipeline ? clone(pipeline) : null,
    verdicts,
    evidence,
    findings: lightweight ? lightweight.defects.map(clone) : findingBatches.map(clone),
    incidents: incidents.map(clone),
    resultSnapshot
  };
}

module.exports = {runtimeProjection};
