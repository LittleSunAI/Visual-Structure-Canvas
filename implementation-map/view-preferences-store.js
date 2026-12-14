"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const {constants} = require("node:fs");
const path = require("node:path");
const {canonicalJson, canonicalDigest} = require("./canonical");
const {defaults, validateViewPreferences, applyViewPatch} = require("./view-preferences");

const FORMAT = "vsc.implementation-map.view-preferences/v1";
const MAX_BYTES = 64 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function invalid() { const error = new Error("View preferences storage is invalid."); error.code = "RECOVERY_REQUIRED"; throw error; }

async function assertStoreDirectory(root) {
  let stat;
  try { stat = await fs.lstat(root); }
  catch (error) { if (error.code === "ENOENT") return false; throw error; }
  if (!stat.isDirectory() || stat.isSymbolicLink()) invalid();
  return true;
}

class ViewPreferencesStore {
  constructor({storeRoot, projectId, repository = null} = {}) {
    if (typeof storeRoot !== "string" || !path.isAbsolute(storeRoot) || !ID.test(projectId)) throw new TypeError("Invalid view preferences store.");
    this.root = path.resolve(storeRoot);
    this.projectId = projectId;
    this.repository = repository;
    this.pending = Promise.resolve();
  }

  get filename() { return path.join(this.root, "view-preferences.json"); }
  publishedFilename(revision) {
    if (!Number.isSafeInteger(revision) || revision < 0) invalid();
    return path.join(this.root, `view-preferences-${revision}.json`);
  }
  publishedRecord(preferences, revision) {
    this.publishedFilename(revision);
    validateViewPreferences(preferences);
    const unsigned = {format: FORMAT, schemaVersion: 1, projectId: this.projectId,
      publicationRevision: revision, preferences};
    const bytes = canonicalJson({...unsigned, digest: canonicalDigest(unsigned)});
    if (Buffer.byteLength(bytes, "utf8") > MAX_BYTES) {
      const error = new Error("View preferences exceed storage limit."); error.code = "RESOURCE_LIMIT"; throw error;
    }
    return bytes;
  }
  enqueue(action) {
    const operation = this.pending.then(action);
    this.pending = operation.catch(() => {});
    return operation;
  }

