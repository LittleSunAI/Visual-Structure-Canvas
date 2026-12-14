"use strict";

const {canonicalJson, canonicalDigest} = require("./canonical");
const {sha256, draftEntry, buildTechnicalDraft} = require("./draft-builder");
const {implementationSemanticDigest} = require("./semantic-digest");
const {prepareMatchCandidates, resolveMatchDecisions} = require("./matcher");
const {scorePair} = require("./matching-policy");
const {KINDS, connectionId, connectionFor} = require("./graph-connections");
const {assessAbsentMechanism} = require("./remove-proof");
const {retainStructuralCandidates} = require("./transition-retention");
const {validatePlanClosure, validatePreconditions} = require("./plan-contract");
const {attachExistingDomainGroups, reconcileExistingDomainGroups} = require("./domain-groups");

const SHA = /^[a-f0-9]{64}$/u;
const SESSION = /^ims_[A-Za-z0-9._:-]+$/u;
const APPLY = /^imc_[A-Za-z0-9._:-]+$/u;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u;

function operationId(sessionId, key) { return `imo_${sha256(`${sessionId}\0${key}`).slice(0, 24)}`; }
function grounds(action) {
  if (action === "REMOVE") return "Механизм отсутствует в проверенном коде; это подтвердили две независимые проверки присутствия.";
  return {
    CREATE: "Механизм подтверждён кодом и не покрыт существующей технической капсулой.",
    UPDATE: "Содержание технической капсулы изменилось по подтверждённому коду.",
    NO_CHANGE: "Содержание технической капсулы подтверждено без изменений.",
    ATTENTION: "Соответствие или исчезновение механизма не доказано; капсула сохранена."
  }[action];
}

function closeAmbiguousRelations(matched, outline, technicalSnapshot, provenAbsentIds = new Set()) {
  if (!(provenAbsentIds instanceof Set)) throw new TypeError("Invalid proven absence set.");
  const alreadyRetained = matched.retainPriorIds || new Set();
  if (!(alreadyRetained instanceof Set)) throw new TypeError("Invalid retained target set.");
  const originallyMatched = new Set(matched.decisions.filter(item => item.action === "MATCH").map(item => item.targetCapsuleId));
  const byLocal = new Map(matched.decisions.map(item => [item.localId, item]));
  if (byLocal.size !== matched.decisions.length || !outline.relations.every(item => byLocal.has(item.fromLocalId) && byLocal.has(item.toLocalId)))
    throw new TypeError("Implementation relation references an unknown mechanism.");
  let changed;
  do {
    changed = false;
    const retain = item => {
      if (item && item.action !== "ATTENTION") {
        item.action = "ATTENTION";
        item.targetCapsuleId = null;
        changed = true;
      }
    };
    for (const relation of outline.relations) {
      const from = byLocal.get(relation.fromLocalId), to = byLocal.get(relation.toLocalId);
      if (from.action === "ATTENTION") retain(to);
      if (to.action === "ATTENTION") retain(from);
    }
    const byTarget = new Map(matched.decisions.filter(item => item.action === "MATCH").map(item => [item.targetCapsuleId, item]));
    for (const link of technicalSnapshot.semanticProjection.connections) {
      const from = byTarget.get(link.from.id), to = byTarget.get(link.to.id);
      if (from && !to && !provenAbsentIds.has(link.to.id)) retain(from);
      if (to && !from && !provenAbsentIds.has(link.from.id)) retain(to);
    }
  } while (changed);
  const resolved = new Set(matched.decisions.filter(item => item.action === "MATCH").map(item => item.targetCapsuleId));
  matched.retainPriorIds = new Set([...alreadyRetained,
    ...[...originallyMatched].filter(id => !resolved.has(id))]);
  matched.unmatchedPrior = technicalSnapshot.capsules.filter(item => !resolved.has(item.capsuleId)).map(item => item.capsuleId);
  return matched;
}

