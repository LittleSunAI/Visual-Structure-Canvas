const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs/promises");
const os = require("os");
const path = require("path");
const {ApplicationLogService} = require("./application-log-service");

async function tempRoot() { return fs.mkdtemp(path.join(os.tmpdir(), "vsc-journal-")); }

test("journal independently controls collection, verbosity and application-file persistence", async () => {
  const root = await tempRoot();
  const project = path.join(root, "project");
  const userDataPath = path.join(root, "user");
  const service = new ApplicationLogService({fs, userDataPath, getProjectRoot: () => project});
  await service.load();
  await service.record({level: "work", category: "canvas", action: "saved", message: "Project saved."});
  await service.record({level: "diagnostic", category: "ui", action: "click", message: "Ignored at work level."});
  assert.equal(service.list().length, 1);
  await service.updateSettings({level: "diagnostic", persistToFile: false});
  await service.record({level: "diagnostic", category: "ui", action: "click", message: "Captured in memory only."});
  assert.equal(service.list().length, 2);
  const file = service.logPath();
  await service.writeChain;
  assert.equal((await fs.readFile(file, "utf8")).trim().split(/\r?\n/).length, 1);
  assert.equal(file.startsWith(userDataPath), true);
  assert.equal(file.includes(project), false);
  await service.updateSettings({enabled: false});
  assert.equal(await service.record({level: "error", message: "Not collected."}), null);
  assert.equal(service.list().length, 2);
});

test("journal exports a self-contained JSON snapshot without altering application logs", async () => {
  const root = await tempRoot();
  const service = new ApplicationLogService({fs, userDataPath: path.join(root, "user")});
  await service.load();
  await service.record({level: "important", category: "project", action: "opened", message: "Project opened."});
  const target = path.join(root, "exports", "journal.json");
  const result = await service.exportJson(target);
  const exported = JSON.parse(await fs.readFile(target, "utf8"));
  assert.equal(result.count, 1);
  assert.equal(exported.schemaVersion, 1);
  assert.equal(exported.entries[0].action, "opened");
});

test("journal merges persisted application history with the current session without duplicates", async () => {
  const root = await tempRoot();
  const project = path.join(root, "project");
  const options = {fs, userDataPath: path.join(root, "user"), getProjectRoot: () => project};
  const writer = new ApplicationLogService(options);
  await writer.load();
  const event = await writer.record({level: "important", category: "project", action: "opened", message: "Persisted."});
  await writer.writeChain;
  assert.equal((await writer.listWithHistory({projectRoot: project})).filter(item => item.id === event.id).length, 1);
  const reader = new ApplicationLogService(options);
  await reader.load();
  const history = await reader.listWithHistory({projectRoot: project});
  assert.equal(history.length, 1);
  assert.equal(history[0].action, "opened");
});

test("journal reads persisted history once per application session", async () => {
  const root = await tempRoot();
  const userDataPath = path.join(root, "user");
  const writer = new ApplicationLogService({fs, userDataPath});
  await writer.load();
  await writer.record({level: "important", category: "system", action: "cached", message: "Persisted once."});
  await writer.writeChain;
  let historyReads = 0;
  const countedFs = {...fs, readFile: async (file, ...args) => {
    if (/events-.*\.jsonl$/i.test(String(file))) historyReads++;
    return fs.readFile(file, ...args);
  }};
  const reader = new ApplicationLogService({fs: countedFs, userDataPath});
  await reader.load();
  assert.equal((await reader.listWithHistory()).length, 1);
  assert.equal((await reader.listWithHistory()).length, 1);
  assert.equal(historyReads, 1);
});
