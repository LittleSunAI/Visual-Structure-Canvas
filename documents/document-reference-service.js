"use strict";

const fs = require("fs/promises");
const fsSync = require("fs");
const path = require("path");

function canonical(value) {
  const resolved = path.resolve(String(value || ""));
  try {
    const real = fsSync.realpathSync.native(resolved);
    return process.platform === "win32" ? real.toLowerCase() : real;
  } catch (_) {
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  }
}

function isInside(root, candidate) {
  const base = canonical(root), value = canonical(candidate);
  return value === base || value.startsWith(`${base}${path.sep}`);
}

function portableRelative(root, candidate) {
  if (!isInside(root, candidate)) return null;
  const value = path.relative(path.resolve(root), path.resolve(candidate)).replace(/\\/g, "/");
  return value && !value.split("/").includes("..") ? value : null;
}

function cleanRelative(value) {
  const parts = String(value || "").replace(/\\/g, "/").split("/").filter(Boolean);
  if (!parts.length || parts.includes("..")) return null;
  return parts.join("/");
}

function sourceFromPath(sourcePath, {projectRoot, storeRoot} = {}) {
  const rawPath = String(sourcePath || "").trim();
  if (!rawPath || !path.isAbsolute(rawPath)) return null;
  const absolute = path.resolve(rawPath);
  const projectPath = projectRoot && portableRelative(projectRoot, absolute);
  if (projectPath) return {location: "project", path: projectPath};
  const managedPath = storeRoot && portableRelative(storeRoot, absolute);
  if (managedPath && managedPath.startsWith("documents/collected/")) return {location: "canvas-managed", path: managedPath};
  if (managedPath && managedPath.startsWith("blobs/")) return {location: "blob", path: managedPath};
  return {location: "external", path: absolute};
}

function normalizeSource(source, fallbackPath, roots) {
  const location = String(source?.location || "").trim();
  const sourcePath = String(source?.path || source?.absolutePath || "").trim();
  if (location === "project") {
    const relative = cleanRelative(sourcePath || source?.relativePath);
    return relative ? {location, path: relative} : null;
  }
  if (location === "canvas-managed") {
    const relative = cleanRelative(sourcePath || source?.relativePath);
    return relative ? {location, path: relative} : null;
  }
  if (location === "external" && path.isAbsolute(sourcePath)) return {location, path: path.resolve(sourcePath)};
  if (location === "blob") {
    const relative = cleanRelative(sourcePath || source?.blob);
    return relative ? {location, path: relative} : null;
  }
  return fallbackPath ? sourceFromPath(fallbackPath, roots) : null;
}

function normalizeAttachment(asset, roots) {
  const next = {...asset};
  const source = normalizeSource(asset?.source, asset?.sourcePath, roots);
  if (source) next.source = source;
  else delete next.source;
  delete next.sourcePath;
  delete next.projectCopyPath;
  return next;
}

function normalizeCanvasState(input, roots = {}) {
  const state = JSON.parse(JSON.stringify(input || {}));
  state.projectFormat = "visual-structure-canvas-project";
  state.documentReferenceVersion = 1;
  for (const node of state.nodes || []) {
    if (!Array.isArray(node.attachments)) continue;
    node.attachments = node.attachments.map(asset => normalizeAttachment(asset, roots));
    if (Array.isArray(node.documentSources)) {
      node.documentSources = node.documentSources.map(source => ({
        ...source,
        source: normalizeSource(source?.source, source?.sourcePath, roots) || source?.source
      })).map(source => { delete source.sourcePath; return source; });
    }
  }
  return state;
}

function candidateForSource(source, {projectRoot, storeRoot} = {}) {
  if (!source) return null;
  if (source.location === "project") {
    const relative = cleanRelative(source.path);
    if (!relative || !projectRoot) return null;
    const candidate = path.resolve(projectRoot, ...relative.split("/"));
    return isInside(projectRoot, candidate) ? candidate : null;
  }
  if (source.location === "canvas-managed" || source.location === "blob") {
    const relative = cleanRelative(source.path);
    if (!relative || !storeRoot) return null;
    const candidate = path.resolve(storeRoot, ...relative.split("/"));
    return isInside(storeRoot, candidate) ? candidate : null;
  }
  if (source.location === "external" && path.isAbsolute(String(source.path || ""))) return path.resolve(source.path);
  return null;
}

async function resolveAttachment(asset, roots = {}) {
  const source = normalizeSource(asset?.source, asset?.sourcePath, roots);
  const absolutePath = candidateForSource(source, roots);
  if (!source || !absolutePath) return {status: "invalid", source, absolutePath: null};
  try {
    const info = await fs.lstat(absolutePath);
    if (info.isSymbolicLink() || !info.isFile()) return {status: "outside-policy", source, absolutePath: null};
    return {status: "available", source, absolutePath, size: info.size, modifiedMs: info.mtimeMs};
  } catch (error) {
    if (error?.code === "ENOENT") return {status: "missing", source, absolutePath};
    return {status: "invalid", source, absolutePath, error};
  }
}

async function resolveCanvasAttachments(state, roots = {}) {
  const sourcePaths = {}, statuses = {}, entries = [];
  for (const node of state?.nodes || []) for (const asset of node?.attachments || []) {
    const bindingKey = `${node.id}:${asset.id}`;
    const resolved = await resolveAttachment(asset, roots);
    statuses[bindingKey] = resolved.status;
    if (resolved.status === "available") {
      sourcePaths[bindingKey] = resolved.absolutePath;
      entries.push({bindingKey, name: asset.name || path.basename(resolved.absolutePath), relativePath: asset.relativePath || asset.name, sourcePath: resolved.absolutePath});
    }
  }
  return {sourcePaths, statuses, entries};
}

module.exports = {
  canonical,
  isInside,
  cleanRelative,
  sourceFromPath,
  normalizeSource,
  normalizeAttachment,
  normalizeCanvasState,
  candidateForSource,
  resolveAttachment,
  resolveCanvasAttachments
};
