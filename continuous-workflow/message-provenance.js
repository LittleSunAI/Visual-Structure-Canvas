"use strict";

const MESSAGE_SOURCES = Object.freeze(new Set([
  "ordinary-composer",
  "ordinary-intent",
  "managed-composer",
  "control-center",
  "operation-repeat",
  "lifecycle-tool",
  "unknown-legacy"
]));

function clean(value, limit = 160) {
  const text = String(value ?? "").trim();
  return text ? text.slice(0, limit) : null;
}

function messageProvenance(input = {}, defaults = {}) {
  const source = clean(input.source || defaults.source) || "unknown-legacy";
  return {
    source: MESSAGE_SOURCES.has(source) ? source : "unknown-legacy",
    mode: clean(input.mode || defaults.mode),
    threadId: clean(input.threadId || defaults.threadId),
    taskId: clean(input.taskId || defaults.taskId),
    runId: clean(input.runId || defaults.runId),
    accountGeneration: Number.isFinite(Number(input.accountGeneration ?? defaults.accountGeneration))
      ? Number(input.accountGeneration ?? defaults.accountGeneration)
      : null,
    messageId: clean(input.messageId || defaults.messageId),
    createdAt: input.createdAt && Number.isFinite(Date.parse(input.createdAt))
      ? new Date(input.createdAt).toISOString()
      : (defaults.createdAt || new Date().toISOString())
  };
}

function assertManagedProvenance(provenance, expected = {}) {
  const value = messageProvenance(provenance, expected);
  if (!["managed-composer", "ordinary-intent", "control-center", "operation-repeat", "lifecycle-tool"].includes(value.source)) {
    throw Object.assign(new Error("Managed-сообщение не имеет допустимого источника."), {code: "MANAGED_SOURCE_REQUIRED"});
  }
  if (!value.mode || !value.messageId || !Number.isFinite(value.accountGeneration) || !value.createdAt) {
    throw Object.assign(new Error("Managed-сообщение не содержит обязательный provenance."), {code: "MANAGED_PROVENANCE_INCOMPLETE"});
  }
  for (const [field, code, message] of [
    ["taskId", "MANAGED_TASK_MISMATCH", "Managed-сообщение адресовано другой задаче."],
    ["runId", "MANAGED_RUN_MISMATCH", "Managed-сообщение адресовано другому запуску."],
    ["threadId", "MANAGED_THREAD_MISMATCH", "Managed-сообщение адресовано другому потоку."]
  ]) {
    if (!Object.prototype.hasOwnProperty.call(expected, field)) continue;
    const target = clean(expected[field]);
    if (value[field] !== target) throw Object.assign(new Error(message), {code});
  }
  if (expected.mode && value.mode !== clean(expected.mode)) throw Object.assign(new Error("Managed-сообщение имеет другой режим."), {code: "MANAGED_MODE_MISMATCH"});
  if (expected.messageId && value.messageId !== clean(expected.messageId)) throw Object.assign(new Error("Managed-сообщение имеет другой messageId."), {code: "MANAGED_MESSAGE_MISMATCH"});
  if (Number.isFinite(Number(expected.accountGeneration)) && value.accountGeneration !== Number(expected.accountGeneration)) {
    throw Object.assign(new Error("Managed-сообщение относится к другому поколению аккаунта."), {code: "MANAGED_ACCOUNT_GENERATION_MISMATCH"});
  }
  const projectRoot = clean(expected.projectRoot, 400);
  if (!projectRoot) throw Object.assign(new Error("Managed-сообщению не назначен проект."), {code: "MANAGED_PROJECT_REQUIRED"});
  return {...value, projectRoot};
}

module.exports = {MESSAGE_SOURCES, messageProvenance, assertManagedProvenance};