  async readOne(filename = this.filename, publicationRevision = null) {
    if (!await assertStoreDirectory(this.root)) return publicationRevision === null ? defaults() : invalid();
    let before;
    try { before = await fs.lstat(filename); }
    catch (error) { if (error.code === "ENOENT") return publicationRevision === null ? defaults() : invalid(); throw error; }
    if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_BYTES) invalid();
    const handle = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    let bytes;
    try {
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size !== before.size || opened.dev !== before.dev || opened.ino !== before.ino) invalid();
      bytes = await handle.readFile();
      const after = await fs.lstat(filename);
      if (after.isSymbolicLink() || after.size !== before.size || after.dev !== before.dev || after.ino !== before.ino || bytes.length !== before.size) invalid();
    } finally { await handle.close(); }
    let value;
    try { value = JSON.parse(bytes.toString("utf8")); } catch { invalid(); }
    if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== (publicationRevision === null ? 5 : 6) ||
      value.format !== FORMAT || value.schemaVersion !== 1 || value.projectId !== this.projectId ||
      (publicationRevision !== null && value.publicationRevision !== publicationRevision) ||
      !/^[a-f0-9]{64}$/u.test(value.digest) || canonicalJson(value) !== bytes.toString("utf8")) invalid();
    const {digest, ...unsigned} = value;
    if (canonicalDigest(unsigned) !== digest) invalid();
    try { return validateViewPreferences(value.preferences); } catch { invalid(); }
  }

  async readPublishedState(indexRevision) {
    if (!Number.isSafeInteger(indexRevision) || indexRevision < 0) invalid();
    if (!await assertStoreDirectory(this.root)) return defaults();
    const entries = await fs.readdir(this.root, {withFileTypes: true})
      .catch(error => error.code === "ENOENT" ? invalid() : Promise.reject(error));
    const versions = entries.map(entry => {
      const match = /^view-preferences-(0|[1-9]\d*)\.json$/u.exec(entry.name);
      if (!match) return null;
      const revision = Number(match[1]);
      if (!Number.isSafeInteger(revision) || !entry.isFile()) invalid();
      return revision <= indexRevision ? revision : null;
    }).filter(value => value !== null);
    if (!versions.length) return this.readOne();
    const revision = Math.max(...versions);
    return this.readOne(this.publishedFilename(revision), revision);
  }

  async prunePublished(indexRevision) {
    if (!await assertStoreDirectory(this.root)) return;
    const entries = await fs.readdir(this.root, {withFileTypes: true});
    const revisions = entries.filter(entry => entry.isFile())
      .map(entry => /^view-preferences-(0|[1-9]\d*)\.json$/u.exec(entry.name))
      .filter(Boolean).map(match => Number(match[1]))
      .filter(revision => Number.isSafeInteger(revision) && revision <= indexRevision)
      .sort((left, right) => right - left);
    for (const revision of revisions.slice(8)) {
      if (!await assertStoreDirectory(this.root)) invalid();
      await fs.rm(this.publishedFilename(revision), {force: true});
    }
  }

  getState(index = null) { return this.enqueue(async () => {
    if (!this.repository) return this.readOne();
    let current = index;
    if (!current) {
      try { current = await this.repository.loadIndex(); }
      catch (error) { if (error.code === "canonical_store_missing") return this.readOne(); throw error; }
    }
    if (current.project?.projectId !== this.projectId) invalid();
    const preferences = current.schemaVersion === 2 ?
      await this.readPublishedState(current.project.revision) : await this.readOne();
    const latest = await this.repository.loadIndex();
    if (latest.project?.projectId !== this.projectId) invalid();
    if (latest.project.revision !== current.project.revision) {
      const error = new Error("Canvas view changed during reading."); error.code = "CONFLICT"; throw error;
    }
    return preferences;
  }); }

  set(patch, expectedRevision) { return this.enqueue(async () => {
    if (this.repository) {
      let index;
      try { index = await this.repository.loadIndex(); }
      catch (error) { if (error.code !== "canonical_store_missing") throw error; }
      if (index && index.project?.projectId !== this.projectId) invalid();
      if (index?.schemaVersion === 2) {
        let receipt;
        try {
          receipt = await this.repository.setImplementationViewState({
            commandId: `view_${crypto.randomUUID()}`, baseRevision: index.project.revision,
            authorization: {mode: "workspaceWrite"}},
          {patch, expectedPreferencesRevision: expectedRevision, expectedProjectId: this.projectId});
        } catch (error) {
          if (error.code !== "revision_conflict") throw error;
          const latest = await this.repository.loadIndex();
          if (latest.project?.projectId !== this.projectId) invalid();
          const conflict = new Error("View preferences changed.");
          conflict.code = "CONFLICT";
          conflict.current = await this.readPublishedState(latest.project.revision);
          throw conflict;
        }
        const published = await this.repository.loadIndex();
        if (published.project?.projectId !== this.projectId) invalid();
        await this.prunePublished(receipt.revision).catch(() => {});
        return receipt.preferences;
      }
    }
    const current = await this.readOne();
    const next = applyViewPatch(current, patch, expectedRevision);
    const unsigned = {format: FORMAT, schemaVersion: 1, projectId: this.projectId, preferences: next};
    const bytes = canonicalJson({...unsigned, digest: canonicalDigest(unsigned)});
    if (Buffer.byteLength(bytes, "utf8") > MAX_BYTES) { const error = new Error("View preferences exceed storage limit."); error.code = "RESOURCE_LIMIT"; throw error; }
    await fs.mkdir(this.root, {recursive: true});
    const root = await fs.lstat(this.root);
    if (!root.isDirectory() || root.isSymbolicLink()) invalid();
    const temporary = path.join(this.root, `.pending-view-${crypto.randomUUID()}`);
    try {
      const handle = await fs.open(temporary, "wx", 0o600);
      try { await handle.writeFile(bytes, "utf8"); await handle.sync(); } finally { await handle.close(); }
      await fs.rename(temporary, this.filename);
    } finally { await fs.rm(temporary, {force: true}); }
    return next;
  }); }
}

module.exports = {ViewPreferencesStore};
