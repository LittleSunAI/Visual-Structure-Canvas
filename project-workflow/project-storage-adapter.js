"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {execFile} = require("node:child_process");
const {readJson: canvasReadJson} = require("../standalone-storage-service");
const {readNativeBytes}=require('../multi-project/bounded-file-read');

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u;
const DEFAULT_MAX_SEGMENT_LENGTH = 64;
const namespaceLocks = new Map();
let generatedOwnerEpoch = Date.now() * 1000;
const WRITER_LOCK_RETRY_MS = 10;
const WRITER_LOCK_MAX_ATTEMPTS = 3000;
const WRITER_LOCK_STALE_MS = 60_000;

async function processStartedAt(processId) {
  if (process.platform !== "win32" || !Number.isSafeInteger(processId) || processId < 1) return null;
  // A live PID alone can belong to a later, unrelated Windows process. Read
  // only its creation time; an unavailable observation keeps the lock held.
  return new Promise(resolve => execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    `$p=Get-CimInstance Win32_Process -Filter 'ProcessId=${processId}' -ErrorAction Stop; if($p){([DateTimeOffset]$p.CreationDate).ToUnixTimeMilliseconds()}`
  ], {windowsHide:true,timeout:5000,maxBuffer:4096}, (error, output) => {
    const value = error ? NaN : Number(String(output).trim());
    resolve(Number.isFinite(value) && value > 0 ? value : null);
  }));
}

function storageError(message, code = "PROJECT_STORE_INVALID_ARGUMENT", cause = null) {
  const error = new Error(message, cause ? {cause} : undefined);
  error.code = code;
  return error;
}

function logicalId(value, label) {
  const normalized = String(value || "").trim();
  if (!SAFE_ID.test(normalized)) throw storageError(`Invalid ${label}: ${normalized || "<empty>"}.`);
  return normalized;
}

function compactPhysicalKey(value, prefix, maxSegmentLength = DEFAULT_MAX_SEGMENT_LENGTH) {
  const identity = logicalId(value, `${prefix} logical identity`);
  if (!Number.isInteger(maxSegmentLength) || maxSegmentLength < 16 || maxSegmentLength > 200) {
    throw storageError("maxSegmentLength must be an integer between 16 and 200.");
  }
  if (identity.length <= maxSegmentLength) return identity;
  const digest = crypto.createHash("sha256").update(identity, "utf8").digest("hex");
  return `${prefix}-${digest.slice(0, Math.min(40, maxSegmentLength - prefix.length - 1))}`;
}

