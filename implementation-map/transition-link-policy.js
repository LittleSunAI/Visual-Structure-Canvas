"use strict";

const {sha256} = require("./draft-builder");
const {connectionId} = require("./graph-connections");

function reject(message) { throw new TypeError(`Structural links rejected: ${message}`); }

// An external source may redirect an incoming link only with unique identity
// proof and a replacement target in the same transition.
function planStructuralLinks({intents, outline, graph, matchDecisions = [],
  prepared, sessionId, codeFingerprint} = {}) {
  if (!Array.isArray(intents) || !Array.isArray(outline?.relations) ||
    !Array.isArray(graph?.connections) || !Array.isArray(graph?.spaces?.implementation?.connectionIds) ||
    !Array.isArray(matchDecisions)) reject("incomplete graph");
  const oldTransition = new Map(), removed = new Set(), byLocal = new Map();
  const structuralSources = new Set(), finalTransition = new Map();
  const selectedLocal = new Set();
  for (const intent of intents) {
    for (const target of intent.oldTargets) {
      if (oldTransition.has(target.capsuleId)) reject("overlapping old targets");
      oldTransition.set(target.capsuleId, intent.transitionId);
      if (target.action === "REMOVE") removed.add(target.capsuleId);
    }
    if (intent.continuing) {
      byLocal.set(intent.continuing.localMechanismId, intent.continuing.capsuleId);
      selectedLocal.add(intent.continuing.localMechanismId);
      structuralSources.add(intent.continuing.capsuleId);
      finalTransition.set(intent.continuing.capsuleId, intent.transitionId);
    }
    for (const mechanism of intent.newMechanisms || []) if (mechanism.action === "CREATE") {
      if (typeof sessionId !== "string" || typeof codeFingerprint !== "string")
        reject("new target identity is unavailable");
      const id = `technical_${sha256(`${sessionId}\0${codeFingerprint}\0${mechanism.localMechanismId}`).slice(0, 24)}`;
      byLocal.set(mechanism.localMechanismId, id);
      structuralSources.add(id);
      finalTransition.set(id, intent.transitionId);
    }
    for (const mechanism of intent.newMechanisms || []) selectedLocal.add(mechanism.localMechanismId);
  }
  const externalNeeded = new Set();
  for (const relation of outline.relations) {
    if (selectedLocal.has(relation.fromLocalId) && !selectedLocal.has(relation.toLocalId))
      externalNeeded.add(relation.toLocalId);
    if (selectedLocal.has(relation.toLocalId) && !selectedLocal.has(relation.fromLocalId))
      externalNeeded.add(relation.fromLocalId);
  }
  for (const link of graph.connections) if (oldTransition.has(link.to?.id) &&
    !oldTransition.has(link.from?.id)) {
    const decision = matchDecisions.find(item => item.action === "MATCH" &&
      item.targetCapsuleId === link.from.id);
    if (decision) externalNeeded.add(decision.localId);
  }
  const externalLocal = new Map();
  for (const decision of matchDecisions) if (decision.action === "MATCH" &&
    externalNeeded.has(decision.localId) &&
    !byLocal.has(decision.localId) && !oldTransition.has(decision.targetCapsuleId)) {
    const group = prepared?.grouped?.get(decision.localId);
    const identities = group?.candidates?.filter(item => item.scores?.identity === 1);
    if (group?.blocked || identities?.length !== 1 ||
      identities[0].targetCapsuleId !== decision.targetCapsuleId)
      reject("external endpoint lacks unique prior identity");
    byLocal.set(decision.localId, decision.targetCapsuleId);
    externalLocal.set(decision.targetCapsuleId, decision.localId);
  }
  const desired = new Map();
  for (const relation of outline.relations) {
    if (!selectedLocal.has(relation.fromLocalId) && !selectedLocal.has(relation.toLocalId)) continue;
    const from = byLocal.get(relation.fromLocalId), to = byLocal.get(relation.toLocalId);
    if (!from || !to) reject("relation needs a new or unconfirmed target");
    const tuple = `${from}\0${to}\0${relation.kind}`;
    if (desired.has(tuple)) reject("duplicate relation");
    desired.set(tuple, {from, to, relation: relation.kind});
  }
  const membership = graph.spaces.implementation.connectionIds;
  if (membership.length !== graph.connections.length + (graph.groupConnections?.length || 0) ||
    new Set(membership).size !== membership.length) reject("connection membership differs from graph");
  const detaches = [], incoming = [];
  for (const link of graph.connections) {
    if (!membership.includes(link.id)) reject("connection is outside implementation");
    const from = link.from?.id, to = link.to?.id;
    if (!oldTransition.has(from) && !oldTransition.has(to)) continue;
    const tuple = `${from}\0${to}\0${link.label}`;
    if (!removed.has(from) && !removed.has(to) && desired.delete(tuple)) continue;
    if (!oldTransition.has(from)) {
      if (!externalLocal.has(from) || !removed.has(to))
        reject("changed link source is outside transition");
      incoming.push(link);
    }
    detaches.push(link);
  }
  const additions = [];
  for (const relation of desired.values()) {
    if (!structuralSources.has(relation.from)) {
      if (!externalLocal.has(relation.from) ||
        !incoming.some(link => link.from.id === relation.from &&
          link.label === relation.relation &&
          oldTransition.get(link.to.id) === finalTransition.get(relation.to)))
        reject("new link source is outside transition");
    }
    additions.push({kind: "put-connection", from: relation.from, to: relation.to,
      relation: relation.relation,
      connectionId: connectionId(relation.from, relation.to, relation.relation)});
  }
  for (const link of detaches) if (removed.has(link.from.id) &&
    oldTransition.get(link.from.id) !== oldTransition.get(link.to.id) &&
    !additions.some(item => item.to === link.to.id))
    reject("removed source loses an external relation without a replacement");
  const unmatchedAdditions = additions.filter(item => externalLocal.has(item.from));
  for (const link of incoming) {
    const index = unmatchedAdditions.findIndex(item => item.from === link.from.id &&
      item.relation === link.label &&
      finalTransition.get(item.to) === oldTransition.get(link.to.id));
    if (index < 0) reject("incoming link loses its replacement target");
    unmatchedAdditions.splice(index, 1);
  }
  if (unmatchedAdditions.length) reject("external source invents a new transition link");
  const externalChangedSources = [...new Set(incoming.map(link => link.from.id))]
    .map(id => ({capsuleId: id, localId: externalLocal.get(id)}));
  return externalChangedSources.length ? {detaches, additions, externalChangedSources} :
    {detaches, additions};
}

module.exports = {planStructuralLinks};
