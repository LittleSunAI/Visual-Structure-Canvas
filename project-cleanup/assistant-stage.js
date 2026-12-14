"use strict";
const crypto=require('node:crypto'),{physicalPath}=require('../multi-project/model-source-permissions');
const hash=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex'),fail=(code,message)=>Object.assign(Error(message),{code}),terminal=new Set(['completed','cancelled','error']);
function unheld(state){return !state.pauseRequested&&!state.stopRequested&&!state.accountSwitchPending&&!state.executionStopProofRequired&&!state.lastError?.nativeEffectUnknown;}
function reference(receipt){return {projectId:receipt.projectId,ownerType:'project-cleanup',ownerId:receipt.sessionId,commandId:receipt.commandId,nativeRef:{sessionId:receipt.sessionId,operationId:receipt.operationId}};}
async function readStep(service,projectId,sessionId){
 const state=await service.store.readStateReadonly(projectId,sessionId,{maxBytes:4*1024*1024}),boundary=service.queueAdapter;if(!state||!boundary)return {available:false,reason:'Native сессия очистки недоступна.'};
 if(!unheld(state)||service.active.has(String(projectId)))return {available:false,reason:'Есть ручная пауза, активное выполнение или неподтверждённый эффект; переход не заменяет resume.'};
 const saved=state.assistantReviewContinuation;
 if(saved&&!await boundary.receipts.readReadonly(projectId,saved.commandId,{maxBytes:256*1024})&&boundary.queue.snapshot().jobs.some(j=>j.projectId===projectId&&j.ownerType==='project-cleanup'&&j.nativeRef?.operationId===saved.commandId))return {available:false,reason:'Исходная квитанция продолжения отсутствует при сохранённой очереди; восстановление требует сверки.'};
 if(saved){const receipt=await boundary.receipts.readReadonly(projectId,saved.commandId,{maxBytes:256*1024}),job=receipt&&boundary.find(receipt);if(receipt&&(job||terminal.has(receipt.state)))return {available:false,accepted:true,operationId:receipt.operationId,reason:'Продолжение уже принято native очередью.'};if(receipt&&!(receipt.state==='accepted'&&receipt.effectStopped===true&&!receipt.pauseRequested&&!receipt.cancelRequested))return {available:false,reason:'Исход native продолжения не подтверждён.'};if(state.status==='PLANNING'&&state.phase==='planning'&&(state.revision===saved.stageRevision||state.revision===saved.stageRevision+1&&state.queueInvocation?.operationId===saved.commandId))return {available:true,action:'cleanup-after-review',commandId:saved.commandId,nativeRevision:saved.sourceRevision,stateHash:saved.sourceHash,label:'Восстановить подтверждение того же продолжения после анализа'};return {available:false,reason:'Прежний переход требует сверки native состояния.'};}
 if(state.status!=='REVIEWING')return {available:false,reason:'Очистка сейчас не ожидает продолжения после анализа.'};
 const operationId=state.queueInvocation?.operationId,receipt=operationId&&await boundary.receipts.readReadonly(projectId,operationId,{maxBytes:256*1024}),job=receipt&&boundary.find(receipt);
 if(!receipt||receipt.sessionId!==sessionId||receipt.state!=='completed'||receipt.effectStopped!==true||!job||job.state!=='completed'||job.manualPaused||job.stopRequested)return {available:false,reason:'Завершение прежнего native цикла или его ручные ограничения ещё не подтверждены.'};
 return {available:true,action:'cleanup-after-review',nativeRevision:state.revision,stateHash:hash(state),label:'Продолжить эту Очистку после анализа: штатное планирование и проверки'};
}
async function advance(service,request,{commandId,fingerprint,sourceHash,assertCurrent},launch){
 if(!/^assistant-stage-[a-f0-9]{40}$/u.test(commandId||'')||typeof fingerprint!=='string'||typeof assertCurrent!=='function')throw fail('CLEANUP_STAGE_INVALID','Продолжение требует адрес и доверенную проверку полномочий.');
 assertCurrent();const {projectId,sessionId}=request,boundary=service.queueAdapter;let state=await service.store.readStateReadonly(projectId,sessionId,{maxBytes:4*1024*1024});
 if(!state||!boundary||physicalPath(state.projectRoot)!==physicalPath(request.projectRoot)||physicalPath(state.targetRoot)!==physicalPath(request.targetRoot))throw fail('TARGET_MISMATCH','Корни продолжения очистки изменились.');
 let saved=state.assistantReviewContinuation;
 if(saved){if(saved.commandId!==commandId||saved.fingerprint!==fingerprint||saved.sourceHash!==sourceHash||saved.sourceRevision!==request.expectedRevision)throw fail('CLEANUP_STAGE_CONFLICT','Native продолжение относится к другой границе.');}
 else{
  const current=await readStep(service,projectId,sessionId);assertCurrent();if(!current.available||current.nativeRevision!==request.expectedRevision||current.stateHash!==sourceHash)throw fail('STALE_REVISION','Граница очистки изменилась; прочитайте её заново.');
  state=await service.store.writeState(projectId,sessionId,draft=>{if(draft.status!=='REVIEWING'||!unheld(draft)||hash(draft)!==sourceHash)throw fail('STALE_REVISION','Очистка изменилась перед переходом.');draft.status='PLANNING';draft.phase='planning';draft.assistantReviewContinuation={commandId,fingerprint,sourceHash,sourceRevision:request.expectedRevision,stageRevision:request.expectedRevision+1};},{expectedRevision:request.expectedRevision,assertCurrent});saved=state.assistantReviewContinuation;
 }
 const receipt=await boundary.receipts.readReadonly(projectId,commandId,{maxBytes:256*1024});assertCurrent();
 if(receipt){
  if(receipt.projectId!==projectId||receipt.sessionId!==sessionId||receipt.operationId!==commandId||receipt.commandId!==commandId||receipt.commandFingerprint!==fingerprint||receipt.startPhase!=='planning')throw fail('CLEANUP_STAGE_CONFLICT','Квитанция продолжения относится к другому native циклу.');
  let job=boundary.find(receipt);if(!job&&!terminal.has(receipt.state)){if(receipt.state!=='accepted'||receipt.effectStopped!==true||receipt.pauseRequested||receipt.cancelRequested)throw fail('CLEANUP_STAGE_UNCONFIRMED','Исход продолжения неизвестен; повторного запуска не было.');await boundary.coordinator.accept(reference(receipt),{assertCurrent});job=boundary.find(receipt);}return {accepted:true,operationId:commandId,sessionId,queueJobId:job?.jobId||null,reconciled:true};
 }
 if(boundary.queue.snapshot().jobs.some(j=>j.projectId===projectId&&j.ownerType==='project-cleanup'&&j.nativeRef?.operationId===commandId))throw fail('CLEANUP_STAGE_UNCONFIRMED','Исходная квитанция отсутствует при сохранённой очереди; продолжение не повторялось.');
 if(state.status!=='PLANNING'||state.phase!=='planning'||!unheld(state)||!(state.revision===saved.stageRevision||state.revision===saved.stageRevision+1&&state.queueInvocation?.operationId===commandId))throw fail('CLEANUP_STAGE_UNCONFIRMED','После приёма перехода native состояние изменилось; его не перезапускали.');
 await launch({projectId,projectRoot:request.projectRoot,targetRoot:request.targetRoot,sessionId,startPhase:'planning',initialOperationId:commandId,assistantCreation:{commandId,fingerprint},assertCurrent});
 const accepted=await boundary.receipts.readReadonly(projectId,commandId,{maxBytes:256*1024}),job=accepted&&boundary.find(accepted);if(!accepted||!job)throw fail('CLEANUP_STAGE_UNCONFIRMED','Очередь не подтвердила продолжение.');return {accepted:true,operationId:commandId,sessionId,queueJobId:job.jobId};
}
module.exports={readStep,advance,hash};
