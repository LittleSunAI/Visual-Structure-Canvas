const test = require("node:test");
const assert = require("node:assert/strict");
const os = require("os");
const fs = require("fs/promises");
const path = require("path");
const {ProjectWorkspaceService} = require("./project-workspace-service");

async function temp(name) { return fs.mkdtemp(path.join(os.tmpdir(), `${name}-`)); }
test("initializes a clean project without changing its existing files", async t => {
  const root = await temp("vsc-project"), template = await temp("vsc-template");
  t.after(() => fs.rm(root, {recursive: true, force: true})); t.after(() => fs.rm(template, {recursive: true, force: true}));
  await fs.writeFile(path.join(root, "keep.txt"), "keep"); await fs.mkdir(path.join(template, "scripts"), {recursive: true}); await fs.writeFile(path.join(template, "scripts", "control.py"), "# clean template");
  const service = new ProjectWorkspaceService({templatePath: template}); const result = await service.ensure(root);
  assert.equal(await fs.readFile(path.join(root, "keep.txt"), "utf8"), "keep");
  assert.equal(await fs.readFile(path.join(root, "Система памяти и управления", "scripts", "control.py"), "utf8"), "# clean template");
  assert.equal(result.hasProject, false); assert.ok(await fs.stat(path.join(root, "capsules", "documents")));
});
test("migrates legacy canvas, stores tasks, and runs a deterministic rename", async t => {
  const root = await temp("vsc-task"), template = await temp("vsc-template");
  t.after(() => fs.rm(root, {recursive: true, force: true})); t.after(() => fs.rm(template, {recursive: true, force: true}));
  await fs.writeFile(path.join(root, "project.json"), JSON.stringify({version: 1, canvas: {}, nodes: [{id: "cap-1", title: "Старое имя"}], connections: []}));
  const service = new ProjectWorkspaceService({templatePath: template}); const loaded = await service.loadProject(root);
  assert.equal(loaded.migratedLegacy, true); assert.equal(JSON.parse(loaded.projectJson).nodes[0].title, "Старое имя");
  const attachment = path.join(root, "input.txt"); await fs.writeFile(attachment, "immutable input");
  const task = await service.createTask(root, {title: "Переименовать", status: "queued", action: "rename_capsule", payload: {capsuleId: "cap-1", newTitle: "Новое имя"}, profile: "light", verification: "quick", attachments: [{sourcePath: attachment}]});
  assert.equal(task.attachments.length, 1); assert.equal(await fs.readFile(task.attachments[0].snapshotPath, "utf8"), "immutable input");
  const completed = await service.runSafeTask(root, task.id);
  assert.equal(completed.status, "completed"); assert.equal((await service.listTasks(root))[0].status, "completed");
  const saved = JSON.parse(await fs.readFile(path.join(root, "capsules", "project.json"), "utf8")); assert.equal(saved.nodes[0].title, "Новое имя");
});
test("never overwrites an already modified installed system file", async t => {
  const root = await temp("vsc-preserve"), template = await temp("vsc-template");
  t.after(() => fs.rm(root, {recursive: true, force: true})); t.after(() => fs.rm(template, {recursive: true, force: true}));
  await fs.writeFile(path.join(template, "policy.txt"), "template v1"); const service = new ProjectWorkspaceService({templatePath: template}); await service.ensure(root);
  const installed = path.join(root, "Система памяти и управления", "policy.txt"); await fs.writeFile(installed, "user change"); await fs.writeFile(path.join(template, "policy.txt"), "template v2"); await service.ensure(root);
  assert.equal(await fs.readFile(installed, "utf8"), "user change");
});

test("reuses completed project initialization within one application session", async t => {
  const root = await temp("vsc-initialization-cache"), template = await temp("vsc-template");
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  t.after(() => fs.rm(template, {recursive: true, force: true}));
  const service = new ProjectWorkspaceService({templatePath: template});
  const first = await service.ensure(root);
  const second = await service.ensure(root);
  assert.equal(first.copiedSystemFiles, 0);
  assert.equal(second.copiedSystemFiles, 0);
  const events = (await fs.readFile(path.join(first.paths.events, "events.jsonl"), "utf8")).trim().split(/\r?\n/).map(JSON.parse);
  assert.equal(events.filter(event => event.type === "project.initialized").length, 1);
});

