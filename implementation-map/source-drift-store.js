"use strict";

const fs = require("node:fs/promises");
const {constants} = require("node:fs");
const path = require("node:path");
const {randomUUID} = require("node:crypto");
const {canonicalJson} = require("./canonical");

const FORMAT = "vsc.implementation-map.known-source-drift/v1";
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

class SourceDriftStore {
  constructor({storeRoot, projectId} = {}) {
    if (typeof storeRoot !== "string" || !path.isAbsolute(storeRoot) || !ID.test(projectId))
      throw new TypeError("Invalid source drift store.");
    this.root = path.resolve(storeRoot);
    this.projectId = projectId;
    this.pending = Promise.resolve();
  }

  get filename() { return path.join(this.root, "known-source-drift.json"); }

  async read() {
    let root;
    try { root = await fs.lstat(this.root); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (!root.isDirectory() || root.isSymbolicLink()) throw new TypeError("Unsafe source drift directory.");
    let stat;
    try { stat = await fs.lstat(this.filename); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024) throw new TypeError("Unsafe source drift record.");
    const handle = await fs.open(this.filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    let bytes;
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size !== stat.size)
        throw new TypeError("Source drift record changed while reading.");
      bytes = await handle.readFile("utf8");
      const after = await fs.lstat(this.filename);
      if (!after.isFile() || after.isSymbolicLink() || after.dev !== stat.dev || after.ino !== stat.ino ||
        after.size !== stat.size || Buffer.byteLength(bytes, "utf8") !== stat.size)
        throw new TypeError("Source drift record changed while reading.");
    } finally { await handle.close(); }
    let record;
    try { record = JSON.parse(bytes); } catch { throw new TypeError("Invalid source drift record."); }
    if (!record || Object.getPrototypeOf(record) !== Object.prototype || Object.keys(record).length !== 3 ||
      record.format !== FORMAT || record.projectId !== this.projectId ||
      typeof record.changedAt !== "string" || !Number.isFinite(Date.parse(record.changedAt)) ||
      canonicalJson(record) !== bytes) throw new TypeError("Invalid source drift record.");
    return record.changedAt;
  }

  markChanged() {
    const action = this.pending.then(async () => {
      const prior = await this.read();
      const changedAt = new Date(Math.max(Date.now(), prior ? Date.parse(prior) + 1 : 0)).toISOString();
      await fs.mkdir(this.root, {recursive: true});
      const root = await fs.lstat(this.root);
      if (!root.isDirectory() || root.isSymbolicLink()) throw new TypeError("Unsafe source drift directory.");
      const temporary = path.join(this.root, `.known-source-drift-${randomUUID()}.tmp`);
      try {
        await fs.writeFile(temporary, canonicalJson({format: FORMAT, projectId: this.projectId, changedAt}), {flag: "wx"});
        await fs.rename(temporary, this.filename);
      } finally { await fs.rm(temporary, {force: true}); }
      return changedAt;
    });
    this.pending = action.catch(() => {});
    return action;
  }
}

module.exports = {SourceDriftStore};
