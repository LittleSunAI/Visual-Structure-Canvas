"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
function key(projectId, projectRoot) {
  if (typeof projectId !== "string" || !PROJECT.test(projectId) ||
    typeof projectRoot !== "string" || !path.isAbsolute(projectRoot) ||
    projectRoot !== path.resolve(projectRoot)) throw new TypeError("MODEL_CAPABILITY");
  return `${projectId}\0${projectRoot}`;
}
function validateRecord(record, schemaVersion) {
  if (!record || Object.getPrototypeOf(record) !== Object.prototype ||
    Object.keys(record).length !== (schemaVersion === 2 ? 4 : 3) || !Object.hasOwn(record, "projectId") ||
    !Object.hasOwn(record, "projectRoot") || !Object.hasOwn(record, "modelId") ||
    typeof record.modelId !== "string" || !MODEL.test(record.modelId) ||
    schemaVersion === 2 && (!Object.hasOwn(record, "providerId") || !MODEL.test(record.providerId)))
    throw new TypeError("MODEL_CAPABILITY");
  key(record.projectId, record.projectRoot);
}
function modelKey(projectId, projectRoot, providerId, modelId) {
  if (!MODEL.test(providerId) || !MODEL.test(modelId)) throw new TypeError("MODEL_CAPABILITY");
  return `${key(projectId, projectRoot)}\0${providerId}\0${modelId}`;
}

class ProjectModelApprovalStore {
  constructor({userDataRoot, fsModule = fs} = {}) {
    if (typeof userDataRoot !== "string" || !path.isAbsolute(userDataRoot))
      throw new TypeError("MODEL_CAPABILITY");
    this.fs = fsModule;
    this.filePath = path.join(userDataRoot, "implementation-map", "project-model-approvals.json");
    this.backupPath = `${this.filePath}.bak`;
    this.records = new Map();
    this.loaded = false;
    this.corrupt = false;
    this.queue = Promise.resolve();
  }

  async load() {
    if (this.loaded) return;
    let body;
    try { body = await this.fs.readFile(this.filePath, "utf8"); }
    catch (error) {
      if (error?.code !== "ENOENT") { this.corrupt = true; this.loaded = true; return; }
      try {
        body = await this.fs.readFile(this.backupPath, "utf8");
        await this.fs.rename(this.backupPath, this.filePath);
      } catch (recoveryError) {
        if (recoveryError?.code !== "ENOENT") this.corrupt = true;
        this.loaded = true;
        return;
      }
    }
    try {
      const parsed = JSON.parse(body);
      if (!parsed || Object.getPrototypeOf(parsed) !== Object.prototype ||
        Object.keys(parsed).length !== 2 || ![1, 2].includes(parsed.schemaVersion) ||
        !Array.isArray(parsed.approvals) || parsed.approvals.length > 10000)
        throw new TypeError("MODEL_CAPABILITY");
      const next = new Map();
      for (const record of parsed.approvals) {
        validateRecord(record, parsed.schemaVersion);
        const normalized = {...record, providerId: record.providerId || "openai"};
        const recordKey = modelKey(normalized.projectId, normalized.projectRoot,
          normalized.providerId, normalized.modelId);
        if (next.has(recordKey)) throw new TypeError("MODEL_CAPABILITY");
        next.set(recordKey, normalized);
      }
      this.records = next;
    } catch { this.corrupt = true; }
    this.loaded = true;
  }

  allows(projectId, projectRoot, modelId, providerId = "openai") {
    if (!this.loaded || this.corrupt || typeof modelId !== "string" || !MODEL.test(modelId)) return false;
    try { return this.records.has(modelKey(projectId, projectRoot, providerId, modelId)); }
    catch { return false; }
  }

  async set({projectId, projectRoot, modelId, providerId = "openai", approved} = {}) {
    const recordKey = key(projectId, projectRoot);
    if (approved !== true && approved !== false ||
      !MODEL.test(providerId) || approved && (typeof modelId !== "string" || !MODEL.test(modelId)) ||
      modelId !== undefined && !MODEL.test(modelId))
      throw new TypeError("MODEL_CAPABILITY");
    const action = async () => {
      await this.load();
      if (this.corrupt) throw new TypeError("MODEL_CAPABILITY");
      const next = new Map(this.records);
      if (approved) next.set(modelKey(projectId, projectRoot, providerId, modelId),
        {projectId, projectRoot, providerId, modelId});
      else if (modelId) next.delete(modelKey(projectId, projectRoot, providerId, modelId));
      else for (const entryKey of next.keys()) if (entryKey.startsWith(`${recordKey}\0`)) next.delete(entryKey);
      if (next.size > 10000) throw new TypeError("MODEL_CAPABILITY");
      const body = JSON.stringify({schemaVersion: 2, approvals: [...next.entries()]
        .sort(([left], [right]) => left.localeCompare(right)).map(([, value]) => value)}) + "\n";
      await this.fs.mkdir(path.dirname(this.filePath), {recursive: true});
      const temporary = `${this.filePath}.${crypto.randomUUID()}.tmp`;
      const backup = this.backupPath;
      await this.fs.writeFile(temporary, body, {encoding: "utf8", flag: "wx", flush: true});
      try {
        try { await this.fs.rename(temporary, this.filePath); }
        catch (error) {
          if (process.platform !== "win32" || !["EEXIST", "EPERM"].includes(error?.code)) throw error;
          await this.fs.rm(backup, {force: true});
          let moved = false;
          try { await this.fs.rename(this.filePath, backup); moved = true; }
          catch (moveError) { if (moveError?.code !== "ENOENT") throw moveError; }
          try { await this.fs.rename(temporary, this.filePath); }
          catch (writeError) {
            if (moved) await this.fs.rename(backup, this.filePath).catch(() => {});
            throw writeError;
          }
          if (moved) await this.fs.rm(backup, {force: true});
        }
        this.records = next;
      } finally { await this.fs.rm(temporary, {force: true}).catch(() => {}); }
      return {projectId, approved: approved === true, modelId: approved ? modelId : null};
    };
    const result = this.queue.then(action);
    this.queue = result.catch(() => {});
    return result;
  }
}

module.exports = {ProjectModelApprovalStore};
