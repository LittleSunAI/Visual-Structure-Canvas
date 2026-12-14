"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const mammoth = require("mammoth");
const pdf = require("pdf-parse");
const {IdeaArchitectPaths, inside, normalizeRelative, safeId} = require("./paths");
const {readJson, readText, writeAtomic, writeJsonAtomic, sha256, now, withLock} = require("./atomic-store");
const {
  IDEA_STAGE, AUTONOMY_MODE, ACCESS_MODE, SUBJECT_TYPE,
  DISPLAY_STAGE_ORDER, READINESS_OUTCOMES
} = require("./constants");
const {definition, stageAllows, documentChangeKind, stageScope, stagePrimary} = require("./stage-policy");
const {ArchiveMaterialService} = require("./archive-material-service");
const {migrateWorkspaceV2ToV3} = require("./migrations/v2-to-v3");
const {AtomicJsonStore} = require('../multi-project/atomic-json-store');
const planReader=require("./plan-reader");
const {REPAIR_VERSION, stalePlan, inspectPlanSource, acceptedPlanIntact} = require("./lifecycle-dependencies");
const {DELIVERY_POLICY, readDeliveryDocuments, reviewedDocuments, assertReviewedDocuments} = require("./technical-delivery-policy");

const SCHEMA_VERSION = 1;
const WORKSPACE_SCHEMA_VERSION = 3;
const FOUNDATION_SCHEMA_VERSION = 1;
const PROMPT_SET_VERSION = "2026-09-05.independent-active-technical.1";
const IMPLEMENTATION_PACKAGE_POLICY_VERSION = "technical-delivery-v1";
const IDEA_IMPLEMENTATION_PACKAGE_POLICY_VERSION = "authoritative-documents-v2";
const LEGACY_TECHNICAL_STAGES = new Set(["SUMMARY_2_2", "TECHNICAL_FINALIZATION"]);
const ACTIVE_OPERATION_STATUSES = new Set(["PREPARING", "RUNNING", "PAUSED", "COMMITTING"]);

