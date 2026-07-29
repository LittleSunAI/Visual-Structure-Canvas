const CODEX_CONFIG = Object.freeze({
  minimumVersion: "0.145.0-alpha.0",
  command: "codex",
  commandArgs: ["app-server", "--stdio"],
  startupTimeoutMs: 15_000,
  rpcTimeoutMs: 30_000,
  turnTimeoutMs: 30 * 60_000,
  taskTurnTimeoutMs: 4 * 60 * 60_000,
  shutdownTimeoutMs: 3_000,
  testPrompt: "Ответь строго одной короткой строкой: Codex подключён",
  allowedSandbox: "read-only",
  allowedApprovalPolicy: "never"
});

module.exports = {CODEX_CONFIG};
