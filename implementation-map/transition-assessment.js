"use strict";

const {assessStructuralTransition, THRESHOLDS} = require("./matching-policy");
const {canonicalJson} = require("./canonical");

function finiteUnit(value) { return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1; }
function memberScore(cluster) {
  if (!Array.isArray(cluster?.oldCapsuleIds) || !cluster.oldCapsuleIds.length ||
    !Array.isArray(cluster.newLocalMechanismIds) || !cluster.newLocalMechanismIds.length ||
    !Array.isArray(cluster.prior) || cluster.prior.length !== cluster.oldCapsuleIds.length ||
    !Array.isArray(cluster.current) || cluster.current.length !== cluster.newLocalMechanismIds.length ||
    !Array.isArray(cluster.memberEdgeScores) ||
    cluster.memberEdgeScores.length !== cluster.oldCapsuleIds.length * cluster.newLocalMechanismIds.length ||
    cluster.memberEdgeScores.some(value => !finiteUnit(value)))
    throw new TypeError("Invalid structural member scores.");
  return cluster.memberEdgeScores.reduce((sum, value) => sum + value, 0) / cluster.memberEdgeScores.length;
}

function coverage(refs, read, inventory, blockedPaths, requireDigest) {
  if (!Array.isArray(refs) || !refs.length) return 0;
  const covered = refs.filter(ref => ref && typeof ref.path === "string" && !ref.redacted &&
    read.has(ref.path) && !blockedPaths.has(ref.path) &&
    (!requireDigest || inventory.get(ref.path) === ref.digest)).length;
  return covered / refs.length;
}

function continuingIdentity(cluster) {
  const pairs = [];
  for (let oldIndex = 0; oldIndex < cluster.oldCapsuleIds.length; oldIndex += 1) {
    for (let newIndex = 0; newIndex < cluster.newLocalMechanismIds.length; newIndex += 1) {
      const score = cluster.memberEdgeScores[oldIndex * cluster.newLocalMechanismIds.length + newIndex];
      if (score >= THRESHOLDS.canonical) pairs.push({capsuleId: cluster.oldCapsuleIds[oldIndex],
        localMechanismId: cluster.newLocalMechanismIds[newIndex]});
    }
  }
  return pairs.length === 1 ? pairs[0] : null;
}

function member(item) {
  return {title: item?.title, behavior: item?.behavior, boundaries: item?.boundaries,
    evidence: item?.evidence, diagnostics: Array.isArray(item?.diagnostics) ? item.diagnostics : []};
}

function verifyClusterSource(cluster, prepared) {
  const prior = new Map(prepared.prior.map(item => [item.capsuleId, item]));
  if (prior.size !== prepared.prior.length) throw new TypeError("Duplicate prior structural identity.");
  for (let oldIndex = 0; oldIndex < cluster.oldCapsuleIds.length; oldIndex += 1) {
    const id = cluster.oldCapsuleIds[oldIndex], item = prior.get(id);
    if (!item || canonicalJson(member(item)) !== canonicalJson(cluster.prior[oldIndex]))
      throw new TypeError("Structural prior member differs from matcher snapshot.");
  }
  for (let newIndex = 0; newIndex < cluster.newLocalMechanismIds.length; newIndex += 1) {
    const localId = cluster.newLocalMechanismIds[newIndex], group = prepared.grouped.get(localId);
    if (!group || canonicalJson(member(group.mechanism)) !== canonicalJson(cluster.current[newIndex]))
      throw new TypeError("Structural current member differs from matcher shortlist.");
    for (let oldIndex = 0; oldIndex < cluster.oldCapsuleIds.length; oldIndex += 1) {
      const candidates = group.candidates.filter(item => item.targetCapsuleId === cluster.oldCapsuleIds[oldIndex]);
      if (candidates.length !== 1 || candidates[0].scores?.total !==
        cluster.memberEdgeScores[oldIndex * cluster.newLocalMechanismIds.length + newIndex])
        throw new TypeError("Structural member score differs from matcher shortlist.");
    }
  }
}

