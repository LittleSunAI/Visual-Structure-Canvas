'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {invariant}=require('../multi-project/errors');
const {fingerprint,clone,serialize,recordData}=require('./contracts');

// Whole application proof only. A child completion/step/turn, an interrupt ACK,
// an independent review on its own or an absent local entry cannot release the
// parent. The original queue remains the only resource/release authority.
class ContentApplicationResults {
 constructor({adapter,receipts,admission,children,reviews,confirmLocalStopped=()=>false}){Object.assign(this,{adapter,receipts,admission,children,reviews,confirmLocalStopped});this.store=adapter.service.store;}
 settled(ref,{checkLocalStopped=true}={}){
  if(checkLocalStopped)invariant(this.confirmLocalStopped(ref)===true,'CONTENT_NATIVE_STOP_REQUIRED','Whole application needs independently drained parent local effects.');
  invariant(!this.admission.snapshot().requests.some(request=>request.projectId===ref.projectId&&request.resourceParent?.parentOwnerType===ref.ownerType&&request.resourceParent?.parentOwnerId===ref.ownerId&&!['completed','error','stopped','paused'].includes(request.status)),'CONTENT_NATIVE_UNCONFIRMED','Every parent/child/reviewer model grant must be settled before whole application completion.');
 }
 async validate(ref,operation,value,{checkLocalStopped=true}={}){
  const {input}=await this.adapter.read(ref,{verifyRuntime:false});
  invariant(isApplicationOperation(operation)&&value?.schemaVersion==='ContentApplicationResult.v1'&&value.projectId===ref.projectId&&value.taskId===operation.taskId&&value.operationId===operation.id&&value.inputHash===operation.inputHash&&['completed','cancelled'].includes(value.state)&&value.controlAction===(value.state==='cancelled'?'cancel':null)&&fingerprint(value.acceptedSetRef)===fingerprint(input.application.acceptedSetRef)&&value.acceptedSetHash===input.application.acceptedSetHash&&fingerprint(value.transferRef)===fingerprint(operation.applicationTransferRef||null)&&fingerprint(value.handoffs)===fingerprint(operation.handoffs||[])&&value.localEffectsStopped===true&&value.nativeChildrenStopped===true&&value.actualDisplayChecked===false&&value.applied===(value.state==='completed'?true:null),'CONTENT_CYCLE_RESULT_CHANGED','Whole application proof differs from its exact selected input and native handoffs.');
  if(operation.resultRef)invariant(operation.resultRef.fileId===`cycle-${operation.id}`&&operation.resultRef.hash===fingerprint(value)&&operation.resultRef.state===value.state,'CONTENT_CYCLE_RESULT_CHANGED','Native application points to another whole result.');
  if(operation.turn){invariant(value.invocationId===operation.turn.id&&fingerprint(value.nativeReceiptRef)===fingerprint(operation.turn.receiptRef),'CONTENT_CYCLE_RESULT_CHANGED','Whole application lost its current native reviewer stop proof.');await this.receipts.readReceipt(ref,operation);}
  else invariant(value.invocationId===null&&value.nativeReceiptRef===null,'CONTENT_CYCLE_RESULT_CHANGED','An absent reviewer cannot acquire another invocation proof.');
  if(value.state==='completed'){
   invariant(value.nativeChildrenTerminal===true&&value.handoffs.length>0&&value.handoffs.every(handoff=>handoff.native)&&value.reviewRef&&value.reviewInputRef,'CONTENT_CYCLE_RESULT_INVALID','Application completion requires all native children and its independent review.');
   const review=await this.reviews.readRecorded(ref,value.reviewRef);
   invariant(review.value.verdict==='pass'&&review.value.issues.length===0&&review.value.reviewerInvocationId===operation.turn?.id&&fingerprint(review.value.reviewerReceiptRef)===fingerprint(value.nativeReceiptRef)&&fingerprint(review.value.applicationReviewInputRef)===fingerprint(value.reviewInputRef)&&fingerprint(review.value.reviewedJobIds)===fingerprint(input.application.acceptedSetSnapshot.items.map(item=>item.job.id)),'CONTENT_CYCLE_RESULT_INVALID','Only the successful independent whole candidate review can confirm application.');
   const snapshot=await this.reviews.snapshots.readRecorded(ref,value.reviewInputRef);invariant(fingerprint(snapshot.value.candidates.map(candidate=>({handoffId:candidate.handoffId,native:candidate.native})))===fingerprint(value.handoffs.map(handoff=>({handoffId:handoff.handoffId,native:handoff.native}))),'CONTENT_CYCLE_RESULT_CHANGED','Whole result must cover every current native handoff.');
  }else invariant(value.reviewRef===null&&value.reviewInputRef===null,'CONTENT_CYCLE_RESULT_INVALID','Cancellation cannot declare an independently accepted application.');
  this.settled(ref,{checkLocalStopped});return value;
 }
 async read(ref,{required=false,checkLocalStopped=true}={}){
  const {operation}=await this.adapter.read(ref,{verifyRuntime:false}),file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,`cycle-${ref.ownerId}`,{section:'receipts'}),value=await new AtomicJsonStore({filePath:file}).read(null);
  invariant(value||!required&&!operation.resultRef,'CONTENT_CYCLE_RESULT_CHANGED','A missing whole application receipt retains its owner.');return value?this.validate(ref,operation,value,{checkLocalStopped}):null;
 }
 async publish(ref,{state,lease}){
  invariant(['completed','cancelled'].includes(state),'CONTENT_CYCLE_RESULT_INVALID','Unsupported application result.');
  const saved=await this.adapter.read(ref,{verifyRuntime:false});this.receipts.ownership(ref,saved.binding,lease);this.settled(ref);
  const file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,`cycle-${ref.ownerId}`,{section:'receipts'}),json=new AtomicJsonStore({filePath:file}),prior=await json.read(null);
  let review=null,children=null;
  if(!prior){
   invariant(isApplicationOperation(saved.operation)&&(state==='cancelled'?saved.operation.controlRequest==='cancel':saved.operation.status==='running'&&!saved.operation.controlRequest),'CONTENT_CONTROL_PENDING','Pending controls cannot be replaced by application completion.');
   children=await this.children.observe(ref);invariant(children.nativeOnly===true&&children.nativeChildrenStopped===true&&children.effectStopped===true&&!children.effectActive&&!children.unknown,'CONTENT_NATIVE_STOP_REQUIRED','Every native application effect needs actual stopped proof.');
   if(state==='cancelled'){
    const bound=saved.operation.handoffs?.filter(handoff=>handoff.native)||[];
    invariant(!bound.length||Array.isArray(children.children)&&bound.every(handoff=>children.children.some(child=>child.handoffId===handoff.handoffId&&child.runId===handoff.native.runId&&child.terminal===true)),'CONTENT_NATIVE_STOP_REQUIRED','Whole cancellation must await every bound native child STOP, not leave a resumable paused run.');
   }
   if(state==='completed'){
    invariant(children.nativeChildrenTerminal===true,'CONTENT_APPLICATION_CHILD_INCOMPLETE','A native step/turn/paused child is not a completed application.');
    const permit={validate:claims=>this.receipts.resources.validateDelegation({leaseId:lease.leaseId,generation:lease.generation,projectId:ref.projectId,parentOwnerType:ref.ownerType,parentOwnerId:ref.ownerId,claims})};
    review=await this.reviews.readCurrent(ref,{required:true,permit});invariant(review.value.verdict==='pass','CONTENT_CYCLE_RESULT_INVALID','Independent review still requires correction.');
   }
   this.settled(ref);
  }
  return this.store.withProject(ref.projectId,async records=>{
   this.receipts.ownership(ref,saved.binding,lease);this.settled(ref);const operation=await records.read('operations',ref.ownerId);let value=await json.read(null);
   if(!value){
    invariant(isApplicationOperation(operation)&&operation.inputHash===saved.operation.inputHash&&fingerprint(operation.handoffs||[])===fingerprint(saved.operation.handoffs||[])&&fingerprint(operation.turn||null)===fingerprint(saved.operation.turn||null)&&(state==='cancelled'?operation.controlRequest==='cancel':operation.status==='running'&&!operation.controlRequest)&&(await records.read('tasks',operation.taskId))?.currentOperationRef===operation.id,'CONTENT_CYCLE_RESULT_CHANGED','Whole application lost its exact stopped native head before publication.');
    value={schemaVersion:'ContentApplicationResult.v1',projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,inputHash:operation.inputHash,state,controlAction:state==='cancelled'?'cancel':null,acceptedSetRef:clone(saved.input.application.acceptedSetRef),acceptedSetHash:saved.input.application.acceptedSetHash,transferRef:clone(operation.applicationTransferRef||null),handoffs:clone(operation.handoffs||[]),invocationId:operation.turn?.id||null,nativeReceiptRef:clone(operation.turn?.receiptRef||null),reviewRef:review?clone(review.link):null,reviewInputRef:review?clone(review.value.applicationReviewInputRef):null,localEffectsStopped:true,nativeChildrenStopped:true,nativeChildrenTerminal:children.nativeChildrenTerminal===true,actualDisplayChecked:false,applied:state==='completed'?true:null};
    await this.validate(ref,operation,value);invariant(Buffer.byteLength(serialize(value))<=this.store.maxRecordBytes,'CONTENT_RECORD_TOO_LARGE','Whole application proof must contain bounded native references.');this.receipts.ownership(ref,saved.binding,lease);await json.write(value);
   }
   await this.validate(ref,operation,value);invariant(fingerprint(await json.read(null))===fingerprint(value),'CONTENT_CYCLE_RESULT_CHANGED','Whole application receipt must be read back before CAS.');this.receipts.ownership(ref,saved.binding,lease);
   if(!operation.resultRef)await records.save('operations',operation.id,{...recordData(operation),status:value.state,resultRef:{fileId:`cycle-${operation.id}`,hash:fingerprint(value),state:value.state}},operation.revision);
   return value;
  });
 }
 async observe(ref){try{const value=await this.read(ref);if(!value)return null;const {operation}=await this.adapter.read(ref,{verifyRuntime:false}),terminal=Boolean(operation.resultRef&&operation.status===value.state);return {effectStopped:true,effectActive:false,unknown:false,resumeSafe:!terminal,resumeRequired:!terminal,cycleTerminal:terminal};}catch(error){return {effectStopped:false,effectActive:false,unknown:true,resumeSafe:false,cycleTerminal:false,nativeError:error.code||'CONTENT_CYCLE_RESULT_FAILED'};}}
}
module.exports={ContentApplicationResults};
