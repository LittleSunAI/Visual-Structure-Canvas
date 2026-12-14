"use strict";

const path = require("path");
const {LIMITS, limitError} = require("./limits");
const {ROOT, PATHS, CORE_PATHS} = require("./package-format");

const CONTROL_OR_BIDI = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u;
const DRIVE_OR_UNC = /^(?:[a-z]:|\/\/)/iu;
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/iu;

function pathError(code, message, value) {
  const error = new Error(message);
  error.code = code;
  error.details = {path: typeof value === "string" ? value.slice(0, 512) : null};
  return error;
}

function canonicalArchivePath(rawName, limits = LIMITS, {requirePackageRoot = true} = {}) {
  if (typeof rawName !== "string" || !rawName) throw pathError("archive_path_empty", "ZIP entry path is empty.", rawName);
  if (CONTROL_OR_BIDI.test(rawName)) throw pathError("archive_path_control", "ZIP entry path contains control or bidi characters.", rawName);
  const mixedSeparator = rawName.includes("\\");
  const analyzed = rawName.replace(/\\/g, "/").normalize("NFC");
  if (mixedSeparator) throw pathError("archive_path_separator", "ZIP entry path uses a backslash separator.", rawName);
  if (analyzed.startsWith("/") || DRIVE_OR_UNC.test(analyzed)) throw pathError("archive_path_absolute", "ZIP entry path is absolute.", rawName);
  if (analyzed.includes(":")) throw pathError("archive_path_ads", "ZIP entry path contains a colon or ADS syntax.", rawName);
  const isDirectory = analyzed.endsWith("/");
  const trimmed = isDirectory ? analyzed.slice(0, -1) : analyzed;
  const segments = trimmed.split("/");
  if (!trimmed || segments.some(segment => !segment || segment === "." || segment === "..")) throw pathError("archive_path_segment", "ZIP entry path contains an unsafe segment.", rawName);
  for (const segment of segments) {
    if (/[. ]$/u.test(segment)) throw pathError("archive_path_windows_suffix", "ZIP entry path has a trailing dot or space.", rawName);
    if (WINDOWS_DEVICE.test(segment)) throw pathError("archive_path_device", "ZIP entry path contains a Windows device name.", rawName);
  }
  if (segments.length > limits.path.hardDepth) throw limitError("archive_path_depth", "ZIP entry path exceeds the hard depth limit.", {depth: segments.length, hardDepth: limits.path.hardDepth});
  if (Buffer.byteLength(trimmed, "utf8") > limits.path.hardUtf8Bytes) throw limitError("archive_path_length", "ZIP entry path exceeds the hard UTF-8 byte limit.", {hardBytes: limits.path.hardUtf8Bytes});
  if (requirePackageRoot && segments[0] !== ROOT) throw pathError("archive_root_invalid", "ZIP entry must be inside " + ROOT + "/.", rawName);
  const canonical = segments.join("/");
  return {canonical, collisionKey: canonical.toLocaleLowerCase("en-US"), isDirectory};
}

function safeDestination(root, canonicalPath) {
  const base = path.resolve(root);
  const target = path.resolve(base, ...canonicalPath.split("/"));
  const relative = path.relative(base, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw pathError("archive_path_escape", "ZIP entry path escapes quarantine.", canonicalPath);
  return target;
}

function classifyPackagePath(canonicalPath, {exportedMaterials = new Set()} = {}) {
  if ([PATHS.readme, PATHS.manifest, PATHS.foundation, PATHS.programOverview, PATHS.programSnapshot].includes(canonicalPath)) return "service_read_only";
  if (canonicalPath.startsWith(PATHS.programFiles + "/")) return "program_evidence";
  if (canonicalPath.startsWith(PATHS.program + "/")) return "service_read_only";
  if (canonicalPath === PATHS.materials || canonicalPath.startsWith(PATHS.materials + "/")) return exportedMaterials.has(canonicalPath) ? "service_read_only" : "unexpected_read_only_entry";
  if (CORE_PATHS.has(canonicalPath)) return canonicalPath === PATHS.foundation ? "service_read_only" : "phase_core_text";
  const inPhase = canonicalPath.startsWith(PATHS.phase1 + "/") || canonicalPath.startsWith(PATHS.phase2 + "/");
  if (!inPhase) return "outside_writable_phase";
  const extension = path.posix.extname(canonicalPath).toLowerCase();
  if ([".md", ".markdown", ".txt", ".json", ".jsonl", ".csv", ".tsv", ".yaml", ".yml", ".xml"].includes(extension)) return "phase_extra_text";
  if ([".png", ".jpg", ".jpeg", ".webp", ".pdf", ".docx", ".xlsx", ".ods"].includes(extension)) return "phase_attachment";
  if ([".html", ".htm", ".svg", ".js", ".cjs", ".mjs", ".ts", ".tsx", ".jsx", ".ps1", ".bat", ".cmd", ".sh", ".exe", ".dll", ".com", ".scr", ".lnk", ".zip", ".7z", ".rar", ".tar", ".gz"].includes(extension)) return "forbidden";
  return "unsupported_safe";
}

class ArchivePathRegistry {
  constructor(limits = LIMITS, {requirePackageRoot = true} = {}) {
    this.limits = limits;
    this.requirePackageRoot = requirePackageRoot;
    this.entries = new Map();
  }

  add(rawName) {
    const entry = canonicalArchivePath(rawName, this.limits, {requirePackageRoot:this.requirePackageRoot});
    if (this.entries.has(entry.collisionKey)) throw pathError("archive_path_duplicate", "ZIP contains duplicate or case/Unicode-colliding paths.", rawName);
    const prefixes = entry.canonical.split("/");
    for (let index = 1; index < prefixes.length; index += 1) {
      const prefixKey = prefixes.slice(0, index).join("/").toLocaleLowerCase("en-US");
      const prefix = this.entries.get(prefixKey);
      if (prefix && !prefix.isDirectory) throw pathError("archive_path_prefix_collision", "ZIP contains a directory/file prefix collision.", rawName);
    }
    if (!entry.isDirectory) {
      for (const existing of this.entries.values()) {
        if (existing.collisionKey.startsWith(entry.collisionKey + "/")) throw pathError("archive_path_prefix_collision", "ZIP contains a file/directory prefix collision.", rawName);
      }
    }
    this.entries.set(entry.collisionKey, entry);
    return entry;
  }
}

class GenericArchivePathRegistry extends ArchivePathRegistry {
  constructor(limits = LIMITS) { super(limits, {requirePackageRoot:false}); }
}

module.exports = {canonicalArchivePath, safeDestination, classifyPackagePath, ArchivePathRegistry, GenericArchivePathRegistry, pathError};
