'use strict';

const {randomUUID}=require('node:crypto');
const {invariant}=require('./errors'),{physicalPath}=require('./model-source-permissions'),{withModelTurnAdmission}=require('./model-turn-admission');
const {readPhaseCycleReadonly}=require('../idea-architect/phase-cycle-proof'),{phaseTurnBinding}=require('../idea-architect/phase-turn-proof');

// The native cycle supplies its existing queue permit. This borrows only that
// resource parent and takes one existing broker slot per actual model turn.
function createPhaseTurnAdmission({admission,runtimes,context,executionContext,accountGeneration=()=>0,observeWait=operation=>operation()}={}){
 const save=async(cycle,patch)=>cycle.store.recordOperation(cycle.workspaceId,{operation_id:cycle.operationId},current=>{
  invariant(current.queue_invocation?.commandId===cycle.ref.commandId&&current.queue_invocation.projectId===cycle.ref.projectId,'TARGET_MISMATCH','Native phase queue binding changed.');
  return{queue_invocation:{...current.queue_invocation,...patch}};
 });
 const claims=cycle=>[{resourceRoot:physicalPath(cycle.projectPath),namespace:'project-baseline',domain:'source',mode:'read',confidence:'exact'},{resourceRoot:physicalPath(cycle.store.paths.workspace(cycle.workspaceId).root),namespace:'idea-architect-documents',domain:cycle.workspaceId,mode:'write',confidence:'exact'}];
 const readTarget=async(cycle,operationId)=>{
  const view=await readPhaseCycleReadonly({store:cycle.store,workspaceId:cycle.workspaceId,operationId:cycle.operationId});
  const operation=[view.root,view.child].find(node=>node?.operation_id===operationId);
  invariant(operation&&operation.status!=='COMMITTED'&&(!operation.queue_invocation||operation.queue_invocation.commandId===cycle.ref.commandId),'TARGET_MISMATCH','Native model target is not an unfinished member of this phase cycle.');
  invariant(view.root.queue_invocation?.projectId===cycle.ref.projectId&&view.root.queue_invocation.commandId===cycle.ref.commandId&&view.root.queue_invocation.sourceRoot===physicalPath(cycle.projectPath)&&view.root.queue_invocation.documentRoot===physicalPath(view.documentRoot),'TARGET_MISMATCH','Native phase model dispatch requires its original queue/source binding.');
  return operation;
 };
 const adapter=async({cycle,operationId,conversation},operation)=>{
  const runtime=runtimes.get(cycle.ref.projectId),epoch=runtime.contextEpoch,resources=claims(cycle),parent=cycle.permit.validate(resources,{requiresModel:true}),target=await readTarget(cycle,operationId),commandId=randomUUID();
  invariant(physicalPath(runtime.sourceRoot)===physicalPath(cycle.projectPath),'TARGET_MISMATCH','Phase turn belongs to another project root.');
  await save(cycle,{modelAdmission:{operationId,transactionId:target.transaction_id,commandId,leaseId:null}});let ownLease=null;
  return observeWait(()=>withModelTurnAdmission({admission,executionContext,projectId:runtime.projectId,ownerType:'idea-architect',ownerId:cycle.ref.ownerId,idempotencyKey:commandId,parentLease:{resourceLease:parent},claims:resources,accountGeneration:Number(accountGeneration()),signal:cycle.signal||null,
   confirmNativeEffect:async({lease,invoked,error})=>{
    ownLease=lease;const request=admission.snapshot().requests.find(row=>row.lease?.leaseId===lease.leaseId);
    invariant(request&&request.projectId===runtime.projectId&&request.ownerType==='idea-architect'&&request.ownerId===cycle.ref.ownerId&&request.idempotencyKey===commandId,'TARGET_MISMATCH','Native phase model lease changed.');
    const native=request.nativeDispatch||request.nativeEffect;if(!native)return;
    const current=await cycle.store.readOperationReadonly(cycle.workspaceId,operationId),checkpoint=current?.native_execution_checkpoint?.reference;
    invariant(checkpoint&&native.turnId&&checkpoint.threadId===native.threadId&&checkpoint.turnId===native.turnId&&current.transaction_id===target.transaction_id,'NATIVE_STOP_UNCONFIRMED','Phase model lease has no exact native ACK.');
    const binding=phaseTurnBinding({store:cycle.store,workspaceId:cycle.workspaceId,operation:current,projectPath:cycle.projectPath,conversation});
    const proof=await cycle.chatService.confirmIdeaArchitectPhaseStopped({projectRoot:cycle.projectPath,nativePhaseOwner:binding.nativePhaseOwner,checkpoint:{threadId:checkpoint.threadId,turnId:checkpoint.turnId},validateReceipt:binding.validateNativePhaseBinding,stop:Boolean(error)});
    invariant(proof.effectStopped===true&&proof.effectActive===false&&proof.unknown===false&&['completed','interrupted','failed'].includes(proof.nativeStatus),'NATIVE_STOP_UNCONFIRMED','Phase model lease still owns unconfirmed processes.');
    return{nativeTerminalConfirmed:true,threadId:checkpoint.threadId,turnId:checkpoint.turnId,nativeStatus:proof.nativeStatus};
   }
  },async()=>{
   const latest=await readTarget(cycle,operationId);invariant(latest.transaction_id===target.transaction_id&&runtimes.get(runtime.projectId,{epoch})===runtime&&physicalPath(runtime.sourceRoot)===physicalPath(cycle.projectPath),'TARGET_MISMATCH','Captured phase changed while waiting for model capacity.');cycle.permit.validate(resources,{requiresModel:true});
   const admitted=executionContext.getStore();ownLease=admitted?.lease;invariant(ownLease,'MODEL_ADMISSION_REQUIRED','Phase model dispatch lacks its admitted context.');await save(cycle,{modelAdmission:{operationId,transactionId:target.transaction_id,commandId,leaseId:ownLease.leaseId}});
   cycle.permit.validate(resources,{requiresModel:true});return context.run(runtime,operation);
  })).then(result=>{if(result?.executionConfirmation?.state==='unconfirmed')throw Object.assign(Error('Phase model outcome is unconfirmed.'),{code:result.executionConfirmation.reasonCode||'NATIVE_STOP_UNCONFIRMED',nativeEffectUnknown:true,nativeThreadId:result.executionConfirmation.threadId||null,nativeTurnId:result.executionConfirmation.turnId||null});return result;}).finally(async()=>{
   const saved=admission.snapshot().requests.find(row=>row.projectId===runtime.projectId&&row.ownerType==='idea-architect'&&row.ownerId===cycle.ref.ownerId&&row.idempotencyKey===commandId),retained=saved&&(['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(saved.status)||saved.lease);
   if(!retained)await save(cycle,{modelAdmission:null,lastModelAdmission:saved&&!saved.nativeDispatch&&!saved.nativeEffect&&['completed','stopped','error','paused'].includes(saved.status)?{operationId,transactionId:target.transaction_id,commandId,requestId:saved.requestId,leaseId:saved.leaseId,notDispatched:true}:null});
  });
 };
 adapter.reconcile=async cycle=>{
  const view=await readPhaseCycleReadonly({store:cycle.store,workspaceId:cycle.workspaceId,operationId:cycle.operationId}),saved=view.root.queue_invocation?.modelAdmission;if(!saved)return;
  invariant(view.root.queue_invocation.projectId===cycle.ref.projectId&&view.root.queue_invocation.commandId===cycle.ref.commandId&&view.root.queue_invocation.sourceRoot===physicalPath(cycle.projectPath)&&view.root.queue_invocation.documentRoot===physicalPath(view.documentRoot)&&physicalPath(runtimes.get(cycle.ref.projectId,{allowClosing:true}).sourceRoot)===physicalPath(cycle.projectPath),'TARGET_MISMATCH','Original phase model scope changed before recovery.');
  const node=[view.root,view.child].find(row=>row?.operation_id===saved.operationId),request=admission.snapshot().requests.find(row=>row.projectId===cycle.ref.projectId&&row.ownerType==='idea-architect'&&row.ownerId===cycle.ref.ownerId&&row.idempotencyKey===saved.commandId),checkpoint=node?.native_execution_checkpoint?.reference;
  invariant(node?.transaction_id===saved.transactionId&&request&&request.leaseId===saved.leaseId&&saved.leaseId&&checkpoint&&request.nativeEffect&&checkpoint.threadId===request.nativeEffect.threadId&&checkpoint.turnId===request.nativeEffect.turnId,'NATIVE_STOP_UNCONFIRMED','Native phase model recovery requires its exact original lease and ACK.');
  const binding=phaseTurnBinding({store:cycle.store,workspaceId:cycle.workspaceId,operation:node,projectPath:cycle.projectPath,conversation:node.operation_kind!=='TRANSITION_TECHNICAL'}),proof=await cycle.chatService.confirmIdeaArchitectPhaseStopped({projectRoot:cycle.projectPath,nativePhaseOwner:binding.nativePhaseOwner,checkpoint:{threadId:checkpoint.threadId,turnId:checkpoint.turnId},validateReceipt:binding.validateNativePhaseBinding,stop:true});
  invariant(proof.effectStopped===true&&proof.effectActive===false&&proof.unknown===false&&['completed','interrupted','failed'].includes(proof.nativeStatus),'NATIVE_STOP_UNCONFIRMED','Native phase model processes remain unknown.');
  const released=await admission.release(saved.leaseId,{outcome:'recovered',evidence:{nativeTerminalConfirmed:true,threadId:checkpoint.threadId,turnId:checkpoint.turnId}});invariant(released.released,'NATIVE_STOP_UNCONFIRMED','Original native phase slot remains retained.');
  await cycle.store.recordOperation(cycle.workspaceId,{operation_id:cycle.operationId},current=>{invariant(JSON.stringify(current.queue_invocation?.modelAdmission)===JSON.stringify(saved)&&current.queue_invocation.commandId===cycle.ref.commandId,'TARGET_MISMATCH','Native phase model recovery was superseded.');return{queue_invocation:{...current.queue_invocation,modelAdmission:null}};});
 };
 adapter.notDispatchedReadonly=async cycle=>{
  const view=await readPhaseCycleReadonly({store:cycle.store,workspaceId:cycle.workspaceId,operationId:cycle.operationId}),ref=view.root.queue_invocation?.lastModelAdmission;if(!ref?.notDispatched)return false;
  const node=[view.root,view.child].find(row=>row?.operation_id===ref.operationId),saved=admission.snapshot().requests.find(row=>row.requestId===ref.requestId&&row.projectId===cycle.ref.projectId&&row.ownerType==='idea-architect'&&row.ownerId===cycle.ref.ownerId&&row.idempotencyKey===ref.commandId&&row.leaseId===ref.leaseId);
  return Boolean(node?.transaction_id===ref.transactionId&&saved&&!saved.nativeDispatch&&!saved.nativeEffect&&!saved.lease&&['completed','stopped','error','paused'].includes(saved.status));
 };
 return adapter;
}
module.exports={createPhaseTurnAdmission};
