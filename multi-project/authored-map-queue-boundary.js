"use strict";
const {AsyncLocalStorage}=require("node:async_hooks"),{invariant}=require("./errors"),{physicalPath}=require("./model-source-permissions");
const TERMINAL=new Set(["completed","cancelled","error"]);
class AuthoredMapQueueBoundary{
 constructor({queue,coordinator,admission,resolveJob}){Object.assign(this,{queue,coordinator,admission,resolveJob});this.nativeScope=new AsyncLocalStorage();this.pending=new Map();this.running=new Map();}
 reference(job,session){return {projectId:job.projectId,ownerType:"implementation-map",ownerId:`implementation-map:${session.sessionId}`,commandId:session.commandId,nativeRef:{sessionId:session.sessionId}};}
 find(job,session){const ref=this.reference(job,session);return this.queue.snapshot().jobs.find(value=>value.projectId===ref.projectId&&value.ownerType===ref.ownerType&&value.commandId===ref.commandId);}
 hasPending(job){return this.queue.snapshot().jobs.some(value=>value.projectId===job.projectId&&value.ownerType==="implementation-map"&&!TERMINAL.has(value.state));}
 isNative(){return Boolean(this.nativeScope.getStore());}
 key(ref){return JSON.stringify([ref.projectId,ref.ownerId,ref.commandId]);}
 claims(job){return [{resourceRoot:physicalPath(job.projectRoot),namespace:"project-baseline",domain:"source",mode:"read",confidence:"exact"},{resourceRoot:physicalPath(job.storeRoot),namespace:"implementation-map",domain:"canvas",mode:"write",confidence:"exact"}];}
 permit(job,sessionId){const scope=this.nativeScope.getStore();invariant(scope?.job===job&&scope.ref.nativeRef.sessionId===sessionId,"CYCLE_LEASE_REQUIRED","Code capsule dispatch requires its original cycle.");return scope.permit;}
 async read(ref){
  const job=await this.resolveJob(ref.projectId),session=await job.read(),binding=session?.queueInvocation;
  invariant(session?.sessionId===ref.nativeRef.sessionId&&session.commandId===ref.commandId&&ref.ownerId===`implementation-map:${session.sessionId}`&&binding?.projectId===ref.projectId&&binding.sourceRoot===physicalPath(job.projectRoot)&&binding.storeRoot===physicalPath(job.storeRoot),"TARGET_MISMATCH","Saved code capsule scope changed.");return {job,session};
 }
 schedule(job,session,invoke){
  let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});
  promise.accepted=(async()=>{
   const current=session.queueInvocation;
   if(current)invariant(current.projectId===job.projectId&&current.sourceRoot===physicalPath(job.projectRoot)&&current.storeRoot===physicalPath(job.storeRoot),"TARGET_MISMATCH","Code capsule continuation changed its roots.");
   session.queueInvocation={...current,projectId:job.projectId,sourceRoot:physicalPath(job.projectRoot),storeRoot:physicalPath(job.storeRoot),nativeStartAcknowledged:current?.nativeStartAcknowledged||false,callbackReturned:current?.callbackReturned||false};await job.write(session);
   const ref=this.reference(job,session),key=this.key(ref);
   invariant(!this.pending.has(key),"QUEUE_NATIVE_OWNER_BUSY","Code capsule invocation is already queued.");this.pending.set(key,{invoke,resolve,reject});return this.coordinator.accept(ref);
  })();promise.accepted.catch(reject);return promise;
 }
 adapter(){return {describe:async ref=>{const {job,session}=await this.read(ref);return {...ref,exists:true,ready:!session.queueInvocation.cancelRequested,requiresModel:true,claims:this.claims(job)};},start:(ref,permit)=>this.start(ref,permit),control:(ref,command)=>this.control(ref,command),reconcile:ref=>this.reconcile(ref)};}
 async start(ref,permit,{acknowledgeStart=false}={}){
  const {job,session}=await this.read(ref),key=this.key(ref),pending=this.pending.get(key);invariant(!this.running.has(key),"QUEUE_NATIVE_OWNER_BUSY","Code capsule cycle is already active.");permit.validate(this.claims(job),{requiresModel:false});
  let acceptStart,rejectStart;const accepted=new Promise((resolve,reject)=>{acceptStart=resolve;rejectStart=reject;});accepted.catch(()=>{});
  const work=(async()=>{session.queueInvocation.callbackReturned=false;session.queueInvocation.nativeStartAcknowledged=true;await job.write(session);let result,error;
   try{result=await this.nativeScope.run({job,ref,permit},async()=>{if(pending){const completion=pending.invoke(permit,session);acceptStart();return completion;}result=await job.resume(session.sessionId);acceptStart();await job.completion;return result;});}
   catch(cause){error=cause;rejectStart(cause);}
   finally{const saved=await job.read();if(saved?.sessionId===session.sessionId&&!job.pendingFinalState){saved.queueInvocation={...saved.queueInvocation,callbackReturned:true};await job.write(saved);}}
   if(error)pending?.reject(error);else pending?.resolve(result);return result;
  })();this.running.set(key,work);
  if(acknowledgeStart){
   // A control ACK confirms native start, not completion of the whole cycle.
   // Keep the same work/lease tracked so a later pause can enter this owner.
   void work.finally(()=>{if(this.running.get(key)===work)this.running.delete(key);this.pending.delete(key);})
    .then(()=>this.coordinator.refresh(this.find(job,session).jobId),()=>this.coordinator.refresh(this.find(job,session).jobId)).catch(()=>{});
   await Promise.race([accepted,work.then(()=>{throw Object.assign(Error("Native start was not acknowledged."),{code:"NATIVE_START_UNCONFIRMED"});})]);
   return {accepted:true};
  }
  try{return await work;}finally{if(this.running.get(key)===work)this.running.delete(key);this.pending.delete(key);}
 }
 async reconcile(ref){
  const {job,session}=await this.read(ref),active=Boolean(job.active||this.running.has(this.key(ref))),base={...ref,notStarted:!session.queueInvocation.nativeStartAcknowledged&&!active};
  if(active||job.pendingFinalState)return {...base,effectActive:active,effectStopped:false};
  const calls=Object.values(session.runState?.authoringJournal?.calls||{}),matcher=[session.runState?.matcherPending,session.runState?.matcherRepairPending,session.runState?.matcherClarificationPending].filter(Boolean),pending=[...calls.filter(value=>value.status==="pending"&&value.dispatchState!=="queued"),...matcher.filter(value=>value.dispatchState!=="queued")];
  for(const saved of pending){
   if(!saved.threadId||!saved.turnId)return {...base,effectStopped:false,unconfirmed:true};
   const exact=await job.chatService.readManagedTurnCheckpoint?.(saved.threadId,saved.turnId).catch(()=>null);
   if(!exact?.terminal||exact.threadId!==saved.threadId||exact.turnId!==saved.turnId)return {...base,effectStopped:false,unconfirmed:true};
  }
  const owner=`implementation-map:${session.sessionId}`,requests=this.admission.snapshot().requests.filter(value=>value.projectId===ref.projectId&&value.ownerType==="auxiliary"&&value.ownerId===owner&&["running","pausing","unconfirmed"].includes(value.status));
  for(const request of requests){const native=request.nativeEffect||request.nativeDispatch;if(!native?.threadId||!native?.turnId)return {...base,effectStopped:false,unconfirmed:true};const exact=await job.chatService.readManagedTurnCheckpoint?.(native.threadId,native.turnId).catch(()=>null);if(!exact?.terminal||exact.threadId!==native.threadId||exact.turnId!==native.turnId)return {...base,effectStopped:false,unconfirmed:true};await this.admission.reconcileNativeTurn({projectId:ref.projectId,ownerType:request.ownerType,ownerId:owner,commandId:request.idempotencyKey,threadId:native.threadId,turnId:native.turnId,status:exact.status});}
  if(this.admission.snapshot().requests.some(value=>value.projectId===ref.projectId&&value.ownerType==="auxiliary"&&value.ownerId===owner&&["running","pausing","unconfirmed"].includes(value.status)))return {...base,effectStopped:false,unconfirmed:true};
  if(!session.queueInvocation.callbackReturned&&!base.notStarted)return {...base,effectStopped:false,unconfirmed:true};
  if(session.status==="SUCCEEDED")return {...base,terminal:true,state:"completed",effectStopped:true};
  if(session.queueInvocation.cancelRequested)return {...base,terminal:true,state:"cancelled",effectStopped:true};
  if(base.notStarted)return {...base,effectStopped:true};
  return {...base,effectStopped:true,resumeSafe:true,resumeRequired:session.status==="WAITING"};
 }
 async controlJob(job,sessionId,action){
  if(this.isNative())return null;const session=await job.read();if(session?.sessionId!==sessionId)return null;const queued=this.find(job,session);if(!queued||TERMINAL.has(queued.state))return null;
  if(action==="cancel")await this.coordinator.cancel(queued.jobId);else {if(action==="pause"&&queued.state==="waiting")await this.nativeScope.run({control:true},()=>job.stopRun(sessionId,"PAUSED"));await this.coordinator.pause({scope:"task",jobId:queued.jobId,paused:action==="pause"});}return {accepted:true};
 }
 async control(ref,command){
  const {job,session}=await this.read(ref),key=this.key(ref);
  if(command.action==="resume"){
   const proof=await this.reconcile(ref);invariant(proof.notStarted||proof.effectStopped&&proof.resumeSafe,"NATIVE_STOP_UNCONFIRMED","Code capsule resume requires exact stop evidence.");
   if(proof.notStarted)return;const queued=this.find(job,session);return this.start(ref,{validate:(claims,options)=>this.coordinator.validateCycle(queued.jobId,claims,options)},{acknowledgeStart:true});
  }
  invariant(["pause","cancel"].includes(command.action),"INVALID_QUEUE_CONTROL","Unknown code capsule control.");
  const before=await this.reconcile(ref);
  if(command.action==="cancel"){session.queueInvocation.cancelRequested=true;if(job.active)job.active.session.queueInvocation.cancelRequested=true;await job.write(session);}
  await this.nativeScope.run({control:true},()=>job.stopRun(session.sessionId,command.action==="cancel"?"STOPPED":"PAUSED"));
  if(this.running.has(key))await this.running.get(key).catch(()=>{});
  else if(before.notStarted){const saved=await job.read();saved.queueInvocation.callbackReturned=true;await job.write(saved);}
  if(command.action==="cancel"){this.pending.get(key)?.reject(Object.assign(Error("Code capsule job cancelled."),{code:"CANCELLED"}));this.pending.delete(key);}
 }
 async adopt(projectId){const job=await this.resolveJob(projectId),session=await job.read();if(!session?.queueInvocation)return;await this.coordinator.accept(this.reference(job,session));}
}
module.exports={AuthoredMapQueueBoundary};
