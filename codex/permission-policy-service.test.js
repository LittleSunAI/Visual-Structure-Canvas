const test = require("node:test");
const assert = require("node:assert/strict");
const {PermissionPolicyService} = require("./permission-policy-service");

test("runs Codex from the managed control plane while allowing the full project", () => {
  const context = {currentProjectDirectory: "C:\\project", codexWorkingDirectory: "C:\\project\\memory-system"};
  const service = new PermissionPolicyService({projectContextService: {getContext: () => context}});
  const policy = service.build("workspaceWrite");
  assert.equal(policy.cwd, context.codexWorkingDirectory);
  assert.deepEqual(policy.sandboxPolicy.writableRoots, [context.currentProjectDirectory]);
  assert.match(policy.developerInstructions, /managed control plane/);
});

test("analysis uses the same managed cwd in read-only mode", () => {
  const context = {currentProjectDirectory: "C:\\project", codexWorkingDirectory: "C:\\project\\memory-system"};
  const service = new PermissionPolicyService({projectContextService: {getContext: () => context}});
  const policy = service.build("readOnly");
  assert.equal(policy.cwd, context.codexWorkingDirectory);
  assert.equal(policy.sandboxPolicy.type, "readOnly");
});

test("task execution can use an isolated cwd without mutating project context", () => {
  const context = {currentProjectDirectory: "C:\\project", codexWorkingDirectory: "C:\\project\\memory-system"};
  const service = new PermissionPolicyService({projectContextService: {getContext: () => context}});
  const policy = service.build("workspaceWrite", {cwd: "C:\\project\\memory-system\\.visual-structure-canvas\\task-workspaces\\task-1"});
  assert.equal(policy.cwd, "C:\\project\\memory-system\\.visual-structure-canvas\\task-workspaces\\task-1");
  assert.equal(context.codexWorkingDirectory, "C:\\project\\memory-system");
});

test("task cwd cannot escape the selected project", () => {
  const context = {currentProjectDirectory: "C:\\project", codexWorkingDirectory: "C:\\project\\memory-system"};
  const service = new PermissionPolicyService({projectContextService: {getContext: () => context}});
  assert.throws(() => service.build("workspaceWrite", {cwd: "C:\\other"}), {code: "invalid_task_working_directory"});
});
