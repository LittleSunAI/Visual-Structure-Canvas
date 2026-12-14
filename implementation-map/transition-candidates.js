"use strict";

const crypto = require("node:crypto");
const {prepareTransitionBatches} = require("./transition-runner");

const EDGE_MINIMUM = 0.55;
const SESSION = /^ims_[A-Za-z0-9._:-]{1,124}$/u;

function candidateKey(sessionId, kind, oldCapsuleIds, newLocalMechanismIds) {
  const identity = `${sessionId}\0${kind}\0${oldCapsuleIds.join("\0")}\u0001${newLocalMechanismIds.join("\0")}`;
  return `transition_${crypto.createHash("sha256").update(identity).digest("hex").slice(0, 24)}`;
}

function prepareStructuralCandidates({sessionId, command, prepared, outline} = {}) {
  if (!SESSION.test(sessionId) || !["full-update", "add-missing", "rebuild"].includes(command) ||
    !(prepared?.grouped instanceof Map) || !Array.isArray(prepared.prior) ||
    !Array.isArray(outline?.mechanisms)) throw new TypeError("Invalid structural candidate inputs.");
  if (command === "add-missing") return [];
  const prior = new Map(prepared.prior.map(item => [item.capsuleId, item]));
  const current = new Map(outline.mechanisms.map(item => [item.localId, item]));
  if (prior.size !== prepared.prior.length || current.size !== outline.mechanisms.length ||
    prepared.grouped.size !== current.size) throw new TypeError("Duplicate or incomplete structural candidate graph.");
  const byPrior = new Map([...prior.keys()].map(id => [id, []]));
  const byCurrent = new Map([...current.keys()].map(id => [id, []]));
  for (const [localId, group] of prepared.grouped) {
    if (!current.has(localId) || group?.mechanism?.localId !== localId || !Array.isArray(group.candidates))
      throw new TypeError("Invalid structural candidate shortlist.");
    for (const edge of group.candidates) {
      if (!prior.has(edge?.targetCapsuleId) || typeof edge.scores?.total !== "number" ||
        !Number.isFinite(edge.scores.total) || edge.scores.total < 0 || edge.scores.total > 1)
        throw new TypeError("Invalid structural candidate score.");
      if (edge.scores.total < EDGE_MINIMUM) continue;
      byPrior.get(edge.targetCapsuleId).push({localId, score: edge.scores.total});
      byCurrent.get(localId).push({capsuleId: edge.targetCapsuleId, score: edge.scores.total});
    }
  }
  const clusters = [];
  const member = item => ({title: item.title, behavior: item.behavior,
    boundaries: item.boundaries, evidence: item.evidence,
    diagnostics: Array.isArray(item.diagnostics) ? item.diagnostics : []});
  for (const [capsuleId, edges] of byPrior) {
    if (edges.length < 2 || edges.length > 64) continue;
    const orderedEdges = [...edges].sort((a, b) => a.localId < b.localId ? -1 : a.localId > b.localId ? 1 : 0);
    const oldCapsuleIds = [capsuleId];
    const newLocalMechanismIds = orderedEdges.map(edge => edge.localId);
    clusters.push({candidateKey: candidateKey(sessionId, "split", oldCapsuleIds, newLocalMechanismIds),
      kind: "split", oldCapsuleIds, newLocalMechanismIds,
      prior: [member(prior.get(capsuleId))],
      current: newLocalMechanismIds.map(id => member(current.get(id))),
      memberEdgeScores: orderedEdges.map(edge => edge.score)});
  }
  for (const [localId, edges] of byCurrent) {
    if (edges.length < 2 || edges.length > 64) continue;
    const orderedEdges = [...edges].sort((a, b) => a.capsuleId < b.capsuleId ? -1 : a.capsuleId > b.capsuleId ? 1 : 0);
    const oldCapsuleIds = orderedEdges.map(edge => edge.capsuleId);
    const newLocalMechanismIds = [localId];
    clusters.push({candidateKey: candidateKey(sessionId, "merge", oldCapsuleIds, newLocalMechanismIds),
      kind: "merge", oldCapsuleIds, newLocalMechanismIds,
      prior: oldCapsuleIds.map(id => member(prior.get(id))),
      current: [member(current.get(localId))],
      memberEdgeScores: orderedEdges.map(edge => edge.score)});
  }
  return prepareTransitionBatches(clusters).flat();
}

module.exports = {EDGE_MINIMUM, prepareStructuralCandidates};
