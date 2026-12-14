"use strict";

const crypto = require("node:crypto");
const {canonicalDigest} = require("./canonical");
const {scorePair, assessPair, canCreate} = require("./matching-policy");
const {makeEvidenceCatalog} = require("./outline-builder");
const {validateModelAnswer} = require("./model-contracts");
const {validateTechnicalCapsuleBody} = require("./spaces");
const {KINDS} = require("./graph-connections");

function hash(value) { return crypto.createHash("sha256").update(value, "utf8").digest("hex"); }
function refKey(ref) { return [ref.path, ref.moduleId || "", ref.symbolId || "", ref.digest].join("\0"); }

function priorFields(body, markdown) {
  const metadata = validateTechnicalCapsuleBody(body);
  if (metadata.evidenceDigest !== canonicalDigest(metadata.evidenceRefs)) throw new TypeError("Technical evidence digest is inconsistent.");
  if (typeof markdown !== "string" || !markdown.startsWith("# ")) throw new TypeError("Technical document is unavailable for matching.");
  const sections = new Map();
  let heading = null;
  for (const line of markdown.split("\n")) {
    if (line.startsWith("## ")) { heading = line.slice(3).trim(); sections.set(heading, []); }
    else if (heading) sections.get(heading).push(line);
  }
  const bullets = name => (sections.get(name) || []).filter(line => line.startsWith("- ")).map(line => line.slice(2));
  if (!sections.has("Поведение") || !sections.has("Границы")) throw new TypeError("Technical document lacks matching sections.");
  return {title: metadata.displayTitle, behavior: bullets("Поведение"), boundaries: bullets("Границы"), evidence: metadata.evidenceRefs, relations: [], metadata};
}

function identityEvidence(current, prior, codeSnapshot) {
  const refs = prior.metadata.evidenceRefs;
  if (prior.metadata.evidenceDigest !== canonicalDigest(refs) || refs.length !== current.evidence.length) return null;
  const old = refs.map(refKey).sort(), now = current.evidence.map(refKey).sort();
  if (old.every((value, index) => value === now[index])) return current.evidence;
  if (!Array.isArray(codeSnapshot?.inventory) || codeSnapshot.denied?.length ||
    codeSnapshot.diagnostics?.some(item => item.severity === "blocking")) return null;
  const inventory = new Map(), pathsByDigest = new Map();
  for (const item of codeSnapshot.inventory) {
    if (inventory.has(item.path)) return null;
    inventory.set(item.path, item.sha256);
    const paths = pathsByDigest.get(item.sha256) || [];
    paths.push(item.path); pathsByDigest.set(item.sha256, paths);
  }
  const unused = [...current.evidence], normalized = [];
  for (const oldRef of refs) {
    const matching = unused.map((ref, index) => ({ref, index})).filter(({ref}) =>
      ref.digest === oldRef.digest && ((ref.moduleId || "") === (oldRef.moduleId || "") ||
        ref.path !== oldRef.path && oldRef.moduleId === `mod_${hash(oldRef.path).slice(0, 24)}` &&
        ref.moduleId === `mod_${hash(ref.path).slice(0, 24)}`) &&
      (ref.symbolId || "") === (oldRef.symbolId || "") && inventory.get(ref.path) === ref.digest &&
      (ref.path === oldRef.path || !inventory.has(oldRef.path) &&
        pathsByDigest.get(ref.digest)?.length === 1));
    if (matching.length !== 1) return null;
    const [{ref, index}] = matching;
    unused.splice(index, 1);
    normalized.push({...ref, path: oldRef.path, moduleId: oldRef.moduleId});
  }
  return unused.length ? null : normalized;
}

function evidenceIdentity(refs) {
  return canonicalDigest(refs.map(ref => ({path: ref.path, moduleId: ref.moduleId || null,
    symbolId: ref.symbolId || null, digest: ref.digest})).sort((a, b) =>
    a.path.localeCompare(b.path) || (a.moduleId || "").localeCompare(b.moduleId || "") ||
    (a.symbolId || "").localeCompare(b.symbolId || "") || a.digest.localeCompare(b.digest)));
}

