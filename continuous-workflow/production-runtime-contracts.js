const crypto = require("crypto");
const path = require("path");

const PROMPT_MODES = Object.freeze(["BOOTSTRAP", "ACTIVATE", "CONTINUE", "REOPEN"]);
const STAGES = Object.freeze(["PLAN", "RECOVERY", "EXECUTION", "PERFORMANCE"]);
const RECIPIENT_ROLES = Object.freeze(["ADVISOR", "THINKER", "WORKER", "CHECKER", "RECOVERY", "SUPERVISOR", "DIAGNOSTIC"]);
const AUTONOMY_MODES = Object.freeze(["USER_LEADS", "COLLABORATIVE", "AI_LEADS", "AUTONOMOUS"]);
const MODEL_STATUSES = Object.freeze({
  ADVISOR: ["PROGRESS", "WAIT_USER", "BLOCKED"],
  THINKER: ["PROGRESS", "READY", "WAIT_USER", "BLOCKED"],
  WORKER: ["DONE", "REVISE_NEEDED", "REMAP", "BLOCKED"],
  CHECKER: ["PASS", "FAIL", "BLOCKED"],
  RECOVERY: ["COMPLETE", "PARTIAL", "ABSENT", "UNCERTAIN"],
  SUPERVISOR: ["PROGRESS", "READY", "BLOCKED"],
  DIAGNOSTIC: ["PASS", "FAIL", "BLOCKED"]
});
const FORBIDDEN_MODEL_KEYS = new Set([
  "taskId", "runId", "projectId", "assignmentId", "attemptId", "stepId", "generation",
  "transferRevision", "requirementsRevision", "sourceSetRevision", "planRevision", "settingsRevision",
  "scopeRef", "scope", "paths", "changedTargets", "changed_targets", "evidenceRefs", "receiptRefs",
  "claims", "routing", "route", "resultVersion", "bootSessionId", "mutationReceipt", "evidenceReceipt"
]);

function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }
function assert(condition, message, code = "PROTOCOL_ERROR") {
  if (condition) return;
  const error = new Error(message);
  error.code = code;
  throw error;
}
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
function hash(value) { return `sha256:${crypto.createHash("sha256").update(typeof value === "string" ? value : stable(value)).digest("hex")}`; }
function now() { return new Date().toISOString(); }
function nonEmpty(value, name) { assert(typeof value === "string" && value.trim(), `${name} must be a non-empty string.`); return value.trim(); }
function uniqueStrings(value, name) {
  assert(Array.isArray(value), `${name} must be an array.`);
  const result = value.map(item => nonEmpty(item, `${name} item`));
  assert(new Set(result).size === result.length, `${name} must not contain duplicates.`);
  return result;
}
function unknownKeys(value, allowed, label) {
  assert(value && typeof value === "object" && !Array.isArray(value), `${label} must be an object.`);
  const unknown = Object.keys(value).filter(key => !allowed.has(key));
  assert(!unknown.length, `${label} contains unknown field(s): ${unknown.join(", ")}.`);
}

function triggerKey(trigger) {
  if (typeof trigger === "string") return trigger.trim();
  assert(trigger && typeof trigger === "object" && !Array.isArray(trigger), "Prompt trigger must be a string or object.");
  return stable({stage: trigger.stage || null, eventType: trigger.eventType || null, workType: trigger.workType || null, purposeCode: trigger.purposeCode || null});
}

function normalizePromptRegistryEntry(input) {
  const entry = clone(input);
  unknownKeys(entry, new Set(["schema", "contractId", "version", "recipientRole", "trigger", "staticCoreHash", "staticCore", "outputSchemaId", "dynamicInputs", "modeGuard", "maxDynamicBudget", "redactionPolicy", "compatibility", "supersedes"]), "PromptRegistryEntry.v1");
  assert(entry.schema === "PromptRegistryEntry.v1", "Prompt registry entry must use schema PromptRegistryEntry.v1.");
  const normalized = {
    schema: "PromptRegistryEntry.v1",
    contractId: nonEmpty(entry.contractId, "contractId"),
    version: Number(entry.version),
    recipientRole: nonEmpty(entry.recipientRole, "recipientRole").toUpperCase(),
    trigger: clone(entry.trigger),
    staticCoreHash: nonEmpty(entry.staticCoreHash || hash(entry.staticCore || ""), "staticCoreHash"),
    outputSchemaId: nonEmpty(entry.outputSchemaId, "outputSchemaId"),
    dynamicInputs: uniqueStrings(entry.dynamicInputs || [], "dynamicInputs"),
    modeGuard: entry.modeGuard == null ? "NEVER" : clone(entry.modeGuard),
    maxDynamicBudget: Number(entry.maxDynamicBudget),
    redactionPolicy: clone(entry.redactionPolicy || {}),
    compatibility: clone(entry.compatibility || {}),
    supersedes: uniqueStrings(entry.supersedes || [], "supersedes")
  };
  assert(Number.isInteger(normalized.version) && normalized.version > 0, "Prompt registry version must be a positive integer.");
  if (entry.staticCore != null) {
    const staticCore = nonEmpty(entry.staticCore, "staticCore");
    assert(!entry.staticCoreHash || entry.staticCoreHash === hash(staticCore), "staticCoreHash does not match staticCore.", "PROMPT_HASH_MISMATCH");
  }
  assert(RECIPIENT_ROLES.includes(normalized.recipientRole), `Unknown prompt recipient role: ${normalized.recipientRole}.`);
  assert(normalized.trigger != null && triggerKey(normalized.trigger), "Prompt trigger is required.");
  assert(Number.isInteger(normalized.maxDynamicBudget) && normalized.maxDynamicBudget >= 0, "maxDynamicBudget must be a non-negative integer.");
  unknownKeys(normalized.redactionPolicy, new Set(["allowReferenceKeys", "stripBodies", "stripSecrets"]), "redactionPolicy");
  normalized.redactionPolicy = {
    allowReferenceKeys: uniqueStrings(normalized.redactionPolicy.allowReferenceKeys || ["roots", "subtreeRefs", "sourceRefs", "evidenceRefs", "findingRefs"], "allowReferenceKeys"),
    stripBodies: normalized.redactionPolicy.stripBodies !== false,
    stripSecrets: normalized.redactionPolicy.stripSecrets !== false
  };
  unknownKeys(normalized.compatibility, new Set(["stages", "eventTypes", "workTypes", "modes", "roleVersions"]), "compatibility");
  normalized.compatibility = {
    stages: uniqueStrings(normalized.compatibility.stages || [], "compatibility.stages"),
    eventTypes: uniqueStrings(normalized.compatibility.eventTypes || [], "compatibility.eventTypes"),
    workTypes: uniqueStrings(normalized.compatibility.workTypes || [], "compatibility.workTypes"),
    modes: uniqueStrings(normalized.compatibility.modes || PROMPT_MODES, "compatibility.modes"),
    roleVersions: clone(normalized.compatibility.roleVersions || {})
  };
  assert(normalized.compatibility.modes.every(mode => PROMPT_MODES.includes(mode)), "Prompt compatibility contains an unknown mode.");
  if (typeof normalized.modeGuard === "string") {
    assert(["NEVER", "IF_USER_CONTEXT"].includes(normalized.modeGuard), "modeGuard must be NEVER or IF_USER_CONTEXT.");
  } else if (normalized.modeGuard != null) {
    unknownKeys(normalized.modeGuard, new Set(["id", "revision", "text"]), "modeGuard");
    normalized.modeGuard = {id: nonEmpty(normalized.modeGuard.id || "MODE_GUARD", "modeGuard.id"), revision: Number(normalized.modeGuard.revision || 0), text: nonEmpty(normalized.modeGuard.text, "modeGuard.text")};
    assert(Number.isInteger(normalized.modeGuard.revision) && normalized.modeGuard.revision >= 0, "modeGuard.revision must be non-negative.");
  }
  return normalized;
}

