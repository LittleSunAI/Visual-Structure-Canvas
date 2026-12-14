'use strict';
const {invariant}=require('../multi-project/errors'),{savedRevision}=require('../multi-project/control-center-read-utils');
const ACTIONS=new Set(['continue','pause-boundary','interrupt']);
function fingerprint(request){
 invariant(request&&Object.keys(request).every(key=>['sessionId','operationId','commandId','contextRevision','expectedRevision','action'].includes(key))&&[request.sessionId,request.operationId,request.commandId].every(value=>typeof value==='string'&&value&&value.length<=200)&&Number.isSafeInteger(request.contextRevision)&&request.contextRevision>0&&Number.isSafeInteger(request.expectedRevision)&&request.expectedRevision>0&&ACTIONS.has(request.action),'INVALID_EXECUTION_CONTROL','Нужна точная native цель управления Проверкой проекта.');return savedRevision([request.sessionId,request.operationId,request.commandId,request.contextRevision,request.expectedRevision,request.action]);
}
function receipt(session,request){const hash=fingerprint(request),history=session.generalExecutionReceipts||[];invariant(Array.isArray(history)&&history.length<=64&&Buffer.byteLength(JSON.stringify(history))<=65536,'EXECUTION_CONTROL_UNAVAILABLE','Native check control history is invalid.');const known=history.find(value=>value.commandId===request.commandId);invariant(!known||known.fingerprint===hash,'EXECUTION_CONTROL_CONFLICT','Команда Проверки проекта уже принята с другими параметрами.');return known;}
function apply(session,request,at){
 const known=receipt(session,request);if(known)return {state:session,receipt:known,replayed:true};invariant(session.sessionId===request.sessionId,'TARGET_MISMATCH','Native check session changed.');invariant(session.revision===request.expectedRevision,'STALE_PROJECT_CHECK_REVISION','Проверка проекта изменилась.');invariant(session.phase!=='recovery-required'&&session.executionConfirmation?.state!=='unconfirmed'&&!session.accountSwitchPending&&session.phase!=='stopped','EXECUTION_CONTROL_UNAVAILABLE','Проверка требует отдельного восстановления.');
 invariant(session.phase==='paused'||session.pendingRun||session.suspendedPendingRun,'EXECUTION_CONTROL_UNAVAILABLE','У проверки нет незавершённого native выполнения.');const next=structuredClone(session),revision=(session.generalExecutionControl?.revision||0)+1;invariant(Number.isSafeInteger(revision),'EXECUTION_CONTROL_UNAVAILABLE','Control revision exhausted.');const accepted={commandId:request.commandId,fingerprint:fingerprint(request),action:request.action,revision,operationId:request.operationId,contextRevision:request.contextRevision};next.generalExecutionControl=accepted;next.generalExecutionReceipts=[...(session.generalExecutionReceipts||[]),accepted].slice(-64);
 if(request.action==='continue'){
  next.executionStopProofRequired=Boolean(session.executionStopProofRequired||session.phase==='paused'&&session.generalExecutionControl?.action!=='pause-boundary');next.resumeRequestedAt=at;
  if(!next.executionStopProofRequired&&session.phase!=='paused'){next.pauseRequestedAt=null;next.resumeRequestedAt=null;}
 }else{
  next.resumeRequestedAt=null;next.pauseRequestedAt=at;
  if(request.action==='interrupt'){
   next.executionStopProofRequired=true;if(next.phase!=='paused'){next.suspendedPhase=next.phase;next.suspendedPendingRun=next.pendingRun;next.phase='paused';next.pendingRun=null;}
  }
 }
 return {state:next,receipt:accepted,replayed:false};
}
module.exports={fingerprint,receipt,apply};
