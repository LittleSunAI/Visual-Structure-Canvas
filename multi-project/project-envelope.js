"use strict";

const {invariant, MultiProjectError} = require("./errors");

const OWNER_CORRELATIONS = Object.freeze({
  "ordinary-chat": [["threadId"]],
  "smart-memory": [["taskId", "runId"]],
  "project-workflow": [["runId"], ["workItemId"]],
  "idea-architect": [["workspaceId", "operationId"]],
  "project-check": [["sessionId"]],
  "experimental-testing": [["taskId"], ["operationId"]],
  "project-cleanup": [["sessionId"], ["operationId"]],
  "project-content": [["taskId"], ["operationId"]],
  "project-logging": [["operationId"]],
  "project-autotests": [["runId"], ["operationId"]],
  auxiliary: [["jobId"], ["operationId"]]
});

function validateTarget(target, {allowPendingAttempt = false, postDispatch = false} = {}) {
  invariant(target && typeof target === "object", "TARGET_MISMATCH", "Execution target is required.");
  const ownerType = String(target.ownerType || "");
  const ownerId = String(target.ownerId || "");
  invariant(OWNER_CORRELATIONS[ownerType], "TARGET_MISMATCH", "Unknown execution owner type.", {ownerType});
  invariant(ownerId, "TARGET_MISMATCH", "Execution ownerId is required.");
  const alternatives = OWNER_CORRELATIONS[ownerType];
  const matches = alternatives.some(keys => keys.every(key => String(target[key] || "").trim()));
  invariant(matches || allowPendingAttempt, "TARGET_MISMATCH", "Execution target correlation is incomplete.", {ownerType, alternatives});
  if (ownerType === "project-check") invariant(String(target.sessionId || ""), "TARGET_MISMATCH", "Project Checks require sessionId.");
  if (postDispatch && ownerType === "ordinary-chat") invariant(String(target.turnId || target.operationId || ""), "TARGET_MISMATCH", "Ordinary chat events require turnId or operationId.");
  if (postDispatch && ownerType === "project-check") invariant(String(target.runId || target.operationId || ""), "TARGET_MISMATCH", "Project Check events require runId or operationId.");
  if (postDispatch && ownerType === "experimental-testing") invariant(String(target.runId || target.operationId || ""), "TARGET_MISMATCH", "Experimental Testing events require runId or operationId.");
  if (postDispatch && ownerType === "project-cleanup") invariant(String(target.operationId || ""), "TARGET_MISMATCH", "Project Cleanup events require operationId.");
  if (postDispatch && ownerType === "project-autotests") invariant(String(target.runId || target.operationId || ""), "TARGET_MISMATCH", "Project Autotests events require runId or operationId.");
  return {...target, ownerType, ownerId};
}

function validateEnvelope(envelope, {execution = true, allowPendingAttempt = false} = {}) {
  invariant(envelope && typeof envelope === "object" && !Array.isArray(envelope), "INVALID_COMMAND", "Project command envelope is required.");
  invariant(envelope.schemaVersion === 1, "INVALID_COMMAND", "Project command schema is not supported.");
  const commandId = String(envelope.commandId || "").trim();
  const projectId = String(envelope.projectId || "").trim();
  invariant(commandId.length >= 8, "INVALID_COMMAND", "commandId is required.");
  invariant(projectId, "INVALID_PROJECT", "projectId is required.");
  invariant(Number.isInteger(envelope.contextEpoch) && envelope.contextEpoch > 0, "STALE_PROJECT_CONTEXT", "contextEpoch must be a positive integer.");
  const target = execution ? validateTarget(envelope.target, {allowPendingAttempt}) : envelope.target ? validateTarget(envelope.target, {allowPendingAttempt}) : undefined;
  const expected = envelope.expected && typeof envelope.expected === "object" ? {...envelope.expected} : null;
  if (expected) for (const [key, value] of Object.entries(expected)) {
    invariant(["workspaceRevision", "canvasRevision", "taskRevision", "runRevision"].includes(key), "INVALID_COMMAND", "Unknown expected revision field.", {key});
    invariant(Number.isInteger(Number(value)) && Number(value) >= 0, "INVALID_COMMAND", "Expected revision must be a non-negative integer.", {key});
    expected[key] = Number(value);
  }
  return {
    schemaVersion: 1,
    commandId,
    projectId,
    contextEpoch: envelope.contextEpoch,
    ...(target ? {target} : {}),
    ...(expected ? {expected} : {}),
    ...(envelope.accountGeneration !== undefined ? {accountGeneration: Number(envelope.accountGeneration)} : {}),
    payload: envelope.payload
  };
}

class ProjectCommandGuard {
  constructor({workspace, runtimes, accountGeneration = () => null, permission = async () => true, audit = () => {}} = {}) {
    this.workspace = workspace;
    this.runtimes = runtimes;
    this.accountGeneration = accountGeneration;
    this.permission = permission;
    this.audit = audit;
  }

  async authorize(input, options = {}) {
    const envelope = validateEnvelope(input, options);
    const slot = this.workspace.snapshot().slots[envelope.projectId];
    invariant(slot, "PROJECT_NOT_OPEN", "Project is not open.");
    invariant(slot.state === "open" || options.allowClosing, "CLOSING_IN_PROGRESS", "Project is closing.");
    const runtime = this.runtimes.get(envelope.projectId, {allowClosing: Boolean(options.allowClosing), epoch: envelope.contextEpoch});
    if (envelope.expected?.workspaceRevision !== undefined) {
      invariant(envelope.expected.workspaceRevision === this.workspace.snapshot().revision, "STALE_REVISION", "Workspace revision changed.", {expected:envelope.expected.workspaceRevision, actual:this.workspace.snapshot().revision});
    }
    if (envelope.accountGeneration !== undefined) {
      const actual = Number(await this.accountGeneration());
      invariant(envelope.accountGeneration === actual, "ACCOUNT_GENERATION_CHANGED", "Account generation changed.", {expected: envelope.accountGeneration, actual});
    }
    if (options.resolveTarget && envelope.target) {
      const resolved = await options.resolveTarget(envelope.target, runtime);
      invariant(resolved && String(resolved.projectId) === envelope.projectId, "TARGET_MISMATCH", "Target belongs to another project.");
    }
    const permitted = await this.permission({envelope, runtime, claims: options.claims || []});
    invariant(permitted === true, "PERMISSION_DENIED", "Project command is not permitted.");
    this.audit({type: "project-command-authorized", commandId: envelope.commandId, projectId: envelope.projectId, contextEpoch: envelope.contextEpoch, accountGeneration: envelope.accountGeneration ?? null});
    return {envelope, runtime};
  }

  handler(options, callback) {
    return async (_event, envelope) => {
      const authorized = await this.authorize(envelope, options);
      return callback({...authorized, payload: authorized.envelope.payload});
    };
  }
}

function projectEvent(input) {
  const eventId = String(input?.eventId || "").trim();
  invariant(eventId, "INVALID_EVENT", "eventId is required.");
  invariant(String(input?.projectId || ""), "INVALID_PROJECT", "projectId is required.");
  invariant(Number.isInteger(input?.contextEpoch) && input.contextEpoch > 0, "STALE_PROJECT_CONTEXT", "contextEpoch is required.");
  if (input.ownerType || input.ownerId) validateTarget(input, {allowPendingAttempt: false, postDispatch: true});
  return Object.freeze({...input, eventId, projectId: String(input.projectId), timestamp: input.timestamp || new Date().toISOString()});
}

module.exports = {OWNER_CORRELATIONS, validateTarget, validateEnvelope, ProjectCommandGuard, projectEvent};
