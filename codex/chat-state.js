const CHAT_PHASES = Object.freeze(["disconnected", "connecting", "ready", "sending", "generating", "stopped", "error"]);
const BUSY_CHAT_PHASES = new Set(["connecting", "sending", "generating"]);

function createChatState(phase = "disconnected", details = {}) {
  if (!CHAT_PHASES.includes(phase)) throw new Error(`Unknown chat phase: ${phase}`);
  return {
    messages: [],
    currentProjectDirectory: null,
    error: null,
    updatedAt: new Date().toISOString(),
    ...details,
    phase
  };
}

function isChatBusy(phase) {
  return BUSY_CHAT_PHASES.has(phase);
}

module.exports = {CHAT_PHASES, createChatState, isChatBusy};
