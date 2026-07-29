const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const {TaskProjectionService} = require("./task-projection-service");

test("builds an adult task projection from stored task, route, memory, and receipt", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "task-projection-"));
  const workspace = path.join(root, "workspace", "task-1");
  await fs.mkdir(path.join(workspace, "receipts"), {recursive: true});
  await fs.writeFile(path.join(workspace, "task-context.json"), "{}", "utf8");
  await fs.writeFile(path.join(workspace, "agent-route.json"), "{}", "utf8");
  await fs.writeFile(path.join(workspace, "AGENTS.md"), "# Task", "utf8");
  await fs.writeFile(path.join(workspace, "receipts", "execution-result.json"), JSON.stringify({status: "completed", checks: [{name: "test", status: "passed", actor:"ai", command:"node --test"}]}), "utf8");
  await fs.mkdir(path.join(root,"system","docs","tasks","completed","TASK-101"),{recursive:true});
  await fs.writeFile(path.join(root,"system","docs","tasks","completed","TASK-101","final-verdict.json"),JSON.stringify({verdict:"PASSED",checks:[{name:"Final evidence",status:"passed",actor:"ai"}]}),"utf8");
  const task = {
    id: "task-1", title: "Calculator", description: "Create it", status: "completed", priority: "high",
    executionLevel: "full", verification: "standard", modelTemplateId: "builtin-complex",
    routeSnapshot: {roles: {
      task_intake: {modelId: "analysis", reasoningEffort: "high"},
      complex_implementation: {modelId: "implementation", reasoningEffort: "xhigh"},
      final_verification: {modelId: "review", reasoningEffort: "high"}
    }},
    execution: {attempts: 2, phase: "completed", startedAt: "2026-01-01T00:00:00.000Z", finishedAt: "2026-01-01T00:01:00.000Z", usage: {inputTokens: 10, outputTokens: 5, totalTokens: 15}, result: {summary: "Done"}},
    internalTaskId:"TASK-101",internalTaskPath:"docs/tasks/completed/TASK-101",capsuleIds: ["node-1"], attachments: [], events: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:01:00.000Z"
  };
  const workspaceService = {
    listTasks: async () => [task],
    findTask: async () => task,
    getDispatcherSettings: async () => ({queuePaused: false}),
    taskWorkspacePath: () => workspace,
    readTaskPlan: async () => ({schemaVersion:2,revision:3,status:"completed",steps:[{id:"one",title:"Implement",status:"completed"}]}),
    readTaskEvents: async () => [{id: "e1", at: task.updatedAt, type: "task.completed", taskId: task.id}],
    paths: () => ({system: path.join(root, "system")})
  };
  const projection = new TaskProjectionService({workspaceService});
  const overview = await projection.overview(root, {active: []});
  assert.equal(overview.tasks[0].modelId, "implementation");
  assert.equal(overview.usage.totalTokens, 15);
  const detail = await projection.detail(root, task.id, {active: []});
  assert.equal(detail.process.stages.length, 8);
  assert.equal(detail.process.stages.find(stage => stage.id === "execution").modelId, "implementation");
  assert.equal(detail.verification.checks[0].status, "passed");
  assert.equal(detail.plan.progress.percent, 100);
  assert.equal(detail.checks.passed, 2);
  assert.equal(detail.checks.items.some(item=>item.title==="Final evidence"),true);
  assert.equal(detail.result.verdict.verdict,"PASSED");
  assert.equal(detail.workspace.path, workspace);
  assert.equal(detail.models.find(item => item.stageId === "execution").editable, false);
  assert.equal(detail.memory.some(item => item.title === "Правила AGENTS"), true);
  assert.equal(detail.result.summary, "Done");
  await fs.rm(root, {recursive: true, force: true});
});

test("does not invent token totals when Codex did not report usage", async () => {
  const task = {id: "one", title: "One", description: "", status: "queued", executionLevel: "idea", verification: "none", execution: {}, events: []};
  const workspaceService = {
    listTasks: async () => [task],
    getDispatcherSettings: async () => ({queuePaused: false})
  };
  const projection = new TaskProjectionService({workspaceService});
  const overview = await projection.overview("C:\\project", {active: []});
  assert.equal(overview.usage, null);
  assert.equal(overview.tasks[0].usage, null);
});

