const crypto = require("crypto");
const path = require("path");
const {normalizeSettings} = require("./workflow-settings");

const SCHEMA_VERSION = 3;
const {normalizeRunStateV3, validateRunStateV3, validateTaskRecordV3} = require("./runtime-contract");
const CANONICAL_PHASES = Object.freeze([
  "discussion", "analysis", "implementation", "step-verification",
  "named-verification", "waiting-overlap", "final-verification", "paused",
  "needs-attention", "completed", "closed"
]);
const ACTIVE_PHASES = new Set(["analysis", "implementation", "step-verification", "named-verification", "waiting-overlap", "final-verification"]);
const CONVERSATION_PHASES = new Set(["discussion", "paused", "needs-attention", "completed", "closed"]);
const SOURCE_MUTATION_PHASES = new Set(["discussion", "paused", "needs-attention"]);
const LIFECYCLE_ACTIONS = new Set(["start", "continue", "restart", "change-plan", "reanalyze", "verify-scope", "select-step"]);
const IMMEDIATE_ACTIONS = new Set(["add-source", "remove-source", "update-settings"]);
const ALL_ACTIONS = new Set([...LIFECYCLE_ACTIONS, ...IMMEDIATE_ACTIONS, "close"]);
const ACTION_PHASES = Object.freeze({
  start: new Set(["discussion"]),
  continue: new Set(["paused", "needs-attention"]),
  restart: new Set(["paused", "needs-attention", "completed", "closed"]),
  "change-plan": new Set(["paused"]),
  reanalyze: new Set(["paused", "needs-attention"]),
  "verify-scope": new Set(["paused"]),
  "select-step": new Set(["paused"]),
  close: new Set(["discussion", "paused", "needs-attention", "completed", "closed"])
});
const DIALOGUE_ACTION_ORDER = Object.freeze(["add-source", "remove-source", "update-settings", "start", "continue", "restart", "change-plan", "reanalyze", "verify-scope", "select-step", "close"]);
const ACCESS_MODES = new Set(["none", "readOnly", "workspaceWrite", "fullAccess"]);
const SOURCE_KINDS = new Set(["capsule", "group", "canvas", "file", "document", "url"]);
const SOURCE_ROLES = new Set(["required", "context"]);
const RESULT_STATUSES = new Set(["completed", "needs-input", "blocked", "uncertain"]);

function timestamp(clock = Date) {
  return new clock().toISOString();
}

function stableId(prefix) {
  return `${prefix}-${crypto.randomUUID()}`;
}

function assert(condition, message, code = "INVALID_TASK") {
  if (condition) return;
  const error = new Error(message);
  error.code = code;
  throw error;
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function sourceLocatorFor(projectRoot, input = {}) {
  const kind = String(input.kind || "").trim();
  if (input.locator?.scheme && input.locator?.value) return clone(input.locator);
  const value = String(input.value || input.path || input.url || input.documentId || input.entityId || "").trim();
  if (kind === "url") {
    const parsed = new URL(value);
    assert(["http:", "https:"].includes(parsed.protocol), "Разрешены только абсолютные HTTP(S) URL.", "INVALID_SOURCE");
    return {scheme: parsed.protocol.slice(0, -1), value: parsed.href};
  }
  if (kind === "document") return {scheme: "document-id", value};
  if (["capsule", "group", "canvas"].includes(kind)) return {scheme: "canvas-entity", value};
  assert(kind === "file", `Неизвестный тип источника: ${kind}.`, "INVALID_SOURCE");
  const absolute = path.isAbsolute(value) ? path.resolve(value) : path.resolve(projectRoot, value);
  const root = path.resolve(projectRoot);
  const inside = absolute === root || absolute.startsWith(`${root}${path.sep}`);
  return {scheme: inside ? "project-path" : "external-path", value: inside ? path.relative(root, absolute).replace(/\\/g, "/") : absolute};
}

function canonicalUrlKey(value) {
  const parsed = new URL(value);
  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();
  const port = parsed.port && !((protocol === "http:" && parsed.port === "80") || (protocol === "https:" && parsed.port === "443")) ? `:${parsed.port}` : "";
  return `${protocol}//${hostname}${port}${parsed.pathname}${parsed.search}${parsed.hash}`;
}

function unsafeHttpDestination(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/gu, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || !host.includes(".") && !host.includes(":")) return "URL destination is local or ambiguous";
  if (host.includes(":")) {
    if (host === "::" || host === "::1" || /^f[cd]/u.test(host) || /^fe[89ab]/u.test(host) || /^::ffff:(?:0*:)*127\./u.test(host)) return "URL destination is private or local";
    return null;
  }
  const octets = host.split(".");
  if (octets.length !== 4 || !octets.every(value => /^\d{1,3}$/u.test(value) && Number(value) <= 255)) return null;
  const [a,b] = octets.map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && (b === 168 || b === 0) || a === 100 && b >= 64 && b <= 127 || a === 198 && (b === 18 || b === 19)) return "URL destination is private or reserved";
  return null;
}

