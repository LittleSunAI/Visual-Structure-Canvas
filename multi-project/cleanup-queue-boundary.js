"use strict";
const {AsyncLocalStorage}=require("node:async_hooks"),{invariant}=require("./errors"),{physicalPath}=require("./model-source-permissions"),{cleanupClaims}=require("../project-cleanup/lifecycle-adapter");
const TERMINAL=new Set(["completed","cancelled","error"]);
const nativeReference=value=>({projectId:value.projectId,ownerType:"project-cleanup",ownerId:value.sessionId,commandId:value.commandId,nativeRef:{operationId:value.operationId,sessionId:value.sessionId}});
class CleanupQueueBoundary{
 constructor({service,receipts,queue,coordinator,contextForProject,observeStopped}){Object.assign(this,{service,receipts,queue,coordinator,contextForProject,observeStopped});this.pending=new Map();this.running=new Map();this.nativeScope=new AsyncLocalStorage();this.commandExecutor=new (require("./native-command-executor").NativeCommandExecutor)({receipts,replay:(saved,request)=>this.replayCommand(saved,request)});}
 executeCommand(request){return this.commandExecutor.execute(request);}
 executionActivityReadonly(){
  const owners=new Map(),rank={unconfirmed:1,running:2,pausing:3};
  for(const promise of this.running.values()){const a=promise.nativeActivity;if(!a?.callbackActive||a.record?.modelPending===true)continue;const status=a.record?.controller?.signal.aborted?'pausing':'running',key=JSON.stringify([a.projectId,a.ownerId]),row={projectId:a.projectId,ownerType:'project-cleanup',ownerId:a.ownerId,status};if(!owners.has(key)||rank[status]>rank[owners.get(key).status])owners.set(key,row);}
  return [...owners.values()];
 }
 async replayCommand(saved,{runtime,args}){let sessionId=args[0]?.sessionId;if(saved.nativeRef){const receipt=await this.receipts.read(saved.projectId,saved.nativeRef.operationId);invariant(receipt?.commandId===saved.commandId&&receipt.commandFingerprint===saved.fingerprint,"TARGET_MISMATCH","Native cleanup command reference changed.");const ref=nativeReference(receipt);await this.read(ref);await this.coordinator.accept(ref);sessionId=receipt.sessionId;}return sessionId?this.service.session({projectId:saved.projectId,sessionId}):this.service.overview({projectId:saved.projectId});}
 key(ref){return JSON.stringify([ref.projectId,ref.nativeRef.operationId]);}
 isNativeControl(){return Boolean(this.nativeScope.getStore());}
 controlCenterAdapter(options){return require('../project-cleanup/center-control').createAdapter({owner:this,...options});}
 async controlExecution(projectId,request,{centerBinding=null,beforeCommit=null}={}){
  const policy=require('../project-cleanup/execution-control'),fingerprint=policy.validate(request),state=await this.service.store.readStateReadonly(projectId,request.sessionId,{maxBytes:4*1024*1024}),known=(state?.generalExecutionReceipts||[]).find(row=>row.commandId===request.commandId);
  if(known){invariant(known.fingerprint===fingerprint,'EXECUTION_CONTROL_CONFLICT','Cleanup command was already accepted with a different target.');if(centerBinding)invariant(require('./control-center-read-utils').savedRevision(known.centerBinding)===require('./control-center-read-utils').savedRevision(centerBinding),'EXECUTION_CONTROL_CONFLICT','Cleanup Center binding changed.');
   const native=await this.receipts.readReadonly(projectId,request.operationId),runtime=await this.contextForProject(projectId),paths=this.service.store.sessionPaths(projectId,request.sessionId);invariant(native?.projectId===String(projectId)&&native.sessionId===request.sessionId&&native.operationId===request.operationId&&native.sourceRoot===physicalPath(runtime.sourceRoot)&&native.sourceRoot===physicalPath(state.projectRoot)&&native.targetRoot===physicalPath(runtime.workingRoot||runtime.sourceRoot)&&native.targetRoot===physicalPath(state.targetRoot)&&native.artifactRoot===physicalPath(paths.root)&&native.workspaceRoot===physicalPath(paths.workspace),'TARGET_MISMATCH','Original cleanup receipt scope changed.');
   if(state.generalExecutionControl?.commandId!==known.commandId||TERMINAL.has(native.state))return {accepted:true,receipt:known,replayed:true,superseded:true};
  }
  const captured=await this.executionContextReadonly(projectId),ref=captured.context?.reference;
  if(known&&(captured.status!=='available'||captured.context.revision!==request.contextRevision||ref?.nativeRef.operationId!==request.operationId||!captured.allowedActions.includes(request.action==='CONTINUE'?'continue':request.action==='PAUSE_BOUNDARY'?'pause':'interrupt')))return {accepted:true,receipt:known,replayed:true,superseded:true};
  invariant(captured.status==='available'&&captured.context.revision===request.contextRevision&&ref.ownerId===request.sessionId&&ref.nativeRef.operationId===request.operationId,'TARGET_MISMATCH','General cleanup target changed.');
  const assertContext=async()=>{const current=await this.receipts.readExecutionContextReadonly(projectId,{ownerType:'project-cleanup'});invariant(current?.context.revision===request.contextRevision&&JSON.stringify(current.context.reference)===JSON.stringify(ref)&&!TERMINAL.has(this.queue.job(ref.jobId).state)&&!this.queue.job(ref.jobId).stopRequested,'TARGET_MISMATCH','Original cleanup execution is no longer controllable.');};
  const accepted=await this.service.store.commitExecutionControl(projectId,ref.ownerId,request,{beforeCommit:async()=>{await beforeCommit?.();await assertContext();},centerBinding,sourceQueueRevision:()=>this.queue.snapshot({includeControlReceipts:false}).revision});
  const assertIntent=async()=>{await assertContext();const state=await this.service.store.readStateReadonly(projectId,ref.ownerId,{maxBytes:4*1024*1024});invariant(state.generalExecutionControl?.revision===accepted.receipt.revision&&state.generalExecutionControl.commandId===accepted.receipt.commandId,'EXECUTION_CONTROL_CONFLICT','Cleanup intent was superseded.');};
  // Lost ACK replay cannot reinstate an older hold or pending continuation.
  try{await assertIntent();}catch(error){if(error.code==='EXECUTION_CONTROL_CONFLICT')return accepted;throw error;}
  if(accepted.receipt.action==='INTERRUPT_NOW')this.service.requestExecutionInterrupt({projectId,sessionId:ref.ownerId});
  const nativeIntent={operationId:ref.nativeRef.operationId,revision:accepted.receipt.revision,commandId:accepted.receipt.commandId};
  void this.coordinator.pause({scope:'task',jobId:ref.jobId,paused:accepted.receipt.action!=='CONTINUE',nativeIntent,beforeCommit:assertIntent,beforeEffect:assertIntent}).catch(error=>{if(error.code!=='EXECUTION_CONTROL_CONFLICT')this.service.emit('control-diagnostic',{projectId,sessionId:ref.ownerId,code:error.code||'NATIVE_CONTROL_UNCONFIRMED'});});
  this.service.emit('changed',{projectId,sessionId:ref.ownerId});return accepted;
 }
 async prepareTaskControl(ref,command){
  if(command.nativeIntent)return;
  const state=await this.service.store.readStateReadonly(ref.projectId,ref.ownerId,{maxBytes:4*1024*1024});
  if(!state.generalExecutionControl||(state.generalExecutionControl.sourceQueueRevision??-1)>=command.controlRevision)return;
  const pointer=await this.receipts.readExecutionContextReadonly(ref.projectId,{ownerType:'project-cleanup'});
  invariant(pointer?.context.reference.jobId===ref.jobId&&pointer.context.reference.attempt===ref.attempt,'TARGET_MISMATCH','Queue control targets another retained cleanup execution.');
  const request={commandId:'queue-'+(command.controlCommandId||String(command.controlRevision)),action:command.paused?'PAUSE_BOUNDARY':'CONTINUE',sessionId:ref.ownerId,operationId:ref.nativeRef.operationId,contextRevision:pointer.context.revision,expectedStateRevision:state.revision,expectedControlRevision:state.generalExecutionControl.revision};
  await this.service.store.commitExecutionControl(ref.projectId,ref.ownerId,request,{sourceQueueRevision:()=>command.controlRevision,beforeCommit:async()=>{await command.beforeEffect?.(ref);command.assertEffectCurrent?.();const job=this.queue.job(ref.jobId);invariant(job.manualPaused===command.paused&&!job.stopRequested,'EXECUTION_CONTROL_CONFLICT','Local cleanup pause was superseded.');}});
  this.service.emit('changed',{projectId:ref.projectId,sessionId:ref.ownerId});
 }
 async executionContextReadonly(projectId,{signal}={}){
  const saved=await this.receipts.readExecutionContextReadonly(String(projectId),{ownerType:'project-cleanup',signal});if(!saved)return {status:'unavailable',reason:'NATIVE_EXECUTION_NOT_RECORDED'};
  const {context,receipt}=saved,ref=context.reference,runtime=await this.contextForProject(String(projectId)),state=await this.service.store.readStateReadonly(String(projectId),ref.ownerId,{signal,maxBytes:4*1024*1024}),paths=this.service.store.sessionPaths(String(projectId),ref.ownerId);
  invariant(state?.projectId===String(projectId)&&state.sessionId===ref.ownerId&&receipt.sourceRoot===physicalPath(runtime.sourceRoot)&&receipt.sourceRoot===physicalPath(state.projectRoot)&&receipt.targetRoot===physicalPath(runtime.workingRoot||runtime.sourceRoot)&&receipt.targetRoot===physicalPath(state.targetRoot)&&receipt.artifactRoot===physicalPath(paths.root)&&receipt.workspaceRoot===physicalPath(paths.workspace),'TARGET_MISMATCH','Retained cleanup execution scope changed.');
  const job=this.queue.job(ref.jobId);invariant(job.projectId===ref.projectId&&job.ownerType===ref.ownerType&&job.ownerId===ref.ownerId&&job.commandId===ref.commandId&&job.attempt===ref.attempt&&JSON.stringify(job.nativeRef)===JSON.stringify(ref.nativeRef),'TARGET_MISMATCH','Retained cleanup queue attempt changed.');
  const available=!TERMINAL.has(job.state)&&!job.stopRequested&&!['COMPLETED','REVIEWING','FAILED','RECOVERY_REQUIRED'].includes(state.status)&&!state.accountSwitchPending&&!state.lastError?.nativeEffectUnknown,holding=state.pauseRequested||state.stopRequested||job.manualPaused,allowedActions=available?['pause','interrupt',...(holding?['continue']:[])]:[];
  return {status:'available',context,revision:require('./control-center-read-utils').savedRevision([context.reference,state.revision,receipt.state,receipt.effectStopped,job.manualPaused]),stateRevision:state.revision,controlRevision:state.generalExecutionControl?.revision||0,executionControl:state.generalExecutionControl||null,stopProofRequired:state.executionStopProofRequired===true,title:state.title,statusLabel:state.status,receiptState:receipt.state,effectStopped:receipt.effectStopped===true,effectUnconfirmed:receipt.state==='unconfirmed'||receipt.error?.nativeEffectUnknown===true||state.lastError?.nativeEffectUnknown===true||job.state==='unconfirmed',busy:this.running.has(this.key(ref)),manualPaused:job.manualPaused===true,allowedActions};
 }
 find(receipt){return this.queue.snapshot().jobs.find(job=>job.projectId===receipt.projectId&&job.ownerType==="project-cleanup"&&job.nativeRef.operationId===receipt.operationId);}
 hasPending(projectId){return !this.isNativeControl()&&this.queue.snapshot().jobs.some(job=>job.projectId===String(projectId)&&job.ownerType==="project-cleanup"&&!TERMINAL.has(job.state));}
 async markInvocation(projectId,sessionId,operationId,patch){
  const receipt=await this.receipts.read(projectId,operationId);
  if(receipt?.kind==="advisor"){const file=`advisor-requests/${operationId}.json`,saved=await this.service.store.readJson(projectId,sessionId,file,null);invariant(saved?.operationId===operationId,"TARGET_MISMATCH","Cleanup advisor invocation changed.");await this.service.store.writeJson(projectId,sessionId,file,{...saved,...patch});}
  else await this.service.store.writeState(projectId,sessionId,state=>{state.queueInvocation={...state.queueInvocation,...patch};});
 }
 async read(ref){
  const receipt=await this.receipts.read(ref.projectId,ref.nativeRef.operationId),runtime=await this.contextForProject(ref.projectId),paths=this.service.store.sessionPaths(ref.projectId,ref.nativeRef.sessionId),state=await this.service.store.readState(ref.projectId,ref.nativeRef.sessionId);
  invariant(receipt?.schemaVersion===1&&receipt.projectId===ref.projectId&&receipt.sessionId===ref.ownerId&&receipt.commandId===ref.commandId&&JSON.stringify(nativeReference(receipt).nativeRef)===JSON.stringify(ref.nativeRef)&&state?.projectId===ref.projectId&&state.sessionId===receipt.sessionId,"TARGET_MISMATCH","Native cleanup reference changed.");
  invariant(receipt.sourceRoot===physicalPath(runtime.sourceRoot)&&receipt.sourceRoot===physicalPath(state.projectRoot)&&receipt.targetRoot===physicalPath(runtime.workingRoot||runtime.sourceRoot)&&receipt.targetRoot===physicalPath(state.targetRoot)&&receipt.workspaceRoot===physicalPath(paths.workspace)&&receipt.artifactRoot===physicalPath(paths.root),"TARGET_MISMATCH","Native cleanup roots changed.");
  invariant(["cleanup","advisor"].includes(receipt.kind||"cleanup")&&JSON.stringify(receipt.claims)===JSON.stringify(cleanupClaims({...receipt,kind:receipt.kind||"cleanup"})),"NATIVE_CLEANUP_RECEIPT_INVALID","Native cleanup resource binding changed.");return {receipt,state,runtime};
 }
 schedule(input,record,invoke){
  const restored=this.nativeScope.getStore();if(restored?.rehydrating){invariant(restored.receipt.projectId===String(input.projectId)&&restored.receipt.sessionId===String(input.sessionId)&&(restored.receipt.kind||"cleanup")===input.kind,"TARGET_MISMATCH","Cleanup resume substituted another session.");if(restored.activity)restored.activity.record=record;const accepted=this.receipts.update(input.projectId,restored.receipt.operationId,value=>({...value,nativeOperationId:input.operationId})).then(()=>this.markInvocation(input.projectId,input.sessionId,restored.receipt.operationId,{callbackReturned:false,nativeOperationId:input.operationId}));const promise=accepted.then(()=>invoke(restored.permit));restored.promise=promise;promise.catch(()=>{});promise.accepted=accepted;return promise;}
  const scope=this.commandExecutor.context.getStore(),command=scope?.projectId===String(input.projectId)&&!scope.claimed?scope:null;if(command)command.claimed=true;
  let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});
  promise.accepted=Promise.resolve().then(async()=>{const runtime=await this.contextForProject(String(input.projectId)),state=await this.service.store.readState(input.projectId,input.sessionId),paths=this.service.store.sessionPaths(input.projectId,input.sessionId),sourceRoot=physicalPath(input.sourceRoot),targetRoot=physicalPath(input.targetRoot);invariant(state&&sourceRoot===physicalPath(runtime.sourceRoot)&&targetRoot===physicalPath(runtime.workingRoot||runtime.sourceRoot),"TARGET_MISMATCH","Cleanup acceptance targets another project.");
   input.assertCurrent?.();const accepted=input.kind==="advisor"?state:await this.service.store.writeState(input.projectId,input.sessionId,draft=>{draft.queueInvocation={operationId:String(input.operationId),nativeOperationId:String(input.operationId),callbackReturned:false,startPhase:record.startPhase};},{expectedRevision:state.revision,assertCurrent:input.assertCurrent});
   const receipt=await this.receipts.update(input.projectId,input.operationId,saved=>saved||{schemaVersion:1,projectId:String(input.projectId),sessionId:String(input.sessionId),operationId:String(input.operationId),kind:input.kind,commandId:command?.commandId||input.assistantCreation?.commandId||String(input.operationId),commandFingerprint:command?.fingerprint||input.assistantCreation?.fingerprint||null,sourceRoot,targetRoot,workspaceRoot:physicalPath(paths.workspace),artifactRoot:physicalPath(paths.root),startPhase:record.startPhase,acceptedRevision:accepted.revision,state:"accepted",effectStopped:true,acceptedAt:new Date().toISOString(),claims:cleanupClaims({sourceRoot,targetRoot,workspaceRoot:physicalPath(paths.workspace),artifactRoot:physicalPath(paths.root),sessionId:input.sessionId,kind:input.kind})},{assertCurrent:input.assertCurrent});
   if(input.kind==="advisor")await this.markInvocation(input.projectId,input.sessionId,input.operationId,{callbackReturned:false,nativeOperationId:input.operationId});
   if(command)await this.receipts.updateCommand(input.projectId,command.commandId,value=>({...value,state:"referenced",nativeRef:{operationId:receipt.operationId,sessionId:receipt.sessionId}}));
   const ref=nativeReference(receipt),key=this.key(ref),pending={invoke,record,resolve,reject};this.pending.set(key,pending);try{await this.coordinator.accept(ref,{assertCurrent:input.assertCurrent});}catch(error){if(this.pending.get(key)===pending)this.pending.delete(key);throw error;}return ref;
  });promise.accepted.catch(reject);return promise;
 }
 adapter(){return {describe:async ref=>{const {receipt}=await this.read(ref);return {...ref,exists:true,requiresModel:true,ready:receipt.state==="accepted"&&!receipt.pauseRequested&&!receipt.cancelRequested,claims:receipt.claims,reason:"NATIVE_CLEANUP_PAUSED"};},start:(ref,permit)=>this.start(ref,permit),reconcile:ref=>this.reconcile(ref),control:(ref,command)=>this.control(ref,command),prepareTaskControl:(ref,command)=>this.prepareTaskControl(ref,command)};}
 async start(ref,permit){
  const {receipt}=await this.read(ref),key=this.key(ref),pending=this.pending.get(key),activity={projectId:receipt.projectId,ownerId:receipt.sessionId,record:pending?.record??null,callbackActive:false};invariant(!this.running.has(key),"NATIVE_CLEANUP_ALREADY_RUNNING","Cleanup invocation is already running.");permit.validate(receipt.claims,{requiresModel:false});
  const promise=(async()=>{await this.receipts.update(ref.projectId,receipt.operationId,value=>({...value,state:"started",effectStopped:false}));if(receipt.kind!=="advisor"){await this.receipts.recordExecutionContext(ref.projectId,ref);this.service.emit("changed",{projectId:ref.projectId,sessionId:ref.ownerId});}let result,failure=null;
   activity.callbackActive=true;try{if(pending)result=await pending.invoke(permit);else{const scope={receipt,permit,rehydrating:true,promise:null,activity};await this.nativeScope.run(scope,()=>this.service.resumeQueuedInvocation(receipt));invariant(scope.promise,"NATIVE_CLEANUP_RESUME_MISSING","Native cleanup did not restore its invocation.");result=await scope.promise;}}
   catch(error){failure=error;}finally{activity.callbackActive=false;}
   const current=await this.receipts.read(ref.projectId,receipt.operationId),proof=await this.observeStopped({ref,receipt:current,returned:true,error:failure}),unknown=proof.effectStopped!==true||failure?.nativeEffectUnknown===true,state=unknown?"unconfirmed":proof.terminalState||(current.cancelRequested?"cancelled":current.pauseRequested||proof.resumeSafe?"checkpointed":failure?"error":"completed");
   await this.receipts.update(ref.projectId,receipt.operationId,value=>({...value,state,effectStopped:!unknown,...(failure?{error:{code:failure.code||"CLEANUP_FAILED",message:String(failure.message)}}:{}),finishedAt:TERMINAL.has(state)?new Date().toISOString():null}));this.service.emit("changed",{projectId:ref.projectId,sessionId:ref.ownerId});
   if(TERMINAL.has(state))await this.coordinator.refresh(this.find(receipt).jobId);
   if(failure)pending?.reject(failure);else pending?.resolve(result);return result;
  })();Object.defineProperty(promise,'nativeActivity',{value:activity});this.running.set(key,promise);try{return await promise;}catch(error){pending?.reject(error);throw error;}finally{this.running.delete(key);this.pending.delete(key);}
 }
 async reconcile(ref){
  let {receipt}=await this.read(ref);const running=this.running.has(this.key(ref));if(running&&!(TERMINAL.has(receipt.state)&&receipt.effectStopped===true))return {...ref,terminal:false,state:"completed",notStarted:false,effectStopped:false,effectActive:true,unconfirmed:receipt.state==="unconfirmed",resumeSafe:false,resumeRequired:false};const proof=receipt.effectStopped&&receipt.state!=="checkpointed"?{effectStopped:true}:await this.observeStopped({ref,receipt});
  if(!running&&["started","unconfirmed"].includes(receipt.state)&&proof.effectStopped&&(proof.terminalState||proof.resumeSafe))receipt=await this.receipts.update(ref.projectId,receipt.operationId,value=>({...value,state:proof.terminalState||(value.cancelRequested?"cancelled":"checkpointed"),effectStopped:true}));
  return {...ref,terminal:TERMINAL.has(receipt.state),state:TERMINAL.has(receipt.state)?receipt.state:"completed",notStarted:receipt.state==="accepted"&&!running,effectActive:running&&proof.effectStopped!==true,effectStopped:proof.effectStopped===true,unconfirmed:receipt.state==="unconfirmed"||receipt.state==="started"&&!running&&!proof.effectStopped,resumeSafe:receipt.state==="checkpointed"&&proof.effectStopped===true,resumeRequired:receipt.state==="checkpointed"&&proof.effectStopped===true&&!proof.fileRecoveryRequired,fileRecoveryRequired:proof.fileRecoveryRequired===true};
 }
 async controlSession(request,action){
  if(this.isNativeControl())return null;const jobs=this.queue.snapshot().jobs.filter(job=>job.projectId===String(request.projectId)&&job.ownerType==="project-cleanup"&&job.ownerId===String(request.sessionId)&&!TERMINAL.has(job.state)),job=jobs.at(-1);if(!job)return null;
  const {receipt}=await this.read(job);
  if(action==="cancel")await this.coordinator.cancel(job.jobId);
  else{if(action==="pause"&&receipt.kind!=="advisor")await this.nativeScope.run({control:true},()=>this.service.pause(request));else if(action==="resume"){const proof=await this.reconcile(job);invariant(proof.notStarted||proof.effectStopped&&proof.resumeSafe,"NATIVE_STOP_UNCONFIRMED","Cleanup resume requires the original stopped invocation.");if(receipt.kind!=="advisor")await this.service.store.writeState(request.projectId,request.sessionId,state=>{state.pauseRequested=false;state.stopRequested=false;});}await this.coordinator.pause({scope:"task",jobId:job.jobId,paused:action==="pause"});}
  return this.service.session(request);
 }
 async control(ref,command){
  const {receipt}=await this.read(ref),key=this.key(ref),pending=this.pending.get(key);
  if(command.nativeIntent){
   const state=await this.service.store.readStateReadonly(ref.projectId,ref.ownerId,{maxBytes:4*1024*1024}),intent=state.generalExecutionControl;
   invariant(command.scope==='task'&&command.nativeIntent.operationId===receipt.operationId&&intent?.revision===command.nativeIntent.revision&&intent.commandId===command.nativeIntent.commandId,'EXECUTION_CONTROL_CONFLICT','Cleanup intent was superseded.');
   await command.beforeEffect?.(ref);
   if(command.action==='pause')return;
   if(intent.action!=='CONTINUE')return;
   const proof=await this.reconcile(ref);
   // Soft -> Continue can leave the same step running. Fast -> Continue waits
   // for native proof and the existing queue's retained continuation pump.
   if(proof.effectActive===true||proof.effectStopped!==true||proof.resumeSafe!==true)return;
  }
  if(command.action==='resume'){
   const observed=await this.reconcile(ref);if(observed.terminal||observed.effectActive===true&&!observed.unconfirmed)return;
   const state=await this.service.store.readStateReadonly(ref.projectId,ref.ownerId,{maxBytes:4*1024*1024});
   if(state.executionStopProofRequired){
    if(state.generalExecutionControl?.action!=='CONTINUE')return;
    const proof=await this.reconcile(ref);if(!proof.effectStopped||!proof.resumeSafe)return;
    const intent=state.generalExecutionControl;await this.service.store.confirmExecutionResume(ref.projectId,ref.ownerId,{revision:intent.revision,commandId:intent.commandId,beforeCommit:async()=>{await command.beforeEffect?.(ref);const again=await this.observeStopped({ref,receipt:await this.receipts.read(ref.projectId,receipt.operationId)});invariant(again.effectStopped===true&&again.resumeSafe===true,'NATIVE_STOP_UNCONFIRMED','Cleanup effects have not stopped.');}});
   }
  }
  if(command.action==="resume"){const proof=await this.reconcile(ref);if(proof.terminal||proof.effectActive===true&&!proof.unconfirmed)return;invariant(proof.effectStopped&&proof.resumeSafe,"NATIVE_STOP_UNCONFIRMED","Cleanup resume requires a proved stopped checkpoint.");if(proof.fileRecoveryRequired&&command.scope!=="task")return;await this.receipts.update(ref.projectId,receipt.operationId,value=>({...value,state:"accepted",pauseRequested:false}));const job=this.find(receipt),state=await this.service.store.readStateReadonly(ref.projectId,ref.ownerId,{maxBytes:4*1024*1024});if(state.generalExecutionControl){invariant(state.generalExecutionControl.action==='CONTINUE','EXECUTION_CONTROL_CONFLICT','Cleanup continuation was superseded.');const continuation=this.start(ref,{validate:(claims,options)=>this.coordinator.validateCycle(job.jobId,claims,options)});void continuation.catch(error=>this.service.emit('control-diagnostic',{projectId:ref.projectId,sessionId:ref.ownerId,code:error.code||'NATIVE_RESUME_UNCONFIRMED'}));return;}return this.start(ref,{validate:(claims,options)=>this.coordinator.validateCycle(job.jobId,claims,options)});}
  invariant(["pause","cancel"].includes(command.action),"INVALID_QUEUE_CONTROL","Unsupported cleanup control.");await this.receipts.update(ref.projectId,receipt.operationId,value=>({...value,pauseRequested:command.action==="pause",cancelRequested:command.action==="cancel"}));
  const request={projectId:receipt.projectId,sessionId:receipt.sessionId};await this.nativeScope.run({control:true},()=>receipt.kind==="advisor"?this.service.controlQueuedAdvisor(receipt,command.action):command.action==="pause"?this.service.pause({...request,immediate:command.reason==="application-shutdown"}):this.service.stopNow(request));
  if(!this.running.has(key)&&(receipt.effectStopped||receipt.kind!=="advisor")){
   if(command.action==="cancel"){
    if(receipt.kind!=="advisor"&&receipt.state!=="accepted"){
     const proof=await this.observeStopped({ref,receipt:{...receipt,cancelRequested:false}});
     if(!proof.effectStopped){await this.receipts.update(ref.projectId,receipt.operationId,value=>({...value,state:"unconfirmed",effectStopped:false}));return;}
     if(proof.fileRecoveryRequired){
      const job=this.find(receipt),lease=this.coordinator.active.get(job.jobId)?.lease;
      invariant(lease,"CYCLE_LEASE_REQUIRED","Cleanup rollback retains its original source writer.");
      this.coordinator.resources.validateDelegation({leaseId:lease.leaseId,generation:lease.generation,projectId:receipt.projectId,parentOwnerType:job.ownerType,parentOwnerId:job.ownerId,claims:receipt.claims});
      try{await this.nativeScope.run({control:true},()=>this.service.rollbackCancelledInvocation(receipt));}
      catch(error){await this.receipts.update(ref.projectId,receipt.operationId,value=>({...value,state:"unconfirmed",effectStopped:false,error:{code:error.code||"CLEANUP_RECOVERY_REQUIRED",message:error.message}}));return;}
     }
     const settled=await this.observeStopped({ref,receipt:{...receipt,cancelRequested:true}});
     if(!settled.effectStopped){await this.receipts.update(ref.projectId,receipt.operationId,value=>({...value,state:"unconfirmed",effectStopped:false}));return;}
    }
    if(receipt.kind!=="advisor")await this.service.store.writeState(receipt.projectId,receipt.sessionId,state=>{state.status="STOPPED";state.stopRequested=true;state.activeOperation=null;});else await this.markInvocation(receipt.projectId,receipt.sessionId,receipt.operationId,{status:"cancelled",callbackReturned:true});
    await this.receipts.update(ref.projectId,receipt.operationId,value=>({...value,state:"cancelled",effectStopped:true,finishedAt:new Date().toISOString()}));pending?.reject(Object.assign(Error("Queued cleanup cancelled."),{code:"OPERATION_STOPPED"}));this.pending.delete(key);
   }
   return;
  }
  const running=this.running.get(key);await running?.catch(()=>{});
  if(running&&command.action==="cancel"&&!this.running.has(key))return this.control(ref,command);
 }
 async adopt(projectId){for(const receipt of await this.receipts.list(projectId))if(!TERMINAL.has(receipt.state)||this.find(receipt)?.resourceLease)await this.coordinator.accept(nativeReference(receipt));}
}
module.exports={CleanupQueueBoundary,nativeReference};
