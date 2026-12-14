"use strict";

const fs = require("fs/promises");
const crypto = require("crypto");
const {ExchangePaths, safeInternalId} = require("./exchange-paths");
const {readJson, writeJsonAtomic, now, withLock} = require("../atomic-store");
const {canonicalJsonBytes, sha256Bytes} = require("./package-format");

const OPERATION_STATES = Object.freeze(["DRAFT", "PREPARING", "AWAITING_CONFIRMATION", "RUNNING", "COMMITTING", "SUCCEEDED", "FAILED", "CANCELLED", "RECOVERING"]);
const TERMINAL_STATES = new Set(["SUCCEEDED", "FAILED", "CANCELLED"]);
const TRANSITIONS = Object.freeze({
  DRAFT: new Set(["PREPARING", "CANCELLED", "FAILED"]),
  PREPARING: new Set(["AWAITING_CONFIRMATION", "RUNNING", "CANCELLED", "FAILED"]),
  AWAITING_CONFIRMATION: new Set(["RUNNING", "CANCELLED", "FAILED", "RECOVERING"]),
  RUNNING: new Set(["AWAITING_CONFIRMATION", "COMMITTING", "CANCELLED", "FAILED", "RECOVERING"]),
  COMMITTING: new Set(["SUCCEEDED", "FAILED", "RECOVERING"]),
  RECOVERING: new Set(["SUCCEEDED", "FAILED"]),
  SUCCEEDED: new Set(),
  FAILED: new Set(),
  CANCELLED: new Set()
});

function identifier(prefix) {
  return prefix + "-" + Date.now().toString(36) + "-" + crypto.randomBytes(8).toString("hex");
}

function emptyLines() { return {schema_version: 1, revision: 0, lines: {}}; }
function emptyDuplicates() { return {schema_version: 1, revision: 0, entries: {}}; }
function emptySnapshots() { return {schema_version: 1, revision: 0, snapshots: []}; }

function operationHash(input) { return sha256Bytes(canonicalJsonBytes(input)); }

function publicOperation(operation) {
  if (!operation) return null;
  const result = {};
  for (const [key, value] of Object.entries(operation)) {
    if (key === "private" || key === "temp_refs" || key.startsWith("private_")) continue;
    result[key] = value;
  }
  return result;
}

class ExchangeStore {
  constructor({projectStore}) {
    this.paths = new ExchangePaths(projectStore);
    this.ready = false;
  }

  async ensure() {
    if (this.ready) return this;
    await Promise.all([
      fs.mkdir(this.paths.operations, {recursive: true}),
      fs.mkdir(this.paths.exports, {recursive: true}),
      fs.mkdir(this.paths.imports, {recursive: true}),
      fs.mkdir(this.paths.transactions, {recursive: true}),
      fs.mkdir(this.paths.snapshots, {recursive: true}),
      fs.mkdir(this.paths.archiveExports, {recursive: true})
    ]);
    if (!await readJson(this.paths.lines, null)) await writeJsonAtomic(this.paths.lines, emptyLines());
    if (!await readJson(this.paths.duplicates, null)) await writeJsonAtomic(this.paths.duplicates, emptyDuplicates());
    if (!await readJson(this.paths.snapshotIndex, null)) await writeJsonAtomic(this.paths.snapshotIndex, emptySnapshots());
    this.ready = true;
    await this.pruneDiagnostics();
    return this;
  }

