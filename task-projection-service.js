const fs = require("fs/promises");
const path = require("path");

const STAGE_DEFINITIONS = Object.freeze([
  {id: "intake", title: "Приём задачи", group: "analysis"},
  {id: "context", title: "Сбор контекста", group: "analysis"},
  {id: "analysis", title: "Анализ", group: "analysis"},
  {id: "plan", title: "План", group: "analysis"},
  {id: "approval", title: "Подтверждение", group: "analysis"},
  {id: "execution", title: "Выполнение", group: "implementation"},
  {id: "verification", title: "Проверка", group: "review"},
  {id: "finalize", title: "Фиксация результата", group: "review"}
]);

const LEVEL_STAGE_IDS = Object.freeze({
  idea: ["intake", "analysis", "execution", "finalize"],
  work: ["intake", "context", "analysis", "plan", "approval", "execution", "verification", "finalize"],
  full: STAGE_DEFINITIONS.map(item => item.id)
});

function stageIdsForTask(task) {
  if (task.action === "llm") return ["execution"];
  const ids = [...(LEVEL_STAGE_IDS[task.executionLevel] || LEVEL_STAGE_IDS.work)];
  if (task.executionLevel === "idea" && task.verification !== "none") ids.splice(ids.indexOf("finalize"), 0, "verification");
  return ids;
}

async function readJson(file, fallback = null) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); } catch (_) { return fallback; }
}
async function exists(file) { try { await fs.access(file); return true; } catch (_) { return false; } }
function elapsedMs(startedAt, finishedAt) {
  const start = Date.parse(startedAt || "");
  const finish = Date.parse(finishedAt || "");
  return Number.isFinite(start) && Number.isFinite(finish) ? Math.max(0, finish - start) : null;
}
function activeStageId(task) {
  if (task.action === "llm") return "execution";
  const phase = String(task.execution?.phase || "");
  if (task.status === "waiting" || phase.includes("approval") || phase.includes("confirmation")) return task.executionLevel === "idea" ? "execution" : "approval";
  if (STAGE_DEFINITIONS.some(stage => stage.id === phase)) return phase;
  if (phase.includes("analysis")) return "analysis";
  if (phase.includes("verification")) return "verification";
  if (phase.includes("complete") || task.status === "completed") return "finalize";
  if (phase.includes("execution") || task.status === "running") return task.execution?.approvedAt ? "execution" : "analysis";
  return "intake";
}
function stageStatus(task, stageId, activeId) {
  const saved = task.execution?.stages?.[stageId]?.status;
  if (saved) return saved;
  if (stageId === "verification" && task.verification === "none") return "skipped";
  const ids = stageIdsForTask(task);
  if (!ids.includes(stageId)) return "skipped";
  const activeIndex = ids.indexOf(activeId), index = ids.indexOf(stageId);
  if (task.status === "completed") return "completed";
  if (task.status === "cancelled") return index <= Math.max(0, activeIndex) ? "cancelled" : "pending";
  if (task.status === "failed" && stageId === activeId) return "failed";
  if (task.status === "interrupted" && stageId === activeId) return "interrupted";
  if (task.status === "paused" && stageId === activeId) return "paused";
  if (task.status === "waiting" && stageId === "approval") return "waiting_user";
  if (task.status === "running" && stageId === activeId) return "running";
  if (index < activeIndex) return "completed";
  if (index === activeIndex && ["queued", "draft"].includes(task.status)) return task.status === "queued" ? "ready" : "pending";
  return "pending";
}
function roleForStage(task, stage) {
  if (stage.id === "approval") return {roleId: null, modelId: null, reasoningEffort: null};
  if (task.action === "llm") return {roleId: null, modelId: task.execution?.stages?.execution?.modelId || task.modelId || null, reasoningEffort: task.execution?.stages?.execution?.reasoningEffort || task.reasoningEffort || null};
  const roles = task.routeSnapshot?.roles || {};
  const stageRoles = {
    intake: ["task_intake"], context: ["context_analysis", "context_inventory", "context_completeness"], analysis: ["requirements_analysis"],
    plan: ["change_planning", "decision_owner"], approval: ["decision_owner"],
    execution: [task.executionLevel === "full" ? "complex_implementation" : task.executionLevel === "idea" ? "mechanical_implementation" : "standard_implementation"],
    verification: [task.verification === "quick" ? "test_analysis" : task.verification === "full" ? "adversarial_review" : "technical_review"], finalize: ["final_verification"]
  };
  const roleId = (stageRoles[stage.id] || []).find(id => roles[id]) || null;
  const selection = roleId ? roles[roleId] : null;
  return {roleId, modelId: selection?.modelId || task.modelId || null, reasoningEffort: selection?.reasoningEffort || task.reasoningEffort || null};
}
function planProgress(plan) {
  const steps = Array.isArray(plan?.steps) ? plan.steps : [];
  const completed = steps.filter(step => ["completed", "skipped"].includes(step.status)).length;
  const active = steps.find(step => ["running", "blocked", "failed"].includes(step.status)) || null;
  return {total: steps.length, completed, percent: steps.length ? Math.round(completed * 100 / steps.length) : null, activeStepId: active?.id || null, activeStepTitle: active?.title || null};
}
function rawChecks(receipt) {
  if (Array.isArray(receipt?.checks)) return receipt.checks;
  if (Array.isArray(receipt?.checks?.checksRun)) return receipt.checks.checksRun;
  if (receipt?.checks && typeof receipt.checks === "object") return [receipt.checks];
  return [];
}
function normalizedCheck(value, index, source = "execution-receipt") {
  const check = typeof value === "string" ? {name: value} : (value || {});
  const status = String(check.status || check.result || check.verdict || "recorded").toLowerCase();
  const actorValue = String(check.actor || check.performedBy || check.owner || "ai").toLowerCase();
  return {
    id: String(check.id || `check-${index + 1}`),
    title: String(check.title || check.name || check.command || check.action || `Проверка ${index + 1}`),
    status,
    actor: /user|human|manual|человек|пользователь/.test(actorValue) ? "user" : "ai",
    command: check.command || null,
    details: String(check.details || check.output || check.evidence || check.summary || ""),
    stepId: check.stepId || null,
    source
  };
}
function checksProjection(task, receipt, verdict) {
  const items = rawChecks(receipt).map((check, index) => normalizedCheck(check, index));
  const verdictChecks = Array.isArray(verdict?.checks) ? verdict.checks : Array.isArray(verdict?.evidence) ? verdict.evidence : [];
  for (const [index, check] of verdictChecks.entries()) {
    const normalized = normalizedCheck(check, index + items.length, "final-verdict");
    if (!items.some(item => item.title === normalized.title && item.status === normalized.status)) items.push(normalized);
  }
  const passed = items.filter(item => /pass|complete|success|ok|verified/.test(item.status)).length;
  const failed = items.filter(item => /fail|error|block|reject/.test(item.status)).length;
  const user = items.filter(item => item.actor === "user").length;
  return {
    level: task.verification,
    participation: task.payload?.manualVerification ? "user_and_ai" : "ai_only",
    status: receipt?.status || verdict?.verdict || (task.verification === "none" ? "not_requested" : "pending"),
    total: items.length, passed, failed, user, pending: Math.max(0, items.length - passed - failed), items, receipt, verdict
  };
}