test("does not install historical migration archives into a new project", async t => {
  const root = await temp("vsc-clean-template"), template = await temp("vsc-template-archives");
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  t.after(() => fs.rm(template, {recursive: true, force: true}));
  for (const relative of [
    ["docs", "migration-backups", "old", "legacy.txt"],
    ["docs", "codex-migration", "source-evidence", "old.txt"],
    ["artifacts", "test-runs", "old.txt"],
    ["docs", "quality", "keep.txt"]
  ]) {
    const target = path.join(template, ...relative);
    await fs.mkdir(path.dirname(target), {recursive: true});
    await fs.writeFile(target, "test");
  }
  const service = new ProjectWorkspaceService({templatePath: template});
  const result = await service.ensure(root);
  assert.equal(await fs.readFile(path.join(result.paths.system, "docs", "quality", "keep.txt"), "utf8"), "test");
  await assert.rejects(fs.stat(path.join(result.paths.system, "docs", "migration-backups")));
  await assert.rejects(fs.stat(path.join(result.paths.system, "docs", "codex-migration", "source-evidence")));
  await assert.rejects(fs.stat(path.join(result.paths.system, "artifacts", "test-runs")));
});

test("installs the bundled Codex memory system without creating capsule data", async t => {
  const root = await temp("vsc-codex-template");
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const template = path.join(__dirname, "system-template-codex");
  const service = new ProjectWorkspaceService({templatePath: template});
  const result = await service.ensure(root);

  assert.equal(result.hasProject, false);
  assert.ok(result.copiedSystemFiles > 100);
  assert.ok(await fs.stat(path.join(root, "Система памяти и управления", "AGENTS.md")));
  assert.ok(await fs.stat(path.join(root, "Система памяти и управления", "capsule-app.integration.json")));
  assert.ok(await fs.stat(path.join(root, "Система памяти и управления", ".codex", "config.toml")));
  assert.ok(await fs.stat(path.join(root, "Система памяти и управления", ".gitignore")));
  for (const relative of [
    ["docs", "agent-system", "receipts"],
    ["docs", "control-center", "logs"],
    ["docs", "control-center", "pending-changes"],
    ["docs", "control-center", "requests"],
    ["docs", "specs", "archived"],
    ["docs", "specs", "completed"],
    ["docs", "tasks", "archived"],
    ["docs", "tasks", "completed"]
  ]) {
    assert.ok((await fs.stat(path.join(root, "Система памяти и управления", ...relative))).isDirectory());
  }
  const session = JSON.parse(await fs.readFile(path.join(root, "Система памяти и управления", "docs", "agent-system", "current-session.json"), "utf8"));
  assert.equal(session.active_task_id, null);
  assert.equal(session.session_id, null);
  assert.deepEqual(await fs.readdir(path.join(root, "Система памяти и управления", "docs", "tasks", "active")), []);
  await assert.rejects(fs.stat(path.join(root, "capsules", "project.json")));
  await assert.rejects(fs.stat(path.join(root, "Система памяти и управления", ".git")));
  await assert.rejects(fs.stat(path.join(root, "Система памяти и управления", ".agent-system")));
});

test("stores complex chat mode separately for each project", async t => {
  const root = await temp("vsc-managed-mode"), template = await temp("vsc-template");
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  t.after(() => fs.rm(template, {recursive: true, force: true}));
  const service = new ProjectWorkspaceService({templatePath: template});
  const initial = await service.getManagedMode(root);
  assert.equal(initial.enabled, false);
  assert.equal(initial.profile, "normal");
  assert.equal(initial.manualVerification, false);
  const enabled = await service.setManagedMode(root, {enabled: true, profile: "complex", manualVerification: true});
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.profile, "complex");
  assert.equal(enabled.manualVerification, true);
  const persisted = JSON.parse(await fs.readFile(service.paths(root).managedMode, "utf8"));
  assert.equal(persisted.enabled, true);
  assert.equal(persisted.profile, "complex");
  assert.equal(persisted.manualVerification, true);
});

