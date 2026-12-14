"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const {constants} = require("node:fs");
const path = require("node:path");
const {canonicalJson, canonicalDigest} = require("./canonical");
const {readBoundedBuffer}=require('../multi-project/bounded-file-read');

const FORMAT = "vsc.implementation-map.history/v1";
const INDEX_FORMAT = "vsc.implementation-map.history-index/v1";
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_ENTRIES = 50;
const ERROR_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SESSION = /^ims_[A-Za-z0-9._:-]{1,124}$/u;
const COMMAND_ID = /^imc_[A-Za-z0-9._:-]{1,124}$/u;
const SHA = /^[a-f0-9]{64}$/u;
const COMMANDS = new Set(["full-update", "add-missing", "rebuild"]);
const PHASES = new Set(["CREATED", "SNAPSHOTTING", "OUTLINE_BUILDING", "OUTLINE_READY", "MATCHING",
  "PLAN_READY", "DRAFTING", "READY_TO_COMMIT", "APPLYING", "APPLIED", "RECONCILING"]);
const ERROR_CODES = new Set(["INVALID_REQUEST", "PROJECT_NOT_FOUND", "PROJECT_MISMATCH", "UNSUPPORTED_SCHEMA",
  "BUSY", "RECOVERY_REQUIRED", "MODEL_CAPABILITY", "PRIVACY_BLOCKED", "RESOURCE_LIMIT", "SNAPSHOT_STALE",
  "INVALID_MODEL_OUTPUT", "PLAN_REJECTED", "OWNERSHIP_VIOLATION", "CONFLICT", "CANCELLED", "COMMIT_UNKNOWN", "INTERNAL"]);
const STATUSES = new Set(["CURRENT", "CURRENT_WITH_ATTENTION", "MISSING_CHECKED_NOT_FULLY_VERIFIED", "NOT_CONFIRMED"]);
const KINDS = ["created", "updated", "removed", "unchanged", "attention"];

function fail(code = "RECOVERY_REQUIRED") { const error = new Error(code); error.code = code; throw error; }
function exact(value, keys) {
  return value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function nonnegative(value) { return Number.isSafeInteger(value) && value >= 0; }
function version(value) { return typeof value === "string" && value.length > 0 && value.length <= 128 && value === value.normalize("NFC"); }
function iso(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value)) return false;
  try { return new Date(value).toISOString() === value; } catch { return false; }
}
function validateSummary(result, command) {
  if (!exact(result, ["status", "checkedAt", "committedProjectRevision", "implementationSemanticRevision",
    "implementationDigest", "codeFingerprint", "postCheckFingerprint", "counts", "outcomeSetDigest", "postCheckPassed"]) ||
    !STATUSES.has(result.status) || !iso(result.checkedAt) || !nonnegative(result.implementationSemanticRevision) ||
    result.committedProjectRevision !== null && !nonnegative(result.committedProjectRevision) ||
    !SHA.test(result.implementationDigest) || !SHA.test(result.codeFingerprint) ||
    result.postCheckFingerprint !== null && !SHA.test(result.postCheckFingerprint) ||
    !SHA.test(result.outcomeSetDigest) || typeof result.postCheckPassed !== "boolean" ||
    result.postCheckPassed !== (result.postCheckFingerprint === result.codeFingerprint) ||
    result.status === "NOT_CONFIRMED" && result.postCheckPassed ||
    result.status !== "NOT_CONFIRMED" && !result.postCheckPassed ||
    command === "add-missing" && result.status !== "MISSING_CHECKED_NOT_FULLY_VERIFIED" && result.status !== "NOT_CONFIRMED" ||
    command !== "add-missing" && result.status === "MISSING_CHECKED_NOT_FULLY_VERIFIED" ||
    !exact(result.counts, KINDS) || KINDS.some(kind => !nonnegative(result.counts[kind]))) fail("INVALID_REQUEST");
  if (result.status === "CURRENT" && result.counts.attention !== 0 ||
    result.status === "CURRENT_WITH_ATTENTION" && result.counts.attention === 0 ||
    result.committedProjectRevision === null &&
      (result.counts.created !== 0 || result.counts.updated !== 0 || result.counts.removed !== 0)) fail("INVALID_REQUEST");
}
function validateArtifact(artifact) {
  if (!exact(artifact, ["format", "schemaVersion", "sessionId", "createdAt", "payload", "digest"]) ||
    artifact.format !== FORMAT || artifact.schemaVersion !== 1 || !SESSION.test(artifact.sessionId) ||
    !iso(artifact.createdAt) || !SHA.test(artifact.digest)) fail("INVALID_REQUEST");
  const item = artifact.payload;
  if (!exact(item, ["commandId", "sessionId", "command", "startedAt", "finishedAt", "model", "result", "error", "tokenUsage"]) ||
    !COMMAND_ID.test(item.commandId) || item.sessionId !== artifact.sessionId || !COMMANDS.has(item.command) ||
    !iso(item.startedAt) || !iso(item.finishedAt) || item.startedAt > item.finishedAt || artifact.createdAt !== item.finishedAt ||
    (item.result === null) === (item.error === null)) fail("INVALID_REQUEST");
  if (item.model !== null && (!exact(item.model, ["providerId", "modelId", "modelVersion", "adapterVersion", "capabilityDigest"]) ||
    !ID.test(item.model.providerId) || !ID.test(item.model.modelId) ||
    !version(item.model.modelVersion) || !version(item.model.adapterVersion) || !SHA.test(item.model.capabilityDigest))) fail("INVALID_REQUEST");
  if (item.result !== null) validateSummary(item.result, item.command);
  if (item.error !== null && (!exact(item.error, ["code", "message", "retryable", "phase"]) ||
    !ERROR_CODES.has(item.error.code) || typeof item.error.message !== "string" || !item.error.message ||
    item.error.message.length > 500 || item.error.message !== item.error.message.normalize("NFC") ||
    /[\\/]|[\r\n]/u.test(item.error.message) || item.error.retryable !== false ||
    !PHASES.has(item.error.phase))) fail("INVALID_REQUEST");
  if (!exact(item.tokenUsage, ["input", "output", "calls"]) ||
    !nonnegative(item.tokenUsage.input) || !nonnegative(item.tokenUsage.output) || !nonnegative(item.tokenUsage.calls)) fail("INVALID_REQUEST");
  const {digest, ...unsigned} = artifact;
  try {
    if (canonicalDigest(unsigned) !== digest || Buffer.byteLength(canonicalJson(artifact), "utf8") > MAX_BYTES)
      fail("INVALID_REQUEST");
  } catch { fail("INVALID_REQUEST"); }
  return artifact;
}
function makeArtifact(payload) {
  const unsigned = {format: FORMAT, schemaVersion: 1, sessionId: payload.sessionId,
    createdAt: payload.finishedAt, payload};
  const artifact = {...unsigned, digest: canonicalDigest(unsigned)};
  return validateArtifact(artifact);
}