function validatePromptRegistryEntry(entry) { return normalizePromptRegistryEntry(entry); }

class ProductionPromptRegistry {
  constructor(entries = []) {
    this.entries = new Map();
    this.contractKeys = new Map();
    for (const entry of entries) this.register(entry);
  }
  register(input) {
    const entry = normalizePromptRegistryEntry(input);
    const key = `${entry.recipientRole}:${triggerKey(entry.trigger)}`;
    const existingKey = this.contractKeys.get(entry.contractId);
    if (existingKey) throw Object.assign(new Error(`Prompt registry collision for contract ${entry.contractId}; contract IDs must be unique.`), {code: "PROMPT_COLLISION"});
    const current = this.entries.get(key);
    if (current) {
      const supersedesCurrent = entry.supersedes.includes(current.contractId) || entry.supersedes.includes(`${current.contractId}@${current.version}`);
      if (!supersedesCurrent || entry.version <= current.version) throw Object.assign(new Error(`Prompt registry collision for ${key}; replacement must increase version and supersede ${current.contractId}@${current.version}.`), {code: "PROMPT_COLLISION"});
    }
    this.entries.set(key, entry);
    this.contractKeys.set(entry.contractId, key);
    return clone(entry);
  }
  resolve({recipientRole, trigger, mode = "ACTIVATE"}) {
    const key = `${String(recipientRole || "").toUpperCase()}:${triggerKey(trigger)}`;
    const entry = this.entries.get(key);
    assert(entry, `No prompt registry entry for ${key}.`, "PROMPT_NOT_FOUND");
    assert(entry.compatibility.modes.includes(mode), `Prompt ${entry.contractId} is incompatible with mode ${mode}.`, "PROMPT_INCOMPATIBLE");
    const requested = typeof trigger === "object" && trigger ? trigger : {};
    for (const field of ["stage", "eventType", "workType"]) {
      const allowed = entry.compatibility[`${field}s`] || [];
      if (allowed.length) assert(allowed.includes(requested[field]), `Prompt ${entry.contractId} is incompatible with ${field} ${requested[field]}.`, "PROMPT_INCOMPATIBLE");
    }
    return clone(entry);
  }
  build(options) { return buildModelActivation(options); }
}

function redactReferences(references = {}, policy = {}) {
  const allowed = new Set(policy.allowReferenceKeys || ["roots", "subtreeRefs", "sourceRefs", "evidenceRefs", "findingRefs"]);
  const result = {};
  for (const key of allowed) if (Array.isArray(references[key])) {
    const values = [...new Set(references[key].map(item => {
      assert(typeof item === "string" && item.trim() && item.length <= 400, `Reference ${key} must contain bounded non-empty strings.`);
      return redactDynamicValue(item.trim(), policy, [key]);
    }))];
    if (values.length) result[key] = values;
  }
  return result;
}
function redactDynamicValue(value, policy, trail = []) {
  if (Array.isArray(value)) return value.map((item, index) => redactDynamicValue(item, policy, [...trail, String(index)]));
  if (value && typeof value === "object") {
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      assert(!FORBIDDEN_MODEL_KEYS.has(key), `Dynamic input ${[...trail, key].join(".")} is runtime-owned.`);
      if (policy.stripSecrets !== false && /(?:api[_-]?key|access[_-]?token|password|secret|credential)/iu.test(key)) { result[key] = "[REDACTED]"; continue; }
      if (policy.stripBodies !== false && /(?:body|content|transcript|sourceText|documentText)/iu.test(key)) { result[key] = "[OMITTED_BODY]"; continue; }
      result[key] = redactDynamicValue(item, policy, [...trail, key]);
    }
    return result;
  }
  if (typeof value === "string" && policy.stripSecrets !== false) return value.replace(/((?:api[_-]?key|access[_-]?token|password|secret|credential)\s*[=:]\s*)\S+/giu, "$1[REDACTED]");
  return value;
}
function boundedDynamic(dynamic = {}, allowedKeys = [], budget = 0, policy = {}) {
  unknownKeys(dynamic, new Set(allowedKeys), "dynamic inputs");
  const output = {};
  let used = 0;
  for (const key of allowedKeys) {
    if (dynamic[key] == null) continue;
    assert(!FORBIDDEN_MODEL_KEYS.has(key), `Dynamic input ${key} is runtime-owned.`);
    const sanitized = redactDynamicValue(dynamic[key], policy, [key]);
    const serialized = typeof sanitized === "string" ? sanitized : JSON.stringify(sanitized);
    used += serialized.length;
    assert(used <= budget, `Dynamic prompt budget exceeded (${used}/${budget}).`, "PROMPT_BUDGET");
    output[key] = typeof sanitized === "string" ? sanitized : clone(sanitized);
  }
  return {values: output, charsUsed: used, maxChars: budget};
}

