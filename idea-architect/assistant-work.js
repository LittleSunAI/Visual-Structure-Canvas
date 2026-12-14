'use strict';

const {sha256,withLock}=require('./atomic-store');
const {safeId}=require('./paths');
const {invariant}=require('../multi-project/errors');
const {isDeepStrictEqual:same}=require('node:util');
const path=require('node:path');
const {physicalPath}=require('../multi-project/model-source-permissions');
const hash=value=>sha256(JSON.stringify(value));

// Read existing stage records only. The launch adapter never turns FOUNDATION
// into IDEA or substitutes a different subject to make a request dispatchable.
async function snapshot(service,store,workspaceId,selectedProfile,entry='discussion',ownReadinessId=null){
 invariant(['discussion','readiness'].includes(entry),'ADVISOR_IDEA_SETTINGS_INVALID','Неизвестное действие проработки.');
 safeId(workspaceId);
 const owner=await store.readWorkspaceMetadataReadonly(workspaceId,{maxBytes:256*1024});
 invariant(owner&&owner.metadata.project_id===store.projectId,'TARGET_MISMATCH','Native idea workspace is not bound to this project.');
 const m=owner.metadata,stage=m.current_stage;
 const instructionSet=require('./stage-instruction-parts').selection(m);
 invariant(m.status==='ACTIVE'&&['FOUNDATION','IDEA','TECHNICAL'].includes(stage),'ADVISOR_IDEA_STAGE_UNAVAILABLE','Native стадия проработки недоступна.');
 const foundation=await store.readFoundationReadonly(workspaceId);
 if(stage==='FOUNDATION'){
  invariant(entry==='discussion','ADVISOR_IDEA_STAGE_UNAVAILABLE','Сначала завершите основание; готовность проверяется у IDEA/TECHNICAL.');
  invariant(foundation?.status==='EDITABLE'&&Number(m.idea_revision)===0,'ADVISOR_IDEA_STAGE_UNAVAILABLE','Основание уже запущено или его состояние изменилось.');
  const autonomyMode=m.autonomy_mode,accessMode=m.access_mode||'partial';
  invariant(['USER_LEADS','COLLABORATIVE','AI_LEADS','AUTONOMOUS'].includes(autonomyMode)&&['partial','fullAccess'].includes(accessMode)&&typeof selectedProfile?.modelId==='string'&&typeof selectedProfile?.reasoningEffort==='string','ADVISOR_IDEA_SETTINGS_INVALID','Native Foundation settings/model are unavailable.');
  const result={workspaceId,stage,technicalWorkspaceId:null,sourceRevision:foundation.revision,documentRoot:owner.documentRoot,autonomyMode,accessMode,threadId:null,lastTurnId:null,selectedProfile:structuredClone(selectedProfile),foundationHash:hash(foundation),promptHash:hash(await service.promptLibrary.foundationStart({autonomyMode,context:'',instructionSet}))};
  invariant(same(foundation,await store.readFoundationReadonly(workspaceId))&&same(owner,await store.readWorkspaceMetadataReadonly(workspaceId,{maxBytes:256*1024})),'CENTER_READ_CHANGED','Foundation changed during settings capture.');
  return result;
 }
 invariant(!foundation||foundation.status==='COMPLETED','ADVISOR_IDEA_STAGE_UNAVAILABLE','Основание идеи ещё не завершено.');
 const technicalWorkspaceId=stage==='TECHNICAL'?m.active_technical_workspace_id:null;
 const technical=technicalWorkspaceId?await store.readTechnicalMetadataReadonly(workspaceId,technicalWorkspaceId):null;
 invariant(stage!=='TECHNICAL'||technical&&!technical.metadata.stale&&technical.metadata.status!=='INITIALIZING'&&technical.metadata.readiness!=='STALE','ADVISOR_IDEA_STAGE_UNAVAILABLE','Техническая ветка недоступна или устарела.');
 const sessions=await store.readStageSessionsReadonly(workspaceId),session=sessions?.stages?.[stage+':'+(technicalWorkspaceId||'idea')]||{};
 if(session.readiness_operation_id&&session.readiness_operation_id!==ownReadinessId){
  const check=await store.readOperationReadonly(workspaceId,session.readiness_operation_id);
  invariant(check&&['COMMITTED','CANCELLED','FAILED','STALE'].includes(check.status),'ADVISOR_IDEA_STAGE_BUSY','У стадии есть незавершённая проверка; продолжайте её штатную операцию.');
 }
 const autonomyMode=technical?.metadata.autonomy_mode||m.autonomy_mode,accessMode=m.access_mode||'partial';
 const result={workspaceId,stage,technicalWorkspaceId,sourceRevision:Number(technical?.metadata.workspace_revision??m.idea_revision),documentRoot:owner.documentRoot,autonomyMode,accessMode,threadId:session.thread_id||null,lastTurnId:session.last_turn_id||null,selectedProfile:structuredClone(selectedProfile),promptHash:sha256(await service.promptLibrary.staticInstructions({stage,autonomyMode,instructionSet})),...(entry==='readiness'?{entry,readinessPromptHash:sha256(await service.promptLibrary.turnContext({readiness:true,event:stage+'_READINESS',context:'',instructionSet}))}:{})};
 invariant(Number.isSafeInteger(result.sourceRevision)&&result.sourceRevision>0&&['USER_LEADS','COLLABORATIVE','AI_LEADS','AUTONOMOUS'].includes(autonomyMode)&&['partial','fullAccess'].includes(accessMode)&&typeof selectedProfile?.modelId==='string'&&typeof selectedProfile?.reasoningEffort==='string','ADVISOR_IDEA_SETTINGS_INVALID','Native stage settings/model are unavailable.');
 invariant(same(owner,await store.readWorkspaceMetadataReadonly(workspaceId,{maxBytes:256*1024}))&&same(sessions,await store.readStageSessionsReadonly(workspaceId)),'CENTER_READ_CHANGED','Idea stage changed during settings capture.');
 return result;
}

