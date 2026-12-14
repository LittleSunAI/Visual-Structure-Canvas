"use strict";

const crypto = require("node:crypto");
const {canonicalJson, canonicalDigest} = require("./canonical");

const MAX_RESULT_BYTES = 5 * 1024 * 1024;
const ORDER = Object.freeze(["created", "updated", "removed", "unchanged", "attention"]);
const KIND = Object.freeze({CREATE: "created", UPDATE: "updated", REMOVE: "removed", NO_CHANGE: "unchanged", ATTENTION: "attention"});
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u;
const SHA = /^[a-f0-9]{64}$/u;

function isoTime(value) {
  if (typeof value !== "string" || !TIME.test(value)) return false;
  try { return new Date(value).toISOString() === value; } catch { return false; }
}

function sha256(value) { return crypto.createHash("sha256").update(value, "utf8").digest("hex"); }
function encodedBytes(value) { return Buffer.byteLength(JSON.stringify(value).slice(1, -1), "utf8"); }

function boundedPrefix(value, maximum) {
  let result = "";
  for (const scalar of value) {
    if (encodedBytes(result + scalar) > maximum) break;
    result += scalar;
  }
  return result;
}

function boundedSuffix(value, maximum) {
  let result = "";
  for (const scalar of [...value].reverse()) {
    if (encodedBytes(scalar + result) > maximum) break;
    result = scalar + result;
  }
  return result;
}

function displayPath(path) {
  if (typeof path !== "string" || !path || path !== path.normalize("NFC")) throw new TypeError("Invalid outcome evidence path.");
  if (encodedBytes(path) <= 160) return path;
  return `${boundedPrefix(path, 78)}…${boundedSuffix(path, 79)}`;
}

function boundedGrounds(value) {
  if (typeof value !== "string" || !value || value !== value.normalize("NFC")) throw new TypeError("Invalid outcome grounds.");
  if (encodedBytes(value) <= 160) return value;
  const result = `${boundedPrefix(value, 157)}…`;
  if (!result || encodedBytes(result) > 160) throw new TypeError("Invalid bounded outcome grounds.");
  return result;
}

function diagnosticGrounds(diagnostic, ordinal) {
  if (typeof diagnostic.scope !== "string" || !diagnostic.scope) return boundedGrounds(diagnostic.message);
  // The row sorter has no scope field. Keep a short path and a stable index in
  // grounds so equal diagnostic messages from different files remain distinct.
  return boundedGrounds(`${boundedPrefix(diagnostic.message, 76)} · ${boundedSuffix(diagnostic.scope, 57)} (${ordinal})`);
}

function outcomeEvidence(ref) {
  if (!ref || typeof ref.path !== "string" || !SHA.test(ref.digest)) throw new TypeError("Invalid outcome evidence.");
  return {displayPath: displayPath(ref.path), pathDigest: sha256(ref.path), moduleId: ref.moduleId || null, symbolId: ref.symbolId || null, evidenceDigest: ref.digest, redacted: ref.redacted === true};
}

function compareCodePoints(left, right) {
  const a = [...left], b = [...right];
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) {
    const difference = a[index].codePointAt(0) - b[index].codePointAt(0);
    if (difference) return difference < 0 ? -1 : 1;
  }
  return Math.sign(a.length - b.length);
}

function outcomeSort(left, right) {
  const kind = ORDER.indexOf(left.kind) - ORDER.indexOf(right.kind);
  if (kind) return kind;
  for (const key of ["capsuleId", "mechanismId", "grounds"]) {
    const a = left[key], b = right[key];
    if (a === b) continue;
    if (a === null) return -1;
    if (b === null) return 1;
    return compareCodePoints(a, b);
  }
  return 0;
}

