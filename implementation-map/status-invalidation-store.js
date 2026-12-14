"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const {canonicalJson} = require("./canonical");

const FORMAT = "vsc.implementation-map.status-invalidation/v1";
const REASONS = new Set(["CODE_DRIFT", "ANALYSIS_FAILED", "SCHEMA_POLICY_DRIFT", "RECOVERY_REQUIRED"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SHA = /^[a-f0-9]{64}$/u;
function fail() { const error = new Error("RECOVERY_REQUIRED"); error.code = "RECOVERY_REQUIRED"; throw error; }

class StatusInvalidationStore {
  constructor({storeRoot, projectId} = {}) {
    if (typeof storeRoot !== "string" || !path.isAbsolute(storeRoot) || !ID.test(projectId)) fail();
    this.root = path.resolve(storeRoot);
    this.file = path.join(this.root, "status-invalidation.json");
    this.projectId = projectId;
    this.pending = Promise.resolve();
  }
  async read() {
    let stat;
    try { stat = await fs.lstat(this.file); }
    catch (error) { if (error?.code === "ENOENT") return null; fail(); }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2048) fail();
    let bytes, parsed;
    try {
      bytes = await fs.readFile(this.file, "utf8");
      parsed = JSON.parse(bytes);
    } catch { fail(); }
    if (!parsed || Object.getPrototypeOf(parsed) !== Object.prototype ||
      Object.keys(parsed).length !== 7 || parsed.format !== FORMAT ||
      parsed.projectId !== this.projectId || !REASONS.has(parsed.reason) ||
      typeof parsed.observedAt !== "string" || !Number.isFinite(Date.parse(parsed.observedAt)) ||
      !Number.isSafeInteger(parsed.implementationSemanticRevision) ||
      parsed.implementationSemanticRevision < 0 || !SHA.test(parsed.implementationDigest) ||
      parsed.lastVerifiedSessionId !== null &&
        (typeof parsed.lastVerifiedSessionId !== "string" || !/^ims_[A-Za-z0-9._:-]+$/u.test(parsed.lastVerifiedSessionId)) ||
      canonicalJson(parsed) !== bytes) fail();
    const {format: _format, projectId: _projectId, ...record} = parsed;
    return record;
  }
  serialize(action) {
    const current = this.pending.then(action);
    this.pending = current.catch(() => {});
    return current;
  }
  async write(reason, {implementationSemanticRevision, implementationDigest,
    lastVerifiedSessionId = null, observedAt = new Date().toISOString()} = {}) {
    if (!REASONS.has(reason) || !Number.isSafeInteger(implementationSemanticRevision) ||
      implementationSemanticRevision < 0 || !SHA.test(implementationDigest) ||
      lastVerifiedSessionId !== null && !/^ims_[A-Za-z0-9._:-]+$/u.test(lastVerifiedSessionId)) fail();
    return this.serialize(async () => {
      const record = {reason, observedAt, implementationSemanticRevision,
        implementationDigest, lastVerifiedSessionId};
      await fs.mkdir(this.root, {recursive: true});
      const stat = await fs.lstat(this.root);
      if (!stat.isDirectory() || stat.isSymbolicLink()) fail();
      const temporary = path.join(this.root, `.status-${crypto.randomUUID()}.tmp`);
      try {
        await fs.writeFile(temporary, canonicalJson({format: FORMAT, projectId: this.projectId, ...record}),
          {flag: "wx"});
        await fs.rename(temporary, this.file);
      } finally { await fs.rm(temporary, {force: true}); }
      return record;
    });
  }
  async clearVerified(session, certificate) {
    if (!session || !certificate) return false;
    return this.serialize(async () => {
      const current = await this.read();
      if (!current || Date.parse(current.observedAt) > Date.parse(session.startedAt)) return false;
      await fs.rm(this.file, {force: true});
      return true;
    });
  }
}

module.exports = {StatusInvalidationStore};
