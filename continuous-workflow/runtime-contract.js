"use strict";

const crypto = require("crypto");
const {EXECUTION_STATES, FILE_EFFECT_STATES, normalizeExecutionState} = require("./execution-state");
const {validateFlow: validateLightweightFlow} = require("./lightweight-execution");

const V3 = "v3";
const REDUCER_EVENT_VERSION = "ReducerEvent.v1";
const TRANSACTION_VERSION = "TransactionRecord.v1";
const SIDE_EFFECT_VERSION = "SideEffectPolicy.v1";
const TRANSACTION_STATES = Object.freeze(["PREPARED", "CONTENT_COMMITTED", "CONTROL_COMMITTED", "PUBLISHED", "ABORTED", "RECONCILE_REQUIRED"]);
const SIDE_EFFECT_CLASSES = Object.freeze(["READ_ONLY", "PROJECT_FILES", "LOCAL_DATA", "EXTERNAL_IDEMPOTENT", "EXTERNAL_NON_IDEMPOTENT"]);
const CANONICAL_STAGES = Object.freeze(["DISCUSSION", "IDEA", "TECH", "PLAN", "EXECUTION", "SPEC", "FUNCTIONAL", "SAFETY", "PERFORMANCE", "COMPLETE", "CLOSED"]);
const RUN_STATUSES = Object.freeze(["ACTIVE", "WAITING_USER", "WAITING_BASELINE", "PAUSED_USER", "PAUSED_SYSTEM", "BLOCKED", "NEEDS_ATTENTION", "RECOVERING", "STOPPED", "TERMINAL"]);
const RECOVERY_STATES = Object.freeze(["IDLE", "SCANNING", "RECONCILING", "SAFE_HOLD", "ESCALATED"]);
const GATE_STATUSES = Object.freeze(["IDLE", "PENDING", "PASS", "FAIL", "STALE"]);

const LEGACY_KEYS = new Set([
  "schemaVersion", "runId", "taskId", "revision", "phase", "resumePhase", "activePart", "cursor", "partSnapshot",
  "workerContexts", "dispatchGeneration", "retry", "recovery", "coordination", "planSteps", "completedParts",
  "pendingHumanChecks", "activeHumanCheck", "humanCheckResults", "result", "error", "updatedAt", "activeTurnId", "lastObservedAt",
  "acceptedTurnCheckpoint", "continuationRequested", "pauseAfterCurrentTurn", "analysisStage", "implementationStep",
  "analysisPass", "verificationPass", "activeVerificationPartId", "stepContextKey", "namedVerification", "postIntersection", "recheckFor",
  "evidenceRetryAttempts", "evidenceRetryReason", "evidenceContextResets", "implementationFixAttempts", "verificationFixAttempts",
  "stepExecutionGeneration", "pendingIntent", "recoveryReason", "partSnapshot", "partScopeExpansionCount", "scopeExpansionCount",
  "foundation", "planRevision", "phaseBeforePause", "phaseBeforeAttention", "phaseBeforeFailure", "resourceWait",
  "canonicalStage", "runStatus", "gateState", "fixState", "recoveryState", "documentRevisions", "projectBaseline", "finalTests",
  "pauseResume", "executionLedgerRef", "lastContinuationMarker", "candidateSnapshotRef", "findingRefs", "resultRef", "testCounter", "predecessorRef", "localStepLoop", "execution", "fileEffects", "lightweightFlow", "pendingTransition", "lastPlanTransitionId", "planBinding", "nativeControls"
]);
const TASK_KEYS = new Set(["schemaVersion", "taskId", "revision", "projectId", "title", "selectedRunId", "runIds", "transferRevision", "dialogContextId", "thinkerWorkspaceId", "ideaLineageId", "transferRoute", "directOrder", "documentManifests", "intent", "requirements", "sourceSet", "accessMode", "accessGrantRef", "settingsBaseline", "settingsHistory", "conversationCursor", "createdAt", "updatedAt", "projectRoot", "launchKey", "implementationHandoff", "origin", "legacy", "predecessorRef", "canonicalStage", "runStatus", "gateState", "fixState", "recoveryState", "documentRevisions", "projectBaseline", "executionLedgerRef", "finalTests", "instructionSet", "phaseInstructionSet"]);

