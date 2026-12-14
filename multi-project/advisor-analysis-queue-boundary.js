"use strict";
const {failureState}=require("../advisor/turn-state");
const {AsyncLocalStorage}=require("node:async_hooks"),{randomUUID}=require("node:crypto"),{invariant}=require("./errors"),{physicalPath}=require("./model-source-permissions"),{TERMINAL}=require("./tool-queue-store");

// The native assignment owns its instructions, question protocol and result.
// A direct assignment retains its source grant between turns/questions; the
// shared queue holds only its stable ID and command, never another phase plan.
class AdvisorAnalysisQueueBoundary{
 constructor({queue,coordinator,admission,runtimeFor}){Object.assign(this,{queue,coordinator,admission,runtimeFor});this.scope=new AsyncLocalStorage();this.pending=new Map();this.running=new Map();}
 isNative(){return Boolean(this.scope.getStore());}
 ref(entry){return {projectId:entry.projectId||"global-advisor",ownerType:"advisor-analysis",ownerId:`advisor-analysis:${entry.id}`,commandId:entry.queueInvocation.commandId,nativeRef:{invocationId:entry.id}};}
 key(ref){return JSON.stringify([ref.projectId,ref.ownerId,ref.commandId]);}
 find(ref){return this.queue.snapshot().jobs.find(job=>job.projectId===ref.projectId&&job.ownerType===ref.ownerType&&job.ownerId===ref.ownerId&&job.commandId===ref.commandId);}
 claims(entry){const root=entry.diagnosticSource?entry.readRoot:entry.projectRoot;return [...(root?[{resourceRoot:physicalPath(root),namespace:"project-baseline",domain:"source",mode:entry.mode==="direct"?"write":"read",confidence:"exact"}]:[]),{resourceRoot:physicalPath(this.runtimeFor().dataRoot),namespace:`document:advisor/${entry.workItemId||entry.id}`,domain:"documents",mode:"write",confidence:"exact"}];}
 async read(ref){const runtime=this.runtimeFor(),entry=await runtime.analysis.entry(ref.nativeRef.invocationId),binding=entry.queueInvocation;invariant((entry.projectId||"global-advisor")===ref.projectId&&ref.ownerId===`advisor-analysis:${entry.id}`&&binding?.commandId===ref.commandId&&binding.sourceRoot===(entry.projectRoot?physicalPath(entry.projectRoot):null)&&binding.storeRoot===physicalPath(runtime.dataRoot),"TARGET_MISMATCH","Advisor assignment changed its native scope.");return {runtime,entry,binding};}
 permit(entry){const value=this.scope.getStore();invariant(value?.ref.projectId===(entry.projectId||"global-advisor")&&value.ref.nativeRef.invocationId===entry.id,"CYCLE_LEASE_REQUIRED","Analyst turn needs its original assignment grant.");return value.permit;}
 async dispatching(entry){if(!entry.queueInvocation)return;this.permit(entry).validate(this.claims(entry),{requiresModel:true});const runtime=this.runtimeFor();await runtime.analysis.save({...await runtime.analysis.entry(entry.id),queueInvocation:{...(await runtime.analysis.entry(entry.id)).queueInvocation,rpcAttempted:true}});}
 async launch(service,entry,text,options){
  const old=entry.queueInvocation&&this.find(this.ref(entry));invariant(!old||!this.pending.has(this.key(old)),"QUEUE_NATIVE_OWNER_BUSY","Assignment already has a pending native turn.");
  if(old&&!TERMINAL.has(old.state)){const proof=await this.reconcile(old);invariant(proof.effectStopped===true&&proof.resumeSafe===true||proof.notStarted,"ADVISOR_ANALYSIS_UNCONFIRMED","Previous assignment effect is not stopped.");}
  const binding=old&&!TERMINAL.has(old.state)?entry.queueInvocation:{commandId:randomUUID(),sourceRoot:entry.projectRoot?physicalPath(entry.projectRoot):null,storeRoot:physicalPath(service.runtime.dataRoot),nativeStartAcknowledged:false,callbackReturned:false,rpcAttempted:false,cancelRequested:false};
  entry=await service.save({...await service.entry(entry.id),queueInvocation:{...binding,pending:{text,newThread:Boolean(options.newThread)},resumeRequested:false}});const ref=this.ref(entry),key=this.key(ref);let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});this.pending.set(key,{resolve,reject});
  try{if(!old||TERMINAL.has(old.state))await this.coordinator.accept(ref);else await this.coordinator.pause({scope:"task",jobId:old.jobId,paused:false});}catch(error){this.pending.delete(key);reject(error);throw error;}
  // Model callers must release their slot before the worker can acquire one.
  // Legacy UI callers may still await the actual start without holding a model.
  return options.acceptOnly?service.entry(entry.id):promise;
 }
 async appendPending(service,id,text,originSessionId){
  let appended=false;
  await service.runtime.documents.store("assignments").update(null,document=>{
   const entry=document.entries.find(value=>value.id===id&&value.kind==="advisor-analysis"),binding=entry?.queueInvocation;
   if(!binding?.pending||binding.nativeStartAcknowledged||binding.cancelRequested)return document;
   const combined=binding.pending.text+"\n\nУточнение поручения:\n"+text;
   invariant(combined.length<=60000,"ADVISOR_QUEUE_FULL","Queued assignment context is full; retain the next message in its queue.");
   binding.pending={...binding.pending,text:combined};if(originSessionId)entry.originSessionId=originSessionId;appended=true;return document;
  });return appended;
 }
 adapter(){return {describe:async ref=>{const {entry,binding}=await this.read(ref);return {...ref,exists:true,requiresModel:true,ready:!binding.cancelRequested&&Boolean(binding.pending||binding.resumeRequested||!binding.nativeStartAcknowledged),claims:this.claims(entry)};},start:(ref,permit)=>this.start(ref,permit),control:(ref,command)=>this.control(ref,command),reconcile:ref=>this.reconcile(ref)};}
 start(ref,permit){
  invariant(ref.ownerId===`advisor-analysis:${ref.nativeRef.invocationId}`,"TARGET_MISMATCH","Assignment start changed its native ID.");const key=this.key(ref);if(this.running.has(key))return this.running.get(key);
  const work=this.startNative(ref,permit).finally(()=>{this.running.delete(key);this.pending.delete(key);});this.running.set(key,work);return work;
 }
 async startNative(ref,permit){
  const {runtime,entry,binding}=await this.read(ref),key=this.key(ref),pending=this.pending.get(key);permit.validate(this.claims(entry),{requiresModel:false});
  const work=this.scope.run({ref,permit},async()=>{
   let result,error,request;
   await runtime.documents.store("assignments").update(null,document=>{
    const current=document.entries.find(value=>value.id===entry.id&&value.kind==="advisor-analysis");
    invariant(current?.queueInvocation?.commandId===ref.commandId&&!current.queueInvocation.cancelRequested,"TARGET_MISMATCH","Assignment changed before dispatch.");
    request=current.queueInvocation.pending||{text:"Продолжай прежнее поручение в этом чате с последней подтверждённой точки.",newThread:!current.threadId};
    current.queueInvocation={...current.queueInvocation,nativeStartAcknowledged:true,callbackReturned:false};return document;
   });
   try{
    const latest=await runtime.analysis.save({...await runtime.analysis.entry(entry.id),turnId:null,state:"preparing",queueInvocation:{...(await runtime.analysis.entry(entry.id)).queueInvocation,rpcAttempted:false,resumeRequested:false}});
    result=await runtime.analysis.launchNative(latest,request.text,{newThread:request.newThread});pending?.resolve(result);
    const active=runtime.analysis.active.get(entry.id);if(active)await active.completion;
   }catch(cause){error=cause;pending?.reject(cause);const latest=await runtime.analysis.entry(entry.id);await runtime.analysis.updateTurn(entry.id,latest.threadId,latest.turnId,current=>({...current,state:failureState(cause),error:String(cause.message),queueInvocation:{...current.queueInvocation,...(cause.nativeNotDispatched?{rpcAttempted:false}:{})}}));}
   const latest=await runtime.analysis.entry(entry.id);await runtime.analysis.updateTurn(entry.id,latest.threadId,latest.turnId,current=>({...current,queueInvocation:{...current.queueInvocation,pending:!current.queueInvocation.rpcAttempted&&current.state==="paused"?{...request,newThread:request.newThread&&!current.threadId}:null,callbackReturned:true,...(["completed","waiting","needs-continuation"].includes(current.state)?{resumeRequested:false}:{})}}));return {result,error};
  });return work;
 }
 async reconcile(ref){
  let {runtime,entry,binding}=await this.read(ref);const key=this.key(ref),base={...ref,notStarted:!binding.nativeStartAcknowledged&&!this.running.has(key)};
  if(this.running.has(key)||runtime.analysis.active.has(entry.id))return {...base,effectActive:true,effectStopped:false};
  if(binding.rpcAttempted){
   if(!entry.threadId||!entry.turnId)return {...base,effectStopped:false,unconfirmed:true};
   await runtime.connectionService.ensureAuthenticated();
   await runtime.analysis.read(entry.id);entry=await runtime.analysis.entry(entry.id);
   const rpc=runtime.connectionService.getRpc(),response=await rpc.request("thread/read",{threadId:entry.threadId,includeTurns:true}),turn=response.thread?.id===entry.threadId?response.thread.turns?.find(value=>value.id===entry.turnId):null;
   if(!["completed","interrupted","failed"].includes(turn?.status))return {...base,effectStopped:false,unconfirmed:true};
   await runtime.reconcileModelTurn?.({projectId:ref.projectId,ownerType:"auxiliary",ownerId:ref.ownerId,commandId:entry.admissionCommandId,threadId:entry.threadId,turnId:entry.turnId,status:turn.status});
   if(binding.legacyCheckpoint&&!entry.admissionCommandId)for(const request of this.admission.snapshot().requests.filter(value=>value.projectId===ref.projectId&&value.ownerType==="auxiliary"&&value.ownerId===ref.ownerId&&value.status==="unconfirmed"&&value.nativeEffect?.threadId===entry.threadId&&value.nativeEffect?.turnId===entry.turnId))await this.admission.reconcileNativeTurn({projectId:ref.projectId,ownerType:request.ownerType,ownerId:ref.ownerId,commandId:request.idempotencyKey,threadId:entry.threadId,turnId:entry.turnId,status:turn.status});
  }
  if(this.admission.snapshot().requests.some(request=>request.projectId===ref.projectId&&request.ownerType==="auxiliary"&&request.ownerId===ref.ownerId&&["running","pausing","unconfirmed"].includes(request.status)))return {...base,effectStopped:false,unconfirmed:true};
  if(binding.cancelRequested){await runtime.analysis.save({...entry,state:"cancelled"});return {...base,terminal:true,state:"cancelled",effectStopped:true};}
  if(base.notStarted)return {...base,effectStopped:true};
  if(!binding.callbackReturned&&!binding.rpcAttempted)return {...base,effectStopped:false,unconfirmed:true};
  if(entry.state==="completed")return {...base,terminal:true,state:"completed",effectStopped:true};
  if(entry.mode!=="direct"&&entry.state==="failed")return {...base,terminal:true,state:"error",effectStopped:true};
  return {...base,effectStopped:true,resumeSafe:true,resumeRequired:Boolean(binding.resumeRequested||binding.pending)};
 }
 async control(ref,command){
  const {runtime,entry,binding}=await this.read(ref),key=this.key(ref);
  if(command.action==="resume"){const proof=await this.reconcile(ref);if(proof.notStarted)return;if(!proof.resumeRequired)return;invariant(proof.effectStopped&&proof.resumeSafe,"NATIVE_STOP_UNCONFIRMED","Assignment continuation needs exact terminal evidence.");const job=this.find(ref);void this.start(ref,{validate:(claims,options)=>this.coordinator.validateCycle(job.jobId,claims,options)}).then(()=>this.coordinator.refresh(job.jobId)).catch(()=>{});return {requested:true};}
  invariant(["pause","cancel"].includes(command.action),"INVALID_QUEUE_CONTROL","Unknown assignment control.");await runtime.analysis.save({...entry,queueInvocation:{...binding,cancelRequested:command.action==="cancel"||binding.cancelRequested,resumeRequested:command.action==="pause"&&!binding.cancelRequested&&Boolean(binding.pending||runtime.analysis.active.has(entry.id)||this.running.has(key))}});
  runtime.analysis.abortPending(entry.id);const active=runtime.analysis.active.get(entry.id);if(active)await active.rpc.request("turn/interrupt",{threadId:active.threadId,turnId:active.turnId});else if(binding.rpcAttempted&&entry.threadId&&entry.turnId){await runtime.connectionService.ensureAuthenticated();await runtime.connectionService.getRpc().request("turn/interrupt",{threadId:entry.threadId,turnId:entry.turnId});}
  if(!binding.nativeStartAcknowledged){this.pending.get(key)?.reject(Object.assign(Error("Assignment stopped before dispatch"),{code:"turn_interrupted"}));this.pending.delete(key);}
 }
 async pauseAssignment(id){const runtime=this.runtimeFor(),entry=await runtime.analysis.entry(id);if(!entry.queueInvocation)return null;const job=this.find(this.ref(entry));if(!job||TERMINAL.has(job.state))return null;await this.coordinator.pause({scope:"task",jobId:job.jobId,paused:true});if(job.state==="waiting")await this.control(job,{action:"pause",scope:"task"});return {requested:Boolean(runtime.analysis.active.get(id)),queuePaused:true};}
 async finishObserved(entry){if(!entry.queueInvocation||entry.state!=="completed")return;const ref=this.ref(entry),work=this.running.get(this.key(ref));if(work)await work;const job=this.find(ref);if(job&&!TERMINAL.has(job.state))await this.coordinator.refresh(job.jobId);}
 async adopt(){const runtime=this.runtimeFor();for(let entry of (await runtime.documents.get("assignments")).entries){if(entry.kind!=="advisor-analysis")continue;
  if(!entry.queueInvocation&&(["preparing","starting","running","unconfirmed","paused"].includes(entry.state)||entry.mode==="direct"&&["waiting","needs-continuation"].includes(entry.state)))entry=await runtime.analysis.save({...entry,queueInvocation:{commandId:randomUUID(),sourceRoot:entry.projectRoot?physicalPath(entry.projectRoot):null,storeRoot:physicalPath(runtime.dataRoot),nativeStartAcknowledged:true,callbackReturned:false,rpcAttempted:Boolean(entry.threadId),cancelRequested:false,resumeRequested:false,legacyCheckpoint:true}});
  if(entry.queueInvocation){const ref=this.ref(entry);if(!this.find(ref)){const job=await this.coordinator.accept(ref);if(entry.state==="paused")await this.queue.pause({scope:"task",jobId:job.jobId,paused:true});}}
 }}
}
module.exports={AdvisorAnalysisQueueBoundary};
