'use strict';
const {hash,snapshot,prepare,assertPrepared}=require('../idea-architect/assistant-work');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {invariant}=require('../multi-project/errors');

class AdvisorIdeaLaunchAdapter{
 constructor({service,resolveProject,withPreparation,runInProject}){
  Object.assign(this,{service,resolveProject,withPreparation,runInProject});this.supportsMaterials=false;
 }
 profile(){const {model,effort}=this.service.chatService.resolveIdeaArchitectModel();return {modelId:model.id,reasoningEffort:effort};}
 async describe(projectId){
  const context=await this.resolveProject(projectId),store=this.service.store(context.sourceRoot),selectedProfile=this.profile(),manifest=await this.service.promptLibrary.manifest();
  const page=await store.listWorkspacesReadonly({limit:30,includeArchived:false});
  return {available:Boolean(this.service.transitionService.queueAdapter),toolId:'idea-architect',projectId,settingsRevision:hash([selectedProfile,manifest]),settingsSnapshot:{selectedProfile},supportedOverrides:['workspaceId','action','subjectId','title','profile'],importantChoices:['action=new-discussion создаёт новую проработку выбранной капсулы: subjectId из subjects, необязательный title; без workspaceId. Начальные настройки native COLLABORATIVE/partial, сохранённая модель не меняется.','action=discussion обсуждает существующий workspaceId; action=readiness отдельно проверяет готовность IDEA/TECHNICAL. action=technical переводит проверенную текущую IDEA в одну новую техническую ветку; action=plan готовит план проверенной TECHNICAL с обязательным согласованным profile=standard либо detailed. Модели, autonomy и access существующего пространства сохраняются'],...await require('../idea-architect/assistant-new-workspace').subjects(this,context),workspaces:page.records.map(w=>({workspaceId:w.idea_workspace_id,title:w.title,stage:w.current_stage})),workspaceCoverage:page.coverage,nextWorkspaceId:page.nextCursor,limitations:['Новая проработка создаётся только для существующей капсулы и начинает штатный FOUNDATION. Готовность либо завершение основания не означает перехода к TECHNICAL, плану или внедрению.','Ответ завершённого FOUNDATION/WORK читай через read_canvas_control section=result точной операции: data.workResult.response. Не заменяй его статусом или исходным поручением. Опубликованный ответ не означает, что IDEA прошла readiness.','Отдельное поручение проверки требует action=readiness и новой одноразовой подготовки. После подтверждённого FOUNDATION/WORK advance_canvas_work может проверить готовность той же версии по разрешению inTool. Технический переход включает преобразование, внутренний аудит и первый технический ответ в одной native очереди. План включает штатного автора, проверки групп и итоговых проверок; внедрение этим не запускается. Материалы берутся из самой проработки; внешние комплекты здесь не импортируются.']};
 }
 async prepare({projectId,goal,settingsOverride={}}){
  if(settingsOverride.action==='new-discussion')return require('../idea-architect/assistant-new-workspace').prepare(this,{projectId,goal,settingsOverride});
  if(settingsOverride.action==='technical')return require('../idea-architect/assistant-technical').prepare(this,{projectId,settingsOverride});
  if(settingsOverride.action==='plan')return require('../idea-architect/assistant-plan').prepare(this,{projectId,settingsOverride});
  invariant(Object.keys(settingsOverride).every(k=>['workspaceId','action'].includes(k)),'ADVISOR_IDEA_SETTINGS_INVALID','Выберите рабочее пространство и действие; настройки и модели стадии не подменяются.');
  const entry=Object.hasOwn(settingsOverride,'action')?settingsOverride.action:'discussion';invariant(['discussion','readiness'].includes(entry),'ADVISOR_IDEA_SETTINGS_INVALID','Доступны обсуждение либо проверка готовности.');
  if(!settingsOverride.workspaceId)return {state:'needs-input',missing:['workspaceId']};
  const context=await this.resolveProject(projectId);
  return {settingsSnapshot:await snapshot(this.service,this.service.store(context.sourceRoot),settingsOverride.workspaceId,this.profile(),entry)};
 }
 identity(draft){const digest=hash(draft.id).slice(0,40);return {operationId:'op-assistant-'+digest,transactionId:'tx-assistant-'+digest,commandId:'assistant-idea-'+digest};}
 creation(draft){return {commandId:draft.id,fingerprint:draft.fingerprint,settingsHash:hash(draft.settingsSnapshot),...(draft.readinessSource?{readinessSource:draft.readinessSource}:{})};}
 async readHandoff(draft,{assertCurrent}){
  const accepted=await this.reconcile(draft,{assertCurrent});invariant(accepted?.accepted,'ADVISOR_IDEA_ACCEPTANCE_UNCONFIRMED','Исходная проработка не подтверждена.');
  const context=await this.resolveProject(draft.projectId),store=this.service.store(context.sourceRoot),workspaceId=accepted.workspaceId;
  const document=await store.readWorkspaceDocumentReadonly(workspaceId,'idea/IDEA.md',{maxBytes:1024*1024});assertCurrent();
  invariant(document?.text?.trim(),'ADVISOR_IDEA_MATERIAL_MISSING','Документ IDEA.md ещё не подготовлен для передачи.');
  return {name:'IDEA.md',text:document.text,provenance:{owner:'idea-architect',workspaceId,reference:document.reference,sha256:document.sha256,acceptedVersionKnown:document.acceptedVersionKnown}};
 }
 async readStep(draft){if(draft.settingsSnapshot.entry==='plan')return {available:false,reason:'План читается по точной native цепочке; передача во внедрение требует отдельной подготовки.'};const resolved=await require('../idea-architect/assistant-new-workspace').resolve(this,draft);return resolved?require('../idea-architect/assistant-readiness-step').read(this,resolved):{available:false,reason:'Новое основание ещё не принято.'};}
 async advanceStep(draft,step,options){const resolved=await require('../idea-architect/assistant-new-workspace').resolve(this,draft,options);invariant(resolved,'ADVISOR_IDEA_ACCEPTANCE_UNCONFIRMED','Создание проработки не подтверждено.');return require('../idea-architect/assistant-readiness-step').advance(this,resolved,step,options);}
 launch(draft,options){return this.reconcile(draft,{...options,create:true});}
 async reconcile(draft,{assertCurrent,create=false}){
  if(draft.settingsSnapshot.entry==='plan')return require('../idea-architect/assistant-plan').reconcile(this,draft,{assertCurrent,create});
  if(draft.settingsSnapshot.entry==='technical')return require('../idea-architect/assistant-technical').reconcile(this,draft,{assertCurrent,create});
  if(draft.settingsSnapshot.entry==='new-discussion'){
   const resolved=await require('../idea-architect/assistant-new-workspace').resolve(this,draft,{assertCurrent,create});
   if(!resolved)return {notAccepted:true,effectAbsent:true};
   return this.reconcile(resolved,{assertCurrent,create});
  }
  const context=await this.resolveProject(draft.projectId),store=this.service.store(context.sourceRoot),boundary=this.service.transitionService.queueAdapter,ids=this.identity(draft),workspaceId=draft.settingsSnapshot.workspaceId;
  invariant(store.projectId===draft.projectId&&boundary?.accept,'ADVISOR_IDEA_UNAVAILABLE','Штатная очередь проработки недоступна.');
  assertCurrent();let operation=await store.readOperationReadonly(workspaceId,ids.operationId,{maxBytes:4*1024*1024});
  let job=boundary.queue.snapshot().jobs.find(j=>j.projectId===draft.projectId&&j.ownerType==='idea-architect'&&j.nativeRef?.workspaceId===workspaceId&&j.nativeRef?.operationId===ids.operationId);
  if(!operation){
   invariant(!job,'ADVISOR_IDEA_ACCEPTANCE_UNCONFIRMED','Native операция утрачена при сохранённой очереди; новый разговор не отправлялся.');
   if(!create)return {notAccepted:true,effectAbsent:true};
  }
  // Original native metadata claim is released before the model-cycle claim.
  const preparedInput={...ids,creation:this.creation(draft),settings:draft.settingsSnapshot,text:draft.goal};
  const wasPrepared=Boolean(operation);
  if(operation)assertPrepared(operation,preparedInput);
  else operation=await this.withPreparation(context,draft,guard=>this.runInProject(context,()=>prepare(this.service,{store,...preparedInput,assertCurrent:guard})),assertCurrent);
  if(wasPrepared&&draft.settingsSnapshot.entry==='readiness'&&!job)operation=await this.withPreparation(context,draft,guard=>this.runInProject(context,()=>prepare(this.service,{store,...preparedInput,assertCurrent:guard})),assertCurrent);
  assertCurrent();
  if(!job){
   invariant(!operation.queue_invocation?.nativeStartAcknowledged&&!operation.native_execution_checkpoint&&operation.status==='PREPARING'&&!operation.control_intent&&!operation.general_execution_control,'ADVISOR_IDEA_ACCEPTANCE_UNCONFIRMED','Native обсуждение уже менялось; повтор не выполнен.');
   job=await this.runInProject(context,()=>boundary.accept(this.service,{store,projectPath:context.sourceRoot,workspaceId,operationId:ids.operationId},{assertCurrent,commandId:ids.commandId}));
  }
  operation=await store.readOperationReadonly(workspaceId,ids.operationId,{maxBytes:4*1024*1024});assertCurrent();
  invariant(job.commandId===ids.commandId&&operation?.queue_invocation?.commandId===ids.commandId&&operation.queue_invocation.projectId===draft.projectId&&operation.queue_invocation.sourceRoot===physicalPath(context.sourceRoot)&&operation.queue_invocation.documentRoot===physicalPath(draft.settingsSnapshot.documentRoot),'ADVISOR_IDEA_ACCEPTANCE_CONFLICT','Native очередь не подтверждает подготовленное обсуждение.');
  return {accepted:true,toolId:'idea-architect',projectId:draft.projectId,ownerType:'idea-architect',nativeKind:'idea-operation',ownerId:ids.operationId,workspaceId,operationId:ids.operationId,queueJobId:job.jobId,queueState:job.state,executionState:'read-native-status'};
 }
}
module.exports={AdvisorIdeaLaunchAdapter};

