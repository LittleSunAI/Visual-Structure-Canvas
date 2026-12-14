const fs = require("fs/promises");
const fsSync = require("fs");
const path = require("path");
const crypto = require("crypto");
const {StandaloneStorageService} = require("../standalone-storage-service");
const {AtomicJsonStore} = require('../multi-project/atomic-json-store');
const {savedBriefText}=require('../multi-project/control-center-read-utils');
function managedOverviewBrief(task,state,runId){
  const op=state?.lightweightFlow?.current,steps=state?.lightweightFlow?.steps;
  const matches=typeof op?.stepId==='string'&&Array.isArray(steps)?steps.filter(step=>step.stepId===op.stepId):[];
  const current=op&&op.kind!=='complete'?{role:op.kind,text:matches.length===1?savedBriefText(matches[0].title,240):null,status:'saved',subjectCurrent:matches.length<=1}:null;
  return {binding:{projectId:task.projectId,ownerType:'smart-memory',nativeKind:'managed-task',ownerId:task.taskId,revision:state?.revision??null,taskRevision:task.revision,runId},
    assignment:savedBriefText(task.intent?.text),assignmentScope:'original-task',work:current?[current]:[],outcome:savedBriefText(state?.result?.summary,320),savedOnly:true,partial:!state};
}
const {ProjectCatalogService,platformPathKey} = require('../multi-project/project-catalog-service');
const {normalizeSettings, updateSettings, verificationPasses, PRESETS} = require("./workflow-settings");
const {agentModules, AGENT_TEMPLATE_MARKER} = require("./workflow-prompts");
const {
  SCHEMA_VERSION,
  createTaskRecord,
  createRunState,
  normalizeSourceRef,
  extractDirectUrls,
  validateTaskRecord,
  validateRunState,
  validateActionBatch,
  timestamp,
  stableId
} = require("./smart-memory-domain");
const {
  TRANSACTION_VERSION,
  REDUCER_EVENT_VERSION,
  createTransactionRecord,
  createSideEffectPolicy,
  validateTransactionRecord,
  validateReducerEvent,
  validateReducerTransition,
  validateRunStateV3,
  normalizeRunStateV3,
  stageForPhase,
  statusForPhase,
  hash: runtimeHash
} = require("./runtime-contract");
const {MainChatTimeline} = require("./main-chat-timeline");
const {mergeMemoryRecords} = require("./production-runtime-contracts");
const {normalizeExecutionState} = require("./execution-state");

const fileLocks = new Map();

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