function buildModelActivation({entry: inputEntry, assignment, mode = "ACTIVATE", dynamic = {}, resume = null, modeGuard = null} = {}) {
  const entry = normalizePromptRegistryEntry(inputEntry);
  assert(PROMPT_MODES.includes(mode), `Unknown prompt build mode: ${mode}.`);
  const packageValue = validateAssignmentPackage(assignment);
  const policy = entry.redactionPolicy;
  const refs = redactReferences(packageValue.references || {}, policy);
  const bounded = boundedDynamic(dynamic, entry.dynamicInputs, entry.maxDynamicBudget, policy);
  let activeModeGuard = null;
  if (entry.modeGuard === "IF_USER_CONTEXT") {
    assert(packageValue.interaction && ["ADVISOR", "THINKER"].includes(packageValue.recipientRole), "MODE_GUARD requires an Advisor/Thinker user context.");
    assert(modeGuard && typeof modeGuard === "object", "MODE_GUARD runtime value is required for this prompt.");
    unknownKeys(modeGuard, new Set(["id", "autonomyMode", "revision", "text"]), "runtime MODE_GUARD");
    activeModeGuard = {
      id: nonEmpty(modeGuard.id, "MODE_GUARD id"),
      autonomyMode: nonEmpty(modeGuard.autonomyMode, "MODE_GUARD autonomyMode"),
      revision: Number(modeGuard.revision),
      text: nonEmpty(modeGuard.text, "MODE_GUARD text")
    };
    assert(activeModeGuard.id === "MODE_GUARD", "Runtime mode guard ID is invalid.");
    assert(AUTONOMY_MODES.includes(activeModeGuard.autonomyMode), "Runtime autonomy mode is invalid.");
    assert(Number.isInteger(activeModeGuard.revision) && activeModeGuard.revision >= 0, "Runtime mode guard revision is invalid.");
    assert(activeModeGuard.autonomyMode === packageValue.interaction.autonomyMode && activeModeGuard.revision === packageValue.interaction.modeRevision, "Runtime MODE_GUARD does not match assignment interaction.", "REVISION_CONFLICT");
  } else if (entry.modeGuard && typeof entry.modeGuard === "object") activeModeGuard = clone(entry.modeGuard);
  const resumeKeys = ["reason", "checkpointRefs", "evidenceRefs", "findingRefs", "questionRefs", "documentRefs"];
  const resumeBudget = ["CONTINUE", "REOPEN"].includes(mode)
    ? boundedDynamic(resume || {}, resumeKeys, Math.max(0, entry.maxDynamicBudget - bounded.charsUsed), policy)
    : {values: {}, charsUsed: 0, maxChars: Math.max(0, entry.maxDynamicBudget - bounded.charsUsed)};
  if (resumeBudget.values.reason != null) assert(typeof resumeBudget.values.reason === "string", "Resume reason must be a string.");
  for (const key of resumeKeys.filter(key => key !== "reason")) {
    if (resumeBudget.values[key] == null) continue;
    const values = uniqueStrings(resumeBudget.values[key], `Resume ${key}`);
    assert(values.every(item => item.length <= 400), `Resume ${key} contains an oversized reference.`);
    resumeBudget.values[key] = values;
  }
  const view = {
    schema: "ModelActivationView.v1",
    objective: nonEmpty(packageValue.instruction || packageValue.objective, "objective"),
    expectedOutcome: nonEmpty(packageValue.expectedOutcome, "expectedOutcome"),
    scopeHandle: nonEmpty(packageValue.scopeRef, "scopeRef"),
    references: refs,
    writeConstraints: clone(packageValue.rights?.writeClaims || []),
    outputSchemaId: entry.outputSchemaId,
    promptMode: mode,
    modeGuard: activeModeGuard,
    dynamic: bounded.values,
    budget: {charsUsed: bounded.charsUsed + resumeBudget.charsUsed, maxChars: bounded.maxChars}
  };
  if (mode === "CONTINUE") view.continuation = {reason: String(resumeBudget.values.reason || "continue"), checkpointRefs: clone(resumeBudget.values.checkpointRefs || []), ...(resumeBudget.values.evidenceRefs ? {evidenceRefs: clone(resumeBudget.values.evidenceRefs)} : {}), ...(resumeBudget.values.findingRefs ? {findingRefs: clone(resumeBudget.values.findingRefs)} : {}), ...(resumeBudget.values.questionRefs ? {questionRefs: clone(resumeBudget.values.questionRefs)} : {})};
  if (mode === "REOPEN") view.resumeCapsule = clone(resumeBudget.values);
  view.activationHash = hash(view);
  return view;
}

function modelOutputSchema() {
  return {
    type: "object",
    additionalProperties: false,
    required: ["schema", "status", "summary", "question", "blocker", "decisionFork", "nextWorkProposal", "selfCheckSummary", "observations"],
    properties: {
      schema: {type: "string", enum: ["ModelOutput.v1"]},
      status: {type: "string", enum: [...new Set(Object.values(MODEL_STATUSES).flat())]},
      summary: {type: "string", minLength: 1, maxLength: 4000},
      question: {type: ["string", "null"], maxLength: 2000},
      blocker: {type: ["string", "null"], maxLength: 2000},
      decisionFork: {anyOf:[{type:"object",additionalProperties:false,required:["schema","forkId","forkRevision","questionId","questionRevision","question","whyChoice","whyImportant","changesByChoice","options","recommendation","status"],properties:{schema:{type:"string",enum:["DecisionFork.v1"]},forkId:{type:"string"},forkRevision:{type:"integer",minimum:0},questionId:{type:"string"},questionRevision:{type:"integer",minimum:0},question:{type:"string"},whyChoice:{type:"string"},whyImportant:{type:"string"},changesByChoice:{type:"string"},options:{type:"array",minItems:2,maxItems:4,items:{type:"object",additionalProperties:false,required:["id","label","howWorks","pros","cons","importantConsequences"],properties:{id:{type:"string"},label:{type:"string"},howWorks:{type:"string"},pros:{type:"array",items:{type:"string"}},cons:{type:"array",items:{type:"string"}},importantConsequences:{type:"array",items:{type:"string"}}}}},recommendation:{type:"string"},status:{type:"string",enum:["OPEN"]}}},{type:"null"}]},
      nextWorkProposal: {anyOf:[{type:"object",additionalProperties:false,required:["workType","scopeRef"],properties:{workType:{type:"string",enum:["DECOMPOSE","ELABORATE","RECONCILE"]},scopeRef:{type:"string"}}},{type:"null"}]},
      selfCheckSummary: {type: ["string", "null"], maxLength: 2000},
      observations: {type: "array", maxItems: 20, items: {type: "string", maxLength: 1000}}
    }
  };
}

