const CONNECTION_PHASES = Object.freeze([
  "idle", "checking", "not_installed", "starting", "running",
  "authentication_required", "authenticating", "authenticated", "testing",
  "connected", "stopping", "error"
]);

const BUSY_PHASES = new Set(["checking", "starting", "authenticating", "testing", "stopping"]);

function createStatus(phase = "idle", details = {}) {
  if (!CONNECTION_PHASES.includes(phase)) throw new Error(`Unknown Codex connection phase: ${phase}`);
  return {
    version: null,
    response: null,
    error: null,
    updatedAt: new Date().toISOString(),
    ...details,
    phase
  };
}

function isBusyPhase(phase) {
  return BUSY_PHASES.has(phase);
}

module.exports = {CONNECTION_PHASES, createStatus, isBusyPhase};
