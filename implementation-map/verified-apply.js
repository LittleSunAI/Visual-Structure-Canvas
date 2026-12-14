"use strict";

const {sameCodeSnapshot} = require("./input-snapshot");
const {canonicalDigest, canonicalJson} = require("./canonical");
const {codeDiagnostics} = require("./outline-builder");
const {buildResultArtifact} = require("./result-builder");
const {validatePlanClosure} = require("./plan-contract");

function fail(code) { const error = new Error(code); error.code = code; throw error; }

function verifyRetainedResult(prior, {sessionId, plan, input, receipt, implementationDigest}) {
  try {
    const expected = buildResultArtifact({sessionId, command: plan.command, plan, input, receipt,
      implementationDigest, checkedAt: prior.result.checkedAt,
      postCheckFingerprint: prior.result.postCheckFingerprint}).summary;
    if (canonicalJson(prior.result) !== canonicalJson(expected)) fail("RECOVERY_REQUIRED");
  } catch { fail("RECOVERY_REQUIRED"); }
}

// Internal execution boundary. The caller owns the session and recovery closure;
// no renderer request can supply a plan to this function.
async function applyVerifiedPlan({repository, snapshotService, resultStore, closure, codeSnapshot, projectRoot, sessionKey, checkedAt, clock = () => new Date().toISOString(), onApplying = () => {}, verifyAdmission = () => {}, resourceGuard = () => {}, signal, recoveryRemoveEvidenceDigest = null, recoveryTransitionEvidenceDigest = null} = {}) {
  if (!repository || !snapshotService || !resultStore || !closure || !codeSnapshot ||
    typeof projectRoot !== "string" || !Buffer.isBuffer(sessionKey) || sessionKey.length !== 32 ||
    typeof checkedAt !== "string" || typeof clock !== "function" || typeof onApplying !== "function" ||
    typeof resourceGuard !== "function" || typeof verifyAdmission !== "function") throw new TypeError("Incomplete implementation execution context.");
  resourceGuard();
  const {sessionId, input, plan, draftManifest, draftContents, execution, certificate,
    removeEvidence, transitionEvidence} = closure;
  const {writes, removals} = validatePlanClosure({sessionId, plan, draftManifest,
    draftContents, execution, removeEvidence, transitionEvidence});
  const hasMutations = writes.length > 0 || removals.length > 0;
  if (input?.code?.fingerprint !== codeSnapshot.fingerprint ||
    input?.preconditions?.codeFingerprint !== codeSnapshot.fingerprint ||
    input?.projectId !== resultStore.projectId) throw new TypeError("Implementation execution inputs disagree.");
  if (canonicalDigest(input.code.inventory) !== canonicalDigest(codeSnapshot.inventory) ||
    canonicalDigest(input.code.readInputs) !== canonicalDigest(codeSnapshot.readInputs) ||
    canonicalDigest(input.code.diagnostics) !== canonicalDigest(codeDiagnostics(codeSnapshot)))
    throw new TypeError("Implementation source evidence disagrees with the plan input.");
  const materialization = input.preconditions.implementationSemanticRevision === 0 &&
    input.implementation.capsules.length === 0;
  if (materialization && !certificate || !materialization && !hasMutations && certificate) throw new TypeError("Initial materialization or no-op certificate is inconsistent.");
  if (hasMutations && !certificate) throw new TypeError("Mutation certificate is missing.");
  const noOp = !hasMutations && !materialization;
  const anticipated = noOp
    ? {noOp: true, implementationSemanticRevision: input.preconditions.implementationSemanticRevision}
    : {revision: Number.MAX_SAFE_INTEGER, implementationSemanticRevision: certificate.implementationSemanticRevision};
  const implementationDigest = certificate?.implementationDigest || closure.implementationDigest;
  // This checks the complete canonical result envelope against the 5 MiB bound
  // before any Canvas publication.
  buildResultArtifact({sessionId, command: plan.command, plan, input, receipt: anticipated,
    implementationDigest, checkedAt, postCheckFingerprint: codeSnapshot.fingerprint});
  resourceGuard();
  const snapshotOptions = {projectRoot, sessionKey, priorTargets: input.implementation.capsules.length,
    resourceGuard};
  const published = noOp ? null : await repository.readImplementationMapReceipt(closure,
    {recoveryRemoveEvidenceDigest, recoveryTransitionEvidenceDigest});
  const retained = await resultStore.getState();
  const prior = [retained.lastAttempt, retained.lastSuccessfulResult].find(item => item?.sessionId === sessionId);
  if (prior) {
    if (!noOp && !published) fail("RECOVERY_REQUIRED");
    const retainedReceipt = published || {noOp: true,
      implementationSemanticRevision: anticipated.implementationSemanticRevision,
      implementationDigest};
    verifyRetainedResult(prior, {sessionId, plan, input, receipt: retainedReceipt, implementationDigest});
    await resultStore.reconcileRetention();
    return {receipt: retainedReceipt, result: prior.result, sessionId};
  }
  if (published) await onApplying();
  let receipt = published;
  if (!receipt) {
    if (signal?.aborted) fail("CANCELLED");
    await snapshotService.verify(codeSnapshot, snapshotOptions);
    if (signal?.aborted) fail("CANCELLED");
    resourceGuard();
    await verifyAdmission();
    await onApplying();
    resourceGuard();
    await verifyAdmission();
    receipt = noOp
      ? await repository.confirmImplementationMapNoOp(closure)
      : await repository.applyImplementationMapPlan({authorization: {mode: "workspaceWrite"}}, closure);
  }
  let postCheckFingerprint = null;
  let current;
  try {
    current = await snapshotService.capture(snapshotOptions);
    if (sameCodeSnapshot(codeSnapshot, current)) postCheckFingerprint = current.fingerprint;
  } catch {
    // A known publication remains published; a failed post-check cannot certify it.
  } finally {
    current?.redactedTexts?.clear();
  }
  const result = buildResultArtifact({sessionId, command: plan.command, plan, input, receipt,
    implementationDigest: receipt.implementationDigest, checkedAt: clock(), postCheckFingerprint});
  await resultStore.saveResult(result.artifact, {successful: true});
  return {receipt, result: result.summary, sessionId};
}

