'use strict';
const crypto=require('node:crypto');
const fail=(code,message)=>{throw Object.assign(Error(message),{code});};
const ACTIONS=new Set(['CONTINUE','PAUSE_BOUNDARY','INTERRUPT_NOW']);
const unavailable=state=>['COMPLETED','REVIEWING','UNVERIFIED','FAILED','RECOVERY_REQUIRED'].includes(state.status)||state.accountSwitchPending||state.lastError?.nativeEffectUnknown;
function validate(request){
 if(typeof request?.commandId!=='string'||!request.commandId.trim()||request.commandId.length>200||!ACTIONS.has(request.action)||!Number.isSafeInteger(request.contextRevision)||request.contextRevision<1||!Number.isSafeInteger(request.expectedStateRevision)||request.expectedStateRevision<0||!Number.isSafeInteger(request.expectedControlRevision)||request.expectedControlRevision<0||typeof request.operationId!=='string'||!request.operationId||typeof request.invocationId!=='string'||!request.invocationId)fail('INVALID_EXECUTION_CONTROL','Не получена точная цель управления логированием.');
 return crypto.createHash('sha256').update(JSON.stringify([request.commandId,request.action,request.operationId,request.invocationId,request.contextRevision,request.expectedStateRevision,request.expectedControlRevision])).digest('hex');
}
function apply(state,request){
 const fingerprint=validate(request),saved=(state.generalExecutionReceipts||[]).find(item=>item.commandId===request.commandId);
 if(saved){if(saved.fingerprint!==fingerprint)fail('EXECUTION_CONTROL_CONFLICT','Эта команда уже принята с другими параметрами.');return {state,receipt:saved,replayed:true};}
 if(state.operationId!==request.operationId)fail('TARGET_MISMATCH','Выполнение логирования сменилось.');
 if(state.revision!==request.expectedStateRevision||(state.generalExecutionControl?.revision||0)!==request.expectedControlRevision)fail('STALE_REVISION','Состояние логирования изменилось; обновите кнопки.');
 if(unavailable(state))fail('EXECUTION_CONTROL_UNAVAILABLE','Это выполнение требует отдельного решения или восстановления.');
 if(request.expectedControlRevision===Number.MAX_SAFE_INTEGER)fail('EXECUTION_CONTROL_CONFLICT','Превышена версия управления.');
 const receipt={commandId:request.commandId,fingerprint,action:request.action,revision:request.expectedControlRevision+1,operationId:request.operationId,invocationId:request.invocationId,contextRevision:request.contextRevision},next=structuredClone(state);
 next.generalExecutionControl=receipt;next.generalExecutionReceipts=require('../multi-project/bounded-control-receipts').retainNativeControlReceipts([...(state.generalExecutionReceipts||[]),receipt]);
 next.executionStopProofRequired=Boolean(state.executionStopProofRequired||request.action==='INTERRUPT_NOW');
 if(request.action==='CONTINUE'){
  next.pauseRequested=Boolean(next.executionStopProofRequired);next.stopRequested=Boolean(next.executionStopProofRequired&&state.stopRequested);
  if(!next.executionStopProofRequired&&state.status==='PAUSE_REQUESTED')next.status=state.phase==='apply'?'APPLYING':state.phase==='verify'?'VERIFYING':'ANALYZING';
 }else{next.pauseRequested=true;if(request.action==='INTERRUPT_NOW'){next.stopRequested=true;next.status='STOPPING';}else if(!next.executionStopProofRequired&&state.status!=='PAUSED')next.status='PAUSE_REQUESTED';}
 return {state:next,receipt,replayed:false};
}
module.exports={validate,apply,unavailable};
