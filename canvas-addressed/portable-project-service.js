"use strict";

const crypto = require("crypto");
const fs = require("fs/promises");
const fsSync = require("fs");
const path = require("path");
const {CanvasRepository} = require("./canvas-repository");
const {validateSpaceIndex} = require("../implementation-map/spaces");
const {
  MAX_BODY_BYTES,
  MAX_INDEX_BYTES,
  cloneJson,
  encodeEntityId,
  validateCapsuleBody,
  validateDocumentIndex,
  validateGroupBody,
  validateIndex,
  validateJsonValue,
  validateRelativePath
} = require("./validation");

const PACKAGE_FORMAT = "vsc.canvas.portable-project";
const LEASE_TTL_MS = 10 * 60 * 1000;

function now() { return new Date().toISOString(); }
function jsonBytes(value) { return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8"); }
function sha256(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function safeName(value) { return (String(value || "Canvas project").replace(/[<>:"/\\|?*\x00-\x1f]/gu, "_").trim().replace(/[. ]+$/gu, "") || "Canvas project").slice(0, 100); }
function timestamp() { return new Date().toISOString().replace("T", " ").replace(/:/gu, "-").slice(0, 19); }

async function fileHash(file) {
  return new Promise((resolve, reject) => {
    const digest = crypto.createHash("sha256"), stream = fsSync.createReadStream(file);
    stream.on("data", chunk => digest.update(chunk)); stream.on("error", reject); stream.on("end", () => resolve(digest.digest("hex")));
  });
}

async function writeExclusive(file, value) {
  const bytes = Buffer.isBuffer(value) ? value : jsonBytes(value);
  await fs.mkdir(path.dirname(file), {recursive: true});
  const handle = await fs.open(file, "wx");
  try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
  if (await fileHash(file) !== sha256(bytes)) throw Object.assign(new Error("Portable file readback failed."), {code: "portable_hash_mismatch"});
  return {bytes: bytes.length, sha256: sha256(bytes)};
}

async function copyVerified(source, destination, expectedHash = null) {
  const stat = await fs.lstat(source);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Object.assign(new Error("Portable source is not a regular file."), {code: "portable_source_invalid"});
  const beforeHash = await fileHash(source);
  if (expectedHash && beforeHash !== expectedHash) throw Object.assign(new Error("Portable source changed after inspect."), {code: "portable_source_changed"});
  await fs.mkdir(path.dirname(destination), {recursive: true});
  await fs.copyFile(source, destination, fsSync.constants.COPYFILE_EXCL);
  const afterStat = await fs.stat(destination), afterHash = await fileHash(destination), sourceHashAfter = await fileHash(source);
  if (afterStat.size !== stat.size || afterHash !== beforeHash || sourceHashAfter !== beforeHash) throw Object.assign(new Error("Portable copy verification failed."), {code: "portable_copy_failed"});
  return {bytes: stat.size, sha256: beforeHash};
}

async function atomicJson(file, value) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(5).toString("hex")}.tmp`;
  await writeExclusive(temporary, value); await fs.rename(temporary, file);
}

async function exists(file) { return fs.stat(file).then(stat => stat.isFile()).catch(error => error?.code === "ENOENT" ? false : Promise.reject(error)); }

async function readJsonLimited(file, maxBytes) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink()) throw Object.assign(new Error("Portable JSON payload is not a regular file."), {code: "portable_payload_invalid"});
  if (stat.size > maxBytes) throw Object.assign(new Error("Portable JSON payload exceeds its resource limit."), {code: "resource_limit_exceeded"});
  const value = JSON.parse(await fs.readFile(file, "utf8")); validateJsonValue(value); return value;
}

function inside(root, candidate) {
  const base = path.resolve(root), value = path.resolve(candidate);
  return value === base || value.startsWith(`${base}${path.sep}`);
}

function locatorPath(entry, {projectRoot, storeRoot}) {
  const locator = entry.locator;
  if (locator.kind === "external") return path.resolve(locator.absolutePath);
  if (locator.kind === "project") {
    const result = path.resolve(projectRoot, ...locator.relativePath.split("/"));
    return inside(projectRoot, result) ? result : null;
  }
  const result = path.resolve(storeRoot, ...locator.relativePath.split("/"));
  return inside(storeRoot, result) ? result : null;
}

function allGroupPaths(index, groupId, memo = new Map()) {
  if (memo.has(groupId)) return memo.get(groupId);
  const group = index.groups[groupId]; if (!group) return [];
  const paths = group.parentGroupIds.length
    ? group.parentGroupIds.flatMap(parent => allGroupPaths(index, parent, memo).map(items => [...items, groupId]))
    : [[groupId]];
  memo.set(groupId, paths); return paths;
}

function logicalGroupPaths(index, capsuleId) {
  const groups = index.capsules[capsuleId]?.groupIds || [];
  return groups.length ? groups.flatMap(groupId => allGroupPaths(index, groupId)).sort((left, right) => left.join("/").localeCompare(right.join("/"))) : [];
}

function sanitizeDocumentEntry(entry, blobPath, digest) {
  const next = cloneJson(entry);
  next.status = "available";
  next.locator = {kind: "blob", relativePath: blobPath, sha256: digest};
  next.sha256 = digest;
  if (next.metadata?.originalSource) {
    delete next.metadata.originalSource;
    if (!Object.keys(next.metadata).length) delete next.metadata;
  }
  return next;
}

function importedCapsuleDocumentPath(entry,index) {
  const documentId = String(entry?.metadata?.documentId || "");
  if (!documentId || entry.attachmentId !== `capsule-doc-${documentId}`) return null;
  const fileName = documentId === "technical" ? "TECHNICAL.md" : `${encodeEntityId(documentId)}.md`;
  const trash=index?.trashRefs?.find(ref=>ref.entityKind==="capsule"&&ref.entryId===entry.capsuleId);
  if(trash)return `documents/trash/${encodeEntityId(trash.entryId)}/${documentId === "technical" ? fileName : `documents/${fileName}`}`;
  if (documentId === "technical" && index?.schemaVersion === 2 && index.spaces.implementation.capsuleIds.includes(entry.capsuleId)) {
    if (!/^[a-f0-9]{64}$/u.test(entry.sha256 || "")) throw Object.assign(new Error("Technical document digest is invalid."), {code: "portable_locator_invalid"});
    return `documents/implementation/${encodeEntityId(entry.capsuleId)}/${entry.sha256}.md`;
  }
  return `documents/capsules/${encodeEntityId(entry.capsuleId)}/${documentId === "technical" ? fileName : `documents/${fileName}`}`;
}

async function walkFiles(root) {
  const values = [];
  async function visit(directory) {
    for (const entry of await fs.readdir(directory, {withFileTypes: true})) {
      const absolute = path.join(directory, entry.name);
      const info = await fs.lstat(absolute);
      if (info.isSymbolicLink()) throw Object.assign(new Error("Portable payload contains a symbolic link."), {code: "portable_symlink_rejected"});
      if (info.isDirectory()) await visit(absolute);
      else if (info.isFile()) values.push(path.relative(root, absolute).replace(/\\/gu, "/"));
      else throw Object.assign(new Error("Portable payload contains an unsupported entry."), {code: "portable_payload_invalid"});
    }
  }
  await visit(root); return values.sort();
}

async function verifyManifest(root, manifest) {
  if (manifest?.format !== PACKAGE_FORMAT || manifest.schemaVersion !== 1 || !Array.isArray(manifest.files)) throw Object.assign(new Error("Portable manifest is unsupported."), {code: "portable_manifest_invalid"});
  validateJsonValue(manifest);
  if (manifest.files.length > 1_000_000) throw Object.assign(new Error("Portable inventory exceeds its resource limit."), {code: "resource_limit_exceeded"});
  const seen = new Set();
  for (const record of manifest.files) {
    validateRelativePath(record.path, "portable payload path");
    if (seen.has(record.path)) throw Object.assign(new Error("Portable manifest path is duplicated."), {code: "portable_duplicate_path"});
    seen.add(record.path);
    const absolute = path.resolve(root, ...record.path.split("/"));
    if (!inside(root, absolute)) throw Object.assign(new Error("Portable path escapes package."), {code: "portable_path_escape"});
    const info = await fs.lstat(absolute);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== record.bytes || await fileHash(absolute) !== record.sha256) throw Object.assign(new Error("Portable payload does not match manifest."), {code: "portable_payload_mismatch"});
  }
  const actual = (await walkFiles(root)).filter(value => value !== "project-manifest.json");
  if (actual.length !== seen.size || actual.some(value => !seen.has(value))) throw Object.assign(new Error("Portable package contains unlisted payload."), {code: "portable_inventory_mismatch"});
  return true;
}

async function readPackageManifest(root) {
  const manifest = await readJsonLimited(path.join(root, "project-manifest.json"), MAX_INDEX_BYTES);
  await verifyManifest(root, manifest); return manifest;
}

function validatePackageInventory(manifest, index, documents) {
  if (manifest.source.projectId !== index.project.projectId || manifest.source.revision !== index.project.revision) throw Object.assign(new Error("Portable source passport does not match its index."), {code: "portable_passport_mismatch"});
  const expected = new Map([["canvas/index.json", "canvas_index"], ["documents/index.json", "documents_index"], ["README.txt", "readme"]]);
  for (const summary of Object.values(index.capsules)) expected.set(summary.path, "capsule_body");
  for (const summary of Object.values(index.groups)) expected.set(summary.path, "group_body");
  for (const ref of index.trashRefs) expected.set(ref.path, "trash_entry");
  const bindingKeys = Object.keys(documents.entries).sort(), blobs = new Set();
  for (const entry of Object.values(documents.entries)) {
    if (entry.status !== "available" || entry.locator.kind !== "blob" || entry.locator.sha256 !== entry.sha256) throw Object.assign(new Error("Portable documents index contains a runtime or inconsistent locator."), {code: "portable_locator_invalid"});
    blobs.add(entry.locator.relativePath); expected.set(entry.locator.relativePath, "attachment_blob");
  }
  const records = new Map(manifest.files.map(record => [record.path, record.role]));
  if (records.size !== expected.size || [...expected].some(([relative, role]) => records.get(relative) !== role)) throw Object.assign(new Error("Portable manifest roles do not match reachable payload."), {code: "portable_reachability_mismatch"});
  const counts = {capsules: Object.keys(index.capsules).length, groups: Object.keys(index.groups).length, trash: index.trashRefs.length, documentBindings: bindingKeys.length, uniqueBlobs: blobs.size};
  if (Object.keys(counts).some(key => manifest.counts?.[key] !== counts[key])) throw Object.assign(new Error("Portable manifest counts do not match payload."), {code: "portable_count_mismatch"});
  if (Object.keys(manifest.logicalGroupPaths || {}).sort().join("\0") !== bindingKeys.join("\0")) throw Object.assign(new Error("Portable logical path inventory does not match document bindings."), {code: "portable_logical_paths_mismatch"});
}

class PortableProjectService {
  constructor({storage, pathsProvider, leaseTtlMs = LEASE_TTL_MS} = {}) {
    if (!storage || typeof pathsProvider !== "function") throw new TypeError("PortableProjectService requires storage and pathsProvider.");
    this.storage = storage; this.pathsProvider = pathsProvider; this.leaseTtlMs = leaseTtlMs; this.plans = new Map();
  }

  async inspect(projectRoot) {
    const paths = this.pathsProvider(projectRoot), repository = this.storage.repositoryFor(projectRoot), transactionId = `export-inspect-${crypto.randomUUID()}`, lock = await repository.acquireLock(transactionId);
    try {
      const validated = await repository.validateStore(), index = validated.index, documents = validated.documents, indexRaw = await fs.readFile(repository.indexPath), indexSha256 = sha256(indexRaw), canonical = [];
      for (const [role, relative] of [
        ...Object.values(index.capsules).map(summary => ["capsule_body", summary.path]),
        ...Object.values(index.groups).map(summary => ["group_body", summary.path]),
        ...index.trashRefs.map(ref => ["trash_entry", ref.path])
      ]) {
        const absolute = repository.absolute(relative), stat = await fs.lstat(absolute);
        if (!stat.isFile() || stat.isSymbolicLink()) throw Object.assign(new Error("Canonical export object is unavailable."), {code: "export_object_unavailable"});
        canonical.push({role, path: relative, bytes: stat.size, sha256: await fileHash(absolute)});
      }
      const bindings = [], blobs = new Map();
      for (const [bindingKey, entry] of Object.entries(documents.entries)) {
        const source = locatorPath(entry, {projectRoot, storeRoot: paths.store});
        if (!source) throw Object.assign(new Error("Attachment locator is unsafe."), {code: "attachment_invalid"});
        const stat = await fs.lstat(source).catch(error => error?.code === "ENOENT" ? null : Promise.reject(error));
        if (!stat?.isFile() || stat.isSymbolicLink()) throw Object.assign(new Error("Required attachment is unavailable."), {code: "attachment_unavailable"});
        const digest = await fileHash(source);
        if (entry.sha256 && entry.sha256 !== digest) throw Object.assign(new Error("Attachment hash is stale."), {code: "attachment_changed"});
        bindings.push({bindingKey, source, bytes: stat.size, sha256: digest, entry: cloneJson(entry), logicalGroupPaths: logicalGroupPaths(index, entry.capsuleId)});
        if (!blobs.has(digest)) blobs.set(digest, {source, bytes: stat.size, sha256: digest});
      }
      const token = crypto.randomUUID(), createdAt = now(), expiresAt = new Date(Date.now() + this.leaseTtlMs).toISOString(), leaseRelative = `canvas/leases/export-${token}.json`, lease = {format: "vsc.canvas.export-lease", schemaVersion: 1, token, projectId: index.project.projectId, revision: index.project.revision, indexSha256, createdAt, expiresAt, canonical, attachmentHashes: [...blobs.keys()].sort()};
      await repository.writeDurableExclusive(repository.absolute(leaseRelative), lease);
      const plan = {token, projectRoot: path.resolve(projectRoot), paths, repository, index: cloneJson(index), documents: cloneJson(documents), indexSha256, canonical, bindings, blobs: [...blobs.values()], leaseRelative, createdAt, expiresAt};
      this.plans.set(token, plan);
      return {token, format: PACKAGE_FORMAT, revision: index.project.revision, capsules: Object.keys(index.capsules).length, groups: Object.keys(index.groups).length, trash: index.trashRefs.length, documents: bindings.length, uniqueBlobs: blobs.size, totalBytes: canonical.reduce((sum, item) => sum + item.bytes, 0) + [...blobs.values()].reduce((sum, item) => sum + item.bytes, 0), expiresAt};
    } finally { await repository.releaseLock(lock); }
  }

  async export(projectRoot, token, parentDirectory) {
    const plan = this.plans.get(String(token || "")); this.plans.delete(String(token || ""));
    if (!plan || plan.projectRoot !== path.resolve(projectRoot) || Date.parse(plan.expiresAt) <= Date.now()) {
      if (plan?.leaseRelative) await fs.rm(plan.repository.absolute(plan.leaseRelative), {force: true}).catch(() => {});
      throw Object.assign(new Error("Portable export plan expired."), {code: "export_plan_expired"});
    }
    const parent = path.resolve(parentDirectory);
    if (inside(projectRoot, parent) || inside(plan.paths.store, parent)) throw Object.assign(new Error("Portable destination is inside the source project."), {code: "export_destination_invalid"});
    let destination = path.join(parent, `${safeName(path.basename(projectRoot))} — portable — ${timestamp()}`), suffix = 2;
    while (await fs.stat(destination).then(() => true).catch(() => false)) destination = path.join(parent, `${safeName(path.basename(projectRoot))} — portable — ${timestamp()} (${suffix++})`);
    const staging = path.join(parent, `.${path.basename(destination)}.${crypto.randomUUID()}.tmp`);
    await fs.mkdir(staging, {recursive: false});
    try {
      const files = [];
      for (const record of plan.canonical) {
        const result = await copyVerified(plan.repository.absolute(record.path), path.join(staging, ...record.path.split("/")), record.sha256);
        files.push({path: record.path, role: record.role, ...result});
      }
      const blobPathByHash = new Map();
      for (const blob of plan.blobs) {
        const relative = `blobs/sha256/${blob.sha256.slice(0, 2)}/${blob.sha256}`;
        const result = await copyVerified(blob.source, path.join(staging, ...relative.split("/")), blob.sha256);
        files.push({path: relative, role: "attachment_blob", ...result}); blobPathByHash.set(blob.sha256, relative);
      }
      const packageDocuments = cloneJson(plan.documents);
      for (const binding of plan.bindings) packageDocuments.entries[binding.bindingKey] = sanitizeDocumentEntry(binding.entry, blobPathByHash.get(binding.sha256), binding.sha256);
      packageDocuments.createdAt = now();
      const documentsPath = "documents/index.json", documentsResult = await writeExclusive(path.join(staging, ...documentsPath.split("/")), packageDocuments);
      files.push({path: documentsPath, role: "documents_index", ...documentsResult});
      const portableIndex = cloneJson(plan.index);
      portableIndex.documents = {indexPath: documentsPath, indexSha256: documentsResult.sha256, revision: portableIndex.project.revision};
      validateSpaceIndex(portableIndex); validateDocumentIndex(packageDocuments, portableIndex);
      const indexPath = "canvas/index.json", indexResult = await writeExclusive(path.join(staging, ...indexPath.split("/")), portableIndex);
      files.push({path: indexPath, role: "canvas_index", ...indexResult});
      const readme = "Visual Structure Canvas portable project.\nImport the whole folder; project-manifest.json is the package passport.\n";
      const readmeResult = await writeExclusive(path.join(staging, "README.txt"), Buffer.from(readme, "utf8")); files.push({path: "README.txt", role: "readme", ...readmeResult});
      files.sort((left, right) => left.path.localeCompare(right.path));
      const manifest = {format: PACKAGE_FORMAT, schemaVersion: 1, packageId: crypto.randomUUID(), createdAt: now(), source: {projectId: plan.index.project.projectId, revision: plan.index.project.revision, indexSha256: plan.indexSha256}, schemas: {canvasIndex: plan.index.schemaVersion, capsule: 1, group: 1, trashEntry: 1, documentsIndex: 1}, counts: {capsules: Object.keys(plan.index.capsules).length, groups: Object.keys(plan.index.groups).length, trash: plan.index.trashRefs.length, documentBindings: plan.bindings.length, uniqueBlobs: plan.blobs.length}, logicalGroupPaths: Object.fromEntries(plan.bindings.map(binding => [binding.bindingKey, binding.logicalGroupPaths])), files};
      await writeExclusive(path.join(staging, "project-manifest.json"), manifest);
      await verifyManifest(staging, manifest);
      await fs.rename(staging, destination);
      await fs.rm(plan.repository.absolute(plan.leaseRelative), {force: true});
      return {projectRoot: destination, format: PACKAGE_FORMAT, revision: plan.index.project.revision, documents: plan.bindings.length, uniqueBlobs: plan.blobs.length, files: files.length};
    } catch (error) {
      await fs.rm(staging, {recursive: true, force: true}).catch(() => {});
      await fs.rm(plan.repository.absolute(plan.leaseRelative), {force: true}).catch(() => {});
      throw error;
    }
  }

  async importPackage(packageRoot, destinationStoreRoot, {projectId, projectUuid = crypto.randomUUID()} = {}) {
    const sourceRoot = path.resolve(packageRoot), destination = path.resolve(destinationStoreRoot);
    if (!projectId) throw new TypeError("Portable import requires a new local projectId.");
    if (await fs.stat(destination).then(() => true).catch(() => false)) throw Object.assign(new Error("Portable import destination already exists."), {code: "import_destination_exists"});
    const rootStat = await fs.lstat(sourceRoot); if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw Object.assign(new Error("Portable package root is invalid."), {code: "portable_root_invalid"});
    const manifest = await readPackageManifest(sourceRoot);
    const sourceIndex = await readJsonLimited(path.join(sourceRoot, "canvas", "index.json"), MAX_INDEX_BYTES), sourceDocuments = await readJsonLimited(path.join(sourceRoot, "documents", "index.json"), MAX_INDEX_BYTES);
    validateSpaceIndex(sourceIndex); validateDocumentIndex(sourceDocuments, sourceIndex);
    if (manifest.schemas?.canvasIndex !== sourceIndex.schemaVersion) throw Object.assign(new Error("Portable Canvas schema does not match the manifest."), {code: "portable_manifest_invalid"});
    validatePackageInventory(manifest, sourceIndex, sourceDocuments);
    for (const [id, summary] of Object.entries(sourceIndex.capsules)) validateCapsuleBody(await readJsonLimited(path.join(sourceRoot, ...summary.path.split("/")), MAX_BODY_BYTES), {id, objectVersion: summary.objectVersion, title: summary.title, type: summary.type, category: summary.category});
    for (const [id, summary] of Object.entries(sourceIndex.groups)) validateGroupBody(await readJsonLimited(path.join(sourceRoot, ...summary.path.split("/")), MAX_BODY_BYTES), {id, objectVersion: summary.objectVersion, title: summary.title});
    await fs.mkdir(path.dirname(destination), {recursive: true});
    const staging = `${destination}.portable-import-${crypto.randomUUID()}.tmp`, createdAt = now();
    await fs.mkdir(staging, {recursive: false});
    try {
      const targetIndex = cloneJson(sourceIndex), targetDocuments = cloneJson(sourceDocuments);
      targetIndex.project = {...targetIndex.project, projectId: String(projectId), projectUuid: String(projectUuid), revision: 0, createdAt, updatedAt: createdAt};
      if (targetIndex.schemaVersion === 2) targetIndex.spaces.ideas.revision = 0;
      targetIndex.projectData = {...targetIndex.projectData, portableProvenance: {packageId: manifest.packageId, sourceProjectId: manifest.source.projectId, sourceRevision: manifest.source.revision, sourceIndexSha256: manifest.source.indexSha256}};
      targetDocuments.projectId = String(projectId); targetDocuments.revision = 0; targetDocuments.createdAt = createdAt;
      for (const relative of [...Object.values(sourceIndex.capsules).map(summary => summary.path), ...Object.values(sourceIndex.groups).map(summary => summary.path), ...sourceIndex.trashRefs.map(ref => ref.path)]) await copyVerified(path.join(sourceRoot, ...relative.split("/")), path.join(staging, ...relative.split("/")));
      const copiedBlobs = new Set();
      for (const entry of Object.values(targetDocuments.entries)) {
        const relative = entry.locator.relativePath;
        if (!copiedBlobs.has(relative)) { await copyVerified(path.join(sourceRoot, ...relative.split("/")), path.join(staging, ...relative.split("/")), entry.locator.sha256); copiedBlobs.add(relative); }
        const managedDocument = importedCapsuleDocumentPath(entry,targetIndex);
        if (managedDocument) {
          await copyVerified(path.join(sourceRoot, ...relative.split("/")), path.join(staging, ...managedDocument.split("/")), entry.locator.sha256);
          entry.locator = {kind: "managed", relativePath: managedDocument};
        }
      }
      const documentsPath = "documents/indexes/0.json", documentsResult = await writeExclusive(path.join(staging, ...documentsPath.split("/")), targetDocuments);
      targetIndex.documents = {indexPath: documentsPath, indexSha256: documentsResult.sha256, revision: 0};
      validateSpaceIndex(targetIndex); validateDocumentIndex(targetDocuments, targetIndex);
      await writeExclusive(path.join(staging, "canvas", "index.json"), targetIndex);
      const repository = new CanvasRepository({storeRoot: staging}); await repository.validateStore(); await repository.transportSnapshot();
      await fs.rename(staging, destination);
      return {storeRoot: destination, projectId: String(projectId), projectUuid: String(projectUuid), revision: 0, sourceProjectId: manifest.source.projectId, capsules: Object.keys(targetIndex.capsules).length, groups: Object.keys(targetIndex.groups).length, trash: targetIndex.trashRefs.length, documents: Object.keys(targetDocuments.entries).length};
    } catch (error) { await fs.rm(staging, {recursive: true, force: true}).catch(() => {}); throw error; }
  }
}

module.exports = {PACKAGE_FORMAT, PortableProjectService, readPackageManifest, verifyManifest};
