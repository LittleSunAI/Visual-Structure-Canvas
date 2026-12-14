const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {invariant}=require('../multi-project/errors');
const {SCHEMA_VERSION, createOperation, reduceOperation, touchOperation, assertRecord, isTerminal} = require("./operation-domain");

function safeFileId(value) { return String(value || "").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 190); }
function eventPayload(event = {}) {
  const allowed = ["type", "sourceEventId", "at", "outcome", "result", "stage", "action", "confirmed", "visibleWarningMs", "unread", "episodeId", "correlation", "wait", "progress"];
  return Object.fromEntries(allowed.filter(key => event[key] !== undefined).map(key => [key, event[key]]));
}

class OperationStateStore {
  constructor({directoryForProject, clock = Date.now, fileSystem = fs} = {}) {
    if (typeof directoryForProject !== "function") throw new Error("OperationStateStore requires directoryForProject.");
    this.directoryForProject = directoryForProject;
    this.clock = clock;
    this.fs = fileSystem;
    this.writes = new Map();
    this.cache = new Map();
  }
  root(projectRoot) { return path.join(this.directoryForProject(projectRoot), "v1"); }
  records(projectRoot) { return path.join(this.root(projectRoot), "records"); }
  file(projectRoot, operationId) { return path.join(this.records(projectRoot), `${safeFileId(operationId)}.json`); }
  key(projectRoot, operationId) { return `${path.resolve(projectRoot).toLowerCase()}::${operationId}`; }
  enqueue(projectRoot, operationId, operation) {
    const key = this.key(projectRoot, operationId), previous = this.writes.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    const tracked = next.finally(() => { if (this.writes.get(key) === tracked) this.writes.delete(key); });
    this.writes.set(key, tracked);
    return tracked;
  }
  async readDocument(projectRoot, operationId) {
    try {
      const value = JSON.parse(await this.fs.readFile(this.file(projectRoot, operationId), "utf8"));
      if (value?.schemaVersion !== SCHEMA_VERSION || !Array.isArray(value.events)) throw new Error("Invalid operation document.");
      assertRecord(value.record);
      return value;
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw error;
    }
  }

  async getReadonly(projectRoot,operationId,{signal,maxBytes=4*1024*1024}={}){
    if(typeof operationId!=='string'||!operationId||operationId.length>160)throw new Error('Invalid native operation identity.');
    const value=await this.#readReadonlyFile(projectRoot,safeFileId(operationId),{signal,maxBytes});
    if(value&&value.record.operationId!==operationId)throw new Error('Native operation identity differs from its requested identity.');return value;
  }