function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }
function id(value, name) { if (typeof value !== "string" || !value.trim()) throw invalid(`${name} is required.`); return value; }
function storageId(value, name) { id(value, name); assert(/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(value), `${name} contains unsafe characters.`); return value; }
function invalid(message, code = "PROTOCOL_ERROR") { const error = new Error(message); error.code = code; return error; }
function assert(condition, message, code = "PROTOCOL_ERROR") { if (!condition) throw invalid(message, code); }
function hash(value) { return `sha256:${crypto.createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex")}`; }

function managedRunAdmissionFingerprint({projectId, sourceRoot, taskId, runId}) {
  storageId(projectId, "Managed projectId"); storageId(taskId, "Managed taskId"); storageId(runId, "Managed runId");
  assert(typeof sourceRoot === "string" && require("node:path").isAbsolute(sourceRoot), "Managed source root must be absolute.");
  const root = require("../multi-project/model-source-permissions").physicalPath(sourceRoot);
  return crypto.createHash("sha256").update(JSON.stringify([projectId, root, taskId, runId])).digest("hex");
}

function stageForPhase(phase) {
  return {discussion: "DISCUSSION", analysis: "IDEA", implementation: "EXECUTION", "step-verification": "EXECUTION", "named-verification": "EXECUTION", "final-verification": "SPEC", "waiting-overlap": "EXECUTION", paused: "EXECUTION", "needs-attention": "EXECUTION", completed: "COMPLETE", closed: "CLOSED"}[phase] || "DISCUSSION";
}

function statusForPhase(phase) {
  return {discussion: "PAUSED_USER", paused: "PAUSED_USER", "needs-attention": "NEEDS_ATTENTION", "waiting-overlap": "WAITING_BASELINE", completed: "TERMINAL", closed: "STOPPED"}[phase] || "ACTIVE";
}

function recoveryForLegacy(value) {
  if (value?.recoveryState && RECOVERY_STATES.includes(value.recoveryState)) return value.recoveryState;
  return value?.recovery?.required ? "RECONCILING" : "IDLE";
}

function normalizeRunStateV3(value) {
  const state = clone(value || {});
  const phase = state.phase || "discussion";
  state.schemaVersion = 3;
  state.canonicalStage = state.canonicalStage || stageForPhase(phase);
  state.runStatus = state.runStatus || statusForPhase(phase);
  state.gateState = state.gateState || {kind: "NONE", scopeRef: null, status: "IDLE", policy: null, policyRevision: null, binding: null, checkerAttemptRef: null};
  state.fixState = state.fixState === undefined ? null : state.fixState;
  state.recoveryState = recoveryForLegacy(state);
  state.documentRevisions = state.documentRevisions || {};
  state.projectBaseline = state.projectBaseline || {revision: null, fingerprint: null, ownerEpoch: null, receiptRef: null};
  state.finalTests = state.finalTests || {pipelineId: null, candidateId: null, candidateRevision: null, rootHash: null, order: ["SPEC", "FUNCTIONAL", "SAFETY", "PERFORMANCE"], currentIndex: 0, checkers: []};
  state.pauseResume = state.pauseResume || {resumeStage: state.resumePhase ? stageForPhase(state.resumePhase) : null, checkpointRef: null};
  state.executionLedgerRef = state.executionLedgerRef || `runs/${state.runId}/execution-ledger.json`;
  state.lastContinuationMarker = state.lastContinuationMarker || null;
  state.execution = normalizeExecutionState(state.execution, state);
  state.fileEffects = Array.isArray(state.fileEffects) ? state.fileEffects : [];
  state.pendingTransition = state.pendingTransition || null;
  state.lastObservedAt = state.lastObservedAt || null;
  state.lastPlanTransitionId = state.lastPlanTransitionId || null;
  return state;
}

