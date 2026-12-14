'use strict';
// Addressed native Center bridge. The existing polygon owner retains intent,
// receipts, queue/leases and stop proof; Center must not terminal-cancel it.
const {invariant}=require('../multi-project/errors'),{savedRevision}=require('../multi-project/control-center-read-utils'),{physicalPath}=require('../multi-project/model-source-permissions');
const actions={resume:'continue',pause:'pause-boundary',stop:'interrupt'};
const copy=value=>JSON.parse(JSON.stringify(value));
const contextKey=value=>JSON.stringify(['projectId','projectUuid','sourceRoot','workingRoot','canvasStoreRoot','namespace','contextEpoch','accessMode','accessRevision','policyRevision'].map(key=>value[key]));
const durableContextKey=value=>JSON.stringify(['projectId','projectUuid','sourceRoot','workingRoot','canvasStoreRoot','canonicalStoreRoot','namespace'].map(key=>value[key]));
function bindingFor(request){
 const keys=['projectId','ownerType','ownerId','nativeKind','nativeProjectId','taskId','runId','jobId','attempt','attemptId','operationId','sessionId','threadId','turnId','handoffId','workItemId','workspaceId','planId','planWorkspaceId','nativeRef','queueTarget','action','expectedRevision','expectedNativeRevision'];
 const binding=Object.fromEntries(keys.filter(key=>request[key]!==undefined).map(key=>[key,copy(request[key])])),q=binding.queueTarget;
 const preparation=binding.nativeKind==='testing-preparation',target=preparation?binding.ownerId===binding.operationId&&binding.taskId===undefined&&q?.ownerId==='preparation:'+binding.projectId&&q?.nativeRef&&Object.keys(q.nativeRef).length===1:binding.nativeKind==='testing-task'&&binding.taskId===binding.ownerId&&q?.ownerId===binding.ownerId&&q?.nativeRef?.taskId===binding.taskId;
 invariant(binding.ownerType==='experimental-testing'&&target&&typeof binding.projectId==='string'&&typeof binding.operationId==='string'&&actions[binding.action]&&q&&q.projectId===binding.projectId&&q.ownerType===binding.ownerType&&q.nativeRef?.operationId===binding.operationId&&typeof q.jobId==='string'&&Number.isSafeInteger(q.attempt)&&q.attempt>0&&binding.expectedRevision===q.revision&&binding.expectedNativeRevision!==undefined,'TARGET_MISMATCH','Нужна точная native цель Центра для выполнения Полигона.');
 invariant(Buffer.byteLength(JSON.stringify(binding))<=4096,'READ_LIMIT','Слишком большая native привязка управления.');return binding;
}
const sameTarget=(view,q)=>{const ref=view?.context?.reference;return !!ref&&['projectId','ownerType','ownerId','jobId','attempt'].every(key=>ref[key]===q[key])&&savedRevision(ref.nativeRef)===savedRevision(q.nativeRef);};
function executionStatusReadonly(view,{projectId,taskId,operationId=null}){
 if(view?.status!=='available'||view.context?.projectId!==projectId||view.taskId!==taskId||operationId&&view.operationId!==operationId)return null;
 if(view.effectUnconfirmed!==false)return 'unconfirmed';
 if(view.effectStopped===true&&view.nativeState==='cancelled')return 'stopped';
 if(view.effectStopped===true&&view.nativeState==='error')return 'error';
 if(view.stopProofRequired===true||view.busy===true&&view.pauseRequested===true)return 'pausing';
 if(view.held===true)return 'paused';
 if(view.busy===true)return 'running';
 if(view.effectStopped===true&&view.nativeState==='completed')return 'completed';
 return null;
}
function executionHoldReadonly(view,target){
 const status=executionStatusReadonly(view,target),ref=view?.context?.reference;
 if(!['paused','pausing'].includes(status)||view.held!==true||view.effectStopped!==true||!ref||ref.projectId!==target.projectId||ref.ownerType!=='experimental-testing'||ref.ownerId!==target.taskId||typeof ref.jobId!=='string'||!Number.isSafeInteger(ref.attempt)||ref.attempt<=0||ref.nativeRef?.operationId!==view.operationId||ref.nativeRef?.taskId!==target.taskId||!/^sha256:[a-f0-9]{64}$/u.test(view.revision||''))return null;
 return {schemaVersion:1,projectId:ref.projectId,ownerType:ref.ownerType,ownerId:ref.ownerId,taskId:target.taskId,operationId:view.operationId,jobId:ref.jobId,attempt:ref.attempt,nativeRef:copy(ref.nativeRef),sourceRevision:view.revision,held:true,effectStopped:true,stopProofRequired:view.stopProofRequired===true};
}
function createAdapter({owner,base,catalog}){
 const read=async request=>{
  const preparation=request.nativeKind==='testing-preparation';
  invariant(request.ownerType==='experimental-testing'&&(preparation?request.ownerId===request.operationId&&request.taskId===undefined:request.nativeKind==='testing-task'&&request.ownerId===request.taskId)&&typeof request.operationId==='string','TARGET_MISMATCH','Нужна точная операция Полигона.');
  const context=await catalog.resolveReadonly(request.projectId),receipt=await owner.receipts.readReadonly(request.projectId,request.operationId);
  invariant(receipt&&receipt.projectId===request.projectId&&receipt.operationId===request.operationId&&(preparation?receipt.kind==='preparation'&&receipt.continuation?.kind==='preparation'&&receipt.continuation.taskId===null&&receipt.ownerId==='preparation:'+request.projectId:receipt.continuation?.taskId===request.taskId)&&physicalPath(receipt.sourceRoot)===physicalPath(context.sourceRoot),'TARGET_MISMATCH','Операция относится к другому проекту или задаче.');
  return {context,receipt};
 };
 const known=async(request,receipt,context)=>{
  const accepted=(receipt.generalExecutionReceipts||[]).find(row=>row.commandId===request.commandId);if(!accepted)return null;
  const binding=bindingFor(request),saved=accepted.centerBinding;
  invariant(saved?.schemaVersion===1&&saved.fingerprint===savedRevision(binding)&&savedRevision(saved.request)===saved.fingerprint&&saved.executionRequest?.commandId===request.commandId,'EXECUTION_CONTROL_CONFLICT','Команда Центра уже использована с другой native привязкой.');
invariant(saved?.contextIdentity===durableContextKey(context),'TARGET_MISMATCH','Сохранённая команда относится к другому native проекту.');
  return {accepted,saved};
 };
 return {...base,
  detail:async request=>{
   const detail=await base.detail(request);if(!request.operationId||!detail.queueTarget)return detail;
   const {receipt}=await read(request.nativeKind==='testing-preparation'?request:{...request,taskId:request.taskId||request.ownerId});if(receipt.kind==='advisor')return detail;
   const view=await owner.executionContextReadonly(request.projectId),matches=sameTarget(view,detail.queueTarget),permitted=new Set(view.allowedActions||[]);
   return {...detail,allowedActions:(detail.allowedActions||[]).filter(action=>action==='reorder'||matches&&permitted.has(actions[action]==='pause-boundary'?'pause':actions[action])),...(!matches?{controlUnavailable:'NATIVE_EXECUTION_CONTEXT_CHANGED'}:{})};
  },
  findCommand:async request=>{
   if(!request.operationId||!actions[request.action])return base.findCommand?.(request)||null;
   const {context,receipt}=await read(request);if(receipt.kind==='advisor')return base.findCommand?.(request)||null;
   const saved=await known(request,receipt,context);return saved?{commandId:request.commandId,receipt:saved.accepted}:await base.findCommand?.(request)||null;
  },
  command:async request=>{
   if(!actions[request.action])return base.command(request);
   if(!request.operationId){const legacy=await base.findCommand?.(request);await request.assertCurrent();invariant(legacy,'TARGET_MISMATCH','Нужна точная native операция; неполная цель не создаёт generic stop.');return base.command({...request,replayOnly:true});}
   const {context,receipt}=await read(request);if(receipt.kind==='advisor')return base.command(request);
   const binding=bindingFor(request),saved=await known(request,receipt,context);await request.assertCurrent();
   if(saved)return owner.controlExecution(request.projectId,saved.saved.executionRequest,{centerBinding:saved.saved});
   const legacy=await base.findCommand?.(request);if(legacy)return base.command({...request,replayOnly:true});
   invariant(request.replayOnly!==true,'EXECUTION_CONTROL_UNAVAILABLE','Сохранённая команда Центра недоступна; повтор не создаёт новое намерение.');
   const view=await owner.executionContextReadonly(request.projectId);invariant(sameTarget(view,binding.queueTarget),'TARGET_MISMATCH','Native выполнение сменилось; команда не перенаправлена на новую задачу.');
   const executionRequest={operationId:request.operationId,commandId:request.commandId,contextRevision:view.context.revision,expectedRevision:view.revision,action:actions[request.action]},centerBinding={schemaVersion:1,contextIdentity:durableContextKey(context),request:binding,fingerprint:savedRevision(binding),executionRequest};
   const beforeCommit=async()=>{
    await request.assertCurrent();invariant(contextKey(await catalog.resolveReadonly(request.projectId))===contextKey(context),'TARGET_MISMATCH','Native проект сменился до принятия управления.');
    const current=await base.detail(request);invariant(current.revision===request.expectedNativeRevision&&current.controlRevision===request.expectedRevision&&savedRevision(current.queueTarget)===savedRevision(binding.queueTarget),'STALE_REVISION','Native состояние или очередь изменились до принятия команды.');
   };
   return owner.controlExecution(request.projectId,executionRequest,{centerBinding,beforeCommit});
  }
 };
}
module.exports={createAdapter,bindingFor,sameTarget,executionStatusReadonly,executionHoldReadonly};
