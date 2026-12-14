const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {timestamp, assert} = require("./smart-memory-domain");
const {readNativeBytes}=require('../multi-project/bounded-file-read');

const queues = new Map();

function queued(key, operation) {
  const normalized = path.resolve(key).toLowerCase();
  const previous = queues.get(normalized) || Promise.resolve();
  const next = previous.catch(() => {}).then(operation);
  const tracked = next.finally(() => { if (queues.get(normalized) === tracked) queues.delete(normalized); });
  queues.set(normalized, tracked);
  return tracked;
}

async function atomicWrite(file, content) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  try { await fs.rename(temporary, file); }
  catch (error) { await fs.rm(temporary, {force: true}).catch(() => {}); throw error; }
}

function parseLedger(raw, {repairTail = false} = {}) {
  const text = String(raw || "");
  const endsWithNewline = !text || text.endsWith("\n");
  const lines = text.split("\n");
  if (endsWithNewline) lines.pop();
  else if (repairTail) lines.pop();
  const records = [];
  let offset = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) { offset += Buffer.byteLength(`${line}\n`); continue; }
    try { records.push({record: JSON.parse(line), offset, lineBytes: Buffer.byteLength(`${line}\n`)}); }
    catch (error) {
      error.code = "TIMELINE_CORRUPTION";
      error.message = `Повреждение task timeline в строке ${index + 1}: ${error.message}`;
      throw error;
    }
    offset += Buffer.byteLength(`${line}\n`);
  }
  return {records, validBytes: offset, hadPartialTail: !endsWithNewline};
}

function validateRecord(record) {
  assert(record && ["user", "assistant", "status"].includes(record.kind), "Timeline record содержит неизвестный kind.", "TIMELINE_PROTOCOL_ERROR");
  assert(record.taskId && record.createdAt, "Timeline record не содержит taskId/createdAt.", "TIMELINE_PROTOCOL_ERROR");
  if (record.kind === "status") {
    assert(record.capsuleId && record.runId && record.partId, "Status capsule не содержит identity.", "TIMELINE_PROTOCOL_ERROR");
    assert(Number.isInteger(record.revision) && record.revision > 0, "Status capsule revision некорректна.", "TIMELINE_PROTOCOL_ERROR");
  } else {
    assert(record.messageId && typeof record.body === "string", "Immutable message не содержит identity/body.", "TIMELINE_PROTOCOL_ERROR");
  }
  return record;
}

class MainChatTimeline {
  constructor({ledgerFile, indexFile, auditDirectory = null}) {
    this.ledgerFile = ledgerFile;
    this.indexFile = indexFile;
    this.auditDirectory = auditDirectory || path.join(path.dirname(ledgerFile), "task-timeline-audit");
  }

