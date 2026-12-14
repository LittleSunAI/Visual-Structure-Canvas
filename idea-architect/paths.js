"use strict";

const fs = require("fs");
const path = require("path");

const SAFE_ID = /^[a-z0-9][a-z0-9._-]{0,95}$/i;

function safeId(value, label = "identifier") {
  const id = String(value || "").trim();
  if (!SAFE_ID.test(id) || id === "." || id === "..") throw new Error(`Invalid Idea Architect ${label}: ${id || "<empty>"}`);
  return id;
}

function normalizeRelative(value) {
  const normalized = String(value || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.split("/").some(part => !part || part === "." || part === "..")) throw new Error(`Unsafe Idea Architect path: ${value}`);
  return normalized;
}

function inside(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return !relative.startsWith("..") && !path.isAbsolute(relative);
}

class IdeaArchitectPaths {
  constructor(projectStore, {deferLayoutRead = false} = {}) {
    this.projectStore = path.resolve(projectStore);
    const compactRoot = path.join(this.projectStore, "ia");
    const legacyRoot = path.join(this.projectStore, "idea-architect");
    this.root = fs.existsSync(compactRoot) || !fs.existsSync(legacyRoot) ? compactRoot : legacyRoot;
    this.layoutFile = path.join(this.root, "LAYOUT.json");
    this.layout = deferLayoutRead ? null : this.readLayout();
    this.compact = Number(this.layout?.schema_version || 0) >= 2;
    this.index = path.join(this.root, "index.json");
    this.workspaces = path.join(this.root, this.compact ? "w" : "workspaces");
    this.prompts = path.join(this.root, "prompts");
  }

  readLayout() {
    try {
      const value = JSON.parse(fs.readFileSync(this.layoutFile, "utf8"));
      return value && typeof value === "object" ? value : null;
    } catch (_) {
      return null;
    }
  }

  setLayout(layout) {
    this.layout = layout && typeof layout === "object" ? layout : null;
    this.compact = Number(this.layout?.schema_version || 0) >= 2;
    this.workspaces = path.join(this.root, this.compact ? "w" : "workspaces");
    return this.layout;
  }

  workspaceStorageKey(workspaceId) {
    const id = safeId(workspaceId, "workspace id");
    return safeId(this.layout?.workspaces?.[id]?.storage_key || id, "workspace storage key");
  }

  technicalStorageKey(workspaceId, technicalWorkspaceId) {
    const workspace = safeId(workspaceId, "workspace id");
    const id = safeId(technicalWorkspaceId, "technical workspace id");
    return safeId(this.layout?.workspaces?.[workspace]?.technical?.[id]?.storage_key || id, "technical storage key");
  }

  planStorageKey(workspaceId, planWorkspaceId) {
    const workspace = safeId(workspaceId, "workspace id");
    const id = safeId(planWorkspaceId, "plan workspace id");
    return safeId(this.layout?.workspaces?.[workspace]?.plans?.[id]?.storage_key || id, "plan storage key");
  }

  packageStorageKey(workspaceId, technicalWorkspaceId, packageId) {
    const workspace = safeId(workspaceId, "workspace id");
    const technical = safeId(technicalWorkspaceId, "technical workspace id");
    const id = safeId(packageId, "implementation package id");
    return safeId(this.layout?.workspaces?.[workspace]?.technical?.[technical]?.packages?.[id]?.storage_key || id, "implementation package storage key");
  }

  workspace(workspaceId) {
    const id = safeId(workspaceId, "workspace id");
    const storageKey = this.workspaceStorageKey(id);
    const root = path.join(this.workspaces, storageKey);
    return {
      id, storageKey, root,
      metadata: path.join(root, "IDEA_WORKSPACE.json"),
      viewState: path.join(root, "VIEW_STATE.json"),
      sessions: path.join(root, "STAGE_SESSIONS.json"),
      source: path.join(root, "source"),
      sourceManifest: path.join(root, "source", "SOURCE_MANIFEST.json"),
      foundation: path.join(root, "FOUNDATION.json"),
      foundationSnapshots: path.join(root, "source", "foundation"),
      foundationReceipts: path.join(root, ".journal", "foundation"),
      materials: path.join(root, "materials"),
      materialsManifest: path.join(root, "materials", "ATTACHMENTS_MANIFEST.json"),
      implementation: path.join(root, this.compact ? "pkg" : "implementation"),
      revisions: path.join(root, "revisions"),
      idea: path.join(root, "idea"),
      technical: path.join(root, this.compact ? "tech" : "technical"),
      plans: path.join(root, "plans"),
      transactions: path.join(root, ".tx"),
      journal: path.join(root, ".journal"),
      archive: path.join(root, "archive")
    };
  }

  technical(workspaceId, technicalWorkspaceId) {
    const workspace = this.workspace(workspaceId);
    const id = safeId(technicalWorkspaceId, "technical workspace id");
    const storageKey = this.technicalStorageKey(workspaceId, id);
    const root = path.join(workspace.technical, storageKey);
    return {id, storageKey, root, metadata: path.join(root, "WORKSPACE.json")};
  }

  plan(workspaceId, planWorkspaceId) {
    const workspace = this.workspace(workspaceId);
    const id = safeId(planWorkspaceId, "plan workspace id");
    const storageKey = this.planStorageKey(workspaceId, id);
    const root = path.join(workspace.plans, storageKey);
    return {
      id,
      storageKey,
      root,
      metadata:path.join(root, "PLAN_WORKSPACE.json"),
      technicalSource:path.join(root, "source", "technical"),
      technicalManifest:path.join(root, "source", "TECHNICAL_MANIFEST.json"),
      plan:path.join(root, "PLAN.json"),
      groups:path.join(root, "groups"),
      verification:path.join(root, "VERIFICATION_PLAN.json"),
      journal:path.join(root, ".journal")
    };
  }

  implementationPackage(workspaceId, technicalWorkspaceId, packageId) {
    const workspace = this.workspace(workspaceId);
    const technicalStorageKey = this.technicalStorageKey(workspaceId, technicalWorkspaceId);
    const storageKey = this.packageStorageKey(workspaceId, technicalWorkspaceId, packageId);
    const root = path.join(workspace.implementation, technicalStorageKey, storageKey);
    return {
      id:safeId(packageId, "implementation package id"),
      storageKey,
      root,
      documents:path.join(root, "documents"),
      manifest:path.join(root, "MANIFEST.json")
    };
  }

  stageImplementationPackage(workspaceId, stage, packageId) {
    const workspace = this.workspace(workspaceId);
    const stageKey = safeId(String(stage || "").toLowerCase().replace(/_/g, "-"), "implementation source stage");
    const id = safeId(packageId, "implementation package id");
    const root = path.join(workspace.implementation, stageKey, id);
    return {
      id,
      storageKey:id,
      sourceStorageKey:stageKey,
      root,
      documents:path.join(root, "documents"),
      manifest:path.join(root, "MANIFEST.json")
    };
  }

  resolveDocument(workspaceId, scope, relativePath, technicalWorkspaceId = null) {
    const workspace = this.workspace(workspaceId);
    const relative = normalizeRelative(relativePath);
    const base = scope === "technical" ? this.technical(workspaceId, technicalWorkspaceId).root : workspace.idea;
    const file = path.resolve(base, ...relative.split("/"));
    if (!inside(base, file)) throw new Error(`Idea Architect path escapes workspace: ${relative}`);
    return file;
  }
}

module.exports = {IdeaArchitectPaths, SAFE_ID, safeId, normalizeRelative, inside};