function validateModelOutput(output, recipientRole) {
  assert(output && typeof output === "object" && !Array.isArray(output), "ModelOutput.v1 must be an object.");
  assert(output.schema === "ModelOutput.v1", "Model output must use schema ModelOutput.v1.");
  const unknown = Object.keys(output).filter(key => !["schema", "status", "summary", "question", "blocker", "decisionFork", "nextWorkProposal", "selfCheckSummary", "observations"].includes(key));
  assert(!unknown.length, `ModelOutput.v1 contains unknown field(s): ${unknown.join(", ")}.`);
  assert(!Object.keys(output).some(key => FORBIDDEN_MODEL_KEYS.has(key)), "ModelOutput.v1 contains runtime-owned fields.");
  const role = String(recipientRole || "").toUpperCase();
  assert(MODEL_STATUSES[role], `Unknown model recipient role: ${role}.`);
  assert(MODEL_STATUSES[role].includes(output.status), `Status ${output.status} is incompatible with ${role}.`);
  assert(typeof output.summary === "string" && output.summary.trim() && output.summary.length <= 4000, "ModelOutput summary is invalid.");
  if (output.question != null) assert(typeof output.question === "string" && output.question.length <= 2000, "ModelOutput question is invalid.");
  if (output.blocker != null) assert(typeof output.blocker === "string" && output.blocker.length <= 2000, "ModelOutput blocker is invalid.");
  if (output.selfCheckSummary != null) assert(typeof output.selfCheckSummary === "string" && output.selfCheckSummary.length <= 2000, "ModelOutput selfCheckSummary is invalid.");
  if (output.observations != null) { assert(Array.isArray(output.observations) && output.observations.length <= 20, "ModelOutput observations are invalid."); for (const item of output.observations) assert(typeof item === "string" && item.length <= 1000, "ModelOutput observation is invalid."); }
  if (output.nextWorkProposal != null) {
    unknownKeys(output.nextWorkProposal, new Set(["workType", "scopeRef"]), "ModelOutput nextWorkProposal");
    assert(["DECOMPOSE", "ELABORATE", "RECONCILE"].includes(output.nextWorkProposal.workType), "ModelOutput nextWorkProposal workType is invalid.");
    assert(nonEmpty(output.nextWorkProposal.scopeRef, "ModelOutput nextWorkProposal scopeRef").length <= 400, "ModelOutput nextWorkProposal scopeRef is too long.");
  }
  if (output.decisionFork != null) validateDecisionFork(output.decisionFork);
  if (output.status === "WAIT_USER") {
    assert(["ADVISOR", "THINKER"].includes(role), "WAIT_USER is only valid for Advisor/Thinker.");
    assert(typeof output.question === "string" && output.question.trim(), "WAIT_USER requires a question.");
    assert(output.decisionFork, "WAIT_USER requires a complete DecisionFork.");
  }
  if (output.decisionFork != null) assert(["ADVISOR", "THINKER"].includes(role), "DecisionFork is only valid for Advisor/Thinker.");
  return clone(output);
}

function normalizeLegacyModelOutput(output, recipientRole) {
  const source = output && typeof output === "object" ? output : {};
  if (source.schema === "ModelOutput.v1") return validateModelOutput(source, recipientRole);
  const role = String(recipientRole || "WORKER").toUpperCase();
  const phaseOutcome = String(source.phaseOutcome || "").toLowerCase();
  const raw = String(source.status || source.phaseOutcome || "blocked").toLowerCase();
  const completedStatus = {ADVISOR: "PROGRESS", THINKER: "READY", WORKER: "DONE", CHECKER: "PASS", RECOVERY: "COMPLETE", SUPERVISOR: "READY", DIAGNOSTIC: "PASS"}[role] || "DONE";
  const failedStatus = {ADVISOR: "BLOCKED", THINKER: "BLOCKED", WORKER: "REVISE_NEEDED", CHECKER: "FAIL", RECOVERY: "UNCERTAIN", SUPERVISOR: "BLOCKED", DIAGNOSTIC: "FAIL"}[role] || "BLOCKED";
  const map = {complete: completedStatus, completed: completedStatus, fix: failedStatus, "fixed-needs-recheck": failedStatus, blocked: "BLOCKED", remap: "REMAP", clean: "PASS", ready: "READY", progress: "PROGRESS", uncertain: "UNCERTAIN", partial: "PARTIAL", absent: "ABSENT"};
  const phaseStatus = phaseOutcome === "coordination-expansion-required" ? (role === "CHECKER" ? "FAIL" : "REMAP")
    : phaseOutcome === "fixed-needs-recheck" || phaseOutcome === "implementation-needs-fix" ? failedStatus
      : phaseOutcome === "recovered" || phaseOutcome === "already-complete" ? (role === "RECOVERY" ? "COMPLETE" : completedStatus)
        : phaseOutcome === "partial" ? "PARTIAL" : phaseOutcome === "absent" ? "ABSENT" : null;
  const status = phaseStatus || map[raw] || String(source.status || "BLOCKED").toUpperCase();
  return validateModelOutput({schema: "ModelOutput.v1", status, summary: String(source.summary || source.note || "Model turn completed."), ...(source.question ? {question: String(source.question)} : {}), ...(source.blocker?.message ? {blocker: String(source.blocker.message)} : {}), ...(source.observations ? {observations: source.observations} : {})}, role);
}

