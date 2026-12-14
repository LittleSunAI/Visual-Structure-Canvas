'use strict';
const crypto=require('node:crypto'),{isDeepStrictEqual:same}=require('node:util');
const {physicalPath}=require('../multi-project/model-source-permissions'),{invariant}=require('../multi-project/errors');
const {nativeReference}=require('../multi-project/experimental-queue-boundary');
const {normalizeTaskSettings}=require('../experimental-testing/service');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail=(code,message)=>Object.assign(Error(message),{code});
const copyBasis=state=>({status:state?.preparation?.status||'NOT_PREPARED',operationId:state?.preparation?.operationId||null,lastOperationId:state?.preparation?.lastOperationId||null,baselineId:state?.baselineId||null,activeVariantId:state?.activeVariantId||null});
// Thin entry into the existing preparation/task/discussion owners. No phase
// scheduler, fabricated task, automatic promotion, or model settings override.
class AdvisorExperimentalLaunchAdapter{
 constructor({service,resolveProject,withPreparation}){Object.assign(this,{service,resolveProject,withPreparation});this.supportsMaterials=false;}
 async capture(projectId){
  const context=await this.resolveProject(projectId),root=physicalPath(this.service.store.paths(projectId).root),state=await this.service.store.readReadonly(projectId),preferences=await this.service.preferencesStore.readReadonly(projectId);
  invariant(!state||physicalPath(state.sourceRoot)===physicalPath(context.sourceRoot),'TARGET_MISMATCH','Рабочая копия относится к другому проекту.');
  return {context,state,settings:preferences.settings,basis:copyBasis(state),sourceRoot:physicalPath(context.sourceRoot),testingRoot:root,preferencesRevision:preferences.revision};
 }
 revision(captured){return hash([captured.settings,captured.preferencesRevision,captured.basis,captured.sourceRoot,captured.testingRoot]);}
 async describe(projectId){const c=await this.capture(projectId);return {toolId:'experimental-testing',projectId,available:Boolean(this.service.queueAdapter?.executeCommand&&this.service.chatAdapter?.runTurn),settingsRevision:this.revision(c),settingsSnapshot:c.settings,supportedOverrides:['analysisMode','taskId','action','runId','candidateId','candidateRevision'],tasks:(c.state?.tasks||[]).filter(t=>!t.archivedAt).slice(0,1000).map(t=>({taskId:t.taskId,title:t.title,status:t.status})),importantChoices:['Для новой задачи analysisMode: on-demand либо after-series; четыре модели и инструкции берутся из сохранённых настроек. Для сообщения существующему советчику и применения этот выбор не нужен.'],resultReading:{taskResults:'По targetRef задачи: read_canvas_control view=section, section=result (единственное число). data.operations.items содержит runId/analysisId/changeId и кандидатов/применения. Краткий detail не перечисляет результаты.',runs:'section=work: data.runs.items. При наличии cursor дочитай нужную страницу.',candidates:'section=changes, list=candidates: data.promotions.items содержит candidateId/revision/status и выбранные файлы.',applications:'section=changes, list=applications: data.promotions.items содержит фактические квитанции применения. Файл в исходном проекте не заменяет результат пробы или кандидата.'},preparation:c.basis,limitations:['Сначала создаётся рабочая копия, если её ещё нет. Её готовность не является результатом эксперимента.','После готовности advance_canvas_work создаёт одну задачу и передаёт поручение советчику. После завершённого ответа прочитай следующий шаг снова: поддержанное предложение пробы, анализа либо правок рабочей копии принимается отдельным continue при разрешении пользователя. Предложение не доказывает запуск.','Для нового сообщения существующему советчику передайте taskId без analysisMode: сохранённые настройки и чат задачи сохраняются. Для подготовки применения: action=prepare-promotion, taskId и runId завершённой пробы. Это ещё не меняет оригинал. Применение — отдельная новая подготовка action=confirm-promotion с taskId, candidateId и candidateRevision прочитанного готового кандидата; она меняет оригинал и требует именно такого поручения пользователя. Нельзя подменять ею просьбу сравнить, показать или подготовить. Внешний комплект материалов не импортируется.']};}
 async prepare({projectId,settingsOverride={}}){
  if(Object.hasOwn(settingsOverride,'action'))return require('../experimental-testing/assistant-promotion').prepare(this,{projectId,settingsOverride});
  if(Object.hasOwn(settingsOverride,'taskId'))return require('../experimental-testing/assistant-existing-discussion').prepare(this,projectId,settingsOverride);
  invariant(Object.keys(settingsOverride).every(key=>key==='analysisMode'),'ADVISOR_TESTING_SETTINGS_INVALID','Подготовка не меняет модели и инструкции Тестирования.');
  if(!Object.hasOwn(settingsOverride,'analysisMode'))return {state:'needs-input',missing:['analysisMode']};
  invariant(['on-demand','after-series'].includes(settingsOverride.analysisMode),'ADVISOR_TESTING_SETTINGS_INVALID','Неизвестный режим анализа.');const c=await this.capture(projectId);
  invariant(!['PREPARING'].includes(c.basis.status),'ADVISOR_TESTING_BUSY','Подготовка рабочей копии уже выполняется.');
  return {settingsSnapshot:{settings:normalizeTaskSettings(c.settings,{analysisMode:settingsOverride.analysisMode}),sourceRoot:c.sourceRoot,testingRoot:c.testingRoot,preferencesRevision:c.preferencesRevision,preferencesHash:hash(c.settings),basis:c.basis,entry:c.basis.status==='READY'?'discussion':'preparation'}};
 }
 ids(draft,stage=draft.settingsSnapshot.entry){const digest=hash([draft.id,stage]).slice(0,40);return {operationId:'operation-assistant-'+digest,taskId:draft.settingsSnapshot.existingTaskId||'task-assistant-'+hash([draft.id,'task']).slice(0,40),commandId:'assistant-testing-'+digest};}
 creation(draft,message=draft.goal,inputId=null){return {commandId:draft.id,fingerprint:draft.fingerprint,settingsHash:hash(draft.settingsSnapshot.settings),messageHash:hash(message),followupInputId:inputId};}
 async assertBasis(draft,expected){const c=await this.capture(draft.projectId),s=draft.settingsSnapshot;invariant(c.sourceRoot===s.sourceRoot&&c.testingRoot===s.testingRoot&&c.preferencesRevision===s.preferencesRevision&&hash(c.settings)===s.preferencesHash&&same(c.basis,expected),'STALE_REVISION','Основание рабочей копии или настройки Тестирования изменились.');require('../experimental-testing/assistant-existing-discussion').assertBasis(draft,c.state);return c;}
 async accepted(draft,stage,expected){
  const boundary=this.service.queueAdapter,ids=this.ids(draft,stage),r=await boundary.receipts.readReadonly(draft.projectId,ids.operationId);if(!r)return null;
  const ref=nativeReference(r);await boundary.read(ref);let task=null;if(stage==='discussion'){const state=await this.service.store.readReadonly(draft.projectId);task=state?.tasks.find(row=>row.taskId===ids.taskId);if(draft.settingsSnapshot.existingTaskId){const chat=await this.service.store.readTaskJsonReadonly(draft.projectId,ids.taskId,'CHAT.json'),message=chat?.messages?.find(m=>m.messageId===r.continuation.messageId);invariant(task&&message?.role==='user'&&message.text===draft.goal&&same(message.assistantCreation,this.creation(draft)),'ADVISOR_TESTING_ACCEPTANCE_CONFLICT','История задачи не подтверждает это адресное поручение.');}else invariant(task&&same(task.assistantCreation,this.creation(draft,task.assistantInitialMessage,task.assistantCreation?.followupInputId))&&!task.assistantInitializationPending,'ADVISOR_TESTING_ACCEPTANCE_CONFLICT','Задача не подтверждает исходную передачу ассистента.');}
  const request=this.request(draft,stage,draft.settingsSnapshot.existingTaskId?draft.goal:task?.assistantInitialMessage),fingerprint=hash(['experimental-testing:execute',request.ownerId,[request.payload]]);
  invariant(r.commandId===ids.commandId&&r.commandFingerprint===fingerprint&&r.kind===(stage==='preparation'?'preparation':'advisor')&&r.continuation.taskId===(stage==='preparation'?null:ids.taskId)&&r.sourceRoot===draft.settingsSnapshot.sourceRoot&&r.testingRoot===draft.settingsSnapshot.testingRoot,'ADVISOR_TESTING_ACCEPTANCE_CONFLICT','Квитанция Тестирования относится к другому поручению.');
  const job=boundary.find(r);
  invariant(job,'ADVISOR_TESTING_ACCEPTANCE_UNCONFIRMED','Штатная очередь не подтвердила передачу.');
  return {accepted:true,toolId:'experimental-testing',projectId:draft.projectId,ownerType:'experimental-testing',nativeKind:stage==='preparation'?'testing-preparation':'testing-task',ownerId:stage==='preparation'?ids.operationId:ids.taskId,...(stage==='preparation'?{}:{taskId:ids.taskId}),operationId:ids.operationId,queueJobId:job.jobId,queueState:job.state,executionState:'read-native-status'};
 }
 request(draft,stage,message=draft.goal){const ids=this.ids(draft,stage);return {ownerId:stage==='preparation'?'preparation:'+draft.projectId:ids.taskId,payload:stage==='preparation'?{type:'prepare'}:{type:'send-message',taskId:ids.taskId,text:message}};}
 launch(draft,options){return this.reconcile(draft,{...options,create:true});}
 async reconcile(draft,{assertCurrent,create=false}){
  if(draft.settingsSnapshot.entry==='promotion')return require('../experimental-testing/assistant-promotion').reconcile(this,draft,{assertCurrent,create});
  assertCurrent();const receipt=await this.accepted(draft,draft.settingsSnapshot.entry,assertCurrent);if(receipt)return receipt;
  const ids=this.ids(draft),boundary=this.service.queueAdapter,job=boundary.queue.snapshot().jobs.find(job=>job.projectId===draft.projectId&&job.ownerType==='experimental-testing'&&job.nativeRef?.operationId===ids.operationId);invariant(!job,'ADVISOR_TESTING_ACCEPTANCE_UNCONFIRMED','Квитанция утрачена при сохранённой очереди; передача не повторялась.');
  if(!create){const command=await boundary.receipts.readCommand(draft.projectId,ids.commandId);return command?{unconfirmed:true}:{notAccepted:true,effectAbsent:true};}
  return this.dispatch(draft,draft.settingsSnapshot.entry,draft.settingsSnapshot.basis,{assertCurrent});
 }
 async dispatch(draft,stage,basis,{assertCurrent,humanInstruction=null}){
  const c=await this.assertBasis(draft,basis),ids=this.ids(draft,stage),boundary=this.service.queueAdapter;
  const existing=stage==='discussion'?(await this.service.store.readReadonly(draft.projectId))?.tasks.find(row=>row.taskId===ids.taskId):null;
  const message=draft.settingsSnapshot.existingTaskId?draft.goal:existing?.assistantInitialMessage||(humanInstruction?`Исходное поручение:\n${draft.goal}\n\nНовая команда пользователя после подготовки рабочей копии:\n${humanInstruction.text}\n\nРабочая копия и эта задача уже созданы Canvas. Ты получатель — советчик Тестирования, а не управляющий ассистент. Выполни содержательную часть новой просьбы для советчика. Не повторяй маршрутизацию и не заявляй её выполненной. Предыдущее ожидание следующей команды уже закрыто.`:draft.goal),inputId=existing?.assistantCreation?.followupInputId||humanInstruction?.inputId||null;
  if(stage==='discussion'&&!draft.settingsSnapshot.existingTaskId)await this.withPreparation(c.context,draft,guard=>this.service.createAssistantTask({projectId:draft.projectId,sourceRoot:c.context.sourceRoot,title:draft.title,settings:draft.settingsSnapshot.settings},{taskId:ids.taskId,assistantCreation:this.creation(draft,message,inputId),initialMessage:message,assertCurrent:guard,assertBasis:()=>this.assertBasis(draft,basis)}),assertCurrent);
  assertCurrent();const request=this.request(draft,stage,message);
  await boundary.executeCommand({channel:'experimental-testing:execute',envelope:{projectId:draft.projectId,commandId:ids.commandId,target:{ownerId:request.ownerId}},runtime:c.context,args:[request.payload],assertCurrent,invoke:()=>stage==='preparation'?this.service.prepare({projectId:draft.projectId,sourceRoot:c.context.sourceRoot},{operationId:ids.operationId,assertCurrent,assertBasis:()=>this.assertBasis(draft,basis)}):this.service.acceptAssistantMessage({projectId:draft.projectId,sourceRoot:c.context.sourceRoot,taskId:ids.taskId,text:message},{operationId:ids.operationId,assertCurrent,settingsSnapshot:draft.settingsSnapshot.settings,...(draft.settingsSnapshot.existingTaskId?{assistantCreation:this.creation(draft),expectedTaskRevision:draft.settingsSnapshot.taskBasis.revision}:{})})});
  const receipt=await this.accepted(draft,stage,assertCurrent);invariant(receipt,'ADVISOR_TESTING_ACCEPTANCE_UNCONFIRMED','Приём не подтверждён; передача не повторялась.');return receipt;
 }
 async readStep(draft){
  if(draft.settingsSnapshot.entry==='promotion')return {available:false,reason:'Подготовка кандидата и применение — отдельные поручения. Читайте точный результат; автоматического применения нет.'};
  const proposed=await require('../experimental-testing/assistant-action-step').read(this,draft);if(proposed)return proposed;
  if(draft.settingsSnapshot.entry!=='preparation')return {available:false,reason:'Нужно завершённое поддержанное предложение советчика этой задачи.'};
  const boundary=this.service.queueAdapter,ids=this.ids(draft),receipt=await boundary.receipts.readReadonly(draft.projectId,ids.operationId);if(!receipt||receipt.state!=='completed'||receipt.effectStopped!==true||receipt.pauseRequested||receipt.cancelRequested||receipt.executionStopProofRequired)return {available:false,reason:'Нужно подтверждённое завершение подготовки без ручной паузы.'};
  if(await this.accepted(draft,'discussion',()=>{}))return {available:false,accepted:true,reason:'Поручение уже принято советчиком Тестирования.'};
  const c=await this.capture(draft.projectId),job=boundary.find(receipt);if(c.basis.status!=='READY'||!job||job.state!=='completed'||job.resourceLease||boundary.queue.snapshot().globalPaused||boundary.queue.snapshot().pausedProjects?.includes(draft.projectId))return {available:false,reason:'Рабочая копия или очередь ещё не готовы к следующему действию.'};
  return {available:true,action:'testing-after-preparation',commandId:this.ids(draft,'discussion').commandId,nativeRevision:hash(c.basis),stateHash:hash([c.basis,draft.settingsSnapshot.settings]),basis:c.basis,description:'Создать одну задачу в готовой рабочей копии и передать исходное поручение советчику. Без запуска проб или переноса изменений.'};
 }
 async advanceStep(draft,step,{assertCurrent,humanInstruction=null}){
  if(step.action==='testing-proposed-action')return require('../experimental-testing/assistant-action-step').advance(this,draft,step,{assertCurrent});
  assertCurrent();invariant(step.action==='testing-after-preparation'&&step.commandId===this.ids(draft,'discussion').commandId,'ADVISOR_STEP_UNAVAILABLE','Неизвестный переход Тестирования.');const existing=await this.accepted(draft,'discussion',assertCurrent);if(existing)return {...existing,reconciled:true};
  const current=await this.readStep(draft);invariant(current.available&&current.nativeRevision===step.nativeRevision&&current.stateHash===step.stateHash,'STALE_REVISION','Основание продолжения Тестирования изменилось.');return this.dispatch(draft,'discussion',step.basis,{assertCurrent,humanInstruction});
 }
}
function withPreparation(resources,generation){
 return async(context,draft,operation,assertCurrent)=>{
  const ownerId='assistant-prepare:'+draft.id,claims=[{resourceRoot:draft.settingsSnapshot.testingRoot,namespace:'experimental-documents',domain:'discussion',mode:'write',confidence:'exact'}];assertCurrent();
  const grant=await resources.acquire({projectId:context.projectId,ownerType:'experimental-testing',ownerId,claims,generation:Number(generation())});
  if(!grant.granted)throw fail('ADVISOR_TESTING_RESOURCE_BUSY','Документы Тестирования заняты. Задача ещё не передана.');
  const guard=()=>{assertCurrent();resources.validateDelegation({leaseId:grant.lease.leaseId,generation:grant.lease.generation,projectId:context.projectId,parentOwnerType:'experimental-testing',parentOwnerId:ownerId,claims});};
  try{guard();return await operation(guard);}finally{await resources.release(grant.lease.leaseId,grant.lease.generation);}
 };
}
module.exports={AdvisorExperimentalLaunchAdapter,copyBasis,withPreparation};
