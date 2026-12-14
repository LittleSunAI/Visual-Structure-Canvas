"use strict";
const {readBoundedBuffer}=require('../multi-project/bounded-file-read');

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const {canonicalJson, canonicalDigest} = require("./canonical");
const {validateSessionSummary} = require("./event-stream");

const FORMAT = "vsc.implementation-map.start-ledger/v1";
const MAX_BYTES = 64 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const REQUEST = /^imc_[A-Za-z0-9._:-]{1,124}$/u;
const SESSION = /^ims_[A-Za-z0-9._:-]{1,124}$/u;
const SHA = /^[a-f0-9]{64}$/u;
const LEDGER_FILE = /^[a-f0-9]{64}\.json$/u;

function fail(code) { const error = new Error(code); error.code = code; throw error; }
function exact(value, keys) {
  return value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function validate(entry, projectId) {
  const summary = entry?.summary;
  const modelChoice = entry?.modelChoice;
  if (!exact(entry, ["format", "schemaVersion", "projectId", "requestId", "requestDigest", "sessionId", "applyCommandId", "command", "modelChoice", "summary", "digest"]) ||
    entry.format !== FORMAT || entry.schemaVersion !== 1 || entry.projectId !== projectId ||
    !REQUEST.test(entry.requestId) || !SHA.test(entry.requestDigest) || !SESSION.test(entry.sessionId) ||
    !REQUEST.test(entry.applyCommandId) || !["full-update", "add-missing", "rebuild"].includes(entry.command) ||
    !(exact(modelChoice, ["kind"]) && modelChoice.kind === "auto" ||
      exact(modelChoice, ["kind", "modelId"]) && modelChoice.kind === "explicit" && ID.test(modelChoice.modelId)) ||
    entry.requestDigest !== canonicalDigest({requestId: entry.requestId, command: entry.command, modelChoice}) ||
    summary?.sessionId !== entry.sessionId || summary?.command !== entry.command || !SHA.test(entry.digest)) fail("RECOVERY_REQUIRED");
  try { validateSessionSummary(projectId, summary); } catch { fail("RECOVERY_REQUIRED"); }
  const {digest, ...unsigned} = entry;
  if (canonicalDigest(unsigned) !== digest) fail("RECOVERY_REQUIRED");
  return entry;
}

class StartLedger {
  constructor({storeRoot, projectId} = {}) {
    if (typeof storeRoot !== "string" || !path.isAbsolute(storeRoot) || !ID.test(projectId)) throw new TypeError("Invalid start ledger configuration.");
    this.root = path.resolve(storeRoot);
    this.projectId = projectId;
  }

  filename(requestId) {
    if (!REQUEST.test(requestId)) fail("INVALID_REQUEST");
    const name = crypto.createHash("sha256").update(requestId, "utf8").digest("hex");
    return path.join(this.root, `${name}.json`);
  }

  async read(requestId) {
    const filename = this.filename(requestId);
    return this.readFile(filename, requestId);
  }

  async readFile(filename, expectedRequestId = null) {
    if (typeof filename !== "string" || path.dirname(filename) !== this.root || !LEDGER_FILE.test(path.basename(filename)))
      fail("INVALID_REQUEST");
    let root;
    try { root = await fs.lstat(this.root); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (!root.isDirectory() || root.isSymbolicLink()) fail("RECOVERY_REQUIRED");
    let stat;
    try { stat = await fs.lstat(filename); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_BYTES) fail("RECOVERY_REQUIRED");
    const handle = await fs.open(filename, fsSync.constants.O_RDONLY | (fsSync.constants.O_NOFOLLOW || 0));
    let buffer;
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size !== stat.size || opened.dev !== stat.dev || opened.ino !== stat.ino) fail("RECOVERY_REQUIRED");
      buffer = await readBoundedBuffer(handle,{maxBytes:MAX_BYTES});
      const after = await fs.lstat(filename);
      if (buffer.length !== stat.size || !after.isFile() || after.isSymbolicLink() ||
        after.size !== stat.size || after.dev !== stat.dev || after.ino !== stat.ino) fail("RECOVERY_REQUIRED");
    } finally { await handle.close(); }
    let bytes;
    try{bytes=new TextDecoder('utf-8',{fatal:true}).decode(buffer);}catch{fail('RECOVERY_REQUIRED');}
    let entry;
    try { entry = JSON.parse(bytes); } catch { fail("RECOVERY_REQUIRED"); }
    try {
      if (Buffer.byteLength(bytes, "utf8") !== stat.size || canonicalJson(entry) !== bytes) fail("RECOVERY_REQUIRED");
      validate(entry, this.projectId);
    } catch { fail("RECOVERY_REQUIRED"); }
    if (this.filename(entry.requestId) !== filename || expectedRequestId !== null && entry.requestId !== expectedRequestId)
      fail("RECOVERY_REQUIRED");
    return entry;
  }

  async latestTerminalSummary() {
    let root;
    try { root = await fs.lstat(this.root); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (!root.isDirectory() || root.isSymbolicLink()) fail("RECOVERY_REQUIRED");
    const entries = await fs.readdir(this.root, {withFileTypes: true});
    let latest = null;
    for (const dirent of entries) {
      if (!LEDGER_FILE.test(dirent.name)) continue;
      if (!dirent.isFile() || dirent.isSymbolicLink()) fail("RECOVERY_REQUIRED");
      const filename = path.join(this.root, dirent.name);
      const entry = await this.readFile(filename);
      if (!entry || entry.summary.runStatus === "RUNNING") continue;
      const stat = await fs.lstat(filename);
      const startedAt = entry.summary.startedAt;
      if (typeof startedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(startedAt) ||
        !Number.isFinite(Date.parse(startedAt))) fail("RECOVERY_REQUIRED");
      const key = [startedAt, stat.mtimeMs, entry.requestId];
      if (!latest || key[0] > latest.key[0] || key[0] === latest.key[0] &&
        (key[1] > latest.key[1] || key[1] === latest.key[1] && key[2] > latest.key[2])) latest = {key, summary: entry.summary};
    }
    return latest?.summary || null;
  }

  async reserve({requestId, requestDigest, sessionId, applyCommandId, command, modelChoice, summary} = {}) {
    const unsigned = {format: FORMAT, schemaVersion: 1, projectId: this.projectId, requestId,
      requestDigest, sessionId, applyCommandId, command, modelChoice, summary};
    const entry = {...unsigned, digest: canonicalDigest(unsigned)};
    validate(entry, this.projectId);
    const existing = await this.read(requestId);
    if (existing) {
      if (existing.requestDigest !== requestDigest) fail("CONFLICT");
      return {entry: existing, created: false};
    }
    await fs.mkdir(this.root, {recursive: true});
    const root = await fs.lstat(this.root);
    if (!root.isDirectory() || root.isSymbolicLink()) fail("RECOVERY_REQUIRED");
    const bytes = canonicalJson(entry);
    if (Buffer.byteLength(bytes, "utf8") > MAX_BYTES) fail("RESOURCE_LIMIT");
    const temp = path.join(this.root, `.pending-start-${crypto.randomUUID()}`);
    try {
      const handle = await fs.open(temp, "wx", 0o600);
      try { await handle.writeFile(bytes, "utf8"); await handle.sync(); } finally { await handle.close(); }
      try { await fs.link(temp, this.filename(requestId)); }
      catch (error) {
        if (error.code !== "EEXIST") throw error;
        const current = await this.read(requestId);
        if (current.requestDigest !== requestDigest) fail("CONFLICT");
        return {entry: current, created: false};
      }
    } finally { await fs.rm(temp, {force: true}); }
    return {entry, created: true};
  }

  async finish(requestId, sessionId, summary) {
    const old = await this.read(requestId);
    if (!old || old.sessionId !== sessionId || summary?.sessionId !== sessionId || summary?.projectId !== this.projectId) fail("RECOVERY_REQUIRED");
    if (old.summary.runStatus === "SUCCEEDED") {
      if (summary.runStatus !== "SUCCEEDED" || summary.phase !== old.summary.phase ||
        canonicalJson(summary.result) !== canonicalJson(old.summary.result)) fail("CONFLICT");
      return old;
    }
    const unsigned = {...old, summary};
    delete unsigned.digest;
    const next = {...unsigned, digest: canonicalDigest(unsigned)};
    validate(next, this.projectId);
    const bytes = canonicalJson(next);
    if (Buffer.byteLength(bytes, "utf8") > MAX_BYTES) fail("RESOURCE_LIMIT");
    const temp = path.join(this.root, `.pending-finish-${crypto.randomUUID()}`);
    try {
      const handle = await fs.open(temp, "wx", 0o600);
      try { await handle.writeFile(bytes, "utf8"); await handle.sync(); } finally { await handle.close(); }
      await fs.rename(temp, this.filename(requestId));
    } finally { await fs.rm(temp, {force: true}); }
    return next;
  }
}

module.exports = {StartLedger};
