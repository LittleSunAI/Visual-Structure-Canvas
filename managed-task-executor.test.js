const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const {createManagedTaskExecutor} = require("./managed-task-executor");

function fixture({approved = false, receiptResult = null, verification = "none", manualVerification = false} = {}) {
  const projectRoot = "C:\\project";
  const requests = [];
  let receiptCleared = false;
  const workspaceService = {
    paths: () => ({system: path.join(projectRoot, "Система памяти и управления")}),
    taskWorkspacePath: (_root, id) => path.join(projectRoot, "Система памяти и управления", ".visual-structure-canvas", "task-workspaces", id),
    ensureInternalTaskForExecution: async (_root, _id) => task,
    clearExecutionReceipt: async () => { receiptCleared = true; },
    writeTaskStageResult: async () => {},
    readExecutionReceipt: async () => receiptResult,
    managedWorkflowCompletion: async (_root, id) => ({completed: true, taskId: id, finalVerdict: "PASSED"}),
    finalizeInternalTask: async () => null
  };
  const execute = createManagedTaskExecutor({
    workspaceService,
    projectContextService: {getContext: () => ({currentProjectDirectory: projectRoot})},
    codexChatService: {
      waitForProjectContext: async () => {},
      sendTaskMessage: async (payload, options) => {
        requests.push({payload, options});
        return {threadId: `thread-${requests.length}`, modelId: options.modelId, reasoningEffort: options.reasoningEffort, messages: [{role: "assistant", text: "Готово"}]};
      }
    },
    config: {taskTurnTimeoutMs: 1000}
  });
  const task = {
    id: "task-1",
    internalTaskId: "TASK-007",
    title: "Тест",
    description: "Проверить маршрут",
    executionLevel: "full",
    modelTemplateId: "custom:test",
    verification,
    payload: {manualVerification},
    routeSnapshot: {
      roles: {
        task_intake: {modelId: "intake-model", reasoningEffort: "medium"},
        context_analysis: {modelId: "context-model", reasoningEffort: "low"},
        requirements_analysis: {modelId: "analysis-model", reasoningEffort: "xhigh"},
        change_planning: {modelId: "plan-model", reasoningEffort: "high"},
        complex_implementation: {modelId: "implementation-model", reasoningEffort: "high"},
        test_analysis: {modelId: "quick-review-model", reasoningEffort: "medium"},
        technical_review: {modelId: "review-model", reasoningEffort: "high"},
        adversarial_review: {modelId: "full-review-model", reasoningEffort: "xhigh"},
        final_verification: {modelId: "final-model", reasoningEffort: "xhigh"}
      }
    },
    execution: approved ? {approvedAt: new Date().toISOString()} : {}
  };
  return {
    projectRoot,
    task,
    execute,
    requests: () => requests,
    receiptCleared: () => receiptCleared
  };
}

test("managed analysis uses task cwd and selected route without coupling verification", async () => {
  const setup = fixture({approved: false, verification: "none"});
  const result = await setup.execute({projectRoot: setup.projectRoot, task: setup.task});
  assert.equal(result.completed, true);
  assert.deepEqual(setup.requests().map(request => request.options.modelId), ["intake-model", "context-model", "analysis-model", "plan-model"]);
  assert.deepEqual(setup.requests().map(request => request.options.reasoningEffort), ["medium", "low", "xhigh", "high"]);
  assert.match(setup.requests()[0].options.workingDirectory, /task-workspaces[\\/]task-1$/);
  assert.match(setup.requests()[0].payload.text, /Уровень проверки: none/);
  assert.match(setup.requests()[0].payload.text, /Проверка отключена/);
  assert.match(setup.requests()[0].payload.text, /Official internal lifecycle ID: TASK-007/);
  assert.equal(result.threadIds.length, 4);
  assert.equal(setup.receiptCleared(), false);
});

test("managed verification requests user participation only when explicitly enabled", async () => {
  const automatic = fixture({approved: false, verification: "standard", manualVerification: false});
  await automatic.execute({projectRoot: automatic.projectRoot, task: automatic.task});
  assert.match(automatic.requests()[0].payload.text, /Участие в проверке: ТОЛЬКО ИИ \(ai_only\)/);
  assert.match(automatic.requests()[0].payload.text, /автоматическими, кодовыми и визуальными средствами/);
  assert.match(automatic.requests()[0].payload.text, /Запрещено добавлять пользователю действие, просьбу, чек-лист или шаг проверки/);

  const assisted = fixture({approved: false, verification: "standard", manualVerification: true});
  await assisted.execute({projectRoot: assisted.projectRoot, task: assisted.task});
  assert.match(assisted.requests()[0].payload.text, /Участие в проверке: ПОЛЬЗОВАТЕЛЬ \+ ИИ \(user_and_ai\)/);
  assert.match(assisted.requests()[0].payload.text, /Не заменяй доступную автоматическую проверку просьбой к пользователю/);
});

test("approved execution cannot complete without a valid machine receipt", async () => {
  const setup = fixture({
    approved: true,
    receiptResult: {valid: false, reason: "Codex did not write receipts/execution-result.json."}
  });
  const result = await setup.execute({projectRoot: setup.projectRoot, task: setup.task});
  assert.equal(result.completed, false);
  assert.match(result.error, /did not write/);
  assert.equal(setup.receiptCleared(), true);
  assert.deepEqual(setup.requests().map(request => request.options.modelId), ["implementation-model", "final-model"]);
});

test("approved execution propagates a blocked receipt", async () => {
  const setup = fixture({
    approved: true,
    receiptResult: {
      valid: true,
      status: "blocked",
      receipt: {summary: "Required input is missing.", changedFiles: [], checks: []}
    }
  });
  const result = await setup.execute({projectRoot: setup.projectRoot, task: setup.task});
  assert.equal(result.completed, false);
  assert.equal(result.error, "Required input is missing.");
});

test("approved non-full verification completes from a valid receipt", async () => {
  const setup = fixture({
    approved: true,
    verification: "quick",
    receiptResult: {
      valid: true,
      status: "completed",
      receipt: {summary: "Done.", changedFiles: ["calculator.js"], checks: [{name: "node test", status: "passed"}]}
    }
  });
  const result = await setup.execute({projectRoot: setup.projectRoot, task: setup.task});
  assert.equal(result.completed, true);
  assert.equal(result.executionReceipt.status, "completed");
});
