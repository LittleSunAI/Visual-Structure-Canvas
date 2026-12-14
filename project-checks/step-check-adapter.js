"use strict";

const RESULT_TO_OUTCOME = Object.freeze({continue:"pass", repeat:"findings", blocked:"unverified"});

function managedTurnEvidence(turn, result) {
  const threadId = typeof turn?.threadId === "string" ? turn.threadId.trim() : "";
  const turnId = typeof turn?.turnId === "string" ? turn.turnId.trim() : "";
  if (!threadId || !turnId) return [];
  return [{type:"managed-step-check", threadId, turnId, result,...(turn.modelId?{modelId:turn.modelId}:{}),...(turn.reasoningEffort?{reasoningEffort:turn.reasoningEffort}:{}),...(turn.usage?{usage:turn.usage}:{})}];
}

function adaptStepCheckTurn(turn = {}) {
  const result = typeof turn.stepCheckResult === "string" ? turn.stepCheckResult.trim().toLowerCase() : "";
  const outcome = RESULT_TO_OUTCOME[result];
  if (!outcome) return {outcome:"blocked", evidence:[], reason:"invalid-step-check-result"};
  const evidence = managedTurnEvidence(turn, result);
  if (!evidence.length) return {outcome:"blocked", evidence:[], reason:"invalid-step-check-evidence"};
  return {outcome, evidence,...(outcome==="unverified"?{reason:"checker-method-unavailable"}:{}),...(typeof turn.response==="string"&&turn.response.trim()?{notes:turn.response}:{})};
}

module.exports = {RESULT_TO_OUTCOME, adaptStepCheckTurn, managedTurnEvidence};
