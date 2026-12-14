"use strict";

const crypto = require("crypto");
const {EXCHANGE_POLICY_VERSION, LIMITS} = require("./limits");

const FORMAT = "visual-structure-canvas.idea-package";
const FORMAT_VERSION = "1.0";
const SNAPSHOT_SCHEMA = "visual-structure-canvas.project-snapshot";
const SNAPSHOT_SCHEMA_VERSION = "1.0";
const ROOT = "idea-package";
const NEUTRAL_OVERVIEW = "Контекст программы не включён по выбору пользователя.\n";

const PATHS = Object.freeze({
  readme: ROOT + "/README.md",
  manifest: ROOT + "/ИДЕЯ/ПАКЕТ.json",
  phase1: ROOT + "/ИДЕЯ/ФАЗА_1_РАЗВИТИЕ",
  foundation: ROOT + "/ИДЕЯ/ФАЗА_1_РАЗВИТИЕ/ОСНОВАНИЕ.md",
  understanding: ROOT + "/ИДЕЯ/ФАЗА_1_РАЗВИТИЕ/ПОНИМАНИЕ.md",
  ideas: ROOT + "/ИДЕЯ/ФАЗА_1_РАЗВИТИЕ/ИДЕИ.md",
  notes: ROOT + "/ИДЕЯ/ФАЗА_1_РАЗВИТИЕ/ЗАМЕТКИ.md",
  materials: ROOT + "/ИДЕЯ/ФАЗА_1_РАЗВИТИЕ/МАТЕРИАЛЫ",
  branches: ROOT + "/ИДЕЯ/ФАЗА_1_РАЗВИТИЕ/ВЕТКИ",
  phase2: ROOT + "/ИДЕЯ/ФАЗА_2_ИТОГ",
  finalIdea: ROOT + "/ИДЕЯ/ФАЗА_2_ИТОГ/ИТОГ_ИДЕИ.md",
  humanBrief: ROOT + "/ИДЕЯ/ФАЗА_2_ИТОГ/КРАТКО_ДЛЯ_ЧЕЛОВЕКА.md",
  finalExtras: ROOT + "/ИДЕЯ/ФАЗА_2_ИТОГ/ДОПОЛНИТЕЛЬНО",
  program: ROOT + "/ПРОГРАММА",
  programOverview: ROOT + "/ПРОГРАММА/ОБЗОР_ПРОЕКТА.md",
  programSelectionReport: ROOT + "/ПРОГРАММА/ОТЧЁТ_ОТБОРА.md",
  programSnapshot: ROOT + "/ПРОГРАММА/СНИМОК.json",
  programFiles: ROOT + "/ПРОГРАММА/ФАЙЛЫ"
});

const CORE_PATHS = Object.freeze(new Set([
  PATHS.foundation, PATHS.understanding, PATHS.ideas, PATHS.notes,
  PATHS.finalIdea, PATHS.humanBrief
]));
const REQUIRED_CORE_PATHS = Object.freeze(new Set([
  PATHS.foundation, PATHS.understanding, PATHS.ideas, PATHS.notes, PATHS.finalIdea
]));

const ID_FORBIDDEN = /[\/\\\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const HEX_64 = /^[a-f0-9]{64}$/;
const ORIGIN_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const UTC_RFC3339 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;

function formatError(code, message, details = {}) {
  const error = new Error(message);
  error.code = code;
  error.details = details;
  return error;
}

function assertExactKeys(value, required, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw formatError("schema_invalid", label + " must be an object.");
  const actual = Object.keys(value).sort();
  const expected = [...required].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    throw formatError("schema_invalid", label + " has missing or unsupported properties.", {expected, actual});
  }
}

function assertOpaqueId(value, label) {
  if (typeof value !== "string" || !value || Buffer.byteLength(value, "utf8") > 200 || ID_FORBIDDEN.test(value)) {
    throw formatError("schema_invalid", label + " is not a safe opaque identifier.");
  }
  return value;
}

function assertUtc(value, label) {
  if (typeof value !== "string" || !UTC_RFC3339.test(value) || Number.isNaN(Date.parse(value))) throw formatError("schema_invalid", label + " must be UTC RFC 3339.");
}

