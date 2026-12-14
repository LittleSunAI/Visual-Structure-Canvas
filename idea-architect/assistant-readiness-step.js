'use strict';

// One native readiness operation after an accepted, committed discussion.
// Its own operation retains the settings needed to reconcile a lost queue ACK.
const {hash,snapshot,assertPrepared}=require('./assistant-work');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {invariant}=require('../multi-project/errors');
const {isDeepStrictEqual:same}=require('node:util');

const unavailable=reason=>({available:false,reason});
function nextDraft(adapter,draft,settings,sourceHash){
 return {...draft,id:draft.id+':readiness',goal:'Проверь готовность текущей стадии проработки. Верни конкретные нерешённые вопросы либо готовность. К технической ветке, плану и внедрению не переходи.',settingsSnapshot:settings,
  fingerprint:hash([draft.id,draft.fingerprint,'readiness',sourceHash,settings]),
  readinessSource:{parentId:draft.id,parentOperationId:adapter.identity(draft).operationId,sourceHash,settingsSnapshot:settings}};
}
async function parentState(adapter,draft){
 const context=await adapter.resolveProject(draft.projectId),store=adapter.service.store(context.sourceRoot),boundary=adapter.service.transitionService.queueAdapter,ids=adapter.identity(draft),r=draft.receipt;
 invariant(store.projectId===draft.projectId&&boundary?.accept,'ADVISOR_IDEA_UNAVAILABLE','Очередь проработки недоступна.');
 invariant(r?.accepted===true&&r.projectId===draft.projectId&&r.ownerType==='idea-architect'&&r.nativeKind==='idea-operation'&&r.ownerId===ids.operationId&&r.operationId===ids.operationId&&r.workspaceId===draft.settingsSnapshot.workspaceId,'TARGET_MISMATCH','Продолжение относится только к точной принятой проработке.');
 const operation=await store.readOperationReadonly(r.workspaceId,ids.operationId,{maxBytes:4*1024*1024});
 if(!operation||!['FOUNDATION_START','IDEA_WORK','TECHNICAL_WORK','TRANSITION_TECHNICAL'].includes(operation.operation_kind)||operation.status!=='COMMITTED')return {unavailable:unavailable('Нужно подтверждённое завершение основания или обсуждения; проверка готовности не продолжается сама собой.')};
 let completedOperation=operation;
 if(operation.operation_kind==='TRANSITION_TECHNICAL'){
  const technicalId=require('./workspace-creation').identity(draft.projectId,draft.id,{kind:'technical',parentId:r.workspaceId});
  require('./assistant-technical').validate(adapter,draft,operation,technicalId);
  if(!operation.phase_startup)return {unavailable:unavailable('Первый технический ответ ещё не подтверждён.')};
  const binding=await store.readPhaseStartupBindingReadonly(r.workspaceId,operation.operation_id,operation.phase_startup.operationId);
  if(binding.child.status!=='COMMITTED')return {unavailable:unavailable('Первый технический ответ ещё не завершён.')};
  completedOperation=binding.child;
 }else assertPrepared(operation,{transactionId:ids.transactionId,creation:adapter.creation(draft),settings:draft.settingsSnapshot,text:draft.goal});
 const job=boundary.queue.snapshot().jobs.find(j=>j.jobId===r.queueJobId);
 invariant(job&&job.projectId===draft.projectId&&job.ownerType==='idea-architect'&&job.commandId===ids.commandId&&job.nativeRef?.operationId===ids.operationId&&job.nativeRef.workspaceId===r.workspaceId&&operation.queue_invocation?.projectId===draft.projectId&&operation.queue_invocation.commandId===ids.commandId&&physicalPath(operation.queue_invocation.sourceRoot)===physicalPath(context.sourceRoot)&&physicalPath(operation.queue_invocation.documentRoot)===physicalPath(draft.settingsSnapshot.documentRoot),'TARGET_MISMATCH','Нет точной native квитанции завершённого обсуждения.');
 const reference=boundary.reference(store,r.workspaceId,operation);
 invariant(job.ownerId===reference.ownerId&&same(job.nativeRef,reference.nativeRef),'TARGET_MISMATCH','Владелец очереди не совпадает с native обсуждением.');
 return {context,store,boundary,operation,completedOperation,job};
}
function unheld(state,projectId){
 const {operation:o,completedOperation:c,job,boundary}=state,q=boundary.queue.snapshot();
 return o.status==='COMMITTED'&&c.status==='COMMITTED'&&!o.control_intent&&!o.execution_stop_proof_required&&!o.queue_invocation?.cancelRequested&&!c.control_intent&&!c.execution_stop_proof_required&&job.state==='completed'&&!job.resourceLease&&!job.manualPaused&&!job.stopRequested&&!q.globalPaused&&!q.pausedProjects?.includes(projectId);
}
async function read(adapter,draft){
 const state=await parentState(adapter,draft);if(state.unavailable)return state.unavailable;
 const {store,operation,completedOperation,job}=state,workspaceId=draft.settingsSnapshot.workspaceId;
 const childId=adapter.identity({id:draft.id+':readiness'}).operationId,child=await store.readOperationReadonly(workspaceId,childId,{maxBytes:4*1024*1024});
 if(child){
  const binding=child.assistant_creation?.readinessSource;
  invariant(binding?.parentId===draft.id&&binding.parentOperationId===operation.operation_id&&typeof binding.sourceHash==='string'&&binding.settingsSnapshot?.workspaceId===workspaceId,'ADVISOR_IDEA_ACCEPTANCE_CONFLICT','Сохранённая проверка относится к другому обсуждению.');
  const queued=state.boundary.queue.snapshot().jobs.find(j=>j.projectId===draft.projectId&&j.ownerType==='idea-architect'&&j.nativeRef?.workspaceId===workspaceId&&j.nativeRef?.operationId===childId);
  if(queued){
   const ref=state.boundary.reference(store,workspaceId,child);
   invariant(queued.commandId===ref.commandId&&queued.ownerId===ref.ownerId&&same(queued.nativeRef,ref.nativeRef)&&child.queue_invocation?.projectId===draft.projectId,'TARGET_MISMATCH','Квитанция следующей проверки изменилась.');
   return {available:false,accepted:true,operationId:childId,queueJobId:queued.jobId,reason:'Проверка готовности этого обсуждения уже принята. Читайте её результат; новый запуск не нужен.'};
  }
  if(!unheld(state,draft.projectId))return unavailable('Сначала снимите ручную паузу штатным управлением; переход её не отменяет.');
  return step(adapter,draft,binding.settingsSnapshot,binding.sourceHash);
 }
 if(!unheld(state,draft.projectId))return unavailable('Есть пауза, активное выполнение или неподтверждённая остановка; переход не заменяет Continue.');
 const settings=await snapshot(adapter.service,store,workspaceId,adapter.profile(),'readiness');
 const stage=operation.operation_kind==='FOUNDATION_START'?'IDEA':operation.stage;
 if(settings.stage!==stage||settings.sourceRevision!==completedOperation.committed_revision||settings.technicalWorkspaceId!==(operation.technical_workspace_id||null))return unavailable('После обсуждения изменилась стадия или версия документов. Для новой проверки требуется отдельное поручение.');
 const sourceHash=hash([operation,completedOperation,job,settings]);
 return step(adapter,draft,settings,sourceHash);
}
function step(adapter,draft,settings,sourceHash){
 const next=nextDraft(adapter,draft,settings,sourceHash);
 return {available:true,action:'idea-readiness-after-work',commandId:adapter.identity(next).commandId,nativeRevision:settings.sourceRevision,stateHash:sourceHash,settingsSnapshot:settings,label:'Проверить готовность текущей стадии после этого обсуждения; без перехода в техническую ветку или внедрение'};
}
async function advance(adapter,draft,expected,{assertCurrent}){
 assertCurrent();invariant(expected.action==='idea-readiness-after-work','ADVISOR_STEP_UNAVAILABLE','Неизвестный переход проработки.');
 const next=nextDraft(adapter,draft,expected.settingsSnapshot,expected.stateHash);
 invariant(expected.commandId===adapter.identity(next).commandId,'TARGET_MISMATCH','Адрес проверки готовности изменился.');
 const context=await adapter.resolveProject(draft.projectId),store=adapter.service.store(context.sourceRoot),ids=adapter.identity(next),existing=await store.readOperationReadonly(next.settingsSnapshot.workspaceId,ids.operationId);
 if(existing){
  invariant(same(existing.assistant_creation,adapter.creation(next)),'ADVISOR_IDEA_ACCEPTANCE_CONFLICT','Прежняя проверка имеет другую привязку.');
  // This only reconciles the same operation; it never resumes a paused job.
  return adapter.reconcile(next,{assertCurrent,create:true});
 }
 const current=await read(adapter,draft);assertCurrent();
 invariant(current.available&&current.commandId===expected.commandId&&current.nativeRevision===expected.nativeRevision&&current.stateHash===expected.stateHash&&same(current.settingsSnapshot,expected.settingsSnapshot),'STALE_REVISION','Основание проверки изменилось; прочитайте следующий шаг заново.');
 return adapter.launch(next,{assertCurrent});
}
module.exports={read,advance};
