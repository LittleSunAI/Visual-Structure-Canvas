"use strict";

const crypto = require("crypto");
const fs = require("fs/promises");
const fsSync = require("fs");
const path = require("path");
const properLockfile = require("proper-lockfile");
const {asCanvasError, fail} = require("./errors");
const {validateSpaceIndex, validateTechnicalCapsuleBody} = require("../implementation-map/spaces");
const {assertTechnicalHeading, technicalRelationLine} = require("../implementation-map/technical-document");
const {canonicalJson, canonicalDigest} = require("../implementation-map/canonical");
const {validatePlanClosure, validatePlanCoverage} = require("../implementation-map/plan-contract");
const {assessAbsentMechanism} = require("../implementation-map/remove-proof");
const {validateTransitionGraphClosure} = require("../implementation-map/transition-graph-closure");
const {replayTransitionCommitProof} = require("../implementation-map/transition-commit-proof");
const {priorFields} = require("../implementation-map/matcher");
const {normalizedPath} = require("../implementation-map/source-policy");
const {implementationSemanticDigest} = require("../implementation-map/semantic-digest");
const {validateAuthoredMarkdown} = require("../implementation-map/markdown-safety");
const {domainForEvidence, domainGroupId} = require("../implementation-map/domain-groups");
const {LAYOUTS, createImplementationPlacer, refreshImplementationGroupFrames,
  layoutImplementationGraphAsync} = require("../implementation-map/layout-engine");
const {ViewPreferencesStore} = require("../implementation-map/view-preferences-store");
const {applyViewPatch} = require("../implementation-map/view-preferences");
const {validateViewPatch} = require("../implementation-map/ipc-contract");
const {
  LOCATOR_KEYS,
  MAX_BODY_BYTES,
  MAX_CAPSULE_DOCUMENT_BYTES,
  MAX_INDEX_BYTES,
  cloneJson,
  encodeEntityId,
  isObject,
  own,
  validateCapsuleBody,
  validateDocumentIndex,
  validateEntityId,
  validateGroupBody,
  validateIndex,
  validateJsonValue,
  validateRelativePath,
  validateTrashEntry
} = require("./validation");

const queues = new Map();
const SYSTEM_WRITE = Symbol("Canvas implementation write");
const VIEW_WRITE = Symbol("Canvas view write");
const BEFORE_PREPARE = Symbol("Canvas authored publication prepare guard");
const activeLockTokens = new Set();
const LOCK_STALE_MS = 15_000;
const LOCK_UPDATE_MS = 3_000;
const LOCK_RETRIES = Object.freeze({retries: 40, factor: 1.18, minTimeout: 40, maxTimeout: 500, randomize: true});
const TRASH_RETENTION_DAYS = 30;
const CANVAS_KEYS = new Set(["id", "x", "y", "groupIds", "visualParentGroupId", "parentGroupId", "parentGroupIds", "connections", "capsuleDocumentDraft"]);
const GROUP_KEYS = new Set(["id", "layoutKind", "isGroup", "x", "y", "width", "height", "appearance", "color", "fillColor", "backgroundOpacity", "textScale", "lockElements", "memberIds", "parentGroupId", "parentGroupIds", "visualParentGroupId", "connections"]);
const TOP_LEVEL_KEYS = new Set(["format", "schemaVersion", "version", "projectFormat", "documentReferenceVersion", "exportedAt", "project", "canvas", "nodes", "layouts", "connections", "groupConnections", "projectData", "canvasRevision"]);

function timestamp() {
  return new Date().toISOString();
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function jsonBytes(value) {
  return Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function uniqueStrings(values) {
  return [...new Set((values || []).map(value => String(value || "")).filter(Boolean))];
}

function number(value, fallback) {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function bodyPath(kind, id, objectVersion) {
  return `canvas/${kind === "capsule" ? "capsules" : "groups"}/${encodeEntityId(id)}/${objectVersion}.json`;
}

function trashPath(entryId) {
  return `canvas/trash/${encodeEntityId(entryId)}.json`;
}

function capsuleDocumentPath(capsuleId, documentId) {
  validateEntityId(String(capsuleId || ""));
  validateEntityId(String(documentId || ""), "capsule document ID");
  const name = documentId === "technical" ? "TECHNICAL.md" : `${encodeEntityId(documentId)}.md`;
  return `documents/capsules/${encodeEntityId(capsuleId)}/${documentId === "technical" ? name : `documents/${name}`}`;
}

function immutableImplementationDocumentPath(capsuleId, digest) {
  if (!/^[a-f0-9]{64}$/u.test(digest)) fail("validation_failed", "Technical document digest is invalid.");
  return `documents/implementation/${encodeEntityId(capsuleId)}/${digest}.md`;
}

function stableImplementationDocumentPath(capsuleId) {
  validateEntityId(String(capsuleId || ""));
  return `documents/implementation/${encodeEntityId(capsuleId)}/TECHNICAL.md`;
}

function trashCapsuleDocumentPath(entryId,documentId){
  validateEntityId(String(entryId||""),"trash entry ID");validateEntityId(String(documentId||""),"capsule document ID");
  const name=documentId==="technical"?"TECHNICAL.md":`${encodeEntityId(documentId)}.md`;
  return `documents/trash/${encodeEntityId(entryId)}/${documentId==="technical"?name:`documents/${name}`}`;
}

function capsuleDocumentAttachment(documentId, markdown) {
  const bytes = Buffer.byteLength(markdown, "utf8"), digest = sha256(Buffer.from(markdown, "utf8"));
  return {id:`capsule-doc-${documentId}`,documentId,name:documentId === "technical" ? "TECHNICAL.md" : `${documentId}.md`,mediaType:"text/markdown",kind:"file",capsuleDocument:true,role:documentId === "technical" ? "technical" : "supporting",size:bytes,sha256:digest};
}

function defaultTechnicalMarkdown(content) {
  const title = String(content?.title || "Капсула").trim() || "Капсула";
  const description = String(content?.description || "").trim();
  const details = Array.isArray(content?.details) ? content.details.map(value => String(value || "").trim()).filter(Boolean) : [];
  return [`# ${title}`, "", ...(description ? [description, ""] : []), ...(details.length ? [...details.map(value => `- ${value}`), ""] : [])].join("\n");
}

function normalizePort(value) {
  const port = String(value || "").toLowerCase();
  if (["top", "right", "bottom", "left"].includes(port)) return port;
  if (port === "in" || port.startsWith("side-left")) return "left";
  if (port === "out" || port.startsWith("side-right")) return "right";
  fail("validation_failed", "Connection port is unsupported.");
}

function normalizeConnection(record, kind) {
  if (!isObject(record)) fail("validation_failed", "Connection must be an object.");
  const fromId = kind === "group" ? record.from?.id ?? record.fromGroupId ?? record.from : record.from?.id ?? record.from;
  const toId = kind === "group" ? record.to?.id ?? record.toGroupId ?? record.to : record.to?.id ?? record.to;
  const known = new Set(["id", "from", "to", "fromPort", "toPort", "fromGroupId", "toGroupId", "label", "extensions"]);
  const extensions = isObject(record.extensions) ? cloneJson(record.extensions) : {};
  for (const [key, value] of Object.entries(record)) if (!known.has(key)) extensions[key] = cloneJson(value);
  const normalized = {
    id: String(record.id || ""),
    from: {id: String(fromId || ""), port: normalizePort(record.from?.port ?? record.fromPort)},
    to: {id: String(toId || ""), port: normalizePort(record.to?.port ?? record.toPort)}
  };
  if (own(record, "label")) normalized.label = String(record.label);
  if (Object.keys(extensions).length) normalized.extensions = extensions;
  return normalized;
}

function attachmentLocator(asset) {
  const source = isObject(asset?.source) ? asset.source : null;
  const original = isObject(asset?.originalSource) ? asset.originalSource : null;
  const candidate = source || original;
  if (!candidate) {
    if (typeof asset?.sourcePath === "string" && path.isAbsolute(asset.sourcePath)) return {kind: "external", absolutePath: path.resolve(asset.sourcePath)};
    if (typeof asset?.projectCopyPath === "string" && asset.projectCopyPath) return {kind: "managed", relativePath: String(asset.projectCopyPath).replace(/\\/gu, "/")};
    return null;
  }
  const location = String(candidate.location || candidate.kind || "");
  const sourcePath = candidate.path ?? candidate.relativePath ?? candidate.blob ?? "";
  if (location === "external") {
    const absolutePath = candidate.absolutePath || sourcePath;
    return path.isAbsolute(String(absolutePath)) ? {kind: "external", absolutePath: path.resolve(String(absolutePath))} : null;
  }
  if (location === "project") return sourcePath ? {kind: "project", relativePath: String(sourcePath).replace(/\\/gu, "/")} : null;
  if (["canvas-managed", "managed"].includes(location)) return sourcePath ? {kind: "managed", relativePath: String(sourcePath).replace(/\\/gu, "/")} : null;
  if (location === "blob") {
    const relativePath = String(candidate.relativePath || candidate.blob || sourcePath).replace(/\\/gu, "/");
    const digest = String(candidate.sha256 || asset.sha256 || path.posix.basename(relativePath));
    return relativePath && /^[a-f0-9]{64}$/u.test(digest) ? {kind: "blob", relativePath, sha256: digest} : null;
  }
  return null;
}

function unavailableAttachmentLocator(capsuleId, attachmentId) {
  return {kind: "managed", relativePath: `documents/unavailable/${encodeEntityId(capsuleId)}/${encodeEntityId(attachmentId)}`};
}

function canonicalAttachment(asset) {
  const metadata = {};
  for (const [key, value] of Object.entries(asset || {})) if (!LOCATOR_KEYS.has(key)) metadata[key] = cloneJson(value);
  return metadata;
}

function capsuleContent(node) {
  const content = {};
  for (const [key, value] of Object.entries(node || {})) if (!CANVAS_KEYS.has(key)) content[key] = cloneJson(value);
  content.title = typeof content.title === "string" ? content.title : "";
  content.type = typeof content.type === "string" ? content.type : "micro";
  content.category = typeof content.category === "string" ? content.category : "Пользовательские";
  if (Array.isArray(content.attachments)) content.attachments = content.attachments.map(canonicalAttachment);
  return content;
}

function groupContent(group) {
  const content = {};
  for (const [key, value] of Object.entries(group || {})) if (!GROUP_KEYS.has(key)) content[key] = cloneJson(value);
  content.title = typeof content.title === "string" ? content.title : "";
  content.description = typeof content.description === "string" ? content.description : "";
  return content;
}

function projectData(snapshot) {
  const value = isObject(snapshot?.projectData) ? cloneJson(snapshot.projectData) : {};
  for (const [key, child] of Object.entries(snapshot || {})) if (!TOP_LEVEL_KEYS.has(key)) value[key] = cloneJson(child);
  for (const key of ["templates", "branches"]) if (own(snapshot || {}, key)) value[key] = cloneJson(snapshot[key]);
  return value;
}

function freezeDeep(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) freezeDeep(child);
  return Object.freeze(value);
}

function sameJson(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function assertBodySpace(spaces, kind, id, body) {
  const technical = spaces.implementation[kind === "capsule" ? "capsuleIds" : "groupIds"].includes(id);
  if (technical) {
    if (kind === "capsule") validateTechnicalCapsuleBody(body);
    else if (body.content.spaceId !== "implementation") fail("ownership_violation", "System group body has invalid ownership.");
  } else if (body.content.spaceId === "implementation" || body.content.implementationMap) {
    fail("ownership_violation", "Author body contains system ownership metadata.");
  }
}

async function verifyImplementationSnapshot(repository, current, input, pre) {
  if (input.projectId !== current.project.projectId)
    fail("project_mismatch", "Implementation input belongs to another project.");
  const spaces = validateSpaceIndex(current), technical = spaces.implementation;
  if (current.schemaVersion !== pre.sourceSchemaVersion || (current.project.schemaEpoch || 1) !== pre.schemaEpoch || technical.semanticRevision !== pre.implementationSemanticRevision) fail("revision_conflict", "Implementation plan is stale.");
  if (input.implementation.semanticRevision !== technical.semanticRevision || input.implementation.capsules.length !== technical.capsuleIds.length) fail("revision_conflict", "Technical input set is stale.");
  const currentDocuments = await repository.loadDocuments(current);
  const versionById = new Map(input.implementation.capsules.map(item => [item.capsuleId, item]));
  if (versionById.size !== technical.capsuleIds.length) fail("validation_failed", "Technical input contains duplicate targets.");
  const bodyDigests = new Map();
  for (const id of technical.capsuleIds) {
    const expected = versionById.get(id), summary = current.capsules[id], document = currentDocuments.entries[`${id}:capsule-doc-technical`];
    if (!expected || !summary || !document || expected.objectVersion !== summary.objectVersion || expected.documentDigest !== document.sha256) fail("revision_conflict", "Technical object or document changed.");
    const bytes = await repository.readBytes(summary.path, MAX_BODY_BYTES), digest = sha256(bytes);
    if (digest !== expected.bodyDigest) fail("revision_conflict", "Technical body changed.");
    const body = JSON.parse(bytes.toString("utf8"));
    validateCapsuleBody(body, {id, objectVersion: summary.objectVersion, title: summary.title, type: summary.type, category: summary.category});
    if (validateTechnicalCapsuleBody(body).mechanismId !== expected.mechanismId) fail("revision_conflict", "Technical identity changed.");
    bodyDigests.set(id, digest);
  }
  const semanticGroups = [];
  for (const id of technical.groupIds) {
    const group = current.groups[id];
    semanticGroups.push({id, title: group.title, objectVersion: group.objectVersion, parentGroupIds: [...group.parentGroupIds].sort(), bodyDigest: sha256(await repository.readBytes(group.path, MAX_BODY_BYTES))});
  }
  const semanticConnections = [...current.connections, ...current.groupConnections].filter(item => technical.connectionIds.includes(item.id)).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  if (input.implementation.groupsDigest !== canonicalDigest(semanticGroups) || input.implementation.connectionsDigest !== canonicalDigest(semanticConnections)) fail("revision_conflict", "Technical graph changed.");
  return {spaces, technical, currentDocuments, versionById, bodyDigests};
}

async function verifyImplementationRemovals(repository, current, documents, input, plan, sessionId, removeEvidence) {
  const removals = plan.operations.filter(operation => operation.action === "REMOVE" &&
    operation.mutations[0]?.removeReason === "mechanism_absent");
  if (!removals.length) return;
  const removedLinks = new Set(plan.operations.flatMap(operation => operation.mutations || [])
    .filter(mutation => mutation.kind === "remove-connection").map(mutation => mutation.connectionId));
  if (!Array.isArray(input.code?.inventory) || !Array.isArray(input.code?.readInputs) || !Array.isArray(input.code?.diagnostics) ||
    !sameJson(removeEvidence.outline.globalDiagnostics, plan.diagnostics)) fail("validation_failed", "Removal outline or source manifest is invalid.");
  const expectedLocalIds = removeEvidence.outline.mechanisms.map(item => item.localId).sort();
  const plannedLocalIds = plan.operations.map(item => item.localMechanismId).filter(Boolean).sort();
  if (!sameJson(expectedLocalIds, plannedLocalIds)) fail("validation_failed", "Removal outline is not covered by the plan.");
  const readInputs = new Map(input.code.readInputs.map(item => [item.path, item]));
  const texts = new Map();
  for (const row of removeEvidence.readTexts) {
    if (!isObject(row) || Object.keys(row).length !== 2 || typeof row.path !== "string" || typeof row.text !== "string") fail("validation_failed", "Removal source excerpt is invalid.");
    normalizedPath(row.path);
    if (texts.has(row.path) || readInputs.get(row.path)?.excerptDigest !== sha256(Buffer.from(row.text, "utf8"))) fail("validation_failed", "Removal source excerpt differs from the input manifest.");
    texts.set(row.path, row.text);
  }
  const priorPaths = new Set();
  const source = {inventory: input.code.inventory, readInputs: input.code.readInputs,
    diagnostics: input.code.diagnostics, denied: [], redactedTexts: texts};
  for (const operation of removals) {
    const id = operation.targetCapsuleId, summary = current.capsules[id];
    if (!current.spaces.implementation.capsuleIds.includes(id) || !summary ||
      [...current.connections, ...current.groupConnections].some(link =>
        (link.from.id === id || link.to.id === id) && !removedLinks.has(link.id)))
      fail("validation_failed", "Removal target has dependent graph objects.");
    const body = (await repository.readBody("capsule", id, current)).body;
    const document = documents.entries[`${id}:capsule-doc-technical`];
    if (!document || document.locator.kind !== "managed") fail("validation_failed", "Removal document is unavailable.");
    const bytes = await repository.readBytes(document.locator.relativePath, MAX_CAPSULE_DOCUMENT_BYTES);
    if (sha256(bytes) !== document.sha256) fail("validation_failed", "Removal document hash changed.");
    const prior = {capsuleId: id, mechanismId: operation.mechanismId, ...priorFields(body, bytes.toString("utf8"))};
    if (!sameJson(operation.evidence, prior.metadata.evidenceRefs)) fail("validation_failed", "Removal evidence differs from the prior target.");
    for (const ref of prior.metadata.evidenceRefs) priorPaths.add(ref.path);
    const decision = removeEvidence.decisions[id];
    const expectedKey = `presence_${sha256(`${sessionId}\0${id}`).slice(0, 24)}`;
    if (!isObject(decision) || Object.keys(decision).length !== 2 || decision.candidateKey !== expectedKey || !Array.isArray(decision.presencePasses)) fail("validation_failed", "Removal decision is incomplete.");
    const assessment = assessAbsentMechanism({command: plan.command, prior, outline: removeEvidence.outline,
      codeSnapshot: source, candidateKey: expectedKey, presencePasses: decision.presencePasses});
    if (!assessment.removeAllowed) fail("validation_failed", "Removal proof is insufficient.");
  }
  if (!sameJson([...texts.keys()].sort(), [...priorPaths].sort())) fail("validation_failed", "Removal source excerpt set is incomplete.");
}

function documentEntry(capsuleId, asset, locator, updatedAt, previous = null) {
  const attachmentId = validateEntityId(String(asset?.id || ""), "attachment ID");
  const metadata = isObject(previous?.metadata) ? cloneJson(previous.metadata) : {};
  if (isObject(asset?.originalSource)) metadata.originalSource = cloneJson(asset.originalSource);
  if (asset?.documentId) metadata.documentId = String(asset.documentId);
  return {
    capsuleId,
    attachmentId,
    status: asset?.available === false ? "unavailable" : "available",
    locator: cloneJson(locator),
    updatedAt,
    ...(asset?.name ? {displayName: String(asset.name)} : previous?.displayName ? {displayName: previous.displayName} : {}),
    ...(asset?.relativePath ? {logicalPath: String(asset.relativePath).replace(/\\/gu, "/")} : previous?.logicalPath ? {logicalPath: previous.logicalPath} : {}),
    ...(Number.isFinite(Number(asset?.size)) ? {bytes: Number(asset.size)} : Number.isFinite(Number(previous?.bytes)) ? {bytes: Number(previous.bytes)} : {}),
    ...(/^[a-f0-9]{64}$/u.test(String(asset?.sha256 || "")) ? {sha256: String(asset.sha256)} : previous?.sha256 ? {sha256: previous.sha256} : {}),
    ...(Number.isFinite(Number(asset?.lastModifiedMs ?? asset?.lastModified)) ? {lastModifiedMs: Number(asset.lastModifiedMs ?? asset.lastModified)} : Number.isFinite(Number(previous?.lastModifiedMs)) ? {lastModifiedMs: Number(previous.lastModifiedMs)} : {}),
    ...(Object.keys(metadata).length ? {metadata} : {})
  };
}

function sourceForLocator(locator) {
  if (locator.kind === "external") return {location: "external", path: locator.absolutePath};
  if (locator.kind === "project") return {location: "project", path: locator.relativePath};
  if (locator.kind === "managed") return {location: "canvas-managed", path: locator.relativePath};
  return {location: "blob", path: locator.relativePath, sha256: locator.sha256};
}

async function ensureNoLink(root, absolute) {
  const relative = path.relative(root, absolute);
  let current = root;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const stat = await fs.lstat(current).catch(error => error?.code === "ENOENT" ? null : Promise.reject(error));
    if (stat?.isSymbolicLink()) fail("validation_failed", "Canonical path traverses a symbolic link.");
  }
}

function processIsAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code === "EPERM"; }
}