class TaskProjectionService {
  constructor({workspaceService}) { this.workspaceService = workspaceService; }

  summary(task, runtimeState = {}, progress = {}) {
    const active = (runtimeState.active || []).find(item => item.taskId === task.id);
    const executionRole = task.executionLevel === "full" ? "complex_implementation" : task.executionLevel === "idea" ? "mechanical_implementation" : "standard_implementation";
    const selection = task.routeSnapshot?.roles?.[executionRole] || Object.values(task.routeSnapshot?.roles || {})[0] || {};
    const taskProgress=task.action==="llm"&&task.execution?.progress?task.execution.progress:(progress.plan || {total: 0, completed: 0, percent: null});
    return {
      id: task.id, title: task.title, description: task.description, status: active ? "running" : task.status, priority: task.priority, queuePosition: task.queuePosition,
      action:task.action||"codex",operationType:task.payload?.operationType||null,operationLabel:task.payload?.operationLabel||null,source:task.payload?.source||null,
      executionLevel: task.executionLevel, verification: task.verification, verificationParticipation: task.payload?.manualVerification ? "user_and_ai" : "ai_only",
      modelTemplateId: task.modelTemplateId, modelId: task.action==="llm"?(task.execution?.stages?.execution?.modelId||task.modelId||null):(selection.modelId || task.modelId || null), reasoningEffort: task.action==="llm"?(task.execution?.stages?.execution?.reasoningEffort||task.reasoningEffort||null):(selection.reasoningEffort || task.reasoningEffort || null),
      activeStage: activeStageId(task), attempts: Number(task.execution?.attempts || 0), usage: task.execution?.usage || null,
      startedAt: active?.startedAt || task.execution?.startedAt || null, updatedAt: task.updatedAt, createdAt: task.createdAt, error: task.execution?.error || null,
      progress:taskProgress, checks: progress.checks || {total: 0, passed: 0, failed: 0}
    };
  }

