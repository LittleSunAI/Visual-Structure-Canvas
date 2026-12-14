"use strict";

const {EDGE_MINIMUM, prepareStructuralCandidates} = require("./transition-candidates");

// Until a complete structural plan has an under-lock proof, a possible
// split/merge must not be published as an ordinary one-to-one update.
function retainStructuralCandidates({sessionId, command, prepared, outline, matched} = {}) {
  if (!Array.isArray(matched?.decisions) || !Array.isArray(matched.unmatchedPrior))
    throw new TypeError("Invalid structural retention inputs.");
  const clusters = prepareStructuralCandidates({sessionId, command, prepared, outline});
  const localIds = new Set(clusters.flatMap(item => item.newLocalMechanismIds));
  const oldIds = new Set(clusters.flatMap(item => item.oldCapsuleIds));
  // The transition schema caps a cluster at 64 members. A wider cluster is
  // still ambiguous and must not fall back to an ordinary one-to-one update.
  if (command !== "add-missing") {
    const byPrior = new Map();
    const byLocal = new Map();
    for (const [localId, group] of prepared.grouped) for (const edge of group.candidates) {
      if (edge.scores.total < EDGE_MINIMUM) continue;
      const locals = byPrior.get(edge.targetCapsuleId) || new Set();
      locals.add(localId); byPrior.set(edge.targetCapsuleId, locals);
      const targets = byLocal.get(localId) || new Set();
      targets.add(edge.targetCapsuleId); byLocal.set(localId, targets);
    }
    for (const [capsuleId, locals] of byPrior) if (locals.size > 64) {
      oldIds.add(capsuleId);
      for (const localId of locals) localIds.add(localId);
    }
    // Retain every target in the connected ambiguity component. Otherwise a
    // second prior target could be removed while its possible successor waits.
    const pendingOld = [...oldIds];
    const pendingLocal = [...localIds];
    for (let oldIndex = 0, localIndex = 0;
      oldIndex < pendingOld.length || localIndex < pendingLocal.length;) {
      if (oldIndex < pendingOld.length) {
        for (const localId of byPrior.get(pendingOld[oldIndex++]) || []) {
          if (!localIds.has(localId)) { localIds.add(localId); pendingLocal.push(localId); }
        }
      } else {
        for (const capsuleId of byLocal.get(pendingLocal[localIndex++]) || []) {
          if (!oldIds.has(capsuleId)) { oldIds.add(capsuleId); pendingOld.push(capsuleId); }
        }
      }
    }
  }
  if (!localIds.size && !oldIds.size) return matched;
  const decisions = matched.decisions.map(item => localIds.has(item.localId) ||
    item.targetCapsuleId && oldIds.has(item.targetCapsuleId)
    ? {...item, action: "ATTENTION", targetCapsuleId: null} : {...item});
  const resolved = new Set(decisions.filter(item => item.action === "MATCH").map(item => item.targetCapsuleId));
  const unmatchedPrior = prepared.prior.filter(item => !resolved.has(item.capsuleId))
    .map(item => item.capsuleId);
  return {decisions, unmatchedPrior, retainPriorIds: new Set([...(matched.retainPriorIds || []), ...oldIds])};
}

module.exports = {retainStructuralCandidates};
