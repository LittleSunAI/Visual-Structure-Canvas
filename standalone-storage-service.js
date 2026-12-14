"use strict";

const fs = require("fs/promises");
const fsSync = require("fs");
const path = require("path");
const crypto = require("crypto");
const {CanvasRepository} = require("./canvas-addressed/canvas-repository");
const {AtomicJsonStore}=require('./multi-project/atomic-json-store');

const HARD_PATH_LIMIT = 220;
const PROJECT_DIRECTORIES = Object.freeze([
  "canvas",
  "documents",
  "documents/impl",
  "agents",
  "settings",
  "blobs",
  "chats",
  "tasks",
  "runs",
  "logs"
]);
const fileLocks = new Map();

function now() {
  return new Date().toISOString();
}

function canonicalPath(value) {
  const resolved = path.resolve(String(value || ""));
  try {
    const real = fsSync.realpathSync.native(resolved);
    return process.platform === "win32" ? real.toLowerCase() : real;
  } catch (_) {
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  }
}

function pathFingerprint(projectRoot) {
  return crypto.createHash("sha256").update(canonicalPath(projectRoot)).digest("hex");
}

function isInside(root, candidate) {
  const base = canonicalPath(root);
  const value = canonicalPath(candidate);
  return value === base || value.startsWith(`${base}${path.sep}`);
}

async function resolveWorkingRoot(sourceRoot, requested = null) {
  const root = path.resolve(sourceRoot);
  const candidate = requested ? path.resolve(requested) : null;
  if (candidate) {
    if (!isInside(root, candidate)) throw new Error("Рабочий корень должен находиться внутри подключённого проекта.");
    const info = await fs.stat(candidate);
    if (!info.isDirectory()) throw new Error("Рабочий корень должен быть каталогом.");
    return candidate;
  }
  const canvasSource = path.join(root, "resources", "app.intent-lifecycle-work");
  const isCanvasSource = await Promise.all([
    fs.stat(path.join(canvasSource, "package.json")).then(info => info.isFile()).catch(() => false),
    fs.stat(path.join(canvasSource, "main.js")).then(info => info.isFile()).catch(() => false)
  ]).then(values => values.every(Boolean));
  return isCanvasSource ? canvasSource : root;
}

function projectIdForFingerprint(fingerprint, occupied = new Set()) {
  for (let width = 5; width <= 10; width += 1) {
    const candidate = `p-${fingerprint.slice(0, width)}`;
    if (!occupied.has(candidate)) return candidate;
  }
  throw new Error("Не удалось назначить короткий projectId без коллизии.");
}

function projectSlug(value) {
  const slug = String(value || "project")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  return slug || "project";
}

function emptyRegistry() {
  return {schemaVersion: 1, updatedAt: now(), projects: {}};
}

function normalizeRegistry(value) {
  if (value?.schemaVersion !== 1 || !value.projects || typeof value.projects !== "object" || Array.isArray(value.projects)) {
    return emptyRegistry();
  }
  return {schemaVersion: 1, updatedAt: value.updatedAt || now(), projects: {...value.projects}};
}

function emptyCanvas() {
  return {
    version: 1,
    canvas: {width: 3300, height: 2300, zoom: 1, panX: 0, panY: 0},
    nodes: [],
    layouts: [],
    connections: []
  };
}

function withFileLock(file, operation) {
  const key = path.resolve(file).toLowerCase();
  const previous = fileLocks.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(operation);
  const tracked = next.finally(() => {
    if (fileLocks.get(key) === tracked) fileLocks.delete(key);
  });
  fileLocks.set(key, tracked);
  return tracked;
}

async function readJson(file, fallback = null) {
  return withFileLock(file, async () => {
    try {
      return JSON.parse(await fs.readFile(file, "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") return fallback;
      throw error;
    }
  });
}

async function writeAtomicUnlocked(file, content) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  let renamed = false;
  try {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        await fs.rename(temporary, file);
        renamed = true;
        break;
      } catch (error) {
        const transient = process.platform === "win32" && ["EPERM", "EBUSY", "EACCES"].includes(error?.code);
        if (!transient || attempt === 7) throw error;
        await new Promise(resolve => setTimeout(resolve, 15 * (2 ** attempt)));
      }
    }
  } finally {
    if (!renamed) await fs.rm(temporary, {force: true}).catch(() => {});
  }
}

async function writeAtomic(file, content) {
  return withFileLock(file, () => writeAtomicUnlocked(file, content));
}