function validatePendingTransition(value) {
  assert(value && typeof value === "object" && !Array.isArray(value), "Pending transition must be an object.");
  assert(value.schemaVersion === "PendingTransition.v1", "Unsupported pending transition schema.");
  storageId(value.transitionId, "PendingTransition.transitionId");
  assert(value.operation && typeof value.operation === "object" && typeof value.operation.kind === "string", "Pending transition operation is required.");
  assert(value.result && typeof value.result === "object" && !Array.isArray(value.result), "Pending transition result is required.");
  assert(typeof value.changed === "boolean", "Pending transition changed flag is required.");
  assert(Number.isInteger(value.generation) && value.generation > 0, "Pending transition generation is invalid.");
  assert(Number.isInteger(value.attempt) && value.attempt >= 0, "Pending transition attempt is invalid.");
  assert(["pending", "retrying", "failed"].includes(value.status), "Pending transition status is invalid.");
  assert(typeof value.createdAt === "string" && typeof value.updatedAt === "string", "Pending transition timestamps are required.");
  return value;
}

function validateSideEffectPolicy(policy) {
  assert(policy && typeof policy === "object" && !Array.isArray(policy), "SideEffectPolicy must be an object.");
  assert(policy.schemaVersion === SIDE_EFFECT_VERSION, "Unsupported SideEffectPolicy schema.");
  assert(SIDE_EFFECT_CLASSES.includes(policy.class), "Unknown side-effect class.");
  assert(typeof policy.irreversible === "boolean", "SideEffectPolicy.irreversible is required.");
  for (const key of Object.keys(policy)) assert(["schemaVersion", "class", "idempotencyKey", "preImageRef", "effectQuery", "compensationRef", "externalGrantRef", "irreversible"].includes(key), `Unknown SideEffectPolicy field: ${key}.`);
  if (["PROJECT_FILES", "LOCAL_DATA"].includes(policy.class)) assert((typeof policy.preImageRef === "string" && policy.preImageRef) || policy.irreversible, "Project and local effects require a pre-image reference or an explicit irreversible policy.");
  if (policy.class === "EXTERNAL_IDEMPOTENT") assert(typeof policy.idempotencyKey === "string" && policy.idempotencyKey && typeof policy.effectQuery === "string" && policy.effectQuery, "Idempotent external effects require key and query.");
  if (policy.class === "EXTERNAL_NON_IDEMPOTENT") assert(typeof policy.effectQuery === "string" && policy.effectQuery, "Non-idempotent external effects require an effect query.");
  if (policy.irreversible) assert(typeof policy.externalGrantRef === "string" && policy.externalGrantRef, "Irreversible effects require an external grant reference.");
  return policy;
}

function createSideEffectPolicy(input = {}) {
  const policy = {schemaVersion: SIDE_EFFECT_VERSION, class: input.class || "READ_ONLY", ...(input.idempotencyKey ? {idempotencyKey: String(input.idempotencyKey)} : {}), ...(input.preImageRef ? {preImageRef: String(input.preImageRef)} : {}), ...(input.effectQuery ? {effectQuery: String(input.effectQuery)} : {}), ...(input.compensationRef ? {compensationRef: String(input.compensationRef)} : {}), ...(input.externalGrantRef ? {externalGrantRef: String(input.externalGrantRef)} : {}), irreversible: Boolean(input.irreversible)};
  return validateSideEffectPolicy(policy);
}

