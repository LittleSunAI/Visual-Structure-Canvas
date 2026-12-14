'use strict';
const crypto=require('node:crypto');
const fail=(code,message)=>{throw Object.assign(Error(message),{code});};
const ACTIONS=new Set(['CONTINUE','PAUSE_BOUNDARY','INTERRUPT_NOW']);
function validate(request){
 if(typeof request?.commandId!=='string'||!request.commandId.trim()||request.commandId.length>200||!ACTIONS.has(request.action)||!Number.isSafeInteger(request.contextRevision)||request.contextRevision<1||!Number.isSafeInteger(request.expectedStateRevision)||request.expectedStateRevision<0||!Number.isSafeInteger(request.expectedControlRevision)||request.expectedControlRevision<0||typeof request.sessionId!=='string'||!request.sessionId||typeof request.operationId!=='string'||!request.operationId)fail('INVALID_EXECUTION_CONTROL','Не получена точная цель управления очисткой.');
 return crypto.createHash('sha256').update(JSON.stringify([request.commandId,request.action,request.sessionId,request.operationId,request.contextRevision,request.expectedStateRevision,request.expectedControlRevision])).digest('hex');
}
function apply(state,request){
 const fingerprint=validate(request),saved=(state.generalExecutionReceipts||[]).find(item=>item.commandId===request.commandId);
 if(saved){if(saved.fingerprint!==fingerprint)fail('EXECUTION_CONTROL_CONFLICT','Эта команда уже принята с другими параметрами.');return {state,receipt:saved,replayed:true};}
 if(state.sessionId!==request.sessionId||state.queueInvocation?.operationId!==request.operationId)fail('TARGET_MISMATCH','Выполнение очистки сменилось.');
 if(state.revision!==request.expectedStateRevision||(state.generalExecutionControl?.revision||0)!==request.expectedControlRevision)fail('STALE_REVISION','Состояние очистки изменилось; обновите кнопки.');
 if(['COMPLETED','REVIEWING','FAILED','RECOVERY_REQUIRED'].includes(state.status)||state.accountSwitchPending||state.lastError?.nativeEffectUnknown)fail('EXECUTION_CONTROL_UNAVAILABLE','Это выполнение требует отдельного решения или восстановления.');
 if(request.expectedControlRevision===Number.MAX_SAFE_INTEGER)fail('EXECUTION_CONTROL_CONFLICT','Превышена версия управления.');
 const receipt={commandId:request.commandId,fingerprint,action:request.action,revision:request.expectedControlRevision+1,sessionId:request.sessionId,operationId:request.operationId,contextRevision:request.contextRevision},next=structuredClone(state);
 next.generalExecutionControl=receipt;next.generalExecutionReceipts=require('../multi-project/bounded-control-receipts').retainNativeControlReceipts([...(state.generalExecutionReceipts||[]),receipt]);
 // A later soft request cannot undo an interrupt already sent. Continue also
 // retains this fence until native owners prove their old effects stopped.
 next.executionStopProofRequired=Boolean(state.executionStopProofRequired||request.action==='INTERRUPT_NOW');
 if(request.action==='CONTINUE'){
  next.pauseRequested=Boolean(next.executionStopProofRequired);next.stopRequested=Boolean(next.executionStopProofRequired&&state.stopRequested);
  if(!next.executionStopProofRequired&&state.status==='PAUSE_REQUESTED')next.status=state.phase==='analysis'?'ANALYZING':'PLANNING';
 }else{
  next.pauseRequested=true;
  if(request.action==='INTERRUPT_NOW'){next.stopRequested=true;next.status='STOPPING';}
  else if(!next.executionStopProofRequired&&state.status!=='PAUSED')next.status='PAUSE_REQUESTED';
 }
 return {state:next,receipt,replayed:false};
}
module.exports={validate,apply};
