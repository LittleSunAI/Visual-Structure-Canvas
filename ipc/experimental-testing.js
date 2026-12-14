"use strict";
const {boundedTask}=require("../experimental-testing/task-view");
const SETTINGS_REVISION_ERRORS=new Set(["TESTING_SETTINGS_REVISION_INVALID","TESTING_SETTINGS_REVISION_MISMATCH"]);

function settingsError(error){
  return Object.assign(new Error(`[Canvas Testing Settings:${error.code}] ${error.message}`,{cause:error}),{code:error.code});
}

function registerExperimentalTestingIpc({ipcMain,service,getContext,sendEvent=()=>{}}={}){
  const context=()=>{const value=getContext();if(!value?.projectId||!value?.sourceRoot)throw Object.assign(new Error("Сначала выберите проект."),{code:"PROJECT_NOT_SELECTED"});return {projectId:value.projectId,sourceRoot:value.sourceRoot};};
  // The registry supplies the selected/enveloped owner. Payload data cannot
  // substitute a different project or source root for that trusted context.
  const owned=request=>({...request,...context()});
  const present=value=>{if(value?.taskId&&Array.isArray(value.runs))value=boundedTask(value);return value&&Array.isArray(value.materials)?{...value,materials:value.materials.map(({sourcePath,stagedPath,persistentDirectory,originalPath,...item})=>item)}:value;};
  ipcMain.handle("experimental-testing:overview",()=>service.overview(context()));
  ipcMain.handle('experimental-testing:execution-context',()=>service.queueAdapter.executionContextReadonly(context().projectId));
  ipcMain.handle('experimental-testing:execution-command',(_event,request={})=>service.queueAdapter.controlExecution(context().projectId,request));
  ipcMain.handle("experimental-testing:preferences",()=>service.preferences(context()));
  ipcMain.handle("experimental-testing:save-preferences",(_event,request={})=>{const owner=context();if(request.projectId!==owner.projectId)throw settingsError(Object.assign(new Error("Проект сменился. Откройте настройки заново."),{code:"PROJECT_CHANGED"}));return service.savePreferences({...owner,changes:request.changes});});
  ipcMain.handle("experimental-testing:task",async(_event,request={})=>present(await service.viewTask({...context(),taskId:request.taskId})));
  for(const name of ["history","conversations","conversation","response","candidateFile"])ipcMain.handle("experimental-testing:"+name,(_event,request={})=>service[name](owned(request)));
  ipcMain.handle("experimental-testing:run",(_event,request={})=>service.run(owned(request)));
  ipcMain.handle("experimental-testing:materials",async(_event,request={})=>present(await service.chooseMaterials(owned(request))));
  ipcMain.handle("experimental-testing:mutate",async(_event,request={})=>{
    const base=owned(request);
    if(request.type==="create-group")return present(await service.createGroup(base));
    if(request.type==="archive-group")return present(await service.archiveGroup(base));
    if(request.type==="create-task")return present(await service.createTask(base));
    if(request.type==="rename-task")return present(await service.renameTask(base));
    if(request.type==="archive-task")return present(await service.archiveTask(base));
    if(request.type==="update-task-settings"){
      try{return present(await service.updateTaskSettings(base));}
      catch(error){
        if(!SETTINGS_REVISION_ERRORS.has(error?.code))throw error;
        throw settingsError(error);
      }
    }
    if(request.type==="update-task")return present(await service.updateTask(base));
    if(request.type==="select-candidate")return present(await service.selectCandidate(base));
    if(request.type==="save-document"){
      try{return present(await service.saveDocument(base));}
      catch(error){
        if(error?.code!=="TASK_DOCUMENT_CHANGED")throw error;
        throw Object.assign(new Error(`[Canvas Testing Document:${error.code}] ${error.message}`,{cause:error}),{code:error.code});
      }
    }
    if(request.type==="add-materials")return present(await service.addMaterials(base));
    if(request.type==="remove-material")return present(await service.removeMaterial(base));
    throw Object.assign(new Error("Неизвестная локальная команда тестирования."),{code:"UNKNOWN_TESTING_MUTATION"});
  });
  ipcMain.handle("experimental-testing:execute",async(_event,request={})=>{
    const base=owned(request);
    // Preparation continues in the background under its own lifecycle lease.
    // Waiting here would keep the renderer IPC lease alive and deadlock the
    // nested preparation lease on the same testing resource.
    if(request.type==="prepare")return present(await service.prepare(base));
    if(request.type==="send-message")return present(await service.sendMessage(base));
    if(request.type==="start-run")return present(await service.startRun(base));
    if(request.type==="start-analysis")return present(await service.startAnalysis(base));
    if(request.type==="start-changes")return present(await service.startChanges(base));
    if(request.type==="prepare-promotion")return present(await service.preparePromotion(base));
    if(request.type==="recover-files")return present(await service.recoverFiles(base));
    if(request.type==="confirm-promotion")return present(await service.confirmPromotion(base));
    if(request.type==="revert-promotion")return present(await service.revertPromotion(base));
    if(request.type==="activate-variant")return present(await service.activateVariant(base));
    throw Object.assign(new Error("Неизвестная команда выполнения тестирования."),{code:"UNKNOWN_TESTING_EXECUTION"});
  });
  ipcMain.handle("experimental-testing:control",async(_event,request={})=>{
    const base=owned(request);if(request.type==="stop-preparation")return service.stopPreparation(base);if(request.type==="stop-advisor")return service.stopAdvisor(base);if(request.type==="stop-run")return service.stopRun(base);if(request.type==="stop-analysis")return service.stopAnalysis(base);if(request.type==="stop-changes")return service.stopChanges(base);if(request.type==="stop-promotion")return service.stopPromotion(base);if(request.type==="stop-variant")return service.stopVariant(base);
    throw Object.assign(new Error("Неизвестная команда управления тестированием."),{code:"UNKNOWN_TESTING_CONTROL"});
  });
  const changed=event=>sendEvent("experimental-testing:changed",event||{}),progress=event=>sendEvent("experimental-testing:progress",event||{});service.on("changed",changed);service.on("progress",progress);
  return()=>{service.off("changed",changed);service.off("progress",progress);};
}

module.exports={registerExperimentalTestingIpc};
