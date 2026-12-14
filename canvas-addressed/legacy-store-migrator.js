"use strict";

const crypto = require("crypto");
const fs = require("fs/promises");
const fsSync = require("fs");
const os = require("os");
const path = require("path");
const {isDeepStrictEqual} = require("util");
const {
  CanvasRepository,
  attachmentLocator,
  capsuleContent,
  groupContent,
  normalizeConnection,
  projectData
} = require("./canvas-repository");
const {cloneJson, validateEntityId, validateIndex} = require("./validation");

const MIGRATION_FORMAT = "vsc.canvas.addressed-migration-report";
const MIGRATION_VERSION = "1.0.0";
const TERMINAL_STATUSES = new Set(["verified", "skipped_current", "unchanged_invalid", "unchanged_unsupported", "rolled_back", "recovery_required"]);

function now() { return new Date().toISOString(); }
function jsonBytes(value) { return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8"); }
function sha256(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function hashJson(value) { return sha256(jsonBytes(value)); }
function unique(values) { return [...new Set((values || []).map(value => String(value || "")).filter(Boolean))]; }
function isObject(value) { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }

async function fileHash(file) {
  return new Promise((resolve, reject) => {
    const digest = crypto.createHash("sha256"), stream = fsSync.createReadStream(file);
    stream.on("data", chunk => digest.update(chunk)); stream.on("error", reject); stream.on("end", () => resolve(digest.digest("hex")));
  });
}

async function readJson(file, fallback = null) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (error) { if (error?.code === "ENOENT") return fallback; throw error; }
}

async function existsFile(file) { return fs.stat(file).then(stat => stat.isFile()).catch(error => error?.code === "ENOENT" ? false : Promise.reject(error)); }

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code === "EPERM"; }
}