function writeJsonAtomic(file, value) {
  return writeAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

function updateJsonAtomic(file, fallback, updater) {
  return withFileLock(file, async () => {
    let current = fallback;
    try { current = JSON.parse(await fs.readFile(file, "utf8")); }
    catch (error) { if (error?.code !== "ENOENT") throw error; }
    const next = await updater(current);
    await writeAtomicUnlocked(file, `${JSON.stringify(next, null, 2)}\n`);
    return next;
  });
}

async function writeJsonIfMissing(file, value) {
  try {
    await fs.access(file);
    return false;
  } catch (_) {
    await writeJsonAtomic(file, value);
    return true;
  }
}

async function writeTextIfMissing(file, value) {
  try {
    await fs.access(file);
    return false;
  } catch (_) {
    await writeAtomic(file, value);
    return true;
  }
}

async function sha256File(file) {
  return new Promise((resolve, reject) => {
    const digest = crypto.createHash("sha256");
    const stream = fsSync.createReadStream(file);
    stream.on("data", chunk => digest.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(digest.digest("hex")));
  });
}

function sameDocumentSource(left, right) {
  if (!left || !right || left.location !== right.location) return false;
  if (left.location === "project") return String(left.relativePath || "").toLowerCase() === String(right.relativePath || "").toLowerCase();
  if (left.location === "external") return canonicalPath(left.absolutePath) === canonicalPath(right.absolutePath);
  return String(left.blob || "") === String(right.blob || "");
}

class StandaloneStorageService {
  constructor({dataRoot} = {}) {
    if (!dataRoot) throw new Error("StandaloneStorageService requires an explicit stable dataRoot.");
    this.dataRoot = path.resolve(dataRoot);
    this.projectsRoot = path.join(this.dataRoot, "projects");
    this.registryPath = path.join(this.dataRoot, "canvas-projects.json");
    this.registry = this.loadRegistrySync();
    this.registryQueue = Promise.resolve();
    this.canvasRepositories = new Map();
  }

  loadRegistrySync() {
    try {
      return normalizeRegistry(JSON.parse(fsSync.readFileSync(this.registryPath, "utf8")));
    } catch (_) {
      return emptyRegistry();
    }
  }

  async readRegistryReadonly({signal,maxBytes=4*1024*1024}={}){
    signal?.throwIfAborted();
    const rejectRedirect=stat=>{
      if(stat.isSymbolicLink())throw Object.assign(new Error('Native catalog was redirected.'),{code:'CATALOG_READ_UNAVAILABLE'});
    };
    const check=async({allowMissingCatalog=false}={})=>{
      rejectRedirect(await fs.lstat(this.dataRoot));
      let registryStat;
      try{
        registryStat=await fs.lstat(this.registryPath);
      }catch(error){
        if(allowMissingCatalog&&error?.code==='ENOENT'&&Object.keys(this.registry.projects).length===0)return false;
        throw error;
      }
      rejectRedirect(registryStat);
      const base=await fs.realpath(this.dataRoot),target=await fs.realpath(this.registryPath);
      const key=value=>process.platform==='win32'?value.toLowerCase():value;
      if(key(target)!==key(path.join(base,path.basename(this.registryPath))))throw Object.assign(new Error('Native catalog escaped its store.'),{code:'CATALOG_READ_UNAVAILABLE'});
      return true;
    };
    // A new installation has no registry until its first project is connected.
    if(!await check({allowMissingCatalog:true})){
      signal?.throwIfAborted();
      return emptyRegistry();
    }
    const value=await new AtomicJsonStore({filePath:this.registryPath}).readBounded(null,{signal,maxBytes});await check();
    if(value?.schemaVersion!==1||!value.projects||typeof value.projects!=='object'||Array.isArray(value.projects))throw Object.assign(new Error('Native project catalog is damaged.'),{code:'CATALOG_READ_UNAVAILABLE'});
    return value;
  }

  entryFor(projectRoot) {
    const canonical = canonicalPath(projectRoot);
    const fingerprint = pathFingerprint(projectRoot);
    return Object.entries(this.registry.projects).find(([, entry]) => {
      if (String(entry?.sourceFingerprint || "") === fingerprint) return true;
      return entry?.sourceRoot && canonicalPath(entry.sourceRoot) === canonical;
    }) || null;
  }

  provisionalEntry(projectRoot) {
    const existing = this.entryFor(projectRoot);
    if (existing) return {projectId: existing[0], ...existing[1]};
    const fingerprint = pathFingerprint(projectRoot);
    const projectId = projectIdForFingerprint(fingerprint, new Set(Object.keys(this.registry.projects)));
    const displayName = path.basename(path.resolve(projectRoot)) || projectId;
    return {
      projectId,
      projectUuid: crypto.randomUUID(),
      displayName,
      sourceRoot: path.resolve(projectRoot),
      workingRoot: path.resolve(projectRoot),
      sourceFingerprint: fingerprint,
      accessMode: "workspaceWrite",
      storeDir: projectId,
      status: "connected"
    };
  }

  async storedEntry(projectRoot, options = {}) {
    let entries = [];
    try {
      entries = await fs.readdir(this.projectsRoot, {withFileTypes: true});
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw error;
    }
    for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      const projectFile = path.join(this.projectsRoot, entry.name, "project.json");
      const project = await readJson(projectFile, null);
      if (project?.schemaVersion !== 1 || !/^p-[a-z0-9]{5,10}$/i.test(String(project.projectId || ""))) continue;
      const matchesUuid = options.projectUuid && String(project.projectUuid || "") === String(options.projectUuid);
      const matchesPath = project.sourceRoot && canonicalPath(project.sourceRoot) === canonicalPath(projectRoot);
      if (!matchesUuid && !matchesPath) continue;
      return [project.projectId, {...project, storeDir: entry.name}];
    }
    return null;
  }

  assertPathBudget(candidate, label = "Canvas path") {
    const absolute = path.resolve(candidate);
    if (absolute.length > HARD_PATH_LIMIT) {
      throw new Error(`${label} превышает лимит ${HARD_PATH_LIMIT} символов (${absolute.length}): ${absolute}`);
    }
    return absolute;
  }

  pathsFor(projectRoot) {
    const entry = this.provisionalEntry(projectRoot);
    const storeDir = entry.storeDir || entry.projectId;
    const store = this.assertPathBudget(path.join(this.projectsRoot, storeDir), "Project store");
    const canvas = path.join(store, "canvas");
    const documents = path.join(store, "documents");
    const implementationDocs = path.join(documents, "impl");
    const agents = path.join(store, "agents");
    const agentsOrdinary = path.join(agents, "ordinary");
    const agentsOrdinaryDirect = path.join(agents, "ordinary-direct");
    const agentsManaged = path.join(agents, "managed");
    const settings = path.join(store, "settings");
    const blobs = path.join(store, "blobs");
    const chats = path.join(store, "chats");
    return {
      root: path.resolve(projectRoot),
      projectId: entry.projectId,
      projectUuid: entry.projectUuid,
      store,
      control: store,
      canvas,
      capsules: canvas,
      projectJson: path.join(canvas, "capsules.json"),
      canvasIndex: path.join(canvas, "index.json"),
      documents,
      documentsIndex: path.join(documents, "index.json"),
      contextIndex: path.join(documents, "context.md"),
      implementationDocs,
      blobs,
      chats,
      chatIndex: path.join(chats, "index.json"),
      chatQueue: path.join(chats, "queue.json"),
      chatAttachments: path.join(chats, "attachments"),
      operations: path.join(store, "operations"),
      tasks: path.join(store, "tasks"),
      events: path.join(store, "logs"),
      snapshots: path.join(blobs, "attachments"),
      settings,
      taskWorkspaces: path.join(store, "runs"),
      projectChecks: path.join(store, "project-checks"),
      projectAutotests: path.join(store, "project-autotests"),
      projectLogging: path.join(store, "project-logging"),
      projectCleanup: path.join(store, "project-cleanup"),
      manifest: path.join(store, "project.json"),
      taskDefaults: path.join(settings, "workflow.json"),
      managedMode: path.join(settings, "workflow.json"),
      workflowSettings: path.join(settings, "workflow.json"),
      workflowState: path.join(settings, "workflow-state.json"),
      projectRules: path.join(settings, "rules.md"),
      projectModule: path.join(agents, "project.md"),
      agentsOrdinary,
      agentsOrdinaryDirect,
      agentsManaged,
      ordinaryAgent: path.join(agentsOrdinary, "AGENTS.md"),
      ordinaryDirectAgent: path.join(agentsOrdinaryDirect, "AGENTS.md"),
      managedCommon: path.join(agentsManaged, "managed-common.md"),
      modelTemplates: path.join(settings, "model-templates.json"),
      agents,
      dispatcherSettings: path.join(settings, "workflow.json"),
      sequences: path.join(settings, "sequences.json"),
      systemSession: path.join(settings, "session.json")
    };
  }

  repositoryFor(projectRoot) {
    const paths = this.pathsFor(projectRoot);
    const key = canonicalPath(paths.store);
    let repository = this.canvasRepositories.get(key);
    if (!repository) {
      repository = new CanvasRepository({storeRoot: paths.store});
      this.canvasRepositories.set(key, repository);
    }
    return repository;
  }

  isCanonical(projectRoot) {
    return fsSync.existsSync(this.pathsFor(projectRoot).canvasIndex);
  }

  canvasSourcePath(projectRoot) {
    const paths = this.pathsFor(projectRoot);
    return fsSync.existsSync(paths.canvasIndex) ? paths.canvasIndex : paths.projectJson;
  }

  async connect(projectRoot, options = {}) {
    const resolved = path.resolve(projectRoot);
    const linkInfo = await fs.lstat(resolved);
    if (linkInfo.isSymbolicLink()) throw new Error("Символическая ссылка не может быть projectRoot.");
    if (!linkInfo.isDirectory()) throw new Error("Подключаемый projectRoot должен быть каталогом.");
    const operation = this.registryQueue.catch(() => {}).then(async () => {
      const registrySnapshot = normalizeRegistry(await readJson(this.registryPath, this.registry));
      this.registry = registrySnapshot;
      const found = this.entryFor(resolved) || (
        options.projectUuid
          ? Object.entries(this.registry.projects).find(([, entry]) => entry?.projectUuid === options.projectUuid)
          : null
      ) || await this.storedEntry(resolved, options);
      const provisional = found ? {projectId: found[0], ...found[1]} : this.provisionalEntry(resolved);
      const projectId = provisional.projectId;
      const previous = this.registry.projects[projectId] || provisional;
      const workingRoot = await resolveWorkingRoot(resolved, options.workingRoot || (found ? previous.workingRoot : null) || null);
      const next = {
        schemaVersion: 1,
        projectId,
        projectUuid: options.projectUuid || previous.projectUuid || crypto.randomUUID(),
        displayName: options.displayName || previous.displayName || path.basename(resolved) || projectId,
        sourceRoot: resolved,
        workingRoot,
        sourceFingerprint: pathFingerprint(resolved),
        accessMode: options.accessMode || previous.accessMode || "workspaceWrite",
        storeDir: previous.storeDir || projectId,
        status: previous.status || "connected",
        firstConnectedAt: previous.firstConnectedAt || now(),
        lastConnectedAt: now()
      };

      registrySnapshot.projects[projectId] = next;
      const paths = this.pathsFor(resolved);
      for (const directory of PROJECT_DIRECTORIES) await fs.mkdir(path.join(paths.store, directory), {recursive: true});
      await writeJsonAtomic(paths.manifest, next);
      const hasCanonical = await fs.stat(paths.canvasIndex).then(info => info.isFile()).catch(error => error?.code === "ENOENT" ? false : Promise.reject(error));
      const hasLegacy = await fs.stat(paths.projectJson).then(info => info.isFile()).catch(error => error?.code === "ENOENT" ? false : Promise.reject(error));
      if (!hasCanonical && !hasLegacy) {
        await this.repositoryFor(resolved).initializeFromSnapshot(emptyCanvas(), {projectId, projectUuid: next.projectUuid});
      }
      if (hasLegacy && !hasCanonical) await writeJsonIfMissing(paths.documentsIndex, {schemaVersion: 1, projectId, documents: [], updatedAt: now()});
      const canvasSource = hasLegacy && !hasCanonical ? paths.projectJson : paths.canvasIndex;
      await writeTextIfMissing(paths.contextIndex, `# Контекст проекта\n\nИсточник полотна и капсул: ${canvasSource}\n\nДокументы и выбранные капсулы появятся здесь после их добавления.\n`);
      await writeJsonIfMissing(paths.chatIndex, {schemaVersion: 1, activeThreadId: null, threadIds: [], bridgeMessages: {}});

      registrySnapshot.updatedAt = now();
      await writeJsonAtomic(this.registryPath, registrySnapshot);
      this.registry = registrySnapshot;
      return {projectId, ...next, paths};
    });
    this.registryQueue = operation;
    return operation;
  }

  async loadCanvasProject(projectRoot, {repairInvalid = false} = {}) {
    const connected = await this.connect(projectRoot);
    return this.#readCanvasProject(connected,{repairInvalid});
  }

  // Presentation reads of an already connected project must not join the
  // registry writer queue or repeat connection bookkeeping.
  async readCanvasProject(projectRoot) {
    return this.#readCanvasProject(await this.#connectedProjectReadonly(projectRoot));
  }

  async readCanvasIdentities(projectRoot) {
    const connected=await this.#connectedProjectReadonly(projectRoot);
    if(fsSync.existsSync(connected.paths.canvasIndex)){
      const index=await this.repositoryFor(projectRoot).loadIndex();
      return {nodes:Object.entries(index.capsules).map(([id,item])=>({id,title:item.title})),layouts:Object.keys(index.groups).map(id=>({id}))};
    }
    const canvas=JSON.parse((await this.#readCanvasProject(connected)).projectJson);
    return {nodes:canvas.nodes.map(item=>({id:item.id,title:item.title||item.name})),layouts:(canvas.layouts||[]).map(item=>({id:item.id}))};
  }

  async #connectedProjectReadonly(projectRoot) {
    const resolved=path.resolve(projectRoot),info=await fs.lstat(resolved);
    if(info.isSymbolicLink()||!info.isDirectory())throw new Error("Подключённый projectRoot должен быть обычным каталогом.");
    const entry=this.entryFor(resolved);
    if(!entry)throw Object.assign(new Error("Проект ещё не подключён."),{code:"PROJECT_NOT_CONNECTED"});
    const connected={projectId:entry[0],...entry[1],paths:this.pathsFor(resolved)};
    return connected;
  }

  async #readCanvasProject(connected, {repairInvalid = false} = {}) {
    const projectRoot=connected.paths.root;
    if (fsSync.existsSync(connected.paths.canvasIndex)) {
      const repository = this.repositoryFor(projectRoot);
      const parsed = await repository.legacyProjection();
      return {connected, paths: connected.paths, projectJson: JSON.stringify(parsed), repaired: null, canonical: true, revision: parsed.canvasRevision, watchPath: connected.paths.canvasIndex};
    }
    let raw = null;
    try {
      raw = await fs.readFile(connected.paths.projectJson, "utf8");
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.nodes) || !parsed.canvas) throw new Error("Invalid canvas project structure");
      return {connected, paths: connected.paths, projectJson: JSON.stringify(parsed), repaired: null, canonical: false, watchPath: connected.paths.projectJson};
    } catch (error) {
      if (!repairInvalid || ["EACCES", "EPERM", "EBUSY"].includes(error?.code)) throw error;
      if (raw === null) raw = await fs.readFile(connected.paths.projectJson, "utf8").catch(readError => {
        if (["EACCES", "EPERM", "EBUSY"].includes(readError?.code)) throw readError;
        return null;
      });
      const backupPath = raw === null ? null : path.join(connected.paths.store, "recovery", `invalid-canvas-${Date.now()}.json`);
      if (backupPath) {
        await fs.mkdir(path.dirname(backupPath), {recursive: true});
        await fs.writeFile(backupPath, raw, "utf8");
      }
      const fresh = emptyCanvas();
      await writeJsonAtomic(connected.paths.projectJson, fresh);
      return {
        connected,
        paths: connected.paths,
        projectJson: JSON.stringify(fresh),
        repaired: {backupPath, reason: String(error?.message || error)}
      };
    }
  }

  async saveCanvasProject(projectRoot, projectJson, options = {}) {
    const connected = await this.connect(projectRoot);
    const parsed = typeof projectJson === "string" ? JSON.parse(projectJson) : projectJson;
    if (!parsed || !Array.isArray(parsed.nodes) || !parsed.canvas) throw new Error("Invalid canvas project structure");
    if (fsSync.existsSync(connected.paths.canvasIndex)) {
      const baseRevision = Number.isInteger(options.baseRevision) ? options.baseRevision : Number.isInteger(parsed.canvasRevision) ? parsed.canvasRevision : 0;
      const repository = this.repositoryFor(projectRoot);
      await repository.applyLegacySnapshot({
        baseRevision,
        commandId: String(options.commandId || `ui-save-${crypto.randomUUID()}`),
        authorization: {mode: connected.accessMode || "workspaceWrite"}
      }, parsed);
      const projection = await repository.legacyProjection();
      return {connected, paths: connected.paths, projectJson: JSON.stringify(projection), canonical: true, revision: projection.canvasRevision, watchPath: connected.paths.canvasIndex};
    }
    await writeJsonAtomic(connected.paths.projectJson, parsed);
    return {connected, paths: connected.paths, projectJson: JSON.stringify(parsed), canonical: false, watchPath: connected.paths.projectJson};
  }

  async readCapsuleDocument(projectRoot,capsuleId,documentId="technical") {
    await this.connect(projectRoot);
    return this.repositoryFor(projectRoot).readCapsuleDocument(capsuleId,documentId);
  }

  async ensureCapsuleDocument(projectRoot,capsuleId,options={}) {
    const connected=await this.connect(projectRoot),repository=this.repositoryFor(projectRoot),index=await repository.loadIndex();
    const result=await repository.ensureCapsuleDocument({baseRevision:Number.isInteger(options.baseRevision)?options.baseRevision:index.project.revision,commandId:String(options.commandId||`ensure-capsule-document-${crypto.randomUUID()}`),authorization:{mode:connected.accessMode||"workspaceWrite"}},capsuleId,{markdown:options.markdown,replaceLegacy:Boolean(options.replaceLegacy),contentPatch:options.contentPatch||{}});
    const projection=await repository.legacyProjection();
    return {...result,projectJson:JSON.stringify(projection),revision:projection.canvasRevision};
  }

  async writeCapsuleDocument(projectRoot,capsuleId,documentId,markdown,options={}) {
    const connected=await this.connect(projectRoot),repository=this.repositoryFor(projectRoot),index=await repository.loadIndex();
    const result=await repository.writeCapsuleDocument({baseRevision:Number.isInteger(options.baseRevision)?options.baseRevision:index.project.revision,commandId:String(options.commandId||`write-capsule-document-${crypto.randomUUID()}`),authorization:{mode:connected.accessMode||"workspaceWrite"}},capsuleId,documentId,markdown,{expectedSha256:options.expectedSha256});
    const projection=await repository.legacyProjection();
    return {...result,projectJson:JSON.stringify(projection),revision:projection.canvasRevision};
  }

  async addCapsuleDocument(projectRoot,capsuleId,documentId,markdown,options={}) {
    const connected=await this.connect(projectRoot),repository=this.repositoryFor(projectRoot),index=await repository.loadIndex();
    const result=await repository.addCapsuleDocument({baseRevision:Number.isInteger(options.baseRevision)?options.baseRevision:index.project.revision,commandId:String(options.commandId||`add-capsule-document-${crypto.randomUUID()}`),authorization:{mode:connected.accessMode||"workspaceWrite"}},capsuleId,documentId,markdown,{name:options.name});
    const projection=await repository.legacyProjection();return {...result,projectJson:JSON.stringify(projection),revision:projection.canvasRevision};
  }

  async saveCapsuleDocuments(projectRoot,capsuleId,options={}) {
    const connected=await this.connect(projectRoot),repository=this.repositoryFor(projectRoot),index=await repository.loadIndex();
    const result=await repository.saveCapsuleDocuments({baseRevision:Number.isInteger(options.baseRevision)?options.baseRevision:index.project.revision,commandId:String(options.commandId||`save-capsule-documents-${crypto.randomUUID()}`),authorization:{mode:connected.accessMode||"workspaceWrite"}},capsuleId,{contentPatch:options.contentPatch||{},documents:options.documents||[]});
    const projection=await repository.legacyProjection();return {...result,projectJson:JSON.stringify(projection),revision:projection.canvasRevision};
  }

  async configureCapsuleDocuments(projectRoot,capsuleId,options={}) {
    const connected=await this.connect(projectRoot),repository=this.repositoryFor(projectRoot),index=await repository.loadIndex();
    const result=await repository.configureCapsuleDocuments({baseRevision:Number.isInteger(options.baseRevision)?options.baseRevision:index.project.revision,commandId:String(options.commandId||`configure-capsule-documents-${crypto.randomUUID()}`),authorization:{mode:connected.accessMode||"workspaceWrite"}},capsuleId,{documents:options.documents||[]});
    const projection=await repository.legacyProjection();return {...result,projectJson:JSON.stringify(projection),revision:projection.canvasRevision};
  }

  async copyCanvasCapsule(projectRoot,capsuleId,options={}) {
    const connected=await this.connect(projectRoot),repository=this.repositoryFor(projectRoot),index=await repository.loadIndex();
    const result=await repository.copyCapsule({baseRevision:Number.isInteger(options.baseRevision)?options.baseRevision:index.project.revision,commandId:String(options.commandId||`copy-capsule-${crypto.randomUUID()}`),authorization:{mode:connected.accessMode||"workspaceWrite"}},capsuleId,{id:options.id,position:options.position,contentPatch:options.contentPatch});
    const projection=await repository.legacyProjection();
    return {...result,projectJson:JSON.stringify(projection),revision:projection.canvasRevision};
  }

  async deleteCanvasCapsules(projectRoot,ids,options={}){
    const connected=await this.connect(projectRoot),repository=this.repositoryFor(projectRoot),index=await repository.loadIndex(),result=await repository.softDeleteCapsules({baseRevision:Number.isInteger(options.baseRevision)?options.baseRevision:index.project.revision,commandId:String(options.commandId||`delete-capsules-${crypto.randomUUID()}`),authorization:{mode:connected.accessMode||"workspaceWrite"}},ids);
    const projection=await repository.legacyProjection();return {...result,projectJson:JSON.stringify(projection),revision:projection.canvasRevision};
  }

  async listCanvasTrash(projectRoot){await this.connect(projectRoot);return this.repositoryFor(projectRoot).listTrash();}

  async restoreCanvasTrash(projectRoot,entryIds,options={}){
    const connected=await this.connect(projectRoot),repository=this.repositoryFor(projectRoot),index=await repository.loadIndex(),result=await repository.restoreCapsules({baseRevision:Number.isInteger(options.baseRevision)?options.baseRevision:index.project.revision,commandId:String(options.commandId||`restore-capsules-${crypto.randomUUID()}`),authorization:{mode:connected.accessMode||"workspaceWrite"}},entryIds);
    const projection=await repository.legacyProjection();return {...result,projectJson:JSON.stringify(projection),revision:projection.canvasRevision};
  }

  async purgeCanvasTrash(projectRoot,entryIds,options={}){
    const connected=await this.connect(projectRoot),repository=this.repositoryFor(projectRoot),index=await repository.loadIndex(),result=await repository.purgeTrash({baseRevision:Number.isInteger(options.baseRevision)?options.baseRevision:index.project.revision,commandId:String(options.commandId||`purge-canvas-trash-${crypto.randomUUID()}`),authorization:{mode:connected.accessMode||"workspaceWrite"}},entryIds);
    const projection=await repository.legacyProjection();return {...result,projectJson:JSON.stringify(projection),revision:projection.canvasRevision};
  }

  async purgeExpiredCanvasTrash(projectRoot,options={}){
    const connected=await this.connect(projectRoot),repository=this.repositoryFor(projectRoot),index=await repository.loadIndex(),result=await repository.purgeExpiredTrash({baseRevision:index.project.revision,commandId:String(options.commandId||`purge-expired-canvas-trash-${crypto.randomUUID()}`),authorization:{mode:connected.accessMode||"workspaceWrite"}});
    if(result.unchanged)return result;const projection=await repository.legacyProjection();return {...result,projectJson:JSON.stringify(projection),revision:projection.canvasRevision};
  }

  async readDocumentIndex(projectRoot) {
    const paths = this.pathsFor(projectRoot);
    return readJson(paths.documentsIndex, {schemaVersion: 2, projectId: paths.projectId, revision: 0, documents: [], standaloneDocuments: []});
  }

  async materializeProjectDocument(projectRoot, input = {}) {
    await this.connect(projectRoot);
    const paths = this.pathsFor(projectRoot);
    const sourcePath = path.resolve(String(input.sourcePath || ""));
    const info = await fs.lstat(sourcePath);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error("Материализуемый документ должен быть обычным файлом.");
    const documentId = `d-${crypto.randomUUID()}`;
    const extension = path.extname(String(input.name || sourcePath)).toLowerCase();
    const blobRelative = path.join("documents", "standalone", `${documentId}${extension}`).replace(/\\/g, "/");
    const blobPath = this.assertPathBudget(path.join(paths.store, ...blobRelative.split("/")), "Standalone document blob");
    await fs.mkdir(path.dirname(blobPath), {recursive: true});
    const temporary = `${blobPath}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
    await fs.copyFile(sourcePath, temporary, fsSync.constants.COPYFILE_EXCL);
    await fs.rename(temporary, blobPath).catch(async error => {
      await fs.rm(temporary, {force: true}).catch(() => {});
      throw error;
    });
    try {
      const createdAt = now();
      const record = {
        documentId,
        blob: blobRelative,
        displayName: String(input.name || path.basename(sourcePath)),
        mediaType: String(input.mediaType || "application/octet-stream"),
        size: info.size,
        provenance: input.provenance || null,
        createdAt,
        tombstone: null
      };
      await updateJsonAtomic(paths.documentsIndex, {schemaVersion: 2, projectId: paths.projectId, revision: 0, documents: [], standaloneDocuments: []}, index => ({
        ...index,
        projectId: paths.projectId,
        ...(index.format === "vsc.documents.index" ? {standaloneRevision:Number(index.standaloneRevision||0)+1} : {schemaVersion:2,revision:Number(index.revision||0)+1,documents:Array.isArray(index.documents)?index.documents:[]}),
        standaloneDocuments: [...(index.standaloneDocuments || []), record],
        updatedAt: createdAt
      }));
      return record;
    } catch (error) {
      await fs.rm(blobPath, {force: true}).catch(() => {});
      throw error;
    }
  }

  async previewProjectDocumentDeletion(projectRoot, documentId) {
    await this.connect(projectRoot);
    const paths = this.pathsFor(projectRoot), index = await this.readDocumentIndex(projectRoot);
    const document = (index.standaloneDocuments || []).find(item => item.documentId === String(documentId || ""));
    if (!document) throw Object.assign(new Error("Standalone project document не найден."), {code:"DOCUMENT_NOT_FOUND"});
    const affectedTasks = [];
    for (const entry of await fs.readdir(paths.tasks, {withFileTypes:true}).catch(error => error?.code === "ENOENT" ? [] : Promise.reject(error))) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const task = await readJson(path.join(paths.tasks, entry.name), null);
      const sourceIds = (task?.sourceSet?.members || []).filter(source => !source.removedAt && source.locator?.scheme === "document-id" && source.locator.value === document.documentId).map(source => source.sourceId);
      if (sourceIds.length) affectedTasks.push({taskId:task.taskId,title:task.title,sourceIds});
    }
    const catalogRevision=index.format === "vsc.documents.index" ? Number(index.standaloneRevision||0) : Number(index.revision||0);
    const repository=this.repositoryFor(projectRoot),canvasIndex=await repository.loadIndex(),bindingsIndex=await repository.loadDocuments(canvasIndex);
    const canvasBindings=Object.values(bindingsIndex.entries||{}).filter(entry=>entry.metadata?.documentId===document.documentId).map(entry=>({capsuleId:entry.capsuleId,attachmentId:entry.attachmentId,status:entry.status}));
    return {documentId:document.documentId,displayName:document.displayName,size:document.size,tombstoned:Boolean(document.tombstone),catalogRevision,affectedTasks,canvasBindings};
  }

  async deleteProjectDocument(projectRoot, documentId, {expectedCatalogRevision = null, confirmedTaskIds = null} = {}) {
    const preview = await this.previewProjectDocumentDeletion(projectRoot, documentId);
    if (expectedCatalogRevision !== null && Number(expectedCatalogRevision) !== preview.catalogRevision) throw Object.assign(new Error("Document catalog уже изменился; повторите impact preview."), {code:"REVISION_CONFLICT"});
    const affected = preview.affectedTasks.map(item => item.taskId).sort(), confirmed = Array.isArray(confirmedTaskIds) ? [...new Set(confirmedTaskIds.map(String))].sort() : null;
    if (!confirmed || JSON.stringify(confirmed) !== JSON.stringify(affected)) {
      const error = new Error("Удаление документа требует подтверждения точного списка затронутых задач.");
      error.code = "IMPACT_CONFIRMATION_REQUIRED"; error.preview = preview; throw error;
    }
    const paths = this.pathsFor(projectRoot), transitionDirectory = path.join(paths.documents, "transitions");
    await fs.mkdir(transitionDirectory, {recursive:true});
    const transactionId = `document-delete-${crypto.randomUUID()}`, journalFile = path.join(transitionDirectory, `${transactionId}.json`), deletedAt = now();
    await writeJsonAtomic(journalFile, {schemaVersion:1,transactionId,operation:"delete-standalone-document",documentId:preview.documentId,expectedCatalogRevision:preview.catalogRevision,affectedTaskIds:affected,status:"prepared",createdAt:deletedAt});
    let blob = null;
    const updated = await updateJsonAtomic(paths.documentsIndex, {schemaVersion:2,projectId:paths.projectId,revision:0,documents:[],standaloneDocuments:[]}, current => {
      const currentCatalogRevision=current.format === "vsc.documents.index" ? Number(current.standaloneRevision||0) : Number(current.revision||0);
      if (currentCatalogRevision !== preview.catalogRevision) throw Object.assign(new Error("Document catalog уже изменился; повторите impact preview."), {code:"REVISION_CONFLICT"});
      const documents=(current.standaloneDocuments||[]).map(item=>{
        if(item.documentId!==preview.documentId)return item;
        blob=item.blob||null;
        return {...item,tombstone:{deletedAt,transactionId,reason:"explicit-delete"}};
      });
      const entries=Object.fromEntries(Object.entries(current.entries||{}).map(([key,entry])=>[key,entry.metadata?.documentId===preview.documentId?{...entry,status:"unavailable",updatedAt:deletedAt}:entry]));
      return {...current,...(current.format === "vsc.documents.index" ? {standaloneRevision:currentCatalogRevision+1,entries} : {revision:currentCatalogRevision+1}),standaloneDocuments:documents,updatedAt:deletedAt};
    });
    if(preview.canvasBindings.length){
      const repository=this.repositoryFor(projectRoot),canvasIndex=await repository.loadIndex();
      await repository.tombstoneManagedDocumentBindings({baseRevision:canvasIndex.project.revision,commandId:`${transactionId}-canvas-bindings`,authorization:{mode:"workspaceWrite"}},preview.documentId);
    }
    if (blob) {
      const storeRoot=path.resolve(paths.store),blobPath=path.resolve(storeRoot,...String(blob).split("/"));
      if (blobPath === storeRoot || !blobPath.startsWith(`${storeRoot}${path.sep}`)) throw Object.assign(new Error("Standalone document blob выходит за project store."),{code:"ACCESS_DENIED"});
      await fs.rm(blobPath,{force:true});
    }
    const committedCatalogRevision=updated.format === "vsc.documents.index" ? Number(updated.standaloneRevision||0) : Number(updated.revision||0);
    await writeJsonAtomic(journalFile,{schemaVersion:1,transactionId,operation:"delete-standalone-document",documentId:preview.documentId,expectedCatalogRevision:preview.catalogRevision,committedCatalogRevision,affectedTaskIds:affected,status:"committed",createdAt:deletedAt,committedAt:now()});
    return {...preview,tombstoned:true,catalogRevision:committedCatalogRevision,transactionId};
  }

  async placeProjectDocumentOnCanvas(projectRoot, documentId, {capsuleId,baseRevision,commandId,attachmentId=null} = {}) {
    await this.connect(projectRoot);
    const catalog=await this.readDocumentIndex(projectRoot),document=(catalog.standaloneDocuments||[]).find(item=>item.documentId===String(documentId||""));
    if(!document)throw Object.assign(new Error("Standalone project document не найден."),{code:"DOCUMENT_NOT_FOUND"});
    if(document.tombstone)throw Object.assign(new Error("Удалённый standalone document нельзя разместить на Canvas."),{code:"SOURCE_TOMBSTONED"});
    if(!Number.isInteger(baseRevision))throw Object.assign(new Error("Для размещения требуется exact Canvas baseRevision."),{code:"REVISION_CONFLICT"});
    return this.repositoryFor(projectRoot).attachManagedDocumentReference({baseRevision,commandId:String(commandId||`place-document-${crypto.randomUUID()}`),authorization:{mode:"workspaceWrite"}},String(capsuleId||""),{documentId:document.documentId,attachmentId,blob:document.blob,displayName:document.displayName,mediaType:document.mediaType,size:document.size});
  }

  async documentFromFile(projectRoot, file, entry = {}, {copyToBlob = false, sourceLabel = "canvas-link", previous = null} = {}) {
    const resolved = path.resolve(file);
    const info = await fs.lstat(resolved);
    if (!info.isFile() || info.isSymbolicLink()) return null;
    const location = isInside(projectRoot, resolved) ? "project" : "external";
    const identity = location === "project"
      ? {location, relativePath: path.relative(projectRoot, resolved).replace(/\\/g, "/")}
      : {location, absolutePath: resolved};
    const unchanged = previous && sameDocumentSource(previous, identity)
      && Number(previous.size) === info.size
      && Math.round(Number(previous.lastModifiedMs)) === Math.round(info.mtimeMs)
      && previous.sha256;
    const sha256 = unchanged ? previous.sha256 : await sha256File(resolved);
    const record = {
      id: previous?.id || `d-${crypto.createHash("sha256").update(`${location}\0${resolved}`).digest("hex").slice(0, 12)}`,
      bindingKey: String(entry.bindingKey || previous?.bindingKey || ""),
      logicalPath: String(entry.relativePath || previous?.logicalPath || path.basename(resolved)).replace(/\\/g, "/"),
      displayName: String(entry.name || previous?.displayName || path.basename(resolved)),
      source: sourceLabel,
      access: "source",
      ...identity,
      size: info.size,
      lastModifiedMs: info.mtimeMs,
      sha256,
      available: true,
      linkedAt: previous?.linkedAt || now(),
      updatedAt: now()
    };
    if (copyToBlob) {
      const paths = this.pathsFor(projectRoot);
      const blob = this.assertPathBudget(path.join(paths.blobs, sha256.slice(0, 2), sha256), "Blob path");
      await fs.mkdir(path.dirname(blob), {recursive: true});
      try {
        await fs.copyFile(resolved, blob, fsSync.constants.COPYFILE_EXCL);
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
      }
      record.blob = path.relative(paths.store, blob).replace(/\\/g, "/");
      record.location = "blob";
      record.originalLocation = identity;
      delete record.relativePath;
      delete record.absolutePath;
    }
    return record;
  }

  async writeDocumentIndex(projectRoot, documents) {
    const paths = this.pathsFor(projectRoot);
    const value = await updateJsonAtomic(paths.documentsIndex, {schemaVersion: 2, projectId: paths.projectId, revision: 0, documents: [], standaloneDocuments: []}, current => ({
      ...current,
      schemaVersion: 2,
      projectId: paths.projectId,
      revision: Number(current.revision || 0) + 1,
      documents,
      standaloneDocuments: Array.isArray(current.standaloneDocuments) ? current.standaloneDocuments : [],
      updatedAt: now()
    }));
    const lines = ["# Контекст проекта", "", `Источник полотна и капсул: ${this.canvasSourcePath(projectRoot)}`, "", "## Связанные документы", ""];
    if (!documents.length) lines.push("- Нет связанных документов");
    for (const document of documents) {
      const target = document.location === "project"
        ? path.resolve(projectRoot, ...String(document.relativePath || "").split("/"))
        : document.location === "external"
          ? document.absolutePath
          : path.join(paths.store, ...String(document.blob || "").split("/"));
      lines.push(`- ${document.displayName}${document.available === false ? " (недоступен)" : ""}: ${target}`);
    }
    await writeAtomic(paths.contextIndex, `${lines.join("\n")}\n`);
    return value;
  }

  async linkDocumentEntries(projectRoot, entries, sourceLabel = "canvas-link") {
    await this.connect(projectRoot);
    if (sourceLabel === "canvas-link" && this.isCanonical(projectRoot)) {
      const repository = this.repositoryFor(projectRoot), index = await repository.loadIndex(), documents = await repository.loadDocuments(index);
      const allCanonical = (entries || []).every(entry => documents.entries[String(entry?.bindingKey || "")]);
      if (allCanonical) {
        const available = (entries || []).filter(entry => path.isAbsolute(String(entry?.sourcePath || ""))).length;
        const paths = this.pathsFor(projectRoot);
        const lines = ["# Контекст проекта", "", `Источник полотна и капсул: ${paths.canvasIndex}`, "", "## Связанные документы", ""];
        if (!(entries || []).length) lines.push("- Нет связанных документов");
        else for (const entry of entries) lines.push(`- ${String(entry?.name || entry?.relativePath || entry?.bindingKey || "Документ")}: ${String(entry?.sourcePath || "недоступен")}`);
        await writeAtomic(paths.contextIndex, `${lines.join("\n")}\n`);
        return {linked: 0, unchanged: available, missing: (entries || []).length - available, total: (entries || []).length};
      }
    }
    const existing = await this.readDocumentIndex(projectRoot);
    const retained = (existing.documents || []).filter(item => item.source !== sourceLabel);
    const previousByBinding = new Map((existing.documents || []).filter(item => item.source === sourceLabel).map(item => [String(item.bindingKey || item.logicalPath || ""), item]));
    let linked = 0;
    let unchanged = 0;
    let missing = 0;
    const documents = [];
    for (const entry of entries || []) {
      const sourcePath = String(entry?.sourcePath || "").trim();
      const key = String(entry?.bindingKey || entry?.relativePath || sourcePath);
      if (!sourcePath || !path.isAbsolute(sourcePath)) {
        missing += 1;
        const previous = previousByBinding.get(key) || null;
        if (previous) documents.push({...previous, available: false, updatedAt: now()});
        continue;
      }
      try {
        const previous = previousByBinding.get(key) || null;
        const document = await this.documentFromFile(projectRoot, sourcePath, entry, {sourceLabel, previous});
        if (!document) {
          missing += 1;
          continue;
        }
        documents.push(document);
        if (previous && previous.sha256 === document.sha256 && sameDocumentSource(previous, document)) unchanged += 1;
        else linked += 1;
      } catch (_) {
        missing += 1;
        const previous = previousByBinding.get(key) || null;
        if (previous) documents.push({...previous, available: false, updatedAt: now()});
      }
    }
    const merged = [...retained, ...documents].sort((left, right) => `${left.source}/${left.logicalPath}`.localeCompare(`${right.source}/${right.logicalPath}`));
    await this.writeDocumentIndex(projectRoot, merged);
    return {linked, unchanged, missing, total: merged.length};
  }

  async resolveLinkedDocuments(projectRoot, state = null) {
    const paths = this.pathsFor(projectRoot);
    const sourcePaths = {};
    if (this.isCanonical(projectRoot)) {
      const repository = this.repositoryFor(projectRoot);
      const index = await repository.loadIndex();
      const documents = await repository.loadDocuments(index);
      for (const [bindingKey, entry] of Object.entries(documents.entries)) {
        let candidate = null;
        if (entry.locator.kind === "project") candidate = path.resolve(projectRoot, ...entry.locator.relativePath.split("/"));
        else if (entry.locator.kind === "external") candidate = entry.locator.absolutePath;
        else candidate = path.resolve(paths.store, ...entry.locator.relativePath.split("/"));
        const allowed = entry.locator.kind === "project" ? isInside(projectRoot, candidate) : entry.locator.kind === "external" || isInside(paths.store, candidate);
        if (!allowed) continue;
        if (await fs.stat(candidate).then(info => info.isFile()).catch(() => false)) sourcePaths[bindingKey] = candidate;
      }
    }
    const index = await this.readDocumentIndex(projectRoot);
    for (const document of index.documents || []) {
      let candidate = null;
      if (document.location === "project" && document.relativePath && !String(document.relativePath).split("/").includes("..")) {
        candidate = path.resolve(projectRoot, ...String(document.relativePath).split("/"));
        if (!isInside(projectRoot, candidate)) candidate = null;
      } else if (document.location === "external") candidate = document.absolutePath;
      else if (document.location === "blob" && document.blob && !String(document.blob).split("/").includes("..")) {
        candidate = path.resolve(paths.store, ...String(document.blob).split("/"));
        if (!isInside(paths.store, candidate)) candidate = null;
      }
      if (!candidate || !document.bindingKey) continue;
      const available = await fs.stat(candidate).then(info => info.isFile()).catch(() => false);
      if (available) sourcePaths[document.bindingKey] = candidate;
    }
    for (const node of state?.nodes || []) {
      for (const asset of node?.attachments || []) {
        const key = `${node.id}:${asset.id}`;
        if (sourcePaths[key] || !asset.sourcePath) continue;
        const candidate = path.resolve(asset.sourcePath);
        if (await fs.stat(candidate).then(info => info.isFile()).catch(() => false)) sourcePaths[key] = candidate;
      }
    }
    return sourcePaths;
  }

  async importDocument(file, {projectRoot, sourceRoot, sourceLabel} = {}) {
    const entry = {relativePath: sourceRoot ? path.relative(sourceRoot, file).replace(/\\/g, "/") : path.basename(file)};
    return this.documentFromFile(projectRoot, file, entry, {copyToBlob: true, sourceLabel: sourceLabel || "explicit-import"});
  }

  async importDocumentTree(projectRoot, sourceRoot, sourceLabel = "explicit-import") {
    await this.connect(projectRoot);
    const source = path.resolve(sourceRoot);
    const existing = await this.readDocumentIndex(projectRoot);
    const retained = (existing.documents || []).filter(item => item.source !== sourceLabel);
    const documents = [];
    const visit = async directory => {
      for (const entry of await fs.readdir(directory, {withFileTypes: true})) {
        const candidate = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) await visit(candidate);
        else if (entry.isFile()) documents.push(await this.importDocument(candidate, {projectRoot, sourceRoot: source, sourceLabel}));
      }
    };
    const stat = await fs.stat(source).catch(() => null);
    if (stat?.isDirectory()) await visit(source);
    const merged = [...retained, ...documents.filter(Boolean)];
    await this.writeDocumentIndex(projectRoot, merged);
    return {imported: documents.length, total: merged.length};
  }

  async importDocumentEntries(projectRoot, entries, sourceLabel = "explicit-import") {
    await this.connect(projectRoot);
    const existing = await this.readDocumentIndex(projectRoot);
    const retained = (existing.documents || []).filter(item => item.source !== sourceLabel);
    const previousByBinding = new Map((existing.documents || []).filter(item => item.source === sourceLabel).map(item => [String(item.bindingKey || item.logicalPath || ""), item]));
    const documents = [];
    let copied = 0;
    let unchanged = 0;
    let missing = 0;
    for (const entry of entries || []) {
      const key = String(entry?.bindingKey || entry?.relativePath || entry?.sourcePath || "");
      const previous = previousByBinding.get(key) || null;
      try {
        const document = await this.documentFromFile(projectRoot, entry.sourcePath, entry, {copyToBlob: true, sourceLabel, previous});
        if (document) {
          documents.push(document);
          if (previous?.sha256 === document.sha256) unchanged += 1;
          else copied += 1;
        } else if (previous?.blob) {
          documents.push({...previous, available: true, updatedAt: now()});
          unchanged += 1;
        } else missing += 1;
      } catch (_) {
        if (previous?.blob) {
          documents.push({...previous, available: true, updatedAt: now()});
          unchanged += 1;
        } else missing += 1;
      }
    }
    const merged = [...retained, ...documents];
    await this.writeDocumentIndex(projectRoot, merged);
    return {copied, unchanged, missing, total: merged.length};
  }
}

module.exports = {
  StandaloneStorageService,
  HARD_PATH_LIMIT,
  PROJECT_DIRECTORIES,
  canonicalPath,
  pathFingerprint,
  projectIdForFingerprint,
  projectSlug,
  emptyCanvas,
  readJson,
  writeJsonAtomic
};
