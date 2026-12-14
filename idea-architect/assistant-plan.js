'use strict';
// Admission only: PlanService and PlanQueueBoundary retain the native lifecycle.
const {isDeepStrictEqual:same}=require('node:util');
const {hash}=require('./assistant-work');
const owned=require('./workspace-creation');
const {PlanChainJob}=require('./plan-chain-job');
const {readDeliveryDocuments,assertReviewedDocuments}=require('./technical-delivery-policy');
const {invariant}=require('../multi-project/errors');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {resolve:resolveInstructions}=require('./plan-instruction-parts');

async function basis(adapter,projectId,workspaceId,profile,instructionSet=undefined){
 const context=await adapter.resolveProject(projectId),store=adapter.service.store(context.sourceRoot),owner=await store.readWorkspaceMetadataReadonly(workspaceId);
 invariant(owner?.metadata.project_id===projectId&&owner.metadata.status==='ACTIVE'&&owner.metadata.current_stage==='TECHNICAL','ADVISOR_IDEA_STAGE_UNAVAILABLE','План создаётся из текущей технической ветки этого проекта.');
 const technicalWorkspaceId=owner.metadata.active_technical_workspace_id,technical=await store.readTechnicalMetadataReadonly(workspaceId,technicalWorkspaceId),m=technical?.metadata,result=m?.latest_successful_technical_result,sessions=await store.readStageSessionsReadonly(workspaceId),session=sessions?.stages?.['TECHNICAL:'+technicalWorkspaceId];
 invariant(m&&!m.stale&&m.status!=='INITIALIZING'&&m.readiness==='TECHNICAL_READY'&&result&&Number(result.workspace_revision)===Number(m.workspace_revision)&&session?.last_outcome==='READY_TO_TRANSITION'&&Number(session.last_revision)===Number(m.workspace_revision),'ADVISOR_IDEA_NOT_READY','Сначала нужна успешная проверка текущей технической части.');
 const documents=await readDeliveryDocuments(technical.documentRoot,{validate:true});assertReviewedDocuments(result,documents);
 const design=documents.find(d=>d.relative_path==='final/TECHNICAL_DESIGN.md');invariant(design?.content_hash===result.artifact_hash,'STALE_REVISION','Проверенный технический дизайн изменился.');
 let cursor=null;do{const page=await store.listOperationsReadonly(workspaceId,{afterId:cursor,limit:100});invariant(page.coverage.complete&&page.records.every(row=>['COMMITTED','CANCELLED','FAILED','STALE','STOPPED'].includes(row.status)),'ADVISOR_IDEA_STAGE_BUSY','Сначала завершите существующую операцию проработки.');cursor=page.nextCursor;}while(cursor);
 invariant(adapter.service.planService.queueAdapter?.accept,'ADVISOR_IDEA_UNAVAILABLE','Штатная очередь планирования недоступна.');
 const q=adapter.service.planService.queueAdapter.queue.snapshot();invariant(!q.jobs.some(j=>j.projectId===projectId&&j.ownerType==='idea-architect'&&j.nativeRef?.workspaceId===workspaceId&&!['completed','cancelled'].includes(j.state)),'ADVISOR_IDEA_STAGE_BUSY','Предыдущая native цепочка ещё не освобождена.');
 const selection=instructionSet===undefined?adapter.service.planService.captureInstructions?.()??null:instructionSet;
 const part=selection?resolveInstructions(selection):null;
 const prompts=await Promise.all(['author','reviewer'].map(role=>part?part(`${profile}-${role}`):adapter.service.promptLibrary.read(`plan-${profile}-${role}.system.md`)));
 invariant(same(owner,await store.readWorkspaceMetadataReadonly(workspaceId))&&same(technical,await store.readTechnicalMetadataReadonly(workspaceId,technicalWorkspaceId))&&same(sessions,await store.readStageSessionsReadonly(workspaceId)),'CENTER_READ_CHANGED','Техническая основа изменилась во время подготовки.');
 return {entry:'plan',workspaceId,technicalWorkspaceId,documentRoot:owner.documentRoot,profile,sourceRevision:m.workspace_revision,sourceCheckId:result.check_id,sourceHash:hash(documents.map(d=>[d.relative_path,d.content_hash])),readinessHash:hash(result),selectedProfile:adapter.profile(),promptHash:hash(prompts),...(selection?{instructionSet:selection}:{})};
}
async function prepare(adapter,{projectId,settingsOverride:s}){
 invariant(Object.keys(s).every(k=>['action','workspaceId','profile'].includes(k))&&(!Object.hasOwn(s,'profile')||['standard','detailed'].includes(s.profile)),'ADVISOR_IDEA_SETTINGS_INVALID','Для плана доступны только рабочее пространство и согласованный стандартный либо подробный профиль.');
 const missing=['workspaceId','profile'].filter(key=>!s[key]);if(missing.length)return {state:'needs-input',missing};
 return {settingsSnapshot:await basis(adapter,projectId,s.workspaceId,s.profile)};
}
async function reconcile(adapter,draft,{assertCurrent,create=false}){
 const s=draft.settingsSnapshot,context=await adapter.resolveProject(draft.projectId),store=adapter.service.store(context.sourceRoot),plans=adapter.service.planService.forStore(store,context.sourceRoot),boundary=plans.queueAdapter,creation=adapter.creation(draft),planId=owned.identity(draft.projectId,draft.id,{kind:'plan',parentId:s.workspaceId}),input={workspaceId:s.workspaceId,technicalWorkspaceId:s.technicalWorkspaceId,profile:s.profile};
 invariant(store.projectId===draft.projectId&&physicalPath(s.documentRoot)===physicalPath(store.paths.workspace(s.workspaceId).root)&&boundary?.accept,'TARGET_MISMATCH','План относится к другому native проекту.');assertCurrent();
 const saved=await owned.read(store,creation,{kind:'plan',parentId:s.workspaceId});
 if(!saved.record&&!create)return {notAccepted:true,effectAbsent:true};
 if(saved.record)invariant(saved.record.inputHash===hash(input),'IDEA_CREATION_CONFLICT','Принятый план имеет другую техническую основу.');
 const selection=s.instructionSet??null;
 if(!saved.record||saved.record.state!=='completed')await adapter.withPreparation(context,draft,guard=>adapter.runInProject(context,async()=>{guard();invariant(same(s,await basis(adapter,draft.projectId,s.workspaceId,s.profile,selection)),'STALE_REVISION','Техническая основа или профиль изменились до подготовки плана.');return plans.create(input,{creation,assertCurrent:guard,instructionSet:selection});}),assertCurrent);
 const owner=await store.readPlanMetadataReadonly(s.workspaceId,planId);invariant(owner&&same(owner.metadata.assistant_creation,creation),'IDEA_CREATION_CONFLICT','Привязка подготовленного плана изменилась.');
 const job=new PlanChainJob({store,workspaceId:s.workspaceId,planId,projectPath:context.sourceRoot,chatService:adapter.service.chatService});job.record=await store.readOperationReadonly(s.workspaceId,job.operationId);
 const commandId='assistant-plan-'+hash(draft.id).slice(0,40);
 if(!job.record){invariant(same(s,await basis(adapter,draft.projectId,s.workspaceId,s.profile,selection)),'STALE_REVISION','Основа плана изменилась до native приёма.');}
 else invariant(same(job.record.assistant_creation,creation)&&same(job.record.model_profile,s.selectedProfile)&&job.record.queue_invocation?.commandId===commandId,'ADVISOR_IDEA_ACCEPTANCE_CONFLICT','Цепочка плана имеет другое поручение.');
 const accepted=await adapter.runInProject(context,()=>boundary.accept(plans,{...input,planWorkspaceId:planId,commandId,assistantCreation:creation,assistantSettings:s,selectedProfile:s.selectedProfile,assertCurrent}));assertCurrent();
 return {accepted:true,toolId:'idea-architect',projectId:draft.projectId,ownerType:'idea-architect',nativeKind:'plan-chain',ownerId:accepted.operation.operation_id,workspaceId:s.workspaceId,planId,operationId:accepted.operation.operation_id,queueJobId:accepted.job.jobId,queueState:accepted.job.state,executionState:'read-native-status'};
}
module.exports={prepare,reconcile,basis};
