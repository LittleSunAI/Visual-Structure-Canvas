"use strict";

const crypto = require("node:crypto");
const {canonicalJson} = require("./canonical");
const {makeEvidenceCatalog} = require("./outline-builder");
const {validateModelAnswer, modelSchemas, JSON_LIMITS} = require("./model-contracts");
const {requireCapability} = require("./model-capability");
const {accountTransientUsage, waitForModelRetry} = require("./model-transient");

const CALL_LIMITS = Object.freeze({small: 2, medium: 6, large: 20});
const INPUT_LIMITS = Object.freeze({small: 250000, medium: 1500000, large: 4000000});
const OUTPUT_LIMITS = Object.freeze({small: 60000, medium: 300000, large: 800000});
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function fail(code) { const error = new Error(code); error.code = code; throw error; }

function inputFor(rows, textByKey) {
  const keys = [...new Set(rows.flatMap(row => row.evidenceKeys))].sort();
  return {
    candidates: rows,
    files: keys.map(evidenceKey => ({evidenceKey, content: textByKey.get(evidenceKey)})),
    instruction: "For each prior mechanism, decide whether it is present or absent in these current pinned source files. Return one verdict, cited evidence keys and a brief reason."
  };
}

function preparePresenceBatches(candidates, snapshot, inputByteLimit) {
  if (!Array.isArray(candidates) || !(snapshot?.redactedTexts instanceof Map) || !Number.isSafeInteger(inputByteLimit) || inputByteLimit < 1) throw new TypeError("Invalid presence inputs.");
  const catalog = makeEvidenceCatalog(snapshot);
  const keyByPath = new Map([...catalog].map(([key, ref]) => [ref.path, key]));
  const textByKey = new Map([...keyByPath].map(([path, key]) => [key, snapshot.redactedTexts.get(path)]));
  const seen = new Set(), rows = [], skipped = [];
  for (const item of [...candidates].sort((a, b) => a.prior.capsuleId < b.prior.capsuleId ? -1 : a.prior.capsuleId > b.prior.capsuleId ? 1 : 0)) {
    if (!SAFE.test(item?.candidateKey || "") || seen.has(item.candidateKey) || !item.prior?.metadata?.evidenceRefs?.length) throw new TypeError("Invalid presence candidate.");
    seen.add(item.candidateKey);
    const keys = [...new Set(item.prior.metadata.evidenceRefs.map(ref => keyByPath.get(ref.path)))].sort();
    if (!keys.length || keys.length > 8 || keys.some(key => !key || typeof textByKey.get(key) !== "string")) { skipped.push(item.candidateKey); continue; }
    const row = {candidateKey: item.candidateKey, title: item.prior.title, behavior: item.prior.behavior,
      boundaries: item.prior.boundaries, evidenceKeys: keys};
    if (Buffer.byteLength(canonicalJson(inputFor([row], textByKey)), "utf8") > inputByteLimit) { skipped.push(item.candidateKey); continue; }
    rows.push(row);
  }
  const batches = [];
  for (const row of rows) {
    const latest = batches.at(-1);
    if (latest && latest.length < 200 && Buffer.byteLength(canonicalJson(inputFor([...latest, row], textByKey)), "utf8") <= inputByteLimit) latest.push(row);
    else batches.push([row]);
  }
  return {batches, skipped, catalog, textByKey};
}

class PresenceRunner {
  constructor({adapter, capability, projectApproved = false, retryWait = waitForModelRetry} = {}) {
    if (!adapter || typeof adapter.invoke !== "function" || projectApproved !== true || typeof retryWait !== "function") fail("MODEL_CAPABILITY");
    this.adapter = adapter;
    this.capability = requireCapability(capability).capability;
    this.retryWait = retryWait;
  }

  async run({candidates, codeSnapshot, profile = "small", signal} = {}) {
    if (!CALL_LIMITS[profile]) throw new TypeError("Invalid presence profile.");
    const perCallLimit = Math.min(120000, Math.floor(this.capability.maxContextTokens * 0.7));
    const prepared = preparePresenceBatches(candidates, codeSnapshot, perCallLimit);
    const batches = prepared.batches.slice(0, CALL_LIMITS[profile] / 2);
    const skipped = [...prepared.skipped, ...prepared.batches.slice(CALL_LIMITS[profile] / 2).flat().map(row => row.candidateKey)];
    const usage = {input: 0, output: 0, calls: 0}, passes = new Map();
    const schema = modelSchemas(profile).presence;
    for (let pass = 0; pass < 2; pass += 1) for (const rows of batches) {
      if (signal?.aborted) fail("CANCELLED");
      if (usage.calls >= CALL_LIMITS[profile]) break;
      const input = inputFor(rows, prepared.textByKey);
      let accepted = null, contextId = null;
      for (let attempt = 0; attempt < 2 && usage.calls < CALL_LIMITS[profile]; attempt += 1) {
        if (signal?.aborted) fail("CANCELLED");
        contextId = `presence_${crypto.randomUUID().replace(/-/gu, "")}`;
        usage.calls += 1;
        let response;
        try { response = await this.adapter.invoke({phase: "presence", contextId, input, schema,
          tools: [], network: false, isolatedConversation: true, signal}); }
        catch (error) {
          if (signal?.aborted) fail("CANCELLED");
          if (!accountTransientUsage(error, usage, {perCallInput: perCallLimit,
            perCallOutput: this.capability.maxOutputTokens, totalInput: INPUT_LIMITS[profile], totalOutput: OUTPUT_LIMITS[profile]})) throw error;
          if (attempt === 0 && usage.calls < CALL_LIMITS[profile]) await this.retryWait({signal});
          continue;
        }
        if (signal?.aborted) fail("CANCELLED");
        if (!response || typeof response.text !== "string" || !response.usage ||
          !Number.isSafeInteger(response.usage.inputTokens) || !Number.isSafeInteger(response.usage.outputTokens) ||
          response.usage.inputTokens < 0 || response.usage.outputTokens < 0) fail("MODEL_CAPABILITY");
        if (response.usage.inputTokens > perCallLimit || response.usage.outputTokens > this.capability.maxOutputTokens ||
          Buffer.byteLength(response.text, "utf8") > JSON_LIMITS[profile].bytes) fail("RESOURCE_LIMIT");
        usage.input += response.usage.inputTokens;
        usage.output += response.usage.outputTokens;
        if (usage.input >= INPUT_LIMITS[profile] || usage.output >= OUTPUT_LIMITS[profile]) fail("RESOURCE_LIMIT");
        try {
          accepted = validateModelAnswer("presence", response.text, {profile,
            evidenceKeys: [...prepared.catalog.keys()], candidateKeys: rows.map(row => row.candidateKey)});
          const allowed = new Map(rows.map(row => [row.candidateKey, new Set(row.evidenceKeys)]));
          if (accepted.results.some(row => row.evidenceKeys.some(key => !allowed.get(row.candidateKey).has(key)))) throw new TypeError("Presence decision cites unrelated evidence.");
          break;
        } catch {
          accepted = null;
        }
      }
      if (!accepted) continue;
      for (const row of accepted.results) {
        const current = passes.get(row.candidateKey) || [];
        current.push({contextId, answer: {results: [row]}});
        passes.set(row.candidateKey, current);
      }
    }
    for (const rows of batches) for (const row of rows) if (passes.get(row.candidateKey)?.length !== 2) {
      passes.delete(row.candidateKey);
      skipped.push(row.candidateKey);
    }
    return {passes, skipped, usage};
  }
}

module.exports = {CALL_LIMITS, PresenceRunner, preparePresenceBatches};