function legacyResultFromModelOutput(output, recipientRole, contractId = null) {
  const valid = validateModelOutput(output, recipientRole);
  let status = ({
    DONE: "complete", REVISE_NEEDED: "fix", REMAP: "remap", BLOCKED: "blocked",
    PASS: "complete", FAIL: "fix", READY: "complete", WAIT_USER: "blocked",
    COMPLETE: "recovered", PARTIAL: "partial", ABSENT: "absent", UNCERTAIN: "uncertain"
  })[valid.status];
  if (contractId === "PC-04" && valid.status === "DONE") status = "mapped";
  assert(status, `Model status ${valid.status} needs continuation before a terminal workflow result.`, "WORK_INCOMPLETE");
  return {status, note: valid.summary, ...(valid.observations ? {evidence: valid.observations.map(value => ({kind: "observation", ref: value, status: "reported"}))} : {})};
}

function roleForContract(contractId) {
  if (contractId === "PC-01") return "ADVISOR";
  if (["PC-02", "PC-03A", "PC-03B", "PC-19"].includes(contractId)) return "THINKER";
  if (["PC-07", "PC-08", "PC-09", "PC-10", "PC-11", "PC-12", "PC-13", "PC-18", "PC-20", "PC-21", "PC-22", "PC-23", "PC-24"].includes(contractId)) return "CHECKER";
  if (contractId === "PC-14") return "RECOVERY";
  return "WORKER";
}

function createAssignmentPackage({assignmentId, taskId, runId, transferRevision = 0, senderRole = "DISPATCHER", recipientRole, purposeCode, stage, scopeRef, stepId = null, instruction, expectedOutcome, baselineRevision = "0", candidateRevision = null, references = {}, rights = {}, sideEffectPolicy = {}, continuation = {}, contractBundle = {}, promptBuild = {}, outputSchemaId = "ModelOutput.v1", interaction = null} = {}) {
  const packageValue = {
    schemaVersion: "AssignmentPackage.v3", assignmentId: nonEmpty(assignmentId, "assignmentId"), taskId: nonEmpty(taskId, "taskId"), runId: nonEmpty(runId, "runId"), transferRevision: Number(transferRevision), senderRole, recipientRole: nonEmpty(recipientRole, "recipientRole"), purposeCode: nonEmpty(purposeCode, "purposeCode"), stage: nonEmpty(stage, "stage"), scopeRef: nonEmpty(scopeRef, "scopeRef"), instruction: nonEmpty(instruction, "instruction"), expectedOutcome: nonEmpty(expectedOutcome, "expectedOutcome"), inputBindings: {baselineRevision: nonEmpty(String(baselineRevision), "baselineRevision"), ideaRevision: null, techRevision: null, planRevision: null, candidateRevision, resultVersion: null},
    references: {roots: [], subtreeRefs: [], sourceRefs: [], evidenceRefs: [], findingRefs: [], ...clone(references)},
    rights: {readRoots: [], writeClaims: [], externalGrant: null, toolProfile: "read-only", mutability: "READ_ONLY", ...clone(rights)},
    sideEffectPolicy: {class: "READ_ONLY", irreversible: false, ...clone(sideEffectPolicy)},
    continuation: {contextKey: `assignment:${assignmentId}`, attemptPolicy: "SAME_CONTEXT", replacementOf: null, resumeFrom: null, ...clone(continuation)},
    contractBundle: {role: {id: recipientRole}, stage: {id: stage}, work: null, event: {id: purposeCode}, ...clone(contractBundle)},
    promptBuild: {mode: "ACTIVATE", contextProfileHash: hash({recipientRole, stage}), staticBundleHash: hash(contractBundle), dynamicBlockHash: hash({}), appliedContractIds: [purposeCode], ...clone(promptBuild)},
    outputSchemaId, eventType: purposeCode,
    createdAt: now()
  };
  if (stepId) packageValue.stepId = nonEmpty(stepId, "stepId");
  if (interaction) packageValue.interaction = clone(interaction);
  assert(Number.isInteger(packageValue.transferRevision) && packageValue.transferRevision >= 0, "transferRevision is invalid.");
  assert(STAGES.includes(packageValue.stage), `Unknown assignment stage: ${packageValue.stage}.`);
  assert(packageValue.senderRole === "DISPATCHER" || RECIPIENT_ROLES.includes(packageValue.senderRole), `Unknown assignment sender role: ${packageValue.senderRole}.`);
  assert(RECIPIENT_ROLES.includes(packageValue.recipientRole), `Unknown assignment recipient role: ${packageValue.recipientRole}.`);
  assert(packageValue.references && packageValue.rights && packageValue.sideEffectPolicy && packageValue.continuation && packageValue.contractBundle && packageValue.promptBuild, "Assignment package sections are required.");
  return validateAssignmentPackage(packageValue);
}

