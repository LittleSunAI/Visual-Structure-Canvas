"use strict";
const DESIGN_SETTINGS_CODES=new Set(["UI_DESIGN_SETTINGS_REVISION_INVALID","UI_DESIGN_SETTINGS_REVISION_MISMATCH"]);

function registerUiDesignIpc({ipcMain, service, getContext, sendEvent, chooseFiles, chooseExchange} = {}) {
  const context = () => {const value = getContext(); if (!value?.projectId || !value.canvasStoreRoot) throw new Error("Сначала выберите проект."); return value;};
  const previews = require("../ui-design/working-preview-view").createWorkingPreviewViews(require("electron"));
  ipcMain.handle("ui-design:overview", () => service.overview(context()));
  ipcMain.handle('ui-design:execution-context',()=>service.executionContextReadonly(context()));
  ipcMain.handle('ui-design:execution-command',(_event,request)=>service.controlExecution(context(),request));
  ipcMain.handle("ui-design:create", (_event, request = {}) => service.create(context(), request));
  ipcMain.handle("ui-design:detail", (_event, taskId) => service.detail(context(), taskId));
  ipcMain.handle("ui-design:command", async (_event, request = {}) => {
    try{return await service.command(context(),request);}
    catch(error){
      if(request.type!=="settings"||!DESIGN_SETTINGS_CODES.has(error?.code))throw error;
      throw Object.assign(new Error(`[Canvas Design Settings:${error.code}] ${error.message}`,{cause:error}),{code:error.code});
    }
  });
  ipcMain.handle("ui-design:material", (_event, request = {}) => service.material(context(), request.taskId, request.materialId));
  ipcMain.handle("ui-design:working-preview", (_event, request = {}) => require("../ui-design/working-preview").readWorkingPreview(service.owner(context()).store, request.taskId, request.previewId));
  ipcMain.handle("ui-design:open-working-preview", (event, request = {}) => previews.open(event.sender, service.owner(context()).store, request.taskId, request.previewId, request.bounds));
  ipcMain.handle("ui-design:close-working-preview", event => {previews.close(event.sender.id); return {closed:true};});
  ipcMain.handle("ui-design:import", async (event, request = {}) => {
    const owner = context(), {store, runtime} = service.owner(owner), files = await chooseFiles(event);
    for (const filename of files || []) await store.importMaterial(request.taskId, {sourcePath: filename, screenId: request.screenId || null, partId: request.partId || null});
    runtime.changed(request.taskId); return service.detail(owner, request.taskId);
  });
  ipcMain.handle("ui-design:export-task", async (event, taskId) => {
    const owner = context(), filename = await chooseExchange(event, "export"); if (!filename) return {canceled: true};
    return require("../ui-design/exchange").exportTask(service.owner(owner).store, taskId, filename);
  });
  ipcMain.handle("ui-design:import-task", async event => {
    const owner = context(), filename = await chooseExchange(event, "import"); if (!filename) return {canceled: true};
    const task = await require("../ui-design/exchange").importTask(service.owner(owner).store, filename);
    service.emit("changed", {projectId: owner.projectId, taskId: task.taskId}); return task;
  });
  const changed = value => sendEvent("ui-design:changed", value);
  service.on("changed", changed); return () => service.off("changed", changed);
}
module.exports = {registerUiDesignIpc};
