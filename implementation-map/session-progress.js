"use strict";

const PHASES = Object.freeze({
  CREATED: [0, "Подготовка"],
  SNAPSHOTTING: [1, "Снимок кода"],
  OUTLINE_BUILDING: [2, "Анализ кода"],
  OUTLINE_READY: [3, "Карта механизмов готова"],
  MATCHING: [4, "Сопоставление"],
  PLAN_READY: [5, "План готов"],
  DRAFTING: [6, "Подготовка описаний"],
  READY_TO_COMMIT: [7, "Проверка перед публикацией"],
  APPLYING: [8, "Публикация"],
  RECONCILING: [9, "Восстановление"],
  APPLIED: [10, "Завершено"]
});
const TOTAL = 10;
const RESOURCE_WARNING = " · Лимит ресурсов ≥90%";

function sessionProgress(session) {
  const phase = PHASES[session?.phase];
  if (!phase) throw new TypeError("Invalid implementation-map phase.");
  if (session.runStatus === "SUCCEEDED") return {completed: TOTAL, total: TOTAL, label: "Завершено"};
  const warned = session.runStatus === "RUNNING" &&
    (session.resourceWarning === true || session.progress?.label === `${phase[1]}${RESOURCE_WARNING}`);
  return {completed: phase[0], total: TOTAL, label: phase[1] + (warned ? RESOURCE_WARNING : "")};
}

function withSessionProgress(summary) {
  return summary ? {...summary, progress: sessionProgress(summary)} : null;
}

module.exports = {sessionProgress, withSessionProgress, PROGRESS_PHASES: Object.freeze(Object.keys(PHASES))};