function validateNativeControls(value) {
  assert(value && typeof value === "object" && !Array.isArray(value), "Invalid native controls.");
  assert(Object.keys(value).every(key => ["floor", "receipts"].includes(key)), "Unknown native controls field.");
  assert(Number.isSafeInteger(value.floor) && value.floor >= 0, "Invalid native receipt floor.");
  assert(Array.isArray(value.receipts) && value.receipts.length <= 64, "Native receipts exceed retention.");
  const ids = new Set();
  for (const receipt of value.receipts) {
    assert(receipt && Object.keys(receipt).every(key => ["commandId", "fingerprint", "action", "binding", "projectId", "taskId", "runId", "expectedTaskRevision", "expectedRunRevision", "revision", "dispatchGeneration", "activeTurnId", "contextId", "committedAt", "effect", "stopProof", "appliedRunRevision", "terminalPhase"].includes(key)), "Invalid native receipt fields.");
    storageId(receipt.commandId, "Native control commandId");
    assert(!ids.has(receipt.commandId), "Duplicate native command receipt."); ids.add(receipt.commandId);
    assert(/^sha256:[a-f0-9]{64}$/u.test(receipt.fingerprint) && /^[a-f0-9]{64}$/u.test(receipt.binding), "Invalid native receipt binding.");
    assert(["pause", "interrupt"].includes(receipt.action) && receipt.effect === "intent-only", "Invalid native receipt effect.");
    for (const key of ["projectId", "taskId", "runId"]) storageId(receipt[key], `Native receipt ${key}`);
    for (const key of ["expectedTaskRevision", "expectedRunRevision", "revision"]) assert(Number.isSafeInteger(receipt[key]) && receipt[key] > 0, "Invalid native receipt revision.");
    const appliedRevision = receipt.appliedRunRevision === undefined ? receipt.expectedRunRevision : receipt.appliedRunRevision;
    if (receipt.appliedRunRevision !== undefined) assert(receipt.action === "interrupt" && Number.isSafeInteger(appliedRevision) && appliedRevision >= receipt.expectedRunRevision, "Invalid native original run CAS.");
    assert(receipt.revision === appliedRevision + 1 && receipt.expectedRunRevision >= value.floor, "Invalid native receipt revision chain.");
    if (receipt.terminalPhase !== undefined) assert(receipt.action === "interrupt" && receipt.appliedRunRevision !== undefined && ["completed", "closed"].includes(receipt.terminalPhase), "Invalid terminal run observation.");
    assert(Number.isSafeInteger(receipt.dispatchGeneration) && receipt.dispatchGeneration >= 0, "Invalid native receipt generation.");
    for (const key of ["activeTurnId", "contextId"]) assert(receipt[key] === null || typeof receipt[key] === "string" && receipt[key].length > 0 && receipt[key].length <= 300, "Invalid native receipt turn.");
    if (receipt.stopProof !== undefined) {
      const proof = receipt.stopProof;
      assert(receipt.action === "interrupt" && proof && Object.keys(proof).length === 3 && ["evidenceHash", "observedAt", "receiptRevision"].every(key => Object.hasOwn(proof, key)), "Invalid native stop proof fields.");
      assert(/^sha256:[a-f0-9]{64}$/u.test(proof.evidenceHash) && proof.receiptRevision === receipt.revision && typeof proof.observedAt === "string" && Number.isFinite(Date.parse(proof.observedAt)), "Invalid native stop proof binding.");
    }
    assert(typeof receipt.committedAt === "string" && Number.isFinite(Date.parse(receipt.committedAt)), "Invalid native receipt time.");
  }
  assert(Buffer.byteLength(JSON.stringify(value), "utf8") <= 128 * 1024, "Native receipt byte budget exceeded.");
  return value;
}

