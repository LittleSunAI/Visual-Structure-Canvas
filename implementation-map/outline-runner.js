"use strict";

const {canonicalJson} = require("./canonical");
const {JSON_LIMITS, modelSchemas, validateModelAnswer} = require("./model-contracts");
const {requireCapability} = require("./model-capability");
const {accountTransientUsage, waitForModelRetry} = require("./model-transient");
const {makeEvidenceCatalog, buildCanonicalOutline} = require("./outline-builder");
const {planOutlineDomains, DOMAIN_LIMITS} = require("./outline-domain-planner");
const {compactDomainAnswers, assertGlobalDomainCoverage} = require("./outline-domain-synthesis");

const PROFILE_BUDGETS = Object.freeze({
  small: {authorCalls: 2, reviews: 2, inputTokens: 250000, outputTokens: 60000, wallMs: 20 * 60 * 1000},
  medium: {authorCalls: 14, reviews: 2, inputTokens: 1500000, outputTokens: 300000, wallMs: 90 * 60 * 1000},
  large: {authorCalls: 42, reviews: 2, inputTokens: 4000000, outputTokens: 800000, wallMs: 240 * 60 * 1000}
});

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function limitedInput(value, capability) {
  const serialized = canonicalJson(value);
  const byteLength = Buffer.byteLength(serialized, "utf8");
  // UTF-8 bytes are a conservative upper bound until an exact local tokenizer is available.
  if (byteLength > Math.min(120000, Math.floor(capability.maxContextTokens * 0.7))) fail("RESOURCE_LIMIT");
  return value;
}

class OutlineRunner {
  constructor({adapter, capability, projectApproved = false, clock = () => Date.now(), retryWait = waitForModelRetry} = {}) {
    if (!adapter || typeof adapter.invoke !== "function" || projectApproved !== true || typeof retryWait !== "function") fail("MODEL_CAPABILITY");
    this.capability = requireCapability(capability).capability;
    this.adapter = adapter;
    this.clock = clock;
    this.retryWait = retryWait;
  }

