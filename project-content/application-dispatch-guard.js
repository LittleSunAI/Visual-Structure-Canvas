'use strict';
const {invariant}=require('../multi-project/errors');
const {contentReference}=require('./queue-adapter');
const {fingerprint}=require('./contracts');
const {readApplicationTransferArtifacts}=require('./application-transfer-snapshot');
const {verifyApplicationSourceFreshness}=require('./application-source-freshness');

// Backend-only check at native onStarting. It does not admit a model, resolve
// unknown RPCs, release a cycle or replace native turn recovery. A selected
// baseline is checked before the first acknowledged source-capable turn; later
// turns address the same immutable assets after native partial application.
class ContentApplicationDispatchGuard{
 constructor({adapter,workflowLinks,readRun,turnReceipts}){
  invariant(typeof readRun==='function'&&typeof turnReceipts?.readContinuation==='function'&&typeof turnReceipts?.listForRun==='function','CONTENT_NATIVE_DISPATCH_UNAVAILABLE','Native run and turn receipt readers are required.');
  Object.assign(this,{adapter,workflowLinks,readRun,turnReceipts});
 }
 async beforeStart({run,workItemId,permit,signal=null}){
  invariant(run?.executionParent?.ownerType==='project-content','CONTENT_PARENT_UNCONFIRMED','The start check belongs only to a linked Content run.');
  const live=await this.readRun(run.projectId,run.runId);
  invariant(live&&live.taskId===run.taskId&&fingerprint(live.executionParent)===fingerprint(run.executionParent),'CONTENT_PARENT_UNCONFIRMED','Native start lost its exact parent.');
  await this.workflowLinks.resolveRunParent(live);
  const active=state=>invariant(state?.status==='RUNNING'&&!state.controlIntent&&!state.pauseRequested&&state.workItems?.[workItemId]?.state==='RUNNING'&&state.activeWorkItemIds.includes(workItemId),'CONTENT_NATIVE_DISPATCH_NOT_READY','Native work is no longer active.');
  active(live);const work=live.workItems[workItemId];
  const operation=await this.adapter.service.store.read(live.projectId,'operations',live.executionParent.ownerId),ref=contentReference(operation),saved=await this.adapter.read(ref);
  const check=()=>{
   invariant(!signal?.aborted,'OPERATION_STOPPED','Native application start was stopped.');
   const owner=permit.validate(saved.binding.claims,{requiresModel:false});
   if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Native application start requires synchronous owner guards.');}
   invariant(owner?.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId,'CONTENT_PARENT_UNCONFIRMED','Native application start lost its full-cycle parent.');
  };
  check();const args={adapter:this.adapter,ref,permit,signal},transfer=await readApplicationTransferArtifacts(args);
  let acknowledgedSourceTurn=false;
  if(work.mutating){
   const mutating=new Set(Object.values(live.workItems).filter(item=>item.mutating).map(item=>item.workItemId));
   for(const id of mutating){
    const continuation=await this.turnReceipts.readContinuation({projectId:live.projectId,runId:live.runId,workItemId:id,includeBaseline:false});check();
    // onStarted / onFirstTurnRecovered are native ACKs. lastTurnId, an attempt
    // count, start intent or thread existence alone never proves an effect.
    if(continuation?.threadId&&(continuation.firstTurnStarted===true||continuation.turnId))acknowledgedSourceTurn=true;
   }
   const receipts=await this.turnReceipts.listForRun({projectId:live.projectId,runId:live.runId});check();
   for(const {payload} of receipts){
    invariant(payload?.schemaVersion==='ProjectTurnReceipt.v1'&&payload.projectId===live.projectId&&payload.runId===live.runId,'CONTENT_NATIVE_RECEIPT_INVALID','Source continuation proof belongs to another native run.');
    if(mutating.has(payload.workItemId)&&payload.threadId&&payload.turnId)acknowledgedSourceTurn=true;
   }
  }
  let sourceCheck=null;
  if(work.mutating&&!acknowledgedSourceTurn){
   const handoff=operation.handoffs?.find(item=>item.handoffId===live.executionParent.handoffId);
   if(handoff?.correctionReviewRef){
    invariant(this.reviews&&typeof this.fingerprintProvider==='function','CONTENT_APPLICATION_REVIEW_UNAVAILABLE','Correction start requires actual native source and independent review evidence.');
    const review=await this.reviews.readRecorded(ref,handoff.correctionReviewRef);check();
    invariant(review.value.verdict==='revise'&&handoff.baselineRef?.fingerprint===review.value.sourceFingerprint.rootHash,'CONTENT_APPLICATION_CORRECTION_INVALID','Correction baseline is not its reviewed candidate.');
    const actual=await this.fingerprintProvider(live.projectId,saved.binding,signal);check();invariant(actual?.rootHash===handoff.baselineRef.fingerprint,'CONTENT_APPLICATION_CANDIDATE_CHANGED','Correction source changed before its first acknowledged native source turn.');sourceCheck={correction:true,rootHash:actual.rootHash,reviewRef:handoff.correctionReviewRef};
   }else sourceCheck=await verifyApplicationSourceFreshness(args);
  }
  const finalRun=await this.readRun(live.projectId,live.runId);active(finalRun);await this.workflowLinks.resolveRunParent(finalRun);
  const after=await this.adapter.read(ref);invariant(after.operation.status==='running'&&!after.operation.controlRequest&&!after.operation.resultRef&&fingerprint(after.input.application)===transfer.value.applicationHash,'CONTENT_APPLICATION_NOT_READY','Content application changed before native start.');check();
  return {applicationHash:transfer.value.applicationHash,sourceCheck,acknowledgedSourceTurn,sourceApplied:false,modelAdmitted:false,childComplete:false};
 }
}
module.exports={ContentApplicationDispatchGuard};