function comparableRelations(outline, prior, projection) {
  const current = new Map(outline.mechanisms.map(item => [item.localId, item]));
  const previous = new Map(prior.map(item => [item.capsuleId, item]));
  if (current.size !== outline.mechanisms.length || previous.size !== prior.length)
    throw new TypeError("Duplicate relation endpoint.");
  const identities = entries => {
    const byId = new Map(), counts = new Map(), refOwners = new Map(), refsById = new Map();
    for (const [id, item] of entries) {
      const identity = evidenceIdentity(item.evidence);
      byId.set(id, identity);
      counts.set(identity, (counts.get(identity) || 0) + 1);
      const refs = item.evidence.map(refKey);
      refsById.set(id, refs);
      for (const ref of refs) refOwners.set(ref, (refOwners.get(ref) || 0) + 1);
    }
    const isolated = new Set([...refsById].filter(([, refs]) =>
      refs.every(ref => refOwners.get(ref) === 1)).map(([id]) => id));
    return {byId, counts, isolated};
  };
  const now = identities(current), old = identities(previous);
  const comparable = identity => now.counts.get(identity) === 1 && old.counts.get(identity) === 1;
  const oldIdByIdentity = new Map([...old.byId].map(([id, identity]) => [identity, id]));
  const isolatedIdentities = new Set([...now.byId].filter(([id, identity]) =>
    now.isolated.has(id) && comparable(identity) &&
    old.isolated.has(oldIdByIdentity.get(identity)))
    .map(([, identity]) => identity));
  const currentRelations = new Map([...current.keys()].map(id => [id, []]));
  const priorRelations = new Map([...previous.keys()].map(id => [id, []]));
  if (!projection) return {currentRelations, priorRelations};
  if (!Array.isArray(projection.connections)) throw new TypeError("Technical relation graph is missing.");
  for (const relation of outline.relations) {
    if (!KINDS.has(relation?.kind) || !current.has(relation.fromLocalId) ||
      !current.has(relation.toLocalId)) throw new TypeError("Invalid current relation endpoint.");
    const neighborEvidenceIdentity = now.byId.get(relation.toLocalId);
    if (isolatedIdentities.has(now.byId.get(relation.fromLocalId)) &&
      isolatedIdentities.has(neighborEvidenceIdentity))
      currentRelations.get(relation.fromLocalId).push({kind: relation.kind, neighborEvidenceIdentity});
  }
  for (const relation of projection.connections) {
    const from = relation?.from?.id, to = relation?.to?.id;
    if (!KINDS.has(relation?.label) || !previous.has(from) || !previous.has(to))
      throw new TypeError("Invalid prior technical relation endpoint.");
    const neighborEvidenceIdentity = old.byId.get(to);
    if (isolatedIdentities.has(old.byId.get(from)) &&
      isolatedIdentities.has(neighborEvidenceIdentity))
      priorRelations.get(from).push({kind: relation.label, neighborEvidenceIdentity});
  }
  return {currentRelations, priorRelations};
}

function prepareMatchCandidates({sessionId, outline, technicalSnapshot, codeSnapshot = null} = {}) {
  if (!/^ims_[A-Za-z0-9._:-]+$/u.test(sessionId) || !outline || !Array.isArray(outline.mechanisms) || !Array.isArray(outline.relations) || !technicalSnapshot || !Array.isArray(technicalSnapshot.capsules) || !(technicalSnapshot.bodies instanceof Map) || !(technicalSnapshot.markdown instanceof Map)) throw new TypeError("Invalid matching inputs.");
  const prior = technicalSnapshot.capsules.map(target => {
    const body = technicalSnapshot.bodies.get(target.capsuleId), markdown = technicalSnapshot.markdown.get(target.capsuleId);
    if (!body || !markdown) throw new TypeError("Incomplete technical target snapshot.");
    const fields = priorFields(body, markdown);
    if (fields.metadata.mechanismId !== target.mechanismId) throw new TypeError("Technical identity mismatch.");
    return {capsuleId: target.capsuleId, mechanismId: target.mechanismId, ...fields};
  });
  if (new Set(prior.map(item => item.mechanismId)).size !== prior.length) throw new TypeError("Duplicate prior mechanism identity.");
  const relations = comparableRelations(outline, prior, technicalSnapshot.semanticProjection);
  for (const item of prior) item.relations = relations.priorRelations.get(item.capsuleId);
  const grouped = new Map(), modelRows = [];
  for (const mechanism of outline.mechanisms) {
    const current = {...mechanism, relations: relations.currentRelations.get(mechanism.localId)};
    const pairs = prior.map(target => {
      const normalizedEvidence = identityEvidence(mechanism, target, codeSnapshot);
      const identityProof = normalizedEvidence !== null;
      const scores = scorePair({...current, evidence: normalizedEvidence || current.evidence}, target,
        {identityProof, citedEvidence: mechanism.evidence.length > 0 && target.evidence.length > 0});
      return {target, scores, identityProof};
    }).sort((a, b) => b.scores.total - a.scores.total || (a.target.capsuleId < b.target.capsuleId ? -1 : a.target.capsuleId > b.target.capsuleId ? 1 : 0));
    const proofCount = pairs.filter(item => item.identityProof).length;
    const identity = pairs.find(item => item.identityProof) || null;
    const otherCandidates = pairs.filter(item => !item.identityProof && item.scores.total >= 0.25);
    const freeSlots = identity ? 3 : 4;
    const tie = otherCandidates.length > freeSlots && otherCandidates[freeSlots - 1].scores.total === otherCandidates[freeSlots].scores.total;
    const candidatePairs = proofCount > 1 || tie ? [] : [...(identity ? [identity] : []), ...otherCandidates.slice(0, freeSlots)];
    const candidates = candidatePairs.map(item => {
      const candidateKey = `match_${hash(`${sessionId}\0${mechanism.localId}\0${item.target.capsuleId}`).slice(0, 24)}`;
      const candidate = {candidateKey, localId: mechanism.localId, targetCapsuleId: item.target.capsuleId, targetMechanismId: item.target.mechanismId, scores: item.scores};
      modelRows.push({candidateKey, current: {title: mechanism.title, purpose: mechanism.purpose, behavior: mechanism.behavior, boundaries: mechanism.boundaries, evidence: mechanism.evidence}, prior: {title: item.target.title, behavior: item.target.behavior, boundaries: item.target.boundaries, evidence: item.target.evidence}});
      return candidate;
    });
    grouped.set(mechanism.localId, {mechanism, candidates, bestOverall: pairs[0]?.scores.total || 0, blocked: proofCount > 1 || tie});
  }
  if (new Set(modelRows.map(item => item.candidateKey)).size !== modelRows.length) throw new TypeError("Match candidate key collision.");
  const batches = [];
  for (let index = 0; index < modelRows.length; index += 200) batches.push(modelRows.slice(index, index + 200));
  return {grouped, prior, batches};
}