  async pageReadonly({taskId,runId=null,kind='messages',cursor=null,limit=30,maxBytes=2*1024*1024,signal}={}) {
    assert(typeof taskId==='string'&&taskId&&['messages','status'].includes(kind)&&Number.isSafeInteger(limit)&&limit>0&&limit<=100&&Number.isSafeInteger(maxBytes)&&maxBytes>0&&maxBytes<=2*1024*1024,'Invalid native timeline page.','TARGET_MISMATCH');
    const root=path.dirname(this.ledgerFile),key=value=>process.platform==='win32'?value.toLowerCase():value;
    const check=async()=>{const canonical=await fs.realpath(root);for(const file of [path.dirname(root),root,this.ledgerFile])assert(!(await fs.lstat(file)).isSymbolicLink(),'Linked native timeline is unavailable.','TIMELINE_PROTOCOL_ERROR');assert(key(await fs.realpath(this.ledgerFile))===key(path.join(canonical,path.basename(this.ledgerFile))),'Timeline escaped its native owner.','TIMELINE_PROTOCOL_ERROR');};
    let handle;signal?.throwIfAborted();try{await check();handle=await fs.open(this.ledgerFile,'r');}catch(error){if(error.code==='ENOENT'&&!cursor)return {items:[],cursor:null,total:null,sourceRevision:null,coverage:{complete:false,code:'TIMELINE_NOT_RECORDED'}};throw error;}
    try{
      const before=await handle.stat(),scope=crypto.createHash('sha256').update(JSON.stringify([key(await fs.realpath(root)),taskId,runId,kind])).digest('hex'),sourceRevision='sha256:'+crypto.createHash('sha256').update(JSON.stringify([scope,...['dev','ino','size','mtimeMs','ctimeMs'].map(field=>before[field])])).digest('hex');
      assert(cursor===null||cursor&&cursor.revision===sourceRevision&&cursor.scope===scope&&Number.isSafeInteger(cursor.offset)&&cursor.offset>0&&cursor.offset<before.size,'Native timeline cursor changed.','CENTER_READ_CHANGED');
      const start=cursor?.offset??0,items=[];let position=start,consumed=start,readBytes=0,pending=Buffer.alloc(0);
      while(position<before.size&&items.length<limit&&readBytes<maxBytes){signal?.throwIfAborted();const buffer=Buffer.alloc(Math.min(65536,before.size-position,maxBytes-readBytes)),read=await readNativeBytes(handle,buffer,0,buffer.length,position);assert(read.bytesRead>0,'Native timeline changed.','CENTER_READ_CHANGED');position+=read.bytesRead;readBytes+=read.bytesRead;pending=Buffer.concat([pending,buffer.subarray(0,read.bytesRead)]);let end;
        while(items.length<limit&&(end=pending.indexOf(10))>=0){const line=pending.subarray(0,end+1);new TextDecoder('utf-8',{fatal:true}).decode(line);const parsed=parseLedger(line.toString('utf8'));consumed+=line.length;pending=pending.subarray(line.length);for(const {record}of parsed.records){validateRecord(record);if(record.taskId===taskId&&(kind==='messages'?record.kind!=='status':record.kind==='status'&&(runId===null||record.runId===runId)))items.push(record);}}
      }
      assert(!(items.length<limit&&position===before.size&&pending.length),'Native timeline has an incomplete final row.','TIMELINE_PARTIAL_TAIL');assert(consumed!==start||position>=before.size,'Native timeline row exceeds its byte budget.','CENTER_READ_LIMIT');
      const after=await handle.stat(),named=await fs.stat(this.ledgerFile);await check();signal?.throwIfAborted();assert(!['dev','ino','size','mtimeMs','ctimeMs'].some(field=>before[field]!==after[field]||after[field]!==named[field]),'Native timeline changed during read.','CENTER_READ_CHANGED');
      const more=consumed<before.size;return {items,cursor:more?{revision:sourceRevision,scope,offset:consumed}:null,total:start===0&&!more?items.length:null,sourceRevision,readBytes,scope:kind==='messages'?'task-dialogue':'run-status-capsules',coverage:{complete:false,code:kind==='messages'?'TIMELINE_SAVED_TASK_MESSAGES_ONLY':'TIMELINE_CURRENT_LEDGER_STATUS_ONLY',auditHistoryIncluded:false}};
    }finally{await handle.close();}
  }

  recordKey(record) {
    return record.kind === "status" ? `status:${record.capsuleId}:${record.revision}` : `message:${record.messageId}`;
  }

  async readLedgerFile(file, {repairTail = false} = {}) {
    const raw = await fs.readFile(file, "utf8").catch(error => error?.code === "ENOENT" ? "" : Promise.reject(error));
    return parseLedger(raw, {repairTail});
  }

  async readAuditRecords() {
    const entries = await fs.readdir(this.auditDirectory, {withFileTypes: true}).catch(error => error?.code === "ENOENT" ? [] : Promise.reject(error));
    const records = [];
    for (const entry of entries.filter(item => item.isFile() && item.name.endsWith(".jsonl")).sort((left, right) => left.name.localeCompare(right.name))) {
      const parsed = await this.readLedgerFile(path.join(this.auditDirectory, entry.name));
      assert(!parsed.hadPartialTail, `Audit generation ${entry.name} содержит незавершённую строку.`, "TIMELINE_CORRUPTION");
      for (const item of parsed.records) { validateRecord(item.record); records.push(item.record); }
    }
    return records;
  }

