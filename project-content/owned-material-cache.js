"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const {constants} = require("node:fs");
const {createHash, randomUUID} = require("node:crypto");
const {invariant} = require("../multi-project/errors");
const {physicalPath} = require("../multi-project/model-source-permissions");
const {safeId, clone, fingerprint} = require("./contracts");

const MAX_BYTES = 512 * 1024 * 1024, CHUNK_BYTES = 64 * 1024;
const same = (a, b) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const digest = value => typeof value === "string" && /^sha256:[a-f0-9]{64}$/u.test(value);
const inside = (root, target) => {const relative = path.relative(root, target); return relative && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);};

async function exactFile(file) {
  invariant(path.isAbsolute(file || "") && !file.includes("\0"), "CONTENT_IMPORT_PATH_INVALID", "An imported file needs its captured absolute native address.");
  const target = path.resolve(file);
  invariant(physicalPath(await fs.realpath(target)) === physicalPath(target), "CONTENT_IMPORT_PATH_CHANGED", "An import cannot follow a redirected file address.");
  for (let current = target;; current = path.dirname(current)) {
    const stat = await fs.lstat(current);
    invariant(!stat.isSymbolicLink(), "CONTENT_IMPORT_PATH_CHANGED", "An imported file cannot traverse a link or junction.");
    if (path.dirname(current) === current) break;
  }
  invariant((await fs.lstat(target)).isFile(), "CONTENT_IMPORT_FILE_INVALID", "An imported material must be a regular file.");
  return target;
}

async function safeDirectory(directory) {
  for (let current = path.resolve(directory);; current = path.dirname(current)) {
    const stat = await fs.lstat(current).catch(error => {if (error.code === "ENOENT") return null; throw error;});
    invariant(!stat || stat.isDirectory() && !stat.isSymbolicLink(), "CONTENT_IMPORT_PATH_CHANGED", "Owned cache parents cannot be linked or replaced.");
    if (stat) invariant(physicalPath(await fs.realpath(current)) === physicalPath(current), "CONTENT_IMPORT_PATH_CHANGED", "Owned cache parent was redirected.");
    if (path.dirname(current) === current) break;
  }
}

function guard(validate, signal, claims) {
  invariant(typeof validate === "function", "CONTENT_IMPORT_GUARD_REQUIRED", "Import IO needs a native resource guard.");
  return () => {
    invariant(!signal?.aborted, "OPERATION_STOPPED", "Material IO was stopped.");
    const result = validate(claims, {requiresModel: false});
    if (result && typeof result.then === "function") {Promise.resolve(result).catch(() => {}); invariant(false, "CONTENT_IMPORT_GUARD_ASYNC", "Material IO requires synchronous native admission validation.");}
    invariant(!signal?.aborted, "OPERATION_STOPPED", "Material IO was stopped at its native guard.");
  };
}

function readClaim(file) {return {resourceRoot: physicalPath(file), domain: "source", namespace: "project-content-import-source", mode: "read", confidence: "exact"};}
function cacheClaim(root, mode = "write") {return {resourceRoot: physicalPath(root), domain: "documents", namespace: "project-content-materials", mode, confidence: "exact"};}

async function hashOpened(handle, stat, check, {write = null, maxBytes = MAX_BYTES} = {}) {
  invariant(Number.isSafeInteger(stat.size) && stat.size >= 0 && stat.size <= maxBytes, "CONTENT_IMPORT_SIZE_LIMIT", "Material exceeds the bounded import size.");
  const hash = createHash("sha256"), buffer = Buffer.alloc(CHUNK_BYTES); let offset = 0;
  for (;;) {
    check(); const {bytesRead} = await handle.read(buffer, 0, buffer.length, offset); check();
    if (!bytesRead) break;
    invariant(offset + bytesRead <= stat.size && offset + bytesRead <= maxBytes, "CONTENT_IMPORT_CHANGED", "Material grew during import.");
    hash.update(buffer.subarray(0, bytesRead));
    if (write) {
      let written = 0;
      while (written < bytesRead) {check(); const out = await write.write(buffer, written, bytesRead - written, offset + written); invariant(out.bytesWritten > 0, "CONTENT_IMPORT_WRITE_FAILED", "Material copy made no progress."); written += out.bytesWritten;}
    }
    offset += bytesRead;
  }
  check(); invariant(offset === stat.size && same(stat, await handle.stat()), "CONTENT_IMPORT_CHANGED", "Material changed while being read.");
  return {byteLength: offset, hash: "sha256:" + hash.digest("hex")};
}

// Native backend building block, not a renderer path API or a scheduler. The
// caller captures the exact input/owner and supplies admitted guards. Original
// files are only read. Owned bytes are addressed independently of their usage.
class ContentOwnedMaterialCache {
  constructor({store}) {invariant(store && typeof store.operationArtifactPath === "function", "CONTENT_STORE_REQUIRED", "Material cache needs its native Content store."); this.store = store;}

  async directory(projectId, operationId) {
    const operation = await this.store.read(projectId, "operations", safeId(operationId));
    invariant(operation && operation.projectId === projectId, "CONTENT_OPERATION_MISSING", "A material copy needs its exact native operation.");
    const receipt = await this.store.operationArtifactPath(projectId, operationId, "material-cache", {section: "cache"});
    return {operation, root: path.join(path.dirname(receipt), "materials")};
  }

