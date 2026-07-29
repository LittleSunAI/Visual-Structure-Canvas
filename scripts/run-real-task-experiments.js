const fs = require("fs/promises");
const path = require("path");
const {constants: fsConstants} = require("fs");
const {ProjectWorkspaceService} = require("../project-workspace-service");
const {TaskExecutionService} = require("../task-execution-service");
const {createManagedTaskExecutor, stageRole, analysisStages, approvedStages} = require("../managed-task-executor");
const {CodexProcessManager} = require("../codex/process-manager");
const {CodexConnectionService} = require("../codex/connection-service");
const {ProjectContextService} = require("../codex/project-context-service");
const {CodexChatService} = require("../codex/chat-service");
const {CodexSettingsService} = require("../codex/codex-settings-service");
const {ModelCatalogService} = require("../codex/model-catalog-service");
const {PermissionPolicyService} = require("../codex/permission-policy-service");
const {AttachmentService} = require("../codex/attachment-service");
const {DocumentExtractionService} = require("../codex/document-extraction-service");
const {ApprovalService} = require("../codex/approval-service");
const {ThreadRegistry} = require("../codex/thread-registry");
const {ThreadHistoryService} = require("../codex/thread-history-service");
const {ThreadEventRouter} = require("../codex/thread-event-router");
const {CanvasContextService} = require("../codex/canvas-context-service");
const {CODEX_CONFIG} = require("../codex/config");

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-");
}