function isInside(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function nextOwnerEpoch() {
  generatedOwnerEpoch += 1;
  if (!Number.isSafeInteger(generatedOwnerEpoch)) generatedOwnerEpoch = Date.now();
  return generatedOwnerEpoch;
}

function withNamespaceLock(key, operation) {
  const normalized = path.resolve(key).toLowerCase();
  const predecessor = namespaceLocks.get(normalized) || Promise.resolve();
  const next = predecessor.catch(() => {}).then(operation);
  const tracked = next.finally(() => {
    if (namespaceLocks.get(normalized) === tracked) namespaceLocks.delete(normalized);
  });
  namespaceLocks.set(normalized, tracked);
  return tracked;
}

async function syncDirectory(directory, fsImpl = fs) {
  try {
    const handle = await fsImpl.open(directory, "r");
    try { await handle.sync(); } finally { await handle.close(); }
  } catch (error) {
    if (!["EISDIR", "EPERM", "EINVAL", "ENOTSUP", "EBADF"].includes(error?.code)) throw error;
  }
}

class ProjectWorkflowPaths {
  constructor({dataRoot, maxSegmentLength = DEFAULT_MAX_SEGMENT_LENGTH, layout = null} = {}) {
    if (typeof dataRoot !== "string" || !dataRoot.trim() || !path.isAbsolute(dataRoot)) {
      throw storageError("ProjectWorkflowPaths requires an absolute stable dataRoot.");
    }
    this.dataRoot = path.resolve(dataRoot);
    this.root = path.join(this.dataRoot, "project-workflow");
    this.projects = path.join(this.root, "projects");
    this.maxSegmentLength = maxSegmentLength;
    this.layout = layout;
  }

  project(projectId, {readonly = false} = {}) {
    const id = logicalId(projectId, "projectId");
    const storageKey = compactPhysicalKey(id, "p", this.maxSegmentLength);
    const root = this.layout ? (readonly ? this.layout.projectRecordRootReadonly(id) : this.layout.projectRecordRoot(id)) : path.join(this.projects, storageKey);
    return {
      id,
      storageKey,
      root,
      record: path.join(root, "project.json"),
      tasks: path.join(root, "tasks"),
      runs: path.join(root, "runs")
    };
  }

  task(projectId, taskId, options) {
    const project = this.project(projectId, options);
    const id = logicalId(taskId, "taskId");
    const storageKey = compactPhysicalKey(id, "t", this.maxSegmentLength);
    return {...project, taskId: id, taskStorageKey: storageKey, taskRecord: path.join(project.tasks, `${storageKey}.json`)};
  }

  run(projectId, runId, options) {
    const project = this.project(projectId, options);
    const id = logicalId(runId, "runId");
    const storageKey = compactPhysicalKey(id, "r", this.maxSegmentLength);
    const root = path.join(project.runs, storageKey);
    return {...project, runId: id, runStorageKey: storageKey, runRoot: root, state: path.join(root, "state.json"), events: path.join(root, "events.jsonl")};
  }
}

class ProjectWorkflowStorageAdapter {
  constructor({dataRoot, maxSegmentLength = DEFAULT_MAX_SEGMENT_LENGTH, readJson = canvasReadJson, fsImpl = fs, ownerEpoch = null, layout = null, processStartedAt:readProcessStartedAt = processStartedAt} = {}) {
    if (typeof readJson !== "function") throw storageError("Canvas JSON read primitive is required.");
    if (ownerEpoch !== null && (!Number.isSafeInteger(ownerEpoch) || ownerEpoch < 1)) throw storageError("ownerEpoch must be a positive safe integer.");
    this.paths = new ProjectWorkflowPaths({dataRoot, maxSegmentLength, layout});
    this.readJsonPrimitive = readJson;
    this.fs = fsImpl;
    this.readProcessStartedAt = readProcessStartedAt;
    this.ownerEpoch = ownerEpoch;
    this.ownerId = crypto.randomUUID();
    this.writerOwnerFile = path.join(this.paths.root, "writer-owner.json");
    this.writerLockFile = path.join(this.paths.root, ".writer.lock");
  }

  assertTarget(file) {
    const target = path.resolve(file);
    const inGlobal=target!==this.paths.root&&isInside(this.paths.root,target)
      &&(!this.paths.layout||target===this.writerOwnerFile||target===this.writerLockFile);
    const inProject=Boolean(this.paths.layout?.authorizedProjectFile(target));
    if (!inGlobal && !inProject) {
      throw storageError("Project workflow storage target escaped its namespace.", "PROJECT_STORE_ACCESS_DENIED");
    }
    return target;
  }

  withLock(key, operation) {
    this.assertTarget(key);
    return withNamespaceLock(this.paths.root, () => this.#withDurableWriterLock(operation));
  }

  async #withDurableWriterLock(operation) {
    await this.fs.mkdir(this.paths.root, {recursive:true});
    const lockHandle = await this.#acquireWriterLock();
    try {
      const owner = await this.#readWriterOwner();
      if (this.ownerEpoch === null) this.ownerEpoch = Math.max(nextOwnerEpoch(), (owner?.ownerEpoch || 0) + 1);
      if (owner && this.ownerEpoch < owner.ownerEpoch) {
        throw storageError(
          `Project workflow writer epoch ${this.ownerEpoch} was fenced by epoch ${owner.ownerEpoch}.`,
          "PROJECT_STORE_WRITER_FENCED"
        );
      }
      if (owner && this.ownerEpoch === owner.ownerEpoch && owner.ownerId !== this.ownerId) {
        throw storageError(
          `Project workflow writer epoch ${this.ownerEpoch} belongs to another owner.`,
          "PROJECT_STORE_WRITER_FENCED"
        );
      }
      if (!owner || this.ownerEpoch > owner.ownerEpoch) {
        await this.writeSerializedJson(this.writerOwnerFile, `${JSON.stringify({ownerEpoch:this.ownerEpoch,ownerId:this.ownerId,processId:process.pid,claimedAt:new Date().toISOString()})}\n`);
      }
      const activeOwner = await this.#readWriterOwner();
      if (!activeOwner || activeOwner.ownerEpoch !== this.ownerEpoch || activeOwner.ownerId !== this.ownerId) {
        throw storageError("Project workflow writer lost its durable owner epoch.", "PROJECT_STORE_WRITER_FENCED");
      }
      return await operation();
    } finally {
      await lockHandle.close().catch(() => {});
      await this.fs.rm(this.writerLockFile, {force:true}).catch(() => {});
    }
  }

  async #acquireWriterLock() {
    for (let attempt = 0; attempt < WRITER_LOCK_MAX_ATTEMPTS; attempt += 1) {
      try {
        const handle = await this.fs.open(this.writerLockFile, "wx");
        try {
          await handle.writeFile(`${JSON.stringify({processId:process.pid,createdAt:new Date().toISOString()})}\n`, "utf8");
          await handle.sync();
          return handle;
        } catch (error) {
          await handle.close().catch(() => {});
          await this.fs.rm(this.writerLockFile, {force:true}).catch(() => {});
          throw error;
        }
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
        await this.#removeAbandonedWriterLock();
        await new Promise(resolve => setTimeout(resolve, WRITER_LOCK_RETRY_MS));
      }
    }
    throw storageError("Timed out waiting for the project workflow writer lock.", "PROJECT_STORE_WRITER_LOCKED");
  }

  async #removeAbandonedWriterLock() {
    try {
      const stat = await this.fs.stat(this.writerLockFile);
      const fresh=Date.now()-stat.mtimeMs<WRITER_LOCK_STALE_MS;
      let lock = null, content = null;
      try { content = await this.fs.readFile(this.writerLockFile, "utf8"); lock = JSON.parse(content); } catch {}
      if (Number.isSafeInteger(lock?.processId)&&lock.processId>0) {
        let alive = false;
        try { process.kill(lock.processId, 0); alive = true; }
        catch (error) { if (error?.code !== "ESRCH") return; }
        if (alive) {
          if(fresh)return;
          const createdAt = Date.parse(lock.createdAt), startedAt = await this.readProcessStartedAt(lock.processId).catch(() => null);
          if (!Number.isFinite(createdAt) || !Number.isFinite(startedAt) || startedAt <= createdAt) return;
        }
      }else if(fresh)return;
      const current = await this.fs.stat(this.writerLockFile);
      if (current.ino !== stat.ino || current.mtimeMs !== stat.mtimeMs || current.size !== stat.size
        || await this.fs.readFile(this.writerLockFile, "utf8") !== content) return;
      await this.fs.rm(this.writerLockFile, {force:true});
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }

  async #readWriterOwner() {
    let value;
    try { value = JSON.parse(await this.fs.readFile(this.writerOwnerFile, "utf8")); }
    catch (error) {
      if (error?.code === "ENOENT") return null;
      throw storageError("Project workflow writer owner record is damaged.", "RECONCILE_REQUIRED", error);
    }
    if (!value || !Number.isSafeInteger(value.ownerEpoch) || value.ownerEpoch < 1
      || typeof value.ownerId !== "string" || !value.ownerId) {
      throw storageError("Project workflow writer owner record is invalid.", "RECONCILE_REQUIRED");
    }
    return value;
  }

  async ensure() {
    await this.fs.mkdir(this.paths.layout?this.paths.root:this.paths.projects, {recursive: true});
    return this.paths.root;
  }

  async readJson(file, fallback = null) {
    return this.readJsonPrimitive(this.assertTarget(file), fallback);
  }
  assertReadonlyTarget(file,projectId=null){
    if(projectId===null)return this.assertTarget(file);
    const target=path.resolve(file),root=this.paths.project(projectId,{readonly:true}).root;
    if(target===root||!isInside(root,target))throw storageError('Native read escaped its exact project namespace.','PROJECT_STORE_ACCESS_DENIED');
    return target;
  }

  // Passive display reads must not acquire a writer epoch, repair a journal,
  // create a directory, or wait for an execution writer. Keep this boundary in
  // the native owner, with the same authorized namespace and exact file handle.
  async *readOnlyChunks(file, {maxBytes = 4 * 1024 * 1024, signal, projectId=null} = {}) {
    const target = this.assertReadonlyTarget(file,projectId);
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024 * 1024) throw storageError('Invalid native read budget.');
    const base = await this.fs.realpath(this.paths.dataRoot), relative = path.relative(this.paths.dataRoot, target);
    const expected = path.resolve(base, relative), key = value => process.platform === 'win32' ? value.toLowerCase() : value;
    const assertPath = async () => {
      this.assertReadonlyTarget(target,projectId);
      if (key(await this.fs.realpath(this.paths.dataRoot)) !== key(base) || key(await this.fs.realpath(target)) !== key(expected)) throw storageError('Native read path changed.', 'PROJECT_STORE_ACCESS_DENIED');
    };
    await assertPath();
    const handle = await this.fs.open(target, 'r');
    const same = (a,b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
    try {
      signal?.throwIfAborted();
      const before = await handle.stat();
      if (!before.isFile()) throw storageError('Native read source is not a file.', 'PROJECT_STORE_ACCESS_DENIED');
      let total = 0;
      while (true) {
        signal?.throwIfAborted();
        const buffer = Buffer.alloc(Math.min(64 * 1024, maxBytes - total + 1));
        const {bytesRead} = await readNativeBytes(handle, buffer, 0, buffer.length, total);
        if (!bytesRead) break;
        total += bytesRead;
        if (total > maxBytes) throw storageError('Native read exceeds its byte budget.', 'PROJECT_STORE_READ_LIMIT');
        yield buffer.subarray(0, bytesRead);
      }
      try {
        await assertPath();
        const after = await handle.stat(), named = await this.fs.stat(target);
        if (!same(before, after) || !same(after, named)) throw storageError('Native read source changed during I/O.', 'PROJECT_STORE_READ_CHANGED');
      } catch (error) { if (error?.code === 'ENOENT') throw storageError('Native read source disappeared during I/O.', 'PROJECT_STORE_READ_CHANGED', error); throw error; }
    } finally { await handle.close(); }
  }

  async readJsonReadonly(file, {maxBytes = 4 * 1024 * 1024, signal, projectId=null} = {}) {
    try {
      const chunks = [];
      for await (const chunk of this.readOnlyChunks(file, {maxBytes, signal, projectId})) chunks.push(chunk);
      return JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(Buffer.concat(chunks)));
    } catch (error) { if (error?.code === 'ENOENT') return null; throw error; }
  }

  async *readLinesReadonly(file, {maxBytes = 64 * 1024 * 1024, maxLineBytes = 1024 * 1024, signal, projectId=null} = {}) {
    if (!Number.isSafeInteger(maxLineBytes) || maxLineBytes < 1 || maxLineBytes > 4 * 1024 * 1024) throw storageError('Invalid native journal line budget.');
    let pending = Buffer.alloc(0);
    try {
      for await (const chunk of this.readOnlyChunks(file, {maxBytes, signal, projectId})) {
        pending = Buffer.concat([pending, chunk]);
        let end;
        while ((end = pending.indexOf(0x0a)) !== -1) {
          if (end > maxLineBytes) throw storageError('Native journal line exceeds its byte budget.', 'PROJECT_STORE_READ_LIMIT');
          let line = pending.subarray(0,end); pending = pending.subarray(end+1);
          if (line.at(-1) === 0x0d) line = line.subarray(0,line.length-1);
          yield new TextDecoder('utf-8', {fatal:true}).decode(line);
        }
        if (pending.length > maxLineBytes) throw storageError('Native journal line exceeds its byte budget.', 'PROJECT_STORE_READ_LIMIT');
      }
      if (pending.length) throw storageError('Native journal has an incomplete tail; passive read cannot repair it.', 'RECONCILE_REQUIRED');
    } catch (error) { if (error?.code !== 'ENOENT') throw error; }
  }

  async writeSerializedJson(file, serialized, {beforeCommit} = {}) {
    if(beforeCommit!==undefined&&typeof beforeCommit!=='function')throw storageError('Native publication guard must be a trusted callback.');
    const target = this.assertTarget(file);
    JSON.parse(serialized);
    await this.fs.mkdir(path.dirname(target), {recursive:true});
    const temporary = `${target}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    let renamed = false;
    try {
      const handle = await this.fs.open(temporary, "wx");
      try {
        await handle.writeFile(serialized, "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      for (let attempt = 0; attempt < 8; attempt += 1) {
        try {
          // Account guards are synchronous: do not yield between that check
          // and publication. Preserve existing asynchronous guard compatibility.
          const checked=beforeCommit?.();
          if(checked&&typeof checked.then==='function')await checked;
          await this.fs.rename(temporary, target);
          renamed = true;
          break;
        } catch (error) {
          const transient = process.platform === "win32" && ["EPERM", "EBUSY", "EACCES"].includes(error?.code);
          if (!transient || attempt === 7) throw error;
          await new Promise(resolve => setTimeout(resolve, 15 * (2 ** attempt)));
        }
      }
      await syncDirectory(path.dirname(target), this.fs);
      return target;
    } finally {
      if (!renamed) await this.fs.rm(temporary, {force:true}).catch(() => {});
    }
  }

  async appendLine(file, line) {
    const target = this.assertTarget(file);
    if (typeof line !== "string" || !line || /[\r\n]/u.test(line)) {
      throw storageError("Journal entry must be one non-empty line.");
    }
    await this.fs.mkdir(path.dirname(target), {recursive: true});
    const handle = await this.fs.open(target, "a");
    try {
      await handle.writeFile(`${line}\n`, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await syncDirectory(path.dirname(target), this.fs);
    return target;
  }

  async readLines(file, {repairIncompleteTail = true} = {}) {
    const target = this.assertTarget(file);
    try {
      const stored = await this.fs.readFile(target);
      const content = Buffer.isBuffer(stored) ? stored : Buffer.from(stored);
      if (content.length === 0) return [];
      const lastNewline = content.lastIndexOf(0x0a);
      const completeLength = lastNewline + 1;
      if (completeLength !== content.length && repairIncompleteTail) {
        const handle = await this.fs.open(target, "r+");
        try {
          await handle.truncate(completeLength);
          await handle.sync();
        } finally {
          await handle.close();
        }
        await syncDirectory(path.dirname(target), this.fs);
      }
      if (completeLength === 0) return [];
      const lines = content.subarray(0, completeLength).toString("utf8").split("\n");
      lines.pop();
      return lines.map(line => line.endsWith("\r") ? line.slice(0, -1) : line);
    } catch (error) {
      if (error?.code === "ENOENT") return [];
      throw error;
    }
  }
}

module.exports = {
  DEFAULT_MAX_SEGMENT_LENGTH,
  SAFE_ID,
  ProjectWorkflowPaths,
  ProjectWorkflowStorageAdapter,
  compactPhysicalKey,
  isInside,
  nextOwnerEpoch
};
