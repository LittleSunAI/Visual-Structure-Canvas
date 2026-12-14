"use strict";

const SAFE_CODES = new Set([
  "revision_conflict",
  "cursor_stale",
  "permission_denied",
  "ownership_violation",
  "project_mismatch",
  "entity_unavailable",
  "entity_not_found",
  "validation_failed",
  "cycle_detected",
  "schema_unsupported",
  "resource_limit_exceeded",
  "attachment_unavailable",
  "store_locked",
  "store_read_only",
  "canonical_store_missing",
  "command_conflict",
  "io_error"
]);

class CanvasRepositoryError extends Error {
  constructor(code, message, options = {}) {
    super(String(message || "Canvas repository operation failed."));
    this.name = "CanvasRepositoryError";
    this.code = SAFE_CODES.has(code) ? code : "io_error";
    this.retryable = Boolean(options.retryable);
    if (Number.isInteger(options.currentRevision)) this.currentRevision = options.currentRevision;
    if (/^[a-f0-9]{64}$/u.test(String(options.currentSha256 || ""))) this.currentSha256 = String(options.currentSha256);
    if (options.incidentId) this.incidentId = String(options.incidentId);
    if (options.details && typeof options.details === "object") this.details = options.details;
  }

  toEnvelope() {
    return {
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      ...(Number.isInteger(this.currentRevision) ? {currentRevision: this.currentRevision} : {}),
      ...(this.currentSha256 ? {currentSha256: this.currentSha256} : {}),
      ...(this.incidentId ? {incidentId: this.incidentId} : {}),
      ...(this.details ? {details: this.details} : {})
    };
  }
}

function fail(code, message, options) {
  throw new CanvasRepositoryError(code, message, options);
}

function asCanvasError(error, incidentId = null) {
  if (error instanceof CanvasRepositoryError) return error;
  return new CanvasRepositoryError("io_error", "Canvas storage operation failed.", {
    retryable: ["EACCES", "EBUSY", "EMFILE", "ENFILE", "ENOSPC", "EPERM"].includes(error?.code),
    incidentId
  });
}

module.exports = {CanvasRepositoryError, asCanvasError, fail};
