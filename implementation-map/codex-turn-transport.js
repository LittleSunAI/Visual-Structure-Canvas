"use strict";

const path = require("node:path");
const {createSnapshotReader} = require("./snapshot-read-tools");
const authoringInstructions=require('./authoring-instructions');

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function resolveCodexProfile(profile, catalog) {
  if (!profile || typeof profile.modelId !== "string" ||
      typeof profile.reasoningEffort !== "string" || !Array.isArray(catalog?.models))
    fail("MODEL_CAPABILITY");
  const requestedModel = profile.modelId === "auto" ? catalog.selectedModelId : profile.modelId;
  const model = catalog.models.find(item => item.id === requestedModel);
  if (!model) fail("MODEL_UNAVAILABLE");
  const efforts = (model.supportedReasoningEfforts || [])
    .map(item => typeof item === "string" ? item : item?.reasoningEffort);
  const effort = profile.reasoningEffort === "auto"
    ? catalog.selectedModelId === model.id && efforts.includes(catalog.selectedReasoningEffort)
      ? catalog.selectedReasoningEffort : model.defaultReasoningEffort
    : profile.reasoningEffort;
  if (!efforts.includes(effort)) fail("REASONING_UNAVAILABLE");
  return {modelId: model.id, reasoningEffort: effort};
}

/** One map role turn through the connected Codex App Server, never an API key. */
class CodexMapTurnTransport {
  constructor({chatService, catalogProvider, snapshotRoot, projectRoot = snapshotRoot, sessionId, withTurn = null,
    part = authoringInstructions.resolve(null)} = {}) {
    if (typeof chatService?.sendTaskMessage !== "function" ||
        typeof catalogProvider !== "function" || !path.isAbsolute(snapshotRoot || "") ||
        typeof sessionId !== "string" || !sessionId) throw new TypeError("Invalid Codex map transport.");
    this.chatService = chatService;
    this.catalogProvider = catalogProvider;
    this.snapshotRoot = path.resolve(snapshotRoot);
    this.projectRoot = path.resolve(projectRoot);
    this.sessionId = sessionId;
    this.part = part;
    this.withTurn = withTurn || (operation => operation());
  }

  async confirmedInterrupted(threadId, turn) {
    if (!turn?.id || typeof this.chatService.observeManagedTurn !== "function" ||
        typeof this.chatService.readThreadForRestore !== "function") return false;
    // Some App Server reads show interrupted with completedAt=null while the
    // turn is still emitting items. A terminal provider observation plus an
    // unchanged later read is required before sending into the same thread.
    const observed = await this.chatService.observeManagedTurn(threadId, turn.id);
    if (observed?.outcome !== "terminal" || observed.result !== "stopped") return false;
    const first = JSON.stringify(turn.items || []);
    await new Promise(resolve => setTimeout(resolve, 2000));
    const reread = await this.chatService.readThreadForRestore(threadId);
    const latest = reread?.thread?.turns?.find(item => item.id === turn.id);
    return latest?.status === "interrupted" && !latest.completedAt &&
      JSON.stringify(latest.items || []) === first;
  }