  async compactProgress(projectRoot, task) {
    if(task.action==="llm")return {plan:task.execution?.progress||{total:0,completed:0,percent:null},checks:{total:0,passed:0,failed:0}};
    try {
      const workspace = this.workspaceService.taskWorkspacePath(projectRoot, task.id);
      const [plan, receipt] = await Promise.all([
        this.workspaceService.readTaskPlanForTask
          ? this.workspaceService.readTaskPlanForTask(projectRoot, task)
          : this.workspaceService.readTaskPlan
            ? this.workspaceService.readTaskPlan(projectRoot, task.id)
            : readJson(path.join(workspace, "plan.json"), null),
        readJson(path.join(workspace, "receipts", "execution-result.json"), null)
      ]);
      const checks = checksProjection(task, receipt, null);
      return {plan: planProgress(plan), checks: {total: checks.total, passed: checks.passed, failed: checks.failed}};
    } catch (_) { return {}; }
  }

  async overview(projectRoot, runtimeState = {}) {
    const [tasks, dispatcher] = await Promise.all([this.workspaceService.listTasks(projectRoot), this.workspaceService.getDispatcherSettings(projectRoot)]);
    const summaries = await Promise.all(tasks.map(async task => this.summary(task, runtimeState, await this.compactProgress(projectRoot, task))));
    const totals = summaries.reduce((acc, task) => { acc[task.status] = (acc[task.status] || 0) + 1; return acc; }, {});
    const exactUsage = summaries.map(task => task.usage).filter(Boolean);
    const usage = exactUsage.length ? exactUsage.reduce((acc, value) => ({inputTokens: acc.inputTokens + Number(value.inputTokens || 0), outputTokens: acc.outputTokens + Number(value.outputTokens || 0), totalTokens: acc.totalTokens + Number(value.totalTokens || 0)}), {inputTokens: 0, outputTokens: 0, totalTokens: 0}) : null;
    const activeById=new Map((runtimeState.active||[]).map(item=>[item.taskId,item]));
    for(const task of summaries)if(task.status==="running"&&!activeById.has(task.id))activeById.set(task.id,{projectRoot,taskId:task.id,startedAt:task.startedAt,kind:task.action});
    return {projectRoot, dispatcher: {...dispatcher, active:[...activeById.values()]}, totals, usage, tasks: summaries};
  }

  async findFinalVerdict(projectRoot, task) {
    if (!task.internalTaskId) return {value: null, path: null};
    const system = this.workspaceService.paths(projectRoot).system;
    const candidates = task.internalTaskPath
      ? [path.join(system, task.internalTaskPath, "final-verdict.json")]
      : ["active", "completed", "archived"].map(folder => path.join(system, "docs", "tasks", folder, task.internalTaskId, "final-verdict.json"));
    for (const file of candidates) if (await exists(file)) return {value: await readJson(file, null), path: file};
    return {value: null, path: null};
  }