function validateRunStateV3(value) {
  assert(value && typeof value === "object" && !Array.isArray(value), "RunState must be an object.");
  const required = ["schemaVersion", "runId", "taskId", "revision", "canonicalStage", "runStatus", "gateState", "fixState", "recoveryState", "documentRevisions", "projectBaseline", "cursor", "planSteps", "dispatchGeneration", "finalTests", "pauseResume", "executionLedgerRef", "lastContinuationMarker", "execution", "fileEffects"];
  for (const field of required) assert(Object.prototype.hasOwnProperty.call(value, field), `RunState.${field} is required.`);
  const state = value;
  assert(state.schemaVersion === 3, "Expected RunState.v3.");
  storageId(state.runId, "RunState.runId"); storageId(state.taskId, "RunState.taskId");
  assert(Number.isInteger(state.revision) && state.revision > 0, "RunState revision is invalid.");
  assert(CANONICAL_STAGES.includes(state.canonicalStage), "Unknown canonical stage.");
  assert(RUN_STATUSES.includes(state.runStatus), "Unknown run status.");
  assert(RECOVERY_STATES.includes(state.recoveryState), "Unknown recovery state.");
  assert(state.gateState && GATE_STATUSES.includes(state.gateState.status), "Invalid gate state.");
  assert(state.documentRevisions && typeof state.documentRevisions === "object" && !Array.isArray(state.documentRevisions), "RunState document revisions are required.");
  assert(state.projectBaseline && typeof state.projectBaseline === "object" && !Array.isArray(state.projectBaseline), "RunState project baseline is required.");
  assert(state.cursor && typeof state.cursor === "object" && !Array.isArray(state.cursor), "RunState cursor is required.");
  assert(Array.isArray(state.planSteps) && Array.isArray(state.completedParts), "RunState collections are required.");
  assert(Number.isInteger(state.dispatchGeneration) && state.dispatchGeneration >= 0, "RunState dispatchGeneration is invalid.");
  assert(state.lastObservedAt == null || (typeof state.lastObservedAt === "string" && Number.isFinite(Date.parse(state.lastObservedAt))), "RunState lastObservedAt is invalid.");
  assert(state.finalTests && Array.isArray(state.finalTests.order) && Array.isArray(state.finalTests.checkers), "RunState final test pipeline is required.");
  assert(state.pauseResume && typeof state.pauseResume === "object" && !Array.isArray(state.pauseResume), "RunState pause/resume checkpoint is required.");
  assert(state.executionLedgerRef && typeof state.executionLedgerRef === "string", "RunState execution ledger reference is required.");
  assert(state.execution && typeof state.execution === "object" && EXECUTION_STATES.includes(state.execution.state), "RunState execution lifecycle is invalid.");
  assert(Array.isArray(state.fileEffects), "RunState file effects are required.");
  for (const effect of state.fileEffects) assert(effect && typeof effect === "object" && FILE_EFFECT_STATES.includes(effect.state), "RunState file effect is invalid.");
  if (state.nativeControls != null) { validateNativeControls(state.nativeControls); for (const receipt of state.nativeControls.receipts) assert(receipt.taskId === state.taskId && receipt.runId === state.runId && receipt.revision <= state.revision, "Foreign native receipt."); }
  if (state.lightweightFlow != null) validateLightweightFlow(state.lightweightFlow);
  if(state.planBinding!=null){assert(state.planBinding&&state.planBinding.schemaVersion==="PlanBinding.v1","Invalid RunState plan binding.");assert(["none","attached","generated"].includes(state.planBinding.source),"Unknown RunState plan source.");}
  if (state.pendingTransition != null) validatePendingTransition(state.pendingTransition);
  if (state.lastPlanTransitionId != null) storageId(state.lastPlanTransitionId, "RunState.lastPlanTransitionId");
  for (const key of Object.keys(state)) assert(LEGACY_KEYS.has(key), `Unknown RunState field: ${key}.`);
  return state;
}

