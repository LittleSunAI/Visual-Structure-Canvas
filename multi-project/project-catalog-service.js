"use strict";

const defaultFs = require("fs/promises");
const defaultPath = require("path");
const crypto = require("crypto");
const {MultiProjectError, invariant} = require("./errors");
const {AtomicJsonStore} = require('./atomic-json-store');

function platformPathKey(value, path = defaultPath) {
  const resolved = path.resolve(value);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

class ProjectCatalogService {
  constructor({storage, fs = defaultFs, path = defaultPath, audit = () => {}} = {}) {
    invariant(storage && typeof storage === "object", "INVALID_CATALOG", "ProjectCatalogService requires storage.");
    this.storage = storage;
    this.fs = fs;
    this.path = path;
    this.audit = audit;
  }

  async list() {
    const registry = typeof this.storage.loadRegistrySync === "function" ? this.storage.loadRegistrySync() : this.storage.registry;
    return Object.entries(registry?.projects || {})
      .map(([projectId, entry]) => ({projectId, ...entry}))
      .sort((left, right) => String(right.lastConnectedAt || "").localeCompare(String(left.lastConnectedAt || "")));
  }

  async get(projectId) {
    const entry = (await this.list()).find(item => item.projectId === String(projectId));
    if (!entry) throw new MultiProjectError("PROJECT_UNAVAILABLE", "Project is not present in the catalog.", {projectId});
    return entry;
  }

  async listReadonly(options={}){
    const registry=typeof this.storage.readRegistryReadonly==='function'?await this.storage.readRegistryReadonly(options):this.storage.registry;
    invariant(registry?.projects&&typeof registry.projects==='object'&&!Array.isArray(registry.projects),'PROJECT_UNAVAILABLE','Native project catalog is unavailable.');
    return Object.entries(registry.projects).map(([projectId,entry])=>({...entry,projectId})).sort((left,right)=>String(left.projectId).localeCompare(String(right.projectId)));
  }

  async getReadonly(projectId,options={}){
    const entry=(await this.listReadonly(options)).find(item=>item.projectId===String(projectId));
    invariant(entry,'PROJECT_UNAVAILABLE','Project is not present in the native catalog.');return entry;
  }

  async resolve(projectId, {requireUuid = true} = {}) {
    const entry = await this.get(projectId);
    const sourceRoot = this.path.resolve(String(entry.sourceRoot || ""));
    let stat;
    try { stat = await this.fs.stat(sourceRoot); }
    catch (error) { throw new MultiProjectError("PROJECT_UNAVAILABLE", "Project root is unavailable.", {projectId, reason: error?.code || error?.message}); }
    invariant(stat.isDirectory(), "PROJECT_UNAVAILABLE", "Project root is not a directory.", {projectId});
    const canonicalRoot = platformPathKey(await this.fs.realpath(sourceRoot), this.path);
    const paths = this.storage.pathsFor(sourceRoot);
    let manifest = null;
    try { manifest = JSON.parse(await this.fs.readFile(paths.manifest, "utf8")); }
    catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    if (requireUuid) {
      invariant(entry.projectUuid && manifest?.projectUuid, "PROJECT_IDENTITY_UNCONFIRMED", "Project UUID cannot be confirmed.", {projectId});
      invariant(String(entry.projectUuid) === String(manifest.projectUuid), "TARGET_MISMATCH", "Project UUID does not match the catalog.", {projectId});
    }
    return {
      projectId: entry.projectId,
      projectUuid: entry.projectUuid || manifest?.projectUuid || null,
      displayName: entry.displayName || this.path.basename(sourceRoot),
      sourceRoot,
      workingRoot: this.path.resolve(entry.workingRoot || sourceRoot),
      canvasStoreRoot: paths.store,
      canonicalRoot,
      entry,
      paths
    };
  }

  // Reading a saved project's tasks does not need an open runtime or a live
  // source directory. Its catalog entry and native storage UUID remain required.
  async resolveReadonly(projectId, {requireUuid = true, signal} = {}) {
    const id=String(projectId),entry=JSON.parse(JSON.stringify(await this.getReadonly(id,{signal})));
    invariant(this.path.isAbsolute(String(entry.sourceRoot||'')), 'PROJECT_IDENTITY_UNCONFIRMED', 'Catalog source binding is missing.');
    const paths=this.storage.pathsFor(entry.sourceRoot),base=this.path.resolve(this.storage.projectsRoot),store=this.path.resolve(paths.store),relative=this.path.relative(base,store);
    invariant(relative&&!relative.startsWith('..')&&!this.path.isAbsolute(relative)&&paths.projectId===id, 'TARGET_MISMATCH', 'Catalog store binding is invalid.');
    const expected=this.path.resolve(base,entry.storeDir||id);
    invariant(platformPathKey(expected,this.path)===platformPathKey(store,this.path), 'TARGET_MISMATCH', 'Catalog store address changed.');
    const canonicalBase=await this.fs.realpath(base),canonicalStore=await this.fs.realpath(store);
    invariant(platformPathKey(canonicalStore,this.path)===platformPathKey(this.path.resolve(canonicalBase,relative),this.path), 'TARGET_MISMATCH', 'Catalog store was redirected.');
    for(const file of [store,paths.manifest])invariant(!(await this.fs.lstat(file)).isSymbolicLink(), 'TARGET_MISMATCH', 'Catalog manifest was redirected.');
    const manifest=await new AtomicJsonStore({filePath:paths.manifest,fs:this.fs,path:this.path}).readBounded(null,{maxBytes:65536,signal});
    for(const file of [store,paths.manifest])invariant(!(await this.fs.lstat(file)).isSymbolicLink(), 'TARGET_MISMATCH', 'Catalog manifest changed during read.');
    invariant(platformPathKey(await this.fs.realpath(paths.manifest),this.path)===platformPathKey(this.path.join(canonicalStore,this.path.basename(paths.manifest)),this.path), 'TARGET_MISMATCH', 'Catalog manifest escaped its native store.');
    invariant(manifest?.schemaVersion===1&&manifest.projectId===id, 'TARGET_MISMATCH', 'Stored project identity differs from the catalog.');
    const identityConfirmed=Boolean(entry.projectUuid&&manifest.projectUuid&&entry.projectUuid===manifest.projectUuid);
    invariant(!requireUuid||identityConfirmed, 'PROJECT_IDENTITY_UNCONFIRMED', 'Stored project UUID cannot be confirmed.');
    const current=await this.getReadonly(id,{signal}),identity=value=>JSON.stringify([value.projectId,value.projectUuid,value.sourceRoot,value.workingRoot,value.storeDir,value.accessMode]);
    invariant(identity(current)===identity(entry)&&platformPathKey(await this.fs.realpath(store),this.path)===platformPathKey(canonicalStore,this.path), 'TARGET_MISMATCH', 'Catalog identity changed during read.');
    return {projectId:id,projectUuid:entry.projectUuid||manifest.projectUuid||null,displayName:entry.displayName||this.path.basename(entry.sourceRoot),sourceRoot:this.path.resolve(entry.sourceRoot),workingRoot:this.path.resolve(entry.workingRoot||entry.sourceRoot),canvasStoreRoot:store,canonicalStoreRoot:canonicalStore,identityConfirmed,readonly:true,entry,paths};
  }

  async relocate(projectId, newRoot, {allowLegacy = false, commandId = crypto.randomUUID()} = {}) {
    const entry = await this.get(projectId);
    const root = this.path.resolve(newRoot);
    const paths = this.storage.pathsFor(root);
    let manifest = null;
    try { manifest = JSON.parse(await this.fs.readFile(paths.manifest, "utf8")); }
    catch (error) { if (error?.code !== "ENOENT") throw error; }
    if (entry.projectUuid) invariant(manifest?.projectUuid === entry.projectUuid, "TARGET_MISMATCH", "Relocated root has a different project UUID.");
    else invariant(allowLegacy, "PROJECT_IDENTITY_UNCONFIRMED", "Legacy relocation requires an explicit user choice.");
    const connected = await this.storage.connect(root, {projectUuid: entry.projectUuid || manifest?.projectUuid, displayName: entry.displayName});
    invariant(connected.projectId === entry.projectId, "TARGET_MISMATCH", "Relocation resolved to a different catalog project.", {expected: entry.projectId, actual: connected.projectId});
    this.audit({type: "project-relocated", commandId, projectId: entry.projectId, legacy: !entry.projectUuid});
    return this.resolve(projectId, {requireUuid: Boolean(entry.projectUuid)});
  }

  async removeReference(projectId, {workspaceService = null, commandId = crypto.randomUUID(), expectedRevision = null} = {}) {
    const id = String(projectId);
    if (workspaceService) await workspaceService.removeUnavailable(id, {commandId, expectedRevision});
    const operation = this.storage.registryQueue.catch(() => {}).then(async () => {
      this.storage.registry = this.storage.loadRegistrySync();
      const existed = Boolean(this.storage.registry.projects[id]);
      delete this.storage.registry.projects[id];
      this.storage.registry.updatedAt = new Date().toISOString();
      const {AtomicJsonStore} = require("./atomic-json-store");
      await new AtomicJsonStore({filePath: this.storage.registryPath}).write(this.storage.registry);
      this.audit({type: "project-reference-removed", commandId, projectId: id});
      return {removed: existed, dataDeleted: false};
    });
    this.storage.registryQueue = operation;
    return operation;
  }
}

module.exports = {ProjectCatalogService, platformPathKey};
