const test = require("node:test");
const assert = require("node:assert/strict");
const {TaskExecutionService} = require("./task-execution-service");
function fakeWorkspace(initial) { const tasks = new Map(initial.map(task => [task.id, {...task}])); return {async findTask(_root, id) { const task = tasks.get(id); return task ? JSON.parse(JSON.stringify(task)) : null; }, async updateTask(_root, id, patch) { const task = tasks.get(id); Object.assign(task, patch, {updatedAt: new Date().toISOString()}); return JSON.parse(JSON.stringify(task)); }}; }
test("complex task waits for explicit approval after analysis", async () => { const runner = new TaskExecutionService({workspaceService: fakeWorkspace([{id: "one", status: "queued", execution: {}}]), execute: async () => ({summary: "plan"})}); const result = await runner.request("C:/project", "one"); assert.equal(result.status, "waiting"); assert.equal(result.execution.phase, "awaiting_user_confirmation"); assert.equal(runner.hasActive(), false); });
test("approved task completes only after its second execution", async () => { const runner = new TaskExecutionService({workspaceService: fakeWorkspace([{id: "two", status: "waiting", execution: {approvedAt: "2026-01-01T00:00:00.000Z"}}]), execute: async () => ({summary: "done"})}); const result = await runner.request("C:/project", "two"); assert.equal(result.status, "completed"); assert.equal(result.execution.phase, "completed"); });
test("failed approved task can be retried and completed", async () => { const runner = new TaskExecutionService({workspaceService: fakeWorkspace([{id: "three", status: "failed", execution: {approvedAt: "2026-01-01T00:00:00.000Z", error: "timeout"}}]), execute: async () => ({summary: "done after retry"})}); const result = await runner.request("C:/project", "three"); assert.equal(result.status, "completed"); assert.equal(result.execution.phase, "completed"); assert.equal(result.execution.attempts, 1); assert.equal(result.execution.error, null); });
test("approved task is not falsely completed when its managed workflow is incomplete", async () => { const runner = new TaskExecutionService({workspaceService: fakeWorkspace([{id: "four", status: "waiting", execution: {approvedAt: "2026-01-01T00:00:00.000Z"}}]), execute: async () => ({completed: false, error: "final verdict is missing", summary: "blocked"})}); const result = await runner.request("C:/project", "four"); assert.equal(result.status, "failed"); assert.equal(result.execution.phase, "incomplete"); assert.equal(result.execution.error, "final verdict is missing"); });
test("pausing a running task aborts its real executor and persists paused state", async () => {
  const workspace = fakeWorkspace([{id: "pause-me", status: "queued", execution: {}}]);
  const runner = new TaskExecutionService({
    workspaceService: workspace,
    execute: ({signal}) => new Promise((resolve, reject) => signal.addEventListener("abort", () => reject(new Error("interrupted")), {once: true}))
  });
  const request = runner.request("C:/project", "pause-me");
  await new Promise(resolve => setImmediate(resolve));
  await runner.pause("C:/project", "pause-me");
  const result = await request;
  assert.equal(result.status, "paused");
  assert.equal(result.execution.phase, "paused");
  assert.equal(runner.hasActive(), false);
});
test("stopping a queued task records an interrupted state without executing it", async () => {
  const workspace = fakeWorkspace([{id: "stop-me", status: "queued", execution: {}}]);
  let executions = 0;
  const runner = new TaskExecutionService({workspaceService: workspace, execute: async () => { executions++; }});
  const result = await runner.stop("C:/project", "stop-me");
  assert.equal(result.status, "interrupted");
  assert.equal(result.execution.phase, "interrupted");
  assert.equal(executions, 0);
});
test("closing the application stops the active task, persists interruption, and does not start the queue", async () => {
  const workspace=fakeWorkspace([{id:"active",status:"queued",execution:{}},{id:"next",status:"queued",execution:{}}]);
  workspace.listTasks=async()=>[await workspace.findTask("C:/project","next")];
  let executions=0;
  const runner=new TaskExecutionService({workspaceService:workspace,execute:({signal})=>{executions++;return new Promise((resolve,reject)=>signal.addEventListener("abort",()=>reject(new Error("application closed")),{once:true}));}});
  const request=runner.request("C:/project","active");
  await new Promise(resolve=>setImmediate(resolve));
  await runner.shutdown();
  const result=await request;
  assert.equal(result.status,"interrupted");
  assert.equal(result.execution.phase,"interrupted");
  assert.equal(runner.hasActive(),false);
  assert.equal(executions,1);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(executions,1);
  await assert.rejects(runner.request("C:/project","next"),/shutting down/i);
});
