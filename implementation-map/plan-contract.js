"use strict";

const crypto = require("node:crypto");
const {canonicalJson, canonicalDigest} = require("./canonical");
const {validateCapsuleBody} = require("../canvas-addressed/validation");
const {validateTechnicalCapsuleBody} = require("./spaces");
const {assertTechnicalHeading} = require("./technical-document");
const {connectionFor} = require("./graph-connections");
const {validateStructuralPlan} = require("./transition-plan-contract");

const SHA = /^[a-f0-9]{64}$/u;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SESSION = /^ims_[A-Za-z0-9._:-]+$/u;
const COMMANDS = new Set(["full-update", "add-missing", "rebuild"]);

function reject(message) { throw new TypeError(`Implementation plan rejected: ${message}`); }
function exact(value, keys, label) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) reject(label);
}
function safeId(value, label, pattern = ID) { if (typeof value !== "string" || !pattern.test(value)) reject(label); }
function safeRevision(value, label) { if (!Number.isSafeInteger(value) || value < 0) reject(label); }

function validatePreconditions(value) {
  exact(value, ["codeFingerprint", "projectRevision", "sourceSchemaVersion", "schemaEpoch", "implementationSemanticRevision", "implementationLayoutRevision", "commandSettingsDigest", "analysisPolicyRevision"], "preconditions");
  for (const key of ["codeFingerprint", "commandSettingsDigest"]) if (!SHA.test(value[key])) reject(key);
  for (const key of ["projectRevision", "implementationSemanticRevision", "implementationLayoutRevision", "analysisPolicyRevision"]) safeRevision(value[key], key);
  if (![1, 2].includes(value.sourceSchemaVersion) || ![1, 2].includes(value.schemaEpoch)) reject("schema version");
  return value;
}

function bytesFor(entry, contents) {
  const supplied = contents[entry.draftId];
  if (entry.kind === "capsule-body") {
    if (typeof supplied !== "string") reject("body draft bytes");
    let parsed;
    try { parsed = JSON.parse(supplied); } catch (_) { reject("body draft JSON"); }
    if (canonicalJson(parsed) !== supplied) reject("body draft is not canonical JSON");
    return {bytes: Buffer.from(supplied, "utf8"), value: parsed};
  }
  if (typeof supplied !== "string") reject("document draft bytes");
  return {bytes: Buffer.from(supplied, "utf8"), value: supplied};
}

function validateDrafts(manifest, contents) {
  exact(manifest, ["entries", "totalBytes"], "draft manifest");
  if (!Array.isArray(manifest.entries) || !contents || typeof contents !== "object" || Array.isArray(contents)) reject("draft manifest entries");
  const parsed = new Map();
  let total = 0;
  for (const entry of manifest.entries) {
    exact(entry, ["draftId", "kind", "mediaType", "byteLength", "sha256", "locator"], "draft entry");
    safeId(entry.draftId, "draft ID");
    if (parsed.has(entry.draftId) || ![["capsule-body", "application/json"], ["technical-document", "text/markdown"]].some(([kind, media]) => entry.kind === kind && entry.mediaType === media)) reject("draft kind or duplicate ID");
    exact(entry.locator, ["relativePath", "sha256", "byteLength"], "draft locator");
    if (typeof entry.locator.relativePath !== "string" || !entry.locator.relativePath || entry.locator.relativePath.includes("\\") || entry.locator.relativePath.startsWith("/") || entry.locator.relativePath.split("/").some(part => !part || part === "." || part === "..")) reject("draft locator path");
    const {bytes, value} = bytesFor(entry, contents);
    const digest = crypto.createHash("sha256").update(bytes).digest("hex");
    if (entry.byteLength !== bytes.length || entry.sha256 !== digest || entry.locator.byteLength !== bytes.length || entry.locator.sha256 !== digest) reject("draft hash or size");
    if (entry.kind === "technical-document" && bytes.length > 2 * 1024 * 1024) reject("technical document size");
    total += bytes.length;
    parsed.set(entry.draftId, {kind: entry.kind, value, sha256: digest, bytes});
  }
  if (manifest.totalBytes !== total || Object.keys(contents).length !== parsed.size) reject("draft total or extra content");
  return parsed;
}

