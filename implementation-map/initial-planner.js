"use strict";

const {canonicalDigest} = require("./canonical");
const {sha256, draftEntry, buildTechnicalDraft} = require("./draft-builder");
const {implementationSemanticDigest} = require("./semantic-digest");
const {scorePair} = require("./matching-policy");
const {KINDS, connectionId, connectionFor} = require("./graph-connections");
const {validatePlanClosure, validatePreconditions} = require("./plan-contract");
const {attachInitialDomainGroups} = require("./domain-groups");

const SHA = /^[a-f0-9]{64}$/u;
const SESSION = /^ims_[A-Za-z0-9._:-]+$/u;
const APPLY = /^imc_[A-Za-z0-9._:-]+$/u;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u;

function rejectPlan(message) { const error = new TypeError(message); error.code = "PLAN_REJECTED"; throw error; }

function buildInitialPlan({sessionId, applyCommandId, command, outline, input, checkedAt, modelCapabilityDigest} = {}) {
  if (!SESSION.test(sessionId) || !APPLY.test(applyCommandId) || !["full-update", "add-missing", "rebuild"].includes(command) || !TIME.test(checkedAt) || Number.isNaN(Date.parse(checkedAt)) || !SHA.test(modelCapabilityDigest)) throw new TypeError("Invalid initial implementation command.");
  if (!input || !input.code || !input.implementation || !Array.isArray(input.implementation.capsules) || input.implementation.capsules.length || ![1, 2].includes(input.preconditions?.sourceSchemaVersion) || input.preconditions.implementationSemanticRevision !== 0) throw new TypeError("Initial planner requires an absent implementation space.");
  validatePreconditions(input.preconditions);
  if (input.code.fingerprint !== input.preconditions.codeFingerprint || !outline || !Array.isArray(outline.mechanisms) || !Array.isArray(outline.relations) || !Array.isArray(outline.globalDiagnostics)) throw new TypeError("Invalid initial outline or fingerprint.");
  if (outline.globalDiagnostics.some(item => item.severity !== "attention")) rejectPlan("Initial graph has blocking coverage diagnostics.");
  if (outline.mechanisms.length === 0 && input.code.inventory?.some(item => item.language !== "config")) rejectPlan("Nonempty source cannot become an empty verified map.");
  for (const mechanism of outline.mechanisms) if (!mechanism || typeof mechanism.localId !== "string" || !Number.isFinite(mechanism.confidence) || mechanism.confidence < 0.8 || !Array.isArray(mechanism.evidence) || !mechanism.evidence.length || mechanism.diagnostics?.length) rejectPlan("Uncertain mechanism cannot enter an initial publication.");
  for (let left = 0; left < outline.mechanisms.length; left += 1) for (let right = left + 1; right < outline.mechanisms.length; right += 1) {
    if (scorePair({...outline.mechanisms[left], relations: []}, {...outline.mechanisms[right], relations: []}, {citedEvidence: true}).total >= 0.84) throw new TypeError("Candidate mechanisms may duplicate coverage.");
  }
  const operations = [], entries = [], draftContents = {}, capsuleSummaries = {}, documentEntries = {}, bodyDigests = new Map();
  const localIds = new Set();
  for (const [index, mechanism] of outline.mechanisms.entries()) {
    if (localIds.has(mechanism.localId)) throw new TypeError("Duplicate local mechanism.");
    localIds.add(mechanism.localId);
    const suffix = sha256(`${sessionId}\0${input.code.fingerprint}\0${mechanism.localId}`).slice(0, 24);
    const mechanismId = `imm_${suffix}`, capsuleId = `technical_${suffix}`, operationId = `imo_${suffix}`;
    const bodyDraftId = `body_${suffix}`, documentDraftId = `document_${suffix}`;
    const {bodyBytes, bodyDigest, markdown, documentDigest} = buildTechnicalDraft({capsuleId, mechanismId, operationId, sessionId, objectVersion: 1, checkedAt, mechanism, mechanisms: outline.mechanisms,
      relations: outline.relations.filter(relation => relation.fromLocalId === mechanism.localId)});
    draftContents[bodyDraftId] = bodyBytes; draftContents[documentDraftId] = markdown;
    entries.push(draftEntry(bodyDraftId, "capsule-body", "application/json", bodyBytes), draftEntry(documentDraftId, "technical-document", "text/markdown", markdown));
    operations.push({operationId, action: "CREATE", localMechanismId: mechanism.localId, mechanismId, targetCapsuleId: capsuleId, transitionId: null, scores: null, evidence: mechanism.evidence, grounds: "Механизм подтверждён кодом и не имеет технической капсулы.", diagnostics: [], dependencies: [], mutations: [{kind: "create-capsule", capsuleId, mechanismId, bodyDraftId, documentDraftId, placementId: `place_${suffix}`}], writeAllowed: true});
    capsuleSummaries[capsuleId] = {objectVersion: 1, groupIds: []};
    documentEntries[`${capsuleId}:capsule-doc-technical`] = {sha256: documentDigest};
    bodyDigests.set(capsuleId, bodyDigest);
  }
  const opByLocal = new Map(operations.map(operation => [operation.localMechanismId, operation]));
  const inventory = new Map(input.code.inventory.map(item => [item.path, item.sha256]));
  const connections = [], relationTuples = new Set();
  for (const relation of outline.relations) {
    const from = opByLocal.get(relation?.fromLocalId), to = opByLocal.get(relation?.toLocalId);
    if (!from || !to || !KINDS.has(relation.kind) || !Array.isArray(relation.evidence) ||
      relation.evidence.length < 1 || relation.evidence.length > 8 ||
      relation.evidence.some(ref => inventory.get(ref?.path) !== ref.digest)) throw new TypeError("Invalid initial relation evidence or target.");
    const tuple = `${from.targetCapsuleId}\0${to.targetCapsuleId}\0${relation.kind}`;
    if (relationTuples.has(tuple)) throw new TypeError("Duplicate initial relation.");
    relationTuples.add(tuple);
    const mutation = {kind: "put-connection", connectionId: connectionId(from.targetCapsuleId, to.targetCapsuleId, relation.kind),
      from: from.targetCapsuleId, to: to.targetCapsuleId, relation: relation.kind};
    from.mutations.push(mutation);
    connections.push(connectionFor(mutation));
  }
  const contains = new Map(operations.map(operation => [operation.targetCapsuleId, []]));
  for (const link of connections) if (link.label === "contains") contains.get(link.from.id).push(link.to.id);
  const active = new Set(), visited = new Set();
  function walk(id) {
    if (active.has(id)) throw new TypeError("Cyclic contains relation.");
    if (visited.has(id)) return;
    active.add(id);
    for (const next of contains.get(id)) walk(next);
    active.delete(id); visited.add(id);
  }
  for (const id of contains.keys()) walk(id);
  const projected = {spaces: {implementation: {capsuleIds: Object.keys(capsuleSummaries).sort(), groupIds: [], connectionIds: connections.map(item => item.id).sort()}}, capsules: capsuleSummaries, groups: {}, connections, groupConnections: []};
  attachInitialDomainGroups({operations, projected, outline});
  const preconditions = structuredClone(input.preconditions);
  const plan = {command, preconditions, operations, transitions: [], diagnostics: structuredClone(outline.globalDiagnostics)};
  const draftManifest = {entries, totalBytes: entries.reduce((sum, entry) => sum + entry.byteLength, 0)};
  const execution = {command, preconditions, planDigest: canonicalDigest(plan), draftManifestDigest: canonicalDigest(draftManifest), applyCommandId, operationIds: operations.map(item => item.operationId)};
  execution.executionDigest = canonicalDigest(execution);
  const implementationDigest = implementationSemanticDigest(projected, {entries: documentEntries}, bodyDigests);
  const certificate = {status: command === "add-missing" ? "MISSING_CHECKED_NOT_FULLY_VERIFIED" : plan.diagnostics.length ? "CURRENT_WITH_ATTENTION" : "CURRENT", checkedAt, implementationSemanticRevision: 1, implementationDigest, codeFingerprint: input.code.fingerprint, modelCapabilityDigest, commandSettingsDigest: preconditions.commandSettingsDigest, analysisPolicyRevision: preconditions.analysisPolicyRevision};
  validatePlanClosure({sessionId, plan, draftManifest, draftContents, execution});
  return {sessionId, input, plan, draftManifest, draftContents, execution, certificate};
}

module.exports = {buildInitialPlan};
