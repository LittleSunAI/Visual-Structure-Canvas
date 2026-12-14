(function attachWorkflowStagePresentation(scope, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (scope) scope.WorkflowStagePresentation = api;
})(typeof globalThis === "object" ? globalThis : null, function createWorkflowStagePresentation() {
  "use strict";

  const AUDIT_LABELS = Object.freeze({
    functional: "функциональность",
    specification: "требования",
    spec: "требования",
    safety: "безопасность",
    security: "безопасность",
    performance: "производительность",
    visual: "интерфейс"
  });

  function position(items, id, key) {
    const list = Array.isArray(items) ? items : [];
    const index = list.findIndex(item => String(item?.[key] || "") === String(id || ""));
    return index >= 0 ? {number: index + 1, total: list.length, item: list[index]} : null;
  }

  function baseStage(task) {
    const flow = task?.lightweightFlow;
    const current = flow?.current;
    if (!flow || !current) return {icon: "◇", title: task?.phaseLabel || "Умная память", detail: "", subject: ""};
    const step = position(flow.steps, current.stepId, "stepId");
    const stepDetail = step ? `${step.number} из ${step.total}` : "";
    const stages = {
      analysis: {icon:"◎", title:"Анализ", detail:current.analysisPass && flow.analysis?.totalPasses ? `${current.analysisPass} из ${flow.analysis.totalPasses}` : ""},
      "plan-author": {icon:"✦", title:"Планирование", detail:current.groupNumber ? `группа ${current.groupNumber}` : ""},
      "plan-reviewer": {icon:"✓", title:"Проверка плана", detail:current.groupNumber ? `группа ${current.groupNumber}` : ""},
      "step-executor": {icon:"▶", title:"Внедрение", detail:stepDetail, subject:step?.item?.title || ""},
      "step-verifier": {icon:"✓", title:"Проверка шага", detail:stepDetail, subject:step?.item?.title || ""},
      "final-auditor": {icon:"◎", title:"Финальная проверка", detail:AUDIT_LABELS[current.auditId] || "", subject:""},
      "repair-planner": {icon:"↻", title:"План исправлений", detail:""},
      "repair-plan-reviewer": {icon:"✓", title:"Проверка исправлений", detail:""},
      "repair-executor": {icon:"↻", title:"Исправление", detail:""},
      "repair-verifier": {icon:"✓", title:"Проверка исправления", detail:""},
      complete: {icon:"✓", title:"Готово", detail:""}
    };
    return stages[current.kind] || {icon:"◇", title:task.phaseLabel || "Умная память", detail:"", subject:""};
  }

  function presentWorkflowStage(task) {
    if (!task?.id && !task?.taskId) return null;
    const base = baseStage(task);
    const baseLabel = [base.title, base.detail].filter(Boolean).join(" · ");
    const status = String(task.status || "").toLowerCase();
    let tone = "running", title = base.title, detail = base.detail, icon = base.icon;
    if (task.pendingTransition) { tone = "confirming"; title = "Фиксация результата"; detail = baseLabel; icon = "◌"; }
    else if (status === "confirming") { tone = "confirming"; title = "Статус уточняется"; detail = baseLabel; icon = "◌"; }
    else if (status === "recovering") { tone = "recovering"; title = "Восстановление"; detail = baseLabel; icon = "↻"; }
    else if (status === "paused") { tone = "paused"; title = "Пауза"; detail = baseLabel; icon = "Ⅱ"; }
    else if (status === "needs-attention" || status === "failed" || status === "error") { tone = "attention"; title = "Требуется внимание"; detail = baseLabel; icon = "!"; }
    else if (status === "completed" || task.phase === "completed") { tone = "completed"; title = "Готово"; detail = ""; icon = "✓"; }
    else if (status === "waiting" || task.phase === "waiting-overlap") { tone = "waiting"; title = "Ожидание"; detail = baseLabel; icon = "…"; }
    else if (status === "discussion" || task.phase === "discussion") { tone = "paused"; title = "Обсуждение"; detail = "задача не запущена"; icon = "◇"; }
    return {tone, icon, title, detail, label:[title, detail].filter(Boolean).join(" · "), subject:base.subject || "", lastObservedAt:task.lastObservedAt || null};
  }

  return {presentWorkflowStage};
});