test("keeps execution, model template, and verification independent and creates task AGENTS", async t => {
  const root = await temp("vsc-task-agent"), template = await temp("vsc-template");
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  t.after(() => fs.rm(template, {recursive: true, force: true}));
  await fs.writeFile(path.join(template, "AGENTS.md"), "# Parent rules");
  await fs.writeFile(path.join(template, "CAPSULE-APP-CODEX-CONTEXT-RU.md"), "# Context");
  await fs.writeFile(path.join(template, "capsule-app.integration.json"), "{}");
  const service = new ProjectWorkspaceService({templatePath: template});
  const task = await service.createTask(root, {
    title: "Полная память без проверки",
    executionLevel: "full",
    modelTemplateId: "builtin-simple",
    verification: "none",
    payload: {manualVerification: true},
    status: "queued"
  });
  assert.equal(task.executionLevel, "full");
  assert.equal(task.profile, "complex");
  assert.equal(task.modelTemplateId, "builtin-simple");
  assert.equal(task.verification, "none");
  const workspace = service.taskWorkspacePath(root, task.id);
  const agents = await fs.readFile(path.join(workspace, "AGENTS.md"), "utf8");
  const context = JSON.parse(await fs.readFile(path.join(workspace, "task-context.json"), "utf8"));
  const route = JSON.parse(await fs.readFile(path.join(workspace, "agent-route.json"), "utf8"));
  assert.match(agents, /executed but unverified/);
  assert.match(agents, /\.\.\/\.\.\/\.\.\/AGENTS\.md/);
  assert.equal(context.executionLevel, "full");
  assert.equal(context.verification, "none");
  assert.equal(context.manualVerification, true);
  assert.match(agents, /do not add manual user checks either/);
  assert.equal(route.modelTemplateId, "builtin-simple");
  assert.equal(route.roles.task_intake.modelId, "gpt-5.6-luna");
  for (const folder of ["baseline", "spec", "route", "evidence", "reviews", "receipts"]) {
    assert.ok((await fs.stat(path.join(workspace, folder))).isDirectory());
  }
  await assert.rejects(fs.stat(path.join(workspace, "final-verdict.json")));
});

test("locks automatic-only or ask-when-needed verification into each managed task", async t => {
  const root = await temp("vsc-verification-participation"), template = await temp("vsc-template");
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  t.after(() => fs.rm(template, {recursive: true, force: true}));
  const service = new ProjectWorkspaceService({templatePath: template});
  const automatic = await service.createTask(root, {title:"Automatic evidence",verification:"standard",payload:{manualVerification:false}});
  const assisted = await service.createTask(root, {title:"User-assisted evidence",verification:"standard",payload:{manualVerification:true}});
  const automaticWorkspace = service.taskWorkspacePath(root, automatic.id), assistedWorkspace = service.taskWorkspacePath(root, assisted.id);
  const automaticAgents = await fs.readFile(path.join(automaticWorkspace, "AGENTS.md"), "utf8");
  const assistedAgents = await fs.readFile(path.join(assistedWorkspace, "AGENTS.md"), "utf8");
  const automaticContext = JSON.parse(await fs.readFile(path.join(automaticWorkspace, "task-context.json"), "utf8"));
  const assistedContext = JSON.parse(await fs.readFile(path.join(assistedWorkspace, "task-context.json"), "utf8"));
  assert.equal(automaticContext.manualVerification, false);
  assert.equal(assistedContext.manualVerification, true);
  assert.equal(automaticContext.verificationParticipation, "ai_only");
  assert.equal(assistedContext.verificationParticipation, "user_and_ai");
  assert.match(automaticAgents, /Verification participation is AI ONLY \(ai_only\)/);
  assert.match(automaticAgents, /user actions are forbidden/);
  assert.match(assistedAgents, /Verification participation is USER \+ AI \(user_and_ai\)/);
  assert.match(assistedAgents, /never replace an available AI check/);
});