function assertPrepared(operation,{transactionId,creation,settings,text}){
 if(settings.stage==='FOUNDATION')return require('./foundation-queued-work').assertPrepared(operation,{transactionId,creation,settings,text});
 const request={text,stage:settings.stage,autonomyMode:settings.autonomyMode,accessMode:settings.accessMode,selectedProfile:settings.selectedProfile,promptHash:settings.promptHash,...(settings.entry==='readiness'?{readinessPromptHash:settings.readinessPromptHash}:{})};
 invariant(operation.operation_kind===settings.stage+'_'+(settings.entry==='readiness'?'READINESS':'WORK')&&operation.stage===settings.stage&&(operation.technical_workspace_id||null)===settings.technicalWorkspaceId&&same(operation.assistant_creation,creation)&&same(operation.assistant_request,request)&&operation.assistant_request_hash===hash(request)&&operation.transaction_id===transactionId&&operation.source_revision===settings.sourceRevision,'ADVISOR_IDEA_ACCEPTANCE_CONFLICT','Native idea operation differs from the prepared request.');
 return request;
}

async function prepare(service,{store,operationId,transactionId,creation,settings,text,assertCurrent}){
 if(settings.stage==='FOUNDATION')return withLock(path.join(store.paths.workspace(settings.workspaceId).root,'assistant-work-admission'),()=>require('./foundation-queued-work').prepare(service,{store,operationId,transactionId,creation,settings,text,assertCurrent}));
 const workspaceId=settings.workspaceId;
 return withLock(path.join(store.paths.workspace(workspaceId).root,'assistant-work-admission'),async()=>{
  assertCurrent();let operation=await store.readOperationReadonly(workspaceId,operationId);
  const request={text,stage:settings.stage,autonomyMode:settings.autonomyMode,accessMode:settings.accessMode,selectedProfile:settings.selectedProfile,promptHash:settings.promptHash,...(settings.entry==='readiness'?{readinessPromptHash:settings.readinessPromptHash}:{})};
  if(operation){
   assertPrepared(operation,{transactionId,creation,settings,text});
   if(settings.entry==='readiness'){
    invariant(same(settings,await snapshot(service,store,workspaceId,settings.selectedProfile,settings.entry,operationId)),'STALE_REVISION','Стадия изменилась до приёма сохранённой проверки.');
    await bindReadiness(store,{workspaceId,operationId,settings,assertCurrent});
   }
   return operation;
  }
  invariant(same(settings,await snapshot(service,store,workspaceId,settings.selectedProfile,settings.entry)),'STALE_REVISION','Idea stage changed before native preparation.');
  const kind=settings.entry==='readiness'?'READINESS':'WORK';
  const transaction=await store.prepareTransaction(workspaceId,settings.stage,{technicalWorkspaceId:settings.technicalWorkspaceId,expectedRevision:settings.sourceRevision,kind,transactionId,assertCurrent});
  assertCurrent();
  invariant(same(settings,await snapshot(service,store,workspaceId,settings.selectedProfile,settings.entry)),'STALE_REVISION','Idea stage changed while preparing its transaction.');
  operation=await store.recordOperation(workspaceId,{operation_id:operationId,operation_kind:settings.stage+'_'+kind,stage:settings.stage,technical_workspace_id:settings.technicalWorkspaceId,source_revision:transaction.base_revision,transaction_id:transaction.transaction_id,thread_id:settings.threadId,status:'PREPARING',native_dispatch_prepared:false,current_step:kind,assistant_creation:creation,assistant_request:request,assistant_request_hash:hash(request)},null,{assertCurrent});
  if(kind==='READINESS')await bindReadiness(store,{workspaceId,operationId,settings,assertCurrent});
  return operation;
 });
}

