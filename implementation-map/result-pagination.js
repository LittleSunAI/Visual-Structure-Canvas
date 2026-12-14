"use strict";

const crypto = require("node:crypto");
const {canonicalJson, canonicalDigest} = require("./canonical");
const {MAX_RESULT_BYTES, outcomeSort} = require("./result-builder");

const KINDS = new Set(["created", "updated", "removed", "unchanged", "attention"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SHA = /^[a-f0-9]{64}$/u;

function invalid() { const error = new TypeError("Invalid outcome page request."); error.code = "INVALID_REQUEST"; throw error; }
function hmac(key, value) { return crypto.createHmac("sha256", key).update(value, "utf8").digest("hex"); }
function exact(value, keys) { return value && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)); }
function revision(value) { return Number.isSafeInteger(value) && value >= 0; }
function bounded(value, maximum) { return typeof value === "string" && value.length > 0 && value === value.normalize("NFC") && Buffer.byteLength(JSON.stringify(value).slice(1, -1), "utf8") <= maximum; }
function isoTime(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value)) return false;
  try { return new Date(value).toISOString() === value; } catch { return false; }
}

function validateArtifact(artifact) {
  if (!exact(artifact, ["format", "schemaVersion", "sessionId", "createdAt", "payload", "digest"]) || artifact.format !== "vsc.implementation-map.result/v1" || artifact.schemaVersion !== 1 || typeof artifact.sessionId !== "string" || !/^ims_[A-Za-z0-9._:-]+$/u.test(artifact.sessionId) || !SHA.test(artifact.digest)) invalid();
  const payload = artifact.payload;
  if (!exact(payload, ["status", "checkedAt", "committedProjectRevision", "implementationSemanticRevision", "implementationDigest", "codeFingerprint", "postCheckFingerprint", "counts", "outcomeSetDigest", "outcomes", "postCheckPassed"]) || !["CURRENT", "CURRENT_WITH_ATTENTION", "MISSING_CHECKED_NOT_FULLY_VERIFIED", "NOT_CONFIRMED"].includes(payload.status) || !SHA.test(payload.implementationDigest) || !SHA.test(payload.codeFingerprint) || !SHA.test(payload.outcomeSetDigest) || !Array.isArray(payload.outcomes) || !revision(payload.implementationSemanticRevision) || payload.committedProjectRevision !== null && !revision(payload.committedProjectRevision) || payload.postCheckFingerprint !== null && !SHA.test(payload.postCheckFingerprint) || typeof payload.postCheckPassed !== "boolean") invalid();
  if (!isoTime(artifact.createdAt) || !isoTime(payload.checkedAt)) invalid();
  if (payload.postCheckPassed !== (payload.postCheckFingerprint === payload.codeFingerprint) || !payload.postCheckPassed && payload.status !== "NOT_CONFIRMED") invalid();
  if (!exact(payload.counts, ["created", "updated", "removed", "unchanged", "attention"])) invalid();
  for (const value of Object.values(payload.counts)) if (!revision(value)) invalid();
  try { if (Buffer.byteLength(canonicalJson(artifact), "utf8") > MAX_RESULT_BYTES) invalid(); } catch { invalid(); }
  const {digest, ...unsigned} = artifact;
  if (canonicalDigest(unsigned) !== digest || canonicalDigest(payload.outcomes) !== payload.outcomeSetDigest) invalid();
  const actual = {created: 0, updated: 0, removed: 0, unchanged: 0, attention: 0};
  let globalAttention = 0;
  for (const item of payload.outcomes) {
    validateOutcomeRef(item);
    if (item.kind !== "attention" && (item.capsuleId === null || item.mechanismId === null)) invalid();
    if (item.kind === "attention" && item.capsuleId === null && item.mechanismId === null && ++globalAttention > 64) invalid();
    actual[item.kind] += 1;
  }
  for (let index = 1; index < payload.outcomes.length; index += 1) if (outcomeSort(payload.outcomes[index - 1], payload.outcomes[index]) >= 0) invalid();
  if (canonicalJson(actual) !== canonicalJson(payload.counts)) invalid();
  if (payload.committedProjectRevision === null && (actual.created || actual.updated || actual.removed)) invalid();
  if (payload.postCheckPassed && (
    payload.status === "NOT_CONFIRMED" ||
    payload.status === "CURRENT" && actual.attention !== 0 ||
    payload.status === "CURRENT_WITH_ATTENTION" && actual.attention === 0
  )) invalid();
  return artifact;
}

