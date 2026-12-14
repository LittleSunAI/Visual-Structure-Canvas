'use strict';
const {invariant}=require('../multi-project/errors');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {fingerprint,clone,recordData,recordPath}=require('./contracts');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {ContentPreparedAcceptance}=require('./prepared-acceptance');
const {readPreparedTexts}=require('./preparation-review-snapshot');

// Explicit versioned selection inside a full cycle. The short metadata grant
// writes ONLY its exact new accepted set. Protected preparation reads and its
// ACK link use the existing proven full owner, never a same-owner bypass or a
// second conflicting metadata lease on the already held runtime/artifacts.
class ContentPairedPreparedAcceptance {
 constructor({adapter,boundary,receipts,metadataAccess,confirmTerminal=null}){invariant(adapter&&boundary&&receipts&&metadataAccess,'CONTENT_ACCEPTANCE_BOUNDARY_REQUIRED','Paired selection needs its independently reviewed boundary and native grants.');Object.assign(this,{adapter,boundary,receipts,metadataAccess,confirmTerminal});this.store=adapter.service.store;}
 nativePermit(ref){
  const owner=this.receipts.resources.activeForProject(ref.projectId).find(lease=>lease.ownerType===ref.ownerType&&lease.ownerId===ref.ownerId);
  invariant(owner,'CYCLE_LEASE_REQUIRED','Paired selection needs its retained full-cycle owner.');
  return {validate:claims=>this.receipts.resources.validateDelegation({leaseId:owner.leaseId,generation:owner.generation,projectId:ref.projectId,parentOwnerType:ref.ownerType,parentOwnerId:ref.ownerId,claims})};
 }
 async accept(ref,request,{permit,nativeGrant=null,signal=null}={}){
  const identity=ContentPreparedAcceptance.prototype.identity.call(this,ref,request),context=await this.metadataAccess.captureContext(ref.projectId),root=(await this.store.locations(ref.projectId)).root;
  let saved=await this.adapter.read(ref,{verifyRuntime:false});
  if(saved.operation.resultRef&&['completed','cancelled'].includes(saved.operation.status)){
   invariant(saved.operation.type==='prepare-and-apply'&&saved.operation.pairedAcceptanceRef?.acceptedSetRef.id===identity.id&&saved.operation.preparationBoundaryRef?.hash===request.resultHash&&typeof this.confirmTerminal==='function','CONTENT_ACCEPTANCE_STALE','Only the exact previously committed paired decision may replay after completion.');
   // Do not queue a historical read against the still-held terminal owner.
   // A result-file ACK is not proof that the common queue released its cycle.
   await this.confirmTerminal(ref);
   // Keep the original Save admission identity stable after completion. The
   // native read-only whole receipt readers verify immutable historical proof
   // only AFTER confirmed common release; no new source/live artifact IO or
   // operation write is delegated to this exact accepted-record grant.
   const claims=[{resourceRoot:physicalPath(recordPath(root,'accepted',identity.id)),domain:'documents',namespace:'project-content-documents',mode:'write',confidence:'exact'}];
   return this.metadataAccess.run(context,claims,async validate=>{
    await validate();await this.confirmTerminal(ref);const whole=await this.boundary.read(ref,{required:true}),accepted=await this.store.read(ref.projectId,'accepted',identity.id),current=await this.adapter.read(ref,{verifyRuntime:false});
    invariant(accepted?.requestHash===identity.requestHash&&fingerprint(accepted)===current.operation.pairedAcceptanceRef?.acceptedSetHash&&fingerprint(whole)===request.resultHash&&fingerprint(current.operation.resultRef)===fingerprint(saved.operation.resultRef),'CONTENT_ACCEPTED_SET_CHANGED','Completed acceptance replay lost its exact immutable decision or whole proof.');
    ContentPreparedAcceptance.prototype.validate(accepted);await validate();await this.confirmTerminal(ref);return accepted;
   },nativeGrant?.lease||null,{signal,existingOwner:nativeGrant?{ownerType:nativeGrant.ownerType,ownerId:nativeGrant.ownerId}:null});
  }
  const guard=()=>{invariant(!signal?.aborted,'OPERATION_STOPPED','Paired acceptance was stopped.');const owner=permit?.validate(saved.binding.claims,{requiresModel:false});if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Paired acceptance requires a synchronous native full owner.');}invariant(owner?.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId,'CONTENT_PARENT_UNCONFIRMED','Paired acceptance lost its exact full-cycle owner.');this.receipts.ownership(ref,saved.binding,owner);if(!saved.operation.applicationInputRef)this.boundary.reviews.settled(ref);return owner;};
  const current=op=>invariant(op.type==='prepare-and-apply'&&['running','paused'].includes(op.status)&&op.controlRequest!=='cancel'&&!op.resultRef&&op.preparationBoundaryRef?.hash===request.resultHash&&(!op.pairedAcceptanceRef||op.pairedAcceptanceRef.acceptedSetRef.id===identity.id),'CONTENT_ACCEPTANCE_STALE','Select only this held whole reviewed full-cycle version.');
  current(saved.operation);guard();const whole=await this.boundary.read(ref,{required:true});invariant(fingerprint(whole)===request.resultHash,'CONTENT_ACCEPTANCE_STALE','Paired acceptance selected another reviewed version.');
  const claims=[{resourceRoot:physicalPath(recordPath(root,'accepted',identity.id)),domain:'documents',namespace:'project-content-documents',mode:'write',confidence:'exact'}];
  return this.metadataAccess.run(context,claims,async validate=>{
   await validate();guard();saved=await this.adapter.read(ref,{verifyRuntime:false});current(saved.operation);const previous=await this.store.read(ref.projectId,'accepted',identity.id);
   let accepted=previous;
   if(previous)invariant(previous.requestHash===identity.requestHash,'CONTENT_COMMAND_REUSED','Paired acceptance command ID belongs to another selection.');
   else{
    invariant(!saved.operation.applicationInputRef&&!saved.operation.handoffs?.length,'CONTENT_ACCEPTANCE_STALE','Application already froze its reviewed selection.');
    const all=await readPreparedTexts({adapter:this.adapter,ref,validate:guard,verifyImage:params=>require('./prepared-image-access').verifyPreparedImageAccess({...params,adapter:this.adapter,receipts:this.receipts,ref,permit,signal}),verifyLink:params=>require('./prepared-link-access').verifyPreparedLinkAccess({...params,adapter:this.adapter,receipts:this.receipts,ref,permit,signal}),verifyFile:params=>require('./prepared-file-access').verifyPreparedFileAccess({...params,adapter:this.adapter,receipts:this.receipts,ref,permit,signal})});
    invariant(request.jobIds.every(id=>all.items.some(item=>item.job.id===id)),'CONTENT_ACCEPTANCE_INVALID','A foreign or missing prepared job cannot be selected.');
    const review=await this.boundary.reviews.readRecorded(ref,whole.materialReviewRef),receiptFile=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,whole.nativeReceiptRef.fileId,{section:'receipts'}),reviewerReceipt=await new AtomicJsonStore({filePath:receiptFile}).read(null),input=saved.input;
    const body={taskId:saved.operation.taskId,sourceOperationId:ref.ownerId,operationType:'prepare-and-apply',commandId:request.commandId,requestHash:identity.requestHash,inputHash:saved.operation.inputHash,resultHash:request.resultHash,preparationHash:fingerprint(input.preparation),jobOrder:input.preparation.jobs.map(job=>job.id),items:all.items.filter(item=>request.jobIds.includes(item.job.id)).map(item=>({job:clone(item.job),prepared:clone(item.value)})),excludedJobIds:input.preparation.jobs.filter(job=>!request.jobIds.includes(job.id)).map(job=>job.id),proofs:{wholeResult:clone(whole),materialReview:clone(review.value),reviewerReceipt:clone(reviewerReceipt)},accepted:true,applied:false,actualDisplayChecked:false};
    for(const [schema,field,assignments]of [['ContentPreparedLink.v1','link','linkAssignments'],['ContentPreparedFile.v1','file','fileAssignments']]){const ids=new Set(body.items.filter(item=>item.prepared.schemaVersion===schema).map(item=>item.prepared[field].assignmentId));if(ids.size)body[assignments]=input.preparation.importAssignments.filter(a=>ids.has(a.id)).map(clone);}
    const data={...body,acceptanceHash:fingerprint(body)};ContentPreparedAcceptance.prototype.validate({...data,projectId:ref.projectId,schemaVersion:'ContentAcceptedSet.v1'});await validate();guard();
    accepted=await this.store.withProject(ref.projectId,async records=>{guard();const operation=await records.read('operations',ref.ownerId);current(operation);invariant(operation.inputHash===saved.operation.inputHash&&fingerprint(operation.preparedRefs)===fingerprint(whole.preparedRefs)&&!operation.applicationInputRef&&!operation.handoffs?.length,'CONTENT_ACCEPTANCE_STALE','Prepared versions changed before paired acceptance CAS.');const old=await records.read('accepted',identity.id);if(old){invariant(old.requestHash===identity.requestHash,'CONTENT_COMMAND_REUSED','Another selection reused this acceptance command.');return old;}return records.save('accepted',identity.id,data,0);});
   }
   ContentPreparedAcceptance.prototype.validate(accepted);await validate();guard();invariant(fingerprint(await this.store.read(ref.projectId,'accepted',identity.id))===fingerprint(accepted),'CONTENT_ACCEPTED_SET_CHANGED','Paired acceptance needs read-back before linking its decision.');
   const link={acceptedSetRef:{kind:'accepted',id:identity.id},acceptedSetHash:fingerprint(accepted)};
   await this.store.withProject(ref.projectId,async records=>{guard();const operation=await records.read('operations',ref.ownerId);current(operation);invariant((await records.read('tasks',operation.taskId))?.currentOperationRef===ref.ownerId,'CONTENT_ACCEPTANCE_STALE','Paired selection belongs to an obsolete task head.');if(operation.pairedAcceptanceRef)invariant(fingerprint(operation.pairedAcceptanceRef)===fingerprint(link),'CONTENT_ACCEPTED_SET_CHANGED','A full cycle already linked another accepted selection.');else{invariant(!operation.applicationInputRef&&!operation.handoffs?.length,'CONTENT_ACCEPTANCE_STALE','Native application already froze another selection.');await records.save('operations',ref.ownerId,{...recordData(operation),pairedAcceptanceRef:link},operation.revision);}});
   await validate();guard();invariant(fingerprint((await this.adapter.read(ref,{verifyRuntime:false})).operation.pairedAcceptanceRef)===fingerprint(link),'CONTENT_ACCEPTED_SET_CHANGED','Paired acceptance ACK lost its committed decision.');return accepted;
  },nativeGrant?.lease||null,{signal,existingOwner:nativeGrant?{ownerType:nativeGrant.ownerType,ownerId:nativeGrant.ownerId}:null});
 }
}
module.exports={ContentPairedPreparedAcceptance};
