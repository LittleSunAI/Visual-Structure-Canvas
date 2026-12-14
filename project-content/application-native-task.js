'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const {invariant}=require('../multi-project/errors');
const {safeId,fingerprint}=require('./contracts');
const {readApplicationTransfer,readApplicationTransferArtifacts}=require('./application-transfer-snapshot');
const {validateProjectDocument}=require('../project-workflow/strict-json-documents');

function applicationCurrentTask(transfer,correction=null){
 const value={schemaVersion:'CurrentTask.v1',title:'Наполнение: применение принятого комплекта',instruction:[
  'Применить весь выбранный принятый комплект из закреплённого native manifest. Не готовить материалы заново, не использовать исключённые задания или изменённый черновик.',
  'Сохранить точный текст literal, назначения, форматы, язык и требования. Чужие материалы и пользовательские изменения сохранять. Проверить фактическое использование; независимую итоговую проверку выполняет родитель Наполнения.',
  'Ссылка на неизменяемый комплект (доступ к данным предоставляет штатный контекст только связанного дочернего запуска):',
  JSON.stringify({schemaVersion:'ContentApplicationTransferReference.v1',projectId:transfer.value.projectId,operationId:transfer.value.operationId,applicationHash:transfer.value.applicationHash,ref:transfer.ref}),
  ...(correction?['Это отдельная доработка уже применённого кандидата. Исправить замечания независимой проверки, сохранить корректно применённые материалы и остальные пользовательские изменения. Исходный sourceVersion из manifest относится к первому применению; текущая адресная основа зафиксирована в review input.',JSON.stringify({schemaVersion:'ContentApplicationCorrectionReference.v1',reviewRef:correction.link,reviewInputRef:correction.value.applicationReviewInputRef})]:[])
 ].join('\n'),expectedResult:'Выбранный комплект применён по своим назначениям; штатный complete/continue отражает результат только этого дочернего Внедрения, а не завершение родителя.',materials:[],protect:[]};
 validateProjectDocument('CURRENT_TASK',value);return value;
}

// A reserved, dedicated task in the existing Workflow store. No queue, run,
// selected-task mutation, shared Advisor projection, model or source write.
async function ensureApplicationNativeTask({adapter,ref,permit,signal=null,handoffId,projectStore,documents,correction=null}){
 safeId(handoffId);const args={adapter,ref,permit,signal},transfer=await (correction?readApplicationTransferArtifacts(args):readApplicationTransfer(args)),currentTask=applicationCurrentTask(transfer,correction);
 const check=async()=>{
  invariant(!signal?.aborted,'OPERATION_STOPPED','Background task publication stopped.');
  const saved=await adapter.read(ref),op=saved.operation,owner=guard(saved.binding);
  invariant(isApplicationOperation(op)&&op.status==='running'&&op.executionStarted===true&&!op.controlRequest&&!op.resultRef&&fingerprint(saved.input.application)===transfer.value.applicationHash,'CONTENT_APPLICATION_NOT_READY','Application changed before native task publication.');
  const handoff=op.handoffs?.find(item=>item.handoffId===handoffId);
  invariant(handoff&&handoff.acceptedSetRef.id===transfer.value.acceptedSetRef.id&&handoff.acceptedSetHash===transfer.value.acceptedSetHash,'CONTENT_HANDOFF_INVALID','Reserve the exact accepted handoff before publishing its native task.');
  invariant(fingerprint(handoff.correctionReviewRef||null)===fingerprint(correction?.link||null)&&(!correction||correction.value.verdict==='revise'&&op.applicationReviewRefs?.some(link=>fingerprint(link)===fingerprint(correction.link))),'CONTENT_APPLICATION_REVIEW_CHANGED','Native task correction lost its independent reviewer reference.');
  invariant(owner.projectId===ref.projectId,'TARGET_MISMATCH','Background task project changed.');return {op,handoff,binding:saved.binding};
 };
 const guard=binding=>{
  invariant(!signal?.aborted,'OPERATION_STOPPED','Background task publication stopped.');const owner=permit.validate(binding.claims,{requiresModel:false});
  if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Background task publication requires synchronous native guards.');}
  invariant(owner?.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId,'TARGET_MISMATCH','Background task publication requires its full-cycle parent.');return owner;
 };
 const saved=await check(),taskId=safeId(saved.handoff.childTaskId),dialogContextId=`dialog-content-${fingerprint({projectId:ref.projectId,taskId}).slice(7,47)}`,project=await projectStore.readProject(ref.projectId);
 invariant(project&&project.thinkerWorkspaceId===documents.workspaceId,'CONTENT_NATIVE_TASK_CONFLICT','Native task documents must belong to the parent project workspace.');
 const checkTask=(task,handoff)=>{
  invariant(task?.projectId===ref.projectId&&task.taskId===taskId&&task.recordStatus==='ACTIVE'&&task.title===currentTask.title&&task.intent===currentTask.instruction&&task.dialogContextId===dialogContextId&&task.accessMode==='READ_WRITE','CONTENT_NATIVE_TASK_CONFLICT','Reserved child task contains different data or is no longer active.');
  invariant(task.runIds.every(id=>handoff.native?.runId===id)&&(!task.selectedRunId||task.selectedRunId===handoff.native?.runId),'CONTENT_NATIVE_TASK_CONFLICT','Reserved child task acquired an unrelated run.');
 };
 // Check a colliding native task BEFORE filling even an empty task-local
 // draft. A reserved ID must never turn an existing user task into a child.
 const existing=await projectStore.readTask(ref.projectId,taskId);if(existing)checkTask(existing,(await check()).handoff);
 await check();const draft=await documents.commitDetachedCurrentTaskGeneration({taskId,generation:1,body:currentTask,guard:()=>guard(saved.binding)});
 await check();let task=await projectStore.readTask(ref.projectId,taskId);
 if(!task){
  const tasks=await projectStore.listTasks(ref.projectId),waitingOrder=Math.max(-1,...tasks.map(task=>task.waitingOrder||0))+1,createdAt=saved.op.createdAt;
  const record={schemaVersion:'ProjectTaskRecord.v1',projectId:ref.projectId,taskId,title:currentTask.title,intent:currentTask.instruction,currentTaskGeneration:1,currentTaskDraftRef:draft.reference,transferRevision:0,dialogContextId,runIds:[],recordStatus:'ACTIVE',waitingOrder,accessMode:'READ_WRITE',createdAt,updatedAt:createdAt};
  await check();try{task=await projectStore.saveTask(record,{expectedTaskGeneration:0});}catch(error){if(error.code!=='PROJECT_STORE_REVISION_CONFLICT')throw error;task=await projectStore.readTask(ref.projectId,taskId);}
 }
 const live=await check();checkTask(task,live.handoff);
 await (correction?readApplicationTransferArtifacts(args):readApplicationTransfer(args));return {task,currentTask,transferRef:transfer.ref,handoff:live.handoff};
}
module.exports={applicationCurrentTask,ensureApplicationNativeTask};
