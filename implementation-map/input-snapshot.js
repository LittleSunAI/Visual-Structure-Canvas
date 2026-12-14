"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const {constants} = require("node:fs");
const path = require("node:path");
const {canonicalDigest} = require("./canonical");
const {validateSpaceIndex, validateTechnicalCapsuleBody} = require("./spaces");
const {implementationSemanticDigest} = require("./semantic-digest");
const {classifyLegacySourcePath, deniedPathProof, normalizedPath,
  redactSourceText, shouldIgnoreLegacyDirectory} = require("./source-policy");
const {actualSourcePath, classifyAuthoredSourcePath, shouldIgnoreAuthoredDirectory,
  authoredDeniedPathProof} = require("./source-policy");

const MiB = 1024 * 1024;
// Canonical Canvas documents still require NFC. Source filenames may have a
// different actual spelling, represented exactly in this private digest only.
function sourceDigest(value) {
  return canonicalDigest(JSON.parse(JSON.stringify(value, (_key, current) =>
    typeof current === "string" && current !== current.normalize("NFC")
      ? {actualUtf8Hex: Buffer.from(current, "utf8").toString("hex")} : current)));
}
const RESOURCE_PROFILES = Object.freeze({
  small: Object.freeze({files: 100, sourceBytes: 32 * MiB, perFileBytes: 4 * MiB, priorTargets: 75}),
  medium: Object.freeze({files: 5000, sourceBytes: 512 * MiB, perFileBytes: 8 * MiB, priorTargets: 600}),
  large: Object.freeze({files: 25000, sourceBytes: 2 * 1024 * MiB, perFileBytes: 8 * MiB, priorTargets: 2000})
});

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function sha256(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

function isWithin(candidate, root) {
  const relative = path.relative(root, candidate);
  return relative === "" || relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function selectProfile(fileCount, sourceBytes, priorTargets) {
  for (const [name, limit] of Object.entries(RESOURCE_PROFILES)) {
    if (fileCount <= limit.files && sourceBytes <= limit.sourceBytes && priorTargets <= limit.priorTargets) return name;
  }
  fail("RESOURCE_LIMIT");
}

function sameCodeSnapshot(expected, current) {
  if (!expected || !current || !Array.isArray(expected.readInputs) || !Array.isArray(current.readInputs) ||
    !Array.isArray(expected.diagnostics) ||
    !Array.isArray(current.diagnostics) || !Array.isArray(expected.denied) ||
    !Array.isArray(current.denied)) return false;
  const sorted = (rows, keys) => [...rows].sort((a, b) => {
    for (const key of keys) {
      if (a[key] < b[key]) return -1;
      if (a[key] > b[key]) return 1;
    }
    return 0;
  });
  const denied = snapshot => [...snapshot.denied].sort((a, b) =>
    a.category < b.category ? -1 : a.category > b.category ? 1 :
      a.hmacPrefix < b.hmacPrefix ? -1 : a.hmacPrefix > b.hmacPrefix ? 1 : 0);
  return expected.fingerprint === current.fingerprint &&
    sourceDigest(sorted(expected.readInputs, ["path", "sha256", "excerptDigest"])) ===
      sourceDigest(sorted(current.readInputs, ["path", "sha256", "excerptDigest"])) &&
    sourceDigest(sorted(expected.diagnostics, ["scope", "code", "severity"])) ===
      sourceDigest(sorted(current.diagnostics, ["scope", "code", "severity"])) &&
    canonicalDigest(denied(expected)) === canonicalDigest(denied(current));
}

async function readPinnedFile(root, relativePath, maximum, authored = false, sampleBytes = 0) {
  (authored ? actualSourcePath : normalizedPath)(relativePath);
  const absolute = path.resolve(root, ...relativePath.split("/"));
  if (!isWithin(absolute, root)) fail("PRIVACY_BLOCKED");
  let handle;
  try {
    const actual = await fs.realpath(absolute);
    if (!isWithin(actual, root)) fail("PRIVACY_BLOCKED");
    const before = await fs.lstat(absolute);
    if (!before.isFile() || before.isSymbolicLink() || !sampleBytes && before.size > maximum)
      fail(before.size > maximum ? "RESOURCE_LIMIT" : "PRIVACY_BLOCKED");
    handle = await fs.open(absolute, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const opened = await handle.stat();
    if (!opened.isFile() || !sampleBytes && opened.size > maximum || opened.size !== before.size || opened.dev !== before.dev || opened.ino !== before.ino) fail("SNAPSHOT_STALE");
    let bytes;
    if (sampleBytes) {
      bytes = Buffer.alloc(Math.min(sampleBytes, opened.size));
      let offset = 0;
      while (offset < bytes.length) {
        const read = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!read.bytesRead) fail("SNAPSHOT_STALE");
        offset += read.bytesRead;
      }
    } else bytes = await handle.readFile();
    const after = await handle.stat();
    if (bytes.length !== (sampleBytes ? Math.min(sampleBytes, opened.size) : opened.size) || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs) fail("SNAPSHOT_STALE");
    const finalPath = await fs.realpath(absolute), finalStat = await fs.lstat(absolute);
    if (finalPath !== actual || !isWithin(finalPath, root) || !finalStat.isFile() || finalStat.isSymbolicLink() || finalStat.dev !== opened.dev || finalStat.ino !== opened.ino) fail("SNAPSHOT_STALE");
    return bytes;
  } catch (error) {
    if (["PRIVACY_BLOCKED", "RESOURCE_LIMIT", "SNAPSHOT_STALE"].includes(error?.code)) throw error;
    fail("SNAPSHOT_STALE");
  } finally {
    if (handle) await handle.close();
  }
}

function sourceLanguage(relativePath) {
  const extension = path.posix.extname(relativePath).toLowerCase();
  if ([".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts"].includes(extension)) return "javascript";
  if (extension === ".py") return "python";
  if (extension === ".cs") return "csharp";
  return extension ? extension.slice(1) : "text";
}

function decodeSourceText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return new TextDecoder("utf-16le", {fatal: true}).decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2));
    if (swapped.length % 2) throw new TypeError("Invalid UTF-16 source.");
    for (let i = 0; i < swapped.length; i += 2) [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
    return new TextDecoder("utf-16le", {fatal: true}).decode(swapped);
  }
  return new TextDecoder("utf-8", {fatal: true}).decode(bytes);
}