function buildResultArtifact({sessionId, command, plan, input, receipt, implementationDigest, checkedAt, postCheckFingerprint} = {}) {
  if (!/^ims_[A-Za-z0-9._:-]+$/u.test(sessionId) || !["full-update", "add-missing", "rebuild"].includes(command) || plan?.command !== command || !Array.isArray(plan.operations) || !input?.preconditions || !SHA.test(input.preconditions.codeFingerprint) || !SHA.test(implementationDigest) || !isoTime(checkedAt)) throw new TypeError("Invalid terminal result input.");
  if (postCheckFingerprint !== null && !SHA.test(postCheckFingerprint)) throw new TypeError("Invalid code post-check.");
  const mutated = plan.operations.some(item => item.writeAllowed === true);
  if (mutated && (!receipt || receipt.noOp === true || !Number.isSafeInteger(receipt.revision) || !Number.isSafeInteger(receipt.implementationSemanticRevision))) throw new TypeError("Mutation result needs a committed receipt.");
  if (!mutated && (!receipt || receipt.noOp !== true && !Number.isSafeInteger(receipt.revision))) throw new TypeError("No-op result needs confirmation or first materialization receipt.");
  const byOperationId = new Map(plan.operations.map(item => [item.operationId, item]));
  const graphAffected = new Set(plan.operations.filter(item => item.action === "GRAPH_UPDATE")
    .flatMap(item => item.dependencies.map(id => byOperationId.get(id)?.targetCapsuleId).filter(Boolean)));
  const mapped = plan.operations.filter(item => item.action !== "GRAPH_UPDATE").map(item => {
    const kind = item.action === "NO_CHANGE" && graphAffected.has(item.targetCapsuleId)
      ? "updated" : KIND[item.action];
    if (!kind) throw new TypeError("Unknown plan outcome.");
    if (kind !== "attention" && (!item.targetCapsuleId || !item.mechanismId))
      throw new TypeError("A technical outcome needs its target and mechanism IDs.");
    return {kind, capsuleId: item.targetCapsuleId || null, mechanismId: item.mechanismId || null, grounds: boundedGrounds(item.grounds), evidence: item.evidence?.length ? [outcomeEvidence(item.evidence[0])] : []};
  });
  const seenDiagnostics = new Set();
  let diagnosticOrdinal = 0;
  for (const diagnostic of plan.diagnostics || []) if (diagnostic.severity === "attention") {
    const identity = canonicalJson([diagnostic.code || null, diagnostic.scope || null, diagnostic.message]);
    if (seenDiagnostics.has(identity)) continue;
    seenDiagnostics.add(identity);
    diagnosticOrdinal += 1;
    const source = input.code?.inventory?.find(item => item.path === diagnostic.scope);
    mapped.push({kind: "attention", capsuleId: null, mechanismId: null,
      grounds: diagnosticGrounds(diagnostic, diagnosticOrdinal), evidence: source ? [outcomeEvidence({
        path: source.path, digest: source.sha256, moduleId: null, symbolId: null,
        redacted: diagnostic.code === "REDACTED_SOURCE"})] : []});
  }
  const seenGlobal = new Set(), outcomes = mapped.filter(item => {
    if (item.kind !== "attention" || item.capsuleId !== null || item.mechanismId !== null) return true;
    const key = canonicalJson(item);
    if (seenGlobal.has(key)) return false;
    seenGlobal.add(key); return true;
  });
  if (seenGlobal.size > 64) throw new TypeError("Too many global technical diagnostics.");
  outcomes.sort(outcomeSort);
  for (let index = 1; index < outcomes.length; index += 1) if (!outcomeSort(outcomes[index - 1], outcomes[index])) throw new TypeError("Duplicate outcome row.");
  const counts = Object.fromEntries(ORDER.map(kind => [kind, outcomes.filter(item => item.kind === kind).length]));
  if (receipt.noOp === true && (counts.created || counts.updated || counts.removed))
    throw new TypeError("A no-op result cannot report semantic mutations.");
  const postCheckPassed = postCheckFingerprint === input.preconditions.codeFingerprint;
  const status = !postCheckPassed ? "NOT_CONFIRMED" : command === "add-missing" ? "MISSING_CHECKED_NOT_FULLY_VERIFIED" : counts.attention ? "CURRENT_WITH_ATTENTION" : "CURRENT";
  const payload = {
    status, checkedAt,
    committedProjectRevision: receipt.noOp === true ? null : receipt.revision,
    implementationSemanticRevision: receipt.implementationSemanticRevision,
    implementationDigest,
    codeFingerprint: input.preconditions.codeFingerprint,
    postCheckFingerprint,
    counts,
    outcomeSetDigest: canonicalDigest(outcomes),
    outcomes,
    postCheckPassed
  };
  const unsigned = {format: "vsc.implementation-map.result/v1", schemaVersion: 1, sessionId, createdAt: checkedAt, payload};
  const artifact = {...unsigned, digest: canonicalDigest(unsigned)};
  if (Buffer.byteLength(canonicalJson(artifact), "utf8") > MAX_RESULT_BYTES) { const error = new RangeError("Implementation result exceeds 5 MiB."); error.code = "RESOURCE_LIMIT"; throw error; }
  const {outcomes: _rows, ...summary} = payload;
  return {artifact, summary};
}

module.exports = {MAX_RESULT_BYTES, displayPath, boundedGrounds, outcomeSort, buildResultArtifact};
