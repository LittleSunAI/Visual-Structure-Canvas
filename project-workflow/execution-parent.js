"use strict";

// Backend provenance, never a lease or a public transfer command field.
function validateExecutionParent(value) {
  const keys = ["ownerType", "ownerId", "handoffId"];
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.keys(value).length !== keys.length || keys.some(key => !Object.prototype.hasOwnProperty.call(value, key))
    || !["project-content","ui-design"].includes(value.ownerType) || ![value.ownerId, value.handoffId].every(id => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(id))) {
    throw Object.assign(new Error("Native execution parent provenance is invalid."), {code: "EXECUTION_PARENT_INVALID"});
  }
  return {ownerType: value.ownerType, ownerId: value.ownerId, handoffId: value.handoffId};
}

function sameExecutionParent(left, right) {
  return left === undefined && right === undefined || Boolean(left && right
    && left.ownerType === right.ownerType && left.ownerId === right.ownerId && left.handoffId === right.handoffId);
}

// Shared native provenance predicate. It grants no execution/control authority;
// callers still prove owned roots, saved parent operation and queue admission.
function assertTransferredExecutionParent({run,handoff,snapshot,commandId,policy,baselineRef,fingerprint,code='EXECUTION_PARENT_INVALID'}){
  const parent=validateExecutionParent(run?.executionParent),native=handoff?.native,meta=snapshot?.artifact?.metadata;
  if(typeof fingerprint!=='function'||!native||handoff.childTaskId!==run.taskId||native.runId!==run.runId||native.transferRevision!==run.transferRevision||native.taskSnapshotRef!==run.documentRefs?.taskSnapshot
    ||meta?.schemaVersion!=='ProjectTaskTransfer.v5'||!sameExecutionParent(meta.executionParent,parent)||meta.projectId!==run.projectId||meta.taskId!==run.taskId||meta.runId!==run.runId||meta.commandId!==commandId||meta.commandHash!==native.commandHash||meta.transferRevision!==native.transferRevision||snapshot.artifact.bodyHash!==native.taskSnapshotHash
    ||baselineRef&&fingerprint(meta.baselineRef)!==fingerprint(baselineRef)||fingerprint(meta.settingsSnapshot)!==fingerprint(policy)||fingerprint(run.settingsSnapshot)!==fingerprint(policy)){
    throw Object.assign(new Error('Immutable native transfer does not confirm the saved parent relationship and policy.'),{code});
  }
  return parent;
}

module.exports = {validateExecutionParent, sameExecutionParent,assertTransferredExecutionParent};
