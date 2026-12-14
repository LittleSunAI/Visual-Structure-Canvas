"use strict";
const {AsyncLocalStorage}=require("node:async_hooks"),{randomUUID}=require("node:crypto"),{invariant}=require("./errors"),{physicalPath}=require("./model-source-permissions"),{PlanChainJob}=require("../idea-architect/plan-chain-job");
const TERMINAL=new Set(["completed","cancelled","error"]);
const {exactPlanTerminal}=require("../idea-architect/plan-checkpoint-proof"),planReader=require("../idea-architect/plan-reader");
const manualHold=record=>Boolean(record?.control_intent&&(record.control_intent==='stop'||!record.control_reason||record.control_reason==='user'));
class PlanQueueBoundary{
 constructor({queue,coordinator,admission,runtimes,serviceForRuntime}){Object.assign(this,{queue,coordinator,admission,runtimes,serviceForRuntime});this.nativeScope=new AsyncLocalStorage();this.pending=new Map();this.running=new Map();this.preparing=new Map();this.generalSignals=new Map();this.generalContinuations=new Map();}
 notifyExecution(ref){try{this.serviceForRuntime(this.runtimes.get(ref.projectId,{allowClosing:true})).chatService.emit?.('idea-general-execution-changed',{projectId:ref.projectId,ownerType:'idea-architect',ownerId:ref.ownerId});}catch{}}
 async executionContextReadonly(store){
  const saved=await store.readExecutionContextReadonly();if(!saved)return {status:'unavailable',allowedActions:[]};
  const {context,operation,operationRevision}=saved,reference=context.reference;
  if(reference.operationKind!=='PLAN_CHAIN')return {status:'unavailable',context,operationId:operation.operation_id,reason:'Для этой native операции общие команды ещё не подключены.',allowedActions:[]};
  const ref=reference.queueRef,job=this.queue.job(ref.jobId),runtime=this.runtimes.get(ref.projectId,{allowClosing:true}),binding=operation.queue_invocation;
  invariant(job.projectId===ref.projectId&&job.ownerType===ref.ownerType&&job.ownerId===ref.ownerId&&job.commandId===ref.commandId&&job.attempt===ref.attempt&&Object.keys(job.nativeRef).length===Object.keys(ref.nativeRef).length&&Object.entries(ref.nativeRef).every(([key,value])=>job.nativeRef[key]===value)&&binding.sourceRoot===physicalPath(runtime.sourceRoot)&&binding.documentRoot===physicalPath(store.paths.workspace(reference.workspaceId).root),'TARGET_MISMATCH','PLAN native execution binding changed.');
  invariant(JSON.stringify(context)===JSON.stringify((await store.readExecutionContextReadonly())?.context),'CENTER_READ_CHANGED','PLAN target changed while observed.');
  const busy=this.running.has(this.key(ref)),unknown=job.state==='unconfirmed',terminal=TERMINAL.has(job.state)||['COMMITTED','STOPPED','CANCELLED','STALE'].includes(operation.status),available=!unknown&&!terminal&&!job.stopRequested&&operation.control_intent!=='stop'&&!binding.cancelRequested;
  return {status:'available',context,title:saved.workspaceTitle||operation.operation_id,operationId:operation.operation_id,workspaceId:reference.workspaceId,revision:operationRevision,nativeStatus:operation.status,busy,control:operation.general_execution_control||null,pauseRequested:operation.control_intent==='pause',stopProofRequired:operation.execution_stop_proof_required===true,held:!busy&&operation.status==='PAUSED',effectUnconfirmed:unknown,allowedActions:available?['continue','pause','interrupt']:[],reason:unknown?'Остановка native выполнения не подтверждена.':terminal?'Это выполнение завершено.':''};
 }
 async controlExecution(store,request,{centerBinding=null,beforeCommit=null}={}){
  const control=require('../idea-architect/execution-control');control.fingerprint(request);
  const old=await store.readOperationReadonly(request.workspaceId,request.operationId),known=control.receipt(old,request),view=await this.executionContextReadonly(store),ref=view.context?.reference?.queueRef,same=ref&&view.context.reference.operationId===request.operationId&&view.context.reference.workspaceId===request.workspaceId&&view.context.revision===request.contextRevision;
  if(known&&centerBinding)invariant(control.hash(known.centerBinding||null)===control.hash(centerBinding),'EXECUTION_CONTROL_CONFLICT','Native PLAN Center binding changed.');
  if(known&&(!same||old.general_execution_control?.commandId!==known.commandId||!view.allowedActions.length))return {accepted:true,receipt:known,replayed:true,superseded:true};
  invariant(same&&view.allowedActions.includes(request.action==='pause-boundary'?'pause':request.action),'EXECUTION_CONTROL_UNAVAILABLE','Native PLAN execution is unavailable.');
  const committed=await store.commitExecutionControl(request,{beforeCommit,centerBinding,sourceQueueRevision:this.queue.snapshot({includeControlReceipts:false}).revision});this.notifyExecution(ref);return this.applyGeneralControl(ref,committed);
 }
 async applyGeneralControl(ref,committed){
  const accepted=committed.receipt,ack={accepted:true,receipt:accepted,replayed:committed.replayed,nativeConfirmation:'pending'},key=this.key(ref),current=async()=>{
   const {job}=await this.read(ref),record=await job.store.readOperationReadonly(job.workspaceId,job.operationId);
   invariant(record?.general_execution_control?.commandId===accepted.commandId&&record.general_execution_control.fingerprint===accepted.fingerprint&&record.control_intent!=='stop'&&!record.queue_invocation?.cancelRequested,'EXECUTION_CONTROL_SUPERSEDED','PLAN intent was superseded.');return{job,record};
  };
  if(accepted.action==='interrupt'&&!this.generalSignals.has(key)){
   const signal=Promise.resolve().then(async()=>{await current();const {service,job}=await this.read(ref);return this.nativeScope.run({control:true},()=>service.control({workspaceId:job.workspaceId,planWorkspaceId:job.planId,intent:'pause',reason:'user'}));}).catch(error=>require('./notify-observers').notifyObservers(this.coordinator,'diagnostic',{projectId:ref.projectId,code:error.code||'NATIVE_STOP_UNCONFIRMED'})).finally(()=>{if(this.generalSignals.get(key)===signal)this.generalSignals.delete(key);this.scheduleGeneralContinuation(ref);});this.generalSignals.set(key,signal);
  }
  try{
   let {job,record}=await current();const continuing=accepted.action==='continue';
   if(continuing&&record.execution_stop_proof_required){
    if(this.generalSignals.has(key)||this.running.has(key))return ack;
    const proof=await this.reconcile(ref);if(!proof.effectStopped||!proof.resumeSafe||proof.unconfirmed||proof.unknown)return ack;
    ({job,record}=await current());await job.save({},native=>{invariant(native.general_execution_control?.commandId===accepted.commandId&&native.general_execution_control.fingerprint===accepted.fingerprint&&!this.generalSignals.has(key)&&!this.running.has(key),'EXECUTION_CONTROL_SUPERSEDED','PLAN stop proof changed.');return {execution_stop_proof_required:false,control_intent:null,control_reason:null};});
   }
   const queued=this.queue.job(ref.jobId);invariant(queued.attempt===ref.attempt&&queued.commandId===ref.commandId,'TARGET_MISMATCH','PLAN attempt changed before control.');if(TERMINAL.has(queued.state))return ack;
   await this.coordinator.pause({scope:'task',jobId:ref.jobId,paused:!continuing,target:{jobId:ref.jobId,projectId:ref.projectId,ownerType:ref.ownerType,ownerId:ref.ownerId,attempt:ref.attempt,nativeRef:ref.nativeRef},beforeCommit:current,beforeEffect:current,nativeIntent:{kind:'idea-general',commandId:accepted.commandId,fingerprint:accepted.fingerprint}});this.notifyExecution(ref);return ack;
  }catch(error){return {...ack,...(error.code==='EXECUTION_CONTROL_SUPERSEDED'?{superseded:true}:{error:{code:error.code||'NATIVE_STOP_UNCONFIRMED'}})};}
 }
 scheduleGeneralContinuation(ref){
  const key=this.key(ref);if(this.generalContinuations.has(key))return;
  const pending=new Promise(resolve=>setImmediate(resolve)).then(async()=>{const {job}=await this.read(ref),receipt=job.record?.general_execution_control;if(receipt?.action==='continue'&&job.record.status!=='COMMITTED'&&(job.record.execution_stop_proof_required||job.record.status==='PAUSED'))await this.applyGeneralControl({...ref,jobId:this.find(job).jobId,attempt:this.find(job).attempt},{operation:job.record,receipt,replayed:true});}).catch(error=>require('./notify-observers').notifyObservers(this.coordinator,'diagnostic',{projectId:ref.projectId,code:error.code||'NATIVE_STOP_UNCONFIRMED'})).finally(()=>this.generalContinuations.delete(key));this.generalContinuations.set(key,pending);
 }
 executionActivityReadonly(){const owners=new Map();for(const promise of this.running.values()){const a=promise.nativeActivity;if(!a?.callbackActive||a.modelPending>0)continue;const row={projectId:a.ref.projectId,ownerType:"idea-architect",ownerId:a.ref.ownerId,operationId:a.ref.nativeRef.operationId,workspaceId:a.ref.nativeRef.workspaceId,planWorkspaceId:a.ref.nativeRef.planWorkspaceId,status:a.permit.signal?.aborted?"pausing":"running"},key=JSON.stringify([row.projectId,row.ownerId,row.workspaceId]);if(!owners.has(key)||row.status==="pausing")owners.set(key,row);}return [...owners.values()];}
 async observeModel(operation){const a=this.nativeScope.getStore()?.nativeActivity;if(a)a.modelPending++;try{return await operation();}finally{if(a)a.modelPending--;}}
 isNative(){return Boolean(this.nativeScope.getStore());}
 key(ref){return JSON.stringify([ref.projectId,ref.ownerId,ref.commandId]);}
 runtime(service,binding=null){if(binding)return this.runtimes.get(binding.projectId,{allowClosing:true});const root=physicalPath(service.projectPath),found=this.runtimes.list({includeClosing:true}).find(value=>physicalPath(value.sourceRoot)===root);invariant(found,"PROJECT_NOT_OPEN","Plan project is not open.");return this.runtimes.get(found.projectId);}
 makeJob(service,request){return new PlanChainJob({store:service.storeProvider(),workspaceId:request.workspaceId,planId:request.planWorkspaceId,projectPath:service.projectPath,chatService:service.chatService,turnAdapter:service.turnAdapter});}
 reference(job){const binding=job.record.queue_invocation;return {projectId:binding.projectId,ownerType:"idea-architect",ownerId:job.ownerId,commandId:binding.commandId,nativeRef:{operationId:job.operationId,workspaceId:job.workspaceId,planWorkspaceId:job.planId}};}
 find(job){const ref=this.reference(job);return this.queue.snapshot().jobs.find(value=>value.projectId===ref.projectId&&value.ownerType===ref.ownerType&&value.commandId===ref.commandId);}
 async terminal(job,ref,state){
  const {NativeInvocationReceiptStore}=require('./native-invocation-receipt-store'),queued=this.find(job),binding=job.record.queue_invocation,expected=JSON.stringify(job.record);
  if(!queued)return {...ref,terminal:true,state,effectStopped:true};
  invariant(queued.ownerId===ref.ownerId&&Object.keys(queued.nativeRef).length===Object.keys(ref.nativeRef).length&&Object.entries(ref.nativeRef).every(([key,value])=>queued.nativeRef[key]===value),'TARGET_MISMATCH','PLAN terminal proof requires its exact queued attempt.');
  const receipt={schemaVersion:1,projectId:ref.projectId,operationId:job.operationId,invocationId:queued.jobId,ownerId:ref.ownerId,attempt:queued.attempt,commandId:ref.commandId,nativeRef:{...ref.nativeRef},sourceRoot:binding.sourceRoot,documentRoot:binding.documentRoot,state,effectStopped:true};
  const receipts=new NativeInvocationReceiptStore({rootForProject:id=>{invariant(id===ref.projectId,'TARGET_MISMATCH','PLAN receipt belongs to another project.');return job.store.paths.root;}});
  await receipts.update(ref.projectId,queued.jobId,async saved=>{
   const current=await job.store.getOperation(job.workspaceId,job.operationId),latest=this.find(job);
   invariant(JSON.stringify(current)===expected&&latest?.jobId===queued.jobId&&latest.attempt===queued.attempt,'NATIVE_STOP_UNCONFIRMED','PLAN operation changed before terminal proof publication.');
   if(saved){invariant(Object.entries(receipt).every(([key,value])=>JSON.stringify(saved[key])===JSON.stringify(value)),'TARGET_MISMATCH','Saved PLAN terminal attempt cannot be replaced.');return saved;}
   return {...receipt,finishedAt:new Date().toISOString()};
  });
  return {...ref,terminal:true,state,effectStopped:true};
 }
 claims(job){return [{resourceRoot:physicalPath(job.projectPath),namespace:"project-baseline",domain:"source",mode:"read",confidence:"exact"},{resourceRoot:physicalPath(job.store.paths.workspace(job.workspaceId).root),namespace:"idea-architect-documents",domain:job.workspaceId,mode:"write",confidence:"exact"}];}
 permit(job){const scope=this.nativeScope.getStore();invariant(scope?.ref.ownerId===job.ownerId&&scope.ref.nativeRef.operationId===job.operationId&&scope.ref.nativeRef.workspaceId===job.workspaceId,"CYCLE_LEASE_REQUIRED","Plan dispatch requires its original cycle.");return scope.permit;}
 async recordExecutionStarted(job,{threadId,turnId}){
  this.permit(job).validate(this.claims(job),{requiresModel:false});
  const scope=this.nativeScope.getStore(),queued=this.find(job),ref=this.reference(job);
  invariant(queued&&queued.jobId&&Number.isSafeInteger(queued.attempt)&&queued.attempt>0&&queued.state==='active'&&queued.ownerId===job.ownerId&&this.key(scope.ref)===this.key(ref),'CYCLE_LEASE_REQUIRED','PLAN ACK requires its exact active native queue attempt.');
  job.record=(await job.store.recordExecutionStarted(job.workspaceId,job.operationId,{threadId,turnId,queueRef:{...ref,jobId:queued.jobId,attempt:queued.attempt}})).operation;
  this.notifyExecution(ref);
 }
 async read(ref){const runtime=this.runtimes.get(ref.projectId,{allowClosing:true}),service=this.serviceForRuntime(runtime),job=this.makeJob(service,{workspaceId:ref.nativeRef.workspaceId,planWorkspaceId:ref.nativeRef.planWorkspaceId});job.record=await job.store.getOperation(job.workspaceId,job.operationId);const binding=job.record?.queue_invocation;
  invariant(binding?.projectId===ref.projectId&&binding.commandId===ref.commandId&&job.ownerId===ref.ownerId&&job.operationId===ref.nativeRef.operationId&&job.record.idea_workspace_id===job.workspaceId&&job.record.plan_workspace_id===job.planId&&binding.sourceRoot===physicalPath(runtime.sourceRoot)&&binding.sourceRoot===physicalPath(job.projectPath)&&binding.documentRoot===physicalPath(job.store.paths.workspace(job.workspaceId).root),"TARGET_MISMATCH","Saved plan invocation changed its scope.");return {runtime,service,job};}
 async run(service,request){
  const key=service.jobKey(service.storeProvider(),request.workspaceId,request.planWorkspaceId),prior=this.preparing.get(key)||Promise.resolve();
  const prepared=prior.catch(()=>{}).then(()=>this.prepare(service,request)).finally(()=>{if(this.preparing.get(key)===prepared)this.preparing.delete(key);});
  this.preparing.set(key,prepared);const result=await prepared;return result.promise;
 }
 async prepare(service,request){
  const job=this.makeJob(service,request);job.record=await job.store.getOperation(job.workspaceId,job.operationId);const runtime=this.runtime(service,job.record?.queue_invocation);
  request.assertCurrent?.();
  if(request.assistantCreation&&job.record)invariant(JSON.stringify(job.record.assistant_creation)===JSON.stringify(request.assistantCreation)&&job.record.queue_invocation?.commandId===request.commandId,'ADVISOR_IDEA_ACCEPTANCE_CONFLICT','Прежняя цепочка плана относится к другому поручению.');
  let old=job.record?.queue_invocation&&this.find(job);
  const missing=Boolean(job.record?.queue_invocation&&!old);
  if(job.record?.queue_invocation){await this.read(this.reference(job));if(missing){const proof=await this.reconcile(this.reference(job));old={...this.reference(job),state:proof.terminal?proof.state:"waiting",manualPaused:false};}}
  if(old&&!TERMINAL.has(old.state)){
   const pending=this.pending.get(this.key(old));if(pending){if(request.resume&&old.manualPaused){pending.invoke=()=>service.run({...request,queueNative:true});await this.coordinator.pause({scope:"task",jobId:old.jobId,paused:false});}return {promise:pending.promise};}
   const proof=await this.reconcile(old);invariant(proof.notStarted||proof.effectStopped&&proof.resumeSafe,"NATIVE_STOP_UNCONFIRMED","Plan continuation requires an exact checkpoint.");
   let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});this.pending.set(this.key(old),{promise,resolve,reject,invoke:()=>service.run({...request,queueNative:true})});
   if(missing){try{old=await this.coordinator.accept(this.reference(job));if(manualHold(job.record))await this.queue.pause({scope:'task',jobId:old.jobId,paused:true});}catch(error){this.pending.delete(this.key(old));reject(error);throw error;}}
   if(request.resume)await this.coordinator.pause({scope:"task",jobId:old.jobId,paused:false});else this.coordinator.wake();return {promise};
  }
  if(old?.state==="completed")return {promise:Promise.resolve(planReader.readMetadata(job.store.paths,job.workspaceId,job.planId))};
  if(job.record?.control_intent&&!request.resume&&(!job.record.control_reason||job.record.control_reason==="user"||job.record.control_intent==="stop"))throw Object.assign(Error("План остановлен пользователем."),{code:"PLAN_PAUSED"});
  const commandId=request.commandId||randomUUID(),queue_invocation={projectId:runtime.projectId,commandId,sourceRoot:physicalPath(runtime.sourceRoot),documentRoot:physicalPath(job.store.paths.workspace(job.workspaceId).root),nativeStartAcknowledged:false,callbackReturned:false};
  await job.save({operation_kind:"PLAN_CHAIN",idea_workspace_id:job.workspaceId,plan_workspace_id:job.planId,project_path:job.projectPath,status:"PREPARING",queue_invocation,...(request.assistantCreation?{assistant_creation:request.assistantCreation,assistant_settings:request.assistantSettings,model_profile:request.selectedProfile}:{})},null,{assertCurrent:request.assertCurrent});
  let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});const ref=this.reference(job);
  const key=this.key(ref);this.pending.set(key,{promise,resolve,reject,invoke:()=>service.run({...request,queueNative:true})});
  try{request.assertCurrent?.();await this.coordinator.accept(ref);}catch(error){this.pending.delete(key);reject(error);throw error;}return {promise};
 }
 async accept(service,request){
  invariant(typeof request.assertCurrent==='function'&&request.assistantCreation&&request.commandId&&request.selectedProfile,'ADVISOR_IDEA_SETTINGS_INVALID','Нужно точное подготовленное поручение плана.');
  const key=service.jobKey(service.storeProvider(),request.workspaceId,request.planWorkspaceId),prior=this.preparing.get(key)||Promise.resolve();
  const prepared=prior.catch(()=>{}).then(()=>this.prepare(service,request)).finally(()=>{if(this.preparing.get(key)===prepared)this.preparing.delete(key);});
  this.preparing.set(key,prepared);const result=await prepared;result.promise.catch(()=>{});
  const job=this.makeJob(service,request);job.record=await job.store.readOperationReadonly(job.workspaceId,job.operationId);request.assertCurrent();
  const queued=this.find(job);invariant(queued,'ADVISOR_IDEA_ACCEPTANCE_UNCONFIRMED','Очередь плана не подтвердила приём.');return {operation:job.record,job:queued};
 }
 adapter(){return {describe:async ref=>{const {job}=await this.read(ref);return {...ref,exists:true,ready:!job.record.queue_invocation.cancelRequested&&!manualHold(job.record),requiresModel:true,claims:this.claims(job)};},prepareTaskControl:(ref,command)=>this.prepareTaskControl(ref,command),start:(ref,permit)=>this.start(ref,permit),control:(ref,command)=>this.control(ref,command),reconcile:ref=>this.reconcile(ref)};}
 async prepareTaskControl(ref,command={}){
  const {paused=false}=command;if(command.nativeIntent?.kind==='idea-general')return;
  const {job}=await this.read(ref);
  if(job.record?.general_execution_control&&(job.record.general_execution_control.sourceQueueRevision??-1)<command.controlRevision){
   const saved=await job.store.readExecutionContextReadonly();
   if(saved?.context.reference.operationId===job.operationId&&saved.context.reference.workspaceId===job.workspaceId){
    await command.beforeEffect?.(ref);command.assertEffectCurrent?.();
    const committed=await job.store.commitExecutionControl({workspaceId:job.workspaceId,operationId:job.operationId,commandId:'queue-'+(command.controlCommandId||command.controlRevision),contextRevision:saved.context.revision,expectedRevision:saved.operationRevision,action:paused?'interrupt':'continue'},{sourceQueueRevision:command.controlRevision,beforeCommit:()=>{command.assertEffectCurrent?.();invariant(this.queue.job(ref.jobId).manualPaused===paused&&!this.queue.job(ref.jobId).stopRequested,'EXECUTION_CONTROL_SUPERSEDED','PLAN queue intent changed.');}});
    if(paused)void this.applyGeneralControl({...ref,jobId:ref.jobId,attempt:ref.attempt},committed);else this.scheduleGeneralContinuation(ref);this.notifyExecution(ref);return;
   }
  }
  try{await job.save({},current=>{
   const queued=this.find(job),unchanged=()=>{throw Object.assign(Error("Native PLAN control already settled or superseded"),{code:"PLAN_CONTROL_NO_CHANGE"});};
   if(!queued||TERMINAL.has(queued.state)||queued.manualPaused!==paused||queued.stopRequested||current.queue_invocation?.cancelRequested||current.control_intent==="stop"||paused&&queued.state!=="waiting")return unchanged();
   if(paused){if(current.control_intent==="pause"&&manualHold(current))return unchanged();return {control_intent:"pause",status:"PAUSED",control_reason:"user",control_requested_at:new Date().toISOString()};}
   if(current.control_intent!=="pause"||!manualHold(current))return unchanged();
   return {control_intent:null,control_reason:null};
  });}catch(error){if(error.code!=="PLAN_CONTROL_NO_CHANGE")throw error;}
 }
 async start(ref,permit,onRegistered=null){
  const {service,job}=await this.read(ref),key=this.key(ref),pending=this.pending.get(key);invariant(!this.running.has(key),"PLAN_OPERATION_BUSY","Plan cycle is already running.");permit.validate(this.claims(job),{requiresModel:false});
  const nativeActivity={ref,permit,callbackActive:false,modelPending:0};
  const work=(async()=>{await job.save({queue_invocation:{...job.record.queue_invocation,nativeStartAcknowledged:true,callbackReturned:false}});let result,error;
   try{permit.validate(this.claims(job),{requiresModel:false});nativeActivity.callbackActive=true;result=await this.nativeScope.run({ref,permit,nativeActivity},()=>pending?pending.invoke():service.run({workspaceId:job.workspaceId,planWorkspaceId:job.planId,resume:false,queueNative:true}));}catch(cause){error=cause;}finally{nativeActivity.callbackActive=false;}
   const current=await job.store.getOperation(job.workspaceId,job.operationId);await job.save({queue_invocation:{...current.queue_invocation,callbackReturned:true}});
   if(error)pending?.reject(error);else pending?.resolve(result);return result;
  })();Object.defineProperty(work,"nativeActivity",{value:nativeActivity});this.running.set(key,work);onRegistered?.();try{return await work;}finally{this.running.delete(key);this.pending.delete(key);this.notifyExecution(ref);this.scheduleGeneralContinuation(ref);}
 }
 async reconcile(ref){
  const {service,job}=await this.read(ref),live=service.jobs.get(service.jobKey(job.store,job.workspaceId,job.planId)),binding=job.record.queue_invocation;
  if(live?.running||this.running.has(this.key(ref)))return {...ref,effectActive:true,effectStopped:false};
  let checkpoint=job.record.checkpoint;
  if(["dispatching","running"].includes(checkpoint?.status)){
   const exact=await job.chatService.reconcileIdeaArchitectRoleCheckpoint?.(checkpoint).catch(()=>null),resolved=exactPlanTerminal(checkpoint,exact);
   if(!resolved)return {...ref,effectStopped:false,unconfirmed:true};
   checkpoint=resolved;await job.save({checkpoint});
  }
  try{await job.inspectProcesses({stop:['completed','interrupted'].includes(job.record?.checkpoint?.status)});}catch{return {...ref,effectStopped:false,unconfirmed:true};}
  await job.turnAdapter?.reconcile?.(job);
  if(this.admission.snapshot().requests.some(value=>value.projectId===ref.projectId&&value.ownerType==="idea-architect"&&value.ownerId===ref.ownerId&&["running","pausing","unconfirmed"].includes(value.status)))return {...ref,effectStopped:false,unconfirmed:true};
  if(!binding.nativeStartAcknowledged)return {...ref,notStarted:true,effectStopped:true};
  if(!binding.callbackReturned)return {...ref,effectStopped:false,unconfirmed:true};
  if(job.record.status==="COMMITTED")return this.terminal(job,ref,"completed");
  if(binding.cancelRequested)return this.terminal(job,ref,"cancelled");
  const manual=job.record.control_intent&&(!job.record.control_reason||job.record.control_reason==="user"||job.record.control_intent==="stop");
  return {...ref,effectStopped:true,resumeSafe:true,resumeRequired:!manual&&["usage_limit_exceeded","APP_RESTARTED","ADMISSION_CLOSED","ADMISSION_GENERATION_CHANGED","PROVIDER_ACCESS_BLOCKED","PLAN_PAUSED","NATIVE_STOP_UNCONFIRMED"].includes(job.record.last_error?.code)};
 }
 async controlService(service,request){
  if(this.isNative()||request.reason&&request.reason!=="user")return null;const job=this.makeJob(service,request);job.record=await job.store.getOperation(job.workspaceId,job.operationId);if(!job.record?.queue_invocation)return null;let queued=this.find(job);
  if(!queued){const preparing=this.preparing.get(service.jobKey(job.store,job.workspaceId,job.planId));if(preparing){await preparing;job.record=await job.store.getOperation(job.workspaceId,job.operationId);queued=this.find(job);}}
  if(!queued||TERMINAL.has(queued.state))return null;
  if(request.intent==="stop")await this.coordinator.cancel(queued.jobId);else {await this.coordinator.pause({scope:"task",jobId:queued.jobId,paused:true});}return job.store.getOperation(job.workspaceId,job.operationId);
 }
 async control(ref,command){
  const {service,job}=await this.read(ref),key=this.key(ref);
  if(['global','project'].includes(command.scope)&&['pause','resume'].includes(command.action)&&manualHold(job.record))return;
  if(command.action==='pause'&&job.record.general_execution_control&&['pause-boundary','interrupt'].includes(job.record.general_execution_control.action))return;
  if(command.action==='resume'&&job.record.general_execution_control?.action==='continue'){
   if(job.record.execution_stop_proof_required){this.scheduleGeneralContinuation(ref);return;}
   if(this.running.has(key))return;
  }
  if(command.action==="resume"){const proof=await this.reconcile(ref);invariant(proof.notStarted||proof.effectStopped&&proof.resumeSafe,"NATIVE_STOP_UNCONFIRMED","Plan resume requires an exact stopped checkpoint.");if(proof.notStarted)return;if(command.beforeEffect)await command.beforeEffect(ref);command.assertEffectCurrent?.();await job.save({control_intent:null},()=>{command.assertEffectCurrent?.();return {control_intent:null};},{assertCurrent:command.assertEffectCurrent});command.assertEffectCurrent?.();const queued=this.find(job);let ready,failed;const registered=new Promise((resolve,reject)=>{ready=resolve;failed=reject;});void this.start(ref,{validate:(claims,options)=>{command.assertEffectCurrent?.();return this.coordinator.validateCycle(queued.jobId,claims,options);}},ready).then(()=>this.coordinator.refresh(queued.jobId)).catch(error=>{failed(error);require("./notify-observers").notifyObservers(this.coordinator,"diagnostic",{jobId:queued.jobId,code:error.code||"PLAN_RESUME_UNCONFIRMED"});});await registered;return;}
  invariant(["pause","cancel"].includes(command.action),"INVALID_QUEUE_CONTROL","Unknown plan control.");const proof=await this.reconcile(ref);
  if(command.action==="cancel")await job.save({queue_invocation:{...job.record.queue_invocation,cancelRequested:true}});
  await this.nativeScope.run({control:true},()=>service.control({workspaceId:job.workspaceId,planWorkspaceId:job.planId,intent:command.action==="cancel"?"stop":"pause",reason:command.scope==="task"?"user":"queue-"+command.scope}));
  await this.running.get(key)?.catch(()=>{});
  if(proof.notStarted){const current=await job.store.getOperation(job.workspaceId,job.operationId);await job.save({queue_invocation:{...current.queue_invocation,nativeStartAcknowledged:true,callbackReturned:true}});}
  if(command.action==="cancel"){this.pending.get(key)?.reject(Object.assign(Error("План отменён."),{code:"PLAN_STOPPED"}));this.pending.delete(key);}
 }
 async adopt(runtime){const service=this.serviceForRuntime(runtime);await service.restoreJobsForProject();for(const job of service.jobs.values())if(job.record?.queue_invocation?.projectId===runtime.projectId){const existing=this.find(job),queued=await this.coordinator.accept(this.reference(job));if(!existing&&manualHold(job.record)&&!TERMINAL.has(queued.state))await this.queue.pause({scope:"task",jobId:queued.jobId,paused:true});else if(existing&&!queued.manualPaused&&!queued.stopRequested)await this.prepareTaskControl(this.reference(job),{paused:false});}}
}
module.exports={PlanQueueBoundary};