test("builds large overviews without looking up the same task again for its plan", async () => {
  const tasks=Array.from({length:120},(_,index)=>({id:`task-${index}`,title:`Task ${index}`,description:"",status:"queued",executionLevel:"work",verification:"standard",execution:{},events:[]}));
  let directPlanReads=0,legacyLookups=0;
  const workspaceService={
    listTasks:async()=>tasks,
    getDispatcherSettings:async()=>({queuePaused:false}),
    taskWorkspacePath:(_root,id)=>`C:\\missing\\${id}`,
    readTaskPlanForTask:async(_root,task)=>{directPlanReads++;return {schemaVersion:2,taskId:task.id,steps:[]};},
    readTaskPlan:async()=>{legacyLookups++;return {steps:[]};}
  };
  const overview=await new TaskProjectionService({workspaceService}).overview("C:\\project",{active:[]});
  assert.equal(overview.tasks.length,120);
  assert.equal(directPlanReads,120);
  assert.equal(legacyLookups,0);
});

test("idea task waiting after analysis advances to execution instead of a nonexistent approval stage", async () => {
  const task = {
    id: "idea", title: "Idea", description: "", status: "waiting", executionLevel: "idea", verification: "none",
    execution: {phase: "awaiting_user_confirmation", stages: {analysis: {status: "completed"}}}, events: []
  };
  const workspaceService = {
    findTask: async () => task,
    taskWorkspacePath: () => "C:\\missing",
    readTaskEvents: async () => [],
    paths: () => ({system: "C:\\missing\\system"})
  };
  const projection = new TaskProjectionService({workspaceService});
  const detail = await projection.detail("C:\\project", "idea", {active: []});
  assert.equal(detail.process.activeStageId, "execution");
  assert.equal(detail.process.stages.find(stage => stage.id === "intake").status, "completed");
  assert.equal(detail.process.stages.find(stage => stage.id === "execution").status, "pending");
});

test("idea verification remains independent and adds its real stage when enabled", async () => {
  const task = {
    id: "idea-verified", title: "Idea", description: "", status: "queued", executionLevel: "idea", verification: "quick",
    routeSnapshot: {roles: {task_intake:{modelId:"luna"},requirements_analysis:{modelId:"terra"},mechanical_implementation:{modelId:"luna"},test_analysis:{modelId:"terra"},final_verification:{modelId:"terra"}}},
    execution: {}, events: []
  };
  const workspaceService = {findTask:async()=>task,taskWorkspacePath:()=>"C:\\missing",readTaskEvents:async()=>[],paths:()=>({system:"C:\\missing\\system"})};
  const detail = await new TaskProjectionService({workspaceService}).detail("C:\\project", task.id, {active:[]});
  assert.deepEqual(detail.process.stages.map(stage => stage.id), ["intake", "analysis", "execution", "verification", "finalize"]);
  assert.equal(detail.process.stages.find(stage => stage.id === "verification").modelId, "terra");
});

test("projects a tracked LLM request as one real stage with its own progress",async()=>{
  const task={id:"llm-one",title:"Расшифровка",description:"Описать файлы",action:"llm",status:"running",executionLevel:"idea",verification:"none",modelId:"cheap-model",reasoningEffort:"low",payload:{operationType:"code-map-description",operationLabel:"Расшифровка файлов и папок",source:"code-map"},routeSnapshot:{roles:{mechanical_implementation:{modelId:"unrelated-template-model",reasoningEffort:"xhigh"}}},execution:{phase:"execution",startedAt:"2026-01-01T00:00:00.000Z",progress:{total:10,completed:4,percent:40,current:"src/a.js"},stages:{execution:{status:"running",modelId:"cheap-model",reasoningEffort:"low",summary:"Сейчас: src/a.js"}}},events:[]};
  const workspaceService={listTasks:async()=>[task],findTask:async()=>task,getDispatcherSettings:async()=>({queuePaused:false}),taskWorkspacePath:()=>"C:\\missing",readTaskPlan:async()=>({steps:[]}),readTaskEvents:async()=>[],paths:()=>({system:"C:\\missing\\system"})};
  const projection=new TaskProjectionService({workspaceService}),overview=await projection.overview("C:\\project",{active:[]}),detail=await projection.detail("C:\\project",task.id,{active:[]});
  assert.equal(overview.tasks[0].action,"llm");assert.equal(overview.tasks[0].modelId,"cheap-model");assert.equal(overview.tasks[0].reasoningEffort,"low");assert.equal(overview.tasks[0].progress.percent,40);assert.equal(overview.dispatcher.active[0].taskId,task.id);
  assert.deepEqual(detail.process.stages.map(stage=>stage.id),["execution"]);assert.equal(detail.process.stages[0].title,"Расшифровка файлов и папок");assert.equal(detail.process.stages[0].modelId,"cheap-model");
});
