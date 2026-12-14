"use strict";
function createCleanupQueueObserver({service,admission}){
 return async({receipt,error=null})=>{
  const {projectId,sessionId,operationId}=receipt,state=await service.store.readState(projectId,sessionId);
  const advisor=receipt.kind==="advisor",invocation=advisor?await service.store.readJson(projectId,sessionId,`advisor-requests/${operationId}.json`,null):state?.queueInvocation;
  if(invocation?.operationId!==operationId)return {effectStopped:false};
  const nativeActive=service.active.get(projectId)?.sessionId===sessionId&&service.active.get(projectId)?.nativeExecuting===true;
  const checkActive=[...(service.runningChecks.get(`${projectId}/${sessionId}`)||[])].some(id=>service.processRunner.active?.has(id)??true);
  if(nativeActive||checkActive||error?.nativeEffectUnknown)return {effectStopped:false,effectActive:nativeActive};
  const models=await service.turnRunner?.observeSession(projectId,sessionId);if(models?.effectStopped===false)return {effectStopped:false};
  let fileRecoveryRequired=false;
  if(!advisor){const journals=await service.workspaceService.inspectApplications({projectId,sessionId,sourceRoot:state.targetRoot});if(journals.some(value=>value.nativeRunning))return {effectStopped:false};fileRecoveryRequired=journals.some(value=>!["FINALIZED","ROLLED_BACK"].includes(value.status))||state.status==="RECOVERY_REQUIRED";if(state.lastError?.code==="CLEANUP_COMPLETED_RESULT_UNSAVED")return {effectStopped:false};}
  if(!invocation.callbackReturned)return {effectStopped:false};
  for(const request of admission.snapshot().requests.filter(value=>value.projectId===projectId&&value.ownerId===sessionId&&value.ownerType==="project-cleanup"&&value.requiresModel===false&&value.idempotencyKey===`project-cleanup:${invocation.nativeOperationId}`&&value.status==="unconfirmed")){
   const proof=request.nativeEffect?models?.terminalTurns?.find(value=>value.threadId===request.nativeEffect.threadId&&value.turnId===request.nativeEffect.turnId):null;if(request.nativeEffect&&!proof)continue;
   await admission.release(request.lease.leaseId,{outcome:"stopped",...(proof?{evidence:{nativeTerminalConfirmed:true,threadId:proof.threadId,turnId:proof.turnId}}:{})});
  }
  const active=admission.snapshot().requests.some(value=>value.projectId===projectId&&value.ownerId===sessionId&&["project-cleanup","project-cleanup-turn"].includes(value.ownerType)&&["running","pausing","unconfirmed"].includes(value.status));if(active)return {effectStopped:false};
  if(advisor){
   if(receipt.cancelRequested)return {effectStopped:true,terminalState:"cancelled"};
   if(invocation.status==="completed")return {effectStopped:true,terminalState:"completed"};
   if(invocation.status==="checkpointed")return invocation.error?.nativeEffectUnknown||receipt.pauseRequested||["usage_limit_exceeded","PROVIDER_ACCESS_BLOCKED","ADMISSION_CLOSED","ADMISSION_GENERATION_CHANGED","OPERATION_STOPPED","turn_interrupted"].includes(invocation.error?.code)?{effectStopped:true,resumeSafe:true}:{effectStopped:true,terminalState:"error"};
   return {effectStopped:false};
  }
  // Recovery is another entry into the same native cycle, never a release of
  // its source writer. Cancel cannot turn an unfinished file journal terminal.
  if(fileRecoveryRequired)return receipt.cancelRequested?{effectStopped:false}:{effectStopped:true,resumeSafe:true,fileRecoveryRequired:true};
  if(state.lastError?.nativeEffectUnknown)return {effectStopped:true,resumeSafe:true};
  if(["COMPLETED","REVIEWING"].includes(state.status)&&state.revision>receipt.acceptedRevision)return {effectStopped:true,terminalState:"completed"};
  if(state.status==="FAILED")return {effectStopped:true,terminalState:"error"};
  if(["PAUSED","STOPPED"].includes(state.status)&&!state.activeOperation)return {effectStopped:true,resumeSafe:true};
  return {effectStopped:false};
 };
}
module.exports={createCleanupQueueObserver};
