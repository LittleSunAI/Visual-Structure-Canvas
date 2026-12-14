"use strict";

const {withToolPreferencesPresentation}=require("./tool-preferences-presentation");

const PROFILE_PRESENTATION_CODES=new Set([
  "LOGGING_PROFILE_REVISION_INVALID","LOGGING_PROFILE_REVISION_MISMATCH","CENTER_READ_CHANGED"
]);

function registerProjectLoggingIpc({ipcMain,service,getContext,sendEvent=()=>{}}){
  const context=()=>{const value=getContext();if(!value?.projectId||!value?.sourceRoot)throw Object.assign(new Error("Сначала выберите проект."),{code:"PROJECT_NOT_SELECTED"});return {projectId:String(value.projectId),projectRoot:value.sourceRoot};};
  ipcMain.handle("project-logging:overview",()=>service.overview(context()));
  ipcMain.handle('project-logging:execution-context',()=>service.queueAdapter.executionContextReadonly(context().projectId));
  ipcMain.handle('project-logging:execution-command',(_event,request)=>service.queueAdapter.controlExecution(context().projectId,request));
  ipcMain.handle("project-logging:preferences",()=>service.preferences(context()));
  ipcMain.handle("project-logging:save-preferences",(_event,request={})=>withToolPreferencesPresentation(()=>{const owner=context();if(request.projectId!==owner.projectId)throw Object.assign(new Error("Проект сменился. Откройте настройки заново."),{code:"PROJECT_CHANGED"});return service.savePreferences({...owner,changes:request.changes,expectedRevision:request.expectedRevision});}));
  ipcMain.handle("project-logging:operation",(_event,request={})=>service.viewOperation(context().projectId,request.operationId));
  ipcMain.handle("project-logging:conversations",(_event,request={})=>service.conversations({...context(),operationId:request.operationId}));
  ipcMain.handle("project-logging:conversation",(_event,request={})=>service.conversation({...context(),operationId:request.operationId,threadId:request.threadId}));
  ipcMain.handle("project-logging:history",(_event,request={})=>service.history({...context(),operationId:request.operationId}));
  ipcMain.handle("project-logging:source",(_event,request={})=>service.source({...context(),catalogId:request.catalogId}));
  ipcMain.handle("project-logging:catalog",()=>service.catalog(context()));
  ipcMain.handle("project-logging:repair-bindings",(_event,request={})=>service.repairBindings({...context(),catalogIds:Array.isArray(request.catalogIds)?request.catalogIds:[]}));
  ipcMain.handle("project-logging:reconcile",(_event,request={})=>service.reconcile({...context(),includePaths:Array.isArray(request.includePaths)?request.includePaths:[]}));
  ipcMain.handle("project-logging:start",(_event,request={})=>service.start({...context(),settings:request.settings||{}}));
  ipcMain.handle("project-logging:control",(_event,request={})=>service.control({...context(),operationId:request.operationId,type:request.type}));
  ipcMain.handle("project-logging:update-profile",async(_event,request={})=>{
    try{
      if(typeof request.expectedRevision!=="string")throw Object.assign(Error("Откройте профиль заново: версия не получена."),{code:"LOGGING_PROFILE_REVISION_INVALID"});
      return await service.updateProfile({...context(),patch:request.patch||{},expectedRevision:request.expectedRevision});
    }catch(error){
      if(!PROFILE_PRESENTATION_CODES.has(error?.code))throw error;
      throw Object.assign(new Error(`[Canvas Logging Profile:${error.code}] ${error.message}`,{cause:error}),{code:error.code});
    }
  });
  ipcMain.handle("project-logging:remove",(_event,request={})=>service.removeSet({...context(),setId:request.setId}));
  ipcMain.handle("project-logging:events",(_event,request={})=>service.events({...context(),limit:request.limit,before:request.before,pointId:request.pointId,category:request.category,query:request.query}));
  ipcMain.handle("project-logging:advisor-message",(_event,request={})=>service.advisorMessage({...context(),operationId:request.operationId,text:request.text||"",messageId:request.messageId,attachments:request.attachments}));
  const changed=value=>sendEvent("project-logging:changed",value),progress=value=>sendEvent("project-logging:progress",value);service.on("changed",changed);service.on("progress",progress);return()=>{service.off("changed",changed);service.off("progress",progress);};
}
module.exports={registerProjectLoggingIpc};
