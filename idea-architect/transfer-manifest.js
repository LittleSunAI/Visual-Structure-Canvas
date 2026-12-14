"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

const DOCUMENT_LEVELS = Object.freeze(["IDEA", "TECH", "PLAN"]);
const GATE_POLICIES = Object.freeze(["STRICT", "LIGHT", "FAST"]);
const WORK_TYPES = Object.freeze(["DECOMPOSE", "ELABORATE", "RECONCILE"]);

function fail(message, code = "PROTOCOL_ERROR") {
  const error = new Error(message);
  error.code = code;
  return error;
}

function assert(condition, message, code) {
  if (!condition) throw fail(message, code);
}

function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

function hash(value) {
  const body = typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(canonical(value));
  return `sha256:${crypto.createHash("sha256").update(body).digest("hex")}`;
}

function normalizeLevel(value) {
  const raw = String(value || "").trim().toUpperCase();
  assert(DOCUMENT_LEVELS.includes(raw), `Unknown canonical document level: ${raw}.`);
  return raw;
}

function normalizeRef(value) {
  const normalized = String(value || ".").replace(/\\/gu, "/").replace(/^\.\//u, "").replace(/^\/+|\/+$/gu, "");
  assert(!normalized.split("/").includes(".."), "Manifest scope escapes its root.", "INVALID_SCOPE");
  return normalized || ".";
}

function nodeId(level, ref) {
  return `${level}:${normalizeRef(ref)}`;
}

async function collectFiles(root) {
  const result = [];
  async function visit(directory) {
    const entries = await fs.readdir(directory, {withFileTypes: true});
    entries.sort((left, right) => left.name.localeCompare(right.name, "en"));
    for (const entry of entries) {
      if (entry.name === "MANIFEST.json" || entry.name.startsWith(".manifest-")) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(absolute);
      else if (entry.isFile()) result.push(absolute);
    }
  }
  await visit(root);
  return result;
}

async function buildManifest({level, root, revision, owner, previousManifest = null} = {}) {
  const canonicalLevel = normalizeLevel(level);
  const absoluteRoot = path.resolve(String(root || ""));
  assert(Number.isInteger(revision) && revision > 0, "Manifest revision must be a positive integer.");
  assert(typeof owner === "string" && owner.trim(), "Manifest owner is required.");
  const stat = await fs.stat(absoluteRoot).catch(error => error?.code === "ENOENT" ? null : Promise.reject(error));
  assert(stat?.isDirectory(), `Manifest root does not exist: ${absoluteRoot}.`, "MISSING_SOURCE");
  const files = await collectFiles(absoluteRoot);
  const nodes = new Map();
  nodes.set(".", {nodeId: nodeId(canonicalLevel, "."), ref: ".", parentRef: null, kind: "folder", children: []});
  for (const absolute of files) {
    const ref = normalizeRef(path.relative(absoluteRoot, absolute));
    const parts = ref.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      const folderRef = parts.slice(0, index).join("/");
      if (!nodes.has(folderRef)) nodes.set(folderRef, {nodeId: nodeId(canonicalLevel, folderRef), ref: folderRef, parentRef: index === 1 ? "." : parts.slice(0, index - 1).join("/"), kind: "folder", children: []});
    }
    const content = await fs.readFile(absolute);
    nodes.set(ref, {nodeId: nodeId(canonicalLevel, ref), ref, parentRef: parts.length === 1 ? "." : parts.slice(0, -1).join("/"), kind: "file", children: [], contentHash: hash(content), size: content.length});
  }
  for (const node of nodes.values()) if (node.parentRef) nodes.get(node.parentRef).children.push(node.ref);
  for (const node of nodes.values()) node.children.sort((left, right) => left.localeCompare(right, "en"));
  const depth = ref => ref === "." ? 0 : ref.split("/").length;
  const byDepth = [...nodes.values()].sort((left, right) => depth(right.ref) - depth(left.ref) || left.ref.localeCompare(right.ref, "en"));
  for (const node of byDepth) {
    node.hash = node.kind === "file" ? node.contentHash : hash({kind: node.kind, children: node.children.map(ref => ({ref, hash: nodes.get(ref).hash}))});
  }
  const manifest = {
    schemaVersion: "CanonicalDocumentManifest.v1",
    level: canonicalLevel,
    owner: owner.trim(),
    revision,
    rootRef: ".",
    rootHash: nodes.get(".").hash,
    previousManifestHash: previousManifest?.manifestHash || null,
    nodes: [...nodes.values()].sort((left, right) => left.ref.localeCompare(right.ref, "en"))
  };
  manifest.manifestHash = hash({...manifest, manifestHash: undefined});
  return validateManifest(manifest);
}

