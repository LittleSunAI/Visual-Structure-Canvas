'use strict';

const {invariant}=require('../multi-project/errors');
const KINDS=new Set(['TRANSITION_TECHNICAL','IDEA_READINESS','TECHNICAL_READINESS','TECHNICAL_STARTUP','IDEA_WORK','TECHNICAL_WORK','FOUNDATION_START']);

function phaseThreadOwner(value={}){
  invariant([value.workspaceId,value.operationId].every(id=>typeof id==='string'&&id.length>0&&id.length<=200)&&KINDS.has(value.operationKind)&&value.stage===(['IDEA_READINESS','IDEA_WORK','FOUNDATION_START'].includes(value.operationKind)?'IDEA':'TECHNICAL')&&typeof value.conversation==='boolean'&&(!value.technicalWorkspaceId||typeof value.technicalWorkspaceId==='string'),'NATIVE_STOP_UNCONFIRMED','Exact native phase owner is required.');
  invariant(value.stage==='IDEA'?!value.technicalWorkspaceId:typeof value.technicalWorkspaceId==='string'&&value.technicalWorkspaceId.length>0,'NATIVE_STOP_UNCONFIRMED','Exact native technical branch is required.');
  return {kind:'idea-architect',ownerId:value.workspaceId,workspaceId:value.workspaceId,stage:value.stage,
    ...(value.technicalWorkspaceId?{technicalWorkspaceId:value.technicalWorkspaceId}:{}),
    ...(!value.conversation?{operationId:value.operationId,role:'phase-operation'}:{})};
}

// Captured by the native owner before waiting for connection/model dispatch.
// It validates this operation's ACK, not the last-visible execution pointer:
// another workspace may legitimately become the general controls' target.
function phaseTurnBinding({store,workspaceId,operation,conversation=false,projectPath=null}){
  const projectId=store.projectId,storeRoot=store.paths.root,projectStoreRoot=store.paths.projectStore,
    documentRoot=store.paths.workspace(workspaceId).root,technicalDocumentRoot=operation.technical_workspace_id?store.paths.technical(workspaceId,operation.technical_workspace_id).root:null,
    owner=Object.freeze({projectId,projectPath,workspaceId,operationId:operation.operation_id,operationKind:operation.operation_kind,stage:operation.stage,
      technicalWorkspaceId:operation.technical_workspace_id||null,conversation}),transactionId=operation.transaction_id;
  phaseThreadOwner(owner);
  invariant(transactionId,'NATIVE_STOP_UNCONFIRMED','Native phase transaction is required.');
  const assertScope=()=>invariant(store.projectId===projectId&&store.paths.root===storeRoot&&store.paths.projectStore===projectStoreRoot&&store.paths.workspace(workspaceId).root===documentRoot,'NATIVE_STOP_UNCONFIRMED','Captured phase storage scope changed.');
  const validate=async({threadId,turnId=null}={})=>{
    assertScope();invariant(threadId,'NATIVE_STOP_UNCONFIRMED','Native phase thread is required.');
    const read=()=>store.readOperationReadonly(workspaceId,owner.operationId,{maxBytes:4*1024*1024}),current=await read(),workspace=await store.readWorkspaceMetadataReadonly(workspaceId,{maxBytes:256*1024});
    invariant(current?.project_id===projectId&&current.idea_workspace_id===workspaceId&&current.operation_id===owner.operationId&&current.operation_kind===owner.operationKind&&current.stage===owner.stage&&(current.technical_workspace_id||null)===owner.technicalWorkspaceId&&current.transaction_id===transactionId&&current.thread_id===threadId&&['RUNNING','PAUSED','COMMITTING','COMMITTED'].includes(current.status)&&workspace?.documentRoot===documentRoot,'NATIVE_STOP_UNCONFIRMED','Native phase operation or document binding changed.');
    if(technicalDocumentRoot){const technical=await store.readTechnicalMetadataReadonly(workspaceId,owner.technicalWorkspaceId);invariant(technical?.documentRoot===technicalDocumentRoot,'NATIVE_STOP_UNCONFIRMED','Native phase technical document binding changed.');}
    if(turnId){
      const saved=current.native_execution_checkpoint,ref=saved?.reference;
      invariant(saved?.storeRoot===storeRoot&&saved.projectStoreRoot===projectStoreRoot&&saved.documentRoot===documentRoot&&ref?.workspaceId===workspaceId&&ref.operationId===owner.operationId&&ref.operationKind===owner.operationKind&&ref.transactionId===transactionId&&ref.planId===null&&ref.threadId===threadId&&ref.turnId===turnId&&Number.isSafeInteger(ref.checkpointRevision)&&ref.checkpointRevision>0,'NATIVE_STOP_UNCONFIRMED','Exact native phase turn ACK is unavailable.');
      if(ref.queueRef){const queued=await store.readPhaseQueueRootReadonly(workspaceId,owner.operationId);invariant(JSON.stringify(queued.operation)===JSON.stringify(current),'NATIVE_STOP_UNCONFIRMED','Native phase queue ACK changed during process proof.');}
      invariant(!technicalDocumentRoot||saved.technicalDocumentRoot===technicalDocumentRoot,'NATIVE_STOP_UNCONFIRMED','Native phase ACK does not confirm its technical document root.');
    }
    invariant(JSON.stringify(current)===JSON.stringify(await read())&&JSON.stringify(workspace)===JSON.stringify(await store.readWorkspaceMetadataReadonly(workspaceId,{maxBytes:256*1024})),'NATIVE_STOP_UNCONFIRMED','Native phase changed during process verification.');
    if(technicalDocumentRoot)invariant((await store.readTechnicalMetadataReadonly(workspaceId,owner.technicalWorkspaceId))?.documentRoot===technicalDocumentRoot,'NATIVE_STOP_UNCONFIRMED','Native phase technical mapping changed during process verification.');
    assertScope();return current;
  };
  const previous=operation.native_execution_checkpoint?.reference;
  return {nativePhaseOwner:owner,validateNativePhaseBinding:validate,previousPhaseCheckpoint:previous?Object.freeze({threadId:previous.threadId,turnId:previous.turnId}):null};
}

module.exports={phaseThreadOwner,phaseTurnBinding};
