'use strict';
const crypto=require('node:crypto'),{isDeepStrictEqual:same}=require('node:util');
const {invariant}=require('../multi-project/errors');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {nativeReference}=require('../multi-project/experimental-queue-boundary');
const {resumableRecord}=require('./service');
const {probeInstructions}=require('./task-documents');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const no=reason=>({available:false,accepted:true,reason});

// A deferred proposal from the exact accepted advisor conversation. The native
// command receipt consumes it once; this adds no separate phase/task scheduler.
async function read(adapter,draft,{ownPreparedCommand=null}={}){
 const discussion=await adapter.accepted(draft,'discussion',()=>{});if(!discussion)return null;
 const context=await adapter.resolveProject(draft.projectId),service=adapter.service,b=service.queueAdapter;
 const state=await service.store.readReadonly(draft.projectId),task=state?.tasks.find(t=>t.taskId===discussion.taskId);
 invariant(task&&state.preparation?.status==='READY'&&physicalPath(state.sourceRoot)===physicalPath(context.sourceRoot),'TARGET_MISMATCH','Рабочая копия и задача Тестирования изменились.');
 const chat=await service.store.readTaskJsonReadonly(draft.projectId,task.taskId,'CHAT.json'),messages=chat?.messages||[],message=messages.at(-1),user=[...messages].reverse().find(m=>m.role==='user');
 if(task.lastAdvisorOperationId!==discussion.operationId||message?.role!=='assistant'||message.kind!=='advisor'||message.actionError||!message.actionDeferred||!message.requestedAction)return no('Нужно завершённое предложение советчика именно этой принятой задачи.');
 const action=message.requestedAction;
 invariant(typeof message.messageId==='string'&&action.userRequest===user?.text,'ADVISOR_TESTING_ACTION_INVALID','Предложение не относится к последней реплике принятого обсуждения.');
 if(!['start-run','start-analysis','start-changes'].includes(action.type))return no('Доступны пробы, анализ и подтверждённые правки рабочей копии. Перенос в исходный проект — отдельное действие.');
 if(action.type==='start-run'&&!service.runAdapter?.run||action.type==='start-analysis'&&!service.analysisAdapter?.run||action.type==='start-changes'&&(!service.changeAdapter?.run||!service.variantService))return no('Сохранённая модель этого действия сейчас недоступна.');
 const payload={type:action.type,taskId:task.taskId};
 if(action.type==='start-analysis'){
  if(!Array.isArray(action.runIds)||!action.runIds.length||action.runIds.length>100||action.runIds.some(id=>typeof id!=='string'||!/^[-A-Za-z0-9_]{1,150}$/u.test(id))||new Set(action.runIds).size!==action.runIds.length)return no('Советчик должен назвать конкретные результаты для анализа.');
  payload.runIds=[...action.runIds];
 }
 if(action.type==='start-changes'){if(typeof action.analysisId!=='string'||!/^[-A-Za-z0-9_]{1,150}$/u.test(action.analysisId))return no('Для правок нужен конкретный завершённый анализ этой задачи.');payload.analysisId=action.analysisId;}
 const commandId='assistant-testing-action-'+hash([draft.id,discussion.operationId,message.messageId,action.type]).slice(0,40),command=await b.receipts.readCommand(draft.projectId,commandId);
 if(command&&commandId!==ownPreparedCommand){
  if(command.nativeRef){const accepted=await receipt(adapter,draft,{commandId,payload});return {...no('Это предложение уже принято native очередью; читайте результат, не запускайте повторно.'),...accepted};}
  return no('Прежняя передача этого предложения не подтверждена либо отклонена. Нужна сверка исхода; автоматического повторного запуска нет.');
 }
 const r=await b.receipts.readReadonly(draft.projectId,discussion.operationId),job=r&&b.find(r),q=b.queue.snapshot();
 if(!r||r.kind!=='advisor'||r.state!=='completed'||r.effectStopped!==true||r.pauseRequested||r.cancelRequested||r.executionStopProofRequired||!job||job.state!=='completed'||job.resourceLease||job.manualPaused||job.stopRequested||q.globalPaused||q.pausedProjects?.includes(draft.projectId)||service.active.has(String(draft.projectId))||service.advisors.has(`${draft.projectId}:${task.taskId}`)||b.hasWriterPending(draft.projectId)||await b.hasGeneralHold(draft.projectId))return no('Нужно подтверждённое завершение обсуждения без ручной паузы или активной работы. Переход не заменяет Continue.');
 if(task.archivedAt||task.pendingJournalId||task.fileRecovery?.status==='RECOVERY_REQUIRED'||!['DISCUSSION','RESULTS_READY'].includes(task.status))return no('Задача не готова к следующему действию либо требует восстановления.');
 if(action.type==='start-run'&&task.stoppedRunId||action.type==='start-analysis'&&task.stoppedAnalysisId||action.type==='start-changes'&&task.stoppedChangeId)return no('Остановленное выполнение нужно продолжать общим управлением; предложение не заменяет Continue.');
 const runIndex=await service.store.readTaskJsonReadonly(draft.projectId,task.taskId,'RUN_INDEX.json'),analysisIndex=['start-analysis','start-changes'].includes(action.type)?await service.store.readTaskJsonReadonly(draft.projectId,task.taskId,'ANALYSIS_INDEX.json'):null;
 const changeIndex=action.type==='start-changes'?await service.store.readTaskJsonReadonly(draft.projectId,task.taskId,'CHANGE_INDEX.json'):null;
 if(resumableRecord(action.type==='start-run'?runIndex?.runs?.[0]:action.type==='start-analysis'?analysisIndex?.analyses?.[0]:changeIndex?.changes?.[0]))return no('Прежнее выполнение допускает восстановление. Используйте его управление вместо нового запуска.');
 if(action.type==='start-analysis'&&payload.runIds.some(id=>runIndex?.runs?.filter(row=>row.runId===id).length!==1))return no('Выбранный результат не найден в списке результатов этой задачи.');
 const queue=await service.store.readTaskDocumentReadonly(draft.projectId,task.taskId,'PROBE_QUEUE.md');
 if(action.type==='start-run'&&!probeInstructions(queue?.text))return no('Список проб пуст. Советчику нужно подготовить содержательную пробу.');
 const analysisInput=action.type==='start-changes'?await service.store.readTaskJsonReadonly(draft.projectId,task.taskId,`ANALYSIS-${payload.analysisId}.json`):null;
 if(action.type==='start-changes'&&(!analysisInput||analysisInput.analysisId!==payload.analysisId||analysisInput.taskId!==task.taskId||analysisInput.status!=='COMPLETED'||!Array.isArray(analysisInput.pendingChanges)||!analysisInput.pendingChanges.length||analysisIndex?.analyses?.filter(row=>row.analysisId===payload.analysisId).length!==1))return no('Нужен собственный завершённый анализ с конкретными ожидающими правками.');
 const inputs=[];
 for(const runId of payload.runIds||[]){
  const run=await service.store.readTaskJsonReadonly(draft.projectId,task.taskId,`RUN-${runId}.json`);
  if(!run||run.taskId!==task.taskId||run.runId!==runId||!['COMPLETED','PARTIAL','BLOCKED'].includes(run.status))return no('Один из выбранных результатов не завершён или не принадлежит этой задаче.');inputs.push(run);
 }
 invariant(same(state,await service.store.readReadonly(draft.projectId))&&same(chat,await service.store.readTaskJsonReadonly(draft.projectId,task.taskId,'CHAT.json'))&&same(queue,await service.store.readTaskDocumentReadonly(draft.projectId,task.taskId,'PROBE_QUEUE.md'))&&same(runIndex,await service.store.readTaskJsonReadonly(draft.projectId,task.taskId,'RUN_INDEX.json'))&&(!analysisIndex||same(analysisIndex,await service.store.readTaskJsonReadonly(draft.projectId,task.taskId,'ANALYSIS_INDEX.json'))),'CENTER_READ_CHANGED','Обсуждение или материалы менялись во время чтения.');
 if(changeIndex)invariant(same(changeIndex,await service.store.readTaskJsonReadonly(draft.projectId,task.taskId,'CHANGE_INDEX.json'))&&same(analysisInput,await service.store.readTaskJsonReadonly(draft.projectId,task.taskId,`ANALYSIS-${payload.analysisId}.json`)),'CENTER_READ_CHANGED','Анализ или история правок изменились во время чтения.');
 for(const run of inputs)invariant(same(run,await service.store.readTaskJsonReadonly(draft.projectId,task.taskId,`RUN-${run.runId}.json`)),'CENTER_READ_CHANGED','Результат пробы менялся во время чтения.');
 return {available:true,action:'testing-proposed-action',commandId,proposalId:message.messageId,nativeRevision:task.revision,stateHash:hash([task,message,queue,runIndex,analysisIndex,changeIndex,analysisInput,inputs,state.preparation,state.baselineId,state.activeVariantId]),payload,label:action.type==='start-run'?'Выполнить предложенную серию проб в рабочей копии':action.type==='start-analysis'?'Проанализировать выбранные результаты этой задачи':'Выполнить предложенные анализом правки только в рабочей копии'};
}
async function receipt(adapter,draft,step){
 const b=adapter.service.queueAdapter,c=await b.receipts.readCommand(draft.projectId,step.commandId);
 invariant(c?.nativeRef,'ADVISOR_TESTING_ACCEPTANCE_UNCONFIRMED','Native действие не подтвердило приём; оно не повторялось.');
 const r=await b.receipts.readReadonly(draft.projectId,c.nativeRef.operationId),kind=step.payload.type==='start-run'?'probe':step.payload.type==='start-analysis'?'analysis':'changes',fingerprint=hash(['experimental-testing:execute',step.payload.taskId,[step.payload]]);
 invariant(c.schemaVersion===1&&c.projectId===draft.projectId&&c.commandId===step.commandId&&c.ownerId===step.payload.taskId&&c.sourceRoot===draft.settingsSnapshot.sourceRoot&&c.fingerprint===fingerprint&&r&&r.projectId===draft.projectId&&r.sourceRoot===draft.settingsSnapshot.sourceRoot&&r.testingRoot===draft.settingsSnapshot.testingRoot&&r.commandId===step.commandId&&r.commandFingerprint===fingerprint&&r.kind===kind&&r.continuation.taskId===step.payload.taskId&&(step.payload.type!=='start-changes'||r.continuation.analysisId===step.payload.analysisId),'ADVISOR_TESTING_ACCEPTANCE_CONFLICT','Квитанция относится к другому действию Тестирования.');
 await b.read(nativeReference(r));const job=b.find(r);invariant(job,'ADVISOR_TESTING_ACCEPTANCE_UNCONFIRMED','Очередь действия не найдена.');
 return {accepted:true,toolId:'experimental-testing',projectId:draft.projectId,ownerType:'experimental-testing',nativeKind:'testing-task',ownerId:step.payload.taskId,taskId:step.payload.taskId,operationId:r.operationId,queueJobId:job.jobId,...(r.continuation.runId?{runId:r.continuation.runId}:{}),...(r.continuation.analysisId?{analysisId:r.continuation.analysisId}:{}),queueState:job.state,executionState:'read-native-status'};
}
async function advance(adapter,draft,step,{assertCurrent}){
 assertCurrent();invariant(step.action==='testing-proposed-action'&&['start-run','start-analysis','start-changes'].includes(step.payload?.type),'ADVISOR_STEP_UNAVAILABLE','Это действие Тестирования не подключено.');
 const context=await adapter.resolveProject(draft.projectId),b=adapter.service.queueAdapter,saved=await b.receipts.readCommand(draft.projectId,step.commandId);
 if(!saved){const current=await read(adapter,draft);assertCurrent();invariant(current?.available&&same(current,step),'STALE_REVISION','Предложение или условия изменились; прочитайте следующий шаг заново.');}
 await b.executeCommand({channel:'experimental-testing:execute',envelope:{projectId:draft.projectId,commandId:step.commandId,target:{ownerId:step.payload.taskId}},runtime:context,args:[step.payload],assertCurrent,invoke:async()=>{
  const current=await read(adapter,draft,{ownPreparedCommand:step.commandId});assertCurrent();invariant(current?.available&&same(current,step),'STALE_REVISION','Условия изменились перед приёмом действия.');
  const request={projectId:draft.projectId,sourceRoot:context.sourceRoot,taskId:step.payload.taskId,...(step.payload.runIds?{runIds:step.payload.runIds}:{}),...(step.payload.analysisId?{analysisId:step.payload.analysisId}:{})};
  return step.payload.type==='start-run'?adapter.service.startRun(request):step.payload.type==='start-analysis'?adapter.service.startAnalysis(request):adapter.service.startChanges(request);
 }});
 return receipt(adapter,draft,step);
}
module.exports={read,advance};