class HistoryStore {
  constructor({storeRoot, projectId, clock = () => new Date().toISOString()} = {}) {
    if (typeof storeRoot !== "string" || !path.isAbsolute(storeRoot) || !ID.test(projectId) || typeof clock !== "function")
      fail("INVALID_REQUEST");
    this.root = path.resolve(storeRoot);
    this.projectId = projectId;
    this.clock = clock;
    this.pending = Promise.resolve();
  }
  enqueue(action) {
    const operation = this.pending.then(action);
    this.pending = operation.catch(() => {});
    return operation;
  }
  async read({signal}={}) {
    signal?.throwIfAborted();
    try{if((await fs.lstat(path.dirname(this.root))).isSymbolicLink())fail();}catch(error){if(error.code!=='ENOENT')throw error;}
    let root;
    try { root = await fs.lstat(this.root); } catch (error) { if (error.code === "ENOENT") return []; throw error; }
    if (!root.isDirectory() || root.isSymbolicLink()) fail();
    const filename = path.join(this.root, "history.json");
    let stat;
    try { stat = await fs.lstat(filename); } catch (error) { if (error.code === "ENOENT") return []; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) fail();
    const handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    let bytes;
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size) fail();
      bytes = await readBoundedBuffer(handle,{maxBytes:MAX_BYTES,signal});
      const after = await fs.lstat(filename);
      if (bytes.length !== stat.size || !after.isFile() || after.isSymbolicLink() ||
        after.dev !== stat.dev || after.ino !== stat.ino || after.size !== stat.size) fail();
    } finally { await handle.close(); }
    let index;
    let text;
    try { text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);index = JSON.parse(text); } catch { fail(); }
    try {
      if (!exact(index, ["format", "schemaVersion", "projectId", "entries"]) || index.format !== INDEX_FORMAT ||
        index.schemaVersion !== 1 || index.projectId !== this.projectId || !Array.isArray(index.entries) ||
        index.entries.length > MAX_ENTRIES || text !== canonicalJson(index)) fail();
      const ids = new Set();
      for (const artifact of index.entries) {
        validateArtifact(artifact);
        if (ids.has(artifact.sessionId)) fail();
        ids.add(artifact.sessionId);
      }
    } catch { fail(); }
    return index.entries;
  }
  list() { return this.enqueue(() => this.read()); }
  append(payload) { return this.enqueue(async () => {
    const artifact = makeArtifact(payload);
    const entries = await this.read();
    const prior = entries.find(item => item.sessionId === artifact.sessionId);
    if (prior) {
      if (prior.digest !== artifact.digest) fail("CONFLICT");
      return prior;
    }
    const now = Date.parse(this.clock());
    if (!Number.isFinite(now)) fail("INVALID_REQUEST");
    let retained = [...entries, artifact].filter(item => item.payload.result !== null ||
      now - Date.parse(item.createdAt) < ERROR_TTL_MS);
    retained.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.sessionId.localeCompare(b.sessionId));
    const index = () => ({format: INDEX_FORMAT, schemaVersion: 1, projectId: this.projectId, entries: retained});
    while (retained.length > MAX_ENTRIES || Buffer.byteLength(canonicalJson(index()), "utf8") > MAX_BYTES)
      retained.shift();
    await fs.mkdir(this.root, {recursive: true});
    const root = await fs.lstat(this.root);
    if (!root.isDirectory() || root.isSymbolicLink()) fail();
    const temp = path.join(this.root, `.pending-history-${crypto.randomUUID()}`);
    try {
      const handle = await fs.open(temp, "wx", 0o600);
      try { await handle.writeFile(canonicalJson(index()), "utf8"); await handle.sync(); } finally { await handle.close(); }
      await fs.rename(temp, path.join(this.root, "history.json"));
    } finally { await fs.rm(temp, {force: true}); }
    return artifact;
  }); }
}

module.exports = {HistoryStore, makeArtifact, validateArtifact};