function validateOutcomeRef(item) {
  if (!exact(item, ["kind", "capsuleId", "mechanismId", "grounds", "evidence"]) || !KINDS.has(item.kind) || item.capsuleId !== null && !ID.test(item.capsuleId) || item.mechanismId !== null && !/^imm_[A-Za-z0-9._:-]+$/u.test(item.mechanismId) || !bounded(item.grounds, 160) || !Array.isArray(item.evidence) || item.evidence.length > 1) invalid();
  for (const ref of item.evidence) if (!exact(ref, ["displayPath", "pathDigest", "moduleId", "symbolId", "evidenceDigest", "redacted"]) || !bounded(ref.displayPath, 160) || !SHA.test(ref.pathDigest) || !SHA.test(ref.evidenceDigest) || typeof ref.redacted !== "boolean" || ref.moduleId !== null && !ID.test(ref.moduleId) || ref.symbolId !== null && !ID.test(ref.symbolId)) invalid();
}

function pageOutcomes({artifact, projectId, sessionId, kind, cursor = null, limit = 50, cursorKey} = {}) {
  if (!Buffer.isBuffer(cursorKey) || cursorKey.length !== 32 || typeof projectId !== "string" || !ID.test(projectId) || typeof sessionId !== "string" || !/^ims_[A-Za-z0-9._:-]+$/u.test(sessionId) || !KINDS.has(kind) || !Number.isInteger(limit) || limit < 1 || limit > 50) invalid();
  validateArtifact(artifact);
  if (artifact.sessionId !== sessionId) invalid();
  const digest = artifact.payload.outcomeSetDigest;
  let offset = 0;
  if (cursor !== null) {
    if (typeof cursor !== "string" || !/^[A-Za-z0-9_-]{1,256}$/u.test(cursor)) invalid();
    let data, cursorBytes;
    try {
      const decoded = Buffer.from(cursor, "base64url");
      if (decoded.toString("base64url") !== cursor) invalid();
      cursorBytes = decoded.toString("utf8");
      data = JSON.parse(cursorBytes);
    } catch { invalid(); }
    if (!data || Object.keys(data).length !== 2 || !Number.isSafeInteger(data.o) || data.o < 1 || typeof data.m !== "string" || !SHA.test(data.m)) invalid();
    if (cursorBytes !== JSON.stringify({o: data.o, m: data.m})) invalid();
    const expected = hmac(cursorKey, canonicalJson([projectId, sessionId, kind, digest, data.o]));
    if (!crypto.timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(data.m, "hex"))) invalid();
    offset = data.o;
  }
  const filtered = artifact.payload.outcomes.filter(item => item.kind === kind);
  if (offset > filtered.length || cursor !== null && offset === filtered.length) invalid();
  const items = filtered.slice(offset, offset + limit);
  const nextOffset = offset + items.length;
  const nextCursor = nextOffset < filtered.length
    ? Buffer.from(JSON.stringify({o: nextOffset, m: hmac(cursorKey, canonicalJson([projectId, sessionId, kind, digest, nextOffset]))}), "utf8").toString("base64url")
    : null;
  if (nextCursor && nextCursor.length > 256) invalid();
  return {sessionId, outcomeSetDigest: digest, kind, items, nextCursor};
}

module.exports = {validateArtifact, validateOutcomeRef, pageOutcomes};
