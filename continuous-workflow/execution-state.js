"use strict";

/** Простое состояние жизненного цикла выполнения, независимое от фаз и UI. */
const EXECUTION_STATES = Object.freeze(["idle", "running", "paused", "completed", "failed"]);
const FILE_EFFECT_STATES = Object.freeze(["planned", "started", "committed", "rejected", "unknown"]);

function clone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }

function inferExecutionState(legacy = {}, ledger = null) {
  const phase = String(legacy.phase || "discussion");
  if (phase === "completed") return "completed";
  if (phase === "discussion" || phase === "closed") return "idle";
  if (phase === "paused") return "paused";
  if (phase === "needs-attention") {
    const errorCode = legacy.error?.evidence?.find(item => item?.code)?.code || legacy.error?.code;
    const activeAttempt = (ledger?.attempts || []).find(item => item.attemptId === legacy.partSnapshot?.attemptId);
    const invoked = Boolean(activeAttempt && ["RUNNING", "COMPLETED", "FAILED"].includes(activeAttempt.status));
    if (errorCode === "RECONCILE_REQUIRED" && !invoked) return "paused";
    return "failed";
  }
  return new Set(["analysis", "implementation", "step-verification", "named-verification", "final-verification", "waiting-overlap"]).has(phase) ? "running" : "idle";
}

function normalizeExecutionState(value, legacy = {}, {ledger = null} = {}) {
  const source = value && typeof value === "object" ? value : {};
  const state = EXECUTION_STATES.includes(source.state) ? source.state : inferExecutionState(legacy, ledger);
  const phase = source.phase === undefined ? (legacy.phase || null) : source.phase;
  const cursor = source.cursor || legacy.cursor || null;
  const result = {
    version: 1,
    state,
    phase,
    cursor: clone(cursor),
    stepId: source.stepId ?? cursor?.stepId ?? legacy.activePart?.partId ?? null,
    stepIndex: Number.isInteger(source.stepIndex) ? source.stepIndex : null,
    stepTotal: Number.isInteger(source.stepTotal) ? source.stepTotal : Array.isArray(legacy.planSteps) ? legacy.planSteps.length : 0,
    pause: state === "paused" ? {reason: source.pause?.reason || legacy.error?.class || "user", checkpoint: clone(source.pause?.checkpoint || legacy.pauseResume || null), canResume: source.pause?.canResume !== false} : null,
    failure: state === "failed" ? {reason: source.failure?.reason || legacy.error?.class || "unknown", error: clone(source.failure?.error || legacy.error || null)} : null,
    updatedAt: source.updatedAt || legacy.updatedAt || new Date().toISOString()
  };
  return result;
}

function createFileEffect({effectId, target, state = "planned", operation = "write", stepId = null, evidence = null} = {}) {
  if (!effectId || !target) throw new Error("FileEffect requires effectId and target.");
  if (!FILE_EFFECT_STATES.includes(state)) throw new Error("Unknown FileEffect state.");
  return {version: 1, effectId: String(effectId), target: String(target), operation: String(operation), state, stepId: stepId ? String(stepId) : null, evidence: clone(evidence), updatedAt: new Date().toISOString()};
}

function transitionFileEffects(effects = [], nextState, predicate = () => true, evidence = null) {
  if (!FILE_EFFECT_STATES.includes(nextState)) throw new Error("Unknown FileEffect state.");
  return effects.map(effect => predicate(effect) ? {...effect, state: nextState, evidence: clone(evidence), updatedAt: new Date().toISOString()} : effect);
}

function appendFileEffects(existing = [], additions = []) {
  const byId = new Map(existing.map(effect => [effect.effectId, effect]));
  for (const effect of additions) byId.set(effect.effectId, effect);
  return [...byId.values()];
}

module.exports = {EXECUTION_STATES, FILE_EFFECT_STATES, inferExecutionState, normalizeExecutionState, createFileEffect, transitionFileEffects, appendFileEffects};
