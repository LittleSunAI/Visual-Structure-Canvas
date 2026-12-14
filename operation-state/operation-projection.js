const {isTerminal} = require("./operation-domain");

const CONTROL_POLICY = Object.freeze({schemaVersion: 1, intervalsMs: Object.freeze({"ordinary-chat": 120000, "managed-task": 300000, "project-check": 300000, "auxiliary-llm": 300000})});
const RESULT_LABELS = Object.freeze({success: "Готово", error: "Ошибка выполнения", stopped: "Остановлено", lost: "Выполнение потеряно"});

function durationText(milliseconds) {
  const seconds = Math.max(0, Math.floor(Number(milliseconds || 0) / 1000));
  if (seconds < 60) return `${seconds} с`;
  const minutes = Math.floor(seconds / 60), rest = seconds % 60;
  return rest ? `${minutes} мин ${rest} с` : `${minutes} мин`;
}

function isFresh(record, now, policy = CONTROL_POLICY) {
  if (record.knownWait?.until && Date.parse(record.knownWait.until) > now) return true;
  const confirmed = Date.parse(record.lastConfirmedActivityAt || "");
  if (!Number.isFinite(confirmed)) return false;
  return now - confirmed <= Number(policy.intervalsMs[record.owner] || 300000);
}

function progressProjection(value) {
  if (!value || !Number.isFinite(value.total) || value.total <= 0) return null;
  const completed = Math.max(0, Math.min(Number(value.completed || 0), value.total));
  return {completed, total: value.total, percent: Math.round((completed / value.total) * 100), unit: value.unit || null};
}

function oneAction(record, state) {
  const priority = state === "terminal" ? ["repeat", "close"] : state === "paused" ? ["stop"] : state === "running" ? ["stop"] : ["check", "stop"];
  return priority.find(action => record.safeActions.includes(action)) || null;
}

function projectOperation(record, {now = Date.now(), policy = CONTROL_POLICY} = {}) {
  if (!record) return null;
  const terminal = isTerminal(record);
  const fresh = isFresh(record, now, policy);
  let state, label, explanation, severity = "neutral", icon = "○";
  if (terminal) {
    state = "terminal"; label = RESULT_LABELS[record.result] || "Завершено";
    explanation = record.lastConfirmedAction || label;
    severity = ["error", "lost"].includes(record.result) ? "error" : record.result === "stopped" ? "warning" : "success";
    icon = severity === "error" ? "!" : severity === "success" ? "✓" : "■";
  } else if (record.stage === "stopping") {
    state = "stopping"; label = "Останавливается"; explanation = "Ожидаем подтверждение остановки"; severity = "warning"; icon = "■";
  } else if (record.stage === "paused") {
    state = "paused"; label = "Пауза"; explanation = record.lastConfirmedAction || "Пауза подтверждена"; severity = "neutral"; icon = "Ⅱ";
  } else if (record.stage === "known-wait" && record.knownWait) {
    state = "known-wait"; label = "Ожидание"; explanation = record.knownWait.reason || "Исполнитель сообщил об ожидании"; severity = "neutral"; icon = "◷";
  } else if (record.observability === "check-pending") {
    state = "check-pending"; label = "Повторяет"; explanation = "Восстанавливаем наблюдение, новый запрос не запускается"; severity = "warning"; icon = "↻";
  } else if (record.observability === "indeterminate" || (record.observability === "active-confirmed" && !fresh)) {
    state = "indeterminate"; label = "Ожидание подтверждения выполнения"; explanation = record.lastConfirmedAction || "Свежего подтверждения от исполнителя нет"; severity = "warning"; icon = "?";
  } else if (record.observability === "active-confirmed" && fresh) {
    state = "running"; label = "Выполняется"; explanation = record.lastConfirmedAction || "Исполнитель подтвердил активность"; severity = "active"; icon = "▶";
  } else {
    state = "starting"; label = "Готовится"; explanation = "Запрос принят, подтверждение исполнителя ещё не получено"; severity = "neutral"; icon = "…";
  }
  const started = Date.parse(record.createdAt), ended = Date.parse(record.terminalAt || "");
  const elapsedMs = Math.max(0, (Number.isFinite(ended) ? ended : now) - (Number.isFinite(started) ? started : now));
  return {
    operationId: record.operationId, attemptId: record.attemptId, owner: record.owner,
    state, label, explanation, severity, icon,
    elapsedMs, elapsed: durationText(elapsedMs), progress: progressProjection(record.measuredProgress),
    action: oneAction(record, state), unread: Boolean(record.unread), collapsed: Boolean(record.livePillCollapsed),
    warningMaterialized: Boolean(record.warningMaterialized), result: record.result, terminal,
    updatedAt: record.updatedAt
  };
}

class OperationProjectionService {
  constructor({store, policy = CONTROL_POLICY} = {}) { this.store = store; this.policy = policy; }
  choose(records) {
    const live = records.filter(record => !isTerminal(record)).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    if (live.length) return live[0];
    return records.filter(record => isTerminal(record)).sort((a, b) => String(b.terminalAt || b.updatedAt).localeCompare(String(a.terminalAt || a.updatedAt)))[0] || null;
  }
  fromRecords(records, predicate, options = {}) { const projected=projectOperation(this.choose((records || []).filter(predicate)), {...options, policy: this.policy});const now=options.now??Date.now();return projected?.result==="success"&&now-Date.parse(projected.updatedAt||0)>3000?null:projected; }
  forConversationFromRecords(records, conversationId, {queueCount = 0, now = Date.now()} = {}) {
    const id = String(conversationId || "");
    return {operation: this.fromRecords(records, record => record.ownerRef?.conversationId === id || record.ownerRef?.threadId === id || record.correlation?.threadId === id, {now}), queueCount: Math.max(0, Number(queueCount || 0))};
  }
  forTaskFromRecords(records, taskId, {now = Date.now()} = {}) {
    const id = String(taskId || "");
    return this.fromRecords(records, record => record.ownerRef?.taskId === id || record.correlation?.taskId === id, {now});
  }
  async forConversation(projectRoot, conversationId, options = {}) { return this.forConversationFromRecords(await this.store.list(projectRoot), conversationId, options); }
  async forTask(projectRoot, taskId, options = {}) { return this.forTaskFromRecords(await this.store.list(projectRoot), taskId, options); }
}

module.exports = {CONTROL_POLICY, OperationProjectionService, projectOperation, durationText, isFresh, progressProjection};