function validateTaskRecordV3(task) {
  assert(task && task.schemaVersion === 3, "Expected TaskRecord.v3.");
  for (const field of ["taskId", "projectId", "title", "intent", "requirements", "sourceSet", "dialogContextId", "thinkerWorkspaceId", "ideaLineageId", "transferRoute", "directOrder", "documentManifests", "selectedRunId", "runIds", "accessMode", "settingsBaseline"]) assert(Object.prototype.hasOwnProperty.call(task, field), `TaskRecord.${field} is required.`);
  assert(Number.isInteger(task.transferRevision) && task.transferRevision >= 0, "TaskRecord.transferRevision is invalid.");
  storageId(task.taskId, "TaskRecord.taskId"); storageId(task.projectId, "TaskRecord.projectId"); storageId(task.selectedRunId, "TaskRecord.selectedRunId");
  storageId(task.thinkerWorkspaceId, "TaskRecord.thinkerWorkspaceId"); storageId(task.ideaLineageId, "TaskRecord.ideaLineageId");
  assert(["PROJECT", "DIRECT"].includes(task.transferRoute), "TaskRecord.transferRoute is invalid.");
  if (task.transferRoute === "DIRECT") {
    assert(task.directOrder && typeof task.directOrder === "object" && !Array.isArray(task.directOrder), "DIRECT transfer requires DirectOrder.");
    for (const field of ["result", "constraints", "prescribedChecks", "completionCriterion"]) assert(Object.prototype.hasOwnProperty.call(task.directOrder, field) && (Array.isArray(task.directOrder[field]) ? task.directOrder[field].length > 0 : Boolean(String(task.directOrder[field] || "").trim())), `DirectOrder.${field} is required.`);
  }
  assert(task.documentManifests && typeof task.documentManifests === "object" && !Array.isArray(task.documentManifests), "TaskRecord.documentManifests is invalid.");
  for (const runId of task.runIds) storageId(runId, "TaskRecord.runId");
  assert(Array.isArray(task.runIds) && task.runIds.includes(task.selectedRunId), "TaskRecord.runIds must include selectedRunId.");
  if(Object.hasOwn(task,'phaseInstructionSet')){
    assert(task.phaseInstructionSet?.locale&&task.phaseInstructionSet.locale===task.instructionSet?.locale,'TaskRecord phase instructions differ from the task locale.');
    require('./phase-instruction-parts').resolve(task.phaseInstructionSet);
  }
  for (const key of Object.keys(task)) assert(TASK_KEYS.has(key), `Unknown TaskRecord field: ${key}.`);
  return task;
}

function validateReducerEvent(event) {
  assert(event && event.schemaVersion === REDUCER_EVENT_VERSION, "Expected ReducerEvent.v1.");
  for (const field of ["eventId", "eventType", "runId", "expectedStateRevision", "sourceRecordRef", "payloadRef", "createdAt"]) assert(Object.prototype.hasOwnProperty.call(event, field), `ReducerEvent.${field} is required.`);
  assert(Number.isInteger(event.expectedStateRevision) && event.expectedStateRevision > 0, "ReducerEvent expected revision is invalid.");
  storageId(event.eventId, "ReducerEvent.eventId"); storageId(event.runId, "ReducerEvent.runId");
  for (const key of Object.keys(event)) assert(["schemaVersion", "eventId", "eventType", "runId", "expectedStateRevision", "sourceRecordRef", "payloadRef", "createdAt"].includes(key), `Unknown ReducerEvent field: ${key}.`);
  return event;
}

function validateTransactionRecord(record) {
  assert(record && record.schemaVersion === TRANSACTION_VERSION, "Expected TransactionRecord.v1.");
  for (const field of ["txId", "kind", "expectedRevisions", "intendedEffects", "state", "contentReceipts", "controlReceipts", "mutationReceipts", "createdAt", "updatedAt"]) assert(Object.prototype.hasOwnProperty.call(record, field), `TransactionRecord.${field} is required.`);
  assert(TRANSACTION_STATES.includes(record.state), "Unknown transaction state.");
  storageId(record.txId, "TransactionRecord.txId"); id(record.kind, "TransactionRecord.kind");
  assert(record.expectedRevisions && typeof record.expectedRevisions === "object" && !Array.isArray(record.expectedRevisions), "TransactionRecord.expectedRevisions must be an object.");
  assert(Array.isArray(record.intendedEffects), "TransactionRecord.intendedEffects must be an array.");
  for (const field of ["contentReceipts", "controlReceipts", "mutationReceipts"]) assert(Array.isArray(record[field]), `TransactionRecord.${field} must be an array.`);
  for (const key of Object.keys(record)) assert(["schemaVersion", "txId", "kind", "expectedRevisions", "intendedEffects", "state", "contentReceipts", "controlReceipts", "mutationReceipts", "createdAt", "updatedAt"].includes(key), `Unknown TransactionRecord field: ${key}.`);
  return record;
}

