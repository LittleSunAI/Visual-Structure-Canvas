'use strict';

const {AsyncLocalStorage}=require('node:async_hooks'),{randomUUID}=require('node:crypto');
const {invariant}=require('./errors'),{physicalPath}=require('./model-source-permissions'),{NativeInvocationReceiptStore}=require('./native-invocation-receipt-store');
const {readPhaseCycleReadonly,inspectPhaseCycle}=require('../idea-architect/phase-cycle-proof');
const {createPhaseTurnAdmission}=require('./phase-turn-admission');
const TERMINAL=new Set(['completed','cancelled','error']);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const manualHold=row=>row.control_intent==='pause'&&(!row.control_reason||row.control_reason==='user');

// An adapter to the existing ToolQueueCoordinator. Native phase records and
// PhaseTransitionService retain stages, transactions and continuation logic.
class PhaseQueueBoundary{
 constructor({queue,coordinator,runtimes,admission,serviceForRuntime,context,executionContext,accountGeneration=()=>0}){
  Object.assign(this,{queue,coordinator,runtimes,admission,serviceForRuntime,context});this.scope=new AsyncLocalStorage();this.pending=new Map();this.running=new Map();this.preparing=new Map();this.generalSignals=new Map();this.signalDirty=new Set();this.generalControls=new Map();this.generalApplySettlements=new Map();this.generalContinuations=new Map();this.continuationDirty=new Set();
  this.turnAdmission=createPhaseTurnAdmission({admission,runtimes,context,executionContext,accountGeneration,observeWait:async operation=>{const cycle=this.scope.getStore();if(cycle)cycle.modelPending++;try{return await operation();}finally{if(cycle)cycle.modelPending--;}}});
 }
 key(ref){return JSON.stringify([ref.projectId,ref.ownerId,ref.commandId]);}
 notify(ref){try{this.serviceForRuntime(this.runtimes.get(ref.projectId,{allowClosing:true})).chatService.emit?.('idea-general-execution-changed',{projectId:ref.projectId,ownerType:'idea-architect',ownerId:ref.ownerId});}catch{}}
 async executionContextReadonly(store){
  const saved=await store.readExecutionContextReadonly();if(!saved)return{status:'unavailable',allowedActions:[]};const ref=saved.context.reference.queueRef;
  if(saved.context.reference.operationKind==='PLAN_CHAIN'||!ref||!saved.controlOperation)return{status:'unavailable',context:saved.context,reason:'Нет подтверждённого native parent в очереди.',allowedActions:[]};
  const cycle=await this.read(ref),queued=this.queue.job(ref.jobId),root=saved.controlOperation;
  invariant(cycle.store===store&&queued.attempt===ref.attempt&&same(queued.nativeRef,ref.nativeRef)&&queued.commandId===ref.commandId,'TARGET_MISMATCH','Native phase execution target changed.');
  invariant(same(cycle.view.root,root),'CENTER_READ_CHANGED','Native phase record changed during read.');
  invariant(same(saved.context,(await store.readExecutionContextReadonly())?.context),'CENTER_READ_CHANGED','Native phase pointer changed during observation.');
  const busy=this.running.has(this.key(ref)),terminal=TERMINAL.has(queued.state)||cycle.view.completed,cancelled=queued.stopRequested||root.queue_invocation.cancelRequested,unknown=queued.state==='unconfirmed',snapshot=this.queue.snapshot({includeControlReceipts:false}),scopePaused=snapshot.globalPaused||snapshot.pausedProjects.includes(ref.projectId)||queued.manualPaused,held=!busy&&(root.control_intent==='pause'||scopePaused||root.status==='PAUSED'||cycle.view.child?.status==='PAUSED');
  return{status:'available',context:saved.context,title:saved.workspaceTitle||root.operation_id,operationId:root.operation_id,workspaceId:root.idea_workspace_id,revision:saved.operationRevision,nativeStatus:terminal?queued.state==='cancelled'?'CANCELLED':'COMMITTED':held?'PAUSED':busy?'RUNNING':cycle.view.child?.status||root.status,busy,control:root.general_execution_control||null,pauseRequested:root.control_intent==='pause'||scopePaused,stopProofRequired:root.execution_stop_proof_required===true,held,effectUnconfirmed:unknown,allowedActions:!terminal&&!cancelled?['continue','pause','interrupt']:[],reason:unknown?('Остановка пока не подтверждена; продолжение ждёт native proof.'+(!this.coordinator.providerReady()?' Нет доступа к модели.':'')):terminal?'Выполнение завершено.':cancelled?'Остановка всей цепочки ещё завершается.':snapshot.globalPaused?'Пауза приложения.':snapshot.pausedProjects.includes(ref.projectId)?'Пауза проекта.':!this.coordinator.providerReady()?'Ожидание доступа к модели.':''};
 }
 async controlExecution(store,request,{centerBinding=null,beforeCommit=null}={}){
  const control=require('../idea-architect/execution-control');control.fingerprint(request);const old=await store.readOperationReadonly(request.workspaceId,request.operationId),known=control.receipt(old,request),view=await this.executionContextReadonly(store),ref=view.context?.reference?.queueRef,sameTarget=ref&&view.operationId===request.operationId&&view.workspaceId===request.workspaceId&&view.context.revision===request.contextRevision;
  if(known&&centerBinding)invariant(control.hash(known.centerBinding||null)===control.hash(centerBinding),'EXECUTION_CONTROL_CONFLICT','Native phase Center binding changed.');
  if(known&&(!sameTarget||old.general_execution_control?.commandId!==known.commandId||!view.allowedActions.length))return{accepted:true,receipt:known,replayed:true,superseded:true};
  invariant(sameTarget&&view.allowedActions.includes(request.action==='pause-boundary'?'pause':request.action),'EXECUTION_CONTROL_UNAVAILABLE','Native phase execution is unavailable.');
  const committed=await store.commitExecutionControl(request,{beforeCommit,centerBinding,sourceQueueRevision:this.queue.snapshot({includeControlReceipts:false}).revision});this.notify(ref);return this.applyGeneralControl(ref,committed);
 }
 startGeneralSignal(ref){
  const key=this.key(ref);if(this.generalSignals.has(key)){this.signalDirty.add(key);return;}
  // Run outside the coordinator control tail. Continue may persist while this
  // proof is pending, but its fence prevents another model turn or publication.
  const work=Promise.resolve().then(async()=>{
   let cycle=await this.read(ref);if(!cycle.view.root.execution_stop_proof_required)return;this.running.get(key)?.cycle.controller.abort();
   await inspectPhaseCycle({store:cycle.store,workspaceId:cycle.workspaceId,operationId:cycle.operationId,projectPath:cycle.projectPath,chatService:cycle.chatService,stop:true}).catch(()=>{});
   await this.running.get(key)?.catch(()=>{});
   for(let pass=0;pass<64;pass++){const pending=[...(this.generalApplySettlements.get(key)||[])];if(!pending.length)break;await Promise.all(pending);invariant(pass<63,'NATIVE_STOP_UNCONFIRMED','Native phase intents have not settled.');}
   await this.coordinator.waitForNativeControlBoundary(ref);cycle=await this.read(ref);
   const proof=await inspectPhaseCycle({store:cycle.store,workspaceId:cycle.workspaceId,operationId:cycle.operationId,projectPath:cycle.projectPath,chatService:cycle.chatService,stop:true});
   invariant(proof.effectStopped&&!proof.unknown,'NATIVE_STOP_UNCONFIRMED','Phase fast stop still owns native effects.');
   await this.patch(cycle,current=>({execution_stop_proof_required:false,control_intent:current.general_execution_control?.action==='continue'?null:'pause'}));
  }).catch(error=>require('./notify-observers').notifyObservers(this.coordinator,'diagnostic',{projectId:ref.projectId,code:error.code||'NATIVE_STOP_UNCONFIRMED'})).finally(()=>{if(this.generalSignals.get(key)===work)this.generalSignals.delete(key);this.notify(ref);this.scheduleGeneralContinuation(ref);if(this.signalDirty.delete(key))setImmediate(()=>this.startGeneralSignal(ref));});this.generalSignals.set(key,work);
 }
 async applyGeneralControl(ref,committed){
  const accepted=committed.receipt,key=this.key(ref),ack={accepted:true,receipt:accepted,replayed:committed.replayed,nativeConfirmation:'pending'},current=async()=>{const cycle=await this.read(ref),row=cycle.view.root;invariant(row.general_execution_control?.commandId===accepted.commandId&&row.general_execution_control.fingerprint===accepted.fingerprint&&!row.queue_invocation.cancelRequested,'EXECUTION_CONTROL_SUPERSEDED','Native phase intent changed.');return cycle;};
  let settle;const settled=new Promise(resolve=>{settle=resolve;});if(!this.generalApplySettlements.has(key))this.generalApplySettlements.set(key,new Set());this.generalApplySettlements.get(key).add(settled);if(this.generalSignals.has(key))this.signalDirty.add(key);
  if(accepted.action==='interrupt')this.startGeneralSignal(ref);
  try{
   let cycle=await current();const continuing=accepted.action==='continue';
   if(continuing&&cycle.view.root.execution_stop_proof_required){
    if(this.generalSignals.has(key)||this.running.has(key))return ack;
    const proof=await this.reconcile(ref);if(proof.terminal)return{...ack,nativeConfirmation:'terminal'};if(!proof.effectStopped||!proof.resumeSafe||proof.unconfirmed||proof.unknown)return ack;
    cycle=await current();await this.patch(cycle,row=>{invariant(row.general_execution_control?.commandId===accepted.commandId&&!this.running.has(key)&&!this.generalSignals.has(key),'EXECUTION_CONTROL_SUPERSEDED','Phase stop proof changed.');return{execution_stop_proof_required:false,control_intent:null,control_reason:null};});
   }
   const queued=this.queue.job(ref.jobId);invariant(queued.attempt===ref.attempt&&queued.commandId===ref.commandId,'TARGET_MISMATCH','Native phase queue attempt changed.');if(TERMINAL.has(queued.state))return{...ack,nativeConfirmation:'terminal'};
   this.generalControls.set(key,accepted.commandId);
   try{await this.coordinator.pause({scope:'task',jobId:ref.jobId,paused:!continuing,target:{jobId:ref.jobId,projectId:ref.projectId,ownerType:ref.ownerType,ownerId:ref.ownerId,attempt:ref.attempt,nativeRef:ref.nativeRef},beforeCommit:current,beforeEffect:current,nativeIntent:{kind:'idea-phase-general',commandId:accepted.commandId,fingerprint:accepted.fingerprint}});}finally{if(this.generalControls.get(key)===accepted.commandId)this.generalControls.delete(key);}
   this.notify(ref);return ack;
  }catch(error){return{...ack,...(error.code==='EXECUTION_CONTROL_SUPERSEDED'?{superseded:true}:{error:{code:error.code||'NATIVE_STOP_UNCONFIRMED'}})};}finally{settle();const pending=this.generalApplySettlements.get(key);pending?.delete(settled);if(!pending?.size)this.generalApplySettlements.delete(key);}
 }
 scheduleGeneralContinuation(ref){
  const key=this.key(ref);this.continuationDirty.add(key);if(this.generalContinuations.has(key))return;
  const work=new Promise(resolve=>setImmediate(resolve)).then(async()=>{do{this.continuationDirty.delete(key);const cycle=await this.read(ref),row=cycle.view.root,queued=this.find(ref);if(queued&&!TERMINAL.has(queued.state)&&row.general_execution_control?.action==='continue'&&(row.execution_stop_proof_required||row.control_intent==='pause'||row.status==='PAUSED'))await this.applyGeneralControl({...ref,jobId:queued.jobId,attempt:queued.attempt},{receipt:row.general_execution_control,replayed:true});}while(this.continuationDirty.has(key));}).catch(error=>require('./notify-observers').notifyObservers(this.coordinator,'diagnostic',{projectId:ref.projectId,code:error.code||'NATIVE_STOP_UNCONFIRMED'})).finally(()=>this.generalContinuations.delete(key));this.generalContinuations.set(key,work);
 }
 isNative(){return Boolean(this.scope.getStore());}
 claims(cycle){return[{resourceRoot:physicalPath(cycle.projectPath),namespace:'project-baseline',domain:'source',mode:'read',confidence:'exact'},{resourceRoot:physicalPath(cycle.store.paths.workspace(cycle.workspaceId).root),namespace:'idea-architect-documents',domain:cycle.workspaceId,mode:'write',confidence:'exact'}];}
 reference(store,workspaceId,operation){const saved=operation.queue_invocation;return{projectId:saved.projectId,ownerType:'idea-architect',ownerId:`phase:${workspaceId}:${operation.operation_id}`,commandId:saved.commandId,nativeRef:{operationId:operation.operation_id,workspaceId}};}
 find(ref){return this.queue.snapshot({includeControlReceipts:false}).jobs.find(row=>same({projectId:row.projectId,ownerId:row.ownerId,commandId:row.commandId},{projectId:ref.projectId,ownerId:ref.ownerId,commandId:ref.commandId}));}
 async read(ref){
  invariant(ref.ownerType==='idea-architect'&&Object.keys(ref.nativeRef).length===2,'TARGET_MISMATCH','Exact phase queue reference is required.');
  const runtime=this.runtimes.get(ref.projectId,{allowClosing:true}),service=this.serviceForRuntime(runtime),store=service.store(runtime.sourceRoot),workspaceId=ref.nativeRef.workspaceId,operationId=ref.nativeRef.operationId,view=await readPhaseCycleReadonly({store,workspaceId,operationId}),binding=view.root.queue_invocation;
  invariant(binding?.projectId===ref.projectId&&binding.commandId===ref.commandId&&same(this.reference(store,workspaceId,view.root),{projectId:ref.projectId,ownerType:ref.ownerType,ownerId:ref.ownerId,commandId:ref.commandId,nativeRef:ref.nativeRef})&&binding.sourceRoot===physicalPath(runtime.sourceRoot)&&binding.documentRoot===physicalPath(view.documentRoot),'TARGET_MISMATCH','Saved native phase queue/source binding changed.');
  return{runtime,service,store,workspaceId,operationId,projectPath:runtime.sourceRoot,chatService:service.chatService,ref,view};
 }
 async patch(cycle,mutate){return cycle.store.recordOperation(cycle.workspaceId,{operation_id:cycle.operationId},current=>{invariant(current.queue_invocation?.commandId===cycle.ref.commandId&&current.queue_invocation.projectId===cycle.ref.projectId,'TARGET_MISMATCH','Native phase queue command changed.');return mutate(current);});}
 async run(service,options,invoke){return(await this.prepareSerialized(service,options,invoke)).promise;}
 async accept(service,options,{assertCurrent,commandId}={}){
  const prepared=await this.prepareSerialized(service,{...options,assertCurrent,commandId},()=>service.continuePhaseOperation({workspaceId:options.workspaceId,operationId:options.operationId}));
  prepared.promise.catch(()=>{});
  assertCurrent?.();
  const store=options.store||service.store(options.projectPath||service.projectRoot()),operation=await store.readOperationReadonly(options.workspaceId,options.operationId),ref=this.reference(store,options.workspaceId,operation),job=this.find(ref);
  invariant(job,'NATIVE_STOP_UNCONFIRMED','Native phase acceptance has no retained queue job.');
  return job;
 }
 async prepareSerialized(service,{workspaceId,operationId,resume=false,store:providedStore=null,projectPath:providedRoot=null,assertCurrent=undefined,commandId=null},invoke){
  invariant(typeof invoke==='function','INVALID_PHASE_INVOCATION','Native phase callback is required.');const projectPath=providedRoot||service.projectRoot(),store=providedStore||service.store(projectPath),key=JSON.stringify([store.projectId,store.paths.root,workspaceId,operationId]),prior=this.preparing.get(key)||Promise.resolve();
  const preparing=prior.catch(()=>{}).then(()=>this.prepare({service,store,projectPath,workspaceId,operationId,resume,invoke,assertCurrent,commandId})).finally(()=>{if(this.preparing.get(key)===preparing)this.preparing.delete(key);});this.preparing.set(key,preparing);return preparing;
 }
 async prepare({service,store,projectPath,workspaceId,operationId,resume,invoke,assertCurrent=undefined,commandId=null}){
  assertCurrent?.();
  let operation=await store.readOperationReadonly(workspaceId,operationId),binding=operation?.queue_invocation;
  invariant(operation&&!operation.phase_parent&&['TRANSITION_TECHNICAL','TECHNICAL_STARTUP','IDEA_READINESS','TECHNICAL_READINESS','IDEA_WORK','TECHNICAL_WORK','FOUNDATION_START'].includes(operation.operation_kind),'TARGET_MISMATCH','Saved native phase root is required before queueing.');
  const runtime=this.runtimes.list({includeClosing:true}).find(row=>row.projectId===store.projectId&&physicalPath(row.sourceRoot)===physicalPath(projectPath));invariant(runtime,'PROJECT_NOT_OPEN','Original phase project is not open.');
  if(!binding){
   let fresh=operation.status==='PREPARING'&&(!operation.thread_id||operation.operation_kind==='TECHNICAL_STARTUP'||require('../idea-architect/phase-cycle-proof').readinessNotDispatched(operation))&&!operation.native_execution_checkpoint;
   if(!fresh){
    const proof=await inspectPhaseCycle({store,workspaceId,operationId,projectPath,chatService:service.chatService});
    invariant(proof.effectStopped===true&&!proof.unknown,'NATIVE_STOP_UNCONFIRMED','A started phase needs its exact stopped native checkpoint before queue adoption.');
    fresh=proof.proofs.length>0&&proof.proofs.every(row=>row.notStarted===true);
    const turns=proof.proofs.filter(row=>row.threadId),blocked=this.admission.snapshot().requests.some(row=>row.projectId===runtime.projectId&&row.ownerType==='idea-architect'&&row.lease&&turns.some(turn=>[row.nativeEffect,row.nativeDispatch].some(native=>native?.threadId===turn.threadId)));
    invariant(!blocked,'NATIVE_STOP_UNCONFIRMED','Original native phase admission remains retained; adoption cannot bypass its hold.');
   }
   const expected=operation;binding={projectId:runtime.projectId,commandId:commandId||randomUUID(),sourceRoot:physicalPath(projectPath),documentRoot:physicalPath(store.paths.workspace(workspaceId).root),nativeStartAcknowledged:!fresh,callbackReturned:!fresh,...(!fresh?{dispatchPrepared:true}:{})};operation=await store.recordOperation(workspaceId,{operation_id:operationId},current=>{invariant(!current.queue_invocation&&same(current,expected),'TARGET_MISMATCH','Phase changed before native queue publication.');return{queue_invocation:binding};},{assertCurrent});
  }
  invariant(!commandId||binding.commandId===commandId,'TARGET_MISMATCH','Native phase command differs from its prepared request.');
  assertCurrent?.();const ref=this.reference(store,workspaceId,operation);await this.read(ref);let queued=this.find(ref),key=this.key(ref),pending=this.pending.get(key);
  if(queued&&TERMINAL.has(queued.state)){invariant(queued.state==='completed','PHASE_CANCELLED','This native phase cycle was cancelled.');return{promise:Promise.resolve({already_completed:true,operation})};}
  const resumeQueued=()=>this.coordinator.pause({scope:'task',jobId:queued.jobId,paused:false,target:{jobId:queued.jobId,projectId:queued.projectId,ownerType:queued.ownerType,ownerId:queued.ownerId,attempt:queued.attempt,nativeRef:queued.nativeRef}});
  if(pending){if(resume&&queued)await resumeQueued();return{promise:pending.promise};}
  if(binding.nativeStartAcknowledged){const proof=await this.reconcile(ref);if(proof.terminal&&proof.state==='completed')return{promise:Promise.resolve({already_completed:true,operation})};invariant(proof.effectStopped===true&&proof.resumeSafe===true&&!proof.unconfirmed,'NATIVE_STOP_UNCONFIRMED','Native phase continuation requires its exact stopped cycle.');}
  let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});promise.catch(()=>{});pending={promise,resolve,reject,invoke};this.pending.set(key,pending);
  try{if(!queued){queued=await this.coordinator.accept(ref,{assertCurrent});if(manualHold(operation))await this.queue.pause({scope:'task',jobId:queued.jobId,paused:true});}if(resume)await resumeQueued();else this.coordinator.wake();}catch(error){this.pending.delete(key);reject(error);throw error;}
  return{promise};
 }
 async boundary({store,workspaceId,operationId}){
  const cycle=this.scope.getStore();if(!cycle)return;
  invariant(cycle.store===store&&cycle.workspaceId===workspaceId,'TARGET_MISMATCH','Native phase boundary crossed another project/workspace.');
  const view=await readPhaseCycleReadonly({store,workspaceId,operationId:cycle.operationId});invariant([view.root,view.child].some(node=>node?.operation_id===operationId),'TARGET_MISMATCH','Model operation is outside the native phase parent.');
  invariant(!view.root.queue_invocation.cancelRequested,'PHASE_CANCELLED','Native phase cycle was cancelled.');invariant(view.root.control_intent!=='pause','PHASE_PAUSED','Native phase is paused.');cycle.permit.validate(this.claims(cycle),{requiresModel:false});
  invariant(!view.root.execution_stop_proof_required,'NATIVE_STOP_UNCONFIRMED','Native phase still awaits its previous stop proof.');
 }
 async dispatch(request,operation){const cycle=this.scope.getStore();invariant(cycle&&request.store===cycle.store&&request.workspaceId===cycle.workspaceId,'CYCLE_LEASE_REQUIRED','Phase model requires its exact native parent.');await this.boundary(request);return this.turnAdmission({cycle,operationId:request.operationId,conversation:request.conversation},async()=>{await this.patch(cycle,current=>({queue_invocation:{...current.queue_invocation,dispatchPrepared:true},...(request.operationId===cycle.operationId&&['IDEA_READINESS','TECHNICAL_READINESS','IDEA_WORK','TECHNICAL_WORK','FOUNDATION_START'].includes(current.operation_kind)?{native_dispatch_prepared:true}:{})}));await this.boundary(request);return operation(cycle.signal);});}
 async recordExecutionStarted({store,workspaceId,operationId},{threadId,turnId}){
  const cycle=this.scope.getStore();invariant(cycle&&cycle.store===store&&cycle.workspaceId===workspaceId,'CYCLE_LEASE_REQUIRED','Phase ACK needs its captured native parent.');
  const queued=this.find(cycle.ref),lease=queued?.resourceLease;invariant(queued&&lease&&['active','stopping','unconfirmed'].includes(queued.state)&&queued.commandId===cycle.ref.commandId,'CYCLE_LEASE_REQUIRED','Phase ACK requires its original active queue attempt.');
  // A pause may arrive after provider dispatch and before this ACK. Persisting
  // that fact must validate the retained resource, not request another dispatch.
  this.coordinator.resources.validateDelegation({projectId:queued.projectId,leaseId:lease.leaseId,generation:lease.generation,parentOwnerType:queued.ownerType,parentOwnerId:queued.ownerId,claims:this.claims(cycle)});
  const view=await readPhaseCycleReadonly({store,workspaceId,operationId:cycle.operationId});invariant([view.root,view.child].some(node=>node?.operation_id===operationId),'TARGET_MISMATCH','ACK belongs to another native phase cycle.');
  const saved=await store.recordExecutionStarted(workspaceId,operationId,{threadId,turnId,queueRef:{...this.reference(store,workspaceId,view.root),jobId:queued.jobId,attempt:queued.attempt}});cycle.chatService.emit?.('idea-general-execution-changed',{projectId:queued.projectId,ownerType:'idea-architect',ownerId:queued.ownerId});return saved;
 }
 adapter(){return{guardTaskResumeMetadata:()=>true,describe:async ref=>{const cycle=await this.read(ref);return{...ref,exists:true,ready:!cycle.view.root.queue_invocation.cancelRequested&&!manualHold(cycle.view.root)&&!cycle.view.root.execution_stop_proof_required,requiresModel:true,claims:this.claims(cycle)};},start:(ref,permit)=>this.start(ref,permit),control:(ref,command)=>this.control(ref,command),reconcile:ref=>this.reconcile(ref),prepareTaskControl:(ref,command)=>this.prepareTaskControl(ref,command)};}
 async prepareTaskControl(ref,command){
  if(command.nativeIntent?.kind==='idea-phase-general')return;
  const cycle=await this.read(ref),queued=this.find(ref),paused=command.paused;
  if(!queued||TERMINAL.has(queued.state)||queued.stopRequested||queued.manualPaused!==paused||cycle.view.root.queue_invocation.cancelRequested)return;
  const saved=await cycle.store.readExecutionContextReadonly();
  if(saved?.controlOperation?.operation_id===cycle.operationId&&saved.context.reference.workspaceId===cycle.workspaceId){
   await command.beforeEffect?.(ref);command.assertEffectCurrent?.();
   const committed=await cycle.store.commitExecutionControl({workspaceId:cycle.workspaceId,operationId:cycle.operationId,commandId:'queue-'+(command.controlCommandId||command.controlRevision),contextRevision:saved.context.revision,expectedRevision:saved.operationRevision,action:paused?'interrupt':'continue'},{sourceQueueRevision:command.controlRevision,beforeCommit:()=>{command.assertEffectCurrent?.();const current=this.find(ref);invariant(current?.manualPaused===paused&&!current.stopRequested,'EXECUTION_CONTROL_SUPERSEDED','Phase queue intent changed.');}});
   if(paused)this.startGeneralSignal(ref);else if(committed.operation.execution_stop_proof_required)this.scheduleGeneralContinuation(ref);this.notify(ref);return committed;
  }
  await this.patch(cycle,current=>{command.assertEffectCurrent?.();const job=this.find(ref);invariant(job?.manualPaused===paused&&!job.stopRequested,'EXECUTION_CONTROL_SUPERSEDED','Phase lower pause changed.');return paused?{control_intent:'pause',control_reason:'user'}:manualHold(current)?{control_intent:null,control_reason:null}:{};});
 }
 async start(ref,permit,onRegistered=null){
  const cycle=await this.read(ref),key=this.key(ref),pending=this.pending.get(key);invariant(!this.running.has(key),'PHASE_OPERATION_BUSY','Native phase cycle is already running.');permit.validate(this.claims(cycle),{requiresModel:false});Object.assign(cycle,{permit,controller:new AbortController(),modelPending:0});cycle.signal=cycle.controller.signal;
  const work=(async()=>{
   const queued=this.find(ref);invariant(queued?.jobId&&Number.isSafeInteger(queued.attempt),'TARGET_MISMATCH','Native phase attempt is missing.');await this.patch(cycle,current=>({queue_invocation:{...current.queue_invocation,jobId:queued.jobId,attempt:queued.attempt,nativeStartAcknowledged:true,callbackReturned:false}}));let result,error;
   try{result=await this.context.run(cycle.runtime,()=>this.scope.run(cycle,()=>pending?pending.invoke():cycle.service.continuePhaseOperation({workspaceId:cycle.workspaceId,operationId:cycle.operationId})));}catch(cause){error=cause;}
   await this.patch(cycle,current=>({queue_invocation:{...current.queue_invocation,callbackReturned:true}}));if(error)pending?.reject(error);else pending?.resolve(result);return result;
  })().catch(error=>{pending?.reject(error);throw error;});Object.defineProperty(work,'cycle',{value:cycle});this.running.set(key,work);onRegistered?.();try{return await work;}finally{this.running.delete(key);this.pending.delete(key);this.notify(ref);this.scheduleGeneralContinuation(ref);}
 }
 async terminal(cycle,state){
  if(state==='cancelled'&&cycle.view.root.operation_kind==='FOUNDATION_START'){
   if(cycle.view.completed)return this.terminal(cycle,'completed');
   await this.context.run(cycle.runtime,()=>require('../idea-architect/foundation-queued-work').cancel(cycle.service,{store:cycle.store,workspaceId:cycle.workspaceId,operation:cycle.view.root}));
   cycle=await this.read(cycle.ref);
   if(cycle.view.completed)return this.terminal(cycle,'completed');
  }
  const queued=this.find(cycle.ref);if(!queued)return{...cycle.ref,terminal:true,state,effectStopped:true};const expected=JSON.stringify(cycle.view),receipt={schemaVersion:1,projectId:queued.projectId,operationId:cycle.operationId,ownerId:queued.ownerId,invocationId:queued.jobId,commandId:queued.commandId,attempt:queued.attempt,nativeRef:queued.nativeRef,sourceRoot:cycle.view.root.queue_invocation.sourceRoot,documentRoot:cycle.view.root.queue_invocation.documentRoot,state,effectStopped:true};
  const receipts=new NativeInvocationReceiptStore({rootForProject:id=>{invariant(id===queued.projectId,'TARGET_MISMATCH','Phase terminal belongs to another project.');return cycle.store.paths.root;}});await receipts.update(queued.projectId,queued.jobId,async saved=>{const current=await this.read(cycle.ref),latest=this.find(cycle.ref);invariant(JSON.stringify(current.view)===expected&&latest?.jobId===queued.jobId&&latest.attempt===queued.attempt,'NATIVE_STOP_UNCONFIRMED','Native phase changed before terminal receipt.');if(saved){invariant(Object.entries(receipt).every(([key,value])=>same(saved[key],value)),'TARGET_MISMATCH','Native phase terminal attempt cannot be replaced.');return saved;}return{...receipt,finishedAt:new Date().toISOString()};});return{...cycle.ref,terminal:true,state,effectStopped:true};
 }
 liveEffectReadonly(ref){
  const cycle=this.running.get(this.key(ref))?.cycle;if(!cycle)return null;
  const runtime=this.runtimes.get(ref.projectId,{allowClosing:true}),queued=this.find(ref);
  invariant(cycle.runtime===runtime&&cycle.store===this.serviceForRuntime(runtime).store(runtime.sourceRoot)&&same(this.reference(cycle.store,cycle.workspaceId,cycle.view.root),{projectId:ref.projectId,ownerType:ref.ownerType,ownerId:ref.ownerId,commandId:ref.commandId,nativeRef:ref.nativeRef})&&queued&&(!ref.jobId||queued.jobId===ref.jobId)&&(!ref.attempt||queued.attempt===ref.attempt)&&(!cycle.ref.jobId||queued.jobId===cycle.ref.jobId)&&(!cycle.ref.attempt||queued.attempt===cycle.ref.attempt)&&physicalPath(runtime.sourceRoot)===physicalPath(cycle.projectPath),'TARGET_MISMATCH','Live native phase belongs to another exact invocation.');
  // The registered owner callback already proves an active effect. A concurrent
  // checkpoint replacement cannot make that writer idle/unknown or revoke its
  // parent grant. Terminal and stopped receipts still require native disk and
  // physical process proof after this callback has settled.
  return{...ref,effectActive:true,effectStopped:false};
 }
 async reconcile(ref){
  const live=this.liveEffectReadonly(ref);if(live)return live;
  let cycle=await this.read(ref);const started=this.liveEffectReadonly(ref);if(started)return started;const binding=cycle.view.root.queue_invocation;
  if(!binding.nativeStartAcknowledged)return binding.cancelRequested?this.terminal(cycle,'cancelled'):{...ref,notStarted:true,effectStopped:true};
  if(!binding.callbackReturned)return{...ref,effectStopped:false,unconfirmed:true};
  try{
   await this.turnAdmission.reconcile(cycle);cycle=await this.read(ref);const registered=this.liveEffectReadonly(ref);if(registered)return registered;const nodes=[cycle.view.root,cycle.view.child].filter(Boolean),noOwnAck=nodes.every(node=>!node.native_execution_checkpoint),notDispatched=noOwnAck&&((!cycle.view.root.queue_invocation.dispatchPrepared&&nodes.every(node=>!node.thread_id))||await this.turnAdmission.notDispatchedReadonly(cycle));const dispatching=this.liveEffectReadonly(ref);if(dispatching)return dispatching;if(notDispatched)return cycle.view.root.queue_invocation.cancelRequested?this.terminal(cycle,'cancelled'):{...ref,effectStopped:true,resumeSafe:true};const proof=await inspectPhaseCycle({store:cycle.store,workspaceId:cycle.workspaceId,operationId:cycle.operationId,projectPath:cycle.projectPath,chatService:cycle.chatService});
   // A new callback/result publication may register while passive turn proof
   // awaits. Its live ownership outranks that older completed-turn snapshot.
   const publishing=this.liveEffectReadonly(ref);if(publishing)return publishing;
   if(cycle.view.root.queue_invocation.cancelRequested)return this.terminal(cycle,'cancelled');if(proof.completed)return this.terminal(cycle,'completed');
   if(nodes.some(node=>['IDEA_READINESS','TECHNICAL_READINESS','IDEA_WORK','TECHNICAL_WORK','FOUNDATION_START'].includes(node.operation_kind)&&node.status!=='COMMITTED'&&!node.readiness_result&&!node.work_result&&proof.proofs.some(row=>row.operationId===node.operation_id&&row.nativeStatus==='completed')))return{...ref,effectStopped:true,unconfirmed:true,reason:'NATIVE_RESULT_NOT_RETAINED'};
   if(cycle.view.root.general_execution_control?.action==='continue'&&cycle.view.root.execution_stop_proof_required)this.scheduleGeneralContinuation(ref);
   return{...ref,effectStopped:true,resumeSafe:true,resumeRequired:!manualHold(cycle.view.root)&&['usage_limit_exceeded','ADMISSION_CLOSED','ADMISSION_GENERATION_CHANGED','PROVIDER_ACCESS_BLOCKED','NATIVE_STOP_UNCONFIRMED'].includes(cycle.view.root.last_error?.code||cycle.view.child?.last_error?.code)};
  }catch(error){const started=this.liveEffectReadonly(ref);if(started)return started;if(['READ_SOURCE_CHANGED','CENTER_READ_CHANGED'].includes(error.code))throw error;return{...ref,effectStopped:false,unconfirmed:true,reason:error.code||'NATIVE_STOP_UNCONFIRMED'};}
 }
 async control(ref,command){
  const cycle=await this.read(ref),key=this.key(ref);if(['global','project'].includes(command.scope)&&manualHold(cycle.view.root)&&command.action==='resume')return;
  if(command.action==='resume'){
   if(cycle.view.root.general_execution_control?.action==='continue'&&cycle.view.root.execution_stop_proof_required){this.scheduleGeneralContinuation(ref);return;}
   const live=this.running.get(key)?.cycle;if(live&&!live.signal.aborted&&!cycle.view.root.execution_stop_proof_required){await this.patch(cycle,()=>({control_intent:null,control_reason:null}));return;}
   const proof=await this.reconcile(ref);invariant(proof.notStarted||proof.effectStopped&&proof.resumeSafe&&!proof.unconfirmed,'NATIVE_STOP_UNCONFIRMED','Phase resume requires an exact stopped parent and descendants.');if(proof.notStarted)return;await command.beforeEffect?.(ref);command.assertEffectCurrent?.();await this.patch(cycle,current=>{command.assertEffectCurrent?.();return{control_intent:null,control_reason:null};});if(this.running.has(key))return;const queued=this.find(ref);let registered,rejected;const ready=new Promise((yes,no)=>{registered=yes;rejected=no;});void this.start(ref,{validate:(claims,options)=>{command.assertEffectCurrent?.();return this.coordinator.validateCycle(queued.jobId,claims,options);}},registered).then(()=>this.coordinator.refresh(queued.jobId)).catch(error=>{rejected(error);require('./notify-observers').notifyObservers(this.coordinator,'diagnostic',{jobId:queued.jobId,code:error.code||'NATIVE_STOP_UNCONFIRMED'});});await ready;return;
  }
  invariant(['pause','cancel'].includes(command.action),'INVALID_QUEUE_CONTROL','Unknown native phase control.');await this.patch(cycle,current=>({control_intent:'pause',control_reason:command.scope==='task'||manualHold(current)?'user':'queue-'+command.scope,...(command.action==='cancel'?{queue_invocation:{...current.queue_invocation,cancelRequested:true}}:{})}));
  if(!cycle.view.root.queue_invocation.nativeStartAcknowledged)return;
  if(command.action==='pause'&&(this.generalSignals.has(key)||cycle.view.root.general_execution_control&&this.generalControls.get(key)===cycle.view.root.general_execution_control.commandId))return;
  const live=this.running.get(key)?.cycle;if(live)live.controller.abort();
  if(!cycle.view.root.queue_invocation.dispatchPrepared){await this.running.get(key)?.catch(()=>{});const proof=await this.reconcile(ref);if(proof.effectStopped&&!proof.unconfirmed)return;}
  // Abort settles only this cycle's callback; it has no coordinator control
  // dependency. Wait for its final native metadata before the physical proof.
  await this.running.get(key)?.catch(()=>{});
  try{await inspectPhaseCycle({store:cycle.store,workspaceId:cycle.workspaceId,operationId:cycle.operationId,projectPath:cycle.projectPath,chatService:cycle.chatService,stop:true});}catch(error){throw Object.assign(error,{nativeEffectUnknown:true});}
 }
 async controlCycle(service,{workspaceId,operationId},action='pause',captured=null){
  const projectPath=captured?.projectPath||service.projectRoot(),store=captured?.store||service.store(projectPath),selected=await store.readOperationReadonly(workspaceId,operationId);if(!selected)return null;
  let root=selected;if(selected.phase_parent)root=(await store.readPhaseStartupBindingReadonly(workspaceId,selected.phase_parent.operationId,selected.operation_id)).parent;
  if(!root.queue_invocation)return null;
  const ref=this.reference(store,workspaceId,root),cycle=await this.read(ref),queued=this.find(ref);invariant(queued&&!TERMINAL.has(queued.state),'PHASE_CONTROL_UNAVAILABLE','This native phase cycle is no longer active.');
  const target={jobId:queued.jobId,projectId:queued.projectId,ownerType:queued.ownerType,ownerId:queued.ownerId,attempt:queued.attempt,nativeRef:queued.nativeRef};
  if(action==='cancel')await this.coordinator.cancel(queued.jobId,{target});else await this.coordinator.pause({scope:'task',jobId:queued.jobId,paused:true,target});
  const proof=await this.reconcile(ref);return{accepted:true,stopped:proof.effectStopped===true&&!proof.unconfirmed,operationId:cycle.operationId,nativeConfirmation:proof.effectStopped===true&&!proof.unconfirmed?'stopped':'pending',operation:await store.readOperationReadonly(workspaceId,cycle.operationId)};
 }
}
module.exports={PhaseQueueBoundary};
