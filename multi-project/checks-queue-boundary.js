"use strict";
const fs=require("node:fs/promises"),crypto=require("node:crypto"),{AsyncLocalStorage}=require("node:async_hooks"),{invariant}=require("./errors"),{TERMINAL}=require("./tool-queue-store"),{checkSourceClaim}=require("../project-checks/lifecycle-adapter");
const TERMINAL_RECEIPTS=new Set(["completed","cancelled","error"]);
const isCheckCycle=receipt=>receipt.kind!=="source-control";
const {NATIVE_QUEUE_CONTROL}=require("../project-checks/native-queue-control");
const checkCycleReference=receipt=>({projectId:receipt.projectId,ownerType:"project-check",ownerId:receipt.sessionId,commandId:receipt.commandId,nativeRef:{sessionId:receipt.sessionId,operationId:receipt.operationId}});

// The native service still selects/executes every phase. The shared queue only
// admits a saved invocation and routes controls back to that service.
class ChecksQueueBoundary{
 constructor({service,receipts,queue,coordinator,contextForProject,executionContext,observeStopped}){
  Object.assign(this,{service,receipts,queue,coordinator,contextForProject,executionContext,observeStopped});this.cycleContext=new AsyncLocalStorage();this.running=new Map();this.generalSignals=new Map();this.generalContinuations=new Map();
 }
 executionActivityReadonly(){const owners=new Map();for(const promise of this.running.values()){const a=promise.nativeActivity;if(!a?.callbackActive||a.modelPending>0)continue;const row={projectId:a.projectId,ownerType:'project-check',ownerId:a.sessionId,status:a.permit.signal?.aborted?'pausing':'running'},key=JSON.stringify([row.projectId,row.ownerId]);if(!owners.has(key)||row.status==='pausing')owners.set(key,row);}return [...owners.values()];}
 async observeModel(operation){const a=this.cycleContext.getStore();if(a?.nativeActivity)a.nativeActivity.modelPending++;try{return await operation();}finally{if(a?.nativeActivity)a.nativeActivity.modelPending--;}}
 find(receipt){const ref=checkCycleReference(receipt);return this.queue.snapshot().jobs.find(job=>job.projectId===ref.projectId&&job.ownerType===ref.ownerType&&job.ownerId===ref.ownerId&&job.commandId===ref.commandId&&job.nativeRef.operationId===ref.nativeRef.operationId);}
 async read(ref){
  const runtime=await this.contextForProject(ref.projectId),root=await fs.realpath(runtime.sourceRoot),receipt=await this.receipts.read(root,ref.nativeRef.sessionId,ref.nativeRef.operationId);
  invariant(receipt&&receipt.projectId===ref.projectId&&receipt.sessionId===ref.ownerId&&receipt.sessionId===ref.nativeRef.sessionId&&receipt.operationId===ref.nativeRef.operationId&&receipt.commandId===ref.commandId&&receipt.sourceRoot===root,"TARGET_MISMATCH","Native check cycle binding changed.");
  invariant(receipt.schemaVersion===1&&receipt.claim?.resourceRoot===root&&receipt.claim.domain==="source"&&receipt.claim.namespace==="project-baseline"&&["read","write"].includes(receipt.claim.mode)&&["exact","fallback"].includes(receipt.claim.confidence),"NATIVE_CHECK_RECEIPT_INVALID","Native check receipt resource binding is incomplete.");
  let session;
  try{session=await this.service.get(root,receipt.sessionId);}catch(error){if(error.code!=="PROJECT_CHECK_NOT_FOUND"||receipt.state!=="cancelled"||receipt.nativeCancellationVerified!==true||receipt.effectStopped!==true)throw error;session={projectId:receipt.projectId,sessionId:receipt.sessionId,phase:"stopped",pendingRun:null};}
  invariant(session.projectId===ref.projectId&&session.sessionId===ref.ownerId,"TARGET_MISMATCH","Check session belongs to another project.");return {runtime,root,receipt,session};
 }
 async schedule(root,session,baseCommandId,runner,{assertCurrent}={}){
  assertCurrent?.();
  const active=this.cycleContext.getStore();
  if(active?.projectId===String(session.projectId)&&active.sessionId===session.sessionId){active.permit.validate(null,{requiresModel:false});return runner();}
  const realRoot=await fs.realpath(root),current=await this.service.get(realRoot,session.sessionId),existing=(await this.receipts.list(realRoot,session.sessionId)).find(receipt=>isCheckCycle(receipt)&&!TERMINAL_RECEIPTS.has(receipt.state));
  let receipt=existing;
  if(!receipt){
   const commandId=String(current.pendingRun?.commandId||baseCommandId),operationId=crypto.createHash("sha256").update(JSON.stringify([session.sessionId,commandId])).digest("hex");
   const kind=String(current.pendingRun?.kind||"project-check"),artifactRoot=await fs.realpath(this.service.store.paths(realRoot,current.sessionId).root),claim=checkSourceClaim({kind},current,realRoot,artifactRoot);
   receipt=await this.receipts.update(realRoot,session.sessionId,operationId,saved=>saved||{schemaVersion:1,projectId:String(current.projectId),sessionId:current.sessionId,operationId,commandId,sourceRoot:realRoot,kind,claim,state:"accepted",acceptedAt:new Date().toISOString()});
  }
  await this.coordinator.accept(checkCycleReference(receipt),{assertCurrent});return this.service.get(realRoot,session.sessionId);
 }
 adapter(){const boundary=this;return {
  async describe(ref){const {receipt,session}=await boundary.read(ref),technicalStart=receipt.state==="accepted"&&receipt.lifecyclePaused===true&&session.phase==="paused";return {...ref,exists:true,requiresModel:true,ready:(technicalStart||Boolean(session.pendingRun)&&!["paused","stopped","recovery-required"].includes(session.phase))&&!["unconfirmed",...TERMINAL_RECEIPTS].includes(receipt.state),reason:"NATIVE_CHECK_PAUSED",claims:[receipt.claim]};},
  start:(ref,permit)=>boundary.start(ref,permit),
  control:(ref,command)=>boundary.controlAdmitted(ref,command),
  reconcile:ref=>boundary.reconcile(ref),
  reconcileShutdown:ref=>boundary.reconcileShutdown(ref)
 };}
 async reconcileShutdown(ref){
  const {root,receipt,session}=await this.read(ref);
  const proof=receipt.executionConfirmation;
  if(receipt.state!=="unconfirmed"||!receipt.lifecyclePaused||receipt.kind!=="check-preflight"||
     session.phase!=="paused"||!session.suspendedPendingRun||session.executionStopProofRequired||
     session.accountSwitchPending||!proof?.threadId||!proof.turnId||
     this.running.has(JSON.stringify([ref.projectId,ref.nativeRef.operationId])))return;
  const observed=await this.observeStopped({ref,root,receipt,session});
  if(!observed?.effectStopped||observed.effectActive||observed.status!=="interrupted")return;
  const sameProof=value=>value?.threadId===proof.threadId&&value?.turnId===proof.turnId;
  if(session.executionConfirmation?.state==="unconfirmed"){
   if(!sameProof(session.executionConfirmation)||session.error?.code!=="application_closing")return;
   await this.service.store.update(root,session.sessionId,{expectedRevision:session.revision,
    commandId:`shutdown-proof:${receipt.operationId}:${session.revision}`,type:"shutdown-proof-confirmed"},next=>{
     next.executionConfirmation={...proof,state:"interrupted"};
     next.error=null;
     if(next.result?.reason==="unknown-outcome")next.result=null;
     return next;
    });
  }else if(session.executionConfirmation?.state!=="interrupted"||!sameProof(session.executionConfirmation))return;
  await this.receipts.update(root,receipt.sessionId,receipt.operationId,current=>{
   if(current?.state!=="unconfirmed"||current.commandId!==receipt.commandId||!sameProof(current.executionConfirmation))return current;
   return {...current,state:"checkpointed",effectStopped:true,executionConfirmation:null};
  });
 }
 async start(ref,permit,onRegistered=null){
  const {runtime,root,receipt}=await this.read(ref),key=JSON.stringify([ref.projectId,ref.nativeRef.operationId]);let session=await this.service.get(root,receipt.sessionId);
  invariant(!this.running.has(key),"NATIVE_CHECK_ALREADY_RUNNING","Native check cycle is already executing.");
  const scope=[receipt.claim];permit.validate(scope,{requiresModel:false});
  if(receipt.state==="accepted"&&receipt.lifecyclePaused===true&&session.phase==="paused")session=await this.service.resume(root,session.sessionId,{commandId:`lifecycle-resume:${receipt.operationId}:${session.revision}`,expectedRevision:session.revision,[NATIVE_QUEUE_CONTROL]:true});
  invariant(session.pendingRun&&!["paused","stopped","recovery-required"].includes(session.phase),"NATIVE_CHECK_PAUSED","Native check has no dispatchable continuation.");
  const nativeActivity={projectId:ref.projectId,sessionId:session.sessionId,permit,callbackActive:false,modelPending:0};
  const operation=(async()=>{
   let result;
   try{
    await this.receipts.update(root,receipt.sessionId,receipt.operationId,current=>({...current,state:"started",startedAt:new Date().toISOString(),executionConfirmation:null,effectStopped:false,lifecyclePaused:false}));
    const fresh=await this.service.get(root,receipt.sessionId);permit.validate(scope,{requiresModel:false});
    invariant(fresh.pendingRun&&!["paused","stopped","recovery-required"].includes(fresh.phase),"OPERATION_STOPPED","Check paused before its dispatch checkpoint.");
    const invoke=()=>this.service.runBackgroundLifecycle(root,fresh,fresh.pendingRun.commandId||receipt.commandId,async()=>{await this.receipts.recordExecutionContext(root,receipt);this.service.changed(fresh,'execution-context');return this.service.runPending(root,fresh,fresh.pendingRun.commandId||receipt.commandId);});
    nativeActivity.callbackActive=true;try{result=await this.cycleContext.run({...receipt,permit,nativeActivity},()=>this.executionContext.run(runtime,invoke));}finally{nativeActivity.callbackActive=false;}
   }catch(error){result=await this.service.failRun(root,session,receipt.commandId,error);}
   const pending=result.pendingRun||result.suspendedPendingRun,unknown=result.executionConfirmation?.state==="unconfirmed",quota=result.error?.code==="usage_limit_exceeded",state=unknown?"unconfirmed":result.phase==="stopped"?"cancelled":quota||["recovery-required","paused"].includes(result.phase)?"checkpointed":result.error?"error":pending?"checkpointed":"completed";
   await this.receipts.update(root,receipt.sessionId,receipt.operationId,current=>({...current,state,executionConfirmation:unknown?result.executionConfirmation:null,effectStopped:!unknown,finishedAt:TERMINAL_RECEIPTS.has(state)?new Date().toISOString():null}));return result;
  })();Object.defineProperty(operation,'nativeActivity',{value:nativeActivity});this.running.set(key,operation);this.service.backgroundJobs.set(this.service.backgroundKey(root,session.sessionId),operation);onRegistered?.();
  try{return await operation;}finally{this.running.delete(key);if(this.service.backgroundJobs.get(this.service.backgroundKey(root,session.sessionId))===operation)this.service.backgroundJobs.delete(this.service.backgroundKey(root,session.sessionId));this.scheduleGeneralContinuation(ref);}
 }
 async reconcile(ref){
  const {receipt,session,root}=await this.read(ref),running=this.running.has(JSON.stringify([ref.projectId,ref.nativeRef.operationId]));
  let effectStopped=!running&&receipt.effectStopped===true,effectActive=running;
  if(!effectStopped&&receipt.state!=="accepted"&&!running){const observed=await this.observeStopped({ref,root,receipt,session});effectStopped=observed?.effectStopped===true;effectActive=observed?.effectActive===true;}
  const terminal=TERMINAL_RECEIPTS.has(receipt.state),checkpointed=receipt.state==="checkpointed";
  const resumableQuota=session.error?.code==="usage_limit_exceeded"&&Boolean(session.suspendedPendingRun)&&session.phase==="attention";
  if(effectStopped&&session.executionStopProofRequired&&session.generalExecutionControl?.action==='continue')this.scheduleGeneralContinuation(ref);
  return {...ref,terminal,state:terminal?receipt.state:"completed",effectStopped,effectActive,unconfirmed:receipt.state==="unconfirmed"||receipt.state==="started"&&!effectActive&&!effectStopped,notStarted:receipt.state==="accepted"&&!running,resumeSafe:checkpointed&&effectStopped&&session.phase!=="recovery-required"&&(session.phase!=="attention"||resumableQuota),resumeRequired:!session.executionStopProofRequired&&checkpointed&&(session.phase==="paused"||resumableQuota)&&effectStopped};
 }
 async executionContextReadonly(projectId){
  const runtime=await this.contextForProject(String(projectId)),root=await fs.realpath(runtime.sourceRoot),store=this.service.store,retained=await store.executionContextReadonly(root,{projectId:String(projectId)});if(!retained)return {status:'unavailable',allowedActions:[]};const ref=retained.reference,receipt=await store.readCycleReceiptReadonly(root,ref.sessionId,ref.operationId,{projectId:String(projectId)}),session=await store.getReadonly(root,ref.sessionId,{projectId:String(projectId)}),{savedRevision}=require('./control-center-read-utils');
  invariant(receipt?.commandId===ref.commandId&&receipt.state!=='accepted'&&session&&require('./model-source-permissions').physicalPath(receipt.sourceRoot)===ref.sourceRoot,'TARGET_MISMATCH','Retained native check execution is unavailable.');invariant(savedRevision(retained)===savedRevision(await store.executionContextReadonly(root,{projectId:String(projectId)})),'CENTER_READ_CHANGED','Native check execution changed during read.');
  const busy=this.running.has(JSON.stringify([String(projectId),ref.operationId])),unknown=receipt.state==='unconfirmed'||receipt.state==='started'&&!busy&&!receipt.effectStopped||session.executionConfirmation?.state==='unconfirmed',available=!unknown&&!TERMINAL_RECEIPTS.has(receipt.state)&&!['stopped','recovery-required'].includes(session.phase)&&!session.accountSwitchPending;
  return {status:'available',context:retained,sessionId:ref.sessionId,operationId:ref.operationId,title:session.title,phase:session.phase,sessionRevision:session.revision,receiptState:receipt.state,busy,effectUnconfirmed:unknown,pauseRequested:Boolean(session.pauseRequestedAt),stopProofRequired:session.executionStopProofRequired===true,control:session.generalExecutionControl||null,allowedActions:available?['continue','pause',...(typeof this.service.turnControlAdapter?.stop==='function'?['interrupt']:[])]:[],reason:unknown?'Остановка native выполнения не подтверждена.':TERMINAL_RECEIPTS.has(receipt.state)?'Это выполнение завершено.':''};
 }
 async controlAdmitted(ref,command){
  const {root,receipt,session}=await this.read(ref),native={commandId:`queue:${ref.nativeRef.operationId}:${command.action}:${command.scope}:${session.revision}`,expectedRevision:session.revision,[NATIVE_QUEUE_CONTROL]:true};
  command.assertEffectCurrent?.();
  if(command.nativeIntent?.kind==='check-general'){
   invariant(session.generalExecutionControl?.commandId===command.nativeIntent.commandId&&session.generalExecutionControl.fingerprint===command.nativeIntent.fingerprint,'EXECUTION_CONTROL_SUPERSEDED','Native check control changed.');await command.beforeEffect?.(ref);command.assertEffectCurrent?.();if(command.action==='pause')return session;
  }
  if(['global','project'].includes(command.scope)&&['pause','resume'].includes(command.action)&&(session.phase==='recovery-required'||session.phase==='attention'||['paused','stopped'].includes(session.phase)&&receipt.lifecyclePaused!==true))return session;
  if(command.action==="resume"){
   if(this.running.has(JSON.stringify([ref.projectId,ref.nativeRef.operationId]))||session.executionStopProofRequired||TERMINAL_RECEIPTS.has(receipt.state))return session;
   const proof=await this.reconcile(ref);if(command.beforeEffect)await command.beforeEffect(ref);command.assertEffectCurrent?.();native.assertEffectCurrent=command.assertEffectCurrent;invariant(proof.effectStopped&&proof.resumeSafe,"NATIVE_STOP_UNCONFIRMED","Native check cannot resume without a saved stopped checkpoint.");
   if(["paused","stopped"].includes(session.phase)||session.phase==="attention"&&session.error?.code==="usage_limit_exceeded")await this.service.resume(root,session.sessionId,native);
   const resumed=await this.service.get(root,receipt.sessionId);command.assertEffectCurrent?.();
   if(!resumed.pendingRun){await this.receipts.update(root,receipt.sessionId,receipt.operationId,current=>({...current,state:"completed",effectStopped:true,lifecyclePaused:false,finishedAt:new Date().toISOString()}));return resumed;}
   const permit={validate:(claims,options)=>{const job=this.find(receipt);invariant(job,"TARGET_MISMATCH","Check queue reference disappeared.");command.assertEffectCurrent?.();return this.coordinator.validateCycle(job.jobId,claims,options);}};
   let registered,failed;const ready=new Promise((resolve,reject)=>{registered=resolve;failed=reject;});ready.catch(()=>{});void this.start(ref,permit,registered).then(()=>{const job=this.find(receipt);if(job)return this.coordinator.refresh(job.jobId);}).catch(error=>{failed(error);this.service.emit('changed',{projectId:ref.projectId,sessionId:ref.nativeRef.sessionId,error:error.message});});await ready;return resumed;
  }
  invariant(["pause","cancel"].includes(command.action),"INVALID_QUEUE_CONTROL","Unsupported native check control.");
  const result=command.action==="pause"?await this.service.pause(root,session.sessionId,native):await this.service.stop(root,session.sessionId,native);
  const pending=this.running.get(JSON.stringify([ref.projectId,ref.nativeRef.operationId]));if(pending)await pending;
  if(command.action==="pause")await this.receipts.update(root,receipt.sessionId,receipt.operationId,current=>({...current,lifecyclePaused:command.scope!=="task"}));
  if(!pending&&receipt.state==="accepted")await this.receipts.update(root,receipt.sessionId,receipt.operationId,current=>({...current,state:command.action==="cancel"?"cancelled":"accepted",effectStopped:true,...(command.action==="cancel"?{finishedAt:new Date().toISOString()}:{} )}));
  else if(!pending&&command.action==="cancel"){
   const proof=await this.reconcile(ref);if(proof.effectStopped)await this.receipts.update(root,receipt.sessionId,receipt.operationId,current=>({...current,state:"cancelled",effectStopped:true,finishedAt:new Date().toISOString()}));
  }
  return result;
 }
 async controlExecution(projectId,request){
  const control=require('../project-checks/execution-control');control.fingerprint(request);const view=await this.executionContextReadonly(projectId),runtime=await this.contextForProject(String(projectId)),root=await fs.realpath(runtime.sourceRoot),session=await this.service.store.getReadonly(root,request.sessionId,{projectId:String(projectId)});invariant(session,'TARGET_MISMATCH','Native check session is unavailable.');const known=control.receipt(session,request),same=view.context?.revision===request.contextRevision&&view.sessionId===request.sessionId&&view.operationId===request.operationId;if(known&&!same)return {accepted:true,receipt:known,replayed:true,superseded:true};invariant(same,'TARGET_MISMATCH','Подтверждённая выполняемая проверка сменилась.');const receipt=await this.service.store.readCycleReceiptReadonly(root,request.sessionId,request.operationId,{projectId:String(projectId)});return this.commitGeneralControl(root,receipt,request);
 }
 async commitGeneralControl(root,nativeReceipt,request){
  const control=require('../project-checks/execution-control'),store=this.service.store,ref=checkCycleReference(nativeReceipt),current=await store.getReadonly(root,request.sessionId,{projectId:ref.projectId}),known=control.receipt(current,request);if(known&&TERMINAL_RECEIPTS.has(nativeReceipt.state))return {accepted:true,receipt:known,replayed:true,nativeConfirmation:'pending'};invariant(!TERMINAL_RECEIPTS.has(nativeReceipt.state)&&nativeReceipt.state!=='unconfirmed','EXECUTION_CONTROL_UNAVAILABLE','Native check execution is not controllable.');if(request.action==='interrupt')invariant(typeof this.service.turnControlAdapter?.stop==='function','EXECUTION_CONTROL_UNAVAILABLE','Native check immediate stop is unavailable.');let committed;
  const state=known?current:await store.update(root,request.sessionId,{expectedRevision:request.expectedRevision,commandId:request.commandId,type:'general-execution-control'},next=>{committed=control.apply(next,request,this.service.clock());return committed.state;});const receipt=control.receipt(state,request);invariant(receipt,'EXECUTION_CONTROL_UNAVAILABLE','Native check control ACK is unavailable.');this.service.changed(state,'general-execution-control');return this.applyGeneralControl(root,ref,state,{receipt,replayed:!committed});
 }
 async applyGeneralControl(root,ref,state,committed){
  const accepted=committed.receipt,ack={accepted:true,receipt:accepted,replayed:committed.replayed,nativeConfirmation:'pending'},key=JSON.stringify([ref.projectId,ref.nativeRef.operationId]),store=this.service.store;
  const rootsGuard=async()=>{const current=await this.contextForProject(ref.projectId);invariant(await fs.realpath(current.sourceRoot)===root,'TARGET_MISMATCH','Native check root changed after its accepted intent.');};
  // The accepted fast signal survives a newer Continue, while its latch blocks
  // any subsequent native callback until the original owner has drained.
  if(accepted.action==='interrupt'&&state.generalExecutionControl?.commandId===accepted.commandId&&!this.generalSignals.has(key)){
   const signal=rootsGuard().then(()=>this.service.turnControlAdapter?.stop?.(ref.nativeRef.sessionId,{projectId:ref.projectId,projectRoot:root})).catch(error=>this.service.emit('changed',{projectId:ref.projectId,sessionId:ref.nativeRef.sessionId,error:error.message})).finally(()=>{if(this.generalSignals.get(key)===signal)this.generalSignals.delete(key);this.scheduleGeneralContinuation(ref);});this.generalSignals.set(key,signal);
  }
  const guard=async()=>{await rootsGuard();const value=await store.getReadonly(root,ref.nativeRef.sessionId,{projectId:ref.projectId});invariant(value.generalExecutionControl?.commandId===accepted.commandId&&value.generalExecutionControl.fingerprint===accepted.fingerprint&&value.phase!=='stopped','EXECUTION_CONTROL_SUPERSEDED','A newer native check intent owns this cycle.');return value;};
  try{
   let latest=await guard();const continuing=accepted.action==='continue';
   if(continuing&&latest.executionStopProofRequired){
    if(this.generalSignals.has(key)||this.running.has(key))return ack;const proof=await this.reconcile(ref);if(proof.effectStopped!==true||proof.effectActive||proof.unconfirmed||proof.unknown||!proof.resumeSafe)return ack;latest=await guard();
    latest=await store.update(root,ref.nativeRef.sessionId,{expectedRevision:latest.revision,commandId:accepted.commandId+':stop-proof',type:'general-stop-confirmed'},next=>{invariant(next.generalExecutionControl?.commandId===accepted.commandId&&!this.running.has(key)&&!this.generalSignals.has(key),'EXECUTION_CONTROL_SUPERSEDED','Native check stop proof changed.');next.executionStopProofRequired=false;return next;});
   }
   const receipt=await store.readCycleReceiptReadonly(root,ref.nativeRef.sessionId,ref.nativeRef.operationId,{projectId:ref.projectId}),job=this.find(receipt);invariant(job&&!job.stopRequested,'EXECUTION_CONTROL_UNAVAILABLE','Native check queue scope is unavailable.');if(TERMINAL.has(job.state))return ack;
   await this.coordinator.pause({scope:'task',jobId:job.jobId,paused:!continuing,target:{jobId:job.jobId,projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId,attempt:job.attempt,nativeRef:job.nativeRef},beforeCommit:guard,beforeEffect:guard,nativeIntent:{kind:'check-general',commandId:accepted.commandId,fingerprint:accepted.fingerprint}});this.service.changed(await guard(),'general-execution-effect');return ack;
  }catch(error){return {...ack,...(error.code==='EXECUTION_CONTROL_SUPERSEDED'?{superseded:true}:{error:{code:error.code||'NATIVE_CONTROL_UNCONFIRMED'}})};}
 }
 scheduleGeneralContinuation(ref){
  const key=JSON.stringify([ref.projectId,ref.nativeRef.operationId]);if(this.generalContinuations.has(key))return;const work=new Promise(r=>setImmediate(r)).then(async()=>{const {root,session}=await this.read(ref),receipt=session.generalExecutionControl;if(receipt?.action==='continue'&&receipt.operationId===ref.nativeRef.operationId&&session.executionStopProofRequired)await this.applyGeneralControl(root,ref,session,{receipt,replayed:true});}).catch(error=>this.service.emit('changed',{projectId:ref.projectId,sessionId:ref.nativeRef.sessionId,error:error.message})).finally(()=>this.generalContinuations.delete(key));this.generalContinuations.set(key,work);
 }
 async control(root,sessionId,command,action){
  const session=await this.service.get(root,sessionId);if(!this.service.validateCommand(session,command))return session;
  const receipt=(await this.receipts.list(root,sessionId)).find(value=>isCheckCycle(value)&&!TERMINAL_RECEIPTS.has(value.state));if(!receipt)return this.service[action](root,sessionId,{...command,[NATIVE_QUEUE_CONTROL]:true});
  if(session.generalExecutionControl&&['pause','resume'].includes(action)){
   const retained=await this.service.store.executionContextReadonly(root,{projectId:String(session.projectId)}),contextRevision=retained?.reference.sessionId===sessionId&&retained.reference.operationId===receipt.operationId?retained.revision:session.generalExecutionControl.contextRevision;
   await this.commitGeneralControl(root,receipt,{sessionId,operationId:receipt.operationId,commandId:command.commandId,expectedRevision:command.expectedRevision,contextRevision,action:action==='pause'?'interrupt':'continue'});return this.service.get(root,sessionId);
  }
  const job=this.find(receipt)||await this.coordinator.accept(checkCycleReference(receipt));
  if(action==="stop")await this.coordinator.cancel(job.jobId);
  else{
   if(job.state==="waiting")await this.service[action](root,sessionId,{...command,[NATIVE_QUEUE_CONTROL]:true});
   await this.coordinator.pause({scope:"task",jobId:job.jobId,paused:action==="pause"});
  }
  const latest=await this.service.get(root,sessionId);
  if((latest.commandIds||[]).includes(command.commandId))return latest;
  return this.service.store.update(root,sessionId,{commandId:command.commandId,type:"queue-control-ack",data:{action}},next=>next);
 }
 async adopt(projectId){
  const runtime=await this.contextForProject(projectId);
  for(const summary of await this.service.list(runtime.sourceRoot))for(const receipt of await this.receipts.list(runtime.sourceRoot,summary.sessionId))if(isCheckCycle(receipt)&&(!TERMINAL_RECEIPTS.has(receipt.state)||this.find(receipt)?.resourceLease))await this.coordinator.accept(checkCycleReference(receipt));
 }
 async pauseForLifecycle(projectId,sessionId=null){
  const runtime=await this.contextForProject(String(projectId)),sessions=sessionId?[{sessionId:String(sessionId)}]:await this.service.list(runtime.sourceRoot),proofs=[];
  for(const summary of sessions){
   const receipt=(await this.receipts.list(runtime.sourceRoot,summary.sessionId)).find(value=>isCheckCycle(value)&&!TERMINAL_RECEIPTS.has(value.state));
   if(receipt){const ref=checkCycleReference(receipt);await this.controlAdmitted(ref,{action:"pause",scope:"project"});const proof=await this.reconcile(ref);proofs.push({sessionId:summary.sessionId,confirmed:proof.effectStopped||proof.notStarted});}
   else{
    const session=await this.service.get(runtime.sourceRoot,summary.sessionId);
    await this.service.pause(runtime.sourceRoot,summary.sessionId,{commandId:`lifecycle-pause:${session.revision}`,expectedRevision:session.revision,[NATIVE_QUEUE_CONTROL]:true});
    await this.service.turnControlAdapter?.stop?.(summary.sessionId,{projectId:String(projectId),projectRoot:runtime.sourceRoot});
   }
  }
  return {status:proofs.some(proof=>!proof.confirmed)?"unconfirmed":"checkpointed",proofs};
 }
}
module.exports={ChecksQueueBoundary,checkCycleReference};
