"use strict";

// Grouped transitions stay inside one code area. A split without continuation
// is safe only when every new target is published into that group in one batch.
function supportedGroupedTransitionShape({clusters, outline, graph} = {}) {
  const byLocal = new Map((outline?.mechanisms || []).map(item => [item.localId, item]));
  return Array.isArray(clusters) && clusters.every(cluster => {
    const summaries = cluster.oldCapsuleIds.map(id => graph?.capsules?.[id]);
    if (summaries.some(item => !item)) return false;
    const grouped = summaries.filter(item => item.groupIds?.length);
    if (!grouped.length)
      return summaries.every(item => !item.visualParentGroupId);
    if (grouped.length !== summaries.length ||
      grouped.some(item => item.groupIds.length !== 1) ||
      !["split", "merge"].includes(cluster.kind) ||
      cluster.kind === "split" && cluster.oldCapsuleIds.length !== 1 ||
      cluster.kind === "merge" && cluster.newLocalMechanismIds.length !== 1)
      return false;
    const groupId = grouped[0].groupIds[0];
    const title = graph.groups?.[groupId]?.title;
    return grouped.every(item => item.groupIds[0] === groupId) &&
      typeof title === "string" && title.length > 0 &&
      cluster.newLocalMechanismIds.every(localId => {
        const refs = byLocal.get(localId)?.evidence;
        return Array.isArray(refs) && refs.length > 0 &&
          refs.every(ref => typeof ref?.path === "string" &&
            ref.path.startsWith(`${title}/`));
      });
  });
}

function supportedGroupedTransitionIntents({intents, outline, graph} = {}) {
  if (!Array.isArray(intents) || !Array.isArray(outline?.mechanisms)) return false;
  const clusters = intents.map(intent => ({kind: intent.kind,
    oldCapsuleIds: intent.oldTargets.map(item => item.capsuleId),
    newLocalMechanismIds: intent.newMechanisms.map(item => item.localMechanismId)}));
  if (!supportedGroupedTransitionShape({clusters, outline, graph})) return false;
  return intents.every(intent => {
    if (!graph.capsules[intent.oldTargets[0].capsuleId].groupIds.length) return true;
    const continuing = intent.oldTargets.filter(item => item.action === "UPDATE");
    if (intent.kind === "split" && intent.continuing === null)
      return continuing.length === 0 && intent.oldTargets.length === 1 &&
        intent.oldTargets[0].action === "REMOVE" &&
        intent.newMechanisms.every(item => item.action === "CREATE");
    return continuing.length === 1 &&
      intent.continuing?.capsuleId === continuing[0].capsuleId &&
      intent.oldTargets.every(item => item.action === "UPDATE" ||
        intent.kind === "merge" && item.action === "REMOVE") &&
      intent.newMechanisms.some(item => item.localMechanismId ===
        intent.continuing.localMechanismId && item.action === "UPDATE");
  });
}

module.exports = {supportedGroupedTransitionShape, supportedGroupedTransitionIntents};
