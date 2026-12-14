"use strict";

const {TRANSITION_THRESHOLDS} = require("./matching-policy");

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const MECHANISM = /^imm_[A-Za-z0-9._:-]+$/u;
const OPERATION = /^imo_[A-Za-z0-9._:-]+$/u;
const FIELDS = ["transitionId", "kind", "oldCapsuleIds", "newLocalMechanismIds",
  "continuingMechanismId", "coverage", "score", "margin", "operationIds"];

function reject(message) { throw new TypeError(`Structural plan rejected: ${message}`); }
function exact(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}
function orderedIds(ids, pattern = ID) {
  return Array.isArray(ids) && ids.length > 0 && ids.length <= 64 &&
    ids.every(id => typeof id === "string" && pattern.test(id)) &&
    ids.every((id, index) => index === 0 || ids[index - 1] < id);
}
function uniqueOperationIds(ids) {
  return Array.isArray(ids) && ids.length > 0 && ids.length <= 65 &&
    ids.every(id => typeof id === "string" && OPERATION.test(id)) &&
    new Set(ids).size === ids.length;
}
function unit(value) { return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1; }

function validateStructuralPlan(plan) {
  if (!plan || !Array.isArray(plan.transitions) || !Array.isArray(plan.operations))
    reject("missing transitions or operations");
  const byOperation = new Map(plan.operations.map(item => [item.operationId, item]));
  if (byOperation.size !== plan.operations.length) reject("duplicate operation ID");
  if (plan.transitions.length && !["full-update", "rebuild"].includes(plan.command))
    reject("command cannot replace technical targets");
  const seenTransitions = new Set(), seenOld = new Set(), seenNew = new Set(),
    claimedOperations = new Set(), createdCapsules = new Set();
  for (const transition of plan.transitions) {
    if (!exact(transition, FIELDS) || !ID.test(transition.transitionId) ||
      seenTransitions.has(transition.transitionId) || !["split", "merge"].includes(transition.kind) ||
      !orderedIds(transition.oldCapsuleIds) || !orderedIds(transition.newLocalMechanismIds) ||
      transition.kind === "split" && (transition.oldCapsuleIds.length !== 1 || transition.newLocalMechanismIds.length < 2) ||
      transition.kind === "merge" && (transition.oldCapsuleIds.length < 2 || transition.newLocalMechanismIds.length !== 1) ||
      transition.continuingMechanismId !== null &&
        (typeof transition.continuingMechanismId !== "string" || !MECHANISM.test(transition.continuingMechanismId)) ||
      transition.coverage !== 1 || !unit(transition.score) || !unit(transition.margin) ||
      transition.score < TRANSITION_THRESHOLDS.cluster ||
      transition.margin < TRANSITION_THRESHOLDS.margin ||
      !uniqueOperationIds(transition.operationIds))
      reject("invalid structural transition");
    seenTransitions.add(transition.transitionId);
    for (const id of transition.oldCapsuleIds) {
      if (seenOld.has(id)) reject("old target overlaps another transition");
      seenOld.add(id);
    }
    for (const id of transition.newLocalMechanismIds) {
      if (seenNew.has(id)) reject("new mechanism overlaps another transition");
      seenNew.add(id);
    }
    const oldCovered = new Set(), newCovered = new Set();
    let continuing = null;
    for (const id of transition.operationIds) {
      const operation = byOperation.get(id);
      if (!operation || claimedOperations.has(id) || operation.transitionId !== transition.transitionId ||
        operation.writeAllowed !== true || !["CREATE", "UPDATE", "REMOVE"].includes(operation.action) ||
        !Array.isArray(operation.mutations) || !operation.mutations.length)
        reject("transition operation is missing or cannot write");
      claimedOperations.add(id);
      const old = transition.oldCapsuleIds.includes(operation.targetCapsuleId);
      const current = transition.newLocalMechanismIds.includes(operation.localMechanismId);
      if (operation.action === "REMOVE") {
        if (!old || operation.localMechanismId !== null ||
          operation.mutations[0]?.kind !== "remove-capsule" ||
          operation.mutations[0].capsuleId !== operation.targetCapsuleId ||
          operation.mutations[0].removeReason !== "structural_replacement")
          reject("replacement removal is incomplete");
      } else if (operation.action === "CREATE") {
        if (!current || old || !ID.test(operation.targetCapsuleId || "") ||
          !MECHANISM.test(operation.mechanismId || "") ||
          operation.mutations[0]?.kind !== "create-capsule" ||
          operation.mutations[0].capsuleId !== operation.targetCapsuleId ||
          operation.mutations[0].mechanismId !== operation.mechanismId ||
          createdCapsules.has(operation.targetCapsuleId))
          reject("replacement create is incomplete");
        createdCapsules.add(operation.targetCapsuleId);
      } else {
        if (!old || !current || continuing ||
          operation.mutations[0]?.kind !== "replace-capsule" ||
          operation.mutations[0].capsuleId !== operation.targetCapsuleId)
          reject("continuing identity is ambiguous");
        continuing = operation;
      }
      if (old) {
        if (oldCovered.has(operation.targetCapsuleId)) reject("old target has several actions");
        oldCovered.add(operation.targetCapsuleId);
      }
      if (current) {
        if (newCovered.has(operation.localMechanismId)) reject("new mechanism has several actions");
        newCovered.add(operation.localMechanismId);
      }
    }
    if (oldCovered.size !== transition.oldCapsuleIds.length ||
      newCovered.size !== transition.newLocalMechanismIds.length ||
      (continuing?.mechanismId || null) !== transition.continuingMechanismId)
      reject("replacement coverage or continuing identity is incomplete");
    const actualIds = plan.operations.filter(item => item.transitionId === transition.transitionId)
      .map(item => item.operationId);
    if (actualIds.length !== transition.operationIds.length ||
      actualIds.some((id, index) => id !== transition.operationIds[index]))
      reject("transition omits a linked operation");
  }
  if (plan.operations.some(item => item.transitionId !== null && !claimedOperations.has(item.operationId)))
    reject("operation references an unknown transition");
  if ([...createdCapsules].some(id => seenOld.has(id)))
    reject("replacement reuses a prior capsule ID");
  return {transitionCount: plan.transitions.length, operationCount: claimedOperations.size};
}

module.exports = {validateStructuralPlan};