function validateManifest(manifest) {
  assert(manifest?.schemaVersion === "CanonicalDocumentManifest.v1", "Unsupported manifest schema.", "INVALID_MANIFEST");
  normalizeLevel(manifest.level);
  assert(typeof manifest.owner === "string" && manifest.owner.trim(), "Manifest owner is required.", "INVALID_MANIFEST");
  assert(Number.isInteger(manifest.revision) && manifest.revision > 0, "Manifest revision is invalid.", "INVALID_MANIFEST");
  assert(Array.isArray(manifest.nodes) && manifest.nodes.length > 0, "Manifest nodes are required.", "INVALID_MANIFEST");
  const map = new Map();
  for (const node of manifest.nodes) {
    assert(node?.nodeId === nodeId(manifest.level, node.ref), `Invalid node identity: ${node?.ref}.`, "INVALID_MANIFEST");
    assert(["folder", "file"].includes(node.kind), `Invalid node kind: ${node?.kind}.`, "INVALID_MANIFEST");
    assert(!map.has(node.ref), `Duplicate manifest node: ${node.ref}.`, "INVALID_MANIFEST");
    assert(typeof node.hash === "string" && node.hash.startsWith("sha256:"), `Missing hash for ${node.ref}.`, "INVALID_MANIFEST");
    map.set(node.ref, node);
  }
  const root = map.get(manifest.rootRef);
  assert(root?.parentRef === null && root.kind === "folder", "Manifest root is invalid.", "INVALID_MANIFEST");
  for (const node of manifest.nodes) {
    if (node.parentRef) assert(map.has(node.parentRef), `Missing parent for ${node.ref}.`, "INVALID_MANIFEST");
    for (const child of node.children || []) assert(map.get(child)?.parentRef === node.ref, `Invalid child binding ${node.ref} -> ${child}.`, "INVALID_MANIFEST");
  }
  assert(manifest.rootHash === root.hash, "Manifest root hash is stale.", "STALE_BINDING");
  const expectedHash = hash({...manifest, manifestHash: undefined});
  assert(manifest.manifestHash === expectedHash, "Manifest hash is stale.", "STALE_BINDING");
  return manifest;
}

function diffManifests(previous, next) {
  validateManifest(previous); validateManifest(next);
  assert(previous.level === next.level, "Cannot diff different document levels.");
  const before = new Map(previous.nodes.map(node => [node.ref, node]));
  const after = new Map(next.nodes.map(node => [node.ref, node]));
  const added = [...after.keys()].filter(ref => !before.has(ref));
  const removed = [...before.keys()].filter(ref => !after.has(ref));
  const changed = [...after.keys()].filter(ref => before.has(ref) && before.get(ref).hash !== after.get(ref).hash);
  return {level: next.level, fromRevision: previous.revision, toRevision: next.revision, added, removed, changed, changedRefs: [...new Set([...added, ...removed, ...changed])].sort()};
}

function scopeClosure(manifest, scopeRef) {
  validateManifest(manifest);
  const ref = normalizeRef(scopeRef);
  const map = new Map(manifest.nodes.map(node => [node.ref, node]));
  assert(map.has(ref), `Unknown manifest scope: ${ref}.`, "INVALID_SCOPE");
  const closure = [], queue = [ref];
  while (queue.length) {
    const current = queue.shift();
    closure.push(current);
    queue.push(...(map.get(current).children || []));
  }
  return closure;
}

function expectedWorkType(manifest, scopeRef, completedChildren = []) {
  const ref = normalizeRef(scopeRef), node = manifest.nodes.find(item => item.ref === ref);
  assert(node, `Unknown manifest scope: ${ref}.`, "INVALID_SCOPE");
  if (node.kind === "file") return "ELABORATE";
  if (!node.children.length) return "DECOMPOSE";
  const complete = new Set(completedChildren.map(normalizeRef));
  return node.children.every(child => complete.has(child)) ? "RECONCILE" : "ELABORATE";
}

