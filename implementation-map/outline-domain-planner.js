"use strict";

const {canonicalJson} = require("./canonical");
const {makeEvidenceCatalog} = require("./outline-builder");

const DOMAIN_LIMITS = Object.freeze({medium: 12, large: 40});
const INSTRUCTION = "Describe mechanisms in these pinned source files. Reference only supplied evidence keys. Return only outline JSON for this domain pass.";

function resourceLimit() { const error = new Error("Domain analysis exceeds its fixed resource profile."); error.code = "RESOURCE_LIMIT"; throw error; }
function domainKey(relativePath) {
  const parts = relativePath.split("/");
  return parts.length > 2 ? `${parts[0]}/${parts[1]}` : parts[0];
}
function makeInput(files) {
  return {domains: [...new Set(files.map(file => file.domain))],
    files: files.map(({evidenceKey, relativePath, content}) => ({evidenceKey, relativePath, content})),
    instruction: INSTRUCTION, scope: "domain"};
}

function planOutlineDomains(snapshot, {profile, maxContextTokens} = {}) {
  if (!DOMAIN_LIMITS[profile] || !Number.isSafeInteger(maxContextTokens) || maxContextTokens < 1 ||
    !(snapshot?.redactedTexts instanceof Map)) throw new TypeError("Invalid domain planning inputs.");
  const maximum = Math.min(120000, Math.floor(maxContextTokens * 0.7));
  if (maximum < 1) resourceLimit();
  const catalog = makeEvidenceCatalog(snapshot);
  const keyByPath = new Map([...catalog].map(([key, ref]) => [ref.path, key]));
  if (snapshot.redactedTexts.size !== catalog.size) throw new TypeError("Pinned source coverage is incomplete.");
  const files = [...snapshot.redactedTexts].map(([relativePath, content]) => {
    const evidenceKey = keyByPath.get(relativePath);
    if (!evidenceKey || typeof content !== "string") throw new TypeError("Unpinned domain source.");
    return {domain: domainKey(relativePath), evidenceKey, relativePath, content};
  }).sort((a, b) => a.domain < b.domain ? -1 : a.domain > b.domain ? 1 :
    a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0);
  const passes = [];
  let current = [];
  for (const file of files) {
    const proposed = [...current, file], input = makeInput(proposed);
    if (Buffer.byteLength(canonicalJson(input), "utf8") <= maximum) { current = proposed; continue; }
    if (!current.length) resourceLimit();
    passes.push(makeInput(current));
    if (passes.length >= DOMAIN_LIMITS[profile]) resourceLimit();
    current = [file];
    if (Buffer.byteLength(canonicalJson(makeInput(current)), "utf8") > maximum) resourceLimit();
  }
  if (current.length) passes.push(makeInput(current));
  if (passes.length > DOMAIN_LIMITS[profile]) resourceLimit();
  return passes;
}

module.exports = {DOMAIN_LIMITS, planOutlineDomains};
