"use strict";

const {canonicalJson, hasUnpairedSurrogate} = require("./canonical");

const PREFIX = "implementation-map:v1:";
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SESSION = /^ims_[A-Za-z0-9._:-]{1,124}$/u;
const COMMAND_ID = /^imc_[A-Za-z0-9._:-]{1,124}$/u;
const COMMANDS = new Set(["full-update", "add-missing", "rebuild"]);
const OUTCOMES = new Set(["created", "updated", "removed", "unchanged", "attention"]);
const LAYOUTS = new Set(["domains", "dependencies", "compact"]);
const ERROR_CODES = new Set(["INVALID_REQUEST", "PROJECT_NOT_FOUND", "PROJECT_MISMATCH", "UNSUPPORTED_SCHEMA", "BUSY",
  "RECOVERY_REQUIRED", "MODEL_CAPABILITY", "PRIVACY_BLOCKED", "RESOURCE_LIMIT", "SNAPSHOT_STALE", "INVALID_MODEL_OUTPUT",
  "PLAN_REJECTED", "OWNERSHIP_VIOLATION", "CONFLICT", "CANCELLED", "COMMIT_UNKNOWN", "INTERNAL"]);

function invalid() { const error = new TypeError("Invalid implementation-map request."); error.code = "INVALID_REQUEST"; throw error; }
function object(value) { return value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype; }
function keys(value, required, optional = []) {
  if (!object(value) || required.some(key => !Object.hasOwn(value, key)) || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) invalid();
}
function revision(value) { if (!Number.isSafeInteger(value) || value < 0) invalid(); }
function id(value, pattern = ID) { if (typeof value !== "string" || !pattern.test(value)) invalid(); }
function viewport(value) {
  keys(value, ["x", "y", "zoom"]);
  if (![value.x, value.y, value.zoom].every(Number.isFinite) || value.zoom < 0.05 || value.zoom > 8) invalid();
}
function stringSet(value, allowed) {
  if (!Array.isArray(value) || value.some(item => !allowed.has(item)) || new Set(value).size !== value.length) invalid();
}
function safeList(value) {
  if (!Array.isArray(value) || value.some(item => typeof item !== "string" || !ID.test(item)) || new Set(value).size !== value.length) invalid();
}
function viewPatch(patch) {
  keys(patch, [], ["activeIdeaSpace", "visibleLeftTab", "lastToolTab", "rightTab", "implementationSearch", "accordions", "selectedCapsule", "viewport"]);
  if (Object.hasOwn(patch, "activeIdeaSpace") && !["ideas", "implementation"].includes(patch.activeIdeaSpace)) invalid();
  if (Object.hasOwn(patch, "visibleLeftTab") && !["elements", "implementation", "codex"].includes(patch.visibleLeftTab)) invalid();
  if (Object.hasOwn(patch, "lastToolTab") && !["elements", "implementation"].includes(patch.lastToolTab)) invalid();
  if (Object.hasOwn(patch, "rightTab")) {
    keys(patch.rightTab, [], ["ideas", "implementation"]);
    if (patch.rightTab.ideas !== undefined && !["details", "search"].includes(patch.rightTab.ideas)) invalid();
    if (patch.rightTab.implementation !== undefined && !["details", "search", "update"].includes(patch.rightTab.implementation)) invalid();
  }
  if (Object.hasOwn(patch, "implementationSearch")) {
    const search = patch.implementationSearch;
    keys(search, [], ["query", "states", "domainIds"]);
    if (search.query !== undefined && (typeof search.query !== "string" || [...search.query].length > 256 || hasUnpairedSurrogate(search.query) || search.query !== search.query.normalize("NFC"))) invalid();
    if (search.states !== undefined) stringSet(search.states, new Set(["new", "old", "changed", "attention"]));
    if (search.domainIds !== undefined) safeList(search.domainIds);
  }
  if (Object.hasOwn(patch, "accordions")) {
    const groups = patch.accordions;
    keys(groups, [], ["leftImplementation", "rightDetails", "rightSearchExpandedDomainIds", "rightUpdate", "rightUpdateTouched"]);
    for (const [name, allowed] of [["leftImplementation", ["update", "search", "layout", "advanced"]], ["rightDetails", ["overview", "structure", "evidence"]],
      ["rightUpdate", ["progress", "summary", "created", "updated", "removed", "unchanged", "attention"]]]) {
      if (groups[name] === undefined) continue;
      keys(groups[name], [], allowed);
      if (Object.values(groups[name]).some(value => typeof value !== "boolean")) invalid();
    }
    if (groups.rightSearchExpandedDomainIds !== undefined) safeList(groups.rightSearchExpandedDomainIds);
    if (groups.rightUpdateTouched !== undefined) stringSet(groups.rightUpdateTouched, new Set(["progress", "summary", "created", "updated", "removed", "unchanged", "attention"]));
  }
  if (Object.hasOwn(patch, "selectedCapsule")) {
    keys(patch.selectedCapsule, [], ["ideas", "implementation"]);
    for (const value of Object.values(patch.selectedCapsule)) if (value !== null) id(value);
  }
  if (Object.hasOwn(patch, "viewport")) { keys(patch.viewport, ["spaceId", "value"]); if (!["ideas", "implementation"].includes(patch.viewport.spaceId)) invalid(); viewport(patch.viewport.value); }
}

function validateRequest(method, request) {
  if (!object(request)) invalid();
  let encoded;
  try { encoded = canonicalJson(request); } catch { invalid(); }
  if (Buffer.byteLength(encoded, "utf8") > 1024 * 1024) invalid();
  switch (method) {
    case "get-state": keys(request, ["projectId"]); break;
    case "start":
      keys(request, ["projectId", "requestId", "command", "modelChoice"]);
      id(request.requestId, COMMAND_ID);
      if (!COMMANDS.has(request.command)) invalid();
      if (request.modelChoice?.kind === "auto") keys(request.modelChoice, ["kind"]);
      else if (request.modelChoice?.kind === "explicit") { keys(request.modelChoice, ["kind", "modelId"]); id(request.modelChoice.modelId); }
      else invalid();
      break;
    case "cancel": keys(request, ["projectId", "sessionId"]); id(request.sessionId, SESSION); break;
    case "list-outcomes":
      keys(request, ["projectId", "sessionId", "kind", "cursor", "limit"]);
      id(request.sessionId, SESSION);
      if (!OUTCOMES.has(request.kind) || (request.cursor !== null && (typeof request.cursor !== "string" || request.cursor.length > 256)) || !Number.isInteger(request.limit) || request.limit < 1 || request.limit > 50) invalid();
      break;
    case "arrange":
      keys(request, ["projectId", "requestId", "layout", "expectedLayoutRevision"]);
      id(request.requestId, COMMAND_ID); revision(request.expectedLayoutRevision);
      if (!LAYOUTS.has(request.layout)) invalid();
      break;
    case "set-view-preferences":
      keys(request, ["projectId", "patch", "expectedPreferencesRevision"]);
      revision(request.expectedPreferencesRevision); viewPatch(request.patch); break;
    case "reconcile": keys(request, ["projectId", "sessionId"]); id(request.sessionId, SESSION); break;
    default: invalid();
  }
  id(request.projectId);
  return request;
}

function ipcError(error) {
  const code = ERROR_CODES.has(error?.code) ? error.code : "INTERNAL";
  return {code, message: code, retryable: code === "BUSY" || code === "INTERNAL" && error?.retryable === true};
}

module.exports = {PREFIX, validateRequest, validateViewPatch: viewPatch, ipcError};
