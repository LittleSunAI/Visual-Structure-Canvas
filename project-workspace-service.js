const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {execFile} = require("child_process");
const {promisify} = require("util");

const execFileAsync = promisify(execFile);

const SYSTEM_FOLDER = "Система памяти и управления";
const LEGACY_CONTROL_FOLDER = "visual-structure-control";
const RUNTIME_FOLDER = ".visual-structure-canvas";
const CAPSULES_FOLDER = "capsules";
const TEMPLATE_RUNTIME_ENTRIES = new Set([".git", ".agent-system"]);
const TEMPLATE_ARCHIVE_DIRECTORIES = new Set([
  "artifacts/test-runs",
  "docs/migration-backups",
  "docs/codex-migration/source-evidence"
]);
const SYSTEM_REQUIRED_DIRECTORIES = Object.freeze([
  "artifacts",
  "docs/agent-system/receipts",
  "docs/control-center/logs",
  "docs/control-center/pending-changes",
  "docs/control-center/requests",
  "docs/specs/active",
  "docs/specs/archived",
  "docs/specs/completed",
  "docs/tasks/active",
  "docs/tasks/archived",
  "docs/tasks/completed"
]);
const SYSTEM_SCAFFOLD_FILES = Object.freeze({
  ".gitattributes": "# Auto detect text files and perform LF normalization\n* text=auto\n",
  ".gitignore": [
    "# AGENT-DEV-SYSTEM:BEGIN",
    "__pycache__/",
    "*.pyc",
    ".agent-system/",
    "artifacts/*.json",
    "artifacts/.runtime-test-runs/",
    "artifacts/model-execution/",
    "artifacts/upgrade-backups/",
    "docs/model-policy/history.jsonl",
    ".vscode/*.local.json",
    "",
    ".opencode/",
    "opencode.json",
    ".pytest_cache/",
    ".mypy_cache/",
    ".ruff_cache/",
    "*.pyo",
    "docs/migration-backups/",
    "# AGENT-DEV-SYSTEM:END",
    ""
  ].join("\n")
});
const TASK_STATUSES = Object.freeze(["draft", "queued", "running", "paused", "waiting", "completed", "cancelled", "superseded", "failed", "interrupted"]);
const TASK_FOLDERS = Object.freeze({draft: "drafts", queued: "queue", running: "active", paused: "paused", waiting: "waiting", completed: "history", cancelled: "history", superseded: "history", failed: "history", interrupted: "history"});
const EXECUTION_LEVELS = Object.freeze(["idea", "work", "full"]);
const VERIFICATION_LEVELS = Object.freeze(["none", "quick", "standard", "full"]);
const BUILTIN_MODEL_TEMPLATES = Object.freeze({
  "builtin-simple": {id: "builtin-simple", name: "Простой", builtin: true, primary: {modelId: "gpt-5.6-luna", reasoningEffort: "medium"}},
  "builtin-ordinary": {id: "builtin-ordinary", name: "Обычный", builtin: true, primary: {modelId: "gpt-5.6-terra", reasoningEffort: "medium"}},
  "builtin-complex": {id: "builtin-complex", name: "Сложный", builtin: true, primary: {modelId: "gpt-5.6-sol", reasoningEffort: "high"}}
});
const TASK_MODEL_STAGE_IDS = Object.freeze(["intake", "context", "analysis", "plan", "execution", "verification", "finalize"]);
const ROLE_GROUPS = Object.freeze({
  intake: ["task_intake"],
  context: ["context_inventory", "context_analysis", "context_completeness"],
  analysis: ["requirements_analysis"],
  plan: ["decision_owner", "change_planning"],
  execution: ["mechanical_implementation", "standard_implementation", "complex_implementation"],
  verification: ["test_analysis", "technical_review", "adversarial_review", "visual_review"],
  finalize: ["final_verification"]
});

function effectiveTemplateGroups(template) {
  if (!template?.builtin) {
    const groups = template?.groups || {};
    const legacyAnalysis = groups.analysis || {modelId: "gpt-5.6-terra", reasoningEffort: "high"};
    const legacyImplementation = groups.implementation || legacyAnalysis;
    const legacyReview = groups.review || legacyImplementation;
    return {
      intake: groups.intake || legacyAnalysis,
      context: groups.context || legacyAnalysis,
      analysis: groups.analysis || legacyAnalysis,
      plan: groups.plan || legacyImplementation,
      execution: groups.execution || legacyImplementation,
      verification: groups.verification || legacyReview,
      finalize: groups.finalize || legacyReview
    };
  }
  if (template.id === "builtin-simple") return Object.fromEntries(TASK_MODEL_STAGE_IDS.map(stageId => [stageId, {...template.primary}]));
  if (template.id === "builtin-complex") return {
    intake: {modelId: "gpt-5.6-terra", reasoningEffort: "high"},
    context: {modelId: "gpt-5.6-terra", reasoningEffort: "high"},
    analysis: {modelId: "gpt-5.6-sol", reasoningEffort: "high"},
    plan: {modelId: "gpt-5.6-sol", reasoningEffort: "high"},
    execution: {modelId: "gpt-5.6-terra", reasoningEffort: "high"},
    verification: {modelId: "gpt-5.6-sol", reasoningEffort: "xhigh"},
    finalize: {modelId: "gpt-5.6-sol", reasoningEffort: "xhigh"}
  };
  return {
    intake: {modelId: "gpt-5.6-luna", reasoningEffort: "medium"},
    context: {modelId: "gpt-5.6-luna", reasoningEffort: "medium"},
    analysis: {modelId: "gpt-5.6-terra", reasoningEffort: "high"},
    plan: {modelId: "gpt-5.6-terra", reasoningEffort: "high"},
    execution: {modelId: "gpt-5.6-terra", reasoningEffort: "medium"},
    verification: {modelId: "gpt-5.6-terra", reasoningEffort: "high"},
    finalize: {modelId: "gpt-5.6-terra", reasoningEffort: "high"}
  };
}

