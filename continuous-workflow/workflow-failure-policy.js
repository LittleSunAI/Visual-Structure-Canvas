const TRANSIENT_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "TURN_TIMEOUT", "EAI_AGAIN", "SERVICE_UNAVAILABLE", "SERVER_OVERLOADED", "RATE_LIMIT_RETRY", "PROJECT_SCAN_UNSTABLE"]);
const QUOTA_CODES = new Set(["INSUFFICIENT_QUOTA", "RESOURCE_EXHAUSTED", "QUOTA_EXCEEDED", "USAGE_LIMIT_EXCEEDED"]);
const ACCESS_CODES = new Set(["EACCES", "EPERM", "ACCESS_DENIED", "PERMISSION_DENIED", "AUTH_REQUIRED"]);
const MISSING_SOURCE_CODES = new Set(["ENOENT", "MISSING_SOURCE", "SOURCE_TOMBSTONED", "SOURCE_CHANGED"]);
const INVALID_TASK_CODES = new Set(["INVALID_TASK", "INVALID_PLAN", "REVISION_CONFLICT", "PROTOCOL_ERROR", "TIMELINE_CORRUPTION"]);

function normalizeCode(error) {
  return String(error?.code || error?.data?.code || error?.name || "").trim().toUpperCase();
}

function sanitizedEvidence(error) {
  return [{kind: "provider-error", code: normalizeCode(error) || "UNKNOWN", message: String(error?.message || "Неизвестная ошибка").slice(0, 500)}];
}

function classifyFailure(error, {externalOutcomeUnknown = false, cancelled = false, shutdown = false} = {}) {
  const code = normalizeCode(error);
  if (shutdown) return {class: "shutdown", retryable: false, retryAfterMs: null, evidence: sanitizedEvidence(error)};
  if (cancelled) return {class: "cancelled", retryable: false, retryAfterMs: null, evidence: sanitizedEvidence(error)};
  if (externalOutcomeUnknown) return {class: "ambiguous-external", retryable: false, retryAfterMs: null, evidence: sanitizedEvidence(error)};
  if (TRANSIENT_CODES.has(code)) return {class: "transient", retryable: true, retryAfterMs: Number(error?.retryAfterMs || error?.data?.retry_after_ms) || null, evidence: sanitizedEvidence(error)};
  if (QUOTA_CODES.has(code)) return {class: "quota", retryable: false, retryAfterMs: null, evidence: sanitizedEvidence(error)};
  if (ACCESS_CODES.has(code)) return {class: "access", retryable: false, retryAfterMs: null, evidence: sanitizedEvidence(error)};
  if (MISSING_SOURCE_CODES.has(code)) return {class: "missing-source", retryable: false, retryAfterMs: null, evidence: sanitizedEvidence(error)};
  if (INVALID_TASK_CODES.has(code)) return {class: "invalid-task", retryable: false, retryAfterMs: null, evidence: sanitizedEvidence(error)};
  return {class: "permanent", retryable: false, retryAfterMs: null, evidence: sanitizedEvidence(error)};
}

function retryDelay(decision, attempt, {baseMs = 1000, maxMs = 30000} = {}) {
  if (!decision?.retryable || attempt < 1) return null;
  const providerCode=String(decision?.evidence?.[0]?.code||"").toUpperCase();
  const capacityFailure=["SERVER_OVERLOADED","SERVICE_UNAVAILABLE","RATE_LIMIT_RETRY"].includes(providerCode);
  const effectiveBase=capacityFailure?Math.max(baseMs,10000):baseMs,effectiveMax=capacityFailure?Math.max(maxMs,60000):maxMs;
  if (Number.isFinite(decision.retryAfterMs) && decision.retryAfterMs >= 0) return Math.min(decision.retryAfterMs, effectiveMax);
  return Math.min(effectiveBase * (2 ** Math.min(attempt - 1, 10)), effectiveMax);
}

module.exports = {classifyFailure, retryDelay, normalizeCode};
