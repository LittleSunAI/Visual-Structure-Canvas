"use strict";

const {canonicalJson} = require("./canonical");
const {makeEvidenceCatalog} = require("./outline-builder");
const {validateModelAnswer, modelSchemas, JSON_LIMITS} = require("./model-contracts");
const {requireCapability} = require("./model-capability");
const {accountTransientUsage, waitForModelRetry} = require("./model-transient");

const CALL_LIMITS = Object.freeze({small: 3, medium: 16, large: 44});
const INPUT_LIMITS = Object.freeze({small: 250000, medium: 1500000, large: 4000000});
const OUTPUT_LIMITS = Object.freeze({small: 60000, medium: 300000, large: 800000});

function fail(code) { const error = new Error(code); error.code = code; throw error; }

function refKey(ref) { return [ref.path, ref.moduleId || "", ref.symbolId || "", ref.digest].join("\0"); }

function projectBatch(rows, catalog) {
  const keysByRef = new Map([...catalog].map(([key, ref]) => [refKey(ref), key]));
  const allowedByCandidate = new Map();
  const candidates = rows.map(row => {
    const currentKeys = row.current.evidence.map(ref => keysByRef.get(refKey(ref)));
    if (!currentKeys.length || currentKeys.some(key => !key)) throw new TypeError("Match row has unpinned current evidence.");
    const priorKeys = row.prior.evidence.map(ref => keysByRef.get(refKey(ref))).filter(Boolean);
    const cited = [...new Set([...currentKeys, ...priorKeys])];
    allowedByCandidate.set(row.candidateKey, new Set(cited));
    return {
      candidateKey: row.candidateKey,
      current: {title: row.current.title, purpose: row.current.purpose, behavior: row.current.behavior, boundaries: row.current.boundaries, evidenceKeys: currentKeys},
      prior: {title: row.prior.title, behavior: row.prior.behavior, boundaries: row.prior.boundaries, evidenceKeys: priorKeys}
    };
  });
  return {candidates, allowedByCandidate};
}

class MatchRunner {
  constructor({adapter, capability, projectApproved = false, retryWait = waitForModelRetry} = {}) {
    if (!adapter || typeof adapter.invoke !== "function" || projectApproved !== true || typeof retryWait !== "function") fail("MODEL_CAPABILITY");
    this.adapter = adapter;
    this.capability = requireCapability(capability).capability;
    this.retryWait = retryWait;
  }

  async run({prepared, codeSnapshot, profile = "small", signal} = {}) {
    if (!CALL_LIMITS[profile] || !prepared || !Array.isArray(prepared.batches)) throw new TypeError("Invalid matching run input.");
    if (prepared.batches.some(batch => !Array.isArray(batch) || batch.length < 1 || batch.length > 200)) fail("RESOURCE_LIMIT");
    const catalog = makeEvidenceCatalog(codeSnapshot), schemas = modelSchemas(profile);
    const usage = {input: 0, output: 0, calls: 0}, answers = [];
    for (const rows of prepared.batches) {
      if (signal?.aborted) fail("CANCELLED");
      if (usage.calls >= CALL_LIMITS[profile]) { answers.push(null); continue; }
      const {candidates, allowedByCandidate} = projectBatch(rows, catalog);
      const input = {candidates, instruction: "For each candidate, return one same, different, or uncertain verdict with cited evidence keys and a brief reason."};
      const inputBytes = Buffer.byteLength(canonicalJson(input), "utf8");
      if (inputBytes > Math.min(120000, Math.floor(this.capability.maxContextTokens * 0.7))) fail("RESOURCE_LIMIT");
      let answer = null;
      for (let attempt = 0; attempt < 2 && usage.calls < CALL_LIMITS[profile]; attempt += 1) {
        if (signal?.aborted) fail("CANCELLED");
        usage.calls += 1;
        let response;
        try { response = await this.adapter.invoke({phase: "match", input, schema: schemas.match, tools: [], network: false, isolatedConversation: true, signal}); }
        catch (error) {
          if (signal?.aborted) fail("CANCELLED");
          if (!accountTransientUsage(error, usage, {perCallInput: Math.min(120000, Math.floor(this.capability.maxContextTokens * 0.7)),
            perCallOutput: this.capability.maxOutputTokens, totalInput: INPUT_LIMITS[profile], totalOutput: OUTPUT_LIMITS[profile]})) throw error;
          if (attempt === 0 && usage.calls < CALL_LIMITS[profile]) await this.retryWait({signal});
          continue;
        }
        if (signal?.aborted) fail("CANCELLED");
        if (!response || typeof response.text !== "string" || !response.usage || !Number.isSafeInteger(response.usage.inputTokens) || !Number.isSafeInteger(response.usage.outputTokens) || response.usage.inputTokens < 0 || response.usage.outputTokens < 0) fail("MODEL_CAPABILITY");
        if (response.usage.inputTokens > Math.min(120000, Math.floor(this.capability.maxContextTokens * 0.7)) || response.usage.outputTokens > this.capability.maxOutputTokens || Buffer.byteLength(response.text, "utf8") > JSON_LIMITS[profile].bytes) fail("RESOURCE_LIMIT");
        usage.input += response.usage.inputTokens; usage.output += response.usage.outputTokens;
        if (usage.input >= INPUT_LIMITS[profile] || usage.output >= OUTPUT_LIMITS[profile]) fail("RESOURCE_LIMIT");
        try {
          const candidateAnswer = validateModelAnswer("match", response.text, {profile, evidenceKeys: [...catalog.keys()], candidateKeys: rows.map(row => row.candidateKey)});
          for (const result of candidateAnswer.results) if (result.evidenceKeys.some(key => !allowedByCandidate.get(result.candidateKey).has(key))) throw new TypeError("Decision cites unrelated evidence.");
          answer = candidateAnswer;
          break;
        } catch { /* Unverified rows remain unresolved after the bounded retry. */ }
      }
      answers.push(answer);
    }
    return {answers, usage};
  }
}

module.exports = {CALL_LIMITS, MatchRunner, projectBatch};
