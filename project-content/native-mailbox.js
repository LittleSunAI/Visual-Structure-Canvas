'use strict';
const path=require('node:path');
const {invariant}=require('../multi-project/errors');
const {safeId,clone,fingerprint,recordPath}=require('./contracts');
const {contentReference}=require('./queue-adapter');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {ROLES}=require('./roles');
const {isApplicationOperation}=require('./paired-application-input');
function hasRoleWorkspace({operation,input},role){
 return operation.type==='discuss'||['discover','evaluate'].includes(operation.type)
  ||operation.type==='receive'&&Array.isArray(input.receiving?.searches)
  ||!isApplicationOperation(operation)&&['prepare','prepare-and-apply'].includes(operation.type)&&input.preparation?.jobs.length>0
  ||role==='advisor';
}

// Address/guard an existing worker's mailbox. It cannot create an operation,
// run, model turn, scheduler or accepted-set revision. Commands store its
// immutable reference; the native thread remains the conversation canon.
class ContentNativeMailbox {
 constructor({adapter,chatService,workflowLinks,contextForProject,providerAccess,readContinuation=null,validateContinuation=null}){
  Object.assign(this,{adapter,chatService,workflowLinks,contextForProject,providerAccess,readContinuation,validateContinuation});
 }
 async readParent(projectId,taskId,{operationId=null}={}){
  const store=this.adapter.service.store,task=await store.read(projectId,'tasks',taskId);
  invariant(task,'CONTENT_TASK_NOT_FOUND','Content task does not exist.');
  if(operationId)invariant(task.currentOperationRef===operationId,'CONTENT_NATIVE_MAILBOX_CHANGED','Message task no longer selects its captured parent.');
  if(!task.currentOperationRef)return null;
  const id=safeId(task.currentOperationRef),coordinator=this.adapter.coordinator;
  const currentJob=()=>coordinator.queue.snapshot().jobs.find(value=>value.projectId===projectId&&value.ownerType==='project-content'&&value.ownerId===id);
  const job=currentJob();
  if(!operationId&&!job?.resourceLease)return null;
  invariant(job?.resourceLease,'CYCLE_LEASE_REQUIRED','Mailbox requires its retained whole parent before reading that operation.');
  const locations=await store.locations(projectId);
  const claims=[{resourceRoot:physicalPath(path.dirname(recordPath(locations.root,'operations',id))),domain:'documents',namespace:'project-content-runtime',mode:'read',confidence:'exact'},
   {resourceRoot:physicalPath(path.join(locations.artifacts,'operations',id)),domain:'documents',namespace:'project-content-artifacts',mode:'read',confidence:'exact'}];
  // Only the exact proven native parent reads its held operation/artifacts.
  // A separate read lease on record.json would wait for this whole writer.
  // Metadata writes still acquire their own non-model admission below.
  const validate=()=>{
   const live=currentJob();
   invariant(live?.resourceLease?.leaseId===job.resourceLease.leaseId&&live.resourceLease.generation===job.resourceLease.generation,'CYCLE_LEASE_REQUIRED','Mailbox parent resource receipt changed during IO.');
   return coordinator.resources.validateDelegation({leaseId:job.resourceLease.leaseId,generation:job.resourceLease.generation,projectId,parentOwnerType:'project-content',parentOwnerId:id,claims});
  };
  validate();const operation=await store.read(projectId,'operations',id);validate();
  invariant(operation?.id===id&&operation.projectId===projectId&&operation.taskId===taskId&&operation.commandId===job.commandId,'CONTENT_NATIVE_MAILBOX_CHANGED','Message operation differs from its retained native parent.');
  return {task,operation,job,validate};
 }
 async resolve(projectId,taskId,role){
  safeId(projectId);safeId(taskId);invariant(ROLES.includes(role),'CONTENT_ROLE_INVALID','Unknown native message role.');
  const detail=await this.readParent(projectId,taskId),op=detail?.operation;
  if(!op||['completed','cancelled','failed'].includes(op.status)||op.resultRef)return null;
  const ref=contentReference(op),saved=await this.adapter.read(ref,{verifyRuntime:false});detail.validate();
  const base={kind:'content-native-mailbox',projectId,taskId,operationId:op.id,inputHash:op.inputHash,role,projectRoot:saved.binding.sourceRoot};
  let address;
  if(role==='executor'){
   const handoff=op.handoffs?.at(-1);if(!handoff?.native||!this.readContinuation)return null;
   const run=await this.workflowLinks.readRun(projectId,handoff.native.runId);await this.workflowLinks.resolveRunParent(run);
   invariant(run.projectId===projectId&&run.taskId===handoff.childTaskId&&run.executionParent?.ownerId===op.id&&run.executionParent.handoffId===handoff.handoffId,'CONTENT_PARENT_UNCONFIRMED','Mailbox child does not belong to its immutable Content parent.');
   const candidates=[];
   for(const item of Object.values(run.workItems||{}))if(item.role==='executor'){
    const value=await this.readContinuation({projectId,runId:run.runId,workItemId:item.workItemId,includeBaseline:false});
    if(!value?.threadId)continue;
    invariant(value.projectId===projectId&&value.runId===run.runId&&value.workItemId===item.workItemId,'CONTENT_NATIVE_RECEIPT_MISMATCH','Mailbox continuation has a different native address.');
    const owner=await this.chatService.registry.threadOwner(base.projectRoot,value.threadId);
    invariant(owner?.kind==='project-workflow'&&owner.taskId===run.taskId&&owner.role==='executor','CONTENT_NATIVE_OWNER_REQUIRED','Mailbox native executor has a different owner.');
    candidates.push({threadId:value.threadId,owner,workItemId:item.workItemId});
   }
   const distinct=[...new Map(candidates.map(value=>[value.threadId,value])).values()];
   // Several contexts require an explicit native channel selector; never guess
   // a thread from the latest UI tab or from a single current output message.
   if(distinct.length!==1)return null;
   address={...base,...distinct[0],runId:run.runId,handoffId:handoff.handoffId,parentHash:fingerprint(run.executionParent),nativeCwd:saved.binding.workingRoot||saved.binding.sourceRoot};
  }else{
   const turn=op.turn;if(turn?.role!==role||!turn.threadId)return null;
   const owner=await this.chatService.registry.threadOwner(base.projectRoot,turn.threadId);
   invariant(owner?.kind==='project-content'&&owner.ownerId===`${projectId}:${taskId}`&&owner.taskId===taskId&&owner.role===role,'CONTENT_NATIVE_OWNER_REQUIRED','Mailbox local worker has a different owner.');
   const workspace=hasRoleWorkspace(saved,role)?await this.adapter.roleWorkspace(ref,role):null;
   address={...base,threadId:turn.threadId,owner,invocationId:turn.id,nativeCwd:workspace?.root||saved.binding.sourceRoot};
  }
  await this.validate(address);return clone(address);
 }
 async validate(address,{dispatch=false,contextEpoch=null}={}){
  invariant(address?.kind==='content-native-mailbox'&&ROLES.includes(address.role),'CONTENT_NATIVE_OWNER_REQUIRED','Mailbox requires a captured host reference.');
  const runtime=await this.contextForProject(address.projectId);
  const capturedEpoch=runtime.contextEpoch;
  invariant(runtime.projectId===address.projectId&&(contextEpoch===null||runtime.contextEpoch===contextEpoch)&&physicalPath(runtime.sourceRoot)===physicalPath(address.projectRoot)&&(!runtime.lifecycle||runtime.lifecycle==='open'),'STALE_PROJECT_CONTEXT','Mailbox belongs to an obsolete project context.');
  const detail=await this.readParent(address.projectId,address.taskId,{operationId:address.operationId}),op=detail?.operation;
  invariant(op?.id===address.operationId&&op.inputHash===address.inputHash&&op.taskId===address.taskId&&!op.resultRef&&!['completed','cancelled','failed'].includes(op.status),'CONTENT_NATIVE_MAILBOX_CHANGED','Message parent changed or finished; its thread cannot be substituted.');
  const saved=await this.adapter.read(contentReference(op),{verifyRuntime:false});detail.validate();
  invariant(physicalPath(saved.binding.sourceRoot)===physicalPath(address.projectRoot),'CONTENT_NATIVE_MAILBOX_CHANGED','Mailbox project binding changed.');
  invariant(address.owner?.role===address.role&&(address.role==='executor'?address.owner.kind==='project-workflow':address.owner.kind==='project-content'&&address.owner.taskId===address.taskId&&address.owner.ownerId===`${address.projectId}:${address.taskId}`),'CONTENT_NATIVE_OWNER_REQUIRED','Mailbox role and complete owner do not agree.');
  const job=detail.job;
  invariant(job?.resourceLease,'CYCLE_LEASE_REQUIRED','Mailbox needs the retained whole owner, including paused/unknown owners.');
  invariant(this.adapter.coordinator.resources.activeForProject(op.projectId).some(lease=>lease.leaseId===job.resourceLease.leaseId&&lease.generation===job.resourceLease.generation&&lease.ownerType==='project-content'&&lease.ownerId===op.id),'CYCLE_LEASE_REQUIRED','Queue receipt without its actual retained resources cannot own a mailbox.');
  if(address.role==='executor'){
   const handoff=op.handoffs?.at(-1);
   invariant(handoff?.handoffId===address.handoffId&&handoff.native?.runId===address.runId,'CONTENT_PARENT_UNCONFIRMED','A correction cannot replace the message child.');
   const run=await this.workflowLinks.readRun(address.projectId,address.runId);await this.workflowLinks.resolveRunParent(run);
   invariant(physicalPath(saved.binding.workingRoot||saved.binding.sourceRoot)===physicalPath(address.nativeCwd),'CONTENT_NATIVE_MAILBOX_CHANGED','Mailbox native child working root changed.');
   invariant(fingerprint(run.executionParent)===address.parentHash&&run.taskId===address.owner.taskId&&run.workItems?.[address.workItemId]?.role==='executor','CONTENT_PARENT_UNCONFIRMED','Message lost its exact child binding.');
   const value=await this.readContinuation({projectId:address.projectId,runId:address.runId,workItemId:address.workItemId,includeBaseline:false});
   invariant(value?.projectId===address.projectId&&value.runId===address.runId&&value.workItemId===address.workItemId&&value.threadId===address.threadId,'CONTENT_NATIVE_MAILBOX_CHANGED','Message continuation changed its native thread.');
   if(dispatch)invariant(run.status==='RUNNING'&&!run.controlIntent&&!run.pauseRequested,'CONTENT_NATIVE_MAILBOX_WAITING','Native child remains on pause or requires recovery.');
  }else{
   invariant(op.turn?.role===address.role&&op.turn.threadId===address.threadId,'CONTENT_NATIVE_MAILBOX_CHANGED','Message native invocation changed.');
   if(op.turn.id!==address.invocationId){
    invariant(typeof this.validateContinuation==='function','CONTENT_NATIVE_MAILBOX_CHANGED','Message lost its exact stopped predecessor.');
    // Resume keeps the original message address. The existing receipt proof
    // establishes the same stopped predecessor and frozen role/thread/input;
    // a new role, correction child or unrelated invocation cannot adopt it.
    await this.validateContinuation(contentReference(op),op,op.turn,address.invocationId);detail.validate();
   }
   const workspace=hasRoleWorkspace(saved,address.role)?await this.adapter.roleWorkspace(contentReference(op),address.role):null;
   invariant(physicalPath(workspace?.root||saved.binding.sourceRoot)===physicalPath(address.nativeCwd),'CONTENT_NATIVE_MAILBOX_CHANGED','Message native workspace changed.');
  }
  await this.chatService.registry.assertThreadOwner(address.projectRoot,address.threadId,address.owner);
  const latest=await this.readParent(address.projectId,address.taskId,{operationId:address.operationId});detail.validate();
  const latestRuntime=await this.contextForProject(address.projectId);
  invariant(latestRuntime.contextEpoch===capturedEpoch&&physicalPath(latestRuntime.sourceRoot)===physicalPath(address.projectRoot)&&(!latestRuntime.lifecycle||latestRuntime.lifecycle==='open'),'STALE_PROJECT_CONTEXT','Project context changed during mailbox ownership read.');
  invariant(latest.operation?.id===address.operationId&&latest.operation.inputHash===address.inputHash&&!latest.operation.resultRef&&!['completed','cancelled','failed'].includes(latest.operation.status),'CONTENT_NATIVE_MAILBOX_CHANGED','Message parent changed during native ownership read.');
  if(dispatch){
   if(address.role==='executor'){
    const currentRun=await this.workflowLinks.readRun(address.projectId,address.runId);
    invariant(fingerprint(currentRun.executionParent)===address.parentHash&&currentRun.status==='RUNNING'&&!currentRun.controlIntent&&!currentRun.pauseRequested,'CONTENT_NATIVE_MAILBOX_WAITING','Native child was paused during message ownership read.');
   }
   invariant(latest.operation.status==='running'&&!latest.operation.controlRequest&&this.providerAccess.isReady(),'CONTENT_NATIVE_MAILBOX_WAITING','Manual pause or provider recovery prevents delivery.');
   this.adapter.coordinator.validateCycle(job.jobId,saved.binding.claims,{requiresModel:true});
  }
  return {operation:op,job};
 }
 request(address,messageId,text,{dispatch=false,contextEpoch=null,validateMetadata=async()=>{}}={}){return {projectRoot:address.projectRoot,nativeCwd:address.nativeCwd,threadId:address.threadId,owner:address.owner,messageId:safeId(messageId),...(address.payloadHash?{expectedPayloadHash:address.payloadHash}:{}),...(text===undefined?{}:{text}),validate:async()=>{await validateMetadata();await this.validate(address,{dispatch,contextEpoch});await validateMetadata();}};}
 async pending(address,{validateMetadata}={}){
  const context=await this.contextForProject(address.projectId);
  return this.chatService.pendingManagedThreadMessages(this.request(address,address.operationId,undefined,{contextEpoch:context.contextEpoch,validateMetadata}));
 }
 async confirmed(address,{messageId,validateMetadata}){
  // Only the command host calls this with its exact durable nativeRef and
  // admitted native files. It reads no held operation/source or live model.
  return this.chatService.confirmedManagedThreadMessage({projectRoot:address.projectRoot,nativeCwd:address.nativeCwd,threadId:address.threadId,owner:address.owner,messageId:safeId(messageId),validate:validateMetadata});
 }
 async inspect(address,{messageId,validateMetadata}){
  return this.chatService.inspectManagedThreadMessage({projectRoot:address.projectRoot,nativeCwd:address.nativeCwd,threadId:address.threadId,owner:address.owner,messageId:safeId(messageId),expectedPayloadHash:address.payloadHash,allowPendingHistory:true,validate:validateMetadata});
 }
 async reconcile(address,{messageId,validateMetadata}){
  return this.chatService.reconcileManagedThreadMessage({projectRoot:address.projectRoot,nativeCwd:address.nativeCwd,threadId:address.threadId,owner:address.owner,messageId:safeId(messageId),expectedPayloadHash:address.payloadHash,validate:validateMetadata});
 }
 async enqueue(address,{messageId,text,validateMetadata}){
  invariant(typeof text==='string'&&text.trim(),'CONTENT_MESSAGE_INVALID','A native message needs text.');
  const context=await this.contextForProject(address.projectId);
  return this.chatService.enqueueManagedThreadMessage(this.request(address,messageId,text,{contextEpoch:context.contextEpoch,validateMetadata}));
 }
 async deliver(address,{messageId,text,mode,expectedTurnId,validateMetadata}){
  const context=await this.contextForProject(address.projectId);
  return this.chatService.deliverManagedThreadMessage({...this.request(address,messageId,text,{dispatch:true,contextEpoch:context.contextEpoch,validateMetadata}),mode,expectedTurnId});
 }
}
module.exports={ContentNativeMailbox};
