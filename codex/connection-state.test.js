const test = require("node:test");
const assert = require("node:assert/strict");
const {CONNECTION_PHASES, createStatus, isBusyPhase} = require("./connection-state");

test("connection states are explicit and preserve diagnostic details", () => {
  assert.deepEqual(CONNECTION_PHASES, [
    "idle", "checking", "not_installed", "starting", "running",
    "authentication_required", "authenticating", "authenticated", "testing",
    "connected", "stopping", "error"
  ]);
  const status = createStatus("error", {version: "0.145.0", error: {code: "not_installed"}});
  assert.equal(status.phase, "error");
  assert.equal(status.version, "0.145.0");
  assert.deepEqual(status.error, {code: "not_installed"});
  assert.equal(isBusyPhase("testing"), true);
  assert.equal(isBusyPhase("connected"), false);
});
