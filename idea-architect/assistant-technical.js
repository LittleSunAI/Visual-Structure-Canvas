'use strict';
// Thin admission of the existing IDEA -> TECHNICAL native transition.
const {isDeepStrictEqual:same}=require('node:util');
const {sha256}=require('./atomic-store');
const {hash}=require('./assistant-work');
const {identity}=require('./workspace-creation');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {invariant}=require('../multi-project/errors');
const stopped=new Set(['COMMITTED','CANCELLED','FAILED','STALE']);

async function basis(adapter,projectId,workspaceId){
 const context=await adapter.resolveProject(projectId),store=adapter.service.store(context.sourceRoot),owner=await store.readWorkspaceMetadataReadonly(workspaceId);
 invariant(owner&&owner.metadata.project_id===projectId&&owner.metadata.status==='ACTIVE'&&owner.metadata.current_stage==='IDEA','ADVISOR_IDEA_STAGE_UNAVAILABLE','Нужна текущая проверенная IDEA этого проекта.');
 const metadata=owner.metadata,sessions=await store.readStageSessionsReadonly(workspaceId),session=sessions?.stages?.['IDEA:idea'],result=metadata.latest_successful_idea_result;
 invariant(metadata.idea_readiness==='IDEA_READY'&&result&&Number(result.idea_revision)===Number(metadata.idea_revision)&&session?.last_outcome==='READY_TO_TRANSITION'&&Number(session.last_revision)===Number(metadata.idea_revision),'ADVISOR_IDEA_NOT_READY','Сначала нужна успешная проверка текущей версии идеи.');
 const document=await store.readWorkspaceDocumentReadonly(workspaceId,'idea/IDEA.md');invariant(document.sha256===result.artifact_hash,'STALE_REVISION','Проверенная IDEA.md изменилась.');
 let cursor=null;do{
  const page=await store.listOperationsReadonly(workspaceId,{afterId:cursor,limit:100});invariant(page.coverage.complete,'ADVISOR_IDEA_HISTORY_UNAVAILABLE','Не удалось полностью сверить операции проработки.');
  invariant(page.records.every(row=>stopped.has(row.status)),'ADVISOR_IDEA_STAGE_BUSY','У этой проработки есть незавершённая операция; продолжите её существующее выполнение.');cursor=page.nextCursor;
 }while(cursor);
 const queue=adapter.service.transitionService.queueAdapter?.queue.snapshot();invariant(queue,'ADVISOR_IDEA_UNAVAILABLE','Очередь проработки недоступна.');
 invariant(!queue.jobs.some(job=>job.projectId===projectId&&job.ownerType==='idea-architect'&&job.nativeRef?.workspaceId===workspaceId&&!['completed','cancelled'].includes(job.state)),'ADVISOR_IDEA_STAGE_BUSY','Предыдущий native цикл этой проработки ещё не освобождён.');
 const instructionSet=require('./stage-instruction-parts').selection(metadata);
 const selectedProfile=adapter.profile(),transitionPrompt=await adapter.service.promptLibrary.transition('IDEA_TO_TECHNICAL',instructionSet),auditPrompt=await adapter.service.promptLibrary.transitionAudit(instructionSet);
 const settings={entry:'technical',workspaceId,documentRoot:owner.documentRoot,sourceRevision:metadata.idea_revision,sourceHash:document.sha256,sourceCheckId:result.check_id,readinessHash:hash(result),autonomyMode:metadata.autonomy_mode,accessMode:metadata.access_mode||'partial',selectedProfile,transitionPromptHash:'sha256:'+sha256(transitionPrompt),auditPromptHash:'sha256:'+sha256(auditPrompt)};
 invariant(['USER_LEADS','COLLABORATIVE','AI_LEADS','AUTONOMOUS'].includes(settings.autonomyMode)&&['partial','fullAccess'].includes(settings.accessMode),'ADVISOR_IDEA_SETTINGS_INVALID','Настройки native IDEA недоступны.');
 invariant(same(owner,await store.readWorkspaceMetadataReadonly(workspaceId))&&same(sessions,await store.readStageSessionsReadonly(workspaceId))&&same(document,await store.readWorkspaceDocumentReadonly(workspaceId,'idea/IDEA.md')),'CENTER_READ_CHANGED','Проверенная идея изменилась во время подготовки.');
 return settings;
}
async function prepare(adapter,{projectId,settingsOverride}){
 invariant(Object.keys(settingsOverride).every(key=>['action','workspaceId'].includes(key)),'ADVISOR_IDEA_SETTINGS_INVALID','Техническая ветка берётся из всей проверенной идеи, без подмены моделей, доступа или отдельных полей ТЗ.');
 if(!settingsOverride.workspaceId)return {state:'needs-input',missing:['workspaceId']};
 return {settingsSnapshot:await basis(adapter,projectId,settingsOverride.workspaceId)};
}
function validate(adapter,draft,operation,technicalId){
 const ids=adapter.identity(draft),s=draft.settingsSnapshot;
 invariant(operation.operation_kind==='TRANSITION_TECHNICAL'&&operation.stage==='TECHNICAL'&&operation.technical_workspace_id===technicalId&&operation.transaction_id===ids.transactionId&&operation.source_revision===s.sourceRevision&&same(operation.assistant_creation,adapter.creation(draft))&&same(operation.assistant_settings,s)&&same(operation.model_profile,s.selectedProfile),'ADVISOR_IDEA_ACCEPTANCE_CONFLICT','Технический переход не совпадает с принятым поручением.');
}
async function reconcile(adapter,draft,{assertCurrent,create=false}){
 const context=await adapter.resolveProject(draft.projectId),store=adapter.service.store(context.sourceRoot),boundary=adapter.service.transitionService.queueAdapter,settings=draft.settingsSnapshot,ids=adapter.identity(draft),workspaceId=settings.workspaceId,technicalId=identity(draft.projectId,draft.id,{kind:'technical',parentId:workspaceId});
 invariant(store.projectId===draft.projectId&&boundary?.accept,'ADVISOR_IDEA_UNAVAILABLE','Native технический переход недоступен.');
 assertCurrent();let operation=await store.readOperationReadonly(workspaceId,ids.operationId),job=boundary.queue.snapshot().jobs.find(j=>j.projectId===draft.projectId&&j.ownerType==='idea-architect'&&j.nativeRef?.workspaceId===workspaceId&&j.nativeRef?.operationId===ids.operationId);
 if(operation)validate(adapter,draft,operation,technicalId);
 else{
  invariant(!job,'ADVISOR_IDEA_ACCEPTANCE_UNCONFIRMED','Техническая операция потеряна при сохранённой очереди; повтор запрещён.');
  if(!create)return {notAccepted:true,effectAbsent:true};
  operation=await adapter.withPreparation(context,draft,guard=>adapter.runInProject(context,async()=>{
   guard();invariant(same(settings,await basis(adapter,draft.projectId,workspaceId)),'STALE_REVISION','Проверенная идея или настройки изменились до передачи.');
   const technical=await store.createTechnicalWorkspace(workspaceId,{expectedIdeaRevision:settings.sourceRevision,activate:false},{creation:adapter.creation(draft),assertCurrent:guard});
   invariant(technical.technical_workspace_id===technicalId,'TARGET_MISMATCH','Создана другая техническая ветка.');guard();
   return adapter.service.operationRunner.prepare({store,workspaceId,stage:'TECHNICAL',technicalWorkspaceId:technicalId,kind:'TRANSITION_TECHNICAL',promptKind:'transition',promptName:'IDEA_TO_TECHNICAL',expectedRevision:technical.workspace_revision,label:'Подготовка технической основы',operationId:ids.operationId,transactionId:ids.transactionId,assertCurrent:guard,assistantCreation:adapter.creation(draft),assistantSettings:settings});
  }),assertCurrent);
  validate(adapter,draft,operation,technicalId);
 }
 assertCurrent();
 if(!job){
  invariant(!operation.queue_invocation?.nativeStartAcknowledged&&!operation.native_execution_checkpoint&&operation.status==='PREPARING'&&!operation.control_intent&&!operation.general_execution_control,'ADVISOR_IDEA_ACCEPTANCE_UNCONFIRMED','Технический переход уже менялся; новый цикл не создан.');
  job=await adapter.runInProject(context,()=>boundary.accept(adapter.service,{store,projectPath:context.sourceRoot,workspaceId,operationId:ids.operationId},{assertCurrent,commandId:ids.commandId}));
 }
 const current=await store.readOperationReadonly(workspaceId,ids.operationId);validate(adapter,draft,current,technicalId);assertCurrent();
 invariant(job.commandId===ids.commandId&&current.queue_invocation?.commandId===ids.commandId&&current.queue_invocation.projectId===draft.projectId&&current.queue_invocation.sourceRoot===physicalPath(context.sourceRoot)&&current.queue_invocation.documentRoot===physicalPath(settings.documentRoot),'ADVISOR_IDEA_ACCEPTANCE_CONFLICT','Очередь не подтверждает точный технический переход.');
 return {accepted:true,toolId:'idea-architect',projectId:draft.projectId,ownerType:'idea-architect',nativeKind:'idea-operation',ownerId:ids.operationId,workspaceId,operationId:ids.operationId,queueJobId:job.jobId,queueState:job.state,executionState:'read-native-status'};
}
module.exports={basis,prepare,reconcile,validate};
