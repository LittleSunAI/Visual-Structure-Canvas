"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");

function now() { return new Date().toISOString(); }

function canonicalRoot(value) {
  return path.resolve(String(value || ""));
}

function scopeHash(projectRoot) {
  const value = process.platform === "win32" ? canonicalRoot(projectRoot).toLowerCase() : canonicalRoot(projectRoot);
  return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;
}

function emptyRegistry() {
  return {schemaVersion: 1, revision: 0, grants: {}, updatedAt: now()};
}

function normalizeRegistry(value) {
  if (value?.schemaVersion !== 1 || !value.grants || typeof value.grants !== "object" || Array.isArray(value.grants)) return emptyRegistry();
  return {schemaVersion: 1, revision: Number(value.revision || 0), grants: {...value.grants}, updatedAt: value.updatedAt || now()};
}

function publicGrant(record) {
  if (!record) return null;
  return {
    kind: "managed-project",
    projectId: record.projectId,
    grantId: record.grantId,
    grantRevision: record.revision,
    accessMode: record.accessMode,
    scopeHash: record.scopeHash,
    grantedAt: record.grantedAt
  };
}

class ManagedAccessGrantService {
  constructor({filePath, clock = now, randomUUID = crypto.randomUUID} = {}) {
    if (!filePath) throw new Error("ManagedAccessGrantService requires filePath.");
    this.filePath = path.resolve(filePath);
    this.clock = clock;
    this.randomUUID = randomUUID;
    this.registry = null;
    this.queue = Promise.resolve();
  }

  async load() {
    if (this.registry) return this.registry;
    try { this.registry = normalizeRegistry(JSON.parse(await fs.readFile(this.filePath, "utf8"))); }
    catch (error) { if (error?.code !== "ENOENT") throw error; this.registry = emptyRegistry(); }
    return this.registry;
  }

  async write(registry) {
    await fs.mkdir(path.dirname(this.filePath), {recursive: true});
    const temporary = `${this.filePath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
    try {
      for(let attempt=0;attempt<8;attempt+=1){
        try{await fs.rename(temporary,this.filePath);return;}
        catch(error){const transient=process.platform==="win32"&&["EPERM","EBUSY","EACCES"].includes(error?.code);if(!transient||attempt===7)throw error;await new Promise(resolve=>setTimeout(resolve,15*(2**attempt)));}
      }
    } finally { await fs.rm(temporary,{force:true}).catch(()=>{}); }
  }

  async record(projectId) {
    const registry = await this.load();
    return registry.grants[String(projectId || "")] || null;
  }

  matchesScope(record, projectRoot) {
    return Boolean(record && record.scopeHash === scopeHash(projectRoot));
  }

  async effectiveSettings({projectId, projectRoot, settings}) {
    if (settings?.accessMode !== "fullAccess") return settings;
    const record = await this.record(projectId);
    return record?.accessMode === "fullAccess" && this.matchesScope(record, projectRoot)
      ? settings
      : {...settings, accessMode: "workspaceWrite"};
  }

  async setProjectAccess({projectId, projectRoot, accessMode, confirmFullAccess = false}) {
    const mode = accessMode === "fullAccess" ? "fullAccess" : "workspaceWrite";
    const key = String(projectId || "");
    if (!key || !projectRoot) throw new Error("Managed access requires project identity and root.");
    const operation = this.queue.catch(() => {}).then(async () => {
      const registry = await this.load();
      const previous = registry.grants[key] || null;
      const hash = scopeHash(projectRoot);
      if (mode === "fullAccess" && previous?.accessMode !== "fullAccess" && confirmFullAccess !== true) {
        const error = new Error("Подтвердите полный доступ Smart Memory в настройках проекта.");
        error.code = "FULL_ACCESS_CONFIRMATION_REQUIRED";
        throw error;
      }
      if (previous?.accessMode === mode && previous.scopeHash === hash) return publicGrant(previous);
      const at = this.clock();
      const record = {
        schemaVersion: 1,
        projectId: key,
        grantId: `managed-grant-${this.randomUUID()}`,
        revision: Number(previous?.revision || 0) + 1,
        accessMode: mode,
        projectRoots: [canonicalRoot(projectRoot)],
        scopeHash: hash,
        grantedAt: at,
        updatedAt: at
      };
      const next = {...registry, revision: Number(registry.revision || 0) + 1, grants: {...registry.grants, [key]: record}, updatedAt: at};
      await this.write(next);
      this.registry = next;
      return publicGrant(record);
    });
    this.queue = operation;
    return operation;
  }

  async grantForTask({projectId, projectRoot, accessMode}) {
    if (accessMode !== "fullAccess") return {kind:"managed-project",projectId:String(projectId),accessMode:"workspaceWrite",scopeHash:scopeHash(projectRoot)};
    const record = await this.record(projectId);
    return record?.accessMode === "fullAccess" && this.matchesScope(record, projectRoot) ? publicGrant(record) : null;
  }

  async verifyTaskAccess({projectId, projectRoot, task}) {
    const mode = task?.accessMode;
    if (mode !== "fullAccess") return {ok:true,accessMode:mode === "readOnly" ? "readOnly" : "workspaceWrite",grantRef:await this.grantForTask({projectId,projectRoot,accessMode:"workspaceWrite"})};
    const record = await this.record(projectId);
    const durable = record?.accessMode === "fullAccess" && this.matchesScope(record, projectRoot) ? publicGrant(record) : null;
    const stored = task?.accessGrantRef || null;
    if (durable) return {ok:true,accessMode:"fullAccess",grantRef:durable,rebind:stored?.kind !== "managed-project" || stored.grantId !== durable.grantId || stored.grantRevision !== durable.grantRevision};
    if (!stored || stored.kind === "session" || stored.kind === "legacy") {
      return {ok:true,accessMode:"workspaceWrite",grantRef:await this.grantForTask({projectId,projectRoot,accessMode:"workspaceWrite"}),legacyDowngrade:true};
    }
    return {ok:false,code:"MANAGED_FULL_ACCESS_REVOKED",message:"Полный доступ Smart Memory для этого проекта был отозван. Измените настройку доступа и продолжите ту же задачу."};
  }
}

module.exports = {ManagedAccessGrantService, scopeHash};
