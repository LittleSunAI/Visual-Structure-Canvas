"use strict";

const path = require("node:path");
const fs = require("node:fs/promises");
const {createHash} = require("node:crypto");
const {AtomicJsonStore} = require("../multi-project/atomic-json-store");
const {physicalPath} = require("../multi-project/model-source-permissions");
const {safeId} = require("./contracts");
const {invariant} = require("../multi-project/errors");

// The configured native userData root also isolates installed acceptance stores.
// One deterministic address, never a source-dependent fallback/migration.
function resolveContentOwnedRoot({userDataRoot, appDataRoot, isolated = false}) {
  invariant(path.isAbsolute(userDataRoot), "CONTENT_ROOT_REQUIRED", "Content requires a configured native profile.");
  if (isolated) return userDataRoot;
  invariant(path.isAbsolute(appDataRoot), "CONTENT_ROOT_REQUIRED", "External native application storage is required.");
  const installation = createHash("sha256").update(physicalPath(userDataRoot)).digest("hex");
  return path.join(appDataRoot, "VisualStructureCanvasContent", installation);
}

function createContentStorageProvider({userDataRoot, contextForProject}) {
  invariant(path.isAbsolute(userDataRoot) && typeof contextForProject === "function",
    "CONTENT_ROOT_REQUIRED", "Content requires native storage and project runtime providers.");
  const base = path.join(userDataRoot, "project-content");
  const bindingsRoot = path.join(userDataRoot, "project-content-bindings");
  const overlap = (a, b) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
  const provider = {
    rootForProject: projectId => path.join(base, safeId(projectId, "projectId")),
    bindingFileForProject: projectId => path.join(bindingsRoot, safeId(projectId, "projectId") + ".json"),
    reservedRootsForProject: async projectId => {
      const runtime = await contextForProject(projectId);
      invariant(runtime?.projectId === projectId && runtime.sourceRoot,
        "TARGET_MISMATCH", "Content storage belongs to another project runtime.");
      return [runtime.sourceRoot, runtime.workingRoot, ...(runtime.contentReservedRoots || [])].filter(Boolean);
    }
  };
  async function readBinding(projectId, {readonly=false,signal}={}) {
    for (const value of [bindingsRoot, provider.bindingFileForProject(projectId)]) {
      const stat = await fs.lstat(value).catch(error => {if (error.code === "ENOENT") return null; throw error;});
      invariant(!stat || !stat.isSymbolicLink(), "CONTENT_ROOT_UNSAFE", "Content binding cannot be redirected through a link.");
    }
    const store=new AtomicJsonStore({filePath:provider.bindingFileForProject(projectId)});
    const binding = readonly?await store.readBounded(null,{maxBytes:65536,signal}):await store.read(null);
    invariant(!binding || (binding.schemaVersion === "ContentStorageBinding.v1" && binding.projectId === projectId && binding.root === physicalPath(provider.rootForProject(projectId))),
      "CONTENT_ROOT_CHANGED", "Persistent content storage binding changed.");
    return binding;
  }
  provider.beforeInitialize = async projectId => {
    for (const reserved of await provider.reservedRootsForProject(projectId)) {
      invariant(!overlap(physicalPath(bindingsRoot), physicalPath(reserved)), "CONTENT_ROOT_RESERVED", "Content binding registry overlaps a protected project scope.");
    }
    if (await readBinding(projectId)) {
      const exists = await fs.lstat(provider.rootForProject(projectId)).catch(error => {if (error.code === "ENOENT") return null; throw error;});
      invariant(exists, "CONTENT_ROOT_LOST", "Previously owned content storage disappeared; do not create an empty replacement.");
    }
  };
  provider.readBinding = readBinding;
  provider.validateBinding = async (projectId, root, {allowUnbound = false,readonly=false,signal} = {}) => {
    const binding = await readBinding(projectId,{readonly,signal});
    invariant(binding || allowUnbound, "CONTENT_BINDING_MISSING", "Content storage requires its persistent native binding.");
    invariant(!binding || binding.root === physicalPath(root), "CONTENT_ROOT_CHANGED", "Content storage no longer matches its persistent address.");
  };
  provider.afterInitialize = async (projectId, owner) => {
    if (!await readBinding(projectId)) {
      await new AtomicJsonStore({filePath: provider.bindingFileForProject(projectId)}).write({schemaVersion: "ContentStorageBinding.v1", projectId, root: physicalPath(owner.canonicalRoot)});
    }
  };
  return provider;
}

module.exports = {createContentStorageProvider, resolveContentOwnedRoot};