function validateAssignmentPackage(value) {
  const required = ["schemaVersion", "assignmentId", "taskId", "runId", "transferRevision", "senderRole", "recipientRole", "purposeCode", "stage", "scopeRef", "instruction", "expectedOutcome", "inputBindings", "references", "rights", "sideEffectPolicy", "continuation", "contractBundle", "promptBuild", "outputSchemaId", "createdAt"];
  assert(value && typeof value === "object" && !Array.isArray(value), "AssignmentPackage.v3 must be an object.");
  for (const key of required) assert(Object.prototype.hasOwnProperty.call(value, key), `AssignmentPackage.v3 is missing ${key}.`);
  assert(value.schemaVersion === "AssignmentPackage.v3", "AssignmentPackage schema is invalid.");
  unknownKeys(value, new Set(["schemaVersion", "assignmentId", "taskId", "runId", "transferRevision", "senderRole", "recipientRole", "purposeCode", "stage", "workType", "eventType", "scopeRef", "stepId", "instruction", "expectedOutcome", "inputBindings", "references", "rights", "sideEffectPolicy", "interaction", "continuation", "contractBundle", "promptBuild", "outputSchemaId", "createdAt"]), "AssignmentPackage.v3");
  assert(Number.isInteger(value.transferRevision) && value.transferRevision >= 0, "AssignmentPackage transferRevision is invalid.");
  for (const key of ["assignmentId", "taskId", "runId", "recipientRole", "purposeCode", "scopeRef", "instruction", "expectedOutcome", "outputSchemaId"]) nonEmpty(value[key], `AssignmentPackage ${key}`);
  assert(STAGES.includes(value.stage), `Unknown assignment stage: ${value.stage}.`);
  assert(value.senderRole === "DISPATCHER" || RECIPIENT_ROLES.includes(value.senderRole), `Unknown assignment sender role: ${value.senderRole}.`);
  assert(RECIPIENT_ROLES.includes(value.recipientRole), `Unknown assignment recipient role: ${value.recipientRole}.`);
  assert(value.inputBindings?.baselineRevision, "AssignmentPackage baselineRevision is required.");
  assert(value.workType || value.eventType, "AssignmentPackage needs workType or eventType.");
  assert(value.references && value.rights && value.sideEffectPolicy && value.continuation && value.contractBundle && value.promptBuild, "AssignmentPackage sections are required.");
  unknownKeys(value.references, new Set(["roots", "subtreeRefs", "sourceRefs", "evidenceRefs", "findingRefs"]), "AssignmentPackage references");
  for (const key of ["roots", "subtreeRefs", "sourceRefs", "evidenceRefs", "findingRefs"]) {
    const refs = uniqueStrings(value.references[key], `AssignmentPackage references.${key}`);
    assert(refs.every(item => item.length <= 400), `AssignmentPackage references.${key} contains an oversized reference.`);
  }
  unknownKeys(value.rights, new Set(["readRoots", "writeClaims", "externalGrant", "toolProfile", "mutability"]), "AssignmentPackage rights");
  uniqueStrings(value.rights.readRoots, "AssignmentPackage rights.readRoots");
  assert(Array.isArray(value.rights.writeClaims), "AssignmentPackage writeClaims must be an array.");
  for (const claim of value.rights.writeClaims) {
    unknownKeys(claim, new Set(["kind", "mode", "value", "semanticParents", "confidence", "reason"]), "AssignmentPackage write claim");
    assert(["file", "directory", "component", "data", "config", "build", "external", "unknown"].includes(claim.kind), "AssignmentPackage write claim kind is invalid.");
    assert(["write", "exclusive"].includes(claim.mode), "AssignmentPackage write claim mode is invalid.");
    nonEmpty(claim.value, "AssignmentPackage write claim value");
    if (claim.semanticParents != null) uniqueStrings(claim.semanticParents, "AssignmentPackage write claim semanticParents");
    if (claim.confidence != null) assert(["high", "medium", "low"].includes(claim.confidence), "AssignmentPackage write claim confidence is invalid.");
    if (claim.reason != null) nonEmpty(claim.reason, "AssignmentPackage write claim reason");
  }
  assert(value.outputSchemaId === "ModelOutput.v1", "AssignmentPackage outputSchemaId must be ModelOutput.v1.");
  assert(PROMPT_MODES.includes(value.promptBuild.mode), "AssignmentPackage prompt mode is invalid.");
  assert(Array.isArray(value.promptBuild.appliedContractIds) && value.promptBuild.appliedContractIds.includes(value.purposeCode), "AssignmentPackage prompt contracts do not include purposeCode.");
  if (value.interaction != null) {
    assert(["ADVISOR", "THINKER"].includes(value.recipientRole), "Assignment interaction is only valid for Advisor/Thinker.");
    unknownKeys(value.interaction, new Set(["autonomyMode", "modeRevision"]), "Assignment interaction");
    assert(AUTONOMY_MODES.includes(value.interaction.autonomyMode) && Number.isInteger(value.interaction.modeRevision) && value.interaction.modeRevision >= 0, "Assignment interaction is invalid.");
  }
  return clone(value);
}

function createTurnReceipts({attemptId, scopeRef, activities = [], codeStats = {}} = {}) {
  const receipts = [];
  for (let index = 0; index < activities.length; index += 1) {
    const activity = activities[index] || {};
    if (!['completed', 'success', 'done'].includes(String(activity.status || activity.outcome || '').toLowerCase())) continue;
    const kind = String(activity.activityType || activity.kind || '').toLowerCase().includes('file-change') ? 'mutation' : 'evidence';
    receipts.push({schema: "RuntimeReceipt.v1", receiptId: `receipt:${attemptId}:${index + 1}`, attemptId, issuer: "RUNTIME", kind, scopeRef, status: "COMMITTED", activityType: String(activity.activityType || activity.kind || "activity"), paths: Array.isArray(activity.paths) ? activity.paths.map(String) : [], codeStats: clone(codeStats)});
  }
  if (!receipts.some(receipt => receipt.kind === "mutation") && Number(codeStats?.files || 0) > 0) receipts.push({schema: "RuntimeReceipt.v1", receiptId: `receipt:${attemptId}:code-stats`, attemptId, issuer: "RUNTIME", kind: "mutation", scopeRef, status: "COMMITTED", activityType: "code-stats", paths: [], codeStats: clone(codeStats)});
  return receipts;
}