function validatePlanClosure({sessionId, plan, draftManifest, draftContents, execution,
  removeEvidence = null, transitionEvidence = null}) {
  safeId(sessionId, "session ID", SESSION);
  exact(plan, ["command", "preconditions", "operations", "transitions", "diagnostics"], "plan fields");
  if (!COMMANDS.has(plan.command) || !Array.isArray(plan.operations) || !Array.isArray(plan.transitions) || !Array.isArray(plan.diagnostics)) reject("plan structure");
  validatePreconditions(plan.preconditions);
  validateStructuralPlan(plan);
  if (plan.transitions.length) {
    exact(transitionEvidence, ["outline", "answers", "unresolvedCandidateKeys", "deniedCount", "profile"], "structural evidence");
    if (!Array.isArray(transitionEvidence.outline?.mechanisms) ||
      !Array.isArray(transitionEvidence.outline?.relations) ||
      !Array.isArray(transitionEvidence.outline?.globalDiagnostics) ||
      !Array.isArray(transitionEvidence.answers) ||
      !Array.isArray(transitionEvidence.unresolvedCandidateKeys) ||
      transitionEvidence.deniedCount !== 0 ||
      !["small", "medium", "large"].includes(transitionEvidence.profile))
      reject("structural evidence is incomplete");
  } else if (transitionEvidence !== null) reject("unexpected structural evidence");
  const drafts = validateDrafts(draftManifest, draftContents);
  exact(execution, ["command", "preconditions", "planDigest", "draftManifestDigest", "applyCommandId", "operationIds", "executionDigest"], "execution manifest");
  if (execution.command !== plan.command || canonicalJson(execution.preconditions) !== canonicalJson(plan.preconditions) || execution.planDigest !== canonicalDigest(plan) || execution.draftManifestDigest !== canonicalDigest(draftManifest) || !Array.isArray(execution.operationIds)) reject("execution closure");
  safeId(execution.applyCommandId, "apply command ID", /^imc_[A-Za-z0-9._:-]+$/u);
  const unsigned = {...execution}; delete unsigned.executionDigest;
  if (execution.executionDigest !== canonicalDigest(unsigned)) reject("execution digest");
  const operationIds = new Set(), usedDrafts = new Set(), writes = [], mechanismIds = new Set(), capsuleIds = new Set(), localIds = new Set(), targetIds = new Set(), removals = [], absentRemovals = [], connections = [], removedConnections = [], groups = [], removedGroups = [];
  const connectionIds = new Set(), connectionTuples = new Set(), groupIds = new Set();
  for (const operation of plan.operations) {
    exact(operation, ["operationId", "action", "localMechanismId", "mechanismId", "targetCapsuleId", "transitionId", "scores", "evidence", "grounds", "diagnostics", "dependencies", "mutations", "writeAllowed"], "operation");
    safeId(operation.operationId, "operation ID", /^imo_[A-Za-z0-9._:-]+$/u);
    if (operationIds.has(operation.operationId) || !Array.isArray(operation.dependencies) || operation.dependencies.some(id => !operationIds.has(id)) || !Array.isArray(operation.evidence) || !Array.isArray(operation.diagnostics) || typeof operation.grounds !== "string" || !operation.grounds || operation.grounds.length > 500 || !Array.isArray(operation.mutations)) reject("operation identity or dependencies");
    operationIds.add(operation.operationId);
    if (operation.localMechanismId !== null) {
      safeId(operation.localMechanismId, "local mechanism ID");
      if (localIds.has(operation.localMechanismId)) reject("multiple actions for one outline mechanism");
      localIds.add(operation.localMechanismId);
    }
    if (operation.targetCapsuleId !== null) {
      safeId(operation.targetCapsuleId, "target capsule ID");
      if (targetIds.has(operation.targetCapsuleId)) reject("multiple actions for one technical target");
      targetIds.add(operation.targetCapsuleId);
    }
    if (["NO_CHANGE", "ATTENTION"].includes(operation.action)) {
      if (operation.writeAllowed !== false || operation.mutations.length) reject("nonwriting operation");
      continue;
    }
    if (operation.action === "GRAPH_UPDATE") {
      if (operation.localMechanismId !== null || operation.mechanismId !== null ||
        operation.targetCapsuleId !== null || operation.scores !== null ||
        operation.transitionId !== null || operation.writeAllowed !== true ||
        operation.mutations.length < 1 || operation.dependencies.length < 1 ||
        plan.command === "add-missing") reject("graph operation shape or scope");
      for (const mutation of operation.mutations) {
        if (mutation?.kind === "put-group") {
          exact(mutation, ["kind", "groupId", "memberCapsuleIds"], "graph group mutation");
          safeId(mutation.groupId, "graph group ID");
          if (groupIds.has(mutation.groupId) || !Array.isArray(mutation.memberCapsuleIds) ||
            mutation.memberCapsuleIds.length > 2000 ||
            mutation.memberCapsuleIds.some((id, index) => !ID.test(id) ||
              index > 0 && mutation.memberCapsuleIds[index - 1] >= id)) reject("graph group membership");
          groupIds.add(mutation.groupId);
          groups.push({groupId: mutation.groupId, memberCapsuleIds: mutation.memberCapsuleIds});
        } else if (mutation?.kind === "remove-group") {
          exact(mutation, ["kind", "groupId"], "graph group removal");
          safeId(mutation.groupId, "graph group ID");
          if (groupIds.has(mutation.groupId)) reject("duplicate graph group mutation");
          groupIds.add(mutation.groupId); removedGroups.push({groupId: mutation.groupId, from: null});
        } else if (mutation?.kind === "put-connection") {
          exact(mutation, ["kind", "connectionId", "from", "to", "relation"], "graph connection mutation");
          let canonical;
          try { canonical = connectionFor(mutation); } catch { reject("invalid graph connection"); }
          const tuple = `${mutation.from}\0${mutation.to}\0${mutation.relation}`;
          if (connectionIds.has(mutation.connectionId) || connectionTuples.has(tuple)) reject("duplicate graph connection");
          connectionIds.add(mutation.connectionId); connectionTuples.add(tuple); connections.push(canonical);
        } else if (mutation?.kind === "remove-connection") {
          exact(mutation, ["kind", "connectionId"], "graph connection removal");
          safeId(mutation.connectionId, "graph connection ID");
          if (connectionIds.has(mutation.connectionId)) reject("duplicate graph connection mutation");
          connectionIds.add(mutation.connectionId);
          removedConnections.push({connectionId: mutation.connectionId, from: null});
        } else reject("unsupported graph mutation");
      }
      writes.push(operation.operationId);
      continue;
    }
    if (operation.action === "REMOVE") {
      if (plan.command === "add-missing" || operation.writeAllowed !== true || operation.localMechanismId !== null ||
        operation.mutations.length < 1 || operation.mutations.length > 513) reject("remove scope or shape");
      safeId(operation.mechanismId, "removed mechanism ID", /^imm_[A-Za-z0-9._:-]+$/u);
      safeId(operation.targetCapsuleId, "removed capsule ID");
      const mutation = operation.mutations[0];
      exact(mutation, ["kind", "capsuleId", "removeReason"], "remove mutation");
      if (mutation.kind !== "remove-capsule" || mutation.capsuleId !== operation.targetCapsuleId ||
        mutation.removeReason !== "mechanism_absent" &&
        !(mutation.removeReason === "structural_replacement" && operation.transitionId !== null))
        reject("unsupported remove reason");
      if (mutation.removeReason === "mechanism_absent") absentRemovals.push(operation.targetCapsuleId);
      for (const link of operation.mutations.slice(1)) {
        if (link?.kind === "remove-group") {
          exact(link, ["kind", "groupId"], "remove group mutation");
          safeId(link.groupId, "removed group ID");
          if (groupIds.has(link.groupId)) reject("duplicate group mutation");
          groupIds.add(link.groupId);
          removedGroups.push({groupId: link.groupId, from: operation.targetCapsuleId});
          continue;
        }
        exact(link, ["kind", "connectionId"], "remove connection mutation");
        safeId(link.connectionId, "removed connection ID");
        if (link.kind !== "remove-connection" || connectionIds.has(link.connectionId))
          reject("duplicate or unsupported removal connection");
        connectionIds.add(link.connectionId);
        removedConnections.push({connectionId: link.connectionId, from: operation.targetCapsuleId});
      }
      removals.push(operation.targetCapsuleId);
      writes.push(operation.operationId);
      continue;
    }
    if (!["CREATE", "UPDATE"].includes(operation.action) || operation.writeAllowed !== true ||
      operation.mutations.length < 1 || operation.mutations.length > 513) reject("unsupported mutation");
    if (plan.command === "add-missing" && operation.action !== "CREATE") reject("add-missing scope");
    safeId(operation.mechanismId, "mechanism ID", /^imm_[A-Za-z0-9._:-]+$/u);
    safeId(operation.targetCapsuleId, "target capsule ID");
    if (mechanismIds.has(operation.mechanismId) || capsuleIds.has(operation.targetCapsuleId)) reject("duplicate technical target");
    mechanismIds.add(operation.mechanismId); capsuleIds.add(operation.targetCapsuleId);
    const mutation = operation.mutations[0], isCreate = operation.action === "CREATE";
    exact(mutation, isCreate ? ["kind", "capsuleId", "mechanismId", "bodyDraftId", "documentDraftId", "placementId"] : ["kind", "capsuleId", "expectedObjectVersion", "expectedDocumentDigest", "bodyDraftId", "documentDraftId"], "capsule mutation");
    if (mutation.kind !== (isCreate ? "create-capsule" : "replace-capsule") || mutation.capsuleId !== operation.targetCapsuleId || (isCreate && mutation.mechanismId !== operation.mechanismId)) reject("capsule mutation target");
    if (!isCreate && (!Number.isSafeInteger(mutation.expectedObjectVersion) || mutation.expectedObjectVersion < 1 || !SHA.test(mutation.expectedDocumentDigest))) reject("update preconditions");
    if (isCreate) safeId(mutation.placementId, "placement ID");
    for (const link of operation.mutations.slice(1)) {
      if (link?.kind === "put-group") {
        if (!isCreate) reject("group membership needs a new technical target");
        exact(link, ["kind", "groupId", "memberCapsuleIds"], "group mutation");
        safeId(link.groupId, "group ID");
        if (groupIds.has(link.groupId) || !Array.isArray(link.memberCapsuleIds) ||
          link.memberCapsuleIds.length < 1 || link.memberCapsuleIds.length > 2000 ||
          !link.memberCapsuleIds.includes(mutation.capsuleId) ||
          link.memberCapsuleIds.some((id, index) => typeof id !== "string" || !ID.test(id) ||
            index > 0 && link.memberCapsuleIds[index - 1] >= id))
          reject("group membership is duplicated or invalid");
        groupIds.add(link.groupId);
        groups.push({groupId: link.groupId, memberCapsuleIds: link.memberCapsuleIds});
        continue;
      }
      if (link?.kind === "remove-connection") {
        if (isCreate || plan.command === "add-missing") reject("connection removal scope");
        exact(link, ["kind", "connectionId"], "connection removal");
        safeId(link.connectionId, "removed connection ID");
        if (connectionIds.has(link.connectionId)) reject("duplicate connection mutation");
        connectionIds.add(link.connectionId);
        removedConnections.push({connectionId: link.connectionId, from: mutation.capsuleId});
        continue;
      }
      exact(link, ["kind", "connectionId", "from", "to", "relation"], "connection mutation");
      let canonical;
      try { canonical = connectionFor(link); } catch { reject("invalid connection mutation"); }
      const tuple = `${link.from}\0${link.to}\0${link.relation}`;
      if (link.from !== mutation.capsuleId && !(isCreate && plan.command === "add-missing" && link.to === mutation.capsuleId) ||
        connectionIds.has(link.connectionId) || connectionTuples.has(tuple)) reject("duplicate or foreign connection");
      connectionIds.add(link.connectionId); connectionTuples.add(tuple); connections.push(canonical);
    }
    for (const draftId of [mutation.bodyDraftId, mutation.documentDraftId]) { safeId(draftId, "draft ID"); if (usedDrafts.has(draftId)) reject("reused draft"); usedDrafts.add(draftId); }
    const body = drafts.get(mutation.bodyDraftId), document = drafts.get(mutation.documentDraftId);
    if (body?.kind !== "capsule-body" || document?.kind !== "technical-document") reject("missing mandatory drafts");
    validateCapsuleBody(body.value);
    const metadata = validateTechnicalCapsuleBody(body.value);
    if (body.value.id !== mutation.capsuleId || metadata.mechanismId !== operation.mechanismId || metadata.lastManagedWrite.sessionId !== sessionId || metadata.lastManagedWrite.operationId !== operation.operationId || body.value.objectVersion !== (isCreate ? 1 : mutation.expectedObjectVersion + 1) || body.value.content.attachments[0].sha256 !== document.sha256 || body.value.content.attachments[0].size !== document.bytes.length) reject("draft identity or document binding");
    assertTechnicalHeading(metadata.displayTitle, document.value);
    if (!["## Назначение", "## Поведение", "## Границы", "## Основания в коде"].every(heading => document.value.includes(`\n${heading}\n`))) reject("document structure");
    writes.push(operation.operationId);
  }
  for (const connection of connections) if (!targetIds.has(connection.from.id) || !targetIds.has(connection.to.id)) reject("connection endpoint is outside the plan");
  for (const group of groups) if (group.memberCapsuleIds.some(id => !targetIds.has(id)))
    reject("group member is outside the plan");
  const contains = new Map([...targetIds].map(id => [id, []]));
  for (const connection of connections) if (connection.label === "contains") contains.get(connection.from.id).push(connection.to.id);
  const active = new Set(), visited = new Set();
  function walk(id) {
    if (active.has(id)) reject("cyclic contains relation");
    if (visited.has(id)) return;
    active.add(id);
    for (const next of contains.get(id)) walk(next);
    active.delete(id); visited.add(id);
  }
  for (const id of contains.keys()) walk(id);
  if (usedDrafts.size !== drafts.size || canonicalJson(execution.operationIds) !== canonicalJson(writes)) reject("execution operation subset");
  if (absentRemovals.length) {
    exact(removeEvidence, ["outline", "deniedCount", "readTexts", "decisions"], "remove evidence");
    if (!Array.isArray(removeEvidence.outline?.mechanisms) || !Array.isArray(removeEvidence.outline?.globalDiagnostics) ||
      !Number.isSafeInteger(removeEvidence.deniedCount) || removeEvidence.deniedCount !== 0 ||
      !Array.isArray(removeEvidence.readTexts) || !removeEvidence.decisions || Object.getPrototypeOf(removeEvidence.decisions) !== Object.prototype ||
      canonicalJson(Object.keys(removeEvidence.decisions).sort()) !== canonicalJson(absentRemovals.sort())) reject("remove evidence coverage");
  } else if (removeEvidence !== null) reject("unexpected remove evidence");
  return {drafts, writes, removals, connections, removedConnections, groups, removedGroups};
}

