"use strict";

const {PREFIX, validateMoveRequest} = require("../implementation-map/move-contract-v2");
const {ipcError} = require("../implementation-map/ipc-contract");

function registerImplementationMapMoveIpc({ipcMain, resolveProject}) {
  if (!ipcMain?.handle || typeof resolveProject !== "function") throw new TypeError("Technical placement IPC needs a project resolver.");
  ipcMain.handle(`${PREFIX}move`, async (event, rawRequest) => {
    try {
      const request = validateMoveRequest(rawRequest);
      const context = await resolveProject(event);
      if (!context?.service || typeof context.projectId !== "string") {
        const error = new Error("No project."); error.code = "PROJECT_NOT_FOUND"; throw error;
      }
      if (context.projectId !== request.projectId) {
        const error = new Error("Project mismatch."); error.code = "PROJECT_MISMATCH"; throw error;
      }
      if (typeof context.service.move !== "function") throw new TypeError("Technical placement service is unavailable.");
      const {projectId: _projectId, ...command} = request;
      const value = structuredClone(await context.service.move(command));
      if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
        Object.keys(value).length !== 2 || !Object.hasOwn(value, "projectRevision") ||
        !Object.hasOwn(value, "layoutRevision") ||
        !Number.isSafeInteger(value.projectRevision) || value.projectRevision < 0 ||
        !Number.isSafeInteger(value.layoutRevision) || value.layoutRevision < 0) {
        const error = new Error("Invalid technical placement response."); error.code = "INTERNAL"; throw error;
      }
      return {ok: true, value};
    } catch (error) { return {ok: false, error: ipcError(error)}; }
  });
}

module.exports = {registerImplementationMapMoveIpc};
