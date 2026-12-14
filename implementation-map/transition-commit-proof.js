"use strict";

const crypto = require("node:crypto");
const {canonicalJson} = require("./canonical");
const {prepareMatchCandidates} = require("./matcher");
const {verifyTransitionProof} = require("./transition-proof");
const {buildTechnicalDraft} = require("./draft-builder");
const {planStructuralLinks} = require("./transition-link-policy");
const {supportedGroupedTransitionIntents} = require("./transition-group-policy");

const SHA = /^[a-f0-9]{64}$/u;
const FIELDS = ["outline", "answers", "unresolvedCandidateKeys", "deniedCount", "profile"];

function reject(message) { throw new TypeError(`Structural commit proof rejected: ${message}`); }

// Called only after the repository has verified versions and object hashes
// under its lock. No renderer or model-authored path is accepted here.
async function replayTransitionCommitProof({repository, current, documents, input, plan,
  sessionId, evidence, draftContents, checkedAt} = {}) {
  if (!evidence || Object.keys(evidence).length !== FIELDS.length ||
    FIELDS.some(key => !Object.hasOwn(evidence, key)) ||
    evidence.deniedCount !== 0 || !["small", "medium", "large"].includes(evidence.profile) ||
    !Array.isArray(evidence.answers) || !Array.isArray(evidence.unresolvedCandidateKeys) ||
    !Array.isArray(evidence.outline?.mechanisms) ||
    !Array.isArray(evidence.outline?.relations) ||
    !Array.isArray(evidence.outline?.globalDiagnostics) ||
    !Array.isArray(input?.implementation?.capsules) ||
    !Array.isArray(input?.code?.inventory) || !Array.isArray(input?.code?.readInputs) ||
    !Array.isArray(input?.code?.diagnostics) || !SHA.test(input.code.fingerprint) ||
    plan?.preconditions?.codeFingerprint !== input.code.fingerprint ||
    canonicalJson(evidence.outline.globalDiagnostics) !== canonicalJson(plan.diagnostics) ||
    !draftContents || Object.getPrototypeOf(draftContents) !== Object.prototype ||
    typeof checkedAt !== "string")
    reject("pinned input or outline is incomplete");
  const expectedLocalIds = evidence.outline.mechanisms.map(item => item.localId).sort();
  const plannedLocalIds = plan.operations.map(item => item.localMechanismId).filter(Boolean).sort();
  if (canonicalJson(expectedLocalIds) !== canonicalJson(plannedLocalIds))
    reject("outline mechanisms are not covered by the plan");
  const bodies = new Map(), markdown = new Map();
  for (const target of input.implementation.capsules) {
    const id = target.capsuleId;
    if (!current?.spaces?.implementation?.capsuleIds?.includes(id) ||
      !current.capsules?.[id] || bodies.has(id)) reject("prior target is unavailable");
    const body = (await repository.readBody("capsule", id, current)).body;
    const document = documents?.entries?.[`${id}:capsule-doc-technical`];
    if (document?.locator?.kind !== "managed" || document.sha256 !== target.documentDigest)
      reject("prior technical document is unavailable");
    const bytes = await repository.readBytes(document.locator.relativePath, 2 * 1024 * 1024);
    if (crypto.createHash("sha256").update(bytes).digest("hex") !== target.documentDigest)
      reject("prior technical document digest changed");
    bodies.set(id, body);
    markdown.set(id, bytes.toString("utf8"));
  }
  const prepared = prepareMatchCandidates({sessionId, outline: evidence.outline,
    technicalSnapshot: {capsules: input.implementation.capsules, bodies, markdown}});
  for (const operation of plan.operations) if (operation.action === "REMOVE" &&
    operation.mutations[0]?.removeReason === "structural_replacement") {
    const prior = prepared.prior.find(item => item.capsuleId === operation.targetCapsuleId);
    if (!prior || prior.mechanismId !== operation.mechanismId ||
      canonicalJson(operation.evidence) !== canonicalJson(prior.metadata.evidenceRefs))
      reject("replacement target evidence differs from the current body");
  }
  const byLocal = new Map(evidence.outline.mechanisms.map(item => [item.localId, item]));
  for (const operation of plan.operations) if (operation.transitionId === null &&
    operation.action === "NO_CHANGE" && operation.localMechanismId !== null) {
    const mechanism = byLocal.get(operation.localMechanismId);
    const prior = bodies.get(operation.targetCapsuleId);
    if (!mechanism || !prior || prior.content?.implementationMap?.mechanismId !== operation.mechanismId)
      reject("unchanged technical identity is unavailable");
    const candidate = buildTechnicalDraft({capsuleId: operation.targetCapsuleId,
      mechanismId: operation.mechanismId, operationId: operation.operationId,
      sessionId, objectVersion: prior.objectVersion + 1, checkedAt, mechanism,
      mechanisms: evidence.outline.mechanisms,
      relations: evidence.outline.relations.filter(item =>
        item.fromLocalId === operation.localMechanismId)});
    if (candidate.markdown !== markdown.get(operation.targetCapsuleId) ||
      candidate.body.content.implementationMap.evidenceDigest !==
        prior.content.implementationMap.evidenceDigest)
      reject("unchanged technical content differs from the pinned outline");
  }
  for (const operation of plan.operations) if (
    operation.transitionId !== null && ["CREATE", "UPDATE"].includes(operation.action) ||
    operation.transitionId === null && operation.action === "UPDATE" &&
      operation.mutations.some(item => ["put-connection", "remove-connection"].includes(item.kind))) {
    const mechanism = byLocal.get(operation.localMechanismId);
    const mutation = operation.mutations[0];
    if (!mechanism || !mutation || typeof mutation.bodyDraftId !== "string" ||
      typeof mutation.documentDraftId !== "string")
      reject("replacement draft reference is missing");
    if (canonicalJson(operation.evidence) !== canonicalJson(mechanism.evidence))
      reject("replacement operation evidence differs from the pinned outline");
    const candidate = buildTechnicalDraft({capsuleId: operation.targetCapsuleId,
      mechanismId: operation.mechanismId, operationId: operation.operationId,
      sessionId, objectVersion: operation.action === "CREATE" ? 1 :
        mutation.expectedObjectVersion + 1, checkedAt, mechanism,
      mechanisms: evidence.outline.mechanisms,
      relations: evidence.outline.relations.filter(item =>
        item.fromLocalId === operation.localMechanismId)});
    if (draftContents[mutation.bodyDraftId] !== candidate.bodyBytes ||
      draftContents[mutation.documentDraftId] !== candidate.markdown)
      reject("replacement draft differs from the pinned outline");
    if (operation.action === "UPDATE" &&
      bodies.get(operation.targetCapsuleId)?.objectVersion !== mutation.expectedObjectVersion)
      reject("continuing target version changed");
    if (operation.transitionId === null) {
      const group = prepared.grouped.get(operation.localMechanismId);
      const identities = group?.candidates?.filter(item => item.scores?.identity === 1);
      if (group?.blocked || identities?.length !== 1 ||
        identities[0].targetCapsuleId !== operation.targetCapsuleId ||
        bodies.get(operation.targetCapsuleId)?.content?.implementationMap?.mechanismId !==
          operation.mechanismId)
        reject("external link source lacks unique identity");
    }
  }
  const codeSnapshot = {fingerprint: input.code.fingerprint, inventory: input.code.inventory,
    readInputs: input.code.readInputs, diagnostics: input.code.diagnostics, denied: []};
  const verified = verifyTransitionProof({sessionId, plan, prepared, outline: evidence.outline,
    codeSnapshot, answers: evidence.answers,
    unresolvedCandidateKeys: evidence.unresolvedCandidateKeys, profile: evidence.profile});
  const space = current.spaces.implementation;
  if (!space || !Array.isArray(space.connectionIds) || !Array.isArray(current.connections))
    reject("structural graph is unavailable");
  const links = new Set(space.connectionIds);
  if (current.groupConnections?.some(item => links.has(item.id)))
    reject("structural graph has unsupported group connection");
  const byOperation = new Map(plan.operations.map(item => [item.operationId, item]));
  const intents = plan.transitions.map(transition => {
    const operations = transition.operationIds.map(id => byOperation.get(id));
    const continuation = operations.find(item => item?.action === "UPDATE");
    return {transitionId: transition.transitionId, kind: transition.kind,
      continuing: continuation ? {capsuleId: continuation.targetCapsuleId,
        localMechanismId: continuation.localMechanismId} : null,
      oldTargets: transition.oldCapsuleIds.map(capsuleId => ({capsuleId,
        action: operations.find(item => item?.targetCapsuleId === capsuleId)?.action})),
      newMechanisms: transition.newLocalMechanismIds.map(localMechanismId => ({localMechanismId,
        action: operations.find(item => item?.localMechanismId === localMechanismId)?.action}))};
  });
  if (!supportedGroupedTransitionIntents({intents, outline: evidence.outline, graph: current}))
    reject("structural group continuation is unproven");
  const groupMutations = plan.operations.flatMap(item => item.mutations)
    .filter(item => item.kind === "put-group");
  for (const intent of intents) for (const old of intent.oldTargets) {
    const groupId = current.capsules[old.capsuleId]?.groupIds?.[0];
    if (!groupId) continue;
    const members = groupMutations.find(item => item.groupId === groupId)?.memberCapsuleIds;
    const newIds = intent.newMechanisms.filter(item => item.action === "CREATE")
      .map(item => plan.operations.find(operation =>
        operation.transitionId === intent.transitionId &&
        operation.localMechanismId === item.localMechanismId)?.targetCapsuleId);
    if (newIds.length && (!Array.isArray(members) ||
      newIds.some(id => !id || !members.includes(id))))
      reject("structural group membership is incomplete");
  }
  const matchDecisions = [...prepared.grouped].flatMap(([localId, group]) => {
    const identities = group.candidates.filter(item => item.scores?.identity === 1);
    return !group.blocked && identities.length === 1
      ? [{localId, action: "MATCH", targetCapsuleId: identities[0].targetCapsuleId}] : [];
  });
  const expected = planStructuralLinks({intents, outline: evidence.outline,
    graph: {spaces: {implementation: {connectionIds: space.connectionIds}},
      connections: current.connections.filter(item => links.has(item.id))},
    matchDecisions, prepared, sessionId, codeFingerprint: input.code.fingerprint});
  const mutations = plan.operations.flatMap(item => item.mutations);
  const actualDetaches = mutations.filter(item => item.kind === "remove-connection")
    .map(item => item.connectionId).sort();
  const actualAdditions = mutations.filter(item => item.kind === "put-connection")
    .sort((a, b) => a.connectionId < b.connectionId ? -1 : a.connectionId > b.connectionId ? 1 : 0);
  if (canonicalJson(actualDetaches) !==
      canonicalJson(expected.detaches.map(item => item.id).sort()) ||
    canonicalJson(actualAdditions) !== canonicalJson(expected.additions.sort((a, b) =>
      a.connectionId < b.connectionId ? -1 : a.connectionId > b.connectionId ? 1 : 0)))
    reject("link mutations differ from the pinned outline");
  return verified;
}

module.exports = {replayTransitionCommitProof};
