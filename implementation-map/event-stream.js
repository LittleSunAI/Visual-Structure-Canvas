"use strict";

const {sessionProgress, PROGRESS_PHASES} = require("./session-progress");

const CHANNEL = "implementation-map:v1:event";
const MAX_BYTES = 64 * 1024;
const MIN_INTERVAL_MS = 200;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SESSION = /^ims_[A-Za-z0-9._:-]{1,124}$/u;
const SHA = /^[a-f0-9]{64}$/u;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u;
const TERMINAL = new Set(["SUCCEEDED", "FAILED", "CANCELLED", "EXPIRED"]);

function invalid() { const error = new TypeError("Invalid implementation-map event."); error.code = "INVALID_REQUEST"; throw error; }
function exact(value, names) {
  return value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}
function isoTime(value) {
  if (typeof value !== "string" || !TIME.test(value)) return false;
  const millis = Date.parse(value);
  return Number.isFinite(millis) && new Date(millis).toISOString() === value;
}
function resultSummary(result) {
  if (result === null) return;
  if (!exact(result, ["status", "checkedAt", "committedProjectRevision", "implementationSemanticRevision",
    "implementationDigest", "codeFingerprint", "postCheckFingerprint", "counts", "outcomeSetDigest", "postCheckPassed"]) ||
    !["CURRENT", "CURRENT_WITH_ATTENTION", "MISSING_CHECKED_NOT_FULLY_VERIFIED", "NOT_CONFIRMED"].includes(result.status) ||
    !isoTime(result.checkedAt) ||
    result.committedProjectRevision !== null && (!Number.isSafeInteger(result.committedProjectRevision) || result.committedProjectRevision < 0) ||
    !Number.isSafeInteger(result.implementationSemanticRevision) || result.implementationSemanticRevision < 0 ||
    !SHA.test(result.implementationDigest) || !SHA.test(result.codeFingerprint) ||
    result.postCheckFingerprint !== null && !SHA.test(result.postCheckFingerprint) ||
    !SHA.test(result.outcomeSetDigest) || typeof result.postCheckPassed !== "boolean" ||
    !exact(result.counts, ["created", "updated", "removed", "unchanged", "attention"]) ||
    Object.values(result.counts).some(value => !Number.isSafeInteger(value) || value < 0) ||
    result.committedProjectRevision === null &&
      (result.counts.created !== 0 || result.counts.updated !== 0 || result.counts.removed !== 0) ||
    result.postCheckPassed !== (result.postCheckFingerprint === result.codeFingerprint) ||
    !result.postCheckPassed && result.status !== "NOT_CONFIRMED" ||
    result.postCheckPassed && (result.status === "NOT_CONFIRMED" ||
      result.status === "CURRENT" && result.counts.attention !== 0 ||
      result.status === "CURRENT_WITH_ATTENTION" && result.counts.attention === 0)) invalid();
}
function checkSession(projectId, session) {
  if (!exact(session, ["projectId", "sessionId", "command", "phase", "runStatus", "startedAt",
    "updatedAt", "progress", "result", "error"]) ||
    session.projectId !== projectId || !SESSION.test(session.sessionId || "") ||
    !["full-update", "add-missing", "rebuild"].includes(session.command) ||
    !PROGRESS_PHASES.includes(session.phase) ||
    !["RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", "RECOVERY_REQUIRED", "EXPIRED"].includes(session.runStatus) ||
    !isoTime(session.startedAt) || !isoTime(session.updatedAt) ||
    session.error !== null && (!exact(session.error, ["code", "message", "retryable"]) ||
      typeof session.error.code !== "string" || !ID.test(session.error.code) ||
      typeof session.error.message !== "string" || session.error.message.length > 500 ||
      /[\r\n]/u.test(session.error.message) || typeof session.error.retryable !== "boolean")) invalid();
  resultSummary(session.result);
  if (session.result !== null && (
    session.command === "add-missing" && !["MISSING_CHECKED_NOT_FULLY_VERIFIED", "NOT_CONFIRMED"].includes(session.result.status) ||
    session.command !== "add-missing" && session.result.status === "MISSING_CHECKED_NOT_FULLY_VERIFIED")) invalid();
  const progress = sessionProgress(session);
  if (!exact(session.progress, ["completed", "total", "label"]) ||
    session.progress.completed !== progress.completed || session.progress.total !== progress.total ||
    session.progress.label !== progress.label) invalid();
}

