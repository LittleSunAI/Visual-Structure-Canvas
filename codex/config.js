const CODEX_CONFIG = Object.freeze({
  minimumVersion: "0.145.0-alpha.0",
  command: "codex",
  // The global advisor uses the experimental thread-scoped Realtime RPC.  It
  // is disabled by default in current Desktop runtimes, so merely advertising
  // experimentalApi during initialize is not sufficient.
  commandArgs: ["app-server", "--stdio", "--enable", "realtime_conversation"],
  startupTimeoutMs: 15_000,
  rpcTimeoutMs: 30_000,
  // Starting a managed thread can include native instruction discovery,
  // permission-profile setup and dynamic-tool registration.  Keep the normal
  // RPC timeout short, but do not mistake that legitimate startup work for a
  // dead transport.
  threadStartTimeoutMs: 120_000,
  turnTimeoutMs: 10 * 60 * 60_000,
  taskTurnTimeoutMs: 36 * 60 * 60_000,
  shutdownTimeoutMs: 3_000,
  testPrompt: "Ответь строго одной короткой строкой: Codex подключён",
  allowedSandbox: "read-only",
  allowedApprovalPolicy: "never"
});

module.exports = {CODEX_CONFIG};
