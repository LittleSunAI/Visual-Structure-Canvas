const crypto = require("crypto");

const SCHEMA_VERSION = 1;
const OWNERS = new Set(["ordinary-chat", "managed-task", "project-check", "auxiliary-llm"]);
const OBSERVABILITY = new Set(["not-confirmed", "active-confirmed", "check-pending", "indeterminate", "absent-confirmed", "terminal-confirmed"]);
const RESULTS = new Set(["none", "success", "error", "stopped", "lost"]);
const TERMINAL_RESULTS = new Set(["success", "error", "stopped", "lost"]);
const TERMINAL_STAGES = new Set(["terminal"]);
const SAFE_ACTIONS = new Set(["check", "stop", "resume", "repeat", "close"]);

function nowIso(clock = Date.now) { return new Date(clock()).toISOString(); }
function cleanId(value) { const text = String(value || "").trim(); return text ? text.slice(0, 160) : null; }
function unique(values) { return [...new Set((values || []).filter(value => SAFE_ACTIONS.has(value)))]; }
function isTerminal(record) { return Boolean(record && (TERMINAL_STAGES.has(record.stage) || TERMINAL_RESULTS.has(record.result))); }

function sanitizeOwnerRef(owner, input = {}) {
  const allowed = owner === "ordinary-chat"
    ? ["conversationId", "threadId"]
    : owner === "managed-task"
      ? ["taskId", "conversationId", "threadId"]
      : owner === "project-check"
        ? ["sessionId", "conversationId", "threadId"]
      : ["jobId", "jobType"];
  return Object.fromEntries(allowed.map(key => [key, cleanId(input[key])]).filter(([, value]) => value));
}

function sanitizeCorrelation(input = {}) {
  return Object.fromEntries(["threadId", "turnId", "taskId", "runId", "sessionId", "jobId", "jobType"]
    .map(key => [key, cleanId(input[key])]).filter(([, value]) => value));
}

function sanitizeWait(input) {
  if (!input || typeof input !== "object") return null;
  const reason = cleanId(input.reason);
  const until = input.until && Number.isFinite(Date.parse(input.until)) ? new Date(input.until).toISOString() : null;
  return reason || until ? {reason, until} : null;
}

function sanitizeProgress(input) {
  if (!input || typeof input !== "object") return null;
  const completed = Number(input.completed), total = Number(input.total);
  if (!Number.isFinite(completed) || !Number.isFinite(total) || total <= 0 || completed < 0) return null;
  return {completed: Math.min(completed, total), total, unit: cleanId(input.unit)};
}

function createOperation(input = {}, {clock = Date.now} = {}) {
  if (!OWNERS.has(input.owner)) throw new Error(`Unsupported operation owner: ${input.owner}`);
  const createdAt = nowIso(clock);
  const operationId = cleanId(input.operationId) || `op-${crypto.randomUUID()}`;
  const attemptId = cleanId(input.attemptId) || `attempt-${crypto.randomUUID()}`;
  return {
    schemaVersion: SCHEMA_VERSION,
    operationId,
    attemptId,
    owner: input.owner,
    ownerRef: sanitizeOwnerRef(input.owner, input.ownerRef),
    correlation: sanitizeCorrelation(input.correlation),
    stage: "accepted",
    observability: "not-confirmed",
    result: "none",
    lastConfirmedActivityAt: null,
    lastConfirmedAction: null,
    knownWait: null,
    measuredProgress: null,
    safeActions: ["stop"],
    visibleWarningMs: 0,
    warningMaterialized: false,
    livePillCollapsed: false,
    unread: false,
    redNotificationEpisodeId: null,
    redNotificationDeliveredAt: null,
    deletionIntent: false,
    revision: 1,
    createdAt,
    updatedAt: createdAt,
    terminalAt: null
  };
}

function assertRecord(record) {
  if (!record || record.schemaVersion !== SCHEMA_VERSION) throw new Error("Unsupported operation record schema.");
  if (!record.operationId || !record.attemptId || !OWNERS.has(record.owner)) throw new Error("Invalid operation identity.");
  if (!OBSERVABILITY.has(record.observability) || !RESULTS.has(record.result)) throw new Error("Invalid operation state.");
  if (record.result !== "none" && record.stage !== "terminal") throw new Error("Terminal result requires terminal stage.");
  return record;
}

function terminalPatch(record, result, at, details = {}) {
  const actual = TERMINAL_RESULTS.has(result) ? result : "error";
  return {
    ...record,
    stage: "terminal",
    observability: actual === "lost" ? "absent-confirmed" : "terminal-confirmed",
    result: actual,
    lastConfirmedActivityAt: at,
    lastConfirmedAction: cleanId(details.action) || (actual === "success" ? "Завершено" : actual === "stopped" ? "Остановлено" : actual === "lost" ? "Исполнитель отсутствует" : "Завершено с ошибкой"),
    knownWait: null,
    measuredProgress: details.progress ? sanitizeProgress(details.progress) : record.measuredProgress,
    safeActions: actual === "success" ? ["close"] : ["repeat", "close"],
    redNotificationEpisodeId: ["error", "lost"].includes(actual) ? (record.redNotificationEpisodeId || `notice-${crypto.randomUUID()}`) : null,
    terminalAt: at
  };
}

