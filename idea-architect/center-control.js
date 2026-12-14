'use strict';
const {invariant}=require('../multi-project/errors'),{physicalPath}=require('../multi-project/model-source-permissions'),{hash}=require('./execution-control');
const actions={resume:'continue',pause:'pause-boundary',stop:'interrupt'},nativeActions={resume:'continue',pause:'pause',stop:'interrupt'},clone=value=>JSON.parse(JSON.stringify(value));
const durableKey=value=>JSON.stringify(['projectId','projectUuid','sourceRoot','workingRoot','canvasStoreRoot','canonicalStoreRoot','namespace'].map(key=>value[key]));
const capturedKey=value=>JSON.stringify([durableKey(value),...['contextEpoch','accessMode','accessRevision','policyRevision'].map(key=>value[key])]);
const phaseKinds=new Set(['TRANSITION_TECHNICAL','TECHNICAL_STARTUP','IDEA_READINESS','TECHNICAL_READINESS','IDEA_WORK','TECHNICAL_WORK','FOUNDATION_START']);
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const sameJson=(a,b)=>hash(canonical(a))===hash(canonical(b));
function bindingFor(request){
 const keys=['projectId','ownerType','ownerId','nativeKind','nativeProjectId','taskId','runId','jobId','attempt','attemptId','operationId','sessionId','threadId','turnId','handoffId','workItemId','workspaceId','planId','planWorkspaceId','nativeRef','queueTarget','action','expectedRevision','expectedNativeRevision'],binding=Object.fromEntries(keys.filter(key=>request[key]!==undefined).map(key=>[key,clone(request[key])])),q=binding.queueTarget,plan=binding.nativeKind==='plan-chain',ref=q?.nativeRef;
 invariant(binding.ownerType==='idea-architect'&&['plan-chain','idea-operation'].includes(binding.nativeKind)&&typeof binding.projectId==='string'&&typeof binding.workspaceId==='string'&&binding.operationId===binding.ownerId&&actions[binding.action]&&q&&q.projectId===binding.projectId&&q.ownerType===binding.ownerType&&ref?.operationId===binding.operationId&&ref.workspaceId===binding.workspaceId&&Object.keys(ref).length===(plan?3:2)&&q.ownerId===(plan?'plan:'+binding.planId:'phase:'+binding.workspaceId+':'+binding.operationId)&&(!plan||typeof binding.planId==='string'&&ref.planWorkspaceId===binding.planId&&(binding.planWorkspaceId===undefined||binding.planWorkspaceId===binding.planId))&&typeof q.jobId==='string'&&Number.isSafeInteger(q.attempt)&&q.attempt>0&&binding.expectedRevision===q.revision&&binding.expectedNativeRevision!==undefined,'TARGET_MISMATCH','Нужны точные native операция, workspace и цепочка Проработки идей.');
 invariant(Buffer.byteLength(JSON.stringify(binding))<=4096,'READ_LIMIT','Слишком большая native привязка управления.');return canonical(binding);
}
function sameTarget(view,q){const ref=view?.context?.reference?.queueRef;return view?.status==='available'&&!!ref&&['projectId','ownerType','ownerId','jobId','attempt'].every(key=>ref[key]===q[key])&&sameJson(ref.nativeRef,q.nativeRef);}
function createAdapter({base,catalog,storeForContext,planOwner,phaseOwner}){
 const read=async request=>{
  const binding=bindingFor(request),context=await catalog.resolveReadonly(request.projectId),store=storeForContext(context),operation=await store.readOperationReadonly(binding.workspaceId,binding.operationId),workspace=await store.readWorkspaceMetadataReadonly(binding.workspaceId),native=operation?.queue_invocation,plan=binding.nativeKind==='plan-chain';
  invariant(store.projectId===binding.projectId&&physicalPath(store.paths.projectStore)===physicalPath(context.canvasStoreRoot)&&workspace&&operation?.project_id===binding.projectId&&operation.idea_workspace_id===binding.workspaceId&&operation.operation_id===binding.operationId&&!operation.phase_parent&&(plan?operation.operation_kind==='PLAN_CHAIN'&&operation.plan_workspace_id===binding.planId:phaseKinds.has(operation.operation_kind)&&native?.nativeStartAcknowledged===true)&&native?.projectId===binding.projectId&&native.sourceRoot===physicalPath(context.sourceRoot)&&native.documentRoot===physicalPath(workspace.documentRoot),'TARGET_MISMATCH','Native операция, родитель или roots Проработки идей изменились.');
  return {binding,context,store,operation,owner:plan?planOwner:phaseOwner};
 };
 const known=(request,operation,context)=>{const receipt=(operation.general_execution_receipts||[]).find(row=>row.commandId===request.commandId);if(!receipt)return null;const binding=bindingFor(request),saved=receipt.centerBinding;invariant(saved?.schemaVersion===1&&saved.fingerprint===hash(binding)&&hash(saved.request)===saved.fingerprint&&saved.executionRequest?.commandId===request.commandId,'EXECUTION_CONTROL_CONFLICT','Команда Центра уже принята с другой native привязкой.');invariant(saved.contextIdentity===durableKey(context),'TARGET_MISMATCH','Сохранённая команда относится к другому проекту.');return {receipt,saved};};
 return {...base,
  detail:async request=>{const detail=await base.detail(request);if(!detail.queueTarget||!['plan-chain','idea-operation'].includes(detail.nativeKind))return detail;const {store,owner}=await read({...request,ownerId:detail.ownerId,nativeKind:detail.nativeKind,workspaceId:detail.workspaceId,operationId:detail.operationId,planId:detail.planId,queueTarget:detail.queueTarget,action:'stop',expectedRevision:detail.controlRevision,expectedNativeRevision:detail.revision}),view=await owner.executionContextReadonly(store),matches=sameTarget(view,detail.queueTarget),permitted=new Set(view.allowedActions||[]);return {...detail,allowedActions:(detail.allowedActions||[]).filter(action=>action==='reorder'||matches&&permitted.has(nativeActions[action])),...(!matches?{controlUnavailable:'NATIVE_EXECUTION_CONTEXT_CHANGED'}:{})};},
  findCommand:async request=>{if(!actions[request.action]||!['plan-chain','idea-operation'].includes(request.nativeKind))return base.findCommand?.(request)||null;const {operation,context}=await read(request),saved=known(request,operation,context);return saved?{commandId:request.commandId,receipt:saved.receipt}:await base.findCommand?.(request)||null;},
  command:async request=>{
   if(!actions[request.action]||!['plan-chain','idea-operation'].includes(request.nativeKind))return base.command(request);const {binding,context,store,operation,owner}=await read(request),saved=known(request,operation,context);await request.assertCurrent();if(saved)return owner.controlExecution(store,saved.saved.executionRequest,{centerBinding:saved.saved});
   if(await base.findCommand?.(request))return base.command({...request,replayOnly:true});invariant(request.replayOnly!==true,'EXECUTION_CONTROL_UNAVAILABLE','Исходная команда недоступна; повтор не создаёт новое намерение.');
   const view=await owner.executionContextReadonly(store);invariant(sameTarget(view,binding.queueTarget)&&view.operationId===binding.operationId&&view.workspaceId===binding.workspaceId&&view.allowedActions.includes(nativeActions[request.action]),'EXECUTION_CONTROL_UNAVAILABLE','Подтверждённое выполнение Проработки идей недоступно.');
   const executionRequest={workspaceId:binding.workspaceId,operationId:binding.operationId,commandId:request.commandId,contextRevision:view.context.revision,expectedRevision:view.revision,action:actions[request.action]},centerBinding={schemaVersion:1,contextIdentity:durableKey(context),request:binding,fingerprint:hash(binding),executionRequest};
   const beforeCommit=async()=>{await request.assertCurrent();invariant(capturedKey(await catalog.resolveReadonly(request.projectId))===capturedKey(context),'TARGET_MISMATCH','Native проект сменился до принятия управления.');const current=await base.detail(request);invariant(current.revision===request.expectedNativeRevision&&current.controlRevision===request.expectedRevision&&sameJson(current.queueTarget,binding.queueTarget),'STALE_REVISION','Native состояние или очередь изменились до принятия команды.');};
   try{return await owner.controlExecution(store,executionRequest,{centerBinding,beforeCommit});}
   catch(error){
    // An identical concurrent command may have committed while a passive
    // snapshot detected the first command's native stop effects. Only an
    // already persisted, exact receipt can acknowledge this race; no retry,
    // rewrite or second signal is permitted here.
    if(!['CENTER_READ_CHANGED','STALE_EXECUTION_REVISION'].includes(error.code))throw error;
    const latest=await read(request),accepted=known(request,latest.operation,latest.context);if(!accepted)throw error;
    return {accepted:true,receipt:accepted.receipt,replayed:true,nativeConfirmation:'pending',...(latest.operation.general_execution_control?.commandId!==accepted.receipt.commandId?{superseded:true}:{})};
   }
  }
 };
}
module.exports={createAdapter,bindingFor,sameTarget,phaseKinds};
