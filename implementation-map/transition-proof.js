"use strict";

const {prepareStructuralCandidates} = require("./transition-candidates");
const {assessTransitionCandidates} = require("./transition-assessment");
const {prepareTransitionBatches, projectBatch} = require("./transition-runner");
const {validateStructuralPlan} = require("./transition-plan-contract");
const {validateModelAnswer} = require("./model-contracts");
const {makeEvidenceCatalog} = require("./outline-builder");
const {canonicalJson} = require("./canonical");

function reject(message) { throw new TypeError(`Structural proof rejected: ${message}`); }

function verifyTransitionProof({sessionId, plan, prepared, outline, codeSnapshot,
  answers, unresolvedCandidateKeys = [], profile = "small"} = {}) {
  validateStructuralPlan(plan);
  if (!plan.transitions.length || !Array.isArray(answers) ||
    !Array.isArray(unresolvedCandidateKeys) ||
    plan.preconditions?.codeFingerprint !== codeSnapshot?.fingerprint)
    reject("plan or pinned source is incomplete");
  const clusters = prepareStructuralCandidates({sessionId, command: plan.command, prepared, outline});
  const batches = prepareTransitionBatches(clusters);
  const catalog = makeEvidenceCatalog(codeSnapshot);
  const knownKeys = new Set(clusters.map(item => item.candidateKey));
  const unresolved = new Set(unresolvedCandidateKeys);
  if (unresolved.size !== unresolvedCandidateKeys.length ||
    [...unresolved].some(key => !knownKeys.has(key))) reject("unknown unresolved candidate");
  const acceptedAnswers = [], answered = new Set();
  for (const answer of answers) {
    if (!Array.isArray(answer?.results) || !answer.results.length) reject("empty verdict batch");
    const ids = new Set(answer.results.map(item => item?.candidateKey));
    const batch = batches.find(rows => rows.length === ids.size &&
      rows.every(row => ids.has(row.candidateKey)));
    if (!batch || ids.size !== answer.results.length ||
      batch.some(row => answered.has(row.candidateKey) || unresolved.has(row.candidateKey)))
      reject("verdict batch does not match a candidate batch");
    const checked = validateModelAnswer("transition", answer, {profile,
      evidenceKeys: [...catalog.keys()], candidateKeys: batch.map(item => item.candidateKey)});
    const {allowedByCandidate} = projectBatch(batch, catalog);
    for (const row of checked.results) {
      if (row.evidenceKeys.some(key => !allowedByCandidate.get(row.candidateKey).has(key)))
        reject("verdict cites unrelated evidence");
      answered.add(row.candidateKey);
    }
    acceptedAnswers.push(checked);
  }
  if ([...knownKeys].some(key => !answered.has(key) && !unresolved.has(key)))
    reject("missing verdict or unresolved marker");
  const assessments = assessTransitionCandidates({clusters, prepared, codeSnapshot, outline,
    answers: acceptedAnswers, unresolvedCandidateKeys});
  const byAssessment = new Map(assessments.map(item => [item.candidateKey, item]));
  const prior = new Map(prepared.prior.map(item => [item.capsuleId, item]));
  for (const transition of plan.transitions) {
    const cluster = clusters.find(item => item.candidateKey === transition.transitionId);
    const assessment = byAssessment.get(transition.transitionId);
    if (!cluster || assessment?.status !== "PROVEN" ||
      cluster.kind !== transition.kind ||
      canonicalJson(cluster.oldCapsuleIds) !== canonicalJson(transition.oldCapsuleIds) ||
      canonicalJson(cluster.newLocalMechanismIds) !== canonicalJson(transition.newLocalMechanismIds) ||
      assessment.oldCoverage !== 1 || assessment.newCoverage !== 1 ||
      assessment.score !== transition.score || assessment.margin !== transition.margin ||
      (assessment.continuing ? prior.get(assessment.continuing.capsuleId)?.mechanismId : null) !==
        transition.continuingMechanismId)
      reject("transition differs from the pinned evidence");
  }
  return {verifiedTransitionIds: plan.transitions.map(item => item.transitionId)};
}

module.exports = {verifyTransitionProof};