  async invoke({role, text, profile, threadId = null, signal, onThreadSelected,
    onStarted, onDispatching} = {}) {
    if (!/^[a-z][a-z0-9-]{0,127}$/u.test(role || "") ||
        typeof text !== "string" || !text.trim()) throw new TypeError("Invalid map turn.");
    const selected = resolveCodexProfile(profile, this.catalogProvider());
    // sendTaskMessage may interrupt an in-progress turn when restoring a thread.
    // A map never owns that decision: preserve the live turn and wait for its result.
    if (threadId && typeof this.chatService.readThreadForRestore === "function") {
      const read = await this.chatService.readThreadForRestore(threadId);
      const last = read?.thread?.turns?.at(-1);
      if (last?.status === "inProgress") fail("TURN_IN_PROGRESS");
      if (last?.status === "interrupted" && !last.completedAt &&
          !await this.confirmedInterrupted(threadId, last)) fail("TURN_IN_PROGRESS");
    } else if (threadId && typeof this.chatService.observeManagedTurn === "function") {
      const observed = await this.chatService.observeManagedTurn(threadId, "");
      if (observed.outcome === "active") fail("TURN_IN_PROGRESS");
      if (observed.outcome === "indeterminate") fail("RECOVERY_REQUIRED");
    }
    const result = await this.withTurn(() => this.chatService.sendTaskMessage({text}, {
      includeTurnCommentary: true,
      instructionScope: "role-isolated",
      developerInstructions:
        "Read the prepared source snapshot using map_snapshot_list and map_snapshot_read with relative paths. " +
        "These tools return the actual redacted files, including .vsc-resource-context.md and .vsc-prior-map when present. " +
        "Do not use shell, GUI, browser or unrelated connectors for source analysis. " +
        "Never widen permissions or invent source facts when reading fails.",
      snapshotReader: createSnapshotReader(this.snapshotRoot, signal),
      ownerKind: "implementation-map", ownerId: this.sessionId, sessionId: this.sessionId,
      role, taskId: `implementation-map-${this.sessionId}-${role}`,
      taskTitle: authoringInstructions.render(this.part,'turnTitle',{role}),
      modelId: selected.modelId, reasoningEffort: selected.reasoningEffort,
      projectRoot: this.snapshotRoot, scopedReadRoot: this.snapshotRoot,
      conversationProjectRoot: this.projectRoot,
      workingDirectory: this.snapshotRoot, accessMode: "readOnly",
      permissionProfileMode: "scopedReadOnly",
      networkAccess: false, agentMode: "solo", applyProjectRulesToSmartMemory: false,
      enableCanvasTools: false, signal,
      ...(threadId ? {threadId, requireExistingThread: true} : {}),
      onThreadCreating: onDispatching, onStarting: onDispatching,
      onThreadSelected, onStarted
    }), {sessionId: this.sessionId, role, signal});
    if (!result || typeof result.response !== "string" || !result.threadId || !result.turnId ||
        result.modelId !== selected.modelId || result.reasoningEffort !== selected.reasoningEffort)
      fail("MODEL_CAPABILITY");
    return {text: result.response, threadId: result.threadId, turnId: result.turnId,
      modelId: result.modelId, reasoningEffort: result.reasoningEffort,
      ...(typeof result.turnCommentary === "string" && result.turnCommentary.trim()
        ? {commentary: result.turnCommentary.slice(0, 8000)} : {}),
      usage: result.usage || null};
  }

  async recoverPending({threadId, turnId, role} = {}) {
    if (typeof threadId !== "string" || !threadId || typeof turnId !== "string" || !turnId ||
        typeof this.chatService.readThreadForRestore !== "function") fail("RECOVERY_REQUIRED");
    const read = await this.chatService.readThreadForRestore(threadId);
    const turn = read?.thread?.turns?.find(item => item.id === turnId);
    if (!turn) fail("RECOVERY_REQUIRED");
    if (turn.status === "inProgress") fail("TURN_IN_PROGRESS");
    if (turn.status === "interrupted" && !turn.completedAt) {
      if (await this.confirmedInterrupted(threadId, turn)) fail("TURN_INTERRUPTED");
      fail("TURN_IN_PROGRESS");
    }
    if (turn.status !== "completed") fail("TURN_INTERRUPTED");
    if (role === "outline-author") {
      const sourceWasRead = (read.thread.turns || []).some(prior => prior.status === "completed" &&
        (prior.items || []).some(item => item.type === "dynamicToolCall" &&
          item.tool === "map_snapshot_read" && item.success === true && item.status === "completed" &&
          typeof item.arguments?.path === "string" && !item.arguments.path.startsWith(".vsc-")));
      const legacyRead = (read.thread.turns || []).some(prior => prior.status === "completed" &&
        (prior.items || []).some(item => item.type === "commandExecution" &&
          item.status === "completed" && item.exitCode === 0 && item.aggregatedOutput?.trim() &&
          typeof item.cwd === "string" && path.resolve(item.cwd) === this.snapshotRoot));
      if (!sourceWasRead && !legacyRead) fail("RECOVERY_REQUIRED");
    }
    const response = [...(turn.items || [])].reverse().find(item =>
      item.type === "agentMessage" && item.phase !== "commentary" && typeof item.text === "string");
    if (!response?.text?.trim()) fail("RECOVERY_REQUIRED");
    const commentary = (turn.items || []).filter(item => item.type === "agentMessage" &&
      item.phase === "commentary" && typeof item.text === "string")
      .map(item => item.text).join("\n").slice(0, 8000);
    return {text: response.text, threadId, turnId, ...(commentary.trim() ? {commentary} : {})};
  }
}

module.exports = {CodexMapTurnTransport, resolveCodexProfile};