function canonicalize(value) {
  if (Array.isArray(value)) return "[" + value.map(canonicalize).join(",") + "]";
  if (value && typeof value === "object") {
    return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonicalize(value[key])).join(",") + "}";
  }
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number" && Number.isFinite(value)) return JSON.stringify(value);
  throw formatError("canonical_json_invalid", "Value cannot be represented by canonical JSON.");
}

function canonicalJsonBytes(value) { return Buffer.from(canonicalize(value), "utf8"); }
function sha256Bytes(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function compareCanonicalPaths(left, right) { return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")); }

function validateIntegrityEntries(entries) {
  if (!Array.isArray(entries)) throw formatError("schema_invalid", "read_only_integrity.entries must be an array.");
  let prior = null;
  return entries.map((entry, index) => {
    assertExactKeys(entry, ["path", "byte_length", "digest"], "read_only_integrity.entries[" + index + "]");
    if (typeof entry.path !== "string" || !entry.path || entry.path !== entry.path.normalize("NFC") || entry.path.includes("\\") || entry.path.startsWith("/") || entry.path === "ИДЕЯ/ПАКЕТ.json") {
      throw formatError("schema_invalid", "Integrity paths must be canonical NFC paths relative to the package root.");
    }
    if (prior !== null && compareCanonicalPaths(prior, entry.path) >= 0) throw formatError("schema_invalid", "Integrity paths must be sorted and unique.");
    prior = entry.path;
    if (!Number.isSafeInteger(entry.byte_length) || entry.byte_length < 0 || !HEX_64.test(entry.digest)) throw formatError("schema_invalid", "Integrity entry has an invalid size or digest.");
    return entry;
  });
}

function validateManifest(manifest) {
  assertExactKeys(manifest, ["format", "format_version", "capsule_id", "source", "package_line_id", "generation", "origin_token", "created_at", "read_only_integrity"], "package manifest");
  if (manifest.format !== FORMAT || manifest.format_version !== FORMAT_VERSION) throw formatError("unsupported_format", "Package format or version is not supported.");
  assertOpaqueId(manifest.capsule_id, "capsule_id");
  assertOpaqueId(manifest.package_line_id, "package_line_id");
  if (!Number.isSafeInteger(manifest.generation) || manifest.generation < 1) throw formatError("schema_invalid", "generation must be an integer greater than zero.");
  if (typeof manifest.origin_token !== "string" || !ORIGIN_TOKEN.test(manifest.origin_token)) throw formatError("schema_invalid", "origin_token must encode exactly 32 random bytes as unpadded base64url.");
  assertUtc(manifest.created_at, "created_at");
  assertExactKeys(manifest.source, ["kind", "workspace_id", "workspace_revision"], "source");
  if (manifest.source.kind === "blank") {
    if (manifest.source.workspace_id !== null || manifest.source.workspace_revision !== null) throw formatError("schema_invalid", "blank source requires null workspace fields.");
  } else if (manifest.source.kind === "workspace") {
    assertOpaqueId(manifest.source.workspace_id, "source.workspace_id");
    assertOpaqueId(manifest.source.workspace_revision, "source.workspace_revision");
  } else throw formatError("schema_invalid", "source.kind must be blank or workspace.");
  assertExactKeys(manifest.read_only_integrity, ["algorithm", "entries"], "read_only_integrity");
  if (manifest.read_only_integrity.algorithm !== "sha256") throw formatError("schema_invalid", "Only sha256 integrity is supported.");
  validateIntegrityEntries(manifest.read_only_integrity.entries);
  return manifest;
}

function validateSnapshotManifest(snapshot) {
  if (snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) && snapshot.status === "not_included") {
    assertExactKeys(snapshot, ["status"], "not-included snapshot");
    return snapshot;
  }
  assertExactKeys(snapshot, ["schema", "schema_version", "status", "snapshot_id", "mode", "created_at", "policy_version", "inventory_fingerprint", "overview_sha256", "file_count", "total_bytes", "files"], "included snapshot");
  if (snapshot.schema !== SNAPSHOT_SCHEMA || snapshot.schema_version !== SNAPSHOT_SCHEMA_VERSION || snapshot.status !== "included") throw formatError("unsupported_snapshot_format", "Snapshot format or version is not supported.");
  assertOpaqueId(snapshot.snapshot_id, "snapshot_id");
  if (!["quick", "deep"].includes(snapshot.mode)) throw formatError("schema_invalid", "snapshot mode must be quick or deep.");
  assertUtc(snapshot.created_at, "snapshot.created_at");
  if (snapshot.policy_version !== EXCHANGE_POLICY_VERSION || !HEX_64.test(snapshot.inventory_fingerprint) || !HEX_64.test(snapshot.overview_sha256)) throw formatError("schema_invalid", "Snapshot policy or digest is invalid.");
  if (!Number.isSafeInteger(snapshot.file_count) || snapshot.file_count < 0 || !Number.isSafeInteger(snapshot.total_bytes) || snapshot.total_bytes < 0 || !Array.isArray(snapshot.files)) throw formatError("schema_invalid", "Snapshot totals are invalid.");
  let total = 0;
  let prior = null;
  for (const [index, file] of snapshot.files.entries()) {
    assertExactKeys(file, ["path", "byte_length", "sha256", "media_class"], "snapshot.files[" + index + "]");
    if (typeof file.path !== "string" || !file.path || file.path !== file.path.normalize("NFC") || file.path.includes("\\") || file.path.startsWith("/") || file.path.split("/").some(part => !part || part === "." || part === "..")) throw formatError("schema_invalid", "Snapshot file path is invalid.");
    if (prior !== null && compareCanonicalPaths(prior, file.path) >= 0) throw formatError("schema_invalid", "Snapshot files must be sorted and unique.");
    prior = file.path;
    if (!Number.isSafeInteger(file.byte_length) || file.byte_length < 0 || !HEX_64.test(file.sha256) || !["text", "binary"].includes(file.media_class)) throw formatError("schema_invalid", "Snapshot file metadata is invalid.");
    total += file.byte_length;
    if (!Number.isSafeInteger(total)) throw formatError("schema_invalid", "Snapshot total exceeds the supported numeric range.");
  }
  if (snapshot.file_count !== snapshot.files.length || snapshot.total_bytes !== total) throw formatError("schema_invalid", "Snapshot counts do not match files.");
  return snapshot;
}

function parseBoundedJson(bytes, {maxBytes, label = "JSON"}) {
  const buffer = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  if (buffer.length > maxBytes) throw formatError("parser_limit_exceeded", label + " exceeds its parser limit.", {byteLength: buffer.length, maxBytes});
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) throw formatError("json_bom_forbidden", label + " must not contain a UTF-8 BOM.");
  let value;
  try { value = JSON.parse(buffer.toString("utf8")); }
  catch (_) { throw formatError("json_invalid", label + " is not valid JSON."); }
  return value;
}

