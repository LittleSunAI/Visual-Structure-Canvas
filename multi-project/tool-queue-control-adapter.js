"use strict";
const {TERMINAL,queueControlRevision}=require("./tool-queue-store");
const {invariant}=require("./errors");

function pauseReason(snapshot,job,queue){return snapshot.globalPaused?"GLOBAL_PAUSE":snapshot.pausedProjects.includes(job.projectId)||snapshot.pausedProjects.length>0&&snapshot.pausedProjects.includes(queue?.projectScopeIdReadonly?.(job.projectId))?"PROJECT_PAUSE":job.manualPaused?"TASK_PAUSE":null;}
function queueStatus(queue,job,snapshot=null){
 if(TERMINAL.has(job.state)&&job.resourceLease)return "unconfirmed";
 if(job.state==="completed")return "completed";
 if(job.state==="cancelled")return "stopped";
 if(job.state==="error")return "error";
 if(job.state==="waiting"&&(job.reason==="APPLICATION_SHUTDOWN_HOLD"||job.technicalCheckpoint?.reason==="TECHNICAL_APPLICATION_SHUTDOWN"))return "waiting-user";
 const blocked=snapshot?pauseReason(snapshot,job,queue):queue.blocked(job.jobId);
 if(job.state==="unconfirmed")return "unconfirmed";
 if(job.stopRequested)return "pausing";
 if(job.state==="stopping"||job.state==="active"&&blocked)return "pausing";
 if(blocked)return "waiting-user";
 if(job.state==="waiting")return job.reason==="PROVIDER_ACCESS_BLOCKED"?"queued-capacity":"queued-resource";
 if(job.state==="active")return "running";
 if(job.state==="stopping")return "pausing";
 if(job.state==="unconfirmed")return "unconfirmed";
 if(job.state==="completed")return "completed";
 if(job.state==="cancelled")return "stopped";
 return "error";
}
function latestJobs(queue,ownerType,snapshot=queue.snapshot({includeControlReceipts:false})){
 const selected=new Map();
 for(const job of snapshot.jobs){
  if(job.ownerType!==ownerType)continue;
  const key=`${job.projectId}\u0000${job.ownerId}`,previous=selected.get(key);
  if(!previous||job.attempt>previous.attempt||job.attempt===previous.attempt&&job.createdAt>previous.createdAt)selected.set(key,job);
 }
 return [...selected.values()];
}
function queueRecord(queue,job,snapshot=queue.snapshot({includeControlReceipts:false})){
 const status=queueStatus(queue,job,snapshot),terminal=TERMINAL.has(job.state),reason=pauseReason(snapshot,job,queue)||(status==="waiting-user"&&(job.reason==="APPLICATION_SHUTDOWN_HOLD"||job.technicalCheckpoint?.reason==="TECHNICAL_APPLICATION_SHUTDOWN")?"APPLICATION_SHUTDOWN_HOLD":null),paused=Boolean(reason);
 return {...job,status,rawStatus:job.state,reasonCode:terminal?job.reason||"":reason||job.reason||"",revision:snapshot.revision,
  allowedActions:terminal?[]:job.stopRequested?["stop"]:paused?["stop"]:["pause","stop"]};
}
function createToolQueueControlAdapter({queue,coordinator,ownerType}){
 invariant(queue&&coordinator&&ownerType,"INVALID_TOOL_QUEUE_CONTROL","Queue control requires store, coordinator and owner type.");
 const find=(target,snapshot)=>{
  const exact=target.jobId!==undefined||target.attempt!==undefined||target.nativeRef!==undefined||target.runId!==undefined;
  const candidates=exact?snapshot.jobs:latestJobs(queue,ownerType,snapshot);
  return candidates.filter(job=>job.ownerType===ownerType&&job.projectId===String(target.projectId)&&job.ownerId===String(target.ownerId)&&(target.jobId===undefined||job.jobId===target.jobId)&&(target.attempt===undefined||job.attempt===target.attempt)&&(target.runId===undefined||job.nativeRef.runId===target.runId)&&(!target.nativeRef||Object.entries(target.nativeRef).every(([key,value])=>job.nativeRef[key]===value))).sort((a,b)=>b.attempt-a.attempt||b.createdAt-a.createdAt)[0];
 };
 const exactTarget=request=>{
  invariant(request.ownerType===ownerType&&typeof request.jobId==="string"&&Number.isSafeInteger(request.attempt)&&request.attempt>0&&request.nativeRef&&typeof request.nativeRef==="object"&&!Array.isArray(request.nativeRef)&&Object.keys(request.nativeRef).length<=16&&Object.values(request.nativeRef).every(value=>typeof value==="string"&&value.length>0&&value.length<=1024),"TARGET_MISMATCH","An exact queue attempt is required.");
  return {jobId:request.jobId,projectId:request.projectId,ownerType,ownerId:request.ownerId,attempt:request.attempt,nativeRef:request.nativeRef};
 };
 const pauseRequest=async request=>{
  invariant(["pause","resume","stop","reorder"].includes(request.action),"ACTION_NOT_ALLOWED","Exact native queue control is unavailable.");
  invariant(typeof request.assertCurrent==="function","TARGET_MISMATCH","Captured host authorization is required.");
  const binding=await request.assertCurrent();
  invariant(typeof binding==="string"&&/^[a-f0-9]{64}$/u.test(binding),"TARGET_MISMATCH","Captured native project binding is required.");
  if(request.action==='reorder'){
   invariant((request.beforeJobId===null||typeof request.beforeJobId==='string'&&request.beforeJobId.length>0&&request.beforeJobId.length<=200)&&Number.isSafeInteger(request.expectedQueueRevision)&&request.expectedQueueRevision>=0,'INVALID_QUEUE_ORDER','Exact queue order revision and destination are required.');
   return {jobId:request.jobId,beforeJobId:request.beforeJobId,expectedRevision:request.expectedQueueRevision,expectedJobRevision:request.expectedRevision,target:exactTarget(request),commandId:request.commandId,binding,replayOnly:request.replayOnly===true,beforeCommit:async()=>{invariant(await request.assertCurrent()===binding,'TARGET_MISMATCH','Native project binding changed before reorder.');}};
  }
  return {...(request.action==='stop'?{}:{scope:"task",paused:request.action==="pause"}),jobId:request.jobId,expectedJobRevision:request.expectedRevision,target:exactTarget(request),commandId:request.commandId,binding,replayOnly:request.replayOnly===true,
   beforeCommit:async()=>{invariant(await request.assertCurrent()===binding,"TARGET_MISMATCH","Native project binding changed before queue control.");}};
 };
 return {
  // Used only by the addressed Center gateway. Legacy shutdown controls below
  // retain their own route; no renderer flag can choose the host callback.
  findCommand:async request=>request.action==='reorder'?queue.reorderReceiptReadonly(await pauseRequest(request)):request.action==='stop'?queue.cancelReceiptReadonly(await pauseRequest(request)):queue.pauseReceiptReadonly(await pauseRequest(request)),
  detailExact:async target=>{
   exactTarget(target);const snapshot=queue.snapshot({includeControlReceipts:false}),job=find(target,snapshot);invariant(job,"TARGET_MISMATCH","Exact queue owner is unavailable.");
   const terminal=TERMINAL.has(job.state),latest=latestJobs(queue,ownerType,snapshot).some(current=>current.jobId===job.jobId);
   const actions=terminal||!latest||job.stopRequested||job.state==="stopping"?[]:job.manualPaused?["resume","stop"]:["pause","stop"];
   if(actions.length&&job.state==='waiting'&&!job.resourceLease)actions.push('reorder');
   const waiting=actions.includes('reorder')?snapshot.jobs.filter(row=>row.projectId===job.projectId&&row.state==='waiting'&&!row.resourceLease&&!row.stopRequested):[],position=waiting.findIndex(row=>row.jobId===job.jobId);
   const queueOrder=position<0?null:{position:position+1,total:waiting.length,upBeforeJobId:waiting[position-1]?.jobId??null,downBeforeJobId:waiting[position+2]?.jobId??null,canMoveUp:position>0,canMoveDown:position<waiting.length-1};
   return {...queueRecord(queue,job,snapshot),revision:queueControlRevision(job),queueRevision:snapshot.revision,queueOrder,nativeKind:"queue-attempt",allowedActions:actions};
  },
  commandExact:async request=>{
   const params=await pauseRequest(request),receipt=request.action==='reorder'?queue.reorderReceiptReadonly(params):request.action==='stop'?queue.cancelReceiptReadonly(params):queue.pauseReceiptReadonly(params);
   if(!receipt){
    invariant(!params.replayOnly,"QUEUE_CONTROL_RECEIPT_UNAVAILABLE","Original queue control receipt is no longer retained.");
    const snapshot=queue.snapshot({includeControlReceipts:false}),job=find(request,snapshot);invariant(job,"TARGET_MISMATCH","Exact queue owner is unavailable.");
    invariant(!TERMINAL.has(job.state)&&!job.stopRequested&&job.state!=="stopping"&&latestJobs(queue,ownerType,snapshot).some(current=>current.jobId===job.jobId),"ACTION_NOT_ALLOWED","Historical or stopping queue attempts are read-only.");
    if(['pause','resume'].includes(request.action))invariant(request.action==="resume"?job.manualPaused:!job.manualPaused,"ACTION_NOT_ALLOWED","Local manual pause state changed.");
   }
   if(request.action==='reorder'){
    const controlReceipt=await queue.reorder(request.jobId,params),snapshot=queue.snapshot({includeControlReceipts:false});
    return {commandId:request.commandId,controlReceipt,queueRevision:snapshot.revision,job:snapshot.jobs.find(job=>job.jobId===request.jobId)??null};
   }
   if(request.action==='stop')return coordinator.cancelExact(params);
   let result;
   try{result=await coordinator.pause(params);}catch(error){
    const accepted=queue.pauseReceiptReadonly(params);if(!accepted)throw error;
    const snapshot=queue.snapshot({includeControlReceipts:false});return {commandId:request.commandId,controlReceipt:{...accepted,replayed:Boolean(receipt)},queueRevision:snapshot.revision,job:snapshot.jobs.find(job=>job.jobId===request.jobId)??null,nativeConfirmation:'pending',error:{code:error.code||'NATIVE_CONTROL_UNCONFIRMED'}};
   }
   // The saved receipt acknowledges an intent. Current job state and retained
   // lease remain the native evidence for pending/unknown, never a fake stop.
   return {commandId:request.commandId,controlReceipt:result.controlReceipt,queueRevision:result.revision,job:result.jobs.find(job=>job.jobId===request.jobId)??null};
  },
  list:async({projectIds})=>{const snapshot=queue.snapshot({includeControlReceipts:false});return latestJobs(queue,ownerType,snapshot).filter(job=>projectIds.includes(job.projectId)).map(job=>queueRecord(queue,job,snapshot));},
  detail:async target=>{const snapshot=queue.snapshot({includeControlReceipts:false}),job=find(target,snapshot);invariant(job,"TARGET_MISMATCH","Queue owner is unavailable.");return queueRecord(queue,job,snapshot);},
  command:async request=>{const snapshot=queue.snapshot({includeControlReceipts:false}),job=find(request,snapshot);invariant(job,"TARGET_MISMATCH","Queue owner is unavailable.");
   invariant(!TERMINAL.has(job.state)&&latestJobs(queue,ownerType,snapshot).some(current=>current.jobId===job.jobId),"ACTION_NOT_ALLOWED","Historical queue attempts are read-only.");
   if(request.action==="pause")return coordinator.pause({scope:"task",jobId:job.jobId,paused:true});
   if(request.action==="stop")return coordinator.cancel(job.jobId);
   invariant(false,"ACTION_NOT_ALLOWED","Queue action is unavailable.");
  }
 };
}
// A scope gateway over the existing queue/coordinator and exact native owner
// callbacks. It owns neither execution, scheduling nor another receipt journal.
function createNativeScopeControlAdapter({queue,coordinator,inventoryReadonly,controlBindingsReadonly=null,assertBindingsReadonly,cancelNativeTarget,confirmNativeTarget,accountGeneration=()=>coordinator.accountGeneration()}={}){
 invariant(queue?.nativeScopeIntentReadonly&&queue?.scopeControlReadonly&&coordinator?.cancelNativeScopeExact&&[inventoryReadonly,assertBindingsReadonly,cancelNativeTarget,confirmNativeTarget].every(fn=>typeof fn==='function'),'INVALID_TOOL_QUEUE_CONTROL','Native scope control needs its existing owners and readonly bindings.');
 const hash=value=>require('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
 const upperPrepare=request=>{
  invariant(['global','project'].includes(request?.scope)&&(request.scope==='global'?request.projectId===null:typeof request.projectId==='string'&&request.projectId.trim()===request.projectId&&request.projectId.length>0)&&['pause','resume'].includes(request.action)&&typeof request.commandId==='string'&&request.commandId.trim()&&request.commandId.length<=200&&typeof request.expectedRevision==='string'&&/^[a-f0-9]{64}$/u.test(request.expectedRevision),'INVALID_QUEUE_CONTROL','Exact upper pause scope and confirmed revision are required.');
  return {scope:request.scope,projectId:request.projectId,paused:request.action==='pause',commandId:request.commandId,binding:hash(['center-upper-pause',request.scope,request.projectId,request.action,request.expectedRevision])};
 };
 const upperControlReadonly=async({scope,projectId,signal})=>{
  invariant(typeof controlBindingsReadonly==='function'&&typeof coordinator.pause==='function','CENTER_SCOPE_UNAVAILABLE','Trusted upper admission controls are not connected.');
  const generation=accountGeneration(),controls=queue.scopeControlReadonly({scope,projectId}),frame=structuredClone(await controlBindingsReadonly({scope,projectId,signal}));
  invariant(Number.isSafeInteger(generation)&&generation>=0&&accountGeneration()===generation,'ACCOUNT_GENERATION_CHANGED','Upper account generation changed during read.');
  invariant(frame&&typeof frame.coverage?.complete==='boolean'&&/^[a-f0-9]{64}$/u.test(frame.revision)&&Array.isArray(frame.projectBindings),'CENTER_PROVIDER_INVALID','Upper native root binding frame is invalid.');
  invariant(queue.scopeControlReadonly({scope,projectId}).revision===controls.revision,'CENTER_READ_CHANGED','Upper controls changed during read.');
  const complete=frame.coverage.complete,allowedActions=complete&&!controls.pendingStops.length?[controls.paused?'resume':'pause']:[];
  return {schemaVersion:1,scope,projectId,revision:hash(['upper-pause-v2',scope,projectId,generation,controls,frame.revision]),accountGeneration:generation,queueRevision:controls.revision,paused:controls.paused,globalPaused:controls.globalPaused,projectPaused:controls.projectPaused,effectivePaused:controls.globalPaused||controls.projectPaused===true,pendingStops:controls.pendingStops,projectBindings:frame.projectBindings,
   allowedActions,actionAuthority:{kind:'upper-pause',complete,source:'native-queue-upper-controls'},coverage:{complete:false,source:'stop-inventory-not-requested',code:'STOP_COVERAGE_NOT_READ'},bindingCoverage:frame.coverage,
   effectPolicy:'native-queue-and-admission-boundary',nativeConfirmation:'pending',limitations:['NONQUEUE_NATIVE_PAUSE_BRIDGE_UNPROVEN']};
 };
 const upperCommand=async supplied=>{
  const request=upperPrepare(supplied),authorize=supplied.assertCurrent,expectedPreviewRevision=supplied.expectedRevision,action=supplied.action,replayOnly=supplied.replayOnly===true;
  invariant(typeof authorize==='function','TARGET_MISMATCH','Captured upper authorization is required.');
  const host=await authorize();invariant(typeof host==='string'&&/^[a-f0-9]{64}$/u.test(host),'TARGET_MISMATCH','Upper native authority is invalid.');
  request.binding=hash([request.binding,host]);
  const accepted=queue.upperPauseReceiptReadonly(request);
  invariant(accepted||!replayOnly,'QUEUE_CONTROL_RECEIPT_UNAVAILABLE','Original upper receipt is no longer retained.');
  let captured;
  if(!accepted){
   captured=await upperControlReadonly(request);
   invariant(!captured.pendingStops.length,'STOP_IN_PROGRESS','An accepted native stop still holds this scope.');
   invariant(captured.actionAuthority.complete,'CENTER_SCOPE_PARTIAL','Upper root bindings are incomplete.');
   invariant(captured.revision===expectedPreviewRevision,'STALE_REVISION','Confirmed upper control changed.');
   invariant(captured.allowedActions.includes(action),'ACTION_NOT_ALLOWED','Upper manual pause state changed.');
  }
  const originalResume=accepted&&action==='resume'?queue.resumeScopeReadonly({...request,expectedRevision:accepted.basisRevision}):null;
  const originalBindings=structuredClone(accepted?originalResume?.projectBindings:captured.projectBindings);
  const generation=accepted?originalResume?.accountGeneration:captured.accountGeneration;
  // A legacy receipt remains readable, but current credentials cannot supply
  // its missing historical account identity. STOP receipts are unchanged.
  const assertEffectCurrent=()=>{
   invariant(Number.isSafeInteger(generation)&&generation>=0,'NATIVE_CONTROL_RECONCILIATION_REQUIRED','Original upper Resume account generation is unavailable.');
   invariant(accountGeneration()===generation,'ACCOUNT_GENERATION_CHANGED','Original upper account generation changed.');
  };
  const assertOriginalBindings=async(target=null)=>{
   assertEffectCurrent();
   invariant(Array.isArray(originalBindings),'NATIVE_CONTROL_RECONCILIATION_REQUIRED','Original upper Resume root bindings are unavailable.');
   await assertBindingsReadonly(structuredClone(originalBindings),{target:target?structuredClone(target):null,scope:request.scope,projectId:request.projectId});
   assertEffectCurrent();
  };
  if(accepted&&action==='resume')assertEffectCurrent();
  let authorizedAtCommit=false;
  const params={...request,controlOnly:true,expectedRevision:accepted?.basisRevision??captured.queueRevision,replayOnly:Boolean(accepted)||replayOnly,
   ...(!accepted&&action==='resume'?{projectBindings:originalBindings,accountGeneration:generation}:{}),...(action==='resume'?{beforeEffect:assertOriginalBindings,assertEffectCurrent}:{}),beforeCommit:async()=>{
   if(accepted){if(originalResume?.targets.some(target=>!originalResume.settled.includes(target.jobId)))await assertOriginalBindings();invariant(await authorize()===host,'TARGET_MISMATCH','Original upper binding changed before replay.');authorizedAtCommit=true;return;}
   await assertBindingsReadonly(structuredClone(captured.projectBindings),{scope:request.scope,projectId:request.projectId,newIntent:true});
   invariant(await authorize()===host,'TARGET_MISMATCH','Upper scope authority changed before publication.');
   assertEffectCurrent();
   authorizedAtCommit=true;
  }};
  try{
   // Call the existing upper-aware native coordinator directly, outside every
   // per-job withNativeControl tail. It retains original queue reconciliation,
   // genuine pause/resume hooks and lower/manual/technical gates.
   const result=await coordinator.pause(params);
   return {commandId:request.commandId,controlReceipt:result.controlReceipt,queueRevision:result.revision,effectPolicy:'native-queue-and-admission-boundary',nativeConfirmation:'pending',limitations:['NONQUEUE_NATIVE_PAUSE_BRIDGE_UNPROVEN']};
  }catch(error){
   if(!authorizedAtCommit)throw error;
   const saved=queue.upperPauseReceiptReadonly(request);if(!saved)throw error;
   return {commandId:request.commandId,controlReceipt:{...saved,replayed:Boolean(accepted)},effectPolicy:'native-queue-and-admission-boundary',nativeConfirmation:'pending',limitations:['NONQUEUE_NATIVE_PAUSE_BRIDGE_UNPROVEN'],error:{code:error.code||'NATIVE_CONTROL_UNCONFIRMED'}};
  }
 };
 const prepare=request=>{
  invariant(['global','project'].includes(request?.scope)&&(request.scope==='global'?request.projectId===null:typeof request.projectId==='string'&&request.projectId.trim()===request.projectId&&request.projectId.length>0)&&request.action==='stop'&&typeof request.commandId==='string'&&request.commandId.trim()&&request.commandId.length<=200&&typeof request.expectedRevision==='string'&&/^[a-f0-9]{64}$/u.test(request.expectedRevision),'INVALID_QUEUE_CONTROL','Exact native scope stop and confirmed composition are required.');
  return {scope:request.scope,projectId:request.projectId,commandId:request.commandId,binding:hash(['center-native-scope',request.scope,request.projectId,request.expectedRevision])};
 };
 const preview=async({scope,projectId,signal})=>{
  const controls=queue.scopeControlReadonly({scope,projectId});
  if(controls.pendingStops.length)return {schemaVersion:1,scope,projectId,revision:hash(['native-pending-scope',scope,projectId,controls]),queueRevision:controls.revision,paused:controls.paused,pendingStops:controls.pendingStops,allowedActions:[],actionAuthority:{kind:'native-stop',complete:false},coverage:{complete:false,source:'retained-native-scope-controls',code:'SCOPE_STOP_IN_PROGRESS'}};
  const view=structuredClone(await inventoryReadonly({scope,projectId,signal}));
  invariant(view&&view.scope===scope&&view.projectId===projectId&&/^[a-f0-9]{64}$/u.test(view.revision)&&Number.isSafeInteger(view.queueRevision)&&typeof view.coverage?.complete==='boolean'&&Array.isArray(view.targets)&&Array.isArray(view.queueTargets)&&Array.isArray(view.projectBindings),'CENTER_PROVIDER_INVALID','Native scope composition is invalid.');
  invariant(controls.revision===view.queueRevision&&queue.scopeControlReadonly({scope,projectId}).revision===view.queueRevision,'CENTER_READ_CHANGED','Native scope controls changed during preview.');
  return {...view,paused:controls.paused,pendingStops:controls.pendingStops,actionAuthority:{kind:'native-stop',complete:view.coverage.complete},allowedActions:view.coverage.complete&&!controls.pendingStops.length?['stop']:[]};
 };
 return {
  preview,
  ...(controlBindingsReadonly?{upperControlReadonly}:{}),
  findCommand:async request=>{
   let receipt;
   if(['pause','resume'].includes(request.action)){
    const params=upperPrepare(request);invariant(typeof request.assertCurrent==='function','TARGET_MISMATCH','Captured upper authorization is required.');
    const host=await request.assertCurrent();invariant(typeof host==='string'&&/^[a-f0-9]{64}$/u.test(host),'TARGET_MISMATCH','Upper native authority is invalid.');
    params.binding=hash([params.binding,host]);receipt=queue.upperPauseReceiptReadonly(params);
   }else receipt=queue.nativeScopeIntentReadonly(prepare(request));
   return receipt?{commandId:receipt.commandId}:null;
  },
  command:async supplied=>{
   if(['pause','resume'].includes(supplied.action))return upperCommand(supplied);
   // Freeze public identity before any await. Session authorization is used only
   // before a NEW durable intent. Accepted effects use their original roots and
   // native owner proof, so inspector navigation cannot abandon the stop.
   const request={...prepare(supplied),expectedPreviewRevision:supplied.expectedRevision,replayOnly:supplied.replayOnly===true},authorize=supplied.assertCurrent;
   invariant(typeof authorize==='function','TARGET_MISMATCH','Captured scope authorization is required.');
   let accepted=queue.nativeScopeIntentReadonly(request),captured=null,host=null;
   if(!accepted){
    invariant(!request.replayOnly,'QUEUE_CONTROL_RECEIPT_UNAVAILABLE','Original native scope receipt is no longer retained.');
    host=await authorize();invariant(typeof host==='string'&&/^[a-f0-9]{64}$/u.test(host),'TARGET_MISMATCH','Native scope authority is invalid.');
    captured=await preview(request);
    invariant(!captured.pendingStops.length,'STOP_IN_PROGRESS','Resume the original pending native scope stop instead of creating another intent.');
    invariant(captured.coverage.complete,'CENTER_SCOPE_PARTIAL','Cannot stop an incomplete native scope.');
    invariant(captured.revision===request.expectedPreviewRevision,'STALE_REVISION','Confirmed native scope composition changed.');
   }
   const expectedRevision=accepted?.basisRevision??captured.queueRevision;
   const originalGuard=async(target,scope)=>{
    invariant(Array.isArray(scope.projectBindings),'TARGET_MISMATCH','Original native scope roots are unavailable.');
    const row=scope.projectBindings.find(value=>value.projectId===target.projectId);invariant(row,'TARGET_MISMATCH','Native target is outside its original scope roots.');
    await assertBindingsReadonly(structuredClone(scope.projectBindings),{target:structuredClone(target),scope:scope.scope,projectId:scope.projectId});
    return hash([scope.binding,row.binding,target.id??target.jobId]);
   };
   const nativeRequest={scope:request.scope,projectId:request.projectId,commandId:request.commandId,binding:request.binding,confirmationRevision:request.expectedPreviewRevision,expectedRevision,replayOnly:Boolean(accepted)||request.replayOnly,
    beforeCommit:async()=>{await assertBindingsReadonly(structuredClone(captured.projectBindings),{target:null,scope:request.scope,projectId:request.projectId,newIntent:true});invariant(await authorize()===host,'TARGET_MISMATCH','Native scope authority changed before publication.');},beforeEffect:originalGuard};
   try{return await coordinator.cancelNativeScopeExact(nativeRequest,{
    captureNativeTargets:async()=>{
     const current=await preview(request);
     invariant(current.coverage.complete&&current.revision===request.expectedPreviewRevision&&current.queueRevision===expectedRevision,'STALE_REVISION','Confirmed scope changed inside the native stop fence.');
     return {targets:current.targets,projectBindings:current.projectBindings};
    },
    cancelNativeTarget:(target,scope)=>cancelNativeTarget(target,scope,{assertCurrent:()=>originalGuard(target,scope)}),
    confirmNativeTarget:(target,scope)=>confirmNativeTarget(target,scope,{assertCurrent:()=>originalGuard(target,scope)})
   });}catch(error){
    accepted=queue.nativeScopeIntentReadonly(request);if(!accepted)throw error;
    return {commandId:request.commandId,controlScope:'native-scope',controlReceipt:accepted,nativeConfirmation:'pending',error:{code:error.code||'NATIVE_STOP_UNCONFIRMED'}};
   }
  }
 };
}
module.exports={createNativeScopeControlAdapter,createToolQueueControlAdapter,queueStatus,queueRecord,latestJobs};
