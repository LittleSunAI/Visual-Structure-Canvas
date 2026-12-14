'use strict';

const {invariant}=require('../multi-project/errors');
const {phaseTurnBinding}=require('./phase-turn-proof');
const KINDS=new Set(['IDEA_READINESS','TECHNICAL_READINESS']);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

async function assertReadinessRetrySafe({store,workspaceId,operation,projectPath,chatService}){
 const ref=operation.native_execution_checkpoint?.reference;if(!ref||operation.readiness_result)return;
 const binding=phaseTurnBinding({store,workspaceId,operation,projectPath,conversation:true});
 const proof=await chatService.confirmIdeaArchitectPhaseStopped({projectRoot:projectPath,nativePhaseOwner:binding.nativePhaseOwner,checkpoint:{threadId:ref.threadId,turnId:ref.turnId},validateReceipt:binding.validateNativePhaseBinding,stop:false});
 // Losing the small result must not turn a completed native turn into a retry.
 // Retain the native hold until that exact result can be recovered explicitly.
 if(proof.nativeStatus==='completed')throw Object.assign(Error('Завершённый ответ проверки ещё не сохранён владельцем. Повторная отправка заблокирована.'),{code:'NATIVE_RESULT_NOT_RETAINED',nativeEffectUnknown:true,nativeThreadId:ref.threadId,nativeTurnId:ref.turnId});
 invariant(proof.effectStopped===true&&proof.effectActive===false&&proof.unknown===false&&['interrupted','failed'].includes(proof.nativeStatus),'NATIVE_STOP_UNCONFIRMED','Readiness retry requires its exact interrupted/failed native turn.');
}

// Only the small structured result is checkpointed, never a chat/history copy.
// The owner ACK and physical completed-turn proof remain the authority.
async function saveReadinessResult({store,workspaceId,operation,state,result}){
 if(!KINDS.has(operation.operation_kind))return operation;
 const ref=operation.native_execution_checkpoint?.reference,turn=state?.ideaArchitectTurn;
 invariant(ref&&turn?.threadId===ref.threadId&&turn.turnId===ref.turnId,'NATIVE_STOP_UNCONFIRMED','Readiness result needs its exact native turn ACK.');
 const saved={schemaVersion:1,transactionId:operation.transaction_id,sourceRevision:operation.source_revision,checkpointRevision:ref.checkpointRevision,threadId:ref.threadId,turnId:ref.turnId,result:{outcome:result.outcome,message:result.message},modelId:turn.modelId||null,reasoningEffort:turn.reasoningEffort||null,usage:turn.usage||null,contextCompacted:turn.contextCompacted===true};
 invariant(Buffer.byteLength(JSON.stringify(saved),'utf8')<=64*1024,'CENTER_READ_LIMIT','Readiness result exceeds its native checkpoint bound.');
 return store.recordOperation(workspaceId,{operation_id:operation.operation_id},current=>{
  invariant(current.transaction_id===operation.transaction_id&&same(current.native_execution_checkpoint,operation.native_execution_checkpoint),'NATIVE_STOP_UNCONFIRMED','Readiness ACK changed before saving its result.');
  return{readiness_result:saved,current_step:'PUBLISH'};
 });
}

async function readCompletedReadinessResult({store,workspaceId,operation,projectPath,chatService,parseResult}){
 const saved=operation.readiness_result;if(!saved)return null;
 const ref=operation.native_execution_checkpoint?.reference;
 invariant(KINDS.has(operation.operation_kind)&&saved.schemaVersion===1&&Buffer.byteLength(JSON.stringify(saved),'utf8')<=64*1024&&ref&&saved.transactionId===operation.transaction_id&&saved.sourceRevision===operation.source_revision&&saved.checkpointRevision===ref.checkpointRevision&&saved.threadId===ref.threadId&&saved.turnId===ref.turnId&&parseResult(JSON.stringify(saved.result)),'NATIVE_STOP_UNCONFIRMED','Saved readiness result has a different native subject.');
 const binding=phaseTurnBinding({store,workspaceId,operation,projectPath,conversation:true});
 let proof;
 try{proof=await chatService.confirmIdeaArchitectPhaseStopped({projectRoot:projectPath,nativePhaseOwner:binding.nativePhaseOwner,checkpoint:{threadId:ref.threadId,turnId:ref.turnId},validateReceipt:binding.validateNativePhaseBinding,expectedStatus:'completed'});}catch(error){throw Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:ref.threadId,nativeTurnId:ref.turnId});}
 invariant(proof?.effectStopped===true&&proof.effectActive===false&&proof.unknown===false&&proof.nativeStatus==='completed','NATIVE_STOP_UNCONFIRMED','Saved readiness turn is not confirmed completed.');
 invariant(same(operation,await store.readOperationReadonly(workspaceId,operation.operation_id,{maxBytes:4*1024*1024})),'NATIVE_STOP_UNCONFIRMED','Readiness result changed during native proof.');
 return{phase:'ready',ideaArchitectTurn:{threadId:saved.threadId,turnId:saved.turnId,response:JSON.stringify(saved.result),modelId:saved.modelId,reasoningEffort:saved.reasoningEffort,usage:saved.usage,contextCompacted:saved.contextCompacted}};
}

module.exports={saveReadinessResult,readCompletedReadinessResult,assertReadinessRetrySafe};