function createOriginToken() { return crypto.randomBytes(32).toString("base64url"); }

function createNeutralProgramEntries() {
  const snapshot = {status: "not_included"};
  return Object.freeze({snapshot, snapshotBytes: canonicalJsonBytes(snapshot), overviewBytes: Buffer.from(NEUTRAL_OVERVIEW, "utf8")});
}

function resultFingerprint(entries) {
  const normalized = [...entries].map(entry => ({
    path: String(entry.path).normalize("NFC").replace(/\\/g, "/"),
    media_class: entry.media_class,
    byte_length: entry.byte_length,
    sha256: entry.sha256
  })).sort((left, right) => compareCanonicalPaths(left.path, right.path));
  return sha256Bytes(canonicalJsonBytes(normalized));
}

module.exports = {
  FORMAT, FORMAT_VERSION, SNAPSHOT_SCHEMA, SNAPSHOT_SCHEMA_VERSION, ROOT, PATHS,
  CORE_PATHS, REQUIRED_CORE_PATHS, NEUTRAL_OVERVIEW, LIMITS,
  canonicalize, canonicalJsonBytes, sha256Bytes, parseBoundedJson,
  validateManifest, validateSnapshotManifest, validateIntegrityEntries,
  assertOpaqueId, createOriginToken, createNeutralProgramEntries, resultFingerprint, formatError,
  compareCanonicalPaths
};