function assessTransitionCandidates({clusters, prepared, codeSnapshot, outline,
  answers = [], unresolvedCandidateKeys = []} = {}) {
  if (!Array.isArray(clusters) || !(prepared?.grouped instanceof Map) ||
    !Array.isArray(codeSnapshot?.inventory) || !Array.isArray(codeSnapshot.readInputs) ||
    !Array.isArray(codeSnapshot.diagnostics) || !Array.isArray(codeSnapshot.denied) ||
    !Array.isArray(outline?.globalDiagnostics) || !Array.isArray(prepared.prior) || !Array.isArray(answers) ||
    !Array.isArray(unresolvedCandidateKeys)) throw new TypeError("Invalid structural assessment inputs.");
  const read = new Map(codeSnapshot.readInputs.map(item => [item.path, item]));
  const inventory = new Map(codeSnapshot.inventory.map(item => [item.path, item.sha256]));
  if (read.size !== codeSnapshot.readInputs.length || inventory.size !== codeSnapshot.inventory.length)
    throw new TypeError("Duplicate structural source inventory.");
  if (codeSnapshot.readInputs.some(item => !inventory.has(item.path) ||
    inventory.get(item.path) !== item.sha256))
    throw new TypeError("Structural source read does not match inventory.");
  const blockedPaths = new Set(codeSnapshot.readInputs.filter(item => item.redactionCount > 0).map(item => item.path));
  let globalBlocking = codeSnapshot.denied.length > 0;
  for (const item of [...codeSnapshot.diagnostics, ...outline.globalDiagnostics]) {
    if (!item || !["blocking", "attention", "info"].includes(item.severity))
      throw new TypeError("Invalid structural source diagnostic.");
    if (item.severity === "info") continue;
    if (item.scope === null || !inventory.has(item.scope)) globalBlocking = true;
    else blockedPaths.add(item.scope);
  }
  const verdicts = new Map(), candidateKeys = new Set(clusters.map(item => item.candidateKey));
  if (candidateKeys.size !== clusters.length) throw new TypeError("Duplicate structural candidate.");
  for (const answer of answers) {
    if (!Array.isArray(answer?.results)) throw new TypeError("Invalid structural verdict batch.");
    for (const row of answer.results) {
      if (!candidateKeys.has(row?.candidateKey) || verdicts.has(row.candidateKey) ||
        !["split", "merge", "not_transition", "uncertain"].includes(row.verdict))
        throw new TypeError("Invalid structural verdict.");
      verdicts.set(row.candidateKey, row.verdict);
    }
  }
  const unresolved = new Set(unresolvedCandidateKeys);
  if (unresolved.size !== unresolvedCandidateKeys.length ||
    [...unresolved].some(key => !candidateKeys.has(key) || verdicts.has(key)))
    throw new TypeError("Invalid unresolved structural candidate.");
  const scores = new Map(clusters.map(cluster => [cluster.candidateKey, memberScore(cluster)]));
  for (const cluster of clusters) verifyClusterSource(cluster, prepared);
  const edges = [];
  for (const [localId, group] of prepared.grouped) {
    if (!Array.isArray(group?.candidates)) throw new TypeError("Invalid structural shortlist.");
    for (const edge of group.candidates) {
      if (!finiteUnit(edge?.scores?.total)) throw new TypeError("Invalid structural shortlist score.");
      edges.push({localId, capsuleId: edge.targetCapsuleId, score: edge.scores.total});
    }
  }
  return clusters.map(cluster => {
    const old = new Set(cluster.oldCapsuleIds), current = new Set(cluster.newLocalMechanismIds);
    const outsideCandidates = edges.filter(edge =>
      old.has(edge.capsuleId) && !current.has(edge.localId) ||
      current.has(edge.localId) && !old.has(edge.capsuleId)).map(edge => edge.score);
    const oldRefs = cluster.prior.flatMap(item => item.evidence || []);
    const newRefs = cluster.current.flatMap(item => item.evidence || []);
    const oldCoverage = coverage(oldRefs, read, inventory, blockedPaths, false);
    const newCoverage = coverage(newRefs, read, inventory, blockedPaths, true);
    const alternativeScore = Math.max(0, ...clusters.filter(other => other !== cluster &&
      (other.oldCapsuleIds.some(id => old.has(id)) || other.newLocalMechanismIds.some(id => current.has(id))))
      .map(other => scores.get(other.candidateKey)));
    const scopePaths = new Set([...oldRefs, ...newRefs].map(ref => ref.path));
    const blocking = globalBlocking || [...scopePaths].some(path => blockedPaths.has(path)) ||
      cluster.current.some((item, index) => !Array.isArray(item.diagnostics) ||
        item.diagnostics.some(diagnostic => diagnostic.severity !== "info") ||
        !(prepared.grouped.get(cluster.newLocalMechanismIds[index])?.mechanism?.confidence >= 0.80));
    const verdict = verdicts.get(cluster.candidateKey) || "uncertain";
    const score = scores.get(cluster.candidateKey);
    const status = assessStructuralTransition({kind: cluster.kind, verdict, clusterScore: score,
      alternativeScore, oldCoverage, newCoverage, memberEdges: cluster.memberEdgeScores,
      outsideCandidates, blocking, identityAmbiguous: false});
    return {candidateKey: cluster.candidateKey, kind: cluster.kind, status,
      score, margin: Math.max(0, score - alternativeScore), oldCoverage, newCoverage,
      continuing: status === "PROVEN" ? continuingIdentity(cluster) : null};
  });
}

module.exports = {assessTransitionCandidates, continuingIdentity};