function resolveMatchDecisions(prepared, answers, {codeSnapshot, profile = "small"} = {}) {
  if (!prepared || !Array.isArray(prepared.batches) || !Array.isArray(answers) || answers.length !== prepared.batches.length) throw new TypeError("Incomplete match verdict batches.");
  const catalog = makeEvidenceCatalog(codeSnapshot), evidenceKeys = [...catalog.keys()], verdicts = new Map();
  const retainPriorIds = new Set();
  const candidatesByKey = new Map([...prepared.grouped.values()].flatMap(group => group.candidates)
    .map(item => [item.candidateKey, item]));
  const keysByRef = new Map([...catalog].map(([key, ref]) => [refKey(ref), key]));
  for (let index = 0; index < answers.length; index += 1) {
    const rows = prepared.batches[index];
    if (answers[index] === null) {
      for (const row of rows) {
        const candidate = candidatesByKey.get(row.candidateKey);
        if (!candidate) throw new TypeError("Unresolved match row has no candidate.");
        retainPriorIds.add(candidate.targetCapsuleId);
      }
      continue;
    }
    const answer = validateModelAnswer("match", answers[index], {profile, evidenceKeys, candidateKeys: rows.map(item => item.candidateKey)});
    const rowsByKey = new Map(rows.map(row => [row.candidateKey, row]));
    for (const item of answer.results) {
      const row = rowsByKey.get(item.candidateKey);
      const allowed = new Set([...row.current.evidence, ...row.prior.evidence].map(ref => keysByRef.get(refKey(ref))).filter(Boolean));
      if (item.evidenceKeys.some(key => !allowed.has(key))) throw new TypeError("Match verdict cites unrelated evidence.");
      verdicts.set(item.candidateKey, item.verdict);
    }
  }
  const inventory = new Map(codeSnapshot.inventory.map(item => [item.path, item.sha256]));
  const blocking = (codeSnapshot.diagnostics || []).some(item => item.severity === "blocking");
  const decisions = [], matchedTargets = new Map();
  for (const [localId, group] of prepared.grouped) {
    const {mechanism, candidates, bestOverall} = group;
    const fullEvidenceCoverage = mechanism.evidence.every(ref => inventory.get(ref.path) === ref.digest);
    let action = "ATTENTION", targetCapsuleId = null;
    if (!group.blocked && !blocking && fullEvidenceCoverage) {
      const remaining = candidates.filter(item => verdicts.get(item.candidateKey) !== "different");
      if (remaining.length && remaining.every(item => verdicts.get(item.candidateKey) === "same")) {
        const first = remaining[0], margin = Math.max(0, first.scores.total - (remaining[1]?.scores.total || 0));
        if (assessPair(first.scores, {verdict: "same", confidence: mechanism.confidence, margin}) === "MATCH") {
          action = "MATCH"; targetCapsuleId = first.targetCapsuleId;
        }
      } else if (!remaining.length && canCreate({confidence: mechanism.confidence, bestCandidateScore: bestOverall, fullEvidenceCoverage, blocking, allCandidatesDifferent: true})) action = "CREATE";
    }
    decisions.push({localId, action, targetCapsuleId});
    if (action === "MATCH") {
      const contenders = matchedTargets.get(targetCapsuleId) || [];
      contenders.push(localId); matchedTargets.set(targetCapsuleId, contenders);
    }
  }
  for (const item of decisions) if (item.targetCapsuleId && matchedTargets.get(item.targetCapsuleId).length > 1) { item.action = "ATTENTION"; item.targetCapsuleId = null; }
  for (const item of decisions) if (item.targetCapsuleId && retainPriorIds.has(item.targetCapsuleId)) {
    item.action = "ATTENTION";
    item.targetCapsuleId = null;
  }
  const resolved = new Set(decisions.filter(item => item.action === "MATCH").map(item => item.targetCapsuleId));
  const unmatchedPrior = prepared.prior.filter(item => !resolved.has(item.capsuleId)).map(item => item.capsuleId);
  return {decisions, unmatchedPrior, retainPriorIds};
}

module.exports = {priorFields, prepareMatchCandidates, resolveMatchDecisions};