test("stores a custom role template and snapshots it into a task route", async t => {
  const root = await temp("vsc-custom-route"), template = await temp("vsc-template");
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  t.after(() => fs.rm(template, {recursive: true, force: true}));
  const service = new ProjectWorkspaceService({templatePath: template});
  const custom = await service.saveCustomModelTemplate(root, {
    name: "Разные роли",
    groups: {
      analysis: {modelId: "analysis-model", reasoningEffort: "high"},
      implementation: {modelId: "implementation-model", reasoningEffort: "medium"},
      review: {modelId: "review-model", reasoningEffort: "xhigh"}
    }
  });
  const task = await service.createTask(root, {modelTemplateId: custom.id, executionLevel: "work", verification: "standard"});
  assert.equal(task.routeSnapshot.roles.task_intake.modelId, "analysis-model");
  assert.equal(task.routeSnapshot.roles.context_analysis.modelId, "analysis-model");
  assert.equal(task.routeSnapshot.roles.change_planning.modelId, "implementation-model");
  assert.equal(task.routeSnapshot.roles.standard_implementation.modelId, "implementation-model");
  assert.equal(task.routeSnapshot.roles.technical_review.modelId, "review-model");
  assert.equal(task.routeSnapshot.roles.final_verification.modelId, "review-model");
  const stored = (await service.getModelTemplates(root)).custom.find(item => item.id === custom.id);
  assert.deepEqual(Object.keys(stored.groups), ["intake", "context", "analysis", "plan", "execution", "verification", "finalize"]);
});

test("stores seven independent model stages in a custom template", async t => {
  const root = await temp("vsc-seven-stage-route"), template = await temp("vsc-template");
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  t.after(() => fs.rm(template, {recursive: true, force: true}));
  const service = new ProjectWorkspaceService({templatePath: template});
  const stageIds = ["intake", "context", "analysis", "plan", "execution", "verification", "finalize"];
  const groups = Object.fromEntries(stageIds.map((stageId, index) => [stageId, {modelId: `${stageId}-model`, reasoningEffort: index % 2 ? "high" : "medium"}]));
  const custom = await service.saveCustomModelTemplate(root, {name: "Семь этапов", groups});
  const task = await service.createTask(root, {modelTemplateId: custom.id, executionLevel: "full", verification: "full"});
  assert.equal(task.routeSnapshot.roles.task_intake.modelId, "intake-model");
  assert.equal(task.routeSnapshot.roles.context_analysis.modelId, "context-model");
  assert.equal(task.routeSnapshot.roles.requirements_analysis.modelId, "analysis-model");
  assert.equal(task.routeSnapshot.roles.change_planning.modelId, "plan-model");
  assert.equal(task.routeSnapshot.roles.complex_implementation.modelId, "execution-model");
  assert.equal(task.routeSnapshot.roles.adversarial_review.modelId, "verification-model");
  assert.equal(task.routeSnapshot.roles.final_verification.modelId, "finalize-model");
});

test("reserves an official internal TASK only when approved execution begins", async t => {
  const root = await temp("vsc-internal-task");
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  const service = new ProjectWorkspaceService({templatePath: path.join(__dirname, "system-template-codex")});
  const task = await service.createTask(root, {
    title: "Internal lifecycle reservation",
    executionLevel: "work",
    verification: "none"
  });
  assert.equal(task.internalTaskId, undefined);
  const executingTask = await service.ensureInternalTaskForExecution(root, task.id);
  assert.match(executingTask.internalTaskId, /^TASK-\d{3,}$/);
  const internalTask = path.join(service.paths(root).system, "docs", "tasks", "active", executingTask.internalTaskId);
  assert.ok((await fs.stat(internalTask)).isDirectory());
  const contract = JSON.parse(await fs.readFile(path.join(internalTask, "contract.json"), "utf8"));
  assert.equal(contract.model_execution_override.execution_mode, "current-chat-only");
  assert.equal(contract.execution_level, "work");
  assert.equal(contract.verification_level, "none");
  assert.equal(contract.model_execution_override.roles.standard_implementation.model, "terra");
  const context = JSON.parse(await fs.readFile(path.join(service.taskWorkspacePath(root, task.id), "task-context.json"), "utf8"));
  assert.equal(context.internalTaskId, executingTask.internalTaskId);
  const closed = await service.finalizeInternalTask(root, executingTask, {verified: false});
  assert.equal(closed.destinationState, "archived");
  assert.ok((await fs.stat(path.join(service.paths(root).system, "docs", "tasks", "archived", executingTask.internalTaskId))).isDirectory());
  const session = JSON.parse(await fs.readFile(service.paths(root).systemSession, "utf8"));
  assert.equal(session.active_task_id, null);
});