class InputSnapshotService {
  constructor({codeMapService, ownedRoots = [], sourceProfile = "legacy"} = {}) {
    if (!codeMapService || typeof codeMapService.projectTree !== "function" || !Array.isArray(ownedRoots)) throw new TypeError("Code map service and owned roots are required.");
    if (!["legacy", "authored"].includes(sourceProfile)) throw new TypeError("Invalid source profile.");
    this.codeMapService = codeMapService;
    this.ownedRoots = ownedRoots;
    this.sourceProfile = sourceProfile;
  }

  async capture({projectRoot, sessionKey, priorTargets = 0, resourceGuard = () => {}, includeResources = false} = {}) {
    if (!Buffer.isBuffer(sessionKey) || sessionKey.length !== 32 || !Number.isSafeInteger(priorTargets) || priorTargets < 0 || typeof resourceGuard !== "function") throw new TypeError("Invalid snapshot options.");
    resourceGuard();
    let root;
    try { root = await fs.realpath(projectRoot); } catch { fail("PROJECT_NOT_FOUND"); }
    const rootStat = await fs.stat(root);
    if (!rootStat.isDirectory()) fail("PROJECT_NOT_FOUND");
    const ownedRoots = await Promise.all(this.ownedRoots.map(async item => fs.realpath(item).catch(() => path.resolve(item))));
    if (ownedRoots.some(item => isWithin(root, item))) fail("PRIVACY_BLOCKED");
    let tree;
    try { tree = await this.codeMapService.projectTree(root, {excludeRoots: ownedRoots,
      ignoreDirectory: this.sourceProfile === "legacy" ? shouldIgnoreLegacyDirectory : shouldIgnoreAuthoredDirectory,
      strictDirectories: true,
      followInternalLinks: true}); }
    catch (error) {
      if (["ENOENT", "ENOTDIR", "EACCES", "EPERM", "EBUSY"].includes(error?.code)) fail("SNAPSHOT_STALE");
      throw error;
    }
    if (!Array.isArray(tree?.entries)) fail("SNAPSHOT_STALE");
    const selected = [], denied = [], diagnostics = [], resources = [];
    const seenFiles = new Set();
    for (const entry of tree.entries) {
      resourceGuard();
      if (!entry || typeof entry !== "object") fail("SNAPSHOT_STALE");
      if (entry.type !== "file") continue;
      let relativePath;
      try { relativePath = (this.sourceProfile === "authored" ? actualSourcePath : normalizedPath)(entry.path); }
      catch { fail("SNAPSHOT_STALE"); }
      const absolute = path.resolve(root, ...relativePath.split("/"));
      if (ownedRoots.some(item => isWithin(absolute, item))) continue;
      if (!Number.isSafeInteger(entry.size) || entry.size < 0 || seenFiles.has(relativePath)) fail("SNAPSHOT_STALE");
      seenFiles.add(relativePath);
      const classification = this.sourceProfile === "legacy"
        ? classifyLegacySourcePath(relativePath) : classifyAuthoredSourcePath(relativePath);
      if (classification.kind === "denied") {
        denied.push((this.sourceProfile === "authored" ? authoredDeniedPathProof : deniedPathProof)(relativePath, classification.category, sessionKey));
        if (this.sourceProfile === "authored" && classification.category === "binary")
          resources.push({path: relativePath, type: path.posix.extname(relativePath).toLowerCase().slice(1) || "binary"});
        continue;
      }
      if (classification.kind === "unsupported-executable") {
        diagnostics.push({code: "UNSUPPORTED_SOURCE", severity: "blocking", scope: relativePath});
        continue;
      }
      if (!["source", "config", "candidate"].includes(classification.kind)) continue;
      if (this.sourceProfile === "authored" && classification.kind === "candidate") {
        const sample = await readPinnedFile(root, relativePath, 4096, true, 4096);
        resourceGuard();
        const utf16 = sample[0] === 0xff && sample[1] === 0xfe || sample[0] === 0xfe && sample[1] === 0xff;
        if (!utf16 && (sample.includes(0) || sample.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ||
            sample[0] === 0xff && sample[1] === 0xd8 && sample[2] === 0xff)) {
          denied.push(authoredDeniedPathProof(relativePath, "binary", sessionKey));
          resources.push({path: relativePath, type: "binary"});
          continue;
        }
      }
      selected.push({path: relativePath, size: entry.size,
        language: this.sourceProfile === "legacy" && classification.kind === "config"
          ? "config" : sourceLanguage(relativePath), candidate: classification.kind === "candidate"});
    }
    // Global diagnostics are bounded before any source is sent to the model.
    if (diagnostics.length > 64) fail("RESOURCE_LIMIT");
    selected.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    const profile = selectProfile(selected.length, selected.reduce((sum, item) => sum + item.size, 0), priorTargets);
    const limit = RESOURCE_PROFILES[profile];
    const inventory = [], readInputs = [], redactedTexts = new Map();
    let actualBytes = 0;
    for (const item of selected) {
      resourceGuard();
      if (item.size > limit.perFileBytes) { diagnostics.push({code: "OVERSIZED_SOURCE", severity: "blocking", scope: item.path}); continue; }
      const bytes = await readPinnedFile(root, item.path, limit.perFileBytes, this.sourceProfile === "authored");
      resourceGuard();
      actualBytes += bytes.length;
      if (actualBytes > limit.sourceBytes) fail("RESOURCE_LIMIT");
      const digest = sha256(bytes);
      let decoded;
      try {
        decoded = decodeSourceText(bytes);
        if (decoded.includes("\0")) throw new TypeError("Binary source content.");
      } catch {
        if (item.candidate) continue;
        diagnostics.push({code: "INVALID_SOURCE_ENCODING", severity: "blocking", scope: item.path});
        inventory.push({path: item.path, byteLength: bytes.length, sha256: digest, language: item.language});
        continue;
      }
      const redacted = redactSourceText(decoded, sessionKey, {sourcePath: item.path});
      resourceGuard();
      inventory.push({path: item.path, byteLength: bytes.length, sha256: digest, language: item.language});
      readInputs.push({path: item.path, sha256: digest, excerptDigest: sha256(Buffer.from(redacted.text)), redactionCount: redacted.count});
      redactedTexts.set(item.path, redacted.text);
      if (redacted.attentionRequired) diagnostics.push({code: "REDACTED_SOURCE", severity: "attention", scope: item.path});
    }
    if (diagnostics.length > 64) {
      const blocking = diagnostics.filter(item => item.severity === "blocking");
      if (this.sourceProfile !== "authored" || blocking.length >= 64) fail("RESOURCE_LIMIT");
      const attention = diagnostics.filter(item => item.severity !== "blocking");
      const keep = 63 - blocking.length;
      const omitted = attention.slice(keep);
      const byCode = {};
      for (const item of omitted) byCode[item.code] = (byCode[item.code] || 0) + 1;
      diagnostics.splice(0, diagnostics.length, ...blocking, ...attention.slice(0, keep),
        {code: "SOURCE_ATTENTION_SUMMARY", severity: "attention", scope: "",
          count: omitted.length, totalCount: attention.length, byCode});
    }
    resourceGuard();
    resources.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    const sourceBasis = inventory.map(item => [item.path, item.byteLength, item.sha256]);
    const fingerprint = sourceDigest(includeResources ? {source: sourceBasis, resources} : sourceBasis);
    return {sourceProfile: this.sourceProfile, resourceContextVersion: includeResources ? 2 : 1,
      resources, profile, fingerprint, inventory, readInputs, denied, diagnostics, redactedTexts};
  }