  async capture({projectId, operationId, sourcePath, validate, signal = null, maxBytes = MAX_BYTES}) {
    const {operation, root} = await this.directory(projectId, operationId);
    invariant(Number.isSafeInteger(maxBytes) && maxBytes >= 0 && maxBytes <= MAX_BYTES, "CONTENT_IMPORT_SIZE_LIMIT", "Invalid bounded import size.");
    const check = guard(validate, signal, [readClaim(sourcePath)]); check();
    const file = await exactFile(sourcePath), handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      check(); const stat = await handle.stat(), result = await hashOpened(handle, stat, check, {maxBytes});
      invariant(await exactFile(file) === file && same(stat, await fs.lstat(file)), "CONTENT_IMPORT_CHANGED", "Source address changed during capture."); check();
      return clone({schemaVersion: "ContentMaterialCapture.v1", projectId, taskId: operation.taskId, operationId, inputHash: operation.inputHash, sourcePath: physicalPath(file), cacheRoot: physicalPath(root), ...result});
    } finally {await handle.close();}
  }

  async assertCapture(captured) {
    invariant(captured?.schemaVersion === "ContentMaterialCapture.v1" && digest(captured.hash) && Number.isSafeInteger(captured.byteLength) && captured.byteLength >= 0 && captured.byteLength <= MAX_BYTES,
      "CONTENT_IMPORT_CAPTURE_INVALID", "Material capture is incomplete.");
    invariant(digest(captured.inputHash) && path.isAbsolute(captured.sourcePath || "") && !captured.sourcePath.includes("\0"), "CONTENT_IMPORT_CAPTURE_INVALID", "Material capture needs its immutable native source and input identity.");
    const {operation, root} = await this.directory(captured.projectId, captured.operationId);
    invariant(captured.taskId === operation.taskId && captured.inputHash === operation.inputHash && captured.cacheRoot === physicalPath(root), "CONTENT_IMPORT_OWNER_CHANGED", "Material capture belongs to another operation or artifact root.");
    return root;
  }

  async readBack(captured, {validate, signal = null} = {}) {
    const root = await this.assertCapture(captured), file = path.join(root, `asset-${captured.hash.slice(7)}`);
    const check = guard(validate, signal, [cacheClaim(root, "read")]); check();
    invariant(inside(root, file), "CONTENT_IMPORT_PATH_INVALID", "Material artifact escaped its native cache.");
    const target = await exactFile(file), handle = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    try {
      const stat = await handle.stat(), actual = await hashOpened(handle, stat, check);
      invariant(await exactFile(target) === target && same(stat, await fs.lstat(target)), "CONTENT_IMPORT_CHANGED", "Owned material was redirected or replaced.");
      invariant(actual.hash === captured.hash && actual.byteLength === captured.byteLength, "CONTENT_IMPORT_CACHE_CORRUPT", "Owned material bytes do not match their captured hash and size."); check();
      return {schemaVersion: "ContentOwnedMaterial.v1", projectId: captured.projectId, taskId: captured.taskId, operationId: captured.operationId, inputHash: captured.inputHash,
        fileId: path.basename(file), hash: actual.hash, byteLength: actual.byteLength, captureHash: fingerprint(captured), formatValidated: false, semanticReviewed: false};
    } finally {await handle.close();}
  }

  async ensure(captured, {validate, signal = null} = {}) {
    const root = await this.assertCapture(captured), target = path.join(root, `asset-${captured.hash.slice(7)}`);
    // Recovery accepts only the actual verified owned bytes. A disappeared
    // original is okay after a successful copy; EEXIST alone is never proof.
    const cacheCheck = guard(validate, signal, [cacheClaim(root)]); cacheCheck();
    await safeDirectory(root); cacheCheck();
    const exists = await fs.lstat(target).catch(error => {if (error.code === "ENOENT") return null; throw error;});
    if (exists) return this.readBack(captured, {validate, signal});
    const check = guard(validate, signal, [readClaim(captured.sourcePath), cacheClaim(root)]); check();
    const source = await exactFile(captured.sourcePath);
    await safeDirectory(root); check(); await fs.mkdir(root, {recursive: true}); cacheCheck();
    invariant(physicalPath(await fs.realpath(root)) === physicalPath(root), "CONTENT_IMPORT_PATH_CHANGED", "Owned cache root was redirected.");
    const temporary = path.join(root, `.pending-${randomUUID()}`); let input, output, created = false;
    try {
      check(); input = await fs.open(source, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
      const before = await input.stat(); invariant(before.size === captured.byteLength, "CONTENT_IMPORT_CHANGED", "Source size changed since capture.");
      output = await fs.open(temporary, "wx", 0o600); created = true;
      const actual = await hashOpened(input, before, check, {write: output});
      invariant(actual.hash === captured.hash && actual.byteLength === captured.byteLength && await exactFile(source) === source && same(before, await fs.lstat(source)), "CONTENT_IMPORT_CHANGED", "Source no longer matches the immutable captured material.");
      await output.sync(); await output.close(); output = null; check();
      // Atomic no-overwrite publication. Concurrent/replayed copies validate
      // the winning file rather than overwriting an immutable shared artifact.
      try {await fs.link(temporary, target);} catch (error) {if (error.code !== "EEXIST") throw error;}
      cacheCheck(); return await this.readBack(captured, {validate, signal});
    } finally {
      if (output) await output.close(); if (input) await input.close();
      if (created) {invariant(path.dirname(temporary) === root && path.basename(temporary).startsWith(".pending-"), "CONTENT_IMPORT_PATH_INVALID", "Invalid temporary cleanup address."); await safeDirectory(root); await fs.unlink(temporary).catch(error => {if (error.code !== "ENOENT") throw error;});}
    }
  }
}

module.exports = {ContentOwnedMaterialCache, MAX_BYTES, readClaim, cacheClaim, safeDirectory};
