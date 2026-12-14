"use strict";

function registerImplementationModelApprovalIpc({ipcMain, getMainWindow, getProjectContext, approvalStore, getCatalog, refreshCatalog = async () => {}} = {}) {
  if (!ipcMain?.handle || typeof getProjectContext !== "function" || !approvalStore ||
    typeof getCatalog !== "function")
    throw new TypeError("Invalid implementation model approval IPC.");
  const error = code => ({ok: false, error: {code, message: code, retryable: false}});
  const context = async (event, request, mutating, listing = false) => {
    const window = getMainWindow?.();
    if (!window || window.isDestroyed?.() || event.sender !== window.webContents ||
      event.senderFrame && event.senderFrame !== event.sender.mainFrame) return {failure: error("INVALID_REQUEST")};
    if (!request || Object.getPrototypeOf(request) !== Object.prototype ||
      Object.keys(request).length !== (listing ? 1 : mutating ? 3 : 2) ||
      typeof request.projectId !== "string" ||
      !listing && (typeof request.modelId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(request.modelId)) ||
      mutating && typeof request.approved !== "boolean") return {failure: error("INVALID_REQUEST")};
    const runtime = getProjectContext();
    if (!runtime?.projectId || !runtime.sourceRoot || runtime.projectId !== request.projectId)
      return {failure: error("PROJECT_MISMATCH")};
    await refreshCatalog();
    const catalog = getCatalog(runtime);
    if (!Array.isArray(catalog)) return {failure: error("MODEL_CAPABILITY")};
    if (listing) return {runtime, catalog};
    const matches = catalog.filter(item => item?.capability?.modelId === request.modelId);
    if (matches.length !== 1) return {failure: error("MODEL_CAPABILITY")};
    return {runtime, model: matches[0]};
  };
  ipcMain.handle("implementation-map:v1:list-models", async (event, request) => {
    const {runtime, catalog, failure} = await context(event, request, false, true);
    if (failure) return failure;
    return {ok: true, value: {catalogRevision: String(catalog.map(item =>
      `${item.capability.providerId}:${item.capability.modelId}:${item.capability.modelVersion}`).join("|")),
    options: catalog.map(item => ({modelId: item.capability.modelId,
      providerId: item.capability.providerId, label: item.label || item.capability.modelId,
      compatible: true, approvedForProject: item.projectApproved === true,
      reason: item.projectApproved === true ? null : "permission"}))}};
  });
  ipcMain.handle("implementation-map:v1:get-project-approval", async (event, request) => {
    const {runtime, model, failure} = await context(event, request, false);
    if (failure) return failure;
    return {ok: true, value: {projectId: runtime.projectId, modelId: model.capability.modelId,
      approved: approvalStore.allows(runtime.projectId, runtime.sourceRoot,
        model.capability.modelId, model.capability.providerId)}};
  });
  ipcMain.handle("implementation-map:v1:set-project-approval", async (event, request) => {
    const {runtime, model, failure} = await context(event, request, true);
    if (failure) return failure;
    try {
      await approvalStore.set({projectId: runtime.projectId, projectRoot: runtime.sourceRoot,
        modelId: model.capability.modelId, providerId: model.capability.providerId, approved: request.approved});
      return {ok: true, value: {projectId: runtime.projectId, modelId: model.capability.modelId,
        approved: approvalStore.allows(runtime.projectId, runtime.sourceRoot,
          model.capability.modelId, model.capability.providerId)}};
    } catch { return error("MODEL_CAPABILITY"); }
  });
}

module.exports = {registerImplementationModelApprovalIpc};