class ImplementationMapEventStream {
  constructor({projectId, send, clock = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout} = {}) {
    if (typeof projectId !== "string" || !ID.test(projectId) || typeof send !== "function" ||
      typeof clock !== "function" || typeof setTimer !== "function" || typeof clearTimer !== "function") invalid();
    Object.assign(this, {projectId, send, clock, setTimer, clearTimer});
    this.sessions = new Map();
  }

  publishSession(session) {
    const snapshot = structuredClone(session);
    checkSession(this.projectId, snapshot);
    const terminal = TERMINAL.has(snapshot.runStatus);
    let record = this.sessions.get(snapshot.sessionId);
    if (!record) {
      record = {sequence: 0, lastSentAt: -Infinity, terminal: false, pending: null, timer: null};
      this.sessions.set(snapshot.sessionId, record);
    }
    if (record.terminal) return false;
    if (terminal) {
      if (record.timer !== null) this.clearTimer(record.timer);
      record.timer = null; record.pending = null;
      this.emit(snapshot.sessionId, record, {kind: "session", session: snapshot}, true);
      return true;
    }
    const now = this.clock();
    if (now - record.lastSentAt >= MIN_INTERVAL_MS) {
      if (record.timer !== null) this.clearTimer(record.timer);
      record.timer = null; record.pending = null;
      this.emit(snapshot.sessionId, record, {kind: "session", session: snapshot});
      return true;
    }
    record.pending = {kind: "session", session: snapshot};
    if (record.timer === null) record.timer = this.setTimer(() => {
      record.timer = null;
      const pending = record.pending; record.pending = null;
      if (pending && !record.terminal) this.emit(snapshot.sessionId, record, pending);
    }, Math.max(0, MIN_INTERVAL_MS - (now - record.lastSentAt)));
    return false;
  }

  publishStatus(effectiveMapStatus) {
    const value = structuredClone(effectiveMapStatus);
    if (!exact(value, ["status", "invalidation"]) ||
      value.status !== null && !["CURRENT", "CURRENT_WITH_ATTENTION",
        "MISSING_CHECKED_NOT_FULLY_VERIFIED", "NOT_CONFIRMED"].includes(value.status) ||
      value.invalidation !== null && (!exact(value.invalidation,
        ["reason", "observedAt", "implementationSemanticRevision", "implementationDigest", "lastVerifiedSessionId"]) ||
        !["CODE_DRIFT", "ANALYSIS_FAILED", "SCHEMA_POLICY_DRIFT", "RECOVERY_REQUIRED"].includes(value.invalidation.reason) ||
        !isoTime(value.invalidation.observedAt) ||
        !Number.isSafeInteger(value.invalidation.implementationSemanticRevision) ||
        value.invalidation.implementationSemanticRevision < 0 || !SHA.test(value.invalidation.implementationDigest) ||
        value.invalidation.lastVerifiedSessionId !== null &&
          !SESSION.test(value.invalidation.lastVerifiedSessionId) || value.status !== "NOT_CONFIRMED")) invalid();
    const record = this.view || {sequence: 0, lastSentAt: -Infinity, terminal: false};
    this.view = record;
    this.emit(null, record, {kind: "status", effectiveMapStatus: value});
  }

  emit(sessionId, record, event, terminal = false) {
    const payload = {projectId: this.projectId, sessionId, sequence: record.sequence + 1, event};
    if (Buffer.byteLength(JSON.stringify(payload), "utf8") > MAX_BYTES) invalid();
    record.sequence += 1;
    record.lastSentAt = this.clock();
    record.terminal = terminal;
    try { this.send(CHANNEL, payload); } catch { /* Renderer delivery cannot change a committed job. */ }
  }

  close() {
    for (const record of this.sessions.values()) if (record.timer !== null) this.clearTimer(record.timer);
    this.sessions.clear();
  }
}

module.exports = {ImplementationMapEventStream, validateSessionSummary: checkSession,
  validateResultSummary: resultSummary, CHANNEL};
