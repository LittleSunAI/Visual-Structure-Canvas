"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const {constants} = require("node:fs");
const path = require("node:path");
const {canonicalJson} = require("./canonical");
const {MAX_RESULT_BYTES} = require("./result-builder");
const {pageOutcomes, validateArtifact} = require("./result-pagination");
const {readBoundedBuffer}=require('../multi-project/bounded-file-read');

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SESSION = /^ims_[A-Za-z0-9._:-]{1,124}$/u;
const SHA = /^[a-f0-9]{64}$/u;
const FORMAT = "vsc.implementation-map.result-retention/v1";
const INDEX = "result-retention.json";

function invalid(message = "Invalid retained implementation result.") {
  const error = new TypeError(message);
  error.code = "INVALID_REQUEST";
  throw error;
}

function conflict() {
  const error = new Error("Result session already has different immutable bytes.");
  error.code = "CONFLICT";
  throw error;
}

function locator(artifact) { return {sessionId: artifact.sessionId, digest: artifact.digest}; }
function equalLocator(left, right) { return left?.sessionId === right?.sessionId && left?.digest === right?.digest; }
function summary(artifact) {
  const {outcomes: _rows, ...result} = artifact.payload;
  return {sessionId: artifact.sessionId, result};
}

function validateIndex(index, projectId) {
  if (!index || Object.getPrototypeOf(index) !== Object.prototype ||
    Object.keys(index).length !== 5 || index.format !== FORMAT || index.schemaVersion !== 1 ||
    index.projectId !== projectId || !Object.hasOwn(index, "latestAttempt") || !Object.hasOwn(index, "latestSuccess")) invalid();
  for (const value of [index.latestAttempt, index.latestSuccess]) {
    if (value === null) continue;
    if (!value || Object.getPrototypeOf(value) !== Object.prototype || Object.keys(value).length !== 2 ||
      !SESSION.test(value.sessionId) || !SHA.test(value.digest)) invalid();
  }
  if (index.latestSuccess && !index.latestAttempt) invalid();
  return index;
}

async function regularFile(filename, maximum) {
  const before = await fs.lstat(filename);
  if (!before.isFile() || before.isSymbolicLink() || before.size > maximum) invalid();
  const handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.size !== before.size || opened.dev !== before.dev || opened.ino !== before.ino) invalid();
    const bytes = await readBoundedBuffer(handle,{maxBytes:maximum});
    const after = await fs.lstat(filename);
    if (bytes.length !== before.size || !after.isFile() || after.isSymbolicLink() ||
      after.size !== before.size || after.dev !== before.dev || after.ino !== before.ino) invalid();
    return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
  } finally { await handle.close(); }
}

async function directory(filename) {
  const stat = await fs.lstat(filename);
  if (!stat.isDirectory() || stat.isSymbolicLink()) invalid("Unsafe result storage directory.");
}

class ResultStore {
  constructor({storeRoot, projectId, cursorKey = crypto.randomBytes(32)} = {}) {
    if (typeof storeRoot !== "string" || !path.isAbsolute(storeRoot) || !ID.test(projectId) ||
      !Buffer.isBuffer(cursorKey) || cursorKey.length !== 32) invalid("Invalid result storage configuration.");
    this.root = path.resolve(storeRoot);
    this.projectId = projectId;
    this.cursorKey = cursorKey;
    this.pending = Promise.resolve();
  }

  enqueue(action) {
    const operation = this.pending.then(action);
    this.pending = operation.catch(() => {});
    return operation;
  }

