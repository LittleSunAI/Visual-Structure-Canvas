"use strict";

const LEGACY_IDEA_SOURCE_VERSION = "LegacyIdeaFinalizationSource.v1";
const LEGACY_IDEA_RECEIPT_VERSION = "LegacyIdeaFinalizationReadReceipt.v1";
const PROJECT_BOOTSTRAP_INITIALIZATION_VERSION = "ProjectBootstrapInitialization.v1";

const EXPERIMENTAL_RECORD_NAMES = Object.freeze([
  "AssignmentPackage",
  "Attempt",
  "DispatchIntent",
  "ReducerEvent",
  "AuthoritativeResultRecord",
  "TransactionRecord",
  "FinalPipelineAttempt"
]);

const DISCRIMINATOR_KEYS = Object.freeze(["schemaVersion", "schema_version", "recordType", "record_type", "type", "kind"]);
const HASH_PATTERN = /^sha256:[a-f0-9]{64}$/u;
const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u;

function importError(message, code = "PROJECT_IMPORT_INVALID_REQUEST", cause = null) {
  const error = new Error(message, cause ? {cause} : undefined);
  error.code = code;
  return error;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

function assertExactObject(value, required, optional, label) {
  if (!isPlainObject(value)) throw importError(`${label} must be an object.`);
  const allowed = new Set([...required, ...optional]);
  for (const field of required) if (!Object.hasOwn(value, field)) throw importError(`${label}.${field} is required.`);
  for (const field of Object.keys(value)) if (!allowed.has(field)) throw importError(`${label}.${field} is not allowed.`);
}

function discriminatorValues(value, found = [], seen = new WeakSet()) {
  if (Array.isArray(value)) {
    if (seen.has(value)) return found;
    seen.add(value);
    for (const item of value) discriminatorValues(item, found, seen);
    return found;
  }
  if (!isPlainObject(value)) return found;
  if (seen.has(value)) return found;
  seen.add(value);
  for (const key of DISCRIMINATOR_KEYS) if (typeof value[key] === "string") found.push(value[key]);
  for (const child of Object.values(value)) discriminatorValues(child, found, seen);
  return found;
}

function baseRecordName(value) {
  return String(value).split(/[.:/@]/u, 1)[0].replace(/\s+v?\d+$/iu, "");
}

function rejectNonSourceRecords(value) {
  const discriminators = discriminatorValues(value);
  for (const discriminator of discriminators) {
    const base = baseRecordName(discriminator);
    if (EXPERIMENTAL_RECORD_NAMES.includes(base)) {
      throw importError(`${base} is an experimental record and has no project migration adapter.`, "PROJECT_IMPORT_NON_CANONICAL_RECORD");
    }
    if (/^(?:SmartMemory|TaskRecord|RunState|WorkflowRecord|WorkflowState|ManagedTask|ManagedRun)/iu.test(base)) {
      throw importError("Smart Memory records are not predecessor project schema.", "PROJECT_IMPORT_SMART_MEMORY_FORBIDDEN");
    }
    if (/^(?:ProjectRecord|ProjectTaskRecord|ProjectRunState|RunEvent)$/u.test(base)) {
      throw importError("Existing project records cannot be imported as bootstrap source.", "PROJECT_IMPORT_PROJECT_RECORD_FORBIDDEN");
    }
  }
}

function referenceRevisions(reference) {
  const revisions = [];
  for (const match of String(reference).matchAll(/(?:^|\/)revisions\/([1-9][0-9]*)(?=\/|$)/gu)) revisions.push(Number(match[1]));
  const query = /[?#](.*)$/u.exec(String(reference))?.[1] || "";
  for (const match of query.matchAll(/(?:^|&)revision=([1-9][0-9]*)(?=&|$)/gu)) revisions.push(Number(match[1]));
  return revisions;
}

function assertRevisionBoundReference(reference, expectedRevision, label, workspaceId = null) {
  if (typeof reference !== "string" || !reference || reference.length > 1024 || reference.includes("\\") || reference.startsWith("/") || /^[A-Za-z]:/u.test(reference)) {
    throw importError(`${label} must be a logical relative reference.`);
  }
  if (reference.split(/[?#]/u, 1)[0].split("/").includes("..")) throw importError(`${label} cannot escape its logical root.`);
  if (workspaceId !== null && !reference.startsWith(`ia/w/${workspaceId}/`)) throw importError(`${label} belongs to another IA workspace.`, "PROJECT_IMPORT_SOURCE_MISMATCH");
  const revisions = referenceRevisions(reference);
  if (revisions.length !== 1) throw importError(`${label} must bind exactly one immutable revision.`, "PROJECT_IMPORT_SOURCE_NOT_REVISION_BOUND");
  if (expectedRevision !== null && revisions[0] !== expectedRevision) throw importError(`${label} revision does not match sourceRevision.`, "PROJECT_IMPORT_SOURCE_MISMATCH");
  return reference;
}

function validateSource(source) {
  assertExactObject(source, ["schemaVersion", "domain", "kind", "workspaceId", "sourceRef", "sourceRevision", "sourceHash"], [], "request.source");
  if (source.schemaVersion !== LEGACY_IDEA_SOURCE_VERSION || source.domain !== "legacy-ia" || source.kind !== "IDEA_FINALIZATION") {
    throw importError("Only the exact legacy IA IDEA_FINALIZATION source contract is supported.", "PROJECT_IMPORT_UNSUPPORTED_SOURCE");
  }
  if (!WORKSPACE_ID_PATTERN.test(source.workspaceId)) throw importError("request.source.workspaceId is invalid.");
  if (!Number.isSafeInteger(source.sourceRevision) || source.sourceRevision < 1) throw importError("request.source.sourceRevision must be a positive integer.");
  if (!HASH_PATTERN.test(source.sourceHash)) throw importError("request.source.sourceHash must be a sha256 hash.");
  assertRevisionBoundReference(source.sourceRef, source.sourceRevision, "request.source.sourceRef", source.workspaceId);
  return Object.freeze({...source});
}

function prepareLegacyIdeaInitialization(request) {
  rejectNonSourceRecords(request);
  assertExactObject(request, ["command", "explicitInitialization", "source"], [], "request");
  if (request.command !== "INITIALIZE_PROJECT" || request.explicitInitialization !== true) {
    throw importError("Legacy source requires an explicit INITIALIZE_PROJECT command.", "PROJECT_IMPORT_EXPLICIT_INITIALIZATION_REQUIRED");
  }
  return Object.freeze({command:request.command, explicitInitialization:true, source:validateSource(request.source)});
}

function validateReadReceipt(receipt, expected) {
  rejectNonSourceRecords(receipt);
  assertExactObject(receipt, [
    "schemaVersion", "domain", "kind", "workspaceId", "sourceRef", "sourceRevision",
    "sourceHash", "readOnly", "receiptRef", "verifiedAt"
  ], [], "legacy source receipt");
  if (receipt.schemaVersion !== LEGACY_IDEA_RECEIPT_VERSION || receipt.domain !== "legacy-ia" || receipt.kind !== "IDEA_FINALIZATION" || receipt.readOnly !== true) {
    throw importError("Legacy source resolver did not return an exact read-only IDEA_FINALIZATION receipt.", "PROJECT_IMPORT_SOURCE_MISMATCH");
  }
  for (const field of ["workspaceId", "sourceRef", "sourceRevision", "sourceHash"]) {
    if (receipt[field] !== expected[field]) throw importError(`Legacy source receipt ${field} does not match the requested source.`, "PROJECT_IMPORT_SOURCE_MISMATCH");
  }
  assertRevisionBoundReference(receipt.sourceRef, receipt.sourceRevision, "legacy source receipt.sourceRef", receipt.workspaceId);
  assertRevisionBoundReference(receipt.receiptRef, null, "legacy source receipt.receiptRef", receipt.workspaceId);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u.test(receipt.verifiedAt) || Number.isNaN(Date.parse(receipt.verifiedAt))) {
    throw importError("legacy source receipt.verifiedAt must be a UTC date-time.");
  }
  return Object.freeze({...receipt});
}

function freezeInitialization(receipt) {
  const source = Object.freeze({
    domain:receipt.domain,
    kind:receipt.kind,
    workspaceId:receipt.workspaceId,
    sourceRef:receipt.sourceRef,
    sourceRevision:receipt.sourceRevision,
    sourceHash:receipt.sourceHash,
    readOnly:true
  });
  return Object.freeze({
    schemaVersion:PROJECT_BOOTSTRAP_INITIALIZATION_VERSION,
    mode:"CREATE_IF_ABSENT",
    source,
    bootstrapProvenanceRef:receipt.receiptRef
  });
}

class ProjectCompatibilityImport {
  constructor({resolveLegacyIdeaFinalization, createInitialProjectState} = {}) {
    if (typeof resolveLegacyIdeaFinalization !== "function") throw importError("resolveLegacyIdeaFinalization adapter is required.", "PROJECT_IMPORT_CONFIGURATION_INVALID");
    if (typeof createInitialProjectState !== "function") throw importError("createInitialProjectState adapter is required.", "PROJECT_IMPORT_CONFIGURATION_INVALID");
    this.resolveLegacyIdeaFinalization = resolveLegacyIdeaFinalization;
    this.createInitialProjectState = createInitialProjectState;
  }

  async initialize(request, context = null) {
    const prepared = prepareLegacyIdeaInitialization(request);
    let resolved;
    try {
      resolved = await this.resolveLegacyIdeaFinalization(prepared.source, context);
    } catch (error) {
      if (error?.code?.startsWith?.("PROJECT_IMPORT_")) throw error;
      throw importError("Legacy IDEA_FINALIZATION source could not be verified.", "PROJECT_IMPORT_SOURCE_UNAVAILABLE", error);
    }
    const receipt = validateReadReceipt(resolved, prepared.source);
    const initialization = freezeInitialization(receipt);
    // This is the only write-capable adapter. It must enforce CREATE_IF_ABSENT
    // atomically. `source` is a one-shot bootstrap read handle and must never
    // be copied into ProjectTaskRecord, ProjectRunState or executionBasis.
    return this.createInitialProjectState(initialization, context);
  }
}

module.exports = {
  LEGACY_IDEA_SOURCE_VERSION,
  LEGACY_IDEA_RECEIPT_VERSION,
  PROJECT_BOOTSTRAP_INITIALIZATION_VERSION,
  EXPERIMENTAL_RECORD_NAMES,
  prepareLegacyIdeaInitialization,
  validateReadReceipt,
  ProjectCompatibilityImport
};
