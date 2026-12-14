"use strict";

const MATCHING_POLICY_VERSION = 1;
const WEIGHTS = Object.freeze({identity: 0.10, evidence: 0.30, behavior: 0.25, boundary: 0.15, relations: 0.15, title: 0.05});
const THRESHOLDS = Object.freeze({canonical: 0.84, canonicalMargin: 0.12, continuity: 0.72, continuityMargin: 0.08, continuityEvidence: 0.55, createBelow: 0.45, candidateFrom: 0.25});
const TRANSITION_THRESHOLDS = Object.freeze({cluster: 0.88, margin: 0.12, memberEdge: 0.70, outsideCandidate: 0.45});

function finiteUnit(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) throw new TypeError(`Invalid ${label}.`);
  return value;
}

function wordTrigrams(value) {
  const words = String(value || "").normalize("NFC").toLocaleLowerCase("und").match(/[\p{L}\p{N}]+/gu) || [];
  const result = new Set();
  if (!words.length) return result;
  const padded = ["<start>", "<start>", ...words, "<end>", "<end>"];
  for (let index = 0; index + 3 <= padded.length; index += 1) result.add(JSON.stringify(padded.slice(index, index + 3)));
  return result;
}

function jaccard(left, right) {
  if (!left.size && !right.size) return 1;
  let common = 0;
  for (const item of left) if (right.has(item)) common += 1;
  return common / (left.size + right.size - common);
}

function textSimilarity(left, right) {
  return jaccard(wordTrigrams(left), wordTrigrams(right));
}

function evidenceTokens(refs) {
  const tokens = new Map();
  for (const ref of refs || []) {
    if (!ref || typeof ref.path !== "string" || !ref.path) throw new TypeError("Invalid evidence reference.");
    tokens.set(`path:${ref.path}`, 0.4);
    if (ref.moduleId) tokens.set(`module:${ref.path}:${ref.moduleId}`, 0.7);
    if (ref.symbolId) tokens.set(`symbol:${ref.path}:${ref.moduleId || ""}:${ref.symbolId}`, 1);
  }
  return tokens;
}

function evidenceSimilarity(left, right) {
  const a = evidenceTokens(left), b = evidenceTokens(right);
  if (!a.size && !b.size) return 1;
  let intersection = 0, union = 0;
  for (const [key, weight] of a) {
    if (b.has(key)) intersection += Math.min(weight, b.get(key));
    union += Math.max(weight, b.get(key) || 0);
  }
  for (const [key, weight] of b) if (!a.has(key)) union += weight;
  return intersection / union;
}

function relationSimilarity(left, right) {
  const tuples = values => new Set((values || []).map(item => {
    if (!item || typeof item.kind !== "string" || typeof item.neighborEvidenceIdentity !== "string") throw new TypeError("Invalid relation tuple.");
    return `${item.kind}\0${item.neighborEvidenceIdentity}`;
  }));
  return jaccard(tuples(left), tuples(right));
}

function orderedText(value) {
  if (Array.isArray(value)) return value.map(orderedText).join("\n");
  if (value && typeof value === "object") return [value.title, value.summary].filter(Boolean).join("\n");
  return String(value || "");
}

function scorePair(current, prior, {identityProof = false, citedEvidence = false} = {}) {
  if (!current || !prior || typeof identityProof !== "boolean" || typeof citedEvidence !== "boolean") throw new TypeError("Invalid match input.");
  const scores = {
    identity: identityProof ? 1 : 0,
    evidence: evidenceSimilarity(current.evidence, prior.evidence),
    behavior: citedEvidence ? textSimilarity(orderedText(current.behavior), orderedText(prior.behavior)) : 0,
    boundary: citedEvidence ? textSimilarity(orderedText(current.boundaries), orderedText(prior.boundaries)) : 0,
    relations: citedEvidence ? relationSimilarity(current.relations, prior.relations) : 0,
    title: citedEvidence ? textSimilarity(current.title, prior.title) : 0
  };
  scores.total = Object.entries(WEIGHTS).reduce((total, [key, weight]) => total + weight * scores[key], 0);
  return scores;
}

