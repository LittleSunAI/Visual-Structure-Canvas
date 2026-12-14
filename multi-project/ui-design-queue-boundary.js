"use strict";
const executionHeld=state=>state.hold||require("../ui-design/assistant-gates").holds(state);
const {AsyncLocalStorage}=require("node:async_hooks"),{randomUUID}=require("node:crypto"),{invariant}=require("./errors"),{physicalPath}=require("./model-source-permissions");
const TERMINAL=new Set(["completed","cancelled","error"]);
const {uiDesignClaims}=require("../ui-design/turn-adapter");
const {savedRevision}=require('./control-center-read-utils');
const GENERAL_ACTIONS=new Set(['pause-boundary','interrupt','continue']);

// One queue reference per existing addressed UI job. Roles, tools, documents,
// worker messages and the Workflow handoff stay in UiDesignRuntime/Service.
class UiDesignQueueBoundary{
 constructor({queue,coordinator,admission,runtimes,ownerForProject}){Object.assign(this,{queue,coordinator,admission,runtimes,ownerForProject});this.nativeScope=new AsyncLocalStorage();this.pending=new Map();this.running=new Map();this.generalSignals=new Map();this.generalContinuations=new Map();}
 executionActivityReadonly(){const owners=new Map();for(const promise of this.running.values()){const a=promise.nativeActivity;if(!a?.callbackActive||a.modelPending>0)continue;const row={projectId:a.ref.projectId,ownerType:'ui-design',ownerId:a.ref.ownerId,status:a.permit.signal?.aborted?'pausing':'running'},key=JSON.stringify([row.projectId,row.ownerId]);if(!owners.has(key)||row.status==='pausing')owners.set(key,row);}return [...owners.values()];}
 async observeModel(operation){const a=this.nativeScope.getStore()?.nativeActivity;if(a)a.modelPending++;try{return await operation();}finally{if(a)a.modelPending--;}}
 isNative(){return Boolean(this.nativeScope.getStore());}
 async recordExecutionContext(runtime,taskId,jobId){
  const scope=this.nativeScope.getStore(),context=this.runtimes.get(runtime.store.projectId),owner=this.ownerForProject(context);
  invariant(scope?.ref.nativeRef.taskId===taskId&&scope.ref.nativeRef.jobId===jobId&&owner.runtime===runtime,'TARGET_MISMATCH','UI start acknowledgement belongs to another native execution.');
  await runtime.store.recordExecutionContext({kind:'job',taskId,jobId,invocationId:scope.ref.commandId,sourceRoot:physicalPath(context.sourceRoot),workingRoot:physicalPath(context.workingRoot||context.sourceRoot),storeRoot:physicalPath(runtime.store.root)});
 }
 key(ref){return JSON.stringify([ref.projectId,ref.ownerId,ref.commandId]);}
 reference(runtime,taskId,job){return {projectId:runtime.store.projectId,ownerType:"ui-design",ownerId:`ui-design:${job.id}`,commandId:job.queueInvocation.commandId,nativeRef:{taskId,jobId:job.id}};}
 find(ref){return this.queue.snapshot().jobs.find(value=>value.projectId===ref.projectId&&value.ownerType===ref.ownerType&&value.ownerId===ref.ownerId&&value.commandId===ref.commandId);}
 claims(owner,taskId){return uiDesignClaims({...owner.context,ownerId:taskId});}
 permit(projectId,jobId){const scope=this.nativeScope.getStore();invariant(scope?.ref.projectId===projectId&&scope.ref.nativeRef.jobId===jobId,"CYCLE_LEASE_REQUIRED","UI role needs its original native cycle.");return scope.permit;}
 async read(ref){
  const context=this.runtimes.get(ref.projectId,{allowClosing:true}),owner=this.ownerForProject(context),state=await owner.store.read(ref.nativeRef.taskId),job=state.jobs.find(value=>value.id===ref.nativeRef.jobId),binding=job?.queueInvocation;
  invariant(binding?.commandId===ref.commandId&&ref.ownerId===`ui-design:${job.id}`&&state.projectId===ref.projectId&&binding.sourceRoot===physicalPath(context.sourceRoot)&&binding.workingRoot===physicalPath(context.workingRoot||context.sourceRoot)&&binding.storeRoot===physicalPath(owner.store.root),"TARGET_MISMATCH","Saved UI job changed its original scope.");return {owner,state,job};
 }
 async execute(runtime,input,invoke){
  const context=this.runtimes.get(runtime.store.projectId),owner=this.ownerForProject(context);invariant(owner.runtime===runtime,"TARGET_MISMATCH","UI runtime changed before queue admission.");
  const old=input.job.queueInvocation&&this.find(this.reference(runtime,input.taskId,input.job));
  if(old&&!TERMINAL.has(old.state))throw Object.assign(Error("UI invocation is already pending"),{code:"UI_DESIGN_BUSY"});
  const binding={commandId:randomUUID(),sourceRoot:physicalPath(context.sourceRoot),workingRoot:physicalPath(context.workingRoot||context.sourceRoot),storeRoot:physicalPath(owner.store.root),nativeStartAcknowledged:false,rpcAttempted:false,callbackReturned:false};
  await runtime.store.mutate(input.taskId,state=>{const job=state.jobs.find(value=>value.id===input.job.id);invariant(!executionHeld(state)&&!job.cancelRequested,"UI_DESIGN_PAUSED","UI task was held before queue binding.");job.queueInvocation=binding;});
  const ref=this.reference(runtime,input.taskId,{...input.job,queueInvocation:binding}),key=this.key(ref);let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});this.pending.set(key,{invoke,resolve,reject});
  try{await this.coordinator.accept(ref);}catch(error){this.pending.delete(key);reject(error);throw error;}return promise;
 }
 adapter(){return {describe:async ref=>{if(ref.nativeRef.invocationId)return this.implementation.describe(ref);const {owner,state,job}=await this.read(ref);return {...ref,exists:true,ready:!executionHeld(state)&&!owner.runtime.suspended&&!job.cancelRequested&&!job.queueInvocation.cancelRequested,requiresModel:true,claims:this.claims(owner,ref.nativeRef.taskId)};},start:(ref,permit)=>ref.nativeRef.invocationId?this.implementation.start(ref,permit):this.start(ref,permit),control:(ref,command)=>ref.nativeRef.invocationId?this.implementation.control(ref,command):this.control(ref,command),reconcile:ref=>this.reconcileQueued(ref)};}
 async reconcileQueued(ref){
  const proof=await (ref.nativeRef.invocationId?this.implementation.reconcile(ref):this.reconcile(ref));
  if(proof.effectStopped&&!proof.effectActive&&!proof.unknown&&!proof.unconfirmed){const owner=this.ownerForProject(this.runtimes.get(ref.projectId,{allowClosing:true}));this.scheduleGeneralContinuation(owner.runtime,ref.nativeRef.invocationId?ref.ownerId:ref.nativeRef.taskId);}
  return proof;
 }
 async dispatching(runtime,taskId,jobId){const state=await runtime.store.read(taskId),job=state.jobs.find(value=>value.id===jobId);if(!job.queueInvocation)return;this.permit(runtime.store.projectId,jobId).validate(this.claims(this.ownerForProject(this.runtimes.get(runtime.store.projectId)),taskId),{requiresModel:true});await runtime.store.mutate(taskId,saved=>{const current=saved.jobs.find(value=>value.id===jobId);invariant(!executionHeld(saved)&&!current.cancelRequested,"UI_DESIGN_PAUSED","UI dispatch was held before native start intent.");current.queueInvocation.rpcAttempted=true;});}
 async start(ref,permit,onRegistered=null){
  const {owner,state,job}=await this.read(ref),key=this.key(ref),pending=this.pending.get(key);invariant(!executionHeld(state)&&!job.cancelRequested&&!owner.runtime.suspended,"UI_DESIGN_PAUSED","UI task remains paused.");invariant(!this.running.has(key),"UI_DESIGN_BUSY","UI job is already running.");permit.validate(this.claims(owner,ref.nativeRef.taskId),{requiresModel:false});
  const nativeActivity={ref,permit,callbackActive:false,modelPending:0};
  const work=(async()=>{let result,error;await owner.store.mutate(ref.nativeRef.taskId,state=>{const binding=state.jobs.find(value=>value.id===job.id).queueInvocation;binding.nativeStartAcknowledged=true;binding.callbackReturned=false;});
   try{nativeActivity.callbackActive=true;result=await this.nativeScope.run({ref,permit,nativeActivity},async()=>{
    if(job.queueInvocation.rpcAttempted&&job.threadId&&job.turnId){const observed=await this.observeModel(()=>owner.runtime.reconcileTurn(job.threadId,job.turnId));invariant(this.exact(job,observed),"NATIVE_STOP_UNCONFIRMED","Previous UI turn is not terminal.");if(observed.status==="completed"){await owner.runtime.finish(ref.nativeRef.taskId,job.id,observed.result);return observed.result;}}
    await owner.store.mutate(ref.nativeRef.taskId,state=>{state.jobs.find(value=>value.id===job.id).queueInvocation.rpcAttempted=false;});
    return pending?pending.invoke():owner.runtime.executeQueued(ref.nativeRef.taskId,job.id);
   });}catch(cause){error=cause;}finally{nativeActivity.callbackActive=false;}
   await owner.store.mutate(ref.nativeRef.taskId,state=>{state.jobs.find(value=>value.id===job.id).queueInvocation.callbackReturned=true;});
   if(error)pending?.reject(error);else pending?.resolve(result);return result;
  })();Object.defineProperty(work,'nativeActivity',{value:nativeActivity});this.running.set(key,work);onRegistered?.();try{return await work;}finally{this.running.delete(key);this.pending.delete(key);this.scheduleGeneralContinuation(owner.runtime,ref.nativeRef.taskId);owner.runtime.changed(ref.nativeRef.taskId);}
 }
 exact(job,observation){return ["completed","interrupted","failed"].includes(observation?.status)&&(observation.threadId||observation.result?.threadId)===job.threadId&&(observation.turnId||observation.result?.turnId)===job.turnId&&job.turnId;}
 async reconcile(ref){
  const {owner,state,job}=await this.read(ref),binding=job.queueInvocation,base={...ref,notStarted:!binding.nativeStartAcknowledged&&!this.running.has(this.key(ref))};
  if(this.running.has(this.key(ref))||binding.nativeStartAcknowledged&&owner.runtime.active.get(owner.runtime.key(ref.nativeRef.taskId,job.role))?.jobId===job.id)return {...base,effectActive:true,effectStopped:false};
  if(binding.rpcAttempted&&job.threadId&&job.turnId&&owner.runtime.inspectTurn){try{const proof=await owner.runtime.inspectTurn(ref.nativeRef.taskId,job.id);if(!proof.effectStopped||proof.effectActive||proof.unknown)return {...base,effectStopped:false,unconfirmed:true};}catch{return {...base,effectStopped:false,unconfirmed:true};}}
  let observed=null;
  const returned=Boolean(binding.callbackReturned&&job.result&&!job.errorCode&&job.threadId&&job.turnId);
  if(binding.rpcAttempted&&!returned){if(!job.threadId||!job.turnId)return {...base,effectStopped:false,unconfirmed:true};observed=await owner.runtime.reconcileTurn(job.threadId,job.turnId);if(!this.exact(job,observed))return {...base,effectStopped:false,unconfirmed:true};}
  const requests=this.admission.snapshot().requests.filter(value=>value.projectId===ref.projectId&&value.ownerType==="auxiliary"&&value.ownerId===ref.ownerId&&["running","pausing","unconfirmed"].includes(value.status));
  for(const request of requests){const native=request.nativeEffect||request.nativeDispatch;if(!observed||native?.threadId!==job.threadId||native?.turnId!==job.turnId)return {...base,effectStopped:false,unconfirmed:true};const settled=await this.admission.reconcileNativeTurn({projectId:ref.projectId,ownerType:request.ownerType,ownerId:ref.ownerId,commandId:request.idempotencyKey,threadId:job.threadId,turnId:job.turnId,status:observed.status}),runtime=this.runtimes.get(ref.projectId,{allowClosing:true});if(settled.includes(request.requestId)&&runtime.activeExecutions.get(ref.ownerId)?.admissionLeaseId===request.lease?.leaseId)runtime.activeExecutions.delete(ref.ownerId);}
  if(this.admission.snapshot().requests.some(value=>value.projectId===ref.projectId&&value.ownerType==="auxiliary"&&value.ownerId===ref.ownerId&&["running","pausing","unconfirmed"].includes(value.status)))return {...base,effectStopped:false,unconfirmed:true};
  if(binding.callbackReturned&&job.result&&!job.errorCode)return {...base,terminal:true,state:job.result.outcome==="error"?"error":"completed",effectStopped:true};
  if(binding.cancelRequested||job.cancelRequested){await owner.store.mutate(ref.nativeRef.taskId,saved=>{const current=saved.jobs.find(value=>value.id===job.id);if(current.status!=='complete')current.status='cancelled';});return {...base,terminal:true,state:"cancelled",effectStopped:true};}
  if(base.notStarted)return {...base,effectStopped:true};
  if(!binding.callbackReturned&&!observed)return {...base,effectStopped:false,unconfirmed:true};

  return {...base,effectStopped:true,resumeSafe:true,resumeRequired:!executionHeld(state)&&!owner.runtime.suspended&&["turn_interrupted","usage_limit_exceeded","ADMISSION_CLOSED","PROVIDER_ACCESS_BLOCKED","GLOBAL_PAUSE","PROJECT_PAUSE","PAUSE_PENDING","application_closing","account_switch_interrupted","UI_DESIGN_PAUSED","UI_ASSISTANT_WAIT"].includes(job.errorCode)};
 }
 async control(ref,command){
  const {owner,state,job}=await this.read(ref),key=this.key(ref);
  if(command.nativeIntent?.kind==='ui-task'){
   this.assertGeneralIntent(state,command.nativeIntent);await command.beforeEffect?.(ref);command.assertEffectCurrent?.();
   // Soft holds close the next native dispatch. Fast was already signalled
   // outside this queue control tail, so a newer intent is never blocked by it.
   if(command.action==='pause')return;
  }
  if(command.action==="resume"){if(state.hold||state.executionStopProofRequired||owner.runtime.suspended)return;const proof=await this.reconcile(ref);if(proof.terminal||proof.effectActive&&!proof.unconfirmed)return;invariant(proof.notStarted||proof.effectStopped&&proof.resumeSafe,"NATIVE_STOP_UNCONFIRMED","UI continuation needs an exact stopped checkpoint.");if(proof.notStarted)return;const queued=this.find(ref);let ready,failed;const registered=new Promise((resolve,reject)=>{ready=resolve;failed=reject;});void this.start(ref,{validate:(claims,options)=>this.coordinator.validateCycle(queued.jobId,claims,options)},ready).then(()=>this.coordinator.refresh(queued.jobId)).catch(error=>{failed(error);owner.runtime.emit('runtime-error',{taskId:ref.nativeRef.taskId,role:job.role,message:error.message});});await registered;return;}
  invariant(["pause","cancel"].includes(command.action),"INVALID_QUEUE_CONTROL","Unknown UI control.");
  if(command.action==="cancel")await owner.store.mutate(ref.nativeRef.taskId,state=>{state.jobs.find(value=>value.id===job.id).queueInvocation.cancelRequested=true;});
  await owner.runtime.suspendJob(ref.nativeRef.taskId,job.id);
  if(!job.queueInvocation.nativeStartAcknowledged){this.pending.get(key)?.reject(Object.assign(Error("UI job paused before dispatch"),{code:"UI_DESIGN_PAUSED"}));this.pending.delete(key);}
 }
 async pauseTask(runtime,taskId){
  await runtime.store.mutate(taskId,state=>{state.hold=true;});const state=await runtime.store.read(taskId);
  for(const job of state.jobs.filter(value=>value.queueInvocation)){const ref=this.reference(runtime,taskId,job),queued=this.find(ref);if(queued&&!TERMINAL.has(queued.state)){await this.coordinator.pause({scope:"task",jobId:queued.jobId,paused:true});if(queued.state==="waiting")await this.control(ref,{action:"pause",scope:"task"});}}
  for(const handoff of (state.implementationHandoffs||[]).filter(h=>h.status!=="historical")){const queued=this.implementation?.find(this.implementation.reference(state.projectId,taskId,handoff.handoffId));if(queued&&!TERMINAL.has(queued.state))await this.coordinator.pause({scope:"task",jobId:queued.jobId,paused:true});}
  return this.nativeScope.run({control:true},()=>runtime.pause(taskId));
 }
 async controlTask(runtime,taskId,request){
  const committed=await runtime.store.commitControl(taskId,{...request,captureTargets:state=>{
   const key=ref=>JSON.stringify([ref.projectId,ref.ownerType,ref.ownerId,ref.commandId]),jobs=new Map(this.queue.snapshot().jobs.map(job=>[key(job),job]));
   const selected=(ref,fallback)=>{const job=jobs.get(key(ref));if(!job)return fallback;invariant(Object.keys(job.nativeRef).length===Object.keys(ref.nativeRef).length&&Object.entries(job.nativeRef).every(([key,value])=>ref.nativeRef[key]===value),'TARGET_MISMATCH','UI control queue reference changed.');return !TERMINAL.has(job.state)||Boolean(job.resourceLease);};
   return {jobIds:state.jobs.filter(job=>job.queueInvocation?selected(this.reference(runtime,taskId,job),job.status!=='complete'&&!job.cancelRequested):job.status!=='complete'&&!job.cancelRequested).map(job=>job.id),handoffIds:(state.implementationHandoffs||[]).filter(handoff=>handoff.status!=='historical'&&(this.implementation?selected(this.implementation.reference(state.projectId,taskId,handoff.handoffId),!['completed','stopped'].includes(handoff.status)):!['completed','stopped'].includes(handoff.status))).map(handoff=>handoff.handoffId)};
  }});
  return this.applyTaskControl(runtime,taskId,committed,request.effectGuard||request.beforeCommit);
 }
 async applyTaskControl(runtime,taskId,committed,beforeCommit){
  if(GENERAL_ACTIONS.has(committed.controlReceipt.action)||committed.controlReceipt.action==='resume'&&committed.state.executionStopProofRequired)return this.applyGeneralTaskControl(runtime,taskId,committed,beforeCommit);
  const receipt=committed.controlReceipt,desiredHold=receipt.action!=='resume';
  const ack={accepted:true,commandId:receipt.commandId,controlReceipt:receipt,nativeConfirmation:'pending'};
  if(!committed.current||committed.state.hold!==desiredHold)return {...ack,superseded:true};
  const guard=async()=>{
   await beforeCommit();const latest=await runtime.store.readReadonly(taskId),known=runtime.store.controlReceipt(latest,{commandId:receipt.commandId},receipt.fingerprint);
   invariant(!latest.recoveryWarning&&known&&latest.controlReceipts.at(-1).commandId===receipt.commandId&&latest.hold===desiredHold,'UI_CONTROL_SUPERSEDED','A newer UI control owns this task.');return latest;
  };
  const queueJobs=[],errors=[];let incomplete=false;
  try{
   const state=await guard(),jobsById=new Map(state.jobs.map(job=>[job.id,job])),handoffsById=new Map((state.implementationHandoffs||[]).map(handoff=>[handoff.handoffId,handoff]));
   const apply=async(ref,queued)=>{
    if(!queued)return;
    queueJobs.push(queued.jobId);if(TERMINAL.has(queued.state))return;
    const target={jobId:queued.jobId,projectId:queued.projectId,ownerType:queued.ownerType,ownerId:queued.ownerId,attempt:queued.attempt,nativeRef:queued.nativeRef};
    try{
     if(receipt.action==='stop')await this.coordinator.cancel(queued.jobId,{target,beforeCommit:guard});
     else if(!queued.stopRequested){
      await this.coordinator.pause({scope:'task',jobId:queued.jobId,paused:desiredHold,target,beforeCommit:guard});
      if(desiredHold&&queued.state==='waiting'){await guard();await this.adapter().control(ref,{action:'pause',scope:'task'});}
     }
    }catch(error){await guard();incomplete=true;errors.push({jobId:queued.jobId,code:error.code||'UI_NATIVE_CONTROL_UNCONFIRMED'});}
   };
   for(const jobId of receipt.jobIds){
    const job=jobsById.get(jobId);invariant(job,'TARGET_MISMATCH','Captured UI job disappeared.');
    const ref=job.queueInvocation?this.reference(runtime,taskId,job):null,queued=ref&&this.find(ref);
    if(receipt.action==='resume'&&job.cancelRequested){if(queued)await this.coordinator.refresh(queued.jobId);continue;}
    await apply(ref,queued);
    if(!queued&&desiredHold&&(runtime.active.get(runtime.key(taskId,job.role))?.jobId===job.id||job.threadId&&job.turnId)){
     await guard();try{await runtime.suspendJob(taskId,job.id);}catch(error){await guard();incomplete=true;errors.push({jobId,code:error.code||'UI_NATIVE_STOP_UNCONFIRMED'});}
     if(runtime.active.get(runtime.key(taskId,job.role))?.jobId===job.id)incomplete=true;
     if(job.threadId&&job.turnId){const proof=runtime.inspectTurn?await runtime.inspectTurn(taskId,job.id):null;if(!proof?.effectStopped||proof.effectActive||proof.unknown)incomplete=true;}
    }
   }
   for(const handoffId of receipt.handoffIds){
    const handoff=handoffsById.get(handoffId);
    invariant(handoff&&handoff.status!=='historical'&&this.implementation,'UI_PARENT_UNCONFIRMED','Captured UI implementation is unavailable.');
    const ref=this.implementation.reference(state.projectId,taskId,handoffId),queued=this.implementation.find(ref);
    if(receipt.action==='resume'&&handoff.cancelRequested){if(queued)await this.coordinator.refresh(queued.jobId);continue;}
    if(!queued){incomplete=true;continue;}await apply(ref,queued);
   }
   await guard();
   if(receipt.action==='resume')await runtime.recover(taskId,{resourceAvailable:true});
   runtime.changed(taskId);
   const snapshot=this.queue.snapshot(),jobs=queueJobs.map(jobId=>snapshot.jobs.find(job=>job.jobId===jobId));
   const stopped=!incomplete&&jobs.every(job=>job&&!job.resourceLease&&TERMINAL.has(job.state));
   return {...ack,nativeConfirmation:receipt.action==='stop'&&stopped?'terminal':receipt.action==='resume'&&!incomplete?'continued':'pending',jobIds:queueJobs,...(errors.length?{errors}:{} )};
  }catch(error){
   if(error.code==='UI_CONTROL_SUPERSEDED')return {...ack,superseded:true};
   // An acknowledged native intent survives a failed effect/proof read.
   return {...ack,error:{code:error.code||'UI_NATIVE_CONTROL_UNCONFIRMED'}};
  }
 }
 assertGeneralIntent(state,intent){
  const receipt=state.controlReceipts?.at(-1);invariant(intent.taskId===state.taskId&&receipt?.commandId===intent.commandId&&receipt.fingerprint===intent.fingerprint,'UI_CONTROL_SUPERSEDED','A newer native UI intent owns this task.');
 }
 nativeGeneralGuard(runtime,taskId){
  const captured=this.runtimes.get(runtime.store.projectId,{allowClosing:true}),roots=['sourceRoot','workingRoot','canvasStoreRoot'].map(key=>physicalPath(captured[key]||captured.sourceRoot));
  return async()=>{const current=this.runtimes.get(runtime.store.projectId,{allowClosing:true});invariant(this.ownerForProject(current).runtime===runtime&&['sourceRoot','workingRoot','canvasStoreRoot'].every((key,index)=>physicalPath(current[key]||current.sourceRoot)===roots[index]),'TARGET_MISMATCH','UI control lost its captured native roots.');};
 }
 signalGeneralInterrupt(runtime,taskId,state,receipt,guard){
  const key=JSON.stringify([state.projectId,taskId,receipt.commandId]);if(this.generalSignals.has(key))return;
  const targets=receipt.jobIds.map(jobId=>{const job=state.jobs.find(j=>j.id===jobId);invariant(job,'TARGET_MISMATCH','Captured UI job disappeared.');return {job,expected:{active:runtime.active.get(runtime.key(taskId,job.role))||null,threadId:job.threadId,turnId:job.turnId}};});
  const work=(async()=>{
   await guard();const calls=[];
   for(const {job,expected} of targets)if(!job.cancelRequested)calls.push(Promise.resolve().then(async()=>{await guard();await runtime.suspendJob(taskId,job.id,expected);}));
   for(const handoffId of receipt.handoffIds){invariant(this.implementation,'UI_PARENT_UNCONFIRMED','Native UI child control is unavailable.');const ref=this.implementation.reference(state.projectId,taskId,handoffId);calls.push(Promise.resolve().then(async()=>{await guard();await this.implementation.control(ref,{action:'pause',scope:'parent',interruptHeld:true,beforeEffect:guard});}));}
   const settled=await Promise.allSettled(calls);for(const result of settled)if(result.status==='rejected'&&result.reason.code!=='UI_CONTROL_SUPERSEDED')runtime.emit('runtime-error',{taskId,message:result.reason.message});
  })().catch(error=>{if(error.code!=='UI_CONTROL_SUPERSEDED')runtime.emit('runtime-error',{taskId,message:error.message});}).finally(()=>{this.generalSignals.delete(key);this.scheduleGeneralContinuation(runtime,taskId);});
  this.generalSignals.set(key,work);
 }
 async proveGeneralStopped(runtime,taskId,receipt,guard){
  let state=await guard();
  if([...this.generalSignals.keys()].some(key=>{const scope=JSON.parse(key);return scope[0]===state.projectId&&scope[1]===taskId;}))return null;
  for(const jobId of receipt.jobIds){
   const job=state.jobs.find(j=>j.id===jobId);invariant(job,'TARGET_MISMATCH','Captured UI proof job disappeared.');
   const ref=job.queueInvocation?this.reference(runtime,taskId,job):null,queued=ref&&this.find(ref);
   if(queued){const proof=await this.reconcile(ref);if(proof.effectStopped!==true||proof.effectActive||proof.unknown||proof.unconfirmed)return null;}
   else{
    if(runtime.active.get(runtime.key(taskId,job.role))?.jobId===job.id)return null;
    if(job.threadId&&job.turnId){const proof=runtime.inspectTurn?await runtime.inspectTurn(taskId,job.id):await runtime.reconcileTurn(job.threadId,job.turnId);if(runtime.inspectTurn?proof.effectStopped!==true||proof.effectActive||proof.unknown:!this.exact(job,proof))return null;}
   }
  }
  for(const handoffId of receipt.handoffIds){invariant(this.implementation,'UI_PARENT_UNCONFIRMED','Native UI child proof is unavailable.');const ref=this.implementation.reference(state.projectId,taskId,handoffId),proof=await this.implementation.reconcile(ref);if(proof.effectStopped!==true||proof.effectActive||proof.unknown||proof.unconfirmed)return null;}
  state=await guard();return {taskRevision:savedRevision(state)};
 }
 async applyGeneralTaskControl(runtime,taskId,committed,beforeCommit){
  const receipt=committed.controlReceipt,continuing=['continue','resume'].includes(receipt.action),ack={accepted:true,commandId:receipt.commandId,controlReceipt:receipt,nativeConfirmation:'pending'};let expectedHold=committed.state.hold;
  if(!committed.current)return {...ack,superseded:true};
  // An accepted immediate interrupt survives a newer Continue/soft intent.
  // Its captured controller/turn cannot reach a subsequent native execution.
  if(receipt.action==='interrupt')this.signalGeneralInterrupt(runtime,taskId,committed.state,receipt,this.nativeGeneralGuard(runtime,taskId));
  const intent={kind:'ui-task',taskId,commandId:receipt.commandId,fingerprint:receipt.fingerprint};
  const guard=async()=>{await beforeCommit();const state=await runtime.store.readReadonly(taskId);invariant(!state.recoveryWarning,'UI_CONTROL_RECOVERY_REQUIRED','Backup UI state cannot authorize effects.');runtime.store.controlReceipt(state,{commandId:receipt.commandId},receipt.fingerprint);this.assertGeneralIntent(state,intent);invariant(state.hold===expectedHold,'UI_CONTROL_SUPERSEDED','Native UI hold changed.');return state;};
  try{
   let state=await guard();
   if(continuing&&state.executionStopProofRequired){
    const proof=await this.proveGeneralStopped(runtime,taskId,receipt,guard);if(!proof)return ack;
    state=await runtime.store.confirmExecutionResume(taskId,{commandId:receipt.commandId,beforeCommit:async current=>{await beforeCommit();invariant(savedRevision(current)===proof.taskRevision,'UI_CONTROL_SUPERSEDED','UI proof snapshot changed before continuation.');invariant(![...runtime.active.keys()].some(key=>key.startsWith(taskId+'/')),'UI_NATIVE_STOP_UNCONFIRMED','A native UI role is still active.');}});expectedHold=false;
   }
   const refs=[];
   for(const jobId of receipt.jobIds){const job=state.jobs.find(j=>j.id===jobId);invariant(job,'TARGET_MISMATCH','Captured UI job disappeared.');if(job.queueInvocation)refs.push(this.reference(runtime,taskId,job));}
   for(const handoffId of receipt.handoffIds){invariant(this.implementation,'UI_PARENT_UNCONFIRMED','Captured UI implementation is unavailable.');refs.push(this.implementation.reference(state.projectId,taskId,handoffId));}
   for(const ref of refs){await guard();const queued=ref.nativeRef.invocationId?this.implementation.find(ref):this.find(ref);invariant(queued,'UI_NATIVE_CONTROL_UNCONFIRMED','Captured UI queue job is unavailable.');if(TERMINAL.has(queued.state))continue;invariant(!queued.stopRequested,'UI_CONTROL_SUPERSEDED','Native cancellation cannot become a general continuation.');await this.coordinator.pause({scope:'task',jobId:queued.jobId,paused:!continuing,target:{jobId:queued.jobId,projectId:queued.projectId,ownerType:queued.ownerType,ownerId:queued.ownerId,attempt:queued.attempt,nativeRef:queued.nativeRef},nativeIntent:intent,beforeCommit:guard,beforeEffect:guard});}
   await guard();if(continuing)await runtime.recover(taskId,{resourceAvailable:true});runtime.changed(taskId);return ack;
  }catch(error){return error.code==='UI_CONTROL_SUPERSEDED'?{...ack,superseded:true}:{...ack,error:{code:error.code||'UI_NATIVE_CONTROL_UNCONFIRMED'}};}
 }
 scheduleGeneralContinuation(runtime,taskId){
  const key=JSON.stringify([runtime.store.projectId,taskId]);if(this.generalContinuations.has(key))return;
  const work=new Promise(resolve=>setImmediate(resolve)).then(async()=>{
   const state=await runtime.store.readReadonly(taskId),receipt=state.controlReceipts?.at(-1);if(!receipt||!['continue','resume'].includes(receipt.action)||!state.executionStopProofRequired)return;
   invariant(!state.recoveryWarning,'UI_CONTROL_RECOVERY_REQUIRED','Backup UI state cannot resume effects.');
   await this.applyGeneralTaskControl(runtime,taskId,{state,controlReceipt:receipt,current:true},this.nativeGeneralGuard(runtime,taskId));
  }).catch(error=>runtime.emit('runtime-error',{taskId,message:error.message})).finally(()=>this.generalContinuations.delete(key));this.generalContinuations.set(key,work);
 }
 async recoverTask(runtime,taskId,{resume=false}={}){
  if(resume)await runtime.store.mutate(taskId,state=>{invariant(!state.executionStopProofRequired,'NATIVE_STOP_UNCONFIRMED','Immediate UI interruption still needs native proof.');state.hold=false;});const state=await runtime.store.read(taskId);
  for(const job of state.jobs.filter(value=>value.queueInvocation)){const ref=this.reference(runtime,taskId,job),queued=this.find(ref);if(!queued)await this.coordinator.accept(ref);const current=this.find(ref);if(!TERMINAL.has(current.state)){if(resume)await this.coordinator.pause({scope:"task",jobId:current.jobId,paused:false});else await this.coordinator.refresh(current.jobId);}}
  if(this.implementation)for(const handoff of (state.implementationHandoffs||[]).filter(h=>h.status!=="historical")){const ref=this.implementation.reference(state.projectId,taskId,handoff.handoffId);if(!this.implementation.find(ref))await this.coordinator.accept(ref);const queued=this.implementation.find(ref);if(!TERMINAL.has(queued.state)){if(resume)await this.coordinator.pause({scope:"task",jobId:queued.jobId,paused:false});else await this.coordinator.refresh(queued.jobId);}}
 }
 async retains(runtime,taskId,job){if(!job.queueInvocation)return false;const queued=this.find(this.reference(runtime,taskId,job));return Boolean(queued&&!TERMINAL.has(queued.state));}
 async settled(runtime,taskId,jobId){const state=await runtime.store.read(taskId),job=state.jobs.find(value=>value.id===jobId);if(job?.queueInvocation){const queued=this.find(this.reference(runtime,taskId,job));if(queued)await this.coordinator.refresh(queued.jobId);}}
 async adopt(context){
  const owner=this.ownerForProject(context),tasks=await owner.store.list();
  for(const task of tasks){if(task.error)continue;for(const job of (await owner.store.read(task.taskId)).jobs)if(job.queueInvocation){const ref=this.reference(owner.runtime,task.taskId,job);if(!this.find(ref))await this.coordinator.accept(ref);}}
  if(this.implementation)await this.implementation.adopt(owner);
  // Resume the persisted native intent at the existing adoption boundary, not
  // from a readonly Center request or a second recovery timer/scheduler.
  for(const task of tasks){
   if(task.error)continue;const state=await owner.store.readReadonly(task.taskId),receipt=state.controlReceipts?.at(-1);
   if(!receipt||!GENERAL_ACTIONS.has(receipt.action)&&!(receipt.action==='resume'&&state.executionStopProofRequired)&&state.hold!==(receipt.action!=='resume'))continue;
   invariant(!state.recoveryWarning,'UI_CONTROL_RECOVERY_REQUIRED','A backup task cannot replay native control.');owner.store.controlReceipt(state,{commandId:receipt.commandId},receipt.fingerprint);
   await this.applyTaskControl(owner.runtime,task.taskId,{state,controlReceipt:{...receipt,replayed:true},current:true},async()=>{
    const current=this.runtimes.get(context.projectId,{allowClosing:true});
    invariant(this.ownerForProject(current)===owner&&['sourceRoot','workingRoot','canvasStoreRoot'].every(key=>physicalPath(current[key]||current.sourceRoot)===physicalPath(context[key]||context.sourceRoot)),'TARGET_MISMATCH','UI recovery changed its native project binding.');
   });
  }
 }
}
module.exports={UiDesignQueueBoundary};


