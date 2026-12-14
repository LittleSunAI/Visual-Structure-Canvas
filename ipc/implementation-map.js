"use strict";

const {PREFIX, validateRequest, ipcError} = require("../implementation-map/ipc-contract");
const {validateResponse} = require("../implementation-map/ipc-response");

const METHODS = Object.freeze(["get-state", "start", "cancel", "list-outcomes", "arrange", "set-view-preferences", "reconcile"]);
const SERVICE = Object.freeze({"get-state": "getState", start: "start", cancel: "cancel", "list-outcomes": "listOutcomes",
  arrange: "arrange", "set-view-preferences": "setViewPreferences", reconcile: "reconcile"});

// resolveProject must authenticate the sender and return the bound project facade.
// A renderer-supplied projectId is only an equality assertion, never a locator.
function registerImplementationMapIpc({ipcMain, resolveProject}) {
  if (!ipcMain || typeof ipcMain.handle !== "function" || typeof resolveProject !== "function") throw new TypeError("Implementation-map IPC needs a project resolver.");
  for (const method of METHODS) ipcMain.handle(`${PREFIX}${method}`, async (event, rawRequest) => {
    try {
      const request = validateRequest(method, rawRequest);
      const context = await resolveProject(event, {refreshModels: method === "start"});
      if (!context || typeof context.projectId !== "string" || !context.service) {
        const error = new Error("No project"); error.code = "PROJECT_NOT_FOUND"; throw error;
      }
      if (context.projectId !== request.projectId) {
        const error = new Error("Project mismatch"); error.code = "PROJECT_MISMATCH"; throw error;
      }
      const operation = context.service[SERVICE[method]];
      if (typeof operation !== "function") throw new TypeError("Implementation-map service is not ready.");
      const {projectId: _projectId, ...argumentsWithoutProject} = request;
      const argument = method === "get-state" ? undefined : ["cancel", "reconcile"].includes(method) ? request.sessionId : argumentsWithoutProject;
      // Pin a serializable copy before validation and delivery; service-owned objects
      // must not change or supply custom JSON serialization after the check.
      const value = structuredClone(await operation.call(context.service, argument));
      try { validateResponse(method, value, request); }
      catch { const error = new Error("Invalid implementation-map service response."); error.code = "INTERNAL"; throw error; }
      const encoded = JSON.stringify({ok: true, value});
      if (typeof encoded !== "string" || Buffer.byteLength(encoded, "utf8") > 1024 * 1024) {
        const error = new Error("Implementation-map response exceeds IPC limit."); error.code = "RESOURCE_LIMIT"; throw error;
      }
      return {ok: true, value};
    } catch (error) { return {ok: false, error: ipcError(error)}; }
  });
}

module.exports = {registerImplementationMapIpc};
