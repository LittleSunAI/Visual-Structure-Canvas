"use strict";
const crypto = require("crypto");
function fault(message, code = "UI_DESIGN_PLAN_INVALID") {return Object.assign(new Error(message), {code});}
function normalizeUnits(units, screens = []) {
  if (!Array.isArray(units) || !units.length) throw fault("Нужен непустой порядок цельных экранов.");
  const ids = new Set();
  const next = units.map(unit => {
    if (!unit || !/^[a-zA-Z0-9_-]{1,100}$/.test(unit.screenId || "") || ids.has(unit.screenId)) throw fault("Экран плана имеет неверный или повторный ID.");
    ids.add(unit.screenId);
    if (unit.dependsOn !== undefined && (!Array.isArray(unit.dependsOn) || unit.dependsOn.some(id => typeof id !== "string"))) throw fault("Зависимости экрана должны быть списком ID.");
    const title = String(unit.title || screens.find(screen => screen.id === unit.screenId)?.title || unit.screenId).trim();
    return {screenId:unit.screenId, title, ...(unit.purpose ? {purpose:String(unit.purpose)} : {}), dependsOn:[...new Set(unit.dependsOn || [])]};
  });
  const visiting = new Set(), visited = new Set(), byId = new Map(next.map(unit => [unit.screenId, unit]));
  function visit(id) {
    if (visiting.has(id)) throw fault("Зависимости экранов образуют цикл.");
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of byId.get(id).dependsOn) {
      if (!ids.has(dependency)) throw fault("Зависимый экран не найден в плане.");
      visit(dependency);
    }
    visiting.delete(id); visited.add(id);
  }
  for (const id of ids) visit(id);
  return next;
}
function unitBasis(unit) {
  return crypto.createHash("sha256").update(JSON.stringify({screenId:unit.screenId, title:unit.title, purpose:unit.purpose || "", dependsOn:[...unit.dependsOn].sort()})).digest("hex");
}
function checkRevision(state, expectedRevision) {
  if (expectedRevision !== undefined && expectedRevision !== (state.plan?.revision || 0)) throw fault("План изменился; прочитайте актуальный порядок.", "UI_DESIGN_PLAN_STALE");
}
function proposePlan(state, units, {expectedRevision, authorJobId = null} = {}) {
  const next = normalizeUnits(units, state.screens);
  // Lost tool ACK must return the same proposal, including its accepted decision.
  if (authorJobId && state.plan?.authorJobId === authorJobId && JSON.stringify(state.plan.units) === JSON.stringify(next)) return state.plan;
  checkRevision(state, expectedRevision);
  state.plan = {revision:(state.plan?.revision || 0) + 1, units:next, authorJobId, acceptedBy:null};
  return state.plan;
}
function acceptPlan(state, {expectedRevision, jobId = null} = {}) {
  if (!state.plan) throw fault("Предложение плана ещё не сохранено.");
  checkRevision(state, expectedRevision);
  state.plan.acceptedBy ||= {jobId, revision:state.plan.revision};
  return state.plan;
}
module.exports = {normalizeUnits, unitBasis, proposePlan, acceptPlan};
