"use strict";

const {canonicalJson} = require("./canonical");
const {makeEvidenceCatalog} = require("./outline-builder");
const {validateModelAnswer, modelSchemas, JSON_LIMITS} = require("./model-contracts");
const {requireCapability} = require("./model-capability");
const {accountTransientUsage, waitForModelRetry} = require("./model-transient");

const CALL_LIMITS = Object.freeze({small: 1, medium: 4, large: 8});
const INPUT_LIMITS = Object.freeze({small: 250000, medium: 1500000, large: 4000000});
const OUTPUT_LIMITS = Object.freeze({small: 60000, medium: 300000, large: 800000});
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function fail(code) { const error = new Error(code); error.code = code; throw error; }
function refKey(ref) { return [ref.path, ref.moduleId || "", ref.symbolId || "", ref.digest].join("\0"); }
function clusterKey(cluster) {
  return `${cluster.oldCapsuleIds.join("\0")}\u0001${cluster.newLocalMechanismIds.join("\0")}`;
}

function prepareTransitionBatches(clusters) {
  if (!Array.isArray(clusters)) throw new TypeError("Invalid transition clusters.");
  const seen = new Set(), tuples = new Set();
  const ordered = clusters.map(cluster => {
    if (!ID.test(cluster?.candidateKey) || seen.has(cluster.candidateKey) ||
      !["split", "merge"].includes(cluster.kind) ||
      !Array.isArray(cluster.oldCapsuleIds) || !Array.isArray(cluster.newLocalMechanismIds) ||
      !Array.isArray(cluster.prior) || !Array.isArray(cluster.current) ||
      !cluster.oldCapsuleIds.length || !cluster.newLocalMechanismIds.length ||
      cluster.oldCapsuleIds.length > 64 || cluster.newLocalMechanismIds.length > 64 ||
      cluster.oldCapsuleIds.length !== cluster.prior.length ||
      cluster.newLocalMechanismIds.length !== cluster.current.length ||
      cluster.kind === "split" && (cluster.oldCapsuleIds.length !== 1 || cluster.newLocalMechanismIds.length < 2) ||
      cluster.kind === "merge" && (cluster.oldCapsuleIds.length < 2 || cluster.newLocalMechanismIds.length !== 1) ||
      [...cluster.oldCapsuleIds, ...cluster.newLocalMechanismIds].some(id => !ID.test(id)) ||
      new Set(cluster.oldCapsuleIds).size !== cluster.oldCapsuleIds.length ||
      new Set(cluster.newLocalMechanismIds).size !== cluster.newLocalMechanismIds.length ||
      cluster.oldCapsuleIds.some((id, index) => index && cluster.oldCapsuleIds[index - 1] > id) ||
      cluster.newLocalMechanismIds.some((id, index) => index && cluster.newLocalMechanismIds[index - 1] > id) ||
      tuples.has(clusterKey(cluster)))
      throw new TypeError("Invalid transition cluster.");
    seen.add(cluster.candidateKey); tuples.add(clusterKey(cluster));
    return cluster;
  }).sort((a, b) => clusterKey(a) < clusterKey(b) ? -1 : clusterKey(a) > clusterKey(b) ? 1 : 0);
  const batches = [];
  for (let index = 0; index < ordered.length; index += 200) batches.push(ordered.slice(index, index + 200));
  return batches;
}

function projectBatch(rows, catalog) {
  const keysByRef = new Map([...catalog].map(([key, ref]) => [refKey(ref), key]));
  const allowedByCandidate = new Map();
  const candidates = rows.map(row => {
    const project = (item, current) => {
      if (typeof item?.title !== "string" || !Array.isArray(item.behavior) ||
        !Array.isArray(item.boundaries) || !Array.isArray(item.evidence))
        throw new TypeError("Invalid transition member.");
      const evidenceKeys = item.evidence.map(ref => keysByRef.get(refKey(ref))).filter(Boolean);
      if (current && (!evidenceKeys.length || evidenceKeys.length !== item.evidence.length))
        throw new TypeError("Transition has unpinned current evidence.");
      return {title: item.title, behavior: item.behavior, boundaries: item.boundaries, evidenceKeys};
    };
    const prior = row.prior.map(item => project(item, false));
    const current = row.current.map(item => project(item, true));
    allowedByCandidate.set(row.candidateKey, new Set([...prior, ...current].flatMap(item => item.evidenceKeys)));
    return {candidateKey: row.candidateKey, kind: row.kind, prior, current};
  });
  return {candidates, allowedByCandidate};
}

