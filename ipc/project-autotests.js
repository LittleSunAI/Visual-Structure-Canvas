"use strict";

function registerProjectAutotestsIpc({ipcMain,service,getContext,chooseAttachments=async()=>[],sendEvent=()=>{}}={}){
  const context=()=>{const value=getContext();if(!value?.projectId||!(value.workingRoot||value.sourceRoot))throw Object.assign(new Error("Сначала выберите проект."),{code:"PROJECT_NOT_SELECTED"});return {projectId:String(value.projectId),sourceRoot:value.sourceRoot,codeRoot:value.workingRoot||value.sourceRoot,canvasStoreRoot:value.canvasStoreRoot,contextEpoch:value.contextEpoch};};
  ipcMain.handle("project-autotests:overview",()=>service.overview(context()));
  ipcMain.handle('project-autotests:execution-context',()=>service.executionContextReadonly(context()));
  ipcMain.handle('project-autotests:execution-command',(_event,request)=>service.controlExecution(context(),request));
  ipcMain.handle("project-autotests:refresh",()=>service.refreshCatalog(context()));
  ipcMain.handle("project-autotests:run",(_event,request={})=>service.run(context(),request));
  ipcMain.handle("project-autotests:run-state",(_event,request={})=>service.runState(context().projectId,request.runId,request.options||{}));
  ipcMain.handle("project-autotests:conversation",(_event,request={})=>service.conversation(context().projectId,request));
  ipcMain.handle("project-autotests:control",(_event,request={})=>service.control(context(),request));
  ipcMain.handle("project-autotests:update-settings",async(_event,request={})=>{
    try{return await service.updateSettings(context(),request.patch||{},{expectedRevision:request.expectedRevision});}
    catch(error){
      if(error?.code!=="AUTOTEST_SETTINGS_STALE")throw error;
      throw Object.assign(new Error(`[Canvas Autotests Settings:${error.code}] ${error.message}`,{cause:error}),{code:error.code});
    }
  });
  ipcMain.handle("project-autotests:advisor-message",(_event,request={})=>service.advisorMessage(context(),request));
  ipcMain.handle("project-autotests:choose-attachments",async()=>service.addAttachments(context(),await chooseAttachments()));
  ipcMain.handle("project-autotests:remove-attachment",(_event,request={})=>service.removeAttachment(context(),request.id));
  const changed=value=>sendEvent("project-autotests:changed",value),progress=value=>sendEvent("project-autotests:progress",value);service.on("changed",changed);service.on("progress",progress);return()=>{service.off("changed",changed);service.off("progress",progress);};
}

module.exports={registerProjectAutotestsIpc};