async function bindReadiness(store,{workspaceId,operationId,settings,assertCurrent}){
 const key=settings.stage+':'+(settings.technicalWorkspaceId||'idea'),sessions=await store.readStageSessionsReadonly(workspaceId);
 if(sessions?.stages?.[key]?.readiness_operation_id===operationId){assertCurrent();return;}
 const beforeCommit=async current=>{assertCurrent();const pointer=current.stages?.[key]?.readiness_operation_id;if(pointer&&pointer!==operationId){const prior=await store.readOperationReadonly(workspaceId,pointer);invariant(prior&&['COMMITTED','CANCELLED','FAILED','STALE'].includes(prior.status),'ADVISOR_IDEA_STAGE_BUSY','У стадии уже есть незавершённая проверка.');}assertCurrent();};
 await store.updateStageSession(workspaceId,key,{readiness_operation_id:operationId},{assertCurrent,beforeCommit});
}

function withPreparation(resources,generation){
 return async(context,draft,operation,assertCurrent)=>{
  const ownerId='assistant-prepare:'+draft.id,claims=[
   {resourceRoot:physicalPath(context.canvasStoreRoot),namespace:'idea-architect-documents',domain:'documents',mode:'write',confidence:'exact'},
   ...(draft.settingsSnapshot.workspaceId?[{resourceRoot:physicalPath(draft.settingsSnapshot.documentRoot),namespace:'idea-architect-documents',domain:draft.settingsSnapshot.workspaceId,mode:'write',confidence:'exact'}]:[])
  ];
  assertCurrent();const grant=await resources.acquire({projectId:context.projectId,ownerType:'idea-architect',ownerId,claims,generation:Number(generation())});
  if(!grant.granted)throw Object.assign(Error('Документы проработки заняты; обсуждение ещё не принято.'),{code:'ADVISOR_IDEA_RESOURCE_BUSY',nativeDispatchNotStarted:true});
  const guard=()=>{assertCurrent();resources.validateDelegation({leaseId:grant.lease.leaseId,generation:grant.lease.generation,projectId:context.projectId,parentOwnerType:'idea-architect',parentOwnerId:ownerId,claims});};
  try{guard();return await operation(guard);}finally{await resources.release(grant.lease.leaseId,grant.lease.generation);}
 };
}

module.exports={snapshot,prepare,hash,withPreparation,assertPrepared};
