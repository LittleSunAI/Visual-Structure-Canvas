(function (root) {
  "use strict";

  const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
  const SESSION = /^ims_[A-Za-z0-9._:-]{1,124}$/u;
  const TERMINAL = new Set(["SUCCEEDED", "FAILED", "CANCELLED", "EXPIRED"]);
  const KINDS = new Set(["session", "preferences", "recovery", "status"]);
  const SUMMARY_KEYS = ["status", "checkedAt", "committedProjectRevision", "implementationSemanticRevision",
    "implementationDigest", "codeFingerprint", "postCheckFingerprint", "counts", "outcomeSetDigest", "postCheckPassed"];
  function exact(value, names) {
    return value && Object.getPrototypeOf(value) === Object.prototype &&
      Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
  }
  function validEvent(envelope) {
    if (!exact(envelope, ["projectId", "sessionId", "sequence", "event"]) ||
      typeof envelope.projectId !== "string" || !ID.test(envelope.projectId) ||
      !Number.isSafeInteger(envelope.sequence) || envelope.sequence < 1 ||
      !envelope.event || !KINDS.has(envelope.event.kind)) return false;
    const event = envelope.event;
    if (event.kind === "session") return SESSION.test(envelope.sessionId || "") &&
      exact(event, ["kind", "session"]) && event.session?.projectId === envelope.projectId &&
      exact(event.session, ["projectId", "sessionId", "command", "phase", "runStatus", "startedAt",
        "updatedAt", "progress", "result", "error"]) &&
      event.session.sessionId === envelope.sessionId &&
      ["RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", "RECOVERY_REQUIRED", "EXPIRED"].includes(event.session.runStatus) &&
      Number.isSafeInteger(event.session.progress?.completed) &&
      Number.isSafeInteger(event.session.progress?.total) &&
      event.session.progress.completed >= 0 && event.session.progress.completed <= event.session.progress.total &&
      event.session.progress.total <= 1000000 &&
      typeof event.session.progress.label === "string" && event.session.progress.label.length <= 80 &&
      (event.session.result === null || exact(event.session.result, SUMMARY_KEYS)) &&
      (event.session.error === null || exact(event.session.error, ["code", "message", "retryable"]) &&
        typeof event.session.error.message === "string" && event.session.error.message.length <= 500);
    if (event.kind === "preferences") return envelope.sessionId === null &&
      exact(event, ["kind", "preferences", "viewport"]) &&
      Number.isSafeInteger(event.preferences?.revision) && event.preferences.revision >= 0;
    if (event.kind === "status") return envelope.sessionId === null &&
      exact(event, ["kind", "effectiveMapStatus"]) &&
      exact(event.effectiveMapStatus, ["status", "invalidation"]) &&
      (event.effectiveMapStatus.status === null || ["CURRENT", "CURRENT_WITH_ATTENTION",
        "MISSING_CHECKED_NOT_FULLY_VERIFIED", "NOT_CONFIRMED"].includes(event.effectiveMapStatus.status)) &&
      (event.effectiveMapStatus.invalidation === null ||
        exact(event.effectiveMapStatus.invalidation, ["reason", "observedAt",
          "implementationSemanticRevision", "implementationDigest", "lastVerifiedSessionId"]));
    return SESSION.test(envelope.sessionId || "") &&
      exact(event, ["kind", "sessionId", "required"]) &&
      event.sessionId === envelope.sessionId && typeof event.required === "boolean";
  }

  class ImplementationMapEventClient {
    constructor({currentProjectId, onEvent} = {}) {
      if (typeof currentProjectId !== "function" || typeof onEvent !== "function")
        throw new TypeError("Invalid technical event client.");
      this.currentProjectId = currentProjectId;
      this.onEvent = onEvent;
      this.sequences = new Map();
      this.terminal = new Set();
    }

    accept(envelope) {
      if (!validEvent(envelope) || this.currentProjectId() !== envelope.projectId) return false;
      let encoded;
      try { encoded = JSON.stringify(envelope); } catch { return false; }
      if (typeof encoded !== "string" || new TextEncoder().encode(encoded).byteLength > 64 * 1024) return false;
      const key = `${envelope.projectId}\0${envelope.sessionId || "view"}`;
      const previous = this.sequences.get(key) || 0;
      if (envelope.sequence <= previous || this.terminal.has(key)) return false;
      this.sequences.set(key, envelope.sequence);
      if (envelope.event.kind === "session" && TERMINAL.has(envelope.event.session.runStatus))
        this.terminal.add(key);
      try { this.onEvent(envelope); } catch { /* Presentation cannot affect the background job. */ }
      return true;
    }
  }

  const exported = {ImplementationMapEventClient};
  if (typeof module !== "undefined" && module.exports) module.exports = exported;
  if (root) root.ImplementationMapEventClient = exported;
})(typeof window === "undefined" ? null : window);