function extractDirectUrls(text) {
  const matches = String(text || "").match(/https?:\/\/[^\s<>"'`\]\[(){}]+/giu) || [];
  const result = [];
  const seen = new Set();
  for (const raw of matches) {
    const value = raw.replace(/[.,;:!?]+$/u, "");
    try {
      const url = new URL(value);
      if (!url.hostname) continue;
      const unsafeCredentials=Boolean(url.username||url.password);
      if(unsafeCredentials){url.username="";url.password="";}
      const unsafeDestination=unsafeHttpDestination(url.hostname);
      const key = canonicalUrlKey(url.href);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({url: url.href, dedupeKey: key,...(unsafeCredentials?{unresolvedReason:"URL credentials are not stored or fetched"}:unsafeDestination?{unresolvedReason:unsafeDestination}:{})});
    } catch (_) {}
  }
  return result;
}

function normalizeSourceRef(projectRoot, input, provenance = {}) {
  const kind = String(input?.kind || "").trim();
  assert(SOURCE_KINDS.has(kind), `Неизвестный тип источника: ${kind}.`, "INVALID_SOURCE");
  const locator = sourceLocatorFor(projectRoot, input);
  assert(locator.value, "Источник не содержит устойчивого адреса.", "INVALID_SOURCE");
  const role = SOURCE_ROLES.has(input.role) ? input.role : "required";
  const addedAt = input.addedAt || timestamp();
  const ref = {
    sourceId: String(input.sourceId || stableId("source")),
    kind,
    locator,
    role,
    provenance: {
      messageId: String(provenance.messageId || input.provenance?.messageId || "legacy-unscoped"),
      ...(provenance.selectionMode || input.provenance?.selectionMode ? {selectionMode: provenance.selectionMode || input.provenance.selectionMode} : {})
    },
    addedAt,
    removedAt: input.removedAt || null
  };
  if (kind === "url") ref.dedupeKey = canonicalUrlKey(locator.value);
  if (input.unresolvedReason) ref.unresolvedReason = String(input.unresolvedReason);
  return ref;
}

function createTaskRecord({taskId, runId, projectId, title, originalMessageId, instruction, settings, accessMode, accessGrantRef = null, sourceMembers = [], initialRequirements = null, thinkerWorkspaceId = null, ideaLineageId = null, transferRevision = 0, transferRoute = "PROJECT", directOrder = null, documentManifests = {}, origin = null, createdAt = timestamp()}) {
  const normalizedSettings = normalizeSettings(settings || {});
  const seededRequirements=Array.isArray(initialRequirements)?initialRequirements.map(clone):(String(instruction||"").trim()?[{id:"R-1",text:String(instruction).trim(),messageId:originalMessageId}]:[]);
  return {
    schemaVersion: SCHEMA_VERSION,
    taskId,
    revision: 1,
    projectId,
    title: String(title || "Новая задача").replace(/\s+/g, " ").trim().slice(0, 140),
    selectedRunId: runId,
    runIds: [runId],
    transferRevision: Number.isInteger(transferRevision) && transferRevision >= 0 ? transferRevision : 0,
    dialogContextId: null,
    thinkerWorkspaceId: String(thinkerWorkspaceId || `thinker-${projectId}`),
    ideaLineageId: String(ideaLineageId || `idea-${taskId}`),
    transferRoute: String(transferRoute || "PROJECT").toUpperCase(),
    directOrder: directOrder == null ? null : clone(directOrder),
    documentManifests: clone(documentManifests || {}),
    origin: origin && typeof origin === "object" ? clone(origin) : null,
    intent: {originalMessageId, text: String(instruction || "")},
    requirements: {activeRevision: 1, revisions: [{revision: 1, baseRevision: null, messageId: originalMessageId, items: seededRequirements}]},
    sourceSet: {revision: 1, members: sourceMembers.map(clone)},
    accessMode: ACCESS_MODES.has(accessMode) ? accessMode : normalizedSettings.accessMode || "workspaceWrite",
    accessGrantRef: clone(accessGrantRef),
    settingsBaseline: normalizedSettings,
    settingsHistory: [{revision: 1, messageId: originalMessageId, settings: normalizedSettings, createdAt}],
    conversationCursor: 0,
    createdAt,
    updatedAt: createdAt
  };
}

function createRunState({runId, taskId, createdAt = timestamp(), phase = "discussion"}) {
  assert(CANONICAL_PHASES.includes(phase), `Неизвестная фаза ${phase}.`);
  return normalizeRunStateV3({
    schemaVersion: SCHEMA_VERSION,
    runId,
    taskId,
    revision: 1,
    phase,
    resumePhase: null,
    activePart: null,
    cursor: {stepId: null, verificationLayer: null},
    partSnapshot: null,
    workerContexts: {},
    dispatchGeneration: 0,
    lastObservedAt: null,
    retry: {consecutiveFailures: 0, attempt: 0, nextAt: null},
    recovery: {required: false, reason: null},
    coordination: {mapRevision: null, claimLeaseId: null, waitingFor: [], capacityWait: null},
    planSteps: [],
    completedParts: [],
    pendingHumanChecks: [], activeHumanCheck: null, humanCheckResults: {},
    result: null,
    error: null,
    updatedAt: createdAt
  });
}

function validateTaskRecord(task) {
  assert(task?.schemaVersion === SCHEMA_VERSION, "Ожидается TaskRecord schema v3.");
  assert(task.taskId && task.selectedRunId, "TaskRecord не содержит task/run identity.");
  assert(Number.isInteger(task.revision) && task.revision > 0, "TaskRecord revision некорректна.");
  assert(task.requirements?.activeRevision >= 1 && Array.isArray(task.requirements?.revisions), "Requirements revisions некорректны.");
  assert(task.sourceSet?.revision >= 1 && Array.isArray(task.sourceSet?.members), "SourceSet некорректен.");
  assert(ACCESS_MODES.has(task.accessMode), "Access mode некорректен.");
  validateTaskRecordV3(task);
  return task;
}

function validateRunState(state) {
  assert(state?.schemaVersion === SCHEMA_VERSION, "Ожидается RunState schema v3.");
  assert(CANONICAL_PHASES.includes(state.phase), `Неизвестная фаза ${state.phase}.`);
  assert(Number.isInteger(state.revision) && state.revision > 0, "RunState revision некорректна.");
  if (state.activePart) assert(state.partSnapshot, "Активная часть обязана иметь immutable PartSnapshot.");
  if (state.phase === "waiting-overlap") assert((state.coordination?.waitingFor || []).length > 0, "waiting-overlap требует blockers.");
  validateRunStateV3(state);
  return state;
}

function validateActionBatch(batch, task, state) {
  validateTaskRecord(task);
  validateRunState(state);
  assert(batch?.taskId === task.taskId, "Task action адресован другой задаче.", "REVISION_CONFLICT");
  assert(batch.expectedTaskRevision === task.revision, "TaskRecord уже изменился.", "REVISION_CONFLICT");
  if (batch.expectedRunRevision != null) assert(batch.expectedRunRevision === state.revision, "RunState уже изменился.", "REVISION_CONFLICT");
  const actions = Array.isArray(batch.actions) ? batch.actions : [];
  assert(actions.every(action => ALL_ACTIONS.has(action?.type)), "Dialogue вернул неизвестное действие.");
  assert(actions.filter(action => LIFECYCLE_ACTIONS.has(action.type)).length <= 1, "Разрешено не более одного lifecycle action.");
  assert(!actions.some(action => action.type === "close") || actions.length === 1, "Close всегда выполняется отдельным действием.");
  assert(new Set(actions.map(action => action.type)).size === actions.length, "Одно действие нельзя повторять в одном batch.");
  if (ACTIVE_PHASES.has(state.phase)) assert(actions.length === 0, "Активная задача не принимает dialogue actions.");
  if (batch.requirementDelta) assert(CONVERSATION_PHASES.has(state.phase) && !["completed", "closed"].includes(state.phase), "Requirements нельзя менять в текущей фазе.");
  if (actions.some(action => IMMEDIATE_ACTIONS.has(action.type))) assert(SOURCE_MUTATION_PHASES.has(state.phase), "Metadata задачи нельзя менять в текущей фазе.");
  let lifecycleSeen = false;
  for (const action of actions) {
    if (LIFECYCLE_ACTIONS.has(action.type) || action.type === "close") {
      lifecycleSeen = true;
      assert(ACTION_PHASES[action.type]?.has(state.phase), `Действие ${action.type} недопустимо из ${state.phase}.`);
      if (LIFECYCLE_ACTIONS.has(action.type)) assert(Number.isInteger(batch.expectedRunRevision), "Lifecycle action требует expected RunState revision.", "REVISION_CONFLICT");
      if (action.type === "select-step") assert(typeof action.stepId === "string" && action.stepId.trim(), "select-step требует stable stepId.");
      if (action.type === "verify-scope") assert(typeof action.scope === "string" && action.scope.trim() && typeof action.expectedResult === "string" && action.expectedResult.trim(), "verify-scope требует exact scope и expectedResult.");
    } else assert(!lifecycleSeen, "Immediate mutations должны предшествовать lifecycle action.");
  }
  return {...batch, actions};
}

function allowedDialogueActions(phase) {
  if (ACTIVE_PHASES.has(phase)) return [];
  return DIALOGUE_ACTION_ORDER.filter(type => IMMEDIATE_ACTIONS.has(type)
    ? SOURCE_MUTATION_PHASES.has(phase)
    : Boolean(ACTION_PHASES[type]?.has(phase)));
}

function validateWorkerResult(result, phaseOutcomes) {
  assert(result && typeof result === "object" && !Array.isArray(result), "Worker result должен быть объектом.", "PROTOCOL_ERROR");
  assert(RESULT_STATUSES.has(result.status), "Worker result содержит неизвестный status.", "PROTOCOL_ERROR");
  assert(typeof result.summary === "string" && result.summary.trim(), "Worker result требует summary.", "PROTOCOL_ERROR");
  if (result.status !== "completed") {
    assert(result.phaseOutcome == null, "Незавершённый result не может содержать phaseOutcome.", "PROTOCOL_ERROR");
    assert(result.blocker && typeof result.blocker === "object", "Незавершённый result требует typed blocker.", "PROTOCOL_ERROR");
  } else {
    assert(result.blocker == null, "Completed result не может содержать blocker.", "PROTOCOL_ERROR");
    assert(phaseOutcomes.includes(result.phaseOutcome), "Worker result содержит outcome другой фазы.", "PROTOCOL_ERROR");
  }
  if (result.changed) assert((result.checks || []).length || (result.artifacts || []).length || (result.evidence || []).length, "changed=true требует mutation evidence.", "PROTOCOL_ERROR");
  return result;
}

function isActivePhase(phase) { return ACTIVE_PHASES.has(phase); }
function allowsConversation(phase) { return CONVERSATION_PHASES.has(phase); }

module.exports = {
  SCHEMA_VERSION,
  CANONICAL_PHASES,
  ACTIVE_PHASES,
  SOURCE_MUTATION_PHASES,
  LIFECYCLE_ACTIONS,
  IMMEDIATE_ACTIONS,
  timestamp,
  stableId,
  assert,
  clone,
  canonicalUrlKey,
  extractDirectUrls,
  normalizeSourceRef,
  createTaskRecord,
  createRunState,
  validateTaskRecord,
  validateRunState,
  validateActionBatch,
  allowedDialogueActions,
  validateWorkerResult,
  isActivePhase,
  allowsConversation
  ,normalizeRunStateV3, validateRunStateV3, validateTaskRecordV3
};
