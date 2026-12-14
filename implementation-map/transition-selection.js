"use strict";

const {continuingIdentity} = require("./transition-assessment");
const {canonicalJson} = require("./canonical");

function structuralComponents(clusters, outline = null, graph = null) {
  const neighbors = new Map(clusters.map(cluster => [cluster.candidateKey, new Set()]));
  const connect = (left, right) => {
    if (!left || !right || left === right) return;
    neighbors.get(left)?.add(right); neighbors.get(right)?.add(left);
  };
  const oldOwner = new Map(), localOwner = new Map(), groupOwner = new Map();
  for (const cluster of clusters) {
    for (const id of cluster.oldCapsuleIds) {
      connect(oldOwner.get(id), cluster.candidateKey); oldOwner.set(id, cluster.candidateKey);
      for (const groupId of graph?.capsules?.[id]?.groupIds || []) {
        connect(groupOwner.get(groupId), cluster.candidateKey);
        groupOwner.set(groupId, cluster.candidateKey);
      }
    }
    for (const id of cluster.newLocalMechanismIds) {
      connect(localOwner.get(id), cluster.candidateKey); localOwner.set(id, cluster.candidateKey);
    }
  }
  for (const relation of outline?.relations || [])
    connect(localOwner.get(relation.fromLocalId), localOwner.get(relation.toLocalId));
  for (const link of graph?.connections || [])
    connect(oldOwner.get(link.from?.id), oldOwner.get(link.to?.id));
  const visited = new Set(), components = [];
  for (const cluster of clusters) {
    if (visited.has(cluster.candidateKey)) continue;
    const component = [], pending = [cluster.candidateKey];
    while (pending.length) {
      const id = pending.pop();
      if (visited.has(id)) continue;
      visited.add(id); component.push(id);
      pending.push(...neighbors.get(id));
    }
    components.push(component.sort());
  }
  return components.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
}

function selectStructuralTransitions({clusters, assessments, decisions, outline = null, graph = null} = {}) {
  if (!Array.isArray(clusters) || !Array.isArray(assessments) || !Array.isArray(decisions) ||
    assessments.length !== clusters.length) throw new TypeError("Invalid structural selection inputs.");
  const assessed = new Map(assessments.map(item => [item.candidateKey, item]));
  if (assessed.size !== assessments.length) throw new TypeError("Duplicate structural assessment.");
  const byLocal = new Map(decisions.map(item => [item.localId, item]));
  if (byLocal.size !== decisions.length) throw new TypeError("Duplicate structural match decision.");
  const blocked = new Set();
  for (let index = 0; index < clusters.length; index += 1) {
    const cluster = clusters[index], assessment = assessed.get(cluster.candidateKey);
    if (!assessment || !["PROVEN", "ATTENTION"].includes(assessment.status) ||
      assessment.kind !== cluster.kind || !Array.isArray(cluster.oldCapsuleIds) ||
      !Array.isArray(cluster.newLocalMechanismIds) ||
      cluster.newLocalMechanismIds.some(id => !byLocal.has(id)))
      throw new TypeError("Incomplete structural assessment.");
    const old = new Set(cluster.oldCapsuleIds), current = new Set(cluster.newLocalMechanismIds);
    if (old.size !== cluster.oldCapsuleIds.length || current.size !== cluster.newLocalMechanismIds.length)
      throw new TypeError("Duplicate structural member.");
    for (let otherIndex = 0; otherIndex < index; otherIndex += 1) {
      const other = clusters[otherIndex];
      if (other.oldCapsuleIds.some(id => old.has(id)) || other.newLocalMechanismIds.some(id => current.has(id))) {
        blocked.add(cluster.candidateKey);
        blocked.add(other.candidateKey);
      }
    }
    for (const decision of decisions) {
      if (decision.action !== "MATCH") continue;
      const touches = old.has(decision.targetCapsuleId) || current.has(decision.localId);
      if (!touches) continue;
      if (!old.has(decision.targetCapsuleId) || !current.has(decision.localId) ||
        !assessment.continuing || assessment.continuing.capsuleId !== decision.targetCapsuleId ||
        assessment.continuing.localMechanismId !== decision.localId)
        blocked.add(cluster.candidateKey);
    }
  }
  if (assessed.size !== clusters.length) throw new TypeError("Unknown structural assessment.");
  for (const component of structuralComponents(clusters, outline, graph)) {
    if (component.some(id => blocked.has(id) || assessed.get(id).status !== "PROVEN"))
      for (const id of component) blocked.add(id);
  }
  const selected = [], attentionLocalIds = new Set(), retainPriorIds = new Set();
  for (const cluster of clusters) {
    if (assessed.get(cluster.candidateKey).status === "PROVEN" && !blocked.has(cluster.candidateKey)) {
      selected.push(cluster);
    } else {
      for (const id of cluster.newLocalMechanismIds) attentionLocalIds.add(id);
      for (const id of cluster.oldCapsuleIds) retainPriorIds.add(id);
    }
  }
  selected.sort((left, right) => left.candidateKey < right.candidateKey ? -1 :
    left.candidateKey > right.candidateKey ? 1 : 0);
  return {selected, attentionLocalIds: [...attentionLocalIds].sort(), retainPriorIds: [...retainPriorIds].sort()};
}

