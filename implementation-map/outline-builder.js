"use strict";

const crypto = require("node:crypto");
const {canonicalDigest} = require("./canonical");
const {mechanismConfidence} = require("./matching-policy");
const {PROFILE_LIMITS, validateModelAnswer} = require("./model-contracts");
const {normalizedPath} = require("./source-policy");

const DIAGNOSTICS = Object.freeze({
  UNSUPPORTED_SOURCE: {severity: "blocking", message: "Область содержит неподдерживаемый исходный код."},
  OVERSIZED_SOURCE: {severity: "blocking", message: "Исходный файл превышает допустимый размер."},
  INVALID_SOURCE_ENCODING: {severity: "blocking", message: "Исходный файл не является корректным текстом UTF-8."},
  REDACTED_SOURCE: {severity: "attention", message: "Часть значений скрыта политикой приватности."}
});

function digest(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function evidenceKey(ref) {
  return [ref.path, ref.moduleId || "", ref.symbolId || "", ref.digest].join("\0");
}

function makeEvidenceCatalog(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.inventory) || !Array.isArray(snapshot.readInputs)) throw new TypeError("Invalid code snapshot.");
  const reads = new Map(snapshot.readInputs.map(item => [item.path, item]));
  if (reads.size !== snapshot.readInputs.length) throw new TypeError("Duplicate read input.");
  const catalog = new Map();
  for (const item of snapshot.inventory) {
    normalizedPath(item.path);
    const read = reads.get(item.path);
    if (!read) continue;
    if (read.sha256 !== item.sha256 || !/^[a-f0-9]{64}$/u.test(item.sha256)) throw new TypeError("Inconsistent evidence source.");
    const moduleId = item.language === "config" ? null : `mod_${digest(item.path).slice(0, 24)}`;
    const ref = {path: item.path, moduleId, symbolId: null, byteRange: null, digest: item.sha256, redacted: read.redactionCount > 0};
    const key = `ev_${digest(`${item.path}\0${item.sha256}`).slice(0, 24)}`;
    if (catalog.has(key)) throw new TypeError("Evidence key collision.");
    catalog.set(key, ref);
  }
  return catalog;
}

function resolvedEvidence(keys, catalog) {
  const refs = keys.map(key => {
    const ref = catalog.get(key);
    if (!ref) throw new TypeError("Unknown evidence key.");
    return {...ref};
  });
  if (new Set(refs.map(evidenceKey)).size !== refs.length) throw new TypeError("Duplicate resolved evidence.");
  return refs.sort((a, b) => evidenceKey(a) < evidenceKey(b) ? -1 : evidenceKey(a) > evidenceKey(b) ? 1 : 0);
}

function codeDiagnostics(snapshot) {
  const rows = [];
  for (const item of snapshot.diagnostics || []) {
    const definition = DIAGNOSTICS[item.code];
    if (!definition || item.severity !== definition.severity || typeof item.scope !== "string") throw new TypeError("Invalid code coverage diagnostic.");
    normalizedPath(item.scope);
    rows.push({code: item.code, severity: definition.severity, scope: item.scope, message: definition.message});
  }
  const keys = rows.map(item => `${item.code}\0${item.scope}`);
  if (new Set(keys).size !== rows.length) throw new TypeError("Duplicate code coverage diagnostic.");
  if (rows.length > 64) throw new RangeError("Too many code coverage diagnostics.");
  return rows.sort((a, b) => a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : a.code < b.code ? -1 : a.code > b.code ? 1 : 0);
}

function buildCanonicalOutline(answer, {snapshot, profile = "small", review} = {}) {
  if (!PROFILE_LIMITS[profile]) throw new TypeError("A supported profile is required.");
  const catalog = makeEvidenceCatalog(snapshot);
  if (!review || validateModelAnswer("review", review, {profile, evidenceKeys: [...catalog.keys()]}).verdict !== "pass") throw new TypeError("A passing outline review is required.");
  const validated = validateModelAnswer("outline", answer, {profile, evidenceKeys: [...catalog.keys()]});
  const diagnostics = codeDiagnostics(snapshot);
  const ordered = [...validated.mechanisms].sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  if (ordered.length === 0 && snapshot.inventory.some(item => item.language !== "config") && !diagnostics.some(item => item.severity === "blocking")) throw new TypeError("Nonempty source inventory has no mechanisms.");
  const ids = new Map(ordered.map((item, index) => [item.key, `local_${String(index + 1).padStart(6, "0")}`]));
  let relationNumber = 0;
  const relations = [];
  const mechanisms = ordered.map(item => {
    const evidence = resolvedEvidence(item.evidenceKeys, catalog);
    const localId = ids.get(item.key);
    for (const relation of item.relations) {
      relations.push({
        relationId: `relation_${String(++relationNumber).padStart(6, "0")}`,
        kind: relation.kind,
        fromLocalId: localId,
        toLocalId: ids.get(relation.toKey),
        evidence: resolvedEvidence(relation.evidenceKeys, catalog)
      });
    }
    const blocking = diagnostics.some(row => row.severity === "blocking" && evidence.some(ref => ref.path === row.scope));
    return {
      localId,
      title: item.title,
      purpose: item.purpose,
      behavior: [...item.behavior],
      boundaries: [...item.boundaries],
      parts: item.parts.map((part, index) => ({partId: `part_${String(index + 1).padStart(6, "0")}`, title: part.title, summary: part.summary})),
      recommendedShape: item.parts.length ? "sectioned" : "single",
      evidence,
      confidence: mechanismConfidence(evidence, {blocking, reviewed: true}),
      diagnostics: []
    };
  });
  const outline = {mechanisms, relations, globalDiagnostics: diagnostics};
  canonicalDigest(outline);
  return outline;
}

module.exports = {makeEvidenceCatalog, codeDiagnostics, buildCanonicalOutline};