  async run({snapshot, profile = "small", signal} = {}) {
    const budget = PROFILE_BUDGETS[profile];
    if (!budget) throw new TypeError("Invalid outline profile.");
    if (signal?.aborted) fail("CANCELLED");
    const catalog = makeEvidenceCatalog(snapshot);
    const keysByPath = new Map([...catalog].map(([key, ref]) => [ref.path, key]));
    if (!(snapshot.redactedTexts instanceof Map)) throw new TypeError("Immutable redacted source snapshot is required.");
    const files = [...snapshot.redactedTexts].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([relativePath, content]) => {
      const evidenceKey = keysByPath.get(relativePath);
      if (!evidenceKey || typeof content !== "string") throw new TypeError("Unpinned source excerpt.");
      return {evidenceKey, relativePath, content};
    });
    if (files.length !== catalog.size) throw new TypeError("Incomplete source excerpt snapshot.");
    const domainPasses = profile === "small" ? [] : planOutlineDomains(snapshot, {profile, maxContextTokens: this.capability.maxContextTokens});
    const sourceInput = profile === "small" ? limitedInput({files, instruction: "Describe the complete implementation as mechanisms. Reference only supplied evidence keys. Return JSON matching the outline schema."}, this.capability) : null;
    const schemas = modelSchemas(profile), started = this.clock();
    const usage = {input: 0, output: 0, calls: 0};
    let authorAttempts = 0, reviewAttempts = 0, domainAttempts = 0;
    const invoke = async (phase, input) => {
      if (signal?.aborted) fail("CANCELLED");
      if (this.clock() - started > budget.wallMs) fail("RESOURCE_LIMIT");
      limitedInput(input, this.capability);
      if (++usage.calls > budget.authorCalls + budget.reviews) fail("RESOURCE_LIMIT");
      const response = await this.adapter.invoke({phase, input, schema: schemas[phase], tools: [], network: false, isolatedConversation: true, signal});
      if (signal?.aborted) fail("CANCELLED");
      if (this.clock() - started > budget.wallMs) fail("RESOURCE_LIMIT");
      if (!response || typeof response.text !== "string" || !response.usage || !Number.isSafeInteger(response.usage.inputTokens) || !Number.isSafeInteger(response.usage.outputTokens) || response.usage.inputTokens < 0 || response.usage.outputTokens < 0) fail("MODEL_CAPABILITY");
      if (response.usage.inputTokens > Math.min(120000, Math.floor(this.capability.maxContextTokens * 0.7))) fail("RESOURCE_LIMIT");
      if (Buffer.byteLength(response.text, "utf8") > JSON_LIMITS[profile].bytes || response.usage.outputTokens > this.capability.maxOutputTokens) fail("RESOURCE_LIMIT");
      usage.input += response.usage.inputTokens; usage.output += response.usage.outputTokens;
      if (usage.input >= budget.inputTokens || usage.output >= budget.outputTokens) fail("RESOURCE_LIMIT");
      return response.text;
    };
    const domainAnswers = [];
    for (const pass of domainPasses) {
      let answer = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (++domainAttempts > DOMAIN_LIMITS[profile]) fail("RESOURCE_LIMIT");
        let text;
        try { text = await invoke("outline", pass); }
        catch (error) {
          if (signal?.aborted) fail("CANCELLED");
          if (!accountTransientUsage(error, usage, {perCallInput: Math.min(120000, Math.floor(this.capability.maxContextTokens * 0.7)),
            perCallOutput: this.capability.maxOutputTokens, totalInput: budget.inputTokens, totalOutput: budget.outputTokens})) throw error;
          if (attempt !== 0 || domainAttempts >= DOMAIN_LIMITS[profile]) throw error;
          await this.retryWait({signal});
          continue;
        }
        try {
          answer = validateModelAnswer("outline", text, {profile, evidenceKeys: pass.files.map(file => file.evidenceKey)});
          break;
        } catch {
          if (attempt === 1 || domainAttempts >= DOMAIN_LIMITS[profile]) fail("INVALID_MODEL_OUTPUT");
        }
      }
      domainAnswers.push(answer);
    }
    const compact = domainPasses.length ? compactDomainAnswers({passes: domainPasses, answers: domainAnswers, snapshot, profile}) : null;
    const languageByPath = new Map(snapshot.inventory.map(item => [item.path, item.language]));
    const finalInput = profile === "small" ? sourceInput : limitedInput({scope: "global", domains: compact?.domains || [],
      inventoryFacts: [...catalog].map(([evidenceKey, ref]) => ({evidenceKey, language: languageByPath.get(ref.path) || "config"})),
      instruction: "Synthesize one complete cross-domain mechanism graph. Use only pinned evidence keys; resolve duplicate mechanisms and cross-domain relations."}, this.capability);
    const author = async input => {
      if (++authorAttempts > 2) fail("INVALID_MODEL_OUTPUT");
      if (domainAttempts + authorAttempts > budget.authorCalls) fail("RESOURCE_LIMIT");
      let text;
      try { text = await invoke("outline", input); }
      catch (error) {
        if (signal?.aborted) fail("CANCELLED");
        if (!accountTransientUsage(error, usage, {perCallInput: Math.min(120000, Math.floor(this.capability.maxContextTokens * 0.7)),
          perCallOutput: this.capability.maxOutputTokens, totalInput: budget.inputTokens, totalOutput: budget.outputTokens})) throw error;
        if (authorAttempts >= 2 ||
          domainAttempts + authorAttempts >= budget.authorCalls) throw error;
        await this.retryWait({signal});
        return author(input);
      }
      try { return validateModelAnswer("outline", text, {profile, evidenceKeys: [...catalog.keys()]}); }
      catch (error) { if (authorAttempts >= 2) fail("INVALID_MODEL_OUTPUT"); error.invalidModelOutput = true; throw error; }
    };
    const reviewer = async input => {
      if (++reviewAttempts > 2) fail("INVALID_MODEL_OUTPUT");
      let text;
      try { text = await invoke("review", input); }
      catch (error) {
        if (signal?.aborted) fail("CANCELLED");
        if (!accountTransientUsage(error, usage, {perCallInput: Math.min(120000, Math.floor(this.capability.maxContextTokens * 0.7)),
          perCallOutput: this.capability.maxOutputTokens, totalInput: budget.inputTokens, totalOutput: budget.outputTokens})) throw error;
        if (reviewAttempts >= 2) throw error;
        await this.retryWait({signal});
        return reviewer(input);
      }
      try { return validateModelAnswer("review", text, {profile, evidenceKeys: [...catalog.keys()]}); }
      catch (error) { if (reviewAttempts >= 2) fail("INVALID_MODEL_OUTPUT"); error.invalidModelOutput = true; throw error; }
    };
    let answer;
    try { answer = await author(finalInput); }
    catch (error) {
      if (!error?.invalidModelOutput || authorAttempts !== 1) throw error;
      answer = await author({...finalInput, repair: "Return only valid outline JSON for the same pinned inputs."});
    }
    if (compact) assertGlobalDomainCoverage({compact, finalAnswer: answer, snapshot, profile});
    const reviewInput = answer => limitedInput({outline: answer, instruction: "Review completeness and evidence. Return pass, revise, or blocked with bounded issues."}, this.capability);
    const largestIssues = Array.from({length: 16}, () => ({problem: "x".repeat(500), evidenceKey: null, requiredChange: "x".repeat(500)}));
    limitedInput({...finalInput, previous: answer, issues: largestIssues}, this.capability);
    let review;
    try { review = await reviewer(reviewInput(answer)); }
    catch (error) {
      if (!error?.invalidModelOutput || reviewAttempts !== 1) throw error;
      review = await reviewer(reviewInput(answer));
    }
    if (review.verdict === "revise") {
      if (authorAttempts !== 1 || reviewAttempts !== 1) fail("INVALID_MODEL_OUTPUT");
      answer = await author(limitedInput({...finalInput, previous: answer, issues: review.issues}, this.capability));
      if (compact) assertGlobalDomainCoverage({compact, finalAnswer: answer, snapshot, profile});
      review = await reviewer(reviewInput(answer));
    }
    if (review.verdict !== "pass") fail(review.verdict === "blocked" ? "OUTLINE_BLOCKED" : "INVALID_MODEL_OUTPUT");
    return {outline: buildCanonicalOutline(answer, {snapshot, profile, review}), usage, capabilityDigest: requireCapability(this.capability).capabilityDigest};
  }
}

module.exports = {OutlineRunner};
