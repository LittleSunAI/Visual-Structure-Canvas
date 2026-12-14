"use strict";

const {validateSessionSummary, validateResultSummary} = require("./event-stream");
const {validateViewPreferences} = require("./view-preferences");
const {validateCertificate} = require("./spaces");
const {validateOutcomeRef} = require("./result-pagination");
const {outcomeSort} = require("./result-builder");
const {PROGRESS_PHASES} = require("./session-progress");

const SHA = /^[a-f0-9]{64}$/u;
const SESSION = /^ims_[A-Za-z0-9._:-]{1,124}$/u;

function invalid() { throw new TypeError("Invalid implementation-map response."); }
function exact(value, names) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).length !== names.length || names.some(name => !Object.hasOwn(value, name))) invalid();
}
function revision(value) { if (!Number.isSafeInteger(value) || value < 0) invalid(); }
function viewport(value) {
  exact(value, ["x", "y", "zoom"]);
  if (![value.x, value.y, value.zoom].every(Number.isFinite) || value.zoom < 0.05 || value.zoom > 8) invalid();
}
function viewports(value) {
  exact(value, ["ideas", "implementation"]);
  viewport(value.ideas); viewport(value.implementation);
}
function session(projectId, value) {
  if (value !== null) validateSessionSummary(projectId, value);
}
function result(value) {
  if (value === null) return;
  exact(value, ["sessionId", "result"]);
  if (typeof value.sessionId !== "string" || !SESSION.test(value.sessionId) || value.result === null) invalid();
  validateResultSummary(value.result);
}

function validateResponse(method, value, request) {
  const projectId = request.projectId;
  switch (method) {
    case "get-state":
      exact(value, ["projectId", "updateAvailable", "lifecycle", "certificate", "activeSession", "lastAttempt",
        "lastSuccessfulResult", "knownSourceChangedAt", "effectiveMapStatus", "viewPreferences", "viewport"]);
      if (value.projectId !== projectId || typeof value.updateAvailable !== "boolean" ||
        !["absent", "ready"].includes(value.lifecycle) ||
        value.lifecycle === "absent" && value.certificate !== null) invalid();
      if (value.certificate !== null) validateCertificate(value.certificate, value.certificate?.implementationSemanticRevision);
      session(projectId, value.activeSession);
      session(projectId, value.lastAttempt);
      result(value.lastSuccessfulResult);
      exact(value.effectiveMapStatus, ["status", "invalidation"]);
      if (value.effectiveMapStatus.status !== null && !["CURRENT", "CURRENT_WITH_ATTENTION",
        "MISSING_CHECKED_NOT_FULLY_VERIFIED", "NOT_CONFIRMED"].includes(value.effectiveMapStatus.status) ||
        value.lifecycle === "absent" && value.effectiveMapStatus.status !== null ||
        value.lifecycle === "ready" && value.effectiveMapStatus.status === null) invalid();
      if (value.effectiveMapStatus.invalidation !== null) {
        const record = value.effectiveMapStatus.invalidation;
        exact(record, ["reason", "observedAt", "implementationSemanticRevision", "implementationDigest", "lastVerifiedSessionId"]);
        if (!["CODE_DRIFT", "ANALYSIS_FAILED", "SCHEMA_POLICY_DRIFT", "RECOVERY_REQUIRED"].includes(record.reason) ||
          !Number.isFinite(Date.parse(record.observedAt)) || !Number.isSafeInteger(record.implementationSemanticRevision) ||
          record.implementationSemanticRevision < 0 || !SHA.test(record.implementationDigest) ||
          record.lastVerifiedSessionId !== null && !SESSION.test(record.lastVerifiedSessionId) ||
          value.effectiveMapStatus.status !== "NOT_CONFIRMED") invalid();
      }
      if (value.knownSourceChangedAt !== null && (typeof value.knownSourceChangedAt !== "string" ||
        !Number.isFinite(Date.parse(value.knownSourceChangedAt)))) invalid();
      validateViewPreferences(value.viewPreferences);
      viewports(value.viewport);
      break;
    case "start":
    case "reconcile":
      validateSessionSummary(projectId, value);
      if (method === "start" && value.command !== request.command ||
        method === "reconcile" && value.sessionId !== request.sessionId) invalid();
      break;
    case "cancel":
      exact(value, ["accepted", "phase"]);
      if (typeof value.accepted !== "boolean" ||
        value.phase !== null && !PROGRESS_PHASES.includes(value.phase) ||
        value.accepted && value.phase === null) invalid();
      break;
    case "list-outcomes":
      exact(value, ["sessionId", "outcomeSetDigest", "kind", "items", "nextCursor"]);
      if (value.sessionId !== request.sessionId || value.kind !== request.kind ||
        typeof value.outcomeSetDigest !== "string" || !SHA.test(value.outcomeSetDigest) ||
        !Array.isArray(value.items) || value.items.length > request.limit ||
        value.nextCursor !== null && (typeof value.nextCursor !== "string" ||
          !/^[A-Za-z0-9_-]{1,256}$/u.test(value.nextCursor))) invalid();
      for (const item of value.items) {
        validateOutcomeRef(item);
        if (item.kind !== request.kind) invalid();
      }
      for (let i = 1; i < value.items.length; i += 1)
        if (outcomeSort(value.items[i - 1], value.items[i]) >= 0) invalid();
      if (value.nextCursor !== null && value.items.length === 0) invalid();
      break;
    case "arrange":
      exact(value, ["projectRevision", "layoutRevision"]);
      revision(value.projectRevision); revision(value.layoutRevision);
      break;
    case "set-view-preferences":
      exact(value, ["preferences", "viewport"]);
      validateViewPreferences(value.preferences);
      viewports(value.viewport);
      break;
    default: invalid();
  }
  return value;
}

module.exports = {validateResponse};
