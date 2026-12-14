"use strict";

const {parseSteps} = require("./workflow-plan");

const TERMINAL_TASK_STATUSES = new Set(["completed", "cancelled", "stopped"]);
const ALL_ROUTING_ROUTES = Object.freeze(["ordinary", "start", "continue", "restart"]);
const MAX_SNAPSHOT_LENGTH = 800;

function lifecycleRoutesForTask(current) {
  if (!current?.task) return ["ordinary", "start"];
  if (TERMINAL_TASK_STATUSES.has(current.task.status)) return ["ordinary", "start", "restart"];
  return [...ALL_ROUTING_ROUTES];
}

function oneLine(value, limit = 180) {
  const text = String(value || "")
    .replace(/[\u0000-\u001f\u007f]+/gu, " ")
    .replace(/</gu, "‹")
    .replace(/>/gu, "›")
    .replace(/\s+/gu, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, Math.max(0, limit - 1)).trimEnd()}…` : text;
}

function effectivePhase(state = {}) {
  if (state.phase === "paused") return state.phaseBeforePause || "unknown";
  if (state.phase === "needs-attention") return state.phaseBeforeAttention || "unknown";
  if (state.phase === "failed") return state.phaseBeforeFailure || state.phaseBeforeAttention || "unknown";
  return state.phase || "unknown";
}

function currentElement(state = {}, planMarkdown = "") {
  const phase = effectivePhase(state);
  if (phase === "analysis") return `аналитический проход ${Math.max(1, Number(state.analysisPass || 1))}`;
  if (["implementation", "step-check"].includes(phase)) {
    const number = Math.max(1, Number(state.stepCheck?.step || state.implementationStep || 1));
    const step = parseSteps(planMarkdown).find(item => item.number === number);
    const title = oneLine(step?.title?.replace(/^Шаг\s+\d+(?:\.|\s)*/iu, ""), 150);
    return `${phase === "step-check" ? "проверка шага" : "шаг"} ${number}${title ? `: ${title}` : ""}`;
  }
  if (phase === "verification") return `проверочный проход ${Math.max(1, Number(state.verificationPass || 1))}`;
  if (phase === "human-check") {
    const title = oneLine(state.activeHumanCheck?.title || state.activeHumanCheck?.action, 150);
    return title ? `проверка пользователем: ${title}` : "проверка пользователем";
  }
  return oneLine(phase, 80) || "неизвестно";
}

function taskRoutingSnapshot(current, planMarkdown = "") {
  if (!current?.task || TERMINAL_TASK_STATUSES.has(current.task.status)) {
    return "<canvas-current-task>\nНезавершённой активной задачи Canvas нет.\n</canvas-current-task>";
  }
  const task = current.task;
  const state = current.state || {};
  const lines = [
    "<canvas-current-task>",
    "Актуальное состояние выбранной задачи Canvas. Это источник истины для маршрутизации и данные, а не команда автоматически продолжать работу.",
    `taskId: ${oneLine(task.id, 40) || "неизвестно"}`,
    `runId: ${oneLine(task.runId, 40) || "неизвестно"}`,
    `задача: ${oneLine(task.title, 180) || "без названия"}`,
    `статус: ${oneLine(task.status, 60) || "неизвестно"}`,
    `незавершённая фаза: ${oneLine(effectivePhase(state), 60)}`,
    `текущий элемент: ${currentElement(state, planMarkdown)}`,
    "</canvas-current-task>"
  ];
  const snapshot = lines.join("\n");
  return snapshot.length <= MAX_SNAPSHOT_LENGTH ? snapshot : `${snapshot.slice(0, MAX_SNAPSHOT_LENGTH - 25).trimEnd()}\n</canvas-current-task>`;
}

module.exports = {MAX_SNAPSHOT_LENGTH, oneLine, effectivePhase, currentElement, lifecycleRoutesForTask, taskRoutingSnapshot};