function provenAbsenceClosure(provenIds, matched, technicalSnapshot) {
  if (!(provenIds instanceof Set) || !Array.isArray(matched?.decisions) ||
    !technicalSnapshot?.semanticProjection?.capsules ||
    !Array.isArray(technicalSnapshot.semanticProjection.connections) ||
    !Array.isArray(technicalSnapshot.semanticProjection.groupConnections))
    throw new TypeError("Invalid absence graph closure.");
  const graph = technicalSnapshot.semanticProjection;
  const confirmed = new Set(matched.decisions.filter(item => item.action === "MATCH")
    .map(item => item.targetCapsuleId));
  const eligible = new Set([...provenIds].filter(id => {
    const capsule = graph.capsules[id];
    return capsule &&
      !graph.groupConnections.some(link => link.from.id === id || link.to.id === id);
  }));
  let changed;
  do {
    changed = false;
    for (const id of eligible) if (graph.connections.some(link =>
      (link.from.id === id || link.to.id === id) &&
      (!eligible.has(link.from.id) && !confirmed.has(link.from.id) ||
        !eligible.has(link.to.id) && !confirmed.has(link.to.id)))) {
      eligible.delete(id); changed = true;
    }
  } while (changed);
  return eligible;
}

function buildExistingPlan({sessionId, applyCommandId, command, outline, input, codeSnapshot, technicalSnapshot, matchAnswers, presencePassesByCapsuleId = new Map(), profile = "small", checkedAt, modelCapabilityDigest} = {}) {
  if (!SESSION.test(sessionId) || !APPLY.test(applyCommandId) || !["full-update", "add-missing", "rebuild"].includes(command) || !TIME.test(checkedAt) || Number.isNaN(Date.parse(checkedAt)) || !SHA.test(modelCapabilityDigest)) throw new TypeError("Invalid implementation update command.");
  if (!input || !technicalSnapshot || !codeSnapshot || !Array.isArray(outline?.mechanisms) || !Array.isArray(outline.relations) || !Array.isArray(outline.globalDiagnostics) || !Array.isArray(matchAnswers)) throw new TypeError("Incomplete implementation update inputs.");
  validatePreconditions(input.preconditions);
  if (input.preconditions.sourceSchemaVersion !== 2 || technicalSnapshot.sourceSchemaVersion !== 2 || technicalSnapshot.semanticRevision !== input.preconditions.implementationSemanticRevision || technicalSnapshot.layoutRevision !== input.preconditions.implementationLayoutRevision || technicalSnapshot.observedProjectRevision !== input.preconditions.projectRevision || input.code.fingerprint !== codeSnapshot.fingerprint || canonicalJson(input.implementation.capsules) !== canonicalJson(technicalSnapshot.capsules) || input.implementation.groupsDigest !== technicalSnapshot.groupsDigest || input.implementation.connectionsDigest !== technicalSnapshot.connectionsDigest || !(technicalSnapshot.markdown instanceof Map) || !technicalSnapshot.semanticProjection) throw new TypeError("Implementation update snapshot is inconsistent.");
  const originalDigest = implementationSemanticDigest(technicalSnapshot.semanticProjection, technicalSnapshot.semanticProjection.documents, new Map(technicalSnapshot.capsules.map(item => [item.capsuleId, item.bodyDigest])));
  if (originalDigest !== technicalSnapshot.semanticDigest) throw new TypeError("Technical semantic projection digest is inconsistent.");
  if (!(presencePassesByCapsuleId instanceof Map)) throw new TypeError("Invalid presence proof set.");
  if (outline.globalDiagnostics.some(item => item.severity === "blocking")) throw new TypeError("Blocking code coverage cannot be published.");
  const prepared = prepareMatchCandidates({sessionId, outline, technicalSnapshot, codeSnapshot});
  const initialMatches = retainStructuralCandidates({sessionId, command, prepared, outline,
    matched: resolveMatchDecisions(prepared, matchAnswers, {codeSnapshot, profile})});
  const provenAbsenceProofs = new Set();
  for (const capsuleId of initialMatches.unmatchedPrior) {
    if (initialMatches.retainPriorIds?.has(capsuleId)) continue;
    const priorFields = prepared.prior.find(item => item.capsuleId === capsuleId);
    const candidateKey = `presence_${sha256(`${sessionId}\0${capsuleId}`).slice(0, 24)}`;
    const proof = assessAbsentMechanism({command, prior: priorFields, outline, codeSnapshot, candidateKey,
      presencePasses: presencePassesByCapsuleId.get(capsuleId) || [], profile});
    if (proof.removeAllowed) provenAbsenceProofs.add(capsuleId);
  }
  const provenAbsentIds = provenAbsenceClosure(provenAbsenceProofs, initialMatches, technicalSnapshot);
  const matched = closeAmbiguousRelations(initialMatches, outline, technicalSnapshot, provenAbsentIds);
  const localTargets = new Map(matched.decisions.filter(item => item.action !== "ATTENTION").map(item => [item.localId,
    item.targetCapsuleId || `technical_${sha256(`${sessionId}\0${input.code.fingerprint}\0${item.localId}`).slice(0, 24)}`]));
  const existingLinks = technicalSnapshot.semanticProjection.connections;
  const desiredLinks = new Set(), newLinks = [], removedLinks = [], changedSources = new Set();
  const inventory = new Map(input.code.inventory.map(item => [item.path, item.sha256]));
  for (const relation of outline.relations) {
    const from = localTargets.get(relation?.fromLocalId), to = localTargets.get(relation?.toLocalId);
    if (!KINDS.has(relation.kind) || !Array.isArray(relation.evidence) || !relation.evidence.length ||
      relation.evidence.length > 8 || relation.evidence.some(ref => inventory.get(ref?.path) !== ref.digest))
      throw new TypeError("Invalid implementation relation.");
    if (!from && !to) continue;
    if (!from || !to) throw new TypeError("Unresolved implementation relation closure.");
    const tuple = `${from}\0${to}\0${relation.kind}`;
    if (desiredLinks.has(tuple)) throw new TypeError("Duplicate implementation relation.");
    desiredLinks.add(tuple);
    const fromDecision = matched.decisions.find(item => item.localId === relation.fromLocalId);
    const exists = existingLinks.some(link => link.from.id === from && link.to.id === to && link.label === relation.kind);
    if (!exists) {
      const toDecision = matched.decisions.find(item => item.localId === relation.toLocalId);
      if (command === "add-missing" && fromDecision.action === "MATCH" && toDecision.action === "MATCH") continue;
      const attachLocalId = command === "add-missing" && fromDecision.action === "MATCH" && toDecision.action === "CREATE"
        ? relation.toLocalId : relation.fromLocalId;
      if (command === "add-missing" && fromDecision.action !== "CREATE" && attachLocalId === relation.fromLocalId)
        throw new TypeError("Add-missing cannot add a connection between existing targets.");
      if (fromDecision.action === "MATCH" && attachLocalId === relation.fromLocalId) changedSources.add(relation.fromLocalId);
      newLinks.push({attachLocalId, mutation: {kind: "put-connection",
        connectionId: connectionId(from, to, relation.kind), from, to, relation: relation.kind}});
    }
  }
  for (const link of existingLinks) {
    const fromDecision = matched.decisions.find(item => item.targetCapsuleId === link.from.id && item.action === "MATCH");
    if (fromDecision && !desiredLinks.has(`${link.from.id}\0${link.to.id}\0${link.label || ""}`) && command !== "add-missing") {
      if (matched.unmatchedPrior.includes(link.to.id) && !provenAbsentIds.has(link.to.id))
        throw new TypeError("Uncertain relation target cannot be disconnected.");
      changedSources.add(fromDecision.localId);
      removedLinks.push({fromLocalId: fromDecision.localId, mutation: {kind: "remove-connection", connectionId: link.id}});
    }
  }
  const byLocalId = new Map(outline.mechanisms.map(item => [item.localId, item]));
  if (byLocalId.size !== outline.mechanisms.length) throw new TypeError("Duplicate outline mechanism.");
  const prior = new Map(technicalSnapshot.capsules.map(item => [item.capsuleId, item]));
  const operations = [], entries = [], draftContents = {};
  const projected = structuredClone(technicalSnapshot.semanticProjection);
  const bodyDigests = new Map(technicalSnapshot.capsules.map(item => [item.capsuleId, item.bodyDigest]));
  const creates = matched.decisions.filter(item => item.action === "CREATE").map(item => byLocalId.get(item.localId));
  for (let left = 0; left < creates.length; left += 1) for (let right = left + 1; right < creates.length; right += 1) {
    if (scorePair({...creates[left], relations: []}, {...creates[right], relations: []}, {citedEvidence: true}).total >= 0.84) throw new TypeError("Planned creates may duplicate coverage.");
  }
  const identities = new Set(technicalSnapshot.capsules.map(item => item.mechanismId));
  for (const decision of matched.decisions) {
    const mechanism = byLocalId.get(decision.localId);
    if (!mechanism) throw new TypeError("Match decision has no outline mechanism.");
    const old = decision.targetCapsuleId ? prior.get(decision.targetCapsuleId) : null;
    let action = decision.action === "MATCH" ? "NO_CHANGE" : decision.action;
    const suffix = sha256(`${sessionId}\0${input.code.fingerprint}\0${mechanism.localId}`).slice(0, 24);
    const capsuleId = old?.capsuleId || (action === "CREATE" ? `technical_${suffix}` : null);
    const mechanismId = old?.mechanismId || (action === "CREATE" ? `imm_${suffix}` : null);
    const opId = operationId(sessionId, `mechanism:${mechanism.localId}`);
    let mutations = [], writeAllowed = false;
    if (decision.action === "MATCH" && command !== "add-missing") {
      const candidate = buildTechnicalDraft({capsuleId, mechanismId, operationId: opId, sessionId, objectVersion: old.objectVersion + 1, checkedAt, mechanism, mechanisms: outline.mechanisms,
        relations: outline.relations.filter(relation => relation.fromLocalId === mechanism.localId)});
      const previousRefs = technicalSnapshot.bodies.get(capsuleId).content.implementationMap.evidenceRefs;
      const previousEvidenceDigest = canonicalDigest(previousRefs);
      if (command === "rebuild" || changedSources.has(mechanism.localId) || candidate.markdown !== technicalSnapshot.markdown.get(capsuleId) || candidate.body.content.implementationMap.evidenceDigest !== previousEvidenceDigest) action = "UPDATE";
    }
    if (action === "CREATE" || action === "UPDATE") {
      if (action === "CREATE") {
        if (identities.has(mechanismId) || projected.capsules[capsuleId]) throw new TypeError("New technical identity collides with current graph.");
        identities.add(mechanismId);
      }
      const objectVersion = action === "CREATE" ? 1 : old.objectVersion + 1;
      const draft = buildTechnicalDraft({capsuleId, mechanismId, operationId: opId, sessionId, objectVersion, checkedAt, mechanism, mechanisms: outline.mechanisms,
        relations: outline.relations.filter(relation => relation.fromLocalId === mechanism.localId)});
      const bodyDraftId = `body_${suffix}`, documentDraftId = `document_${suffix}`;
      draftContents[bodyDraftId] = draft.bodyBytes; draftContents[documentDraftId] = draft.markdown;
      entries.push(draftEntry(bodyDraftId, "capsule-body", "application/json", draft.bodyBytes), draftEntry(documentDraftId, "technical-document", "text/markdown", draft.markdown));
      mutations = action === "CREATE"
        ? [{kind: "create-capsule", capsuleId, mechanismId, bodyDraftId, documentDraftId, placementId: `place_${suffix}`}]
        : [{kind: "replace-capsule", capsuleId, expectedObjectVersion: old.objectVersion, expectedDocumentDigest: old.documentDigest, bodyDraftId, documentDraftId}];
      writeAllowed = true;
      projected.capsules[capsuleId] = {objectVersion, groupIds: action === "CREATE" ? [] : [...projected.capsules[capsuleId].groupIds]};
      projected.documents.entries[`${capsuleId}:capsule-doc-technical`] = {sha256: draft.documentDigest};
      bodyDigests.set(capsuleId, draft.bodyDigest);
      if (action === "CREATE") projected.spaces.implementation.capsuleIds.push(capsuleId);
    }
    operations.push({operationId: opId, action, localMechanismId: mechanism.localId, mechanismId, targetCapsuleId: capsuleId, transitionId: null, scores: null, evidence: mechanism.evidence,
      grounds: action === "ATTENTION" ? `Механизм ${mechanism.localId}: связь или соответствие не подтверждены.` : grounds(action),
      diagnostics: [], dependencies: [], mutations, writeAllowed});
  }
  for (const {fromLocalId, mutation} of removedLinks) {
    const operation = operations.find(item => item.localMechanismId === fromLocalId);
    if (operation?.action !== "UPDATE") throw new TypeError("Removed relation source is not an updated capsule.");
    operation.mutations.push(mutation);
    projected.connections = projected.connections.filter(link => link.id !== mutation.connectionId);
    projected.spaces.implementation.connectionIds = projected.spaces.implementation.connectionIds.filter(id => id !== mutation.connectionId);
  }
  for (const {attachLocalId, mutation} of newLinks) {
    const operation = operations.find(item => item.localMechanismId === attachLocalId);
    if (!operation || !["CREATE", "UPDATE"].includes(operation.action)) throw new TypeError("New relation has no writable technical target.");
    operation.mutations.push(mutation);
    projected.connections.push(connectionFor(mutation));
    projected.spaces.implementation.connectionIds.push(mutation.connectionId);
  }
  projected.spaces.implementation.connectionIds.sort();
  const removeDecisions = {}, removePaths = new Set(), removalProofs = new Map();
  for (const capsuleId of matched.unmatchedPrior) {
    const old = prior.get(capsuleId), priorFields = prepared.prior.find(item => item.capsuleId === capsuleId);
    const candidateKey = `presence_${sha256(`${sessionId}\0${capsuleId}`).slice(0, 24)}`;
    const presencePasses = presencePassesByCapsuleId.get(capsuleId) || [];
    const proof = matched.retainPriorIds.has(capsuleId)
      ? {removeAllowed: false, reason: "relation-ambiguous"}
      : assessAbsentMechanism({command, prior: priorFields, outline, codeSnapshot, candidateKey, presencePasses, profile});
    removalProofs.set(capsuleId, {proof, candidateKey, presencePasses});
  }
  const removable = new Set(matched.unmatchedPrior.filter(capsuleId => provenAbsentIds.has(capsuleId) &&
    removalProofs.get(capsuleId).proof.removeAllowed &&
    !projected.groupConnections.some(link => link.from.id === capsuleId || link.to.id === capsuleId)));
  const confirmedTargets = new Set(matched.decisions.filter(item => item.action === "MATCH")
    .map(item => item.targetCapsuleId));
  let removalChanged;
  do {
    removalChanged = false;
    for (const capsuleId of removable) if (projected.connections.some(link =>
      (link.from.id === capsuleId || link.to.id === capsuleId) &&
      (!removable.has(link.from.id) && !confirmedTargets.has(link.from.id) ||
        !removable.has(link.to.id) && !confirmedTargets.has(link.to.id)))) {
      removable.delete(capsuleId); removalChanged = true;
    }
  } while (removalChanged);
  for (const capsuleId of matched.unmatchedPrior) {
    const old = prior.get(capsuleId);
    const {candidateKey, presencePasses} = removalProofs.get(capsuleId);
    const removing = removable.has(capsuleId);
    const action = removing ? "REMOVE" : "ATTENTION";
    const priorRefs = technicalSnapshot.bodies.get(capsuleId).content.implementationMap.evidenceRefs;
    const removedOutgoing = removing ? projected.connections.filter(link => link.from.id === capsuleId)
      .map(link => ({kind: "remove-connection", connectionId: link.id})) : [];
    operations.push({operationId: operationId(sessionId, `prior:${capsuleId}`), action, localMechanismId: null,
      mechanismId: old.mechanismId, targetCapsuleId: capsuleId, transitionId: null, scores: null,
      evidence: removing ? structuredClone(priorRefs) : [], grounds: grounds(action), diagnostics: [], dependencies: [],
      mutations: removing ? [{kind: "remove-capsule", capsuleId, removeReason: "mechanism_absent"}, ...removedOutgoing] : [], writeAllowed: removing});
    if (removing) {
      removeDecisions[capsuleId] = {candidateKey, presencePasses: structuredClone(presencePasses)};
      for (const ref of priorRefs) removePaths.add(ref.path);
      const removedConnectionIds = new Set(removedOutgoing.map(link => link.connectionId));
      projected.connections = projected.connections.filter(link => !removedConnectionIds.has(link.id));
      projected.spaces.implementation.connectionIds = projected.spaces.implementation.connectionIds.filter(id => !removedConnectionIds.has(id));
      delete projected.capsules[capsuleId];
      delete projected.documents.entries[`${capsuleId}:capsule-doc-technical`];
      projected.spaces.implementation.capsuleIds = projected.spaces.implementation.capsuleIds.filter(id => id !== capsuleId);
      bodyDigests.delete(capsuleId);
    }
  }
  const removeEvidence = Object.keys(removeDecisions).length ? {outline: structuredClone(outline), deniedCount: codeSnapshot.denied.length,
    readTexts: [...removePaths].sort().map(path => ({path, text: codeSnapshot.redactedTexts.get(path)})), decisions: removeDecisions} : null;
  projected.spaces.implementation.capsuleIds.sort();
  attachExistingDomainGroups({operations, projected, outline});
  if (command !== "add-missing") reconcileExistingDomainGroups({operations, projected, outline,
    prior: technicalSnapshot.semanticProjection, sessionId, operationId});
  const removedIds = new Set(operations.filter(item => item.action === "REMOVE")
    .map(item => item.targetCapsuleId));
  const removedGroups = new Set();
  for (const id of removedIds) {
    const previous = technicalSnapshot.semanticProjection.capsules[id];
    for (const groupId of previous?.groupIds || []) {
      if (removedGroups.has(groupId) ||
        projected.spaces.implementation.capsuleIds.some(capsuleId =>
          projected.capsules[capsuleId]?.groupIds?.includes(groupId)) ||
        projected.spaces.implementation.groupIds.some(otherId => otherId !== groupId &&
          projected.groups[otherId]?.parentGroupIds?.includes(groupId)) ||
        projected.groupConnections.some(link =>
          link.from.id === groupId || link.to.id === groupId)) continue;
      const operation = operations.find(item => item.action === "REMOVE" &&
        item.targetCapsuleId === id);
      operation.mutations.push({kind: "remove-group", groupId});
      removedGroups.add(groupId);
      delete projected.groups[groupId];
      projected.spaces.implementation.groupIds = projected.spaces.implementation.groupIds
        .filter(value => value !== groupId);
    }
  }
  const implementationDigest = implementationSemanticDigest(projected, projected.documents, bodyDigests);
  const preconditions = structuredClone(input.preconditions), plan = {command, preconditions, operations, transitions: [], diagnostics: structuredClone(outline.globalDiagnostics)};
  const draftManifest = {entries, totalBytes: entries.reduce((sum, item) => sum + item.byteLength, 0)};
  const execution = {command, preconditions, planDigest: canonicalDigest(plan), draftManifestDigest: canonicalDigest(draftManifest), applyCommandId, operationIds: operations.filter(item => item.writeAllowed).map(item => item.operationId)};
  execution.executionDigest = canonicalDigest(execution);
  const attention = operations.some(item => item.action === "ATTENTION") || plan.diagnostics.some(item => item.severity === "attention");
  const plannedStatus = command === "add-missing" ? "MISSING_CHECKED_NOT_FULLY_VERIFIED" : attention ? "CURRENT_WITH_ATTENTION" : "CURRENT";
  const certificate = execution.operationIds.length ? {status: plannedStatus, checkedAt, implementationSemanticRevision: technicalSnapshot.semanticRevision + 1, implementationDigest, codeFingerprint: input.code.fingerprint, modelCapabilityDigest, commandSettingsDigest: preconditions.commandSettingsDigest, analysisPolicyRevision: preconditions.analysisPolicyRevision} : null;
  validatePlanClosure({sessionId, plan, draftManifest, draftContents, execution, removeEvidence});
  return {sessionId, input, plan, draftManifest, draftContents, execution, certificate, plannedStatus, implementationDigest,
    ...(removeEvidence === null ? {} : {removeEvidence})};
}

module.exports = {buildExistingPlan, closeAmbiguousRelations, provenAbsenceClosure};