function now() { return new Date().toISOString(); }
function id(prefix) { return `${prefix}_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`; }
function safeName(value) { return String(value || "").replace(/[<>:"|?*\\/\x00-\x1f]/g, "_").trim() || "task"; }
function isInside(root, candidate) { const resolvedRoot = path.resolve(root); const resolved = path.resolve(candidate); return resolved === resolvedRoot || resolved.startsWith(resolvedRoot + path.sep); }
function executionLevel(value) {
  if (EXECUTION_LEVELS.includes(value)) return value;
  return ({light: "idea", normal: "work", complex: "full"}[value] || "work");
}
function legacyProfile(value) { return ({idea: "light", work: "normal", full: "complex"}[executionLevel(value)] || "normal"); }
function verificationLevel(value) {
  if (VERIFICATION_LEVELS.includes(value)) return value;
  return ({fast: "quick", strict: "full", custom: "standard"}[value] || "standard");
}
function modelTemplateId(value, legacy = null) {
  if (typeof value === "string" && (BUILTIN_MODEL_TEMPLATES[value] || value.startsWith("custom:"))) return value;
  return ({light: "builtin-simple", normal: "builtin-ordinary", complex: "builtin-complex"}[legacy] || "builtin-ordinary");
}

function cleanPlanTitle(value) {
  return String(value || "").replace(/^\s*[-*]\s+/, "").replace(/^\s*\[[ xX]\]\s*/, "").replace(/[*`#]/g, "").trim();
}
function planStepId(title, position) {
  return `step-${position}-${crypto.createHash("sha1").update(String(title || position)).digest("hex").slice(0, 7)}`;
}
function parsePlanSteps(summary) {
  const lines = String(summary || "").split(/\r?\n/), numbered = [];
  for (const line of lines) {
    const match = line.match(/^\s*(\d+)[.)]\s+(.+)$/);
    if (match) numbered.push(cleanPlanTitle(match[2]));
  }
  const selected = numbered.length ? numbered : lines.map(line => line.match(/^\s*[-*]\s+(?:\[[ xX]\]\s*)?(.+)$/)?.[1]).filter(Boolean).map(cleanPlanTitle);
  return [...new Set(selected.filter(title => title.length >= 3))].slice(0, 80).map((title, index) => ({
    id: planStepId(title, index + 1), position: index + 1, title, description: "", status: "pending", files: [], checks: [], updatedAt: now()
  }));
}
function normalizePlanStep(step, index) {
  const title = cleanPlanTitle(typeof step === "string" ? step : step?.title);
  const status = ["pending","running","completed","blocked","failed","skipped"].includes(step?.status) ? step.status : "pending";
  return {
    id: String(step?.id || planStepId(title, index + 1)), position: index + 1, title: title || `Шаг ${index + 1}`,
    description: String(step?.description || ""), status,
    files: Array.isArray(step?.files) ? step.files.map(String) : [], checks: Array.isArray(step?.checks) ? step.checks.map(String) : [],
    updatedAt: step?.updatedAt || now()
  };
}

async function exists(candidate) { try { await fs.access(candidate); return true; } catch (_) { return false; } }
async function readJson(file, fallback = null) { try { return JSON.parse(await fs.readFile(file, "utf8")); } catch (_) { return fallback; } }
async function writeJson(file, data) { await fs.mkdir(path.dirname(file), {recursive: true}); await fs.writeFile(file, JSON.stringify(data, null, 2), "utf8"); }
async function writeJsonAtomic(file, data) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(data, null, 2), "utf8");
  await fs.rename(temporary, file);
}
async function writeTextAtomic(file, content) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  await fs.writeFile(temporary, content, "utf8");
  await fs.rename(temporary, file);
}
async function writeTextIfMissing(file, content) {
  if (await exists(file)) return false;
  await fs.mkdir(path.dirname(file), {recursive: true});
  await fs.writeFile(file, content, "utf8");
  return true;
}

async function runPython(scriptPath, args, options = {}) {
  const attempts = process.platform === "win32"
    ? [{command: "py", args: ["-3", "-B", scriptPath, ...args]}, {command: "python", args: ["-B", scriptPath, ...args]}]
    : [{command: "python3", args: ["-B", scriptPath, ...args]}, {command: "python", args: ["-B", scriptPath, ...args]}];
  let lastError = null;
  for (const attempt of attempts) {
    try {
      return await execFileAsync(attempt.command, attempt.args, {
        cwd: options.cwd || path.dirname(scriptPath),
        windowsHide: true,
        timeout: options.timeout || 30000,
        maxBuffer: 1024 * 1024
      });
    } catch (error) {
      lastError = error;
      const unavailableLauncher = attempt.command === "py" && /no installed python found/i.test(`${error?.stderr || ""}\n${error?.message || ""}`);
      if (!["ENOENT", 9009].includes(error?.code) && !unavailableLauncher) throw error;
    }
  }
  throw lastError || new Error("Python runtime is not available.");
}

async function copyMissing(source, destination, options = {}, relativeDirectory = "") {
  let copied = 0;
  if (!await exists(source)) return copied;
  for (const entry of await fs.readdir(source, {withFileTypes: true})) {
    if (TEMPLATE_RUNTIME_ENTRIES.has(entry.name)) continue;
    const relativePath = [relativeDirectory, entry.name].filter(Boolean).join("/").replace(/\\/g, "/");
    if (options.skipTemplateArchives && entry.isDirectory() && TEMPLATE_ARCHIVE_DIRECTORIES.has(relativePath)) continue;
    const normalizedSource = source.replace(/\\/g, "/");
    if ((normalizedSource.endsWith("/docs/tasks") || normalizedSource.endsWith("/docs/specs")) && entry.name === "active") continue;
    if (normalizedSource.endsWith("/docs/agent-system") && entry.name === "current-session.json") continue;
    const from = path.join(source, entry.name), to = path.join(destination, entry.name);
    if (entry.isDirectory()) copied += await copyMissing(from, to, options, relativePath);
    else if (entry.isFile() && !await exists(to)) { await fs.mkdir(path.dirname(to), {recursive: true}); await fs.copyFile(from, to); copied++; }
  }
  return copied;
}
async function copyLegacyRuntime(source, destination) {
  let copied = 0;
  for (const name of ["tasks", "events", "snapshots", "settings"]) copied += await copyMissing(path.join(source, name), path.join(destination, name));
  const manifest = path.join(source, "manifest.json"), target = path.join(destination, "manifest.json");
  if (await exists(manifest) && !await exists(target)) { await fs.mkdir(path.dirname(target), {recursive: true}); await fs.copyFile(manifest, target); copied++; }
  return copied;
}

class ProjectWorkspaceService {
  constructor({templatePath}) {
    this.templatePath = templatePath;
    this.initializedProjects = new Map();
    this.initializingProjects = new Map();
  }
  paths(projectRoot) {
    const system = path.join(projectRoot, SYSTEM_FOLDER);
    const control = path.join(system, RUNTIME_FOLDER);
    return {
      root: projectRoot,
      capsules: path.join(projectRoot, CAPSULES_FOLDER),
      projectJson: path.join(projectRoot, CAPSULES_FOLDER, "project.json"),
      documents: path.join(projectRoot, CAPSULES_FOLDER, "documents"),
      control,
      system,
      tasks: path.join(control, "tasks"),
      events: path.join(control, "events"),
      snapshots: path.join(control, "snapshots"),
      settings: path.join(control, "settings"),
      taskWorkspaces: path.join(control, "task-workspaces"),
      manifest: path.join(control, "manifest.json"),
      taskDefaults: path.join(control, "settings", "task-defaults.json"),
      managedMode: path.join(control, "settings", "managed-mode.json"),
      modelTemplates: path.join(control, "settings", "model-templates.json"),
      dispatcherSettings: path.join(control, "settings", "dispatcher.json"),
      systemSession: path.join(system, "docs", "agent-system", "current-session.json")
    };
  }
  async ensure(projectRoot) {
    const normalizedRoot = path.resolve(projectRoot);
    const cached = this.initializedProjects.get(normalizedRoot);
    if (cached) return {...cached, copiedSystemFiles: 0, copiedDocuments: 0, migratedLegacy: false, migratedLegacySystem: 0, migratedLegacyRuntime: 0};
    const pending = this.initializingProjects.get(normalizedRoot);
    if (pending) return pending;
    const initialization = this.initializeProject(normalizedRoot)
      .then(result => {
        this.initializedProjects.set(normalizedRoot, result);
        return result;
      })
      .finally(() => this.initializingProjects.delete(normalizedRoot));
    this.initializingProjects.set(normalizedRoot, initialization);
    return initialization;
  }
  async initializeProject(projectRoot) {
    const p = this.paths(projectRoot);
    const legacyControl = path.join(projectRoot, LEGACY_CONTROL_FOLDER);
    const legacySystem = path.join(legacyControl, "system");
    let migratedLegacySystem = 0, migratedLegacyRuntime = 0;
    if (!await exists(p.system) && await exists(legacySystem)) migratedLegacySystem = await copyMissing(legacySystem, p.system);
    if (await exists(legacyControl)) migratedLegacyRuntime = await copyLegacyRuntime(legacyControl, p.control);
    await fs.mkdir(p.capsules, {recursive: true});
    await fs.mkdir(p.documents, {recursive: true});
    for (const folder of [p.tasks, p.events, p.snapshots, p.settings, p.taskWorkspaces]) await fs.mkdir(folder, {recursive: true});
    for (const folder of new Set(Object.values(TASK_FOLDERS))) await fs.mkdir(path.join(p.tasks, folder), {recursive: true});
    let migratedLegacy = false;
    const legacyJson = path.join(projectRoot, "project.json");
    if (!await exists(p.projectJson) && await exists(legacyJson)) { await fs.copyFile(legacyJson, p.projectJson); migratedLegacy = true; }
    const legacyDocuments = path.join(projectRoot, "documents");
    let copiedDocuments = 0;
    if (await exists(legacyDocuments)) copiedDocuments = await copyMissing(legacyDocuments, p.documents);
    const copiedSystemFiles = await copyMissing(this.templatePath, p.system, {skipTemplateArchives: true});
    for (const folder of SYSTEM_REQUIRED_DIRECTORIES) await fs.mkdir(path.join(p.system, ...folder.split("/")), {recursive: true});
    for (const [relativePath, content] of Object.entries(SYSTEM_SCAFFOLD_FILES)) {
      await writeTextIfMissing(path.join(p.system, relativePath), content);
    }
    if (!await exists(p.systemSession)) await writeJson(p.systemSession, {schema_version: 1, session_id: null, generation: 0, created_at: null, active_spec_id: null, active_task_id: null, lifecycle_transaction_id: null});
    if (!await exists(p.taskDefaults)) await writeJson(p.taskDefaults, {version: 2, executionLevel: "work", modelTemplateId: "builtin-ordinary", modelId: null, reasoningEffort: null, verification: "standard", accessMode: "workspaceWrite", updatedAt: now()});
    if (!await exists(p.managedMode)) await writeJson(p.managedMode, {version: 3, enabled: false, executionLevel: "work", modelTemplateId: "builtin-ordinary", verification: "standard", manualVerification: false, updatedAt: now()});
    if (!await exists(p.modelTemplates)) await writeJson(p.modelTemplates, {version: 2, custom: {}, updatedAt: now()});
    if (!await exists(p.dispatcherSettings)) await writeJson(p.dispatcherSettings, {version: 1, queuePaused: false, updatedAt: now()});
    const existing = await readJson(p.manifest, {});
    const manifest = {format: "visual-structure-control", version: 2, createdAt: existing.createdAt || now(), updatedAt: now(), systemTemplate: "bundled-system-memory-management-codex", paths: {capsules: CAPSULES_FOLDER, system: SYSTEM_FOLDER, runtime: `${SYSTEM_FOLDER}/${RUNTIME_FOLDER}`}};
    await writeJson(p.manifest, manifest);
    await this.event(projectRoot, {type: "project.initialized", migratedLegacy, migratedLegacySystem, migratedLegacyRuntime, copiedSystemFiles, copiedDocuments});
    return {paths: p, migratedLegacy, migratedLegacySystem, migratedLegacyRuntime, copiedSystemFiles, copiedDocuments, hasProject: await exists(p.projectJson)};
  }
  async event(projectRoot, item) {
    const p = this.paths(projectRoot); await fs.mkdir(p.events, {recursive: true});
    await fs.appendFile(path.join(p.events, "events.jsonl"), JSON.stringify({id: id("event"), at: now(), ...item}) + "\n", "utf8");
  }
  async loadProject(projectRoot) {
    const initialized = await this.ensure(projectRoot);
    const project = await readJson(initialized.paths.projectJson, null);
    return {...initialized, projectJson: project ? JSON.stringify(project) : null};
  }
  async saveProject(projectRoot, projectJson) {
    const initialized = await this.ensure(projectRoot);
    const parsed = JSON.parse(projectJson);
    if (!parsed || !Array.isArray(parsed.nodes) || !parsed.canvas) throw new Error("Invalid canvas project structure");
    await writeJson(initialized.paths.projectJson, parsed);
    await this.event(projectRoot, {type: "capsules.saved", nodes: parsed.nodes.length});
    return initialized;
  }
  taskPath(projectRoot, task) { return path.join(this.paths(projectRoot).tasks, TASK_FOLDERS[task.status] || TASK_FOLDERS.draft, safeName(task.id), "task.json"); }
  async listTasks(projectRoot) {
    const p = this.paths(projectRoot); await this.ensure(projectRoot); const result = [];
    for (const folder of new Set(Object.values(TASK_FOLDERS))) {
      const base = path.join(p.tasks, folder);
      const entries = (await fs.readdir(base, {withFileTypes: true})).filter(entry => entry.isDirectory());
      for (let offset = 0; offset < entries.length; offset += 64) {
        const tasks = await Promise.all(entries.slice(offset, offset + 64).map(entry => readJson(path.join(base, entry.name, "task.json"))));
        for (const task of tasks) if (task) result.push(this.normalizeTask(task));
      }
    }
    return result.sort((a, b) => {
      if (a.status === "queued" && b.status === "queued") return Number(a.queuePosition || 0) - Number(b.queuePosition || 0);
      return String(b.updatedAt).localeCompare(String(a.updatedAt));
    });
  }
  async findTask(projectRoot, taskId) { return (await this.listTasks(projectRoot)).find(task => task.id === taskId) || null; }
  normalizeTask(task) {
    const level = executionLevel(task.executionLevel || task.profile);
    return {
      ...task,
      schemaVersion: 3,
      executionLevel: level,
      profile: legacyProfile(level),
      modelTemplateId: modelTemplateId(task.modelTemplateId, task.profile),
      verification: verificationLevel(task.verification),
      priority: ["low", "normal", "high", "critical"].includes(task.priority) ? task.priority : "normal",
      queuePosition: Number.isFinite(Number(task.queuePosition)) ? Number(task.queuePosition) : 0,
      execution: {
        attempts: 0,
        phase: task.status === "queued" ? "queued" : "draft",
        usage: null,
        stages: {},
        ...(task.execution || {})
      }
    };
  }
  async writeTask(projectRoot, task, previousStatus = null) {
    const oldPath = previousStatus ? path.join(this.paths(projectRoot).tasks, TASK_FOLDERS[previousStatus], safeName(task.id), "task.json") : null;
    const newPath = this.taskPath(projectRoot, task);
    await writeJson(newPath, task);
    if (oldPath && oldPath !== newPath) await fs.rm(path.dirname(oldPath), {recursive: true, force: true});
  }
  async reserveInternalTask(projectRoot, task) {
    if (executionLevel(task.executionLevel || task.profile) === "idea") return null;
    const p = this.paths(projectRoot);
    if (
      /^TASK-\d{3,}$/.test(String(task.internalTaskId || ""))
      && await exists(path.join(p.system, "docs", "tasks", "active", task.internalTaskId))
    ) return task.internalTaskId;
    const script = path.join(p.system, "scripts", "new_task.py");
    if (!await exists(script)) return null;
    const result = await runPython(script, ["AUTO", task.title || "Task from Visual Structure Canvas"], {cwd: p.system});
    const output = `${result.stdout || ""}\n${result.stderr || ""}`;
    const internalTaskId = output.match(/\bTASK-\d{3,}\b/)?.[0] || null;
    if (!internalTaskId) throw new Error(`The memory system did not return an internal TASK id. ${output.trim()}`.trim());
    task.internalTaskId = internalTaskId;
    task.internalTaskPath = `docs/tasks/active/${internalTaskId}`;
    return internalTaskId;
  }
  async ensureInternalTaskForExecution(projectRoot, taskId) {
    const task = await this.findTask(projectRoot, taskId);
    if (!task) throw new Error("Task not found");
    if (executionLevel(task.executionLevel || task.profile) === "idea") return task;
    const previousInternalTaskId = task.internalTaskId || null;
    await this.reserveInternalTask(projectRoot, task);
    if (!task.internalTaskId) throw new Error("The memory system could not reserve an internal TASK record.");
    if (previousInternalTaskId && previousInternalTaskId !== task.internalTaskId) {
      task.internalTaskHistory = [...new Set([...(task.internalTaskHistory || []), previousInternalTaskId])];
    }
    const internalTaskDirectory = path.join(this.paths(projectRoot).system, task.internalTaskPath);
    const contractPath = path.join(internalTaskDirectory, "contract.json");
    const contract = await readJson(contractPath, {});
    const modelName = modelId => {
      const match = String(modelId || "").toLowerCase().match(/(?:^|[-_.])(luna|terra|sol)(?:$|[-_.])/);
      return match?.[1] || null;
    };
    const roles = {};
    for (const [roleId, selection] of Object.entries(task.routeSnapshot?.roles || {})) {
      const model = modelName(selection?.modelId);
      const reasoning = String(selection?.reasoningEffort || "");
      if (model && ["low", "medium", "high", "xhigh"].includes(reasoning)) {
        roles[roleId] = {model, reasoning};
      }
    }
    contract.model_execution_override = {
      execution_mode: "current-chat-only",
      ...(Object.keys(roles).length ? {roles} : {})
    };
    contract.execution_level = executionLevel(task.executionLevel || task.profile);
    contract.verification_level = verificationLevel(task.verification);
    await writeJsonAtomic(contractPath, contract);
    const prepared = await this.prepareTaskWorkspace(projectRoot, task, {incrementRevision: true});
    task.agentWorkspace = prepared.relativePath;
    task.agentPackRevision = prepared.manifest.revision;
    task.routeSnapshot = prepared.route;
    task.updatedAt = now();
    task.events.push({at: now(), type: "internal_task_reserved", internalTaskId: task.internalTaskId});
    await this.writeTask(projectRoot, task, task.status);
    await this.event(projectRoot, {type: "task.internal_task_reserved", taskId: task.id, internalTaskId: task.internalTaskId});
    return task;
  }
  async createTask(projectRoot, input = {}) {
    await this.ensure(projectRoot);
    const defaults = await this.getDefaults(projectRoot);
    const level = executionLevel(input.executionLevel || input.profile || defaults.executionLevel);
    const selectedTemplate = modelTemplateId(input.modelTemplateId || defaults.modelTemplateId, input.profile || defaults.profile);
    const task = {
      id: id("task"), title: String(input.title || "Новая задача").trim() || "Новая задача", description: String(input.description || "").trim(),
      schemaVersion: 3, status: input.status === "queued" ? "queued" : "draft", executionLevel: level, profile: legacyProfile(level), modelTemplateId: selectedTemplate,
      modelId: input.modelId ?? defaults.modelId ?? null, reasoningEffort: input.reasoningEffort ?? defaults.reasoningEffort ?? null,
      verification: verificationLevel(input.verification || defaults.verification),
      accessMode: input.accessMode || defaults.accessMode || "workspaceWrite", action: input.action || "codex", payload: input.payload || {}, routeOverrides: {},
      priority: ["low", "normal", "high", "critical"].includes(input.priority) ? input.priority : "normal",
      queuePosition: Date.now(),
      capsuleIds: Array.isArray(input.capsuleIds) ? [...new Set(input.capsuleIds.map(String))] : [], attachments: [],
      execution: {attempts: 0, phase: input.status === "queued" ? "queued" : "draft", usage: null, stages: {}},
      revisions: [{number: 1, at: now(), description: String(input.description || "").trim()}], events: [{at: now(), type: "created"}], createdAt: now(), updatedAt: now()
    };
    task.attachments = await this.snapshotAttachments(projectRoot, task.id, input.attachments);
    const prepared = await this.prepareTaskWorkspace(projectRoot, task);
    task.agentWorkspace = prepared.relativePath;
    task.agentPackRevision = prepared.manifest.revision;
    task.routeSnapshot = prepared.route;
    await this.writeTask(projectRoot, task); await this.event(projectRoot, {type: "task.created", taskId: task.id, status: task.status, executionLevel: level, modelTemplateId: selectedTemplate, verification: task.verification}); return task;
  }
  async snapshotAttachments(projectRoot, taskId, attachments) {
    const input = Array.isArray(attachments) ? attachments : [], output = [], destination = path.join(this.paths(projectRoot).snapshots, taskId, "input");
    await fs.mkdir(destination, {recursive: true});
    for (const item of input) {
      const sourcePath = typeof item === "string" ? item : item?.sourcePath;
      if (!sourcePath || !path.isAbsolute(sourcePath)) continue;
      try {
        const info = await fs.lstat(sourcePath); if (!info.isFile() || info.isSymbolicLink()) continue;
        const filename = safeName(path.basename(sourcePath)), target = path.join(destination, filename);
        const content = await fs.readFile(sourcePath); await fs.writeFile(target, content);
        output.push({name: filename, size: info.size, sourcePath, snapshotPath: target, sha256: crypto.createHash("sha256").update(content).digest("hex")});
      } catch (_) {}
    }
    return output;
  }
  async updateTask(projectRoot, taskId, patch = {}) {
    const task = await this.findTask(projectRoot, taskId); if (!task) throw new Error("Task not found");
    if (["completed", "cancelled", "superseded"].includes(task.status)) throw new Error("Archived task cannot be edited");
    const routeFields = ["modelTemplateId", "modelId", "reasoningEffort", "executionLevel", "profile"];
    const routeAlreadyStarted = Object.values(task.execution?.stages || {}).some(stage => ["running", "completed"].includes(stage?.status));
    if (routeAlreadyStarted && routeFields.some(key => patch[key] !== undefined)) throw new Error("Общий маршрут уже начат. Меняйте модель только у отдельного будущего этапа.");
    const previousStatus = task.status;
    for (const key of ["title", "description", "modelId", "reasoningEffort", "accessMode", "action", "payload", "execution", "priority", "queuePosition", "routeOverrides"]) if (patch[key] !== undefined) task[key] = patch[key];
    if (patch.executionLevel !== undefined || patch.profile !== undefined) {
      task.executionLevel = executionLevel(patch.executionLevel || patch.profile);
      task.profile = legacyProfile(task.executionLevel);
    }
    if (patch.modelTemplateId !== undefined) task.modelTemplateId = modelTemplateId(patch.modelTemplateId, task.profile);
    if (patch.verification !== undefined) task.verification = verificationLevel(patch.verification);
    if (patch.status && TASK_STATUSES.includes(patch.status)) task.status = patch.status;
    if (patch.title !== undefined || patch.description !== undefined) task.revisions.push({number: task.revisions.length + 1, at: now(), title: String(task.title || ""), description: String(task.description || "")});
    task.updatedAt = now(); task.events.push({at: now(), type: "updated", patch: Object.keys(patch)});
    if (["title", "description", "executionLevel", "profile", "modelTemplateId", "modelId", "reasoningEffort", "verification", "accessMode", "payload"].some(key => patch[key] !== undefined)) {
      const prepared = await this.prepareTaskWorkspace(projectRoot, task, {incrementRevision: true});
      task.agentWorkspace = prepared.relativePath;
      task.agentPackRevision = prepared.manifest.revision;
      task.routeSnapshot = prepared.route;
    }
    await this.writeTask(projectRoot, task, previousStatus); await this.event(projectRoot, {type: "task.updated", taskId, status: task.status}); return task;
  }
  async getDispatcherSettings(projectRoot) {
    await this.ensure(projectRoot);
    const stored = await readJson(this.paths(projectRoot).dispatcherSettings, {});
    return {version: 1, queuePaused: Boolean(stored.queuePaused), updatedAt: stored.updatedAt || now()};
  }
  async setDispatcherSettings(projectRoot, patch = {}) {
    const current = await this.getDispatcherSettings(projectRoot);
    const next = {...current, queuePaused: patch.queuePaused === undefined ? current.queuePaused : Boolean(patch.queuePaused), updatedAt: now()};
    await writeJsonAtomic(this.paths(projectRoot).dispatcherSettings, next);
    await this.event(projectRoot, {type: "dispatcher.settings.updated", queuePaused: next.queuePaused});
    return next;
  }
  async readTaskEvents(projectRoot, taskId, limit = 200) {
    const file = path.join(this.paths(projectRoot).events, "events.jsonl");
    let lines = [];
    try { lines = (await fs.readFile(file, "utf8")).split(/\r?\n/).filter(Boolean); } catch (_) {}
    const events = [];
    for (const line of lines.slice(-Math.max(1, Number(limit) || 200))) {
      try {
        const item = JSON.parse(line);
        if (!taskId || item.taskId === taskId) events.push(item);
      } catch (_) {}
    }
    return events;
  }
  async runSafeTask(projectRoot, taskId) {
    const task = await this.findTask(projectRoot, taskId); if (!task) throw new Error("Task not found");
    if (task.action !== "rename_capsule") throw new Error("Only deterministic safe tasks can be run locally");
    const payload = task.payload || {}, project = await readJson(this.paths(projectRoot).projectJson);
    const node = project?.nodes?.find(item => String(item.id) === String(payload.capsuleId));
    if (!node) throw new Error("Capsule not found");
    const previousTitle = node.title; node.title = String(payload.newTitle || "").trim();
    if (!node.title) throw new Error("New capsule name is empty");
    await writeJson(this.paths(projectRoot).projectJson, project);
    return this.updateTask(projectRoot, taskId, {status: "completed", description: `${task.description}\n\nБезопасная правка: «${previousTitle}» → «${node.title}».`});
  }
  async managedWorkflowCompletion(projectRoot, internalTaskId) {
    const taskId = String(internalTaskId || "").trim();
    if (!/^TASK-\d+$/.test(taskId)) return {completed: false, reason: "Managed workflow did not identify its internal TASK record."};
    const p = this.paths(projectRoot);
    const locations = ["active", "completed", "archived"];
    let taskDir = null;
    for (const location of locations) {
      const candidate = path.join(p.system, "docs", "tasks", location, taskId);
      if (await exists(candidate)) { taskDir = candidate; break; }
    }
    if (!taskDir) return {completed: false, taskId, reason: `Managed TASK record ${taskId} was not found.`};
    const state = await readJson(path.join(taskDir, "state.json"), {});
    const verdict = await readJson(path.join(taskDir, "final-verdict.json"), {});
    const phase = String(state?.phase || "").toLowerCase();
    const finalVerdict = String(verdict?.verdict || "").toUpperCase();
    const blockingPhases = new Set(["blocked", "failed", "checks_failed", "verification_revalidation_required", "stopped", "retry_requested"]);
    if (finalVerdict === "PASSED" && !blockingPhases.has(phase)) return {completed: true, taskId, phase, finalVerdict, taskPath: taskDir};
    const detail = finalVerdict ? `final verdict is ${finalVerdict}` : "final verdict is missing";
    return {completed: false, taskId, phase: phase || null, finalVerdict: finalVerdict || null, taskPath: taskDir, reason: `Managed workflow ${taskId} is incomplete: ${detail}; phase is ${phase || "unknown"}.`};
  }
  async reopenIncompleteTask(projectRoot, taskId) {
    const task = await this.findTask(projectRoot, taskId); if (!task) throw new Error("Task not found");
    if (task.status !== "completed" || task.action === "rename_capsule") throw new Error("Only a completed Codex task can be checked for incomplete managed work.");
    const managedTaskId = task.internalTaskId || null;
    const completion = await this.managedWorkflowCompletion(projectRoot, managedTaskId);
    if (completion.completed) throw new Error("Managed workflow has a passed final verdict; it cannot be reopened as incomplete.");
    const previousStatus = task.status;
    task.status = "failed";
    task.updatedAt = now();
    task.events.push({at: now(), type: "reopened_after_completion_check", managedTaskId, reason: completion.reason});
    task.execution = {...(task.execution || {}), phase: "incomplete", finishedAt: now(), error: completion.reason, result: {...(task.execution?.result || {}), completed: false, managedWorkflow: completion}};
    await this.writeTask(projectRoot, task, previousStatus);
    await this.event(projectRoot, {type: "task.reopened_incomplete", taskId, managedTaskId, reason: completion.reason});
    return task;
  }
  async getModelTemplates(projectRoot) {
    await this.ensure(projectRoot);
    const stored = await readJson(this.paths(projectRoot).modelTemplates, {custom: {}});
    return {
      version: 2,
      builtin: Object.values(BUILTIN_MODEL_TEMPLATES).map(item => ({...item, groups: effectiveTemplateGroups(item)})),
      custom: Object.values(stored.custom || {}).map(item => ({...item, groups: effectiveTemplateGroups(item)}))
    };
  }
  async saveCustomModelTemplate(projectRoot, input = {}) {
    await this.ensure(projectRoot);
    const name = String(input.name || "").trim();
    if (!name) throw new Error("Укажите название шаблона моделей.");
    const rawId = String(input.id || name).replace(/^custom:/, "");
    const customId = `custom:${safeName(rawId).replace(/\s+/g, "-").toLowerCase()}`;
    const normalizePair = (pair, fallback) => ({
      modelId: String(pair?.modelId || fallback.modelId || "").trim() || null,
      reasoningEffort: String(pair?.reasoningEffort || fallback.reasoningEffort || "").trim() || null
    });
    const expanded = effectiveTemplateGroups({builtin: false, groups: input.groups || {}});
    const groups = Object.fromEntries(TASK_MODEL_STAGE_IDS.map(stageId => [
      stageId,
      normalizePair(expanded[stageId], {modelId: "gpt-5.6-terra", reasoningEffort: stageId === "execution" ? "medium" : "high"})
    ]));
    const stored = await readJson(this.paths(projectRoot).modelTemplates, {version: 1, custom: {}});
    const template = {id: customId, name, builtin: false, groups, updatedAt: now()};
    stored.version = 2; stored.custom = {...(stored.custom || {}), [customId]: template}; stored.updatedAt = now();
    await writeJsonAtomic(this.paths(projectRoot).modelTemplates, stored);
    await this.event(projectRoot, {type: "model-template.saved", modelTemplateId: customId});
    return template;
  }
  async resolveModelTemplate(projectRoot, selectedId) {
    const idValue = modelTemplateId(selectedId);
    if (BUILTIN_MODEL_TEMPLATES[idValue]) return {...BUILTIN_MODEL_TEMPLATES[idValue]};
    const templates = await this.getModelTemplates(projectRoot);
    return templates.custom.find(item => item.id === idValue) || {...BUILTIN_MODEL_TEMPLATES["builtin-ordinary"]};
  }
  async buildRouteSnapshot(projectRoot, task) {
    const template = await this.resolveModelTemplate(projectRoot, task.modelTemplateId);
    const groupDefaults = effectiveTemplateGroups(template);
    const roles = {};
    for (const [group, roleIds] of Object.entries(ROLE_GROUPS)) {
      for (const roleId of roleIds) roles[roleId] = {...groupDefaults[group]};
    }
    if (task.modelId || task.reasoningEffort) {
      for (const roleId of Object.keys(roles)) roles[roleId] = {
        modelId: task.modelId || roles[roleId].modelId,
        reasoningEffort: task.reasoningEffort || roles[roleId].reasoningEffort
      };
    }
    for (const [stageId, override] of Object.entries(task.routeOverrides || {})) {
      if (!TASK_MODEL_STAGE_IDS.includes(stageId) || !override) continue;
      for (const roleId of ROLE_GROUPS[stageId] || []) roles[roleId] = {
        modelId: String(override.modelId || roles[roleId]?.modelId || "").trim() || null,
        reasoningEffort: String(override.reasoningEffort || roles[roleId]?.reasoningEffort || "").trim() || null
      };
    }
    return {
      schemaVersion: 1,
      generatedAt: now(),
      modelTemplateId: template.id,
      modelTemplateName: template.name,
      executor: "root-session",
      roles
    };
  }
  taskWorkspacePath(projectRoot, taskId) {
    return path.join(this.paths(projectRoot).taskWorkspaces, safeName(taskId));
  }
  async writeTaskStageResult(projectRoot, taskId, stageId, result) {
    if (!TASK_MODEL_STAGE_IDS.includes(stageId)) throw new Error(`Unknown task stage: ${stageId}`);
    const file = path.join(this.taskWorkspacePath(projectRoot, taskId), "stage-results", `${stageId}.json`);
    await writeJsonAtomic(file, result);
    if (stageId === "plan") {
      const planFile = path.join(this.taskWorkspacePath(projectRoot, taskId), "plan.json");
      const previous = await readJson(planFile, {});
      const steps = parsePlanSteps(result?.summary);
      const revision = Math.max(1, Number(previous?.revision || 0) + (previous?.status === "pending-analysis" ? 0 : 1));
      const revisions = Array.isArray(previous?.revisions) ? previous.revisions.slice(-49) : [];
      if (previous?.schemaVersion === 2 && Array.isArray(previous.steps) && previous.steps.length) revisions.push({revision: previous.revision || 1, at: now(), source: previous.source || "previous", steps: previous.steps});
      await writeJsonAtomic(planFile, {
        schemaVersion: 2, taskId, revision, status: steps.length ? "ready" : "unstructured",
        source: "smart-memory", sourceStageId: "plan", sourceThreadId: result?.threadId || null,
        sourceResultPath: `stage-results/${stageId}.json`, summary: String(result?.summary || ""), steps,
        revisions, createdAt: previous?.createdAt || now(), updatedAt: now()
      });
    }
    return file;
  }
  async readTaskPlanForTask(projectRoot, task) {
    if (!task?.id) throw new Error("Task not found");
    const taskId=task.id,file = path.join(this.taskWorkspacePath(projectRoot, taskId), "plan.json"), stored = await readJson(file, null);
    if (stored?.schemaVersion === 2) return {...stored, steps: (stored.steps || []).map(normalizePlanStep)};
    const steps = parsePlanSteps(stored?.summary || "");
    return {schemaVersion: 2, taskId, revision: Number(stored?.revision || 0), status: stored?.status || (steps.length ? "ready" : "pending-analysis"), source: "legacy", summary: String(stored?.summary || ""), steps, revisions: [], updatedAt: stored?.updatedAt || null};
  }
  async readTaskPlan(projectRoot, taskId) {
    const task = await this.findTask(projectRoot, taskId); if (!task) throw new Error("Task not found");
    return this.readTaskPlanForTask(projectRoot, task);
  }
  async updateTaskPlan(projectRoot, taskId, input = {}) {
    const task = await this.findTask(projectRoot, taskId); if (!task) throw new Error("Task not found");
    if (["running","completed","cancelled","superseded"].includes(task.status)) throw new Error("План нельзя менять во время выполнения или после архивации задачи.");
    const current = await this.readTaskPlan(projectRoot, taskId);
    if (input.revision !== undefined && Number(input.revision) !== Number(current.revision || 0)) throw new Error("План уже изменился. Обновите задачу и повторите правку.");
    const steps = (Array.isArray(input.steps) ? input.steps : []).map(normalizePlanStep).filter(step => step.title);
    if (!steps.length) throw new Error("План должен содержать хотя бы один шаг.");
    const next = {
      ...current, schemaVersion: 2, revision: Number(current.revision || 0) + 1, status: "ready", source: "user-revision", steps,
      revisions: [...(current.revisions || []), {revision: current.revision || 0, at: now(), source: current.source || "unknown", steps: current.steps || []}].slice(-50), updatedAt: now()
    };
    await writeJsonAtomic(path.join(this.taskWorkspacePath(projectRoot, taskId), "plan.json"), next);
    task.updatedAt = now(); task.events.push({at: now(), type: "plan.revised", revision: next.revision, steps: steps.length});
    await this.writeTask(projectRoot, task, task.status); await this.event(projectRoot, {type:"task.plan.revised",taskId,revision:next.revision,steps:steps.length});
    return next;
  }
  async setTaskPlanLifecycle(projectRoot, taskId, lifecycle) {
    const current = await this.readTaskPlan(projectRoot, taskId); if (!current.steps.length) return current;
    const steps = current.steps.map((step, index) => {
      if (lifecycle === "running") return {...step, status: index === current.steps.findIndex(item => !["completed","skipped"].includes(item.status)) ? "running" : step.status, updatedAt: now()};
      if (lifecycle === "completed" && !["skipped"].includes(step.status)) return {...step,status:"completed",updatedAt:now()};
      if (["blocked","failed"].includes(lifecycle) && step.status === "running") return {...step,status:lifecycle,updatedAt:now()};
      return step;
    });
    const next = {...current,status:lifecycle,steps,updatedAt:now()};
    await writeJsonAtomic(path.join(this.taskWorkspacePath(projectRoot, taskId), "plan.json"), next); return next;
  }
  async updateTaskStageRoute(projectRoot, taskId, stageId, input = {}) {
    if (!TASK_MODEL_STAGE_IDS.includes(stageId)) throw new Error("Неизвестный этап задачи.");
    const task = await this.findTask(projectRoot, taskId); if (!task) throw new Error("Task not found");
    const status = task.execution?.stages?.[stageId]?.status;
    if (["running","completed"].includes(status) || ["completed","cancelled","superseded"].includes(task.status)) throw new Error("Модель активного или завершённого этапа изменить нельзя.");
    const modelId = String(input.modelId || "").trim(), reasoningEffort = String(input.reasoningEffort || "").trim();
    if (!modelId || !reasoningEffort) throw new Error("Выберите модель и reasoning.");
    task.routeOverrides = {...(task.routeOverrides || {}), [stageId]: {modelId, reasoningEffort, updatedAt: now()}};
    const prepared = await this.prepareTaskWorkspace(projectRoot, task, {incrementRevision:true});
    task.routeSnapshot = prepared.route; task.agentWorkspace = prepared.relativePath; task.agentPackRevision = prepared.manifest.revision; task.updatedAt = now();
    task.events.push({at:now(),type:"route.stage.updated",stageId,modelId,reasoningEffort});
    await this.writeTask(projectRoot, task, task.status); await this.event(projectRoot,{type:"task.route.stage.updated",taskId,stageId,modelId,reasoningEffort});
    return task;
  }
  async updateTaskStageRoutes(projectRoot, taskId, input = {}) {
    const task = await this.findTask(projectRoot, taskId); if (!task) throw new Error("Task not found");
    if (["completed","cancelled","superseded"].includes(task.status)) throw new Error("Маршрут архивной задачи изменить нельзя.");
    const requested = Array.isArray(input.routes) ? input.routes : [];
    const requestedByStage = new Map(requested.map(item => [String(item?.stageId || ""), item]));
    for (const stageId of requestedByStage.keys()) if (!TASK_MODEL_STAGE_IDS.includes(stageId)) throw new Error(`Неизвестный этап задачи: ${stageId}`);
    const oldRoles = task.routeSnapshot?.roles || {}, nextOverrides = {...(task.routeOverrides || {})};
    for (const stageId of TASK_MODEL_STAGE_IDS) {
      const storedStatus = task.execution?.stages?.[stageId]?.status;
      const locked = ["running","completed"].includes(storedStatus);
      const oldRoleId = (ROLE_GROUPS[stageId] || []).find(roleId => oldRoles[roleId]);
      const oldSelection = oldRoleId ? oldRoles[oldRoleId] : null;
      const value = requestedByStage.get(stageId);
      if (locked) {
        if (value && (String(value.modelId || "") !== String(oldSelection?.modelId || "") || String(value.reasoningEffort || "") !== String(oldSelection?.reasoningEffort || ""))) throw new Error(`Этап «${stageId}» уже запущен или завершён.`);
        if (oldSelection) nextOverrides[stageId] = {...oldSelection, preservedAt: now()};
        continue;
      }
      if (!value) continue;
      const modelId = String(value.modelId || "").trim(), reasoningEffort = String(value.reasoningEffort || "").trim();
      if (!modelId || !reasoningEffort) throw new Error(`Для этапа «${stageId}» выберите модель и reasoning.`);
      nextOverrides[stageId] = {modelId,reasoningEffort,updatedAt:now()};
    }
    if (input.modelTemplateId !== undefined) task.modelTemplateId = modelTemplateId(input.modelTemplateId, task.profile);
    task.modelId = null; task.reasoningEffort = null; task.routeOverrides = nextOverrides;
    const prepared = await this.prepareTaskWorkspace(projectRoot,task,{incrementRevision:true});
    task.routeSnapshot=prepared.route;task.agentWorkspace=prepared.relativePath;task.agentPackRevision=prepared.manifest.revision;task.updatedAt=now();
    task.events.push({at:now(),type:"route.batch.updated",modelTemplateId:task.modelTemplateId,stages:[...requestedByStage.keys()],revision:task.agentPackRevision});
    await this.writeTask(projectRoot,task,task.status);await this.event(projectRoot,{type:"task.route.batch.updated",taskId,modelTemplateId:task.modelTemplateId,stages:[...requestedByStage.keys()],revision:task.agentPackRevision});
    return task;
  }
  async prepareTaskWorkspace(projectRoot, task, {incrementRevision = false} = {}) {
    const workspace = this.taskWorkspacePath(projectRoot, task.id);
    await fs.mkdir(workspace, {recursive: true});
    const oldManifest = await readJson(path.join(workspace, "agent-pack.manifest.json"), {});
    const revision = incrementRevision ? Number(oldManifest.revision || 0) + 1 : Math.max(1, Number(oldManifest.revision || 1));
    const route = await this.buildRouteSnapshot(projectRoot, task);
    const project = await readJson(this.paths(projectRoot).projectJson, {});
    const selected = new Set((task.capsuleIds || []).map(String));
    const capsules = (project?.nodes || []).filter(node => selected.has(String(node.id))).map(node => ({
      id: String(node.id),
      title: node.title || "",
      category: node.category || "",
      type: node.type || "",
      description: node.description || "",
      details: Array.isArray(node.details) ? node.details : []
    }));
    const context = {
      schemaVersion: 1,
      taskId: task.id,
      internalTaskId: task.internalTaskId || null,
      internalTaskPath: task.internalTaskPath || null,
      projectRoot,
      systemRoot: this.paths(projectRoot).system,
      title: task.title,
      description: task.description,
      executionLevel: executionLevel(task.executionLevel || task.profile),
      modelTemplateId: task.modelTemplateId,
      verification: verificationLevel(task.verification),
      manualVerification: Boolean(task.payload?.manualVerification),
      verificationParticipation: task.payload?.manualVerification ? "user_and_ai" : "ai_only",
      accessMode: task.accessMode,
      capsuleIds: [...selected],
      capsules,
      attachments: (task.attachments || []).map(item => ({name: item.name, size: item.size, snapshotPath: item.snapshotPath, sha256: item.sha256})),
      createdAt: task.createdAt,
      capturedAt: now()
    };
    const levelRules = {
      idea: [
        "Produce a concise idea record or small local result.",
        "Do not create SPEC/TASK lifecycle records unless the user explicitly requests them.",
        "Do not modify product files before explicit execution approval."
      ],
      work: [
        "Create and maintain plan.json for this task.",
        "Use the already reserved internal TASK record; never substitute the Task Center card ID for it.",
        "Analysis and approved execution are separate phases.",
        "Record relevant changes and selected verification results in receipts/."
      ],
      full: [
        "Use the complete memory lifecycle: baseline, SPEC, the already reserved internal TASK record, route receipts and evidence appropriate to the task.",
        "Analysis and approved execution are separate phases.",
        "The verification level remains independent from this execution level."
      ]
    };
    const verificationRules = {
      none: ["Do not run a check route. Report the result as executed but unverified."],
      quick: ["Run only focused, low-cost checks relevant to the changed surface."],
      standard: ["Run focused checks plus the normal applicable project test suite and technical review."],
      full: ["Run complete applicable verification, preserve evidence, and require a passed final-verdict.json before claiming verified completion."]
    };
    const participationRules = context.verification === "none"
      ? ["Verification is disabled for this task; do not add manual user checks either."]
      : context.manualVerification
        ? [
            "Verification participation is USER + AI (user_and_ai). Run every available automated, code and visual check with AI first.",
            "Only when an important result cannot be established reliably by AI, ask for one concrete user action and state the expected observable result; never replace an available AI check with a user request."
          ]
        : [
            "Verification participation is AI ONLY (ai_only). Do not add user-performed actions, requests, checklists or verification steps to the plan, checks, receipts or final response.",
            "Use AI-produced automated, code and visual evidence only. If something cannot be verified by AI, report that limitation without asking the user to perform a check."
          ];
    const agents = [
      "# Task rules generated by Visual Structure Canvas",
      "",
      "## Parent rules",
      "Read ../../../AGENTS.md, ../../../CAPSULE-APP-CODEX-CONTEXT-RU.md and ../../../capsule-app.integration.json first.",
      "",
      "## Immutable task selection",
      `Task ID: ${task.id}`,
      `Internal lifecycle TASK: ${task.internalTaskId || "not used for idea level"}`,
      `Execution level: ${context.executionLevel}`,
      `Model template: ${route.modelTemplateId}`,
      `Verification: ${context.verification}`,
      `Verification participation: ${context.manualVerification ? "USER + AI (user_and_ai) — ask only when AI cannot verify" : "AI ONLY (ai_only) — user actions are forbidden"}`,
      `Project root: ${projectRoot}`,
      "",
      "Read task-context.json and agent-route.json before work.",
      "The application orchestrator starts a separate Codex thread for each required task stage and passes the selected role and model explicitly.",
      "Execute only the stage named in the current prompt. Do not repeat completed stages or simulate the remaining roles. Use the bundled receipt tools when the current stage requires lifecycle evidence.",
      "Do not reuse context, attachments, plans or receipts from another task.",
      "Never write outside the selected project.",
      "",
      "## Execution-level rules",
      ...levelRules[context.executionLevel].map(item => `- ${item}`),
      "",
      "## Verification rules",
      ...verificationRules[context.verification].map(item => `- ${item}`),
      "",
      "## User participation in verification",
      ...participationRules.map(item => `- ${item}`),
      "",
      "## Phase boundary",
      "During analysis, do not create, modify, delete or rename product files.",
      "During approved execution, stay within the selected project and preserve receipts.",
      "Before the final response of every approved execution, atomically write receipts/execution-result.json.",
      `The receipt must contain schemaVersion 1, taskCardId "${task.id}", internalTaskId ${task.internalTaskId ? `"${task.internalTaskId}"` : "null"}, status "completed", "blocked" or "failed", changedFiles, checks and summary.`,
      "Write a blocked or failed receipt even when product work cannot proceed. Missing or stale receipts are treated as failed execution.",
      ""
    ].join("\n");
    const manifest = {
      schemaVersion: 1,
      taskId: task.id,
      revision,
      generatedAt: now(),
      files: ["AGENTS.md", "task-context.json", "agent-route.json", "agent-pack.manifest.json"]
    };
    await Promise.all([
      writeTextAtomic(path.join(workspace, "AGENTS.md"), agents),
      writeJsonAtomic(path.join(workspace, "task-context.json"), context),
      writeJsonAtomic(path.join(workspace, "agent-route.json"), route)
    ]);
    const hashes = {};
    for (const filename of manifest.files.filter(name => name !== "agent-pack.manifest.json")) {
      hashes[filename] = crypto.createHash("sha256").update(await fs.readFile(path.join(workspace, filename))).digest("hex");
    }
    manifest.sha256 = hashes;
    await writeJsonAtomic(path.join(workspace, "agent-pack.manifest.json"), manifest);
    await fs.mkdir(path.join(workspace, "receipts"), {recursive: true});
    if (context.executionLevel !== "idea") {
      const planPath = path.join(workspace, "plan.json");
      if (!await exists(planPath)) await writeJsonAtomic(planPath, {schemaVersion: 2, taskId: task.id, revision: 0, status: "pending-analysis", source:"smart-memory", steps: [], revisions: [], createdAt:now(), updatedAt: now()});
    }
    if (context.executionLevel === "full") {
      for (const folder of ["baseline", "spec", "route", "evidence", "reviews"]) await fs.mkdir(path.join(workspace, folder), {recursive: true});
    }
    return {
      path: workspace,
      relativePath: path.relative(projectRoot, workspace).replace(/\\/g, "/"),
      manifest,
      route
    };
  }
  executionReceiptPath(projectRoot, taskId) {
    return path.join(this.taskWorkspacePath(projectRoot, taskId), "receipts", "execution-result.json");
  }
  async clearExecutionReceipt(projectRoot, taskId) {
    await fs.rm(this.executionReceiptPath(projectRoot, taskId), {force: true});
  }
  async readExecutionReceipt(projectRoot, task) {
    const receiptPath = this.executionReceiptPath(projectRoot, task.id);
    const receipt = await readJson(receiptPath, null);
    if (!receipt || typeof receipt !== "object") return {valid: false, reason: "Codex did not write receipts/execution-result.json.", receiptPath};
    if (Number(receipt.schemaVersion) !== 1) return {valid: false, reason: "Execution receipt has an unsupported schemaVersion.", receiptPath, receipt};
    if (String(receipt.taskCardId || "") !== String(task.id)) return {valid: false, reason: "Execution receipt belongs to another Task Center card.", receiptPath, receipt};
    if (String(receipt.internalTaskId || "") !== String(task.internalTaskId || "")) return {valid: false, reason: "Execution receipt contains the wrong internal TASK id.", receiptPath, receipt};
    const status = String(receipt.status || "").toLowerCase();
    if (!["completed", "blocked", "failed"].includes(status)) return {valid: false, reason: "Execution receipt has an invalid status.", receiptPath, receipt};
    if (!Array.isArray(receipt.changedFiles)) return {valid: false, reason: "Execution receipt must contain a changedFiles array.", receiptPath, receipt};
    const checksAreStructured = Array.isArray(receipt.checks) || (receipt.checks && typeof receipt.checks === "object");
    if (!checksAreStructured) return {valid: false, reason: "Execution receipt must contain structured checks.", receiptPath, receipt};
    const normalizedChecks = Array.isArray(receipt.checks)
      ? receipt.checks
      : Array.isArray(receipt.checks.checksRun)
        ? receipt.checks.checksRun
        : [receipt.checks];
    return {valid: true, status, receiptPath, receipt, normalizedChecks};
  }
  async finalizeInternalTask(projectRoot, task, {verified = false} = {}) {
    const internalTaskId = String(task.internalTaskId || "");
    if (!/^TASK-\d{3,}$/.test(internalTaskId)) return null;
    const p = this.paths(projectRoot);
    const activePath = path.join(p.system, "docs", "tasks", "active", internalTaskId);
    if (!await exists(activePath)) return null;
    const contract = await readJson(path.join(activePath, "contract.json"), {});
    const incarnation = String(contract.task_incarnation_id || "");
    if (!incarnation) throw new Error(`Internal task ${internalTaskId} has no incarnation id.`);
    const workspace = this.taskWorkspacePath(projectRoot, task.id);
    const requestPath = path.join(workspace, "lifecycle-close-request.json");
    const planPath = path.join(workspace, "lifecycle-close-plan.json");
    const script = path.join(p.system, "scripts", "project_lifecycle.py");
    const reason = verified ? "completed-confirmed" : "user-request";
    await writeJsonAtomic(requestPath, {
      task_id: internalTaskId,
      task_incarnation_id: incarnation,
      reason,
      create_new_task: false
    });
    const preview = await runPython(script, [
      "--project", p.system,
      "--package", p.system,
      "--action", "task-cleanup",
      "--request-json", requestPath
    ], {cwd: p.system, timeout: 60000});
    const plan = JSON.parse(String(preview.stdout || "").trim());
    if (Array.isArray(plan.conflicts) && plan.conflicts.length) {
      throw new Error(`Cannot close ${internalTaskId}: ${plan.conflicts.map(item => item.code || item.path || "conflict").join(", ")}`);
    }
    await writeJsonAtomic(planPath, plan);
    const applied = await runPython(script, [
      "--project", p.system,
      "--package", p.system,
      "--apply-plan", planPath
    ], {cwd: p.system, timeout: 60000});
    const result = JSON.parse(String(applied.stdout || "").trim());
    const destinationState = verified ? "completed" : "archived";
    const latest = await this.findTask(projectRoot, task.id);
    if (latest) {
      latest.internalTaskPath = `docs/tasks/${destinationState}/${internalTaskId}`;
      latest.internalTaskState = destinationState;
      latest.updatedAt = now();
      latest.events.push({at: now(), type: "internal_task_closed", internalTaskId, destinationState});
      await this.writeTask(projectRoot, latest, latest.status);
    }
    await this.event(projectRoot, {type: "task.internal_task_closed", taskId: task.id, internalTaskId, destinationState});
    return {internalTaskId, destinationState, reason, result, planPath};
  }
  async getDefaults(projectRoot) {
    await this.ensure(projectRoot);
    const stored = await readJson(this.paths(projectRoot).taskDefaults, {});
    const level = executionLevel(stored.executionLevel || stored.profile);
    return {
      ...stored,
      version: 2,
      executionLevel: level,
      profile: legacyProfile(level),
      modelTemplateId: modelTemplateId(stored.modelTemplateId, stored.profile),
      verification: verificationLevel(stored.verification)
    };
  }
  async setDefaults(projectRoot, patch) {
    const current = await this.getDefaults(projectRoot);
    const level = executionLevel(patch.executionLevel || patch.profile || current.executionLevel);
    const next = {
      ...current,
      ...patch,
      version: 2,
      executionLevel: level,
      profile: legacyProfile(level),
      modelTemplateId: modelTemplateId(patch.modelTemplateId || current.modelTemplateId, patch.profile || current.profile),
      verification: verificationLevel(patch.verification || current.verification),
      updatedAt: now()
    };
    await writeJsonAtomic(this.paths(projectRoot).taskDefaults, next);
    await this.event(projectRoot, {type: "task.defaults.updated"});
    return next;
  }
  async getManagedMode(projectRoot) {
    await this.ensure(projectRoot);
    const stored = await readJson(this.paths(projectRoot).managedMode, {});
    const level = executionLevel(stored.executionLevel || stored.profile);
    return {
      version: 3,
      enabled: Boolean(stored.enabled),
      executionLevel: level,
      profile: legacyProfile(level),
      modelTemplateId: modelTemplateId(stored.modelTemplateId, stored.profile),
      verification: verificationLevel(stored.verification),
      manualVerification: Boolean(stored.manualVerification),
      updatedAt: stored.updatedAt || now()
    };
  }
  async setManagedMode(projectRoot, patch = {}) {
    const current = await this.getManagedMode(projectRoot);
    const next = {
      ...current,
      enabled: patch.enabled === undefined ? current.enabled : Boolean(patch.enabled),
      version: 3,
      executionLevel: executionLevel(patch.executionLevel || patch.profile || current.executionLevel),
      modelTemplateId: modelTemplateId(patch.modelTemplateId || current.modelTemplateId, patch.profile || current.profile),
      verification: verificationLevel(patch.verification || current.verification),
      manualVerification: patch.manualVerification === undefined ? current.manualVerification : Boolean(patch.manualVerification),
      updatedAt: now()
    };
    next.profile = legacyProfile(next.executionLevel);
    await writeJsonAtomic(this.paths(projectRoot).managedMode, next);
    await this.event(projectRoot, {type: "chat.managed_mode.updated", enabled: next.enabled, executionLevel: next.executionLevel, modelTemplateId: next.modelTemplateId, verification: next.verification, manualVerification: next.manualVerification});
    return next;
  }
  async reconcileInterruptedManagedTasks(projectRoot) {
    const reconciled = [];
    for (const task of await this.listTasks(projectRoot)) {
      if (task.status !== "waiting" || task.verification !== "full" || task.execution?.phase !== "interrupted") continue;
      const internalTaskId = task.internalTaskId || null;
      const managed = await this.managedWorkflowCompletion(projectRoot, internalTaskId);
      if (!managed.finalVerdict) continue;
      const updated = await this.updateTask(projectRoot, task.id, {
        status: managed.completed ? "completed" : "failed",
        execution: {...(task.execution || {}), phase: managed.completed ? "completed" : "incomplete", finishedAt: now(), error: managed.completed ? null : managed.reason, result: {...(task.execution?.result || {}), completed: managed.completed, managedWorkflow: managed}}
      });
      reconciled.push(updated.id);
    }
    if (reconciled.length) await this.event(projectRoot, {type: "tasks.reconciled", taskIds: reconciled});
    return reconciled;
  }
  async recoverInterruptedTasks(projectRoot) {
    const recovered = [];
    for (const task of await this.listTasks(projectRoot)) {
      if (task.status !== "running") continue;
      const updated = await this.updateTask(projectRoot, task.id, {status: "waiting", execution: {...(task.execution || {}), phase: "interrupted", interruptedAt: now(), error: "Приложение было закрыто или перезапущено до завершения задачи."}});
      recovered.push(updated.id);
    }
    if (recovered.length) await this.event(projectRoot, {type: "tasks.recovered", taskIds: recovered});
    return recovered;
  }
}

module.exports = {
  ProjectWorkspaceService,
  SYSTEM_FOLDER,
  CAPSULES_FOLDER,
  TASK_STATUSES,
  EXECUTION_LEVELS,
  VERIFICATION_LEVELS,
  BUILTIN_MODEL_TEMPLATES
};
