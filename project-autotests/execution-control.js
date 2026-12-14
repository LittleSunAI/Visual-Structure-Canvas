'use strict';
const {savedRevision}=require('../multi-project/control-center-read-utils'),{invariant}=require('../multi-project/errors');
const ACTIONS=new Set(['continue','pause-boundary','interrupt']);
function fingerprint(request){
 invariant(request&&Object.keys(request).every(key=>['runId','attemptId','commandId','contextRevision','expectedRevision','action'].includes(key))&&typeof request.commandId==='string'&&request.commandId.length>0&&request.commandId.length<=200&&ACTIONS.has(request.action)&&Number.isSafeInteger(request.contextRevision)&&request.contextRevision>0&&/^sha256:[a-f0-9]{64}$/.test(request.expectedRevision||'')&&[request.runId,request.attemptId].every(id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id)),'INVALID_EXECUTION_CONTROL','Не получена точная цель управления Автотестами.');return savedRevision([request.runId,request.attemptId,request.commandId,request.contextRevision,request.expectedRevision,request.action]);
}
function receipt(run,request){
 const hash=fingerprint(request),receipts=run.generalExecutionReceipts||[];invariant(Array.isArray(receipts)&&receipts.length<=64&&Buffer.byteLength(JSON.stringify(receipts))<=65536,'EXECUTION_CONTROL_UNAVAILABLE','Native Autotests control history is invalid.');const known=receipts.find(r=>r.commandId===request.commandId);invariant(!known||known.fingerprint===hash,'EXECUTION_CONTROL_CONFLICT','Команда Автотестов уже принята с другими параметрами.');return known;
}
function apply(run,request){
 const known=receipt(run,request);if(known)return {state:run,receipt:known,replayed:true};
 invariant(run.runId===request.runId&&run.queueAttemptId===request.attemptId&&run.queueManaged===true,'TARGET_MISMATCH','Выполнение Автотестов сменилось.');invariant(savedRevision(run)===request.expectedRevision,'STALE_REVISION','Состояние Автотестов изменилось.');invariant(!['COMPLETED','CANCELED','ERROR'].includes(run.status)&&!run.userStopped&&!run.stopRequested&&!run.accountSwitchPending&&!run.lastError?.nativeEffectUnknown,'EXECUTION_CONTROL_UNAVAILABLE','Это выполнение требует отдельного решения.');
 const revision=(run.generalExecutionControl?.revision||0)+1;invariant(Number.isSafeInteger(revision),'EXECUTION_CONTROL_UNAVAILABLE','Control revision exhausted.');const current={commandId:request.commandId,fingerprint:fingerprint(request),action:request.action,revision,attemptId:request.attemptId,contextRevision:request.contextRevision},state=structuredClone(run);
 state.generalExecutionControl=current;state.generalExecutionReceipts=require('../multi-project/bounded-control-receipts').retainNativeControlReceipts([...(run.generalExecutionReceipts||[]),current]);state.executionStopProofRequired=Boolean(run.executionStopProofRequired||request.action==='interrupt');state.pauseRequested=request.action!=='continue'||state.executionStopProofRequired;state.userPaused=state.pauseRequested;
 return {state,receipt:current,replayed:false};
}
module.exports={apply,receipt,fingerprint};