  async recoverTail() {
    return queued(this.ledgerFile, async () => {
      const raw = await fs.readFile(this.ledgerFile, "utf8").catch(error => error?.code === "ENOENT" ? "" : Promise.reject(error));
      const parsed = parseLedger(raw, {repairTail: true});
      if (parsed.hadPartialTail) await fs.truncate(this.ledgerFile, parsed.validBytes);
      await this.rebuildIndex(parsed.records);
      return {discardedPartialTail: parsed.hadPartialTail, records: parsed.records.length};
    });
  }

  async readAll({taskId = null} = {}) {
    const parsed = await this.readLedgerFile(this.ledgerFile);
    if (parsed.hadPartialTail) {
      const error = new Error("Task timeline содержит незавершённую последнюю строку; сначала выполните recovery.");
      error.code = "TIMELINE_PARTIAL_TAIL";
      throw error;
    }
    const combined = [...await this.readAuditRecords(), ...parsed.records.map(item => item.record)];
    const unique = new Map();
    for (const record of combined) {
      validateRecord(record);
      const key = this.recordKey(record);
      if (!unique.has(key)) unique.set(key, record);
    }
    return [...unique.values()]
      .filter(record => !taskId || record.taskId === taskId)
      .sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)) || this.recordKey(left).localeCompare(this.recordKey(right)));
  }

  async append(record) {
    validateRecord(record);
    return queued(this.ledgerFile, () => this.appendUnlocked(record));
  }

  async appendUnlocked(record) {
    await fs.mkdir(path.dirname(this.ledgerFile), {recursive: true});
    const line = `${JSON.stringify(record)}\n`;
    const stat = await fs.stat(this.ledgerFile).catch(error => error?.code === "ENOENT" ? {size: 0} : Promise.reject(error));
    await fs.appendFile(this.ledgerFile, line, "utf8");
    await this.updateIndex(record, stat.size);
    return record;
  }

  appendMessage({kind, messageId, taskId, taskLabel, body, createdAt = timestamp(), provenance = null}) {
    assert(["user", "assistant"].includes(kind), "Message kind должен быть user или assistant.");
    return this.append({kind, messageId, taskId, taskLabel: String(taskLabel || ""), body: String(body || ""), createdAt, ...(provenance && typeof provenance === "object" ? {provenance} : {})});
  }

  async upsertStatus({capsuleId, taskId, taskLabel, runId, partId, presentation, createdAt = timestamp()}) {
    return queued(this.ledgerFile, async () => {
      const index = await this.readIndex();
      const revision = Number(index.latestStatusRevisions?.[capsuleId] || 0) + 1;
      const record = {kind: "status", capsuleId, taskId, taskLabel: String(taskLabel || ""), runId, partId, revision, presentation, createdAt};
      validateRecord(record);
      return this.appendUnlocked(record);
    });
  }

  async projection({taskId = null} = {}) {
    const records = await this.readAll({taskId});
    const result = [];
    const statusPositions = new Map();
    for (const record of records) {
      if (record.kind !== "status") { result.push(record); continue; }
      const previous = statusPositions.get(record.capsuleId);
      if (previous == null) { statusPositions.set(record.capsuleId, result.length); result.push(record); }
      else if (result[previous].revision < record.revision) result[previous] = record;
    }
    return result.sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)));
  }

  async readIndex() {
    try { return JSON.parse(await fs.readFile(this.indexFile, "utf8")); }
    catch (error) { if (error?.code === "ENOENT" || error instanceof SyntaxError) return {schemaVersion: 2, generation: 0, offsets: {}, latestStatusRevisions: {}}; throw error; }
  }

  async updateIndex(record, offset) {
    const current = await this.readIndex();
    const next = {
      schemaVersion: 2,
      generation: Number(current.generation || 0) + 1,
      offsets: {...(current.offsets || {})},
      latestStatusRevisions: {...(current.latestStatusRevisions || {})},
      updatedAt: timestamp()
    };
    const key = this.recordKey(record);
    next.offsets[key] = offset;
    if (record.kind === "status") next.latestStatusRevisions[record.capsuleId] = record.revision;
    await atomicWrite(this.indexFile, JSON.stringify(next, null, 2));
  }

  async rebuildIndex(parsedRecords = null) {
    let records = parsedRecords;
    if (!records) {
      const raw = await fs.readFile(this.ledgerFile, "utf8").catch(error => error?.code === "ENOENT" ? "" : Promise.reject(error));
      const parsed = parseLedger(raw);
      assert(!parsed.hadPartialTail, "Нельзя индексировать незавершённый ledger.", "TIMELINE_PARTIAL_TAIL");
      records = parsed.records;
    }
    const index = {schemaVersion: 2, generation: Date.now(), offsets: {}, latestStatusRevisions: {}, updatedAt: timestamp()};
    for (const item of records) {
      validateRecord(item.record);
      const record = item.record;
      const key = this.recordKey(record);
      index.offsets[key] = item.offset;
      if (record.kind === "status") index.latestStatusRevisions[record.capsuleId] = Math.max(index.latestStatusRevisions[record.capsuleId] || 0, record.revision);
    }
    await atomicWrite(this.indexFile, JSON.stringify(index, null, 2));
    return index;
  }

  async compact() {
    return queued(this.ledgerFile, async () => {
      const allRecords = await this.readAll();
      const projected = [];
      const statusPositions = new Map();
      for (const record of allRecords) {
        if (record.kind !== "status") { projected.push(record); continue; }
        const previous = statusPositions.get(record.capsuleId);
        if (previous == null) { statusPositions.set(record.capsuleId, projected.length); projected.push(record); }
        else if (projected[previous].revision < record.revision) projected[previous] = record;
      }
      projected.sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)));
      const retained = new Set(projected.map(record => this.recordKey(record)));
      const archivedAlready = new Set((await this.readAuditRecords()).map(record => this.recordKey(record)));
      const superseded = allRecords.filter(record => record.kind === "status" && !retained.has(this.recordKey(record)) && !archivedAlready.has(this.recordKey(record)));
      const generation = crypto.randomUUID();
      const temporary = `${this.ledgerFile}.${generation}.compact.tmp`;
      const content = `${projected.map(record => JSON.stringify(record)).join("\n")}${projected.length ? "\n" : ""}`;
      await fs.writeFile(temporary, content, "utf8");
      const check = parseLedger(await fs.readFile(temporary, "utf8"));
      assert(JSON.stringify(check.records.map(item => item.record)) === JSON.stringify(projected), "Timeline compaction не прошёл проверку эквивалентности.", "TIMELINE_COMPACTION_ERROR");
      let auditFile = null;
      if (superseded.length) {
        await fs.mkdir(this.auditDirectory, {recursive: true});
        auditFile = path.join(this.auditDirectory, `${generation}.jsonl`);
        const auditTemporary = `${auditFile}.${process.pid}.tmp`;
        const auditContent = `${superseded.map(record => JSON.stringify(record)).join("\n")}\n`;
        await fs.writeFile(auditTemporary, auditContent, "utf8");
        const auditCheck = parseLedger(await fs.readFile(auditTemporary, "utf8"));
        assert(auditCheck.records.length === superseded.length && !auditCheck.hadPartialTail, "Timeline audit generation не прошла проверку.", "TIMELINE_COMPACTION_ERROR");
        await fs.rename(auditTemporary, auditFile);
      }
      await fs.rename(temporary, this.ledgerFile);
      const raw = await fs.readFile(this.ledgerFile, "utf8");
      const parsed = parseLedger(raw);
      const index = await this.rebuildIndex(parsed.records);
      index.compactionGeneration = generation;
      index.auditDirectory = path.basename(this.auditDirectory);
      await atomicWrite(this.indexFile, JSON.stringify(index, null, 2));
      const auditAfter = await this.readAll();
      assert(allRecords.every(record => auditAfter.some(candidate => this.recordKey(candidate) === this.recordKey(record))), "Timeline compaction потеряла audit revision.", "TIMELINE_COMPACTION_ERROR");
      return {generation, records: projected.length, archivedStatusRevisions: superseded.length, auditFile};
    });
  }
}

module.exports = {MainChatTimeline, parseLedger, validateRecord};
