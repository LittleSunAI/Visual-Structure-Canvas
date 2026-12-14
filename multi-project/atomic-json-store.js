"use strict";

const defaultFs = require("fs/promises");
const defaultPath = require("path");
const crypto = require("crypto");
const {readNativeBytes}=require('./bounded-file-read');

class AtomicJsonStore {
  constructor({filePath, fs = defaultFs, path = defaultPath} = {}) {
    if (!filePath) throw new Error("AtomicJsonStore requires filePath.");
    this.filePath = path.resolve(filePath);
    this.fs = fs;
    this.path = path;
  }

  async read(fallback = null) {
    try {
      return JSON.parse(await this.fs.readFile(this.filePath, "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") return fallback;
      throw error;
    }
  }

  // Optional bounded passive read. Native owners still validate their namespace,
  // record schema and identity; this primitive does not grant file access.
  async readBounded(fallback = null, {maxBytes = 4 * 1024 * 1024, signal,withSource=false} = {}) {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 64 * 1024 * 1024) throw new TypeError('Invalid JSON read byte budget.');
    signal?.throwIfAborted();
    let handle;
    try { handle = await this.fs.open(this.filePath, 'r'); }
    catch (error) { if (error?.code === 'ENOENT') return fallback; throw error; }
    try {
      const before = await handle.stat();
      if (!before.isFile()) throw Object.assign(new Error('JSON source is not a file.'), {code:'READ_SOURCE_INVALID'});
      const chunks = []; let bytes = 0;
      while (true) {
        signal?.throwIfAborted();
        const buffer = Buffer.alloc(Math.min(65536, maxBytes - bytes + 1)), result = await readNativeBytes(handle,buffer,0,buffer.length,bytes);
        if (!result.bytesRead) break;
        bytes += result.bytesRead;
        if (bytes > maxBytes) throw Object.assign(new Error('JSON source exceeds the read byte budget.'), {code:'READ_LIMIT'});
        chunks.push(buffer.subarray(0,result.bytesRead));
      }
      const after = await handle.stat(), named = await this.fs.stat(this.filePath);
      const same = (a,b) => ['dev','ino','size','mtimeMs','ctimeMs'].every(key => a[key] === b[key]);
      if (!same(before,after) || !same(after,named)) throw Object.assign(new Error('JSON source changed during read.'), {code:'READ_SOURCE_CHANGED'});
      const source=Buffer.concat(chunks),value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(source));
      return withSource?{value,sha256:'sha256:'+crypto.createHash('sha256').update(source).digest('hex'),bytes:source.length}:value;
    } finally { await handle.close(); }
  }

  async write(value, {assertCurrent} = {}) {
    if(assertCurrent!==undefined&&typeof assertCurrent!=='function')throw new TypeError('Native publication guard must be a trusted synchronous callback.');
    const directory = this.path.dirname(this.filePath);
    await this.fs.mkdir(directory, {recursive: true});
    const temporary = this.path.join(directory, `.${this.path.basename(this.filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
    let handle = null;
    try {
      handle = await this.fs.open(temporary, "wx", 0o600);
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
      let renamed = false;
      for (let attempt = 0; attempt < 14; attempt += 1) {
        try {
          assertCurrent?.();
          await this.fs.rename(temporary, this.filePath);
          renamed = true;
          break;
        } catch (error) {
          if (!["EPERM", "EBUSY", "EACCES"].includes(error?.code) || attempt === 13) throw error;
          await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)));
        }
      }
      if (!renamed) throw new Error(`Atomic rename did not complete: ${this.filePath}`);
      try {
        const directoryHandle = await this.fs.open(directory, "r");
        await directoryHandle.sync().catch(() => {});
        await directoryHandle.close();
      } catch (_) {}
      return value;
    } finally {
      if (handle) await handle.close().catch(() => {});
      await this.fs.unlink(temporary).catch(error => {
        if (error?.code !== "ENOENT") throw error;
      });
    }
  }
}

module.exports = {AtomicJsonStore};
