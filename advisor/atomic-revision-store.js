"use strict";

const fs = require("fs/promises");
const path = require("path");
const {AtomicJsonStore} = require('../multi-project/atomic-json-store');

function clone(value) { return value === undefined ? undefined : JSON.parse(JSON.stringify(value)); }

class AdvisorStoreError extends Error {
  constructor(code, message, details = {}) { super(message); this.name = "AdvisorStoreError"; this.code = code; this.details = details; }
}

class AtomicRevisionStore {
  constructor({filePath, initialValue, validate = null, clock = Date.now} = {}) {
    if (!filePath) throw new Error("AtomicRevisionStore requires filePath.");
    this.filePath = path.resolve(filePath);
    this.backupPath = `${this.filePath}.lastgood`;
    this.initialValue = typeof initialValue === "function" ? initialValue : () => clone(initialValue || {});
    this.validate = typeof validate === "function" ? validate : () => true;
    this.clock = clock;
    this.value = null;
    this.loading = null;
    this.queue = Promise.resolve();
  }

  normalize(value) {
    const next = clone(value || {});
    if (!Number.isInteger(next.schemaVersion)) next.schemaVersion = 1;
    if (!Number.isInteger(next.revision) || next.revision < 0) next.revision = 0;
    if (!next.updatedAt) next.updatedAt = new Date(this.clock()).toISOString();
    if (!this.validate(next)) throw new AdvisorStoreError("INVALID_STORE_VALUE", `Invalid advisor store: ${this.filePath}`);
    return next;
  }

  async readFile(candidate) {
    const parsed = JSON.parse(await fs.readFile(candidate, "utf8"));
    if (Number(parsed?.schemaVersion) > 1) throw new AdvisorStoreError("NEWER_SCHEMA", "Advisor data was written by a newer Canvas version.", {schemaVersion: parsed.schemaVersion});
    return this.normalize(parsed);
  }

  async load() {
    if (this.value) return clone(this.value);
    if (!this.loading) this.loading = (async () => {
      let next;
      try { next = await this.readFile(this.filePath); }
      catch (error) {
        if (error?.code === "NEWER_SCHEMA") throw error;
        try { next = await this.readFile(this.backupPath); }
        catch (backupError) {
          if (backupError?.code === "NEWER_SCHEMA") throw backupError;
          next = this.normalize(this.initialValue());
          await this.writeValue(next, {backupCurrent:false});
        }
      }
      this.value = next;
      return next;
    })().finally(() => { this.loading = null; });
    return clone(await this.loading);
  }

  async writeValue(value, {backupCurrent = true, assertCurrent = null} = {}) {
    await fs.mkdir(path.dirname(this.filePath), {recursive:true});
    if (backupCurrent) await fs.copyFile(this.filePath, this.backupPath).catch(error => { if (error?.code !== "ENOENT") throw error; });
    // Share the native atomic writer, including bounded Windows sharing-lock
    // retry and a fresh authority guard before every publication attempt.
    // The revision cache is updated only after this write actually succeeds.
    await new AtomicJsonStore({filePath:this.filePath}).write(value,{assertCurrent:assertCurrent||undefined});
  }

  async get() { return this.load(); }

  // Native observation only. Never load/normalize/recover a cache or lastgood
  // copy, and never initialize storage because somebody opened a view.
  async readReadonly({maxBytes=1024*1024,signal,allowMissing=false}={}) {
    if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>16*1024*1024)throw new AdvisorStoreError('READ_LIMIT','Invalid advisor observation byte limit.');
    const plain=async()=>{const parts=path.relative(path.parse(this.filePath).root,this.filePath).split(path.sep);let current=path.parse(this.filePath).root;for(const part of parts){current=path.join(current,part);const stat=await fs.lstat(current);if(stat.isSymbolicLink()||(current===this.filePath?!stat.isFile():!stat.isDirectory()))throw new AdvisorStoreError('ADVISOR_STORE_LINK','Advisor observation requires an ordinary owned file.');}return fs.lstat(this.filePath);};
    let before;try{before=await plain();}catch(error){if(allowMissing&&error.code==='ENOENT')return null;throw error;}
    if(before.size>maxBytes)throw new AdvisorStoreError('READ_LIMIT','Advisor store exceeds its observation byte limit.');
    const same=(a,b)=>['dev','ino','size','mtimeMs','ctimeMs'].every(key=>a[key]===b[key]);
    const handle=await fs.open(this.filePath,'r');try{
      if(!same(before,await handle.stat()))throw new AdvisorStoreError('ADVISOR_READ_CHANGED','Advisor store changed before observation.');
      const bytes=await require('../multi-project/bounded-file-read').readBoundedBuffer(handle,{maxBytes,signal});
      if(!same(before,await handle.stat())||!same(before,await plain()))throw new AdvisorStoreError('ADVISOR_READ_CHANGED','Advisor store changed during observation.');
      const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
      if(value?.schemaVersion!==1||!Number.isSafeInteger(value.revision)||value.revision<0||typeof value.updatedAt!=='string'||!Number.isFinite(Date.parse(value.updatedAt))||!this.validate(value))throw new AdvisorStoreError('INVALID_STORE_VALUE','Invalid saved advisor observation.');
      return clone(value);
    }finally{await handle.close();}
  }

  async update(expectedRevision, updater, {assertCurrent = null} = {}) {
    const operation = this.queue.catch(() => {}).then(async () => {
      const current = await this.load();
      assertCurrent?.();
      if (expectedRevision !== null && expectedRevision !== undefined && Number(expectedRevision) !== current.revision) {
        throw new AdvisorStoreError("STALE_REVISION", "Advisor data changed before this action.", {expectedRevision, currentRevision:current.revision});
      }
      const payload = await updater(clone(current));
      const next = this.normalize({...payload, schemaVersion:1, revision:current.revision + 1, updatedAt:new Date(this.clock()).toISOString()});
      await this.writeValue(next,{assertCurrent});
      this.value = next;
      return clone(next);
    });
    this.queue = operation;
    return operation;
  }
}

module.exports = {AtomicRevisionStore, AdvisorStoreError, clone};