function id(prefix) { return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`; }
function emptyStorageLayout() { return {schema_version:2,next_workspace_key:1,workspaces:{}}; }
function compactKey(prefix, value) { return `${prefix}${Math.max(1, Number(value) || 1).toString(36)}`; }
function enumValue(value, allowed, fallback) { return Object.values(allowed).includes(value) ? value : fallback; }
function autonomyValue(value) {
  const legacy = {DIALOG: AUTONOMY_MODE.USER_LEADS, GUIDED: AUTONOMY_MODE.COLLABORATIVE};
  return enumValue(legacy[value] || value, AUTONOMY_MODE, AUTONOMY_MODE.COLLABORATIVE);
}
function accessValue(value) {
  if (value === "readOnly") return ACCESS_MODE.PARTIAL;
  return enumValue(value, ACCESS_MODE, ACCESS_MODE.PARTIAL);
}
function title(value, fallback) { return String(value || fallback).replace(/\s+/g, " ").trim().slice(0, 180) || fallback; }

function emptyIndex() { return {schema_version: SCHEMA_VERSION, updated_at: now(), last_opened_workspace_id: null, last_opened_at: null, workspaces: []}; }
function emptyMaterialsManifest() { return {schema_version: SCHEMA_VERSION, updated_at: now(), materials: []}; }

function foundationHistoryEvent(value, operationId, workspaceId, projectId) {
  if(!/^foundation-event-[a-f0-9-]{36}$/u.test(operationId)||value?.operation_id!==operationId||value.kind!=='FOUNDATION_LAUNCH'||value.operation_kind!==undefined||value.idea_workspace_id!==workspaceId||value.project_id!==projectId||value.schema_version!==1||!['RUNNING','COMMITTING','COMMITTED','CANCELLED','FAILED'].includes(value.status))return false;
  if(Object.keys(value).some(key=>!['operation_id','kind','request_id','status','launch_id','implementation_mode','material_counts','cleanup_status','error_code','schema_version','idea_workspace_id','project_id','created_at','updated_at'].includes(key)))return false;
  try{safeId(value.request_id);if(value.launch_id!==null)safeId(value.launch_id);}catch{return false;}
  if(!['created_at','updated_at'].every(key=>typeof value[key]==='string'&&Number.isFinite(Date.parse(value[key]))))return false;
  if(value.material_counts!==null&&(!value.material_counts||Object.keys(value.material_counts).some(key=>!['total','copied','unreadable'].includes(key))||!['total','copied','unreadable'].every(key=>Number.isSafeInteger(value.material_counts[key])&&value.material_counts[key]>=0)))return false;
  return ['implementation_mode','cleanup_status','error_code'].every(key=>value[key]===null||typeof value[key]==='string'&&value[key].length<=256);
}

function defaultFoundation(createdAt = now()) {
  return {
    schema_version: FOUNDATION_SCHEMA_VERSION,
    status: "EDITABLE",
    revision: 1,
    intent_text: "",
    include_implementation: false,
    material_ids: [],
    active_launch_id: null,
    completed_launch_id: null,
    created_at: createdAt,
    updated_at: createdAt,
    completed_at: null
  };
}

function normalizeIntentText(value) {
  const text = String(value ?? "").replace(/\r\n?/g, "\n");
  if (Buffer.byteLength(text, "utf8") > 32 * 1024) throw new Error("Текст основания идеи превышает 32 КиБ UTF-8.");
  return text;
}

function ideaNotebookTemplate(instructionSet = null) {
  return require("./document-template-renderer").notebook(instructionSet);
}

function defaultIdeaDocuments(subjectTitle, instructionSet = null) {
  return require("./document-template-renderer").idea(subjectTitle, instructionSet);
}

function defaultTechnicalDocuments(subjectTitle, sourceIdea, instructionSet = null) {
  return require("./document-template-renderer").technical(subjectTitle, sourceIdea, instructionSet);
}

function normalizeLegacyTechnicalMetadata(value) {
  let technical = {...value};
  let changed = false;
  if (LEGACY_TECHNICAL_STAGES.has(technical.current_stage)) {
    technical.current_stage = IDEA_STAGE.TECHNICAL;
    changed = true;
  }
  if (!technical.latest_successful_technical_result && technical.latest_successful_technical_finalization) {
    const legacy = technical.latest_successful_technical_finalization;
    technical.latest_successful_technical_result = {
      check_id: legacy.finalization_id || null,
      workspace_revision: legacy.workspace_revision,
      artifact_path: legacy.artifact_path || "final/TECHNICAL_DESIGN.md",
      artifact_hash: legacy.artifact_hash,
      completed_at: legacy.completed_at,
      migrated_from: "TECHNICAL_FINALIZATION"
    };
    technical.legacy_latest_successful_technical_finalization = legacy;
    technical.latest_successful_technical_finalization = null;
    technical.readiness = "TECHNICAL_READY";
    changed = true;
  } else if (technical.readiness === "SUMMARY_READY") {
    technical.readiness = "TECHNICAL_IN_PROGRESS";
    changed = true;
  } else if (technical.readiness === "TECHNICALLY_FINALIZED") {
    technical.readiness = technical.latest_successful_technical_result ? "TECHNICAL_READY" : "TECHNICAL_IN_PROGRESS";
    changed = true;
  }
  if (!Number.isInteger(Number(technical.generation)) || Number(technical.generation) < 0) {
    technical.generation = Number(technical.source_idea?.generation || (technical.source_idea?.finalization_id ? 1 : 0));
    changed = true;
  }
  if (Object.prototype.hasOwnProperty.call(technical, "depth_mode")) { delete technical.depth_mode; changed = true; }
  if (Object.prototype.hasOwnProperty.call(technical, "code_state")) { delete technical.code_state; changed = true; }
  if (technical.latest_successful_technical_result && Object.prototype.hasOwnProperty.call(technical.latest_successful_technical_result, "depth_mode")) {
    technical.latest_successful_technical_result = {...technical.latest_successful_technical_result};
    delete technical.latest_successful_technical_result.depth_mode;
    changed = true;
  }
  return {technical, changed};
}

function generationNumber(value) {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 ? number : 0;
}

function substantiveDocument(content) {
  const text = String(content || "").trim();
  if (!text) return false;
  const body = text.replace(/^#.+$/m, "").trim();
  return body.length >= 40 && !/^(?:пока не заполнено|not analyzed yet)\.?$/iu.test(body);
}

function implementationDocumentPurpose(relativePath, stage = IDEA_STAGE.TECHNICAL) {
  if (stage === IDEA_STAGE.IDEA) {
    const purposes = {
      "IDEA.md":"Главный проверенный продуктовый контракт идеи.",
      "DECISIONS.md":"Материальные решения идеи, их статус и причины."
    };
    return purposes[relativePath] || "Материал проверенной проработки идеи.";
  }
  const purposes = {
    "final/TECHNICAL_DESIGN.md": "Главный проверенный технический контракт реализации.",
    "TECH_CONTEXT.md": "Устройство существующего проекта и связи с кодом.",
    "DECISIONS.md": "Принятые технические решения и причины.",
    "RISKS_AND_GAPS.md": "Риски, опасные места и ещё не закрытые ограничения.",
    "VERIFICATION.md": "Обязательные проверки результата."
  };
  if (purposes[relativePath]) return purposes[relativePath];
  if (relativePath.startsWith("components/")) return "Подробный контракт отдельного компонента или технической области.";
  if (relativePath.startsWith("deep_analysis/")) return "Углублённый анализ сложного или опасного участка.";
  return "Вспомогательный документ проверенной технической проработки.";
}

async function ideaSourceSnapshot(root) {
  return readText(path.join(root, "IDEA.md"), "");
}

async function writeMissing(file, content) {
  try { await fs.access(file); return false; }
  catch (error) { if (error?.code !== "ENOENT") throw error; await writeAtomic(file, content); return true; }
}

function auxiliaryRevisionKey(relativePath) { return normalizeRelative(relativePath); }
function auxiliaryArchiveBase(workspacePaths, relativePath) {
  const relative = auxiliaryRevisionKey(relativePath);
  const name = path.basename(relative, path.extname(relative)).replace(/[^a-z0-9._-]+/gi, "-").toLowerCase() || "document";
  return path.join(workspacePaths.revisions, "auxiliary", `${name}-${sha256(relative).slice(0, 12)}`);
}
function auxiliaryArchiveRoot(workspacePaths, relativePath, revision) {
  return path.join(auxiliaryArchiveBase(workspacePaths, relativePath), String(revision).padStart(5, "0"));
}

async function walkFiles(root) {
  const result = [];
  async function visit(directory) {
    let entries = [];
    try { entries = await fs.readdir(directory, {withFileTypes: true}); }
    catch (error) { if (error?.code === "ENOENT") return; throw error; }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) throw new Error(`Symbolic links are not allowed in Idea Architect transactions: ${entry.name}`);
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(absolute);
      else if (entry.isFile()) result.push(absolute);
    }
  }
  await visit(root);
  return result;
}

function isTransientCleanupError(error) {
  return process.platform === "win32" && ["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(error?.code);
}

function removeEventually(root, attempts = 10) {
  const retry = async attempt => {
    try { await fs.rm(root, {recursive: true, force: true}); }
    catch (error) {
      const transient = isTransientCleanupError(error);
      if (!transient || attempt >= attempts) return;
      const timer = setTimeout(() => retry(attempt + 1), Math.min(4000, 100 * (2 ** attempt)));
      timer.unref?.();
    }
  };
  retry(0).catch(() => {});
}

async function removeTransactionRoot(root) {
  try {
    await fs.rm(root, {recursive: true, force: true});
    return true;
  } catch (error) {
    if (!isTransientCleanupError(error)) throw error;
    // App Server may briefly keep the transaction worktree as its cwd on Windows.
    // The transaction is already invalid; retry cleanup in the background without
    // replacing the actual model/transaction error with an EBUSY rmdir failure.
    removeEventually(root);
    return false;
  }
}

function assertSettingsRevision(current,expected){if(expected!==undefined&&(!Number.isSafeInteger(expected)||expected<0))throw Object.assign(Error('Версия параметров идеи некорректна.'),{code:'IDEA_SETTINGS_REVISION_INVALID'});const revision=current.settings_revision??0;if(!Number.isSafeInteger(revision)||revision<0)throw Object.assign(Error('Сохранённая версия параметров идеи повреждена.'),{code:'IDEA_SETTINGS_REVISION_INVALID'});if(expected!==undefined&&expected!==revision)throw Object.assign(Error('Параметры идеи уже изменились. Ваш выбор сохранён в форме; откройте рабочую область заново.'),{code:'IDEA_SETTINGS_REVISION_MISMATCH'});return revision;}
class IdeaArchitectStore {
  constructor({projectStore, projectId = null, deferLayoutRead = false}) {
    this.paths = new IdeaArchitectPaths(projectStore, {deferLayoutRead});
    this.projectId = projectId || `project-${sha256(path.resolve(projectStore)).slice(0, 20)}`;
    this.recoveryComplete = false;
    this.archiveMaterialService = new ArchiveMaterialService();
  }

  async ensureStorageLayout({assertCurrent} = {}) {
    assertCurrent?.();
    if (this.paths.compact) {
      const current = await readJson(this.paths.layoutFile, emptyStorageLayout());
      this.paths.setLayout(current);
      return current;
    }
    if (path.basename(this.paths.root).toLowerCase() === "idea-architect") return null;
    const layout = await withLock(`${this.paths.layoutFile}.mutation`, async () => {
      const current = await readJson(this.paths.layoutFile, null) || emptyStorageLayout();
      await writeJsonAtomic(this.paths.layoutFile, current, {assertCurrent});
      return current;
    });
    this.paths.setLayout(layout);
    return layout;
  }

  async mutateStorageLayout(mutator, {assertCurrent} = {}) {
    const next = await withLock(`${this.paths.layoutFile}.mutation`, async () => {
      const current = await readJson(this.paths.layoutFile, null) || emptyStorageLayout();
      const value = await mutator(JSON.parse(JSON.stringify(current))) || current;
      value.schema_version = 2;
      await writeJsonAtomic(this.paths.layoutFile, value, {assertCurrent});
      return value;
    });
    this.paths.setLayout(next);
    return next;
  }

  async registerWorkspaceStorage(workspaceId, options = {}) {
    if (!this.paths.compact) return workspaceId;
    let storageKey = null;
    await this.mutateStorageLayout(layout => {
      const existing = layout.workspaces?.[workspaceId];
      if (existing?.storage_key) { storageKey = existing.storage_key; return layout; }
      const next = Number(layout.next_workspace_key || 1);
      storageKey = compactKey("w", next);
      layout.next_workspace_key = next + 1;
      layout.workspaces = {...(layout.workspaces || {}), [workspaceId]:{storage_key:storageKey,next_technical_key:1,technical:{},next_plan_key:1,plans:{}}};
      return layout;
    }, options);
    return storageKey;
  }

  async registerTechnicalStorage(workspaceId, technicalWorkspaceId, options = {}) {
    if (!this.paths.compact) return technicalWorkspaceId;
    let storageKey = null;
    await this.mutateStorageLayout(layout => {
      const workspace = layout.workspaces?.[workspaceId];
      if (!workspace) throw new Error("Idea Architect compact workspace mapping is missing.");
      const existing = workspace.technical?.[technicalWorkspaceId];
      if (existing?.storage_key) { storageKey = existing.storage_key; return layout; }
      const next = Number(workspace.next_technical_key || 1);
      storageKey = compactKey("t", next);
      workspace.next_technical_key = next + 1;
      workspace.technical = {...(workspace.technical || {}), [technicalWorkspaceId]:{storage_key:storageKey,next_package_key:1,packages:{}}};
      return layout;
    }, options);
    return storageKey;
  }

  async registerPlanStorage(workspaceId, planWorkspaceId, options = {}) {
    if (!this.paths.compact) return planWorkspaceId;
    let storageKey = null;
    await this.mutateStorageLayout(layout => {
      const workspace = layout.workspaces?.[workspaceId];
      if (!workspace) throw new Error("Idea Architect compact workspace mapping is missing.");
      workspace.plans = workspace.plans || {};
      const existing = workspace.plans[planWorkspaceId];
      if (existing?.storage_key) { storageKey = existing.storage_key; return layout; }
      const next = Number(workspace.next_plan_key || 1);
      storageKey = compactKey("p", next);
      workspace.next_plan_key = next + 1;
      workspace.plans[planWorkspaceId] = {storage_key:storageKey};
      return layout;
    }, options);
    return storageKey;
  }

  async registerPackageStorage(workspaceId, technicalWorkspaceId, packageId) {
    if (!this.paths.compact) return packageId;
    let storageKey = null;
    await this.mutateStorageLayout(layout => {
      const technical = layout.workspaces?.[workspaceId]?.technical?.[technicalWorkspaceId];
      if (!technical) throw new Error("Idea Architect compact technical mapping is missing.");
      const existing = technical.packages?.[packageId];
      if (existing?.storage_key) { storageKey = existing.storage_key; return layout; }
      const next = Number(technical.next_package_key || 1);
      storageKey = compactKey("p", next);
      technical.next_package_key = next + 1;
      technical.packages = {...(technical.packages || {}), [packageId]:{storage_key:storageKey}};
      return layout;
    });
    return storageKey;
  }

  async ensure() {
    await this.ensureStorageLayout();
    await fs.mkdir(this.paths.workspaces, {recursive: true});
    if (!await readJson(this.paths.index, null)) await writeJsonAtomic(this.paths.index, await this.rebuildIndex());
    if (!this.recoveryComplete) { this.recoveryComplete = true; await this.recoverTransactions(); }
    return this;
  }

  async recoverTransactions() {
    let workspaces = [];
    try { workspaces = await fs.readdir(this.paths.workspaces, {withFileTypes: true}); }
    catch (error) { if (error?.code === "ENOENT") return; throw error; }
    for (const workspaceEntry of workspaces) {
      if (!workspaceEntry.isDirectory() || workspaceEntry.isSymbolicLink()) continue;
      if(await require("./deletion-fence").hasMarker(path.join(this.paths.workspaces,workspaceEntry.name))){await require("./workspace-deletion").finalizeDeleted(this,path.join(this.paths.workspaces,workspaceEntry.name));continue;}if(await require("./deletion-fence").hasMarker(path.join(this.paths.workspaces,workspaceEntry.name),"intent"))continue;
      const storedMetadata = await readJson(path.join(this.paths.workspaces, workspaceEntry.name, "IDEA_WORKSPACE.json"), null);
      const workspaceId = storedMetadata?.workspace_id || storedMetadata?.idea_workspace_id || workspaceEntry.name;
      const workspacePaths = this.paths.workspace(workspaceId);
      const operationRows=await this.listOperations(workspaceId);
      let uncertainOwnership=operationRows.some(operation=>operation.status==="DAMAGED");
      const activeOperations = operationRows.filter(operation => ACTIVE_OPERATION_STATUSES.has(operation.status));
      const protectedTransactions = new Map(activeOperations.filter(operation => operation.transaction_id).map(operation => [operation.transaction_id, operation]));
      const seenTransactions = new Set();
      const committedTransactions = new Map();
      for (const journalFile of await walkFiles(workspacePaths.journal)) {
        let journal;
        try{journal=await readJson(journalFile,null);}catch(error){if(!(error instanceof SyntaxError))throw error;uncertainOwnership=true;continue;}
        if (journal?.transaction_id && journal?.committed_at && Number.isFinite(Number(journal?.revision))) committedTransactions.set(journal.transaction_id,journal);
      }
      let transactions = [];
      try { transactions = await fs.readdir(workspacePaths.transactions, {withFileTypes: true}); }
      catch (error) { if (error?.code === "ENOENT") continue; throw error; }
      for (const transactionEntry of transactions) {
        if (!transactionEntry.isDirectory() || transactionEntry.isSymbolicLink()) continue;
        seenTransactions.add(transactionEntry.name);
        const transactionRoot = path.join(workspacePaths.transactions, transactionEntry.name);
        let marker;
        try{marker=await readJson(path.join(transactionRoot,"COMMITTING.json"),null);}catch(error){if(!(error instanceof SyntaxError))throw error;uncertainOwnership=true;continue;}
        const protectedOperation = protectedTransactions.get(transactionEntry.name) || null;
        if (marker && !committedTransactions.has(marker.transaction_id)) {
          for (const change of marker.changes || []) {
            const target = path.resolve(marker.source_root, ...normalizeRelative(change.relative_path).split("/"));
            if (!inside(workspacePaths.root, target)) continue;
            if (change.existed) {
              const archived = change.archive_file && inside(workspacePaths.revisions, change.archive_file)
                ? path.resolve(change.archive_file)
                : path.resolve(marker.archive_root, ...normalizeRelative(change.relative_path).split("/"));
              const previous = await readText(archived, null);
              if (previous !== null) await writeAtomic(target, previous);
            } else await fs.rm(target, {force: true}).catch(() => {});
          }
          if (marker.metadata_file && marker.metadata_before && inside(workspacePaths.root, marker.metadata_file)) await writeJsonAtomic(marker.metadata_file, marker.metadata_before);
          await fs.rm(path.join(transactionRoot, "COMMITTING.json"), {force:true}).catch(() => {});
          if (protectedOperation) await this.recordOperation(workspaceId, {...protectedOperation,status:"PAUSED",current_step:"PUBLISH",last_error:{code:"COMMIT_INTERRUPTED",message:"Публикация перехода была безопасно откачена и готова к продолжению."}});
        }
        if (protectedOperation && !committedTransactions.has(transactionEntry.name)) {
          if (["PREPARING","RUNNING","COMMITTING"].includes(protectedOperation.status)) await this.recordOperation(workspaceId, {...protectedOperation,status:"PAUSED",last_error:protectedOperation.last_error || {code:"APP_RESTARTED",message:"Операция приостановлена после перезапуска приложения."}});
          continue;
        }
        if(uncertainOwnership&&!committedTransactions.has(transactionEntry.name))continue;
        if(protectedOperation&&committedTransactions.has(transactionEntry.name))await this.recordOperation(workspaceId,{...protectedOperation,status:"COMMITTED",completed_at:protectedOperation.completed_at||committedTransactions.get(transactionEntry.name).committed_at||now(),committed_revision:protectedOperation.committed_revision||committedTransactions.get(transactionEntry.name).revision,last_error:null});
        await fs.rm(transactionRoot, {recursive: true, force: true}).catch(() => {});
      }
      for (const operation of activeOperations) {
        if (!operation.transaction_id || seenTransactions.has(operation.transaction_id)) continue;
        const committed=committedTransactions.get(operation.transaction_id);
        if(committed){await this.recordOperation(workspaceId,{...operation,status:"COMMITTED",completed_at:operation.completed_at||committed.committed_at||now(),committed_revision:operation.committed_revision||committed.revision,last_error:null});continue;}
        await this.recordOperation(workspaceId, {
          ...operation,
          status:"FAILED",
          current_step:null,
          last_error:{code:"TRANSACTION_MISSING",message:"Рабочая транзакция операции не найдена; операцию нужно начать заново."}
        });
        if (operation.operation_kind === "TRANSITION_TECHNICAL" && operation.technical_workspace_id) {
          await this.discardInitializingTechnicalWorkspace(workspaceId, operation.technical_workspace_id).catch(() => {});
        }
      }
    }
  }

  async rebuildIndex() {
    const index = emptyIndex();
    let entries = [];
    try { entries = await fs.readdir(this.paths.workspaces, {withFileTypes: true}); }
    catch (error) { if (error?.code !== "ENOENT") throw error; }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
      if(await require("./deletion-fence").hasMarker(path.join(this.paths.workspaces,entry.name))||await require("./deletion-fence").hasMarker(path.join(this.paths.workspaces,entry.name),"intent"))continue;
      const metadata = await readJson(path.join(this.paths.workspaces, entry.name, "IDEA_WORKSPACE.json"), null);
      if (!metadata || ![SCHEMA_VERSION, WORKSPACE_SCHEMA_VERSION].includes(metadata.schema_version)) continue;
      index.workspaces.push({idea_workspace_id: metadata.workspace_id || metadata.idea_workspace_id, storage_key:metadata.storage_key || entry.name, title: metadata.title, subject: metadata.subject, based_on: metadata.based_on || null, current_stage: metadata.current_stage, idea_readiness: metadata.idea_readiness, status: metadata.status || (metadata.archived_at ? "ARCHIVED" : "ACTIVE"), milestones: metadata.milestones || {}, updated_at: metadata.updated_at});
    }
    index.workspaces.sort((left, right) => String(right.updated_at || "").localeCompare(String(left.updated_at || "")));
    return index;
  }

  async readIndex() { await this.ensure();const index=await readJson(this.paths.index,emptyIndex()),rows=[];for(const row of index.workspaces||[]){const root=this.paths.workspace(row.idea_workspace_id).root;if(await require('./deletion-fence').hasMarker(root))continue;rows.push(await require('./deletion-fence').hasMarker(root,'intent')?{...row,status:'DELETING'}:row);}return {...index,workspaces:rows}; }

  async readScreenIndex() {
    const index=await this.#readonlyJson(this.paths.index);
    if(index===null)return emptyIndex();
    if(!Array.isArray(index.workspaces))throw new Error('Idea workspace index is damaged.');
    return index;
  }

  async #readonlyJson(file, {maxBytes = 4 * 1024 * 1024, signal,withSource=false} = {}) {
    const root = this.paths.root, target = path.resolve(file);
    if (target === root || !inside(root,target)) throw new Error('Readonly idea source escaped its native store.');
    const check = async () => {
      let current = root;
      for (const part of ['',...path.relative(root,target).split(path.sep)]) {
        if (part) current = path.join(current,part);
        try {if ((await fs.lstat(current)).isSymbolicLink()) throw new Error('Linked idea source is unavailable.');}
        catch (error) {if(error.code !== 'ENOENT')throw error;}
      }
    };
    await check();const value = await new AtomicJsonStore({filePath:target}).readBounded(null,{maxBytes,signal,withSource});await check();return value;
  }

  async listWorkspacesReadonly({afterId = null, limit = 30, includeArchived = true, signal} = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new TypeError('Invalid idea workspace page limit.');
    if (afterId !== null) safeId(afterId);
    const index = await this.#readonlyJson(this.paths.index,{signal});
    if (index === null) return {records:[],nextCursor:null,coverage:{complete:true,storeAbsent:true}};
    if (index.schema_version !== SCHEMA_VERSION || !Array.isArray(index.workspaces)) throw new Error('Idea workspace index is damaged.');
    const issues=[],seen=new Set(),records=[];
    for (const entry of index.workspaces) {
      try {
        const id=safeId(entry.idea_workspace_id);if(id!==entry.idea_workspace_id||seen.has(id))throw new Error('Invalid or duplicate workspace identity.');seen.add(id);
        if(!await require('./deletion-fence').hasMarker(this.paths.workspace(id).root)&&(includeArchived || entry.status !== 'ARCHIVED') && (afterId === null || id > afterId)) records.push(entry);
      } catch {issues.push({code:'IDEA_INDEX_ENTRY_INVALID'});}
    }
    records.sort((a,b)=>a.idea_workspace_id<b.idea_workspace_id?-1:a.idea_workspace_id>b.idea_workspace_id?1:0);
    return {records:records.slice(0,limit),nextCursor:records.length>limit?records[limit-1].idea_workspace_id:null,coverage:{complete:!issues.length,issues}};
  }

  async readWorkspaceMetadataReadonly(workspaceId, {signal,maxBytes} = {}) {
    const id=safeId(workspaceId),layout=await this.#readonlyJson(this.paths.layoutFile,{signal});
    // A local path snapshot must not replace an execution store's cached layout.
    const paths=Object.assign(Object.create(Object.getPrototypeOf(this.paths)),this.paths);paths.setLayout(layout);
    if (layout !== null && Number(layout.schema_version) >= 2 && !layout.workspaces?.[id]?.storage_key) throw new Error('Idea compact owner binding is missing.');
    await require("./deletion-fence").assertNotDeleted(paths.workspace(id).root);
    const metadata=await this.#readonlyJson(paths.workspace(id).metadata,{signal,maxBytes});
    if(JSON.stringify(layout)!==JSON.stringify(await this.#readonlyJson(this.paths.layoutFile,{signal})))throw Object.assign(new Error('Idea workspace mapping changed during passive read.'),{code:'READ_SOURCE_CHANGED'});
    if (!metadata) return null;
    if ((metadata.workspace_id || metadata.idea_workspace_id) !== id || metadata.workspace_id && metadata.workspace_id !== id || metadata.idea_workspace_id && metadata.idea_workspace_id !== id || metadata.project_id && metadata.project_id !== this.projectId || ![1,2,3].includes(metadata.schema_version)) throw new Error('Idea workspace identity or saved schema is invalid.');
    return {metadata,documentRoot:paths.workspace(id).root,coverage:{legacy:metadata.schema_version !== WORKSPACE_SCHEMA_VERSION,projectBindingFromStore:!metadata.project_id}};
  }

  async readFoundationReadonly(workspaceId,{signal}={}){
    const before=await this.readWorkspaceMetadataReadonly(workspaceId,{signal});if(!before||Number(before.metadata.flow_version)!==2)return null;
    const file=path.join(before.documentRoot,'FOUNDATION.json'),value=await this.#readonlyJson(file,{signal,maxBytes:128*1024}),invalid=()=>{throw Object.assign(Error('Native Idea foundation schema is invalid.'),{code:'CENTER_PROVIDER_INVALID'});};
    if(!value)throw Object.assign(Error('Native Idea foundation is unavailable.'),{code:'CENTER_DETAIL_UNAVAILABLE'});
    if(value.schema_version!==FOUNDATION_SCHEMA_VERSION||!['EDITABLE','STARTING','COMPLETED'].includes(value.status)||!Number.isSafeInteger(value.revision)||value.revision<1||typeof value.intent_text!=='string'||Buffer.byteLength(value.intent_text,'utf8')>32*1024||typeof value.include_implementation!=='boolean'||!Array.isArray(value.material_ids)||value.material_ids.some(id=>typeof id!=='string'||!/^[a-z0-9][a-z0-9._-]{0,95}$/iu.test(id))||new Set(value.material_ids).size!==value.material_ids.length)invalid();
    if(JSON.stringify(before)!==JSON.stringify(await this.readWorkspaceMetadataReadonly(workspaceId,{signal}))||JSON.stringify(value)!==JSON.stringify(await this.#readonlyJson(file,{signal,maxBytes:128*1024})))throw Object.assign(Error('Native Idea foundation owner changed during read.'),{code:'CENTER_READ_CHANGED'});return value;
  }

  async readFrozenFoundationReadonly(workspaceId,{signal,materialId=null,maxBytes=1024*1024}={}){
    const before=await this.readWorkspaceMetadataReadonly(workspaceId,{signal}),foundation=await this.readFoundationReadonly(workspaceId,{signal}),invalid=(message,code='TARGET_MISMATCH')=>{throw Object.assign(Error(message),{code});};
    if(!before||foundation?.status!=='COMPLETED'||foundation.active_launch_id||!foundation.completed_launch_id)invalid('Native Foundation has no committed frozen input.','CENTER_DETAIL_UNAVAILABLE');
    const launchId=safeId(foundation.completed_launch_id),root=path.join(before.documentRoot,'source','foundation',launchId),snapshotFile=path.join(root,'FOUNDATION_SNAPSHOT.json'),source=await this.#readonlyJson(snapshotFile,{signal,maxBytes:2*1024*1024,withSource:true}),snapshot=source?.value;
    if(!snapshot)invalid('Native frozen Foundation snapshot is missing.','CENTER_DETAIL_UNAVAILABLE');
    if(snapshot.schema_version!==1||snapshot.launch_id!==launchId||snapshot.subject?.id!==before.metadata.subject?.id||(snapshot.subject?.type||snapshot.subject?.kind)!==(before.metadata.subject?.type||before.metadata.subject?.kind)||typeof snapshot.intent_text!=='string'||Buffer.byteLength(snapshot.intent_text)>32*1024||!['ON','OFF','UNAVAILABLE'].includes(snapshot.implementation_mode)||!Array.isArray(snapshot.materials)||snapshot.materials.length>1000)invalid('Native Foundation snapshot belongs to another launch or subject.');
    const ids=new Set();for(const row of snapshot.materials){if(!row||typeof row.id!=='string'||!/^[a-z0-9][a-z0-9._-]{0,95}$/iu.test(row.id)||ids.has(row.id)||!foundation.material_ids.includes(row.id)||typeof row.name!=='string'||row.name.length>1000)invalid('Native frozen material binding is invalid.');ids.add(row.id);if(row.status==='COPIED'&&(typeof row.path!=='string'||path.basename(row.path)!==row.path||/[\\/\0:]/u.test(row.path)||row.path==='.'||row.path==='..'||!/^sha256:[a-f0-9]{64}$/u.test(row.hash||'')||!Number.isSafeInteger(row.size)||row.size<0))invalid('Native copied material path/hash is invalid.');}
    if(ids.size!==foundation.material_ids.length)invalid('Native frozen Foundation material set changed.');
    const stable=async()=>{if(JSON.stringify(before)!==JSON.stringify(await this.readWorkspaceMetadataReadonly(workspaceId,{signal}))||JSON.stringify(foundation)!==JSON.stringify(await this.readFoundationReadonly(workspaceId,{signal}))||source.sha256!==(await this.#readonlyJson(snapshotFile,{signal,maxBytes:2*1024*1024,withSource:true}))?.sha256)invalid('Native frozen Foundation owner changed during read.','CENTER_READ_CHANGED');};
    const result={launchId,sha256:source.sha256,bytes:source.bytes,snapshot,currentSourceVerified:false};if(materialId===null){await stable();return result;}
    if(typeof materialId!=='string'||!/^[a-z0-9][a-z0-9._-]{0,95}$/iu.test(materialId))invalid('Exact native frozen material identity is required.');const material=snapshot.materials.find(row=>row.id===materialId);if(!material)invalid('Native frozen material is not assigned to this launch.');if(material.status!=='COPIED')invalid('Native frozen material was not copied.','CENTER_DETAIL_UNAVAILABLE');
    const file=path.join(root,material.path),base=await fs.realpath(this.paths.root),key=v=>process.platform==='win32'?v.toLowerCase():v,check=async()=>{let current=this.paths.root;for(const part of ['',...path.relative(this.paths.root,file).split(path.sep)]){if(part)current=path.join(current,part);if((await fs.lstat(current)).isSymbolicLink()||key(await fs.realpath(current))!==key(path.resolve(base,path.relative(this.paths.root,current))))invalid('Linked frozen material is unavailable.');}};await check();signal?.throwIfAborted();const handle=await fs.open(file,'r');try{const initial=await handle.stat();if(!initial.isFile())invalid('Frozen material is not a file.');const bytes=await require('../multi-project/bounded-file-read').readBoundedBuffer(handle,{signal,maxBytes}),after=await handle.stat();await check();const named=await fs.stat(file);if(['dev','ino','size','mtimeMs','ctimeMs'].some(k=>initial[k]!==after[k]||initial[k]!==named[k])||bytes.length!==material.size||'sha256:'+sha256(bytes)!==material.hash)invalid('Native copied Foundation material changed.','CENTER_READ_CHANGED');await stable();let text=null;if(material.kind==='text')try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{invalid('Frozen text material has invalid UTF-8.','IDEA_DOCUMENT_INVALID');}return {...result,material:{...material,text,sha256:material.hash,hashVerified:true,currentSourceVerified:false,bytes:bytes.length,preview:text===null?'saved-binary-metadata':'literal-text'}};}finally{await handle.close();}
  }

  async readStageSessionsReadonly(workspaceId,{signal}={}){
    const before=await this.readWorkspaceMetadataReadonly(workspaceId,{signal});if(!before)return null;
    const value=await this.#readonlyJson(path.join(before.documentRoot,'STAGE_SESSIONS.json'),{signal});
    if(value&&(![1,2,3].includes(value.schema_version)||!value.stages||typeof value.stages!=='object'||Array.isArray(value.stages)))throw Object.assign(Error('Native Idea stage session schema is invalid.'),{code:'CENTER_PROVIDER_INVALID'});
    if(JSON.stringify(before)!==JSON.stringify(await this.readWorkspaceMetadataReadonly(workspaceId,{signal})))throw Object.assign(Error('Native Idea stage session owner changed.'),{code:'CENTER_READ_CHANGED'});return value;
  }

  async readSourceSnapshotReadonly(workspaceId,{signal,maxBytes=512*1024}={}){
    const before=await this.readWorkspaceMetadataReadonly(workspaceId,{signal});if(!before)return null;
    const layout=await this.#readonlyJson(this.paths.layoutFile,{signal}),paths=Object.assign(Object.create(Object.getPrototypeOf(this.paths)),this.paths);paths.setLayout(layout);
    const source=await this.#readonlyJson(paths.workspace(workspaceId).sourceManifest,{signal,maxBytes});if(!source)return null;
    const invalid=message=>{throw Object.assign(Error(message),{code:'IDEA_SOURCE_SNAPSHOT_INVALID'});};
    if(source.schema_version!==1||JSON.stringify(source.subject)!==JSON.stringify(before.metadata.subject))invalid('Saved Idea source belongs to another subject.');
    const snapshotHash='sha256:'+sha256(JSON.stringify(source.snapshot||{}));
    if(source.subject_snapshot_hash!==snapshotHash||before.metadata.subject_snapshot_hash!==snapshotHash)invalid('Saved Idea source hash differs from its native workspace.');
    if(JSON.stringify(before)!==JSON.stringify(await this.readWorkspaceMetadataReadonly(workspaceId,{signal}))||JSON.stringify(layout)!==JSON.stringify(await this.#readonlyJson(this.paths.layoutFile,{signal})))throw Object.assign(Error('Saved Idea source owner changed during read.'),{code:'CENTER_READ_CHANGED'});
    return {subject:source.subject,capturedAt:source.captured_at??null,canvasRevision:source.canvas_revision??null,capsuleIds:source.capsule_ids??null,snapshot:source.snapshot??null,sha256:snapshotHash,hashBasis:'JSON.stringify native subject snapshot',snapshotHashVerified:true,originalMessageConfirmed:false,currentCanvasVerified:false};
  }

  async readCommittedIdeaDocumentReadonly(workspaceId,{transactionId,committedAt,relativePath,expectedHash},{signal,maxBytes=1024*1024}={}){
    const invalid=(message,code='IDEA_COMMITTED_DOCUMENT_UNAVAILABLE')=>{throw Object.assign(Error(message),{code});};
    let safeRelative=false;try{safeRelative=typeof relativePath==='string'&&normalizeRelative(relativePath)===relativePath&&stageAllows(IDEA_STAGE.IDEA,relativePath);}catch{}
    if(typeof transactionId!=='string'||!/^tx-[a-zA-Z0-9_-]{1,120}$/.test(transactionId)||typeof committedAt!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(committedAt)||!Number.isFinite(Date.parse(committedAt))||!safeRelative||typeof expectedHash!=='string'||!/^sha256:[a-f0-9]{64}$/.test(expectedHash))invalid('Exact native IDEA transaction/path/digest is required.','TARGET_MISMATCH');
    const before=await this.readWorkspaceMetadataReadonly(workspaceId,{signal});if(!before)invalid('Native workspace missing.');const layout=await this.#readonlyJson(this.paths.layoutFile,{signal}),paths=Object.assign(Object.create(Object.getPrototypeOf(this.paths)),this.paths);paths.setLayout(layout);const workspace=paths.workspace(workspaceId),journalFile=path.join(workspace.journal,committedAt.replace(/[:.]/g,'-')+'-'+transactionId+'.json'),receipt=await this.#readonlyJson(journalFile,{signal,maxBytes:256*1024});
    if(!receipt||receipt.schema_version!==1||receipt.transaction_id!==transactionId||receipt.committed_at!==committedAt||receipt.stage!==IDEA_STAGE.IDEA||!Number.isSafeInteger(receipt.revision)||receipt.revision<0||!Array.isArray(receipt.changed_documents))invalid('Native commit subject is not retained.');
    const matches=receipt.changed_documents.filter(d=>d.relative_path===relativePath&&'sha256:'+d.sha256===expectedHash);if(matches.length!==1)invalid('Document is not uniquely bound to this commit.','TARGET_MISMATCH');
    const current=await this.readWorkspaceDocumentReadonly(workspaceId,'idea/'+relativePath,{signal,maxBytes});let document;
    if(current?.sha256===expectedHash)document={text:current.text,sha256:current.sha256,bytes:current.bytes,versionBasis:'current-native-document-matches-committed-digest'};
    else{
      const auxiliary=documentChangeKind(IDEA_STAGE.IDEA,relativePath)==='auxiliary',revision=auxiliary?receipt.auxiliary_document_revisions?.[auxiliaryRevisionKey(relativePath)]:receipt.revision;if(!Number.isSafeInteger(revision)||revision<0)invalid('Native archived document revision missing.');
      const archiveRoot=auxiliary?auxiliaryArchiveBase(workspace,relativePath):path.join(workspace.revisions,'idea'),file=path.join(archiveRoot,String(revision).padStart(5,'0'),...relativePath.split('/')),root=paths.root,base=await fs.realpath(root),key=value=>process.platform==='win32'?value.toLowerCase():value;
      if(!inside(root,file))invalid('Native archived document escaped workspace.','TARGET_MISMATCH');
      const check=async()=>{let cursor=root;for(const part of ['',...path.relative(root,file).split(path.sep)]){if(part)cursor=path.join(cursor,part);if((await fs.lstat(cursor)).isSymbolicLink()||key(await fs.realpath(cursor))!==key(path.resolve(base,path.relative(root,cursor))))invalid('Linked native archived document.','IDEA_DOCUMENT_UNSAFE');}};
      let handle;try{await check();handle=await fs.open(file,'r');}catch(error){if(error.code==='ENOENT')invalid('Exact committed bytes no longer retained.');throw error;}
      try{const initial=await handle.stat();if(!initial.isFile())invalid('Archived document is not a file.');const bytes=await require('../multi-project/bounded-file-read').readBoundedBuffer(handle,{signal,maxBytes});await check();const after=await handle.stat(),named=await fs.stat(file),same=value=>['dev','ino','size','mtimeMs','ctimeMs'].every(k=>value[k]===initial[k]);if(!same(after)||!same(named)||bytes.length!==initial.size)invalid('Archived document changed during read.','CENTER_READ_CHANGED');const digest='sha256:'+sha256(bytes);if(digest!==expectedHash)invalid('Native archived bytes differ from commit digest.','CENTER_READ_CHANGED');let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{invalid('Archived document is not UTF-8.','IDEA_DOCUMENT_INVALID');}document={text,sha256:digest,bytes:bytes.length,versionBasis:'native-archived-committed-document'};}finally{await handle.close();}
    }
    if(JSON.stringify(receipt)!==JSON.stringify(await this.#readonlyJson(journalFile,{signal,maxBytes:256*1024}))||JSON.stringify(before)!==JSON.stringify(await this.readWorkspaceMetadataReadonly(workspaceId,{signal}))||JSON.stringify(layout)!==JSON.stringify(await this.#readonlyJson(this.paths.layoutFile,{signal})))invalid('Native commit/workspace/layout changed during read.','CENTER_READ_CHANGED');
    return {...document,relativePath,transactionId,committedAt,revision:receipt.revision,hashVerified:true,currentProjectAccepted:false};
  }

  async readWorkspaceDocumentReadonly(workspaceId,reference,{signal,maxBytes=1024*1024}={}){
    const source=await this.readWorkspaceMetadataReadonly(workspaceId,{signal});if(!source)return null;
    const parts=String(reference).split('/'),scope=parts.shift();let technicalWorkspaceId=null,stageRoot,relative;
    const layout=await this.#readonlyJson(this.paths.layoutFile,{signal}),paths=Object.assign(Object.create(Object.getPrototypeOf(this.paths)),this.paths);paths.setLayout(layout);
    if(scope==='idea'){relative=parts.join('/');if(!stageAllows(IDEA_STAGE.IDEA,relative))throw Object.assign(Error('Not an assigned native IDEA document.'),{code:'IDEA_DOCUMENT_UNSAFE'});stageRoot=paths.workspace(workspaceId).idea;}
    else if(scope==='technical'){technicalWorkspaceId=safeId(parts.shift());relative=parts.join('/');if(!source.metadata.technical_workspace_ids?.includes(technicalWorkspaceId)||!stageAllows(IDEA_STAGE.TECHNICAL,relative))throw Object.assign(Error('Technical document does not belong to this workspace.'),{code:'IDEA_DOCUMENT_UNSAFE'});stageRoot=paths.technical(workspaceId,technicalWorkspaceId).root;}
    else throw Object.assign(Error('Only assigned native IDEA/TECH documents can be opened.'),{code:'IDEA_DOCUMENT_UNSAFE'});
    if(normalizeRelative(relative)!==relative)throw Object.assign(Error('Noncanonical native document reference.'),{code:'IDEA_DOCUMENT_UNSAFE'});
    const root=paths.root,target=path.resolve(stageRoot,...relative.split('/'));if(!inside(stageRoot,target)||!inside(root,target))throw Object.assign(Error('Native document escaped its stage.'),{code:'IDEA_DOCUMENT_UNSAFE'});
    const base=await fs.realpath(root),key=value=>process.platform==='win32'?value.toLowerCase():value,check=async()=>{let current=root;for(const part of ['',...path.relative(root,target).split(path.sep)]){if(part)current=path.join(current,part);try{if((await fs.lstat(current)).isSymbolicLink()||key(await fs.realpath(current))!==key(path.resolve(base,path.relative(root,current))))throw Object.assign(Error('Native document is linked.'),{code:'IDEA_DOCUMENT_UNSAFE'});}catch(error){if(error.code==='ENOENT')break;throw error;}}};
    await check();signal?.throwIfAborted();let handle;try{handle=await fs.open(target,'r');}catch(error){if(error.code==='ENOENT')return null;throw error;}
    try{
      const initial=await handle.stat();if(!initial.isFile())throw Object.assign(Error('Native document is not a file.'),{code:'IDEA_DOCUMENT_UNSAFE'});
      const bytes=await require('../multi-project/bounded-file-read').readBoundedBuffer(handle,{signal,maxBytes}),after=await handle.stat();await check();const named=await fs.stat(target),same=value=>['dev','ino','size','mtimeMs','ctimeMs'].every(field=>value[field]===initial[field]);
      if(!same(after)||!same(named)||initial.size!==bytes.length)throw Object.assign(Error('Native IDEA document changed during read.'),{code:'CENTER_READ_CHANGED'});
      let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{throw Object.assign(Error('Native IDEA document has invalid UTF-8.'),{code:'IDEA_DOCUMENT_INVALID'});}
      if(JSON.stringify(source)!==JSON.stringify(await this.readWorkspaceMetadataReadonly(workspaceId,{signal}))||JSON.stringify(layout)!==JSON.stringify(await this.#readonlyJson(this.paths.layoutFile,{signal})))throw Object.assign(Error('Native document mapping/owner changed during read.'),{code:'CENTER_READ_CHANGED'});
      return {reference,scope,technicalWorkspaceId,relativePath:relative,text,sha256:'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length,version:'current-owned-document',acceptedVersionKnown:false};
    }finally{await handle.close();}
  }

  async listOperationsReadonly(workspaceId,{afterId=null,limit=30,maxEntries=5000,signal}={}){
    const workspace=safeId(workspaceId);if(afterId!==null)safeId(afterId);
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>10000)throw new TypeError('Invalid native Idea operation page budget.');
    const layout=await this.#readonlyJson(this.paths.layoutFile,{signal}),paths=Object.assign(Object.create(Object.getPrototypeOf(this.paths)),this.paths);paths.setLayout(layout);
    if(layout!==null&&Number(layout.schema_version)>=2&&!layout.workspaces?.[workspace]?.storage_key)throw new Error('Idea compact owner binding is missing.');
    const directory=path.join(paths.workspace(workspace).journal,'operations'),names=[],issues=[];let handle,limited=false;
    try{let current=paths.root;for(const part of ['',...path.relative(paths.root,directory).split(path.sep)]){if(part)current=path.join(current,part);if((await fs.lstat(current)).isSymbolicLink())throw new Error('Idea operation namespace is linked.');}handle=await fs.opendir(directory);}catch(error){if(error.code==='ENOENT')return {records:[],nextCursor:null,coverage:{complete:true,storeAbsent:true}};throw error;}
    try{let entry,scanned=0;while((entry=await handle.read())){signal?.throwIfAborted();if(++scanned>maxEntries){limited=true;break;}if(entry.isSymbolicLink()){issues.push({code:'IDEA_OPERATION_LINK'});continue;}if(entry.isFile()&&entry.name.endsWith('.json')){try{names.push(safeId(entry.name.slice(0,-5)));}catch{issues.push({code:'IDEA_OPERATION_NAME_INVALID'});}}}}finally{await handle.close();}
    const available=names.sort().filter(id=>afterId===null||id>afterId),records=[];
    for(const operationId of available.slice(0,limit)){signal?.throwIfAborted();try{
      const value=await this.#readonlyJson(path.join(directory,operationId+'.json'),{signal});
      if(foundationHistoryEvent(value,operationId,workspace,this.projectId))continue;
      if(!value||value.operation_id!==operationId||(value.idea_workspace_id!==undefined&&value.idea_workspace_id!==workspace)||typeof value.operation_kind!=='string'||typeof value.status!=='string'||(value.project_id!==undefined&&value.project_id!==this.projectId))throw new Error('Idea operation identity is unavailable.');
      if(value.idea_workspace_id===undefined||value.project_id===undefined)issues.push({operationId,code:'IDEA_LEGACY_OPERATION_OWNER_NOT_RECORDED'});
      if(value.operation_kind==='PLAN_CHAIN')safeId(value.plan_workspace_id,'plan workspace id');
      records.push({operation_id:operationId,idea_workspace_id:workspace,project_id:value.project_id,ownerIdentityRecorded:value.idea_workspace_id!==undefined&&value.project_id!==undefined,operation_kind:value.operation_kind,plan_workspace_id:value.plan_workspace_id??null,status:value.status,stage:value.stage??null,revision:value.revision??null,created_at:value.created_at??null,updated_at:value.updated_at??null});
    }catch(error){if(signal?.aborted)throw error;issues.push({operationId,code:'IDEA_OPERATION_UNAVAILABLE'});}}
    if(JSON.stringify(layout)!==JSON.stringify(await this.#readonlyJson(this.paths.layoutFile,{signal})))throw Object.assign(new Error('Idea operation mapping changed during passive read.'),{code:'READ_SOURCE_CHANGED'});
    return {records,nextCursor:!limited&&available.length>limit?available[limit-1]:null,coverage:{complete:!limited&&!issues.length,directoryLimited:limited,issues}};
  }

  async readOperationReadonly(workspaceId,operationId,{signal,maxBytes=4*1024*1024}={}){
    const workspace=safeId(workspaceId),operation=safeId(operationId),layout=await this.#readonlyJson(this.paths.layoutFile,{signal}),paths=Object.assign(Object.create(Object.getPrototypeOf(this.paths)),this.paths);paths.setLayout(layout);
    if(layout!==null&&Number(layout.schema_version)>=2&&!layout.workspaces?.[workspace]?.storage_key)throw new Error('Idea compact owner binding is missing.');
    const value=await this.#readonlyJson(path.join(paths.workspace(workspace).journal,'operations',operation+'.json'),{signal,maxBytes});
    if(value&&(value.operation_id!==operation||(value.idea_workspace_id!==undefined&&value.idea_workspace_id!==workspace)||typeof value.operation_kind!=='string'||typeof value.status!=='string'||(value.project_id!==undefined&&value.project_id!==this.projectId)))throw new Error('Native Idea operation identity is invalid.');
    if(value?.operation_kind==='PLAN_CHAIN')safeId(value.plan_workspace_id,'plan workspace id');
    if(JSON.stringify(layout)!==JSON.stringify(await this.#readonlyJson(this.paths.layoutFile,{signal})))throw Object.assign(new Error('Idea operation mapping changed during passive read.'),{code:'READ_SOURCE_CHANGED'});
    return value;
  }

  #executionReference(reference){
    const fail=()=>{throw Object.assign(Error('Exact native Idea execution identity is unavailable.'),{code:'TARGET_MISMATCH'});};
    if(!reference||Object.keys(reference).some(key=>!['workspaceId','operationId','operationKind','transactionId','planId','threadId','turnId','checkpointRevision','queueRef'].includes(key)))fail();
    for(const key of ['workspaceId','operationId','threadId','turnId'])if(typeof reference[key]!=='string'||safeId(reference[key])!==reference[key])fail();
    if(!Number.isSafeInteger(reference.checkpointRevision)||reference.checkpointRevision<1||reference.checkpointRevision>=Number.MAX_SAFE_INTEGER)fail();
    if(!['TRANSITION_TECHNICAL','TECHNICAL_STARTUP','IDEA_READINESS','TECHNICAL_READINESS','PLAN_CHAIN','IDEA_WORK','TECHNICAL_WORK','FOUNDATION_START'].includes(reference.operationKind))fail();
    if(reference.operationKind==='PLAN_CHAIN'){
      if(typeof reference.planId!=='string'||safeId(reference.planId)!==reference.planId||reference.transactionId!==null)fail();
      const ref=reference.queueRef;
      if(!ref||Object.keys(ref).length!==7||ref.projectId!==this.projectId||ref.ownerType!=='idea-architect'||ref.ownerId!==`plan:${reference.planId}`||typeof ref.commandId!=='string'||safeId(ref.commandId)!==ref.commandId||typeof ref.jobId!=='string'||safeId(ref.jobId)!==ref.jobId||!Number.isSafeInteger(ref.attempt)||ref.attempt<1||!ref.nativeRef||Object.keys(ref.nativeRef).length!==3||ref.nativeRef.workspaceId!==reference.workspaceId||ref.nativeRef.operationId!==reference.operationId||ref.nativeRef.planWorkspaceId!==reference.planId)fail();
    }else{
      if(typeof reference.transactionId!=='string'||safeId(reference.transactionId)!==reference.transactionId||reference.planId!==null)fail();
      const ref=reference.queueRef;if(ref!==null){
        if(!ref||Object.keys(ref).length!==7||ref.projectId!==this.projectId||ref.ownerType!=='idea-architect'||!ref.nativeRef||Object.keys(ref.nativeRef).length!==2||ref.nativeRef.workspaceId!==reference.workspaceId||typeof ref.nativeRef.operationId!=='string'||safeId(ref.nativeRef.operationId)!==ref.nativeRef.operationId||ref.ownerId!==`phase:${reference.workspaceId}:${ref.nativeRef.operationId}`||typeof ref.commandId!=='string'||safeId(ref.commandId)!==ref.commandId||typeof ref.jobId!=='string'||safeId(ref.jobId)!==ref.jobId||!Number.isSafeInteger(ref.attempt)||ref.attempt<1)fail();
        if(ref.nativeRef.operationId!==reference.operationId&&reference.operationKind!=='TECHNICAL_STARTUP')fail();
      }
    }
    return reference;
  }

  #assertExecutionCheckpoint(operation,reference){
    const checkpoint=operation?.native_execution_checkpoint;
    if(operation?.project_id!==this.projectId||operation.idea_workspace_id!==reference.workspaceId||operation.operation_id!==reference.operationId||operation.operation_kind!==reference.operationKind||!checkpoint||JSON.stringify(checkpoint.reference)!==JSON.stringify(reference)||checkpoint.storeRoot!==this.paths.root||checkpoint.projectStoreRoot!==this.paths.projectStore)throw Object.assign(Error('Retained Idea execution no longer matches its native checkpoint.'),{code:'TARGET_MISMATCH'});
    if(reference.operationKind==='PLAN_CHAIN'){
      const binding=operation.queue_invocation;
      if(operation.plan_workspace_id!==reference.planId||!binding||binding.projectId!==this.projectId||binding.commandId!==reference.queueRef.commandId||binding.nativeStartAcknowledged!==true)throw Object.assign(Error('Native PLAN invocation changed.'),{code:'TARGET_MISMATCH'});
    }else if(operation.transaction_id!==reference.transactionId)throw Object.assign(Error('Native Idea transaction changed.'),{code:'TARGET_MISMATCH'});
  }

  async #phaseQueueRootReadonly(reference,operation,{signal}={}){
    const ref=reference.queueRef;if(!ref||reference.operationKind==='PLAN_CHAIN')return null;
    let root=operation;
    if(ref.nativeRef.operationId!==operation.operation_id){
      if(operation.operation_kind!=='TECHNICAL_STARTUP'||operation.phase_parent?.operationId!==ref.nativeRef.operationId)throw Object.assign(Error('Native phase ACK does not belong to this parent.'),{code:'TARGET_MISMATCH'});
      const linked=await this.readPhaseStartupBindingReadonly(reference.workspaceId,ref.nativeRef.operationId,operation.operation_id,{signal});
      if(JSON.stringify(linked.child)!==JSON.stringify(operation))throw Object.assign(Error('Native startup changed during parent verification.'),{code:'CENTER_READ_CHANGED'});root=linked.parent;
    }else if(operation.phase_parent)throw Object.assign(Error('A startup child cannot replace its native root.'),{code:'TARGET_MISMATCH'});
    const binding=root.queue_invocation,workspace=await this.readWorkspaceMetadataReadonly(reference.workspaceId,{signal,maxBytes:256*1024});
    if(!binding||binding.projectId!==ref.projectId||binding.commandId!==ref.commandId||binding.jobId!==ref.jobId||binding.attempt!==ref.attempt||binding.nativeStartAcknowledged!==true||binding.documentRoot!==require('../multi-project/model-source-permissions').physicalPath(workspace?.documentRoot||'')||typeof binding.sourceRoot!=='string'||!binding.sourceRoot)throw Object.assign(Error('Native phase ACK queue attempt changed.'),{code:'TARGET_MISMATCH'});
    return root;
  }
  async readPhaseQueueRootReadonly(workspaceId,operationId,{signal}={}){
    const operation=await this.readOperationReadonly(workspaceId,operationId,{signal,maxBytes:4*1024*1024}),reference=this.#executionReference(operation?.native_execution_checkpoint?.reference);this.#assertExecutionCheckpoint(operation,reference);
    const root=await this.#phaseQueueRootReadonly(reference,operation,{signal});if(!root)throw Object.assign(Error('Native phase queue ACK is unavailable.'),{code:'TARGET_MISMATCH'});return{operation,root,reference};
  }

  // Called only by owner callbacks after the native turn/start ACK. The lock is
  // entered synchronously, before I/O, so late persistence cannot reorder ACKs.
  async recordExecutionStarted(workspaceId,operationId,{threadId,turnId,queueRef=null}={}){
    safeId(workspaceId);safeId(operationId);
    const root=this.paths.root,projectStoreRoot=this.paths.projectStore,projectId=this.projectId,file=path.join(root,'execution-context.json');
    const assertCurrent=()=>{if(this.paths.root!==root||this.paths.projectStore!==projectStoreRoot||this.projectId!==projectId)throw Object.assign(Error('Idea ACK scope changed.'),{code:'TARGET_MISMATCH'});};
    return withLock(file+'.mutation',async()=>{
      assertCurrent();
      const previous=await this.#readonlyJson(file,{maxBytes:16384});
      if(previous&&(previous.schemaVersion!==1||previous.projectId!==this.projectId||previous.storeRoot!==this.paths.root||previous.projectStoreRoot!==this.paths.projectStore||!Number.isSafeInteger(previous.revision)||previous.revision<1||previous.revision>=Number.MAX_SAFE_INTEGER))throw Object.assign(Error('Native Idea execution pointer is invalid.'),{code:'IDEA_EXECUTION_CONTEXT_INVALID'});
      if(previous)this.#executionReference(previous.reference);
      let reference;
      const workspace=await this.readWorkspaceMetadataReadonly(workspaceId,{maxBytes:256*1024});
      if(!workspace||workspace.documentRoot!==this.paths.workspace(workspaceId).root)throw Object.assign(Error('Idea ACK document mapping changed.'),{code:'TARGET_MISMATCH'});
      const operation=await this.readOperationReadonly(workspaceId,operationId);
      // Do not initialize or repair an absent/legacy operation from an ACK.
      if(!operation||operation.project_id!==this.projectId||operation.idea_workspace_id!==workspaceId||operation.status!=='RUNNING')throw Object.assign(Error('Idea execution has no running native operation.'),{code:'IDEA_NATIVE_NOT_STARTED'});
      let technicalDocumentRoot=null;
      if(operation.operation_kind!=='PLAN_CHAIN'&&operation.technical_workspace_id){const technical=await this.readTechnicalMetadataReadonly(workspaceId,operation.technical_workspace_id);if(!technical||technical.documentRoot!==this.paths.technical(workspaceId,operation.technical_workspace_id).root)throw Object.assign(Error('Idea ACK technical document mapping changed.'),{code:'TARGET_MISMATCH'});technicalDocumentRoot=technical.documentRoot;}
      const known=operation.native_execution_checkpoint?.reference;
      if(known?.threadId===threadId&&known.turnId===turnId){
        this.#executionReference(known);this.#assertExecutionCheckpoint(operation,known);
        await this.#phaseQueueRootReadonly(known,operation);
        if(JSON.stringify(known.queueRef)!==JSON.stringify(queueRef))throw Object.assign(Error('The same Idea turn cannot belong to another queue attempt.'),{code:'TARGET_MISMATCH'});
        if(previous)return {context:previous,operation,replayed:true};
      }
      reference=this.#executionReference({workspaceId,operationId,operationKind:operation.operation_kind,transactionId:operation.operation_kind==='PLAN_CHAIN'?null:operation.transaction_id,planId:operation.operation_kind==='PLAN_CHAIN'?operation.plan_workspace_id:null,threadId,turnId,checkpointRevision:(operation.native_execution_checkpoint?.reference?.checkpointRevision||0)+1,queueRef});
      await this.#phaseQueueRootReadonly(reference,operation);
      if(reference.operationKind==='PLAN_CHAIN'&&(operation.checkpoint?.status!=='running'||operation.checkpoint.threadId!==threadId||operation.checkpoint.turnId!==turnId||operation.queue_invocation?.projectId!==this.projectId||operation.queue_invocation.commandId!==queueRef.commandId||operation.queue_invocation.nativeStartAcknowledged!==true))throw Object.assign(Error('PLAN has no exact acknowledged role checkpoint.'),{code:'IDEA_NATIVE_NOT_STARTED'});
      const saved=await this.recordOperation(workspaceId,{operation_id:operationId},current=>{
        if(JSON.stringify(current)!==JSON.stringify(operation))throw Object.assign(Error('Idea operation changed before its ACK was saved.'),{code:'CENTER_READ_CHANGED'});
        return {thread_id:threadId,native_execution_checkpoint:{storeRoot:this.paths.root,projectStoreRoot:this.paths.projectStore,documentRoot:workspace.documentRoot,technicalDocumentRoot,reference}};
      },{assertCurrent});
      const context={schemaVersion:1,projectId:this.projectId,storeRoot:this.paths.root,projectStoreRoot:this.paths.projectStore,revision:(previous?.revision||0)+1,reference};
      await writeJsonAtomic(file,context,{assertCurrent});
      return {context,operation:saved};
    });
  }

  async readExecutionContextReadonly({signal}={}){
    const root=this.paths.root,projectStoreRoot=this.paths.projectStore,projectId=this.projectId,file=path.join(root,'execution-context.json'),read=()=>this.#readonlyJson(file,{signal,maxBytes:16384}),context=await read();
    if(!context)return null;
    if(context.schemaVersion!==1||context.projectId!==this.projectId||context.storeRoot!==this.paths.root||context.projectStoreRoot!==this.paths.projectStore||!Number.isSafeInteger(context.revision)||context.revision<1)throw Object.assign(Error('Native Idea execution pointer is invalid.'),{code:'IDEA_EXECUTION_CONTEXT_INVALID'});
    const reference=this.#executionReference(context.reference),operation=await this.readOperationReadonly(reference.workspaceId,reference.operationId,{signal,maxBytes:4*1024*1024});
    this.#assertExecutionCheckpoint(operation,reference);
    const controlOperation=await this.#phaseQueueRootReadonly(reference,operation,{signal});
    const workspace=await this.readWorkspaceMetadataReadonly(reference.workspaceId,{signal,maxBytes:256*1024});
    if(!workspace)throw Object.assign(Error('Native Idea execution workspace is unavailable.'),{code:'TARGET_MISMATCH'});
    if(operation.native_execution_checkpoint.documentRoot!==workspace.documentRoot)throw Object.assign(Error('Idea execution document root is not confirmed by its native ACK.'),{code:'IDEA_EXECUTION_SCOPE_UNCONFIRMED'});
    if(operation.operation_kind!=='PLAN_CHAIN'&&operation.technical_workspace_id){const technical=await this.readTechnicalMetadataReadonly(reference.workspaceId,operation.technical_workspace_id,{signal});if(!technical||operation.native_execution_checkpoint.technicalDocumentRoot!==technical.documentRoot)throw Object.assign(Error('Idea execution technical root is not confirmed by its native ACK.'),{code:'IDEA_EXECUTION_SCOPE_UNCONFIRMED'});}
    if(JSON.stringify(context)!==JSON.stringify(await read())||JSON.stringify(operation)!==JSON.stringify(await this.readOperationReadonly(reference.workspaceId,reference.operationId,{signal,maxBytes:4*1024*1024}))||this.paths.root!==root||this.paths.projectStore!==projectStoreRoot||this.projectId!==projectId)throw Object.assign(Error('Native Idea execution changed during read.'),{code:'CENTER_READ_CHANGED'});
    if(controlOperation&&JSON.stringify(controlOperation)!==JSON.stringify(await this.readOperationReadonly(reference.workspaceId,controlOperation.operation_id,{signal,maxBytes:4*1024*1024})))throw Object.assign(Error('Native phase control parent changed during read.'),{code:'CENTER_READ_CHANGED'});
    return {context,operation,...(controlOperation?{controlOperation}:{}),workspaceTitle:typeof workspace.metadata.title==='string'?workspace.metadata.title.slice(0,180):null,operationRevision:'sha256:'+sha256(JSON.stringify(controlOperation||operation))};
  }

  #phaseStartupFacts(workspaceId,parent,child,scope){
    const fail=()=>{throw Object.assign(Error('Exact native transition/startup binding is unavailable.'),{code:'IDEA_PHASE_LINK_UNCONFIRMED'});};
    if(!parent||!child||[parent,child].some(row=>row.project_id!==this.projectId||row.idea_workspace_id!==workspaceId)||parent.operation_kind!=='TRANSITION_TECHNICAL'||parent.stage!=='TECHNICAL'||parent.status!=='COMMITTED'||child.operation_kind!=='TECHNICAL_STARTUP'||child.stage!=='TECHNICAL'||!['PREPARING','RUNNING','PAUSED','COMMITTING','COMMITTED'].includes(child.status)||!parent.technical_workspace_id||parent.technical_workspace_id!==child.technical_workspace_id||!Number.isSafeInteger(parent.committed_revision)||parent.committed_revision<1||child.source_revision!==parent.committed_revision)fail();
    for(const row of [parent,child]){if(typeof row.transaction_id!=='string'||safeId(row.transaction_id)!==row.transaction_id||safeId(row.operation_id)!==row.operation_id)fail();}
    for(const row of [parent,child])if(row.native_execution_checkpoint){const saved=row.native_execution_checkpoint,ref=saved.reference;if(saved.storeRoot!==scope.storeRoot||saved.projectStoreRoot!==scope.projectStoreRoot||saved.documentRoot!==scope.documentRoot||saved.technicalDocumentRoot!==scope.technicalDocumentRoot||ref?.operationId!==row.operation_id||ref.workspaceId!==workspaceId||ref.operationKind!==row.operation_kind||ref.transactionId!==row.transaction_id)fail();}
    if(parent.operation_id===child.operation_id||parent.transaction_id===child.transaction_id)fail();
    return {child:{schemaVersion:1,operationId:child.operation_id,transactionId:child.transaction_id,technicalWorkspaceId:child.technical_workspace_id,sourceRevision:child.source_revision,scope},parent:{schemaVersion:1,operationId:parent.operation_id,transactionId:parent.transaction_id,technicalWorkspaceId:parent.technical_workspace_id,committedRevision:parent.committed_revision,scope}};
  }
  async readPhaseStartupBindingReadonly(workspaceId,parentOperationId,childOperationId,{signal}={}){
    safeId(workspaceId);safeId(parentOperationId);safeId(childOperationId);
    const root=this.paths.root,projectStore=this.paths.projectStore,projectId=this.projectId,
      read=async()=>({workspace:await this.readWorkspaceMetadataReadonly(workspaceId,{signal,maxBytes:256*1024}),parent:await this.readOperationReadonly(workspaceId,parentOperationId,{signal,maxBytes:4*1024*1024}),child:await this.readOperationReadonly(workspaceId,childOperationId,{signal,maxBytes:4*1024*1024})}),before=await read(),technical=before.parent?.technical_workspace_id?await this.readTechnicalMetadataReadonly(workspaceId,before.parent.technical_workspace_id,{signal}):null,scope={projectId,storeRoot:root,projectStoreRoot:projectStore,documentRoot:before.workspace?.documentRoot,technicalDocumentRoot:technical?.documentRoot},facts=this.#phaseStartupFacts(workspaceId,before.parent,before.child,scope);
    if(!before.workspace||!technical||JSON.stringify(before.parent.phase_startup)!==JSON.stringify(facts.child)||JSON.stringify(before.child.phase_parent)!==JSON.stringify(facts.parent))throw Object.assign(Error('Native phase parent/child publication is incomplete.'),{code:'IDEA_PHASE_LINK_UNCONFIRMED'});
    if(root!==this.paths.root||projectStore!==this.paths.projectStore||projectId!==this.projectId||JSON.stringify(before)!==JSON.stringify(await read())||(await this.readTechnicalMetadataReadonly(workspaceId,before.parent.technical_workspace_id,{signal}))?.documentRoot!==technical.documentRoot)throw Object.assign(Error('Native phase parent/child changed during read.'),{code:'CENTER_READ_CHANGED'});
    return {...before,facts};
  }
  async linkPhaseStartup(workspaceId,parentOperationId,childOperationId){
    safeId(workspaceId);safeId(parentOperationId);safeId(childOperationId);
    const root=this.paths.root,projectStore=this.paths.projectStore,projectId=this.projectId,documentRoot=this.paths.workspace(workspaceId).root,
      assertCurrent=()=>{if(this.paths.root!==root||this.paths.projectStore!==projectStore||this.projectId!==projectId||this.paths.workspace(workspaceId).root!==documentRoot)throw Object.assign(Error('Native phase link changed its captured source.'),{code:'TARGET_MISMATCH'});};
    return withLock(path.join(documentRoot,'journal','operations','.phase-startup-'+parentOperationId+'.link'),async()=>{
      assertCurrent();const workspace=await this.readWorkspaceMetadataReadonly(workspaceId,{maxBytes:256*1024});
      if(workspace?.documentRoot!==documentRoot)throw Object.assign(Error('Native phase document mapping changed before link.'),{code:'TARGET_MISMATCH'});
      const parent=await this.readOperationReadonly(workspaceId,parentOperationId),child=await this.readOperationReadonly(workspaceId,childOperationId),technical=parent?.technical_workspace_id?await this.readTechnicalMetadataReadonly(workspaceId,parent.technical_workspace_id):null,scope={projectId,storeRoot:root,projectStoreRoot:projectStore,documentRoot,technicalDocumentRoot:technical?.documentRoot},facts=this.#phaseStartupFacts(workspaceId,parent,child,scope),same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
      if(!technical||technical.documentRoot!==this.paths.technical(workspaceId,parent.technical_workspace_id).root)throw Object.assign(Error('Native phase technical mapping changed before link.'),{code:'TARGET_MISMATCH'});
      if(parent.phase_startup&&!same(parent.phase_startup,facts.child)||child.phase_parent&&!same(child.phase_parent,facts.parent))throw Object.assign(Error('Native startup already belongs to another exact transition.'),{code:'TARGET_MISMATCH'});
      const stable=async()=>{assertCurrent();if((await this.readWorkspaceMetadataReadonly(workspaceId,{maxBytes:256*1024}))?.documentRoot!==documentRoot||(await this.readTechnicalMetadataReadonly(workspaceId,parent.technical_workspace_id))?.documentRoot!==technical.documentRoot)throw Object.assign(Error('Native phase mapping changed before publication.'),{code:'TARGET_MISMATCH'});};
      if(!parent.phase_startup){await stable();await this.recordOperation(workspaceId,{operation_id:parentOperationId},current=>{if(!same(this.#phaseStartupFacts(workspaceId,current,child,scope),facts)||current.phase_startup&&!same(current.phase_startup,facts.child))throw Object.assign(Error('Native transition changed before child publication.'),{code:'IDEA_PHASE_LINK_UNCONFIRMED'});return{phase_startup:facts.child};},{assertCurrent});}
      if(!child.phase_parent){await stable();await this.recordOperation(workspaceId,{operation_id:childOperationId},current=>{if(!same(this.#phaseStartupFacts(workspaceId,parent,current,scope),facts)||current.phase_parent&&!same(current.phase_parent,facts.parent))throw Object.assign(Error('Native startup changed before parent publication.'),{code:'IDEA_PHASE_LINK_UNCONFIRMED'});return{phase_parent:facts.parent};},{assertCurrent});}
      await stable();return this.readPhaseStartupBindingReadonly(workspaceId,parentOperationId,childOperationId);
    });
  }

  async commitExecutionControl(request,{beforeCommit=null,sourceQueueRevision=null,centerBinding=null}={}){
    const control=require('./execution-control');control.fingerprint(request);
    return withLock(path.join(this.paths.root,'execution-context.json.mutation'),async()=>{
      const saved=await this.readExecutionContextReadonly();
      const target=saved?.controlOperation||saved?.operation;
      if(!saved||saved.context.revision!==request.contextRevision||saved.context.reference.workspaceId!==request.workspaceId||target?.operation_id!==request.operationId)throw Object.assign(Error('Native Idea target changed before control.'),{code:'TARGET_MISMATCH'});
      const known=control.receipt(target,request);if(known){if(centerBinding&&control.hash(known.centerBinding||null)!==control.hash(centerBinding))throw Object.assign(Error('Native Center binding differs from accepted intent.'),{code:'EXECUTION_CONTROL_CONFLICT'});return {receipt:known,replayed:true,changes:{},operation:target,context:saved.context};}
      await beforeCommit?.();
      let accepted;
      const operation=await this.recordOperation(request.workspaceId,{operation_id:request.operationId},current=>{
        accepted=control.apply(current,request,{sourceQueueRevision,phaseCycle:Boolean(saved.controlOperation)});
        if(centerBinding){accepted.receipt.centerBinding=structuredClone(centerBinding);accepted.changes.general_execution_receipts=require('../multi-project/bounded-control-receipts').retainNativeControlReceipts(accepted.changes.general_execution_receipts);}
        return accepted.changes;
      });
      return {...accepted,operation,context:saved.context};
    });
  }

  async readTechnicalMetadataReadonly(workspaceId,technicalWorkspaceId,{signal}={}){
    const workspace=safeId(workspaceId),technical=safeId(technicalWorkspaceId),source=await this.readWorkspaceMetadataReadonly(workspace,{signal});
    if(!source)return null;if(!Array.isArray(source.metadata.technical_workspace_ids)||!source.metadata.technical_workspace_ids.includes(technical))throw Object.assign(new Error('Technical workspace does not belong to its native owner.'),{code:'TARGET_MISMATCH'});
    const layout=await this.#readonlyJson(this.paths.layoutFile,{signal}),paths=Object.assign(Object.create(Object.getPrototypeOf(this.paths)),this.paths);paths.setLayout(layout);
    if(layout!==null&&Number(layout.schema_version)>=2&&(!layout.workspaces?.[workspace]?.storage_key||!layout.workspaces[workspace].technical?.[technical]?.storage_key))throw Object.assign(new Error('Native technical compact mapping is unavailable.'),{code:'CENTER_PROVIDER_INVALID'});
    const metadata=await this.#readonlyJson(paths.technical(workspace,technical).metadata,{signal,maxBytes:256*1024});
    if(metadata&&(metadata.technical_workspace_id!==technical||metadata.idea_workspace_id!==workspace||(metadata.project_id!==undefined&&metadata.project_id!==this.projectId)))throw Object.assign(new Error('Native technical metadata belongs to another owner.'),{code:'TARGET_MISMATCH'});
    if(JSON.stringify(layout)!==JSON.stringify(await this.#readonlyJson(this.paths.layoutFile,{signal}))||JSON.stringify(source)!==JSON.stringify(await this.readWorkspaceMetadataReadonly(workspace,{signal})))throw Object.assign(new Error('Native technical owner changed during read.'),{code:'CENTER_READ_CHANGED'});
    return metadata?{metadata,documentRoot:paths.technical(workspace,technical).root}:null;
  }

  async listPlansReadonly(workspaceId,{afterId=null,limit=30,signal}={}){
    safeId(workspaceId);if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new TypeError('Invalid native plan page budget.');
    const source=await this.readWorkspaceMetadataReadonly(workspaceId,{signal});if(!source)return {records:[],nextCursor:null,coverage:{complete:true,storeAbsent:true}};
    const ids=source.metadata.plan_workspace_ids??[];if(!Array.isArray(ids)||ids.length>10000||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||safeId(id)!==id))throw Object.assign(new Error('Native plan membership is invalid.'),{code:'CENTER_PROVIDER_INVALID'});
    const revision='sha256:'+crypto.createHash('sha256').update(JSON.stringify([workspaceId,source])).digest('hex');
    if(afterId!==null&&(!afterId||typeof afterId!=='object'||afterId.revision!==revision||typeof afterId.afterId!=='string'||!ids.includes(afterId.afterId)))throw Object.assign(new Error('Native plan membership changed.'),{code:'CENTER_READ_CHANGED'});
    const available=[...ids].sort().filter(id=>afterId===null||id>afterId.afterId),records=[],issues=[];
    for(const id of available.slice(0,limit)){signal?.throwIfAborted();try{const plan=await this.readPlanMetadataReadonly(workspaceId,id,{signal});if(!plan)throw new Error('Plan metadata unavailable.');records.push(plan);}catch(error){if(signal?.aborted||['CENTER_READ_LIMIT','READ_SOURCE_CHANGED','CENTER_READ_CHANGED'].includes(error.code))throw error;issues.push({planId:id,code:'IDEA_PLAN_METADATA_UNAVAILABLE'});}}
    if(JSON.stringify(source)!==JSON.stringify(await this.readWorkspaceMetadataReadonly(workspaceId,{signal})))throw Object.assign(new Error('Native plan membership changed during read.'),{code:'CENTER_READ_CHANGED'});
    return {records,nextCursor:available.length>limit?{revision,afterId:available[limit-1]}:null,coverage:{complete:!issues.length,issues}};
  }

  async readPlanMetadataReadonly(workspaceId,planId,{signal}={}){
    const workspace=safeId(workspaceId),plan=safeId(planId),layout=await this.#readonlyJson(this.paths.layoutFile,{signal}),paths=Object.assign(Object.create(Object.getPrototypeOf(this.paths)),this.paths);paths.setLayout(layout);
    if(layout!==null&&Number(layout.schema_version)>=2&&(!layout.workspaces?.[workspace]?.storage_key||!layout.workspaces[workspace].plans?.[plan]?.storage_key))throw Object.assign(new Error('Native compact plan owner binding is missing.'),{code:'PLAN_METADATA_INVALID'});
    const metadata=await this.#readonlyJson(paths.plan(workspace,plan).metadata,{signal});
    if(metadata)planReader.assertMetadata(metadata,workspace,plan);
    if(JSON.stringify(layout)!==JSON.stringify(await this.#readonlyJson(this.paths.layoutFile,{signal})))throw Object.assign(new Error('Native plan mapping changed during passive read.'),{code:'READ_SOURCE_CHANGED'});
    return metadata?{metadata,documentRoot:paths.plan(workspace,plan).root}:null;
  }

  async readPlanDocumentReadonly(workspaceId,planId,relative,{signal}={}){
    const {assignedDocument}=require('./plan-artifact-boundary');
    if(!assignedDocument(relative))throw Object.assign(new Error('Only a native plan artifact can be opened.'),{code:'PLAN_PATH_UNSAFE'});
    const source=await this.readPlanMetadataReadonly(workspaceId,planId,{signal});if(!source)return null;
    const group=relative.startsWith('groups/')?source.metadata.groups?.find(item=>item.relative_path===relative):null;
    if(relative.startsWith('groups/')&&!group)throw Object.assign(new Error('Group does not belong to this native plan.'),{code:'PLAN_PATH_UNSAFE'});
    const document=await this.#readonlyJson(path.join(source.documentRoot,...relative.split('/')),{signal,withSource:true});if(!document)return null;
    const expectedHash=source.metadata.accepted_artifact_hashes?.[relative]||group?.accepted_hash||null;
    const current=await this.readPlanMetadataReadonly(workspaceId,planId,{signal});
    if(JSON.stringify(source)!==JSON.stringify(current))throw Object.assign(new Error('Native plan changed during passive document read.'),{code:'READ_SOURCE_CHANGED'});
    return {...document,relative,metadata:source.metadata,acceptedHashMatches:expectedHash?expectedHash===document.sha256:null,expectedHash};
  }

  async mutateIndex(mutator, {assertCurrent} = {}) {
    return withLock(`${this.paths.index}.mutation`, async () => {
      const current = await readJson(this.paths.index, emptyIndex());
      const next = await mutator({...current, workspaces: [...(current.workspaces || [])]}) || current;
      const live=[];for(const row of next.workspaces||[])if(!await require('./deletion-fence').hasMarker(this.paths.workspace(row.idea_workspace_id).root))live.push(row);next.workspaces=live;
      next.schema_version = SCHEMA_VERSION;
      next.updated_at = now();
      await writeJsonAtomic(this.paths.index, next, {assertCurrent});
      return next;
    });
  }

  async createWorkspace(input, options = {}) {
    if (options.creation) return require('./workspace-creation').create(this, input, options);
    return this.initializeWorkspace(input, options);
  }

  async initializeWorkspace({subjectType, subjectId, subjectTitle, title: workspaceTitle, autonomyMode = AUTONOMY_MODE.COLLABORATIVE, accessMode = ACCESS_MODE.PARTIAL, sourceSnapshot = null, supportingRefs = [], basedOn = null, basedOnDocuments = null, flowVersion = 1, foundationIntentText = '',stageInstructionSet=null}, {workspaceId:ownedWorkspaceId=null,createdAt:ownedCreatedAt=null,creation=null,assertCurrent=undefined,writeJson=writeJsonAtomic,writeText=writeAtomic,onInitialized=null} = {}) {
    assertCurrent?.();
    if(stageInstructionSet)require('./stage-instruction-parts').resolve(stageInstructionSet);
    if (ownedWorkspaceId) await this.ensureStorageLayout({assertCurrent});
    else await this.ensure();
    const normalizedSubjectType = enumValue(subjectType, SUBJECT_TYPE, SUBJECT_TYPE.CAPSULE);
    const normalizedSubjectId = String(subjectId || "").trim();
    if (!normalizedSubjectId) throw new Error("Idea Architect requires a capsule or group id.");
    const workspaceId = ownedWorkspaceId ? safeId(ownedWorkspaceId) : id("ia");
    const workspaceStorageKey = await this.registerWorkspaceStorage(workspaceId, {assertCurrent});
    const paths = this.paths.workspace(workspaceId);
    const createdAt = ownedCreatedAt || now();
    const foundationFlow = Number(flowVersion) === 2;
    const metadata = {
      schema_version: WORKSPACE_SCHEMA_VERSION,
      flow_version: foundationFlow ? 2 : 1,
      workspace_id: workspaceId,
      idea_workspace_id: workspaceId,
      storage_key: workspaceStorageKey,
      project_id: this.projectId,
      title: title(workspaceTitle, require('./document-template-renderer').workspaceTitle(
        subjectTitle||normalizedSubjectId,stageInstructionSet?.locale??'ru',{foundation:foundationFlow})),
      subject: {kind: normalizedSubjectType.toLowerCase(), type: normalizedSubjectType, id: normalizedSubjectId, title: title(subjectTitle, normalizedSubjectId)},
      supporting_refs: Array.isArray(supportingRefs) ? supportingRefs : [],
      based_on: basedOn || null,
      autonomy_mode: autonomyValue(autonomyMode),
      access_mode: accessValue(accessMode),
      prompt_set_version: PROMPT_SET_VERSION,
      ...(stageInstructionSet?{stage_instruction_set:stageInstructionSet,stage_instruction_set_hash:stageInstructionSet.hash}:{}),
      current_stage: foundationFlow ? IDEA_STAGE.FOUNDATION : IDEA_STAGE.IDEA,
      contract_generation: 0,
      idea_generation: 0,
      idea_revision: foundationFlow ? 0 : 1,
      auxiliary_document_revisions: foundationFlow ? {} : {"NOTES.md": 1},
      subject_snapshot_hash: `sha256:${sha256(JSON.stringify(sourceSnapshot || {}))}`,
      idea_readiness: foundationFlow ? "NOT_STARTED" : "IDEA_IN_PROGRESS",
      latest_successful_idea_result: null,
      implementation_packages: [],
      technical_workspace_ids: [],
      active_technical_workspace_id: null,
      plan_workspace_ids: [],
      status: "ACTIVE",
      stale_scopes: [],
      archived_at: null,
      created_at: createdAt,
      updated_at: createdAt,
      ...(creation ? {assistant_creation:creation} : {})
    };
    const viewState = {
      schema_version: SCHEMA_VERSION,
      camera: {zoom: 1, pan_x: 0, pan_y: 0},
      cameras: {idea: {zoom: 1, pan_x: 0, pan_y: 0}},
      camera_initialized: false,
      expanded_stage: foundationFlow ? IDEA_STAGE.FOUNDATION : IDEA_STAGE.IDEA,
      hidden_documents: [],
      stage_documents: {},
      document_column_widths: {},
      document_row_heights: {},
      document_reading_preferences: {font_size: 18, brightness: 100},
      document_revisions: {},
      global_toc_open: false,
      updated_at: createdAt
    };
    const sessions = {schema_version: SCHEMA_VERSION, stages: {}, updated_at: createdAt};
    await Promise.all([
      fs.mkdir(paths.idea, {recursive: true}),
      fs.mkdir(paths.technical, {recursive: true}),
      fs.mkdir(paths.plans, {recursive: true}),
      fs.mkdir(paths.transactions, {recursive: true}),
      fs.mkdir(paths.revisions, {recursive: true}),
      fs.mkdir(paths.archive, {recursive: true}),
      fs.mkdir(paths.materials, {recursive: true})
    ]);
    const initializationWrites = [
      writeJson(paths.metadata, metadata, {assertCurrent}),
      writeJson(paths.viewState, viewState, {assertCurrent}),
      writeJson(paths.sessions, sessions, {assertCurrent}),
      writeJson(paths.materialsManifest, {...emptyMaterialsManifest(),updated_at:createdAt}, {assertCurrent}),
      ...(foundationFlow ? [writeJson(paths.foundation, {...defaultFoundation(createdAt),intent_text:normalizeIntentText(foundationIntentText)}, {assertCurrent})] : []),
      writeJson(paths.sourceManifest, {
        schema_version: SCHEMA_VERSION,
        captured_at: createdAt,
        subject: metadata.subject,
        canvas_revision: sourceSnapshot?.revision || null,
        capsule_ids: sourceSnapshot?.capsuleIds || (normalizedSubjectType === SUBJECT_TYPE.CAPSULE ? [normalizedSubjectId] : []),
        subject_snapshot_hash: metadata.subject_snapshot_hash,
        supporting_refs: metadata.supporting_refs,
        based_on: metadata.based_on,
        context_boundary: {product_root: "READ_ONLY_ON_DEMAND", phase_1_code_context: "OPTIONAL", phase_2_code_context: "ENABLED"},
        snapshot: sourceSnapshot || null
      }, {assertCurrent})
    ];
    if (ownedWorkspaceId) {
      const outcomes=await Promise.allSettled(initializationWrites),failure=outcomes.find(item=>item.status==='rejected');
      if(failure)throw failure.reason;
    } else await Promise.all(initializationWrites);
    if (!foundationFlow) {
      for (const [relative, content] of Object.entries(defaultIdeaDocuments(metadata.subject.title, stageInstructionSet))) {
        await writeText(path.join(paths.idea, ...relative.split("/")), content, {assertCurrent});
      }
    }
    if (basedOnDocuments?.full) {
      await writeText(path.join(paths.source, "GROUP_DOCUMENT.md"), basedOnDocuments.full, {assertCurrent});
      await writeText(path.join(paths.source, "CAPSULE_PROJECTION.md"), basedOnDocuments.projection || `# Относящееся к капсуле\n\nИсходная групповая идея подключена как read-only контекст. Выделите в диалоге часть, относящуюся к капсуле «${metadata.subject.title}».`, {assertCurrent});
    }
    await this.mutateIndex(index => {
      if (index.workspaces.some(entry=>entry.idea_workspace_id===workspaceId)) return index;
      index.workspaces.unshift({
        idea_workspace_id: workspaceId,
        storage_key: workspaceStorageKey,
        title: metadata.title,
        subject: metadata.subject,
        based_on: metadata.based_on,
        current_stage: metadata.current_stage,
        idea_readiness: metadata.idea_readiness,
        status: metadata.status,
        updated_at: metadata.updated_at
      });
      return index;
    }, {assertCurrent});
    await onInitialized?.();
    return this.getWorkspace(workspaceId);
  }

  async listWorkspaces({subjectType = null, subjectId = null, includeArchived = false} = {}) {
    const index = await this.readIndex();
    return (index.workspaces || []).filter(item =>
      (includeArchived || item.status !== "ARCHIVED")
      && (!subjectType || item.subject?.type === subjectType || item.subject?.kind === String(subjectType).toLowerCase())
      && (!subjectId || String(item.subject?.id) === String(subjectId))
    );
  }

  async markWorkspaceOpened(workspaceId, preloadedWorkspace = null) {
    const workspace = preloadedWorkspace || await this.getWorkspace(workspaceId);
    if (workspace.metadata.status === "ARCHIVED") throw new Error("Архивную идею сначала нужно восстановить.");
    const openedAt = now();
    await this.mutateIndex(index => ({...index, last_opened_workspace_id: workspaceId, last_opened_at: openedAt}));
    return {workspaceId, openedAt};
  }

  async getWorkspace(workspaceId, {screen = false, signal} = {}) {
    await require("./deletion-fence").assertNotDeleted(this.paths.workspace(workspaceId).root);
    signal?.throwIfAborted();
    const paths = this.paths.workspace(workspaceId);
    let metadata = screen ? (await this.readWorkspaceMetadataReadonly(workspaceId,{signal}))?.metadata : await readJson(paths.metadata, null);
    if (!metadata) throw new Error(`Idea Architect workspace not found: ${workspaceId}`);
    if (!screen && Number(metadata.schema_version) < WORKSPACE_SCHEMA_VERSION) {
      metadata = (await migrateWorkspaceV2ToV3({paths:this.paths,workspaceId,metadata})).metadata;
    }
    if (Number(metadata.schema_version) !== WORKSPACE_SCHEMA_VERSION && !(screen && Number(metadata.schema_version) === 2)) throw new Error(`Idea Architect workspace schema ${metadata.schema_version} is not supported; it was left read-only.`);
    const foundation = await readJson(paths.foundation, null);
    if (foundation && foundation.schema_version !== FOUNDATION_SCHEMA_VERSION) throw new Error(`Idea Architect foundation schema ${foundation.schema_version} is not supported; it was left read-only.`);
    if (!screen && (!foundation || foundation.status === "COMPLETED")) await writeMissing(path.join(paths.idea, "NOTES.md"), ideaNotebookTemplate(require("./stage-instruction-parts").selection(metadata)));
    if (!screen) await writeMissing(paths.materialsManifest, `${JSON.stringify(emptyMaterialsManifest(), null, 2)}\n`);
    const auxiliaryDocumentRevisions = {...(metadata.auxiliary_document_revisions || {})};
    if ((!foundation || foundation.status === "COMPLETED") && (!Number.isInteger(auxiliaryDocumentRevisions["NOTES.md"]) || auxiliaryDocumentRevisions["NOTES.md"] < 1)) {
      auxiliaryDocumentRevisions["NOTES.md"] = 1;
      metadata = {...metadata, auxiliary_document_revisions: auxiliaryDocumentRevisions};
      if (!screen) await writeJsonAtomic(paths.metadata, metadata);
    }
    const normalizedAccessMode = accessValue(metadata.access_mode);
    if (metadata.access_mode !== normalizedAccessMode) {
      metadata = {...metadata, access_mode: normalizedAccessMode};
      if (!screen) await writeJsonAtomic(paths.metadata, metadata);
    }
    const generationPatch = {
      prompt_set_version: PROMPT_SET_VERSION,
      contract_generation: generationNumber(metadata.contract_generation),
      idea_generation: generationNumber(metadata.idea_generation),
      plan_workspace_ids:Array.isArray(metadata.plan_workspace_ids) ? metadata.plan_workspace_ids : []
    };
    if (Object.entries(generationPatch).some(([key, value]) => metadata[key] !== value)) {
      metadata = {...metadata, ...generationPatch};
      if (!screen) await writeJsonAtomic(paths.metadata, metadata);
    }
    if (LEGACY_TECHNICAL_STAGES.has(metadata.current_stage)) {
      metadata = {...metadata, current_stage: IDEA_STAGE.TECHNICAL};
      if (!screen) await writeJsonAtomic(paths.metadata, metadata);
      if (!screen) await this.mutateIndex(index => {
        index.workspaces = (index.workspaces || []).map(item => item.idea_workspace_id === workspaceId ? {...item, current_stage: IDEA_STAGE.TECHNICAL} : item);
        return index;
      });
    }
    let [viewState, sessions, sourceManifest, materialsManifest] = await Promise.all([
      readJson(paths.viewState, {}), readJson(paths.sessions, {stages: {}}), readJson(paths.sourceManifest, {}), readJson(paths.materialsManifest, emptyMaterialsManifest())
    ]);
    if (LEGACY_TECHNICAL_STAGES.has(viewState.expanded_stage)) {
      viewState = {...viewState, expanded_stage: IDEA_STAGE.TECHNICAL, updated_at: now()};
      if (!screen) await writeJsonAtomic(paths.viewState, viewState);
    }
    const technicalWorkspaces = [];
    let sessionsChanged = false;
    for (const technicalId of metadata.technical_workspace_ids || []) {
      signal?.throwIfAborted();
      const technicalPath = this.paths.technical(workspaceId, technicalId).metadata;
      const storedTechnical = await readJson(technicalPath, null);
      if (!storedTechnical) continue;
      const normalized = normalizeLegacyTechnicalMetadata(storedTechnical);
      if (normalized.technical.prompt_set_version !== PROMPT_SET_VERSION) {
        normalized.technical.prompt_set_version = PROMPT_SET_VERSION;
        normalized.changed = true;
      }
      const technicalRepairNeeded = !normalized.technical.lifecycle_repairs?.[REPAIR_VERSION];
      if (!screen && technicalRepairNeeded && normalized.technical.status !== "INITIALIZING") {
        const legacyStale = normalized.technical.status === "STALE_SOURCE_IDEA"
          || ((metadata.stale_scopes || []).includes(technicalId) && normalized.technical.readiness === "STALE");
        if (legacyStale) {
          const result = normalized.technical.latest_successful_technical_result;
          const session = sessions.stages?.[`${IDEA_STAGE.TECHNICAL}:${technicalId}`];
          const artifact = await readText(path.join(this.paths.technical(workspaceId, technicalId).root, "final", "TECHNICAL_DESIGN.md"), null);
          const ready = result && artifact !== null
            && Number(result.workspace_revision) === Number(normalized.technical.workspace_revision)
            && result.artifact_hash === `sha256:${sha256(artifact)}`
            && session?.last_outcome === "READY_TO_TRANSITION"
            && Number(session.last_revision) === Number(normalized.technical.workspace_revision);
          Object.assign(normalized.technical, {stale:false, status:"ACTIVE", readiness:ready ? "TECHNICAL_READY" : "TECHNICAL_IN_PROGRESS", latest_successful_technical_result:ready ? result : null});
        }
        normalized.technical.lifecycle_repairs = {...normalized.technical.lifecycle_repairs, [REPAIR_VERSION]:now()};
        normalized.changed = true;
      }
      if (!screen && normalized.changed) await writeJsonAtomic(technicalPath, normalized.technical);
      const projectedTechnical = normalized.technical;
      technicalWorkspaces.push(projectedTechnical);
      const result = projectedTechnical.latest_successful_technical_result;
      const key = `${IDEA_STAGE.TECHNICAL}:${technicalId}`;
      const currentSession = sessions.stages?.[key] || {};
      if (result && projectedTechnical.readiness === "TECHNICAL_READY" && Number(result.workspace_revision) === Number(projectedTechnical.workspace_revision) && !currentSession.last_outcome) {
        sessions = {
          ...sessions,
          stages: {
            ...(sessions.stages || {}),
            [key]: {...currentSession, stage: IDEA_STAGE.TECHNICAL, technical_workspace_id: technicalId, last_outcome: "READY_TO_TRANSITION", last_revision: Number(result.workspace_revision), updated_at: now()}
          },
          updated_at: now()
        };
        sessionsChanged = true;
      }
    }
    if (!screen && sessionsChanged) await writeJsonAtomic(paths.sessions, sessions);
    const planWorkspaces = [];
    for (const planId of metadata.plan_workspace_ids || []) {
      try{
      signal?.throwIfAborted();
      planReader.identifier(planId,"plan workspace id");
      const planPath = this.paths.plan(workspaceId, planId).metadata;
      const readPlan = async () => {
      let planMetadata = await planReader.readMetadata(this.paths,workspaceId,planId);
      if (!planMetadata) return planReader.diagnostic(workspaceId,planId,{code:"PLAN_METADATA_MISSING",message:"Файл ветки плана отсутствует."});
      if(screen || Number(planMetadata.schema_version)!==2)return planMetadata;
      const technical = technicalWorkspaces.find(item => item.technical_workspace_id === planMetadata.technical_workspace_id);
      if (!planMetadata.lifecycle_repairs?.[REPAIR_VERSION]) {
        if (planMetadata.stale && !planMetadata.stale_reason && technical) {
          const source = await inspectPlanSource(this.paths, workspaceId, planMetadata, technical, sessions.stages?.[`${IDEA_STAGE.TECHNICAL}:${technical.technical_workspace_id}`]);
          if (source.fresh && source.reviewed && await acceptedPlanIntact(this.paths, workspaceId, planMetadata)) {
            planMetadata = {...planMetadata, stale:false, state:"PLAN_READY"};
          }
        }
        planMetadata = {...planMetadata, lifecycle_repairs:{...planMetadata.lifecycle_repairs, [REPAIR_VERSION]:now()}};
        await writeJsonAtomic(planPath, planMetadata);
      }
      if (technical && Number(planMetadata.source_technical_revision) !== Number(technical.workspace_revision) && !planMetadata.stale) {
        planMetadata = stalePlan(planMetadata, technical, now());
        await writeJsonAtomic(planPath, planMetadata);
      }
      return planMetadata;
      };
      const projectedPlan = screen ? await readPlan() : await withLock(`${planPath}.mutation`, readPlan);
      if (projectedPlan) planWorkspaces.push(projectedPlan);
      }catch(error){if(!planReader.localDataError(error))throw error;planWorkspaces.push(planReader.diagnostic(workspaceId,planId,error));}
    }
    if (!screen && (metadata.stale_scopes || []).length) {
      metadata = {...metadata, stale_scopes:[]};
      if (!screen) await writeJsonAtomic(paths.metadata, metadata);
    }
    return {metadata, foundation, viewState, sessions, sourceManifest, materialsManifest, technicalWorkspaces, planWorkspaces};
  }

  async updateFoundation(workspaceId, patch = {}) {
    const paths = this.paths.workspace(workspaceId);
    return withLock(`${paths.foundation}.mutation`, async () => {
      const metadata = await readJson(paths.metadata, null);
      const current = await readJson(paths.foundation, null);
      if (!metadata || !current) throw new Error("Основание идеи недоступно для этого workspace.");
      if (metadata.status === "ARCHIVED") throw new Error("Архивное основание идеи нельзя изменять.");
      if (current.status !== "EDITABLE") throw new Error("Основание идеи уже запускается или завершено.");
      if (Number(patch.expectedFoundationRevision) !== Number(current.revision)) throw new Error("Основание идеи изменилось; обновите рабочее пространство.");
      const next = {...current};
      if (Object.prototype.hasOwnProperty.call(patch, "intentText")) next.intent_text = normalizeIntentText(patch.intentText);
      if (Object.prototype.hasOwnProperty.call(patch, "includeImplementation")) next.include_implementation = Boolean(patch.includeImplementation);
      next.revision = Number(current.revision) + 1;
      next.updated_at = now();
      await writeJsonAtomic(paths.foundation, next);
      return next;
    });
  }

  async mutateFoundationMaterials(workspaceId, {expectedFoundationRevision, add = [], removeId = null} = {}) {
    const paths = this.paths.workspace(workspaceId);
    return withLock(`${paths.foundation}.mutation`, async () => {
      const metadata = await readJson(paths.metadata, null);
      const foundation = await readJson(paths.foundation, null);
      if (!metadata || !foundation) throw new Error("Основание идеи недоступно для этого workspace.");
      if (metadata.status === "ARCHIVED") throw new Error("Архивное основание идеи нельзя изменять.");
      if (foundation.status !== "EDITABLE") throw new Error("Материалы основания уже зафиксированы или запускаются.");
      if (Number(expectedFoundationRevision) !== Number(foundation.revision)) throw new Error("Основание идеи изменилось; обновите рабочее пространство.");
      const manifest = await readJson(paths.materialsManifest, emptyMaterialsManifest());
      const materials = [...(manifest.materials || [])];
      let ids = [...(foundation.material_ids || [])];
      if (removeId) {
        const index = materials.findIndex(item => item.id === String(removeId) && item.role === "FOUNDATION");
        if (index < 0 || !ids.includes(String(removeId))) throw new Error("Материал не принадлежит основанию текущей идеи.");
        materials.splice(index, 1);
        ids = ids.filter(value => value !== String(removeId));
      }
      for (const item of add || []) {
        if (!item?.id || materials.some(existing => existing.id === item.id)) continue;
        materials.push({...item, role:"FOUNDATION", order:ids.length, attached_at:item.attached_at || now()});
        ids.push(item.id);
      }
      materials.forEach(item => { if (item.role === "FOUNDATION") item.order = ids.indexOf(item.id); });
      const nextFoundation = {...foundation, material_ids:ids, revision:Number(foundation.revision) + 1, updated_at:now()};
      await writeJsonAtomic(paths.materialsManifest, {...manifest, schema_version:SCHEMA_VERSION, materials, updated_at:now()});
      await writeJsonAtomic(paths.foundation, nextFoundation);
      return {foundation:nextFoundation, materials};
    });
  }

  async setFoundationLaunchState(workspaceId, {expectedFoundationRevision = null, status, launchId = null, completedAt = null} = {}, {assertCurrent,beforeCommit} = {}) {
    const paths = this.paths.workspace(workspaceId);
    return withLock(`${paths.foundation}.mutation`, async () => {
      const current = await readJson(paths.foundation, null);
      if (!current) throw new Error("Основание идеи не найдено.");
      if (expectedFoundationRevision != null && Number(expectedFoundationRevision) !== Number(current.revision)) throw new Error("Основание идеи изменилось; обновите рабочее пространство.");
      const allowed = current.status === "EDITABLE" && status === "STARTING" || current.status === "STARTING" && ["EDITABLE", "COMPLETED"].includes(status);
      if (!allowed && current.status !== status) throw new Error(`Недопустимый переход основания: ${current.status} → ${status}.`);
      const next = {
        ...current,
        status,
        revision: current.status === status ? current.revision : Number(current.revision) + 1,
        active_launch_id: status === "STARTING" ? launchId : null,
        completed_launch_id: status === "COMPLETED" ? launchId : current.completed_launch_id,
        completed_at: status === "COMPLETED" ? (completedAt || now()) : current.completed_at,
        updated_at: now()
      };
      await writeJsonAtomic(paths.foundation, next, {assertCurrent,beforeCommit});
      return next;
    });
  }

  async recordMaterials(workspaceId, records = [], {stage = null} = {}) {
    const paths = this.paths.workspace(workspaceId);
    return withLock(`${paths.materialsManifest}.mutation`, async () => {
      const current = await readJson(paths.materialsManifest, emptyMaterialsManifest());
      const materials = [...(current.materials || [])];
      for (const item of records || []) {
        if (!item?.id || materials.some(existing => existing.id === item.id)) continue;
        const isProjectReference = item.delivery === "project_path";
        const isLiveReference = isProjectReference || item.delivery === "live_reference";
        const readablePath = isLiveReference ? item.sourcePath : item.stagedPath;
        let contentHash = null;
        try { contentHash = `sha256:${sha256(await fs.readFile(readablePath))}`; } catch (_) {}
        let stat = null;
        try { stat = await fs.stat(readablePath); } catch (_) {}
        materials.push({
          id: item.id,
          name: item.name || "attachment",
          kind: item.kind || "document",
          size: Number(item.size) || 0,
          stage: stage || null,
          delivery: isLiveReference ? "live_reference" : "durable_copy",
          source: isLiveReference ? {
            location: isProjectReference ? "project" : "external",
            path: isProjectReference ? (item.projectRelativePath || item.relativePath || null) : path.resolve(String(item.sourcePath || ""))
          } : null,
          path: isLiveReference ? null : path.relative(paths.root, readablePath).replace(/\\/g, "/"),
          project_relative_path: isProjectReference ? (item.projectRelativePath || item.relativePath || null) : null,
          last_known_size: Number(stat?.size ?? item.size) || 0,
          last_known_modified_ms: Number(stat?.mtimeMs) || null,
          content_hash: contentHash,
          attached_at: now()
        });
      }
      const next = {...current, schema_version: SCHEMA_VERSION, materials, updated_at: now()};
      await writeJsonAtomic(paths.materialsManifest, next);
      return next;
    });
  }

  async readMaterial(workspaceId, {materialId, offset = 0, maxBytes = 65536} = {}, {projectRoot = null} = {}) {
    const workspace = await this.getWorkspace(workspaceId);
    const material = (workspace.materialsManifest.materials || []).find(item => item.id === String(materialId || ""));
    if (!material) throw new Error("Материал не принадлежит текущему Idea Workspace.");
    const workspacePaths = this.paths.workspace(workspaceId);
    let file;
    if (material.delivery === "live_reference") {
      if (material.source?.location === "external") {
        if (!path.isAbsolute(String(material.source.path || ""))) throw new Error("Внешняя ссылка материала повреждена.");
        file = path.resolve(material.source.path);
      } else if (material.source?.location === "project") {
        if (!projectRoot) throw new Error("Подключённый проект недоступен.");
        const relative = normalizeRelative(material.source.path || material.project_relative_path);
        file = path.resolve(projectRoot, ...relative.split("/"));
        if (!inside(projectRoot, file)) throw new Error("Ссылка материала выходит за границы проекта.");
        const [realRoot, realFile] = await Promise.all([fs.realpath(projectRoot), fs.realpath(file)]);
        if (!inside(realRoot, realFile)) throw new Error("Ссылка материала выходит за границы проекта через файловую ссылку.");
        file = realFile;
      } else throw new Error("Источник материала не поддерживается.");
    } else if (material.delivery === "durable_copy" && material.path) {
      const relative = normalizeRelative(material.path);
      file = path.resolve(workspacePaths.root, ...relative.split("/"));
      if (!inside(workspacePaths.root, file)) throw new Error("Путь материала выходит за границы Idea Workspace.");
    } else if (material.delivery === "project_reference" && material.project_relative_path && projectRoot) {
      const relative = normalizeRelative(material.project_relative_path);
      file = path.resolve(projectRoot, ...relative.split("/"));
      if (!inside(projectRoot, file)) throw new Error("Ссылка материала выходит за границы проекта.");
    } else throw new Error("Материал не имеет доступного источника.");

    let stat;
    try { stat = await fs.lstat(file); }
    catch (_) { throw new Error(`Прикреплённый файл недоступен: ${material.name}.`); }
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Прикреплённый материал больше не является обычным файлом.");
    const changed = Number(material.last_known_size ?? material.size) !== Number(stat.size)
      || (material.last_known_modified_ms != null && Math.abs(Number(material.last_known_modified_ms) - Number(stat.mtimeMs)) > 1);
    if (material.kind === "image") return {materialId:material.id,name:material.name,kind:"image",size:stat.size,changed,message:"Изображение передаётся модели как визуальное вложение в ходе, где оно было прикреплено."};
    if (material.kind === "archive") return {materialId:material.id,name:material.name,kind:"archive",size:stat.size,changed,message:"ZIP-архив нельзя читать как текст. Используйте open_idea_archive с этим materialId."};

    const extension = path.extname(material.name || file).toLowerCase();
    let text;
    if (extension === ".pdf") text = String((await pdf(await fs.readFile(file))).text || "");
    else if (extension === ".docx") text = String((await mammoth.extractRawText({path:file})).value || "");
    else if ([".xlsx", ".ods"].includes(extension)) throw new Error("Табличный документ пока нельзя прочитать через Idea Material Reader.");
    else text = await fs.readFile(file, "utf8");
    const buffer = Buffer.from(text, "utf8");
    const start = Math.min(Math.max(0, Number(offset) || 0), buffer.length);
    const length = Math.max(1, Math.min(65536, Number(maxBytes) || 65536));
    const end = Math.min(buffer.length, start + length);
    return {materialId:material.id,name:material.name,kind:material.kind,size:stat.size,changed,offset:start,nextOffset:end,eof:end>=buffer.length,content:buffer.subarray(start,end).toString("utf8")};
  }

  async openArchiveMaterial(workspaceId, {materialId, transactionRoot} = {}) {
    const workspace = await this.getWorkspace(workspaceId);
    const material = (workspace.materialsManifest.materials || []).find(item => item.id === String(materialId || ""));
    if (!material || material.kind !== "archive") throw new Error("ZIP-архив не принадлежит текущему Idea Workspace.");
    if (material.delivery !== "durable_copy" || !material.path) throw new Error("Для ZIP-архива недоступна зафиксированная копия.");
    const workspaceRoot = this.paths.workspace(workspaceId).root;
    const relative = normalizeRelative(material.path);
    const file = path.resolve(workspaceRoot, ...relative.split("/"));
    if (!inside(workspaceRoot, file)) throw new Error("Путь ZIP-архива выходит за границы Idea Workspace.");
    return this.archiveMaterialService.open({archivePath:file,materialId:material.id,materialName:material.name,transactionRoot,expectedHash:material.snapshot_hash || material.content_hash || null});
  }

  async materializeTransactionMaterials(workspaceId, worktree) {
    const workspace = await this.getWorkspace(workspaceId);
    const workspacePaths = this.paths.workspace(workspaceId);
    const materialView = path.join(worktree, ".idea-materials");
    const sourceById = new Map((workspace.materialsManifest.materials || []).map(item => [item.id, item]));
    const materialManifest = {...workspace.materialsManifest, materials: (workspace.materialsManifest.materials || []).map(item => ({
      ...item,
      source: item.source ? {location:item.source.location} : null,
      path: item.path ? `.idea-materials/${path.basename(item.path)}` : null
    }))};
    await fs.mkdir(materialView, {recursive: true});
    await writeJsonAtomic(path.join(materialView, "ATTACHMENTS_MANIFEST.json"), materialManifest);
    for (const item of materialManifest.materials) {
      const sourceItem = sourceById.get(item.id);
      if (!item.path || sourceItem?.delivery !== "durable_copy" || !sourceItem.path) continue;
      const source = path.join(workspacePaths.root, ...sourceItem.path.split("/"));
      const destination = path.join(worktree, ...item.path.split("/"));
      await fs.copyFile(source, destination);
    }
  }

  async updateMetadata(workspaceId, patch, {expectedSettingsRevision,assertCurrent}={}) {
    const paths = this.paths.workspace(workspaceId);
    return withLock(`${paths.metadata}.mutation`, async () => {
      const current = await readJson(paths.metadata, null);
      if (!current) throw new Error(`Idea Architect workspace not found: ${workspaceId}`);
      const settingsRevision=assertSettingsRevision(current,expectedSettingsRevision);
      if (typeof patch === "function") patch = await patch(current);
      const next = {...current, ...patch, idea_workspace_id: current.idea_workspace_id, subject: current.subject, updated_at: now()};
      if (patch.autonomy_mode) next.autonomy_mode = autonomyValue(patch.autonomy_mode);
      if (patch.access_mode) next.access_mode = accessValue(patch.access_mode);
      if (patch.current_stage && !DISPLAY_STAGE_ORDER.includes(patch.current_stage)) throw new Error(`Unknown stage: ${patch.current_stage}`);
      if(['autonomy_mode','access_mode'].some(key=>Object.hasOwn(patch,key)&&patch[key]!==current[key]))next.settings_revision=settingsRevision+1;
      await writeJsonAtomic(paths.metadata, next, {assertCurrent});
      await this.mutateIndex(index => {
        index.workspaces = index.workspaces.map(item => item.idea_workspace_id === workspaceId ? {...item, title: next.title, based_on: next.based_on, current_stage: next.current_stage, idea_readiness: next.idea_readiness, status: next.status, milestones: next.milestones || item.milestones || {}, updated_at: next.updated_at} : item);
        return index;
      }, {assertCurrent});
      return next;
    });
  }

  async updateViewState(workspaceId, patch) {
    const paths = this.paths.workspace(workspaceId);
    return withLock(`${paths.viewState}.mutation`, async () => {
      const current = await readJson(paths.viewState, {});
      const next = {...current, ...patch, schema_version: SCHEMA_VERSION, updated_at: now()};
      await writeJsonAtomic(paths.viewState, next);
      return next;
    });
  }

  async syncSubjectSnapshot(workspaceId, sourceSnapshot) {
    const paths = this.paths.workspace(workspaceId);
    const workspace = await this.getWorkspace(workspaceId);
    const digest = `sha256:${sha256(JSON.stringify(sourceSnapshot || {}))}`;
    if (digest === workspace.metadata.subject_snapshot_hash) return workspace.metadata;
    const nextRevision = Number(workspace.metadata.idea_revision || 1) + 1;
    const nextGeneration = Math.max(generationNumber(workspace.metadata.contract_generation), generationNumber(workspace.metadata.idea_generation)) + 1;
    await writeJsonAtomic(paths.sourceManifest, {...workspace.sourceManifest, captured_at: now(), canvas_revision: sourceSnapshot?.revision || null, capsule_ids: sourceSnapshot?.capsuleIds || [], subject_snapshot_hash: digest, snapshot: sourceSnapshot || null});
    return this.updateMetadata(workspaceId, {
      idea_revision: nextRevision,
      contract_generation: nextGeneration,
      idea_generation: nextGeneration,
      subject_snapshot_hash: digest,
      idea_readiness: "IDEA_IN_PROGRESS",
      latest_successful_idea_result: null
    });
  }

  async updateStageSession(workspaceId, key, patch, {assertCurrent, beforeCommit} = {}) {
    const paths = this.paths.workspace(workspaceId);
    return withLock(`${paths.sessions}.mutation`, async () => {
      const current = await readJson(paths.sessions, {schema_version: SCHEMA_VERSION, stages: {}});
      const stages = {...(current.stages || {})};
      stages[key] = {...(stages[key] || {}), ...patch, updated_at: now()};
      const next = {...current, stages, updated_at: now()};
      await writeJsonAtomic(paths.sessions, next, {assertCurrent, beforeCommit: beforeCommit ? () => beforeCommit(current) : undefined});
      return stages[key];
    });
  }

  async recordOperation(workspaceId, operation, mutate = null, {assertCurrent} = {}) {
    const paths = this.paths.workspace(workspaceId);
    const operationId = safeId(operation?.operation_id || id("op"), "operation id");
    for(const input of [operation])if(input&&(input.idea_workspace_id!==undefined&&input.idea_workspace_id!==workspaceId||input.project_id!==undefined&&input.project_id!==this.projectId))throw Object.assign(Error("Native Idea operation belongs to another workspace/project."),{code:"TARGET_MISMATCH"});
    const file = path.join(paths.journal, "operations", `${operationId}.json`);
    return withLock(`${file}.mutation`, async () => {
      const previous = await readJson(file, null);
      const changes=typeof mutate==="function"?await mutate(previous||{}):{};
      if(changes&&(changes.idea_workspace_id!==undefined&&changes.idea_workspace_id!==workspaceId||changes.project_id!==undefined&&changes.project_id!==this.projectId))throw Object.assign(Error("Native Idea operation mutation changes its owner."),{code:"TARGET_MISMATCH"});
      if(previous&&(previous.idea_workspace_id!==undefined&&previous.idea_workspace_id!==workspaceId||previous.project_id!==undefined&&previous.project_id!==this.projectId))throw Object.assign(Error("Saved native Idea operation has another owner."),{code:"TARGET_MISMATCH"});
      const entry = {...(previous || {}),...operation,...changes,schema_version:SCHEMA_VERSION,operation_id:operationId,idea_workspace_id:workspaceId,project_id:this.projectId,created_at:previous?.created_at || operation?.created_at || operation?.started_at || now(),updated_at:now()};
      if(previous?.native_execution_checkpoint&&!Object.prototype.hasOwnProperty.call(changes,'native_execution_checkpoint'))entry.native_execution_checkpoint=previous.native_execution_checkpoint;
      if(previous?.general_execution_control&&!Object.prototype.hasOwnProperty.call(changes,'general_execution_control')){
        for(const key of ['general_execution_control','general_execution_receipts','execution_stop_proof_required'])if(!Object.prototype.hasOwnProperty.call(changes,key))entry[key]=previous[key];
        if(operation.general_execution_control&&operation.general_execution_control.revision<previous.general_execution_control.revision&&!Object.prototype.hasOwnProperty.call(changes,'control_intent')){entry.control_intent=previous.control_intent;entry.control_reason=previous.control_reason;}
      }
      await writeJsonAtomic(file, entry, {assertCurrent});
      return entry;
    });
  }

  async listOperations(workspaceId) {
    const directory = path.join(this.paths.workspace(workspaceId).journal,"operations");
    const files = await fs.readdir(directory).catch(error => error?.code === "ENOENT" ? [] : Promise.reject(error));
    const latest = new Map();
    for (const name of files.filter(value => value.toLowerCase().endsWith(".json"))) {
      let value;
      try{value=await readJson(path.join(directory,name),null);}catch(error){
        if(!(error instanceof SyntaxError))throw error;
        value={operation_id:path.basename(name,path.extname(name)),operation_kind:"DAMAGED_OPERATION",status:"DAMAGED",last_error:{code:"OPERATION_JSON_INVALID",message:"Сохранённая запись операции повреждена; исходный файл и рабочие данные сохранены.",document:name}};
      }
      if(value?.operation_kind==="PLAN_CHAIN"){
        try{
          planReader.identifier(value.plan_workspace_id,"plan workspace id");
          if(value.idea_workspace_id!==workspaceId||!value.operation_id||typeof value.status!=="string")throw new Error("Неверный владелец или статус checkpoint плана.");
        }catch(error){value={operation_id:path.basename(name,path.extname(name)),operation_kind:"DAMAGED_OPERATION",status:"DAMAGED",last_error:{code:"PLAN_CHECKPOINT_INVALID",message:error.message,document:name}};}
      }
      if (!value?.operation_id) continue;
      const previous = latest.get(value.operation_id);
      const timestamp = value.updated_at || value.recorded_at || value.completed_at || value.started_at || "";
      const previousTimestamp = previous?.updated_at || previous?.recorded_at || previous?.completed_at || previous?.started_at || "";
      if (!previous || String(timestamp) >= String(previousTimestamp)) latest.set(value.operation_id,value);
    }
    return [...latest.values()].sort((left,right) => String(right.updated_at || right.created_at || "").localeCompare(String(left.updated_at || left.created_at || "")));
  }

  async getOperation(workspaceId, operationId) {
    safeId(operationId,"operation id");
    const direct = await readJson(path.join(this.paths.workspace(workspaceId).journal,"operations",`${operationId}.json`),null);
    if (direct) return direct;
    return (await this.listOperations(workspaceId)).find(operation => operation.operation_id === operationId) || null;
  }

  async pendingOperation(workspaceId, kinds = null) {
    const allowed = kinds ? new Set(Array.isArray(kinds) ? kinds : [kinds]) : null;
    return (await this.listOperations(workspaceId)).find(operation => ACTIVE_OPERATION_STATUSES.has(operation.status) && (!allowed || allowed.has(operation.operation_kind))) || null;
  }

  async getTransaction(workspaceId, transactionId) {
    safeId(transactionId,"transaction id");
    return readJson(path.join(this.paths.workspace(workspaceId).transactions,transactionId,"TRANSACTION.json"),null);
  }

  async updateTechnicalMetadata(workspaceId, technicalWorkspaceId, patch, {expectedSettingsRevision,assertCurrent}={}) {
    const technicalPaths = this.paths.technical(workspaceId, technicalWorkspaceId);
    return withLock(`${technicalPaths.metadata}.mutation`, async () => {
      const current = await readJson(technicalPaths.metadata, null);
      if (!current) throw new Error(`Technical Workspace not found: ${technicalWorkspaceId}`);
      const settingsRevision=assertSettingsRevision(current,expectedSettingsRevision);
      if (typeof patch === "function") patch = await patch(current);
      if (Object.prototype.hasOwnProperty.call(patch || {}, "depth") || Object.prototype.hasOwnProperty.call(patch || {}, "depth_mode")) {
        throw new Error("Technical Workspace depth is no longer supported.");
      }
      const next = {...current, ...patch, technical_workspace_id: current.technical_workspace_id, idea_workspace_id: current.idea_workspace_id || workspaceId, updated_at: now()};
      if (patch.autonomy_mode) next.autonomy_mode = autonomyValue(patch.autonomy_mode);
      if(Object.hasOwn(patch,'autonomy_mode')&&patch.autonomy_mode!==current.autonomy_mode)next.settings_revision=settingsRevision+1;
      await writeJsonAtomic(technicalPaths.metadata, next, {assertCurrent});
      return next;
    });
  }

  async createTechnicalWorkspace(workspaceId, payload = {}, options = {}) {
    if(options.creation)return require('./workspace-creation').createTechnical(this,workspaceId,payload,options);
    return this.initializeTechnicalWorkspace(workspaceId,payload,options);
  }

  async initializeTechnicalWorkspace(workspaceId, payload = {}, {technicalWorkspaceId:ownedId=null,createdAt:ownedCreatedAt=null,creation=null,assertCurrent,writeJson=writeJsonAtomic,writeText=writeAtomic,onInitialized=null} = {}) {
    assertCurrent?.();
    const forbidden = ["depth", "depthMode", "depth_mode", "sourceType", "source_type", "sourceText", "source_text"];
    if (forbidden.some(key => Object.prototype.hasOwnProperty.call(payload, key))) throw new Error("Technical Workspace is created for the whole finalized idea without depth or task settings.");
    const {autonomyMode = null, expectedIdeaRevision = null, activate = true} = payload;
    const workspace = await this.getWorkspace(workspaceId);
    if (expectedIdeaRevision != null && Number(expectedIdeaRevision) !== Number(workspace.metadata.idea_revision)) throw new Error("Idea revision changed; reload before creating a Technical Workspace.");
    const sourceIdea = workspace.metadata.latest_successful_idea_result;
    const ideaSession = workspace.sessions.stages?.[`${IDEA_STAGE.IDEA}:idea`] || {};
    if (!sourceIdea
      || workspace.metadata.idea_readiness !== "IDEA_READY"
      || Number(sourceIdea.idea_revision) !== Number(workspace.metadata.idea_revision)
      || ideaSession.last_outcome !== "READY_TO_TRANSITION"
      || Number(ideaSession.last_revision) !== Number(workspace.metadata.idea_revision)) {
      throw new Error("Сначала завершите проверку текущей ревизии идеи.");
    }
    const technicalWorkspaceId = ownedId ? safeId(ownedId) : id("tech");
    const technicalStorageKey = await this.registerTechnicalStorage(workspaceId, technicalWorkspaceId, {assertCurrent});
    const paths = this.paths.technical(workspaceId, technicalWorkspaceId);
    const createdAt = ownedCreatedAt || now();
    const metadata = {
      schema_version: SCHEMA_VERSION,
      technical_workspace_id: technicalWorkspaceId,
      storage_key: technicalStorageKey,
      idea_workspace_id: workspaceId,
      subject: workspace.metadata.subject,
      title: title(null, ownedId?'Техническая проработка':`Техническая проработка${workspace.technicalWorkspaces.length ? ` ${workspace.technicalWorkspaces.length + 1}` : ""}`),
      autonomy_mode: autonomyValue(autonomyMode || workspace.metadata.autonomy_mode),
      prompt_set_version: workspace.metadata.prompt_set_version,
      revision: 1,
      workspace_revision: 1,
      source_idea: {
        idea_check_id: sourceIdea.check_id,
        idea_revision: sourceIdea.idea_revision,
        artifact_hash: sourceIdea.artifact_hash,
        subject_snapshot_hash: workspace.metadata.subject_snapshot_hash,
        generation: generationNumber(workspace.metadata.idea_generation)
      },
      current_stage: IDEA_STAGE.TECHNICAL,
      generation: generationNumber(workspace.metadata.idea_generation),
      readiness: "TECHNICAL_IN_PROGRESS",
      latest_successful_technical_result: null,
      plan_workspace_ids:[],
      stale: false,
      status: activate ? "ACTIVE" : "INITIALIZING",
      archived_at: null,
      created_at: createdAt,
      updated_at: createdAt,
      ...(creation?{assistant_creation:creation}:{})
    };
    await fs.mkdir(paths.root, {recursive: true});
    await writeJson(paths.metadata, metadata, {assertCurrent});
    const checkedIdea = await readText(path.join(this.paths.workspace(workspaceId).idea, "IDEA.md"), "");
    if (`sha256:${sha256(checkedIdea)}` !== sourceIdea.artifact_hash) throw new Error("Проверенная IDEA.md изменилась. Повторите проверку идеи.");
    for (const [relative, content] of Object.entries(defaultTechnicalDocuments(workspace.metadata.subject.title, checkedIdea, require("./stage-instruction-parts").selection(workspace.metadata)))) {
      await writeText(path.join(paths.root, ...relative.split("/")), content, {assertCurrent});
    }
    await this.updateMetadata(workspaceId, {
      technical_workspace_ids: [...new Set([...workspace.metadata.technical_workspace_ids, technicalWorkspaceId])],
      ...(activate ? {active_technical_workspace_id: technicalWorkspaceId, current_stage: IDEA_STAGE.TECHNICAL} : {})
    }, {assertCurrent});
    await onInitialized?.();
    return metadata;
  }

  async createImplementationPackage(workspaceId, source = {}) {
    const request = typeof source === "string" ? {stage:IDEA_STAGE.TECHNICAL,technicalWorkspaceId:source} : {...(source || {})};
    const stage = request.stage || IDEA_STAGE.TECHNICAL;
    if (![IDEA_STAGE.IDEA, IDEA_STAGE.TECHNICAL].includes(stage)) throw new Error("Внедрение доступно только для проверенной идеи или технической проработки.");
    const workspace = await this.getWorkspace(workspaceId);
    const technicalWorkspaceId = stage === IDEA_STAGE.TECHNICAL ? (request.technicalWorkspaceId || workspace.metadata.active_technical_workspace_id) : null;
    const technical = technicalWorkspaceId ? workspace.technicalWorkspaces.find(item => item.technical_workspace_id === technicalWorkspaceId) : null;
    if (stage === IDEA_STAGE.TECHNICAL && !technical) throw new Error("Техническая проработка не найдена.");

    const revision = stage === IDEA_STAGE.TECHNICAL
      ? Number(technical.workspace_revision || technical.revision || 0)
      : Number(workspace.metadata.idea_revision || 0);
    let result = stage === IDEA_STAGE.TECHNICAL
      ? technical.latest_successful_technical_result
      : workspace.metadata.latest_successful_idea_result;
    const session = workspace.sessions.stages?.[`${stage}:${technicalWorkspaceId || "idea"}`] || {};
    const sourceRoot = stage === IDEA_STAGE.TECHNICAL ? this.paths.technical(workspaceId, technicalWorkspaceId).root : this.paths.workspace(workspaceId).idea;
    const canonicalPath = stagePrimary(stage);
    const canonicalContent = await readText(path.join(sourceRoot, ...canonicalPath.split("/")), "");
    const canonicalHash = `sha256:${sha256(canonicalContent)}`;
    // Workspaces checked before latest_successful_idea_result was introduced still
    // carry an authoritative READY session for the exact current revision.
    if (!result && stage === IDEA_STAGE.IDEA && workspace.metadata.idea_readiness === "IDEA_READY" && session.last_outcome === "READY_TO_TRANSITION" && Number(session.last_revision) === revision) {
      result = {check_id:`idea-check-legacy-${revision}`,idea_revision:revision,artifact_path:canonicalPath,artifact_hash:canonicalHash};
    }
    const checkId = result?.check_id || null;
    const resultRevision = stage === IDEA_STAGE.TECHNICAL ? result?.workspace_revision
      : result?.idea_revision;
    const invalidTechnical = stage === IDEA_STAGE.TECHNICAL && (technical.stale || technical.readiness !== "TECHNICAL_READY" || Number(result?.generation || technical.generation || 0) !== Number(technical.generation || 0));
    if (invalidTechnical || !result || Number(resultRevision) !== revision || session.last_outcome !== "READY_TO_TRANSITION" || Number(session.last_revision) !== revision) {
      throw new Error("Сначала успешно проверьте текущую ревизию этой фазы.");
    }

    if (!canonicalContent.trim() || canonicalHash !== result.artifact_hash) throw new Error("Проверенный документ фазы изменился. Повторите проверку этапа.");

    const sourceDocuments = stage === IDEA_STAGE.TECHNICAL
      ? await withLock(`${this.paths.workspace(workspaceId).metadata}.mutation`, async () => {
        const current = await readJson(this.paths.technical(workspaceId, technicalWorkspaceId).metadata, null);
        if (!current || Number(current.workspace_revision) !== revision || current.readiness !== "TECHNICAL_READY"
            || current.latest_successful_technical_result?.check_id !== checkId) {
          throw new Error("Техническая проработка изменилась. Откройте её заново.");
        }
        const documents = await readDeliveryDocuments(sourceRoot, {validate:true});
        assertReviewedDocuments(current.latest_successful_technical_result, documents);
        return documents;
      })
      : null;

    const sourceIdentity = technicalWorkspaceId || stage.toLowerCase();
    const packagePolicy = stage === IDEA_STAGE.TECHNICAL ? IMPLEMENTATION_PACKAGE_POLICY_VERSION : IDEA_IMPLEMENTATION_PACKAGE_POLICY_VERSION;
    const packageIdentity = `${packagePolicy}|${stage}|${sourceIdentity}|${checkId || "check"}|${revision}|${canonicalHash}`;
    const packageId = `impl-${sha256(sourceDocuments ? `${packageIdentity}|${JSON.stringify(reviewedDocuments(sourceDocuments))}` : packageIdentity).slice(0, 20)}`;
    const packageStorageKey = stage === IDEA_STAGE.TECHNICAL ? await this.registerPackageStorage(workspaceId, technicalWorkspaceId, packageId) : packageId;
    const packagePaths = stage === IDEA_STAGE.TECHNICAL
      ? this.paths.implementationPackage(workspaceId, technicalWorkspaceId, packageId)
      : this.paths.stageImplementationPackage(workspaceId, stage, packageId);
    const packageRoot = packagePaths.root;
    const manifestPath = packagePaths.manifest;
    const existing = await readJson(manifestPath, null);
    if (existing?.package_id === packageId) return {...existing, package_root:packageRoot, manifest_path:manifestPath};

    const sourceFiles = sourceDocuments || (await walkFiles(sourceRoot)).filter(file => {
      const relative = path.relative(sourceRoot, file).replace(/\\/g, "/");
      const allowed=["IDEA.md","DECISIONS.md"].includes(relative);
      return /\.md$/i.test(relative) && relative.toLowerCase() !== "agents.md" && allowed;
    });
    if (!sourceFiles.some(file => typeof file === "string" ? path.relative(sourceRoot, file).replace(/\\/g, "/") === canonicalPath : file.relative_path === canonicalPath)) throw new Error("Главный проверенный документ фазы отсутствует.");

    const temporaryRoot = `${packageRoot}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    const documentDirectory = "documents";
    const documentRoot = path.join(temporaryRoot, documentDirectory);
    const documents = [];
    await fs.mkdir(documentRoot, {recursive:true});
    try {
      for (const sourceFile of sourceFiles) {
        const relativePath = typeof sourceFile === "string" ? normalizeRelative(path.relative(sourceRoot, sourceFile).replace(/\\/g, "/")) : sourceFile.relative_path;
        const content = typeof sourceFile === "string" ? await fs.readFile(sourceFile) : sourceFile.content;
        await writeAtomic(path.join(documentRoot, ...relativePath.split("/")), content);
        documents.push({
          relative_path: relativePath,
          title: path.basename(relativePath, path.extname(relativePath)).replace(/[_-]+/g, " "),
          purpose: implementationDocumentPurpose(relativePath, stage),
          size: content.length,
          content_hash: `sha256:${sha256(content)}`,
          canonical: relativePath === canonicalPath
        });
      }
      documents.sort((left, right) => Number(right.canonical) - Number(left.canonical) || left.relative_path.localeCompare(right.relative_path, "ru"));
      const manifest = {
        schema_version: 1,
        document_policy: packagePolicy,
        package_id: packageId,
        storage_layout:this.paths.compact ? 2 : 1,
        storage_key:packageStorageKey,
        workspace_storage_key:this.paths.workspaceStorageKey(workspaceId),
        source_storage_key:stage === IDEA_STAGE.TECHNICAL ? this.paths.technicalStorageKey(workspaceId, technicalWorkspaceId) : packagePaths.sourceStorageKey,
        technical_storage_key:stage === IDEA_STAGE.TECHNICAL ? this.paths.technicalStorageKey(workspaceId, technicalWorkspaceId) : null,
        documents_directory:documentDirectory,
        idea_workspace_id: workspaceId,
        source_stage:stage,
        source_revision:revision,
        technical_workspace_id: technicalWorkspaceId,
        technical_revision: stage === IDEA_STAGE.TECHNICAL ? revision : null,
        generation: stage === IDEA_STAGE.TECHNICAL ? Number(technical.generation || 0) : Number(workspace.metadata.idea_generation || 0),
        check_id: checkId,
        source_idea_hash: result.source_idea_hash || technical?.source_idea?.artifact_hash || (stage === IDEA_STAGE.IDEA ? canonicalHash : null),
        canonical_document: canonicalPath,
        canonical_hash: canonicalHash,
        created_at: now(),
        documents
      };
      await writeJsonAtomic(path.join(temporaryRoot, "MANIFEST.json"), manifest);
      await fs.mkdir(path.dirname(packageRoot), {recursive:true});
      try { await fs.rename(temporaryRoot, packageRoot); }
      catch (error) {
        if (error?.code !== "EEXIST" && error?.code !== "ENOTEMPTY") throw error;
        await fs.rm(temporaryRoot, {recursive:true, force:true});
      }
      const packages = [...(stage === IDEA_STAGE.TECHNICAL ? (technical.implementation_packages || []) : (workspace.metadata.implementation_packages || []))];
      if (!packages.some(item => item.package_id === packageId)) {
        packages.push({package_id:packageId,storage_key:packageStorageKey,source_stage:stage,source_revision:revision,check_id:checkId,technical_workspace_id:technicalWorkspaceId,technical_revision:stage === IDEA_STAGE.TECHNICAL ? revision : null,generation:manifest.generation,created_at:manifest.created_at,chat_thread_ids:[],implementation_sessions:[]});
        if (stage === IDEA_STAGE.TECHNICAL) await this.updateTechnicalMetadata(workspaceId, technicalWorkspaceId, {implementation_packages:packages});
        else await this.updateMetadata(workspaceId, {implementation_packages:packages});
      }
      return {...manifest, package_root:packageRoot, manifest_path:manifestPath};
    } catch (error) {
      await fs.rm(temporaryRoot, {recursive:true, force:true}).catch(() => {});
      throw error;
    }
  }

  async linkImplementationChat(workspaceId, source, packageId, threadId) {
    return this.linkImplementationDestination(workspaceId, source, packageId, null, {kind:"chat",id:threadId});
  }

  async registerImplementationSession(workspaceId, source, packageId, implementationSessionId) {
    return this.linkImplementationDestination(workspaceId, source, packageId, implementationSessionId, null);
  }

  async linkImplementationSessionChat(workspaceId, source, packageId, implementationSessionId, threadId) {
    return this.linkImplementationDestination(workspaceId, source, packageId, implementationSessionId, {kind:"chat",id:threadId});
  }

  async linkImplementationTask(workspaceId, source, packageId, implementationSessionId, taskId) {
    return this.linkImplementationDestination(workspaceId, source, packageId, implementationSessionId, {kind:"managed_task",id:taskId});
  }

  async linkImplementationDestination(workspaceId, source, packageId, implementationSessionId, destination = null) {
    const request = typeof source === "string" ? {stage:IDEA_STAGE.TECHNICAL,technicalWorkspaceId:source} : {...(source || {})};
    const stage = request.stage || IDEA_STAGE.TECHNICAL;
    const technicalWorkspaceId = request.technicalWorkspaceId || null;
    const sessionId = String(implementationSessionId || "").trim() || null;
    const destinationId = String(destination?.id || "").trim() || null;
    const changedAt = now();
    const workspace = await this.getWorkspace(workspaceId);
    const technical = technicalWorkspaceId ? workspace.technicalWorkspaces.find(item => item.technical_workspace_id === technicalWorkspaceId) : null;
    if (stage === IDEA_STAGE.TECHNICAL && !technical) throw new Error("Техническая проработка не найдена.");
    const packages = (stage === IDEA_STAGE.TECHNICAL ? (technical.implementation_packages || []) : (workspace.metadata.implementation_packages || [])).map(item => {
      if (item.package_id !== packageId) return item;
      const threadIds = destination?.kind === "chat"
        ? [...new Set([...(item.chat_thread_ids || []), destinationId].filter(Boolean))]
        : [...(item.chat_thread_ids || [])];
      const sessions = (item.implementation_sessions || []).map(value => ({...value}));
      if (sessionId) {
        let session = sessions.find(value => value.implementation_session_id === sessionId);
        if (!session) {
          session = {implementation_session_id:sessionId,created_at:changedAt,updated_at:changedAt,chat_thread_id:null,managed_task_id:null,last_destination:null};
          sessions.push(session);
        }
        session.updated_at = changedAt;
        if (destination?.kind === "chat" && destinationId) {
          session.chat_thread_id = destinationId;
          session.last_destination = "chat";
        }
        if (destination?.kind === "managed_task" && destinationId) {
          session.managed_task_id = destinationId;
          session.last_destination = "managed_task";
        }
      }
      return {...item, chat_thread_ids:threadIds, implementation_sessions:sessions};
    });
    if (!packages.some(item => item.package_id === packageId)) throw new Error("Пакет реализации не найден.");
    return stage === IDEA_STAGE.TECHNICAL
      ? this.updateTechnicalMetadata(workspaceId, technicalWorkspaceId, {implementation_packages:packages})
      : this.updateMetadata(workspaceId, {implementation_packages:packages});
  }

  async discardInitializingTechnicalWorkspace(workspaceId, technicalWorkspaceId) {
    const workspace = await this.getWorkspace(workspaceId);
    const technical = workspace.technicalWorkspaces.find(item => item.technical_workspace_id === technicalWorkspaceId);
    if (!technical || technical.status !== "INITIALIZING") return false;
    const ids = (workspace.metadata.technical_workspace_ids || []).filter(item => item !== technicalWorkspaceId);
    await this.updateMetadata(workspaceId, {
      technical_workspace_ids: ids,
      active_technical_workspace_id: workspace.metadata.active_technical_workspace_id === technicalWorkspaceId ? null : workspace.metadata.active_technical_workspace_id,
      stale_scopes: (workspace.metadata.stale_scopes || []).filter(item => item !== technicalWorkspaceId)
    });
    await fs.rm(this.paths.technical(workspaceId, technicalWorkspaceId).root, {recursive:true, force:true});
    return true;
  }

  async selectTechnicalWorkspace(workspaceId, technicalWorkspaceId) {
    const workspace = await this.getWorkspace(workspaceId);
    safeId(technicalWorkspaceId, "technical workspace id");
    if (!workspace.metadata.technical_workspace_ids.includes(technicalWorkspaceId)) throw new Error("Technical workspace does not belong to this idea.");
    return this.updateMetadata(workspaceId, {active_technical_workspace_id: technicalWorkspaceId});
  }

  scopeRoot(workspaceId, stage, technicalWorkspaceId = null) {
    const scope = stageScope(stage);
    return scope === "technical" ? this.paths.technical(workspaceId, technicalWorkspaceId).root : this.paths.workspace(workspaceId).idea;
  }

  async listDocuments(workspaceId, {technicalWorkspaceId = null, includeRevisionContent = true, preloadedWorkspace = null, signal} = {}) {
    const workspace = preloadedWorkspace || await this.getWorkspace(workspaceId);
    const documents = [];
    const historyListings=new Map(),revisionListings=new Map();
    const directories=async root=>{
      if(!historyListings.has(root))historyListings.set(root,fs.readdir(root,{withFileTypes:true}).then(items=>items.filter(item=>item.isDirectory()).map(item=>item.name).sort().reverse()).catch(error=>{if(error.code==='ENOENT')return [];throw error;}));
      return historyListings.get(root);
    };
    const revisionExists=async file=>{
      const directory=path.dirname(file),key=name=>process.platform==='win32'?name.toLowerCase():name;
      if(!revisionListings.has(directory))revisionListings.set(directory,fs.readdir(directory).then(names=>new Set(names.map(key))).catch(error=>{if(error.code==='ENOENT')return new Set();throw error;}));
      return (await revisionListings.get(directory)).has(key(path.basename(file)));
    };
    const collect = async (scope, root, revision, auxiliaryRevisions = {}) => {
      for (const file of await walkFiles(root)) {
        signal?.throwIfAborted();
        const relativePath = path.relative(root, file).replace(/\\/g, "/");
        if (["IDEA_WORKSPACE.json", "VIEW_STATE.json", "STAGE_SESSIONS.json", "WORKSPACE.json", "SOURCE_MANIFEST.json"].includes(path.basename(file))) continue;
        const content = await readText(file, "");
        const displayTitle = scope === "source" && relativePath === "CAPSULE_PROJECTION.md" ? "Относящееся к капсуле" : scope === "source" && relativePath === "GROUP_DOCUMENT.md" ? "Полный документ группы" : relativePath.split("/").pop().replace(/\.md$/i, "").replace(/[_-]+/g, " ");
        const ideaDocument = scope === "idea" && stageAllows(IDEA_STAGE.IDEA, relativePath);
        const changeKind = ideaDocument ? documentChangeKind(IDEA_STAGE.IDEA, relativePath) : "managed";
        const documentRevision = changeKind === "auxiliary"
          ? Number(auxiliaryRevisions[auxiliaryRevisionKey(relativePath)] || 1)
          : revision;
        documents.push({scope, readOnly: scope === "source", technicalWorkspaceId: scope === "technical" ? technicalWorkspaceId : null, relativePath, title: displayTitle, content, sha256: sha256(content), revision: documentRevision, revisions: [{revision: documentRevision, content, sha256: sha256(content), current: true}]});
      }
    };
    await collect("idea", this.paths.workspace(workspaceId).idea, workspace.metadata.idea_revision, workspace.metadata.auxiliary_document_revisions || {});
    await collect("source", this.paths.workspace(workspaceId).source, workspace.metadata.idea_revision);
    const selected = technicalWorkspaceId || workspace.metadata.active_technical_workspace_id;
    if (selected) {
      const technical = workspace.technicalWorkspaces.find(item => item.technical_workspace_id === selected);
      if (technical) await collect("technical", this.paths.technical(workspaceId, selected).root, technical.revision);
    }
    for (const document of documents) {
      signal?.throwIfAborted();
      const auxiliaryDocument = document.scope === "idea" && stageAllows(IDEA_STAGE.IDEA, document.relativePath) && documentChangeKind(IDEA_STAGE.IDEA, document.relativePath) === "auxiliary";
      const historyRoot = document.scope === "technical"
        ? path.join(this.paths.workspace(workspaceId).revisions, "technical", this.paths.technicalStorageKey(workspaceId,selected))
        : auxiliaryDocument
          ? auxiliaryArchiveBase(this.paths.workspace(workspaceId), document.relativePath)
          : path.join(this.paths.workspace(workspaceId).revisions, "idea");
      const revisionDirectories = await directories(historyRoot);
      for (const directory of revisionDirectories) {
        signal?.throwIfAborted();
        const revision = Number(directory);
        if (!Number.isInteger(revision)) continue;
        if (!includeRevisionContent) {
          const revisionFile = path.join(historyRoot, directory, ...document.relativePath.split("/"));
          if(!await revisionExists(revisionFile))continue;
          document.revisions.push({revision, content:null, sha256:null, current:false, deferred:true});
          continue;
        }
        const content = await readText(path.join(historyRoot, directory, ...document.relativePath.split("/")), null);
        if (content === null) continue;
        document.revisions.push({revision, content, sha256: sha256(content), current: false});
      }
    }
    return documents;
  }

  async readDocumentRevision(workspaceId, {scope = "idea", technicalWorkspaceId = null, relativePath, revision} = {}) {
    const workspace = await this.getWorkspace(workspaceId);
    const normalizedScope = scope === "technical" ? "technical" : scope === "source" ? "source" : "idea";
    const relative = normalizeRelative(relativePath);
    const revisionNumber = Number(revision);
    if (!Number.isInteger(revisionNumber) || revisionNumber < 0) throw new Error("Invalid Idea Architect document revision.");
    const selected = technicalWorkspaceId || workspace.metadata.active_technical_workspace_id;
    const currentRevision = normalizedScope === "technical"
      ? Number(workspace.technicalWorkspaces.find(item => item.technical_workspace_id === selected)?.revision)
      : Number(workspace.metadata.idea_revision);
    if (revisionNumber === currentRevision) {
      const file = normalizedScope === "source"
        ? path.resolve(this.paths.workspace(workspaceId).source, ...relative.split("/"))
        : this.paths.resolveDocument(workspaceId, normalizedScope, relative, selected);
      const base = normalizedScope === "source" ? this.paths.workspace(workspaceId).source : path.dirname(this.paths.resolveDocument(workspaceId, normalizedScope, relative, selected));
      if (normalizedScope === "source" && !inside(base, file)) throw new Error("Idea Architect revision path escapes workspace.");
      const content = await readText(file, null);
      if (content === null) throw new Error("Idea Architect document revision was not found.");
      return {revision:revisionNumber, content, sha256:sha256(content), current:true};
    }
    const workspacePaths = this.paths.workspace(workspaceId);
    const auxiliaryDocument = normalizedScope === "idea" && stageAllows(IDEA_STAGE.IDEA, relative) && documentChangeKind(IDEA_STAGE.IDEA, relative) === "auxiliary";
    const historyRoot = normalizedScope === "technical"
      ? path.join(workspacePaths.revisions, "technical", this.paths.technicalStorageKey(workspaceId, selected))
      : auxiliaryDocument
        ? auxiliaryArchiveBase(workspacePaths, relative)
        : path.join(workspacePaths.revisions, "idea");
    const file = path.resolve(historyRoot, String(revisionNumber).padStart(5, "0"), ...relative.split("/"));
    if (!inside(historyRoot, file)) throw new Error("Idea Architect revision path escapes workspace.");
    const content = await readText(file, null);
    if (content === null) throw new Error("Idea Architect document revision was not found.");
    return {revision:revisionNumber, content, sha256:sha256(content), current:false};
  }

  async prepareTransaction(workspaceId, stage, {technicalWorkspaceId = null, kind = "WORK", expectedRevision = null, forceRevision = false, transactionId: requestedTransactionId = null, assertCurrent = undefined} = {}) {
    await require("./deletion-fence").assertAccepting(this.paths.workspace(workspaceId).root);
    assertCurrent?.();
    const workspace = await this.getWorkspace(workspaceId);
    const definitionValue = definition(stage);
    const selectedTechnicalId = definitionValue.scope === "technical" ? (technicalWorkspaceId || workspace.metadata.active_technical_workspace_id) : null;
    if (definitionValue.scope === "technical" && !selectedTechnicalId) throw new Error("Create a Technical Workspace before starting Phase 2.");
    const technical = selectedTechnicalId ? workspace.technicalWorkspaces.find(item => item.technical_workspace_id === selectedTechnicalId) : null;
    if (kind === "ADAPT_TECHNICAL") throw new Error("Активная техническая ветка независима. Создайте новую техническую проработку из проверенной IDEA.");
    if (technical?.status === "INITIALIZING" && kind !== "TRANSITION_TECHNICAL") throw new Error("Сначала завершите строгий технический переход.");
    if (technical?.stale || technical?.readiness === "STALE") throw new Error("Техническое пространство устарело. Синхронизируйте его с текущей финальной идеей.");
    const revision = definitionValue.scope === "technical"
      ? (technical?.workspace_revision || technical?.revision)
      : workspace.metadata.idea_revision;
    if (expectedRevision != null && Number(expectedRevision) !== Number(revision)) throw new Error("Idea Architect revision changed; reload the workspace before continuing.");
    const transactionId = requestedTransactionId ? safeId(requestedTransactionId, "transaction id") : id("tx");
    const workspacePaths = this.paths.workspace(workspaceId);
    const transactionRoot = path.join(workspacePaths.transactions, transactionId);
    const worktree = path.join(transactionRoot, "worktree");
    const sourceRoot = this.scopeRoot(workspaceId, stage, selectedTechnicalId);
    assertCurrent?.();
    if(requestedTransactionId){
      const existing=await readJson(path.join(transactionRoot,"TRANSACTION.json"),null);
      if(existing){
        if(existing.idea_workspace_id!==workspaceId||existing.stage!==stage||existing.kind!==kind||existing.base_revision!==revision||existing.technical_workspace_id!==selectedTechnicalId)throw Object.assign(Error('Prepared native transaction changed.'),{code:'TARGET_MISMATCH'});
        assertCurrent?.();return existing;
      }
      try{await fs.lstat(transactionRoot);throw Object.assign(Error('Partial native transaction requires recovery before admission.'),{code:'NATIVE_STOP_UNCONFIRMED'});}catch(error){if(error.code!=='ENOENT')throw error;}
    }
    await fs.mkdir(worktree, {recursive: true});
    const readOnlyInputs = [];
    for (const file of await walkFiles(sourceRoot)) {
      const relative = path.relative(sourceRoot, file).replace(/\\/g, "/");
      const writable = stageAllows(stage, relative);
      const technicalInput = stage === IDEA_STAGE.TECHNICAL && ["SOURCE_IDEA.md", "SOURCE_TASK.md"].includes(relative);
      if (!writable && !technicalInput) continue;
      const destination = path.join(worktree, ...relative.split("/"));
      await fs.mkdir(path.dirname(destination), {recursive: true});
      await fs.copyFile(file, destination);
      if (!writable) readOnlyInputs.push(relative);
    }
    // Materials are durable outside the transactional document scope. Expose
    // a disposable local view so the sandbox can read them on demand without
    // embedding their text into every model message. They are never committed.
    await this.materializeTransactionMaterials(workspaceId, worktree);
    const readOnlyInputHashes = {};
    for (const relative of [...new Set(readOnlyInputs)]) {
      const content = await readText(path.join(worktree, ...relative.split("/")), null);
      if (content !== null) readOnlyInputHashes[relative] = sha256(content);
    }
    const conditionalFinalArtifacts = new Set(["final/TECHNICAL_DESIGN.md"]);
    for (const pattern of definitionValue.documents.filter(item => !item.includes("*") && !conditionalFinalArtifacts.has(item))) {
      const target = path.join(worktree, ...pattern.split("/"));
      await writeMissing(target, `# ${pattern.split("/").pop().replace(/\.md$/i, "").replace(/[_-]+/g, " ")}\n\n`);
    }
    const transaction = {
      schema_version: SCHEMA_VERSION, transaction_id: transactionId, idea_workspace_id: workspaceId,
      technical_workspace_id: selectedTechnicalId, stage, kind, base_revision: revision,
      source_idea_revision: stage === IDEA_STAGE.TECHNICAL ? Number(technical.source_idea?.idea_revision) : null,
      base_auxiliary_document_revisions: {...(workspace.metadata.auxiliary_document_revisions || {})},
      read_only_inputs: [...new Set(readOnlyInputs)],
      read_only_input_hashes: readOnlyInputHashes,
      force_revision: Boolean(forceRevision),
      transaction_root: transactionRoot, worktree, source_root: sourceRoot, created_at: now(),
      ...(stage === IDEA_STAGE.TECHNICAL && kind === "READINESS" ? {
        technical_delivery_policy: DELIVERY_POLICY,
        base_technical_delivery_documents: reviewedDocuments(await readDeliveryDocuments(sourceRoot))
      } : {})
    };
    await writeJsonAtomic(path.join(transactionRoot, "TRANSACTION.json"), transaction, {assertCurrent});
    return transaction;
  }

  async committedMessage(workspaceId, clientRequestId) {
    const requestId=String(clientRequestId||"").trim().slice(0,160);
    if(!requestId)return null;
    const matches=[];
    for(const journalFile of await walkFiles(this.paths.workspace(workspaceId).journal)){
      const journal=await readJson(journalFile,null);
      if(journal?.client_request_id===requestId&&journal?.committed_at&&journal?.transaction_id)matches.push(journal);
    }
    return matches.sort((left,right)=>String(right.committed_at||"").localeCompare(String(left.committed_at||"")))[0]||null;
  }

  async commitTransaction(workspaceId, transactionId, {outcome = null, clientRequestId = null} = {}) {
    safeId(transactionId, "transaction id");
    const workspacePaths = this.paths.workspace(workspaceId);
    const transactionRoot = path.join(workspacePaths.transactions, transactionId);
    const transaction = await readJson(path.join(transactionRoot, "TRANSACTION.json"), null);
    if (!transaction || transaction.idea_workspace_id !== workspaceId) throw new Error("Idea Architect transaction was not found.");
    if (transaction.kind === "ADAPT_TECHNICAL") throw new Error("Замена исходной IDEA существующей технической ветки запрещена. Создайте новую техническую проработку.");
    return withLock(`${workspacePaths.metadata}.mutation`, async () => {
      const workspace = await this.getWorkspace(workspaceId);
      const technical = transaction.technical_workspace_id ? workspace.technicalWorkspaces.find(item => item.technical_workspace_id === transaction.technical_workspace_id) : null;
      const revision = transaction.technical_workspace_id
        ? (technical?.workspace_revision || technical?.revision)
        : workspace.metadata.idea_revision;
      if (Number(revision) !== Number(transaction.base_revision)) throw new Error("Idea Architect transaction is stale and cannot be committed.");
      let checkedDeliveryDocuments = null;
      if (transaction.stage === IDEA_STAGE.TECHNICAL && transaction.kind === "READINESS" && transaction.technical_delivery_policy === DELIVERY_POLICY) {
        const currentDelivery = reviewedDocuments(await readDeliveryDocuments(transaction.source_root));
        if (JSON.stringify(currentDelivery) !== JSON.stringify(transaction.base_technical_delivery_documents)) {
          throw new Error("Технические документы изменились во время проверки. Запустите проверку заново.");
        }
        if (outcome === "READY_TO_TRANSITION") {
          checkedDeliveryDocuments = await readDeliveryDocuments(transaction.worktree, {validate:true});
          const currentPaths = new Set(currentDelivery.map(item => item.relative_path));
          const checkedPaths = new Set(checkedDeliveryDocuments.map(item => item.relative_path));
          for (const relative of currentPaths) if (!checkedPaths.has(relative)) {
            throw new Error(`Глава исчезла из рабочей проверки: ${relative}. Восстановите её и повторите проверку.`);
          }
        }
      }
      if (transaction.kind === "TRANSITION_TECHNICAL" && Number(workspace.metadata.idea_revision) !== Number(transaction.source_idea_revision)) throw new Error("IDEA изменилась во время перехода. Начните технический переход заново.");
      const files = await walkFiles(transaction.worktree);
      const changes = [];
      const ignoredReadOnlyChanges = [];
      for (const [relativePath, expectedHash] of Object.entries(transaction.read_only_input_hashes || {})) {
        const sourceContent = await readText(path.join(transaction.source_root, ...relativePath.split("/")), null);
        const worktreeFile = path.join(transaction.worktree, ...relativePath.split("/"));
        const worktreeContent = await readText(worktreeFile, null);
        if (sourceContent === null) {
          if (worktreeContent === null || sha256(worktreeContent) !== expectedHash) throw new Error(`Transition source document was modified: ${relativePath}`);
          continue;
        }
        if (sha256(sourceContent) !== expectedHash) throw new Error(`Transition source document changed while the operation was running: ${relativePath}`);
        if (worktreeContent === null || sha256(worktreeContent) !== expectedHash) {
          ignoredReadOnlyChanges.push(relativePath);
          await writeAtomic(worktreeFile, sourceContent);
        }
      }
      for (const file of files) {
        const relativePath = normalizeRelative(path.relative(transaction.worktree, file).replace(/\\/g, "/"));
        if (relativePath.startsWith(".idea-materials/") || relativePath.startsWith(".idea-context/") || transaction.read_only_inputs?.includes(relativePath)) continue;
        if (!stageAllows(transaction.stage, relativePath)) throw new Error(`Stage ${transaction.stage} cannot write ${relativePath}.`);
        const content = await readText(file, "");
        if (Buffer.byteLength(content, "utf8") > 2 * 1024 * 1024) throw new Error(`Idea Architect document is too large: ${relativePath}`);
        const target = path.join(transaction.source_root, ...relativePath.split("/"));
        if (!inside(transaction.source_root, target)) throw new Error(`Transaction path escapes its scope: ${relativePath}`);
        const previous = await readText(target, null);
        if (previous !== content) changes.push({relativePath, target, previous, content, sha256: sha256(content), kind: documentChangeKind(transaction.stage, relativePath)});
      }
      if (outcome && transaction.kind === "READINESS" && !READINESS_OUTCOMES.includes(outcome)) throw new Error(`Invalid readiness outcome: ${outcome}`);
      const resultingContent = async relativePath => {
        const change = changes.find(item => item.relativePath === relativePath);
        return change ? change.content : await readText(path.join(transaction.source_root, ...relativePath.split("/")), "");
      };
      if (transaction.stage === IDEA_STAGE.TECHNICAL && transaction.kind === "TRANSITION_TECHNICAL") {
        for (const relative of ["TECH_CONTEXT.md", "DECISIONS.md", "RISKS_AND_GAPS.md", "VERIFICATION.md", "final/TECHNICAL_DESIGN.md"]) {
          if (!substantiveDocument(await resultingContent(relative))) throw new Error(`Технический переход не создал содержательный ${relative}.`);
        }
      }
      if (transaction.stage === IDEA_STAGE.TECHNICAL && transaction.kind === "READINESS" && outcome === "READY_TO_TRANSITION") {
        const technicalDesign = await resultingContent("final/TECHNICAL_DESIGN.md");
        if (!technicalDesign.trim() || /^# Технический проект\s+Пока не заполнено\.?\s*$/iu.test(technicalDesign.trim())) {
          throw new Error("Проверенная техническая проработка требует заполненный final/TECHNICAL_DESIGN.md.");
        }
      }
      const workingStage = [IDEA_STAGE.IDEA, IDEA_STAGE.TECHNICAL].includes(transaction.stage);
      const semanticChanges = changes.filter(change => change.kind === "semantic");
      const auxiliaryChanges = changes.filter(change => change.kind === "auxiliary");
      const semanticRevisionChanged = workingStage && (semanticChanges.length > 0 || Boolean(transaction.force_revision));
      const nextRevision = semanticRevisionChanged ? Number(revision || 0) + 1 : Number(revision || 0);
      const currentAuxiliaryRevisions = {...(workspace.metadata.auxiliary_document_revisions || {})};
      const baseAuxiliaryRevisions = transaction.base_auxiliary_document_revisions || {};
      for (const change of auxiliaryChanges) {
        const key = auxiliaryRevisionKey(change.relativePath);
        const expected = Number(baseAuxiliaryRevisions[key] || 1);
        const actual = Number(currentAuxiliaryRevisions[key] || 1);
        if (actual !== expected) throw new Error(`Idea Architect auxiliary document changed; reload before committing: ${change.relativePath}`);
      }
      const nextAuxiliaryRevisions = {...currentAuxiliaryRevisions};
      for (const change of auxiliaryChanges) {
        const key = auxiliaryRevisionKey(change.relativePath);
        nextAuxiliaryRevisions[key] = Number(currentAuxiliaryRevisions[key] || 1) + 1;
      }
      const archiveRoot = workingStage ? (transaction.technical_workspace_id
        ? path.join(workspacePaths.revisions, "technical", this.paths.technicalStorageKey(workspaceId,transaction.technical_workspace_id), String(revision).padStart(5, "0"))
        : path.join(workspacePaths.revisions, "idea", String(revision).padStart(5, "0")))
        : path.join(workspacePaths.archive, "derived", transaction.stage, `${now().replace(/[:.]/g, "-")}-${transactionId}`);
      for (const change of changes) {
        change.archiveRoot = change.kind === "auxiliary"
          ? auxiliaryArchiveRoot(workspacePaths, change.relativePath, Number(currentAuxiliaryRevisions[auxiliaryRevisionKey(change.relativePath)] || 1))
          : archiveRoot;
        if (change.previous !== null) {
          change.archiveFile = path.join(change.archiveRoot, ...change.relativePath.split("/"));
          await writeAtomic(change.archiveFile, change.previous);
        }
      }
      const metadataFile = transaction.technical_workspace_id ? this.paths.technical(workspaceId, transaction.technical_workspace_id).metadata : workspacePaths.metadata;
      const metadataBefore = transaction.technical_workspace_id ? technical : workspace.metadata;
      await writeJsonAtomic(path.join(transactionRoot, "COMMITTING.json"), {schema_version: SCHEMA_VERSION, transaction_id: transactionId, source_root: transaction.source_root, archive_root: archiveRoot, metadata_file: metadataFile, metadata_before: metadataBefore, changes: changes.map(change => ({relative_path: change.relativePath, existed: change.previous !== null, archive_file: change.archiveFile || null}))});
      for (const change of changes) await writeAtomic(change.target, change.content);
      if (transaction.technical_workspace_id) {
        const technicalPaths = this.paths.technical(workspaceId, transaction.technical_workspace_id);
        let nextTechnical = {...technical, revision: nextRevision, workspace_revision: nextRevision, updated_at: now()};
        if (transaction.kind === "TRANSITION_TECHNICAL") nextTechnical = {...nextTechnical, status:"ACTIVE"};
        if (semanticRevisionChanged) nextTechnical = {...nextTechnical, current_stage: IDEA_STAGE.TECHNICAL, readiness: "TECHNICAL_IN_PROGRESS", latest_successful_technical_result: null};
        if (transaction.stage === IDEA_STAGE.TECHNICAL && transaction.kind === "READINESS") {
          nextTechnical = {...nextTechnical, current_stage: IDEA_STAGE.TECHNICAL, readiness: outcome === "READY_TO_TRANSITION" ? "TECHNICAL_READY" : "TECHNICAL_IN_PROGRESS"};
        }
        if (transaction.stage === IDEA_STAGE.TECHNICAL && transaction.kind === "READINESS" && outcome === "READY_TO_TRANSITION") {
          const artifact = await readText(path.join(transaction.source_root, "final", "TECHNICAL_DESIGN.md"), "");
          nextTechnical = {...nextTechnical, latest_successful_technical_result: {check_id: `tech-check-${transactionId}`, workspace_revision: nextRevision, generation: generationNumber(nextTechnical.generation), source_idea_hash: nextTechnical.source_idea?.artifact_hash || null, artifact_path: "final/TECHNICAL_DESIGN.md", artifact_hash: `sha256:${sha256(artifact)}`, ...(checkedDeliveryDocuments ? {delivery_policy:DELIVERY_POLICY,reviewed_documents:reviewedDocuments(checkedDeliveryDocuments)} : {}), completed_at: now()}};
        }
        await writeJsonAtomic(technicalPaths.metadata, nextTechnical);
      } else {
        let metadata = {...workspace.metadata, auxiliary_document_revisions: nextAuxiliaryRevisions, updated_at: now()};
        if (transaction.stage === IDEA_STAGE.IDEA) {
          metadata = {...metadata, idea_revision: nextRevision};
          if (semanticRevisionChanged) {
            const nextGeneration = Math.max(generationNumber(metadata.contract_generation), generationNumber(metadata.idea_generation)) + 1;
            metadata = {
              ...metadata,
              contract_generation: nextGeneration,
              idea_generation: nextGeneration,
              idea_readiness: "IDEA_IN_PROGRESS",
              latest_successful_idea_result: null
            };
          }
          if (transaction.kind === "READINESS") {
            metadata.idea_readiness = outcome === "READY_TO_TRANSITION" ? "IDEA_READY" : "IDEA_IN_PROGRESS";
            if (outcome === "READY_TO_TRANSITION") {
              const artifact = await resultingContent("IDEA.md");
              if (!substantiveDocument(artifact)) throw new Error("Проверенная идея требует содержательный IDEA.md.");
              metadata.latest_successful_idea_result = {
                check_id:`idea-check-${transactionId}`,
                idea_revision:nextRevision,
                artifact_path:"IDEA.md",
                artifact_hash:`sha256:${sha256(artifact)}`,
                completed_at:now()
              };
              const generation = Math.max(1,generationNumber(metadata.idea_generation));
              await writeAtomic(path.join(workspacePaths.revisions, "generations", `v${generation}`, "IDEA.md"), artifact);
            } else metadata.latest_successful_idea_result = null;
          }
        }
        await writeJsonAtomic(workspacePaths.metadata, metadata);
      }
      const journalEntry = {
        schema_version: SCHEMA_VERSION, transaction_id: transactionId, stage: transaction.stage,
        kind: transaction.kind, outcome, base_revision: revision, revision: nextRevision,
        ...(String(clientRequestId||"").trim()?{client_request_id:String(clientRequestId).trim().slice(0,160)}:{}),
        semantic_revision_changed: semanticRevisionChanged,
        changed_documents: changes.map(({relativePath, sha256: digest, kind: changeKind}) => ({relative_path: relativePath, sha256: digest, kind: changeKind})),
        ignored_read_only_changes:ignoredReadOnlyChanges,
        auxiliary_document_revisions: nextAuxiliaryRevisions,
        committed_at: now()
      };
      await writeJsonAtomic(path.join(workspacePaths.journal, `${journalEntry.committed_at.replace(/[:.]/g, "-")}-${transactionId}.json`), journalEntry);
      try { await fs.rm(transactionRoot, {recursive: true, force: true}); }
      catch (error) {
        const transient = isTransientCleanupError(error);
        if (!transient) throw error;
        await writeJsonAtomic(path.join(transactionRoot, "COMMITTED.json"), journalEntry).catch(() => {});
        removeEventually(transactionRoot);
      }
      // Source commit is durable before dependent metadata is marked. A missed
      // update is repaired on read by exact technical revision comparison.
      if (transaction.technical_workspace_id && semanticRevisionChanged) {
        for (const plan of workspace.planWorkspaces) {
          if (plan.damaged || plan.technical_workspace_id !== transaction.technical_workspace_id || plan.stale) continue;
          const planMetadataPath=this.paths.plan(workspaceId, plan.plan_id).metadata;
          await withLock(`${planMetadataPath}.mutation`,async()=>{
            const current=await readJson(planMetadataPath,null);
            if(current&&!current.stale)await writeJsonAtomic(planMetadataPath,
              stalePlan(current, {workspace_revision:nextRevision}, journalEntry.committed_at));
          }).catch(() => {});
        }
      }
      return journalEntry;
    });
  }

  async restoreTransactionReadOnlyInputs(workspaceId, transactionId) {
    safeId(transactionId, "transaction id");
    const workspacePaths = this.paths.workspace(workspaceId);
    const transactionRoot = path.join(workspacePaths.transactions, transactionId);
    const transaction = await readJson(path.join(transactionRoot, "TRANSACTION.json"), null);
    if (!transaction || transaction.idea_workspace_id !== workspaceId) throw new Error("Idea Architect transaction was not found.");
    const restored = [];
    for (const [relativePath, expectedHash] of Object.entries(transaction.read_only_input_hashes || {})) {
      const sourceContent = await readText(path.join(transaction.source_root, ...relativePath.split("/")), null);
      const worktreeFile = path.join(transaction.worktree, ...relativePath.split("/"));
      const worktreeContent = await readText(worktreeFile, null);
      if (sourceContent === null) {
        if (worktreeContent === null || sha256(worktreeContent) !== expectedHash) throw new Error(`Transition source document was modified: ${relativePath}`);
        continue;
      }
      if (sha256(sourceContent) !== expectedHash) throw new Error(`Transition source document changed while the operation was running: ${relativePath}`);
      if (worktreeContent === null || sha256(worktreeContent) !== expectedHash) {
        await writeAtomic(worktreeFile, sourceContent);
        restored.push(relativePath);
      }
    }
    return {restored};
  }

  async abortTransaction(workspaceId, transactionId) {
    safeId(transactionId, "transaction id");
    const root = path.join(this.paths.workspace(workspaceId).transactions, transactionId);
    if (!inside(this.paths.workspace(workspaceId).transactions, root)) throw new Error("Unsafe transaction path.");
    await removeTransactionRoot(root);
    return true;
  }

  async archiveWorkspace(workspaceId, archived = true) {
    return this.updateMetadata(workspaceId, {status: archived ? "ARCHIVED" : "ACTIVE", archived_at: archived ? now() : null});
  }
}

module.exports = {IdeaArchitectStore, SCHEMA_VERSION, walkFiles, defaultIdeaDocuments, defaultTechnicalDocuments, isTransientCleanupError, removeEventually, removeTransactionRoot};
