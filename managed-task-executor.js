const fs = require("fs/promises");
const path = require("path");

const STAGE_TITLES = Object.freeze({
  intake: "Приём задачи",
  context: "Сбор контекста",
  analysis: "Анализ требований",
  plan: "Планирование",
  execution: "Выполнение",
  verification: "Проверка и ревью",
  finalize: "Финальный контроль"
});

function timestamp() { return new Date().toISOString(); }

function stageRole(task, stageId) {
  if (stageId === "intake") return "task_intake";
  if (stageId === "context") return "context_analysis";
  if (stageId === "analysis") return "requirements_analysis";
  if (stageId === "plan") return "change_planning";
  if (stageId === "execution") {
    if (task.executionLevel === "idea") return "mechanical_implementation";
    if (task.executionLevel === "full") return "complex_implementation";
    return "standard_implementation";
  }
  if (stageId === "verification") {
    if (task.verification === "quick") return "test_analysis";
    if (task.verification === "full") return "adversarial_review";
    return "technical_review";
  }
  return "final_verification";
}

function analysisStages(task) {
  return task.executionLevel === "idea"
    ? ["intake", "analysis"]
    : ["intake", "context", "analysis", "plan"];
}

function approvedStages(task) {
  return ["execution", ...(task.verification === "none" ? [] : ["verification"]), "finalize"];
}

function aggregateUsage(stages) {
  const values = Object.values(stages || {}).map(stage => stage?.usage).filter(Boolean);
  if (!values.length) return null;
  return values.reduce((total, usage) => ({
    inputTokens: total.inputTokens + Number(usage.inputTokens || 0),
    outputTokens: total.outputTokens + Number(usage.outputTokens || 0),
    totalTokens: total.totalTokens + Number(usage.totalTokens || 0)
  }), {inputTokens: 0, outputTokens: 0, totalTokens: 0});
}

