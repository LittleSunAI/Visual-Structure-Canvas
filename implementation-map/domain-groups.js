"use strict";

const {sha256} = require("./draft-builder");

function domainForEvidence(refs) {
  if (!Array.isArray(refs) || !refs.length) return null;
  const domains = new Set(refs.map(ref => {
    if (typeof ref?.path !== "string" || !ref.path.includes("/")) return null;
    return ref.path.split("/")[0];
  }));
  return domains.size === 1 && !domains.has(null) ? [...domains][0] : null;
}

function domainGroupId(domain) { return `domain_${sha256(domain).slice(0, 24)}`; }

function attachInitialDomainGroups({operations, projected, outline}) {
  if (!Array.isArray(operations) || !Array.isArray(outline?.mechanisms) ||
    !Array.isArray(projected?.spaces?.implementation?.groupIds))
    throw new TypeError("Invalid initial technical domains.");
  const byLocal = new Map(outline.mechanisms.map(item => [item.localId, item]));
  const groups = new Map();
  for (const operation of operations) {
    if (operation.action !== "CREATE") continue;
    const domain = domainForEvidence(byLocal.get(operation.localMechanismId)?.evidence);
    if (!domain) continue;
    const members = groups.get(domain) || [];
    members.push(operation);
    groups.set(domain, members);
  }
  // A single source root needs no frame; multiple roots receive distinct areas.
  if (groups.size < 2) return;
  for (const [domain, members] of [...groups].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0)) {
    const groupId = domainGroupId(domain);
    if (projected.groups[groupId]) throw new TypeError("Duplicate technical domain identity.");
    const memberCapsuleIds = members.map(item => item.targetCapsuleId).sort();
    members[0].mutations.push({kind: "put-group", groupId, memberCapsuleIds});
    projected.groups[groupId] = {title: domain, objectVersion: 1, parentGroupIds: []};
    projected.spaces.implementation.groupIds.push(groupId);
    for (const operation of members)
      projected.capsules[operation.targetCapsuleId].groupIds.push(groupId);
  }
  projected.spaces.implementation.groupIds.sort();
}

// A system group names a source directory. Only an unambiguous directory
// containing every evidence path can receive a newly created capsule.
function attachExistingDomainGroups({operations, projected, outline}) {
  const space = projected?.spaces?.implementation;
  if (!Array.isArray(operations) || !Array.isArray(outline?.mechanisms) ||
    !Array.isArray(space?.groupIds) || !Array.isArray(space.capsuleIds))
    throw new TypeError("Invalid technical group input.");
  const byLocal = new Map(outline.mechanisms.map(item => [item.localId, item]));
  const creates = operations.filter(item => item.action === "CREATE");
  const newIds = new Set(creates.map(item => item.targetCapsuleId));
  const groups = new Map();
  for (const operation of creates) {
    const refs = byLocal.get(operation.localMechanismId)?.evidence;
    if (!Array.isArray(refs) || !refs.length) continue;
    const candidates = space.groupIds.filter(id => {
      const title = projected.groups[id]?.title;
      return typeof title === "string" && title.length > 0 &&
        refs.every(ref => typeof ref?.path === "string" && ref.path.startsWith(`${title}/`));
    }).sort((left, right) => projected.groups[right].title.length -
      projected.groups[left].title.length || (left < right ? -1 : left > right ? 1 : 0));
    if (!candidates.length || candidates.length > 1 &&
      projected.groups[candidates[0]].title.length === projected.groups[candidates[1]].title.length)
      continue;
    const groupId = candidates[0], members = groups.get(groupId) || [];
    members.push(operation);
    groups.set(groupId, members);
  }
  for (const [groupId, newMembers] of groups) {
    if (operations.some(item => item.action === "GRAPH_UPDATE" && item.mutations.some(mutation =>
      (mutation.kind === "put-group" || mutation.kind === "remove-group") &&
      mutation.groupId === groupId))) continue;
    const existing = space.capsuleIds.filter(id => !newIds.has(id) &&
      projected.capsules[id]?.groupIds?.includes(groupId));
    const memberCapsuleIds = [...existing,
      ...newMembers.map(item => item.targetCapsuleId)].sort();
    newMembers[0].mutations.push({kind: "put-group", groupId, memberCapsuleIds});
    for (const operation of newMembers)
      if (!projected.capsules[operation.targetCapsuleId].groupIds.includes(groupId))
        projected.capsules[operation.targetCapsuleId].groupIds.push(groupId);
  }
}

function reconcileExistingDomainGroups({operations, projected, outline, prior, sessionId, operationId}) {
  const byLocal = new Map(outline.mechanisms.map(item => [item.localId, item]));
  const space = projected.spaces.implementation;
  const domainGroups = new Map(space.groupIds.filter(id => projected.groups[id] &&
    domainGroupId(projected.groups[id].title) === id).map(id => [projected.groups[id].title, id]));
  for (const operation of operations) {
    if (!["NO_CHANGE", "UPDATE"].includes(operation.action)) continue;
    const capsule = projected.capsules[operation.targetCapsuleId];
    if (!capsule) continue;
    const domain = domainForEvidence(byLocal.get(operation.localMechanismId)?.evidence);
    const desired = domainGroups.get(domain) || null;
    capsule.groupIds = capsule.groupIds.filter(id => ![...domainGroups.values()].includes(id) || id === desired);
    if (desired && !capsule.groupIds.includes(desired)) capsule.groupIds.push(desired);
    capsule.groupIds.sort();
  }
  for (const groupId of [...domainGroups.values()].sort()) {
    const memberCapsuleIds = space.capsuleIds.filter(id =>
      projected.capsules[id]?.groupIds?.includes(groupId)).sort();
    const original = prior.spaces.implementation.capsuleIds.filter(id => projected.capsules[id] &&
      prior.capsules[id]?.groupIds?.includes(groupId)).sort();
    if (memberCapsuleIds.length === original.length &&
      memberCapsuleIds.every((id, index) => id === original[index])) continue;
    for (const operation of operations)
      operation.mutations = operation.mutations.filter(item =>
        item.kind !== "put-group" || item.groupId !== groupId);
    const changed = new Set([...original.filter(id => !memberCapsuleIds.includes(id)),
      ...memberCapsuleIds.filter(id => !original.includes(id))]);
    const dependencies = operations.filter(item => changed.has(item.targetCapsuleId))
      .map(item => item.operationId);
    if (dependencies.length !== changed.size) throw new TypeError("Incomplete technical group transition.");
    const removeEmpty = memberCapsuleIds.length === 0;
    operations.push({operationId: operationId(sessionId, `graph:${groupId}`), action: "GRAPH_UPDATE",
      localMechanismId: null, mechanismId: null, targetCapsuleId: null, transitionId: null,
      scores: null, evidence: [], grounds: "Принадлежность области подтверждена кодом.",
      diagnostics: [], dependencies, mutations: [removeEmpty
        ? {kind: "remove-group", groupId} : {kind: "put-group", groupId, memberCapsuleIds}],
      writeAllowed: true});
    if (removeEmpty) {
      delete projected.groups[groupId];
      space.groupIds = space.groupIds.filter(id => id !== groupId);
    }
  }
}

module.exports = {domainForEvidence, domainGroupId, attachInitialDomainGroups,
  attachExistingDomainGroups, reconcileExistingDomainGroups};
