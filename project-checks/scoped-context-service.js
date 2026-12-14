"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const {inside} = require("./method-runner");
const {canonicalHash} = require("./domain");

const normalizePath = value => String(value || "").replace(/\\/gu, "/").replace(/^\.\//u, "");

class ScopedContextService {
  constructor({store}) { this.store = store; }

  async prepare(projectRoot, session, inventory, allowedPaths) {
    const roots = this.store.paths(projectRoot, session.sessionId);
    const pass=Number(session.quickSeries?.completedPasses||0)+1;
    const contextRoot = path.join(roots.scope,"quick-contexts",`pass-${pass}-${crypto.randomUUID()}`);
    // A managed chat keeps the filesystem permission profile established on
    // its first turn. Grant the stable session-owned parent once, while each
    // pass still receives a fresh child directory and a separately derived diff.
    const controlPlaneRoot = path.join(roots.scope, "quick-contexts");
    const sessionRelative = path.relative(roots.session, contextRoot);
    if (!roots.session || sessionRelative.startsWith("..") || path.isAbsolute(sessionRelative)) {
      throw Object.assign(new Error("Quick context escapes the session store."), {code:"INVALID_QUICK_CONTEXT_ROOT"});
    }
    const available = new Map((inventory?.entries || []).filter(item => item.kind === "file" && item.coverage === "included").map(item => [normalizePath(item.path), item]));
    const paths = [...new Set((allowedPaths || []).map(normalizePath))].sort();
    if (paths.some(value => !available.has(value))) {
      throw Object.assign(new Error("Quick context contains an unavailable path."), {code:"INVALID_QUICK_SCOPE"});
    }
    await fs.mkdir(contextRoot, {recursive:true});
    await fs.mkdir(controlPlaneRoot, {recursive:true});
    for (const relative of paths) {
      const source = path.resolve(projectRoot, ...relative.split("/"));
      const target = path.resolve(contextRoot, ...relative.split("/"));
      if (!inside(projectRoot, source) || !inside(contextRoot, target)) throw Object.assign(new Error("Quick context path escapes its root."), {code:"INVALID_QUICK_SCOPE", path:relative});
      await fs.mkdir(path.dirname(target), {recursive:true});
      await fs.copyFile(source, target);
    }
    const hash = canonicalHash({scopeHash:session.scope.hash, generation:session.generation, paths:paths.map(value => ({path:value, hash:available.get(value)?.hash || null}))});
    return {revision:Number(session.quickScope?.revision || 0) + 1, kind:session.scope.kind, paths, hash, contextRoot, controlPlaneRoot, inventoryFingerprint:inventory?.fingerprint || null};
  }
}

module.exports = {ScopedContextService, normalizePath};
