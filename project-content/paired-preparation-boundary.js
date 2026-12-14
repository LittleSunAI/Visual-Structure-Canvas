'use strict';
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {invariant}=require('../multi-project/errors');
const {fingerprint,recordData,clone,serialize}=require('./contracts');

// A reviewed whole bundle inside the SAME full-cycle owner. This is not a
// terminal result, acceptance, phase engine, model dispatch or resource release.
class ContentPairedPreparationBoundary {
 constructor({adapter,receipts,reviews}){Object.assign(this,{adapter,receipts,reviews});this.store=adapter.service.store;}
 async validate(ref,saved,value,{linked=true}={}){
  const {operation,input}=saved;
  invariant(operation.type==='prepare-and-apply'&&value?.schemaVersion==='ContentPreparationBoundary.v1'&&value.projectId===ref.projectId&&value.taskId===operation.taskId&&value.operationId===operation.id&&value.inputHash===operation.inputHash&&value.preparationHash===fingerprint(input.preparation)&&value.state==='reviewed'&&value.materialsReviewed===true&&value.accepted===false&&value.applied===false&&value.actualDisplayChecked===false&&fingerprint(value.preparedRefs)===fingerprint(operation.preparedRefs||[])&&fingerprint(value.preparedReviewRef)===fingerprint(operation.preparedReviewRef||null),'CONTENT_PREPARATION_BOUNDARY_CHANGED','A preparation boundary cannot finish the full cycle or replace its exact prepared versions.');
  const review=await this.reviews.readRecorded(ref,value.materialReviewRef);
  invariant(review?.value.verdict==='pass'&&review.value.modelVerdict==='pass'&&review.value.issues.length===0&&review.value.mechanicalIssues.length===0&&fingerprint(review.value.reviewedJobIds)===fingerprint(input.preparation.jobs.map(job=>job.id))&&fingerprint(review.value.preparedRefs)===fingerprint(value.preparedRefs)&&fingerprint(review.value.reviewInputRef)===fingerprint(value.preparedReviewRef)&&fingerprint(review.value.reviewerReceiptRef)===fingerprint(value.nativeReceiptRef)&&review.value.reviewerInvocationId===value.invocationId,'CONTENT_PREPARATION_BOUNDARY_CHANGED','Whole preparation needs its exact independently passed complete assignment.');
  if(linked)invariant(operation.preparationBoundaryRef?.fileId===`preparation-${ref.ownerId}`&&operation.preparationBoundaryRef.hash===fingerprint(value),'CONTENT_PREPARATION_BOUNDARY_CHANGED','Preparation boundary is not linked to this full-cycle owner.');
  return value;
 }
 async read(ref,{required=false}={}){
  const saved=await this.adapter.read(ref,{verifyRuntime:false}),link=saved.operation.preparationBoundaryRef;
  invariant(link||!required,'CONTENT_PREPARATION_BOUNDARY_PENDING','Whole preparation has not been independently reviewed.');
  if(!link)return null;
  const file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,link.fileId,{section:'receipts'}),value=await new AtomicJsonStore({filePath:file}).read(null);
  return this.validate(ref,saved,value);
 }
 async publish(ref,{permit,signal=null}){
  let saved=await this.adapter.read(ref);const check=async()=>{
   invariant(!signal?.aborted,'OPERATION_STOPPED','Whole preparation boundary was stopped.');saved=await this.adapter.read(ref);
   invariant(saved.operation.type==='prepare-and-apply'&&saved.operation.status==='running'&&saved.operation.executionStarted===true&&!saved.operation.controlRequest&&!saved.operation.resultRef&&!saved.operation.handoffs?.length&&!saved.operation.applicationInputRef,'CONTENT_PREPARATION_BOUNDARY_UNAVAILABLE','Only the held full cycle may publish its preparation boundary before application.');
   const lease=permit.validate(saved.binding.claims,{requiresModel:false});
   if(lease&&typeof lease.then==='function'){Promise.resolve(lease).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Preparation boundary requires synchronous native owner guards.');}
   invariant(lease?.projectId===ref.projectId&&lease.ownerType===ref.ownerType&&lease.ownerId===ref.ownerId,'CONTENT_PARENT_UNCONFIRMED','Preparation boundary lost its exact full-cycle owner.');this.receipts.ownership(ref,saved.binding,lease);this.reviews.settled(ref);return lease;
  };
  await check();const fileId=`preparation-${ref.ownerId}`,file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,fileId,{section:'receipts'}),json=new AtomicJsonStore({filePath:file});let value=await json.read(null);
  if(!value){
   const review=await this.reviews.readCurrent(ref,{required:true,permit,signal});await check();
   invariant(saved.operation.turn?.role==='material-reviewer'&&saved.operation.turn.receiptRef,'CONTENT_PREPARATION_BOUNDARY_UNAVAILABLE','An editor reply is not the independent complete review.');
   value={schemaVersion:'ContentPreparationBoundary.v1',projectId:ref.projectId,taskId:saved.operation.taskId,operationId:ref.ownerId,inputHash:saved.operation.inputHash,preparationHash:fingerprint(saved.input.preparation),state:'reviewed',invocationId:saved.operation.turn.id,nativeReceiptRef:clone(saved.operation.turn.receiptRef),materialReviewRef:clone(review.link),preparedReviewRef:clone(saved.operation.preparedReviewRef),preparedRefs:clone(saved.operation.preparedRefs),materialsReviewed:true,actualDisplayChecked:false,accepted:false,applied:false};
   await this.validate(ref,saved,value,{linked:false});invariant(Buffer.byteLength(serialize(value))<=this.store.maxRecordBytes,'CONTENT_RECORD_TOO_LARGE','Whole preparation stores bounded references.');await check();await json.write(value);
  }
  await this.validate(ref,saved,value,{linked:false});const lease=await check(),link={fileId,hash:fingerprint(value)};
  await this.store.withProject(ref.projectId,async records=>{
   invariant(!signal?.aborted,'OPERATION_STOPPED','Preparation boundary stopped before CAS.');this.receipts.ownership(ref,saved.binding,lease);this.reviews.settled(ref);
   const operation=await records.read('operations',ref.ownerId);
   invariant(operation.status==='running'&&!operation.controlRequest&&!operation.resultRef&&!operation.handoffs?.length&&!operation.applicationInputRef&&fingerprint(operation.turn)===fingerprint(saved.operation.turn)&&fingerprint(operation.preparedRefs)===fingerprint(value.preparedRefs)&&fingerprint(operation.preparedReviewRef)===fingerprint(value.preparedReviewRef)&&(await records.read('tasks',operation.taskId))?.currentOperationRef===operation.id,'CONTENT_PREPARATION_BOUNDARY_CHANGED','Preparation lost its exact stopped native head before publication.');
   invariant(fingerprint(await json.read(null))===link.hash,'CONTENT_PREPARATION_BOUNDARY_CHANGED','Preparation proof changed before its ACK link.');
   if(operation.preparationBoundaryRef)invariant(fingerprint(operation.preparationBoundaryRef)===fingerprint(link),'CONTENT_PREPARATION_BOUNDARY_CHANGED','An immutable preparation boundary cannot be replaced.');
   else await records.save('operations',operation.id,{...recordData(operation),preparationBoundaryRef:link},operation.revision);
  });
  return {value:await this.read(ref,{required:true}),link};
 }
}
module.exports={ContentPairedPreparationBoundary};