function now() {
  return new Date().toISOString();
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
  const handle = await fs.open(temporary, "w");
  try {
    await handle.writeFile(content, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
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
    await syncDirectory(path.dirname(file));
    await appendDurabilityMarker(path.dirname(file), {objectKey: path.basename(file), resultingHash: runtimeHash(content), state: "COMMITTED"});
  } finally {
    if (!renamed) await fs.rm(temporary, {force: true}).catch(() => {});
  }
}

async function writeAtomic(file, content) {
  return withFileLock(file, () => writeAtomicUnlocked(file, content));
}

async function syncDirectory(directory) {
  try {
    const handle = await fs.open(directory, "r");
    try { await handle.sync(); } finally { await handle.close(); }
  } catch (error) {
    if (!["EISDIR", "EPERM", "EINVAL", "ENOTSUP", "EBADF"].includes(error?.code)) throw error;
  }
}

async function appendDurabilityMarker(directory, marker) {
  const file = path.join(directory, ".durability-journal.jsonl");
  const record = JSON.stringify({schemaVersion: 1, txId: marker.txId || null, objectKey: marker.objectKey, expectedRevision: marker.expectedRevision ?? null, resultingHash: marker.resultingHash, state: marker.state, at: now()});
  await withFileLock(file, async () => {
    const handle = await fs.open(file, "a");
    try { await handle.writeFile(`${record}\n`, "utf8"); await handle.sync(); } finally { await handle.close(); }
    await syncDirectory(directory);
  });
}

async function verifyDurabilityMarker(file, content, {maxBytes = null} = {}) {
  const journal = path.join(path.dirname(file), ".durability-journal.jsonl");
  let body;
  try { body = await withFileLock(journal, async () => {
    if (maxBytes === null) return fs.readFile(journal, "utf8");
    if ((await fs.lstat(journal)).isSymbolicLink()) throw Object.assign(new Error("Linked durability journal is unavailable."), {code: "CONTROL_SOURCE_UNAVAILABLE"});
    const handle = await fs.open(journal, "r");
    try {
      const before = await handle.stat();
      if (!before.isFile()) throw Object.assign(new Error("Durability journal is not a file."), {code: "CONTROL_SOURCE_UNAVAILABLE"});
      const offset = Math.max(0, before.size - maxBytes), buffer = Buffer.alloc(Math.min(before.size, maxBytes));
      const {bytesRead} = await handle.read(buffer, 0, buffer.length, offset), after = await handle.stat();
      if (bytesRead !== buffer.length || before.size !== after.size || before.mtimeMs !== after.mtimeMs || (await fs.lstat(journal)).isSymbolicLink()) throw Object.assign(new Error("Durability journal changed while reading."), {code: "READ_SOURCE_CHANGED"});
      // A bounded tail may begin inside a UTF-8 JSON record: discard that partial
      // line, never parse a truncated record or silently accept missing evidence.
      const start = offset ? buffer.indexOf(10) + 1 : 0;
      if (offset && !start) throw Object.assign(new Error("Durability record exceeds read budget."), {code: "CONTROL_SOURCE_UNAVAILABLE"});
      return buffer.subarray(start).toString("utf8");
    } finally { await handle.close(); }
  }); }
  catch (error) {
    if (error?.code === "ENOENT") throw Object.assign(new Error("Отсутствует journal marker durable-объекта; требуется reconciliation."), {code: "RECONCILE_REQUIRED"});
    throw error;
  }
  let records;
  try { records = body.split(/\r?\n/u).filter(Boolean).map(line => JSON.parse(line)); }
  catch (error) { throw Object.assign(new Error("Повреждён durability journal; требуется reconciliation."), {code: "RECONCILE_REQUIRED", cause: error}); }
  const marker = records.filter(item => item?.schemaVersion === 1 && item.objectKey === path.basename(file)).at(-1);
  if (!marker || marker.state !== "COMMITTED" || marker.resultingHash !== runtimeHash(content)) throw Object.assign(new Error("Durability marker не подтверждает текущий объект; требуется reconciliation."), {code: "RECONCILE_REQUIRED"});
  return marker;
}

function writeJsonAtomic(file, value) {
  return writeAtomic(file, JSON.stringify(value, null, 2));
}

async function writeIfMissing(file, content) {
  return withFileLock(file, async () => {
    try {
      await fs.access(file);
      return false;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    await writeAtomicUnlocked(file, content);
    return true;
  });
}

async function writeIfChanged(file, content) {
  const current = await fs.readFile(file, "utf8").catch(error => error?.code === "ENOENT" ? null : Promise.reject(error));
  if (current === content) return false;
  await writeAtomic(file, content);
  return true;
}

function unique(values) {
  return [...new Set((values || []).map(value => String(value || "").trim()).filter(Boolean))];
}

function safeStorageId(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(value);
}

const PROJECT_BASELINE_KEYS = new Set(["schemaVersion", "revision", "projectId", "fingerprint", "ownerEpoch", "owner", "checkpointRef", "updatedAt"]);

function canonicalIdentity(value) {
  if (value === null) return "null";
  if (typeof value === "string") return JSON.stringify(value);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const normalized = {};
  for (const key of Object.keys(value).sort()) normalized[key] = value[key];
  return JSON.stringify(normalized);
}

function validateProjectBaseline(value, projectId) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Object.assign(new Error("Повреждённый project baseline; требуется reconciliation."), {code: "RECONCILE_REQUIRED"});
  if (value.schemaVersion !== 1 || value.projectId !== projectId || !Number.isInteger(value.revision) || value.revision < 0 || !Number.isInteger(value.ownerEpoch) || value.ownerEpoch < 0) throw Object.assign(new Error("Повреждённый project baseline; требуется reconciliation."), {code: "RECONCILE_REQUIRED"});
  if (canonicalIdentity(value.owner) === null || (value.fingerprint !== null && typeof value.fingerprint !== "string") || (value.checkpointRef !== null && typeof value.checkpointRef !== "string")) throw Object.assign(new Error("Повреждённый project baseline; требуется reconciliation."), {code: "RECONCILE_REQUIRED"});
  for (const key of Object.keys(value)) if (!PROJECT_BASELINE_KEYS.has(key)) throw Object.assign(new Error(`Неизвестное поле project baseline: ${key}.`), {code: "RECONCILE_REQUIRED"});
  return value;
}

function legacyStatusForPhase(phase) {
  if (["analysis", "implementation", "step-verification", "named-verification", "final-verification"].includes(phase)) return "running";
  if (phase === "waiting-overlap") return "queued";
  if (phase === "needs-attention") return "needs-attention";
  if (phase === "completed") return "completed";
  if (phase === "closed") return "cancelled";
  return "paused";
}

function decorateTaskRecord(task, state = null) {
  if (!task || task.schemaVersion !== SCHEMA_VERSION) return task;
  if (!task.thinkerWorkspaceId) task.thinkerWorkspaceId = `thinker-${task.projectId}`;
  if (!task.ideaLineageId) task.ideaLineageId = `idea-${task.taskId}`;
  if (!task.transferRoute) task.transferRoute = "PROJECT";
  if (!Object.prototype.hasOwnProperty.call(task, "directOrder")) task.directOrder = null;
  if (!task.documentManifests || typeof task.documentManifests !== "object") task.documentManifests = {};
  const members = task.sourceSet?.members || [];
  const active = members.filter(item => !item.removedAt);
  const aliases = {
    id: task.taskId,
    runId: task.selectedRunId,
    settings: task.settingsBaseline,
    userMessages: task.intent?.text ? [task.intent.text] : [],
    selectedCapsuleIds: active.filter(item => item.kind === "capsule").map(item => item.locator.value),
    selectedGroupIds: active.filter(item => item.kind === "group").map(item => item.locator.value),
    sourcePaths: active.filter(item => item.kind === "file").map(item => item.locator.scheme === "project-path" ? path.resolve(task.projectRoot || "", item.locator.value) : item.locator.value),
    outputDocuments: [],
    threadId: task.dialogContextId || "",
    activeThreadId: task.dialogContextId || "",
    threadIds: unique([...(task.legacy?.threadIds || []),task.dialogContextId]),
    status: legacyStatusForPhase(state?.phase || "discussion")
  };
  for (const [key, value] of Object.entries(aliases)) Object.defineProperty(task, key, {value, configurable: true, enumerable: false, writable: false});
  return task;
}

const FORBIDDEN_LOG_KEYS = new Set(["prompt", "content", "rawReasoning", "stdout", "stderr", "terminalOutput"]);

function sanitizeLogValue(value, key = "", depth = 0) {
  if (FORBIDDEN_LOG_KEYS.has(key) || depth > 4) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return value.slice(0, key === "message" ? 600 : 1200);
  if (Array.isArray(value)) return value.slice(0, 50).map(item => sanitizeLogValue(item, "", depth + 1)).filter(item => item !== undefined);
  if (!value || typeof value !== "object") return undefined;
  const result = {};
  for (const [childKey, childValue] of Object.entries(value)) {
    const sanitized = sanitizeLogValue(childValue, childKey, depth + 1);
    if (sanitized !== undefined) result[childKey] = sanitized;
  }
  return result;
}

function safeAbsolute(projectRoot, candidate) {
  if (!candidate) return null;
  const value = path.isAbsolute(candidate) ? path.resolve(candidate) : path.resolve(projectRoot, candidate);
  return value;
}

function collectContext(projectRoot, input = {}) {
  const canvas = input.canvasContext || {};
  const sourcePaths = [];
  const add = value => {
    const resolved = safeAbsolute(projectRoot, value);
    if (resolved) sourcePaths.push(resolved);
  };
  for (const value of input.sourcePaths || []) add(value);
  for (const attachment of input.attachments || []) add(attachment?.sourcePath);
  for (const node of canvas.nodes || []) for (const attachment of node.attachments || []) add(attachment?.sourcePath || attachment?.relativePath);
  for (const material of canvas.materials || []) add(material?.sourcePath || material?.relativePath);
  const directCapsuleIds = unique([...(canvas.selectedCapsuleIds||[]),...(canvas.selection?.selectedCapsuleIds||[]),...(input.selectedCapsuleIds||[])]);
  const selectedGroupIds = unique([...(canvas.selectedGroupIds||[]),...(canvas.selection?.selectedGroupIds||[]),...(input.selectedGroupIds||[])]);
  const groupMembers=unique((canvas.groups||[]).filter(group=>selectedGroupIds.includes(String(group.id||group.groupId||""))).flatMap(group=>group.memberIds||group.capsuleIds||group.memberCapsuleIds||[]));
  const wholeMembers=unique(canvas.selection?.mode==="whole"||canvas.selectionMode==="whole"?(canvas.capsules||canvas.nodes||[]).map(item=>item.id).filter(Boolean):[]);
  const selectedCapsuleIds=unique([...directCapsuleIds,...groupMembers,...wholeMembers]);
  const normalizedSources = unique(sourcePaths);
  const suppliedOutputs = (input.outputDocuments || []).map(item => {
    if (typeof item === "string") return {path: safeAbsolute(projectRoot, item), sources: normalizedSources};
    return {path: safeAbsolute(projectRoot, item?.path), sources: unique(item?.sources || normalizedSources)};
  }).filter(item => item.path);
  const outputDocuments = suppliedOutputs;
  const canvasContextRefs = selectedCapsuleIds.length || selectedGroupIds.length ? {
    contextVersion: Number(canvas.contextVersion) || 4,
    source: canvas.source && typeof canvas.source === "object" ? {...canvas.source} : null,
    selection: {mode: canvas.selection?.mode || (selectedGroupIds.length ? "groups" : "explicit"), selectedCapsuleIds, selectedGroupIds, includeAttachedMaterials:false},
    groups: Array.isArray(canvas.groups) ? canvas.groups.map(group => ({...group})) : [],
    capsules: Array.isArray(canvas.capsules) ? canvas.capsules.map(capsule => ({...capsule})) : [],
    connections: [], groupConnections: [], materials: []
  } : null;
  return {selectedCapsuleIds, directCapsuleIds, groupMemberIds:groupMembers, wholeMemberIds:wholeMembers, selectedGroupIds, canvasContextRefs, sourcePaths: normalizedSources, outputDocuments};
}

function initialState(settings, createdAt = now(), identity = {}) {
  return createRunState({runId: identity.runId || "legacy-run", taskId: identity.taskId || "legacy-task", createdAt, phase: identity.phase || "discussion"});
}

function managedControlRequest(input) {
  const value = JSON.parse(JSON.stringify(input || {}));
  const fail = message => { throw Object.assign(new Error(message), {code: "INVALID_CONTROL"}); };
  if (!value || Array.isArray(value) || Object.keys(value).some(key => !["commandId", "action", "binding", "projectId", "taskId", "runId", "expectedTaskRevision", "expectedRunRevision"].includes(key))) fail("Invalid Managed control fields.");
  for (const key of ["commandId", "projectId", "taskId", "runId"]) if (!safeStorageId(value[key])) fail("Invalid Managed control identity.");
  if (!["pause", "interrupt"].includes(value.action) || !/^[a-f0-9]{64}$/u.test(value.binding)) fail("Invalid Managed action/binding.");
  for (const key of ["expectedTaskRevision", "expectedRunRevision"]) if (!Number.isSafeInteger(value[key]) || value[key] < 1) fail("Invalid Managed control revision.");
  const request = Object.fromEntries(["commandId", "action", "binding", "projectId", "taskId", "runId", "expectedTaskRevision", "expectedRunRevision"].map(key => [key, value[key]]));
  return {request, fingerprint: runtimeHash(request)};
}

class WorkflowStore {
  constructor({dataRoot, storageService, managedAccessService = null, getInstructionLocale=()=>"ru"} = {}) {
    this.storage = storageService || new StandaloneStorageService({dataRoot});
    this.managedAccessService = managedAccessService;
    this.getInstructionLocale = getInstructionLocale;
    this.queues = new Map();
    this.readyProjects = new Map();
    this.initializingProjects = new Map();
    this.agentSyncProjects = new Map();
  }

  queue(projectRoot, operation) {
    const key = path.resolve(projectRoot).toLowerCase();
    const previous = this.queues.get(key) || Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    const tracked = next.finally(() => {
      if (this.queues.get(key) === tracked) this.queues.delete(key);
    });
    this.queues.set(key, tracked);
    return tracked;
  }

  paths(projectRoot) {
    return this.storage.pathsFor(projectRoot);
  }

  taskPaths(projectRoot, taskId, runId = null) {
    if (!safeStorageId(taskId)) throw Object.assign(new Error("Некорректный taskId."), {code: "PROTOCOL_ERROR"});
    const base = this.paths(projectRoot);
    const taskFile = path.join(base.tasks, `${taskId}.json`);
    const actualRunId = runId || taskId.replace(/^t-/, "r-");
    if (!safeStorageId(actualRunId)) throw Object.assign(new Error("Некорректный runId."), {code: "PROTOCOL_ERROR"});
    const run = path.join(base.taskWorkspaces, actualRunId);
    return {
      ...base,
      task: taskFile,
      run,
      state: path.join(run, "state.json"),
      taskMemory: path.join(run, "task-memory.md"),
      taskInput: path.join(run, "task-input.jsonl"),
      taskBasis: path.join(run, "task-basis.md"),
      taskAddendum: path.join(run, "task-addendum.md"),
      planRoot: path.join(run, "plan"),
      plan: path.join(run, "plan", "PLAN.json"),
      planGroups: path.join(run, "plan", "groups"),
      verificationPlan: path.join(run, "plan", "VERIFICATION_PLAN.json"),
      planRevisions: path.join(run, "plan-revisions"),
      repairPlans: path.join(run, "repair-plans"),
      coordination: path.join(run, "coordination.json"),
      transitionJournal: path.join(run, "transition-journal.json"),
      executionLedger: path.join(run, "execution-ledger.json"),
      executionSnapshot: path.join(run, "execution-snapshot.json"),
      controlCenterSnapshot: path.join(run, "control-center-snapshot.json"),
      promptSnapshots: path.join(run, "prompt-snapshots"),
      transactions: path.join(run, "transactions")
    };
  }

  timeline(projectRoot) {
    const paths = this.paths(projectRoot);
    return new MainChatTimeline({ledgerFile: path.join(paths.chats, "task-timeline.jsonl"), indexFile: path.join(paths.chats, "task-timeline-index.json")});
  }

  async readControlCenterSnapshot(projectRoot, taskId) {
    const current = await this.getTask(projectRoot, taskId);
    if (!current) return null;
    const snapshot = await readJson(current.paths.controlCenterSnapshot, null);
    if (!snapshot || snapshot.schemaVersion !== "ControlCenterSnapshot.v1" || snapshot.taskId !== current.task.taskId || snapshot.runId !== current.state.runId || !snapshot.detail) return null;
    return snapshot;
  }

  async writeControlCenterSnapshot(projectRoot, taskId, detail) {
    return this.queue(projectRoot, async () => {
      const current = await this.getTask(projectRoot, taskId);
      if (!current) return null;
      const snapshot = {schemaVersion:"ControlCenterSnapshot.v1",taskId:current.task.taskId,runId:current.state.runId,taskRevision:current.task.revision,runRevision:current.state.revision,planRevision:current.state.planRevision||null,generatedAt:now(),detail:JSON.parse(JSON.stringify(detail))};
      const semantic=value=>{
        if(Array.isArray(value))return value.map(semantic);
        if(!value||typeof value!=="object")return value;
        return Object.fromEntries(Object.entries(value).filter(([key])=>!new Set(["generatedAt","snapshotGeneratedAt"]).has(key)).map(([key,item])=>[key,semantic(item)]));
      };
      const existing=await readJson(current.paths.controlCenterSnapshot,null);
      if(existing?.schemaVersion===snapshot.schemaVersion&&JSON.stringify(semantic(existing))===JSON.stringify(semantic(snapshot))){
        Object.defineProperty(existing,"writeChanged",{value:false,enumerable:false});
        return existing;
      }
      await writeJsonAtomic(current.paths.controlCenterSnapshot,snapshot);
      Object.defineProperty(snapshot,"writeChanged",{value:true,enumerable:false});
      return snapshot;
    });
  }

  async refreshTaskInput(projectRoot, taskId) {
    const current = await this.getTask(projectRoot, taskId);
    if (!current) throw new Error("Задача не найдена.");
    const origin=current.task.origin?.kind==="ordinary-thread"?current.task.origin:null;
    const originProvenance={source:"ordinary-chat-origin",threadId:origin?.threadId||null};
    const originRecords=origin?[
      ...(Array.isArray(origin.transcript)?origin.transcript:[]).filter(record=>["user","assistant"].includes(record?.role)&&String(record?.text||"").trim()).map((record,index)=>({
        schemaVersion:1,
        kind:record.role,
        messageId:String(record.id||`origin-message-${current.task.taskId}-${index+1}`),
        body:String(record.text||""),
        createdAt:record.createdAt||current.task.createdAt,
        provenance:originProvenance
      })),
      ...(Array.isArray(origin.pendingQueue)?origin.pendingQueue:[]).filter(record=>String(record?.text||"").trim()).map((record,index)=>({
        schemaVersion:1,
        kind:"user",
        messageId:String(record.id||`origin-queued-message-${current.task.taskId}-${index+1}`),
        body:String(record.text||""),
        createdAt:record.createdAt||current.task.createdAt,
        provenance:{...originProvenance,source:"ordinary-chat-origin-queue"}
      }))
    ]:[];
    if(origin&&!originRecords.length&&String(current.task.intent.text||"").trim())originRecords.push({schemaVersion:1,kind:"user",messageId:current.task.intent.originalMessageId,body:current.task.intent.text,createdAt:current.task.createdAt,provenance:originProvenance});
    const timelineRecords = (await this.timeline(projectRoot).readAll({taskId}))
      .filter(record => record.kind === "user" || record.kind === "assistant")
      .map(record => ({
        schemaVersion: 1,
        kind: record.kind,
        messageId: record.messageId,
        body: String(record.body || ""),
        createdAt: record.createdAt,
        ...(record.provenance ? {provenance: record.provenance} : {provenance: {source: "unknown-legacy"}})
      }));
    const records=[],seen=new Set();
    for(const record of [...originRecords,...timelineRecords]){if(seen.has(record.messageId))continue;seen.add(record.messageId);records.push(record);}
    await writeAtomic(current.paths.taskInput, records.length ? `${records.map(record => JSON.stringify(record)).join("\n")}\n` : "");
    return {
      path: current.paths.taskInput,
      format: "jsonl",
      messageCount: records.length,
      originalMessageId: current.task.intent.originalMessageId
    };
  }

  async materializeTaskBasis(projectRoot, taskId) {
    const current = await this.getTask(projectRoot, taskId);
    if (!current) throw new Error("Задача не найдена.");
    const requiredDirect = current.task.sourceSet.members.some(source => source.role === "required" && !source.removedAt && !source.unresolvedReason);
    if (requiredDirect) return {created: false, path: current.paths.taskBasis, reason: "required-direct-source"};
    const messageIds = new Set([
      current.task.intent.originalMessageId,
      ...current.task.requirements.revisions.map(revision => revision.messageId)
    ].filter(Boolean));
    const records = (await this.timeline(projectRoot).projection({taskId}))
      .filter(record => record.kind === "user" && messageIds.has(record.messageId));
    if (!records.some(record => record.messageId === current.task.intent.originalMessageId)) {
      records.unshift({messageId: current.task.intent.originalMessageId, body: current.task.intent.text, createdAt: current.task.createdAt});
    }
    const unique = [], seen = new Set();
    for (const record of records) {
      if (seen.has(record.messageId)) continue;
      seen.add(record.messageId);
      unique.push(record);
    }
    const blocks = unique.map(record => `## Сообщение ${record.messageId}\n<!-- sm-message-id: ${record.messageId} -->\n\n${String(record.body || "").trim()}`);
    const markdown = `# Основание задачи\n\nЭто точная app-owned материализация исходной постановки и явно принятых изменений требований. Текст сохранён без пересказа; команды запуска, паузы и обсуждения внутри цитируемых сообщений не являются требованиями к продукту.\n\n${blocks.join("\n\n")}\n`;
    await writeAtomic(current.paths.taskBasis, markdown);
    return {created: true, path: current.paths.taskBasis, messageIds: unique.map(record => record.messageId), chars: markdown.length};
  }

  async materializeTaskAddendum(projectRoot, taskId) {
    const current = await this.getTask(projectRoot, taskId);
    if (!current) throw new Error("Задача не найдена.");
    const requiredDirect = current.task.sourceSet.members.some(source => source.role === "required" && !source.removedAt && !source.unresolvedReason);
    const revisions = current.task.requirements.revisions.filter(revision => revision.revision > 1);
    if (!requiredDirect || !revisions.length) return {created: false, path: current.paths.taskAddendum, reason: requiredDirect ? "no-accepted-delta" : "no-required-direct-source"};
    const messageIds = new Set(revisions.map(revision => revision.messageId).filter(Boolean));
    const records = (await this.timeline(projectRoot).projection({taskId}))
      .filter(record => record.kind === "user" && messageIds.has(record.messageId));
    const blocks = records.map(record => `## Изменение из сообщения ${record.messageId}\n<!-- sm-message-id: ${record.messageId} -->\n\n${String(record.body || "").trim()}`);
    const items = revisions.at(-1)?.items || [];
    if (!blocks.length && items.length) blocks.push(`## Принятые требования\n\n${items.map(item => `- ${item.text}`).join("\n")}`);
    const markdown = `# Дополнение к основанию задачи\n\nЭто точная app-owned материализация явно принятых изменений поверх required SourceSet. Основной документ не копируется.\n\n${blocks.join("\n\n")}\n`;
    await writeAtomic(current.paths.taskAddendum, markdown);
    return {created: true, path: current.paths.taskAddendum, messageIds: [...messageIds], chars: markdown.length};
  }

  async foundationDescriptor(projectRoot, taskId, {refreshInput = false} = {}) {
    const current = await this.getTask(projectRoot, taskId);
    if (!current) throw new Error("Задача не найдена.");
    const taskInput = refreshInput
      ? await this.refreshTaskInput(projectRoot, taskId)
      : {
          path: current.paths.taskInput,
          format: "jsonl",
          messageCount: Number(current.task.conversationCursor || 0) + 1,
          originalMessageId: current.task.intent.originalMessageId
        };
    const [basisExists, addendumExists] = await Promise.all([
      fs.access(current.paths.taskBasis).then(() => true, () => false),
      fs.access(current.paths.taskAddendum).then(() => true, () => false)
    ]);
    const directSources = current.task.sourceSet.members
      .filter(source => !source.removedAt)
      .map(source => ({
        sourceId: source.sourceId,
        kind: source.kind,
        role: source.role,
        locator: source.locator,
        unresolvedReason: source.unresolvedReason || null
      }));
    const persisted = current.state.foundation || null;
    const mode = basisExists
      ? "basis"
      : addendumExists
        ? "addendum"
        : directSources.some(source => source.role === "required" && !source.unresolvedReason)
          ? "direct"
          : persisted?.mode || "pending";
    return {
      mode,
      taskInput,
      directSources,
      basis: {path: current.paths.taskBasis, exists: basisExists},
      addendum: {path: current.paths.taskAddendum, exists: addendumExists},
      unrestrictedSourceReading: true
    };
  }

  async assertRequiredSourcesAvailable(projectRoot, task) {
    const root = path.resolve(projectRoot);
    const required = (task?.sourceSet?.members || []).filter(source => source.role === "required" && !source.removedAt);
    const documentIndex = required.some(source => source.locator?.scheme === "document-id") ? await this.storage.readDocumentIndex(projectRoot) : null;
    let canvasEntities=null;
    if(required.some(source=>source.locator?.scheme==="canvas-entity")){
      const loaded=await this.storage.loadCanvasProject(projectRoot,{repairInvalid:false}),snapshot=JSON.parse(loaded.projectJson);
      canvasEntities={capsules:new Set((snapshot.nodes||[]).map(item=>String(item.id))),groups:new Set((snapshot.groups||[]).map(item=>String(item.id)))};
    }
    const fail = (source, code, message) => {
      const error = new Error(message);
      error.code = code;
      error.sourceId = source.sourceId;
      throw error;
    };
    for (const source of required) {
      if (source.unresolvedReason) fail(source, source.locator?.scheme === "http" || source.locator?.scheme === "https" ? "ACCESS_DENIED" : "MISSING_SOURCE", `Обязательный источник ${source.sourceId} недоступен: ${source.unresolvedReason}`);
      if (["project-path", "external-path"].includes(source.locator?.scheme)) {
        const candidate = source.locator.scheme === "project-path" ? path.resolve(root, source.locator.value) : path.resolve(source.locator.value);
        if (source.locator.scheme === "project-path" && !(candidate === root || candidate.startsWith(`${root}${path.sep}`))) fail(source, "ACCESS_DENIED", `Обязательный источник ${source.sourceId} выходит за границы проекта.`);
        let real;
        try { real = await fs.realpath(candidate); }
        catch (error) { if (["ENOENT", "ENOTDIR"].includes(error?.code)) fail(source, "MISSING_SOURCE", `Обязательный источник ${source.sourceId} не найден.`); throw error; }
        if (source.locator.scheme === "project-path" && !(real === root || real.startsWith(`${root}${path.sep}`))) fail(source, "ACCESS_DENIED", `Обязательный источник ${source.sourceId} через ссылку выходит за границы проекта.`);
        const info = await fs.stat(real);
        if (!info.isFile()) fail(source, "MISSING_SOURCE", `Обязательный источник ${source.sourceId} не является файлом.`);
      }
      if (source.locator?.scheme === "document-id") {
        const documentId = String(source.locator.value || "");
        const standalone = (documentIndex?.standaloneDocuments || []).find(item => item.documentId === documentId);
        const linked = (documentIndex?.documents || []).find(item => item.documentId === documentId || item.id === documentId);
        const document = standalone || linked;
        if (!document) fail(source, "MISSING_SOURCE", `Обязательный документ ${source.sourceId} отсутствует в project catalog.`);
        if (standalone?.tombstone) fail(source, "SOURCE_TOMBSTONED", `Обязательный документ ${source.sourceId} удалён из project catalog.`);
        if (document?.available === false) fail(source, "MISSING_SOURCE", `Обязательный документ ${source.sourceId} недоступен.`);
        if (standalone) {
          const storeRoot = path.resolve(this.storage.pathsFor(projectRoot).store);
          const blob = path.resolve(storeRoot, ...String(standalone.blob || "").split("/"));
          if (!(blob === storeRoot || blob.startsWith(`${storeRoot}${path.sep}`))) fail(source, "ACCESS_DENIED", `Blob обязательного документа ${source.sourceId} выходит за project store.`);
          try { await fs.access(blob); }
          catch (error) { if (error?.code === "ENOENT") fail(source, "MISSING_SOURCE", `Blob обязательного документа ${source.sourceId} не найден.`); throw error; }
        }
      }
      if(source.locator?.scheme==="canvas-entity"){
        const id=String(source.locator.value||""),exists=source.kind==="group"?canvasEntities.groups.has(id):source.kind==="capsule"?canvasEntities.capsules.has(id):true;
        if(!exists)fail(source,"MISSING_SOURCE",`Обязательный Canvas ${source.kind} ${source.sourceId} больше не существует.`);
      }
    }
    const handoff=task?.implementationHandoff;
    if(handoff){
      for(const document of handoff.documents||[]){
        const candidate=path.resolve(String(document.sourcePath||""));
        const source=required.find(item=>item.kind==="file"&&path.resolve(item.locator?.scheme==="project-path"?path.resolve(root,item.locator.value):item.locator?.value||"")===candidate);
        let content;
        try{content=await fs.readFile(candidate);}catch(error){if(["ENOENT","ENOTDIR"].includes(error?.code))fail(source||{sourceId:null},"MISSING_SOURCE","Документ проверенного технического пакета отсутствует.");throw error;}
        const actual=`sha256:${crypto.createHash("sha256").update(content).digest("hex")}`;
        if(document.contentHash&&actual!==document.contentHash)fail(source||{sourceId:null},"SOURCE_CHANGED","Проверенный технический пакет изменился. Создайте его повторно после проверки.");
      }
    }
    return {checked: required.length};
  }

  async ensureProject(projectRoot, options = {}) {
    const key = path.resolve(projectRoot).toLowerCase();
    if (this.readyProjects.has(key)) {
      await this.syncProjectAgentInstructions(projectRoot);
      return this.readyProjects.get(key);
    }
    if (this.initializingProjects.has(key)) return this.initializingProjects.get(key);
    const operation = this.initializeProject(projectRoot, options).then(result => {
      this.readyProjects.set(key, result);
      return result;
    }).finally(() => this.initializingProjects.delete(key));
    this.initializingProjects.set(key, operation);
    return operation;
  }

  async initializeProject(projectRoot, options = {}) {
    const connected = await this.storage.connect(projectRoot, options);
    const paths = this.paths(projectRoot);
    await fs.mkdir(paths.agents, {recursive: true});
    await writeIfMissing(paths.workflowSettings, JSON.stringify(normalizeSettings({preset: "balanced", enabled: false}), null, 2));
    await writeIfMissing(paths.projectRules, "");
    await writeIfMissing(paths.modelTemplates, JSON.stringify({schemaVersion: 1, presets: PRESETS, custom: {}}, null, 2));
    await writeIfMissing(paths.sequences, JSON.stringify({schemaVersion: 1, nextTask: 1, nextRun: 1}, null, 2));
    await writeIfMissing(paths.workflowState, JSON.stringify({schemaVersion: 3, revision: 0, selectedTaskId: null, lastRunningTaskId: null, newTaskSlot: false, updatedAt: now()}, null, 2));
    await writeIfMissing(paths.contextIndex, "# Контекст проекта\n\nДокументы и выбранные капсулы появятся здесь после их добавления.\n");
    await this.syncProjectAgentInstructions(projectRoot);
    await this.initializeLightweightExecutionStore(projectRoot);
    await this.migrateV1Project(projectRoot);
    await this.migrateV2Project(projectRoot);
    await this.timeline(projectRoot).recoverTail();
    return {...connected, paths};
  }

  async syncProjectAgentInstructions(projectRoot) {
    const key = path.resolve(projectRoot).toLowerCase();
    if (this.agentSyncProjects.has(key)) return this.agentSyncProjects.get(key);
    const operation = this.performProjectAgentSync(projectRoot).finally(() => this.agentSyncProjects.delete(key));
    this.agentSyncProjects.set(key, operation);
    return operation;
  }

  projectAgentModules(projectRoot, instructionRead=null) {
    const paths = this.paths(projectRoot), sourceRoot = path.resolve(projectRoot);
    const workingRoot=path.resolve(this.storage.entryFor(projectRoot)?.[1]?.workingRoot||sourceRoot);
    return agentModules({
      projectId: paths.projectId,
      projectRoot: sourceRoot,
      projectStore: paths.store,
      rulesPath: paths.projectRules,
      contextIndexPath: paths.contextIndex,
      implementationDocsPath: paths.implementationDocs,
      autotestsRoot: path.join(workingRoot, "autotests"),
      managedLoggingRuntimeRoot: path.join(workingRoot, "__vsc_logging__"),
      projectAutotestsStore: paths.projectAutotests,
      projectLoggingStore: paths.projectLogging,
      projectCleanupStore: paths.projectCleanup,
      projectChecksStore: paths.projectChecks,
      tasksStore: paths.tasks,
      runsStore: paths.taskWorkspaces,
      instructionRead
    });
  }

  ordinaryAgentInstructions(projectRoot, selection, {routing=false}={}) {
    const read=require('../codex/ordinary-instruction-parts').resolve(selection);
    const modules=this.projectAgentModules(projectRoot,read);
    return modules[routing?'ordinary/AGENTS.md':'ordinary-direct/AGENTS.md'];
  }

  async performProjectAgentSync(projectRoot) {
    const paths=this.paths(projectRoot);
    const modules=this.projectAgentModules(projectRoot);
    const expected = Object.entries(modules).map(([relativePath, value]) => ({
      relativePath,
      file: path.join(paths.agents, ...relativePath.split("/")),
      content: `${String(value || "").trim()}\n`
    }));
    if (!expected.length || expected.some(item => !item.content.startsWith(AGENT_TEMPLATE_MARKER))) {
      throw Object.assign(new Error("Сгенерирован неполный комплект инструкций проекта."), {code:"PROJECT_AGENT_BUNDLE_INVALID"});
    }
    const changedFiles=[], unchangedFiles=[];
    for (const item of expected) {
      if (await writeIfChanged(item.file, item.content)) changedFiles.push(item.relativePath);
      else unchangedFiles.push(item.relativePath);
    }
    const legacyNames=["AGENTS.md","ordinary.md","task-dialogue.md","analysis-plan.md","execution.md","step-check.md","verification.md","human-check.md","project.md"],removedLegacyFiles=[];
    for (const name of legacyNames) {
      const file=path.join(paths.agents,name);
      try { await fs.rm(file); removedLegacyFiles.push(name); }
      catch (error) { if (error?.code !== "ENOENT") throw error; }
    }
    return {changedFiles,unchangedFiles,removedLegacyFiles};
  }

  async initializeLightweightExecutionStore(projectRoot) {
    const paths = this.paths(projectRoot);
    const markerFile = path.join(paths.settings, "smart-memory-lightweight-execution.json");
    const marker = await readJson(markerFile, null);
    if (marker?.schemaVersion === 1 && marker.executionOwner === "lightweight-dispatcher" && marker.status === "committed") return marker;
    const storeRoot = path.resolve(paths.store);
    const resetDirectories = [paths.tasks, paths.taskWorkspaces, path.join(paths.store, "coordination")].map(value => path.resolve(value));
    for (const target of resetDirectories) {
      const relative = path.relative(storeRoot, target);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw Object.assign(new Error("Некорректная граница очистки старого Smart Memory store."), {code:"UNSAFE_LIGHTWEIGHT_STORE_RESET"});
    }
    for (const target of resetDirectories) {
      await fs.rm(target, {recursive:true, force:true});
      await fs.mkdir(target, {recursive:true});
    }
    await writeJsonAtomic(paths.sequences, {schemaVersion:1, nextTask:1, nextRun:1});
    await writeJsonAtomic(paths.workflowState, {schemaVersion:3, revision:0, selectedTaskId:null, lastRunningTaskId:null, newTaskSlot:false, updatedAt:now()});
    const committed = {schemaVersion:1, executionOwner:"lightweight-dispatcher", status:"committed", legacyTasksDiscarded:true, committedAt:now()};
    await writeJsonAtomic(markerFile, committed);
    return committed;
  }

  async workingRoot(projectRoot) {
    const project = await this.ensureProject(projectRoot);
    return path.resolve(project.workingRoot || projectRoot);
  }

  async migrateV1Project(projectRoot) {
    const paths = this.paths(projectRoot);
    const markerFile = path.join(paths.settings, "smart-memory-v2-migration.json");
    const marker = await readJson(markerFile, null);
    if (marker?.schemaVersion === 2 && marker.status === "committed") return marker;
    const entries = await fs.readdir(paths.tasks, {withFileTypes: true}).catch(() => []);
    const legacy = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/^t-\d{6}\.json$/u.test(entry.name)) continue;
      const file = path.join(paths.tasks, entry.name);
      const task = await readJson(file, null);
      if (task?.schemaVersion === 1) legacy.push({file, task});
      else if (task?.schemaVersion > SCHEMA_VERSION) throw Object.assign(new Error("Store создан более новой версией Canvas; запись заблокирована."), {code: "NEWER_SCHEMA"});
    }
    const workflowState = await readJson(paths.workflowState, {});
    if (!legacy.length) {
      if (workflowState.schemaVersion !== 3) await writeJsonAtomic(paths.workflowState, {schemaVersion: 3, revision: Number(workflowState.revision || 0), selectedTaskId: workflowState.selectedTaskId || workflowState.currentTaskId || null, lastRunningTaskId: workflowState.lastRunningTaskId || null, newTaskSlot: false, updatedAt: now()});
      const committed = {schemaVersion: 2, status: "committed", migratedTasks: 0, committedAt: now()};
      await writeJsonAtomic(markerFile, committed);
      return committed;
    }
    const backupDir = path.join(paths.settings, "migration-v1-backup");
    await fs.mkdir(backupDir, {recursive: true});
    const converted = [];
    for (const {file, task: legacyTask} of legacy) {
      await writeIfMissing(path.join(backupDir, path.basename(file)), JSON.stringify(legacyTask, null, 2));
      const selectedRunId = legacyTask.runId || legacyTask.initialRunId || legacyTask.id.replace(/^t-/, "r-");
      const legacyPaths = this.taskPaths(projectRoot, legacyTask.id, selectedRunId);
      const oldState = await readJson(legacyPaths.state, {});
      await writeIfMissing(path.join(backupDir, `${selectedRunId}-state.json`), JSON.stringify(oldState, null, 2));
      const createdAt = legacyTask.createdAt || now();
      const messageId = `legacy-${legacyTask.id}`;
      const sources = [];
      for (const sourcePath of legacyTask.sourcePaths || []) sources.push(normalizeSourceRef(projectRoot, {kind: "file", path: sourcePath}, {messageId}));
      for (const capsuleId of legacyTask.selectedCapsuleIds || []) sources.push(normalizeSourceRef(projectRoot, {kind: "capsule", value: capsuleId}, {messageId, selectionMode: "capsule"}));
      for (const groupId of legacyTask.selectedGroupIds || []) sources.push(normalizeSourceRef(projectRoot, {kind: "group", value: groupId}, {messageId, selectionMode: "group"}));
      const task = createTaskRecord({taskId: legacyTask.id, runId: selectedRunId, projectId: legacyTask.projectId || paths.projectId, title: legacyTask.title, originalMessageId: messageId, instruction: (legacyTask.userMessages || []).join("\n\n"), settings: legacyTask.settings, accessMode: legacyTask.settings?.accessMode, sourceMembers: sources, createdAt});
      task.runIds = unique([...(legacyTask.runIds || []), selectedRunId]);
      task.dialogContextId = null;
      task.legacy = {attribution: "legacy-unscoped", threadIds: unique([legacyTask.threadId, legacyTask.activeThreadId, ...(legacyTask.threadIds || [])])};
      const activeLegacy = ["running", "queued"].includes(legacyTask.status) || ["analysis", "implementation", "step-check", "verification"].includes(oldState.phase);
      const terminalPhase = oldState.phase === "completed" ? "completed" : ["cancelled", "stopped"].includes(oldState.phase) ? "closed" : oldState.phase === "needs-attention" || oldState.phase === "failed" ? "needs-attention" : "paused";
      const run = createRunState({runId: selectedRunId, taskId: task.taskId, createdAt, phase: activeLegacy ? "paused" : terminalPhase});
      run.resumePhase = activeLegacy ? ({"step-check": "step-verification", verification: "final-verification"}[oldState.phase] || oldState.phase || "implementation") : null;
      run.recovery = {required: activeLegacy, reason: activeLegacy ? "legacy-active-migration" : null};
      run.error = oldState.error ? {class: "permanent", retryable: false, evidence: [{kind: "legacy-error", message: String(oldState.error?.message || oldState.error).slice(0, 500)}]} : null;
      converted.push({file, task, stateFile: legacyPaths.state, run});
    }
    for (const item of converted) {
      validateTaskRecord(item.task); validateRunState(item.run);
      await writeJsonAtomic(item.file, item.task);
      await writeJsonAtomic(item.stateFile, item.run);
    }
    await writeJsonAtomic(paths.workflowState, {schemaVersion: 3, revision: Number(workflowState.revision || 0), selectedTaskId: workflowState.selectedTaskId || workflowState.currentTaskId || converted[0]?.task.taskId || null, lastRunningTaskId: workflowState.lastRunningTaskId || null, newTaskSlot: false, updatedAt: now()});
    const committed = {schemaVersion: 2, status: "committed", migratedTasks: converted.length, committedAt: now()};
    await writeJsonAtomic(markerFile, committed);
    return committed;
  }

  async migrateV2Project(projectRoot) {
    const paths = this.paths(projectRoot);
    const markerFile = path.join(paths.settings, "smart-memory-v3-migration.json");
    const existingMarker = await readJson(markerFile, null);
    if (existingMarker?.schemaVersion === 3 && existingMarker.status === "committed") {
      await this.ensureInitialProjectBaseline(projectRoot);
      return existingMarker;
    }
    if (existingMarker?.schemaVersion === 3 && existingMarker.status === "reconcile-required") return existingMarker;
    await this.ensureInitialProjectBaseline(projectRoot);
    if (existingMarker?.schemaVersion === 3 && existingMarker.status === "V3_WRITTEN") return this.recoverV3MigrationMarker(projectRoot, markerFile, existingMarker);
    const entries = await fs.readdir(paths.tasks, {withFileTypes: true}).catch(() => []);
    const candidates = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/^t-.+\.json$/u.test(entry.name)) continue;
      const file = path.join(paths.tasks, entry.name);
      const task = await readJson(file, null);
      if (task?.schemaVersion > 3) throw Object.assign(new Error("Store создан более новой версией Canvas; запись заблокирована."), {code: "NEWER_SCHEMA"});
      if (task?.schemaVersion === 2) candidates.push({file, task});
    }
    if (!candidates.length) {
      const workflowState = await readJson(paths.workflowState, {});
      if (workflowState.schemaVersion !== 3) await writeJsonAtomic(paths.workflowState, {schemaVersion: 3, revision: Number(workflowState.revision || 0), selectedTaskId: workflowState.selectedTaskId || workflowState.currentTaskId || null, lastRunningTaskId: workflowState.lastRunningTaskId || null, newTaskSlot: Boolean(workflowState.newTaskSlot), updatedAt: now()});
      const committed = {schemaVersion: 3, status: "committed", migratedTasks: 0, committedAt: now()};
      await writeJsonAtomic(markerFile, committed);
      return committed;
    }
    const migrationId = existingMarker?.migrationId || stableId("migration-v2-v3");
    const backupDir = path.join(paths.settings, "migration-v2-v3-backup", migrationId);
    await fs.mkdir(backupDir, {recursive: true});
    const converted = [];
    for (const {file, task: predecessor} of candidates) {
      const runId = predecessor.selectedRunId || predecessor.runId || predecessor.runIds?.[0] || predecessor.taskId.replace(/^t-/, "r-");
      const runPaths = this.taskPaths(projectRoot, predecessor.taskId, runId);
      const oldState = await readJson(runPaths.state, null);
      if (!oldState || oldState.schemaVersion !== 2) throw Object.assign(new Error("Неполный v2 RunState; миграция остановлена без создания пустой записи."), {code: "MIGRATION_RECONCILE_REQUIRED"});
      const taskBackup = path.join(backupDir, `${path.basename(file)}.predecessor.json`);
      const stateBackup = path.join(backupDir, `${runId}.state.predecessor.json`);
      await writeIfMissing(taskBackup, JSON.stringify(predecessor, null, 2));
      await writeIfMissing(stateBackup, JSON.stringify(oldState, null, 2));
      const task = {...predecessor, schemaVersion: 3, transferRevision: Number.isInteger(predecessor.transferRevision) ? predecessor.transferRevision : 0, dialogContextId: predecessor.dialogContextId || null, thinkerWorkspaceId: predecessor.thinkerWorkspaceId || `thinker-${predecessor.projectId || paths.projectId}`, ideaLineageId: predecessor.ideaLineageId || `idea-${predecessor.taskId}`, transferRoute: predecessor.transferRoute || "PROJECT", directOrder: predecessor.directOrder || null, documentManifests: predecessor.documentManifests || {}, accessGrantRef: predecessor.accessGrantRef || null, predecessorRef: path.relative(paths.store, taskBackup).replace(/\\/g, "/"), updatedAt: predecessor.updatedAt || now()};
      const state = normalizeRunStateV3({...oldState, schemaVersion: 3, runId, taskId: predecessor.taskId, predecessorRef: path.relative(paths.store, stateBackup).replace(/\\/g, "/"), executionLedgerRef: `runs/${runId}/execution-ledger.json`});
      const active = ["analysis", "implementation", "step-verification", "named-verification", "waiting-overlap", "final-verification"].includes(state.phase);
      if (active) { state.resumePhase = state.phase; state.phase = "paused"; state.recovery = {required: true, reason: "v2-v3-migration"}; state.recoveryState = "RECONCILING"; }
      validateTaskRecord(task); validateRunState(state);
      const ledger = {schemaVersion: 1, runId, taskId: predecessor.taskId, revision: 0, assignments: [], attempts: [], dispatchIntents: [], incidents: active ? [{incidentId: stableId("incident"), type: "V2_MIGRATION_ACTIVE_RUN", status: "OPEN", evidenceRefs: [path.relative(paths.store, stateBackup).replace(/\\/g, "/")], recoveryCount: 0, createdAt: now()}] : [], recoveryCommands: [], updatedAt: now()};
      converted.push({file, task, stateFile: runPaths.state, state, ledger, ledgerFile: runPaths.executionLedger});
    }
    const prepared = {schemaVersion: 3, status: "V3_WRITTEN", migrationId, predecessorRefs: converted.map(item => ({taskId: item.task.taskId, task: item.task.predecessorRef, state: item.state.predecessorRef})), createdAt: existingMarker?.createdAt || now(), updatedAt: now()};
    await writeJsonAtomic(markerFile, prepared);
    for (const item of converted) {
      await writeJsonAtomic(item.file, item.task);
      await fs.mkdir(path.dirname(item.stateFile), {recursive: true});
      await writeJsonAtomic(item.stateFile, item.state);
      await writeJsonAtomic(item.ledgerFile, item.ledger);
    }
    const workflowState = await readJson(paths.workflowState, {});
    await writeJsonAtomic(paths.workflowState, {schemaVersion: 3, revision: Number(workflowState.revision || 0), selectedTaskId: workflowState.selectedTaskId || workflowState.currentTaskId || converted[0]?.task.taskId || null, lastRunningTaskId: workflowState.lastRunningTaskId || null, newTaskSlot: false, updatedAt: now()});
    const committed = {...prepared, status: "committed", committedAt: now()};
    await writeJsonAtomic(markerFile, committed);
    return committed;
  }

  async recoverV3MigrationMarker(projectRoot, markerFile, marker) {
    const paths = this.paths(projectRoot);
    const refs = Array.isArray(marker.predecessorRefs) ? marker.predecessorRefs : [];
    const failures = refs.length ? [] : [{taskId: null, reason: "predecessor-references-missing"}];
    const recoveredStates = [];
    const storeRoot = path.resolve(paths.store);
    const resolveStoreRef = value => {
      if (typeof value !== "string" || !value || path.isAbsolute(value)) return null;
      const resolved = path.resolve(storeRoot, value);
      return resolved.startsWith(`${storeRoot}${path.sep}`) ? resolved : null;
    };
    const safeRead = async file => {
      if (!file) return {value: null, error: new Error("invalid-ref")};
      try { return {value: await readJson(file, null), error: null}; }
      catch (error) { return {value: null, error}; }
    };
    for (const ref of refs) {
      if (!safeStorageId(ref?.taskId)) { failures.push({taskId: null, reason: "unsafe-task-id"}); continue; }
      const taskFile = path.join(paths.tasks, `${ref.taskId}.json`);
      const taskRead = await safeRead(taskFile);
      const taskBackupFile = resolveStoreRef(ref.task);
      const stateBackupFile = resolveStoreRef(ref.state);
      const taskBackupRead = await safeRead(taskBackupFile);
      const stateBackupRead = await safeRead(stateBackupFile);
      const predecessorTask = taskBackupRead.value;
      const predecessorState = stateBackupRead.value;
      const task = taskRead.value;
      const runId = task?.selectedRunId || predecessorTask?.selectedRunId || predecessorTask?.runId || predecessorTask?.runIds?.[0] || String(ref.taskId || "").replace(/^t-/, "r-");
      const runPaths = this.taskPaths(projectRoot, ref.taskId, runId);
      const stateRead = await safeRead(runPaths.state);
      const ledgerRead = await safeRead(runPaths.executionLedger);
      const state = stateRead.value;
      const ledger = ledgerRead.value;
      let validTask = false, validState = false;
      try { validateTaskRecord(task); validTask = task.predecessorRef === ref.task; } catch (_) {}
      try { validateRunState(state); validState = state.predecessorRef === ref.state; } catch (_) {}
      const validPredecessor = predecessorTask?.schemaVersion === 2 && predecessorState?.schemaVersion === 2;
      const validLedger = ledger && ledger.schemaVersion === 1 && ledger.taskId === ref.taskId && ledger.runId === runId
        && Number.isInteger(ledger.revision) && Array.isArray(ledger.assignments) && Array.isArray(ledger.attempts)
        && Array.isArray(ledger.dispatchIntents) && Array.isArray(ledger.incidents) && Array.isArray(ledger.recoveryCommands);
      if (!validTask || !validState || !validLedger || !validPredecessor) {
        failures.push({taskId: ref.taskId, reason: !validPredecessor ? "predecessor-missing-or-invalid" : !validTask ? "task-missing-or-invalid" : !validState ? "state-missing-or-invalid" : "ledger-missing-or-invalid"});
        let safeTask = validTask ? task : null;
        if (!safeTask && predecessorTask?.schemaVersion === 2) {
          safeTask = {...predecessorTask, schemaVersion: 3, transferRevision: Number.isInteger(predecessorTask.transferRevision) ? predecessorTask.transferRevision : 0, dialogContextId: predecessorTask.dialogContextId || null, thinkerWorkspaceId: predecessorTask.thinkerWorkspaceId || `thinker-${predecessorTask.projectId || paths.projectId}`, ideaLineageId: predecessorTask.ideaLineageId || `idea-${predecessorTask.taskId}`, transferRoute: predecessorTask.transferRoute || "PROJECT", directOrder: predecessorTask.directOrder || null, documentManifests: predecessorTask.documentManifests || {}, accessGrantRef: predecessorTask.accessGrantRef || null, predecessorRef: ref.task, updatedAt: predecessorTask.updatedAt || now()};
          try { validateTaskRecord(safeTask); await writeJsonAtomic(taskFile, safeTask); } catch (_) { safeTask = null; }
        }
        let safeSource = validState ? state : null;
        if (!safeSource && predecessorState?.schemaVersion === 2) safeSource = normalizeRunStateV3({...predecessorState, schemaVersion: 3, runId, taskId: ref.taskId, predecessorRef: ref.state, executionLedgerRef: `runs/${runId}/execution-ledger.json`});
        if (safeSource && safeTask) recoveredStates.push({paths: runPaths, state: safeSource});
        continue;
      }
    }
    if (!failures.length) {
      const committed = {...marker, status: "committed", recoveredAt: now(), committedAt: now()};
      await writeJsonAtomic(markerFile, committed);
      return committed;
    }
    const incidentId = stableId("incident-migration-reconcile");
    for (const item of recoveredStates) {
      const safeState = {
        ...item.state,
        phase: "needs-attention",
        canonicalStage: "EXECUTION",
        runStatus: "NEEDS_ATTENTION",
        recoveryState: "SAFE_HOLD",
        activePart: null,
        partSnapshot: null,
        recovery: {required: true, reason: "v2-v3-migration-incomplete"},
        error: {class: "permanent", retryable: false, evidence: [{kind: "migration-marker", ref: incidentId}]},
        revision: item.state.revision + 1,
        updatedAt: now()
      };
      validateRunState(safeState);
      await writeJsonAtomic(item.paths.state, safeState);
    }
    const reconcile = {...marker, status: "reconcile-required", recoveryState: "SAFE_HOLD", incident: {incidentId, type: "V2_V3_MIGRATION_INCOMPLETE", status: "OPEN", failures, createdAt: now()}, updatedAt: now()};
    await writeJsonAtomic(markerFile, reconcile);
    return reconcile;
  }

  readProjectRulesSync(projectRoot) {
    const paths = this.paths(projectRoot);
    let applyProjectRulesToSmartMemory = false;
    try {
      applyProjectRulesToSmartMemory = normalizeSettings(JSON.parse(fsSync.readFileSync(paths.workflowSettings, "utf8"))).applyProjectRulesToSmartMemory;
    } catch (_) {}
    try {
      const stat = fsSync.statSync(paths.projectRules);
      return {schemaVersion: 1, projectRoot: path.resolve(projectRoot), path: paths.projectRules, content: fsSync.readFileSync(paths.projectRules, "utf8"), applyProjectRulesToSmartMemory, updatedAt: stat.mtime.toISOString()};
    } catch (_) {
      return {schemaVersion: 1, projectRoot: path.resolve(projectRoot), path: paths.projectRules, content: "", applyProjectRulesToSmartMemory, updatedAt: null};
    }
  }

  async getProjectRules(projectRoot) {
    await this.ensureProject(projectRoot);
    return this.readProjectRulesSync(projectRoot);
  }

  async setProjectRules(projectRoot, value) {
    return this.queue(projectRoot, async () => {
      await this.ensureProject(projectRoot);
      const objectValue = typeof value === "object" && value ? value : {};
      const content = String(typeof value === "object" && value ? value.content : value || "");
    if (content.length > 200000) throw new Error("Правила проекта не могут быть больше 200 000 символов.");
      const currentSettings = await this.getSettings(projectRoot);
      const settingsPatch = Object.prototype.hasOwnProperty.call(objectValue, "applyProjectRulesToSmartMemory")
        ? {applyProjectRulesToSmartMemory: Boolean(objectValue.applyProjectRulesToSmartMemory)}
        : {};
      const nextSettings = Object.keys(settingsPatch).length
        ? updateSettings(currentSettings, settingsPatch)
        : currentSettings;
      await writeAtomic(this.paths(projectRoot).projectRules, content.replace(/\r\n/g, "\n"));
      if (Object.keys(settingsPatch).length) await writeJsonAtomic(this.paths(projectRoot).workflowSettings, nextSettings);
      return this.getProjectRules(projectRoot);
    });
  }

  async getSettings(projectRoot) {
    await this.ensureProject(projectRoot);
    const settings = normalizeSettings(await readJson(this.paths(projectRoot).workflowSettings, {}));
    return this.managedAccessService
      ? this.managedAccessService.effectiveSettings({projectId:this.paths(projectRoot).projectId,projectRoot,settings})
      : settings;
  }

  async setSettings(projectRoot, patch) {
    return this.queue(projectRoot, async () => {
      await this.ensureProject(projectRoot);
      const next = updateSettings(await this.getSettings(projectRoot), patch || {});
      if (this.managedAccessService) await this.managedAccessService.setProjectAccess({projectId:this.paths(projectRoot).projectId,projectRoot,accessMode:next.accessMode,confirmFullAccess:patch?.confirmFullAccess === true});
      await writeJsonAtomic(this.paths(projectRoot).workflowSettings, next);
      return next;
    });
  }

  async updateContextIndex(projectRoot, context) {
    const paths = this.paths(projectRoot);
    const lines = ["# Контекст проекта", "", `Источник полотна и капсул: ${this.storage.canvasSourcePath(projectRoot)}`, "", "## Выбранные капсулы", ""];
    if (context.selectedCapsuleIds.length) lines.push(...context.selectedCapsuleIds.map(id => `- ${id}`));
    else lines.push("- Нет выбранных капсул");
    lines.push("", "## Выбранные группы", "");
    if (context.selectedGroupIds.length) lines.push(...context.selectedGroupIds.map(id => `- ${id}`));
    else lines.push("- Нет выбранных групп");
    lines.push("", "## Документы и вложения", "");
    if (context.sourcePaths.length) lines.push(...context.sourcePaths.map(value => `- ${value}`));
    else lines.push("- Нет отдельных документов");
    await writeAtomic(paths.contextIndex, `${lines.join("\n")}\n`);
    return paths.contextIndex;
  }

  async nextIds(projectRoot) {
    const paths = this.paths(projectRoot);
    const sequence = await readJson(paths.sequences, {schemaVersion: 1, nextTask: 1, nextRun: 1});
    const taskId = `t-${String(Number(sequence.nextTask) || 1).padStart(6, "0")}`;
    const runId = `r-${String(Number(sequence.nextRun) || 1).padStart(6, "0")}`;
    await writeJsonAtomic(paths.sequences, {schemaVersion: 1, nextTask: (Number(sequence.nextTask) || 1) + 1, nextRun: (Number(sequence.nextRun) || 1) + 1});
    return {taskId, runId};
  }

  async nextRunId(projectRoot) {
    const paths = this.paths(projectRoot);
    const sequence = await readJson(paths.sequences, {schemaVersion: 1, nextTask: 1, nextRun: 1});
    const runId = `r-${String(Number(sequence.nextRun) || 1).padStart(6, "0")}`;
    await writeJsonAtomic(paths.sequences, {...sequence, schemaVersion: 1, nextRun: (Number(sequence.nextRun) || 1) + 1});
    return runId;
  }

  async getWorkflowState(projectRoot) {
    await this.ensureProject(projectRoot);
    return readJson(this.paths(projectRoot).workflowState, {schemaVersion: 3, revision: 0, selectedTaskId: null, lastRunningTaskId: null, newTaskSlot: false});
  }

  async markTaskRunning(projectRoot, taskId) {
    return this.queue(projectRoot, async () => {
      await this.ensureProject(projectRoot);
      const value = String(taskId || "").trim();
      if (!value || !await readJson(this.taskPaths(projectRoot, value).task, null)) throw new Error("Задача не найдена.");
      const current = await readJson(this.paths(projectRoot).workflowState, {schemaVersion: 3, revision: 0, selectedTaskId: null, lastRunningTaskId: null, newTaskSlot: false});
      if (current.lastRunningTaskId === value) return current;
      const next = {...current, schemaVersion: 3, revision: Number(current.revision || 0) + 1, lastRunningTaskId: value, updatedAt: now()};
      await writeJsonAtomic(this.paths(projectRoot).workflowState, next);
      return next;
    });
  }

  async setCurrentTask(projectRoot, taskId, {expectedCurrent = null} = {}) {
    expectedCurrent = expectedCurrent ? JSON.parse(JSON.stringify(expectedCurrent)) : null;
    return this.queue(projectRoot, async () => {
      await this.ensureProject(projectRoot);
      const value = taskId ? String(taskId) : null;
      if (value && !await readJson(this.taskPaths(projectRoot, value).task, null)) throw new Error("Задача не найдена.");
      const current = await readJson(this.paths(projectRoot).workflowState, {schemaVersion: 3, revision: 0});
      if (expectedCurrent) {
        const selected = await this.getTaskReadonly(projectRoot, expectedCurrent.taskId);
        if (current.selectedTaskId !== expectedCurrent.taskId || !selected?.state || selected.coverage?.complete !== true || selected.task.projectId !== expectedCurrent.projectId || selected.task.revision !== expectedCurrent.expectedTaskRevision || selected.task.selectedRunId !== expectedCurrent.runId || selected.state.runId !== expectedCurrent.runId) return current;
      }
      const next = {...current, schemaVersion: 3, revision: Number(current.revision || 0) + 1, selectedTaskId: value, newTaskSlot: false, updatedAt: now()};
      await writeJsonAtomic(this.paths(projectRoot).workflowState, next);
      return next;
    });
  }

  async selectNewTaskSlot(projectRoot) {
    return this.queue(projectRoot, async () => {
      await this.ensureProject(projectRoot);
      const current = await readJson(this.paths(projectRoot).workflowState, {schemaVersion: 3, revision: 0});
      const next = {...current, schemaVersion: 3, revision: Number(current.revision || 0) + 1, selectedTaskId: null, newTaskSlot: true, updatedAt: now()};
      await writeJsonAtomic(this.paths(projectRoot).workflowState, next);
      return next;
    });
  }

  async getCurrentTask(projectRoot) {
    const state = await this.getWorkflowState(projectRoot);
    return state.selectedTaskId ? this.getTask(projectRoot, state.selectedTaskId) : null;
  }

  async createTask(projectRoot, input = {}) {
    return this.queue(projectRoot, async () => {
      await this.ensureProject(projectRoot);
      const launchKey = String(input.launchKey || "").trim() || null;
      if (launchKey) {
        const existing = (await this.listTasks(projectRoot)).find(task => task.launchKey === launchKey);
        if (existing) {
          const workflowState = await readJson(this.paths(projectRoot).workflowState, {schemaVersion: 3, revision: 0});
          await writeJsonAtomic(this.paths(projectRoot).workflowState, {...workflowState, schemaVersion: 3, revision: Number(workflowState.revision || 0) + 1, selectedTaskId: existing.taskId, newTaskSlot: false, updatedAt: now()});
          return this.getTask(projectRoot, existing.taskId);
        }
      }
      const settings = normalizeSettings(input.settings || await this.getSettings(projectRoot));
      const locale=this.getInstructionLocale();
      const catalog=locale==='ru'?undefined:new (require('../localization/instruction-catalog').InstructionCatalog)();
      const instructionSet=require('./lightweight-prompts').localizedInstructions.capture(locale,catalog);
      const phaseInstructionSet=require('./phase-instruction-parts').capture(locale,catalog);
      const {taskId, runId} = await this.nextIds(projectRoot);
      const paths = this.taskPaths(projectRoot, taskId, runId);
      const accessGrantRef = input.accessGrantRef || (this.managedAccessService ? await this.managedAccessService.grantForTask({projectId:paths.projectId,projectRoot,accessMode:settings.accessMode}) : null);
      const context = collectContext(projectRoot, input);
      await this.updateContextIndex(projectRoot, context);
      const createdAt = now();
      const originalMessageId = String(input.originalMessageId || input.messageId || stableId("message"));
      const instruction = input.allowEmptyInstruction===true&&Object.prototype.hasOwnProperty.call(input,"instruction")
        ?String(input.instruction||"")
        :String(input.instruction || (input.userMessages || []).join("\n\n") || input.title || "");
      const sources = [];
      for (const sourcePath of context.sourcePaths) sources.push(normalizeSourceRef(projectRoot, {kind: "file", path: sourcePath}, {messageId: originalMessageId}));
       for (const capsuleId of context.directCapsuleIds) sources.push(normalizeSourceRef(projectRoot, {kind: "capsule", value: capsuleId}, {messageId: originalMessageId, selectionMode: "capsule"}));
       for (const capsuleId of context.groupMemberIds) sources.push(normalizeSourceRef(projectRoot, {kind: "capsule", value: capsuleId}, {messageId: originalMessageId, selectionMode: "group"}));
       for (const capsuleId of context.wholeMemberIds) sources.push(normalizeSourceRef(projectRoot, {kind: "capsule", value: capsuleId}, {messageId: originalMessageId, selectionMode: "whole"}));
      for (const groupId of context.selectedGroupIds) sources.push(normalizeSourceRef(projectRoot, {kind: "group", value: groupId}, {messageId: originalMessageId, selectionMode: "group"}));
      for (const direct of extractDirectUrls(instruction)) sources.push(normalizeSourceRef(projectRoot, {kind: "url", url: direct.url, unresolvedReason:direct.unresolvedReason}, {messageId: originalMessageId}));
      for (const attachment of input.attachments || []) {
        if (attachment?.sourcePath) continue;
        if (attachment?.documentId) sources.push(normalizeSourceRef(projectRoot, {kind: "document", documentId: attachment.documentId}, {messageId: originalMessageId}));
        else if (attachment?.snapshotPath || attachment?.stagedPath) sources.push(normalizeSourceRef(projectRoot, {kind: "document", documentId: `unresolved-${crypto.randomUUID()}`, unresolvedReason: "original-less attachment requires durable project document materialization"}, {messageId: originalMessageId}));
      }
      const dedupedSources=[],sourceKeys=new Set();for(const source of sources){const key=`${source.kind}:${source.dedupeKey||source.locator.scheme}:${source.locator.value}`;if(sourceKeys.has(key))continue;sourceKeys.add(key);dedupedSources.push(source);}
      const transferRoute=String(input.transferRoute||input.transfer?.route||"PROJECT").toUpperCase();
      const task = createTaskRecord({taskId, runId, projectId: paths.projectId, title: input.title, originalMessageId, instruction, settings, accessMode: settings.accessMode, accessGrantRef, sourceMembers: dedupedSources, initialRequirements:input.initialRequirements, thinkerWorkspaceId:input.thinkerWorkspaceId||input.transfer?.thinkerWorkspaceId, ideaLineageId:input.ideaLineageId||input.transfer?.ideaLineageId, transferRevision:Number.isInteger(input.transferRevision)?input.transferRevision:(input.transfer?1:0), transferRoute, directOrder:input.directOrder||input.transfer?.directOrder||null, documentManifests:input.documentManifests||input.transfer?.manifests||{}, origin:input.origin||null, createdAt});
      task.projectRoot = path.resolve(projectRoot);
      task.launchKey = launchKey;
      if(instructionSet)task.instructionSet=instructionSet;
      if(phaseInstructionSet)task.phaseInstructionSet=phaseInstructionSet;
      task.implementationHandoff = input.implementationHandoff ? JSON.parse(JSON.stringify(input.implementationHandoff)) : null;
      validateTaskRecord(task);
      const state = initialState(settings, createdAt, {taskId, runId, phase: "discussion"});
      await fs.mkdir(paths.run, {recursive: true});
      await writeJsonAtomic(paths.task, task);
      await writeJsonAtomic(paths.state, state);
      await writeJsonAtomic(paths.executionLedger, {schemaVersion: 1, runId, taskId, revision: 0, assignments: [], attempts: [], dispatchIntents: [], incidents: [], recoveryCommands: [], receipts: [], authoritativeResults: [], memoryRecords: [], promptSnapshots: [], stepEvents: [], candidateSnapshots: [], finalPipelines: [], findingBatches: [], updatedAt: createdAt});
      await writeIfMissing(path.join(paths.store, "coordination", "project-baseline.json"), JSON.stringify({schemaVersion: 1, revision: 0, projectId: paths.projectId, fingerprint: null, ownerEpoch: 0, owner: null, checkpointRef: null, updatedAt: createdAt}, null, 2));
      await writeJsonAtomic(paths.coordination, {schemaVersion: 2, revision: 0, leases: [], updatedAt: createdAt});
      const workflowState = await readJson(this.paths(projectRoot).workflowState, {schemaVersion: 3, revision: 0});
      await writeJsonAtomic(this.paths(projectRoot).workflowState, {...workflowState, schemaVersion: 3, revision: Number(workflowState.revision || 0) + 1, selectedTaskId: taskId, newTaskSlot: false, updatedAt: now()});
      if(input.recordInitialMessage!==false)await this.timeline(projectRoot).appendMessage({kind: "user", messageId: originalMessageId, taskId, taskLabel: task.title, body: instruction, createdAt, provenance: input.provenance || null});
      return {task: decorateTaskRecord(task, state), state, paths};
    });
  }

  async writeTaskMemory(task, state, {includePlan = true} = {}) {
    const paths = this.taskPaths(task.projectRoot, task.id, task.runId);
    const lines = [
      "# Текущая задача",
      "",
      `Проект: ${task.projectRoot}`,
      `Рабочий чат: ${task.activeThreadId || task.threadId}`,
      `Контекст проекта: ${paths.contextIndex}`
    ];
    if (includePlan) lines.push(`План: ${paths.plan}`);
    lines.push("", "## Указания пользователя", "");
    lines.push(...(task.userMessages.length ? task.userMessages.map(value => `- ${value}`) : ["- Смысл работы находится в выбранных документах и капсулах."]));
    lines.push("", "## Материалы", "");
    const materialPaths = unique([
      ...(task.sourcePaths || []),
      ...(task.attachments || []).map(item => item?.stagedPath || item?.path)
    ]);
    lines.push(...(materialPaths.length ? materialPaths.map(value => `- ${value}`) : [`- ${paths.contextIndex}`]));
    if(task.implementationHandoff){
      lines.push("", "## Проверенный технический пакет", "", `Пакет: ${task.implementationHandoff.packageId}`, `Ревизия: ${task.implementationHandoff.technicalRevision}`, `Главный документ: ${task.implementationHandoff.canonicalDocument}`, "Документы пакета доступны только для чтения и задают контракт внедрения.");
    }
    const effectivePhase = state.phase === "paused"
      ? state.phaseBeforePause
      : ["needs-attention", "failed"].includes(state.phase)
        ? state.phaseBeforeAttention || state.phaseBeforeFailure
        : state.phase;
    const position = effectivePhase === "analysis"
      ? state.analysisPass
      : ["implementation", "step-check"].includes(effectivePhase)
        ? state.implementationStep
        : state.verificationPass;
    lines.push("", "## Текущее положение", "", `Фаза: ${state.phase}`, ...(effectivePhase && effectivePhase !== state.phase ? [`Незавершённая фаза: ${effectivePhase}`] : []), `Проход или шаг: ${position}`);
    await writeAtomic(paths.taskMemory, `${lines.join("\n")}\n`);
    return paths.taskMemory;
  }

  async listTasks(projectRoot) {
    await this.ensureProject(projectRoot);
    const directory = this.paths(projectRoot).tasks;
    const entries = await fs.readdir(directory, {withFileTypes: true}).catch(() => []);
    const tasks = [];
    for (const entry of entries) {
      if (!entry.isFile() || !/^t-\d{6}\.json$/u.test(entry.name)) continue;
      const task = await readJson(path.join(directory, entry.name), null);
      if (task?.schemaVersion === SCHEMA_VERSION) {
        const state = await readJson(this.taskPaths(projectRoot, task.taskId, task.selectedRunId).state, null);
        tasks.push(decorateTaskRecord(task, state));
      }
    }
    return tasks.sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)));
  }

  async getTask(projectRoot, taskId) {
    const file = this.taskPaths(projectRoot, taskId).task;
    const task = await readJson(file, null);
    if (!task) return null;
    const paths = this.taskPaths(projectRoot, task.taskId, task.selectedRunId);
    const state = await readJson(paths.state, null);
    return {task: decorateTaskRecord(task, state), state, paths};
  }

  async #readPassiveJson(base,file,{signal,maxBytes=4*1024*1024}={}){
    const relative=path.relative(base.store,file);if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw new Error('Managed passive source escaped its native store.');
    const check=async()=>{let current=base.store;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);try{if((await fs.lstat(current)).isSymbolicLink())throw new Error('Linked managed source is unavailable.');}catch(error){if(error.code!=='ENOENT')throw error;}}};
    await check();const value=await new AtomicJsonStore({filePath:file}).readBounded(null,{signal,maxBytes});await check();return value;
  }

  async #passiveBinding(projectRoot,signal,withBinding=false){
    const paths=this.paths(projectRoot),binding=await new ProjectCatalogService({storage:this.storage}).resolveReadonly(paths.projectId,{signal});
    if(platformPathKey(binding.sourceRoot)!==platformPathKey(projectRoot))throw new Error('Managed project source binding changed.');return withBinding?{base:paths,binding}:paths;
  }

  async #taskSnapshotPassive(base,projectRoot,taskId,{runId=null,signal}={}){
    const paths=this.taskPaths(projectRoot,taskId),task=await this.#readPassiveJson(base,paths.task,{signal});if(task===null)return null;
    validateTaskRecord(task);if(task.taskId!==taskId||task.projectId!==base.projectId)throw new Error('Managed task identity is invalid.');
    const selectedRun=runId===null?task.selectedRunId:String(runId),runPaths=this.taskPaths(projectRoot,taskId,selectedRun),linked=task.runIds.includes(selectedRun),state=linked?await this.#readPassiveJson(base,runPaths.state,{signal}):null;
    if(state){validateRunState(state);if(state.taskId!==taskId||state.runId!==selectedRun)throw new Error('Managed selected run identity is invalid.');}
    const latest=await this.#readPassiveJson(base,paths.task,{signal});if(JSON.stringify(task)!==JSON.stringify(latest))throw Object.assign(new Error('Managed task changed during passive read.'),{code:'READ_SOURCE_CHANGED'});
    return {task,state,coverage:{complete:state!==null,reason:!linked?'RUN_NOT_LINKED':state===null?'RUN_UNAVAILABLE':null},selectedRunId:selectedRun};
  }

  async getTaskReadonly(projectRoot,taskId,options={}){
    const base=await this.#passiveBinding(projectRoot,options.signal);return this.#taskSnapshotPassive(base,projectRoot,taskId,options);
  }

  async readTaskTimelineReadonly(projectRoot,taskId,{runId,signal,...options}={}){
    const base=await this.#passiveBinding(projectRoot,signal),before=await this.#taskSnapshotPassive(base,projectRoot,taskId,{runId:runId??null,signal});
    if(!before?.state)throw Object.assign(Error('Native timeline needs a linked managed task/run.'),{code:'CENTER_DETAIL_UNAVAILABLE'});
    const page=await this.timeline(projectRoot).pageReadonly({...options,taskId,runId:before.selectedRunId,signal});
    const after=await this.#taskSnapshotPassive(base,projectRoot,taskId,{runId:before.selectedRunId,signal});await this.#passiveBinding(projectRoot,signal);
    if(JSON.stringify(before)!==JSON.stringify(after))throw Object.assign(Error('Managed task changed during timeline read.'),{code:'CENTER_READ_CHANGED'});return page;
  }

  async readTaskEventsReadonly(projectRoot,taskId,{runId,signal,cursor=null,limit=30,maxBytes,maxLineBytes,maxPayloadBytes}={}){
    const {readWorkflowEventPage,validateEventReadOptions}=require('./workflow-event-readonly');
    const options={cursor,limit,maxBytes,maxLineBytes,maxPayloadBytes};
    validateEventReadOptions(options);signal?.throwIfAborted();
    if(!safeStorageId(taskId)||runId!==undefined&&!safeStorageId(runId))throw Object.assign(Error('Exact managed event task/run is invalid.'),{code:'TARGET_MISMATCH'});
    const original=await this.#passiveBinding(projectRoot,signal,true),{base}=original;
    const before=await this.#taskSnapshotPassive(base,projectRoot,taskId,{runId:runId===undefined?null:runId,signal});
    if(!before?.state)throw Object.assign(Error('Native events need a linked saved task/run.'),{code:'TARGET_MISMATCH'});
    const page=await readWorkflowEventPage({...options,storeRoot:base.store,eventsRoot:base.events,projectId:base.projectId,taskId,runId:before.selectedRunId,signal,sanitize:sanitizeLogValue});
    const after=await this.#taskSnapshotPassive(base,projectRoot,taskId,{runId:before.selectedRunId,signal});
    const current=await this.#passiveBinding(projectRoot,signal,true);
    const bindingIdentity=value=>JSON.stringify([value.base,value.binding.projectUuid,value.binding.canonicalStoreRoot,value.binding.sourceRoot,value.binding.workingRoot,value.binding.entry.storeDir,value.binding.entry.accessMode]);
    signal?.throwIfAborted();
    if(JSON.stringify(before)!==JSON.stringify(after)||bindingIdentity(original)!==bindingIdentity(current))throw Object.assign(Error('Managed owner changed during event read.'),{code:'CENTER_READ_CHANGED'});
    return page;
  }

  async readRunDocumentReadonly(projectRoot,taskId,runId,name,{signal}={}){
    const allowed=new Set(['plan','verificationPlan','executionLedger','executionSnapshot','transitionJournal']);
    if(!allowed.has(name))throw Object.assign(new Error('Unknown native managed document.'),{code:'TARGET_MISMATCH'});
    if(typeof runId!=='string'||!runId)throw Object.assign(new Error('Exact managed run is required.'),{code:'TARGET_MISMATCH'});
    const base=await this.#passiveBinding(projectRoot,signal),before=await this.#taskSnapshotPassive(base,projectRoot,taskId,{runId,signal});
    if(!before?.state)throw Object.assign(new Error('Managed document needs its linked saved run.'),{code:'CENTER_DETAIL_UNAVAILABLE'});
    const value=await this.#readPassiveJson(base,this.taskPaths(projectRoot,taskId,runId)[name],{signal});
    if(value!==null&&(typeof value!=='object'||Array.isArray(value)||value.taskId!==undefined&&value.taskId!==taskId||value.runId!==undefined&&value.runId!==runId))throw Object.assign(new Error('Managed native document identity is invalid.'),{code:'TARGET_MISMATCH'});
    const after=await this.#taskSnapshotPassive(base,projectRoot,taskId,{runId,signal});
    if(JSON.stringify(before)!==JSON.stringify(after))throw Object.assign(new Error('Managed run changed during document read.'),{code:'CENTER_READ_CHANGED'});
    return value;
  }

  async listTasksReadonly(projectRoot,{afterId=null,limit=30,maxEntries=5000,signal}={}){
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(maxEntries)||maxEntries<1||maxEntries>10000)throw new TypeError('Invalid managed task page budget.');if(afterId!==null&&!safeStorageId(afterId))throw new Error('Invalid managed task cursor.');
    const base=await this.#passiveBinding(projectRoot,signal),names=[],issues=[];let handle,limited=false;
    try{if((await fs.lstat(base.tasks)).isSymbolicLink())throw new Error('Linked managed task directory is unavailable.');handle=await fs.opendir(base.tasks);}catch(error){if(error.code==='ENOENT')return {records:[],nextCursor:null,coverage:{complete:true,storeAbsent:true}};throw error;}
    try{let entry,scanned=0;while((entry=await handle.read())){signal?.throwIfAborted();if(++scanned>maxEntries){limited=true;break;}if(entry.isSymbolicLink()){issues.push({code:'MANAGED_TASK_LINK'});continue;}if(entry.isFile()&&/^t-\d{6}\.json$/u.test(entry.name))names.push(entry.name.slice(0,-5));}}finally{await handle.close();}
    const available=names.sort().filter(name=>afterId===null||name>afterId),records=[];
    for(const taskId of available.slice(0,limit)){signal?.throwIfAborted();try{const value=await this.#taskSnapshotPassive(base,projectRoot,taskId,{signal});if(!value)throw new Error('Listed managed task is absent.');const {task,state}=value;records.push({projectId:task.projectId,taskId:task.taskId,title:task.title,runId:value.selectedRunId,taskRevision:task.revision,revision:state?.revision??null,overviewBrief:managedOverviewBrief(task,state,value.selectedRunId),phase:state?.phase??null,runStatus:state?.runStatus??null,createdAt:task.createdAt,updatedAt:task.updatedAt,coverage:value.coverage});}catch(error){if(signal?.aborted)throw error;issues.push({taskId,code:'MANAGED_TASK_UNAVAILABLE'});}}
    return {records,nextCursor:!limited&&available.length>limit?available[limit-1]:null,coverage:{complete:!limited&&!issues.length&&records.every(record=>record.coverage.complete),directoryLimited:limited,issues}};
  }

  async updateTask(projectRoot, taskId, patch, expectedRevision = null) {
    return this.queue(projectRoot, async () => {
      const current = await this.getTask(projectRoot, taskId);
      if (!current) throw new Error("Задача не найдена.");
      if (expectedRevision != null && current.task.revision !== expectedRevision) throw Object.assign(new Error("TaskRecord уже изменился в другом ходе."), {code: "REVISION_CONFLICT"});
      if(Object.hasOwn(patch,"instructionSet")||Object.hasOwn(patch,"phaseInstructionSet"))throw Object.assign(Error("Smart Memory instructions are immutable."),{code:"SMART_MEMORY_INSTRUCTION_CHANGED"});
      const task = {...current.task, ...patch, taskId: current.task.taskId, schemaVersion: SCHEMA_VERSION, revision: current.task.revision + 1, updatedAt: now()};
      validateTaskRecord(task);
      await writeJsonAtomic(current.paths.task, task);
      return decorateTaskRecord(task, current.state);
    });
  }

  async updateFutureSettings(projectRoot, taskId, value, {messageId = "project-settings-future"} = {}) {
    return this.queue(projectRoot, async () => {
      const current=await this.getTask(projectRoot,taskId);
      if(!current)throw new Error("Задача не найдена.");
      // A run is an immutable snapshot of its settings. Project-level changes
      // affect the selected task only while it is still in discussion.
      if(current.state.phase!=="discussion")return current.task;
      const incoming=normalizeSettings(value||{}),before=current.task.settingsBaseline;
      const candidate=normalizeSettings({...before,...incoming,routes:{...before.routes,...incoming.routes}});
      const behavior=value=>JSON.stringify(Object.fromEntries(Object.entries(value||{}).filter(([key])=>key!=="updatedAt")));
      if(behavior(candidate)===behavior(before))return current.task;
      const revision=(current.task.settingsHistory.at(-1)?.revision||0)+1,at=now();
      const nextAccessMode=candidate.accessMode;
      const accessGrantRef=this.managedAccessService?await this.managedAccessService.grantForTask({projectId:current.task.projectId,projectRoot,accessMode:nextAccessMode}):current.task.accessGrantRef;
      const task={...current.task,settingsBaseline:candidate,settingsHistory:[...current.task.settingsHistory,{revision,messageId,settings:candidate,scope:"all-not-started",createdAt:at}],accessMode:nextAccessMode,accessGrantRef,revision:current.task.revision+1,updatedAt:at};
      validateTaskRecord(task);
      await writeJsonAtomic(current.paths.task,task);
      return decorateTaskRecord(task,current.state);
    });
  }

  async appendTaskMessage(projectRoot, taskId, {kind, messageId = stableId("message"), body, createdAt = now(), provenance = null}) {
    const current = await this.getTask(projectRoot, taskId);
    if (!current) throw new Error("Задача не найдена.");
    if (!["user", "assistant"].includes(kind)) throw new Error("Task timeline принимает только user/assistant message.");
    const record = await this.timeline(projectRoot).appendMessage({kind, messageId, taskId, taskLabel: current.task.title, body, createdAt, provenance});
    await this.updateTask(projectRoot, taskId, {conversationCursor: current.task.conversationCursor + 1}, current.task.revision);
    return record;
  }

  async materializeMessageAttachments(projectRoot, attachments = [], messageId = null) {
    const result = [];
    for (const attachment of attachments || []) {
      if (attachment?.sourcePath) {
        result.push({...attachment, sourcePath: path.resolve(attachment.sourcePath)});
        continue;
      }
      const staged = attachment?.stagedPath || attachment?.openPath;
      if (!staged) throw new Error(`У вложения ${attachment?.name || "без имени"} нет оригинала или materialization payload.`);
      const document = await this.storage.materializeProjectDocument(projectRoot, {
        sourcePath: staged,
        name: attachment.name,
        mediaType: attachment.mediaType,
        provenance: {messageId, origin: attachment.origin || "attachment"}
      });
      result.push({...attachment, sourcePath: null, stagedPath: null, openPath: null, documentId: document.documentId});
    }
    return result;
  }

  async appendUserMessageWithSources(projectRoot, taskId, {messageId = stableId("message"), body, attachments = [], canvasContext = null, createdAt = now(), provenance = null}) {
    return this.queue(projectRoot, async () => {
      const current = await this.getTask(projectRoot, taskId);
      if (!current) throw new Error("Задача не найдена.");
      const task = JSON.parse(JSON.stringify(current.task));
      const context = collectContext(projectRoot, {attachments, canvasContext});
      const additions = [];
      for (const sourcePath of context.sourcePaths) additions.push(normalizeSourceRef(projectRoot, {kind: "file", path: sourcePath}, {messageId}));
       for (const capsuleId of context.directCapsuleIds) additions.push(normalizeSourceRef(projectRoot, {kind: "capsule", value: capsuleId}, {messageId, selectionMode: "capsule"}));
       for (const capsuleId of context.groupMemberIds) additions.push(normalizeSourceRef(projectRoot, {kind: "capsule", value: capsuleId}, {messageId, selectionMode: "group"}));
       for (const capsuleId of context.wholeMemberIds) additions.push(normalizeSourceRef(projectRoot, {kind: "capsule", value: capsuleId}, {messageId, selectionMode: "whole"}));
      for (const groupId of context.selectedGroupIds) additions.push(normalizeSourceRef(projectRoot, {kind: "group", value: groupId}, {messageId, selectionMode: "group"}));
      for (const direct of extractDirectUrls(body)) additions.push(normalizeSourceRef(projectRoot, {kind: "url", url: direct.url, unresolvedReason:direct.unresolvedReason}, {messageId}));
      for (const attachment of attachments) if (attachment?.documentId) additions.push(normalizeSourceRef(projectRoot, {kind: "document", documentId: attachment.documentId}, {messageId}));
       let sourceSetChanged=false;const duplicateAttempts=[];
       for (const source of additions) {
         const key = `${source.kind}:${source.dedupeKey || source.locator.value}`;
         const duplicate=task.sourceSet.members.find(item => !item.removedAt && `${item.kind}:${item.dedupeKey || item.locator.value}` === key);
         if (!duplicate) {
           task.sourceSet.members.push(source);
           sourceSetChanged=true;
         } else duplicateAttempts.push({sourceId:duplicate.sourceId,attemptedSourceId:source.sourceId});
       }
       if(sourceSetChanged)task.sourceSet.revision+=1;
      task.conversationCursor += 1;
      task.revision += 1;
      task.updatedAt = createdAt;
      validateTaskRecord(task);
      await writeJsonAtomic(current.paths.task, task);
       const record = await this.timeline(projectRoot).appendMessage({kind: "user", messageId, taskId, taskLabel: task.title, body, createdAt, provenance});
       for(const duplicate of duplicateAttempts)await this.appendEvent(projectRoot,{type:"workflow.source.add-idempotent",taskId,messageId,...duplicate});
      return {record, task: decorateTaskRecord(task, current.state)};
    });
  }

  async applyTaskActionBatch(projectRoot, batch) {
    return this.queue(projectRoot, async () => {
      const current = await this.getTask(projectRoot, batch?.taskId);
      if (!current) throw new Error("Задача не найдена.");
      validateActionBatch(batch, current.task, current.state);
      let task = JSON.parse(JSON.stringify(current.task));
      let state = JSON.parse(JSON.stringify(current.state));
      const at = now();
      if (batch.requirementDelta) {
        const active = task.requirements.activeRevision;
        if (batch.requirementDelta.baseRevision !== active) throw Object.assign(new Error("Requirement revision уже изменилась."), {code: "REVISION_CONFLICT"});
        const revision = active + 1;
        const previous=task.requirements.revisions.find(item=>item.revision===active)?.items||[],incoming=Array.isArray(batch.requirementDelta.items)?batch.requirementDelta.items:[],removed=new Set(batch.requirementDelta.removeIds||[]),byId=new Map((batch.requirementDelta.replace===true?[]:previous).filter(item=>!removed.has(item.id)).map(item=>[item.id,item]));
        for(const item of incoming){const id=String(item?.id||stableId("requirement"));byId.set(id,{...item,id,messageId:batch.requirementDelta.messageId});}
        task.requirements.revisions.push({revision, baseRevision: active, messageId: batch.requirementDelta.messageId, items:[...byId.values()]});
        task.requirements.activeRevision = revision;
      }
      let lifecycleIntent = null,sourceSetChanged=false;
      for (const action of batch.actions || []) {
        if (action.type === "add-source") {
          const source = normalizeSourceRef(projectRoot, action.source, {messageId: action.messageId || batch.messageId});
          const duplicate = task.sourceSet.members.find(item => !item.removedAt && (item.sourceId === source.sourceId || `${item.kind}:${item.dedupeKey || item.locator.value}` === `${source.kind}:${source.dedupeKey || source.locator.value}`));
          if (!duplicate) { task.sourceSet.members.push(source); sourceSetChanged=true; }
        } else if (action.type === "remove-source") {
          const source = task.sourceSet.members.find(item => item.sourceId === action.sourceId && !item.removedAt);
          if (!source) throw new Error(`Источник ${action.sourceId} не найден или уже удалён.`);
          source.removedAt = at; sourceSetChanged=true;
        } else if (action.type === "update-settings") {
          const {accessMode: _ignoredAccessMode, confirmFullAccess: _ignoredConfirmation, ...allowedPatch} = action.patch || {};
          const settings = normalizeSettings({...task.settingsBaseline, ...allowedPatch, accessMode:task.accessMode});
          const revision = (task.settingsHistory.at(-1)?.revision || 0) + 1;
          task.settingsHistory.push({revision, messageId: action.messageId || batch.messageId, settings, createdAt: at});
          task.settingsBaseline = settings;
        } else if (action.type === "close") {
          state.resumePhase = null; state.phase = "closed"; state.activePart = null; state.partSnapshot = null;
        } else lifecycleIntent = {intentId: stableId("intent"), action: action.type, payload: action, createdAt: at};
      }
      if(sourceSetChanged)task.sourceSet.revision+=1;
      task.revision += 1; task.updatedAt = at;
      state.revision += 1; state.updatedAt = at;
      if (lifecycleIntent) state.pendingIntent = lifecycleIntent;
      validateTaskRecord(task); validateRunState(state);
      const transactionId = stableId("tx");
      const transaction = createTransactionRecord({txId: transactionId, kind: "workflow-action-batch", expectedRevisions: {task: current.task.revision, run: current.state.revision}, intendedEffects: [{type: "task", taskId: task.taskId}, {type: "run", runId: state.runId}]});
      await fs.mkdir(current.paths.transactions, {recursive: true});
      await writeJsonAtomic(path.join(current.paths.transactions, `${transactionId}.json`), transaction);
      const journal = {schemaVersion: 2, transactionId, status: "prepared", taskId: task.taskId, runId: state.runId, expectedTaskRevision: current.task.revision, expectedRunRevision: current.state.revision, nextTaskRevision: task.revision, nextRunRevision: state.revision, lifecycleIntent, nextTask: task, nextState: state, createdAt: at};
      await writeJsonAtomic(current.paths.transitionJournal, journal);
      await writeJsonAtomic(current.paths.task, task);
      await writeJsonAtomic(current.paths.state, state);
      await writeJsonAtomic(path.join(current.paths.transactions, `${transactionId}.json`), {...transaction, state: "CONTROL_COMMITTED", controlReceipts: [{taskRevision: task.revision, runRevision: state.revision}], updatedAt: now()});
      const {nextTask: _taskPayload, nextState: _statePayload, ...marker} = journal;
      await writeJsonAtomic(current.paths.transitionJournal, {...marker, status: "committed", committedAt: now()});
      await writeJsonAtomic(path.join(current.paths.transactions, `${transactionId}.json`), {...transaction, state: "PUBLISHED", controlReceipts: [{taskRevision: task.revision, runRevision: state.revision}], updatedAt: now()});
      return {task, state, lifecycleIntent};
    });
  }

  async requestRestart(projectRoot, taskId, {expectedRunRevision = null, source = "ui"} = {}) {
    return this.queue(projectRoot, async () => {
      const current = await this.getTask(projectRoot, taskId);
      if (!current) throw new Error("Задача не найдена.");
      if (expectedRunRevision != null && current.state.revision !== expectedRunRevision) throw Object.assign(new Error("Состояние задачи уже изменилось."), {code:"REVISION_CONFLICT"});
      if (current.state.pendingIntent?.action === "restart") return current.state.pendingIntent;
      const pendingIntent={intentId:stableId("intent"),action:"restart",payload:{type:"restart",source},createdAt:now()};
      const state={...current.state,pendingIntent,revision:current.state.revision+1,updatedAt:now()};
      validateRunState(state);
      await writeJsonAtomic(current.paths.state,state);
      return pendingIntent;
    });
  }

  async consumePendingIntent(projectRoot, taskId, intentId) {
    return this.queue(projectRoot, async () => {
      const current=await this.getTask(projectRoot,taskId);
      if(!current)throw new Error("Задача не найдена.");
      const pending=current.state.pendingIntent;
      if(!pending||pending.intentId!==intentId)throw Object.assign(new Error("Запрос уже обработан или устарел."),{code:"STALE_INTENT"});
      const state={...current.state,pendingIntent:null,revision:current.state.revision+1,updatedAt:now()};
      validateRunState(state);
      await writeJsonAtomic(current.paths.state,state);
      return {intent:pending,task:current.task,state};
    });
  }

  async publishPlanRevision(projectRoot, taskId, markdown, {expectedRunRevision, plan, transitionId = null, validationOptions = {}} = {}) {
    return this.queue(projectRoot, async () => {
      const current = await this.getTask(projectRoot, taskId);
      if (!current) throw new Error("Задача не найдена.");
      if (transitionId && current.state.lastPlanTransitionId === transitionId) return {revision:current.state.planRevision,markdown:await (plan||new (require("./workflow-plan").WorkflowPlan)()).read(current.paths.plan),state:current.state,replayed:true};
      if (expectedRunRevision != null && current.state.revision !== expectedRunRevision) throw Object.assign(new Error("RunState уже изменился."), {code: "REVISION_CONFLICT"});
      const previousRevision = Number(current.state.planRevision || 0);
      const service = plan || new (require("./workflow-plan").WorkflowPlan)();
      if(require("./workflow-plan").isJsonPlanPath(current.paths.plan)){
        const dag=await service.dag(current.paths.plan,{strict:true});
        const revision=previousRevision+1,revisionRoot=path.join(current.paths.planRevisions,String(revision));
        await fs.mkdir(current.paths.planRevisions,{recursive:true});
        await fs.cp(current.paths.planRoot,revisionRoot,{recursive:true,force:true});
        const oldSteps=new Map((current.state.planSteps||[]).map(step=>[step.stepId,step]));
        const planSteps=dag.nodes.map((step,index)=>({stepId:step.id,number:index+1,title:step.title,kind:step.kind,dispatchOnly:step.dispatchOnly,dependencies:[...step.dependencies],status:oldSteps.get(step.id)?.status==="completed"?"completed":"pending"}));
        const state={...current.state,revision:current.state.revision+1,planRevision:revision,lastPlanTransitionId:transitionId||current.state.lastPlanTransitionId||null,planSteps,updatedAt:now()};
        validateRunState(state);await writeJsonAtomic(current.paths.state,state);
        return {revision,markdown:await service.read(current.paths.plan),state,json:true};
      }
      const previous = previousRevision ? await fs.readFile(path.join(current.paths.planRevisions, `${previousRevision}.md`), "utf8").catch(error => error?.code === "ENOENT" ? "" : Promise.reject(error)) : "";
      const revision = previousRevision + 1;
      const planModule = require("./workflow-plan");
      const normalized = planModule.setPlanRevisionMetadata(planModule.normalizeStepIds(markdown, previous), revision);
      service.validator.assert(normalized, validationOptions);
      await fs.mkdir(current.paths.planRevisions, {recursive: true});
      await writeAtomic(path.join(current.paths.planRevisions, `${revision}.md`), normalized);
      await writeAtomic(current.paths.plan, normalized);
      const oldSteps=new Map((current.state.planSteps||[]).map(step=>[step.stepId,step]));
      const dag=planModule.assertPlanDag(normalized,{strict:false});
      const planSteps=dag.nodes.map((step,index)=>({stepId:step.id,number:index+1,title:step.title,kind:step.kind,dispatchOnly:step.dispatchOnly,dependencies:[...step.dependencies],status:step.dispatchOnly?"dispatch-only":oldSteps.get(step.id)?.status==="completed"?"completed":"pending"}));
      const state = {...current.state, revision: current.state.revision + 1, planRevision: revision, lastPlanTransitionId:transitionId||current.state.lastPlanTransitionId||null, planSteps, updatedAt: now()};
      validateRunState(state);
      await writeJsonAtomic(current.paths.state, state);
      return {revision, markdown: normalized, state};
    });
  }

  async readCoordination(projectRoot, taskId) {
    const current = await this.getTask(projectRoot, taskId);
    if (!current) throw new Error("Задача не найдена.");
    return readJson(current.paths.coordination, {schemaVersion: 2, revision: 0, leases: []});
  }

  async writeCoordination(projectRoot, taskId, value, expectedRevision = null) {
    return this.queue(projectRoot, async () => {
      const current = await this.getTask(projectRoot, taskId);
      if (!current) throw new Error("Задача не найдена.");
      const existing = await readJson(current.paths.coordination, {schemaVersion: 2, revision: 0, leases: []});
      if (expectedRevision != null && existing.revision !== expectedRevision) throw Object.assign(new Error("Coordination map уже изменена."), {code: "REVISION_CONFLICT"});
      await writeJsonAtomic(current.paths.coordination, value);
      return value;
    });
  }

  async bindTaskThread(projectRoot, taskId, threadId) {
    const value = String(threadId || "").trim();
    if (!value) throw new Error("Нужен task dialogue context для продолжения задачи.");
    const current = await this.getTask(projectRoot, taskId);
    if (!current) throw new Error("Задача не найдена.");
    return this.updateTask(projectRoot, taskId, {dialogContextId: value}, current.task.revision);
  }

  async restartTask(projectRoot, taskId, {threadId = null, launchKey = null} = {}) {
    return this.queue(projectRoot, async () => {
      const current = await this.getTask(projectRoot, taskId);
      if (!current) throw new Error("Задача не найдена.");
      if (current.state.nativeControls) await this.assertNativeControlStopsReadonly(projectRoot, taskId);
      if ((current.state.nativeControls?.receipts || []).some(receipt => receipt.action === "interrupt" && !receipt.stopProof)) throw Object.assign(new Error("Native stop is not confirmed."), {code: "NATIVE_STOP_UNCONFIRMED"});
      if (launchKey && current.task.launchKey === launchKey) return current;
      const runId = await this.nextRunId(projectRoot);
      const createdAt = now();
      const task = {
        ...current.task,
        selectedRunId: runId,
        runIds: unique([...(current.task.runIds || []), current.task.selectedRunId, runId]),
        dialogContextId: threadId ? String(threadId) : current.task.dialogContextId,
        launchKey: launchKey || current.task.launchKey || null,
        revision: current.task.revision + 1,
        updatedAt: createdAt
      };
      const paths = this.taskPaths(projectRoot, taskId, runId);
      const state = initialState(task.settingsBaseline, createdAt, {taskId, runId, phase: "discussion"});
      await fs.mkdir(paths.run, {recursive: true});
      validateTaskRecord(task); validateRunState(state);
      await writeJsonAtomic(paths.task, task);
      await writeJsonAtomic(paths.state, state);
      await writeJsonAtomic(paths.executionLedger, {schemaVersion: 1, runId, taskId, revision: 0, assignments: [], attempts: [], dispatchIntents: [], incidents: [], recoveryCommands: [], receipts: [], authoritativeResults: [], memoryRecords: [], promptSnapshots: [], stepEvents: [], candidateSnapshots: [], finalPipelines: [], findingBatches: [], updatedAt: createdAt});
      await writeJsonAtomic(paths.coordination, {schemaVersion: 2, revision: 0, leases: [], updatedAt: createdAt});
      const workflowState = await readJson(this.paths(projectRoot).workflowState, {schemaVersion: 3, revision: 0});
      await writeJsonAtomic(this.paths(projectRoot).workflowState, {...workflowState, schemaVersion: 3, revision: Number(workflowState.revision || 0) + 1, selectedTaskId: taskId, newTaskSlot: false, updatedAt: now()});
      return {task: decorateTaskRecord(task, state), state, paths};
    });
  }

  async controlReceiptReadonly(projectRoot, input) {
    const {request, fingerprint} = managedControlRequest(input);
    const current = await this.getTaskReadonly(projectRoot, request.taskId, {runId: request.runId});
    if (!current?.state || current.task.projectId !== request.projectId) throw Object.assign(new Error("Managed control source unavailable."), {code: "CONTROL_SOURCE_UNAVAILABLE"});
    await verifyDurabilityMarker(this.taskPaths(projectRoot, request.taskId, request.runId).state, JSON.stringify(current.state, null, 2), {maxBytes: 2 * 1024 * 1024});
    const receipt = current.state.nativeControls?.receipts.find(item => item.commandId === request.commandId);
    if (!receipt) return null;
    if (receipt.fingerprint !== fingerprint || receipt.projectId !== request.projectId) throw Object.assign(new Error("Managed commandId already has another payload."), {code: "COMMAND_CONFLICT"});
    return {...receipt};
  }

  async assertNativeControlStopsReadonly(projectRoot, taskId) {
    const current = await this.getTaskReadonly(projectRoot, taskId);
    if (!current?.state) throw Object.assign(new Error("Managed native state unavailable."), {code: "CONTROL_SOURCE_UNAVAILABLE"});
    if (current.state.nativeControls) {
      await verifyDurabilityMarker(this.taskPaths(projectRoot, taskId, current.state.runId).state, JSON.stringify(current.state, null, 2), {maxBytes: 2 * 1024 * 1024});
      if (current.state.nativeControls.receipts.some(receipt => receipt.action === "interrupt" && !receipt.stopProof)) throw Object.assign(new Error("Native stop is not confirmed."), {code: "NATIVE_STOP_UNCONFIRMED"});
    }
    return current;
  }

  // confirmEffect is trusted READONLY native evidence revalidation. Never stop a
  // turn or invoke another project writer while this existing writer is held.
  settleControlStopExact(projectRoot, input, {assertCurrent, confirmEffect} = {}) {
    const {request} = managedControlRequest(input);
    return this.queue(projectRoot, async () => {
      const receipt = await this.controlReceiptReadonly(projectRoot, request);
      if (!receipt || receipt.action !== "interrupt") throw Object.assign(new Error("Native interruption receipt required."), {code: "TARGET_MISMATCH"});
      if (receipt.stopProof) return {receipt, replayed: true};
      if (typeof assertCurrent !== "function" || typeof confirmEffect !== "function") throw Object.assign(new Error("Independent native stop proof required."), {code: "NATIVE_STOP_UNCONFIRMED"});
      const current = await this.getTaskReadonly(projectRoot, request.taskId, {runId: request.runId});
      const terminal = receipt.terminalPhase !== undefined && current?.state?.phase === receipt.terminalPhase && current.state.dispatchGeneration === receipt.dispatchGeneration;
      const interrupted = receipt.terminalPhase === undefined && current?.state?.phase === "paused" && current.state.lightweightFlow?.taskState === "paused" && current.state.dispatchGeneration >= receipt.dispatchGeneration + 1;
      if (!current?.state || current.coverage?.complete !== true || current.task.projectId !== request.projectId || current.task.selectedRunId !== request.runId || current.state.runId !== request.runId || !terminal && !interrupted) throw Object.assign(new Error("Native interrupted run binding changed."), {code: "TARGET_MISMATCH"});
      const proof = await confirmEffect(JSON.parse(JSON.stringify(receipt)));
      if (!proof || proof.commandId !== receipt.commandId || proof.fingerprint !== receipt.fingerprint || proof.receiptRevision !== receipt.revision || proof.effectStopped !== true || proof.effectActive !== false || proof.unknown !== false || !/^sha256:[a-f0-9]{64}$/u.test(proof.evidenceHash)) throw Object.assign(new Error("Native effect has no exact independent stopped proof."), {code: "NATIVE_STOP_UNCONFIRMED"});
      const confirmed = {...receipt, stopProof: {evidenceHash: proof.evidenceHash, observedAt: now(), receiptRevision: receipt.revision}};
      const state = {...current.state, revision: current.state.revision + 1, updatedAt: now(), nativeControls: {...current.state.nativeControls, receipts: current.state.nativeControls.receipts.map(item => item.commandId === receipt.commandId ? confirmed : item)}};
      validateRunState(state);
      if (Buffer.byteLength(JSON.stringify(state, null, 2), "utf8") > 4 * 1024 * 1024) throw Object.assign(new Error("Managed state exceeds control budget."), {code: "CONTROL_BUDGET_EXCEEDED"});
      await assertCurrent();
      await writeJsonAtomic(this.taskPaths(projectRoot, request.taskId, request.runId).state, state);
      return {receipt: confirmed, replayed: false};
    });
  }

  // Trusted native reducer only. The command and intent share one existing RunState
  // commit; the receipt confirms intent, never physical process/resource completion.
  controlIntentExact(projectRoot, input, updater, {assertCurrent, replayOnly = false} = {}) {
    const control = {...managedControlRequest(input), replayOnly: replayOnly === true};
    if (typeof updater !== "function") throw Object.assign(new Error("Native control reducer required."), {code: "INVALID_CONTROL"});
    return this.updateState(projectRoot, control.request.taskId, updater, control.request.expectedRunRevision, {control, assertCurrent});
  }

  // Whole ORIGINAL run stop, authorized by its already accepted scope receipt.
  // Keep the original command/fingerprint; select the applied CAS only inside
  // the existing project writer. Strict controlIntentExact is unchanged.
  interruptRunExact(projectRoot, input, updater, {assertCurrent, assertAccepted, replayOnly = false} = {}) {
    const control = {...managedControlRequest(input), wholeRun: true, assertAccepted, replayOnly: replayOnly === true};
    if (control.request.action !== "interrupt" || typeof updater !== "function") throw Object.assign(new Error("Original run interruption required."), {code: "INVALID_CONTROL"});
    return this.updateState(projectRoot, control.request.taskId, updater, null, {control, assertCurrent});
  }

  async updateState(projectRoot, taskId, updater, expectedRevision = null, {control = null, assertCurrent = null, expectedTarget = null} = {}) {
    // Freeze the original native lifecycle target before waiting on the writer.
    expectedTarget = expectedTarget ? JSON.parse(JSON.stringify(expectedTarget)) : null;
    return this.queue(projectRoot, async () => {
      if (control) {
        const receipt = await this.controlReceiptReadonly(projectRoot, control.request);
        if (receipt) return {receipt, replayed: true};
        if (control.replayOnly) throw Object.assign(new Error("Original Managed receipt no longer retained."), {code: "CONTROL_RECEIPT_EXPIRED"});
        if (typeof assertCurrent !== "function" || control.wholeRun && typeof control.assertAccepted !== "function") throw Object.assign(new Error("Native control authority required."), {code: "INVALID_CONTROL"});
      }
      const snapshot = control || expectedTarget ? await this.getTaskReadonly(projectRoot, taskId) : null;
      const current = control || expectedTarget ? snapshot && {...snapshot, paths: this.taskPaths(projectRoot, taskId, snapshot.task.selectedRunId)} : await this.getTask(projectRoot, taskId);
      if (expectedTarget && (!current?.state || current.coverage?.complete !== true || current.task.taskId !== taskId || current.state.taskId !== taskId || current.task.projectId !== expectedTarget.projectId || current.task.selectedRunId !== expectedTarget.runId || current.state.runId !== expectedTarget.runId || current.task.revision !== expectedTarget.expectedTaskRevision || current.state.revision !== expectedTarget.expectedRunRevision)) throw Object.assign(new Error("Managed close target changed."), {code: "REVISION_CONFLICT"});
      if (control) {
        const request = control.request;
        if (!current?.state || current.task.projectId !== request.projectId || current.task.selectedRunId !== request.runId || current.state.runId !== request.runId || current.task.revision !== request.expectedTaskRevision || (control.wholeRun ? current.coverage?.complete !== true || current.state.revision < request.expectedRunRevision : current.state.revision !== request.expectedRunRevision)) throw Object.assign(new Error("Managed control target changed."), {code: "REVISION_CONFLICT"});
        if (request.expectedRunRevision < (current.state.nativeControls?.floor || 0)) throw Object.assign(new Error("Managed control receipt expired."), {code: "CONTROL_RECEIPT_EXPIRED"});
      }
      if (!current?.state) throw new Error("Состояние задачи не найдено.");
      if (expectedRevision !== null && current.state.revision !== expectedRevision) throw new Error("Состояние задачи уже изменилось в другом ходе.");
      const terminalObservation = control?.wholeRun && ["completed", "closed"].includes(current.state.phase);
      const patch = typeof updater === "function" ? await updater(terminalObservation ? JSON.parse(JSON.stringify(current.state)) : {...current.state}) : updater;
      if (terminalObservation && JSON.stringify(patch) !== JSON.stringify(current.state)) throw Object.assign(new Error("Terminal run observation cannot change lifecycle state."), {code: "INVALID_CONTROL"});
      // Updaters conventionally return {...state, changes}; the inherited execution
      // object is not an explicit lifecycle transition unless it was replaced.
      const explicitExecution = Object.prototype.hasOwnProperty.call(patch || {}, "execution") && patch.execution !== current.state.execution;
      const state = {...current.state, ...patch, schemaVersion: SCHEMA_VERSION, runId: current.state.runId, taskId: current.state.taskId, revision: current.state.revision + 1, updatedAt: now()};
      if (state.phase !== current.state.phase) {
        if (state.runStatus === current.state.runStatus) state.runStatus = statusForPhase(state.phase);
        if (state.canonicalStage === current.state.canonicalStage && !["paused", "needs-attention", "waiting-overlap"].includes(state.phase)) state.canonicalStage = stageForPhase(state.phase);
      }
      if (!terminalObservation) {
        const executionSeed = !explicitExecution ? {...state.execution, state: undefined} : state.execution;
        state.execution = normalizeExecutionState(executionSeed, state);
        state.execution.phase = state.phase;
        state.execution.cursor = state.cursor || state.execution.cursor || null;
        state.execution.updatedAt = state.updatedAt;
      }
      let receipt = null;
      if (control) {
        const request = control.request, previous = current.state.nativeControls || {floor: 0, receipts: []};
        receipt = {...request, fingerprint: control.fingerprint, revision: state.revision, dispatchGeneration: current.state.dispatchGeneration, activeTurnId: current.state.activeTurnId || null, contextId: current.state.workerContexts?.[current.state.lightweightFlow?.current?.contextKey]?.contextId || null, committedAt: state.updatedAt, effect: "intent-only"};
        if (control.wholeRun) receipt.appliedRunRevision = current.state.revision;
        if (terminalObservation) receipt.terminalPhase = current.state.phase;
        const receipts = [...previous.receipts, receipt];
        if (receipts.length > 64 && receipts[0].action === "interrupt" && !receipts[0].stopProof) throw Object.assign(new Error("Unconfirmed interruption receipt cannot be pruned."), {code: "NATIVE_STOP_UNCONFIRMED"});
        const removed = receipts.splice(0, Math.max(0, receipts.length - 64));
        state.nativeControls = {floor: Math.max(previous.floor, ...removed.map(item => item.expectedRunRevision + 1)), receipts};
      }
      validateRunState(state);
      if (control && Buffer.byteLength(JSON.stringify(state, null, 2), "utf8") > 4 * 1024 * 1024) throw Object.assign(new Error("Managed control state exceeds readonly byte budget."), {code: "CONTROL_BUDGET_EXCEEDED"});
      if (control) {
        await assertCurrent();
        if (control.wholeRun) await control.assertAccepted();
      }
      if (expectedTarget && typeof assertCurrent === "function") await assertCurrent();
      await writeJsonAtomic(current.paths.state, state);
      return control ? {receipt, replayed: false} : state;
    });
  }

  async enterSafeHold(projectRoot, taskId, {reason = "unknown-effect", evidenceRefs = []} = {}) {
    return this.queue(projectRoot, async () => {
      const current = await this.getTask(projectRoot, taskId);
      if (!current?.state) throw new Error("Состояние задачи не найдено.");
      const ledger = await this.readExecutionLedger(projectRoot, taskId);
      const existing = (ledger.incidents || []).find(item => item.type === "UNKNOWN_EFFECT" && item.reason === reason && item.status === "OPEN");
      if (existing && current.state.recoveryState === "SAFE_HOLD") return {state: current.state, incident: existing, ledger};
      if (current.state.recoveryState === "SAFE_HOLD" && current.state.recovery?.reason === String(reason)) {
        const incidentId = current.state.error?.evidence?.find(item => item.kind === "incident")?.ref;
        if (safeStorageId(incidentId)) {
          const incident = {incidentId, type: "UNKNOWN_EFFECT", reason: String(reason), status: "OPEN", evidenceRefs: [...new Set((evidenceRefs || []).map(String))], recoveryCount: 0, createdAt: current.state.updatedAt || now()};
          const nextLedger = {...ledger, revision: ledger.revision + 1, incidents: [...(ledger.incidents || []), incident], updatedAt: now()};
          await writeJsonAtomic(current.paths.executionLedger, nextLedger);
          return {state: current.state, incident, ledger: nextLedger};
        }
      }
      const incident = {incidentId: stableId("incident"), type: "UNKNOWN_EFFECT", reason: String(reason), status: "OPEN", evidenceRefs: [...new Set((evidenceRefs || []).map(String))], recoveryCount: 0, createdAt: now()};
      const state = {...current.state, phase: "needs-attention", runStatus: "NEEDS_ATTENTION", recoveryState: "SAFE_HOLD", activePart: null, partSnapshot: null, recovery: {required: true, reason: String(reason)}, error: {class: "permanent", retryable: false, evidence: [{kind: "incident", ref: incident.incidentId}]}, lastContinuationMarker: {kind: "safe-hold", incidentId: incident.incidentId, reason: String(reason)}, revision: current.state.revision + 1, updatedAt: now()};
      validateRunState(state);
      const nextLedger = {...ledger, revision: ledger.revision + 1, incidents: [...(ledger.incidents || []), incident], updatedAt: now()};
      await writeJsonAtomic(current.paths.state, state);
      await writeJsonAtomic(current.paths.executionLedger, nextLedger);
      return {state, incident, ledger: nextLedger};
    });
  }

  async recoverProject(projectRoot) {
    const recovered = [];
    await this.recoverPreparedTransitions(projectRoot);
    for (const task of await this.listTasks(projectRoot)) {
      const current = await this.getTask(projectRoot, task.taskId);
      if (!current?.state || ["completed", "closed", "paused", "needs-attention", "discussion"].includes(current.state.phase)) continue;
      if(current.state.pendingTransition&&current.state.lightweightFlow?.owner==="lightweight-dispatcher"){
        await this.updateState(projectRoot,task.taskId,state=>({...state,activeTurnId:null,activePart:null,partSnapshot:null,pendingTransition:{...state.pendingTransition,status:"pending",nextAttemptAt:null,updatedAt:now()},lightweightFlow:{...state.lightweightFlow,taskState:"running",pause:null,current:{...state.lightweightFlow.current,status:"running",updatedAt:now()}},recovery:{required:false,reason:null}}));
        recovered.push(task.taskId);continue;
      }
      const orphanedWait = current.state.phase === "waiting-overlap";
      await this.updateState(projectRoot, task.taskId, state => {
        const lightweightFlow=state.lightweightFlow?.owner==="lightweight-dispatcher"
          ? {...state.lightweightFlow,taskState:"paused",pause:{reason:orphanedWait?"orphaned-waiting":"application-shutdown",operation:state.lightweightFlow.current,canResume:true,pausedAt:now()},current:{...state.lightweightFlow.current,status:"paused",updatedAt:now()},updatedAt:now()}
          : state.lightweightFlow;
        const fileEffects=lightweightFlow&&state.partSnapshot?.mutating?(state.fileEffects||[]).map(effect=>effect.stepId===lightweightFlow.current?.stepId&&effect.state==="started"?{...effect,state:"unknown",evidence:[{message:"Приложение закрыто после запуска модели; при продолжении будет сверен фактический проект."}]}:effect):state.fileEffects;
        return {...state,lightweightFlow,fileEffects,pauseAfterCurrentTurn:false,resumePhase:orphanedWait?state.resumePhase:state.phase,phase:"paused",activeTurnId:null,activePart:null,partSnapshot:null,recovery:{required:lightweightFlow?false:!orphanedWait,reason:lightweightFlow?null:orphanedWait?"orphaned-waiting":"application-shutdown"}};
      });
      recovered.push(task.taskId);
    }
    return recovered;
  }

  async recoverPreparedTransitions(projectRoot) {
    const entries = await fs.readdir(this.paths(projectRoot).tasks, {withFileTypes: true}).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || !/^t-.+\.json$/u.test(entry.name)) continue;
      const taskFile = path.join(this.paths(projectRoot).tasks, entry.name);
      const task = await readJson(taskFile, null);
      if (!task || ![2, 3].includes(task.schemaVersion)) continue;
      for (const runId of unique([...(task.runIds || []), task.selectedRunId])) {
        if (!runId) continue;
        const paths = this.taskPaths(projectRoot, task.taskId, runId);
        const journal = await readJson(paths.transitionJournal, null);
        if (!journal || journal.status !== "prepared") continue;
        const currentTask = await readJson(taskFile, null);
        const currentState = await readJson(paths.state, null);
        const taskAtNext = currentTask?.revision === journal.nextTaskRevision;
        const runAtNext = currentState?.revision === journal.nextRunRevision;
        const bothAtBase = currentTask?.revision === journal.expectedTaskRevision && currentState?.revision === journal.expectedRunRevision;
        let outcome = "committed";
        if (!(taskAtNext && runAtNext)) {
          const canRollForward = journal.nextTask && journal.nextState
            && journal.nextTask.taskId === task.taskId && journal.nextState.runId === runId
            && journal.nextTask.revision === journal.nextTaskRevision && journal.nextState.revision === journal.nextRunRevision;
          if (canRollForward) {
            validateTaskRecord(journal.nextTask); validateRunState(journal.nextState);
            await writeJsonAtomic(taskFile, journal.nextTask);
            await writeJsonAtomic(paths.state, journal.nextState);
            outcome = "rolled-forward";
          } else if (bothAtBase) outcome = "rolled-back";
          else {
            const safeState = currentState && currentState.runId === runId ? {
              ...currentState,
              revision: Number(currentState.revision || 0) + 1,
              phase: "needs-attention",
              resumePhase: currentState.phase === "needs-attention" ? currentState.resumePhase : currentState.phase,
              activePart: null,
              partSnapshot: null,
              recovery: {required: true, reason: "incomplete-cross-file-transition"},
              error: {class: "permanent", retryable: false, evidence: [{kind: "transition-journal", ref: journal.transactionId}]},
              updatedAt: now()
            } : null;
            if (safeState) { validateRunState(safeState); await writeJsonAtomic(paths.state, safeState); }
            outcome = "needs-attention";
          }
        }
        const {nextTask: _taskPayload, nextState: _statePayload, ...marker} = journal;
        await writeJsonAtomic(paths.transitionJournal, {...marker, status: outcome === "needs-attention" ? "recovery-required" : "committed", recoveryOutcome: outcome, committedAt: now()});
      }
    }
  }

  async readExecutionLedger(projectRoot, taskId) {
    const current = await this.getTask(projectRoot, taskId);
    if (!current) throw new Error("Задача не найдена.");
    let value;
    try {
      value = await withFileLock(current.paths.executionLedger, async () => {
        const content = await fs.readFile(current.paths.executionLedger, "utf8");
        await verifyDurabilityMarker(current.paths.executionLedger, content);
        return JSON.parse(content);
      });
    } catch (error) {
      throw Object.assign(new Error("Повреждённый execution ledger; требуется reconciliation."), {code: "RECONCILE_REQUIRED", cause: error});
    }
    if (value.schemaVersion !== 1 || value.taskId !== taskId || value.runId !== current.state.runId || !Number.isInteger(value.revision) || !Array.isArray(value.assignments) || !Array.isArray(value.attempts) || !Array.isArray(value.dispatchIntents) || !Array.isArray(value.incidents) || !Array.isArray(value.recoveryCommands)) throw Object.assign(new Error("Повреждённый execution ledger; требуется reconciliation."), {code: "RECONCILE_REQUIRED"});
    return value;
  }

  async updateExecutionLedger(projectRoot, taskId, updater, expectedRevision = null) {
    return this.queue(projectRoot, async () => {
      const current = await this.getTask(projectRoot, taskId);
      if (!current) throw new Error("Задача не найдена.");
      const ledger = await this.readExecutionLedger(projectRoot, taskId);
      if (expectedRevision !== null && ledger.revision !== expectedRevision) throw Object.assign(new Error("Execution ledger уже изменён."), {code: "REVISION_CONFLICT"});
      const patch = typeof updater === "function" ? await updater(JSON.parse(JSON.stringify(ledger))) : updater;
      if (patch == null || JSON.stringify(patch) === JSON.stringify(ledger)) return ledger;
      const next = {...ledger, ...patch, schemaVersion: 1, taskId, runId: current.state.runId, revision: ledger.revision + 1, updatedAt: now()};
      await writeJsonAtomic(current.paths.executionLedger, next);
      return next;
    });
  }

  async appendExecutionLedger(projectRoot, taskId, entry, {dedupeKey = null, expectedRevision = null} = {}) {
    return this.updateExecutionLedger(projectRoot, taskId, ledger => {
      const collection = entry?.collection || "attempts";
      const durableCollections = new Set(["assignments", "attempts", "dispatchIntents", "incidents", "recoveryCommands", "receipts", "authoritativeResults", "memoryRecords", "promptSnapshots", "stepEvents", "candidateSnapshots", "finalPipelines", "findingBatches"]);
      if (!Array.isArray(ledger[collection]) && durableCollections.has(collection)) ledger[collection] = [];
      if (!Array.isArray(ledger[collection])) throw new Error(`Неизвестная коллекция execution ledger: ${collection}.`);
      if (dedupeKey && ledger[collection].some(item => item.dedupeKey === dedupeKey)) return ledger;
      return {...ledger, [collection]: [...ledger[collection], {...JSON.parse(JSON.stringify(entry)), ...(dedupeKey ? {dedupeKey} : {}), createdAt: entry.createdAt || now()}]};
    }, expectedRevision);
  }

  async mergeMemoryRecord(projectRoot, taskId, record, expectedRevision = null) {
    return this.updateExecutionLedger(projectRoot, taskId, ledger => ({...ledger, memoryRecords: mergeMemoryRecords(ledger.memoryRecords || [], record)}), expectedRevision);
  }

  async readExecutionSnapshot(projectRoot, taskId) {
    const current = await this.getTask(projectRoot, taskId);
    if (!current) throw new Error("Task not found.");
    let content;
    try { content = await fs.readFile(current.paths.executionSnapshot, "utf8"); }
    catch (error) { if (error?.code === "ENOENT") return null; throw error; }
    let value;
    try { await verifyDurabilityMarker(current.paths.executionSnapshot, content); value = JSON.parse(content); }
    catch (error) { throw Object.assign(new Error("Execution snapshot is corrupt; reconciliation is required."), {code: "RECONCILE_REQUIRED", cause: error}); }
    if (value?.schemaVersion !== "ExecutionSnapshot.v1" || value.taskId !== taskId || value.runId !== current.state.runId || typeof value.snapshotHash !== "string") throw Object.assign(new Error("Execution snapshot binding is invalid."), {code: "RECONCILE_REQUIRED"});
    return value;
  }

  async createExecutionSnapshot(projectRoot, taskId, snapshot) {
    return this.queue(projectRoot, async () => {
      const current = await this.getTask(projectRoot, taskId);
      if (!current) throw new Error("Task not found.");
      if (snapshot?.schemaVersion !== "ExecutionSnapshot.v1" || snapshot.taskId !== taskId || snapshot.runId !== current.state.runId || snapshot.transferRevision !== current.task.transferRevision) throw Object.assign(new Error("Execution snapshot has a stale task/run/transfer binding."), {code: "STALE_BINDING"});
      let existing = null;
      try {
        const content = await fs.readFile(current.paths.executionSnapshot, "utf8");
        await verifyDurabilityMarker(current.paths.executionSnapshot, content);
        existing = JSON.parse(content);
      } catch (error) {
        if (error?.code !== "ENOENT") throw Object.assign(new Error("Execution snapshot is corrupt; reconciliation is required."), {code: "RECONCILE_REQUIRED", cause: error});
      }
      if (existing) {
        if (existing.snapshotHash !== snapshot.snapshotHash) throw Object.assign(new Error("Execution snapshot is immutable and no longer matches the active binding."), {code: "STALE_BINDING"});
        return existing;
      }
      await writeJsonAtomic(current.paths.executionSnapshot, snapshot);
      return JSON.parse(JSON.stringify(snapshot));
    });
  }

  async archiveExecutionSnapshot(projectRoot, taskId) {
    return this.queue(projectRoot, async()=>{
      const current=await this.getTask(projectRoot,taskId);if(!current)throw new Error("Task not found.");
      let content;try{content=await fs.readFile(current.paths.executionSnapshot,"utf8");}catch(error){if(error?.code==="ENOENT")return null;throw error;}
      await verifyDurabilityMarker(current.paths.executionSnapshot,content);
      const snapshot=JSON.parse(content),suffix=String(snapshot.snapshotHash||runtimeHash(content)).replace(/^sha256:/u,"");
      const archive=path.join(current.paths.run,`execution-snapshot.${suffix}.json`);
      await writeJsonAtomic(archive,snapshot);await fs.unlink(current.paths.executionSnapshot);
      return {snapshotHash:snapshot.snapshotHash,archive};
    });
  }

  async readProjectBaseline(projectRoot) {
    const file = path.join(this.paths(projectRoot).store, "coordination", "project-baseline.json");
    const value = await readJson(file, null);
    if (!value) {
      const entries = await fs.readdir(this.paths(projectRoot).tasks, {withFileTypes: true}).catch(() => []);
      if (entries.some(entry => entry.isFile() && /^t-.+\.json$/u.test(entry.name))) throw Object.assign(new Error("Отсутствует project baseline; требуется reconciliation."), {code: "RECONCILE_REQUIRED"});
      return {schemaVersion: 1, revision: 0, projectId: this.paths(projectRoot).projectId, fingerprint: null, ownerEpoch: 0, owner: null, checkpointRef: null, updatedAt: now()};
    }
    return validateProjectBaseline(value, this.paths(projectRoot).projectId);
  }

  async ensureInitialProjectBaseline(projectRoot) {
    const paths = this.paths(projectRoot);
    const file = path.join(paths.store, "coordination", "project-baseline.json");
    await writeIfMissing(file, JSON.stringify({schemaVersion: 1, revision: 0, projectId: paths.projectId, fingerprint: null, ownerEpoch: 0, owner: null, checkpointRef: null, updatedAt: now()}, null, 2));
    return this.readProjectBaseline(projectRoot);
  }

  async writeProjectBaseline(projectRoot, value, expectedRevision = null) {
    return this.queue(projectRoot, async () => {
      const file = path.join(this.paths(projectRoot).store, "coordination", "project-baseline.json");
      const current = await this.readProjectBaseline(projectRoot);
      if (expectedRevision !== null && current.revision !== expectedRevision) throw Object.assign(new Error("Project baseline уже изменён."), {code: "REVISION_CONFLICT"});
      const owner = Object.prototype.hasOwnProperty.call(value, "owner") ? value.owner : current.owner;
      const ownerEpoch = Object.prototype.hasOwnProperty.call(value, "ownerEpoch") ? value.ownerEpoch : current.ownerEpoch;
      if (!Number.isInteger(ownerEpoch) || ownerEpoch < 0) throw Object.assign(new Error("Некорректный owner epoch project baseline."), {code: "OWNER_EPOCH_CONFLICT"});
      const currentOwner = canonicalIdentity(current.owner);
      const nextOwner = canonicalIdentity(owner);
      const ownerChanged = currentOwner !== nextOwner;
      if (ownerChanged && current.owner !== null && owner !== null) throw Object.assign(new Error("Project baseline уже имеет mutating owner."), {code: "OWNER_CONFLICT"});
      const acquiringOwner = ownerChanged && owner !== null;
      const expectedOwnerEpoch = acquiringOwner ? current.ownerEpoch + 1 : current.ownerEpoch;
      if (ownerEpoch !== expectedOwnerEpoch) throw Object.assign(new Error("Owner epoch project baseline устарел."), {code: "OWNER_EPOCH_CONFLICT"});
      const next = {...current, ...value, schemaVersion: 1, projectId: current.projectId, revision: current.revision + 1, ownerEpoch, owner, updatedAt: now()};
      validateProjectBaseline(next, current.projectId);
      await writeJsonAtomic(file, next);
      return next;
    });
  }

  async prepareTransaction(projectRoot, input = {}) {
    return this.queue(projectRoot, async () => {
      const current = await this.getTask(projectRoot, input.taskId);
      if (!current) throw new Error("Задача не найдена.");
      const record = createTransactionRecord({txId: input.txId || stableId("tx"), kind: input.kind || "workflow", expectedRevisions: input.expectedRevisions || {task: current.task.revision, run: current.state.revision}, intendedEffects: input.intendedEffects || []});
      await fs.mkdir(current.paths.transactions, {recursive: true});
      await writeJsonAtomic(path.join(current.paths.transactions, `${record.txId}.json`), record);
      return record;
    });
  }

  async advanceTransaction(projectRoot, taskId, txId, nextState, receipts = {}) {
    return this.queue(projectRoot, async () => {
      const current = await this.getTask(projectRoot, taskId);
      if (!current) throw new Error("Задача не найдена.");
      const file = path.join(current.paths.transactions, `${txId}.json`);
      const record = await readJson(file, null);
      if (!record) throw Object.assign(new Error("TransactionRecord не найден."), {code: "RECONCILE_REQUIRED"});
      validateTransactionRecord(record);
      const allowed = {PREPARED: ["CONTENT_COMMITTED", "ABORTED", "RECONCILE_REQUIRED"], CONTENT_COMMITTED: ["CONTROL_COMMITTED", "RECONCILE_REQUIRED"], CONTROL_COMMITTED: ["PUBLISHED", "RECONCILE_REQUIRED"], PUBLISHED: [], ABORTED: [], RECONCILE_REQUIRED: []};
      if (record.state === nextState) return record;
      if (record.state !== nextState && !allowed[record.state]?.includes(nextState)) throw Object.assign(new Error(`Недопустимый переход TransactionRecord ${record.state} -> ${nextState}.`), {code: "PROTOCOL_ERROR"});
      const next = {...record, state: nextState, contentReceipts: [...record.contentReceipts, ...(receipts.content || [])], controlReceipts: [...record.controlReceipts, ...(receipts.control || [])], mutationReceipts: [...record.mutationReceipts, ...(receipts.mutation || [])], updatedAt: now()};
      validateTransactionRecord(next); await writeJsonAtomic(file, next); return next;
    });
  }

  async applyReducerEvent(projectRoot, taskId, event, reducer) {
    return this.queue(projectRoot, async () => {
      validateReducerEvent(event);
      const current = await this.getTask(projectRoot, taskId);
      if (!current || current.state.runId !== event.runId) throw Object.assign(new Error("ReducerEvent адресован другому run."), {code: "PROTOCOL_ERROR"});
      const ledger = await this.readExecutionLedger(projectRoot, taskId);
      if ((ledger.reducerEvents || []).some(item => item.eventId === event.eventId)) return current.state;
      if (current.state.lastContinuationMarker?.kind === "reducer-event" && current.state.lastContinuationMarker.eventId === event.eventId && current.state.lastContinuationMarker.expectedStateRevision === event.expectedStateRevision) {
        await writeJsonAtomic(current.paths.executionLedger, {...ledger, schemaVersion: 1, revision: ledger.revision + 1, reducerEvents: [...(ledger.reducerEvents || []), event], updatedAt: now()});
        return current.state;
      }
      if (current.state.revision !== event.expectedStateRevision) throw Object.assign(new Error("ReducerEvent относится к устаревшей revision."), {code: "STALE_EVENT"});
      const patch = await reducer({...current.state}, event);
      const next = {...current.state, ...patch, schemaVersion: 3, lastContinuationMarker: {kind: "reducer-event", eventId: event.eventId, expectedStateRevision: event.expectedStateRevision}, revision: current.state.revision + 1, updatedAt: now()};
      validateRunStateV3(next);
      validateReducerTransition(current.state, event, next);
      await writeJsonAtomic(current.paths.state, next);
      await writeJsonAtomic(current.paths.executionLedger, {...ledger, schemaVersion: 1, revision: ledger.revision + 1, reducerEvents: [...(ledger.reducerEvents || []), event], updatedAt: now()});
      return next;
    });
  }

  async appendEvent(projectRoot, event) {
    const file = path.join(this.paths(projectRoot).events, "workflow.jsonl");
    const value = sanitizeLogValue({at: now(), ...event});
    await withFileLock(file, async () => {
      await fs.mkdir(path.dirname(file), {recursive: true});
      await fs.appendFile(file, `${JSON.stringify(value)}\n`, "utf8");
    });
  }
}

module.exports = {WorkflowStore, collectContext, readJson, writeJsonAtomic, writeAtomic, sanitizeLogValue};
