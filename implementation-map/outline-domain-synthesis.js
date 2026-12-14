"use strict";

const {canonicalJson} = require("./canonical");
const {makeEvidenceCatalog} = require("./outline-builder");
const {mechanismConfidence, textSimilarity} = require("./matching-policy");
const {validateModelAnswer} = require("./model-contracts");
const {DOMAIN_LIMITS} = require("./outline-domain-planner");

function uniqueSorted(values) { return [...new Set(values)].sort(); }
function behaviorCovered(domain, final) {
  return domain.behavior.every(item => final.behaviorSet.has(item) ||
    // A shared generic prefix must not make two different mechanisms equivalent.
    final.mechanism.behavior.some(candidate => textSimilarity(item, candidate) >= 0.6));
}
function compactMechanism(mechanism) {
  return {
    key: mechanism.key,
    title: mechanism.title,
    purpose: mechanism.purpose,
    behavior: [...new Set(mechanism.behavior)],
    boundaries: [...new Set(mechanism.boundaries)],
    parts: mechanism.parts.map(part => ({...part})),
    relations: mechanism.relations.map(relation => ({...relation, evidenceKeys: uniqueSorted(relation.evidenceKeys)}))
      .sort((a, b) => {
        const left = canonicalJson(a), right = canonicalJson(b);
        return left < right ? -1 : left > right ? 1 : 0;
      }),
    evidenceKeys: uniqueSorted(mechanism.evidenceKeys)
  };
}

function compactDomainAnswers({passes, answers, snapshot, profile} = {}) {
  if (!DOMAIN_LIMITS[profile] || !Array.isArray(passes) || !Array.isArray(answers) ||
    passes.length !== answers.length || passes.length > DOMAIN_LIMITS[profile])
    throw new TypeError("Invalid domain answer set.");
  const catalog = makeEvidenceCatalog(snapshot);
  const seenFiles = new Set();
  const domains = passes.map((pass, index) => {
    if (!Array.isArray(pass?.files) || !pass.files.length) throw new TypeError("Invalid domain pass.");
    const keys = [];
    for (const file of pass.files) {
      if (catalog.get(file.evidenceKey)?.path !== file.relativePath || seenFiles.has(file.relativePath))
        throw new TypeError("Domain evidence is unpinned or duplicated.");
      seenFiles.add(file.relativePath); keys.push(file.evidenceKey);
    }
    const answer = validateModelAnswer("outline", answers[index], {profile, evidenceKeys: keys});
    const mechanisms = answer.mechanisms.map(compactMechanism).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
    return {domainId: `domain_${String(index + 1).padStart(3, "0")}`, mechanisms};
  });
  if (seenFiles.size !== catalog.size) throw new TypeError("Domain answers omit pinned source files.");
  const compact = {domains};
  canonicalJson(compact);
  return compact;
}

function assertGlobalDomainCoverage({compact, finalAnswer, snapshot, profile} = {}) {
  if (!compact || !Array.isArray(compact.domains)) throw new TypeError("Invalid compact domain input.");
  const catalog = makeEvidenceCatalog(snapshot);
  const final = validateModelAnswer("outline", finalAnswer, {profile, evidenceKeys: [...catalog.keys()]});
  const finalByKey = new Map();
  for (const mechanism of final.mechanisms) {
    const candidate = {keys: new Set(mechanism.evidenceKeys), behaviorSet: new Set(mechanism.behavior), mechanism};
    for (const key of candidate.keys) {
      const rows = finalByKey.get(key) || [];
      rows.push(candidate); finalByKey.set(key, rows);
    }
  }
  const missing = [];
  domains: for (const domain of compact.domains) for (const mechanism of domain.mechanisms) {
    const refs = mechanism.evidenceKeys.map(key => catalog.get(key));
    if (refs.some(ref => !ref)) throw new TypeError("Domain evidence key is unknown.");
    if (mechanismConfidence(refs) < 0.8) continue;
    const shortlist = mechanism.evidenceKeys.map(key => finalByKey.get(key) || [])
      .sort((a, b) => a.length - b.length)[0] || [];
    if (!shortlist.some(candidate =>
      mechanism.evidenceKeys.every(key => candidate.keys.has(key)) && behaviorCovered(mechanism, candidate))) {
      missing.push({domainId: domain.domainId, mechanismKey: mechanism.key, evidenceKeys: [...mechanism.evidenceKeys]});
      if (missing.length === 64) break domains;
    }
  }
  if (missing.length) {
    const error = new Error("Global outline omits high-confidence domain evidence.");
    error.code = "OUTLINE_BLOCKED"; error.missing = missing; throw error;
  }
  return final;
}

module.exports = {compactDomainAnswers, assertGlobalDomainCoverage};
