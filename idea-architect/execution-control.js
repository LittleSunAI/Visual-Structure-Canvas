'use strict';
const {sha256}=require('./atomic-store'),{safeId}=require('./paths'),{invariant}=require('../multi-project/errors');
const hash=value=>'sha256:'+sha256(JSON.stringify(value));
function fingerprint(request){
 invariant(request&&Object.keys(request).length===6&&Object.keys(request).every(key=>['workspaceId','operationId','commandId','contextRevision','expectedRevision','action'].includes(key))&&Number.isSafeInteger(request.contextRevision)&&request.contextRevision>0&&/^sha256:[a-f0-9]{64}$/.test(request.expectedRevision)&&['continue','pause-boundary','interrupt'].includes(request.action),'INVALID_EXECUTION_CONTROL','Нужен точный адрес выполнения Проработки идей.');
 for(const key of ['workspaceId','operationId','commandId'])invariant(typeof request[key]==='string'&&safeId(request[key])===request[key],'INVALID_EXECUTION_CONTROL','Нужен точный native ID.');return hash(request);
}
function receipt(operation,request){const key=fingerprint(request),history=operation?.general_execution_receipts||[];invariant(Array.isArray(history)&&history.length<=64&&Buffer.byteLength(JSON.stringify(history))<=65536,'EXECUTION_CONTROL_UNAVAILABLE','Idea native control receipts exceed bounds.');const known=history.find(item=>item.commandId===request.commandId);invariant(!known||known.fingerprint===key,'EXECUTION_CONTROL_CONFLICT','Этот ID команды уже принят с другими параметрами.');return known;}
function apply(operation,request,{sourceQueueRevision=null,phaseCycle=false}={}){
 const known=receipt(operation,request);if(known)return{receipt:known,replayed:true,changes:{}};
 invariant(operation?.operation_id===request.operationId&&operation.idea_workspace_id===request.workspaceId&&(operation.operation_kind==='PLAN_CHAIN'||phaseCycle&&['TRANSITION_TECHNICAL','TECHNICAL_STARTUP','IDEA_READINESS','TECHNICAL_READINESS','IDEA_WORK','TECHNICAL_WORK','FOUNDATION_START'].includes(operation.operation_kind)&&operation.queue_invocation?.nativeStartAcknowledged===true&&!operation.phase_parent),'TARGET_MISMATCH','Native Idea owner changed.');
 invariant(hash(operation)===request.expectedRevision,'STALE_EXECUTION_REVISION','Выполнение уже изменилось.');
 invariant((['RUNNING','PAUSED','PREPARING'].includes(operation.status)||phaseCycle&&(operation.status==='COMMITTING'||operation.status==='COMMITTED'&&operation.operation_kind==='TRANSITION_TECHNICAL'))&&operation.control_intent!=='stop'&&!operation.queue_invocation?.cancelRequested,'EXECUTION_CONTROL_UNAVAILABLE','Выполнение завершено или остановка не подтверждена.');
 const revision=(operation.general_execution_control?.revision||0)+1;invariant(Number.isSafeInteger(revision)&&revision<Number.MAX_SAFE_INTEGER,'EXECUTION_CONTROL_UNAVAILABLE','Idea native control revision exhausted.');
 const accepted={commandId:request.commandId,fingerprint:fingerprint(request),action:request.action,revision,contextRevision:request.contextRevision,sourceQueueRevision},fence=operation.execution_stop_proof_required===true||request.action==='interrupt';
 return{receipt:accepted,replayed:false,changes:{general_execution_control:accepted,general_execution_receipts:require('../multi-project/bounded-control-receipts').retainNativeControlReceipts([...(operation.general_execution_receipts||[]),accepted]),execution_stop_proof_required:fence,control_intent:request.action==='continue'&&!fence?null:'pause',control_reason:'user'}};
}
module.exports={hash,fingerprint,receipt,apply};