async function writeJsonAtomic(file, value) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temporary = `${file}.${process.pid}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(value, null, 2), "utf8");
  await fs.rename(temporary, file);
}

function verificationPolicy(task) {
  if (task.verification === "none") return "Проверка отключена: не запускай проверки и не добавляй ручные шаги.";
  if (task.payload?.manualVerification) {
    return "Участие в проверке: ПОЛЬЗОВАТЕЛЬ + ИИ (user_and_ai). Сначала выполни все доступные автоматические, кодовые и визуальные проверки самостоятельно. Проси пользователя выполнить одну конкретную проверку только если существенный результат невозможно надёжно подтвердить средствами ИИ; укажи действие и ожидаемый наблюдаемый результат. Не заменяй доступную автоматическую проверку просьбой к пользователю.";
  }
  return "Участие в проверке: ТОЛЬКО ИИ (ai_only). Все проверки выполняет ИИ доступными автоматическими, кодовыми и визуальными средствами. Запрещено добавлять пользователю действие, просьбу, чек-лист или шаг проверки. Если проверка недоступна ИИ, обозначь это как ограничение без просьбы к пользователю.";
}

function stageInstruction(stageId, task, taskWorkspace) {
  const receipt = path.join(taskWorkspace, "receipts", "execution-result.json");
  if (stageId === "intake") return [
    "Уточни фактическую цель задачи, ожидаемый результат, ограничения и критерии готовности.",
    "Не исследуй весь проект без необходимости и не меняй никакие файлы. Верни краткий структурированный итог для следующего этапа."
  ];
  if (stageId === "context") return [
    "Прочитай результаты предыдущих этапов из stage-results, правила проекта и только релевантные части проекта.",
    "Определи нужные файлы, зависимости, действующие ограничения и недостающий контекст. Ничего не изменяй."
  ];
  if (stageId === "analysis") return [
    "Сведи постановку задачи и доступный контекст. Проверь противоречия, риски, границы изменений и проверяемые критерии результата.",
    "Не планируй лишнюю работу и не меняй файлы. Сформируй вывод, на котором можно строить точный план."
  ];
  if (stageId === "plan") return [
    "Подготовь конкретный план реализации: решение, затрагиваемые файлы, порядок действий, риски и проверки.",
    "Это последний read-only этап перед подтверждением пользователя. Не меняй файлы и не начинай реализацию."
  ];
  if (stageId === "execution") return [
    "Пользователь подтвердил выполнение. Прочитай stage-results и реализуй утверждённый план, не повторяя полный анализ.",
    `Перед завершением атомарно запиши предварительную квитанцию ${receipt}: schemaVersion 1, taskCardId, internalTaskId, status, changedFiles, checks и summary. При блокировке также обязательно запиши квитанцию.`
  ];
  if (stageId === "verification") return [
    `Проверь уже выполненную работу на уровне ${task.verification}. Не расширяй задачу и не изменяй продуктовый код: при дефекте зафиксируй его как блокировку.`,
    `Запусти применимые проверки, сохрани предусмотренные системой доказательства и обнови ${receipt}, добавив реальные checks и честный status. Соблюдай политику участия: ${task.payload?.manualVerification ? "user_and_ai — пользовательский шаг допустим только при доказанной невозможности проверки средствами ИИ" : "ai_only — пользовательские шаги полностью запрещены"}.`
  ];
  return [
    "Проведи финальный контроль уже выполненной работы: сопоставь задачу, результаты этапов, изменённые файлы, проверки и квитанции.",
    task.payload?.manualVerification
      ? "Проверь, что просьба к пользователю присутствует только при реальной невозможности проверки средствами ИИ и сформулирована как одно конкретное действие."
      : "Проверь, что план, checks, квитанции и итог не содержат просьб или действий для пользователя. При их наличии не повторяй просьбу: обозначь нарушение политики ai_only.",
    task.verification === "full"
      ? `Убедись, что официальный ${task.internalTaskId || "TASK-NNN"} имеет допустимый final verdict. При отсутствии или провале не объявляй задачу завершённой и обнови ${receipt} честным статусом.`
      : `Не требуй full-verdict для уровня ${task.verification}. Проверь целостность ${receipt} и дай короткий итог без новых изменений продукта.`
  ];
}

function buildStagePrompt({task, stageId, roleId, projectRoot, systemRoot, taskWorkspace}) {
  return [
    `Задача из Центра управления: ${task.title}`,
    task.description,
    `Текущий этап: ${STAGE_TITLES[stageId]} (${stageId}). Логическая роль: ${roleId}. Выполни только этот этап; не имитируй остальные роли в этом ответе.`,
    `Уровень выполнения: ${task.executionLevel || "work"}. Шаблон моделей: ${task.modelTemplateId || "builtin-ordinary"}. Уровень проверки: ${task.verification || "standard"}.`,
    verificationPolicy(task),
    `Task Center card ID: ${task.id}. Official internal lifecycle ID: ${task.internalTaskId || "none for idea level"}. Никогда не передавай ID карточки скриптам, которым нужен TASK-NNN.`,
    `Корень продукта: ${projectRoot}. Базовая система памяти: ${systemRoot}.`,
    `Рабочая папка задачи: ${taskWorkspace}. Прочитай AGENTS.md, task-context.json, agent-route.json и доступные результаты в stage-results.`,
    ...stageInstruction(stageId, task, taskWorkspace),
    "В ответе кратко перечисли: что установлено или сделано, важные риски/ограничения и результат именно этого этапа."
  ].filter(Boolean).join("\n\n");
}

function createManagedTaskExecutor({workspaceService, projectContextService, codexChatService, config}) {
  return async function executeManagedTask({projectRoot, task, signal}) {
    const current = projectContextService.getContext().currentProjectDirectory;
    if (current !== projectRoot) throw new Error("Нельзя выполнить задачу другого проекта во время активной сессии.");

    const approved = Boolean(task.execution?.approvedAt);
    if (approved) task = await workspaceService.ensureInternalTaskForExecution(projectRoot, task.id);
    const systemRoot = workspaceService.paths(projectRoot).system;
    const taskWorkspace = workspaceService.taskWorkspacePath(projectRoot, task.id);
    const stageResultsDirectory = path.join(taskWorkspace, "stage-results");
    const stageIds = approved ? approvedStages(task) : analysisStages(task);
    const completedStages = {...(task.execution?.stages || {})};
    const threadIds = [];

    await codexChatService.waitForProjectContext();
    if (approved) await workspaceService.clearExecutionReceipt(projectRoot, task.id);

    const persistStage = async (stageId, patch) => {
      completedStages[stageId] = {...(completedStages[stageId] || {}), ...patch};
      if (!workspaceService.findTask || !workspaceService.updateTask) return;
      const latest = await workspaceService.findTask(projectRoot, task.id);
      if (!latest) return;
      await workspaceService.updateTask(projectRoot, task.id, {
        execution: {...(latest.execution || {}), phase: stageId, stages: {...(latest.execution?.stages || {}), [stageId]: completedStages[stageId]}}
      });
    };

    for (const stageId of stageIds) {
      if (signal?.aborted) throw new Error(String(signal.reason || "Task execution was stopped."));
      const roleId = stageRole(task, stageId);
      const routeSelection = task.routeSnapshot?.roles?.[roleId] || {};
      const startedAt = timestamp();
      if (stageId === "execution" && workspaceService.setTaskPlanLifecycle) await workspaceService.setTaskPlanLifecycle(projectRoot, task.id, "running");
      await persistStage(stageId, {
        status: "running",
        roleId,
        modelId: routeSelection.modelId || task.modelId || null,
        reasoningEffort: routeSelection.reasoningEffort || task.reasoningEffort || null,
        startedAt,
        finishedAt: null,
        summary: null,
        usage: null,
        error: null
      });

      try {
        const prompt = buildStagePrompt({task, stageId, roleId, projectRoot, systemRoot, taskWorkspace});
        const state = await codexChatService.sendTaskMessage({text: prompt}, {
          modelId: routeSelection.modelId || task.modelId || null,
          reasoningEffort: routeSelection.reasoningEffort || task.reasoningEffort || null,
          accessMode: ["execution", "verification", "finalize"].includes(stageId) ? (task.accessMode || "workspaceWrite") : "readOnly",
          attachments: ["intake", "context"].includes(stageId) ? (task.attachments || []) : [],
          workingDirectory: taskWorkspace,
          turnTimeoutMs: config.taskTurnTimeoutMs,
          signal
        });
        const last = [...(state?.messages || [])].reverse().find(item => item.role === "assistant");
        if (!last || last.streaming || last.stopped) throw new Error(`Codex did not complete stage ${stageId}.`);
        const summary = String(last.text || "").slice(0, 12000);
        const finishedAt = timestamp();
        const stageResult = {
          schemaVersion: 1,
          taskId: task.id,
          stageId,
          stageTitle: STAGE_TITLES[stageId],
          roleId,
          status: "completed",
          requestedModelId: routeSelection.modelId || task.modelId || null,
          requestedReasoningEffort: routeSelection.reasoningEffort || task.reasoningEffort || null,
          resolvedModelId: state?.modelId || routeSelection.modelId || task.modelId || null,
          resolvedReasoningEffort: state?.reasoningEffort || routeSelection.reasoningEffort || task.reasoningEffort || null,
          threadId: state?.threadId || null,
          startedAt,
          finishedAt,
          usage: state?.usage || null,
          summary
        };
        if (workspaceService.writeTaskStageResult) await workspaceService.writeTaskStageResult(projectRoot, task.id, stageId, stageResult);
        else {
          await writeJsonAtomic(path.join(stageResultsDirectory, `${stageId}.json`), stageResult);
          if (stageId === "plan") await writeJsonAtomic(path.join(taskWorkspace, "plan.json"), stageResult);
        }
        if (state?.threadId) threadIds.push({stageId, roleId, threadId: state.threadId});
        await persistStage(stageId, {
          status: "completed",
          roleId,
          modelId: stageResult.resolvedModelId,
          reasoningEffort: stageResult.resolvedReasoningEffort,
          threadId: state?.threadId || null,
          startedAt,
          finishedAt,
          summary,
          usage: state?.usage || null,
          error: null
        });
      } catch (error) {
        if (stageId === "execution" && workspaceService.setTaskPlanLifecycle) await workspaceService.setTaskPlanLifecycle(projectRoot, task.id, "failed").catch(() => {});
        await persistStage(stageId, {status: "failed", finishedAt: timestamp(), error: String(error?.message || error)});
        throw error;
      }
    }

    const usage = aggregateUsage(completedStages);
    const lastStage = completedStages[stageIds.at(-1)] || {};
    if (!approved) {
      return {phase: "analysis", completed: true, threadId: lastStage.threadId || null, threadIds, summary: lastStage.summary || null, usage, stages: completedStages};
    }

    const receiptResult = await workspaceService.readExecutionReceipt(projectRoot, task);
    if (!receiptResult.valid || receiptResult.status !== "completed") {
      if (workspaceService.setTaskPlanLifecycle) await workspaceService.setTaskPlanLifecycle(projectRoot, task.id, "blocked").catch(() => {});
      const detail = receiptResult.valid ? String(receiptResult.receipt?.summary || "").trim() : receiptResult.reason;
      const lifecycleClose = await workspaceService.finalizeInternalTask(projectRoot, task, {verified: false});
      return {
        phase: "execution",
        completed: false,
        error: detail || `Codex reported ${receiptResult.status || "invalid"} execution.`,
        threadId: lastStage.threadId || null,
        threadIds,
        summary: lastStage.summary || null,
        usage,
        stages: completedStages,
        executionReceipt: receiptResult,
        lifecycleClose
      };
    }

    if (workspaceService.setTaskPlanLifecycle) await workspaceService.setTaskPlanLifecycle(projectRoot, task.id, "completed").catch(() => {});

    if (task.verification !== "full") {
      const lifecycleClose = await workspaceService.finalizeInternalTask(projectRoot, task, {verified: false});
      return {phase: "execution", completed: true, threadId: lastStage.threadId || null, threadIds, summary: lastStage.summary || null, usage, stages: completedStages, executionReceipt: receiptResult, lifecycleClose};
    }

    const managedWorkflow = await workspaceService.managedWorkflowCompletion(projectRoot, task.internalTaskId);
    if (!managedWorkflow.completed) {
      const lifecycleClose = await workspaceService.finalizeInternalTask(projectRoot, task, {verified: false});
      return {phase: "execution", completed: false, error: managedWorkflow.reason, threadId: lastStage.threadId || null, threadIds, summary: lastStage.summary || null, usage, stages: completedStages, executionReceipt: receiptResult, managedWorkflow, lifecycleClose};
    }
    const lifecycleClose = await workspaceService.finalizeInternalTask(projectRoot, task, {verified: true});
    return {phase: "execution", completed: true, threadId: lastStage.threadId || null, threadIds, summary: lastStage.summary || null, usage, stages: completedStages, executionReceipt: receiptResult, managedWorkflow, lifecycleClose};
  };
}

module.exports = {createManagedTaskExecutor, STAGE_TITLES, stageRole, analysisStages, approvedStages};
