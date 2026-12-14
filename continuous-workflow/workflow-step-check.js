"use strict";

const RESULTS = Object.freeze(["continue", "repeat", "blocked"]);
const RESULT_SET = new Set(RESULTS);
const EXTERNAL_COMMAND_OUTCOMES = new Set(["access-denied", "declined", "file-locked"]);
const FAILED_ACTIVITY_STATUSES = new Set(["failed", "error", "declined", "denied", "unavailable"]);
const INTERNAL_TOOL_NAMES = new Set([
  "apply_patch", "commandexecution", "complete_step_check", "dynamictoolcall", "exec", "js", "shell_command",
  "start_implementation", "continue_implementation", "restart_implementation", "register_output_document"
]);

function requiredString(value, name) {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} is required.`);
  return value.trim();
}

function createLocalStepLoop({stepId, assignmentId, workerContextKey, resultVersion, generation, prescribedChecks = [], createdAt = new Date().toISOString()} = {}) {
  const checks = [...new Set((prescribedChecks || []).map(item => requiredString(String(item), "prescribed check")))];
  if (!checks.length) throw new Error("Local PLAN-check requires at least one prescribed check.");
  return {
    schema: "LocalStepLoop.v1", stepId: requiredString(stepId, "stepId"), assignmentId: requiredString(assignmentId, "assignmentId"),
    workerContextKey: requiredString(workerContextKey, "workerContextKey"), resultVersion: requiredString(resultVersion, "resultVersion"),
    generation: Number(generation), prescribedChecks: checks, status: "PLAN_CHECK", checkAttemptId: null, evidenceRefs: [],
    acceptedEventId: null, createdAt, updatedAt: createdAt
  };
}

function reviseLocalStep(loop, {resultVersion, evidenceRefs = [], now = new Date().toISOString()} = {}) {
  if (loop?.schema !== "LocalStepLoop.v1") throw new Error("Local step loop schema is invalid.");
  const nextVersion = requiredString(resultVersion, "resultVersion");
  if (nextVersion === loop.resultVersion) throw new Error("W-REVISE must create a new resultVersion.");
  return {...loop, resultVersion: nextVersion, status: "PLAN_CHECK", checkAttemptId: null, evidenceRefs: [...new Set(evidenceRefs.map(String))], acceptedEventId: null, reviseDispatch: null, updatedAt: now};
}

function recordLocalPlanCheck(loop, {status, resultVersion, attemptId, evidenceRefs = [], now = new Date().toISOString()} = {}) {
  if (loop?.schema !== "LocalStepLoop.v1") throw new Error("Local step loop schema is invalid.");
  if (resultVersion !== loop.resultVersion) throw Object.assign(new Error("Local PLAN-check resultVersion is stale."), {code: "STALE_BINDING"});
  const verdict = String(status || "").toUpperCase();
  if (!["PASS", "FAIL", "BLOCKED"].includes(verdict)) throw new Error("Local PLAN-check status is invalid.");
  const refs = [...new Set(evidenceRefs.map(item => requiredString(String(item), "evidenceRef")))];
  if (!refs.length) throw new Error("Local PLAN-check requires durable evidence.");
  const id = requiredString(attemptId, "attemptId");
  if (verdict === "FAIL") return {...loop, status: "REVISE", checkAttemptId: id, evidenceRefs: refs, reviseDispatch: {workType: "W-REVISE", assignmentId: loop.assignmentId, workerContextKey: loop.workerContextKey, resultVersion: loop.resultVersion, evidenceRefs: refs}, updatedAt: now};
  if (verdict === "BLOCKED") return {...loop, status: "BLOCKED", checkAttemptId: id, evidenceRefs: refs, updatedAt: now};
  const eventId = `step-accepted:${loop.assignmentId}:${loop.resultVersion}`;
  return {...loop, status: "STEP_ACCEPTED", checkAttemptId: id, evidenceRefs: refs, acceptedEventId: eventId, reviseDispatch: null, updatedAt: now};
}

function normalizeStepCheckResult(value) {
  const result = String(value || "").trim().toLowerCase();
  if (!RESULT_SET.has(result)) {
    throw new Error("Проверка смыслового шага не передала result: continue, repeat или blocked.");
  }
  return result;
}

function nextStepCheckState(current, result, step) {
  const previous = current && typeof current === "object" ? current : {};
  const attempt = Math.max(0, Number(previous.attempt || 0));
  if (result === "continue") return {step, attempt, status: "completed"};
  if (result === "repeat") return {step, attempt: attempt + 1, status: "pending"};
  return {step, attempt, status: "blocked"};
}

function hasCodeChanges(codeStats = {}) {
  return [codeStats.files, codeStats.additions, codeStats.deletions]
    .some(value => Number(value || 0) > 0);
}

function isControlActivity(activity) {
  return activity?.activityType === "tool" &&
    String(activity.tool || "").trim().toLowerCase() === "complete_step_check";
}

function hasFactualActivity(activities = [], codeStats = {}) {
  return hasCodeChanges(codeStats) || (activities || []).some(activity => activity && !isControlActivity(activity));
}

function hasMutation(activities = [], codeStats = {}) {
  return hasCodeChanges(codeStats) || (activities || []).some(activity =>
    activity?.activityType === "file-change" && !/failed|error/iu.test(String(activity.status || "")) ||
    activity?.activityType === "tool" && activity.success !== false && !/failed|error/iu.test(String(activity.status || "")) &&
      /(?:^|[_\-.])(create|update|delete|patch|write|apply|edit|move|place|replace|remove)(?:$|[_\-.])/iu.test(String(activity.tool || ""))
  );
}

function failedStatus(activity) {
  return activity?.success === false || FAILED_ACTIVITY_STATUSES.has(String(activity?.status || "").trim().toLowerCase());
}

function externalBlocker(activities = []) {
  for (const activity of activities || []) {
    if (!activity || isControlActivity(activity)) continue;
    if (activity.activityType === "command" && EXTERNAL_COMMAND_OUTCOMES.has(String(activity.outcome || "").trim().toLowerCase())) {
      const reasons = {
        "access-denied": "Операция подтверждённо остановлена из-за отсутствия прав доступа.",
        declined: "Операция подтверждённо остановлена: необходимое разрешение не получено.",
        "file-locked": "Операция подтверждённо остановлена: необходимый файл занят внешним процессом."
      };
      return {activity, reason: reasons[String(activity.outcome || "").trim().toLowerCase()]};
    }
    if (activity.activityType === "web-search" && failedStatus(activity)) {
      return {activity, reason: "Обязательный внешний источник подтверждённо недоступен."};
    }
    if (activity.activityType === "tool" && failedStatus(activity)) {
      const rawTool = String(activity.tool || "").trim();
      if (INTERNAL_TOOL_NAMES.has(rawTool.toLowerCase())) continue;
      const tool = (rawTool || "внешний инструмент").slice(0, 120);
      return {activity, reason: `Внешний инструмент не выполнил обязательную операцию: ${tool}.`};
    }
  }
  return null;
}

function validateStepCheckTurn({result, activities = [], codeStats = {}} = {}) {
  let normalized = null;
  try { normalized = normalizeStepCheckResult(result); }
  catch (_) {
    return {valid: false, result: null, reason: "Проверяющий ход не передал единственный результат continue, repeat или blocked."};
  }
  if (normalized === "repeat" && !hasMutation(activities, codeStats)) {
    return {valid: false, result: normalized, reason: "Повторная проверка запрошена без фактического исправления в текущем ходе."};
  }
  if (normalized === "continue" && !hasFactualActivity(activities, codeStats)) {
    return {valid: false, result: normalized, reason: "Шаг объявлен готовым без фактической проверки проекта в текущем ходе."};
  }
  if (normalized === "blocked") {
    const blocker = externalBlocker(activities);
    if (!blocker) {
      return {
        valid: false,
        result: normalized,
        reason: "Внешняя блокировка не подтверждена событиями текущего хода. Обычный комментарий не останавливает задачу: продолжи проверку и исправление шага."
      };
    }
    return {valid: true, result: normalized, blockedReason: blocker.reason};
  }
  return {valid: true, result: normalized, blockedReason: null};
}

module.exports = {
  RESULTS,
  createLocalStepLoop,
  externalBlocker,
  hasFactualActivity,
  hasMutation,
  normalizeStepCheckResult,
  nextStepCheckState,
  recordLocalPlanCheck,
  reviseLocalStep,
  validateStepCheckTurn
};