  async detail(projectRoot, taskId, runtimeState = {}) {
    const task = await this.workspaceService.findTask(projectRoot, taskId);
    if (!task) throw new Error("Task not found");
    const workspacePath = this.workspaceService.taskWorkspacePath(projectRoot, task.id);
    const activeId = activeStageId(task);
    const stages = STAGE_DEFINITIONS.filter(stage => stageIdsForTask(task).includes(stage.id)).map(stage => {
      const stored = task.execution?.stages?.[stage.id] || {};
      const requested = roleForStage(task, stage), status = stageStatus(task, stage.id, activeId);
      const actualModelId = stored.modelId || stored.model || null, actualReasoningEffort = stored.reasoningEffort || stored.reasoning || null;
      return {
        ...stage,title:task.action==="llm"&&stage.id==="execution"?(task.payload?.operationLabel||"Запрос к модели"):stage.title,status, ...requested, requestedModelId: requested.modelId, requestedReasoningEffort: requested.reasoningEffort,
        actualModelId, actualReasoningEffort, routeOverride: task.routeOverrides?.[stage.id] || null,
        routeEditable: task.action!=="llm" && stage.id !== "approval" && !["running", "completed"].includes(status) && !["completed", "cancelled", "superseded"].includes(task.status),
        startedAt: stored.startedAt || null, finishedAt: stored.finishedAt || null,
        durationMs: stored.durationMs ?? elapsedMs(stored.startedAt, stored.finishedAt), threadId: stored.threadId || null, usage: stored.usage || null,
        summary: stored.summary || null, error: stored.error || (stage.id === activeId ? task.execution?.error || null : null)
      };
    });
    const [plan, receipt, events, verdictResult] = await Promise.all([
      this.workspaceService.readTaskPlan ? this.workspaceService.readTaskPlan(projectRoot, task.id) : readJson(path.join(workspacePath, "plan.json"), {schemaVersion: 2, revision: 0, steps: []}),
      readJson(path.join(workspacePath, "receipts", "execution-result.json"), null),
      this.workspaceService.readTaskEvents(projectRoot, task.id), this.findFinalVerdict(projectRoot, task)
    ]);
    const checks = checksProjection(task, receipt, verdictResult.value), progress = planProgress(plan);
    const internalPath = task.internalTaskPath ? path.join(this.workspaceService.paths(projectRoot).system, task.internalTaskPath) : null;
    const memoryCandidates = [
      ["Рабочая папка задачи", workspacePath], ["Контекст задачи", path.join(workspacePath, "task-context.json")], ["Маршрут ролей", path.join(workspacePath, "agent-route.json")],
      ["Правила AGENTS", path.join(workspacePath, "AGENTS.md")], ["План", path.join(workspacePath, "plan.json")], ["Квитанция выполнения", path.join(workspacePath, "receipts", "execution-result.json")]
    ];
    for (const stage of stages) memoryCandidates.push([`Этап: ${stage.title}`, path.join(workspacePath, "stage-results", `${stage.id}.json`)]);
    if (internalPath) memoryCandidates.push(["Внутренняя TASK", internalPath]);
    if (verdictResult.path) memoryCandidates.push(["Финальный вердикт", verdictResult.path]);
    const memory = [];
    for (const [title, file] of memoryCandidates) if (await exists(file)) memory.push({title, path: file, kind: path.extname(file) ? "file" : "folder"});
    const compact = {plan: progress, checks: {total: checks.total, passed: checks.passed, failed: checks.failed}};
    const summary = this.summary(task, runtimeState, compact);
    return {
      projectRoot, task, summary,
      workspace: {path: workspacePath, internalTaskPath: internalPath, internalTaskId: task.internalTaskId || null, agentPackRevision: task.agentPackRevision || null, participation: checks.participation},
      plan: {...plan, progress}, process: {activeStageId: activeId, stages, plan}, stages, checks, memory,
      models: stages.filter(stage => stage.id !== "approval").map(stage => ({stageId: stage.id, stageTitle: stage.title, roleId: stage.roleId, status: stage.status, requestedModelId: stage.requestedModelId, requestedReasoningEffort: stage.requestedReasoningEffort, actualModelId: stage.actualModelId, actualReasoningEffort: stage.actualReasoningEffort, modelId: stage.modelId, reasoningEffort: stage.reasoningEffort, editable: stage.routeEditable, routeOverride: stage.routeOverride, usage: stage.usage})),
      verification: {level: checks.level, status: checks.status, checks: checks.items, receipt, verdict: verdictResult.value},
      materials: {capsuleIds: task.capsuleIds || [], attachments: task.attachments || []},
      history: [...(task.events || []).map((item, index) => ({id: `task-${index}`, ...item})), ...events].sort((a, b) => String(b.at).localeCompare(String(a.at))),
      result: task.execution?.result ? {...task.execution.result, receipt, verdict: verdictResult.value} : (receipt || verdictResult.value ? {summary: receipt?.summary || verdictResult.value?.summary || null, receipt, verdict: verdictResult.value} : null),
      timing: {startedAt: task.execution?.startedAt || null, finishedAt: task.execution?.finishedAt || null, durationMs: elapsedMs(task.execution?.startedAt, task.execution?.finishedAt)}, usage: task.execution?.usage || null
    };
  }
}

module.exports = {TaskProjectionService, STAGE_DEFINITIONS, LEVEL_STAGE_IDS, stageIdsForTask};