function reduceOperation(record, event = {}, {clock = Date.now} = {}) {
  assertRecord(record);
  const at = event.at && Number.isFinite(Date.parse(event.at)) ? new Date(event.at).toISOString() : nowIso(clock);
  let next = {...record};
  switch (event.type) {
    case "check-scheduled":
      if (!isTerminal(record)) next = {...next, observability: "check-pending", safeActions: ["stop"], lastConfirmedAction: "Проверяем состояние выполнения"};
      break;
    case "executor-confirmed":
    case "activity-confirmed":
      if (!isTerminal(record)) next = {...next, correlation: {...record.correlation, ...sanitizeCorrelation(event.correlation)}, stage: cleanId(event.stage) || (record.stage === "accepted" ? "executing" : record.stage), observability: "active-confirmed", lastConfirmedActivityAt: at, lastConfirmedAction: cleanId(event.action) || "Исполнитель подтвердил активность", knownWait: null, measuredProgress: event.progress ? sanitizeProgress(event.progress) : record.measuredProgress, safeActions: ["stop"], livePillCollapsed: false};
      break;
    case "known-wait":
      if (!isTerminal(record)) next = {...next, stage: "known-wait", observability: event.confirmed === false ? "indeterminate" : "active-confirmed", lastConfirmedActivityAt: event.confirmed === false ? record.lastConfirmedActivityAt : at, lastConfirmedAction: cleanId(event.action) || "Исполнитель сообщил об ожидании", knownWait: sanitizeWait(event.wait), safeActions: ["stop"], livePillCollapsed: false};
      break;
    case "pause-confirmed":
      if (!isTerminal(record)) next = {...next, stage: "paused", observability: "active-confirmed", lastConfirmedActivityAt: at, lastConfirmedAction: "Пауза подтверждена", safeActions: ["resume", "stop"]};
      break;
    case "stop-requested":
      if (!isTerminal(record)) next = {...next, stage: "stopping", lastConfirmedAction: "Запрошена остановка", safeActions: ["check"]};
      break;
    case "delete-requested":
      if (!isTerminal(record)) next = {...next, stage: "stopping", deletionIntent: true, lastConfirmedAction: "Останавливаем перед удалением", safeActions: ["check"]};
      break;
    case "check-result":
      if (isTerminal(record)) break;
      if (event.outcome === "active") next = {...next, correlation: {...record.correlation, ...sanitizeCorrelation(event.correlation)}, stage: cleanId(event.stage) || (record.stage === "accepted" ? "executing" : record.stage), observability: "active-confirmed", lastConfirmedActivityAt: at, lastConfirmedAction: cleanId(event.action) || "Выполнение подтверждено", safeActions: ["stop"], livePillCollapsed: false};
      else if (event.outcome === "terminal") next = terminalPatch(next, event.result, at, event);
      else if (event.outcome === "absent") next = terminalPatch(next, "lost", at, event);
      else next = {...next, observability: "indeterminate", lastConfirmedAction: cleanId(event.action) || "Не удалось подтвердить выполнение", safeActions: ["check", "stop"]};
      break;
    case "observability-lost":
    case "control-interval-expired":
      if (!isTerminal(record)) next = {...next, observability: "indeterminate", lastConfirmedAction: cleanId(event.action) || "Ожидаем подтверждения выполнения", safeActions: ["check", "stop"]};
      break;
    case "terminal-confirmed":
      if (!isTerminal(record)) next = terminalPatch(next, event.result, at, event);
      break;
    case "warning-materialized":
      if (!isTerminal(record)) next = {...next, warningMaterialized: true, livePillCollapsed: true, visibleWarningMs: Math.max(10000, Number(event.visibleWarningMs || record.visibleWarningMs || 0)), safeActions: ["check", "stop"]};
      break;
    case "unread-changed":
      next = {...next, unread: Boolean(event.unread)};
      break;
    case "notification-delivered":
      if (record.redNotificationEpisodeId && event.episodeId === record.redNotificationEpisodeId) next = {...next, redNotificationDeliveredAt: at};
      break;
    case "pill-closed":
      if (isTerminal(record)) next = {...next, livePillCollapsed: true, safeActions: []};
      break;
    default:
      throw new Error(`Unsupported operation event: ${event.type}`);
  }
  next = {...next, safeActions: unique(next.safeActions), revision: record.revision + 1, updatedAt: at};
  return assertRecord(next);
}

function touchOperation(record, signal = {}, {clock = Date.now} = {}) {
  assertRecord(record);
  if (isTerminal(record)) return record;
  const at = signal.at && Number.isFinite(Date.parse(signal.at)) ? new Date(signal.at).toISOString() : nowIso(clock);
  return assertRecord({...record, observability: "active-confirmed", stage: cleanId(signal.stage) || (record.stage === "accepted" ? "executing" : record.stage), lastConfirmedActivityAt: at, lastConfirmedAction: cleanId(signal.action) || record.lastConfirmedAction || "Получен сигнал активности", measuredProgress: signal.progress ? sanitizeProgress(signal.progress) : record.measuredProgress, livePillCollapsed: false, revision: record.revision + 1, updatedAt: at});
}

module.exports = {SCHEMA_VERSION, OWNERS, OBSERVABILITY, RESULTS, TERMINAL_RESULTS, createOperation, reduceOperation, touchOperation, assertRecord, isTerminal, sanitizeCorrelation, sanitizeOwnerRef, sanitizeProgress, sanitizeWait};