  async readIndex() {
    let bytes;
    try {
      await directory(this.root);
      bytes = await regularFile(path.join(this.root, INDEX), 4096);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
    let parsed;
    try { parsed = JSON.parse(bytes); } catch { invalid(); }
    validateIndex(parsed, this.projectId);
    if (bytes !== canonicalJson(parsed)) invalid();
    return parsed;
  }

  async readRetained(index, pointer) {
    if (!pointer) return null;
    await directory(path.join(this.root, "results"));
    const bytes = await regularFile(path.join(this.root, "results", `${pointer.sessionId}.json`), MAX_RESULT_BYTES);
    let artifact;
    try { artifact = JSON.parse(bytes); } catch { invalid(); }
    if (bytes !== canonicalJson(artifact)) invalid();
    validateArtifact(artifact);
    if (!equalLocator(pointer, locator(artifact)) || index.projectId !== this.projectId) invalid();
    return artifact;
  }

  async readState() {
    const index = await this.readIndex();
    if (!index) return {lastAttempt: null, lastSuccessfulResult: null};
    const attempt = await this.readRetained(index, index.latestAttempt);
    const success = equalLocator(index.latestAttempt, index.latestSuccess)
      ? attempt : await this.readRetained(index, index.latestSuccess);
    return {lastAttempt: attempt && summary(attempt), lastSuccessfulResult: success && summary(success)};
  }

  getState() { return this.enqueue(() => this.readState()); }

  reconcileRetention() { return this.enqueue(async () => {
    const index = await this.readIndex();
    if (index) await this.cleanupUnretained(index);
  }); }

  listOutcomes(options = {}) { return this.enqueue(() => this.readOutcomes(options)); }

  async readOutcomes({sessionId, kind, cursor = null, limit = 50} = {}) {
    if (!SESSION.test(sessionId)) invalid();
    const index = await this.readIndex();
    const pointer = [index?.latestAttempt, index?.latestSuccess].find(value => value?.sessionId === sessionId);
    if (!pointer) invalid("Result is no longer retained.");
    const artifact = await this.readRetained(index, pointer);
    return pageOutcomes({artifact, projectId: this.projectId, sessionId, kind, cursor, limit, cursorKey: this.cursorKey});
  }

  saveResult(artifact, {successful} = {}) { return this.enqueue(() => this.saveOne(artifact, successful)); }

  async cleanupUnretained(index) {
    const results = path.join(this.root, "results");
    await directory(results);
    const kept = new Set([index.latestAttempt?.sessionId, index.latestSuccess?.sessionId]);
    for (const name of await fs.readdir(results)) {
      if (!/^ims_[A-Za-z0-9._:-]+\.json$/u.test(name) || kept.has(name.slice(0, -5))) continue;
      const oldPath = path.join(results, name);
      const stat = await fs.lstat(oldPath);
      if (stat.isFile() && !stat.isSymbolicLink()) await fs.unlink(oldPath);
    }
  }

  async saveOne(artifact, successful) {
    validateArtifact(artifact);
    if (!SESSION.test(artifact.sessionId)) invalid();
    if (typeof successful !== "boolean") invalid("Result success flag is required.");
    const bytes = canonicalJson(artifact);
    const existing = await this.readIndex();
    if (existing) {
      await this.readRetained(existing, existing.latestAttempt);
      if (!equalLocator(existing.latestAttempt, existing.latestSuccess)) await this.readRetained(existing, existing.latestSuccess);
    }
    const pointer = locator(artifact);
    if (existing?.latestAttempt?.sessionId === pointer.sessionId || existing?.latestSuccess?.sessionId === pointer.sessionId) {
      const old = existing.latestAttempt?.sessionId === pointer.sessionId ? existing.latestAttempt : existing.latestSuccess;
      if (!equalLocator(old, pointer)) conflict();
      await this.readRetained(existing, old);
      await this.cleanupUnretained(existing);
      return this.readState();
    }
    await fs.mkdir(this.root, {recursive: true});
    await directory(this.root);
    const results = path.join(this.root, "results");
    await fs.mkdir(results, {recursive: true});
    await directory(results);
    const filename = path.join(results, `${artifact.sessionId}.json`);
    const temp = path.join(results, `.pending-${crypto.randomUUID()}`);
    try {
      const handle = await fs.open(temp, "wx", 0o600);
      try { await handle.writeFile(bytes, "utf8"); await handle.sync(); } finally { await handle.close(); }
      try { await fs.link(temp, filename); }
      catch (error) {
        if (error.code !== "EEXIST") throw error;
        const oldBytes = await regularFile(filename, MAX_RESULT_BYTES);
        if (oldBytes !== bytes) conflict();
      }
    } finally { await fs.rm(temp, {force: true}); }
    const next = {
      format: FORMAT, schemaVersion: 1, projectId: this.projectId,
      latestAttempt: pointer,
      latestSuccess: successful ? pointer : existing?.latestSuccess || null
    };
    const nextBytes = canonicalJson(next);
    const pendingIndex = path.join(this.root, `.pending-index-${crypto.randomUUID()}`);
    try {
      const handle = await fs.open(pendingIndex, "wx", 0o600);
      try { await handle.writeFile(nextBytes, "utf8"); await handle.sync(); } finally { await handle.close(); }
      await fs.rename(pendingIndex, path.join(this.root, INDEX));
    } finally { await fs.rm(pendingIndex, {force: true}); }
    await this.cleanupUnretained(next);
    return this.readState();
  }
}

module.exports = {ResultStore};
