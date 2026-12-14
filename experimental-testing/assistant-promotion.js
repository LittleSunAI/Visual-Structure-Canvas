'use strict';
// Explicit, separate native preparation and application. No automatic promotion
// from a probe/analysis result, and no raw project writes by the coordinator.
const {isDeepStrictEqual:same}=require('node:util'),crypto=require('node:crypto');
const {invariant}=require('../multi-project/errors'),{physicalPath}=require('../multi-project/model-source-permissions'),{nativeReference}=require('../multi-project/experimental-queue-boundary');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'),id=value=>typeof value==='string'&&/^[-A-Za-z0-9_]{1,150}$/u.test(value);
async function capture(adapter,projectId,payload){
 const c=await adapter.capture(projectId),service=adapter.service,task=c.state?.tasks.find(t=>t.taskId===payload.taskId);
 invariant(service.promotionService&&service.queueAdapter&&c.basis.status==='READY'&&task&&!task.archivedAt&&!task.assistantInitializationPending&&!task.pendingJournalId&&task.fileRecovery?.status!=='RECOVERY_REQUIRED'&&['DISCUSSION','RESULTS_READY','READY_TO_APPLY'].includes(task.status),'ADVISOR_TESTING_TASK_UNAVAILABLE','Нужна готовая собственная задача без незавершённого восстановления.');
 const name=payload.type==='prepare-promotion'?`RUN-${payload.runId}.json`:`APPLICATION-CANDIDATE-${payload.candidateId}.json`,document=await service.store.readTaskJsonReadonly(projectId,payload.taskId,name),indexName=payload.type==='prepare-promotion'?'RUN_INDEX.json':'APPLICATION_INDEX.json',index=await service.store.readTaskJsonReadonly(projectId,payload.taskId,indexName);
 if(payload.type==='prepare-promotion')invariant(document?.taskId===task.taskId&&document.runId===payload.runId&&['COMPLETED','PARTIAL'].includes(document.status)&&id(document.outputVariantId)&&index?.runs?.filter(r=>r.runId===payload.runId).length===1,'ADVISOR_TESTING_PROMOTION_UNAVAILABLE','Подготовка применения требует конкретного завершённого запуска с сохранённым вариантом.');
 else invariant(document?.taskId===task.taskId&&document.candidateId===payload.candidateId&&document.status==='READY_TO_APPLY'&&document.revision===payload.candidateRevision&&Array.isArray(document.diff)&&document.diff.length>0&&index?.candidates?.filter(r=>r.candidateId===payload.candidateId).length===1,'ADVISOR_TESTING_PROMOTION_UNAVAILABLE','Для применения нужен точный готовый непустой кандидат и его текущая редакция.');
 invariant(same(c.state,await service.store.readReadonly(projectId))&&same(document,await service.store.readTaskJsonReadonly(projectId,payload.taskId,name))&&same(index,await service.store.readTaskJsonReadonly(projectId,payload.taskId,indexName)),'CENTER_READ_CHANGED','Результат или кандидат применения изменился во время чтения.');
 return {entry:'promotion',action:payload.type,payload,sourceRoot:c.sourceRoot,testingRoot:c.testingRoot,basis:c.basis,taskHash:hash(task),inputHash:hash([document,index]),selectedSettingsHash:hash(task.settings),...(payload.type==='confirm-promotion'?{selectedFiles:document.diff.map(f=>({path:f.path,type:f.type,beforeHash:f.beforeHash,afterHash:f.afterHash}))}:{})};
}
async function prepare(adapter,{projectId,settingsOverride:s}){
 const preparing=s.action==='prepare-promotion',keys=preparing?['action','taskId','runId']:['action','taskId','candidateId','candidateRevision'];
 invariant(['prepare-promotion','confirm-promotion'].includes(s.action)&&Object.keys(s).every(k=>keys.includes(k))&&keys.filter(k=>k!=='candidateRevision').every(k=>id(s[k]))&&(preparing||Number.isSafeInteger(s.candidateRevision)&&s.candidateRevision>0),'ADVISOR_TESTING_SETTINGS_INVALID','Выберите задачу и завершённый запуск для подготовки либо готового кандидата с его редакцией для отдельного применения.');
 const payload={type:s.action,taskId:s.taskId,...(preparing?{runId:s.runId}:{candidateId:s.candidateId,candidateRevision:s.candidateRevision})};
 return {settingsSnapshot:await capture(adapter,projectId,payload)};
}
async function receipt(adapter,draft,commandId){
 const s=draft.settingsSnapshot,b=adapter.service.queueAdapter,c=await b.receipts.readCommand(draft.projectId,commandId);if(!c?.nativeRef)return null;
 const r=await b.receipts.readReadonly(draft.projectId,c.nativeRef.operationId),fingerprint=hash(['experimental-testing:execute',s.payload.taskId,[s.payload]]),kind=s.action==='prepare-promotion'?'promotion-prepare':'promotion-confirm';
 invariant(c.projectId===draft.projectId&&c.commandId===commandId&&c.ownerId===s.payload.taskId&&c.sourceRoot===s.sourceRoot&&c.fingerprint===fingerprint&&r?.projectId===draft.projectId&&r.kind===kind&&r.sourceRoot===s.sourceRoot&&r.testingRoot===s.testingRoot&&r.commandId===commandId&&r.commandFingerprint===fingerprint&&r.continuation.taskId===s.payload.taskId&&(s.action==='prepare-promotion'?r.continuation.runId===s.payload.runId:r.continuation.candidateId===s.payload.candidateId&&r.continuation.candidateRevision===s.payload.candidateRevision),'ADVISOR_TESTING_ACCEPTANCE_CONFLICT','Квитанция применения не совпадает с точным поручением.');
 await b.read(nativeReference(r));const job=b.find(r);invariant(job,'ADVISOR_TESTING_ACCEPTANCE_UNCONFIRMED','Очередь применения не подтвердила приём.');
 return {accepted:true,toolId:'experimental-testing',projectId:draft.projectId,ownerType:'experimental-testing',nativeKind:'testing-task',ownerId:s.payload.taskId,taskId:s.payload.taskId,operationId:r.operationId,queueJobId:job.jobId,queueState:job.state,executionState:'read-native-status',...(s.payload.candidateId?{candidateId:s.payload.candidateId}:{})};
}
async function reconcile(adapter,draft,{assertCurrent,create=false}){
 const s=draft.settingsSnapshot,context=await adapter.resolveProject(draft.projectId),b=adapter.service.queueAdapter,commandId='assistant-promotion-'+hash(draft.id).slice(0,40);assertCurrent();
 invariant(physicalPath(context.sourceRoot)===s.sourceRoot&&physicalPath(adapter.service.store.paths(draft.projectId).root)===s.testingRoot,'TARGET_MISMATCH','Применение относится к другому проекту.');
 const accepted=await receipt(adapter,draft,commandId);if(accepted){assertCurrent();return accepted;}
 const command=await b.receipts.readCommand(draft.projectId,commandId);if(!create&&!command)return {notAccepted:true,effectAbsent:true};
 if(!command)invariant(same(s,await capture(adapter,draft.projectId,s.payload)),'STALE_REVISION','Кандидат или задача изменились до приёма.');
 await b.executeCommand({channel:'experimental-testing:execute',envelope:{projectId:draft.projectId,commandId,target:{ownerId:s.payload.taskId}},runtime:context,args:[s.payload],assertCurrent,invoke:async()=>{
  invariant(same(s,await capture(adapter,draft.projectId,s.payload)),'STALE_REVISION','Основание применения изменилось перед native приёмом.');assertCurrent();
  const request={...s.payload,projectId:draft.projectId,sourceRoot:context.sourceRoot};return s.action==='prepare-promotion'?adapter.service.preparePromotion(request):adapter.service.confirmPromotion(request);
 }});
 const result=await receipt(adapter,draft,commandId);invariant(result,'ADVISOR_TESTING_ACCEPTANCE_UNCONFIRMED','Приём применения не подтверждён; повтор вслепую не выполнялся.');assertCurrent();return result;
}
module.exports={prepare,reconcile,capture};
