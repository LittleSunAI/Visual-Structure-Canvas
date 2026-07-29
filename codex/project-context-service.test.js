const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const {constants: fsConstants} = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {ProjectContextService} = require("./project-context-service");

test("accepts an absolute readable project directory and clears it", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "vsc-codex-project-"));
  const service = new ProjectContextService({fs, path, fsConstants});
  const context = await service.setProjectPath(directory);
  assert.equal(context.currentProjectDirectory, path.resolve(directory));
  assert.equal(context.codexWorkingDirectory, path.resolve(directory));
  assert.deepEqual(service.clear(), {currentProjectPath: null, currentProjectDirectory: null, codexWorkingDirectory: null});
  await fs.rm(directory, {recursive: true, force: true});
});

test("uses a managed Codex directory inside the selected project", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "vsc-codex-managed-"));
  const managed = path.join(directory, "memory-system");
  await fs.mkdir(managed);
  const service = new ProjectContextService({fs, path, fsConstants});
  const context = await service.setProjectPath(directory, {codexWorkingDirectory: managed});
  assert.equal(context.currentProjectDirectory, path.resolve(directory));
  assert.equal(context.codexWorkingDirectory, path.resolve(managed));
  await assert.rejects(service.setProjectPath(directory, {codexWorkingDirectory: path.dirname(directory)}), {code: "invalid_codex_working_directory"});
  await fs.rm(directory, {recursive: true, force: true});
});

test("rejects a non-absolute or unavailable project path", async () => {
  const service = new ProjectContextService({fs, path, fsConstants});
  await assert.rejects(service.setProjectPath("relative-project"), {code: "invalid_project_path"});
  await assert.rejects(service.setProjectPath(path.join(os.tmpdir(), "vsc-codex-missing-project")), {code: "project_unavailable"});
});
