'use strict';
const {randomUUID}=require('node:crypto');
const {withModelTurnAdmission}=require('../multi-project/model-turn-admission');
const {invariant}=require('../multi-project/errors');
const {replyOwner}=require('./conversation-reply-stop');

// Discussion ownership exists before waiting for the one existing model broker.
// A local abort cancels only this acquisition, never the executing project run.
async function runReplyTurn({admission,executionContext,chatService,projectId,task,channel,signal,resourceRoot,projectRoot,accountGeneration,assertCurrent},operation){
 const ownerId=channel==='advisor'?task.taskId:`thinker-dialog-${task.taskId}`,idempotencyKey='conversation-'+randomUUID();let invoked=false,confirmed=null;
 const confirmNativeEffect=async({lease,result,error})=>{
  const get=()=>admission.snapshot().requests.find(row=>row.requestId===lease.requestId),request=get();
  invariant(request&&request.projectId===projectId&&request.ownerType==='project-workflow-turn'&&request.ownerId===ownerId&&request.lease?.leaseId===lease.leaseId,'NATIVE_STOP_UNCONFIRMED','Conversation admission owner changed.');
  const checkpoint=request.nativeEffect||request.nativeDispatch;
  if(!checkpoint){invariant(!result?.threadId&&!error?.nativeEffectUnknown,'NATIVE_STOP_UNCONFIRMED','Conversation dispatch is not confirmed.');return;}
  invariant(checkpoint.threadId&&checkpoint.turnId&&(!result?.threadId||result.threadId===checkpoint.threadId),'NATIVE_STOP_UNCONFIRMED','Conversation turn is not exact.');
  const signature=value=>JSON.stringify([value.requestId,value.projectId,value.ownerType,value.ownerId,value.accountGeneration,value.commandFingerprint,value.nativeDispatch,value.nativeEffect,value.resourceClaims,value.resourceParent]);
  const captured=signature(request),owner=replyOwner({chatService,projectId,task,channel}),validateReceipt=async()=>{await assertCurrent();await chatService.registry.assertThreadOwner(projectRoot,checkpoint.threadId,owner);admission.validateLease(lease.leaseId,{projectId,ownerType:'project-workflow-turn',ownerId,requiresModel:true});invariant(signature(get())===captured,'NATIVE_STOP_UNCONFIRMED','Conversation admission changed during proof.');};
  const proof=await chatService.inspectAdmittedTurnProcesses({projectRoot,request,checkpoint,stop:false,terminalOnly:true,validateReceipt});
  invariant(proof.effectStopped===true&&proof.effectActive===false&&proof.unknown===false&&['completed','interrupted','failed'].includes(proof.nativeStatus),'NATIVE_STOP_UNCONFIRMED','Conversation terminal process proof is unavailable.');
  confirmed={...proof,nativeTerminalConfirmed:true,threadId:checkpoint.threadId,turnId:checkpoint.turnId};return confirmed;
 };
 try{const result=await withModelTurnAdmission({admission,executionContext,projectId,ownerType:'project-workflow-turn',ownerId,signal,accountGeneration,idempotencyKey,fallbackClaims:[{resourceRoot,namespace:'project-conversation-documents',domain:'documents',mode:'write',confidence:'exact'}],confirmNativeEffect},async()=>{await assertCurrent();if(signal.aborted)throw Object.assign(Error('Ответ остановлен до отправки.'),{code:'OPERATION_STOPPED',nativeNotDispatched:true});invoked=true;return operation();});if(result?.executionConfirmation?.state==='unconfirmed')throw Object.assign(Error('Завершение ответа пока не подтверждено. Повторная отправка не запущена.'),{code:'NATIVE_STOP_UNCONFIRMED',nativeEffectUnknown:true,nativeThreadId:result.executionConfirmation.threadId,nativeTurnId:result.executionConfirmation.turnId});return confirmed?{...result,turnId:confirmed.turnId}:result;}
 catch(error){
  if(!invoked&&error.nativeEffectUnknown!==true){
    // Fresh attempt identity and this live callback prove no provider operation
    // ran. A failed cancellation commit must still remain unknown/held.
    const request=admission.snapshot().requests.find(row=>row.projectId===projectId&&row.ownerType==='project-workflow-turn'&&row.ownerId===ownerId&&row.idempotencyKey===idempotencyKey);
    if(request&&['paused','stopped','completed','error'].includes(request.status)&&!request.lease&&!request.nativeDispatch&&!request.nativeEffect)error.nativeNotDispatched=true;
    else {error.nativeEffectUnknown=true;error.nativeNotDispatched=false;}
  }
  throw error;
 }
}
module.exports={runReplyTurn};
