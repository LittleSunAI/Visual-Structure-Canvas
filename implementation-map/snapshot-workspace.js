"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const {normalizedPath, actualSourcePath} = require("./source-policy");
const {RESOURCE_CONTEXT_FILE, resourceContext} = require("./resource-context");

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

/**
 * Give every author and reviewer the same redacted, pinned source tree.
 * This folder is a run artifact, never a second capsule document.
 */
async function createSnapshotWorkspace({snapshot, parentRoot, verifySource, resourceGuard = () => {}} = {}) {
  if (!(snapshot?.redactedTexts instanceof Map) || !Array.isArray(snapshot.readInputs) ||
      !Array.isArray(snapshot.diagnostics) || typeof parentRoot !== "string" ||
      typeof verifySource !== "function") throw new TypeError("Invalid snapshot workspace request.");
  if (snapshot.diagnostics.some(item => item.severity === "blocking") ||
      snapshot.readInputs.length !== snapshot.redactedTexts.size) fail("SNAPSHOT_INCOMPLETE");
  const validatePath = snapshot.sourceProfile === "authored" ? actualSourcePath : normalizedPath;
  const expected = new Set(snapshot.readInputs.map(item => validatePath(item.path)));
  const context = resourceContext(snapshot);
  if (context !== null && expected.has(RESOURCE_CONTEXT_FILE)) fail("SNAPSHOT_INCOMPLETE");
  if (expected.size !== snapshot.readInputs.length ||
      [...snapshot.redactedTexts.keys()].some(item => !expected.has(validatePath(item))))
    fail("SNAPSHOT_INCOMPLETE");

  const parent = path.resolve(parentRoot);
  await fs.mkdir(parent, {recursive: true});
  // Preserve canonical native claims, but permit valid long Windows paths in
  // the filesystem call. The returned staging root stays an exact child.
  const created = await fs.mkdtemp(path.toNamespacedPath(path.join(parent, "source-")));
  const root = path.join(parent, path.basename(created));
  try {
    for (const [relativePath, content] of snapshot.redactedTexts) {
      resourceGuard();
      if (typeof content !== "string") fail("SNAPSHOT_INCOMPLETE");
      const destination = path.resolve(root, ...relativePath.split("/"));
      const inside = path.relative(root, destination);
      if (!inside || inside.startsWith(`..${path.sep}`) || inside === ".." || path.isAbsolute(inside))
        fail("SNAPSHOT_INCOMPLETE");
      await fs.mkdir(path.dirname(destination), {recursive: true});
      await fs.writeFile(destination, content, {flag: "wx", mode: 0o444});
    }
    resourceGuard();
    if (context !== null) await fs.writeFile(path.join(root, RESOURCE_CONTEXT_FILE), context, {flag: "wx", mode: 0o444});
    await verifySource();
    resourceGuard();
    return root;
  } catch (error) {
    if (path.dirname(path.resolve(root)) !== parent || !path.basename(root).startsWith("source-"))
      fail("SNAPSHOT_STALE");
    await fs.rm(root, {recursive: true, force: true});
    throw error;
  }
}

async function verifySnapshotWorkspace({snapshot, root, priorPaths = [], resourceGuard = () => {}} = {}) {
  if (!(snapshot?.redactedTexts instanceof Map) || !path.isAbsolute(root || "") ||
      !Array.isArray(priorPaths)) throw new TypeError("Invalid snapshot verification request.");
  const validatePath = snapshot.sourceProfile === "authored" ? actualSourcePath : normalizedPath;
  const expected = new Map([...snapshot.redactedTexts].map(([name, value]) =>
    [validatePath(name), value]));
  const context = resourceContext(snapshot);
  if (context !== null) {
    if (expected.has(RESOURCE_CONTEXT_FILE)) fail("SNAPSHOT_STALE");
    expected.set(RESOURCE_CONTEXT_FILE, context);
  }
  const allowedPrior = new Set(priorPaths.map(normalizedPath));
  const found = new Set();
  async function walk(directory, relative = "") {
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) fail("SNAPSHOT_STALE");
    for (const entry of await fs.readdir(directory, {withFileTypes: true})) {
      resourceGuard();
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      const absolute = path.join(directory, entry.name);
      const item = await fs.lstat(absolute);
      if (item.isSymbolicLink()) fail("SNAPSHOT_STALE");
      if (item.isDirectory()) { await walk(absolute, name); continue; }
      if (!item.isFile() || !expected.has(name) && !allowedPrior.has(name)) fail("SNAPSHOT_STALE");
      if (expected.has(name) && await fs.readFile(absolute, "utf8") !== expected.get(name))
        fail("SNAPSHOT_STALE");
      found.add(name);
    }
  }
  await walk(root);
  if ([...expected.keys()].some(name => !found.has(name))) fail("SNAPSHOT_STALE");
}

module.exports = {createSnapshotWorkspace, verifySnapshotWorkspace};