function createAssignment({manifest, scopeRef = ".", workType, role, parentAssignmentId = null, completedChildren = [], expectedBinding = null} = {}) {
  validateManifest(manifest);
  const type = String(workType || "").toUpperCase();
  assert(WORK_TYPES.includes(type), `Unknown work type: ${type}.`);
  assert(role === manifest.owner, `Role ${role} cannot mutate ${manifest.level} owned by ${manifest.owner}.`, "ROLE_VIOLATION");
  if (expectedBinding) assertBinding(manifest, expectedBinding);
  const expected = expectedWorkType(manifest, scopeRef, completedChildren);
  assert(type === expected, `Expected ${expected} for ${normalizeRef(scopeRef)}, got ${type}.`, "INVALID_WORK_SEQUENCE");
  return Object.freeze({schemaVersion: "DocumentAssignment.v1", assignmentId: `assignment-${crypto.randomUUID()}`, level: manifest.level, owner: manifest.owner, role, scopeRef: normalizeRef(scopeRef), workType: type, parentAssignmentId, manifestRevision: manifest.revision, manifestHash: manifest.manifestHash});
}

function assertBinding(manifest, binding) {
  assert(binding && binding.level === manifest.level && binding.manifestRevision === manifest.revision && binding.manifestHash === manifest.manifestHash, "Manifest binding is stale.", "STALE_BINDING");
  return true;
}

function evaluateGate({manifest, scopeRef = ".", policy = "STRICT", policyRevision, role, review = null, expectedBinding = null, childGates = []} = {}) {
  validateManifest(manifest);
  const normalizedPolicy = String(policy || "STRICT").toUpperCase();
  assert(GATE_POLICIES.includes(normalizedPolicy), `Unknown GatePolicy: ${policy}.`);
  assert(Number.isInteger(policyRevision) && policyRevision > 0, "GatePolicy revision is required.");
  assert(role === manifest.owner, `Role ${role} cannot approve ${manifest.level} owned by ${manifest.owner}.`, "ROLE_VIOLATION");
  if (expectedBinding) assertBinding(manifest, expectedBinding);
  const closure = new Set(scopeClosure(manifest, scopeRef));
  const relevantChildren = childGates.filter(gate => closure.has(normalizeRef(gate.scopeRef)) && normalizeRef(gate.scopeRef) !== normalizeRef(scopeRef));
  const scopeNode=manifest.nodes.find(node=>node.ref===normalizeRef(scopeRef));
  const missingChild=(scopeNode.children||[]).find(child=>!relevantChildren.some(gate=>normalizeRef(gate.scopeRef)===child&&gate.manifestRevision===manifest.revision&&gate.manifestHash===manifest.manifestHash&&gate.status==="PASS"));
  const staleChild = relevantChildren.find(gate => gate.manifestRevision !== manifest.revision || gate.manifestHash !== manifest.manifestHash || gate.status !== "PASS");
  const semanticPass = review?.status === "PASS" && review?.manifestRevision === manifest.revision && review?.manifestHash === manifest.manifestHash && normalizeRef(review?.scopeRef) === normalizeRef(scopeRef);
  let status = "PASS", reason = null;
  if (missingChild) { status="FAIL"; reason="missing-child-gate"; }
  else if (staleChild) { status = staleChild.status === "STALE" ? "STALE" : "FAIL"; reason = "child-gate-not-current"; }
  else if (!semanticPass) { status = review ? "STALE" : "PENDING"; reason = normalizedPolicy === "FAST" ? "fast-policy-still-requires-semantic-review" : "semantic-review-required"; }
  return Object.freeze({schemaVersion: "DocumentGate.v1", gateId: `gate-${crypto.randomUUID()}`, level: manifest.level, scopeRef: normalizeRef(scopeRef), status, reason, policy: normalizedPolicy, policyRevision, owner: manifest.owner, manifestRevision: manifest.revision, manifestHash: manifest.manifestHash, reviewedAt: review?.reviewedAt || null});
}

function invalidateGates(previous, next, gates = []) {
  const diff = diffManifests(previous, next), changed = new Set(diff.changedRefs);
  const ancestors = new Set();
  for (const ref of changed) {
    const parts = normalizeRef(ref) === "." ? [] : normalizeRef(ref).split("/");
    ancestors.add(".");
    for (let index = 1; index <= parts.length; index += 1) ancestors.add(parts.slice(0, index).join("/"));
  }
  return gates.map(gate => ancestors.has(normalizeRef(gate.scopeRef)) ? {...clone(gate), status: "STALE", reason: "manifest-changed", manifestRevision: next.revision, manifestHash: next.manifestHash} : clone(gate));
}

module.exports = {DOCUMENT_LEVELS, GATE_POLICIES, WORK_TYPES, hash, normalizeLevel, normalizeRef, buildManifest, validateManifest, diffManifests, scopeClosure, expectedWorkType, createAssignment, assertBinding, evaluateGate, invalidateGates};
