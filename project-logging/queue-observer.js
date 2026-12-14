"use strict";
const {LoggingFileAction}=require("./file-action"),path=require("node:path");
function createLoggingQueueObserver({service,admission}){return async({receipt,error=null})=>{
 const {projectId,operationId}=receipt,state=receipt.kind==="reconcile"?await service.catalogActionState(receipt):await service.operation(projectId,operationId);
 const nativeActive=[...service.running.values()].some(value=>value.state?.projectId===projectId&&value.state?.operationId===operationId&&value.nativeInvocationId===receipt.nativeInvocationId&&value.nativeExecuting);
 if(nativeActive||error?.nativeEffectUnknown||!receipt.callbackReturned)return {effectStopped:false,effectActive:nativeActive};
 const models=receipt.kind==="reconcile"?null:await service.turnRunner?.observeOperation(projectId,operationId);if(models?.effectStopped===false)return {effectStopped:false};
 if(!["advisor","reconcile"].includes(receipt.kind))for(const name of ["apply","remove","rebind","legacy-return"]){const journal=await new LoggingFileAction({projectRoot:state.projectRoot,storeRoot:service.paths(projectId).root,operationRoot:path.dirname(service.operationPath(projectId,operationId)),name}).load();if(journal&&!["COMMITTED","ROLLED_BACK"].includes(journal.phase))return {effectStopped:false};}
 for(const request of admission.snapshot().requests.filter(value=>value.projectId===projectId&&value.ownerType==="project-logging"&&value.ownerId===operationId&&value.requiresModel===false&&value.idempotencyKey===`project-logging:${receipt.nativeInvocationId}`&&value.status==="unconfirmed")){const proof=request.nativeEffect?models?.terminalTurns?.find(value=>value.threadId===request.nativeEffect.threadId&&value.turnId===request.nativeEffect.turnId):null;if(request.nativeEffect&&!proof)continue;await admission.release(request.lease.leaseId,{outcome:"stopped",...(proof?{evidence:{nativeTerminalConfirmed:true,threadId:proof.threadId,turnId:proof.turnId}}:{})});}
 if(admission.snapshot().requests.some(value=>value.projectId===projectId&&value.ownerId===operationId&&["project-logging","project-logging-turn"].includes(value.ownerType)&&["running","pausing","unconfirmed"].includes(value.status)))return {effectStopped:false};
 if(receipt.kind==="reconcile")return {effectStopped:true,terminalState:receipt.error?"error":"completed"};
 if(receipt.error?.nativeEffectUnknown)return {effectStopped:true,resumeSafe:true};
 if(["remove","rebind"].includes(receipt.kind))return receipt.pauseRequested&&receipt.error?{effectStopped:true,resumeSafe:true}:{effectStopped:true,terminalState:receipt.error?"error":"completed"};
 if(receipt.kind==="advisor"){if(state.pendingAdvisor?.status==="completed")return {effectStopped:true,terminalState:"completed"};return receipt.pauseRequested||["usage_limit_exceeded","ADMISSION_CLOSED","ADMISSION_GENERATION_CHANGED","PROVIDER_ACCESS_BLOCKED","LOGGING_STOPPED","turn_interrupted"].includes(receipt.error?.code)?{effectStopped:true,resumeSafe:true}:{effectStopped:true,terminalState:"error"};}
 if(["COMPLETED","REVIEWING","UNVERIFIED"].includes(state.status))return {effectStopped:true,terminalState:"completed"};
 if(["PAUSED","STOPPED"].includes(state.status))return {effectStopped:true,resumeSafe:true};
 if(state.status==="FAILED")return {effectStopped:true,terminalState:"error"};
 return {effectStopped:false};
};}
module.exports={createLoggingQueueObserver};