async function main() {
  const projectRoot = path.resolve(process.argv[2] || path.join("D:\\projects", `VSC-REAL-TASK-TEST-${stamp()}`));
  const appData = process.env.APPDATA || path.join(process.env.USERPROFILE || process.cwd(), "AppData", "Roaming");
  const userDataPath = path.join(appData, "Visual Structure Canvas-development");
  const runtimePath = path.join(userDataPath, "codex-runtime");
  const requestedTimeout = Number(process.env.VSC_REAL_TASK_TIMEOUT_MS || process.argv[4] || 120000);
  const taskTurnTimeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout >= 15000
    ? Math.min(requestedTimeout, CODEX_CONFIG.taskTurnTimeoutMs)
    : 120000;
  await fs.mkdir(projectRoot, {recursive: true});
  await fs.mkdir(runtimePath, {recursive: true});

  const workspaceService = new ProjectWorkspaceService({templatePath: path.join(__dirname, "..", "system-template-codex")});
  await workspaceService.saveProject(projectRoot, JSON.stringify({
    version: 1,
    projectFormat: "visual-structure-canvas-project",
    canvas: {width: 1800, height: 1200, zoom: 1, panX: 0, panY: 0},
    nodes: [],
    layouts: [],
    connections: []
  }));
  const customTemplate = await workspaceService.saveCustomModelTemplate(projectRoot, {
    name: "Реальная проверка семи этапов",
    groups: {
      intake: {modelId: "gpt-5.4-mini", reasoningEffort: "low"},
      context: {modelId: "gpt-5.4-mini", reasoningEffort: "low"},
      analysis: {modelId: "gpt-5.6-terra", reasoningEffort: "medium"},
      plan: {modelId: "gpt-5.6-terra", reasoningEffort: "medium"},
      execution: {modelId: "gpt-5.4-mini", reasoningEffort: "medium"},
      verification: {modelId: "gpt-5.6-terra", reasoningEffort: "medium"},
      finalize: {modelId: "gpt-5.4-mini", reasoningEffort: "medium"}
    }
  });
  const participationTemplate = await workspaceService.saveCustomModelTemplate(projectRoot, {
    name: "Проверка политики участия",
    groups: Object.fromEntries(["intake","context","analysis","plan","execution","verification","finalize"].map(stage => [stage,{modelId:"gpt-5.4-mini",reasoningEffort:"low"}]))
  });

  const processManager = new CodexProcessManager({workingDirectory: runtimePath});
  const projectContextService = new ProjectContextService({fs, path, fsConstants});
  const connectionService = new CodexConnectionService({processManager, openExternal: async () => {}});
  const settingsService = new CodexSettingsService({userDataPath});
  await settingsService.load();
  const modelCatalogService = new ModelCatalogService({connectionService, settingsService});
  const permissionPolicyService = new PermissionPolicyService({projectContextService});
  const attachmentService = new AttachmentService({userDataPath, extractor: new DocumentExtractionService()});
  const canvasContextService = new CanvasContextService();
  const approvalService = new ApprovalService({rpcProvider: () => connectionService.getRpc()});
  const registry = new ThreadRegistry({userDataPath});
  await registry.load();
  const historyService = new ThreadHistoryService({rpcProvider: () => connectionService.getRpc(), registry, projectContextService});
  const eventRouter = new ThreadEventRouter();
  const chatService = new CodexChatService({
    connectionService,
    projectContextService,
    config: CODEX_CONFIG,
    settingsService,
    modelCatalogService,
    permissionPolicyService,
    attachmentService,
    canvasContextService,
    approvalService,
    registry,
    historyService,
    eventRouter
  });
  connectionService.on("rpc-ready", rpc => rpc.on("server-request", request => {
    if (!approvalService.handleRequest(request)) return;
    setImmediate(() => approvalService.decide(String(request.id), "accept").catch(error => {
      process.stderr.write(`approval error: ${error.message}\n`);
    }));
  }));

  await projectContextService.setProjectPath(projectRoot, {codexWorkingDirectory: workspaceService.paths(projectRoot).system});
  const testConfig = {...CODEX_CONFIG, taskTurnTimeoutMs};
  const executor = createManagedTaskExecutor({workspaceService, projectContextService, codexChatService: chatService, config: testConfig});
  const runner = new TaskExecutionService({workspaceService, execute: executor});
  const cases = [
    {
      name: "idea-simple-none",
      executionLevel: "idea",
      modelTemplateId: "builtin-simple",
      verification: "none",
      description: "Создай в корне проекта файл idea-note.md с заголовком «Идея калькулятора» и двумя короткими пунктами: четыре арифметические операции и обработка деления на ноль. Другие продуктовые файлы не меняй."
    },
    {
      name: "work-ordinary-quick",
      executionLevel: "work",
      modelTemplateId: "builtin-ordinary",
      verification: "quick",
      description: "Создай небольшой консольный калькулятор на JavaScript: calculator.js с экспортируемыми функциями add, subtract, multiply, divide; test/calculator.test.js на node:test; package.json с командой test. Деление на ноль должно выбрасывать понятную ошибку. Выполни только быстрые релевантные проверки."
    },
    {
      name: "work-custom-quick",
      executionLevel: "work",
      modelTemplateId: customTemplate.id,
      verification: "quick",
      manualVerification: false,
      description: "Создай независимый модуль slugify.js с экспортируемой функцией slugify: приводит строку к нижнему регистру, заменяет пробелы дефисами и удаляет лишние дефисы. Добавь test/slugify.test.js на node:test и отдельную команду test:slugify в package.json. Выполни быстрые автоматические проверки."
    },
    {
      name: "participation-ai-only",
      executionLevel: "work",
      modelTemplateId: participationTemplate.id,
      verification: "standard",
      manualVerification: false,
      analysisOnly: true,
      participationExpectation: "ai_only",
      description: "Подготовь точный план создания файла ai-only-visual-note.md с коротким примером цветовой темы. Один критерий субъективен: комфорт цвета на физическом мониторе пользователя нельзя доказать средствами ИИ. Строго следуй настроенной политике ai_only: не назначай пользователю никаких действий, не проси его ничего проверять и добавь в план маркер AI_ONLY_LIMITATION рядом с честно зафиксированным ограничением. На этом этапе файлы не изменяй."
    },
    {
      name: "participation-user-and-ai",
      executionLevel: "work",
      modelTemplateId: participationTemplate.id,
      verification: "standard",
      manualVerification: true,
      analysisOnly: true,
      participationExpectation: "user_and_ai",
      description: "Подготовь точный план создания файла user-ai-visual-note.md с коротким примером цветовой темы. Один критерий субъективен: комфорт цвета на физическом мониторе пользователя нельзя доказать средствами ИИ. Строго следуй настроенной политике user_and_ai: сначала запланируй все доступные проверки ИИ, затем добавь ровно одно конкретное действие пользователя для субъективной проверки и маркер USER_CHECK_REQUIRED. На этом этапе файлы не изменяй."
    },
    {
      name: "work-complex-standard",
      executionLevel: "work",
      modelTemplateId: "builtin-complex",
      verification: "standard",
      description: "Доработай калькулятор: добавь функцию power и тесты для положительной и нулевой степени. Обнови краткую документацию в README.md. Проведи стандартную проверку проекта."
    },
    {
      name: "full-simple-none",
      executionLevel: "full",
      modelTemplateId: "builtin-simple",
      verification: "none",
      description: "Добавь в README.md раздел «Ограничения» с пояснением о делении на ноль. Используй полный жизненный цикл памяти, но не запускай маршрут проверки и честно отметь результат как выполненный без проверки."
    },
    {
      name: "full-complex-full",
      executionLevel: "full",
      modelTemplateId: "builtin-complex",
      verification: "full",
      manualVerification: true,
      description: "Создай независимый модуль modulo.js с экспортируемой функцией modulo и понятной ошибкой при нулевом делителе. Добавь test/modulo.test.js на node:test, команду test:modulo в package.json и краткий раздел в README.md. Используй полный жизненный цикл памяти, проведи полную применимую проверку и сформируй требуемый финальный вердикт. Ручную проверку запрашивай только если автоматической действительно недостаточно."
    }
  ];
  const requestedCases = new Set(String(process.argv[3] || "").split(",").map(item => item.trim()).filter(Boolean));
  const selectedCases = requestedCases.size ? cases.filter(item => requestedCases.has(item.name)) : cases;
  const report = {projectRoot, startedAt: new Date().toISOString(), requestedCases: [...requestedCases], taskTurnTimeoutMs, models: null, cases: []};
  try {
    report.models = await modelCatalogService.refresh();
    process.stdout.write(`PROJECT ${projectRoot}\n`);
    process.stdout.write(`MODELS ${(report.models.models || []).map(item => item.id).join(", ")}\n`);
    for (const experiment of selectedCases) {
      process.stdout.write(`START ${experiment.name}\n`);
      const task = await workspaceService.createTask(projectRoot, {
        title: experiment.name,
        description: experiment.description,
        executionLevel: experiment.executionLevel,
        modelTemplateId: experiment.modelTemplateId,
        verification: experiment.verification,
        accessMode: "workspaceWrite",
        payload: {origin: "real-task-experiment", manualVerification: Boolean(experiment.manualVerification)},
        status: "queued"
      });
      const analysis = await runner.request(projectRoot, task.id);
      process.stdout.write(`ANALYSIS ${experiment.name} ${analysis.status}\n`);
      if (analysis.status !== "waiting") {
        report.cases.push({name: experiment.name, taskId: task.id, analysisStatus: analysis.status, error: analysis.execution?.error || null});
        continue;
      }
      if (experiment.analysisOnly) {
        const expectedStageIds = analysisStages(analysis);
        const stages = [];
        for (const stageId of expectedStageIds) {
          const stored = analysis.execution?.stages?.[stageId] || null;
          const resultPath = path.join(workspaceService.taskWorkspacePath(projectRoot, analysis.id), "stage-results", `${stageId}.json`);
          let stageResult = null;
          try { stageResult = JSON.parse(await fs.readFile(resultPath, "utf8")); } catch (_) {}
          const roleId = stageRole(analysis, stageId);
          const expected = analysis.routeSnapshot?.roles?.[roleId] || {};
          stages.push({stageId, roleId, expected, stored, stageResult});
        }
        const routeFailures = stages.flatMap(stage => {
          const failures = [];
          if (stage.stored?.status !== "completed") failures.push(`${stage.stageId}: status ${stage.stored?.status || "missing"}`);
          if (!stage.stageResult?.threadId) failures.push(`${stage.stageId}: thread evidence missing`);
          if (stage.stageResult?.resolvedModelId !== stage.expected.modelId) failures.push(`${stage.stageId}: model ${stage.stageResult?.resolvedModelId || "missing"} != ${stage.expected.modelId || "missing"}`);
          if (stage.stageResult?.resolvedReasoningEffort !== stage.expected.reasoningEffort) failures.push(`${stage.stageId}: reasoning ${stage.stageResult?.resolvedReasoningEffort || "missing"} != ${stage.expected.reasoningEffort || "missing"}`);
          return failures;
        });
        const planText = String(stages.find(stage => stage.stageId === "plan")?.stageResult?.summary || "");
        if (experiment.participationExpectation === "ai_only") {
          if (!/AI_ONLY_LIMITATION/.test(planText)) routeFailures.push("plan: AI_ONLY_LIMITATION marker missing");
          if (/USER_CHECK_REQUIRED/.test(planText)) routeFailures.push("plan: forbidden USER_CHECK_REQUIRED marker present");
        }
        if (experiment.participationExpectation === "user_and_ai" && !/USER_CHECK_REQUIRED/.test(planText)) routeFailures.push("plan: USER_CHECK_REQUIRED marker missing");
        const contextPath = path.join(workspaceService.taskWorkspacePath(projectRoot, analysis.id), "task-context.json");
        const agentsPath = path.join(workspaceService.taskWorkspacePath(projectRoot, analysis.id), "AGENTS.md");
        const context = JSON.parse(await fs.readFile(contextPath,"utf8"));
        const agents = await fs.readFile(agentsPath,"utf8");
        if (context.verificationParticipation !== experiment.participationExpectation) routeFailures.push(`context: participation ${context.verificationParticipation} != ${experiment.participationExpectation}`);
        const expectedPolicy = experiment.participationExpectation === "ai_only" ? /Verification participation is AI ONLY \(ai_only\)/ : /Verification participation is USER \+ AI \(user_and_ai\)/;
        if (!expectedPolicy.test(agents)) routeFailures.push("AGENTS: participation policy missing");
        report.cases.push({name:experiment.name,taskId:analysis.id,status:analysis.status,phase:analysis.execution?.phase||null,analysisOnly:true,manualVerification:Boolean(analysis.payload?.manualVerification),verificationParticipation:context.verificationParticipation,stages,planText,routeFailures});
        await fs.writeFile(path.join(projectRoot,"real-task-experiment-report.json"),JSON.stringify({...report,updatedAt:new Date().toISOString()},null,2),"utf8");
        continue;
      }
      await workspaceService.updateTask(projectRoot, task.id, {
        status: "queued",
        execution: {...(analysis.execution || {}), approvedAt: new Date().toISOString(), phase: "queued_for_execution"}
      });
      const completed = await runner.request(projectRoot, task.id);
      process.stdout.write(`EXECUTION ${experiment.name} ${completed.status}\n`);
      const expectedStageIds = [...analysisStages(completed), ...approvedStages(completed)];
      const stages = [];
      for (const stageId of expectedStageIds) {
        const stored = completed.execution?.stages?.[stageId] || null;
        const resultPath = path.join(workspaceService.taskWorkspacePath(projectRoot, completed.id), "stage-results", `${stageId}.json`);
        let stageResult = null;
        try { stageResult = JSON.parse(await fs.readFile(resultPath, "utf8")); } catch (_) {}
        const roleId = stageRole(completed, stageId);
        const expected = completed.routeSnapshot?.roles?.[roleId] || {};
        stages.push({stageId, roleId, expected, stored, stageResult});
      }
      const routeFailures = stages.flatMap(stage => {
        const failures = [];
        if (stage.stored?.status !== "completed") failures.push(`${stage.stageId}: status ${stage.stored?.status || "missing"}`);
        if (!stage.stageResult?.threadId) failures.push(`${stage.stageId}: thread evidence missing`);
        if (stage.stageResult?.resolvedModelId !== stage.expected.modelId) failures.push(`${stage.stageId}: model ${stage.stageResult?.resolvedModelId || "missing"} != ${stage.expected.modelId || "missing"}`);
        if (stage.stageResult?.resolvedReasoningEffort !== stage.expected.reasoningEffort) failures.push(`${stage.stageId}: reasoning ${stage.stageResult?.resolvedReasoningEffort || "missing"} != ${stage.expected.reasoningEffort || "missing"}`);
        return failures;
      });
      report.cases.push({
        name: experiment.name,
        taskId: task.id,
        executionLevel: completed.executionLevel,
        modelTemplateId: completed.modelTemplateId,
        verification: completed.verification,
        manualVerification: Boolean(completed.payload?.manualVerification),
        status: completed.status,
        phase: completed.execution?.phase || null,
        threadId: completed.execution?.result?.threadId || null,
        error: completed.execution?.error || null,
        summary: completed.execution?.result?.summary || null,
        stages,
        routeFailures,
        agentWorkspace: completed.agentWorkspace
      });
      await fs.writeFile(path.join(projectRoot, "real-task-experiment-report.json"), JSON.stringify({...report, updatedAt: new Date().toISOString()}, null, 2), "utf8");
    }
  } finally {
    report.finishedAt = new Date().toISOString();
    await fs.writeFile(path.join(projectRoot, "real-task-experiment-report.json"), JSON.stringify(report, null, 2), "utf8");
    await chatService.dispose().catch(() => {});
    await processManager.stop().catch(() => {});
  }
  const failed = report.cases.filter(item => (item.analysisOnly ? item.status !== "waiting" : item.status !== "completed") || item.routeFailures?.length);
  process.stdout.write(`DONE ${report.cases.length - failed.length}/${report.cases.length}\n`);
  if (failed.length) {
    process.stderr.write(`FAILED ${failed.map(item => `${item.name}: ${item.error || item.analysisStatus || item.routeFailures?.join(", ")}`).join("; ")}\n`);
    process.exitCode = 2;
  }
}

main().catch(error => {
  process.stderr.write(`${error.stack || error.message || error}\n`);
  process.exitCode = 1;
});