async function writeAtomicJson(file, value) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(5).toString("hex")}.tmp`;
  const handle = await fs.open(temporary, "wx");
  try { await handle.writeFile(jsonBytes(value)); await handle.sync(); } finally { await handle.close(); }
  await fs.rename(temporary, file);
}

function safeFailure(error, phase) {
  const code = String(error?.code || "migration_failed").replace(/[^a-z0-9_]/giu, "_").toLowerCase().slice(0, 80) || "migration_failed";
  return {phase, code, retryable: Boolean(error?.retryable), message: code === "migration_failed" ? "Migration phase failed." : `Migration phase failed with ${code}.`};
}

function structuralInventory(snapshot) {
  const inventory = {topLevel: Object.keys(snapshot || {}).sort(), capsuleFields: {}, groupFields: {}};
  for (const node of snapshot?.nodes || []) {
    const key = String(node?.type || "unknown");
    inventory.capsuleFields[key] = unique([...(inventory.capsuleFields[key] || []), ...Object.keys(node || {})]).sort();
  }
  for (const group of snapshot?.layouts || []) if (group?.layoutKind === "group" || group?.isGroup) {
    const key = String(group?.type || "group");
    inventory.groupFields[key] = unique([...(inventory.groupFields[key] || []), ...Object.keys(group || {})]).sort();
  }
  return inventory;
}

function legacyDocumentSource(record) {
  const location = String(record?.location || "");
  if (location === "project" && record.relativePath) return {location: "project", path: String(record.relativePath).replace(/\\/gu, "/")};
  if (location === "external" && path.isAbsolute(String(record.absolutePath || ""))) return {location: "external", path: path.resolve(record.absolutePath)};
  if (location === "blob" && record.blob) return {location: "blob", path: String(record.blob).replace(/\\/gu, "/"), ...(record.sha256 ? {sha256: record.sha256} : {})};
  if (["canvas-managed", "managed"].includes(location) && record.relativePath) return {location: "canvas-managed", path: String(record.relativePath).replace(/\\/gu, "/")};
  return null;
}

function hydrateSnapshot(snapshot, legacyDocuments) {
  const result = cloneJson(snapshot), byBinding = new Map();
  for (const record of legacyDocuments?.documents || []) if (record?.bindingKey) byBinding.set(String(record.bindingKey), record);
  for (const node of result.nodes || []) for (const asset of node.attachments || []) {
    if (attachmentLocator(asset)) continue;
    const record = byBinding.get(`${node.id}:${asset.id}`), source = legacyDocumentSource(record);
    if (source) asset.source = source;
    if (record?.available === false) asset.available = false;
  }
  return result;
}

async function refreshSnapshotAttachmentAvailability(snapshot, {storeRoot, projectRoot}) {
  for (const node of snapshot.nodes || []) for (const asset of node.attachments || []) {
    const locator = attachmentLocator(asset); let target = null;
    if (locator?.kind === "external") target = locator.absolutePath;
    else if (locator?.kind === "project") target = path.resolve(projectRoot, ...locator.relativePath.split("/"));
    else if (locator) target = path.resolve(storeRoot, ...locator.relativePath.split("/"));
    asset.available = Boolean(target && await fs.stat(target).then(stat => stat.isFile()).catch(() => false));
  }
  return snapshot;
}

function validateLegacySnapshot(snapshot) {
  if (!isObject(snapshot) || !isObject(snapshot.canvas) || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.layouts || []) || !Array.isArray(snapshot.connections || [])) {
    const error = new Error("Legacy Canvas structure is unsupported."); error.code = "legacy_structure_invalid"; throw error;
  }
  const capsules = new Set(), groups = new Set(), connectionIds = new Set();
  for (const node of snapshot.nodes) {
    const id = validateEntityId(String(node?.id || ""));
    if (capsules.has(id)) { const error = new Error("Duplicate capsule ID."); error.code = "duplicate_capsule_id"; throw error; }
    capsules.add(id);
    const attachmentIds = new Set();
    for (const asset of node.attachments || []) {
      const attachmentId = validateEntityId(String(asset?.id || ""), "attachment ID");
      if (attachmentIds.has(attachmentId)) { const error = new Error("Duplicate attachment ID."); error.code = "duplicate_attachment_id"; throw error; }
      attachmentIds.add(attachmentId);
    }
  }
  const layouts = (snapshot.layouts || []).filter(group => group?.layoutKind === "group" || group?.isGroup);
  if (layouts.length !== snapshot.layouts.length) { const error = new Error("Unsupported legacy layout record."); error.code = "legacy_layout_unsupported"; throw error; }
  for (const group of layouts) {
    const id = validateEntityId(String(group?.id || ""));
    if (groups.has(id) || capsules.has(id)) { const error = new Error("Duplicate Canvas entity ID."); error.code = "duplicate_group_id"; throw error; }
    groups.add(id);
  }
  const parents = new Map(layouts.map(group => [String(group.id), unique(group.parentGroupIds || (group.parentGroupId ? [group.parentGroupId] : []))]));
  for (const group of layouts) {
    for (const memberId of group.memberIds || group.memberNodeIds || []) if (!capsules.has(String(memberId)) && !groups.has(String(memberId))) {
      const error = new Error("Dangling group member."); error.code = "dangling_group_member"; throw error;
    }
    for (const parentId of parents.get(String(group.id))) if (!groups.has(parentId)) { const error = new Error("Dangling group parent."); error.code = "dangling_group_parent"; throw error; }
  }
  const visiting = new Set(), visited = new Set();
  const visit = id => {
    if (visiting.has(id)) { const error = new Error("Legacy group cycle."); error.code = "legacy_group_cycle"; throw error; }
    if (visited.has(id)) return; visiting.add(id); for (const parent of parents.get(id) || []) visit(parent); visiting.delete(id); visited.add(id);
  };
  for (const id of groups) visit(id);
  for (const [kind, records, endpoints] of [["capsule", snapshot.connections || [], capsules], ["group", snapshot.groupConnections || [], groups]]) {
    for (const record of records) {
      const normalized = normalizeConnection(record, kind);
      if (connectionIds.has(normalized.id)) { const error = new Error("Duplicate connection ID."); error.code = "duplicate_connection_id"; throw error; }
      connectionIds.add(normalized.id);
      if (!endpoints.has(normalized.from.id) || !endpoints.has(normalized.to.id)) { const error = new Error("Dangling connection endpoint."); error.code = "dangling_connection"; throw error; }
    }
  }
  return {capsules: capsules.size, groups: groups.size, connections: (snapshot.connections || []).length, groupConnections: (snapshot.groupConnections || []).length, attachments: (snapshot.nodes || []).reduce((sum, node) => sum + (node.attachments || []).length, 0)};
}

async function availableBytes(storeRoot, projectRoot, documents) {
  let available = 0, unavailable = 0;
  for (const entry of Object.values(documents.entries || {})) {
    let target = null;
    if (entry.locator.kind === "external") target = entry.locator.absolutePath;
    else if (entry.locator.kind === "project") target = path.resolve(projectRoot, ...entry.locator.relativePath.split("/"));
    else target = path.resolve(storeRoot, ...entry.locator.relativePath.split("/"));
    if (await fs.stat(target).then(stat => stat.isFile()).catch(() => false)) available += 1; else unavailable += 1;
  }
  return {available, unavailable};
}

async function assertCandidateEquivalent(snapshot, repository) {
  const index = await repository.loadIndex(), documents = await repository.loadDocuments(index);
  const sourceNodes = new Map(snapshot.nodes.map(node => [String(node.id), node]));
  const sourceGroups = new Map((snapshot.layouts || []).filter(group => group?.layoutKind === "group" || group?.isGroup).map(group => [String(group.id), group]));
  if (sourceNodes.size !== Object.keys(index.capsules).length || sourceGroups.size !== Object.keys(index.groups).length) throw Object.assign(new Error("Entity count mismatch."), {code: "equivalence_entity_count"});
  const memberships = new Map();
  for (const [groupId, group] of sourceGroups) for (const memberId of group.memberIds || group.memberNodeIds || []) { const ids = memberships.get(String(memberId)) || []; ids.push(groupId); memberships.set(String(memberId), ids); }
  for (const [id, source] of sourceNodes) {
    const {body, summary} = await repository.readBody("capsule", id, index), expected = capsuleContent(source);
    if (!isDeepStrictEqual(body.content, expected)) throw Object.assign(new Error("Capsule content mismatch."), {code: "equivalence_capsule_content"});
    if (!isDeepStrictEqual(summary.position, {x: Number.isFinite(source.x) ? source.x : 0, y: Number.isFinite(source.y) ? source.y : 0})) throw Object.assign(new Error("Capsule position mismatch."), {code: "equivalence_capsule_position"});
    const expectedGroups = unique(source.groupIds || memberships.get(id) || []).sort(), actualGroups = [...summary.groupIds].sort();
    if (!isDeepStrictEqual(actualGroups, expectedGroups)) throw Object.assign(new Error("Capsule membership mismatch."), {code: "equivalence_membership"});
  }
  for (const [id, source] of sourceGroups) {
    const {body, summary} = await repository.readBody("group", id, index);
    if (!isDeepStrictEqual(body.content, groupContent(source))) throw Object.assign(new Error("Group content mismatch."), {code: "equivalence_group_content"});
    const expectedParents = unique(source.parentGroupIds || (source.parentGroupId ? [source.parentGroupId] : [])).sort();
    if (!isDeepStrictEqual([...summary.parentGroupIds].sort(), expectedParents)) throw Object.assign(new Error("Group parent mismatch."), {code: "equivalence_group_parent"});
  }
  const expectedConnections = (snapshot.connections || []).map(item => normalizeConnection(item, "capsule"));
  const expectedGroupConnections = (snapshot.groupConnections || []).map(item => normalizeConnection(item, "group"));
  if (!isDeepStrictEqual(index.connections, expectedConnections) || !isDeepStrictEqual(index.groupConnections, expectedGroupConnections)) throw Object.assign(new Error("Connection mismatch."), {code: "equivalence_connections"});
  if (!isDeepStrictEqual(index.projectData, projectData(snapshot))) throw Object.assign(new Error("Project extensions mismatch."), {code: "equivalence_project_data"});
  for (const [id, node] of sourceNodes) for (const asset of node.attachments || []) {
    const key = `${id}:${asset.id}`, locator = attachmentLocator(asset), entry = documents.entries[key];
    if (locator && (!entry || !isDeepStrictEqual(entry.locator, locator))) throw Object.assign(new Error("Attachment locator mismatch."), {code: "equivalence_attachment_locator"});
  }
  return {capsuleIds: true, capsuleContent: true, jsonRaw: true, jsonChildren: true, groups: true, relations: true, projectData: true, attachments: true, oneNodeOneBody: sourceNodes.size === Object.keys(index.capsules).length};
}

async function copyVerified(source, destination) {
  await fs.mkdir(path.dirname(destination), {recursive: true});
  const sourceDigest = await fileHash(source), sourceStat = await fs.stat(source);
  try { await fs.copyFile(source, destination, fsSync.constants.COPYFILE_EXCL); }
  catch (error) { if (error?.code !== "EEXIST") throw error; }
  const destinationStat = await fs.stat(destination), destinationDigest = await fileHash(destination);
  if (destinationStat.size !== sourceStat.size || destinationDigest !== sourceDigest) throw Object.assign(new Error("Prepared file hash mismatch."), {code: "prepared_hash_mismatch"});
  return {bytes: sourceStat.size, sha256: sourceDigest};
}

async function writeSmoke(targetRoot) {
  const cloneRoot = `${targetRoot}-write-smoke-${crypto.randomUUID()}`;
  await fs.cp(targetRoot, cloneRoot, {recursive: true, errorOnExist: true, force: false});
  try {
    const repository = new CanvasRepository({storeRoot: cloneRoot});
    let revision = (await repository.loadIndex()).project.revision;
    const page = await repository.list({kind: "capsule", limit: 1});
    if (page.items.length) {
      const id = page.items[0].id;
      ({revision} = await repository.patchCapsule({baseRevision: revision, commandId: `migration-smoke-patch-${crypto.randomUUID()}`, authorization: {mode: "workspaceWrite"}}, id, {migrationSmokeField: true}));
    }
    const smokeId = `migration-smoke-${crypto.randomUUID()}`;
    ({revision} = await repository.createCapsule({baseRevision: revision, commandId: `migration-smoke-create-${crypto.randomUUID()}`, authorization: {mode: "workspaceWrite"}}, {id: smokeId, content: {title: "Migration smoke", type: "micro", category: "Smoke"}}));
    const deleted = await repository.softDeleteCapsules({baseRevision: revision, commandId: `migration-smoke-delete-${crypto.randomUUID()}`, authorization: {mode: "workspaceWrite"}}, [smokeId]); revision = deleted.revision;
    ({revision} = await repository.restoreCapsules({baseRevision: revision, commandId: `migration-smoke-restore-${crypto.randomUUID()}`, authorization: {mode: "workspaceWrite"}}, [deleted.deleted[0].entryId]));
    const transport = await repository.transportSnapshot();
    return {list: true, patch: true, create: true, deleteRestore: true, transport: transport.format === "vsc.canvas.transport", finalRevision: revision};
  } finally { await fs.rm(cloneRoot, {recursive: true, force: true,
    maxRetries: 10, retryDelay: 50}); }
}

async function readOnlySmoke(repository) {
  const validated = await repository.validateStore(), index = validated.index, documents = validated.documents;
  const page = await repository.list({kind: "all", limit: 100});
  for (const id of Object.keys(index.capsules)) await repository.readCapsule(id);
  for (const id of Object.keys(index.groups)) await repository.readGroup(id);
  const transport = await repository.transportSnapshot();
  return {index: true, documents: Boolean(documents), list: Boolean(page), bodies: true, transport: transport.format === "vsc.canvas.transport", transportSha256: hashJson(transport)};
}

async function buildCandidate({snapshot, project, targetRoot}) {
  const repository = new CanvasRepository({storeRoot: targetRoot});
  await repository.initializeFromSnapshot(snapshot, project);
  const equivalence = await assertCandidateEquivalent(snapshot, repository);
  const smoke = await writeSmoke(targetRoot);
  return {repository, index: await repository.loadIndex(), documents: await repository.loadDocuments(await repository.loadIndex()), equivalence, smoke};
}

function recoveryPaths(storeRoot, migrationId) {
  const root = path.join(storeRoot, "canvas", "recovery", migrationId);
  return {root, legacy: path.join(root, "capsules.json"), documents: path.join(root, "documents-index.json"), chats: path.join(root, "chats-index.json"), manifest: path.join(root, "migration-manifest.json"), report: path.join(root, "migration-report.json")};
}

async function recoveryBundle(storeRoot, migrationId, sources) {
  const paths = recoveryPaths(storeRoot, migrationId), files = [];
  await fs.mkdir(paths.root, {recursive: true});
  for (const [role, source, destination] of [["legacy_canvas", sources.legacy, paths.legacy], ["legacy_documents", sources.documents, paths.documents], ["legacy_chats", sources.chats, paths.chats]]) {
    if (!await existsFile(source)) continue;
    const result = await copyVerified(source, destination); files.push({role, path: path.basename(destination), ...result});
  }
  const manifest = {format: "vsc.canvas.migration-recovery", schemaVersion: 1, migrationId, createdAt: now(), files};
  await writeAtomicJson(paths.manifest, manifest);
  return {paths, manifest, sha256: await fileHash(paths.manifest)};
}

async function publishCandidate({storeRoot, targetRoot, candidate, migrationId, sourceHash, recovery, resumeRecord}) {
  const repository = new CanvasRepository({storeRoot}), transactionId = `migration-${migrationId}-${crypto.randomUUID()}`, lock = await repository.acquireLock(transactionId);
  const journalPath = path.join(repository.transactionsRoot, `${transactionId}.json`);
  try {
    if (await existsFile(repository.indexPath)) throw Object.assign(new Error("Canonical index appeared during migration."), {code: "migration_index_conflict"});
    const currentLegacy = path.join(storeRoot, "canvas", "capsules.json");
    if (!await existsFile(currentLegacy) || await fileHash(currentLegacy) !== sourceHash) throw Object.assign(new Error("Legacy source changed during migration."), {code: "migration_source_changed"});
    const targetIndexHash = hashJson(candidate.index);
    await repository.writeDurableExclusive(journalPath, {format: "vsc.canvas.migration-journal", schemaVersion: 1, migrationId, transactionId, state: "preparing", sourceSha256: sourceHash, targetIndexSha256: targetIndexHash, createdAt: now()});
    const prepared = [];
    const paths = [...Object.values(candidate.index.capsules).map(summary => summary.path), ...Object.values(candidate.index.groups).map(summary => summary.path), ...candidate.index.trashRefs.map(ref => ref.path), candidate.index.documents.indexPath];
    for (const relative of paths) prepared.push({path: relative, ...await copyVerified(path.join(targetRoot, ...relative.split("/")), path.join(storeRoot, ...relative.split("/")))});
    const manifest = {...recovery.manifest, sourceSha256: sourceHash, targetRevision: candidate.index.project.revision, targetIndexSha256: targetIndexHash, prepared, resumeRecord};
    await writeAtomicJson(recovery.paths.manifest, manifest);
    await repository.writeDurableReplace(journalPath, {format: "vsc.canvas.migration-journal", schemaVersion: 1, migrationId, transactionId, state: "prepared", sourceSha256: sourceHash, targetIndexSha256: targetIndexHash, prepared, createdAt: now()});
    repository.assertLockHealthy(lock);
    await repository.writeDurableExclusive(repository.indexPath, candidate.index);
    await repository.writeDurableReplace(journalPath, {format: "vsc.canvas.migration-journal", schemaVersion: 1, migrationId, transactionId, state: "committed", sourceSha256: sourceHash, targetIndexSha256: targetIndexHash, prepared, committedAt: now()});
    return {repository, journalPath, targetIndexHash, manifest, lock};
  } catch (error) {
    await repository.releaseLock(lock).catch(() => {});
    throw error;
  }
}

async function clearActiveCanvasContexts(chatsPath) {
  const chats = await readJson(chatsPath, null);
  if (!chats) return {present: false, cleared: 0};
  const count = isObject(chats.activeCanvasContexts) ? Object.keys(chats.activeCanvasContexts).length : Array.isArray(chats.activeCanvasContexts) ? chats.activeCanvasContexts.length : 0;
  chats.activeCanvasContexts = {};
  await writeAtomicJson(chatsPath, chats);
  return {present: true, cleared: count};
}

async function rollbackPublished({storeRoot, recovery, targetIndexHash}) {
  const indexPath = path.join(storeRoot, "canvas", "index.json");
  if (await existsFile(indexPath)) {
    const currentHash = await fileHash(indexPath);
    if (currentHash !== targetIndexHash) throw Object.assign(new Error("Published index no longer matches migration target."), {code: "rollback_not_eligible"});
    await fs.rename(indexPath, path.join(recovery.paths.root, "rolled-back-index.json"));
  }
  const legacyPath = path.join(storeRoot, "canvas", "capsules.json"), chatsPath = path.join(storeRoot, "chats", "index.json");
  if (!await existsFile(legacyPath)) await copyVerified(recovery.paths.legacy, legacyPath);
  if (await existsFile(recovery.paths.chats)) {
    await fs.copyFile(recovery.paths.chats, `${chatsPath}.restore.tmp`); await fs.rename(`${chatsPath}.restore.tmp`, chatsPath);
  }
}

async function matchingMigrationJournal(storeRoot, migrationId, targetIndexSha256) {
  const directory = path.join(storeRoot, "canvas", "transactions"), entries = await fs.readdir(directory, {withFileTypes: true}).catch(error => error?.code === "ENOENT" ? [] : Promise.reject(error));
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const file = path.join(directory, entry.name), journal = await readJson(file, null);
    if (journal?.format === "vsc.canvas.migration-journal" && journal.migrationId === migrationId && journal.targetIndexSha256 === targetIndexSha256 && ["prepared", "committed", "cleaned"].includes(journal.state)) return {file, journal};
  }
  return null;
}

function markdownReport(report) {
  const lines = ["# Canvas addressed migration", "", `Migration: ${report.migrationId}`, "", `Stores: ${report.discoveredStoreCount}`, "", "| Store | Status | Capsules | Groups |", "|---|---|---:|---:|"];
  for (const record of report.stores) lines.push(`| ${record.storeId} | ${record.status} | ${record.source?.counts?.capsules || 0} | ${record.source?.counts?.groups || 0} |`);
  return `${lines.join("\n")}\n`;
}

async function writeGlobalReport(dataRoot, report) {
  const directory = path.join(dataRoot, "migrations", "canvas-addressed-v1", report.migrationId);
  await fs.mkdir(directory, {recursive: true});
  await writeAtomicJson(path.join(directory, "report.json"), report);
  const markdown = markdownReport(report), temporary = path.join(directory, `report.md.${process.pid}.tmp`);
  await fs.writeFile(temporary, markdown, "utf8"); await fs.rename(temporary, path.join(directory, "report.md"));
}

async function quarantine(dataRoot, record) {
  const file = path.join(dataRoot, "recovery", "canvas-quarantine.json"), current = await readJson(file, {format: "vsc.canvas.quarantine-registry", schemaVersion: 1, stores: {}});
  current.stores[record.storeId] = {storeId: record.storeId, detectedAt: now(), errors: record.errors || []};
  await writeAtomicJson(file, current);
}

class LegacyStoreMigrator {
  constructor({dataRoot, migrationId = `migration-${new Date().toISOString().replace(/[:.]/gu, "-")}`, toolVersion = MIGRATION_VERSION, faultInjector = null} = {}) {
    if (!dataRoot || !path.isAbsolute(dataRoot)) throw new TypeError("LegacyStoreMigrator requires an absolute dataRoot.");
    this.dataRoot = path.resolve(dataRoot); this.projectsRoot = path.join(this.dataRoot, "projects"); this.migrationId = migrationId; this.toolVersion = toolVersion; this.faultInjector = typeof faultInjector === "function" ? faultInjector : null;
  }

  async checkpoint(name, context = {}) { if (this.faultInjector) await this.faultInjector(name, context); }

  async discover() {
    const entries = await fs.readdir(this.projectsRoot, {withFileTypes: true}).catch(error => error?.code === "ENOENT" ? [] : Promise.reject(error));
    return entries.filter(entry => entry.isDirectory() && !entry.isSymbolicLink()).map(entry => ({storeId: entry.name, storeRoot: path.join(this.projectsRoot, entry.name)})).sort((left, right) => left.storeId.localeCompare(right.storeId));
  }

  async resumePublished(store, indexSha256) {
    const recovery = recoveryPaths(store.storeRoot, this.migrationId), manifest = await readJson(recovery.manifest, null);
    if (!manifest || manifest.migrationId !== this.migrationId || manifest.targetIndexSha256 !== indexSha256) return null;
    const prior = await readJson(recovery.report, null);
    if (prior && TERMINAL_STATUSES.has(prior.status) && prior.target?.indexSha256 === indexSha256) return {...prior, terminalRecordSha256: await fileHash(recovery.report)};
    const journalMatch = await matchingMigrationJournal(store.storeRoot, this.migrationId, indexSha256);
    if (!journalMatch) throw Object.assign(new Error("Committed migration has no matching journal."), {code: "migration_journal_missing"});
    const repository = new CanvasRepository({storeRoot: store.storeRoot}), currentLock = await readJson(repository.lockPath, null);
    if (currentLock) {
      if (currentLock.transactionId !== journalMatch.journal.transactionId || processIsAlive(currentLock.pid)) throw Object.assign(new Error("Migration store has an unknown or live lock owner."), {code: "migration_lock_owner_unknown"});
      await fs.rm(repository.lockPath, {force: true});
    }
    const resumeLock = await repository.acquireLock(`migration-resume-${this.migrationId}-${crypto.randomUUID()}`);
    try {
      if (await fileHash(repository.indexPath) !== indexSha256) throw Object.assign(new Error("Migration target changed during resume."), {code: "migration_resume_conflict"});
      const chatCleanup = await clearActiveCanvasContexts(path.join(store.storeRoot, "chats", "index.json"));
      await fs.rm(path.join(store.storeRoot, "canvas", "capsules.json"), {force: true});
      const index = await repository.loadIndex(), readSmoke = await readOnlySmoke(repository), prepared = manifest.resumeRecord || {};
      const record = {...prepared, storeId: store.storeId, attemptId: prepared.attemptId || `${this.migrationId}:${store.storeId}`, startedAt: prepared.startedAt || manifest.createdAt, finishedAt: now(), status: "verified", errors: prepared.errors || [], warnings: prepared.warnings || [], recovery: {path: `canvas/recovery/${this.migrationId}`, manifestSha256: await fileHash(recovery.manifest)}, target: {...(prepared.target || {}), revision: index.project.revision, indexSha256}, chatCleanup, readSmoke, rollbackEligibility: {targetRevision: index.project.revision, targetIndexSha256: indexSha256, currentIndexSha256: indexSha256, eligible: true}};
      await writeAtomicJson(recovery.report, record); record.terminalRecordSha256 = await fileHash(recovery.report);
      await repository.writeDurableReplace(journalMatch.file, {...journalMatch.journal, state: "cleaned", resumedAt: now(), cleanedAt: now()});
      return record;
    } finally { await repository.releaseLock(resumeLock); }
  }

  async analyzeStore({storeId, storeRoot}, {dryRun = true} = {}) {
    const startedAt = now(), legacyPath = path.join(storeRoot, "canvas", "capsules.json"), indexPath = path.join(storeRoot, "canvas", "index.json"), documentsPath = path.join(storeRoot, "documents", "index.json"), chatsPath = path.join(storeRoot, "chats", "index.json"), projectPath = path.join(storeRoot, "project.json");
    const base = {storeId, attemptId: `${this.migrationId}:${storeId}`, startedAt, finishedAt: null, errors: [], warnings: []};
    if (await existsFile(indexPath)) {
      try {
        const indexSha256 = await fileHash(indexPath), resumed = dryRun ? null : await this.resumePublished({storeId, storeRoot}, indexSha256);
        if (resumed) return resumed;
        const repository = new CanvasRepository({storeRoot}), index = await repository.loadIndex(); await repository.loadDocuments(index); await readOnlySmoke(repository);
        return {...base, finishedAt: now(), status: "skipped_current", source: {format: "vsc.canvas.index", sha256: indexSha256, bytes: (await fs.stat(indexPath)).size, counts: {capsules: Object.keys(index.capsules).length, groups: Object.keys(index.groups).length}}, target: {revision: index.project.revision, indexSha256}, preflight: {valid: true}};
      } catch (error) {
        const record = {...base, finishedAt: now(), status: "recovery_required", errors: [safeFailure(error, "detect_current")]};
        if (!dryRun) await quarantine(this.dataRoot, record); return record;
      }
    }
    if (!await existsFile(legacyPath)) return {...base, finishedAt: now(), status: "unchanged_unsupported", source: {format: "unknown", counts: {}}, errors: [{phase: "detect", code: "canvas_format_unsupported", retryable: false, message: "Canvas format is unsupported."}]};
    let raw, source, legacyDocuments, project;
    try {
      raw = await fs.readFile(legacyPath); source = JSON.parse(raw.toString("utf8")); legacyDocuments = await readJson(documentsPath, null); project = await readJson(projectPath, {});
      const hydrated = hydrateSnapshot(source, legacyDocuments); await refreshSnapshotAttachmentAvailability(hydrated, {storeRoot, projectRoot: String(project.sourceRoot || storeRoot)});
      const counts = validateLegacySnapshot(hydrated), inventory = structuralInventory(source), sourceHash = sha256(raw);
      const statfs = await fs.statfs(storeRoot).catch(() => null), freeBytes = statfs ? Number(statfs.bavail) * Number(statfs.bsize) : null, requiredBytes = raw.length * 3 + 16 * 1024 * 1024;
      if (freeBytes !== null && freeBytes < requiredBytes) throw Object.assign(new Error("Insufficient free space."), {code: "migration_insufficient_space"});
      const targetRoot = dryRun ? await fs.mkdtemp(path.join(os.tmpdir(), "vsc-migration-dry-run-")) : path.join(storeRoot, "canvas", "migration-staging", this.migrationId, "target-store");
      if (!dryRun) { await fs.rm(targetRoot, {recursive: true, force: true}); await fs.mkdir(targetRoot, {recursive: true}); }
      try {
        const built = await buildCandidate({snapshot: hydrated, project: {projectId: String(project.projectId || storeId), projectUuid: String(project.projectUuid || `migration-${sha256(storeId).slice(0, 24)}`)}, targetRoot});
        const attachmentAvailability = await availableBytes(storeRoot, String(project.sourceRoot || storeRoot), built.documents);
        const ready = {...base, finishedAt: now(), status: dryRun ? "dry_run_ready" : "prepared", source: {format: "legacy_canvas", sha256: sourceHash, bytes: raw.length, counts, fieldInventorySha256: hashJson(inventory)}, preflight: {valid: true, requiredBytes, freeBytes, oneNodeOneBody: true}, equivalence: built.equivalence, attachmentAvailability, writeSmoke: built.smoke, target: {revision: built.index.project.revision, indexSha256: hashJson(built.index), files: Object.keys(built.index.capsules).length + Object.keys(built.index.groups).length + built.index.trashRefs.length + 2}, _internal: {targetRoot, hydrated, built, legacyPath, documentsPath, chatsPath, sourceHash}};
        if (dryRun) { delete ready._internal; return ready; }
        return ready;
      } finally { if (dryRun) await fs.rm(targetRoot, {recursive: true, force: true}); }
    } catch (error) {
      return {...base, finishedAt: now(), status: "unchanged_invalid", source: {format: "legacy_canvas", ...(raw ? {sha256: sha256(raw), bytes: raw.length} : {}), counts: {}}, preflight: {valid: false}, errors: [safeFailure(error, "preflight")]};
    }
  }

  async migrateStore(store, {dryRun = false} = {}) {
    const analyzed = await this.analyzeStore(store, {dryRun});
    if (dryRun || analyzed.status !== "prepared") return analyzed;
    const internal = analyzed._internal; delete analyzed._internal;
    let recovery = null, published = null;
    try {
      recovery = await recoveryBundle(store.storeRoot, this.migrationId, {legacy: internal.legacyPath, documents: internal.documentsPath, chats: internal.chatsPath});
      await this.checkpoint("after_recovery_bundle", {storeId: store.storeId});
      published = await publishCandidate({storeRoot: store.storeRoot, targetRoot: internal.targetRoot, candidate: internal.built, migrationId: this.migrationId, sourceHash: internal.sourceHash, recovery, resumeRecord: analyzed});
      await this.checkpoint("after_index_commit", {storeId: store.storeId, targetIndexSha256: published.targetIndexHash});
      const chatCleanup = await clearActiveCanvasContexts(internal.chatsPath);
      await this.checkpoint("after_chat_cleanup", {storeId: store.storeId});
      await fs.rm(internal.legacyPath, {force: true});
      await this.checkpoint("after_legacy_remove", {storeId: store.storeId});
      const readSmoke = await readOnlySmoke(published.repository);
      await this.checkpoint("after_read_smoke", {storeId: store.storeId});
      const record = {...analyzed, finishedAt: now(), status: "verified", recovery: {path: `canvas/recovery/${this.migrationId}`, manifestSha256: await fileHash(recovery.paths.manifest)}, target: {...analyzed.target, indexSha256: published.targetIndexHash}, chatCleanup, readSmoke, rollbackEligibility: {targetRevision: analyzed.target.revision, targetIndexSha256: published.targetIndexHash, currentIndexSha256: published.targetIndexHash, eligible: true}};
      await writeAtomicJson(recovery.paths.report, record); record.terminalRecordSha256 = await fileHash(recovery.paths.report);
      await published.repository.writeDurableReplace(published.journalPath, {format: "vsc.canvas.migration-journal", schemaVersion: 1, migrationId: this.migrationId, state: "cleaned", targetIndexSha256: published.targetIndexHash, cleanedAt: now()});
      await fs.rm(path.dirname(internal.targetRoot), {recursive: true, force: true}).catch(() => {});
      await published.repository.releaseLock(published.lock);
      return record;
    } catch (error) {
      const errors = [...(analyzed.errors || []), safeFailure(error, published ? "post_commit" : "prepare")];
      if (published && recovery) {
        try {
          await rollbackPublished({storeRoot: store.storeRoot, recovery, targetIndexHash: published.targetIndexHash});
          const record = {...analyzed, finishedAt: now(), status: "rolled_back", errors, recovery: {path: `canvas/recovery/${this.migrationId}`, manifestSha256: await fileHash(recovery.paths.manifest)}, rollbackEligibility: {targetRevision: analyzed.target.revision, targetIndexSha256: published.targetIndexHash, eligible: false, reason: "target_not_active"}};
          await writeAtomicJson(recovery.paths.report, record); record.terminalRecordSha256 = await fileHash(recovery.paths.report); await published.repository.releaseLock(published.lock); return record;
        } catch (rollbackError) {
          const record = {...analyzed, finishedAt: now(), status: "recovery_required", errors: [...errors, safeFailure(rollbackError, "rollback")]}; await quarantine(this.dataRoot, record); await published.repository.releaseLock(published.lock).catch(() => {}); return record;
        }
      }
      const record = {...analyzed, finishedAt: now(), status: "rolled_back", errors};
      if (recovery) { await writeAtomicJson(recovery.paths.report, record); record.terminalRecordSha256 = await fileHash(recovery.paths.report); }
      return record;
    }
  }

  async run({dryRun = true} = {}) {
    const startedAt = now(), stores = await this.discover(), records = [];
    for (const store of stores) {
      const record = await this.migrateStore(store, {dryRun}); records.push(record);
      if (!dryRun) {
        const partial = this.report(startedAt, records, stores.length); await writeGlobalReport(this.dataRoot, partial);
      }
    }
    const report = this.report(startedAt, records, stores.length);
    if (!dryRun) await writeGlobalReport(this.dataRoot, report);
    return report;
  }

  report(startedAt, records, discoveredStoreCount) {
    const statusCounts = {};
    for (const record of records) statusCounts[record.status] = (statusCounts[record.status] || 0) + 1;
    return {format: MIGRATION_FORMAT, schemaVersion: 1, migrationId: this.migrationId, toolVersion: this.toolVersion, runtimeVersion: "0.5.0", canvasSchemaVersion: 1, startedAt, finishedAt: now(), discoveredStoreCount, statusCounts, stores: records};
  }
}

module.exports = {
  LegacyStoreMigrator,
  MIGRATION_FORMAT,
  MIGRATION_VERSION,
  TERMINAL_STATUSES,
  assertCandidateEquivalent,
  hydrateSnapshot,
  markdownReport,
  validateLegacySnapshot
};