function delay(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

class CanvasRepository {
  constructor({storeRoot, clock = timestamp, randomId = crypto.randomUUID, telemetry = null, lockOptions = null} = {}) {
    if (!storeRoot || !path.isAbsolute(storeRoot)) throw new TypeError("CanvasRepository requires an absolute storeRoot.");
    this.storeRoot = path.resolve(storeRoot);
    this.canvasRoot = path.join(this.storeRoot, "canvas");
    this.indexPath = path.join(this.canvasRoot, "index.json");
    this.transactionsRoot = path.join(this.canvasRoot, "transactions");
    this.lockPath = path.join(this.transactionsRoot, "project.lock");
    this.modernLockPath = path.join(this.transactionsRoot, "project.lock.v2");
    this.clock = clock;
    this.randomId = randomId;
    this.telemetry = typeof telemetry === "function" ? telemetry : () => {};
    this.lockOptions = {
      stale: Math.max(2_000, Number(lockOptions?.stale) || LOCK_STALE_MS),
      update: Math.max(1_000, Number(lockOptions?.update) || LOCK_UPDATE_MS),
      retries: lockOptions?.retries ?? LOCK_RETRIES
    };
    this.indexCache = null;
    this.projectionCache = null;
  }

  absolute(relativePath) {
    validateRelativePath(relativePath);
    const absolute = path.resolve(this.storeRoot, ...relativePath.split("/"));
    if (absolute !== this.storeRoot && !absolute.startsWith(`${this.storeRoot}${path.sep}`)) fail("validation_failed", "Canonical path escapes the project store.");
    return absolute;
  }

  async readJson(relativeOrAbsolute, maxBytes) {
    const absolute = path.isAbsolute(relativeOrAbsolute) ? relativeOrAbsolute : this.absolute(relativeOrAbsolute);
    await ensureNoLink(this.storeRoot, absolute);
    const stat = await fs.stat(absolute).catch(error => error?.code === "ENOENT" ? null : Promise.reject(error));
    if (!stat?.isFile()) fail("entity_unavailable", "Canonical object is unavailable.");
    if (stat.size > maxBytes) fail("resource_limit_exceeded", "Canonical JSON file exceeds the supported size limit.");
    let value;
    try { value = JSON.parse(await fs.readFile(absolute, "utf8")); }
    catch (_) { fail("validation_failed", "Canonical JSON file is invalid."); }
    validateJsonValue(value);
    return value;
  }

  async readBytes(relativeOrAbsolute, maxBytes = MAX_CAPSULE_DOCUMENT_BYTES) {
    const absolute = path.isAbsolute(relativeOrAbsolute) ? relativeOrAbsolute : this.absolute(relativeOrAbsolute);
    await ensureNoLink(this.storeRoot, absolute);
    const stat = await fs.lstat(absolute).catch(error => error?.code === "ENOENT" ? null : Promise.reject(error));
    if (!stat?.isFile() || stat.isSymbolicLink()) fail("entity_unavailable", "Capsule document is unavailable.");
    if (stat.size > maxBytes) fail("resource_limit_exceeded", "Capsule document exceeds the supported size limit.");
    return fs.readFile(absolute);
  }

  async writeDurableExclusive(absolute, value) {
    const data = Buffer.isBuffer(value) ? value : jsonBytes(value);
    await fs.mkdir(path.dirname(absolute), {recursive: true});
    await ensureNoLink(this.storeRoot, path.dirname(absolute));
    let handle;
    try {
      handle = await fs.open(absolute, "wx");
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle?.close().catch(() => {});
    }
    const readback = await fs.readFile(absolute);
    if (sha256(readback) !== sha256(data)) fail("io_error", "Canonical file readback verification failed.");
    return {bytes: data.length, sha256: sha256(data)};
  }

  async replaceIndex(temporary) {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try { await fs.rename(temporary, this.indexPath); return; }
      catch (error) {
        if (!(process.platform === "win32" && ["EACCES", "EBUSY", "EPERM"].includes(error?.code)) || attempt === 7) throw error;
        await new Promise(resolve => setTimeout(resolve, 15 * (2 ** attempt)));
      }
    }
  }

  async writeDurableReplace(absolute, value) {
    const temporary = `${absolute}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    await this.writeDurableExclusive(temporary, value);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try { await fs.rename(temporary, absolute); return; }
      catch (error) {
        if (!(process.platform === "win32" && ["EACCES", "EBUSY", "EPERM"].includes(error?.code)) || attempt === 7) throw error;
        await new Promise(resolve => setTimeout(resolve, 15 * (2 ** attempt)));
      }
    }
  }

  async loadIndex() {
    const stat = await fs.stat(this.indexPath, {bigint: true}).catch(error => error?.code === "ENOENT" ? null : Promise.reject(error));
    if (!stat?.isFile()) fail("canonical_store_missing", "Addressed Canvas store is not initialized.");
    const cacheKey = `${stat.size}:${stat.mtimeNs}`;
    if (this.indexCache?.key === cacheKey) return this.indexCache.index;
    const index = await this.readJson(this.indexPath, MAX_INDEX_BYTES);
    const validated = freezeDeep(index.schemaVersion === 2 ? (validateSpaceIndex(index), index) : validateIndex(index));
    this.indexCache = {key: cacheKey, index: validated};
    this.projectionCache = null;
    this.projectionFor(validated);
    return validated;
  }

  async loadDocuments(index) {
    const value = await this.readJson(index.documents.indexPath, MAX_INDEX_BYTES);
    const raw = await fs.readFile(this.absolute(index.documents.indexPath));
    if (sha256(raw) !== index.documents.indexSha256) fail("validation_failed", "Documents index hash does not match Canvas index.");
    return validateDocumentIndex(value, index);
  }

  async readSpaces() {
    // A legacy project is projected in memory; opening this view never migrates it.
    return cloneJson(validateSpaceIndex(await this.loadIndex()));
  }

  async implementationProjection() {
    const index = await this.loadIndex(), spaces = validateSpaceIndex(index), space = spaces.implementation;
    if (space.lifecycle === "absent") return {spaceId: "implementation", lifecycle: "absent", semanticRevision: 0,
      layoutRevision: 0, viewport: cloneJson(space.viewport), capsules: [], groups: [], connections: []};
    const documents = await this.loadDocuments(index), capsules = [];
    for (const id of space.capsuleIds) {
      const summary = index.capsules[id], {body} = await this.readBody("capsule", id, index);
      const metadata = validateTechnicalCapsuleBody(body);
      const document = documents.entries[`${id}:capsule-doc-technical`];
      if (!document || document.status !== "available" || !/^[a-f0-9]{64}$/u.test(document.sha256)) fail("validation_failed", "Technical document binding is unavailable.");
      capsules.push({id, title: metadata.displayTitle, mechanismId: metadata.mechanismId,
        position: cloneJson(summary.position), groupIds: cloneJson(summary.groupIds), documentSha256: document.sha256});
    }
    const groups = space.groupIds.map(id => {
      const group = index.groups[id];
      return {id, title: group.title, position: cloneJson(group.position), size: cloneJson(group.size), parentGroupIds: cloneJson(group.parentGroupIds)};
    });
    const connectionIds = new Set(space.connectionIds);
    const connections = index.connections.filter(item => connectionIds.has(item.id)).map(item => ({
      id: item.id, from: cloneJson(item.from), to: cloneJson(item.to), ...(item.label !== undefined ? {label: item.label} : {})
    }));
    return {spaceId: "implementation", lifecycle: "ready", semanticRevision: space.semanticRevision,
      layoutRevision: space.layoutRevision, viewport: cloneJson(space.viewport), capsules, groups, connections};
  }

  async readImplementationVerification(index = null) {
    const current = index || await this.loadIndex();
    const revision = validateSpaceIndex(current).implementation.semanticRevision;
    if (!revision) return null;
    return this.readJson(`implementation-map/verification/${revision}.json`, MAX_INDEX_BYTES)
      .catch(error => error?.code === "entity_unavailable" ? null : Promise.reject(error));
  }

  async implementationProjectionPage({kind, offset = 0, limit = 50, expectedSemanticRevision = null, expectedLayoutRevision = null,
    expectedProjectId = null} = {}) {
    if (!["capsules", "groups", "connections"].includes(kind) || !Number.isSafeInteger(offset) || offset < 0 ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
      (expectedSemanticRevision !== null && (!Number.isSafeInteger(expectedSemanticRevision) || expectedSemanticRevision < 0)) ||
      (expectedLayoutRevision !== null && (!Number.isSafeInteger(expectedLayoutRevision) || expectedLayoutRevision < 0)) ||
      (offset > 0 && (expectedSemanticRevision === null || expectedLayoutRevision === null)) ||
      (expectedProjectId !== null && (typeof expectedProjectId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(expectedProjectId))))
      fail("validation_failed", "Technical projection page request is invalid.");
    const index = await this.loadIndex();
    if (expectedProjectId !== null && index.project.projectId !== expectedProjectId)
      fail("project_mismatch", "Technical projection belongs to another project.");
    const space = validateSpaceIndex(index).implementation;
    if (expectedSemanticRevision !== null && expectedSemanticRevision !== space.semanticRevision ||
      expectedLayoutRevision !== null && expectedLayoutRevision !== space.layoutRevision)
      fail("revision_conflict", "Technical projection changed during pagination.");
    const ids = kind === "capsules" ? space.capsuleIds : kind === "groups" ? space.groupIds : space.connectionIds;
    const selected = ids.slice(offset, offset + limit);
    let items;
    if (kind === "capsules") {
      const documents = selected.length ? await this.loadDocuments(index) : null;
      items = [];
      for (const id of selected) {
        const summary = index.capsules[id], {body} = await this.readBody("capsule", id, index);
        const metadata = validateTechnicalCapsuleBody(body);
        const document = documents.entries[`${id}:capsule-doc-technical`];
        if (!document || document.status !== "available" || !/^[a-f0-9]{64}$/u.test(document.sha256))
          fail("validation_failed", "Technical document binding is unavailable.");
        items.push({id, title: metadata.displayTitle, mechanismId: metadata.mechanismId,
          position: cloneJson(summary.position), groupIds: cloneJson(summary.groupIds), documentSha256: document.sha256});
      }
    } else if (kind === "groups") items = selected.map(id => {
      const group = index.groups[id];
      return {id, title: group.title, position: cloneJson(group.position), size: cloneJson(group.size),
        parentGroupIds: cloneJson(group.parentGroupIds)};
    });
    else {
      const links = new Map([...index.connections, ...index.groupConnections].map(item => [item.id, item]));
      items = selected.map(id => {
        const link = links.get(id);
        if (!link) fail("validation_failed", "Technical connection is unavailable.");
        return {id, from: cloneJson(link.from), to: cloneJson(link.to), ...(link.label !== undefined ? {label: link.label} : {})};
      });
    }
    const result = {spaceId: "implementation", lifecycle: space.lifecycle, projectRevision: index.project.revision,
      implementationDigest: space.certificate?.implementationDigest || null,
      semanticRevision: space.semanticRevision, layoutRevision: space.layoutRevision, kind, items, total: ids.length,
      nextOffset: offset + selected.length < ids.length ? offset + selected.length : null};
    if (Buffer.byteLength(JSON.stringify(result), "utf8") > 1024 * 1024) fail("resource_limit_exceeded", "Technical projection page exceeds IPC limit.");
    return result;
  }

  async validateStore() {
    const index = await this.loadIndex(), documents = await this.loadDocuments(index), attachmentKeys = new Set();
    const spaces = validateSpaceIndex(index), mechanismIds = new Set();
    const collectAttachments = (body,ownerId=body.id) => {
      for (const attachment of body.content.attachments || []) attachmentKeys.add(`${ownerId}:${attachment.id}`);
    };
    for (const [id, summary] of Object.entries(index.capsules)) {
      const absolute = this.absolute(summary.path), stat = await fs.lstat(absolute);
      if (!stat.isFile() || stat.isSymbolicLink()) fail("validation_failed", "Capsule body is not a regular immutable file.");
      const body = await this.readJson(summary.path, MAX_BODY_BYTES); validateCapsuleBody(body, {id, objectVersion: summary.objectVersion, title: summary.title, type: summary.type, category: summary.category}); assertBodySpace(spaces, "capsule", id, body); collectAttachments(body);
      if (spaces.implementation.capsuleIds.includes(id)) {
        const mechanismId = body.content.implementationMap.mechanismId;
        if (mechanismIds.has(mechanismId)) fail("ownership_violation", "Duplicate technical mechanism identity.");
        mechanismIds.add(mechanismId);
        const markdown = await this.readCapsuleDocument(id, "technical");
        assertTechnicalHeading(body.content.implementationMap.displayTitle, markdown.content);
        if (body.content.implementationMap.schemaVersion === 1 &&
            !["## Назначение", "## Поведение", "## Границы", "## Основания в коде"].every(heading => markdown.content.includes(`\n${heading}\n`)))
          fail("validation_failed", "Technical document is missing a required section.");
      }
    }
    for (const [id, summary] of Object.entries(index.groups)) {
      const absolute = this.absolute(summary.path), stat = await fs.lstat(absolute);
      if (!stat.isFile() || stat.isSymbolicLink()) fail("validation_failed", "Group body is not a regular immutable file.");
      const body = await this.readJson(summary.path, MAX_BODY_BYTES); validateGroupBody(body, {id, objectVersion: summary.objectVersion, title: summary.title}); assertBodySpace(spaces, "group", id, body);
    }
    for (const ref of index.trashRefs) {
      if (ref.path !== trashPath(ref.entryId)) fail("validation_failed", "Trash path does not match its entry ID.");
      const absolute = this.absolute(ref.path), stat = await fs.lstat(absolute);
      if (!stat.isFile() || stat.isSymbolicLink()) fail("validation_failed", "Trash entry is not a regular immutable file.");
      const entry = await this.readJson(ref.path, MAX_BODY_BYTES); validateTrashEntry(entry, ref);
      if (entry.body.content.title !== ref.title) fail("validation_failed", "Trash title does not match its catalog reference.");
      if (entry.entityKind === "capsule") {const owner=Object.keys(documents.entries).some(key=>key.startsWith(`${ref.entryId}:`))?ref.entryId:entry.body.id;collectAttachments(entry.body,owner);}
    }
    for (const key of attachmentKeys) if (!documents.entries[key]) fail("validation_failed", "Attachment metadata has no resolver binding.");
    for (const key of Object.keys(documents.entries)) if (!attachmentKeys.has(key)) fail("validation_failed", "Resolver binding has no attachment metadata.");
    return {index, documents, counts: {capsules: Object.keys(index.capsules).length, groups: Object.keys(index.groups).length, trash: index.trashRefs.length, documents: Object.keys(documents.entries).length}};
  }

  async initializeFromSnapshot(snapshot, project = {}) {
    const operation = async () => {
      if (await fs.stat(this.indexPath).then(() => true).catch(error => error?.code === "ENOENT" ? false : Promise.reject(error))) fail("command_conflict", "Addressed Canvas store already exists.");
      const createdAt = this.clock();
      const revision = 0;
      const groups = {};
      const capsules = {};
      const bodies = [];
      const documentEntries = {};
      const layouts = (snapshot?.layouts || []).filter(item => item?.layoutKind === "group" || item?.isGroup);
      for (const group of layouts) {
        const id = validateEntityId(String(group.id || ""));
        if (groups[id]) fail("validation_failed", "Duplicate group ID.");
        const body = {format: "vsc.canvas.group", schemaVersion: 1, kind: "group", id, objectVersion: 1, content: groupContent(group)};
        validateGroupBody(body);
        const relative = bodyPath("group", id, 1);
        const parentGroupIds = uniqueStrings(group.parentGroupIds || (group.parentGroupId ? [group.parentGroupId] : []));
        groups[id] = {
          path: relative,
          title: body.content.title,
          objectVersion: 1,
          position: {x: number(group.x, 0), y: number(group.y, 0)},
          size: {width: Math.max(1, number(group.width, 620)), height: Math.max(1, number(group.height, 380))},
          appearance: isObject(group.appearance) ? cloneJson(group.appearance) : {
            ...(own(group, "color") ? {color: cloneJson(group.color)} : {}),
            ...(own(group, "fillColor") ? {fillColor: cloneJson(group.fillColor)} : {}),
            ...(own(group, "backgroundOpacity") ? {backgroundOpacity: cloneJson(group.backgroundOpacity)} : {}),
            ...(own(group, "textScale") ? {textScale: cloneJson(group.textScale)} : {})
          },
          lockElements: Boolean(group.lockElements),
          parentGroupIds,
          ...(group.visualParentGroupId !== undefined ? {visualParentGroupId: group.visualParentGroupId || null} : parentGroupIds.length === 1 ? {visualParentGroupId: parentGroupIds[0]} : {})
        };
        bodies.push([relative, body]);
      }
      const membership = new Map();
      for (const group of layouts) for (const memberId of group.memberIds || []) {
        const values = membership.get(String(memberId)) || [];
        values.push(String(group.id)); membership.set(String(memberId), values);
      }
      for (const node of snapshot?.nodes || []) {
        const id = validateEntityId(String(node.id || ""));
        if (capsules[id]) fail("validation_failed", "Duplicate capsule ID.");
        const content = capsuleContent(node);
        const body = {format: "vsc.canvas.capsule", schemaVersion: 1, kind: "capsule", id, objectVersion: 1, content};
        validateCapsuleBody(body);
        const relative = bodyPath("capsule", id, 1);
        const groupIds = uniqueStrings(node.groupIds || membership.get(id) || []);
        capsules[id] = {
          path: relative,
          title: content.title,
          type: content.type,
          category: content.category,
          objectVersion: 1,
          position: {x: number(node.x, 0), y: number(node.y, 0)},
          groupIds,
          ...(node.visualParentGroupId !== undefined ? {visualParentGroupId: node.visualParentGroupId || null} : groupIds.length === 1 ? {visualParentGroupId: groupIds[0]} : {})
        };
        bodies.push([relative, body]);
        for (const asset of node.attachments || []) {
          const attachmentId = validateEntityId(String(asset?.id || ""), "attachment ID");
          const sourceLocator = attachmentLocator(asset), locator = sourceLocator || unavailableAttachmentLocator(id, attachmentId);
          const key = `${id}:${attachmentId}`;
          if (documentEntries[key]) fail("validation_failed", "Duplicate attachment binding.");
          documentEntries[key] = documentEntry(id, sourceLocator ? asset : {...asset, available: false}, locator, createdAt);
        }
      }
      const documentsPath = `documents/indexes/${revision}.json`;
      const documents = {format: "vsc.documents.index", schemaVersion: 1, projectId: String(project.projectId || "project"), revision, createdAt, entries: documentEntries};
      const documentHash = sha256(jsonBytes(documents));
      const index = {
        format: "vsc.canvas.index",
        schemaVersion: 1,
        project: {
          projectId: String(project.projectId || "project"),
          projectUuid: String(project.projectUuid || this.randomId()),
          revision,
          createdAt,
          updatedAt: createdAt
        },
        canvas: {
          width: Math.max(1, number(snapshot?.canvas?.width, 3300)),
          height: Math.max(1, number(snapshot?.canvas?.height, 2300)),
          zoom: Math.max(Number.EPSILON, number(snapshot?.canvas?.zoom, 1)),
          panX: number(snapshot?.canvas?.panX, 0),
          panY: number(snapshot?.canvas?.panY, 0)
        },
        capsules,
        groups,
        connections: (snapshot?.connections || []).map(item => normalizeConnection(item, "capsule")),
        groupConnections: (snapshot?.groupConnections || []).map(item => normalizeConnection(item, "group")),
        trashRefs: [],
        documents: {indexPath: documentsPath, indexSha256: documentHash, revision},
        projectData: projectData(snapshot)
      };
      validateIndex(index);
      validateDocumentIndex(documents, index);
      await fs.mkdir(this.transactionsRoot, {recursive: true});
      for (const [relative, body] of bodies) await this.writeDurableExclusive(this.absolute(relative), body);
      await this.writeDurableExclusive(this.absolute(documentsPath), documents);
      await this.writeDurableExclusive(this.indexPath, index);
      return {revision, capsules: Object.keys(capsules).length, groups: Object.keys(groups).length};
    };
    return this.queue(operation);
  }

  queue(operation) {
    const key = this.storeRoot.toLocaleLowerCase("en-US");
    const previous = queues.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    const tracked = next.finally(() => { if (queues.get(key) === tracked) queues.delete(key); });
    queues.set(key, tracked);
    return tracked;
  }

  receiptPath(commandId) {
    return path.join(this.transactionsRoot, "receipts", `${sha256(commandId)}.json`);
  }

  async readReceipt(commandId, fingerprint) {
    const file = this.receiptPath(commandId);
    const receipt = await fs.readFile(file, "utf8").then(JSON.parse).catch(error => error?.code === "ENOENT" ? null : Promise.reject(error));
    if (!receipt) return null;
    if (receipt.commandId !== commandId || receipt.fingerprint !== fingerprint) fail("command_conflict", "commandId was already used for a different command.");
    if (receipt.state === "committed") return cloneJson(receipt.result);
    if (receipt.state !== "prepared") fail("validation_failed", "Command receipt state is invalid.");
    const index = await this.loadIndex(), currentHash = sha256(jsonBytes(index));
    if (currentHash === receipt.targetIndexSha256) return cloneJson(receipt.result);
    if (index.project.revision === receipt.baseRevision) return null;
    fail("store_read_only", "Prepared command cannot be reconciled with the active Canvas revision.");
  }

  async resolvePreparedReceipt(file, receipt, currentIndex = null) {
    const index = currentIndex || await this.loadIndex();
    const currentHash = sha256(jsonBytes(index));
    if (currentHash === receipt.targetIndexSha256) {
      const committed = {...receipt, state: "committed", committedAt: this.clock()};
      await this.writeDurableReplace(file, committed);
      for(const item of receipt.prepared||[])if(item.backupPath)await fs.rm(this.absolute(item.backupPath),{force:true}).catch(()=>{});
      return cloneJson(receipt.result);
    }
    if (index.project.revision !== receipt.baseRevision) fail("store_read_only", "Prepared command cannot be reconciled with the active Canvas revision.");
    for (const item of receipt.prepared || []) {
      const absolute = this.absolute(item.path);
      const bytes = await fs.readFile(absolute).catch(error => error?.code === "ENOENT" ? null : Promise.reject(error));
      if(item.mode==="replace"){
        const backup=item.backupPath?await fs.readFile(this.absolute(item.backupPath)).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error)):null,currentDigest=bytes&&sha256(bytes);
        if(currentDigest===item.sha256&&backup&&sha256(backup)===item.previousSha256)await this.writeDurableReplace(absolute,backup);
        else if(currentDigest!==item.previousSha256)fail("store_read_only","Prepared document replacement is ambiguous.");
        if(item.backupPath)await fs.rm(this.absolute(item.backupPath),{force:true});
        continue;
      }
      if(item.mode==="delete"){
        const backup=item.backupPath?await fs.readFile(this.absolute(item.backupPath)).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error)):null,currentDigest=bytes&&sha256(bytes);
        if(bytes===null&&backup&&sha256(backup)===item.previousSha256)await this.writeDurableReplace(absolute,backup);
        else if(currentDigest!==item.previousSha256)fail("store_read_only","Prepared document deletion is ambiguous.");
        if(item.backupPath)await fs.rm(this.absolute(item.backupPath),{force:true});
        continue;
      }
      if (bytes === null) continue;
      if (sha256(bytes) !== item.sha256) fail("store_read_only", "Prepared object hash is ambiguous.");
      await fs.rm(absolute, {force: true});
    }
    await fs.rm(file, {force: true});
    return null;
  }

  async recoverPreparedReceipts(currentIndex) {
    const directory = path.join(this.transactionsRoot, "receipts");
    const entries = await fs.readdir(directory, {withFileTypes: true}).catch(error => error?.code === "ENOENT" ? [] : Promise.reject(error));
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const file = path.join(directory, entry.name);
      const receipt = await fs.readFile(file, "utf8").then(JSON.parse);
      if (receipt?.state === "prepared") await this.resolvePreparedReceipt(file, receipt, currentIndex);
    }
  }

  assertWriteAuthorization(authorization) {
    const mode = String(authorization?.mode || authorization?.accessMode || "none");
    if (!["workspaceWrite", "fullAccess"].includes(mode)) fail("permission_denied", "Canvas write permission is required.");
  }

  async readLegacyLock() {
    return fs.readFile(this.lockPath, "utf8").then(JSON.parse).catch(error => {
      if (error?.code === "ENOENT") return null;
      if (error instanceof SyntaxError) return {invalid: true};
      throw error;
    });
  }

  async recoverLegacyLock() {
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const owner = await this.readLegacyLock();
      if (!owner) return null;
      const info = await fs.stat(this.lockPath).catch(error => error?.code === "ENOENT" ? null : Promise.reject(error));
      if (!info) continue;
      const ageMs = Math.max(0, Date.now() - info.mtimeMs);
      const ownedHere = owner?.pid === process.pid && activeLockTokens.has(owner?.token);
      const alive = !owner?.invalid && processIsAlive(owner?.pid);
      if (ownedHere || alive || (owner?.invalid && ageMs < this.lockOptions.stale)) {
        if (attempt === 39) fail("store_locked", "Canvas store is being saved by another writer.", {retryable: true, ownerPid: owner?.pid || null, acquiredAt: owner?.acquiredAt || null});
        await delay(Math.min(500, 40 * (attempt + 1)));
        continue;
      }
      const quarantine = path.join(this.transactionsRoot, `project.lock.stale-${this.randomId()}.json`);
      try {
        await fs.rename(this.lockPath, quarantine);
        await fs.rm(quarantine, {force: true});
        this.telemetry({operation: "canvas_lock_recovery", outcome: "success", ownerPid: owner?.pid || null, acquiredAt: owner?.acquiredAt || null});
        return owner;
      } catch (error) {
        if (["ENOENT", "EEXIST", "EPERM", "EBUSY"].includes(error?.code)) {
          await delay(40);
          continue;
        }
        throw error;
      }
    }
    fail("store_locked", "Canvas store lock could not be recovered.", {retryable: true});
  }

  async expireModernLockAfterDeadOwner(owner) {
    if (owner?.format !== "vsc.canvas.writer-lock" || owner?.schemaVersion !== 2) return;
    const staleTime = new Date(Date.now() - this.lockOptions.stale - 1_000);
    await fs.utimes(this.modernLockPath, staleTime, staleTime).catch(error => {
      if (!["ENOENT", "ENOTDIR"].includes(error?.code)) throw error;
    });
  }

  assertLockHealthy(lock) {
    if (lock?.compromisedError) fail("store_locked", "Canvas write lock was lost before publication.", {retryable: true, cause: lock.compromisedError});
  }

  async acquireLock(transactionId) {
    await fs.mkdir(this.transactionsRoot, {recursive: true});
    const token = crypto.randomBytes(18).toString("hex");
    const value = {format: "vsc.canvas.writer-lock", schemaVersion: 2, token, transactionId, pid: process.pid, acquiredAt: this.clock()};
    const state = {...value, release: null, compromisedError: null};
    let release;
    try {
      const recoveredOwner = await this.recoverLegacyLock();
      await this.expireModernLockAfterDeadOwner(recoveredOwner);
      release = await properLockfile.lock(this.storeRoot, {
        realpath: false,
        lockfilePath: this.modernLockPath,
        stale: this.lockOptions.stale,
        update: this.lockOptions.update,
        retries: this.lockOptions.retries,
        onCompromised: error => {
          state.compromisedError = error;
          this.telemetry({operation: "canvas_lock_heartbeat", outcome: "compromised", errorCode: error?.code || "unknown"});
        }
      });
      // An older executable may have raced us between the compatibility check
      // and the v2 mkdir. Holding the v2 lock makes this second check safe for
      // every current writer, while the legacy marker keeps older writers out.
      await this.recoverLegacyLock();
      let handle;
      try {
        handle = await fs.open(this.lockPath, "wx");
        await handle.writeFile(jsonBytes(value)); await handle.sync();
      } finally { await handle?.close().catch(() => {}); }
      state.release = release;
      activeLockTokens.add(token);
      return state;
    } catch (error) {
      if (release) await release().catch(() => {});
      if (["ELOCKED", "EEXIST"].includes(error?.code)) fail("store_locked", "Canvas store is being saved by another writer.", {retryable: true});
      throw error;
    }
  }

  async releaseLock(lock) {
    activeLockTokens.delete(lock?.token);
    let compatibilityError = null;
    try {
      const current = await this.readLegacyLock().catch(() => null);
      if (current?.token === lock?.token) await fs.rm(this.lockPath, {force: true, maxRetries: 6, retryDelay: 40});
    } catch (error) { compatibilityError = error; }
    try {
      if (typeof lock?.release === "function") await lock.release();
    } catch (error) {
      if (error?.code !== "ERELEASED") throw error;
    }
    if (compatibilityError) throw compatibilityError;
  }

  async commit(command, mutate) {
    const commandId = validateEntityId(String(command.commandId || ""), "commandId");
    if (!Number.isInteger(command.baseRevision) || command.baseRevision < 0) fail("validation_failed", "baseRevision is required.");
    this.assertWriteAuthorization(command.authorization);
    const fingerprint = sha256(JSON.stringify({operation: command.operation, input: command.fingerprint || null}));
    const prior = await this.readReceipt(commandId, fingerprint);
    if (prior) return prior;
    return this.queue(async () => {
      const repeated = await this.readReceipt(commandId, fingerprint);
      if (repeated) return repeated;
      const transactionId = `tx-${this.randomId()}`;
      const incidentId = `incident-${this.randomId()}`;
      const started = Date.now();
      let lock;
      try {
        lock = await this.acquireLock(transactionId);
        const current = await this.loadIndex();
        await this.recoverPreparedReceipts(current);
        if (!command[SYSTEM_WRITE] && current.project.revision !== command.baseRevision && !(current.schemaVersion === 2 && command.baseRevision >= current.spaces.ideas.revision && command.baseRevision < current.project.revision && command.operation !== "apply_legacy_snapshot")) fail("revision_conflict", "Canvas revision is stale.", {retryable: true, currentRevision: current.project.revision});
        const documents = await this.loadDocuments(current);
        const candidate = cloneJson(current);
        const candidateDocuments = cloneJson(documents);
        const files = [];
        const context = {
          index: candidate,
          documents: candidateDocuments,
          addFile: (relative, value) => files.push({path:relative,value:cloneJson(value),raw:false,replace:false}),
          addRawFile: (relative, value, options={}) => {
            const data=Buffer.isBuffer(value)?Buffer.from(value):Buffer.from(String(value),"utf8");
            if(data.length>MAX_CAPSULE_DOCUMENT_BYTES)fail("resource_limit_exceeded","Capsule document exceeds the supported size limit.");
            files.push({path:relative,value:data,raw:true,replace:Boolean(options.replace),expectedSha256:options.expectedSha256||null});
          },
          deleteFile: (relative,options={}) => files.push({path:relative,raw:true,delete:true,expectedSha256:options.expectedSha256||null})
        };
        const partialResult = await mutate(context);
        const nextRevision = current.project.revision + 1;
        const changedAt = this.clock();
        if (command[VIEW_WRITE] && current.schemaVersion === 2) {
          const stripViewport = value => { const result = cloneJson(value); delete result.viewport; return result; };
          if (candidate.schemaVersion !== 2 || candidate.project.schemaEpoch !== current.project.schemaEpoch ||
            !sameJson(stripViewport(candidate.spaces.ideas), stripViewport(current.spaces.ideas)) ||
            !sameJson(stripViewport(candidate.spaces.implementation), stripViewport(current.spaces.implementation)) ||
            !sameJson(candidate.capsules, current.capsules) || !sameJson(candidate.groups, current.groups) ||
            !sameJson(candidate.connections, current.connections) ||
            !sameJson(candidate.groupConnections, current.groupConnections) ||
            !sameJson(candidate.trashRefs, current.trashRefs) ||
            !sameJson(candidate.projectData, current.projectData) ||
            !sameJson(candidateDocuments, documents) ||
            candidate.canvas.width !== current.canvas.width || candidate.canvas.height !== current.canvas.height ||
            candidate.canvas.panX !== candidate.spaces.ideas.viewport.x ||
            candidate.canvas.panY !== candidate.spaces.ideas.viewport.y ||
            candidate.canvas.zoom !== candidate.spaces.ideas.viewport.zoom ||
            files.length !== 1 || !files[0].raw || files[0].replace || files[0].delete ||
            files[0].path !== `implementation-map/view/view-preferences-${current.project.revision + 1}.json`)
            fail("ownership_violation", "View command changed semantic Canvas state.");
        } else if (command[SYSTEM_WRITE] && current.schemaVersion === 2) {
          const ideas = current.spaces.ideas, ideaCapsules = new Set(ideas.capsuleIds), ideaGroups = new Set(ideas.groupIds), ideaConnections = new Set(ideas.connectionIds);
          if (candidate.schemaVersion !== 2 || candidate.project.schemaEpoch !== current.project.schemaEpoch || !sameJson(candidate.spaces?.ideas, ideas) || !sameJson(candidate.canvas, current.canvas) || !sameJson(candidate.projectData, current.projectData) || !sameJson(candidate.trashRefs, current.trashRefs)) fail("ownership_violation", "Implementation command changed ideas metadata.");
          for (const id of ideaCapsules) if (!sameJson(candidate.capsules[id], current.capsules[id])) fail("ownership_violation", "Implementation command changed an idea capsule.");
          for (const id of ideaGroups) if (!sameJson(candidate.groups[id], current.groups[id])) fail("ownership_violation", "Implementation command changed an idea group.");
          const authorConnections = values => values.filter(item => ideaConnections.has(item.id));
          if (!sameJson(authorConnections(candidate.connections), authorConnections(current.connections)) || !sameJson(authorConnections(candidate.groupConnections), authorConnections(current.groupConnections))) fail("ownership_violation", "Implementation command changed an idea connection.");
          for (const [key, entry] of Object.entries(documents.entries)) if (ideaCapsules.has(entry.capsuleId) && !sameJson(candidateDocuments.entries[key], entry)) fail("ownership_violation", "Implementation command changed an idea document.");
          if (Object.values(candidateDocuments.entries).some(entry => ideaCapsules.has(entry.capsuleId) && !documents.entries[`${entry.capsuleId}:${entry.attachmentId}`])) fail("ownership_violation", "Implementation command added an idea document.");
          const protectedPaths = new Set([
            ...ideas.capsuleIds.map(id => current.capsules[id].path),
            ...ideas.groupIds.map(id => current.groups[id].path),
            ...Object.values(documents.entries).filter(entry => ideaCapsules.has(entry.capsuleId) && ["managed", "blob"].includes(entry.locator.kind)).map(entry => entry.locator.relativePath)
          ]);
          if (files.some(file => protectedPaths.has(file.path))) fail("ownership_violation", "Implementation command targeted an idea file.");
        } else if (current.schemaVersion === 2) {
          const technical = current.spaces.implementation;
          if (candidate.schemaVersion !== 2 || candidate.project.schemaEpoch !== current.project.schemaEpoch || !sameJson(candidate.spaces?.implementation, technical)) fail("ownership_violation", "Author command cannot change implementation space metadata.");
          for (const id of technical.capsuleIds) if (!sameJson(candidate.capsules[id], current.capsules[id])) fail("ownership_violation", "System capsule cannot be changed by an author command.");
          for (const id of technical.groupIds) if (!sameJson(candidate.groups[id], current.groups[id])) fail("ownership_violation", "System group cannot be changed by an author command.");
          const systemConnections = new Set(technical.connectionIds);
          const beforeConnections = [...current.connections, ...current.groupConnections].filter(item => systemConnections.has(item.id));
          const afterConnections = [...candidate.connections, ...candidate.groupConnections].filter(item => systemConnections.has(item.id));
          if (!sameJson(afterConnections, beforeConnections)) fail("ownership_violation", "System connection cannot be changed by an author command.");
          for (const [key, entry] of Object.entries(documents.entries)) if (technical.capsuleIds.includes(entry.capsuleId) && !sameJson(candidateDocuments.entries[key], entry)) fail("ownership_violation", "System document cannot be changed by an author command.");
          if (Object.values(candidateDocuments.entries).some(entry => technical.capsuleIds.includes(entry.capsuleId) && !documents.entries[`${entry.capsuleId}:${entry.attachmentId}`])) fail("ownership_violation", "System document cannot be added by an author command.");
          const technicalDocumentPaths = new Set(Object.values(documents.entries).filter(entry => technical.capsuleIds.includes(entry.capsuleId) && ["managed", "blob"].includes(entry.locator.kind)).map(entry => entry.locator.relativePath));
          if (files.some(file => technicalDocumentPaths.has(file.path))) fail("ownership_violation", "Author command cannot replace a system document file.");
          for (const file of files) if (!file.raw && file.value?.kind === "capsule" && (file.value.content?.spaceId === "implementation" || file.value.content?.implementationMap)) fail("ownership_violation", "Author command cannot create system content.");
          const sorted = values => values.sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
          const withoutSystem = (values, key) => sorted(values.filter(id => !technical[key].includes(id)));
          candidate.spaces.ideas.capsuleIds = withoutSystem(Object.keys(candidate.capsules), "capsuleIds");
          candidate.spaces.ideas.groupIds = withoutSystem(Object.keys(candidate.groups), "groupIds");
          candidate.spaces.ideas.connectionIds = withoutSystem([...candidate.connections, ...candidate.groupConnections].map(item => item.id), "connectionIds");
          candidate.spaces.ideas.layoutItemIds = sorted([...candidate.spaces.ideas.capsuleIds, ...candidate.spaces.ideas.groupIds]);
          candidate.spaces.ideas.viewport = {x: candidate.canvas.panX, y: candidate.canvas.panY, zoom: candidate.canvas.zoom};
          candidate.spaces.ideas.revision = nextRevision;
        }
        candidate.project.revision = nextRevision;
        candidate.project.updatedAt = changedAt;
        candidateDocuments.revision = nextRevision;
        candidateDocuments.createdAt = changedAt;
        const documentsPath = `documents/indexes/${nextRevision}.json`;
        candidate.documents = {indexPath: documentsPath, indexSha256: sha256(jsonBytes(candidateDocuments)), revision: nextRevision};
        if (candidate.schemaVersion === 2) validateSpaceIndex(candidate);
        else validateIndex(candidate);
        validateDocumentIndex(candidateDocuments, candidate);
        const result = {revision: nextRevision, warnings: [], ...(partialResult || {})};
        const temporaryRelative = `canvas/index.json.${transactionId}.tmp`;
        const temporary = this.absolute(temporaryRelative);
        for(const file of files){
          if(file.delete){
            const previous=await this.readBytes(file.path);file.previousSha256=sha256(previous);
            if(file.expectedSha256&&file.previousSha256!==file.expectedSha256)fail("revision_conflict","Capsule document changed after it was read.",{retryable:true,currentSha256:file.previousSha256});
            file.sha256=null;file.backupPath=`canvas/transactions/backups/${transactionId}/${sha256(file.path)}.bak`;continue;
          }
          const bytes=file.raw?file.value:jsonBytes(file.value);file.sha256=sha256(bytes);
          if(file.replace){
            const previous=await this.readBytes(file.path);file.previousSha256=sha256(previous);
            if(file.expectedSha256&&file.previousSha256!==file.expectedSha256)fail("revision_conflict","Capsule document changed after it was read.",{retryable:true,currentSha256:file.previousSha256});
            file.backupPath=`canvas/transactions/backups/${transactionId}/${sha256(file.path)}.bak`;
          }else if(await fs.stat(this.absolute(file.path)).then(()=>true).catch(error=>error?.code==="ENOENT"?false:Promise.reject(error)))fail("command_conflict","Canonical file already exists.");
        }
        const prepared = [
          ...files.map(file => ({path:file.path,sha256:file.sha256,mode:file.delete?"delete":file.replace?"replace":"create",...(file.backupPath?{backupPath:file.backupPath,previousSha256:file.previousSha256}: {})})),
          {path: documentsPath, sha256: sha256(jsonBytes(candidateDocuments))},
          {path: temporaryRelative, sha256: sha256(jsonBytes(candidate))}
        ];
        const receipt = {format: "vsc.canvas.command-receipt", schemaVersion: 1, state: "prepared", commandId, fingerprint, operation: command.operation, baseRevision: current.project.revision, targetRevision: nextRevision, targetIndexSha256: sha256(jsonBytes(candidate)), prepared, result, createdAt: changedAt};
        await fs.mkdir(path.dirname(this.receiptPath(commandId)), {recursive: true});
        // Only an authored publication installs this guard. Once its durable
        // receipt starts, finish or recover the transaction without mid-write abort.
        if (command[BEFORE_PREPARE]) await command[BEFORE_PREPARE]();
        await this.writeDurableExclusive(this.receiptPath(commandId), receipt);
        const journalPath = path.join(this.transactionsRoot, `${transactionId}.json`);
        await this.writeDurableExclusive(journalPath, {format: "vsc.canvas.transaction", schemaVersion: 1, transactionId, commandId, operation: command.operation, baseRevision: current.project.revision, targetRevision: nextRevision, targetIndexSha256: receipt.targetIndexSha256, state: "prepared", createdAt: changedAt});
        for (const file of files) {
          if(file.delete){const previous=await this.readBytes(file.path);await this.writeDurableExclusive(this.absolute(file.backupPath),previous);await fs.rm(this.absolute(file.path));}
          else if(file.replace){const previous=await this.readBytes(file.path);await this.writeDurableExclusive(this.absolute(file.backupPath),previous);await this.writeDurableReplace(this.absolute(file.path),file.raw?file.value:file.value);}
          else await this.writeDurableExclusive(this.absolute(file.path),file.raw?file.value:file.value);
        }
        await this.writeDurableExclusive(this.absolute(documentsPath), candidateDocuments);
        await this.writeDurableExclusive(temporary, candidate);
        this.assertLockHealthy(lock);
        await this.replaceIndex(temporary);
        this.indexCache = null;
        this.projectionCache = null;
        const published = await this.loadIndex();
        if (published.project.revision !== nextRevision || sha256(jsonBytes(published)) !== sha256(jsonBytes(candidate))) fail("io_error", "Published Canvas index failed verification.");
        await this.writeDurableReplace(this.receiptPath(commandId), {...receipt, state: "committed", committedAt: this.clock()});
        await this.writeDurableExclusive(path.join(this.transactionsRoot, `${transactionId}.committed.json`), {format: "vsc.canvas.transaction-commit", schemaVersion: 1, transactionId, commandId, revision: nextRevision, indexSha256: receipt.targetIndexSha256, committedAt: this.clock()});
        for(const file of files)if(file.backupPath)await fs.rm(this.absolute(file.backupPath),{force:true}).catch(()=>{});
        this.telemetry({operation: command.operation, baseRevision: current.project.revision, revision: nextRevision, durationMs: Date.now() - started, outcome: "success"});
        return result;
      } catch (error) {
        if (command[BEFORE_PREPARE] &&
            ["CANCELLED", "SNAPSHOT_STALE", "PRIVACY_BLOCKED", "RESOURCE_LIMIT"].includes(error?.code)) throw error;
        const converted = asCanvasError(error, incidentId);
        this.telemetry({operation: command.operation, durationMs: Date.now() - started, outcome: "error", errorCode: converted.code});
        throw converted;
      } finally {
        if (lock) await this.releaseLock(lock).catch(() => {});
      }
    });
  }

  async readBody(kind, id, index = null) {
    const current = index || await this.loadIndex();
    const map = kind === "capsule" ? current.capsules : kind === "group" ? current.groups : null;
    if (!map) fail("validation_failed", "Entity kind is unsupported.");
    const summary = map[String(id || "")];
    if (!summary) fail("entity_not_found", "Canvas entity does not exist.");
    const body = await this.readJson(summary.path, MAX_BODY_BYTES);
    if (kind === "capsule") validateCapsuleBody(body, {id: String(id), objectVersion: summary.objectVersion, title: summary.title, type: summary.type, category: summary.category});
    else validateGroupBody(body, {id: String(id), objectVersion: summary.objectVersion, title: summary.title});
    assertBodySpace(validateSpaceIndex(current), kind, String(id), body);
    return {revision: current.project.revision, summary: cloneJson(summary), body: cloneJson(body)};
  }

  async readCapsule(id) { return this.readBody("capsule", id); }
  async readGroup(id) { return this.readBody("group", id); }

  // Passive publication view: never hydrate the runtime/cache or repair/recover.
  async readPublishedImplementationMaterialsReadonly({projectId, sessionId, semanticRevision, digest, target = {}} = {}) {
    const {signal} = target;
    if (typeof projectId !== "string" || !/^ims_[A-Za-z0-9._:-]+$/u.test(sessionId || "") ||
        !Number.isSafeInteger(semanticRevision) || semanticRevision < 1 || !/^[a-f0-9]{64}$/u.test(digest || ""))
      fail("project_mismatch", "Exact native publication identity is required.");
    const read = async (relative, maximum) => {
      signal?.throwIfAborted();
      const file = this.absolute(relative);
      await ensureNoLink(this.storeRoot, file);
      const handle = await fs.open(file, "r");
      try {
        const before = await handle.stat();
        if (!before.isFile() || before.size > maximum) fail("resource_limit_exceeded", "Published material exceeds the supported read budget.");
        const bytes = await require("../multi-project/bounded-file-read").readBoundedBuffer(handle, {maxBytes: maximum, signal});
        const after = await handle.stat(), named = await fs.stat(file);
        const same = (a, b) => ["dev", "ino", "size", "mtimeMs", "ctimeMs"].every(key => a[key] === b[key]);
        await ensureNoLink(this.storeRoot, file);
        if (!same(before, after) || !same(after, named)) fail("revision_conflict", "Published material changed during read.");
        signal?.throwIfAborted();
        return {bytes, hash: sha256(bytes)};
      } finally { await handle.close(); }
    };
    const parse = source => JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(source.bytes));
    const first = await read("canvas/index.json", 4 * 1024 * 1024), index = parse(first), space = validateSpaceIndex(index).implementation;
    if (index.project.projectId !== projectId) fail("project_mismatch", "Publication belongs to another project.");
    if (space.lastCommittedSessionId !== sessionId || space.semanticRevision !== semanticRevision || space.certificate?.implementationDigest !== digest)
      fail("revision_conflict", "Current publication no longer matches the selected native session receipt.");
    const docsSource = await read(index.documents.indexPath, 4 * 1024 * 1024);
    if (docsSource.hash !== index.documents.indexSha256) fail("revision_conflict", "Publication document index hash changed.");
    const documents = validateDocumentIndex(parse(docsSource), index),
      {savedPage, savedRevision} = require("../multi-project/control-center-read-utils"),
      revision = savedRevision([this.storeRoot, projectId, sessionId, first.hash, docsSource.hash]),
      rows = space.capsuleIds.map(id => {
        const entry = documents.entries[`${id}:capsule-doc-technical`];
        if (!entry || entry.status !== "available" || entry.locator.kind !== "managed" || !/^[a-f0-9]{64}$/u.test(entry.sha256) ||
            ![immutableImplementationDocumentPath(id, entry.sha256), stableImplementationDocumentPath(id)].includes(entry.locator.relativePath))
          fail("entity_unavailable", "Exact published technical document binding is unavailable.");
        return {id, title: index.capsules[id].title, documentSha256: entry.sha256, bytes: entry.bytes};
      });
    let result;
    if (target.reference !== undefined) {
      const row = rows.find(item => item.id === target.reference);
      if (!row || target.expectedDocumentHash !== row.documentSha256) fail("project_mismatch", "Exact published capsule and document hash are required.");
      const entry = documents.entries[`${row.id}:capsule-doc-technical`], source = await read(entry.locator.relativePath, 4 * 1024 * 1024);
      if (source.hash !== row.documentSha256 || source.bytes.length !== row.bytes) fail("revision_conflict", "Published document does not match its native index.");
      // Verify the full bounded object; display a UTF-8-safe prefix without claiming full text coverage.
      const text = new TextDecoder("utf-8", {fatal: true}).decode(source.bytes), truncated = source.bytes.length > 65536;
      let prefix = source.bytes.subarray(0, 65536);
      if (truncated) while (prefix.length && (source.bytes[prefix.length] & 0xc0) === 0x80) prefix = prefix.subarray(0, prefix.length - 1);
      result = {document: {...row, text: truncated ? new TextDecoder("utf-8", {fatal: true}).decode(prefix) : text, truncated, hashVerified: true}};
    } else result = {page: savedPage(rows, target, revision)};
    if ((await read("canvas/index.json", 4 * 1024 * 1024)).hash !== first.hash) fail("revision_conflict", "Publication changed during material read.");
    signal?.throwIfAborted();
    return {...result, projectRevision: index.project.revision, semanticRevision, publicationDigest: digest, sessionId,
      sourceRevision: revision, currentSourceVerified: false};
  }

  async readCapsuleDocument(capsuleId, documentId="technical") {
    // A stable technical path is replaced before the new index is published.
    // Readers that met that narrow window wait for the writer and reload both.
    for (let attempt = 0; attempt < 12; attempt += 1) {
      try { return await this.readCapsuleDocumentOnce(capsuleId, documentId); }
      catch (error) {
        const transient = error?.code === "validation_failed" &&
          error.message === "Capsule document hash does not match its index.";
        const locked = transient && await fs.stat(this.modernLockPath)
          .then(() => true).catch(lockError => lockError?.code === "ENOENT" ? false : Promise.reject(lockError));
        if (!locked || attempt === 11) throw error;
        await new Promise(resolve => setTimeout(resolve, 30));
        this.indexCache = null;
      }
    }
  }

  async readCapsuleDocumentOnce(capsuleId, documentId="technical") {
    const id=validateEntityId(String(capsuleId||"")),docId=validateEntityId(String(documentId||"technical"),"capsule document ID");
    const index=await this.loadIndex(),summary=index.capsules[id];if(!summary)fail("entity_not_found","Canvas capsule does not exist.");
    const {body}=await this.readBody("capsule",id,index),documentSet=body.content.documentSet;
    if(!documentSet)fail("entity_unavailable","Capsule has not been migrated to Markdown documents.");
    const allowed=new Set(["technical",...(documentSet.additional||[])]);if(!allowed.has(docId))fail("entity_not_found","Capsule document does not exist.");
    const attachmentId=`capsule-doc-${docId}`,asset=(body.content.attachments||[]).find(item=>item.id===attachmentId),documents=await this.loadDocuments(index),entry=documents.entries[`${id}:${attachmentId}`];
    if(!asset||!entry||entry.status!=="available"||entry.locator.kind!=="managed")fail("attachment_unavailable","Capsule document is unavailable.");
    const expectedPath=capsuleDocumentPath(id,docId),technical=validateSpaceIndex(index).implementation.capsuleIds.includes(id);
    if (entry.locator.relativePath!==expectedPath && !(technical && docId==="technical" &&
      (entry.locator.relativePath===immutableImplementationDocumentPath(id,entry.sha256) ||
       entry.locator.relativePath===stableImplementationDocumentPath(id)))) fail("validation_failed","Capsule document path is invalid.");
    const bytes=await this.readBytes(entry.locator.relativePath),digest=sha256(bytes);if(entry.sha256!==digest||asset.sha256!==digest||Number(entry.bytes)!==bytes.length)fail("validation_failed","Capsule document hash does not match its index.");
    return {capsuleId:id,documentId:docId,name:asset.name,role:asset.role,content:bytes.toString("utf8"),bytes:bytes.length,sha256:digest,canvasRevision:index.project.revision,documents:["technical",...(documentSet.additional||[])].map(value=>{const item=(body.content.attachments||[]).find(current=>current.id===`capsule-doc-${value}`);return {documentId:value,name:item?.name||value,role:item?.role||"supporting"};})};
  }

  /** Publish authored technical capsules without granting callers author-space write access. */
  async publishAuthoredImplementationMap(command, {sessionId, capsules, connections = [],
    removedCapsuleIds = [], codeFingerprint,
    modelCapabilityDigest, commandSettingsDigest, analysisPolicyRevision = 2,
    publicationStatus = "CURRENT", publicationScope = "all",
    expectedSemanticDigest = null, expectedProjectId = null,
    publicationFingerprintVersion = 2, signal = null, beforePublish = null} = {}) {
    if (!/^ims_[A-Za-z0-9._:-]+$/u.test(sessionId || "") || !Array.isArray(capsules) ||
        !Array.isArray(connections) || !Array.isArray(removedCapsuleIds) ||
        ![codeFingerprint, modelCapabilityDigest, commandSettingsDigest].every(value => /^[a-f0-9]{64}$/u.test(value || "")) ||
        !Number.isSafeInteger(analysisPolicyRevision) || analysisPolicyRevision < 0 ||
        ![1, 2].includes(publicationFingerprintVersion) ||
        (expectedSemanticDigest !== null && !/^[a-f0-9]{64}$/u.test(expectedSemanticDigest)) ||
        (expectedProjectId !== null && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(expectedProjectId)) ||
        (signal !== null && typeof signal?.aborted !== "boolean") ||
        (beforePublish !== null && typeof beforePublish !== "function") ||
        !["CURRENT", "CURRENT_WITH_ATTENTION", "MISSING_CHECKED_NOT_FULLY_VERIFIED"].includes(publicationStatus) ||
        !["all", "selected", "missing"].includes(publicationScope))
      fail("validation_failed", "Authored implementation publication is invalid.");
    const capsuleIds = new Set();
    for (const item of capsules) {
      validateEntityId(String(item?.id || ""));
      if (capsuleIds.has(item.id) || !/^imm_[A-Za-z0-9._:-]{1,124}$/u.test(item.mechanismId || "") ||
          typeof item.title !== "string" || !item.title.trim() || item.title !== item.title.trim() ||
          item.title !== item.title.normalize("NFC") || [...item.title].length > 160 ||
          typeof item.scope !== "string" || !item.scope.trim() ||
          typeof item.markdown !== "string" || !item.markdown.startsWith(`# ${item.title}\n`) ||
          Buffer.byteLength(item.markdown, "utf8") > MAX_CAPSULE_DOCUMENT_BYTES)
        fail("validation_failed", "Authored technical capsule is invalid.");
      try { validateAuthoredMarkdown(item.markdown); }
      catch { fail("validation_failed", "Authored technical Markdown contains an unsafe link or HTML."); }
      capsuleIds.add(item.id);
    }
    const removedIds = new Set();
    for (const id of removedCapsuleIds) {
      validateEntityId(String(id || ""));
      if (removedIds.has(id) || capsuleIds.has(id) || publicationScope !== "all")
        fail("validation_failed", "Technical removal exceeds the full update.");
      removedIds.add(id);
    }
    const relationKeys = new Set();
    for (const link of connections) {
      validateEntityId(String(link?.from || ""));
      validateEntityId(String(link?.to || ""));
      if (link.from === link.to || typeof link.label !== "string" ||
          !link.label.trim() || link.label !== link.label.trim() ||
          [...link.label].length > 160 || relationKeys.has(`${link.from}\0${link.to}\0${link.label}`) ||
          publicationScope === "selected")
        fail("validation_failed", "Authored technical relation is invalid.");
      relationKeys.add(`${link.from}\0${link.to}\0${link.label}`);
    }
    const legacyFingerprint = {sessionId, codeFingerprint, publicationScope, removedCapsuleIds,
      connections, capsules: capsules.map(item =>
        ({id: item.id, mechanismId: item.mechanismId, title: item.title,
          scope: item.scope, markdownSha256: sha256(Buffer.from(item.markdown, "utf8"))}))};
    const fingerprint = publicationFingerprintVersion === 1 ? legacyFingerprint :
      {...legacyFingerprint, publicationFingerprintVersion, modelCapabilityDigest,
        commandSettingsDigest, analysisPolicyRevision, publicationStatus,
        expectedSemanticDigest, expectedProjectId};
    const checkCancelled = () => {
      if (signal?.aborted) throw Object.assign(new Error("CANCELLED"), {code: "CANCELLED"});
    };
    const checkBeforePrepare = async () => {
      checkCancelled();
      if (beforePublish) await beforePublish();
      checkCancelled();
    };
    return this.commit({...command, [SYSTEM_WRITE]: true, [BEFORE_PREPARE]: checkBeforePrepare,
      operation: "publish_authored_implementation_map", fingerprint},
    async ({index, documents, addFile, addRawFile, deleteFile}) => {
      checkCancelled();
      const current = await this.loadIndex();
      if (expectedProjectId !== null && current.project.projectId !== expectedProjectId)
        fail("project_mismatch", "Authored publication belongs to another project.");
      const oldSpaces = validateSpaceIndex(current);
      if (current.schemaVersion === 1) {
        index.schemaVersion = 2;
        index.project.schemaEpoch = 2;
        index.spaces = cloneJson(oldSpaces);
        index.spaces.ideas.revision = current.project.revision;
      }
      const technical = index.spaces.implementation;
      if (publicationScope !== "all" && removedCapsuleIds.length)
        fail("validation_failed", "Scoped update cannot remove technical capsules.");
      for (const id of removedIds) if (!technical.capsuleIds.includes(id))
        fail("validation_failed", "Removed technical capsule does not exist.");
      const now = this.clock();
      const bodyDigests = new Map();
      const existingIdentities = new Map();
      for (const id of technical.capsuleIds) {
        const summary = current.capsules[id];
        const bytes = await this.readBytes(summary.path, MAX_BODY_BYTES);
        const body = JSON.parse(bytes.toString("utf8"));
        validateCapsuleBody(body, {id, objectVersion: summary.objectVersion});
        const metadata = validateTechnicalCapsuleBody(body);
        bodyDigests.set(id, sha256(bytes));
        if (existingIdentities.has(metadata.mechanismId))
          fail("validation_failed", "Duplicate technical mechanism identity.");
        existingIdentities.set(metadata.mechanismId, id);
      }
      if (expectedSemanticDigest !== null && implementationSemanticDigest(
        current.spaces ? current : {...current, spaces: oldSpaces}, documents, bodyDigests
      ) !== expectedSemanticDigest)
        fail("revision_conflict", "Implementation content changed while publication was waiting.",
          {retryable: true, currentRevision: current.project.revision});
      const place = createImplementationPlacer(technical.capsuleIds.map(id => index.capsules[id].position));
      let created = 0, updated = 0, unchanged = 0;
      for (const item of capsules) {
        const oldSummary = current.capsules[item.id];
        const existingId = existingIdentities.get(item.mechanismId);
        if (existingId && existingId !== item.id)
          fail("command_conflict", "Technical mechanism already has another capsule ID.");
        if (oldSummary && !oldSpaces.implementation.capsuleIds.includes(item.id))
          fail("ownership_violation", "Authored publication targets an idea capsule.");
        if (!oldSummary && (index.groups[item.id] || index.trashRefs.some(ref => ref.originalId === item.id)))
          fail("command_conflict", "Technical capsule ID is unavailable.");
        const oldBody = oldSummary ? (await this.readBody("capsule", item.id, current)).body : null;
        if (oldBody && oldBody.content.implementationMap.mechanismId !== item.mechanismId)
          fail("command_conflict", "Technical capsule identity changed.");
        const markdownBytes = Buffer.from(item.markdown, "utf8");
        const asset = capsuleDocumentAttachment("technical", item.markdown);
        const oldEntry = documents.entries[`${item.id}:${asset.id}`];
        if (oldEntry) {
          const previousBytes = await this.readBytes(oldEntry.locator.relativePath);
          if (sha256(previousBytes) !== oldEntry.sha256)
            fail("validation_failed", "Prior technical document hash changed.");
        }
        const changed = !oldEntry || oldEntry.sha256 !== asset.sha256 || oldBody.content.title !== item.title;
        const migrate = oldBody && oldBody.content.implementationMap.schemaVersion !== 2;
        if (!oldBody || changed || migrate) {
          const version = oldSummary ? oldSummary.objectVersion + 1 : 1;
          const priorMetadata = oldBody?.content.implementationMap;
          const metadata = {schemaVersion: 2, owner: "system", mechanismId: item.mechanismId,
            displayTitle: item.title, outlineSchemaVersion: 2, evidenceRefs: [],
            evidenceDigest: canonicalDigest([]),
            createdAt: priorMetadata?.schemaVersion === 2 ? priorMetadata.createdAt : oldBody ? null : now,
            contentChangedAt: changed ? now : priorMetadata?.schemaVersion === 2 ? priorMetadata.contentChangedAt : null,
            lastManagedWrite: {sessionId, operationId: `imo_${sha256(`${sessionId}\0${item.id}`).slice(0, 24)}`, at: now}};
          const body = {format: "vsc.canvas.capsule", schemaVersion: 1, kind: "capsule",
            id: item.id, objectVersion: version, content: {
              title: item.title, type: "micro", category: "Code", spaceId: "implementation",
              documentSet: {additional: []}, attachments: [asset], implementationMap: metadata}};
          validateCapsuleBody(body);
          validateTechnicalCapsuleBody(body);
          const relative = bodyPath("capsule", item.id, version);
          addFile(relative, body);
          bodyDigests.set(item.id, sha256(jsonBytes(body)));
          if (oldSummary) {
            Object.assign(index.capsules[item.id], {path: relative, objectVersion: version,
              title: item.title, type: "micro", category: "Code"});
          } else {
            index.capsules[item.id] = {path: relative, title: item.title, type: "micro", category: "Code",
              objectVersion: 1, position: place(), groupIds: []};
            technical.capsuleIds.push(item.id);
            technical.layoutItemIds.push(item.id);
          }
        }
        if (oldSummary) {
          if (changed) updated += 1; else unchanged += 1;
        } else {
          created += 1;
        }
        const stablePath = stableImplementationDocumentPath(item.id);
        if (oldEntry?.locator.relativePath === stablePath) {
          if (changed) addRawFile(stablePath, markdownBytes,
            {replace: true, expectedSha256: oldEntry.sha256});
        } else {
          const alreadyPresent = await fs.stat(this.absolute(stablePath))
            .then(stat => stat.isFile()).catch(error => error?.code === "ENOENT" ? false : Promise.reject(error));
          if (alreadyPresent) fail("command_conflict", "Unindexed technical document occupies the stable path.");
          addRawFile(stablePath, markdownBytes);
        }
        if (!oldEntry || changed || oldEntry.locator.relativePath !== stablePath)
          documents.entries[`${item.id}:${asset.id}`] = documentEntry(item.id, asset,
            {kind: "managed", relativePath: stablePath}, now, oldEntry);
        if (oldEntry && oldEntry.locator.relativePath !== stablePath &&
            oldEntry.locator.relativePath === immutableImplementationDocumentPath(item.id, oldEntry.sha256))
          deleteFile(oldEntry.locator.relativePath, {expectedSha256: oldEntry.sha256});
      }
      for (const id of removedIds) {
        const entry = documents.entries[`${id}:capsule-doc-technical`];
        if (entry?.locator.kind === "managed" &&
            [stableImplementationDocumentPath(id),
              immutableImplementationDocumentPath(id, entry.sha256)].includes(entry.locator.relativePath))
          deleteFile(entry.locator.relativePath, {expectedSha256: entry.sha256});
        delete documents.entries[`${id}:capsule-doc-technical`];
        delete index.capsules[id];
        bodyDigests.delete(id);
        technical.capsuleIds = technical.capsuleIds.filter(value => value !== id);
        technical.layoutItemIds = technical.layoutItemIds.filter(value => value !== id);
      }
      if (publicationScope === "all") {
        const oldLinks = new Set(technical.connectionIds);
        index.connections = index.connections.filter(link => !oldLinks.has(link.id));
        technical.connectionIds = [];
      } else if (removedIds.size) fail("validation_failed", "Scoped update cannot remove relations.");
      const available = new Set(technical.capsuleIds);
      const newIds = new Set(capsules.filter(item => !current.capsules[item.id]).map(item => item.id));
      const existingLinks = new Set(index.connections.filter(link => technical.connectionIds.includes(link.id))
        .map(link => `${link.from.id}\0${link.to.id}\0${link.label || ""}`));
      const occupiedIds = new Set([...index.connections, ...index.groupConnections].map(link => link.id));
      for (const link of connections) {
        if (!available.has(link.from) || !available.has(link.to) ||
            publicationScope === "missing" && !newIds.has(link.from) && !newIds.has(link.to))
          fail("validation_failed", "Authored relation exceeds its technical scope.");
        const tuple = `${link.from}\0${link.to}\0${link.label}`;
        if (existingLinks.has(tuple)) continue;
        const id = `iml_${sha256(tuple).slice(0, 24)}`;
        if (occupiedIds.has(id) || index.capsules[id] || index.groups[id])
          fail("command_conflict", "Technical relation ID collides with an entity.");
        const relation = {id, from: {id: link.from, port: "right"},
          to: {id: link.to, port: "left"}, label: link.label};
        index.connections.push(relation);
        technical.connectionIds.push(id);
        occupiedIds.add(id);
        existingLinks.add(tuple);
      }
      technical.capsuleIds.sort(); technical.layoutItemIds.sort();
      technical.connectionIds.sort();
      technical.lifecycle = "ready";
      technical.semanticRevision += 1;
      if (created || removedIds.size) technical.layoutRevision += 1;
      technical.lastCommittedSessionId = sessionId;
      const digest = implementationSemanticDigest(index, documents, bodyDigests);
      technical.certificate = {status: publicationStatus, checkedAt: now,
        implementationSemanticRevision: technical.semanticRevision,
        implementationDigest: digest, codeFingerprint, modelCapabilityDigest,
        commandSettingsDigest, analysisPolicyRevision};
      const previousVerification = await this.readImplementationVerification(current);
      const checkedById = {...(previousVerification?.checkedById || {})};
      for (const id of removedIds) delete checkedById[id];
      for (const item of capsules) checkedById[item.id] = {at: now, codeFingerprint};
      const verificationPath = `implementation-map/verification/${technical.semanticRevision}.json`;
      addFile(verificationPath, {format: "vsc.implementation.verification", schemaVersion: 1,
        sessionId, checkedAt: now, codeFingerprint, scope: publicationScope,
        checkedCapsuleIds: capsules.map(item => item.id).sort(),
        checkedById,
        lastFullCheckedAt: publicationScope === "all" ? now : previousVerification?.lastFullCheckedAt || null});
      return {created, updated, unchanged, removed: removedIds.size,
        implementationSemanticRevision: technical.semanticRevision,
        implementationDigest: digest};
    });
  }

  async ensureCapsuleDocument(command,capsuleId,{markdown=null,replaceLegacy=false,contentPatch={}}={}) {
    const id=validateEntityId(String(capsuleId||"")),patch=cloneJson(contentPatch||{}),allowedPatch=new Set(["title","category","type","description","descriptionHtml","details","color","catalogTitle"]);
    for(const key of Object.keys(patch))if(!allowedPatch.has(key))fail("validation_failed",`Capsule field cannot be changed with a document migration: ${key}`);
    return this.commit({...command,operation:"ensure_capsule_document",fingerprint:{capsuleId:id,markdown,replaceLegacy,contentPatch:patch}},async({index,documents,addFile,addRawFile})=>{
      const summary=index.capsules[id];if(!summary)fail("entity_not_found","Canvas capsule does not exist.");
      const current=await this.readJson(summary.path,MAX_BODY_BYTES);validateCapsuleBody(current,{id,objectVersion:summary.objectVersion,title:summary.title,type:summary.type,category:summary.category});
      if(current.content.documentSet)return {unchanged:true,capsuleId:id};
      const patchedContent={...cloneJson(current.content),...patch},text=typeof markdown==="string"?markdown:defaultTechnicalMarkdown(patchedContent),asset=capsuleDocumentAttachment("technical",text),relative=capsuleDocumentPath(id,"technical");
      const attachments=[...(patchedContent.attachments||[]).filter(item=>item.id!==asset.id),asset],content={...patchedContent,attachments,documentSet:{additional:[]}};if(replaceLegacy)delete content.jsonChildren;
      const objectVersion=summary.objectVersion+1,body={format:"vsc.canvas.capsule",schemaVersion:1,kind:"capsule",id,objectVersion,content};validateCapsuleBody(body);
      const bodyRelative=bodyPath("capsule",id,objectVersion);summary.path=bodyRelative;summary.objectVersion=objectVersion;summary.title=content.title;summary.type=content.type;summary.category=content.category;addFile(bodyRelative,body);addRawFile(relative,text);
      documents.entries[`${id}:${asset.id}`]=documentEntry(id,asset,{kind:"managed",relativePath:relative},this.clock());
      return {changed:{kind:"capsule",id,...cloneJson(summary)},document:{documentId:"technical",sha256:asset.sha256,bytes:asset.size}};
    });
  }

  async saveCapsuleDocuments(command,capsuleId,{contentPatch={},documents:replacements=[]}={}) {
    const id=validateEntityId(String(capsuleId||"")),patch=cloneJson(contentPatch||{}),updates=Array.isArray(replacements)?replacements.map(item=>({documentId:String(item?.documentId||""),content:String(item?.content??""),expectedSha256:String(item?.expectedSha256||"")})):[];
    const allowedPatch=new Set(["title","category","type","description","descriptionHtml","details","color","catalogTitle"]);
    for(const key of Object.keys(patch))if(!allowedPatch.has(key))fail("validation_failed",`Capsule field cannot be changed with a document save: ${key}`);
    const updateIds=new Set();for(const item of updates){validateEntityId(item.documentId,"capsule document ID");if(updateIds.has(item.documentId))fail("validation_failed","Capsule document replacement is duplicated.");updateIds.add(item.documentId);if(!/^[a-f0-9]{64}$/u.test(item.expectedSha256))fail("validation_failed","expectedSha256 is required for every changed document.");}
    return this.commit({...command,operation:"save_capsule_documents",fingerprint:{capsuleId:id,contentPatch:patch,documents:updates}},async({index,documents,addFile,addRawFile})=>{
      const summary=index.capsules[id];if(!summary)fail("entity_not_found","Canvas capsule does not exist.");
      const current=await this.readJson(summary.path,MAX_BODY_BYTES);validateCapsuleBody(current,{id,objectVersion:summary.objectVersion,title:summary.title,type:summary.type,category:summary.category});
      if(!current.content.documentSet)fail("entity_unavailable","Create the technical document first.");
      const allowed=new Set(["technical",...(current.content.documentSet.additional||[])]),replacementById=new Map(updates.map(item=>[item.documentId,item]));
      for(const documentId of replacementById.keys())if(!allowed.has(documentId))fail("entity_not_found","Capsule document does not exist.");
      const attachments=(current.content.attachments||[]).map(oldAsset=>{
        if(oldAsset.capsuleDocument!==true||!replacementById.has(oldAsset.documentId))return oldAsset;
        const update=replacementById.get(oldAsset.documentId),key=`${id}:${oldAsset.id}`,entry=documents.entries[key];if(!entry)fail("attachment_unavailable","Capsule document binding is unavailable.");
        if(entry.sha256!==update.expectedSha256)fail("revision_conflict","Capsule document changed after it was read.",{retryable:true,currentSha256:entry.sha256});
        const asset={...oldAsset,...capsuleDocumentAttachment(oldAsset.documentId,update.content),name:oldAsset.name},relative=capsuleDocumentPath(id,oldAsset.documentId);addRawFile(relative,update.content,{replace:true,expectedSha256:update.expectedSha256});documents.entries[key]=documentEntry(id,asset,{kind:"managed",relativePath:relative},this.clock(),entry);replacementById.delete(oldAsset.documentId);return asset;
      });
      if(replacementById.size)fail("attachment_unavailable","Capsule document attachment is unavailable.");
      const content={...cloneJson(current.content),...patch,attachments};
      const objectVersion=summary.objectVersion+1,body={format:"vsc.canvas.capsule",schemaVersion:1,kind:"capsule",id,objectVersion,content};validateCapsuleBody(body);
      const bodyRelative=bodyPath("capsule",id,objectVersion);summary.path=bodyRelative;summary.objectVersion=objectVersion;summary.title=content.title;summary.type=content.type;summary.category=content.category;addFile(bodyRelative,body);
      return {changed:{kind:"capsule",id,...cloneJson(summary)},documents:updates.map(item=>({documentId:item.documentId,bytes:Buffer.byteLength(item.content,"utf8"),sha256:sha256(Buffer.from(item.content,"utf8"))}))};
    });
  }

  async writeCapsuleDocument(command,capsuleId,documentId,markdown,{expectedSha256}={}) {
    const id=validateEntityId(String(capsuleId||"")),docId=validateEntityId(String(documentId||"technical"),"capsule document ID"),text=String(markdown??"");
    return this.commit({...command,operation:"write_capsule_document",fingerprint:{capsuleId:id,documentId:docId,markdown:text,expectedSha256}},async({index,documents,addFile,addRawFile})=>{
      const summary=index.capsules[id];if(!summary)fail("entity_not_found","Canvas capsule does not exist.");
      const current=await this.readJson(summary.path,MAX_BODY_BYTES);validateCapsuleBody(current,{id,objectVersion:summary.objectVersion,title:summary.title,type:summary.type,category:summary.category});
      const allowed=new Set(["technical",...(current.content.documentSet?.additional||[])]);if(!current.content.documentSet||!allowed.has(docId))fail("entity_not_found","Capsule document does not exist.");
      const attachmentId=`capsule-doc-${docId}`,oldAsset=(current.content.attachments||[]).find(item=>item.id===attachmentId),entry=documents.entries[`${id}:${attachmentId}`];if(!oldAsset||!entry)fail("attachment_unavailable","Capsule document binding is unavailable.");
      if(!/^[a-f0-9]{64}$/u.test(String(expectedSha256||"")))fail("validation_failed","expectedSha256 is required.");
      if(entry.sha256!==expectedSha256)fail("revision_conflict","Capsule document changed after it was read.",{retryable:true,currentSha256:entry.sha256});
      const asset={...oldAsset,...capsuleDocumentAttachment(docId,text),name:oldAsset.name},attachments=(current.content.attachments||[]).map(item=>item.id===attachmentId?asset:item),content={...cloneJson(current.content),attachments};
      const objectVersion=summary.objectVersion+1,body={format:"vsc.canvas.capsule",schemaVersion:1,kind:"capsule",id,objectVersion,content};validateCapsuleBody(body);const bodyRelative=bodyPath("capsule",id,objectVersion);summary.path=bodyRelative;summary.objectVersion=objectVersion;addFile(bodyRelative,body);
      const relative=capsuleDocumentPath(id,docId);addRawFile(relative,text,{replace:true,expectedSha256});documents.entries[`${id}:${attachmentId}`]=documentEntry(id,asset,{kind:"managed",relativePath:relative},this.clock(),entry);
      return {changed:{kind:"capsule",id,...cloneJson(summary)},document:{documentId:docId,sha256:asset.sha256,bytes:asset.size}};
    });
  }

  async addCapsuleDocument(command,capsuleId,documentId,markdown,{name=null}={}) {
    const id=validateEntityId(String(capsuleId||"")),docId=validateEntityId(String(documentId||""),"capsule document ID"),text=String(markdown??"");if(docId==="technical")fail("validation_failed","The technical document already exists.");
    return this.commit({...command,operation:"add_capsule_document",fingerprint:{capsuleId:id,documentId:docId,markdown:text,name}},async({index,documents,addFile,addRawFile})=>{
      const summary=index.capsules[id];if(!summary)fail("entity_not_found","Canvas capsule does not exist.");const current=await this.readJson(summary.path,MAX_BODY_BYTES);validateCapsuleBody(current,{id,objectVersion:summary.objectVersion,title:summary.title,type:summary.type,category:summary.category});if(!current.content.documentSet)fail("entity_unavailable","Create the technical document first.");if(current.content.documentSet.additional.includes(docId))fail("command_conflict","Capsule document ID is already in use.");
      const asset={...capsuleDocumentAttachment(docId,text),...(String(name||"").trim()?{name:String(name).trim()}: {})},content={...cloneJson(current.content),documentSet:{additional:[...current.content.documentSet.additional,docId]},attachments:[...(current.content.attachments||[]),asset]},objectVersion=summary.objectVersion+1,body={format:"vsc.canvas.capsule",schemaVersion:1,kind:"capsule",id,objectVersion,content};validateCapsuleBody(body);const bodyRelative=bodyPath("capsule",id,objectVersion),relative=capsuleDocumentPath(id,docId);summary.path=bodyRelative;summary.objectVersion=objectVersion;addFile(bodyRelative,body);addRawFile(relative,text);documents.entries[`${id}:${asset.id}`]=documentEntry(id,asset,{kind:"managed",relativePath:relative},this.clock());return {changed:{kind:"capsule",id,...cloneJson(summary)},document:{documentId:docId,name:asset.name,sha256:asset.sha256,bytes:asset.size}};
    });
  }

  async configureCapsuleDocuments(command,capsuleId,{documents:requested=[]}={}) {
    const id=validateEntityId(String(capsuleId||""));
    if(!Array.isArray(requested))fail("validation_failed","Capsule document catalog must be an array.");
    const catalog=requested.map(item=>({documentId:validateEntityId(String(item?.documentId||""),"capsule document ID"),name:String(item?.name||"").trim()}));
    const ids=new Set();for(const item of catalog){if(item.documentId==="technical")fail("validation_failed","TECHNICAL.md cannot be reordered, renamed or deleted.");if(ids.has(item.documentId))fail("validation_failed","Capsule document IDs must be unique.");ids.add(item.documentId);if(!item.name||item.name.length>180||/[\\/\0]/u.test(item.name))fail("validation_failed","Capsule document name is invalid.");}
    return this.commit({...command,operation:"configure_capsule_documents",fingerprint:{capsuleId:id,documents:catalog}},async({index,documents,addFile,deleteFile})=>{
      const summary=index.capsules[id];if(!summary)fail("entity_not_found","Canvas capsule does not exist.");
      const current=await this.readJson(summary.path,MAX_BODY_BYTES);validateCapsuleBody(current,{id,objectVersion:summary.objectVersion,title:summary.title,type:summary.type,category:summary.category});if(!current.content.documentSet)fail("entity_unavailable","Create the technical document first.");
      const existingIds=new Set(current.content.documentSet.additional||[]);for(const documentId of ids)if(!existingIds.has(documentId))fail("entity_not_found","Capsule document does not exist. Add it before configuring the catalog.");
      const removed=[...existingIds].filter(documentId=>!ids.has(documentId));
      for(const documentId of removed){const attachmentId=`capsule-doc-${documentId}`,key=`${id}:${attachmentId}`,entry=documents.entries[key];if(!entry||entry.locator.kind!=="managed")fail("attachment_unavailable","Capsule document binding is unavailable.");deleteFile(entry.locator.relativePath,{expectedSha256:entry.sha256});delete documents.entries[key];}
      const names=new Map(catalog.map(item=>[item.documentId,item.name]));
      const attachments=(current.content.attachments||[]).filter(item=>item.capsuleDocument!==true||item.documentId==="technical"||ids.has(item.documentId)).map(item=>item.capsuleDocument===true&&names.has(item.documentId)?{...item,name:names.get(item.documentId)}:item);
      const content={...cloneJson(current.content),documentSet:{additional:catalog.map(item=>item.documentId)},attachments},objectVersion=summary.objectVersion+1,body={format:"vsc.canvas.capsule",schemaVersion:1,kind:"capsule",id,objectVersion,content};validateCapsuleBody(body);
      const bodyRelative=bodyPath("capsule",id,objectVersion);summary.path=bodyRelative;summary.objectVersion=objectVersion;addFile(bodyRelative,body);
      return {changed:{kind:"capsule",id,...cloneJson(summary)},documents:[{documentId:"technical",name:"TECHNICAL.md"},...catalog],removedDocumentIds:removed};
    });
  }

  encodeCursor(value) { return Buffer.from(JSON.stringify(value), "utf8").toString("base64url"); }
  decodeCursor(value) {
    try { return JSON.parse(Buffer.from(String(value), "base64url").toString("utf8")); }
    catch (_) { fail("validation_failed", "Cursor is invalid."); }
  }

  projectionFor(index) {
    if (this.projectionCache?.index === index) return this.projectionCache;
    const capsule = [], group = [];
    const append = (target, entityKind, map) => {
      for (const [id, summary] of Object.entries(map)) {
        const normalizedId = id.normalize("NFKC").toLocaleLowerCase("ru-RU");
        const title = String(summary.title || "").normalize("NFKC").toLocaleLowerCase("ru-RU");
        target.push({kind: entityKind, id, summary, normalizedId, title, haystack: `${normalizedId} ${title} ${summary.type || ""} ${summary.category || ""}`.normalize("NFKC").toLocaleLowerCase("ru-RU")});
      }
      target.sort((left, right) => left.title.localeCompare(right.title, "ru-RU") || left.id.localeCompare(right.id, "ru-RU"));
    };
    append(capsule, "capsule", index.capsules); append(group, "group", index.groups);
    const all = [...capsule, ...group].sort((left, right) => left.title.localeCompare(right.title, "ru-RU") || left.id.localeCompare(right.id, "ru-RU"));
    this.projectionCache = {index, capsule, group, all};
    return this.projectionCache;
  }

  async list({kind = "all", query = "", limit = 100, cursor = null} = {}) {
    if (!["all", "capsule", "group"].includes(kind)) fail("validation_failed", "List kind is unsupported.");
    const index = await this.loadIndex();
    const normalizedQuery = String(query || "").normalize("NFKC").toLocaleLowerCase("ru-RU").trim();
    const hardLimit = Math.max(1, Math.min(500, Number.isInteger(limit) ? limit : 100));
    let after = null;
    if (cursor) {
      const decoded = this.decodeCursor(cursor);
      if (decoded.revision !== index.project.revision) fail("cursor_stale", "Cursor belongs to a stale Canvas revision.", {retryable: true, currentRevision: index.project.revision});
      if (decoded.kind !== kind || decoded.query !== normalizedQuery) fail("validation_failed", "Cursor does not match the list request.");
      after = [decoded.score, decoded.title, decoded.id];
    }
    const projection = this.projectionFor(index), source = projection[kind];
    let values;
    if (!normalizedQuery) values = source;
    else {
      const documents=await this.loadDocuments(index),documentNames=new Map();
      for(const entry of Object.values(documents.entries)){if(!index.capsules[entry.capsuleId])continue;const values=documentNames.get(entry.capsuleId)||[];if(entry.displayName)values.push(String(entry.displayName).normalize("NFKC").toLocaleLowerCase("ru-RU"));documentNames.set(entry.capsuleId,values);}
      values = [];
      for (const item of source) {
        const haystack=`${item.haystack} ${(documentNames.get(item.id)||[]).join(" ")}`.trim();if(!haystack.includes(normalizedQuery)) continue;
        const score = item.normalizedId === normalizedQuery ? 0 : item.title === normalizedQuery ? 1 : item.title.startsWith(normalizedQuery) ? 2 : haystack.startsWith(normalizedQuery) ? 3 : 4;
        values.push({...item, score});
      }
      values.sort((left, right) => left.score - right.score || left.title.localeCompare(right.title, "ru-RU") || left.id.localeCompare(right.id, "ru-RU"));
    }
    const scoreOf = item => normalizedQuery ? item.score : 0;
    const startsAfter = item => !after || scoreOf(item) > after[0] || (scoreOf(item) === after[0] && (item.title > after[1] || (item.title === after[1] && item.id > after[2])));
    const page = [];
    for (const item of values) if (startsAfter(item)) { page.push(item); if (page.length > hardLimit) break; }
    const hasMore = page.length > hardLimit;
    if (hasMore) page.pop();
    const last = page.at(-1);
    return {
      revision: index.project.revision,
      items: page.map(item => ({kind: item.kind, id: item.id, ...cloneJson(item.summary)})),
      nextCursor: hasMore && last ? this.encodeCursor({revision: index.project.revision, kind, query: normalizedQuery, score: scoreOf(last), title: last.title, id: last.id}) : null
    };
  }

  async createCapsule(command, input = {}) {
    const id = validateEntityId(String(input.id || `capsule-${this.randomId()}`));
    const initialContent = cloneJson(input.content || {});
    const markdown = typeof input.documentMarkdown === "string" ? input.documentMarkdown : defaultTechnicalMarkdown(initialContent);
    const technicalAsset = capsuleDocumentAttachment("technical", markdown);
    const content = {
      ...initialContent,
      documentSet: {additional: []},
      attachments: [...(initialContent.attachments || []).filter(asset => asset?.capsuleDocument !== true && asset?.id !== technicalAsset.id), technicalAsset]
    };
    return this.commit({...command, operation: "create_capsule", fingerprint: {id, input, markdown}}, ({index, documents, addFile, addRawFile}) => {
      if (index.capsules[id] || index.groups[id]) fail("command_conflict", "Canvas entity ID is already in use.");
      const previousVersion = index.trashRefs
        .filter(ref => ref.entityKind === "capsule" && ref.originalId === id && Number.isInteger(ref.objectVersion))
        .reduce((maximum, ref) => Math.max(maximum, ref.objectVersion), 0);
      const objectVersion = previousVersion + 1;
      const body = {format: "vsc.canvas.capsule", schemaVersion: 1, kind: "capsule", id, objectVersion, content};
      validateCapsuleBody(body);
      const relative = bodyPath("capsule", id, objectVersion);
      const groupIds = uniqueStrings(input.groupIds || []);
      index.capsules[id] = {
        path: relative,
        title: content.title,
        type: content.type,
        category: content.category,
        objectVersion,
        position: {x: number(input.position?.x, 0), y: number(input.position?.y, 0)},
        groupIds,
        ...(input.visualParentGroupId !== undefined ? {visualParentGroupId: input.visualParentGroupId || null} : {})
      };
      addFile(relative, body);
      const documentRelative = capsuleDocumentPath(id, "technical");
      addRawFile(documentRelative, markdown);
      documents.entries[`${id}:${technicalAsset.id}`] = documentEntry(id, technicalAsset, {kind: "managed", relativePath: documentRelative}, this.clock());
      return {created: {kind: "capsule", id, ...cloneJson(index.capsules[id])}};
    });
  }

  async createGroup(command, input = {}) {
    const id = validateEntityId(String(input.id || `group-${this.randomId()}`));
    const content = cloneJson(input.content || {});
    const memberIds = uniqueStrings(input.memberIds || []);
    return this.commit({...command, operation: "create_group", fingerprint: {id, input}}, ({index, addFile}) => {
      if (index.capsules[id] || index.groups[id]) fail("command_conflict", "Canvas entity ID is already in use.");
      for (const capsuleId of memberIds) if (!index.capsules[capsuleId]) fail("dangling_reference", "Group member capsule does not exist.");
      const previousVersion = index.trashRefs
        .filter(ref => ref.entityKind === "group" && ref.originalId === id && Number.isInteger(ref.objectVersion))
        .reduce((maximum, ref) => Math.max(maximum, ref.objectVersion), 0);
      const objectVersion = previousVersion + 1;
      const body = {format: "vsc.canvas.group", schemaVersion: 1, kind: "group", id, objectVersion, content};
      validateGroupBody(body);
      const relative = bodyPath("group", id, objectVersion);
      index.groups[id] = {
        path: relative,
        title: content.title,
        objectVersion,
        position: {x: number(input.position?.x, 0), y: number(input.position?.y, 0)},
        size: {width: Math.max(1, number(input.size?.width, 620)), height: Math.max(1, number(input.size?.height, 380))},
        appearance: isObject(input.appearance) ? cloneJson(input.appearance) : {},
        lockElements: Boolean(input.lockElements),
        parentGroupIds: uniqueStrings(input.parentGroupIds || []),
        ...(input.visualParentGroupId !== undefined ? {visualParentGroupId: input.visualParentGroupId || null} : {})
      };
      for (const capsuleId of memberIds) {
        const summary = index.capsules[capsuleId];
        summary.groupIds = uniqueStrings([...summary.groupIds, id]);
      }
      addFile(relative, body);
      return {created: {kind: "group", id, ...cloneJson(index.groups[id])}};
    });
  }

  async patchCapsule(command, id, patch) {
    validateEntityId(String(id || ""));
    if (!isObject(patch) || !Object.keys(patch).length) fail("validation_failed", "Capsule patch must be a non-empty object.");
    for (const key of CANVAS_KEYS) if (own(patch, key)) fail("validation_failed", "Structural capsule fields require a structural command.");
    const safePatch = cloneJson(patch);
    return this.commit({...command, operation: "patch_capsule", fingerprint: {id, patch: safePatch}}, async ({index, addFile}) => {
      const summary = index.capsules[id];
      if (!summary) fail("entity_not_found", "Canvas capsule does not exist.");
      const current = await this.readJson(summary.path, MAX_BODY_BYTES);
      validateCapsuleBody(current, {id, objectVersion: summary.objectVersion, title: summary.title, type: summary.type, category: summary.category});
      const content = {...cloneJson(current.content), ...safePatch};
      const objectVersion = summary.objectVersion + 1;
      const body = {format: "vsc.canvas.capsule", schemaVersion: 1, kind: "capsule", id, objectVersion, content};
      validateCapsuleBody(body);
      const relative = bodyPath("capsule", id, objectVersion);
      summary.path = relative; summary.objectVersion = objectVersion; summary.title = content.title; summary.type = content.type; summary.category = content.category;
      addFile(relative, body);
      return {changed: {kind: "capsule", id, ...cloneJson(summary)}};
    });
  }

  async updateCapsule(command, id, {contentPatch = null, position = null, groupIds = null, visualParentGroupId = undefined} = {}) {
    validateEntityId(String(id || ""));
    if (contentPatch !== null && (!isObject(contentPatch) || !Object.keys(contentPatch).length)) fail("validation_failed", "Capsule content patch must be a non-empty object.");
    const safePatch = contentPatch === null ? null : cloneJson(contentPatch);
    return this.commit({...command, operation: "update_capsule", fingerprint: {id, contentPatch: safePatch, position, groupIds, visualParentGroupId}}, async ({index, addFile}) => {
      const summary = index.capsules[id];
      if (!summary) fail("entity_not_found", "Canvas capsule does not exist.");
      if (position !== null) summary.position = {x: number(position?.x, NaN), y: number(position?.y, NaN)};
      if (groupIds !== null) summary.groupIds = uniqueStrings(groupIds);
      if (visualParentGroupId !== undefined) summary.visualParentGroupId = visualParentGroupId || null;
      if (safePatch) {
        const current = await this.readJson(summary.path, MAX_BODY_BYTES);
        validateCapsuleBody(current, {id, objectVersion: summary.objectVersion, title: summary.title, type: summary.type, category: summary.category});
        const content = {...cloneJson(current.content), ...safePatch};
        const objectVersion = summary.objectVersion + 1;
        const body = {format: "vsc.canvas.capsule", schemaVersion: 1, kind: "capsule", id, objectVersion, content};
        validateCapsuleBody(body);
        const relative = bodyPath("capsule", id, objectVersion);
        summary.path = relative; summary.objectVersion = objectVersion; summary.title = content.title; summary.type = content.type; summary.category = content.category;
        addFile(relative, body);
      }
      return {changed: {kind: "capsule", id, ...cloneJson(summary)}};
    });
  }

  async attachManagedDocumentReference(command, capsuleId, input = {}) {
    validateEntityId(String(capsuleId || ""));
    const documentId=validateEntityId(String(input.documentId||""),"document ID"),attachmentId=validateEntityId(String(input.attachmentId||`attachment-${this.randomId()}`),"attachment ID");
    const blob=validateRelativePath(String(input.blob||""),"standalone document blob");
    const asset={id:attachmentId,documentId,name:String(input.displayName||documentId),kind:"file",mediaType:String(input.mediaType||"application/octet-stream"),size:Number(input.size||0)};
    return this.commit({...command,operation:"attach_managed_document_reference",fingerprint:{capsuleId,documentId,attachmentId,blob}},async({index,documents,addFile})=>{
      const summary=index.capsules[capsuleId];if(!summary)fail("entity_not_found","Canvas capsule does not exist.");
      const current=await this.readJson(summary.path,MAX_BODY_BYTES);validateCapsuleBody(current,{id:capsuleId,objectVersion:summary.objectVersion,title:summary.title,type:summary.type,category:summary.category});
      const attachments=Array.isArray(current.content.attachments)?cloneJson(current.content.attachments):[];
      if(attachments.some(item=>item.id===attachmentId))fail("command_conflict","Attachment ID is already in use.");
      if(attachments.some(item=>item.documentId===documentId))fail("command_conflict","Document is already placed in this capsule.");
      attachments.push(asset);
      const content={...cloneJson(current.content),attachments},objectVersion=summary.objectVersion+1,body={format:"vsc.canvas.capsule",schemaVersion:1,kind:"capsule",id:capsuleId,objectVersion,content};validateCapsuleBody(body);
      const relative=bodyPath("capsule",capsuleId,objectVersion);summary.path=relative;summary.objectVersion=objectVersion;addFile(relative,body);
      documents.entries[`${capsuleId}:${attachmentId}`]=documentEntry(capsuleId,asset,{kind:"managed",relativePath:blob},this.clock());
      return {changed:{kind:"capsule",id:capsuleId,...cloneJson(summary)},documentBinding:{capsuleId,attachmentId,documentId}};
    });
  }

  async tombstoneManagedDocumentBindings(command, documentId) {
    const id=validateEntityId(String(documentId||""),"document ID");
    return this.commit({...command,operation:"tombstone_managed_document_bindings",fingerprint:{documentId:id}},({documents})=>{
      const changed=[],changedAt=this.clock();
      for(const [bindingKey,entry] of Object.entries(documents.entries)){
        if(entry.metadata?.documentId!==id)continue;
        entry.status="unavailable";entry.updatedAt=changedAt;changed.push(bindingKey);
      }
      return {changedBindings:changed,documentId:id};
    });
  }

  async updateGroup(command, id, {contentPatch = null, position = null, size = null, appearancePatch = null, lockElements = undefined, parentGroupIds = null, visualParentGroupId = undefined, memberIds = null} = {}) {
    validateEntityId(String(id || ""));
    if (contentPatch !== null && (!isObject(contentPatch) || !Object.keys(contentPatch).length)) fail("validation_failed", "Group content patch must be a non-empty object.");
    if (appearancePatch !== null && !isObject(appearancePatch)) fail("validation_failed", "Group appearance patch must be an object.");
    const safePatch = contentPatch === null ? null : cloneJson(contentPatch);
    const safeAppearance = appearancePatch === null ? null : cloneJson(appearancePatch);
    const safeMemberIds = memberIds === null ? null : uniqueStrings(memberIds);
    return this.commit({...command, operation: "update_group", fingerprint: {id, contentPatch: safePatch, position, size, appearancePatch: safeAppearance, lockElements, parentGroupIds, visualParentGroupId, memberIds: safeMemberIds}}, async ({index, addFile}) => {
      const summary = index.groups[id];
      if (!summary) fail("entity_not_found", "Canvas group does not exist.");
      if (position !== null) summary.position = {x: number(position?.x, NaN), y: number(position?.y, NaN)};
      if (size !== null) summary.size = {width: Math.max(1, number(size?.width, NaN)), height: Math.max(1, number(size?.height, NaN))};
      if (safeAppearance) summary.appearance = {...cloneJson(summary.appearance), ...safeAppearance};
      if (lockElements !== undefined) summary.lockElements = Boolean(lockElements);
      if (parentGroupIds !== null) summary.parentGroupIds = uniqueStrings(parentGroupIds);
      if (visualParentGroupId !== undefined) summary.visualParentGroupId = visualParentGroupId || null;
      if (safeMemberIds !== null) {
        for (const capsuleId of safeMemberIds) if (!index.capsules[capsuleId]) fail("dangling_reference", "Group member capsule does not exist.");
        const desired = new Set(safeMemberIds);
        for (const [capsuleId, capsule] of Object.entries(index.capsules)) {
          if (desired.has(capsuleId)) capsule.groupIds = uniqueStrings([...capsule.groupIds, id]);
          else if (capsule.groupIds.includes(id)) {
            capsule.groupIds = capsule.groupIds.filter(groupId => groupId !== id);
            if (capsule.visualParentGroupId === id) capsule.visualParentGroupId = null;
          }
        }
      }
      if (safePatch) {
        const current = await this.readJson(summary.path, MAX_BODY_BYTES);
        validateGroupBody(current, {id, objectVersion: summary.objectVersion, title: summary.title});
        const content = {...cloneJson(current.content), ...safePatch};
        const objectVersion = summary.objectVersion + 1;
        const body = {format: "vsc.canvas.group", schemaVersion: 1, kind: "group", id, objectVersion, content};
        validateGroupBody(body);
        const relative = bodyPath("group", id, objectVersion);
        summary.path = relative; summary.objectVersion = objectVersion; summary.title = content.title;
        addFile(relative, body);
      }
      return {changed: {kind: "group", id, ...cloneJson(summary)}};
    });
  }

  async moveCapsule(command, id, position) {
    validateEntityId(String(id || ""));
    return this.commit({...command, operation: "move_capsule", fingerprint: {id, position}}, ({index}) => {
      const summary = index.capsules[id]; if (!summary) fail("entity_not_found", "Canvas capsule does not exist.");
      summary.position = {x: number(position?.x, NaN), y: number(position?.y, NaN)};
      return {changed: {kind: "capsule", id, ...cloneJson(summary)}};
    });
  }

  async moveImplementationCapsule(command, id, position, {expectedLayoutRevision, expectedProjectId = null} = {}) {
    validateEntityId(String(id || ""));
    if (!Number.isSafeInteger(expectedLayoutRevision) || expectedLayoutRevision < 0 || !Number.isFinite(position?.x) || !Number.isFinite(position?.y) ||
      expectedProjectId !== null && (typeof expectedProjectId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(expectedProjectId))) fail("validation_failed", "Technical placement request is invalid.");
    return this.commit({...command, [SYSTEM_WRITE]: true, operation: "move_implementation_capsule", fingerprint: {id, position, expectedLayoutRevision, expectedProjectId}}, ({index}) => {
      if (expectedProjectId !== null && index.project.projectId !== expectedProjectId) fail("project_mismatch", "Technical placement belongs to another project.");
      if (index.schemaVersion !== 2 || index.spaces.implementation.lifecycle !== "ready") fail("entity_unavailable", "Implementation space is not ready.");
      const space = index.spaces.implementation;
      if (space.layoutRevision !== expectedLayoutRevision) fail("revision_conflict", "Implementation layout changed.");
      if (!space.capsuleIds.includes(id)) fail("ownership_violation", "Technical placement target is not in implementation space.");
      const summary = index.capsules[id];
      if (!summary) fail("entity_not_found", "Technical capsule does not exist.");
      summary.position = {x: position.x, y: position.y};
      refreshImplementationGroupFrames(index, summary.groupIds || []);
      space.layoutRevision += 1;
      return {layoutRevision: space.layoutRevision, changed: {kind: "capsule", id, position: cloneJson(summary.position)}};
    });
  }

  async arrangeImplementation(command, {layout, expectedLayoutRevision, expectedProjectId = null} = {}) {
    if (!LAYOUTS.includes(layout) || !Number.isSafeInteger(expectedLayoutRevision) || expectedLayoutRevision < 0 ||
      expectedProjectId !== null && (typeof expectedProjectId !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(expectedProjectId))) fail("validation_failed", "Technical arrangement request is invalid.");
    return this.commit({...command, [SYSTEM_WRITE]: true, operation: "arrange_implementation", fingerprint: {layout, expectedLayoutRevision, expectedProjectId}}, async ({index}) => {
      if (expectedProjectId !== null && index.project.projectId !== expectedProjectId) fail("project_mismatch", "Technical arrangement belongs to another project.");
      if (index.schemaVersion !== 2 || index.spaces.implementation.lifecycle !== "ready") fail("entity_unavailable", "Implementation space is not ready.");
      const space = index.spaces.implementation;
      if (space.layoutRevision !== expectedLayoutRevision) fail("revision_conflict", "Implementation layout changed.");
      const positions = await layoutImplementationGraphAsync(index, layout);
      for (const [id, position] of positions) index.capsules[id].position = position;
      // Group frames are presentation state and follow the complete member graph.
      refreshImplementationGroupFrames(index);
      space.layoutRevision += 1;
      return {layoutRevision: space.layoutRevision};
    });
  }

  async setImplementationViewport(command, {viewport, expectedViewport} = {}) {
    const valid = value => isObject(value) && Object.keys(value).length === 3 &&
      ["x", "y", "zoom"].every(key => Object.hasOwn(value, key)) &&
      [value.x, value.y, value.zoom].every(Number.isFinite) && value.zoom >= 0.05 && value.zoom <= 8;
    if (!valid(viewport) || !valid(expectedViewport)) fail("validation_failed", "Technical viewport request is invalid.");
    return this.commit({...command, [SYSTEM_WRITE]: true, operation: "set_implementation_viewport",
      fingerprint: {viewport, expectedViewport}}, ({index}) => {
      if (index.schemaVersion !== 2 || index.spaces.implementation.lifecycle !== "ready")
        fail("entity_unavailable", "Implementation space is not ready.");
      const space = index.spaces.implementation;
      if (!sameJson(space.viewport, expectedViewport)) fail("revision_conflict", "Implementation viewport changed.");
      space.viewport = cloneJson(viewport);
      return {viewport: cloneJson(viewport)};
    });
  }

  async setImplementationViewState(command, {patch, expectedPreferencesRevision, expectedProjectId = null} = {}) {
    validateViewPatch(patch);
    if (!Number.isSafeInteger(expectedPreferencesRevision) || expectedPreferencesRevision < 0)
      fail("validation_failed", "View preferences revision is invalid.");
    if (expectedProjectId !== null && (typeof expectedProjectId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(expectedProjectId)))
      fail("validation_failed", "View project is invalid.");
    return this.commit({...command, [VIEW_WRITE]: true, operation: "set_implementation_view_state",
      fingerprint: {patch, expectedPreferencesRevision, expectedProjectId}}, async ({index, addRawFile}) => {
      if (expectedProjectId !== null && index.project.projectId !== expectedProjectId)
        fail("project_mismatch", "View state belongs to another project.");
      if (index.schemaVersion !== 2) fail("entity_unavailable", "View state needs a materialized Canvas.");
      const store = new ViewPreferencesStore({
        storeRoot: path.join(this.storeRoot, "implementation-map", "view"),
        projectId: index.project.projectId});
      const current = await store.readPublishedState(index.project.revision);
      if (current.revision !== expectedPreferencesRevision)
        fail("revision_conflict", "View preferences changed.", {currentPreferences: current});
      const preferencesPatch = {...patch};
      delete preferencesPatch.viewport;
      if (preferencesPatch.selectedCapsule?.implementation !== undefined &&
        preferencesPatch.selectedCapsule.implementation !== null &&
        !index.spaces.implementation.capsuleIds.includes(preferencesPatch.selectedCapsule.implementation))
        fail("validation_failed", "Technical selection is outside implementation space.");
      let preferences;
      try { preferences = applyViewPatch(current, preferencesPatch, expectedPreferencesRevision); }
      catch (error) { if (error.code === "INVALID_REQUEST") fail("validation_failed", "View preferences patch is invalid."); throw error; }
      if (patch.viewport) {
        const {spaceId, value} = patch.viewport;
        index.spaces[spaceId].viewport = cloneJson(value);
        if (spaceId === "ideas") {
          index.canvas.panX = value.x;
          index.canvas.panY = value.y;
          index.canvas.zoom = value.zoom;
        }
      }
      const publicationRevision = index.project.revision + 1;
      addRawFile(`implementation-map/view/view-preferences-${publicationRevision}.json`,
        store.publishedRecord(preferences, publicationRevision));
      return {preferences, viewport: {
        ideas: cloneJson(index.spaces.ideas.viewport),
        implementation: cloneJson(index.spaces.implementation.viewport)
      }};
    });
  }

  async readImplementationMapReceipt({sessionId, input, execution, removeEvidence = null, transitionEvidence = null} = {},
    {recoveryRemoveEvidenceDigest = null, recoveryTransitionEvidenceDigest = null} = {}) {
    if (typeof sessionId !== "string" || !/^ims_[A-Za-z0-9._:-]+$/u.test(sessionId) ||
      !/^imc_[A-Za-z0-9._:-]+$/u.test(execution?.applyCommandId) ||
      !/^[a-f0-9]{64}$/u.test(execution?.executionDigest) ||
      !/^[a-f0-9]{64}$/u.test(input?.preconditions?.codeFingerprint) ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(input?.projectId)) fail("validation_failed", "Implementation receipt request is invalid.");
    if (recoveryRemoveEvidenceDigest !== null &&
      (!/^[a-f0-9]{64}$/u.test(recoveryRemoveEvidenceDigest) || !removeEvidence ||
        !Array.isArray(removeEvidence.readTexts) ||
        removeEvidence.readTexts.length || removeEvidence.outline?.mechanisms?.length ||
        removeEvidence.outline?.globalDiagnostics?.length))
      fail("validation_failed", "Recovery removal evidence is invalid.");
    if (recoveryTransitionEvidenceDigest !== null &&
      (!/^[a-f0-9]{64}$/u.test(recoveryTransitionEvidenceDigest) || !transitionEvidence ||
        transitionEvidence.answers?.length || transitionEvidence.outline?.mechanisms?.length ||
        transitionEvidence.outline?.relations?.length))
      fail("validation_failed", "Recovery transition evidence is invalid.");
    if ((await this.loadIndex()).project.projectId !== input.projectId)
      fail("project_mismatch", "Implementation receipt belongs to another project.");
    const fingerprint = sha256(JSON.stringify({operation: "apply_implementation_map_plan", input: {
      executionDigest: execution.executionDigest, sessionId, codeFingerprint: input.preconditions.codeFingerprint,
      projectId: input.projectId,
      ...(removeEvidence === null ? {} : {removeEvidenceDigest: recoveryRemoveEvidenceDigest || canonicalDigest(removeEvidence)}),
      ...(transitionEvidence === null ? {} : {transitionEvidenceDigest: recoveryTransitionEvidenceDigest || canonicalDigest(transitionEvidence)})
    }}));
    return this.readReceipt(execution.applyCommandId, fingerprint);
  }

  async applyImplementationMapPlan(command, {sessionId, input, plan, draftManifest, draftContents, execution, certificate, removeEvidence = null, transitionEvidence = null} = {}) {
    const closure = validatePlanClosure({sessionId, plan, draftManifest, draftContents,
      execution, removeEvidence, transitionEvidence});
    if (!input || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(input.projectId) || !isObject(input.preconditions) || canonicalJson(input.preconditions) !== canonicalJson(plan.preconditions) || input.code?.fingerprint !== plan.preconditions.codeFingerprint || !Array.isArray(input.implementation?.capsules)) fail("validation_failed", "Implementation input does not match the plan.");
    validatePlanCoverage(plan, input);
    const pre = plan.preconditions;
    return this.commit({
      ...command, [SYSTEM_WRITE]: true, commandId: execution.applyCommandId,
      baseRevision: pre.projectRevision, operation: "apply_implementation_map_plan",
      fingerprint: {executionDigest: execution.executionDigest, sessionId, codeFingerprint: pre.codeFingerprint,
        projectId: input.projectId,
        ...(removeEvidence === null ? {} : {removeEvidenceDigest: canonicalDigest(removeEvidence)}),
        ...(transitionEvidence === null ? {} : {transitionEvidenceDigest: canonicalDigest(transitionEvidence)})}
    }, async ({index, documents, addRawFile}) => {
      const checked = validatePlanClosure({sessionId, plan, draftManifest, draftContents,
        execution, removeEvidence, transitionEvidence});
      validatePlanCoverage(plan, input);
      const current = await this.loadIndex();
      const {spaces, technical, currentDocuments, versionById, bodyDigests} = await verifyImplementationSnapshot(this, current, input, pre);
      if (!closure.writes.length && !closure.removals.length && technical.lifecycle === "ready")
        fail("validation_failed", "A verified no-op uses the result path without a Canvas commit.");
      try {
        validateTransitionGraphClosure(plan, current);
        if (plan.transitions.length) await replayTransitionCommitProof({repository: this, current,
          documents: currentDocuments, input, plan, sessionId, evidence: transitionEvidence,
          draftContents, checkedAt: certificate?.checkedAt});
      } catch (error) {
        if (error instanceof TypeError) fail("validation_failed", "Structural replacement proof is invalid.");
        throw error;
      }
      await verifyImplementationRemovals(this, current, currentDocuments, input, plan, sessionId, removeEvidence);
      if (current.schemaVersion === 1) {
        index.schemaVersion = 2;
        index.project.schemaEpoch = 2;
        index.spaces = cloneJson(spaces);
        index.spaces.ideas.revision = current.project.revision;
      }
      const target = index.spaces.implementation;
      const initialMaterialization = target.lifecycle === "absent";
      const nextPosition = createImplementationPlacer(target.capsuleIds.map(id => index.capsules[id].position));
      const place = () => {
        let point;
        try { point = nextPosition(); }
        catch (error) {
          if (error instanceof RangeError) fail("resource_limit_exceeded", "Technical layout has no free placement.");
          throw error;
        }
        return point;
      };
      let created = 0, updated = 0, removed = 0;
      const identities = new Set(technical.capsuleIds.map(id => versionById.get(id).mechanismId));
      for (const operation of plan.operations) {
        if (!operation.writeAllowed) continue;
        if (operation.action === "REMOVE") {
          const id = operation.targetCapsuleId;
          delete index.capsules[id];
          delete documents.entries[`${id}:capsule-doc-technical`];
          target.capsuleIds = target.capsuleIds.filter(value => value !== id);
          target.layoutItemIds = target.layoutItemIds.filter(value => value !== id);
          bodyDigests.delete(id);
          identities.delete(operation.mechanismId);
          removed += 1;
          continue;
        }
        if (operation.action === "GRAPH_UPDATE") continue;
        const mutation = operation.mutations[0], bodyDraft = checked.drafts.get(mutation.bodyDraftId), documentDraft = checked.drafts.get(mutation.documentDraftId), body = bodyDraft.value, asset = body.content.attachments[0];
        const id = mutation.capsuleId;
        if (operation.action === "CREATE") {
          if (index.capsules[id] || index.groups[id] || index.trashRefs.some(ref => ref.originalId === id) || identities.has(operation.mechanismId)) fail("command_conflict", "Technical CREATE collides with an existing entity or mechanism.");
          identities.add(operation.mechanismId);
          const relative = bodyPath("capsule", id, 1);
          index.capsules[id] = {path: relative, title: body.content.title, type: body.content.type, category: body.content.category, objectVersion: 1, position: place(), groupIds: []};
          target.capsuleIds.push(id); target.layoutItemIds.push(id); created += 1;
        } else {
          if (!target.capsuleIds.includes(id)) fail("ownership_violation", "Technical UPDATE target is outside implementation space.");
          const summary = index.capsules[id], prior = currentDocuments.entries[`${id}:capsule-doc-technical`];
          if (summary.objectVersion !== mutation.expectedObjectVersion || prior.sha256 !== mutation.expectedDocumentDigest || versionById.get(id).mechanismId !== operation.mechanismId) fail("revision_conflict", "Technical UPDATE preconditions changed.");
          summary.path = bodyPath("capsule", id, body.objectVersion);
          summary.objectVersion = body.objectVersion;
          summary.title = body.content.title; summary.type = body.content.type; summary.category = body.content.category;
          updated += 1;
        }
        addRawFile(index.capsules[id].path, bodyDraft.bytes);
        const documentRelative = immutableImplementationDocumentPath(id, documentDraft.sha256);
        const exists = await fs.stat(this.absolute(documentRelative)).then(stat => stat.isFile()).catch(error => error?.code === "ENOENT" ? false : Promise.reject(error));
        if (exists) {
          if (sha256(await this.readBytes(documentRelative, 2 * 1024 * 1024)) !== documentDraft.sha256) fail("validation_failed", "Immutable technical document has an unexpected digest.");
        } else addRawFile(documentRelative, documentDraft.bytes);
        const key = `${id}:${asset.id}`;
        documents.entries[key] = documentEntry(id, asset, {kind: "managed", relativePath: documentRelative}, this.clock(), documents.entries[key]);
        bodyDigests.set(id, bodyDraft.sha256);
      }
      const systemIds = new Set(target.capsuleIds), priorSystemIds = new Set(technical.capsuleIds);
      const graphTouched = new Map(plan.operations.filter(item => item.action === "GRAPH_UPDATE")
        .map(item => [item.operationId, new Set()]));
      if (initialMaterialization) {
        const domains = new Map();
        for (const operation of plan.operations) if (operation.action === "CREATE") {
          const body = checked.drafts.get(operation.mutations[0].bodyDraftId).value;
          const domain = domainForEvidence(body.content.implementationMap.evidenceRefs);
          if (!domain) continue;
          const members = domains.get(domain) || [];
          members.push(operation.targetCapsuleId);
          domains.set(domain, members);
        }
        const expected = domains.size < 2 ? [] : [...domains].map(([domain, members]) =>
          ({groupId: domainGroupId(domain), memberCapsuleIds: members.sort()}))
          .sort((left, right) => left.groupId < right.groupId ? -1 : left.groupId > right.groupId ? 1 : 0);
        const actual = [...checked.groups].sort((left, right) =>
          left.groupId < right.groupId ? -1 : left.groupId > right.groupId ? 1 : 0);
        if (!sameJson(actual, expected))
          fail("validation_failed", "Initial technical domains differ from the code evidence.");
      }
      for (const group of checked.groups) {
        const groupOperation = plan.operations.find(operation => operation.mutations.some(item =>
          item.kind === "put-group" && item.groupId === group.groupId));
        const graphOnly = groupOperation?.action === "GRAPH_UPDATE";
        if (!target.groupIds.includes(group.groupId)) {
          if (graphOnly) fail("validation_failed", "Graph update cannot create an unproved group.");
          if (!initialMaterialization || index.groups[group.groupId] ||
            index.capsules[group.groupId] ||
            index.trashRefs.some(ref => ref.originalId === group.groupId))
            fail("validation_failed", "Technical group is unavailable in implementation space.");
          const body = checked.drafts.get(plan.operations.find(operation => operation.action === "CREATE" &&
            operation.mutations.some(item => item.kind === "put-group" &&
              item.groupId === group.groupId)).mutations[0].bodyDraftId).value;
          const domain = domainForEvidence(body.content.implementationMap.evidenceRefs);
          if (!domain || domainGroupId(domain) !== group.groupId)
            fail("validation_failed", "Technical domain identity differs from its evidence.");
          const groupBody = {format: "vsc.canvas.group", schemaVersion: 1, kind: "group",
            id: group.groupId, objectVersion: 1,
            content: {title: domain, description: "Область кода", spaceId: "implementation"}};
          validateGroupBody(groupBody);
          const relative = bodyPath("group", group.groupId, 1);
          addRawFile(relative, Buffer.from(canonicalJson(groupBody), "utf8"));
          index.groups[group.groupId] = {path: relative, title: domain, objectVersion: 1,
            position: {x: 0, y: 0}, size: {width: 620, height: 380},
            appearance: {}, lockElements: false, parentGroupIds: []};
          target.groupIds.push(group.groupId); target.layoutItemIds.push(group.groupId);
        }
        if (!index.groups[group.groupId])
          fail("validation_failed", "Technical group body is unavailable.");
        const members = new Set(group.memberCapsuleIds);
        const currentMembers = target.capsuleIds.filter(id =>
          index.capsules[id].groupIds.includes(group.groupId));
        if (graphOnly) {
          if (plan.command === "add-missing" || !technical.groupIds.includes(group.groupId) ||
            group.memberCapsuleIds.some(id => !systemIds.has(id)))
            fail("validation_failed", "Graph group update exceeds the verified implementation space.");
          const changed = new Set([...currentMembers.filter(id => !members.has(id)),
            ...group.memberCapsuleIds.filter(id => !currentMembers.includes(id))]);
          if (!changed.size || [...changed].some(id => !["NO_CHANGE", "UPDATE", "CREATE"].includes(
              plan.operations.find(item => item.targetCapsuleId === id)?.action)))
            fail("validation_failed", "Graph group dependency closure is incomplete.");
          for (const id of changed) graphTouched.get(groupOperation.operationId).add(id);
          const title = index.groups[group.groupId].title;
          for (const id of group.memberCapsuleIds.filter(id => !currentMembers.includes(id))) {
            const operation = plan.operations.find(item => item.targetCapsuleId === id);
            const refs = operation?.action === "CREATE" || operation?.action === "UPDATE"
              ? checked.drafts.get(operation.mutations[0].bodyDraftId)?.value?.content?.implementationMap?.evidenceRefs
              : (await this.readBody("capsule", id, current)).body.content.implementationMap.evidenceRefs;
            if (!Array.isArray(refs) || !refs.length || refs.some(ref => !ref.path.startsWith(`${title}/`)))
              fail("validation_failed", "Graph group member differs from code evidence.");
          }
          for (const id of changed) {
            const groupIds = new Set(index.capsules[id].groupIds);
            if (members.has(id)) groupIds.add(group.groupId); else groupIds.delete(group.groupId);
            index.capsules[id].groupIds = [...groupIds].sort();
            if (!members.has(id) && index.capsules[id].visualParentGroupId === group.groupId)
              index.capsules[id].visualParentGroupId = null;
          }
          continue;
        }
        if (currentMembers.some(id => !members.has(id)) ||
          group.memberCapsuleIds.some(id => !systemIds.has(id) ||
            priorSystemIds.has(id) && !currentMembers.includes(id)))
          fail("validation_failed", "Technical group mutation changes existing membership.");
        for (const id of group.memberCapsuleIds) if (!priorSystemIds.has(id)) {
          const operation = plan.operations.find(item => item.action === "CREATE" &&
            item.targetCapsuleId === id);
          const refs = checked.drafts.get(operation?.mutations[0]?.bodyDraftId)?.value
            ?.content?.implementationMap?.evidenceRefs;
          const title = index.groups[group.groupId].title;
          if (!Array.isArray(refs) || !refs.length ||
            refs.some(ref => !ref.path.startsWith(`${title}/`)))
            fail("validation_failed", "Technical group member differs from code evidence.");
          index.capsules[id].groupIds = [...new Set([...index.capsules[id].groupIds,
            group.groupId])].sort();
        }
      }
      for (const removal of checked.removedGroups) {
        const groupId = removal.groupId, priorCapsule = current.capsules[removal.from];
        if (removal.from === null) {
          const graphOperation = plan.operations.find(operation => operation.action === "GRAPH_UPDATE" &&
            operation.mutations.some(item => item.kind === "remove-group" && item.groupId === groupId));
          const currentMembers = target.capsuleIds.filter(id => index.capsules[id].groupIds.includes(groupId));
          if (!graphOperation || !technical.groupIds.includes(groupId) || !index.groups[groupId] ||
            !currentMembers.length ||
            currentMembers.some(id => !["NO_CHANGE", "UPDATE", "CREATE"].includes(
                plan.operations.find(item => item.targetCapsuleId === id)?.action)) ||
            target.groupIds.some(id => id !== groupId &&
              index.groups[id].parentGroupIds.includes(groupId)) ||
            index.groupConnections.some(link => link.from.id === groupId || link.to.id === groupId))
            fail("validation_failed", "Graph group removal has unverified members or links.");
          for (const id of currentMembers) graphTouched.get(graphOperation.operationId).add(id);
          for (const id of currentMembers) {
            index.capsules[id].groupIds = index.capsules[id].groupIds.filter(value => value !== groupId);
            if (index.capsules[id].visualParentGroupId === groupId)
              index.capsules[id].visualParentGroupId = null;
          }
          delete index.groups[groupId];
          target.groupIds = target.groupIds.filter(id => id !== groupId);
          target.layoutItemIds = target.layoutItemIds.filter(id => id !== groupId);
          continue;
        }
        if (!technical.groupIds.includes(groupId) || !index.groups[groupId] ||
          !priorCapsule?.groupIds.includes(groupId) ||
          target.capsuleIds.some(id => index.capsules[id].groupIds.includes(groupId)) ||
          target.groupIds.some(id => id !== groupId &&
            index.groups[id].parentGroupIds.includes(groupId)) ||
          index.groupConnections.some(link =>
            link.from.id === groupId || link.to.id === groupId))
          fail("validation_failed", "Technical group removal has surviving members or links.");
        for (const id of target.capsuleIds)
          if (index.capsules[id].visualParentGroupId === groupId)
            index.capsules[id].visualParentGroupId = null;
        for (const id of target.groupIds)
          if (id !== groupId && index.groups[id].visualParentGroupId === groupId)
            index.groups[id].visualParentGroupId = null;
        delete index.groups[groupId];
        target.groupIds = target.groupIds.filter(id => id !== groupId);
        target.layoutItemIds = target.layoutItemIds.filter(id => id !== groupId);
      }
      for (const removal of checked.removedConnections) {
        const link = index.connections.find(item => item.id === removal.connectionId);
        const graphOperation = removal.from === null ? plan.operations.find(operation =>
          operation.action === "GRAPH_UPDATE" && operation.mutations.some(item =>
            item.kind === "remove-connection" && item.connectionId === removal.connectionId)) : null;
        if (graphOperation) {
          const source = plan.operations.find(item => item.targetCapsuleId === link?.from.id);
          const destination = plan.operations.find(item => item.targetCapsuleId === link?.to.id);
          if (source?.action !== "UPDATE" || !destination ||
            !graphOperation.dependencies.includes(source.operationId) ||
            !graphOperation.dependencies.includes(destination.operationId))
            fail("validation_failed", "Graph connection removal lacks updated document endpoints.");
          const draft = checked.drafts.get(source.mutations[0].documentDraftId)?.value;
          const line = technicalRelationLine(link.label, current.capsules[link.to.id].title);
          const survives = index.connections.some(item => item.id !== link.id &&
            item.from.id === link.from.id && item.label === link.label &&
            index.capsules[item.to.id]?.title === current.capsules[link.to.id].title);
          if (typeof draft !== "string" || !survives && draft.split("\n").includes(line))
            fail("validation_failed", "Graph connection removal leaves a stale document relation.");
          graphTouched.get(graphOperation.operationId).add(link.from.id);
          graphTouched.get(graphOperation.operationId).add(link.to.id);
        }
        if (!target.connectionIds.includes(removal.connectionId) || !link ||
          removal.from !== null && link.from.id !== removal.from ||
          !priorSystemIds.has(link.from.id) || !priorSystemIds.has(link.to.id) || plan.command === "add-missing")
          fail("validation_failed", "Technical connection removal is outside the verified graph.");
        index.connections = index.connections.filter(item => item.id !== removal.connectionId);
        target.connectionIds = target.connectionIds.filter(id => id !== removal.connectionId);
      }
      for (const id of checked.removals) if ([...index.connections, ...index.groupConnections].some(link =>
        link.from.id === id || link.to.id === id))
        fail("validation_failed", "A removed technical target still has graph connections.");
      const existingLinks = new Set([...index.connections, ...index.groupConnections].map(link => link.id));
      const semanticLinks = new Set(index.connections.filter(link => target.connectionIds.includes(link.id))
        .map(link => `${link.from.id}\0${link.to.id}\0${link.label || ""}`));
      for (const link of checked.connections) {
        const tuple = `${link.from.id}\0${link.to.id}\0${link.label}`;
        const graphOperation = plan.operations.find(operation => operation.action === "GRAPH_UPDATE" &&
          operation.mutations.some(item => item.kind === "put-connection" && item.connectionId === link.id));
        if (graphOperation) {
          const source = plan.operations.find(item => item.targetCapsuleId === link.from.id);
          const destination = plan.operations.find(item => item.targetCapsuleId === link.to.id);
          if (!source || !["CREATE", "UPDATE"].includes(source.action) || !destination ||
            !graphOperation.dependencies.includes(source.operationId) ||
            !graphOperation.dependencies.includes(destination.operationId))
            fail("validation_failed", "Graph connection lacks synchronized document endpoints.");
          const draft = checked.drafts.get(source.mutations[0].documentDraftId)?.value;
          const line = technicalRelationLine(link.label, index.capsules[link.to.id].title);
          if (typeof draft !== "string" || !draft.split("\n").includes(line))
            fail("validation_failed", "Graph connection is absent from its technical document.");
          graphTouched.get(graphOperation.operationId).add(link.from.id);
          graphTouched.get(graphOperation.operationId).add(link.to.id);
        }
        if (existingLinks.has(link.id) || semanticLinks.has(tuple) || !systemIds.has(link.from.id) || !systemIds.has(link.to.id) ||
          plan.command === "add-missing" && technical.capsuleIds.includes(link.from.id) && technical.capsuleIds.includes(link.to.id))
          fail("validation_failed", "Technical connection collides or crosses a space.");
        index.connections.push(link);
        target.connectionIds.push(link.id);
        existingLinks.add(link.id); semanticLinks.add(tuple);
      }
      for (const operation of plan.operations.filter(item => item.action === "GRAPH_UPDATE")) {
        const touched = graphTouched.get(operation.operationId);
        const dependencies = new Set(operation.dependencies.map(operationId =>
          plan.operations.find(item => item.operationId === operationId)?.targetCapsuleId));
        if (!touched?.size || dependencies.has(null) || dependencies.has(undefined) ||
          dependencies.size !== touched.size || [...touched].some(id => !dependencies.has(id)))
          fail("validation_failed", "Graph dependency closure does not match its changed endpoints.");
      }
      const contained = new Map(target.capsuleIds.map(id => [id, []]));
      for (const link of index.connections) if (target.connectionIds.includes(link.id) && link.label === "contains")
        contained.get(link.from.id).push(link.to.id);
      const activeContains = new Set(), visitedContains = new Set();
      function visitContains(id) {
        if (activeContains.has(id)) fail("validation_failed", "Technical contains relation is cyclic.");
        if (visitedContains.has(id)) return;
        activeContains.add(id);
        for (const next of contained.get(id)) visitContains(next);
        activeContains.delete(id); visitedContains.add(id);
      }
      for (const id of contained.keys()) visitContains(id);
      target.capsuleIds.sort(); target.groupIds.sort(); target.layoutItemIds.sort(); target.connectionIds.sort();
      target.lifecycle = "ready";
      if (initialMaterialization && created) {
        for (const [id, position] of await layoutImplementationGraphAsync(index, "domains")) index.capsules[id].position = position;
      }
      refreshImplementationGroupFrames(index);
      target.semanticRevision += 1;
      if (created || removed) target.layoutRevision += 1;
      target.lastCommittedSessionId = sessionId;
      const digest = implementationSemanticDigest(index, documents, bodyDigests);
      const certificateKeys = ["status", "checkedAt", "implementationSemanticRevision", "implementationDigest", "codeFingerprint", "modelCapabilityDigest", "commandSettingsDigest", "analysisPolicyRevision"];
      if (!isObject(certificate) || Object.keys(certificate).length !== certificateKeys.length || certificateKeys.some(key => !own(certificate, key)) || !["CURRENT", "CURRENT_WITH_ATTENTION", "MISSING_CHECKED_NOT_FULLY_VERIFIED"].includes(certificate.status) || certificate.implementationSemanticRevision !== target.semanticRevision || certificate.implementationDigest !== digest || certificate.codeFingerprint !== pre.codeFingerprint || certificate.commandSettingsDigest !== pre.commandSettingsDigest || certificate.analysisPolicyRevision !== pre.analysisPolicyRevision || !/^[a-f0-9]{64}$/u.test(certificate.modelCapabilityDigest || "") || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(certificate.checkedAt) || Number.isNaN(Date.parse(certificate.checkedAt))) fail("validation_failed", "Implementation certificate does not match publication.");
      if (plan.diagnostics.some(item => item.severity === "blocking")) fail("validation_failed", "Blocking analysis diagnostic cannot be published.");
      const attention = plan.operations.some(operation => operation.action === "ATTENTION") || plan.diagnostics.some(item => item.severity === "attention");
      if ((plan.command === "add-missing") !== (certificate.status === "MISSING_CHECKED_NOT_FULLY_VERIFIED") || (plan.command !== "add-missing" && (attention !== (certificate.status === "CURRENT_WITH_ATTENTION")))) fail("validation_failed", "Implementation status does not match plan.");
      target.certificate = cloneJson(certificate);
      const viewStore = new ViewPreferencesStore({
        storeRoot: path.join(this.storeRoot, "implementation-map", "view"),
        projectId: index.project.projectId});
      const preferences = await viewStore.readPublishedState(current.project.revision);
      if (preferences.selectedCapsule.implementation !== null &&
        !target.capsuleIds.includes(preferences.selectedCapsule.implementation)) {
        const cleared = applyViewPatch(preferences,
          {selectedCapsule: {implementation: null}}, preferences.revision);
        const publicationRevision = current.project.revision + 1;
        addRawFile(`implementation-map/view/view-preferences-${publicationRevision}.json`,
          viewStore.publishedRecord(cleared, publicationRevision));
      }
      return {implementationSemanticRevision: target.semanticRevision, implementationDigest: digest, created, updated, removed, sessionId};
    });
  }

  async confirmImplementationMapNoOp({sessionId, input, plan, draftManifest, draftContents, execution} = {}) {
    const closure = validatePlanClosure({sessionId, plan, draftManifest, draftContents, execution});
    if (closure.writes.length || plan.preconditions.sourceSchemaVersion !== 2 || !input || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(input.projectId) || !isObject(input.preconditions) || canonicalJson(input.preconditions) !== canonicalJson(plan.preconditions) || input.code?.fingerprint !== plan.preconditions.codeFingerprint || !Array.isArray(input.implementation?.capsules)) fail("validation_failed", "No-op input or execution closure is invalid.");
    validatePlanCoverage(plan, input);
    return this.queue(async () => {
      const lock = await this.acquireLock(`noop-${this.randomId()}`);
      try {
        const current = await this.loadIndex();
        await this.recoverPreparedReceipts(current);
        validatePlanClosure({sessionId, plan, draftManifest, draftContents, execution});
        validatePlanCoverage(plan, input);
        const {technical, currentDocuments, bodyDigests} = await verifyImplementationSnapshot(this, current, input, plan.preconditions);
        if (technical.lifecycle !== "ready") fail("entity_unavailable", "Implementation space is not ready.");
        if (plan.diagnostics.some(item => item.severity === "blocking")) fail("validation_failed", "Blocking analysis diagnostic cannot confirm a map.");
        return {noOp: true, projectRevision: current.project.revision, implementationSemanticRevision: technical.semanticRevision, implementationDigest: implementationSemanticDigest(current, currentDocuments, bodyDigests)};
      } finally {
        await this.releaseLock(lock);
      }
    });
  }

  async setCapsuleMembership(command, id, {groupIds = [], visualParentGroupId = null} = {}) {
    validateEntityId(String(id || ""));
    const normalized = uniqueStrings(groupIds);
    return this.commit({...command, operation: "set_capsule_membership", fingerprint: {id, groupIds: normalized, visualParentGroupId}}, ({index}) => {
      const summary = index.capsules[id]; if (!summary) fail("entity_not_found", "Canvas capsule does not exist.");
      summary.groupIds = normalized;
      summary.visualParentGroupId = visualParentGroupId || null;
      return {changed: {kind: "capsule", id, ...cloneJson(summary)}};
    });
  }

  async copyCapsule(command, sourceId, input = {}) {
    validateEntityId(String(sourceId || ""));
    const id = validateEntityId(String(input.id || `capsule-${this.randomId()}`));
    return this.commit({...command, operation: "copy_capsule", fingerprint: {sourceId, id, input}}, async ({index, documents, addFile, addRawFile}) => {
      if (index.capsules[id] || index.groups[id]) fail("command_conflict", "Canvas entity ID is already in use.");
      const source = index.capsules[sourceId]; if (!source) fail("entity_not_found", "Source capsule does not exist.");
      const current = await this.readJson(source.path, MAX_BODY_BYTES); validateCapsuleBody(current, {id: sourceId, objectVersion: source.objectVersion, title: source.title, type: source.type, category: source.category});
      const content = cloneJson(current.content);
      if (isObject(input.contentPatch)) Object.assign(content, cloneJson(input.contentPatch));
      const body = {format: "vsc.canvas.capsule", schemaVersion: 1, kind: "capsule", id, objectVersion: 1, content}; validateCapsuleBody(body);
      const relative = bodyPath("capsule", id, 1);
      index.capsules[id] = {path: relative, title: content.title, type: content.type, category: content.category, objectVersion: 1, position: {x: number(input.position?.x, source.position.x + 24), y: number(input.position?.y, source.position.y + 24)}, groupIds: cloneJson(source.groupIds), ...(source.visualParentGroupId !== undefined ? {visualParentGroupId: source.visualParentGroupId} : {})};
      for (const [key, entry] of Object.entries(documents.entries)) if (entry.capsuleId === sourceId) {
        const asset=(content.attachments||[]).find(item=>item.id===entry.attachmentId),copy=cloneJson(entry);copy.capsuleId=id;copy.updatedAt=this.clock();
        if(asset?.capsuleDocument===true){
          const documentId=String(asset.documentId||entry.metadata?.documentId||"");if(!documentId)fail("validation_failed","Capsule document ID is missing.");
          if(entry.locator.kind!=="managed")fail("attachment_unavailable","Capsule document is not managed by Canvas.");
          const bytes=await this.readBytes(entry.locator.relativePath),relativeDocument=capsuleDocumentPath(id,documentId);addRawFile(relativeDocument,bytes);copy.locator={kind:"managed",relativePath:relativeDocument};copy.bytes=bytes.length;copy.sha256=sha256(bytes);
        }
        documents.entries[`${id}:${copy.attachmentId}`]=copy;
      }
      addFile(relative, body);
      return {created: {kind: "capsule", id, ...cloneJson(index.capsules[id])}};
    });
  }

  async putCapsuleConnection(command, connection) {
    const normalized = normalizeConnection(connection, "capsule");
    return this.commit({...command, operation: "put_capsule_connection", fingerprint: normalized}, ({index}) => {
      const duplicate = [...index.connections, ...index.groupConnections].find(item => item.id === normalized.id);
      if (duplicate) fail("command_conflict", "Connection ID is already in use.");
      index.connections.push(normalized);
      return {changedConnections: [cloneJson(normalized)]};
    });
  }

  async putGroupConnection(command, connection) {
    const normalized = normalizeConnection(connection, "group");
    return this.commit({...command, operation: "put_group_connection", fingerprint: normalized}, ({index}) => {
      const duplicate = [...index.connections, ...index.groupConnections].find(item => item.id === normalized.id);
      if (duplicate) fail("command_conflict", "Connection ID is already in use.");
      index.groupConnections.push(normalized);
      return {changedGroupConnections: [cloneJson(normalized)]};
    });
  }

  async removeCapsuleConnection(command, connectionId) {
    validateEntityId(String(connectionId || ""), "connection ID");
    return this.commit({...command, operation: "remove_capsule_connection", fingerprint: {connectionId}}, ({index}) => {
      const before = index.connections.length; index.connections = index.connections.filter(item => item.id !== connectionId);
      if (index.connections.length === before) fail("entity_not_found", "Canvas connection does not exist.");
      return {removedConnectionIds: [connectionId]};
    });
  }

  async softDeleteCapsules(command, ids) {
    const selected = uniqueStrings(ids); if (!selected.length) fail("validation_failed", "At least one capsule ID is required.");
    selected.forEach(id => validateEntityId(id));
    return this.commit({...command, operation: "soft_delete_capsules", fingerprint: {ids: selected}}, async ({index,documents,addFile,addRawFile,deleteFile}) => {
      for (const id of selected) if (!index.capsules[id]) fail("entity_not_found", "Canvas capsule does not exist.");
      const selectedSet = new Set(selected), deleted = [];
      const incident = index.connections.filter(link => selectedSet.has(link.from.id) || selectedSet.has(link.to.id));
      for (const id of selected) {
        const summary = index.capsules[id];
        const body = await this.readJson(summary.path, MAX_BODY_BYTES); validateCapsuleBody(body, {id, objectVersion: summary.objectVersion, title: summary.title, type: summary.type, category: summary.category});
        const entryId = `trash-${this.randomId()}`, deletedAt = this.clock(), relative = trashPath(entryId);
        const entry = {format: "vsc.canvas.trash-entry", schemaVersion: 1, entryId, entityKind: "capsule", originalId: id, deletedAt, body, context: {position: cloneJson(summary.position), groupIds: cloneJson(summary.groupIds), ...(summary.visualParentGroupId !== undefined ? {visualParentGroupId: summary.visualParentGroupId} : {}), connections: incident.filter(link => link.from.id === id || link.to.id === id).map(cloneJson), groupConnections: []}};
        validateTrashEntry(entry); addFile(relative, entry);
        for(const [key,binding] of Object.entries(documents.entries).filter(([,item])=>item.capsuleId===id)){
          const moved=cloneJson(binding),asset=(body.content.attachments||[]).find(item=>item.id===binding.attachmentId);delete documents.entries[key];moved.capsuleId=entryId;moved.updatedAt=deletedAt;
          if(asset?.capsuleDocument===true&&moved.locator.kind==="managed"){
            const bytes=await this.readBytes(moved.locator.relativePath),target=trashCapsuleDocumentPath(entryId,asset.documentId);addRawFile(target,bytes);deleteFile(moved.locator.relativePath,{expectedSha256:moved.sha256});moved.locator={kind:"managed",relativePath:target};
          }
          documents.entries[`${entryId}:${moved.attachmentId}`]=moved;
        }
        index.trashRefs.push({entryId, entityKind: "capsule", originalId: id, path: relative, deletedAt, title: summary.title, objectVersion: summary.objectVersion});
        delete index.capsules[id]; deleted.push({id, entryId});
      }
      index.connections = index.connections.filter(link => !selectedSet.has(link.from.id) && !selectedSet.has(link.to.id));
      return {deleted};
    });
  }

  async softDeleteGroups(command, ids) {
    const selected = uniqueStrings(ids); if (!selected.length) fail("validation_failed", "At least one group ID is required.");
    selected.forEach(id => validateEntityId(id));
    return this.commit({...command, operation: "soft_delete_groups", fingerprint: {ids: selected}}, async ({index, addFile}) => {
      for (const id of selected) if (!index.groups[id]) fail("entity_not_found", "Canvas group does not exist.");
      const selectedSet = new Set(selected), deleted = [];
      const incident = index.groupConnections.filter(link => selectedSet.has(link.from.id) || selectedSet.has(link.to.id));
      for (const id of selected) {
        const summary = index.groups[id];
        const body = await this.readJson(summary.path, MAX_BODY_BYTES); validateGroupBody(body, {id, objectVersion: summary.objectVersion, title: summary.title});
        const entryId = `trash-${this.randomId()}`, deletedAt = this.clock(), relative = trashPath(entryId);
        const memberships = Object.entries(index.capsules).filter(([, capsule]) => capsule.groupIds.includes(id)).map(([capsuleId]) => capsuleId);
        const entry = {format: "vsc.canvas.trash-entry", schemaVersion: 1, entryId, entityKind: "group", originalId: id, deletedAt, body, context: {position: cloneJson(summary.position), size: cloneJson(summary.size), appearance: cloneJson(summary.appearance), lockElements: summary.lockElements, parentGroupIds: cloneJson(summary.parentGroupIds), ...(summary.visualParentGroupId !== undefined ? {visualParentGroupId: summary.visualParentGroupId} : {}), memberIds: memberships, connections: [], groupConnections: incident.filter(link => link.from.id === id || link.to.id === id).map(cloneJson)}};
        validateTrashEntry(entry); addFile(relative, entry);
        index.trashRefs.push({entryId, entityKind: "group", originalId: id, path: relative, deletedAt, title: summary.title, objectVersion: summary.objectVersion});
        delete index.groups[id]; deleted.push({id, entryId});
      }
      for (const group of Object.values(index.groups)) {
        group.parentGroupIds = group.parentGroupIds.filter(parentId => !selectedSet.has(parentId));
        if (!group.parentGroupIds.includes(group.visualParentGroupId)) group.visualParentGroupId = null;
      }
      for (const capsule of Object.values(index.capsules)) {
        capsule.groupIds = capsule.groupIds.filter(groupId => !selectedSet.has(groupId));
        if (!capsule.groupIds.includes(capsule.visualParentGroupId)) capsule.visualParentGroupId = null;
      }
      index.groupConnections = index.groupConnections.filter(link => !selectedSet.has(link.from.id) && !selectedSet.has(link.to.id));
      return {deleted};
    });
  }

  async listTrash(){
    const index=await this.loadIndex(),retentionMs=TRASH_RETENTION_DAYS*24*60*60*1000,now=new Date(this.clock()).getTime();
    return {revision:index.project.revision,retentionDays:TRASH_RETENTION_DAYS,items:index.trashRefs.map(ref=>{const expiresAt=new Date(new Date(ref.deletedAt).getTime()+retentionMs).toISOString();return {...cloneJson(ref),expiresAt,daysRemaining:Math.max(0,Math.ceil((new Date(expiresAt).getTime()-now)/(24*60*60*1000)))};}).sort((a,b)=>b.deletedAt.localeCompare(a.deletedAt))};
  }

  async purgeTrash(command,entryIds){
    const requested=uniqueStrings(entryIds);if(!requested.length)fail("validation_failed","At least one trash entry ID is required.");requested.forEach(entryId=>validateEntityId(entryId,"trash entry ID"));
    return this.commit({...command,operation:"purge_trash",fingerprint:{entryIds:requested}},async({index,documents,deleteFile})=>{
      const refs=requested.map(entryId=>index.trashRefs.find(ref=>ref.entryId===entryId));if(refs.some(ref=>!ref))fail("entity_not_found","Trash entry does not exist.");
      for(const ref of refs){
        const entry=await this.readJson(ref.path,MAX_BODY_BYTES);validateTrashEntry(entry,ref);
        let bindings=Object.entries(documents.entries).filter(([,item])=>item.capsuleId===ref.entryId);
        if(!bindings.length&&ref.entityKind==="capsule"&&!index.capsules[ref.originalId])bindings=Object.entries(documents.entries).filter(([,item])=>item.capsuleId===ref.originalId);
        for(const [key,binding] of bindings){if(binding.locator.kind==="managed"&&binding.locator.relativePath.startsWith(`documents/trash/${encodeEntityId(ref.entryId)}/`))deleteFile(binding.locator.relativePath,{expectedSha256:binding.sha256});delete documents.entries[key];}
        deleteFile(ref.path);
      }
      const removed=new Set(requested);index.trashRefs=index.trashRefs.filter(ref=>!removed.has(ref.entryId));return {purgedEntryIds:requested};
    });
  }

  async purgeExpiredTrash(command){
    const index=await this.loadIndex(),cutoff=new Date(this.clock()).getTime()-TRASH_RETENTION_DAYS*24*60*60*1000,expired=index.trashRefs.filter(ref=>new Date(ref.deletedAt).getTime()<=cutoff).map(ref=>ref.entryId);
    if(!expired.length)return {revision:index.project.revision,purgedEntryIds:[],unchanged:true};
    return this.purgeTrash(command,expired);
  }

  async restoreCapsules(command, entryIds) {
    const requested = uniqueStrings(entryIds); if (!requested.length) fail("validation_failed", "At least one trash entry ID is required.");
    return this.commit({...command, operation: "restore_capsules", fingerprint: {entryIds: requested}}, async ({index,documents,addFile,addRawFile,deleteFile}) => {
      const refs = requested.map(entryId => index.trashRefs.find(ref => ref.entryId === entryId && ref.entityKind === "capsule"));
      if (refs.some(ref => !ref)) fail("entity_not_found", "Trash entry does not exist.");
      const records = [];
      for (const ref of refs) {
        const entry = await this.readJson(ref.path, MAX_BODY_BYTES);
        validateTrashEntry(entry, ref);
        records.push({ref, entry});
      }
      const remap = {}, reserved = new Set([...Object.keys(index.capsules), ...Object.keys(index.groups)]);
      for (const {ref} of records) {
        let actual = ref.originalId;
        if (reserved.has(actual)) do { actual = `capsule-${this.randomId()}`; } while (reserved.has(actual));
        reserved.add(actual); remap[ref.originalId] = actual;
      }
      const warnings = [], restored = [], restoredConnections = new Set();
      for (const {ref, entry} of records) {
        const actual = remap[ref.originalId], same = actual === ref.originalId;
        const body = cloneJson(entry.body); validateCapsuleBody(body, {id: ref.originalId});
        if (!same) { body.id = actual; body.objectVersion = 1; }
        else {
          const latestVersion = index.trashRefs
            .filter(item => item.entityKind === "capsule" && item.originalId === actual && Number.isInteger(item.objectVersion))
            .reduce((maximum, item) => Math.max(maximum, item.objectVersion), body.objectVersion);
          body.objectVersion = latestVersion + 1;
        }
        const relative = bodyPath("capsule", actual, body.objectVersion);
        let bindings=Object.entries(documents.entries).filter(([,item])=>item.capsuleId===ref.entryId);
        if(!bindings.length&&!index.capsules[ref.originalId])bindings=Object.entries(documents.entries).filter(([,item])=>item.capsuleId===ref.originalId);
        for(const [key,binding] of bindings){
          const restoredBinding=cloneJson(binding),asset=(body.content.attachments||[]).find(item=>item.id===binding.attachmentId),targetKey=`${actual}:${binding.attachmentId}`;if(documents.entries[targetKey]&&targetKey!==key)fail("command_conflict","Restored capsule document binding is already in use.");delete documents.entries[key];restoredBinding.capsuleId=actual;restoredBinding.updatedAt=this.clock();
          if(asset?.capsuleDocument===true&&restoredBinding.locator.kind==="managed"){
            const target=capsuleDocumentPath(actual,asset.documentId),source=restoredBinding.locator.relativePath;if(target!==source){const bytes=await this.readBytes(source);addRawFile(target,bytes);deleteFile(source,{expectedSha256:restoredBinding.sha256});restoredBinding.locator={kind:"managed",relativePath:target};}
          }
          documents.entries[targetKey]=restoredBinding;
        }
        const groupIds = uniqueStrings(entry.context.groupIds).filter(groupId => index.groups[groupId]);
        const visual = groupIds.includes(entry.context.visualParentGroupId) ? entry.context.visualParentGroupId : null;
        index.capsules[actual] = {path: relative, title: body.content.title, type: body.content.type, category: body.content.category, objectVersion: body.objectVersion, position: cloneJson(entry.context.position), groupIds, visualParentGroupId: visual};
        addFile(relative, body); restored.push({entryId: ref.entryId, originalId: ref.originalId, id: actual});
      }
      for (const {entry} of records) for (const connection of entry.context.connections || []) {
        if (restoredConnections.has(connection.id) || index.connections.some(item => item.id === connection.id) || index.groupConnections.some(item => item.id === connection.id)) continue;
        const next = cloneJson(connection); next.from.id = remap[next.from.id] || next.from.id; next.to.id = remap[next.to.id] || next.to.id;
        if (!index.capsules[next.from.id] || !index.capsules[next.to.id]) { warnings.push({code: "relation_skipped", connectionId: connection.id}); continue; }
        index.connections.push(next); restoredConnections.add(next.id);
      }
      const removed = new Set(requested); index.trashRefs = index.trashRefs.filter(ref => !removed.has(ref.entryId));
      return {restored, remap, warnings};
    });
  }

  async applyLegacySnapshot(command, snapshot) {
    if (!isObject(snapshot) || !Array.isArray(snapshot.nodes) || !Array.isArray(snapshot.layouts || []) || !isObject(snapshot.canvas)) {
      fail("validation_failed", "Canvas snapshot structure is invalid.");
    }
    const safeSnapshot = cloneJson(snapshot);
    return this.commit({...command, operation: "apply_legacy_snapshot", fingerprint: safeSnapshot}, async ({index, documents, addFile, addRawFile}) => {
      const changedAt = this.clock();
      const system = index.schemaVersion === 2 ? index.spaces.implementation : null;
      const systemCapsules = new Set(system?.capsuleIds || []), systemGroups = new Set(system?.groupIds || []), systemConnections = new Set(system?.connectionIds || []);
      const incomingGroups = new Map();
      for (const group of safeSnapshot.layouts || []) {
        if (group?.layoutKind !== "group" && !group?.isGroup) continue;
        const id = validateEntityId(String(group.id || ""));
        if (systemGroups.has(id)) fail("ownership_violation", "System group cannot be imported into the author space.");
        if (incomingGroups.has(id)) fail("validation_failed", "Duplicate group ID.");
        incomingGroups.set(id, group);
      }
      const incomingCapsules = new Map();
      for (const node of safeSnapshot.nodes) {
        const id = validateEntityId(String(node.id || ""));
        if (systemCapsules.has(id)) fail("ownership_violation", "System capsule cannot be imported into the author space.");
        if (incomingCapsules.has(id) || incomingGroups.has(id)) fail("validation_failed", "Duplicate Canvas entity ID.");
        incomingCapsules.set(id, node);
      }

      const removedGroupIds = Object.keys(index.groups).filter(id => !systemGroups.has(id) && !incomingGroups.has(id));
      const removedGroups = new Set(removedGroupIds);
      for (const id of removedGroupIds) {
        const summary = index.groups[id];
        const body = await this.readJson(summary.path, MAX_BODY_BYTES);
        validateGroupBody(body, {id, objectVersion: summary.objectVersion, title: summary.title});
        const entryId = `trash-${this.randomId()}`, deletedAt = changedAt, relative = trashPath(entryId);
        const memberships = Object.entries(index.capsules).filter(([, capsule]) => capsule.groupIds.includes(id)).map(([capsuleId]) => capsuleId);
        const entry = {format: "vsc.canvas.trash-entry", schemaVersion: 1, entryId, entityKind: "group", originalId: id, deletedAt, body, context: {position: cloneJson(summary.position), size: cloneJson(summary.size), appearance: cloneJson(summary.appearance), lockElements: summary.lockElements, parentGroupIds: cloneJson(summary.parentGroupIds), ...(summary.visualParentGroupId !== undefined ? {visualParentGroupId: summary.visualParentGroupId} : {}), memberIds: memberships, connections: [], groupConnections: index.groupConnections.filter(link => link.from.id === id || link.to.id === id).map(cloneJson)}};
        validateTrashEntry(entry); addFile(relative, entry);
        index.trashRefs.push({entryId, entityKind: "group", originalId: id, path: relative, deletedAt, title: summary.title, objectVersion: summary.objectVersion});
        delete index.groups[id];
      }

      for (const [id, group] of incomingGroups) {
        const content = groupContent(group);
        let summary = index.groups[id];
        if (summary) {
          const current = await this.readJson(summary.path, MAX_BODY_BYTES);
          validateGroupBody(current, {id, objectVersion: summary.objectVersion, title: summary.title});
          if (!sameJson(current.content, content)) {
            const objectVersion = summary.objectVersion + 1;
            const body = {format: "vsc.canvas.group", schemaVersion: 1, kind: "group", id, objectVersion, content};
            validateGroupBody(body); const relative = bodyPath("group", id, objectVersion); addFile(relative, body);
            summary.path = relative; summary.objectVersion = objectVersion; summary.title = content.title;
          }
        } else {
          const previousVersion = index.trashRefs.filter(ref => ref.entityKind === "group" && ref.originalId === id && Number.isInteger(ref.objectVersion)).reduce((maximum, ref) => Math.max(maximum, ref.objectVersion), 0);
          const objectVersion = previousVersion + 1;
          const body = {format: "vsc.canvas.group", schemaVersion: 1, kind: "group", id, objectVersion, content};
          validateGroupBody(body); const relative = bodyPath("group", id, objectVersion); addFile(relative, body);
          summary = index.groups[id] = {path: relative, title: content.title, objectVersion, position: {x: 0, y: 0}, size: {width: 620, height: 380}, appearance: {}, lockElements: false, parentGroupIds: []};
        }
        const parentGroupIds = uniqueStrings(group.parentGroupIds || (group.parentGroupId ? [group.parentGroupId] : [])).filter(parent => incomingGroups.has(parent));
        const visualParentGroupId = group.visualParentGroupId !== undefined
          ? (parentGroupIds.includes(group.visualParentGroupId) ? group.visualParentGroupId : null)
          : (parentGroupIds.includes(summary.visualParentGroupId) ? summary.visualParentGroupId : parentGroupIds.length === 1 ? parentGroupIds[0] : null);
        summary.position = {x: number(group.x, 0), y: number(group.y, 0)};
        summary.size = {width: Math.max(1, number(group.width, 620)), height: Math.max(1, number(group.height, 380))};
        summary.appearance = isObject(group.appearance) ? cloneJson(group.appearance) : {
          ...(own(group, "color") ? {color: cloneJson(group.color)} : {}),
          ...(own(group, "fillColor") ? {fillColor: cloneJson(group.fillColor)} : {}),
          ...(own(group, "backgroundOpacity") ? {backgroundOpacity: cloneJson(group.backgroundOpacity)} : {}),
          ...(own(group, "textScale") ? {textScale: cloneJson(group.textScale)} : {})
        };
        summary.lockElements = Boolean(group.lockElements);
        summary.parentGroupIds = parentGroupIds;
        summary.visualParentGroupId = visualParentGroupId;
      }

      for (const [id, summary] of Object.entries(index.groups)) {
        if (systemGroups.has(id)) continue;
        summary.parentGroupIds = summary.parentGroupIds.filter(parent => !removedGroups.has(parent));
        if (!summary.parentGroupIds.includes(summary.visualParentGroupId)) summary.visualParentGroupId = null;
      }
      const membership = new Map();
      for (const [groupId, group] of incomingGroups) for (const memberId of group.memberIds || group.memberNodeIds || []) {
        const values = membership.get(String(memberId)) || []; values.push(groupId); membership.set(String(memberId), values);
      }

      const removedCapsuleIds = Object.keys(index.capsules).filter(id => !systemCapsules.has(id) && !incomingCapsules.has(id));
      const removedCapsules = new Set(removedCapsuleIds);
      const incident = index.connections.filter(link => removedCapsules.has(link.from.id) || removedCapsules.has(link.to.id));
      for (const id of removedCapsuleIds) {
        const summary = index.capsules[id];
        const body = await this.readJson(summary.path, MAX_BODY_BYTES);
        validateCapsuleBody(body, {id, objectVersion: summary.objectVersion, title: summary.title, type: summary.type, category: summary.category});
        const entryId = `trash-${this.randomId()}`, deletedAt = changedAt, relative = trashPath(entryId);
        const entry = {format: "vsc.canvas.trash-entry", schemaVersion: 1, entryId, entityKind: "capsule", originalId: id, deletedAt, body, context: {position: cloneJson(summary.position), groupIds: cloneJson(summary.groupIds), ...(summary.visualParentGroupId !== undefined ? {visualParentGroupId: summary.visualParentGroupId} : {}), connections: incident.filter(link => link.from.id === id || link.to.id === id).map(cloneJson), groupConnections: []}};
        validateTrashEntry(entry); addFile(relative, entry);
        index.trashRefs.push({entryId, entityKind: "capsule", originalId: id, path: relative, deletedAt, title: summary.title, objectVersion: summary.objectVersion});
        delete index.capsules[id];
      }

      const activeAttachmentKeys = new Set();
      for (const [id, node] of incomingCapsules) {
        let content = capsuleContent(node);
        let summary = index.capsules[id];
        if (summary) {
          const current = await this.readJson(summary.path, MAX_BODY_BYTES);
          validateCapsuleBody(current, {id, objectVersion: summary.objectVersion, title: summary.title, type: summary.type, category: summary.category});
          if (!sameJson(current.content, content)) {
            const objectVersion = summary.objectVersion + 1;
            const body = {format: "vsc.canvas.capsule", schemaVersion: 1, kind: "capsule", id, objectVersion, content};
            validateCapsuleBody(body); const relative = bodyPath("capsule", id, objectVersion); addFile(relative, body);
            summary.path = relative; summary.objectVersion = objectVersion; summary.title = content.title; summary.type = content.type; summary.category = content.category;
          }
        } else {
          if(node.documentSet&&typeof node.capsuleDocumentDraft==="string"){
            const text=node.capsuleDocumentDraft,asset=capsuleDocumentAttachment("technical",text);
            content={...content,documentSet:{additional:[]},attachments:[...(content.attachments||[]).filter(item=>item.id!==asset.id),asset]};
            const relativeDocument=capsuleDocumentPath(id,"technical");addRawFile(relativeDocument,text);
            documents.entries[`${id}:${asset.id}`]=documentEntry(id,asset,{kind:"managed",relativePath:relativeDocument},changedAt);
          }
          const previousVersion = index.trashRefs.filter(ref => ref.entityKind === "capsule" && ref.originalId === id && Number.isInteger(ref.objectVersion)).reduce((maximum, ref) => Math.max(maximum, ref.objectVersion), 0);
          const objectVersion = previousVersion + 1;
          const body = {format: "vsc.canvas.capsule", schemaVersion: 1, kind: "capsule", id, objectVersion, content};
          validateCapsuleBody(body); const relative = bodyPath("capsule", id, objectVersion); addFile(relative, body);
          summary = index.capsules[id] = {path: relative, title: content.title, type: content.type, category: content.category, objectVersion, position: {x: 0, y: 0}, groupIds: []};
        }
        const groupIds = uniqueStrings(Array.isArray(node.groupIds) ? node.groupIds : membership.get(id) || []).filter(groupId => index.groups[groupId]);
        const visualParentGroupId = node.visualParentGroupId !== undefined
          ? (groupIds.includes(node.visualParentGroupId) ? node.visualParentGroupId : null)
          : (groupIds.includes(summary.visualParentGroupId) ? summary.visualParentGroupId : groupIds.length === 1 ? groupIds[0] : null);
        summary.position = {x: number(node.x, 0), y: number(node.y, 0)};
        summary.groupIds = groupIds; summary.visualParentGroupId = visualParentGroupId;
        for (const asset of node.attachments || []) {
          const attachmentId = validateEntityId(String(asset?.id || ""), "attachment ID");
          const key = `${id}:${attachmentId}`;
          if (activeAttachmentKeys.has(key)) fail("validation_failed", "Duplicate attachment binding.");
          activeAttachmentKeys.add(key);
          const previousEntry=documents.entries[key],sourceLocator=attachmentLocator(asset),locator=sourceLocator||(asset.capsuleDocument===true&&previousEntry?.locator)||unavailableAttachmentLocator(id,attachmentId);
          documents.entries[key] = documentEntry(id, sourceLocator||asset.capsuleDocument===true&&previousEntry ? asset : {...asset, available: false}, locator, changedAt, previousEntry);
        }
      }
      for (const [key, entry] of Object.entries(documents.entries)) {
        if (index.capsules[entry.capsuleId] && !systemCapsules.has(entry.capsuleId) && !activeAttachmentKeys.has(key)) delete documents.entries[key];
      }
      const authorConnections = (safeSnapshot.connections || []).map(item => normalizeConnection(item, "capsule"));
      const authorGroupConnections = (safeSnapshot.groupConnections || []).map(item => normalizeConnection(item, "group"));
      if ([...authorConnections, ...authorGroupConnections].some(item => systemConnections.has(item.id))) fail("ownership_violation", "System connection cannot be imported into the author space.");
      index.connections = [...index.connections.filter(item => systemConnections.has(item.id)), ...authorConnections];
      index.groupConnections = [...index.groupConnections.filter(item => systemConnections.has(item.id)), ...authorGroupConnections];
      index.canvas = {
        width: Math.max(1, number(safeSnapshot.canvas.width, index.canvas.width)),
        height: Math.max(1, number(safeSnapshot.canvas.height, index.canvas.height)),
        zoom: Math.max(Number.EPSILON, number(safeSnapshot.canvas.zoom, index.canvas.zoom)),
        panX: number(safeSnapshot.canvas.panX, index.canvas.panX),
        panY: number(safeSnapshot.canvas.panY, index.canvas.panY)
      };
      index.projectData = projectData(safeSnapshot);
      return {changed: {capsules: incomingCapsules.size, groups: incomingGroups.size}, deleted: {capsules: removedCapsuleIds.length, groups: removedGroupIds.length}};
    });
  }

  async transportSnapshot({spaceId = null} = {}) {
    const index = await this.loadIndex();
    if (spaceId !== null && !["ideas", "implementation"].includes(spaceId)) fail("validation_failed", "Canvas space is unsupported.");
    const spaces = validateSpaceIndex(index);
    const includes = (kind, id) => spaceId === null || spaces[spaceId][kind].includes(id);
    const nodes = [], layouts = [];
    for (const id of Object.keys(index.capsules).sort()) {
      if (!includes("capsuleIds", id)) continue;
      const {body, summary} = await this.readBody("capsule", id, index);
      nodes.push({...cloneJson(body.content), id, x: summary.position.x, y: summary.position.y, groupIds: cloneJson(summary.groupIds), ...(summary.visualParentGroupId !== undefined ? {visualParentGroupId: summary.visualParentGroupId} : {})});
    }
    for (const id of Object.keys(index.groups).sort()) {
      if (!includes("groupIds", id)) continue;
      const {body, summary} = await this.readBody("group", id, index);
      layouts.push({...cloneJson(body.content), id, x: summary.position.x, y: summary.position.y, width: summary.size.width, height: summary.size.height, appearance: cloneJson(summary.appearance), lockElements: summary.lockElements, parentGroupIds: cloneJson(summary.parentGroupIds), ...(summary.visualParentGroupId !== undefined ? {visualParentGroupId: summary.visualParentGroupId} : {})});
    }
    return {format: "vsc.canvas.transport", schemaVersion: 1, exportedAt: this.clock(), project: cloneJson(index.project), canvas: cloneJson(index.canvas), nodes, layouts, connections: cloneJson(index.connections.filter(item => includes("connectionIds", item.id))), groupConnections: cloneJson(index.groupConnections.filter(item => includes("connectionIds", item.id))), projectData: cloneJson(index.projectData)};
  }

  async legacyProjection() {
    const transport = await this.transportSnapshot({spaceId: "ideas"});
    const index = await this.loadIndex();
    const documents = await this.loadDocuments(index);
    for (const node of transport.nodes) for (const asset of node.attachments || []) {
      const entry = documents.entries[`${node.id}:${asset.id}`];
      if (!entry) continue;
      asset.source = sourceForLocator(entry.locator);
      if (isObject(entry.metadata?.originalSource)) asset.originalSource = cloneJson(entry.metadata.originalSource);
      asset.available = entry.status === "available";
    }
    const groupsById = new Map(transport.layouts.map(group => [group.id, group]));
    for (const node of transport.nodes) for (const groupId of node.groupIds || []) {
      const group = groupsById.get(groupId); if (group) (group.memberIds ||= []).push(node.id);
    }
    const layouts = transport.layouts.map(group => {
      const appearance = group.appearance || {};
      return {...group, layoutKind: "group", isGroup: true, ...appearance, parentGroupId: group.visualParentGroupId || group.parentGroupIds?.[0] || "", memberIds: uniqueStrings(group.memberIds)};
    });
    return {...cloneJson(transport.projectData), version: 1, projectFormat: "visual-structure-canvas-project", documentReferenceVersion: 1, exportedAt: transport.exportedAt, canvasRevision: transport.project.revision, canvas: transport.canvas, nodes: transport.nodes, layouts, connections: transport.connections.map(link => ({id: link.id, from: link.from.id, fromPort: link.from.port, to: link.to.id, toPort: link.to.port, ...(link.label !== undefined ? {label: link.label} : {}), ...(link.extensions ? cloneJson(link.extensions) : {})})), groupConnections: transport.groupConnections.map(link => ({id: link.id, fromGroupId: link.from.id, fromPort: link.from.port, toGroupId: link.to.id, toPort: link.to.port, ...(link.label !== undefined ? {label: link.label} : {}), ...(link.extensions ? cloneJson(link.extensions) : {})}))};
  }

  async attachmentBinding(capsuleId, attachmentId) {
    const index = await this.loadIndex();
    if (!index.capsules[capsuleId]) fail("entity_not_found", "Canvas capsule does not exist.");
    const documents = await this.loadDocuments(index);
    const entry = documents.entries[`${capsuleId}:${attachmentId}`];
    if (!entry) fail("attachment_unavailable", "Attachment binding does not exist.");
    return {revision: index.project.revision, entry: cloneJson(entry)};
  }

  async refreshAttachmentAvailability(command, projectRoot) {
    const resolvedProjectRoot = path.resolve(String(projectRoot || ""));
    return this.commit({...command, operation: "refresh_attachment_availability", fingerprint: {projectRoot: resolvedProjectRoot}}, async ({documents}) => {
      const changed = [], changedAt = this.clock();
      for (const [bindingKey, entry] of Object.entries(documents.entries)) {
        let target = null;
        if (entry.locator.kind === "external") target = entry.locator.absolutePath;
        else if (entry.locator.kind === "project") target = path.resolve(resolvedProjectRoot, ...entry.locator.relativePath.split("/"));
        else target = this.absolute(entry.locator.relativePath);
        const status = await fs.stat(target).then(stat => stat.isFile() ? "available" : "unavailable").catch(() => "unavailable");
        if (entry.status === status) continue;
        entry.status = status; entry.updatedAt = changedAt; changed.push({bindingKey, status});
      }
      return {changed};
    });
  }
}

module.exports = {
  CanvasRepository,
  attachmentLocator,
  capsuleContent,
  groupContent,
  normalizeConnection,
  normalizePort,
  projectData
};
