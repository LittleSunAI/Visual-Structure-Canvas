"use strict";

const {canonicalDigest} = require("./canonical");

function implementationSemanticDigest(index, documents, bodyDigests) {
  const space = index.spaces.implementation;
  const capsules = space.capsuleIds.map(id => {
    const summary = index.capsules[id], document = documents.entries[`${id}:capsule-doc-technical`];
    const bodyDigest = bodyDigests.get(id);
    if (!summary || !document || !bodyDigest) throw new TypeError("Incomplete implementation semantic projection.");
    return {id, objectVersion: summary.objectVersion, bodyDigest, documentDigest: document.sha256, groupIds: [...summary.groupIds].sort()};
  });
  const groups = space.groupIds.map(id => {
    const group = index.groups[id];
    if (!group) throw new TypeError("Incomplete implementation group projection.");
    return {id, title: group.title, objectVersion: group.objectVersion, parentGroupIds: [...group.parentGroupIds].sort(), memberCapsuleIds: space.capsuleIds.filter(capsuleId => index.capsules[capsuleId].groupIds.includes(id))};
  });
  const ids = new Set(space.connectionIds);
  const connections = [...index.connections, ...index.groupConnections].filter(item => ids.has(item.id)).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return canonicalDigest({capsules, groups, connections});
}

module.exports = {implementationSemanticDigest};