  async verify(snapshot, options) {
    const current = await this.capture(options);
    try {
      if (!sameCodeSnapshot(snapshot, current)) fail("SNAPSHOT_STALE");
      return current.fingerprint;
    } finally {
      current.redactedTexts.clear();
    }
  }

  async captureImplementation(repository, {expectedProjectId = null, resourceGuard = () => {}} = {}) {
    if (!repository || typeof repository.loadIndex !== "function" || typeof repository.loadDocuments !== "function" ||
      typeof resourceGuard !== "function") throw new TypeError("Canvas repository is required.");
    resourceGuard();
    if (expectedProjectId !== null && (typeof expectedProjectId !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(expectedProjectId)))
      throw new TypeError("Invalid implementation project ID.");
    const index = await repository.loadIndex();
    if (expectedProjectId !== null && index.project.projectId !== expectedProjectId)
      fail("PROJECT_MISMATCH");
    const spaces = validateSpaceIndex(index);
    const technical = spaces.implementation;
    if (technical.capsuleIds.length > RESOURCE_PROFILES.large.priorTargets) fail("RESOURCE_LIMIT");
    const documents = await repository.loadDocuments(index);
    resourceGuard();
    const bodyDigests = new Map(), bodies = new Map(), markdown = new Map(), capsules = [];
    for (const capsuleId of technical.capsuleIds) {
      resourceGuard();
      const {summary, body} = await repository.readBody("capsule", capsuleId, index);
      const metadata = validateTechnicalCapsuleBody(body);
      const digest = sha256(await repository.readBytes(summary.path));
      const document = documents.entries[`${capsuleId}:capsule-doc-technical`];
      if (!document) fail("SNAPSHOT_STALE");
      const readDocument = await repository.readCapsuleDocument(capsuleId, "technical");
      resourceGuard();
      if (readDocument.sha256 !== document.sha256) fail("SNAPSHOT_STALE");
      bodyDigests.set(capsuleId, digest);
      bodies.set(capsuleId, body);
      markdown.set(capsuleId, readDocument.content);
      capsules.push({capsuleId, mechanismId: metadata.mechanismId, objectVersion: summary.objectVersion, bodyDigest: digest, documentDigest: document.sha256});
    }
    const groups = [];
    for (const groupId of technical.groupIds) {
      resourceGuard();
      const {summary, body} = await repository.readBody("group", groupId, index);
      groups.push({id: groupId, title: summary.title, objectVersion: summary.objectVersion, parentGroupIds: [...summary.parentGroupIds].sort(), bodyDigest: sha256(await repository.readBytes(summary.path))});
      bodies.set(groupId, body);
    }
    const connectionIds = new Set(technical.connectionIds);
    const connections = [...index.connections, ...index.groupConnections].filter(item => connectionIds.has(item.id));
    const geometry = technical.layoutItemIds.map(id => ({id, position: index.capsules[id]?.position || index.groups[id]?.position || null, size: index.capsules[id]?.size || index.groups[id]?.size || null}));
    const projected = index.spaces ? index : {...index, spaces};
    const semanticDigest = implementationSemanticDigest(projected, documents, bodyDigests);
    const semanticProjection = {
      spaces: {implementation: {capsuleIds: [...technical.capsuleIds], groupIds: [...technical.groupIds], connectionIds: [...technical.connectionIds]}},
      capsules: Object.fromEntries(technical.capsuleIds.map(id => [id, {objectVersion: index.capsules[id].objectVersion,
        groupIds: [...index.capsules[id].groupIds], visualParentGroupId: index.capsules[id].visualParentGroupId || null}])),
      groups: Object.fromEntries(technical.groupIds.map(id => [id, {title: index.groups[id].title,
        objectVersion: index.groups[id].objectVersion, parentGroupIds: [...index.groups[id].parentGroupIds],
        visualParentGroupId: index.groups[id].visualParentGroupId || null}])),
      connections: index.connections.filter(item => connectionIds.has(item.id)).map(item => structuredClone(item)),
      groupConnections: index.groupConnections.filter(item => connectionIds.has(item.id)).map(item => structuredClone(item)),
      documents: {entries: Object.fromEntries(technical.capsuleIds.map(id => [`${id}:capsule-doc-technical`, {sha256: documents.entries[`${id}:capsule-doc-technical`].sha256}]))}
    };
    resourceGuard();
    if (expectedProjectId !== null && (await repository.loadIndex()).project.projectId !== expectedProjectId)
      fail("PROJECT_MISMATCH");
    return {
      observedProjectRevision: index.project.revision,
      lifecycle: technical.lifecycle,
      sourceSchemaVersion: index.schemaVersion,
      schemaEpoch: index.project.schemaEpoch || 1,
      semanticRevision: technical.semanticRevision,
      layoutRevision: technical.layoutRevision,
      capsules,
      groupsDigest: canonicalDigest(groups),
      connectionsDigest: canonicalDigest(connections),
      layoutDigest: canonicalDigest(geometry),
      semanticDigest,
      semanticProjection,
      bodies,
      markdown
    };
  }
}

module.exports = {InputSnapshotService, RESOURCE_PROFILES, selectProfile, sameCodeSnapshot};
