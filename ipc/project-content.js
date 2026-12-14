"use strict";

const {invariant} = require("../multi-project/errors");
const {safeId} = require("../project-content/contracts");
const TASK_SAVE_PRESENTATION_CODES=new Set(["CONTENT_STALE_REVISION","CONTENT_TASK_NOT_FOUND"]);

function registerProjectContentIpc({ipcMain, service, adapter, coordinator, getContext, saveMetadata = null, materialReader = null, importedReader = null, conversations = null, executionProjection = null, readAccepted=null,readNativeMessage=null,metadataFailure = () => false,sendEvent=()=>{}}) {
  const owner = request => {
    const runtime = getContext();
    invariant(runtime?.projectId && runtime.sourceRoot, "PROJECT_NOT_SELECTED", "Select a project first.");
    invariant(!request?.projectId || request.projectId === runtime.projectId, "TARGET_MISMATCH", "Content request belongs to another project.");
    return runtime.projectId;
  };
  ipcMain.handle('project-content:execution-context',(_event,request={})=>adapter.executionContextReadonly(owner(request)));
  ipcMain.handle('project-content:execution-command',(_event,request={})=>adapter.controlExecution(owner(request),request));
  ipcMain.handle("project-content:read", async (_event, request = {}) => {
    const projectId = owner(request);
    if (request.type === "overview") {
      try { await service.store.initialize(projectId); }
      catch (error) { if (error.code === "CONTENT_ROOT_MISSING") return {initialized: false, records: [], nextCursor: null}; throw error; }
      return {initialized: true, ...await service.overview(projectId, request.options)};
    }
    if (request.type === "task") return service.task(projectId, request.taskId);
    if(request.type==='native-message'){
      invariant(readNativeMessage,'CONTENT_CHANNEL_UNAVAILABLE','Native message reader is not connected.');
      const unexpected=Object.keys(request).filter(key=>!['type','projectId','taskId','messageId','role','commandId'].includes(key));
      invariant(!unexpected.length,'CONTENT_MESSAGE_INVALID',`Native message view accepts IDs, not renderer native addresses. Unsupported fields: ${unexpected.join(', ')}.`);
      return readNativeMessage(projectId,{taskId:request.taskId,messageId:request.messageId,role:request.role});
    }
    if(request.type==='imported-page'){invariant(importedReader,'CONTENT_RUNTIME_NOT_READY','Imported material reader is not connected.');return importedReader.page(projectId,request);}
    if(request.type==='imported-history'){invariant(importedReader,'CONTENT_RUNTIME_NOT_READY','Imported material reader is not connected.');return importedReader.history(projectId,request);}
    if(request.type==='accepted-set'){invariant(readAccepted,'CONTENT_RUNTIME_NOT_READY','Accepted set reader is not connected.');return readAccepted(projectId,request);}
    if (request.type === "execution") {
      invariant(executionProjection,"CONTENT_RUNTIME_NOT_READY","Execution projection is not connected.");
      return executionProjection.read(projectId,request.taskId);
    }
    if(request.type==='prepared-page'){
      invariant(executionProjection,'CONTENT_RUNTIME_NOT_READY','Preparation reader is not connected.');
      return executionProjection.preparationPage(projectId,request);
    }
    if(request.type==="evaluation-report"){
      invariant(executionProjection,"CONTENT_RUNTIME_NOT_READY","Execution projection is not connected.");
      return executionProjection.evaluationReport(projectId,request);
    }
    if (request.type === "conversation") {
      invariant(conversations,"CONTENT_CHANNEL_UNAVAILABLE","Content channels are not connected.");
      if(executionProjection)return executionProjection.conversation(projectId,request.taskId,{...request.options,role:request.role});
      return conversations.read(projectId,request.taskId,{...request.options,role:request.role});
    }
    if (request.type === "material") {
      invariant(materialReader, "CONTENT_PREVIEW_UNAVAILABLE", "Просмотр материалов ещё не подключён.");
      return materialReader.read(getContext(), request);
    }
    if (request.type === "catalog-page") return service.catalogPage(projectId, request.options);
    if (request.type === "layout") return service.store.read(projectId, "layouts", safeId(request.taskId));
    if (request.type === "metadata-receipt") {
      const commandId = safeId(request.commandId), taskId = safeId(request.taskId), record = await service.store.read(projectId, "commands", commandId);
      invariant(!record || record.receipt?.kind === "metadata" && record.receipt.taskId === taskId, "TARGET_MISMATCH", "Подтверждение относится к другой задаче.");
      invariant(!request.request || request.request.commandId === commandId && request.request.taskId === taskId, "TARGET_MISMATCH", "Запрос подтверждения относится к другой команде.");
      // Absence alone is never proof that an IPC/model operation has stopped.
      // This optional proof is scoped to a completed native metadata invocation
      // in this process; restart/unknown/in-flight returns false.
      return {commandId, taskId, state: record?.receipt.state || "absent", settledWithoutCapture: !record && Boolean(request.request && metadataFailure(projectId,request.request))};
    }
    if (request.type === "operation") {
      const operation = await service.store.read(projectId, "operations", safeId(request.operationId));
      invariant(operation && (!request.taskId || request.taskId === operation.taskId), "TARGET_MISMATCH", "Content operation belongs to another task.");
      return operation;
    }
    throw Object.assign(Error("Unknown content read."), {code: "CONTENT_UNKNOWN_COMMAND"});
  });
  ipcMain.handle("project-content:save", async (_event, request = {}) => {
    const projectId = owner(request);
    if(request.type==="task"){
      try{
        return await (saveMetadata?saveMetadata(projectId,request):service.saveTask(projectId,request.taskId,request));
      }catch(error){
        if(!TASK_SAVE_PRESENTATION_CODES.has(error?.code))throw error;
        throw Object.assign(new Error(`[Canvas Content:${error.code}] ${error.message}`,{cause:error}),{code:error.code});
      }
    }
    if (saveMetadata) return saveMetadata(projectId, request);
    if (request.type === "create-task") {
      await service.store.initialize(projectId, {create: true});
      // Renderer supplies a stable ID to recover a lost metadata ACK.
      safeId(request.taskId, "taskId");
      return service.createTask(projectId, request);
    }
    if (request.type === "instruction") return service.saveInstruction(projectId, request.taskId, request);
    if (request.type === "layout") return service.saveLayout(projectId, request.taskId, request);
    throw Object.assign(Error("Unknown content save."), {code: "CONTENT_UNKNOWN_COMMAND"});
  });
  ipcMain.handle("project-content:command", (_event, request = {}) => adapter.accept(owner(request), request.taskId, request));
  ipcMain.handle("project-content:control", async (_event, request = {}) => {
    const projectId = owner(request), job = coordinator.queue.job(request.jobId);
    invariant(job.projectId === projectId && job.ownerType === "project-content" && job.nativeRef.operationId === request.operationId && job.nativeRef.taskId === request.taskId,
      "TARGET_MISMATCH", "Content control differs from the queued operation.");
    if (["pause", "resume"].includes(request.type)) return coordinator.pause({scope: "task", jobId: job.jobId, paused: request.type === "pause"});
    if (request.type === "cancel") return coordinator.cancel(job.jobId);
    throw Object.assign(Error("Unknown content control."), {code: "CONTENT_UNKNOWN_COMMAND"});
  });
  const pending=new Map();let scheduled=false,disposed=false;const changed=event=>{if(disposed||!event?.projectId)return;pending.set(JSON.stringify([event.projectId,event.operationId]),event);if(scheduled)return;scheduled=true;setImmediate(()=>{scheduled=false;if(disposed)return;for(const event of pending.values())sendEvent('project-content:execution-changed',event);pending.clear();});};adapter.on?.('execution-changed',changed);return()=>{disposed=true;pending.clear();adapter.off?.('execution-changed',changed);};
}

module.exports = {registerProjectContentIpc};