test("accepts structured execution checks as either a list or a verification object", async t => {
  const root = await temp("vsc-receipt-shape"), template = await temp("vsc-template");
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  t.after(() => fs.rm(template, {recursive: true, force: true}));
  const service = new ProjectWorkspaceService({templatePath: template});
  const task = await service.createTask(root, {executionLevel: "idea", verification: "none"});
  const receiptPath = service.executionReceiptPath(root, task.id);
  await fs.mkdir(path.dirname(receiptPath), {recursive: true});
  await fs.writeFile(receiptPath, JSON.stringify({
    schemaVersion: 1,
    taskCardId: task.id,
    internalTaskId: null,
    status: "completed",
    changedFiles: ["idea-note.md"],
    checks: {verificationLevel: "none", result: "executed_unverified", checksRun: []},
    summary: "Done"
  }));
  const result = await service.readExecutionReceipt(root, task);
  assert.equal(result.valid, true);
  assert.deepEqual(result.normalizedChecks, []);
});

test("stores a structured versioned plan without overwriting the raw planning result", async t => {
  const root = await temp("vsc-versioned-plan"), template = await temp("vsc-template");
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  t.after(() => fs.rm(template, {recursive: true, force: true}));
  const service = new ProjectWorkspaceService({templatePath: template});
  const task = await service.createTask(root, {title:"Версионный план",executionLevel:"work",status:"draft"});
  const raw = {threadId:"thread-plan",summary:"1. Собрать контекст\n2. Реализовать изменение с маркером AI_ONLY_LIMITATION\n3. Запустить тесты"};
  await service.writeTaskStageResult(root,task.id,"plan",raw);
  const workspace=service.taskWorkspacePath(root,task.id),plan=await service.readTaskPlan(root,task.id);
  assert.equal(plan.schemaVersion,2);
  assert.deepEqual(plan.steps.map(step=>step.title),["Собрать контекст","Реализовать изменение с маркером AI_ONLY_LIMITATION","Запустить тесты"]);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(workspace,"stage-results","plan.json"),"utf8")),raw);
  const revised=await service.updateTaskPlan(root,task.id,{revision:plan.revision,steps:[{title:"Новая проверяемая версия",status:"pending"}]});
  assert.equal(revised.revision,plan.revision+1);
  assert.equal(revised.revisions.length,1);
  await assert.rejects(service.updateTaskPlan(root,task.id,{revision:plan.revision,steps:[{title:"Устаревшая правка"}]}),/уже изменился/i);
});

test("reads a legacy raw plan without losing its summary",async t=>{
  const root=await temp("vsc-legacy-plan"),template=await temp("vsc-template");
  t.after(()=>fs.rm(root,{recursive:true,force:true}));t.after(()=>fs.rm(template,{recursive:true,force:true}));
  const service=new ProjectWorkspaceService({templatePath:template}),task=await service.createTask(root,{title:"Старый план",executionLevel:"work"});
  const file=path.join(service.taskWorkspacePath(root,task.id),"plan.json");
  await fs.writeFile(file,JSON.stringify({schemaVersion:1,summary:"1. Старый шаг\n2. Проверить результат",updatedAt:"2026-01-01T00:00:00.000Z"}),"utf8");
  const plan=await service.readTaskPlan(root,task.id);
  assert.equal(plan.source,"legacy");assert.equal(plan.summary.includes("Старый шаг"),true);assert.deepEqual(plan.steps.map(step=>step.title),["Старый шаг","Проверить результат"]);
});

