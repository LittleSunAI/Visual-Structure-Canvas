"use strict";

const {validateAuthoredSettings} = require("../implementation-map/authored-settings");

const PREFIX = "implementation-map:v2:";
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SESSION = /^ims_[A-Za-z0-9._:-]{1,124}$/u;
const COMMANDS = new Set(["full-update", "add-missing", "rebuild", "selected-update"]);
const METHODS = ["get-state", "set-settings", "start", "resume", "pause", "cancel", "conversation"];
function invalid() { const error = new TypeError("Invalid authored map request."); error.code = "INVALID_REQUEST"; throw error; }
function exact(value, required) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).length !== required.length ||
      required.some(name => !Object.hasOwn(value, name))) invalid();
}
function validateRequest(method, request) {
  const fields = {"get-state": ["projectId"], "set-settings": ["projectId", "settings"],
    start: ["projectId", "command", "selectedIds", "requestId"], resume: ["projectId", "sessionId"],
    pause: ["projectId", "sessionId"], cancel: ["projectId", "sessionId"],
    conversation:["projectId","sessionId","threadId"]};
  exact(request, method === "set-settings" && Object.hasOwn(request || {}, "expectedSettingsRevision") ? [...fields[method], "expectedSettingsRevision"] : fields[method]);
  if (Object.hasOwn(request, "expectedSettingsRevision") && (!Number.isSafeInteger(request.expectedSettingsRevision) || request.expectedSettingsRevision < 0)) invalid();
  if (!ID.test(request.projectId)) invalid();
  if (method === "set-settings") validateAuthoredSettings(request.settings);
  if (method === "start" && (!COMMANDS.has(request.command) ||
      !/^imr_[A-Za-z0-9._:-]{1,124}$/u.test(request.requestId) ||
      !Array.isArray(request.selectedIds) || request.selectedIds.some(id => !ID.test(id)) ||
      new Set(request.selectedIds).size !== request.selectedIds.length)) invalid();
  if (["resume", "pause", "cancel", "conversation"].includes(method) && !SESSION.test(request.sessionId)) invalid();
  if (method === "conversation" && !ID.test(request.threadId)) invalid();
  if (Buffer.byteLength(JSON.stringify(request), "utf8") > 1024 * 1024) invalid();
  return request;
}
function safeError(error) {
  const allowed = new Set(["INVALID_REQUEST", "PROJECT_NOT_FOUND", "PROJECT_MISMATCH", "BUSY",
    "CONFLICT", "RECOVERY_REQUIRED", "MODEL_UNAVAILABLE", "REASONING_UNAVAILABLE"]);
  const code = allowed.has(error?.code) ? error.code : "INTERNAL";
  return {code, message: code};
}
function registerAuthoredMapIpc({ipcMain, resolveJob} = {}) {
  if (!ipcMain?.handle || typeof resolveJob !== "function") throw new TypeError("Invalid authored map IPC.");
  for (const method of METHODS) ipcMain.handle(`${PREFIX}${method}`, async (event, raw) => {
    try {
      const request = validateRequest(method, raw);
      const context = await resolveJob(event, {refreshModels: method === "start"});
      if (!context) { const error = new Error("Project unavailable."); error.code = "PROJECT_NOT_FOUND"; throw error; }
      if (context.projectId !== request.projectId) {
        const error = new Error("Project mismatch."); error.code = "PROJECT_MISMATCH"; throw error;
      }
      const job = context.job;
      const value = method === "conversation" ? await job.conversation(request.sessionId,request.threadId) : method === "get-state" ? await job.getState() :
        method === "set-settings" ? await job.setSettings(request.settings, {expectedSettingsRevision: request.expectedSettingsRevision}) :
          method === "start" ? await job.start({command: request.command, selectedIds: request.selectedIds,
            requestId: request.requestId}) :
            method === "resume" ? await job.resume(request.sessionId) :
              method === "pause" ? await job.pause(request.sessionId) : await job.cancel(request.sessionId);
      const encoded = JSON.stringify(value);
      if (!encoded || Buffer.byteLength(encoded, "utf8") > 1024 * 1024) invalid();
      return {ok: true, value: structuredClone(value)};
    } catch (error) { return {ok: false, error: safeError(error)}; }
  });
}

module.exports = {PREFIX, validateRequest, registerAuthoredMapIpc};
