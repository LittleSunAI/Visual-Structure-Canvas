"use strict";

const {withToolPreferencesPresentation}=require("./tool-preferences-presentation");
const SESSION_SETTINGS_ERRORS=new Set(["STALE_REVISION","CLEANUP_SETTINGS_LOCKED","CLEANUP_SESSION_NOT_FOUND","CLEANUP_REVISION_REQUIRED"]);
const CONTINUE_ERRORS=new Set(['STALE_REVISION','CLEANUP_REVISION_REQUIRED']);

function registerProjectCleanupIpc({ipcMain,service,getContext,sendEvent=()=>{}}={}){
  const context=()=>{const value=getContext();if(!value?.projectId||!value?.sourceRoot)throw Object.assign(new Error("Сначала выберите проект."),{code:"PROJECT_NOT_SELECTED"});return {projectId:value.projectId,projectRoot:value.sourceRoot,targetRoot:value.workingRoot||value.sourceRoot,canvasStoreRoot:value.canvasStoreRoot};};
  ipcMain.handle("project-cleanup:overview",()=>service.overview(context()));
  ipcMain.handle('project-cleanup:execution-context',()=>service.queueAdapter.executionContextReadonly(context().projectId));
  ipcMain.handle('project-cleanup:execution-command',(_event,request)=>service.queueAdapter.controlExecution(context().projectId,request));
  ipcMain.handle("project-cleanup:preferences",()=>service.preferences(context()));
  ipcMain.handle("project-cleanup:save-preferences",(_event,request={})=>withToolPreferencesPresentation(()=>{const owner=context();if(request.projectId!==owner.projectId)throw Object.assign(new Error("Проект сменился; откройте настройки заново."),{code:"PROJECT_CONTEXT_CHANGED"});return service.savePreferences({...owner,changes:request.changes||{},expectedRevision:request.expectedRevision});}));
  ipcMain.handle("project-cleanup:session",(_event,request={})=>service.viewSession({...context(),sessionId:request.sessionId}));
  ipcMain.handle("project-cleanup:conversations",(_event,request={})=>service.conversations({...context(),sessionId:request.sessionId}));
  ipcMain.handle("project-cleanup:conversation",(_event,request={})=>service.conversation({...context(),sessionId:request.sessionId,threadId:request.threadId}));
  ipcMain.handle("project-cleanup:history",(_event,request={})=>service.history({...context(),sessionId:request.sessionId}));
  ipcMain.handle("project-cleanup:create",(_event,request={})=>service.createAndStart({...context(),title:request.title,settings:request.settings||{}}));
  function requireRevision(value){
    if(!Number.isSafeInteger(value)||value<0)throw Object.assign(Error('Откройте сведения очистки заново: версия не получена.'),{code:'CLEANUP_REVISION_REQUIRED'});
  }
  async function continueReviewedSession(base,expectedRevision){
    try{
      requireRevision(expectedRevision);
      return await service.continueAfterReview({...base,expectedRevision});
    }catch(error){
      if(!CONTINUE_ERRORS.has(error?.code))throw error;
      throw Object.assign(new Error(`[Canvas Cleanup Continue:${error.code}] ${error.message}`,{cause:error}),{code:error.code});
    }
  }
  async function updateSettings(base,request){
    try{
      requireRevision(request.expectedRevision);
      return await service.updateSettings({...base,settings:request.settings||{},settingsPatch:request.settingsPatch||null,expectedRevision:request.expectedRevision});
    }catch(error){
      if(!SESSION_SETTINGS_ERRORS.has(error?.code))throw error;
      throw Object.assign(new Error(`[Canvas Cleanup Settings:${error.code}] ${error.message}`,{cause:error}),{code:error.code});
    }
  }
  ipcMain.handle("project-cleanup:command",(_event,request={})=>{
    const base={...context(),sessionId:request.sessionId};
    if(request.type==="update-settings")return updateSettings(base,request);
    if(request.type==="continue")return continueReviewedSession(base,request.expectedRevision);
    if(request.type==="pause")return service.pause(base);
    if(request.type==="stop-now")return service.stopNow(base);
    if(request.type==="resume")return service.resume(base);
    if(request.type==="decide-candidate")return service.decideCandidate({...base,candidateId:request.candidateId,decision:request.decision});
    if(request.type==="advisor-message")return service.advisorMessage({...base,text:request.text,attachments:request.attachments});
    throw Object.assign(new Error("Неизвестная команда очистки проекта."),{code:"UNKNOWN_PROJECT_CLEANUP_COMMAND"});
  });
  const changed=event=>sendEvent("project-cleanup:changed",event||{}),progress=event=>sendEvent("project-cleanup:progress",event||{});service.on("changed",changed);service.on("progress",progress);
  return()=>{service.off("changed",changed);service.off("progress",progress);};
}

module.exports={registerProjectCleanupIpc};