function normalizeReceiptPath(value) {
  const text = String(value || "").trim();
  if (!text) return null;
  const normalized = path.posix.normalize(text.replace(/\\/g, "/")).replace(/^\.\//u, "");
  if (!normalized || normalized === ".") return null;
  if (!path.posix.isAbsolute(normalized) && (normalized === ".." || normalized.startsWith("../"))) return null;
  return normalized.replace(/\/$/u, "");
}
function isAbsoluteReceiptPath(value) {
  return path.posix.isAbsolute(value) || /^[A-Za-z]:\//u.test(value);
}
function relativeReceiptPath(root, target) {
  const insensitive = process.platform === "win32" || /^[A-Za-z]:\//u.test(root) || /^[A-Za-z]:\//u.test(target);
  const normalizedRoot = insensitive ? root.toLowerCase() : root;
  const normalizedTarget = insensitive ? target.toLowerCase() : target;
  const relative = path.posix.relative(normalizedRoot, normalizedTarget);
  if (relative === "") return "";
  if (relative === ".." || relative.startsWith("../") || path.posix.isAbsolute(relative)) return null;
  return relative;
}
function receiptPathCandidates(assignment, receiptPath) {
  const normalized = normalizeReceiptPath(receiptPath);
  if (!normalized) return [];
  const candidates = new Set([normalized]);
  for (const root of assignment.references?.roots || []) {
    const normalizedRoot = normalizeReceiptPath(root);
    if (!normalizedRoot || !isAbsoluteReceiptPath(normalized) || !isAbsoluteReceiptPath(normalizedRoot)) continue;
    const relative = relativeReceiptPath(normalizedRoot, normalized);
    if (relative) candidates.add(relative);
  }
  return [...candidates];
}
function projectClaimAllowsPath(assignment, receiptPath) {
  const normalized = normalizeReceiptPath(receiptPath);
  if (!normalized || /^[A-Za-z]:(?!\/)/u.test(normalized)) return false;
  if (!isAbsoluteReceiptPath(normalized)) return true;
  return (assignment.references?.roots || []).some(root => {
    const normalizedRoot = normalizeReceiptPath(root);
    return normalizedRoot && isAbsoluteReceiptPath(normalizedRoot) && relativeReceiptPath(normalizedRoot, normalized) !== null;
  });
}
function claimAllowsPath(assignment, claim, receiptPath) {
  if (!claim || !["write", "exclusive"].includes(String(claim.mode || "")) || !["file", "directory"].includes(String(claim.kind || ""))) return false;
  const claimPath = normalizeReceiptPath(claim.value);
  if (!claimPath || claimPath === "project") return false;
  const insensitive = value => process.platform === "win32" ? value.toLowerCase() : value;
  return receiptPathCandidates(assignment, receiptPath).some(candidate => {
    const actual = insensitive(candidate), allowed = insensitive(claimPath);
    return actual === allowed || (claim.kind === "directory" && actual.startsWith(`${allowed}/`));
  });
}
function joinReceiptsToAssignment(assignment, receipts = []) {
  assert(assignment && typeof assignment === "object", "Assignment is required for receipt join.");
  const claims = Array.isArray(assignment.rights?.writeClaims) ? assignment.rights.writeClaims : [];
  const projectWide = claims.some(claim => claim && claim.kind === "unknown" && ["write", "exclusive"].includes(claim.mode) && claim.value === "project");
  const joined = receipts.filter(receipt => {
    if (!receipt || receipt.schema !== "RuntimeReceipt.v1" || receipt.issuer !== "RUNTIME" || receipt.status !== "COMMITTED" || !["mutation", "evidence"].includes(receipt.kind) || receipt.attemptId == null || receipt.scopeRef !== assignment.scopeRef) return false;
    if (receipt.kind !== "mutation") return true;
    if (projectWide) return Array.isArray(receipt.paths) && receipt.paths.length > 0 && receipt.paths.every(receiptPath => projectClaimAllowsPath(assignment, receiptPath));
    return Array.isArray(receipt.paths) && receipt.paths.length > 0 && receipt.paths.every(receiptPath => claims.some(claim => claimAllowsPath(assignment, claim, receiptPath)));
  });
  const byId = new Map();
  for (const receipt of joined) {
    nonEmpty(receipt.receiptId, "Runtime receipt ID");
    const previous = byId.get(receipt.receiptId);
    assert(!previous || stable(previous) === stable(receipt), `Conflicting runtime receipt ID: ${receipt.receiptId}.`, "RECEIPT_CONFLICT");
    if (!previous) byId.set(receipt.receiptId, receipt);
  }
  return [...byId.values()];
}

function createAuthoritativeResultRecord({assignment, attempt, modelOutput, receipts = [], modelOutputRef, reducerEventRef, committedAt = now()} = {}) {
  assert(assignment && attempt, "Assignment and attempt are required.");
  const output = validateModelOutput(modelOutput, assignment.recipientRole);
  assert(attempt.assignmentId === assignment.assignmentId, "Attempt is not bound to assignment.");
  assert(attempt.taskId === assignment.taskId && attempt.runId === assignment.runId, "Attempt identity does not match assignment.");
  const validReceipts = joinReceiptsToAssignment(assignment, receipts).filter(receipt => receipt.attemptId === attempt.attemptId);
  const acceptedTerminal = ["DONE", "PASS", "COMPLETE", "READY"].includes(output.status);
  assert(!acceptedTerminal || validReceipts.length > 0, `Accepted ${output.status} requires a committed runtime receipt.`, "MISSING_RECEIPT");
  const record = {
    schema: "AuthoritativeResultRecord.v1",
    recordId: `result:${attempt.attemptId}`,
    taskId: assignment.taskId,
    runId: assignment.runId,
    assignmentId: assignment.assignmentId,
    attemptId: attempt.attemptId,
    scopeRef: assignment.scopeRef,
    ...(assignment.stepId ? {stepId: assignment.stepId} : {}),
    baselineRevision: assignment.inputBindings.baselineRevision,
    ...(assignment.inputBindings.candidateRevision ? {candidateRevision: assignment.inputBindings.candidateRevision} : {}),
    generation: attempt.generation,
    bootSessionId: attempt.bootSessionId,
    modelOutputRef: nonEmpty(modelOutputRef || `ledger://attempts/${attempt.attemptId}/model-output`, "modelOutputRef"),
    receiptRefs: validReceipts.map(receipt => receipt.receiptId),
    acceptedStatus: output.status,
    reducerEventRef: nonEmpty(reducerEventRef || `event://result/${attempt.attemptId}`, "reducerEventRef"),
    createdAt: attempt.createdAt || now(),
    committedAt
  };
  return {record, grants: {mutation: validReceipts.filter(item => item.kind === "mutation").map(item => item.receiptId), evidence: validReceipts.filter(item => item.kind === "evidence").map(item => item.receiptId)}};
}

function validateMemoryRecord(input) {
  const record = clone(input);
  unknownKeys(record, new Set(["schema", "memoryId", "ownerRole", "kind", "statement", "provenanceRefs", "sourceRevision", "supersedes", "state", "createdAt", "updatedAt"]), "MemoryRecord.v1");
  assert(record.schema === "MemoryRecord.v1", "Memory record schema is invalid.");
  nonEmpty(record.memoryId, "memoryId"); nonEmpty(record.ownerRole, "ownerRole"); nonEmpty(record.kind, "kind"); nonEmpty(record.statement, "statement");
  assert(["ADVISOR", "THINKER"].includes(record.ownerRole), "Memory ownerRole is invalid.");
  assert(["USER_CONTEXT", "AGREEMENT", "PENDING_DELTA", "TRANSFER_SUMMARY"].includes(record.kind), "Memory kind is invalid.");
  uniqueStrings(record.provenanceRefs || [], "provenanceRefs");
  record.supersedes = uniqueStrings(record.supersedes == null ? [] : Array.isArray(record.supersedes) ? record.supersedes : [record.supersedes], "supersedes");
  assert(Number.isInteger(Number(record.sourceRevision)) && Number(record.sourceRevision) >= 0, "sourceRevision is invalid.");
  assert(["ACTIVE", "SUPERSEDED", "CONFLICTED"].includes(record.state), "Memory state is invalid.");
  return record;
}
function mergeMemoryRecords(existing = [], incoming) {
  const next = existing.map(validateMemoryRecord);
  const record = validateMemoryRecord(incoming);
  assert(record.state === "ACTIVE", "Incoming memory record must be ACTIVE.");
  assert(!next.some(item => item.memoryId === record.memoryId), "Memory ID already exists.", "REVISION_CONFLICT");
  const sameKey = next.filter(item => item.ownerRole === record.ownerRole && item.kind === record.kind && ["ACTIVE", "CONFLICTED"].includes(item.state));
  const superseded = sameKey.filter(item => record.supersedes.includes(item.memoryId));
  assert(superseded.length === record.supersedes.length, "Memory replacement references a missing or inactive record.", "REVISION_CONFLICT");
  for (const item of superseded) assert(Number(record.sourceRevision) > Number(item.sourceRevision), "Memory replacement must advance sourceRevision.", "REVISION_CONFLICT");
  for (const item of superseded) item.state = "SUPERSEDED";
  const remaining = sameKey.filter(item => !superseded.includes(item));
  if (remaining.length) {
    const latestRevision = Math.max(...remaining.map(item => Number(item.sourceRevision)));
    assert(Number(record.sourceRevision) >= latestRevision, "Memory record sourceRevision is stale.", "REVISION_CONFLICT");
    const exactReplay = Number(record.sourceRevision) === latestRevision && remaining.every(item => item.state === "ACTIVE" && item.statement === record.statement);
    if (exactReplay && !record.supersedes.length) return next;
    const sameStatement = remaining.every(item => item.statement === record.statement);
    assert(!sameStatement, "A newer memory revision must explicitly supersede the active record.", "REVISION_CONFLICT");
    record.state = "CONFLICTED";
    for (const item of remaining) item.state = "CONFLICTED";
  }
  next.push(record);
  return next;
}

function validateDecisionFork(fork) {
  assert(fork && typeof fork === "object" && !Array.isArray(fork), "DecisionFork must be an object.");
  unknownKeys(fork, new Set(["schema", "forkId", "forkRevision", "questionId", "questionRevision", "question", "whyChoice", "whyImportant", "changesByChoice", "options", "recommendation", "status"]), "DecisionFork");
  assert(fork.schema === "DecisionFork.v1", "DecisionFork schema is invalid.");
  nonEmpty(fork.forkId, "DecisionFork forkId");
  assert(fork.status === "OPEN", "DecisionFork status must be OPEN.");
  assert(Number.isInteger(fork.forkRevision) && fork.forkRevision >= 0, "DecisionFork revision is invalid.");
  nonEmpty(fork.questionId, "DecisionFork questionId");
  assert(Number.isInteger(fork.questionRevision) && fork.questionRevision >= 0, "DecisionFork questionRevision is invalid.");
  nonEmpty(fork.question, "DecisionFork question"); nonEmpty(fork.whyChoice, "DecisionFork whyChoice"); nonEmpty(fork.whyImportant, "DecisionFork whyImportant"); nonEmpty(fork.changesByChoice, "DecisionFork changesByChoice");
  assert(Array.isArray(fork.options) && fork.options.length >= 2 && fork.options.length <= 4, "DecisionFork needs two to four options.");
  const ids = fork.options.map(option => {
    unknownKeys(option, new Set(["id", "label", "howWorks", "pros", "cons", "importantConsequences"]), "DecisionFork option");
    const id = nonEmpty(option.id, "DecisionFork option id"); nonEmpty(option.label, "DecisionFork option label"); nonEmpty(option.howWorks, "DecisionFork option howWorks");
    assert(uniqueStrings(option.pros || [], "DecisionFork option pros").length > 0, "DecisionFork option pros must not be empty.");
    assert(uniqueStrings(option.cons || [], "DecisionFork option cons").length > 0, "DecisionFork option cons must not be empty.");
    assert(uniqueStrings(option.importantConsequences || [], "DecisionFork option importantConsequences").length > 0, "DecisionFork option importantConsequences must not be empty.");
    return id;
  });
  assert(new Set(ids).size === ids.length, "DecisionFork option IDs must be unique.");
  assert(fork.recommendation && typeof fork.recommendation === "object", "DecisionFork recommendation is required.");
  unknownKeys(fork.recommendation, new Set(["variantId", "why"]), "DecisionFork recommendation");
  assert(ids.includes(fork.recommendation.variantId), "DecisionFork recommendation is not an option."); nonEmpty(fork.recommendation.why, "DecisionFork recommendation why");
  return clone(fork);
}
function resolveDecisionFork(fork, {expectedRevision, expectedQuestionRevision, optionId} = {}) {
  const valid = validateDecisionFork(fork);
  assert(Number(expectedRevision) === valid.forkRevision, "DecisionFork revision is stale.", "REVISION_CONFLICT");
  assert(Number(expectedQuestionRevision) === valid.questionRevision, "DecisionFork question revision is stale.", "REVISION_CONFLICT");
  assert(valid.options.some(option => option.id === optionId), "DecisionFork resolution is not an available option.");
  return {schema: "DecisionResolution.v1", forkId: valid.forkId, questionId: valid.questionId, resolvedAgainstRevision: valid.forkRevision, questionRevision: valid.questionRevision, optionId, resolvedAt: now()};
}

module.exports = {
  PROMPT_MODES, STAGES, RECIPIENT_ROLES, MODEL_STATUSES, modelOutputSchema, validatePromptRegistryEntry,
  ProductionPromptRegistry, buildModelActivation, validateModelOutput, normalizeLegacyModelOutput,
  legacyResultFromModelOutput,
  createAssignmentPackage, validateAssignmentPackage,
  roleForContract, createTurnReceipts, joinReceiptsToAssignment, createAuthoritativeResultRecord, validateMemoryRecord,
  mergeMemoryRecords, validateDecisionFork, resolveDecisionFork, hash, stable
};
