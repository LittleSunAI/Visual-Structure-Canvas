"use strict";

const {canonicalDigest, canonicalJson} = require("./canonical");
const {sha256, draftEntry, buildTechnicalDraft} = require("./draft-builder");
const {scorePair} = require("./matching-policy");
const {implementationSemanticDigest} = require("./semantic-digest");
const {buildStructuralIntent} = require("./transition-selection");
const {planStructuralLinks} = require("./transition-link-policy");
const {connectionFor} = require("./graph-connections");
const {verifyTransitionProof} = require("./transition-proof");
const {supportedGroupedTransitionIntents} = require("./transition-group-policy");
const {attachExistingDomainGroups} = require("./domain-groups");
const {validatePlanClosure, validatePlanCoverage} = require("./plan-contract");

function reject(message) { throw new TypeError(`Structural planner rejected: ${message}`); }

// Structural and independent operations share one batch when their links can
// be proven from the same outline. Grouped transitions need a complete,
// single-domain replacement; unrelated groups carry through unchanged.
function buildStructuralPlan({sessionId, applyCommandId, command, outline, input,
  codeSnapshot, technicalSnapshot, prepared, selection, assessments, answers,
  unresolvedCandidateKeys = [], checkedAt, modelCapabilityDigest,
  baseClosure = null, matchDecisions = []} = {}) {
  if (!["full-update", "rebuild"].includes(command) || !Array.isArray(outline?.mechanisms) ||
    !Array.isArray(outline.relations) ||
    !Array.isArray(outline.globalDiagnostics) || outline.globalDiagnostics.length ||
    !Array.isArray(technicalSnapshot?.capsules) || !technicalSnapshot.capsules.length ||
    technicalSnapshot.sourceSchemaVersion !== 2 || !technicalSnapshot.semanticProjection ||
    !Array.isArray(selection?.selected) || !selection.selected.length ||
    !Array.isArray(assessments) || !Array.isArray(answers) ||
    !Array.isArray(unresolvedCandidateKeys) ||
    !/^ims_[A-Za-z0-9._:-]+$/u.test(sessionId) ||
    !/^imc_[A-Za-z0-9._:-]+$/u.test(applyCommandId) ||
    !/^[a-f0-9]{64}$/u.test(modelCapabilityDigest) ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(checkedAt) ||
    input?.preconditions?.codeFingerprint !== codeSnapshot?.fingerprint ||
    input.preconditions.sourceSchemaVersion !== 2 ||
    input.preconditions.implementationSemanticRevision !== technicalSnapshot.semanticRevision ||
    canonicalJson(input.implementation.capsules) !== canonicalJson(technicalSnapshot.capsules))
    reject("input is incomplete");
  const graph = technicalSnapshot.semanticProjection, space = graph.spaces?.implementation;
  const oldSelection = new Set(selection.selected.flatMap(item => item.oldCapsuleIds));
  const selectedGroups = new Set([...oldSelection].flatMap(id => graph.capsules[id]?.groupIds || []));
  if (!space || graph.groupConnections.some(link => oldSelection.has(link.from?.id) ||
    oldSelection.has(link.to?.id) || selectedGroups.has(link.from?.id) ||
    selectedGroups.has(link.to?.id)) ||
    space.connectionIds.length !== graph.connections.length + graph.groupConnections.length ||
    [...graph.connections, ...graph.groupConnections].some(link => !space.connectionIds.includes(link.id)))
    reject("graph needs relation or group redirection");
  const intents = buildStructuralIntent({selection, assessments, prepared});
  if (!supportedGroupedTransitionIntents({intents, outline, graph}))
    reject("transition target needs group redirection");
  const plannedLinks = planStructuralLinks({intents, outline,
    graph, matchDecisions, prepared, sessionId, codeFingerprint: input.code.fingerprint});
  const oldIds = intents.flatMap(item => item.oldTargets.map(target => target.capsuleId));
  const localIds = intents.flatMap(item => item.newMechanisms.map(mechanism => mechanism.localMechanismId));
  if (!baseClosure && (new Set(oldIds).size !== technicalSnapshot.capsules.length ||
    new Set(localIds).size !== outline.mechanisms.length ||
    technicalSnapshot.capsules.some(item => !oldIds.includes(item.capsuleId)) ||
    outline.mechanisms.some(item => !localIds.includes(item.localId))))
    reject("structural transition does not cover the full graph");
  if (baseClosure && (baseClosure.sessionId !== sessionId ||
    canonicalJson(baseClosure.input) !== canonicalJson(input) ||
    baseClosure.plan?.command !== command || baseClosure.plan.transitions.length ||
    canonicalJson(baseClosure.plan.preconditions) !== canonicalJson(input.preconditions)))
    reject("ordinary plan does not share the pinned inputs");
  const byLocal = new Map(outline.mechanisms.map(item => [item.localId, item]));
  for (let left = 0; left < outline.mechanisms.length; left += 1)
    for (let right = left + 1; right < outline.mechanisms.length; right += 1)
      if (scorePair({...outline.mechanisms[left], relations: []},
        {...outline.mechanisms[right], relations: []}, {citedEvidence: true}).total >= 0.84)
        reject("replacement mechanisms duplicate coverage");
  const prior = new Map(technicalSnapshot.capsules.map(item => [item.capsuleId, item]));
  const operations = [], transitions = [], entries = [], draftContents = {};
  const projected = structuredClone(graph);
  const bodyDigests = new Map(technicalSnapshot.capsules.map(item => [item.capsuleId, item.bodyDigest]));
  if (baseClosure) {
    const pendingGroups = [];
    const oldSet = new Set(oldIds), localSet = new Set(localIds);
    const unchangedNeighbors = new Map(), unchangedTargetIds = new Set();
    const linkedUpdates = new Map(), linkedTargetIds = new Set();
    const changedSources = new Map((plannedLinks.externalChangedSources || [])
      .map(item => [item.localId, item.capsuleId]));
    for (const decision of matchDecisions) {
      if (decision.action !== "MATCH" || localSet.has(decision.localId) ||
        oldSet.has(decision.targetCapsuleId)) continue;
      const group = prepared.grouped.get(decision.localId);
      const identities = group?.candidates?.filter(item => item.scores?.identity === 1);
      const old = prior.get(decision.targetCapsuleId);
      const localOperation = baseClosure.plan.operations.find(item =>
        item.localMechanismId === decision.localId);
      const priorOperation = baseClosure.plan.operations.find(item =>
        item.localMechanismId === null && item.targetCapsuleId === decision.targetCapsuleId);
      if (group?.blocked || identities?.length !== 1 ||
        identities[0].targetCapsuleId !== decision.targetCapsuleId ||
        !old || localOperation?.action !== "ATTENTION" ||
        priorOperation?.action !== "ATTENTION") continue;
      const draft = buildTechnicalDraft({capsuleId: old.capsuleId,
        mechanismId: old.mechanismId, operationId: localOperation.operationId,
        sessionId, objectVersion: old.objectVersion + 1, checkedAt,
        mechanism: group.mechanism, mechanisms: outline.mechanisms,
        relations: outline.relations.filter(item => item.fromLocalId === decision.localId)});
      const current = technicalSnapshot.bodies.get(old.capsuleId)?.content?.implementationMap;
      if (changedSources.get(decision.localId) === old.capsuleId) {
        const suffix = sha256(`${sessionId}\0${old.capsuleId}`).slice(0, 24);
        const bodyDraftId = `body_${suffix}`, documentDraftId = `document_${suffix}`;
        draftContents[bodyDraftId] = draft.bodyBytes;
        draftContents[documentDraftId] = draft.markdown;
        entries.push(draftEntry(bodyDraftId, "capsule-body", "application/json", draft.bodyBytes),
          draftEntry(documentDraftId, "technical-document", "text/markdown", draft.markdown));
        linkedUpdates.set(decision.localId, {...localOperation, action: "UPDATE",
          mechanismId: old.mechanismId, targetCapsuleId: old.capsuleId,
          evidence: group.mechanism.evidence,
          grounds: "Связь подтверждённого механизма перенаправлена на структурную замену",
          writeAllowed: true,
          mutations: [{kind: "replace-capsule", capsuleId: old.capsuleId,
            expectedObjectVersion: old.objectVersion,
            expectedDocumentDigest: old.documentDigest, bodyDraftId, documentDraftId}]});
        linkedTargetIds.add(old.capsuleId);
        projected.capsules[old.capsuleId] = {...projected.capsules[old.capsuleId],
          objectVersion: old.objectVersion + 1};
        projected.documents.entries[`${old.capsuleId}:capsule-doc-technical`] =
          {sha256: draft.documentDigest};
        bodyDigests.set(old.capsuleId, draft.bodyDigest);
        continue;
      }
      if (draft.markdown !== technicalSnapshot.markdown.get(old.capsuleId) ||
        draft.body.content.implementationMap.evidenceDigest !== current?.evidenceDigest)
        continue;
      unchangedNeighbors.set(decision.localId, {...localOperation,
        action: "NO_CHANGE", mechanismId: old.mechanismId,
        targetCapsuleId: old.capsuleId, evidence: group.mechanism.evidence,
        grounds: "Содержание и основания в коде подтверждены без изменений"});
      unchangedTargetIds.add(old.capsuleId);
    }
    for (const operation of baseClosure.plan.operations) {
      if (linkedUpdates.has(operation.localMechanismId)) {
        operations.push(linkedUpdates.get(operation.localMechanismId));
        continue;
      }
      if (unchangedNeighbors.has(operation.localMechanismId)) {
        operations.push(unchangedNeighbors.get(operation.localMechanismId));
        continue;
      }
      if (operation.localMechanismId === null &&
        (unchangedTargetIds.has(operation.targetCapsuleId) ||
          linkedTargetIds.has(operation.targetCapsuleId))) continue;
      if (oldSet.has(operation.targetCapsuleId) || localSet.has(operation.localMechanismId)) {
        if (operation.action !== "ATTENTION" || operation.writeAllowed || operation.mutations.length)
          reject("ordinary plan writes inside a structural transition");
        continue;
      }
      if (operation.action === "GRAPH_UPDATE") {
        for (const mutation of operation.mutations) {
          if (!["put-group", "remove-group"].includes(mutation.kind) ||
            oldIds.some(id => graph.capsules[id]?.groupIds?.includes(mutation.groupId)) ||
            operation.dependencies.some(id => oldSet.has(baseClosure.plan.operations.find(item =>
              item.operationId === id)?.targetCapsuleId)))
            reject("graph update shares a structural dependency");
          if (mutation.kind === "put-group") {
            const members = new Set(mutation.memberCapsuleIds);
            for (const [id, capsule] of Object.entries(projected.capsules)) {
              const groups = new Set(capsule.groupIds);
              if (members.has(id)) groups.add(mutation.groupId); else groups.delete(mutation.groupId);
              capsule.groupIds = [...groups].sort();
            }
          } else {
            delete projected.groups[mutation.groupId];
            projected.spaces.implementation.groupIds = projected.spaces.implementation.groupIds
              .filter(id => id !== mutation.groupId);
            for (const capsule of Object.values(projected.capsules))
              capsule.groupIds = capsule.groupIds.filter(id => id !== mutation.groupId);
          }
        }
        operations.push(structuredClone(operation));
        continue;
      }
      if (operation.transitionId !== null || operation.mutations.some(item =>
        item.kind === "put-connection" || item.kind === "remove-connection" ||
        item.kind === "remove-group" || item.kind === "put-group" && operation.action !== "CREATE"))
        reject("ordinary plan has graph mutations outside this unlinked scope");
      operations.push(structuredClone(operation));
      pendingGroups.push(...operation.mutations.filter(item => item.kind === "put-group"));
      if (!operation.writeAllowed) continue;
      const capsuleId = operation.targetCapsuleId;
      if (operation.action === "REMOVE") {
        delete projected.capsules[capsuleId];
        delete projected.documents.entries[`${capsuleId}:capsule-doc-technical`];
        projected.spaces.implementation.capsuleIds = projected.spaces.implementation.capsuleIds
          .filter(id => id !== capsuleId);
        for (const mutation of operation.mutations.slice(1).filter(item =>
          item.kind === "remove-group")) {
          if (!projected.spaces.implementation.groupIds.includes(mutation.groupId))
            reject("ordinary group removal is absent from the pinned graph");
          delete projected.groups[mutation.groupId];
          projected.spaces.implementation.groupIds = projected.spaces.implementation.groupIds
            .filter(id => id !== mutation.groupId);
        }
        bodyDigests.delete(capsuleId);
      } else if (["CREATE", "UPDATE"].includes(operation.action)) {
        const mutation = operation.mutations[0];
        const body = baseClosure.draftManifest.entries.find(item => item.draftId === mutation.bodyDraftId);
        const document = baseClosure.draftManifest.entries.find(item => item.draftId === mutation.documentDraftId);
        if (!body || !document) reject("ordinary plan lacks a mandatory draft");
        projected.capsules[capsuleId] = operation.action === "CREATE"
          ? {objectVersion: 1, groupIds: []}
          : {...projected.capsules[capsuleId], objectVersion: mutation.expectedObjectVersion + 1};
        projected.documents.entries[`${capsuleId}:capsule-doc-technical`] = {sha256: document.sha256};
        bodyDigests.set(capsuleId, body.sha256);
        if (operation.action === "CREATE") projected.spaces.implementation.capsuleIds.push(capsuleId);
      } else reject("ordinary plan contains an unsupported action");
    }
    entries.push(...structuredClone(baseClosure.draftManifest.entries));
    Object.assign(draftContents, structuredClone(baseClosure.draftContents));
    const ordinaryCreates = new Set(baseClosure.plan.operations.filter(item => item.action === "CREATE")
      .map(item => item.targetCapsuleId));
    for (const mutation of pendingGroups) {
      if (!projected.spaces.implementation.groupIds.includes(mutation.groupId))
        reject("ordinary group is absent from the pinned graph");
      for (const id of mutation.memberCapsuleIds) {
        const capsule = projected.capsules[id];
        if (!capsule || !ordinaryCreates.has(id) && !capsule.groupIds.includes(mutation.groupId))
          reject("ordinary group changes existing membership");
        if (ordinaryCreates.has(id)) capsule.groupIds = [...new Set([
          ...capsule.groupIds, mutation.groupId])].sort();
      }
    }
  }
  for (const intent of intents) {
    const operationIds = [];
    const makeDraft = (localId, capsuleId, mechanismId, objectVersion, opId) => {
      const mechanism = byLocal.get(localId);
      if (!mechanism) reject("missing current mechanism");
      const suffix = sha256(`${sessionId}\0${capsuleId}`).slice(0, 24);
      const bodyDraftId = `body_${suffix}`, documentDraftId = `document_${suffix}`;
      const draft = buildTechnicalDraft({capsuleId, mechanismId, operationId: opId,
        sessionId, objectVersion, checkedAt, mechanism, mechanisms: outline.mechanisms,
        relations: outline.relations.filter(item => item.fromLocalId === localId)});
      draftContents[bodyDraftId] = draft.bodyBytes;
      draftContents[documentDraftId] = draft.markdown;
      entries.push(draftEntry(bodyDraftId, "capsule-body", "application/json", draft.bodyBytes),
        draftEntry(documentDraftId, "technical-document", "text/markdown", draft.markdown));
      projected.capsules[capsuleId] = objectVersion === 1
        ? {objectVersion, groupIds: []}
        : {...projected.capsules[capsuleId], objectVersion};
      projected.documents.entries[`${capsuleId}:capsule-doc-technical`] = {sha256: draft.documentDigest};
      bodyDigests.set(capsuleId, draft.bodyDigest);
      return {bodyDraftId, documentDraftId};
    };
    for (const target of intent.oldTargets) {
      const old = prior.get(target.capsuleId);
      const opId = `imo_${sha256(`${sessionId}\0old\0${target.capsuleId}`).slice(0, 24)}`;
      const evidence = technicalSnapshot.bodies.get(target.capsuleId)?.content?.implementationMap?.evidenceRefs;
      if (!old || !Array.isArray(evidence)) reject("old technical body is unavailable");
      const localId = intent.continuing?.capsuleId === target.capsuleId
        ? intent.continuing.localMechanismId : null;
      let mutations;
      if (localId) {
        const draftIds = makeDraft(localId, target.capsuleId, target.mechanismId,
          old.objectVersion + 1, opId);
        mutations = [{kind: "replace-capsule", capsuleId: target.capsuleId,
          expectedObjectVersion: old.objectVersion, expectedDocumentDigest: old.documentDigest,
          ...draftIds}];
      } else {
        mutations = [{kind: "remove-capsule", capsuleId: target.capsuleId,
          removeReason: "structural_replacement"}];
        delete projected.capsules[target.capsuleId];
        delete projected.documents.entries[`${target.capsuleId}:capsule-doc-technical`];
        bodyDigests.delete(target.capsuleId);
        projected.spaces.implementation.capsuleIds = projected.spaces.implementation.capsuleIds
          .filter(id => id !== target.capsuleId);
      }
      operations.push({operationId: opId, action: localId ? "UPDATE" : "REMOVE",
        localMechanismId: localId, mechanismId: target.mechanismId,
        targetCapsuleId: target.capsuleId, transitionId: intent.transitionId,
        scores: null, evidence: localId ? byLocal.get(localId).evidence : evidence,
        grounds: "Подтверждена структурная замена механизма по коду", diagnostics: [], dependencies: [],
        mutations, writeAllowed: true});
      operationIds.push(opId);
    }
    for (const mechanism of intent.newMechanisms) {
      if (mechanism.action === "UPDATE") continue;
      const suffix = sha256(`${sessionId}\0${input.code.fingerprint}\0${mechanism.localMechanismId}`).slice(0, 24);
      const capsuleId = `technical_${suffix}`, mechanismId = `imm_${suffix}`;
      const opId = `imo_${sha256(`${sessionId}\0new\0${mechanism.localMechanismId}`).slice(0, 24)}`;
      const draftIds = makeDraft(mechanism.localMechanismId, capsuleId, mechanismId, 1, opId);
      projected.spaces.implementation.capsuleIds.push(capsuleId);
      operations.push({operationId: opId, action: "CREATE",
        localMechanismId: mechanism.localMechanismId, mechanismId,
        targetCapsuleId: capsuleId, transitionId: intent.transitionId,
        scores: null, evidence: byLocal.get(mechanism.localMechanismId).evidence,
        grounds: "Подтверждена структурная замена механизма по коду", diagnostics: [], dependencies: [],
        mutations: [{kind: "create-capsule", capsuleId, mechanismId, ...draftIds,
          placementId: `place_${suffix}`}], writeAllowed: true});
      operationIds.push(opId);
    }
    const assessment = assessments.find(item => item.candidateKey === intent.transitionId);
    transitions.push({transitionId: intent.transitionId, kind: intent.kind,
      oldCapsuleIds: intent.oldTargets.map(item => item.capsuleId),
      newLocalMechanismIds: intent.newMechanisms.map(item => item.localMechanismId),
      continuingMechanismId: intent.continuing
        ? prior.get(intent.continuing.capsuleId).mechanismId : null,
      coverage: 1, score: assessment.score, margin: assessment.margin, operationIds});
  }
  for (const link of plannedLinks.detaches) {
    const source = operations.find(item => item.targetCapsuleId === link.from.id);
    if (!source ||
      source.action !== "REMOVE" && source.action !== "UPDATE")
      reject("graph needs external relation redirection");
    source.mutations.push({kind: "remove-connection", connectionId: link.id});
    projected.connections = projected.connections.filter(item => item.id !== link.id);
    projected.spaces.implementation.connectionIds = projected.spaces.implementation.connectionIds
      .filter(id => id !== link.id);
  }
  for (const mutation of plannedLinks.additions) {
    const source = operations.find(item => item.targetCapsuleId === mutation.from &&
      (item.transitionId !== null || (plannedLinks.externalChangedSources || [])
        .some(external => external.capsuleId === mutation.from)));
    if (!source || !["CREATE", "UPDATE"].includes(source.action))
      reject("new relation source is not a writable transition target");
    source.mutations.push(mutation);
    projected.connections.push(connectionFor(mutation));
    projected.spaces.implementation.connectionIds.push(mutation.connectionId);
  }
  projected.spaces.implementation.capsuleIds.sort();
  projected.spaces.implementation.connectionIds.sort();
  for (const operation of operations) if (operation.action === "CREATE")
    operation.mutations = operation.mutations.filter(item => item.kind !== "put-group");
  attachExistingDomainGroups({operations, projected, outline});
  const implementationDigest = implementationSemanticDigest(projected, projected.documents, bodyDigests);
  const preconditions = structuredClone(input.preconditions);
  const plan = {command, preconditions, operations, transitions,
    diagnostics: baseClosure ? structuredClone(baseClosure.plan.diagnostics) : []};
  const draftManifest = {entries, totalBytes: entries.reduce((sum, item) => sum + item.byteLength, 0)};
  const execution = {command, preconditions, planDigest: canonicalDigest(plan),
    draftManifestDigest: canonicalDigest(draftManifest), applyCommandId,
    operationIds: operations.filter(item => item.writeAllowed).map(item => item.operationId)};
  execution.executionDigest = canonicalDigest(execution);
  const plannedStatus = plan.diagnostics.some(item => item.severity === "attention") ||
    operations.some(item => item.action === "ATTENTION") ? "CURRENT_WITH_ATTENTION" : "CURRENT";
  const certificate = {status: plannedStatus, checkedAt,
    implementationSemanticRevision: technicalSnapshot.semanticRevision + 1,
    implementationDigest, codeFingerprint: input.code.fingerprint,
    modelCapabilityDigest, commandSettingsDigest: preconditions.commandSettingsDigest,
    analysisPolicyRevision: preconditions.analysisPolicyRevision};
  const transitionEvidence = {outline: structuredClone(outline), answers: structuredClone(answers),
    unresolvedCandidateKeys: [...unresolvedCandidateKeys], deniedCount: codeSnapshot.denied.length,
    profile: codeSnapshot.profile};
  const closure = {sessionId, input, plan, draftManifest, draftContents,
    execution, certificate, transitionEvidence, plannedStatus, implementationDigest,
    ...(baseClosure?.removeEvidence ? {removeEvidence: baseClosure.removeEvidence} : {})};
  validatePlanClosure(closure);
  validatePlanCoverage(plan, input);
  verifyTransitionProof({sessionId, plan, prepared, outline, codeSnapshot,
    answers, unresolvedCandidateKeys, profile: codeSnapshot.profile});
  return closure;
}

module.exports = {buildStructuralPlan};