  async pruneDiagnostics({maxAgeMs=30*24*60*60*1000,maxRecords=100,maxBytes=50*1024*1024}={}) {
    const files=await fs.readdir(this.paths.operations).catch(()=>[]),records=[];
    const treeBytes=async root=>{let total=0;for(const item of await fs.readdir(root,{withFileTypes:true}).catch(()=>[])){const target=require("path").join(root,item.name);if(item.isDirectory())total+=await treeBytes(target);else if(item.isFile())total+=(await fs.lstat(target)).size;}return total;};
    for(const file of files){if(!file.endsWith(".json"))continue;const operation=await readJson(this.paths.operation(file.slice(0,-5)),null);if(!operation||!["FAILED","CANCELLED"].includes(operation.status))continue;const tx=this.paths.transaction(operation.operation_id),bytes=(await fs.lstat(this.paths.operation(operation.operation_id)).then(stat=>stat.size,()=>0))+await treeBytes(tx);records.push({operation,bytes,tx,file:this.paths.operation(operation.operation_id)});}
    records.sort((a,b)=>String(a.operation.terminal_at||a.operation.updated_at).localeCompare(String(b.operation.terminal_at||b.operation.updated_at)));
    let total=records.reduce((sum,item)=>sum+item.bytes,0),count=records.length;const cutoff=Date.now()-maxAgeMs;
    for(const item of records){const expired=Date.parse(item.operation.terminal_at||item.operation.updated_at)<cutoff;if(!expired&&count<=maxRecords&&total<=maxBytes)continue;await fs.rm(item.tx,{recursive:true,force:true,maxRetries:8,retryDelay:100});await fs.rm(item.file,{force:true,maxRetries:8,retryDelay:100});count-=1;total-=item.bytes;}
    return {records:count,bytes:Math.max(0,total)};
  }

  async createOperation({operationId = identifier("op"), kind, input}) {
    await this.ensure();
    safeInternalId(operationId, "operation id");
    const inputHash = operationHash(input);
    return withLock(this.paths.operation(operationId) + ".mutation", async () => {
      const existing = await readJson(this.paths.operation(operationId), null);
      if (existing) {
        if (existing.input_hash !== inputHash) {
          const error = new Error("Operation id was already used with different input.");
          error.code = "operation_input_conflict";
          throw error;
        }
        return publicOperation(existing);
      }
      const createdAt = now();
      const operation = {
        schema_version: 1,
        operation_id: operationId,
        kind,
        status: "DRAFT",
        step: "draft",
        input_hash: inputHash,
        input,
        progress: {files: 0, bytes: 0, message: ""},
        preview: null,
        result: null,
        safe_error: null,
        cancel_requested: false,
        temp_refs: [],
        private: null,
        created_at: createdAt,
        updated_at: createdAt,
        terminal_at: null
      };
      await writeJsonAtomic(this.paths.operation(operationId), operation);
      return publicOperation(operation);
    });
  }

  async getOperation(operationId, {includePrivate = false} = {}) {
    await this.ensure();
    const operation = await readJson(this.paths.operation(operationId), null);
    return includePrivate ? operation : publicOperation(operation);
  }

  async mutateOperation(operationId, mutator) {
    await this.ensure();
    return withLock(this.paths.operation(operationId) + ".mutation", async () => {
      const operation = await readJson(this.paths.operation(operationId), null);
      if (!operation) throw new Error("Exchange operation not found.");
      const next = await mutator({...operation}) || operation;
      if (TERMINAL_STATES.has(operation.status)) {
        if (canonicalJsonBytes(next).equals(canonicalJsonBytes(operation))) return publicOperation(operation);
        const error = new Error("Terminal operation receipt is immutable.");
        error.code = "operation_terminal";
        throw error;
      }
      next.updated_at = now();
      if (TERMINAL_STATES.has(next.status)) {
        next.terminal_at = next.terminal_at || next.updated_at;
        next.private = null;
        next.temp_refs = [];
      }
      await writeJsonAtomic(this.paths.operation(operationId), next);
      return publicOperation(next);
    });
  }

  async transition(operationId, status, patch = {}) {
    if (!OPERATION_STATES.includes(status)) throw new Error("Unknown exchange operation state.");
    return this.mutateOperation(operationId, operation => {
      if (TERMINAL_STATES.has(operation.status)) {
        if (operation.status !== status) {
          const error = new Error("Terminal operation receipt is immutable.");
          error.code = "operation_terminal";
          throw error;
        }
        return operation;
      }
      if (operation.status !== status && !TRANSITIONS[operation.status]?.has(status)) {
        const error = new Error("Invalid exchange operation transition.");
        error.code = "operation_transition";
        throw error;
      }
      return {...operation, ...patch, status};
    });
  }