// Recovery can only finish a publication whose repository receipt already
// exists. Draft bytes and model proof payloads are intentionally absent here.
async function reconcilePublishedPlan({receipt, snapshotService, resultStore, closure,
  codeSnapshot, projectRoot, sessionKey, clock = () => new Date().toISOString(),
  resourceGuard = () => {}} = {}) {
  if (!receipt || receipt.noOp || !snapshotService || !resultStore || !closure ||
    !codeSnapshot || typeof projectRoot !== "string" || !Buffer.isBuffer(sessionKey) ||
    sessionKey.length !== 32 || typeof clock !== "function" || typeof resourceGuard !== "function")
    throw new TypeError("Incomplete published recovery context.");
  const {sessionId, input, plan, certificate} = closure;
  if (input?.projectId !== resultStore.projectId ||
    receipt.implementationDigest !== certificate?.implementationDigest ||
    receipt.implementationSemanticRevision !== certificate.implementationSemanticRevision ||
    codeSnapshot.fingerprint !== input.code?.fingerprint) fail("RECOVERY_REQUIRED");
  const retained = await resultStore.getState();
  const prior = [retained.lastAttempt, retained.lastSuccessfulResult]
    .find(item => item?.sessionId === sessionId);
  if (prior) {
    verifyRetainedResult(prior, {sessionId, plan, input, receipt,
      implementationDigest: receipt.implementationDigest});
    await resultStore.reconcileRetention();
    return {receipt, result: prior.result, sessionId};
  }
  resourceGuard();
  let postCheckFingerprint = null, current;
  try {
    current = await snapshotService.capture({projectRoot, sessionKey,
      priorTargets: input.implementation.capsules.length, resourceGuard});
    if (sameCodeSnapshot(codeSnapshot, current)) postCheckFingerprint = current.fingerprint;
  } catch { /* A known publication remains published. */ }
  finally { current?.redactedTexts?.clear(); }
  const result = buildResultArtifact({sessionId, command: plan.command, plan, input, receipt,
    implementationDigest: receipt.implementationDigest, checkedAt: clock(), postCheckFingerprint});
  await resultStore.saveResult(result.artifact, {successful: true});
  return {receipt, result: result.summary, sessionId};
}

module.exports = {applyVerifiedPlan, reconcilePublishedPlan};