  async #readReadonlyFile(projectRoot,physicalId,{signal,maxBytes=4*1024*1024}={}){
    if(!physicalId||physicalId!==safeFileId(physicalId))throw new Error('Invalid native operation physical key.');
    const root=path.resolve(this.directoryForProject(projectRoot)),file=this.file(projectRoot,physicalId),relative=path.relative(root,file);
    if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw new Error('Native operation escaped its store.');
    const check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);try{if((await this.fs.lstat(current)).isSymbolicLink())throw new Error('Native operation namespace is linked.');}catch(error){if(error.code!=='ENOENT')throw error;}}};
    await check();const value=await new AtomicJsonStore({filePath:file,fs:this.fs}).readBounded(null,{signal,maxBytes});await check();if(value===null)return null;
    if(value.schemaVersion!==SCHEMA_VERSION||!Array.isArray(value.events))throw new Error('Native operation document is invalid.');assertRecord(value.record);
    if(safeFileId(value.record.operationId)!==physicalId)throw new Error('Native operation identity differs from its physical name.');
    return value;
  }

  async listReadonly(projectRoot,{owner=null,afterId=null,limit=30,maxEntries=5000,signal}={}){
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>10000||afterId!==null&&(typeof afterId!=='string'||afterId!==safeFileId(afterId)))throw new TypeError('Invalid native operation page.');
    const directory=this.records(projectRoot),names=[],issues=[];let handle,limited=false;
    try{for(const file of [this.directoryForProject(projectRoot),this.root(projectRoot),directory])if((await this.fs.lstat(file)).isSymbolicLink())throw new Error('Native operation store is linked.');handle=await this.fs.opendir(directory);}catch(error){if(error.code==='ENOENT')return {records:[],nextCursor:null,coverage:{complete:true,storeAbsent:true}};throw error;}
    try{let entry,scanned=0;while((entry=await handle.read())){signal?.throwIfAborted();if(++scanned>maxEntries){limited=true;break;}if(entry.isSymbolicLink()){issues.push({code:'OPERATION_LINK'});continue;}if(entry.isFile()&&entry.name.endsWith('.json'))names.push(entry.name.slice(0,-5));}}finally{await handle.close();}
    const available=names.sort().filter(name=>afterId===null||name>afterId),records=[];
    for(const physicalId of available.slice(0,limit)){signal?.throwIfAborted();try{const value=await this.#readReadonlyFile(projectRoot,physicalId,{signal});if(!value)throw new Error('Listed operation is missing.');if(owner===null||value.record.owner===owner)records.push(value.record);}catch(error){if(signal?.aborted)throw error;issues.push({code:'OPERATION_UNAVAILABLE'});}}
    return {records,nextCursor:!limited&&available.length>limit?available[limit-1]:null,coverage:{complete:!limited&&!issues.length,issues,directoryLimited:limited,projectBindingFromStore:true}};
  }
  async writeDocument(projectRoot, document) {
    const file = this.file(projectRoot, document.record.operationId);
    await this.fs.mkdir(path.dirname(file), {recursive: true});
    const temporary = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    await this.fs.writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`, "utf8");
    let renamed = false;
    try {
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try { await this.fs.rename(temporary, file); renamed = true; break; }
        catch (error) {
          const retry = process.platform === "win32" && ["EPERM", "EBUSY", "EACCES"].includes(error?.code);
          if (!retry || attempt === 7) throw error;
          await new Promise(resolve => setTimeout(resolve, 15 * (2 ** attempt)));
        }
      }
    } finally { if (!renamed) await this.fs.rm(temporary, {force: true}).catch(() => {}); }
  }
  async create(projectRoot, input) {
    const record = createOperation(input, {clock: this.clock});
    return this.enqueue(projectRoot, record.operationId, async () => {
      if (await this.readDocument(projectRoot, record.operationId)) throw new Error(`Operation already exists: ${record.operationId}`);
      const document = {schemaVersion: SCHEMA_VERSION, record, events: [{type: "accepted", sourceEventId: input.sourceEventId || `accepted:${record.attemptId}`, at: record.createdAt}]};
      await this.writeDocument(projectRoot, document);
      this.cache.set(this.key(projectRoot, record.operationId), record);
      return record;
    });
  }
  async apply(projectRoot, operationId, event, options = {}) {
    return (await this.applyWithResult(projectRoot, operationId, event, options)).record;
  }
  async applyWithResult(projectRoot, operationId, event, {expectedRevision, beforeCommit, assertAccepted} = {}) {
    invariant(expectedRevision===undefined||Number.isSafeInteger(expectedRevision)&&expectedRevision>=0,'INVALID_OPERATION_CONTROL','Native operation revision is invalid.');
    invariant(beforeCommit===undefined||typeof beforeCommit==='function','INVALID_OPERATION_CONTROL','Native commit guard must be a trusted callback.');
    invariant(assertAccepted===undefined||typeof assertAccepted==='function','INVALID_OPERATION_CONTROL','Accepted operation guard must be a trusted callback.');
    // Freeze only the existing persisted event fields before waiting for the
    // native writer. No UI callback or control metadata enters the document.
    const safeEvent = JSON.parse(JSON.stringify(eventPayload(event)));
    return this.enqueue(projectRoot, operationId, async () => {
      const document = await this.readDocument(projectRoot, operationId);
      if (!document) throw new Error(`Operation not found: ${operationId}`);
      if(assertAccepted)await assertAccepted(structuredClone(document.record));
      const known=safeEvent.sourceEventId&&document.events.find(item=>item.sourceEventId===safeEvent.sourceEventId);
      if(known){
        if(expectedRevision!==undefined||assertAccepted)invariant(JSON.stringify(eventPayload(known))===JSON.stringify(safeEvent),'OPERATION_EVENT_CONFLICT','Native control event was reused with different contents.');
        return {record:document.record,changed:false};
      }
      invariant(expectedRevision===undefined||document.record.revision===expectedRevision,'STALE_REVISION','Native operation changed before its command.');
      if(beforeCommit)await beforeCommit(structuredClone(document.record));
      const record = reduceOperation(document.record, safeEvent, {clock: this.clock});
      const next = {...document, record, events: [...document.events, safeEvent]};
      await this.writeDocument(projectRoot, next);
      this.cache.set(this.key(projectRoot, operationId), record);
      return {record,changed:true};
    });
  }
  async touch(projectRoot, operationId, signal) {
    return (await this.touchWithResult(projectRoot, operationId, signal)).record;
  }
  async touchWithResult(projectRoot, operationId, signal) {
    return this.enqueue(projectRoot, operationId, async () => {
      const document = await this.readDocument(projectRoot, operationId);
      if (!document) throw new Error(`Operation not found: ${operationId}`);
      const record = touchOperation(document.record, signal, {clock: this.clock});
      if (record === document.record) return {record,changed:false};
      await this.writeDocument(projectRoot, {...document, record});
      this.cache.set(this.key(projectRoot, operationId), record);
      return {record,changed:true};
    });
  }
  async get(projectRoot, operationId) {
    const document = await this.readDocument(projectRoot, operationId);
    if (document) this.cache.set(this.key(projectRoot, operationId), document.record);
    return document?.record || null;
  }
  async list(projectRoot, {includeTerminal = true} = {}) {
    const entries = await this.fs.readdir(this.records(projectRoot), {withFileTypes: true}).catch(error => error?.code === "ENOENT" ? [] : Promise.reject(error));
    const corrupt = [], records = [];
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      try {
        const document = JSON.parse(await this.fs.readFile(path.join(this.records(projectRoot), entry.name), "utf8"));
        assertRecord(document.record);
        if (includeTerminal || !isTerminal(document.record)) records.push(document.record);
        this.cache.set(this.key(projectRoot, document.record.operationId), document.record);
      } catch (error) { corrupt.push({file: entry.name, error: String(error?.message || error)}); }
    }
    records.sort((left, right) => String(left.updatedAt).localeCompare(String(right.updatedAt)));
    Object.defineProperty(records, "corrupt", {value: corrupt, enumerable: false});
    return records;
  }
  cached(projectRoot) {
    const prefix = `${path.resolve(projectRoot).toLowerCase()}::`;
    return [...this.cache.entries()].filter(([key]) => key.startsWith(prefix)).map(([, record]) => record);
  }
  async deleteOwnerHistory(projectRoot, predicate) {
    const records = await this.list(projectRoot);
    const targets = records.filter(predicate);
    for (const record of targets) {
      if (!isTerminal(record)) throw new Error(`Cannot delete nonterminal operation ${record.operationId}.`);
      await this.fs.rm(this.file(projectRoot, record.operationId), {force: true});
      this.cache.delete(this.key(projectRoot, record.operationId));
    }
    return targets.length;
  }
}

module.exports = {OperationStateStore, eventPayload};
