const test = require("node:test");
const assert = require("node:assert/strict");
const {CODEX_CONFIG} = require("./config");
const {CodexProcessManager, compareVersions, parseVersion} = require("./process-manager");

test("compares supported Codex versions including prereleases", () => {
  assert.ok(compareVersions(parseVersion("0.145.0-alpha.27"), parseVersion("0.145.0-alpha.0")) > 0);
  assert.ok(compareVersions(parseVersion("0.145.0"), parseVersion("0.145.0-alpha.27")) > 0);
  assert.ok(compareVersions(parseVersion("0.144.9"), parseVersion("0.145.0-alpha.0")) < 0);
});

test("returns a safe not-installed error for an unavailable executable", async () => {
  const manager = new CodexProcessManager({
    workingDirectory: process.env.TEMP,
    config: {...CODEX_CONFIG, command: "visual-structure-canvas-missing-codex"}
  });
  await assert.rejects(manager.findInstallation(), {code: "not_installed"});
});
