"use strict";

const {validateStructuralPlan} = require("./transition-plan-contract");

function reject(message) { throw new TypeError(`Structural graph rejected: ${message}`); }

// Re-read the latest index under the repository lock before publishing a
// replacement. The caller separately verifies semantic versions and bodies.
function validateTransitionGraphClosure(plan, current) {
  validateStructuralPlan(plan);
  if (!plan.transitions.length) return {removed: 0, detachedConnections: 0};
  const space = current?.spaces?.implementation;
  if (space?.kind !== "system" || !Array.isArray(space.capsuleIds) ||
    !Array.isArray(space.connectionIds) || !current.capsules ||
    !Array.isArray(current.connections) || !Array.isArray(current.groupConnections))
    reject("implementation membership is unavailable");
  const priorIds = new Set(space.capsuleIds);
  const plannedCreatedIds = new Set(plan.operations.filter(item => item.action === "CREATE")
    .map(item => item.targetCapsuleId));
  const priorLinks = new Map([...current.connections, ...current.groupConnections]
    .map(link => [link.id, link]));
  const removed = new Set(), created = new Set(), detaches = new Set();
  for (const operation of plan.operations) {
    if (operation.transitionId === null) continue;
    if (operation.action === "REMOVE") {
      const id = operation.targetCapsuleId, capsule = current.capsules[id];
      const transition = plan.transitions.find(item => item.transitionId === operation.transitionId);
      const continuation = plan.operations.find(item =>
        item.transitionId === operation.transitionId && item.action === "UPDATE");
      const grouped = capsule?.groupIds?.length;
      const replacementIds = plan.operations.filter(item =>
        item.transitionId === operation.transitionId && item.action === "CREATE")
        .map(item => item.targetCapsuleId);
      const groupMembers = plan.operations.flatMap(item => item.mutations || [])
        .find(item => item.kind === "put-group" &&
          item.groupId === capsule?.groupIds?.[0])?.memberCapsuleIds;
      const coveredSplit = transition?.kind === "split" &&
        transition.oldCapsuleIds.length === 1 && !continuation &&
        replacementIds.length === transition.newLocalMechanismIds.length &&
        replacementIds.length > 0 && Array.isArray(groupMembers) &&
        replacementIds.every(value => groupMembers.includes(value));
      const coveredMerge = transition?.kind === "merge" && continuation &&
        current.capsules[continuation.targetCapsuleId]?.groupIds?.length === 1 &&
        current.capsules[continuation.targetCapsuleId].groupIds[0] ===
          capsule?.groupIds?.[0];
      if (!priorIds.has(id) || !capsule || removed.has(id) ||
        grouped && (capsule.groupIds.length !== 1 ||
          !coveredSplit && !coveredMerge) ||
        !grouped && capsule.visualParentGroupId ||
        current.groupConnections.some(link => link.from.id === id || link.to.id === id))
        reject("replaced target is absent or has unsupported group membership");
      removed.add(id);
    } else if (operation.action === "CREATE") {
      const id = operation.targetCapsuleId;
      if (priorIds.has(id) || current.capsules[id] || current.groups?.[id] ||
        created.has(id) || current.trashRefs?.some(ref => ref.originalId === id))
        reject("replacement capsule ID collides with the latest index");
      created.add(id);
    } else if (!priorIds.has(operation.targetCapsuleId)) {
      reject("continuing target is absent from implementation");
    }
  }
  for (const operation of plan.operations) for (const mutation of operation.mutations || []) {
    if (mutation.kind === "remove-connection") {
      const link = priorLinks.get(mutation.connectionId);
      if (!link || !space.connectionIds.includes(link.id) ||
        !priorIds.has(link.from.id) || !priorIds.has(link.to.id) ||
        link.from.id !== operation.targetCapsuleId || detaches.has(link.id))
        reject("connection removal is outside the technical source target");
      detaches.add(link.id);
    }
    if (mutation.kind === "put-connection") {
      const validIds = new Set([...priorIds, ...plannedCreatedIds]);
      if (!validIds.has(mutation.from) || !validIds.has(mutation.to) ||
        removed.has(mutation.from) || removed.has(mutation.to))
        reject("replacement connection has a dangling endpoint");
    }
  }
  for (const link of priorLinks.values()) {
    if ((removed.has(link.from.id) || removed.has(link.to.id)) &&
      (!space.connectionIds.includes(link.id) || !detaches.has(link.id)))
      reject("removed target retains an incident connection");
  }
  return {removed: removed.size, detachedConnections: detaches.size};
}

module.exports = {validateTransitionGraphClosure};
