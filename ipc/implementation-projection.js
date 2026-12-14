"use strict";

const {ipcError} = require("../implementation-map/ipc-contract");
const {canonicalJson} = require("../implementation-map/canonical");

const CHANNEL = "implementation-projection:v1:get-page";
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const KINDS = new Set(["capsules", "groups", "connections"]);
const SHA = /^[a-f0-9]{64}$/u;
const MAXIMUM = {capsules: 2000, groups: 2000, connections: 20000};

function invalid() { const error = new Error("Invalid technical projection."); error.code = "INVALID_REQUEST"; throw error; }
function exact(value, names) {
  return value && Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}
function identity(value) { return typeof value === "string" && ID.test(value); }
function revision(value) { return Number.isSafeInteger(value) && value >= 0; }
function title(value, maximum) {
  return typeof value === "string" && value.length > 0 && [...value].length <= maximum &&
    value === value.normalize("NFC") && !/[\u0000-\u001f\u007f]/u.test(value);
}
function point(value) { return exact(value, ["x", "y"]) && Number.isFinite(value.x) && Number.isFinite(value.y); }
function ids(value) { return Array.isArray(value) && value.every(identity) && new Set(value).size === value.length; }
function endpoint(value) {
  return exact(value, ["id", "port"]) && identity(value.id) &&
    ["top", "right", "bottom", "left"].includes(value.port);
}
function validateProjectionPage(page, request) {
  if (!exact(page, ["spaceId", "lifecycle", "projectRevision", "implementationDigest", "semanticRevision",
    "layoutRevision", "kind", "items", "total", "nextOffset"]) || page.spaceId !== "implementation" ||
    !["absent", "ready"].includes(page.lifecycle) || page.kind !== request.kind ||
    (page.projectRevision !== null && !revision(page.projectRevision)) ||
    !revision(page.semanticRevision) || !revision(page.layoutRevision) ||
    (page.lifecycle === "ready" ? !SHA.test(page.implementationDigest) || page.projectRevision === null : page.implementationDigest !== null) ||
    !revision(page.total) || page.total > MAXIMUM[request.kind] || !Array.isArray(page.items) ||
    page.items.length > request.limit || request.offset + page.items.length > page.total ||
    page.nextOffset !== (request.offset + page.items.length < page.total ? request.offset + page.items.length : null) ||
    page.nextOffset !== null && page.items.length === 0 ||
    page.lifecycle === "absent" && page.total !== 0) invalid();
  const seen = new Set();
  for (const item of page.items) {
    if (!identity(item?.id) || seen.has(item.id)) invalid();
    seen.add(item.id);
    if (request.kind === "capsules") {
      if (!exact(item, ["id", "title", "mechanismId", "position", "groupIds", "documentSha256"]) ||
        !title(item.title, 160) || !/^imm_[A-Za-z0-9._:-]+$/u.test(item.mechanismId) ||
        !point(item.position) || !ids(item.groupIds) || !SHA.test(item.documentSha256)) invalid();
    } else if (request.kind === "groups") {
      if (!exact(item, ["id", "title", "position", "size", "parentGroupIds"]) ||
        !title(item.title, 512) || !point(item.position) ||
        !exact(item.size, ["width", "height"]) || !Number.isFinite(item.size.width) || item.size.width <= 0 ||
        !Number.isFinite(item.size.height) || item.size.height <= 0 || !ids(item.parentGroupIds)) invalid();
    } else if (!(exact(item, ["id", "from", "to"]) || exact(item, ["id", "from", "to", "label"])) ||
      !endpoint(item.from) || !endpoint(item.to) ||
      Object.hasOwn(item, "label") && !title(item.label, 128)) invalid();
  }
  return page;
}

function validateProjectionRequest(request) {
  if (!request || Object.getPrototypeOf(request) !== Object.prototype ||
    Object.keys(request).some(key => !["projectId", "kind", "offset", "limit", "expectedSemanticRevision", "expectedLayoutRevision"].includes(key)) ||
    typeof request.projectId !== "string" || !ID.test(request.projectId) || !KINDS.has(request.kind)) invalid();
  const offset = request.offset ?? 0, limit = request.limit ?? 50;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) invalid();
  const semantic = request.expectedSemanticRevision ?? null, layout = request.expectedLayoutRevision ?? null;
  for (const value of [semantic, layout]) if (value !== null && (!Number.isSafeInteger(value) || value < 0)) invalid();
  if (offset > 0 && (semantic === null || layout === null)) invalid();
  let encoded;
  try { encoded = canonicalJson(request); } catch { invalid(); }
  if (Buffer.byteLength(encoded, "utf8") > 1024 * 1024) invalid();
  return {kind: request.kind, offset, limit, expectedSemanticRevision: semantic, expectedLayoutRevision: layout};
}

function registerImplementationProjectionIpc({ipcMain, resolveProject}) {
  if (typeof ipcMain?.handle !== "function" || typeof resolveProject !== "function") throw new TypeError("Technical projection IPC needs a project resolver.");
  ipcMain.handle(CHANNEL, async (event, rawRequest) => {
    try {
      const request = validateProjectionRequest(rawRequest);
      const context = await resolveProject(event);
      if (!context?.projectId || !context.service) { const error = new Error("No project."); error.code = "PROJECT_NOT_FOUND"; throw error; }
      if (context.projectId !== rawRequest.projectId) { const error = new Error("Project mismatch."); error.code = "PROJECT_MISMATCH"; throw error; }
      const value = structuredClone(await context.service.getProjectionPage(request));
      try { validateProjectionPage(value, request); }
      catch { const error = new Error("Invalid technical projection page."); error.code = "INTERNAL"; throw error; }
      let encoded;
      try { encoded = canonicalJson({ok: true, value}); }
      catch { const error = new Error("Invalid technical projection page."); error.code = "INTERNAL"; throw error; }
      if (Buffer.byteLength(encoded, "utf8") > 1024 * 1024) {
        const error = new Error("Technical projection page exceeds IPC limit."); error.code = "RESOURCE_LIMIT"; throw error;
      }
      return {ok: true, value};
    } catch (error) {
      if (error?.code === "revision_conflict") return {ok: false, error: ipcError({code: "CONFLICT"})};
      return {ok: false, error: ipcError(error)};
    }
  });
}

module.exports = {CHANNEL, validateProjectionRequest, validateProjectionPage, registerImplementationProjectionIpc};