function mechanismConfidence(evidence, {blocking = false, reviewed = true} = {}) {
  if (!Array.isArray(evidence) || typeof blocking !== "boolean" || typeof reviewed !== "boolean") throw new TypeError("Invalid confidence input.");
  if (blocking || !reviewed || !evidence.length) return 0;
  const files = new Set(evidence.map(ref => ref.path));
  const hasSymbolOrModule = evidence.some(ref => Boolean(ref.symbolId || ref.moduleId));
  let confidence = files.size >= 2 && hasSymbolOrModule ? 1 : hasSymbolOrModule || evidence.length >= 2 ? 0.85 : 0.65;
  if (evidence.some(ref => ref.redacted === true)) confidence = Math.min(confidence, 0.65);
  return confidence;
}

function assessPair(scores, {verdict, confidence, margin, blocking = false} = {}) {
  if (!scores || !["same", "different", "uncertain"].includes(verdict) || typeof blocking !== "boolean") throw new TypeError("Invalid match verdict.");
  for (const key of [...Object.keys(WEIGHTS), "total"]) finiteUnit(scores[key], key);
  finiteUnit(confidence, "confidence");
  finiteUnit(margin, "margin");
  if (blocking || confidence < 0.80 || verdict === "uncertain") return "ATTENTION";
  if (verdict === "different") return "DIFFERENT";
  if (scores.identity === 1 && scores.evidence >= THRESHOLDS.continuityEvidence && scores.total >= THRESHOLDS.continuity && margin >= THRESHOLDS.continuityMargin) return "MATCH";
  if (scores.total >= THRESHOLDS.canonical && margin >= THRESHOLDS.canonicalMargin) return "MATCH";
  return "ATTENTION";
}

function canCreate({confidence, bestCandidateScore, fullEvidenceCoverage, blocking = false, allCandidatesDifferent = false}) {
  finiteUnit(confidence, "confidence");
  finiteUnit(bestCandidateScore, "best candidate score");
  if (typeof fullEvidenceCoverage !== "boolean" || typeof blocking !== "boolean" || typeof allCandidatesDifferent !== "boolean") throw new TypeError("Invalid CREATE gate.");
  return !blocking && fullEvidenceCoverage && confidence >= 0.80 && bestCandidateScore < THRESHOLDS.createBelow && allCandidatesDifferent;
}

function assessStructuralTransition({kind, verdict, clusterScore, alternativeScore, oldCoverage,
  newCoverage, memberEdges, outsideCandidates, blocking = false, identityAmbiguous = false} = {}) {
  if (!["split", "merge"].includes(kind) ||
    !["split", "merge", "not_transition", "uncertain"].includes(verdict) ||
    !Array.isArray(memberEdges) || !memberEdges.length || memberEdges.length > 64 ||
    !Array.isArray(outsideCandidates) || typeof blocking !== "boolean" ||
    typeof identityAmbiguous !== "boolean") throw new TypeError("Invalid structural transition input.");
  for (const [label, value] of Object.entries({clusterScore, alternativeScore, oldCoverage, newCoverage})) finiteUnit(value, label);
  for (const value of memberEdges) finiteUnit(value, "member edge");
  for (const value of outsideCandidates) finiteUnit(value, "outside candidate");
  const margin = Math.max(0, clusterScore - alternativeScore);
  if (blocking || identityAmbiguous || verdict !== kind || oldCoverage !== 1 || newCoverage !== 1 ||
    clusterScore < TRANSITION_THRESHOLDS.cluster || margin < TRANSITION_THRESHOLDS.margin ||
    memberEdges.some(value => value < TRANSITION_THRESHOLDS.memberEdge) ||
    outsideCandidates.some(value => value >= TRANSITION_THRESHOLDS.outsideCandidate)) return "ATTENTION";
  return "PROVEN";
}

module.exports = {MATCHING_POLICY_VERSION, WEIGHTS, THRESHOLDS, TRANSITION_THRESHOLDS,
  wordTrigrams, textSimilarity, evidenceSimilarity, relationSimilarity, scorePair,
  mechanismConfidence, assessPair, canCreate, assessStructuralTransition};
