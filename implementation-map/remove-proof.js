"use strict";

const crypto = require("node:crypto");
const {canonicalDigest} = require("./canonical");
const {makeEvidenceCatalog} = require("./outline-builder");
const {validateModelAnswer} = require("./model-contracts");
const {scorePair, THRESHOLDS} = require("./matching-policy");

const SAFE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

// A proof for mechanism_absent is deliberately conservative. A missing old
// file, incomplete inventory, redaction or unsupported area retains ATTENTION.
// Structural replacement has a separate transition proof and never uses this gate.
function assessAbsentMechanism({command, prior, outline, codeSnapshot, candidateKey, presencePasses, profile = "small"} = {}) {
  const attention = reason => ({removeAllowed: false, reason});
  if (!["full-update", "rebuild"].includes(command)) return attention("mode");
  if (!prior || !SAFE.test(prior.capsuleId || "") || !/^imm_[A-Za-z0-9._:-]+$/u.test(prior.mechanismId || "") ||
    prior.metadata?.owner !== "system" || prior.metadata.mechanismId !== prior.mechanismId ||
    !Array.isArray(prior.metadata.evidenceRefs) || !prior.metadata.evidenceRefs.length ||
    canonicalDigest(prior.metadata.evidenceRefs) !== prior.metadata.evidenceDigest) return attention("identity");
  if (!outline || !Array.isArray(outline.mechanisms) || !Array.isArray(outline.globalDiagnostics) ||
    !codeSnapshot || !Array.isArray(codeSnapshot.inventory) || !Array.isArray(codeSnapshot.readInputs) ||
    !Array.isArray(codeSnapshot.diagnostics) || !Array.isArray(codeSnapshot.denied)) return attention("snapshot");
  if (outline.globalDiagnostics.length || codeSnapshot.diagnostics.length || codeSnapshot.denied.length) return attention("coverage");
  const inventory = new Map(codeSnapshot.inventory.map(item => [item.path, item]));
  const reads = new Map(codeSnapshot.readInputs.map(item => [item.path, item]));
  if (inventory.size !== codeSnapshot.inventory.length || reads.size !== codeSnapshot.readInputs.length ||
    inventory.size !== reads.size || [...inventory].some(([path, item]) => reads.get(path)?.sha256 !== item.sha256))
    return attention("snapshot-inconsistent");
  for (const ref of prior.metadata.evidenceRefs) {
    const item = inventory.get(ref.path), read = reads.get(ref.path);
    const excerpt = codeSnapshot.redactedTexts?.get(ref.path);
    if (!item || !read || item.sha256 !== read.sha256 || read.redactionCount !== 0 || typeof excerpt !== "string" ||
      crypto.createHash("sha256").update(excerpt, "utf8").digest("hex") !== read.excerptDigest) return attention("prior-area-unread");
    if (ref.digest === item.sha256) return attention("prior-evidence-unchanged");
  }
  if (outline.mechanisms.some(item => item.evidence?.some(ref => prior.metadata.evidenceRefs.some(old =>
    old.path === ref.path && old.moduleId === ref.moduleId && old.symbolId === ref.symbolId)))) return attention("mechanism-present");
  for (const current of outline.mechanisms) {
    if (!Array.isArray(current.evidence) || current.diagnostics?.length) return attention("candidate-uncertain");
    const score = scorePair({...current, relations: []}, prior, {citedEvidence: true}).total;
    if (score >= THRESHOLDS.createBelow) return attention("rename-or-replacement-candidate");
  }
  if (typeof candidateKey !== "string" || !SAFE.test(candidateKey) || !Array.isArray(presencePasses) || presencePasses.length !== 2 ||
    presencePasses.some(pass => typeof pass?.contextId !== "string" || !SAFE.test(pass.contextId)) ||
    presencePasses[0].contextId === presencePasses[1].contextId) return attention("presence-incomplete");
  const catalog = makeEvidenceCatalog(codeSnapshot), expectedPaths = new Set(prior.metadata.evidenceRefs.map(ref => ref.path));
  for (const pass of presencePasses) {
    let answer;
    try { answer = validateModelAnswer("presence", pass.answer, {profile, evidenceKeys: [...catalog.keys()], candidateKeys: [candidateKey]}); }
    catch { return attention("presence-invalid"); }
    const verdict = answer.results[0];
    if (verdict.verdict !== "absent" || !verdict.evidenceKeys.every(key => expectedPaths.has(catalog.get(key)?.path))) return attention("presence-unconfirmed");
  }
  return {removeAllowed: true, reason: "mechanism_absent"};
}

module.exports = {assessAbsentMechanism};