function validateReducerTransition(previous, event, next) {
  validateRunStateV3(previous); validateReducerEvent(event); validateRunStateV3(next);
  const from = previous.canonicalStage, to = next.canonicalStage, status = next.runStatus;
  const sameStage = from === to;
  const allowed = {
    TRANSFER_COMMITTED: from === "DISCUSSION" && to === "IDEA" && status === "ACTIVE",
    ROOT_GATE_PASS: (from === "IDEA" && to === "TECH" || from === "TECH" && to === "PLAN" || from === "PLAN" && to === "EXECUTION") && status === "ACTIVE",
    STEP_ACCEPTED: from === "EXECUTION" && to === "EXECUTION",
    EXECUTION_GATE_PASS: from === "EXECUTION" && to === "SPEC" && status === "ACTIVE",
    FINAL_CHECK_PASS: (from === "SPEC" && to === "FUNCTIONAL" || from === "FUNCTIONAL" && to === "SAFETY" || from === "SAFETY" && to === "PERFORMANCE" || from === "PERFORMANCE" && to === "PERFORMANCE") && status === "ACTIVE",
    FINAL_CHECK_FAIL: ["SPEC", "FUNCTIONAL", "SAFETY", "PERFORMANCE"].includes(from) && sameStage && Boolean(next.fixState),
    FIX_PLAN_PASS: ["SPEC", "FUNCTIONAL", "SAFETY", "PERFORMANCE"].includes(from) && to === "EXECUTION" && status === "ACTIVE",
    COMPLETE_GATE_PASS: from === "PERFORMANCE" && to === "COMPLETE" && status === "TERMINAL",
    PAUSE: sameStage && ["PAUSED_USER", "PAUSED_SYSTEM"].includes(status),
    RESUME: sameStage && status === "ACTIVE",
    STOP: sameStage && status === "STOPPED"
  };
  assert(Object.prototype.hasOwnProperty.call(allowed, event.eventType), `Unknown reducer event: ${event.eventType}.`);
  assert(allowed[event.eventType], `Reducer transition ${event.eventType} is not allowed from ${from} to ${to}.`);
  return next;
}

function createTransactionRecord({txId, kind, expectedRevisions = {}, intendedEffects = [], createdAt = new Date().toISOString()} = {}) {
  return validateTransactionRecord({schemaVersion: TRANSACTION_VERSION, txId: id(txId, "txId"), kind: id(kind, "kind"), expectedRevisions: clone(expectedRevisions), intendedEffects: clone(intendedEffects), state: "PREPARED", contentReceipts: [], controlReceipts: [], mutationReceipts: [], createdAt, updatedAt: createdAt});
}

module.exports = {managedRunAdmissionFingerprint, V3, REDUCER_EVENT_VERSION, TRANSACTION_VERSION, SIDE_EFFECT_VERSION, TRANSACTION_STATES, SIDE_EFFECT_CLASSES, CANONICAL_STAGES, RUN_STATUSES, RECOVERY_STATES, GATE_STATUSES, stageForPhase, statusForPhase, normalizeRunStateV3, validateRunStateV3, validateTaskRecordV3, validateReducerEvent, validateReducerTransition, validateTransactionRecord, validateSideEffectPolicy, createTransactionRecord, createSideEffectPolicy, hash, clone};
