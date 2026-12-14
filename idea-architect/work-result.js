'use strict';

const {invariant}=require('../multi-project/errors');
const {phaseTurnBinding}=require('./phase-turn-proof');
const KINDS=new Set(['IDEA_WORK','TECHNICAL_WORK','FOUNDATION_START','TECHNICAL_STARTUP']);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const MAX_BYTES=256*1024;

async function proofFor({store,workspaceId,operation,projectPath,chatService},expectedStatus){
 const ref=operation.native_execution_checkpoint?.reference;
 invariant(KINDS.has(operation.operation_kind)&&ref,'NATIVE_STOP_UNCONFIRMED','Work result needs its exact native turn ACK.');
 const binding=phaseTurnBinding({store,workspaceId,operation,projectPath,conversation:true});
 const proof=await chatService.confirmIdeaArchitectPhaseStopped({projectRoot:projectPath,nativePhaseOwner:binding.nativePhaseOwner,checkpoint:{threadId:ref.threadId,turnId:ref.turnId},validateReceipt:binding.validateNativePhaseBinding,stop:false,...(expectedStatus?{expectedStatus}:{})});
 invariant(proof?.effectStopped===true&&proof.effectActive===false&&proof.unknown===false,'NATIVE_STOP_UNCONFIRMED','Work turn is not confirmed stopped.');
 return proof;
}

async function assertWorkRetrySafe(request){
 const {operation}=request;if(!operation.native_execution_checkpoint||operation.work_result)return;
 const proof=await proofFor(request);
 if(proof.nativeStatus==='completed')throw Object.assign(Error('Завершённый ответ проработки не сохранён владельцем. Повторная отправка заблокирована.'),{code:'NATIVE_RESULT_NOT_RETAINED',nativeEffectUnknown:true});
 invariant(['interrupted','failed'].includes(proof.nativeStatus),'NATIVE_STOP_UNCONFIRMED','Work retry requires its exact interrupted/failed turn.');
}

// A bounded outcome of this operation, not a second conversation history.
async function saveWorkResult({store,workspaceId,operation,turn}){
 const ref=operation.native_execution_checkpoint?.reference;
 invariant(KINDS.has(operation.operation_kind)&&ref&&turn?.threadId===ref.threadId&&turn.turnId===ref.turnId&&typeof turn.response==='string','NATIVE_STOP_UNCONFIRMED','Work result differs from its native ACK.');
 const saved={schemaVersion:1,transactionId:operation.transaction_id,sourceRevision:operation.source_revision,checkpointRevision:ref.checkpointRevision,threadId:ref.threadId,turnId:ref.turnId,response:turn.response,modelId:turn.modelId||null,reasoningEffort:turn.reasoningEffort||null,usage:turn.usage||null,contextCompacted:turn.contextCompacted===true};
 invariant(Buffer.byteLength(JSON.stringify(saved))<=MAX_BYTES,'CENTER_READ_LIMIT','Work result exceeds its bounded native checkpoint.');
 return store.recordOperation(workspaceId,{operation_id:operation.operation_id},current=>{
  invariant(current.transaction_id===operation.transaction_id&&same(current.native_execution_checkpoint,operation.native_execution_checkpoint),'NATIVE_STOP_UNCONFIRMED','Work ACK changed before result publication.');
  return {work_result:saved,current_step:'PUBLISH'};
 });
}

async function readCompletedWorkResult(request){
 const {store,workspaceId,operation}=request,saved=operation.work_result;if(!saved)return null;
 const ref=operation.native_execution_checkpoint?.reference;
 invariant(saved.schemaVersion===1&&Buffer.byteLength(JSON.stringify(saved))<=MAX_BYTES&&typeof saved.response==='string'&&ref&&saved.transactionId===operation.transaction_id&&saved.sourceRevision===operation.source_revision&&saved.checkpointRevision===ref.checkpointRevision&&saved.threadId===ref.threadId&&saved.turnId===ref.turnId,'NATIVE_STOP_UNCONFIRMED','Saved work result has a different native subject.');
 const proof=await proofFor(request,'completed');invariant(proof.nativeStatus==='completed','NATIVE_STOP_UNCONFIRMED','Saved work turn is not completed.');
 invariant(same(operation,await store.readOperationReadonly(workspaceId,operation.operation_id)),'NATIVE_STOP_UNCONFIRMED','Work result changed during native proof.');
 return {phase:'ready',ideaArchitectTurn:{threadId:saved.threadId,turnId:saved.turnId,response:saved.response,modelId:saved.modelId,reasoningEffort:saved.reasoningEffort,usage:saved.usage,contextCompacted:saved.contextCompacted}};
}

// Saved native receipt only; a Center read does not poll a provider or resume work.
async function readSavedWorkResultReadonly({store,workspaceId,operation}){
 if(!operation||!KINDS.has(operation.operation_kind)||!operation.work_result)return null;
 const saved=operation.work_result,checkpoint=operation.native_execution_checkpoint,ref=checkpoint?.reference;
 invariant(saved.schemaVersion===1&&Buffer.byteLength(JSON.stringify(saved))<=MAX_BYTES&&typeof saved.response==='string'&&ref&&saved.transactionId===operation.transaction_id&&saved.sourceRevision===operation.source_revision&&saved.checkpointRevision===ref.checkpointRevision&&saved.threadId===operation.thread_id&&saved.threadId===ref.threadId&&saved.turnId===ref.turnId,'NATIVE_STOP_UNCONFIRMED','Saved work result has a different native subject.');
 const owner=await store.readWorkspaceMetadataReadonly(workspaceId),technical=operation.technical_workspace_id?await store.readTechnicalMetadataReadonly(workspaceId,operation.technical_workspace_id):null;
 invariant(operation.project_id===store.projectId&&operation.idea_workspace_id===workspaceId&&owner&&checkpoint.storeRoot===store.paths.root&&checkpoint.projectStoreRoot===store.paths.projectStore&&checkpoint.documentRoot===owner.documentRoot&&ref.workspaceId===workspaceId&&ref.operationId===operation.operation_id&&ref.operationKind===operation.operation_kind&&ref.transactionId===operation.transaction_id&&ref.planId===null&&Number.isSafeInteger(ref.checkpointRevision)&&ref.checkpointRevision>0&&(!operation.technical_workspace_id||technical&&checkpoint.technicalDocumentRoot===technical.documentRoot),'NATIVE_STOP_UNCONFIRMED','Saved work result has another native storage or execution binding.');
 if(ref.queueRef){const queued=await store.readPhaseQueueRootReadonly(workspaceId,operation.operation_id);invariant(same(queued.operation,operation),'NATIVE_STOP_UNCONFIRMED','Saved queue receipt differs from this work result.');}
 invariant(same(operation,await store.readOperationReadonly(workspaceId,operation.operation_id))&&same(owner,await store.readWorkspaceMetadataReadonly(workspaceId))&&(!technical||same(technical,await store.readTechnicalMetadataReadonly(workspaceId,operation.technical_workspace_id))),'CENTER_READ_CHANGED','Work result changed during observation.');
 return {source:'native-work-result',operationId:operation.operation_id,stage:operation.stage,technicalWorkspaceId:operation.technical_workspace_id||null,sourceRevision:saved.sourceRevision,committedRevision:operation.committed_revision??null,published:operation.status==='COMMITTED',response:saved.response,threadId:saved.threadId,turnId:saved.turnId,modelId:saved.modelId,reasoningEffort:saved.reasoningEffort,providerStatusConfirmed:false};
}

module.exports={saveWorkResult,readCompletedWorkResult,readSavedWorkResultReadonly,assertWorkRetrySafe};