class TransitionRunner {
  constructor({adapter, capability, projectApproved = false, retryWait = waitForModelRetry} = {}) {
    if (!adapter || typeof adapter.invoke !== "function" || projectApproved !== true || typeof retryWait !== "function") fail("MODEL_CAPABILITY");
    this.adapter = adapter;
    this.capability = requireCapability(capability).capability;
    this.retryWait = retryWait;
  }

  async run({clusters, codeSnapshot, profile = "small", signal} = {}) {
    if (!CALL_LIMITS[profile]) throw new TypeError("Invalid transition resource profile.");
    const batches = prepareTransitionBatches(clusters);
    const catalog = makeEvidenceCatalog(codeSnapshot), schemas = modelSchemas(profile);
    const usage = {input: 0, output: 0, calls: 0}, answers = [], unresolvedCandidateKeys = [];
    for (const rows of batches) {
      if (signal?.aborted) fail("CANCELLED");
      if (usage.calls >= CALL_LIMITS[profile]) {
        unresolvedCandidateKeys.push(...rows.map(row => row.candidateKey));
        continue;
      }
      const {candidates, allowedByCandidate} = projectBatch(rows, catalog);
      const input = {candidates,
        instruction: "For each proposed cluster, return one split, merge, not_transition, or uncertain verdict with cited evidence keys and a brief reason."};
      if (Buffer.byteLength(canonicalJson(input), "utf8") >
        Math.min(120000, Math.floor(this.capability.maxContextTokens * 0.7))) fail("RESOURCE_LIMIT");
      let answer = null;
      for (let attempt = 0; attempt < 2 && usage.calls < CALL_LIMITS[profile]; attempt += 1) {
        if (signal?.aborted) fail("CANCELLED");
        usage.calls += 1;
        let response;
        try { response = await this.adapter.invoke({phase: "transition", input,
          schema: schemas.transition, tools: [], network: false, isolatedConversation: true, signal}); }
        catch (error) {
          if (signal?.aborted) fail("CANCELLED");
          if (!accountTransientUsage(error, usage, {perCallInput: Math.min(120000, Math.floor(this.capability.maxContextTokens * 0.7)),
            perCallOutput: this.capability.maxOutputTokens, totalInput: INPUT_LIMITS[profile], totalOutput: OUTPUT_LIMITS[profile]})) throw error;
          if (attempt === 0 && usage.calls < CALL_LIMITS[profile]) await this.retryWait({signal});
          continue;
        }
        if (signal?.aborted) fail("CANCELLED");
        if (!response || typeof response.text !== "string" || !response.usage ||
          !Number.isSafeInteger(response.usage.inputTokens) || !Number.isSafeInteger(response.usage.outputTokens) ||
          response.usage.inputTokens < 0 || response.usage.outputTokens < 0) fail("MODEL_CAPABILITY");
        if (response.usage.inputTokens > Math.min(120000, Math.floor(this.capability.maxContextTokens * 0.7)) ||
          response.usage.outputTokens > this.capability.maxOutputTokens ||
          Buffer.byteLength(response.text, "utf8") > JSON_LIMITS[profile].bytes) fail("RESOURCE_LIMIT");
        usage.input += response.usage.inputTokens; usage.output += response.usage.outputTokens;
        if (usage.input >= INPUT_LIMITS[profile] || usage.output >= OUTPUT_LIMITS[profile]) fail("RESOURCE_LIMIT");
        try {
          const candidateAnswer = validateModelAnswer("transition", response.text, {profile,
            evidenceKeys: [...catalog.keys()], candidateKeys: rows.map(row => row.candidateKey)});
          for (const result of candidateAnswer.results) if (result.evidenceKeys.some(key =>
            !allowedByCandidate.get(result.candidateKey).has(key)))
            throw new TypeError("Transition cites unrelated evidence.");
          answer = candidateAnswer;
          break;
        } catch { /* The next attempt consumes the same transition category quota. */ }
      }
      if (answer) answers.push(answer);
      else unresolvedCandidateKeys.push(...rows.map(row => row.candidateKey));
    }
    return {answers, unresolvedCandidateKeys, usage};
  }
}

module.exports = {CALL_LIMITS, TransitionRunner, prepareTransitionBatches, projectBatch};
