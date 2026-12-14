"use strict";
const {EventEmitter}=require("node:events");
const {setTimeout:delay}=require("node:timers/promises");
const {invariant}=require("./errors"),{notifyObservers}=require("./notify-observers");
const {normalizeClaims,claimsConflict}=require("./resource-coordinator");
const {TERMINAL,reference,queueControlRevision}=require("./tool-queue-store");

// This coordinates admission of native cycles. Native adapters retain their
// stages, prompts, turns and continuation engines; start ACK is never terminal.
class ToolQueueCoordinator extends EventEmitter{
 constructor({queue,adapters,resources,providerReady=()=>true,projectReady=()=>true,accountGeneration=()=>0,heartbeatMs=10000,shouldWakeForResourceChange=()=>true,shutdownHeld=()=>false,applicationClosing=()=>false}={}){
  super();invariant(queue&&adapters&&resources,"INVALID_TOOL_QUEUE","Queue, native adapters and resources are required.");
  this.queue=queue;this.adapters=adapters;this.resources=resources;this.providerReady=providerReady;this.projectReady=projectReady;this.accountGeneration=accountGeneration;this.ready=false;this.closed=false;this.pumping=null;this.dirty=false;this.active=new Map();this.pendingPauses=new Map();this.refreshing=new Map();
  this.controlTails=new Map();this.cancellations=new Map();this.controlGuards=new Map();this.technicalHolds=new Set();
  this.shutdownHeld=shutdownHeld;
  this.applicationClosing=applicationClosing;
  this.wake=()=>{this.dirty=true;this.pump().catch(error=>notifyObservers(this,"diagnostic",{code:error.code||"QUEUE_PUMP_FAILED",message:String(error.message)}));};
  // A host observer may read its own proof through resource admission. That
  // passive read is not a new native outcome; default callers keep all wakes.
  this.resourceChanged=event=>{if(shouldWakeForResourceChange(event))this.wake();};
  queue.on("changed",this.wake);resources.on("changed",this.resourceChanged);
  this.timer=setInterval(()=>this.heartbeat().catch(error=>notifyObservers(this,"diagnostic",{code:error.code||"QUEUE_HEARTBEAT_FAILED",message:String(error.message)})),heartbeatMs);this.timer.unref?.();
 }
 async accept(ref,{assertCurrent}={}){
  ref=reference(ref);
  const descriptor=await this.adapters.describe(ref);
  invariant(descriptor.exists!==false,"NATIVE_JOB_NOT_FOUND","Native task must be saved before its queue reference.");
  // Receipt reconciliation is mandatory even after terminal queue history was
  // pruned: an old command cannot resurrect a completed native attempt.
  const receipt=await this.adapters.reconcile(ref);
  const terminal=receipt?.terminal===true&&receipt.effectStopped===true&&receipt.unknown!==true&&receipt.unconfirmed!==true?receipt.state:null;
  if(terminal)invariant(TERMINAL.has(terminal),"INVALID_NATIVE_RECEIPT","Native terminal receipt is invalid.");
  const job=await this.queue.enqueue(ref,{nativeTerminal:terminal,assertCurrent});
  if(this.applicationClosing()&&job.state==="waiting"&&!job.resourceLease&&!job.technicalCheckpoint){
   return this.queue.mark(job.jobId,"waiting",{reason:"APPLICATION_SHUTDOWN_NOT_STARTED",expectedState:"waiting"});
  }
  this.wake();return job;
 }
 gate(job,descriptor){
  if(!this.ready||this.closed)return "STARTUP_NOT_READY";
  if(!this.projectReady(job.projectId))return "PROJECT_NOT_READY";
  if(job.stopRequested)return "STOP_PENDING";
  if(this.controlGuards.has(job.jobId))return "NATIVE_CONTROL_GUARD";
  if(this.shutdownHeld(job.jobId)||job.reason==="APPLICATION_SHUTDOWN_NOT_STARTED"||job.technicalCheckpoint?.reason==="TECHNICAL_APPLICATION_SHUTDOWN")return "APPLICATION_SHUTDOWN_HOLD";
  // A cold pump has no trusted original root/account callback. Only replay of
  // the retained command may attach it; a native paused label is not authority.
  if(this.queue.pendingResumeForJobReadonly?.(job.jobId)&&!this.active.get(job.jobId)?.pendingResumeControl)return "NATIVE_CONTROL_RECONCILIATION_REQUIRED";
  if(this.#technicalBlocked(job))return "TECHNICAL_SUSPENSION";
  if(this.pendingPauses.has("global")||this.pendingPauses.has("project:"+job.projectId)||this.pendingPauses.has("task:"+job.jobId)||this.pendingPauses.size>0&&this.pendingPauses.has("project:"+this.queue.projectScopeIdReadonly(job.projectId)))return "PAUSE_PENDING";
  return this.queue.blocked(job)||((descriptor.requiresModel!==false&&!this.providerReady())?"PROVIDER_ACCESS_BLOCKED":null);
 }
 async setReady(ready){this.ready=Boolean(ready);if(this.ready)this.wake();}
 async pump(){
  if(!this.ready||this.closed)return;
  if(this.pumping){this.dirty=true;return this.pumping;}
  this.pumping=(async()=>{
   do{this.dirty=false;const barriers=[];
    try{
    for(const job of this.queue.snapshot({includeControlReceipts:false}).jobs){
     if(!this.projectReady(job.projectId)){if(job.state==="waiting")await this.queue.mark(job.jobId,"waiting",{reason:"PROJECT_NOT_READY",expectedState:"waiting"});continue;}
     if(job.state==="unconfirmed"&&!this.active.has(job.jobId)){
      await this.refresh(job.jobId);
      if(TERMINAL.has(this.queue.job(job.jobId).state))continue;
     }
     const retained=this.active.get(job.jobId);
     if(retained?.pendingResumeScope&&!retained.launching&&!retained.controlling){
      const descriptor=await this.adapters.describe(job);
      if(!retained.launching&&!retained.controlling&&!this.controlTails.has(job.jobId)&&!this.gate(job,descriptor))this.#resumeNative(job,retained);
     }
     if(retained?.needsResume&&!retained.launching&&!retained.controlling&&!retained.pendingResumeScope){
      const descriptor=await this.adapters.describe(job);
      if(!retained.launching&&!retained.controlling&&!retained.pendingResumeScope&&!this.controlTails.has(job.jobId)&&!this.gate(job,descriptor)&&descriptor.ready!==false)this.#launch(job,retained);
     }
     if(job.state!=="waiting"||this.active.has(job.jobId)){
      // An unknown owner may have failed to reacquire its persisted resource
      // behind another hold. Its place still blocks conflicting later work.
      if(!TERMINAL.has(job.state)&&!this.active.has(job.jobId))barriers.push(...normalizeClaims(job.projectId,(await this.adapters.describe(job)).claims));
      continue;
     }
     const descriptor=await this.adapters.describe(job);
     if(descriptor.exists===false){await this.queue.mark(job.jobId,"cancelled",{reason:"NATIVE_JOB_REMOVED",expectedState:"waiting"});continue;}
     const claims=normalizeClaims(job.projectId,descriptor.claims);
     let reason=this.gate(job,descriptor)||(!job.technicalCheckpoint&&descriptor.ready===false?descriptor.reason||"NATIVE_DEPENDENCY":null);
     if(!reason&&barriers.some(held=>claims.some(next=>claimsConflict(next,held))))reason="EARLIER_WRITER";
     if(reason){barriers.push(...claims);await this.queue.mark(job.jobId,"waiting",{reason,expectedState:"waiting"});continue;}
     const granted=await this.resources.acquire({projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId,claims,generation:Number(this.accountGeneration())});
     if(!granted.granted){barriers.push(...claims);await this.queue.mark(job.jobId,"waiting",{reason:"RESOURCE_BUSY",expectedState:"waiting"});continue;}
     // Pause/cancel may commit while persistence of the resource grant awaited.
     const latest=this.queue.job(job.jobId);reason=latest.state!=="waiting"?"JOB_CHANGED":this.gate(latest,descriptor);
     if(reason){await this.resources.release(granted.lease.leaseId,granted.lease.generation);continue;}
     try{await this.queue.mark(job.jobId,"active",{resourceLease:granted.lease,expectedState:"waiting"});}
     catch(error){await this.resources.release(granted.lease.leaseId,granted.lease.generation).catch(()=>{});throw error;}
     const entry={lease:granted.lease,controller:new AbortController(),startInvoked:false};this.active.set(job.jobId,entry);
     if(latest.technicalCheckpoint){entry.startInvoked=true;entry.retainedCycle=true;entry.pendingResumeScope="technical:"+latest.technicalCheckpoint.reason;this.#resumeNative(latest,entry);continue;}
     // Never wait for model/native execution inside pump or durable-store locks.
     this.#launch(job,entry);
    }
    }catch(error){
     // An accepted pause/cancel may replace a waiting state while describe or
     // grant persistence awaits. Rebuild this snapshot and its ordering barriers;
     // do not lose the already delivered wake or weaken the store CAS.
     if(error.code!=="STALE_QUEUE_JOB")throw error;this.dirty=true;
    }
   }while(this.dirty&&!this.closed&&this.ready);
  })().finally(()=>{this.pumping=null;});return this.pumping;
 }
 #launch(job,entry){
     entry.launching=true;entry.needsResume=false;
     entry.promise=Promise.resolve().then(async()=>{
      const fresh=await this.adapters.describe(this.queue.job(job.jobId)),current=this.queue.job(job.jobId),blocked=this.controlTails.has(job.jobId)?"NATIVE_CONTROL_PENDING":this.gate(current,fresh)||(fresh.ready===false?fresh.reason||"NATIVE_DEPENDENCY":null);
      if(current.state!=="active"||entry.controller.signal.aborted){await this.refresh(job.jobId);return;}
      if(blocked){
       if(entry.retainedCycle){entry.needsResume=true;return;}
       await this.queue.mark(job.jobId,"waiting",{reason:blocked,expectedState:"active"});await this.resources.release(entry.lease.leaseId,entry.lease.generation);await this.queue.clearResourceLease(job.jobId,entry.lease.leaseId);this.active.delete(job.jobId);return;
      }
      this.resources.validateDelegation({leaseId:entry.lease.leaseId,generation:entry.lease.generation,projectId:job.projectId,parentOwnerType:job.ownerType,parentOwnerId:job.ownerId,claims:fresh.claims});
      entry.startInvoked=true;
      await this.adapters.get(job.ownerType).start(current,{cycleLease:structuredClone(entry.lease),signal:entry.controller.signal,validate:(claims,options)=>this.validateCycle(job.jobId,claims,options)});
      await this.refresh(job.jobId);
     }).catch(async error=>{
      if(this.queue.job(job.jobId).state==="active")await this.queue.mark(job.jobId,"unconfirmed",{reason:error.code||"NATIVE_START_UNCONFIRMED"});
      notifyObservers(this,"diagnostic",{jobId:job.jobId,code:error.code||"NATIVE_START_FAILED",message:String(error.message)});
     }).catch(error=>notifyObservers(this,"diagnostic",{jobId:job.jobId,code:"QUEUE_OUTCOME_PERSIST_FAILED",message:String(error.message)})).finally(()=>{
      entry.launching=false;
      // A checkpoint may become durable before native start cleanup settles.
      // Preserve its continuation until then, and wake without another event.
      if(this.active.get(job.jobId)===entry&&(entry.pendingResumeScope||entry.needsResume))this.wake();
     });
 }
 validateCycle(jobId,claims=null,{requiresModel=true}={}){
  const job=this.queue.job(jobId),entry=this.active.get(jobId);
  entry?.pendingResumeControl?.assertEffectCurrent?.();
  invariant(entry&&job.state==="active","CYCLE_LEASE_REQUIRED","Native dispatch requires an active full-cycle grant.");
  const reason=this.gate(job,{requiresModel});invariant(!reason,reason||"CYCLE_ADMISSION_CLOSED","Cycle dispatch is paused or unavailable.");
  return this.resources.validateDelegation({leaseId:entry.lease.leaseId,generation:entry.lease.generation,projectId:job.projectId,parentOwnerType:job.ownerType,parentOwnerId:job.ownerId,claims:claims||entry.lease.claims});
 }
 refresh(jobId,resumeControl=null){
  const pending=this.refreshing.get(jobId);if(pending){pending.refreshAgain=true;return pending;}
  const readCurrent=async()=>{
   const job=this.queue.job(jobId);
   if(TERMINAL.has(job.state)&&!this.active.has(jobId)&&!job.resourceLease)return job;
   const pendingControl=this.active.get(jobId)?.pendingResumeControl||resumeControl;
   if(pendingControl?.beforeEffect)await pendingControl.beforeEffect(job);
   const result=await this.adapters.reconcile(job);
   pendingControl?.assertEffectCurrent?.();
   if(result?.terminal===true&&result.effectStopped===true&&result.unknown!==true&&result.unconfirmed!==true){
    invariant(TERMINAL.has(result.state),"INVALID_NATIVE_RECEIPT","Native receipt did not confirm a terminal cycle.");
    // Native durable receipt -> queue durable terminal -> physical release.
    // If either write fails, conflicting work keeps waiting.
    const updated=await this.queue.mark(jobId,result.state,{reason:result.reason||null});
    const entry=this.active.get(jobId),lease=entry?.lease||job.resourceLease;
    if(lease){
      const held=this.resources.activeForProject(job.projectId).find(item=>item.leaseId===lease.leaseId);
      if(held){invariant(held.generation===lease.generation&&held.ownerType===job.ownerType&&held.ownerId===job.ownerId,"TARGET_MISMATCH","Cycle resource binding changed.");await this.resources.release(lease.leaseId,lease.generation);}
      await this.queue.clearResourceLease(jobId,lease.leaseId);
    }
    this.active.delete(jobId);this.wake();return updated;
   }
   if(job.stopRequested){if(result?.unconfirmed===true&&job.state!=="unconfirmed")return this.queue.mark(jobId,"unconfirmed",{reason:"NATIVE_CANCEL_UNCONFIRMED"});return this.queue.job(jobId);}
   if(!pendingControl&&this.queue.pendingResumeForJobReadonly?.(jobId))return this.queue.job(jobId);
   if(job.state==="waiting"&&!job.resourceLease)return job;
   // A pause/resume may commit while a passive native read is outstanding.
   // Its older unknown result cannot overwrite that newer exact job basis.
   if(result?.unconfirmed===true&&job.state!=="unconfirmed")return this.queue.mark(jobId,"unconfirmed",{reason:"NATIVE_OUTCOME_UNCONFIRMED",target:job,expectedJobRevision:queueControlRevision(job)});
   let entry=this.active.get(jobId);
   if(entry&&result?.effectActive===true&&result.unknown!==true&&result.unconfirmed!==true){
    const pending=entry.pendingResumeControl;
    if(pending){invariant(pending.target.attempt===job.attempt&&JSON.stringify(reference(pending.target))===JSON.stringify(reference(job)),'TARGET_MISMATCH','Pending resume proof belongs to another native attempt.');await this.queue.settleResumeTarget(pending.request,pending.target,{assertCurrent:pending.assertEffectCurrent});delete entry.pendingResumeControl;}
    entry.needsResume=false;entry.pendingResumeScope=null;entry.startInvoked=true;
   }
   if(entry&&job.state==="unconfirmed"&&result?.effectStopped===true&&result.resumeSafe===true&&result.unknown!==true&&result.unconfirmed!==true&&!this.queue.blocked(job)&&!this.#technicalBlocked(job)){
    // An intermediate native turn can become known without requiring resume.
    // Restore the existing owner/lease, never release it or restart the child.
    entry.lease=await this.resources.reconcileOwner({leaseId:entry.lease.leaseId,generation:entry.lease.generation,projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId});
    pendingControl?.assertEffectCurrent?.();await this.queue.mark(jobId,"active",{reason:"RECOVERED_CHECKPOINT",resourceLease:entry.lease,expectedState:"unconfirmed"});
   }
   if(!entry&&job.state==="unconfirmed"&&result?.effectStopped===true&&result.resumeSafe===true&&result.unknown!==true&&result.unconfirmed!==true&&!this.queue.blocked(job)&&!this.#technicalBlocked(job)){
    const descriptor=await this.adapters.describe(job);pendingControl?.assertEffectCurrent?.();
    let lease=job.resourceLease&&this.resources.activeForProject(job.projectId).find(value=>value.leaseId===job.resourceLease.leaseId);
    if(!lease){const acquired=await this.resources.acquire({projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId,claims:descriptor.claims});if(acquired.granted)lease=acquired.lease;}
    if(lease){pendingControl?.assertEffectCurrent?.();lease=await this.resources.reconcileOwner({leaseId:lease.leaseId,generation:lease.generation,projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId});pendingControl?.assertEffectCurrent?.();await this.queue.mark(jobId,"active",{reason:"RECOVERED_CHECKPOINT",resourceLease:lease,expectedState:"unconfirmed"});entry={lease,controller:new AbortController(),startInvoked:true,retainedCycle:true,needsResume:false,...(pendingControl?{pendingResumeControl:pendingControl}:{})};this.active.set(jobId,entry);}
   }
   if(entry&&result?.effectStopped===true&&result.resumeSafe===true&&result.resumeRequired===true&&!this.queue.blocked(job)&&!this.#technicalBlocked(job)){
    entry.pendingResumeScope||="task";this.wake();
   }
   return this.queue.job(jobId);
  };
  // A native result may commit while an observer awaits an older receipt.
  // Preserve the later event and reread before acknowledging it; never release
  // the full-cycle resource from an intermediate or unknown observation.
   let operation;operation=Promise.resolve().then(async()=>{let value,collisions=0;do{operation.refreshAgain=false;try{value=await readCurrent();}catch(error){if(!['STALE_QUEUE_JOB','STALE_REVISION','CENTER_READ_CHANGED','READ_SOURCE_CHANGED'].includes(error.code)||++collisions>64)throw error;operation.refreshAgain=true;}}while(operation.refreshAgain&&!this.closed);return value;}).finally(()=>this.refreshing.delete(jobId));this.refreshing.set(jobId,operation);return operation;
 }
 async pause({scope,projectId,jobId,paused=true,nativeIntent,expectedRevision,expectedJobRevision,target,beforeCommit,beforeEffect,commandId,binding,replayOnly=false,controlOnly=false,projectBindings,accountGeneration,assertEffectCurrent}){
  invariant(beforeEffect===undefined||typeof beforeEffect==='function','INVALID_QUEUE_CONTROL','Native pause effect validation must be a trusted callback.');
  const key=scope==="global"?"global":scope==="project"?"project:"+projectId:"task:"+jobId;
  const resumeRequest=!paused&&scope!=='task'&&commandId!==undefined?{scope,projectId,jobId,paused,expectedRevision,expectedJobRevision,target,commandId,binding}:null;
  // Resolve the original composition before looking at today's owners. Legacy
  // receipts without that basis cannot safely fan out a repeated Resume.
  const knownResume=resumeRequest&&this.queue.pauseReceiptReadonly(resumeRequest);
  let resumeScope=knownResume?this.queue.resumeScopeReadonly(resumeRequest):null;
  if(knownResume)invariant(resumeScope,'NATIVE_CONTROL_RECONCILIATION_REQUIRED','Original resume targets are unavailable.');
  const originalTarget=job=>resumeScope?.targets.find(target=>target.jobId===job.jobId);
  const included=job=>!resumeScope||Boolean(originalTarget(job)&&!resumeScope.settled.includes(job.jobId));
  const inScope=job=>resumeScope?included(job):scope==='global'||scope==='project'&&this.queue.projectScopeContains(job.projectId,projectId)||scope==='task'&&job.jobId===String(jobId);
  // A cold adopted checkpoint can already have a pending continuation. Fence
  // its existing pump while the upper flag is being published; otherwise the
  // changed observer can race this same resume and invoke it a second time.
  // Release our counted guard only inside the original job control tail.
  const resumeGuards=new Set(),releaseResumeGuard=id=>{if(!resumeGuards.delete(id))return;const remaining=(this.controlGuards.get(id)||1)-1;if(remaining)this.controlGuards.set(id,remaining);else this.controlGuards.delete(id);};
  if(!paused)for(const job of this.queue.snapshot({includeControlReceipts:false}).jobs.filter(job=>!TERMINAL.has(job.state)&&inScope(job)&&(scope!=='task'||this.adapters.get(job.ownerType).guardTaskResumeMetadata?.(reference(job))===true))){resumeGuards.add(job.jobId);this.controlGuards.set(job.jobId,(this.controlGuards.get(job.jobId)||0)+1);}
  try{
  if(paused)this.pendingPauses.set(key,(this.pendingPauses.get(key)||0)+1);
  let receipt;
  try{receipt=await this.queue.pause({scope,projectId,jobId,paused,expectedRevision,expectedJobRevision,target,beforeCommit,commandId,binding,replayOnly,projectBindings,accountGeneration,assertEffectCurrent});}finally{
   if(paused){const remaining=(this.pendingPauses.get(key)||1)-1;if(remaining)this.pendingPauses.set(key,remaining);else this.pendingPauses.delete(key);}
  }
  // Replaying an acknowledged intent cannot overwrite a later user decision.
  // The receipt proves the saved fence, not that a native turn has stopped.
  const snapshot=this.queue.snapshot({includeControlReceipts:false}),flag=scope==="global"?snapshot.globalPaused:scope==="project"?snapshot.pausedProjects.includes(String(projectId)):snapshot.jobs.find(job=>job.jobId===String(jobId))?.manualPaused;
  const result=()=>controlOnly?{revision:this.queue.scopeControlReadonly({scope,projectId:projectId??null}).revision,controlReceipt:receipt}:{...this.queue.snapshot(),...(commandId!==undefined?{controlReceipt:receipt}:{})};
  if(receipt.replayed&&flag!==paused)return result();
  if(resumeRequest)resumeScope=this.queue.resumeScopeReadonly(resumeRequest);
  if(receipt.replayed&&resumeScope&&resumeScope.targets.every(target=>resumeScope.settled.includes(target.jobId)))return result();
  if(scope==='task'){
   const current=this.queue.snapshot({includeControlReceipts:false}).jobs.find(job=>job.jobId===String(jobId));
   if(current&&!TERMINAL.has(current.state)&&current.manualPaused===paused&&!current.stopRequested){
    const adapter=this.adapters.get(current.ownerType);
    // Optional native metadata continuation only: no SDK/start/queue recursion.
    // Its owner checks the current lower pause again inside its native write.
    if(adapter.prepareTaskControl)await this.#control(current.jobId,()=>adapter.prepareTaskControl(this.queue.job(current.jobId),{paused,nativeIntent,controlCommandId:receipt.commandId,controlRevision:receipt.revision??snapshot.revision,beforeEffect,assertEffectCurrent}));
   }
  }
  if(!paused)for(const job of this.queue.snapshot({includeControlReceipts:false}).jobs.filter(job=>inScope(job)&&job.state==="unconfirmed"&&!this.active.has(job.jobId))){if(resumeScope)assertResumeTarget(job);if(beforeEffect)await beforeEffect(job);assertEffectCurrent?.();await this.refresh(job.jobId,resumeScope?{request:resumeRequest,target:originalTarget(job),beforeEffect,assertEffectCurrent}:null);assertEffectCurrent?.();}
  function assertResumeTarget(job){const saved=originalTarget(job);invariant(saved&&saved.attempt===job.attempt&&JSON.stringify(reference(saved))===JSON.stringify(reference(job)),'TARGET_MISMATCH','Original resume belongs to another native queue attempt.');}
  const affected=this.queue.snapshot({includeControlReceipts:false}).jobs.filter(job=>inScope(job)&&(this.active.has(job.jobId)||paused&&job.state==="unconfirmed"||resumeScope&&receipt.replayed&&!TERMINAL.has(job.state)&&(job.resourceLease||job.state==='unconfirmed')));
  await Promise.all(affected.map(job=>this.#control(job.jobId,async()=>{
   releaseResumeGuard(job.jobId);
   if(resumeScope){
    // Another same-command call can have settled this target while we waited
    // for its native control tail. Never resume it again after a later pause.
    const saved=this.queue.resumeScopeReadonly(resumeRequest);
    invariant(saved,'QUEUE_CONTROL_RECEIPT_UNAVAILABLE','Original resume receipt is no longer retained.');
    if(saved.settled.includes(job.jobId))return;
    assertResumeTarget(this.queue.job(job.jobId));
   }
   const settle=async()=>{
    if(!resumeScope)return;
    await this.queue.settleResumeTarget(resumeRequest,originalTarget(job),{assertCurrent:assertEffectCurrent});
    const entry=this.active.get(job.jobId);if(entry?.pendingResumeControl?.request.commandId===resumeRequest.commandId)delete entry.pendingResumeControl;
   };
   // A persisted pause can fence a grant before native start. Drain that
   // prelaunch only: it parks the untouched job and releases its unused grant.
   // Never await an already invoked native cycle or treat it as not started.
   const launching=this.active.get(job.jobId);
   if(paused&&launching?.launching&&!launching.startInvoked)await launching.promise;
   // Resume of an uninvoked launch needs no native control. Its existing pump
   // observes the persisted pause flags after this control tail is released.
   if(!paused&&launching?.launching&&!launching.startInvoked){await settle();return;}
   const current=this.queue.job(job.jobId);
   if(TERMINAL.has(current.state)||current.state==="stopping"){await settle();return;}
   if(paused&&scope!=='task'&&(current.manualPaused||this.#technicalBlocked(current)))return;
   if(paused&&current.state==="waiting"&&!current.resourceLease&&!this.active.has(job.jobId))return;
   if(paused&&!this.queue.blocked(current)||!paused&&this.queue.blocked(current)){await settle();return;}
   const entry=this.active.get(job.jobId);
   // Keep the accepted binding even if native control loses its ACK or fails
   // before the effect. A sibling refresh must not turn that receipt into an
   // unguarded automatic continuation while this command waits in its tail.
   if(resumeScope&&entry)entry.pendingResumeControl={request:resumeRequest,target:originalTarget(job),beforeEffect,assertEffectCurrent};
   if(beforeEffect)await beforeEffect(current);
   if(receipt.replayed&&paused){
    const proof=await this.adapters.reconcile(current);
    if(proof?.effectStopped===true&&proof?.resumeSafe===true&&proof?.unknown!==true&&proof?.unconfirmed!==true)return;
   }
   if(receipt.replayed&&!paused){
    const proof=await this.adapters.reconcile(current);
    assertEffectCurrent?.();
    // A lost resume ACK must neither start another turn nor guess unknown idle.
    if(proof?.effectActive===true&&proof?.unknown!==true&&proof?.unconfirmed!==true){if(entry){entry.pendingResumeScope=null;entry.needsResume=false;entry.startInvoked=true;}await settle();return;}
    if(proof?.effectStopped!==true||proof?.resumeSafe!==true||proof?.unknown===true||proof?.unconfirmed===true){
     if(entry)entry.pendingResumeScope=null;
     await this.queue.mark(job.jobId,"unconfirmed",{reason:"NATIVE_CONTROL_RECONCILIATION_REQUIRED"});return;
    }
    // Cold readback can settle an already running effect above, but stopped
    // work still needs the existing recovery path to adopt its full-cycle hold.
    if(resumeScope&&!entry)return;
   }
   let resumeDescriptor;
   if(!paused){
    resumeDescriptor=await this.adapters.describe(current);
    if(this.gate(current,resumeDescriptor)){if(entry){entry.pendingResumeScope=scope;if(resumeScope)entry.pendingResumeControl={request:resumeRequest,target:originalTarget(job),beforeEffect,assertEffectCurrent};}return;}
   }
   if(paused&&entry)entry.pendingResumeScope=null;
   if(!paused&&!await this.#prepareResume(this.queue.job(job.jobId),this.active.get(job.jobId),assertEffectCurrent))return;
   if(beforeEffect)await beforeEffect(this.queue.job(job.jobId));
   assertEffectCurrent?.();
   if(!paused&&this.gate(this.queue.job(job.jobId),resumeDescriptor))return;
   await this.adapters.get(job.ownerType).control(this.queue.job(job.jobId),{action:paused?"pause":"resume",scope,...(nativeIntent?{nativeIntent}:{}),beforeEffect,assertEffectCurrent});
   if(!paused&&entry)entry.pendingResumeScope=null;
   await this.refresh(job.jobId);
   if(resumeScope){
    const proof=await this.adapters.reconcile(this.queue.job(job.jobId));
    if(proof?.unknown!==true&&proof?.unconfirmed!==true&&(proof?.effectActive===true||proof?.terminal===true&&proof?.effectStopped===true))await settle();
   }
  })));this.wake();return result();
  }finally{for(const id of resumeGuards)releaseResumeGuard(id);}
 }
 #technicalKey(scope,projectId,jobId){return scope==="global"?"global":scope==="project"?"project:"+String(projectId):"task:"+String(jobId);}
 #technicalBlocked(job){return this.technicalHolds.has("global")||this.technicalHolds.has("project:"+job.projectId)||this.technicalHolds.has("task:"+job.jobId)||this.technicalHolds.size>0&&this.technicalHolds.has("project:"+this.queue.projectScopeIdReadonly(job.projectId));}
 async suspend({scope="task",projectId=null,jobId=null,reason="lifecycle",signal=null,pause=null}={}){
  invariant(["global","project","task"].includes(scope),"INVALID_PAUSE_SCOPE","Technical suspension scope is invalid.");
  const hold=this.#technicalKey(scope,projectId,jobId);this.technicalHolds.add(hold);
  const affected=this.queue.snapshot({includeControlReceipts:false}).jobs.filter(job=>!TERMINAL.has(job.state)&&(scope==="global"||scope==="project"&&this.queue.projectScopeContains(job.projectId,projectId)||scope==="task"&&job.jobId===String(jobId))),results=[];
  for(const job of affected){
   signal?.throwIfAborted();
   let entry=this.active.get(job.jobId);
   // The technical hold closes admission synchronously. An uninvoked launch
   // can now drain to waiting; there is no native owner left to interrupt.
   if(entry?.launching&&!entry.startInvoked){await entry.promise;entry=this.active.get(job.jobId);}
   if(!entry){
    const proof=await this.adapters.reconcile(job);
    if(proof?.terminal===true&&proof.effectStopped===true){await this.refresh(job.jobId);results.push({jobId:job.jobId,status:"checkpointed"});continue;}
    const current=this.queue.job(job.jobId);
    const savedWaiting=current.state==="waiting"&&!current.resourceLease&&proof?.effectStopped===true&&(proof.notStarted===true||proof.resumeSafe===true);
    results.push({jobId:job.jobId,status:savedWaiting?"checkpointed":"unconfirmed"});continue;
   }
   const result=await this.#control(job.jobId,async()=>{
    this.controlGuards.set(job.jobId,(this.controlGuards.get(job.jobId)||0)+1);
    try{
     const pauseNative=()=>this.adapters.get(job.ownerType).control(this.queue.job(job.jobId),{action:"pause",scope:"technical",reason});
     await (pause?pause(this.queue.job(job.jobId),pauseNative):pauseNative());
     signal?.throwIfAborted();
     const reconcileShutdown=reason==="application-shutdown"&&this.adapters.get(job.ownerType).reconcileShutdown;
     if(reconcileShutdown)await reconcileShutdown(reference(job));
     let proof=await this.adapters.reconcile(this.queue.job(job.jobId));
     while(reason==="application-shutdown"&&signal&&!proof?.effectStopped){
      await delay(125,undefined,{signal});
      if(reconcileShutdown)await reconcileShutdown(reference(job));
      proof=await this.adapters.reconcile(this.queue.job(job.jobId));
     }
     signal?.throwIfAborted();
     if(proof.terminal&&proof.effectStopped&&!proof.unknown&&!proof.unconfirmed){
      await this.refresh(job.jobId);return {jobId:job.jobId,status:"terminal"};
     }
     if(!(proof?.effectStopped===true&&(proof.resumeSafe===true||proof.notStarted===true)))return {jobId:job.jobId,status:"unconfirmed"};
     await this.queue.park(job.jobId,{reason:"TECHNICAL_"+String(reason).toUpperCase().replace(/[^A-Z0-9]+/g,"_")});
     await this.resources.release(entry.lease.leaseId,entry.lease.generation);
     await this.queue.clearResourceLease(job.jobId,entry.lease.leaseId);this.active.delete(job.jobId);
     return {jobId:job.jobId,status:"checkpointed"};
    }finally{const remaining=(this.controlGuards.get(job.jobId)||1)-1;if(remaining)this.controlGuards.set(job.jobId,remaining);else this.controlGuards.delete(job.jobId);}
   });results.push(result);
  }
  this.wake();return {status:results.some(item=>item.status==="unconfirmed")?"unconfirmed":"checkpointed",results};
 }
 async releaseSuspension({scope="task",projectId=null,jobId=null}={}){this.technicalHolds.delete(this.#technicalKey(scope,projectId,jobId));this.wake();return this.queue.snapshot();}
 async checkShutdownJob(jobId){
  return this.#control(jobId,async()=>{
   const job=this.queue.job(jobId);
   if(TERMINAL.has(job.state))return "done";
   const reconcileShutdown=this.adapters.get(job.ownerType).reconcileShutdown;
   if(reconcileShutdown)await reconcileShutdown(reference(job));
   const proof=await this.adapters.reconcile(job);
   if(proof.unknown||proof.unconfirmed||!proof.effectStopped)return "pending";
   if(proof.terminal){await this.refresh(jobId);return "done";}
   if(proof.notStarted&&!job.resourceLease&&job.state==="waiting")return "ready";
   if(!proof.resumeSafe)return "interrupted";
   const current=this.queue.job(jobId);
   if(TERMINAL.has(current.state))return "done";
   await this.queue.park(jobId,{reason:"TECHNICAL_APPLICATION_SHUTDOWN",expectedState:current.state});
   if(current.resourceLease){
    const {leaseId,generation}=current.resourceLease;
    if(this.resources.activeForProject(current.projectId).some(lease=>lease.leaseId===leaseId))await this.resources.release(leaseId,generation);
    await this.queue.clearResourceLease(jobId,leaseId);
   }
   this.active.delete(jobId);
   return "ready";
  });
 }
 signalImmediateStop({includes}){
  invariant(typeof includes==='function','INVALID_QUEUE_CONTROL','Native stop membership is required.');
  let requested=0;for(const job of this.queue.snapshot({includeControlReceipts:false}).jobs){if(includes(job)){const entry=this.active.get(job.jobId);if(entry&&!entry.controller.signal.aborted){entry.controller.abort('user-stop-now');requested++;}}}return {requested};
 }
 async cancelNativeScopeExact(input,{captureNativeTargets,cancelNativeTarget,confirmNativeTarget}={}){
  // Fan out the captured set through EXISTING owner controls. No coordinator
  // control tail/writer is held while an owner stops its native effect.
  invariant(typeof captureNativeTargets==='function'&&typeof cancelNativeTarget==='function'&&typeof confirmNativeTarget==='function','INVALID_QUEUE_CONTROL','Full native scope needs trusted owner capture, cancellation and readonly proof.');
  const {beforeCommit,beforeEffect,...supplied}=input;
  invariant(beforeEffect===undefined||typeof beforeEffect==='function','INVALID_QUEUE_CONTROL','Native effect guard must be trusted.');
  const request=JSON.parse(JSON.stringify(supplied)),receipt=await this.queue.cancelScopeIntentWithNativeCapture(request,{captureNativeTargets,beforeCommit});
  const accepted={...request,projectId:request.projectId??null,nativeTargets:receipt.nativeTargets,...(receipt.projectBindings!==undefined?{projectBindings:receipt.projectBindings}:{}),replayOnly:true};
  const acceptedScope={scope:request.scope,projectId:request.projectId??null,commandId:request.commandId,binding:request.binding,...(receipt.projectBindings!==undefined?{projectBindings:receipt.projectBindings}:{})};
  const queued=await this.cancelQueueScopeExact({...accepted,beforeEffect:beforeEffect?target=>beforeEffect(structuredClone(target),structuredClone(acceptedScope)):undefined});
  const nativeResults=new Array(receipt.nativeTargets.length);let cursor=0;
  const worker=async()=>{while(cursor<receipt.nativeTargets.length){
   const index=cursor++,target=receipt.nativeTargets[index];let error=null;
   try{
    const current=this.queue.cancelScopeReceiptReadonly(accepted);
    invariant(current,'QUEUE_CONTROL_RECEIPT_UNAVAILABLE','Original full-scope intent is no longer retained.');
    if(!current.nativeProofs.some(proof=>proof.targetId===target.id)){
     if(beforeEffect)await beforeEffect(structuredClone(target),structuredClone(acceptedScope));
     await cancelNativeTarget(structuredClone(target),structuredClone(acceptedScope));
     await this.queue.settleScopeNativeTarget(accepted,{targetId:target.id,confirmEffect:saved=>confirmNativeTarget(saved,structuredClone(acceptedScope))});
    }
   }catch(cause){error={code:cause.code||'NATIVE_STOP_UNCONFIRMED'};notifyObservers(this,'diagnostic',{targetId:target.id,projectId:target.projectId,code:error.code,message:'Original native scope owner remains unconfirmed.'});}
   const current=this.queue.cancelScopeReceiptReadonly(accepted);
   nativeResults[index]={targetId:target.id,projectId:target.projectId,ownerType:target.ownerType,ownerId:target.ownerId,nativeConfirmation:current?.nativeProofs.some(proof=>proof.targetId===target.id)?'terminal':'pending',...(error?{error}:{})};
  }};
  await Promise.all(Array.from({length:Math.min(4,receipt.nativeTargets.length)},worker));
  const final=this.queue.cancelScopeReceiptReadonly(accepted);
  invariant(final,'QUEUE_CONTROL_RECEIPT_UNAVAILABLE','Original full-scope intent is no longer retained.');
  const pendingNativeTargets=final.nativeTargets.filter(target=>!final.nativeProofs.some(proof=>proof.targetId===target.id));
  return {commandId:request.commandId,controlScope:'native-scope',controlReceipt:{...final,replayed:receipt.replayed},queueRevision:this.queue.snapshot({includeControlReceipts:false}).revision,nativeConfirmation:queued.results.every(result=>result.nativeConfirmation==='terminal')&&!pendingNativeTargets.length?'terminal':'pending',results:queued.results,nativeResults,pendingNativeTargets};
 }
 async cancelQueueScopeExact(params){
  // Persist the complete original set and its pause before cancelling anyone.
  // This is a bounded batch of existing native controls, not a new executor.
  invariant(params.beforeEffect===undefined||typeof params.beforeEffect==='function','INVALID_QUEUE_CONTROL','Native effect validation must be a trusted callback.');
  const receipt=await this.queue.cancelScopeIntent(params),results=new Array(receipt.targets.length);let cursor=0;
  const worker=async()=>{while(cursor<receipt.targets.length){
   const index=cursor++,target=receipt.targets[index];let error=null;
   try{
    const current=this.queue.snapshot({includeControlReceipts:false}).jobs.find(job=>job.jobId===target.jobId);
    if(current){
     invariant(current.attempt===target.attempt&&JSON.stringify(reference(current))===JSON.stringify(reference(target)),'TARGET_MISMATCH','Saved scope stop belongs to another native queue attempt.');
     if(params.beforeEffect)await params.beforeEffect(target);
     await this.cancel(target.jobId,{target});await this.refresh(target.jobId);
    }
   }catch(cause){error={code:cause.code||'NATIVE_CANCEL_UNCONFIRMED'};notifyObservers(this,'diagnostic',{jobId:target.jobId,code:error.code,message:'Captured native scope cancellation remains unconfirmed.'});}
   const job=this.queue.snapshot({includeControlReceipts:false}).jobs.find(job=>job.jobId===target.jobId)??null;
   results[index]={jobId:target.jobId,projectId:target.projectId,ownerType:target.ownerType,ownerId:target.ownerId,attempt:target.attempt,nativeConfirmation:job?(TERMINAL.has(job.state)&&!job.resourceLease?'terminal':'pending'):'unavailable-history',...(error?{error}:{})};
  }};
  await Promise.all(Array.from({length:Math.min(4,receipt.targets.length)},worker));
  return {commandId:params.commandId,controlScope:'native-queue',controlReceipt:receipt,queueRevision:this.queue.snapshot({includeControlReceipts:false}).revision,nativeConfirmation:results.every(result=>result.nativeConfirmation==='terminal')&&(!receipt.nativeTargets||receipt.nativeTargets.every(target=>receipt.nativeProofs?.some(proof=>proof.targetId===target.id)))?'terminal':'pending',results,...(receipt.nativeTargets?{pendingNativeTargets:receipt.nativeTargets.filter(target=>!receipt.nativeProofs?.some(proof=>proof.targetId===target.id))}:{})};
 }
 async cancelExact(params){
  const receipt=await this.queue.cancelIntent(params);let failure=null;
  if(this.queue.snapshot({includeControlReceipts:false}).jobs.some(job=>job.jobId===params.jobId)){
   try{await this.cancel(params.jobId);await this.refresh(params.jobId);}
   catch(error){
    failure={code:error.code||'NATIVE_CANCEL_UNCONFIRMED'};const job=this.queue.snapshot({includeControlReceipts:false}).jobs.find(job=>job.jobId===params.jobId);
    if(job&&!TERMINAL.has(job.state))try{await this.queue.mark(job.jobId,'unconfirmed',{reason:'NATIVE_CANCEL_UNCONFIRMED'});}catch{}
    notifyObservers(this,'diagnostic',{jobId:params.jobId,code:failure.code,message:'Native cancellation remains unconfirmed.'});
   }
  }
  const snapshot=this.queue.snapshot({includeControlReceipts:false}),job=snapshot.jobs.find(job=>job.jobId===params.jobId)??null;
  return {commandId:params.commandId,controlReceipt:receipt,queueRevision:snapshot.revision,job,nativeConfirmation:job?(TERMINAL.has(job.state)&&!job.resourceLease?'terminal':'pending'):'unavailable-history',...(failure?{error:failure}:{})};
 }
 cancel(jobId,options={}){
  if(this.cancellations.has(jobId))return this.cancellations.get(jobId);
  const pending=this.#cancel(jobId,options).finally(()=>this.cancellations.delete(jobId));this.cancellations.set(jobId,pending);return pending;
 }
 async #cancel(jobId,options={}){
  const job=await this.queue.requestCancel(jobId,options);if(TERMINAL.has(job.state))return job;
  this.active.get(jobId)?.controller.abort("user-cancel");
  await this.#control(jobId,()=>this.adapters.get(job.ownerType).control(this.queue.job(jobId),{action:"cancel",scope:"task",queued:job.state==="waiting"}));
  if(job.state==="waiting"){
   const receipt=await this.adapters.reconcile(job);
   invariant(receipt?.terminal===true&&receipt.effectStopped===true&&receipt.state==="cancelled","NATIVE_CANCEL_UNCONFIRMED","Native queued cancellation was not saved.");
   await this.queue.mark(jobId,"cancelled",{reason:"USER_CANCEL"});return this.active.has(jobId)?this.refresh(jobId):this.queue.job(jobId);
  }
  return this.refresh(jobId);
 }
 async heartbeat(){
  if(this.closed)return;
  // Preserve adopted resource holds while explicit startup recovery runs.
  // Closed admission cannot make progress from another periodic native read;
  // slow native proofs cannot delay renewal of another project's full hold.
  for(const [jobId,entry] of this.active){try{entry.lease=await this.resources.heartbeat(entry.lease.leaseId,entry.lease.generation);}catch(error){if(this.queue.job(jobId).state==="active")await this.queue.mark(jobId,"unconfirmed",{reason:error.code||"CYCLE_HEARTBEAT_FAILED"});}}
  if(!this.ready||this.closed)return;
  if(this.heartbeating)return this.heartbeating;
  // Coalesce observations only; every tick above still renews resources.
  let pending;pending=(async()=>{
   for(const [jobId] of this.active){if(!this.ready||this.closed)return;try{await this.refresh(jobId);}catch(error){if(this.queue.job(jobId).state==="active")await this.queue.mark(jobId,"unconfirmed",{reason:error.code||"CYCLE_HEARTBEAT_FAILED"});}}
   for(const job of this.queue.snapshot({includeControlReceipts:false}).jobs.filter(job=>job.state==="unconfirmed"&&!this.active.has(job.jobId)))try{await this.refresh(job.jobId);}catch(error){notifyObservers(this,"diagnostic",{jobId:job.jobId,code:error.code||"QUEUE_RECOVERY_RETRY_FAILED",message:String(error.message)});}
   for(const job of this.queue.snapshot({includeControlReceipts:false}).jobs.filter(job=>job.stopRequested&&!TERMINAL.has(job.state)))this.#continueCancel(job.jobId);
  })().finally(()=>{if(this.heartbeating===pending)this.heartbeating=null;});this.heartbeating=pending;return pending;
 }
 #control(jobId,operation){
  const prior=this.controlTails.get(jobId)||Promise.resolve();
  const pending=prior.catch(()=>{}).then(operation).finally(()=>{if(this.controlTails.get(jobId)===pending)this.controlTails.delete(jobId);});
  this.controlTails.set(jobId,pending);return pending;
 }
 // Out-of-band physical stop proof may wait for the exact owner's metadata
 // controls to settle. Never call/await this from that owner's control tail.
 async waitForNativeControlBoundary(target){
  const check=()=>{const current=this.queue.job(target.jobId);invariant(current.attempt===target.attempt&&JSON.stringify(reference(current))===JSON.stringify(reference(target)),'TARGET_MISMATCH','Original native control attempt changed.');return current;};
  for(let pass=0;pass<64;pass++){check();const pending=this.controlTails.get(target.jobId);if(!pending)return check();await pending.catch(()=>{});}
  throw Object.assign(Error('Native controls have not reached a stable proof boundary.'),{code:'NATIVE_STOP_UNCONFIRMED'});
 }
 #continueCancel(jobId){
  if(this.closed||this.cancellations.has(jobId)||this.controlTails.has(jobId)||this.cancellations.size>=4)return;
  // Retry the accepted native stop on the existing heartbeat/recovery path;
  // never start a model or await this coordinator's own control tail here.
  this.cancel(jobId).catch(async error=>{
   const job=this.queue.snapshot({includeControlReceipts:false}).jobs.find(item=>item.jobId===jobId);
   if(job&&!TERMINAL.has(job.state))try{await this.queue.mark(jobId,'unconfirmed',{reason:'NATIVE_CANCEL_UNCONFIRMED'});}catch{}
   notifyObservers(this,'diagnostic',{jobId,code:error.code||'NATIVE_CANCEL_UNCONFIRMED',message:'Saved native cancellation remains pending.'});
  });
 }
 withNativeControl(jobId,operation){
  invariant(typeof operation==="function","INVALID_QUEUE_CONTROL","Native source control requires a callback.");this.queue.job(jobId);
  this.controlGuards.set(jobId,(this.controlGuards.get(jobId)||0)+1);
  return this.#control(jobId,operation).finally(async()=>{
   const remaining=(this.controlGuards.get(jobId)||1)-1;if(remaining)this.controlGuards.set(jobId,remaining);else this.controlGuards.delete(jobId);
   try{await this.refresh(jobId);}catch(error){
    if(!TERMINAL.has(this.queue.job(jobId).state))await this.queue.mark(jobId,"unconfirmed",{reason:"NATIVE_CONTROL_RECONCILIATION_REQUIRED"});
    notifyObservers(this,"diagnostic",{jobId,code:error.code||"NATIVE_CONTROL_RECONCILIATION_FAILED",message:String(error.message)});
   }this.wake();
  });
 }
 #resumeNative(job,entry){
  entry.controlling=true;
  this.#control(job.jobId,async()=>{
   const current=this.queue.job(job.jobId);
   if(TERMINAL.has(current.state)||current.state==="stopping"){entry.pendingResumeScope=null;return;}
   const descriptor=await this.adapters.describe(current);
   if(this.gate(current,descriptor))return;
   const pending=entry.pendingResumeControl;
   if(pending){
    const saved=this.queue.resumeScopeReadonly(pending.request);
    invariant(saved,'QUEUE_CONTROL_RECEIPT_UNAVAILABLE','Original pending resume receipt is no longer retained.');
    invariant(pending.target.attempt===current.attempt&&JSON.stringify(reference(pending.target))===JSON.stringify(reference(current)),'TARGET_MISMATCH','Pending resume belongs to another native attempt.');
    if(saved.settled.includes(job.jobId)){entry.pendingResumeScope=null;delete entry.pendingResumeControl;return;}
    if(pending.beforeEffect)await pending.beforeEffect(current);
    const proof=await this.adapters.reconcile(current);
    pending.assertEffectCurrent?.();
    if(proof?.effectActive===true&&proof?.unknown!==true&&proof?.unconfirmed!==true){await this.queue.settleResumeTarget(pending.request,pending.target,{assertCurrent:pending.assertEffectCurrent});entry.pendingResumeScope=null;entry.needsResume=false;delete entry.pendingResumeControl;return;}
    invariant(proof?.effectStopped===true&&proof?.resumeSafe===true&&proof?.unknown!==true&&proof?.unconfirmed!==true,'NATIVE_STOP_UNCONFIRMED','Pending original resume needs its exact stopped checkpoint.');
   }
   if(!await this.#prepareResume(current,entry,pending?.assertEffectCurrent))return;
   if(pending?.beforeEffect)await pending.beforeEffect(this.queue.job(job.jobId));
   pending?.assertEffectCurrent?.();
   await this.adapters.get(job.ownerType).control(this.queue.job(job.jobId),{action:"resume",scope:entry.pendingResumeScope,beforeEffect:pending?.beforeEffect,assertEffectCurrent:pending?.assertEffectCurrent});
   entry.pendingResumeScope=null;entry.needsResume=false;if(this.queue.job(job.jobId).technicalCheckpoint)await this.queue.clearTechnicalCheckpoint(job.jobId);await this.refresh(job.jobId);
   if(pending){const proof=await this.adapters.reconcile(this.queue.job(job.jobId));if(proof?.unknown!==true&&proof?.unconfirmed!==true&&(proof?.effectActive===true||proof?.terminal===true&&proof?.effectStopped===true)){await this.queue.settleResumeTarget(pending.request,pending.target,{assertCurrent:pending.assertEffectCurrent});delete entry.pendingResumeControl;}}
  }).catch(error=>notifyObservers(this,"diagnostic",{jobId:job.jobId,code:error.code||"NATIVE_RESUME_FAILED",message:String(error.message)})).finally(()=>{entry.controlling=false;});
 }
 async #prepareResume(job,entry,assertEffectCurrent){
  assertEffectCurrent?.();
  if(entry?.launching&&entry.startInvoked){
   const stopped=await this.adapters.reconcile(job);assertEffectCurrent?.();
   if(stopped?.effectStopped===true&&stopped.resumeSafe===true&&stopped.unknown!==true&&stopped.unconfirmed!==true){
    // Native stop may settle before the original start's catch/finally writes.
    // Drain that bookkeeping before its next turn can make the same job active;
    // otherwise the old start error can revoke the new dispatch's cycle grant.
    await entry.promise;assertEffectCurrent?.();
    const current=this.queue.job(job.jobId);if(TERMINAL.has(current.state))return false;
    invariant(this.active.get(job.jobId)===entry&&current.attempt===job.attempt&&JSON.stringify(reference(current))===JSON.stringify(reference(job)),"CYCLE_LEASE_REQUIRED","Stopped start bookkeeping belongs to another native cycle.");
    job=current;
   }
  }
  if(job.state!=="unconfirmed")return true;
  const proof=await this.adapters.reconcile(job);
  assertEffectCurrent?.();
  if(proof.terminal&&proof.effectStopped&&proof.unknown!==true&&proof.unconfirmed!==true){await this.refresh(job.jobId);return false;}
    invariant(entry&&proof.effectStopped===true&&proof.resumeSafe===true&&proof.unknown!==true&&proof.unconfirmed!==true,"NATIVE_STOP_UNCONFIRMED","Unknown native work cannot resume without an exact stopped checkpoint.");
  entry.lease=await this.resources.reconcileOwner({leaseId:entry.lease.leaseId,generation:entry.lease.generation,projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId});
  assertEffectCurrent?.();
   try{await this.queue.mark(job.jobId,"active",{reason:"RECOVERED_CHECKPOINT",resourceLease:entry.lease,expectedState:"unconfirmed"});}
   catch(error){
    // The shared observer can have recovered this same held checkpoint first.
    // Accept only that exact active owner/attempt/lease, never another effect.
    const current=this.queue.job(job.jobId);
    if(error.code!=="STALE_QUEUE_JOB"||current.state!=="active"||current.attempt!==job.attempt||JSON.stringify(reference(current))!==JSON.stringify(reference(job))||this.active.get(job.jobId)!==entry||current.resourceLease?.leaseId!==entry.lease.leaseId||current.resourceLease?.generation!==entry.lease.generation)throw error;
    assertEffectCurrent?.();
   }
   return true;
 }
 async recover(){
  invariant(!this.ready,"QUEUE_RECOVERY_AFTER_READY","Recover native owners before opening queue admission.");
  const results=[];
  for(const job of this.queue.snapshot({includeControlReceipts:false}).jobs){
   // A closed, never-granted waiting cycle has no runtime to inspect. Defer it
   // until the native project opens; do not create that runtime during recovery.
   // Held/active/unknown cycles still require their native proof below.
   if(!this.projectReady(job.projectId)&&job.state==="waiting"&&!job.resourceLease){results.push({jobId:job.jobId,status:"project-not-ready"});continue;}
   if(TERMINAL.has(job.state)){if(job.resourceLease)await this.refresh(job.jobId);continue;}
   const descriptor=await this.adapters.describe(job),receipt=await this.adapters.reconcile(job);
   if(receipt.terminal===true&&receipt.effectStopped===true&&receipt.unknown!==true&&receipt.unconfirmed!==true){
    if(job.state==="waiting"&&!job.resourceLease)await this.queue.mark(job.jobId,receipt.state,{reason:receipt.reason||null});
    else await this.refresh(job.jobId);continue;
   }
   if(this.queue.pendingResumeForJobReadonly?.(job.jobId)){await this.queue.mark(job.jobId,"unconfirmed",{reason:"NATIVE_CONTROL_RECONCILIATION_REQUIRED"});results.push({jobId:job.jobId,status:"original-resume-pending"});continue;}
   let lease=job.resourceLease&&this.resources.activeForProject(job.projectId).find(item=>item.leaseId===job.resourceLease.leaseId);
    if(job.state==="waiting"&&!lease&&(receipt.notStarted===true||job.technicalCheckpoint&&receipt.effectStopped===true&&receipt.resumeSafe===true&&!receipt.unknown&&!receipt.unconfirmed))continue;
   if(!lease){
    const acquired=await this.resources.acquire({projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId,claims:descriptor.claims});
    if(acquired.granted){lease=acquired.lease;await this.queue.mark(job.jobId,job.state,{resourceLease:lease});}
   }
   const confirmed=receipt.unknown!==true&&receipt.unconfirmed!==true&&(receipt.effectActive===true||receipt.effectStopped===true&&(receipt.resumeSafe===true||receipt.notStarted===true));
   if(!lease||!confirmed){await this.queue.mark(job.jobId,"unconfirmed",{reason:"RECOVERY_RECONCILIATION_REQUIRED"});results.push({jobId:job.jobId,status:"unconfirmed"});continue;}
   lease=await this.resources.reconcileOwner({leaseId:lease.leaseId,generation:lease.generation,projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId});
   const entry={lease,controller:new AbortController(),startInvoked:receipt.effectActive===true,retainedCycle:true};this.active.set(job.jobId,entry);
   await this.queue.mark(job.jobId,"active",{reason:receipt.effectActive?null:"RECOVERED_CHECKPOINT",resourceLease:lease});
   entry.needsResume=!job.stopRequested&&receipt.effectActive!==true;
   if(entry.needsResume&&receipt.resumeRequired===true)entry.pendingResumeScope="task";
   results.push({jobId:job.jobId,status:entry.needsResume?"checkpointed":"adopted"});
  }
  for(const job of this.queue.snapshot({includeControlReceipts:false}).jobs.filter(job=>job.stopRequested&&!TERMINAL.has(job.state)))this.#continueCancel(job.jobId);
  return results;
 }
 dispose(){this.closed=true;this.ready=false;clearInterval(this.timer);this.queue.off("changed",this.wake);this.resources.off("changed",this.resourceChanged);}
}
module.exports={ToolQueueCoordinator};
