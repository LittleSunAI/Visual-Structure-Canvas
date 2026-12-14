"use strict";
const {invariant}=require("./errors");
const {TERMINAL}=require("./tool-queue-store");
const {autotestsReference}=require("./autotests-tool-adapter");

// Controls the existing native run; only a proved terminal continuation creates
// another queue attempt. Its results and unfinished selection stay native.
class AutotestsQueueBoundary{
 constructor({service,queue,coordinator}){Object.assign(this,{service,queue,coordinator});this.continuations=new Map();}
 controlCenterAdapter(options){return require('../project-autotests/center-control').createAdapter({owner:this,...options});}
 find(run){const ref=autotestsReference(run);return this.queue.snapshot().jobs.find(job=>job.projectId===ref.projectId&&job.ownerType===ref.ownerType&&job.ownerId===ref.ownerId&&job.commandId===ref.commandId&&job.nativeRef.operationId===ref.nativeRef.operationId);}
 accept(_context,run){return this.coordinator.accept(autotestsReference(run));}
 readAcceptanceReadonly(_context,run){if(!this.queue.initialized)return {available:false};const job=this.find(run);return {available:true,accepted:Boolean(job),...(job?{jobId:job.jobId,state:job.state}:{})};}
 async assertReleased(_context,run){
  const job=this.find(run);invariant(job&&TERMINAL.has(job.state),"NATIVE_STOP_UNCONFIRMED","Previous native attempt is not terminal.");
  await this.coordinator.refresh(job.jobId);
  invariant(!this.queue.job(job.jobId).resourceLease,"NATIVE_STOP_UNCONFIRMED","Previous native attempt still owns its resource.");
 }
 async control(context,run,command){
  const job=this.find(run)||await this.accept(context,run);
  if(command.type==="stop-now")await this.coordinator.cancel(job.jobId);
  else if(command.type==="resume"&&TERMINAL.has(job.state)){
   await this.coordinator.refresh(job.jobId);
   invariant(!this.queue.job(job.jobId).resourceLease,"NATIVE_STOP_UNCONFIRMED","Previous native attempt still owns its resource.");
   return this.service.requeueSavedRun(context,run.runId,command);
  }else if(command.type==="resume"&&run.status==="QUEUED")await this.accept(context,run);
  else if(command.type==="pause"||command.type==="resume")await this.coordinator.pause({scope:"task",jobId:job.jobId,paused:command.type==="pause"});
  else invariant(false,"AUTOTEST_COMMAND_INVALID","Unsupported native queue control.");
  return this.service.runState(context.projectId,run.runId);
 }
 async controlExecution(context,run,committed){
  const receipt=committed.receipt,ack={accepted:true,receipt,replayed:committed.replayed,nativeConfirmation:'pending'},job=this.find(run);if(!job)return {...ack,error:{code:'EXECUTION_CONTROL_UNAVAILABLE'}};
  const signalledEntry=this.service.ownedEntry(context.projectId,run.runId);
  if(receipt.action==='interrupt'&&run.generalExecutionControl?.commandId===receipt.commandId&&signalledEntry?.run.queueAttemptId===receipt.attemptId&&!signalledEntry.controller.signal.aborted)signalledEntry.controller.abort('user-pause');
  const guard=async()=>{const latest=await this.service.store.runReadonly(context.projectId,run.runId);invariant(latest?.queueAttemptId===run.queueAttemptId&&latest.generalExecutionControl?.commandId===receipt.commandId&&latest.generalExecutionControl?.fingerprint===receipt.fingerprint&&!latest.userStopped&&!latest.stopRequested&&!latest.accountSwitchPending,'EXECUTION_CONTROL_SUPERSEDED','A newer native Autotests intent owns this run.');invariant(!latest.lastError?.nativeEffectUnknown,'NATIVE_STOP_UNCONFIRMED','Native Autotests process stop is unknown.');return latest;};
  try{
   await guard();const entry=this.service.ownedEntry(context.projectId,run.runId);
   // This exact accepted signal runs before any queue control-tail wait. The
   // native runner drains its process tree; it remains resumable PAUSED.
   if(receipt.action==='continue'&&run.executionStopProofRequired){
    if(entry)return ack;
    const observed=await this.coordinator.adapters.get('project-autotests').reconcile(job);if(observed.effectStopped!==true||observed.effectActive||observed.unconfirmed||observed.unknown)return ack;
    run=await this.service.store.commitRun(context.projectId,run.runId,current=>{invariant(current.generalExecutionControl?.commandId===receipt.commandId&&current.queueAttemptId===receipt.attemptId&&!this.service.ownedEntry(context.projectId,run.runId),'EXECUTION_CONTROL_SUPERSEDED','Native Autotests proof changed.');invariant(current.status==='PAUSED'&&!current.currentPath&&!current.userStopped&&!current.stopRequested&&!current.accountSwitchPending,'NATIVE_STOP_UNCONFIRMED','Native Autotests checkpoint is not resumable.');return {...current,executionStopProofRequired:false,pauseRequested:false,userPaused:false};});
   }
   const target={jobId:job.jobId,projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId,attempt:job.attempt,nativeRef:job.nativeRef};
   await this.coordinator.pause({scope:'task',jobId:job.jobId,paused:receipt.action!=='continue',target,beforeCommit:guard,beforeEffect:guard,nativeIntent:{kind:'autotests-general',commandId:receipt.commandId,fingerprint:receipt.fingerprint}});await guard();this.service.emit('changed',{projectId:context.projectId,runId:run.runId,type:'run'});return ack;
  }catch(error){return {...ack,...(error.code==='EXECUTION_CONTROL_SUPERSEDED'?{superseded:true}:{error:{code:error.code||'NATIVE_CONTROL_UNCONFIRMED'}})};}
 }
 settled(context,run){
  const key=JSON.stringify([context.projectId,run.runId]);if(this.continuations.has(key))return;const work=new Promise(r=>setImmediate(r)).then(async()=>{const job=this.find(run);if(job)await this.coordinator.refresh(job.jobId);const current=await this.service.store.runReadonly(context.projectId,run.runId),receipt=current?.generalExecutionControl;if(current?.queueAttemptId!==run.queueAttemptId||receipt?.action!=='continue'||!current.executionStopProofRequired)return;await this.controlExecution(context,current,{receipt,replayed:true});}).catch(cause=>this.service.emit('changed',{projectId:context.projectId,runId:run.runId,error:cause.message})).finally(()=>this.continuations.delete(key));this.continuations.set(key,work);
 }
}
module.exports={AutotestsQueueBoundary};