  async transitionIfNotCancelled(operationId,status,patch={}){
    if(!OPERATION_STATES.includes(status))throw new Error("Unknown exchange operation state.");
    return this.mutateOperation(operationId,operation=>{
      if(TERMINAL_STATES.has(operation.status))return operation;
      if(operation.cancel_requested&&operation.status!=="COMMITTING")return {...operation,status:"CANCELLED",step:"cancelled",result:{message:"Изменения не применены"},safe_error:null};
      if(operation.status!==status&&!TRANSITIONS[operation.status]?.has(status)){const error=new Error("Invalid exchange operation transition.");error.code="operation_transition";throw error;}
      return {...operation,...patch,status};
    });
  }

  async requestCancel(operationId) {
    return this.mutateOperation(operationId, operation => {
      if (TERMINAL_STATES.has(operation.status)) return operation;
      if (operation.status === "COMMITTING") return {...operation, cancel_requested: true, progress: {...operation.progress, message: "Завершается безопасная запись."}};
      return {...operation, cancel_requested: true};
    });
  }

  async latestOperation({capsuleId = null, kind = null} = {}) {
    await this.ensure();
    const files = await fs.readdir(this.paths.operations).catch(() => []);
    const operations = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const operation = await readJson(this.paths.operation(file.slice(0, -5)), null);
      const activeProjectSnapshot=operation?.kind==="SNAPSHOT"&&!TERMINAL_STATES.has(operation.status);
      if (!operation || (kind && operation.kind !== kind) || (capsuleId && !activeProjectSnapshot && String(operation.input?.capsule_id) !== String(capsuleId))) continue;
      operations.push(operation);
    }
    operations.sort((left, right) => String(right.updated_at).localeCompare(String(left.updated_at)));
    return publicOperation(operations[0] || null);
  }

  async listOperations({includePrivate = false} = {}) {
    await this.ensure();
    const files = await fs.readdir(this.paths.operations).catch(() => []);
    const operations = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const operation = await readJson(this.paths.operation(file.slice(0, -5)), null);
      if (operation) operations.push(includePrivate ? operation : publicOperation(operation));
    }
    operations.sort((left, right) => String(right.updated_at).localeCompare(String(left.updated_at)));
    return operations;
  }

  async createLine({capsuleId, source}) {
    await this.ensure();
    const lineId = identifier("line");
    await withLock(this.paths.lines + ".mutation", async () => {
      const lines = await readJson(this.paths.lines, emptyLines());
      lines.lines[lineId] = {line_id: lineId, capsule_id: String(capsuleId), source, next_generation: 1, reservations: {}, published: {}, created_at: now(), updated_at: now()};
      lines.revision += 1;
      await writeJsonAtomic(this.paths.lines, lines);
    });
    return lineId;
  }

  async findOrCreateLineForSource({capsuleId,source}){
    await this.ensure();
    return withLock(this.paths.lines+".mutation",async()=>{
      const lines=await readJson(this.paths.lines,emptyLines()),existing=Object.values(lines.lines||{}).find(line=>String(line.capsule_id)===String(capsuleId)&&String(line.source?.kind||"blank")===String(source?.kind||"blank")&&String(line.source?.workspace_id||"")===String(source?.workspace_id||""));
      if(existing)return existing;
      const lineId=identifier("line"),created={line_id:lineId,capsule_id:String(capsuleId),source,next_generation:1,reservations:{},published:{},created_at:now(),updated_at:now()};lines.lines[lineId]=created;lines.revision+=1;await writeJsonAtomic(this.paths.lines,lines);return created;
    });
  }

  async line(lineId) {
    await this.ensure();
    return (await readJson(this.paths.lines, emptyLines())).lines[safeInternalId(lineId, "line id")] || null;
  }

  async findLineForSource({capsuleId,source}) {
    await this.ensure();
    const lines = await readJson(this.paths.lines, emptyLines());
    return Object.values(lines.lines || {}).find(line =>
      String(line.capsule_id) === String(capsuleId)
      && String(line.source?.kind || "blank") === String(source?.kind || "blank")
      && String(line.source?.workspace_id || "") === String(source?.workspace_id || "")
    ) || null;
  }

  async listExportReceipts({capsuleId=null,lineId=null,limit=50}={}) {
    await this.ensure();
    const directories = await fs.readdir(this.paths.exports,{withFileTypes:true}).catch(()=>[]);
    const receipts=[];
    for (const directory of directories) {
      if (!directory.isDirectory()) continue;
      const receipt=await readJson(this.paths.exportReceipt(directory.name),null);
      if (!receipt) continue;
      if (capsuleId && String(receipt.capsule_id)!==String(capsuleId)) continue;
      if (lineId && String(receipt.package_line_id)!==String(lineId)) continue;
      const locator=await readJson(this.paths.exportLocator(directory.name),null);
      const localStat=locator?.destination_path ? await fs.lstat(locator.destination_path).catch(()=>null) : null;
      receipts.push({...receipt,local_available:Boolean(localStat?.isFile()&&!localStat.isSymbolicLink())});
    }
    receipts.sort((left,right)=>String(right.completed_at||right.created_at).localeCompare(String(left.completed_at||left.created_at)));
    return receipts.slice(0,Math.max(1,Math.min(200,Number(limit)||50))).map(receipt=>({...receipt,origin_token:undefined,read_only_integrity:undefined}));
  }

  async reserveGeneration({lineId, generation, operationId}) {
    await this.ensure();
    return withLock(this.paths.lines + ".mutation", async () => {
      const lines = await readJson(this.paths.lines, emptyLines());
      const line = lines.lines[safeInternalId(lineId, "line id")];
      if (!line) throw new Error("Package line not found.");
      const expected = Number(generation);
      if (!Number.isInteger(expected) || expected !== Number(line.next_generation)) {
        const error = new Error("Package generation preview is stale.");
        error.code = "generation_conflict";
        throw error;
      }
      const reservation = line.reservations[String(expected)];
      if (reservation && reservation !== operationId) {
        const error = new Error("Package generation is reserved by another operation.");
        error.code = "generation_conflict";
        throw error;
      }
      line.reservations[String(expected)] = operationId;
      line.updated_at = now();
      lines.revision += 1;
      await writeJsonAtomic(this.paths.lines, lines);
      return {line_id: lineId, generation: expected};
    });
  }

  async publishGeneration({lineId, generation, operationId, receipt}) {
    await this.ensure();
    return withLock(this.paths.lines + ".mutation", async () => {
      const lines = await readJson(this.paths.lines, emptyLines());
      const line = lines.lines[safeInternalId(lineId, "line id")];
      const key = String(generation);
      if (!line || line.reservations[key] !== operationId) throw new Error("Package generation reservation is missing.");
      if (line.published[key] && line.published[key].operation_id !== operationId) throw new Error("Package generation is already published.");
      line.published[key] = {operation_id: operationId, export_id: receipt.export_id, archive_sha256: receipt.archive_sha256, published_at: now()};
      delete line.reservations[key];
      line.next_generation = Math.max(Number(line.next_generation), Number(generation) + 1);
      line.updated_at = now();
      lines.revision += 1;
      await writeJsonAtomic(this.paths.lines, lines);
      return line;
    });
  }

  async releaseGeneration({lineId, generation, operationId}) {
    await this.ensure();
    return withLock(this.paths.lines + ".mutation", async () => {
      const lines = await readJson(this.paths.lines, emptyLines());
      const line = lines.lines[safeInternalId(lineId, "line id")];
      const key = String(generation);
      if (line?.reservations?.[key] === operationId && !line.published?.[key]) {
        delete line.reservations[key];
        line.updated_at = now();
        lines.revision += 1;
        await writeJsonAtomic(this.paths.lines, lines);
      }
    });
  }

  async writeExportReceipt(receipt) {
    await this.ensure();
    const sanitized = {...receipt};
    delete sanitized.destination_path;
    delete sanitized.private;
    await writeJsonAtomic(this.paths.exportReceipt(receipt.export_id), sanitized);
    return sanitized;
  }

  async readExportReceipt(exportId) {
    await this.ensure();
    return readJson(this.paths.exportReceipt(exportId), null);
  }

  async writeExportLocator({export_id,destination_path,archive_sha256}) {
    await this.ensure();
    const exportId=safeInternalId(export_id,"export id");
    const destinationPath=String(destination_path||"").trim();
    if(!destinationPath||!require("path").isAbsolute(destinationPath))throw new Error("Export destination must be an absolute path.");
    const locator={schema_version:1,export_id:exportId,destination_path:require("path").resolve(destinationPath),archive_sha256:String(archive_sha256||""),updated_at:now()};
    await writeJsonAtomic(this.paths.exportLocator(exportId),locator);
    return locator;
  }

  async readExportLocator(exportId) {
    await this.ensure();
    return readJson(this.paths.exportLocator(exportId),null);
  }

  async writeImportReceipt(receipt) {
    await this.ensure();
    const sanitized = {...receipt};
    delete sanitized.source_path;
    delete sanitized.quarantine_root;
    const existing=await readJson(this.paths.importReceipt(receipt.import_id),null);
    if (existing) {
      if (existing.operation_id===sanitized.operation_id && existing.workspace_id===sanitized.workspace_id && existing.fingerprint===sanitized.fingerprint) return existing;
      const error=new Error("Import receipt is immutable.");
      error.code="import_receipt_conflict";
      throw error;
    }
    await writeJsonAtomic(this.paths.importReceipt(receipt.import_id), sanitized);
    return sanitized;
  }

  async readImportReceipt(importId) {
    await this.ensure();
    return readJson(this.paths.importReceipt(importId),null);
  }

  async findExportReceipt({lineId,generation}) {
    const line = await this.line(lineId);
    const published = line?.published?.[String(generation)];
    return published?.export_id ? this.readExportReceipt(published.export_id) : null;
  }

  async findDuplicate({lineId,generation,fingerprint}) {
    await this.ensure();
    const duplicates = await readJson(this.paths.duplicates, emptyDuplicates());
    const exactKey = [lineId,generation,fingerprint].join("|");
    if (duplicates.entries[exactKey]) return {relation:"exact",...duplicates.entries[exactKey]};
    const prefix = [lineId,generation].join("|") + "|";
    const variant = Object.entries(duplicates.entries).find(([key]) => key.startsWith(prefix));
    if(variant)return {relation:"variant",...variant[1]};
    const prior=Object.values(duplicates.entries).filter(item=>item.line_id===lineId&&Number(item.generation)<Number(generation)).sort((a,b)=>Number(b.generation)-Number(a.generation))[0];
    return prior?{relation:"continuation",...prior,next_generation:Number(generation)}:null;
  }

  async registerDuplicate({lineId,generation,fingerprint,importId,workspaceId}) {
    await this.ensure();
    return withLock(this.paths.duplicates + ".mutation", async () => {
      const duplicates = await readJson(this.paths.duplicates, emptyDuplicates());
      const key = [lineId,generation,fingerprint].join("|");
      if (!duplicates.entries[key]) duplicates.entries[key] = {line_id:lineId,generation,fingerprint,import_id:importId,workspace_id:workspaceId,created_at:now()};
      duplicates.revision += 1;
      await writeJsonAtomic(this.paths.duplicates, duplicates);
      return duplicates.entries[key];
    });
  }
}

module.exports = {ExchangeStore, OPERATION_STATES, TERMINAL_STATES, operationHash, publicOperation, identifier};