test("allows changing only a future model stage and snapshots the override", async t => {
  const root = await temp("vsc-stage-route"), template = await temp("vsc-template");
  t.after(() => fs.rm(root, {recursive: true, force: true}));
  t.after(() => fs.rm(template, {recursive: true, force: true}));
  const service = new ProjectWorkspaceService({templatePath: template});
  const task = await service.createTask(root,{title:"Маршрут будущего этапа",executionLevel:"work",status:"draft"});
  const changed=await service.updateTaskStageRoute(root,task.id,"verification",{modelId:"gpt-5.6-sol",reasoningEffort:"xhigh"});
  assert.equal(changed.routeOverrides.verification.modelId,"gpt-5.6-sol");
  assert.equal(changed.routeSnapshot.roles.technical_review.modelId,"gpt-5.6-sol");
  await service.updateTask(root,task.id,{execution:{...changed.execution,stages:{verification:{status:"completed"}}}});
  await assert.rejects(service.updateTaskStageRoute(root,task.id,"verification",{modelId:"gpt-5.6-luna",reasoningEffort:"low"}),/завершённого этапа/i);
  await assert.rejects(service.updateTask(root,task.id,{modelTemplateId:"builtin-complex"}),/общий маршрут уже начат/i);
});

test("applies the complete future model route in one revision and preserves completed stages", async t => {
  const root=await temp("vsc-batch-stage-route"),template=await temp("vsc-template");
  t.after(()=>fs.rm(root,{recursive:true,force:true}));t.after(()=>fs.rm(template,{recursive:true,force:true}));
  const service=new ProjectWorkspaceService({templatePath:template});
  const created=await service.createTask(root,{title:"Единое применение моделей",executionLevel:"full",modelTemplateId:"builtin-ordinary",status:"draft"});
  const originalIntake=created.routeSnapshot.roles.task_intake;
  const started=await service.updateTask(root,created.id,{execution:{...created.execution,stages:{...(created.execution?.stages||{}),intake:{status:"completed",modelId:originalIntake.modelId,reasoningEffort:originalIntake.reasoningEffort}}}});
  const oldRevision=started.agentPackRevision;
  const changed=await service.updateTaskStageRoutes(root,created.id,{modelTemplateId:"builtin-complex",routes:[
    {stageId:"plan",modelId:"gpt-5.6-sol",reasoningEffort:"high"},
    {stageId:"execution",modelId:"gpt-5.6-terra",reasoningEffort:"medium"},
    {stageId:"verification",modelId:"gpt-5.6-sol",reasoningEffort:"xhigh"}
  ]});
  assert.equal(changed.modelTemplateId,"builtin-complex");
  assert.equal(changed.agentPackRevision,oldRevision+1);
  assert.equal(changed.routeSnapshot.roles.task_intake.modelId,originalIntake.modelId);
  assert.equal(changed.routeSnapshot.roles.change_planning.modelId,"gpt-5.6-sol");
  assert.equal(changed.routeSnapshot.roles.complex_implementation.modelId,"gpt-5.6-terra");
  assert.equal(changed.routeSnapshot.roles.adversarial_review.reasoningEffort,"xhigh");
  const workspace=service.taskWorkspacePath(root,created.id);
  const storedRoute=JSON.parse(await fs.readFile(path.join(workspace,"agent-route.json"),"utf8"));
  const manifest=JSON.parse(await fs.readFile(path.join(workspace,"agent-pack.manifest.json"),"utf8"));
  assert.equal(storedRoute.roles.change_planning.modelId,"gpt-5.6-sol");
  assert.equal(manifest.revision,oldRevision+1);
  assert.match(await fs.readFile(path.join(workspace,"AGENTS.md"),"utf8"),/Model template: builtin-complex/);
  await assert.rejects(service.updateTaskStageRoutes(root,created.id,{routes:[{stageId:"intake",modelId:"gpt-5.6-sol",reasoningEffort:"xhigh"}]}),/уже запущен или завершён/i);
});