function validatePlanCoverage(plan, input) {
  if (!Array.isArray(plan?.operations) || !Array.isArray(input?.implementation?.capsules)) reject("implementation input coverage");
  const prior = new Map(), priorMechanisms = new Set();
  for (const item of input.implementation.capsules) {
    safeId(item?.capsuleId, "prior capsule ID");
    safeId(item?.mechanismId, "prior mechanism ID", /^imm_[A-Za-z0-9._:-]+$/u);
    if (prior.has(item.capsuleId) || priorMechanisms.has(item.mechanismId)) reject("duplicate prior target");
    prior.set(item.capsuleId, item.mechanismId);
    priorMechanisms.add(item.mechanismId);
  }
  const covered = new Set(), localIds = new Set();
  for (const operation of plan.operations) {
    const id = operation.targetCapsuleId;
    if (operation.localMechanismId !== null) {
      safeId(operation.localMechanismId, "local mechanism ID");
      if (localIds.has(operation.localMechanismId)) reject("multiple actions for one outline mechanism");
      localIds.add(operation.localMechanismId);
    }
    if (id === null) {
      if (!["ATTENTION", "GRAPH_UPDATE"].includes(operation.action) || operation.mechanismId !== null)
        reject("action without a technical target");
      continue;
    }
    safeId(id, "target capsule ID");
    if (covered.has(id)) reject("multiple actions for one technical target");
    if (operation.action === "CREATE") {
      if (prior.has(id) || priorMechanisms.has(operation.mechanismId))
        reject("CREATE reuses an existing capsule or mechanism identity");
    } else if (!prior.has(id) || operation.mechanismId !== prior.get(id)) reject("prior target identity or coverage");
    covered.add(id);
  }
  for (const id of prior.keys()) if (!covered.has(id)) reject("unaccounted prior technical target");
  return true;
}

module.exports = {validatePlanClosure, validatePlanCoverage, validatePreconditions};