function buildStructuralIntent({selection, assessments, prepared} = {}) {
  if (!Array.isArray(selection?.selected) || !Array.isArray(assessments) ||
    !Array.isArray(prepared?.prior)) throw new TypeError("Invalid structural intent inputs.");
  const assessed = new Map(assessments.map(item => [item.candidateKey, item]));
  const prior = new Map(prepared.prior.map(item => [item.capsuleId, item]));
  if (assessed.size !== assessments.length || prior.size !== prepared.prior.length)
    throw new TypeError("Duplicate structural intent input.");
  const oldUsed = new Set(), currentUsed = new Set();
  return selection.selected.map(cluster => {
    const proof = assessed.get(cluster.candidateKey);
    if (proof?.status !== "PROVEN" || proof.kind !== cluster.kind ||
      !Array.isArray(cluster.oldCapsuleIds) || !Array.isArray(cluster.newLocalMechanismIds))
      throw new TypeError("Unproven structural intent.");
    const continuing = proof.continuing;
    if (continuing !== null && (!cluster.oldCapsuleIds.includes(continuing?.capsuleId) ||
      !cluster.newLocalMechanismIds.includes(continuing?.localMechanismId)) ||
      canonicalJson(continuing) !== canonicalJson(continuingIdentity(cluster)))
      throw new TypeError("Structural continuation leaves its cluster.");
    const oldTargets = cluster.oldCapsuleIds.map(capsuleId => {
      const target = prior.get(capsuleId);
      if (oldUsed.has(capsuleId) || !target || target.metadata?.owner !== "system" ||
        target.metadata.mechanismId !== target.mechanismId)
        throw new TypeError("Structural old target is unavailable.");
      oldUsed.add(capsuleId);
      return {capsuleId, mechanismId: target.mechanismId,
        action: continuing?.capsuleId === capsuleId ? "UPDATE" : "REMOVE",
        removeReason: continuing?.capsuleId === capsuleId ? null : "structural_replacement"};
    });
    const newMechanisms = cluster.newLocalMechanismIds.map(localMechanismId => {
      if (currentUsed.has(localMechanismId)) throw new TypeError("Structural mechanism overlaps another transition.");
      currentUsed.add(localMechanismId);
      return {localMechanismId, action: continuing?.localMechanismId === localMechanismId ? "UPDATE" : "CREATE"};
    });
    return {transitionId: cluster.candidateKey, kind: cluster.kind, continuing,
      oldTargets, newMechanisms};
  });
}

module.exports = {selectStructuralTransitions, buildStructuralIntent, structuralComponents};
