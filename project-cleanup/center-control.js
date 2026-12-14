'use strict';
// Exact native Cleanup session/operation control. No generic cancel or new queue.
const {invariant}=require('../multi-project/errors'),{savedRevision}=require('../multi-project/control-center-read-utils'),{physicalPath}=require('../multi-project/model-source-permissions');
const actions={resume:'CONTINUE',pause:'PAUSE_BOUNDARY',stop:'INTERRUPT_NOW'},nativeActions={resume:'continue',pause:'pause',stop:'interrupt'},clone=value=>JSON.parse(JSON.stringify(value));
const durableContextKey=value=>JSON.stringify(['projectId','projectUuid','sourceRoot','workingRoot','canvasStoreRoot','canonicalStoreRoot','namespace'].map(key=>value[key]));
const capturedContextKey=value=>JSON.stringify([durableContextKey(value),...['contextEpoch','accessMode','accessRevision','policyRevision'].map(key=>value[key])]);
function bindingFor(request){
 const keys=['projectId','ownerType','ownerId','nativeKind','nativeProjectId','taskId','runId','jobId','attempt','attemptId','operationId','sessionId','threadId','turnId','handoffId','workItemId','workspaceId','planId','planWorkspaceId','nativeRef','queueTarget','action','expectedRevision','expectedNativeRevision'],binding=Object.fromEntries(keys.filter(key=>request[key]!==undefined).map(key=>[key,clone(request[key])])),q=binding.queueTarget;
 invariant(binding.ownerType==='project-cleanup'&&binding.nativeKind==='cleanup-session'&&typeof binding.projectId==='string'&&typeof binding.ownerId==='string'&&(binding.sessionId===undefined||binding.sessionId===binding.ownerId)&&actions[binding.action]&&q&&q.projectId===binding.projectId&&q.ownerType===binding.ownerType&&q.ownerId===binding.ownerId&&q.nativeRef?.sessionId===binding.ownerId&&typeof q.nativeRef?.operationId==='string'&&(binding.operationId===undefined||binding.operationId===q.nativeRef.operationId)&&typeof q.jobId==='string'&&Number.isSafeInteger(q.attempt)&&q.attempt>0&&binding.expectedRevision===q.revision&&binding.expectedNativeRevision!==undefined,'TARGET_MISMATCH','Нужна точная native сессия и операция очистки.');
 invariant(Buffer.byteLength(JSON.stringify(binding))<=4096,'READ_LIMIT','Слишком большая native привязка управления.');return binding;
}
const sameTarget=(view,q)=>{const ref=view?.context?.reference;return view?.status==='available'&&!!ref&&['projectId','ownerType','ownerId','jobId','attempt'].every(key=>ref[key]===q[key])&&savedRevision(ref.nativeRef)===savedRevision(q.nativeRef);};
function executionStatusReadonly(view,{projectId,sessionId,operationId,revision}){
 const ref=view?.context?.reference;if(view?.status!=='available'||view.context.projectId!==projectId||ref?.projectId!==projectId||ref.ownerType!=='project-cleanup'||ref.ownerId!==sessionId||ref.nativeRef?.sessionId!==sessionId||typeof operationId!=='string'||ref.nativeRef.operationId!==operationId||view.stateRevision!==revision)return null;
 if(view.effectUnconfirmed!==false||typeof view.effectStopped!=='boolean')return 'unconfirmed';
 if(view.effectStopped===true&&view.receiptState==='cancelled')return 'stopped';
 if(view.effectStopped===true&&view.receiptState==='completed')return 'completed';
 if(view.effectStopped===true&&view.receiptState==='error')return 'error';
 if(view.stopProofRequired===true)return 'pausing';
 if(view.effectStopped===true&&view.receiptState==='checkpointed'&&view.manualPaused===true)return 'paused';
 if(view.busy===true)return view.executionControl&&view.executionControl.action!=='CONTINUE'?'pausing':'running';return null;
}
function executionHoldReadonly(view,target,sourceRevision){
 const status=executionStatusReadonly(view,target),ref=view?.context?.reference;
 if(!['paused','pausing'].includes(status)||view.effectStopped!==true||view.receiptState!=='checkpointed'||view.manualPaused!==true||!ref||!Number.isSafeInteger(ref.attempt)||ref.attempt<1||typeof ref.jobId!=='string'||!/^sha256:[a-f0-9]{64}$/u.test(sourceRevision||''))return null;
 return {schemaVersion:1,projectId:target.projectId,ownerType:'project-cleanup',ownerId:target.sessionId,sessionId:target.sessionId,operationId:target.operationId,jobId:ref.jobId,attempt:ref.attempt,nativeRef:clone(ref.nativeRef),sourceRevision,held:true,effectStopped:true,stopProofRequired:view.stopProofRequired===true};
}
function createAdapter({owner,base,catalog}){
 const read=async request=>{
  invariant(request.ownerType==='project-cleanup'&&request.nativeKind==='cleanup-session'&&typeof request.ownerId==='string'&&(request.sessionId===undefined||request.sessionId===request.ownerId),'TARGET_MISMATCH','Нужна точная native сессия очистки.');
  const context=await catalog.resolveReadonly(request.projectId),state=await owner.service.store.readStateReadonly(request.projectId,request.ownerId,{maxBytes:4*1024*1024});
  invariant(state&&state.projectId===request.projectId&&state.sessionId===request.ownerId&&physicalPath(state.projectRoot)===physicalPath(context.sourceRoot)&&physicalPath(state.targetRoot)===physicalPath(context.workingRoot||context.sourceRoot),'TARGET_MISMATCH','Сессия относится к другому native проекту или рабочей копии.');return {context,state};
 };
 const known=(request,state,context)=>{
  const accepted=(state.generalExecutionReceipts||[]).find(row=>row.commandId===request.commandId);if(!accepted)return null;const binding=bindingFor(request),saved=accepted.centerBinding;
  invariant(saved?.schemaVersion===1&&saved.fingerprint===savedRevision(binding)&&savedRevision(saved.request)===saved.fingerprint&&saved.executionRequest?.commandId===request.commandId,'EXECUTION_CONTROL_CONFLICT','Команда Центра уже принята с другой native привязкой.');
  invariant(saved.contextIdentity===durableContextKey(context),'TARGET_MISMATCH','Сохранённая команда относится к другому native проекту.');return {accepted,saved};
 };
 return {...base,
  detail:async request=>{const detail=await base.detail(request);if(!detail.queueTarget)return detail;const view=await owner.executionContextReadonly(request.projectId),matches=sameTarget(view,detail.queueTarget),permitted=new Set(view.allowedActions||[]);return {...detail,allowedActions:(detail.allowedActions||[]).filter(action=>action==='reorder'||matches&&permitted.has(nativeActions[action])),...(!matches?{controlUnavailable:'NATIVE_EXECUTION_CONTEXT_CHANGED'}:{})};},
  findCommand:async request=>{if(!actions[request.action])return base.findCommand?.(request)||null;const {context,state}=await read(request),saved=known(request,state,context);return saved?{commandId:request.commandId,receipt:saved.accepted}:await base.findCommand?.(request)||null;},
  command:async request=>{
   if(!actions[request.action])return base.command(request);const {context,state}=await read(request),binding=bindingFor(request),saved=known(request,state,context);await request.assertCurrent();if(saved)return owner.controlExecution(request.projectId,saved.saved.executionRequest,{centerBinding:saved.saved});
   if(await base.findCommand?.(request))return base.command({...request,replayOnly:true});invariant(request.replayOnly!==true,'EXECUTION_CONTROL_UNAVAILABLE','Исходная команда недоступна; повтор не создаёт новое намерение.');
   const view=await owner.executionContextReadonly(request.projectId);invariant(sameTarget(view,binding.queueTarget)&&view.allowedActions.includes(nativeActions[request.action]),'EXECUTION_CONTROL_UNAVAILABLE','Подтверждённое выполнение очистки недоступно.');
   const nativeReceipt=await owner.receipts.readReadonly(request.projectId,binding.queueTarget.nativeRef.operationId);invariant(nativeReceipt&&(nativeReceipt.kind||'cleanup')==='cleanup','EXECUTION_CONTROL_UNAVAILABLE','Эта native операция не является выполнением очистки.');
   const executionRequest={commandId:request.commandId,action:actions[request.action],sessionId:request.ownerId,operationId:binding.queueTarget.nativeRef.operationId,contextRevision:view.context.revision,expectedStateRevision:view.stateRevision,expectedControlRevision:view.controlRevision},centerBinding={schemaVersion:1,contextIdentity:durableContextKey(context),request:binding,fingerprint:savedRevision(binding),executionRequest};
   const beforeCommit=async()=>{await request.assertCurrent();invariant(capturedContextKey(await catalog.resolveReadonly(request.projectId))===capturedContextKey(context),'TARGET_MISMATCH','Native проект сменился до принятия управления.');const current=await base.detail(request);invariant(current.revision===request.expectedNativeRevision&&current.controlRevision===request.expectedRevision&&savedRevision(current.queueTarget)===savedRevision(binding.queueTarget),'STALE_REVISION','Native состояние или очередь изменились до принятия команды.');};
   return owner.controlExecution(request.projectId,executionRequest,{centerBinding,beforeCommit});
  }
 };
}
module.exports={createAdapter,bindingFor,sameTarget,executionStatusReadonly,executionHoldReadonly};
