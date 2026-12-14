'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {invariant}=require('../multi-project/errors');
const {fingerprint,serialize,recordData,clone}=require('./contracts');

function reviewValue(ref,operation,input,snapshot,receipt,inspections=[]){
 const output=receipt.result?.structuredOutput;
 invariant(receipt.role==='implementation-reviewer'&&receipt.native.nativeTerminalConfirmed===true&&receipt.native.status==='completed'&&fingerprint(receipt.reviewInputRef)===fingerprint(snapshot.link)&&['pass','revise'].includes(output?.verdict)&&typeof output.summary==='string'&&Array.isArray(output.issues)&&output.issues.every(issue=>typeof issue==='string'),'CONTENT_APPLICATION_REVIEW_RESULT_INVALID','Application review requires its own exact completed provider receipt and candidate input.');
 const mechanicalIssues=input.application.acceptedSetSnapshot.items.flatMap(item=>(item.prepared.checks?.pending||[]).filter(check=>check.kind==='actual-display'&&!inspections.some(observation=>observation.value.request.jobIds.includes(item.job.id))).map(()=>({jobId:item.job.id,code:'CONTENT_ACTUAL_DISPLAY_UNVERIFIED'})));
 const issues=[...output.issues.filter(issue=>issue.trim()),...mechanicalIssues.map(issue=>`${issue.jobId}: ${issue.code}`)];
 if(output.verdict==='revise'&&!issues.length)issues.push(output.summary.trim()||'Reviewer requested revision without identifying its remaining criterion.');
 return {schemaVersion:'ContentApplicationReview.v1',projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,inputHash:operation.inputHash,applicationReviewInputRef:clone(snapshot.link),reviewedJobIds:clone(snapshot.value.reviewedJobIds),reviewerInvocationId:operation.turn.id,reviewerReceiptRef:clone(operation.turn.receiptRef),sourceFingerprint:clone(snapshot.value.sourceFingerprint),modelVerdict:output.verdict,verdict:output.verdict==='pass'&&!issues.length?'pass':'revise',summary:output.summary,issues,mechanicalIssues,actualDisplayChecked:inspections.length>0,cycleComplete:false,...(inspections.length?{inspectionRefs:inspections.map(item=>clone(item.link))}:{})};
}

// The independent review is evidence for the current candidate only. It never
// accepts a new set, completes the parent or releases resources. A completed
// native executor, a model word 'pass', or a prior candidate cannot replace it.
class ContentApplicationReviewPublication {
 constructor({adapter,receipts,admission,snapshots}){Object.assign(this,{adapter,receipts,admission,snapshots});this.store=adapter.service.store;}
 settled(ref){invariant(!this.admission.snapshot().requests.some(request=>request.projectId===ref.projectId&&request.resourceParent?.parentOwnerType===ref.ownerType&&request.resourceParent?.parentOwnerId===ref.ownerId&&!['completed','error','stopped','paused'].includes(request.status)),'CONTENT_NATIVE_UNCONFIRMED','Unsettled parent model effects cannot publish an application verdict.');}
 async evidence(ref,{permit,signal=null}){
  const saved=await this.adapter.read(ref),{operation,binding,input}=saved;
  invariant(isApplicationOperation(operation)&&operation.status==='running'&&!operation.controlRequest&&!operation.resultRef&&operation.turn?.role==='implementation-reviewer'&&operation.turn.reviewInputRef,'CONTENT_APPLICATION_REVIEW_UNAVAILABLE','Application verdict needs its addressed independent native reviewer.');
  const guard=()=>{invariant(!signal?.aborted,'OPERATION_STOPPED','Application verdict publication stopped.');const owner=permit?.validate(binding.claims,{requiresModel:false});if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Verdict requires synchronous native guards.');}invariant(owner?.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId,'TARGET_MISMATCH','Verdict needs its exact full-cycle owner.');this.settled(ref);};
  guard();const snapshot=await this.snapshots.read(ref,{permit,signal,link:operation.turn.reviewInputRef,required:true}),receipt=await this.receipts.readReceipt(ref,operation);
  // Existing typography requirements explicitly require actual display. This
  // foundation has no renderer inspection receipt, so it cannot invent one
  // from a CSS value or a model assertion. The connected visual handler must
  // provide its native evidence before these rows can ever become pass.
  const inspections=await require('./application-inspection').readApplicationInspections({store:this.store,ref,operation,turn:operation.turn,snapshot});
  const value=reviewValue(ref,operation,input,snapshot,receipt,inspections);
  const link={fileId:`application-review-${fingerprint({reviewInputRef:snapshot.link,reviewerReceiptRef:operation.turn.receiptRef}).slice(7,47)}`,hash:fingerprint(value),reviewInputHash:snapshot.link.hash,reviewerInvocationId:operation.turn.id};
  guard();return {saved,snapshot,receipt,value,link,guard};
 }
 async publish(ref,args){
  const c=await this.evidence(ref,args);
  invariant(Buffer.byteLength(serialize(c.value))<=this.store.maxRecordBytes,'CONTENT_RECORD_TOO_LARGE','Application verdict must remain bounded native evidence.');
  const file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,c.link.fileId,{section:'receipts'}),json=new AtomicJsonStore({filePath:file}),prior=await json.read(null);
  invariant(!prior||fingerprint(prior)===c.link.hash,'CONTENT_APPLICATION_REVIEW_CHANGED','An independent application verdict cannot be rewritten.');c.guard();if(!prior)await json.write(c.value);
  invariant(fingerprint(await json.read(null))===c.link.hash,'CONTENT_APPLICATION_REVIEW_CHANGED','Application verdict must be read back before linking.');
  await this.snapshots.read(ref,{...args,link:c.snapshot.link,required:true});c.guard();
  await this.store.withProject(ref.projectId,async records=>{
   c.guard();const operation=await records.read('operations',ref.ownerId);
   invariant(operation.status==='running'&&!operation.controlRequest&&!operation.resultRef&&operation.turn?.id===c.saved.operation.turn.id&&fingerprint(operation.turn.receiptRef)===fingerprint(c.saved.operation.turn.receiptRef)&&fingerprint(operation.turn.reviewInputRef)===fingerprint(c.snapshot.link)&&fingerprint(operation.handoffs)===fingerprint(c.saved.operation.handoffs)&&(await records.read('tasks',operation.taskId))?.currentOperationRef===operation.id,'CONTENT_APPLICATION_REVIEW_CHANGED','Independent verdict lost its exact native head before CAS.');
   const known=operation.applicationReviewRefs?.find(link=>link.fileId===c.link.fileId);invariant(!known||fingerprint(known)===fingerprint(c.link),'CONTENT_APPLICATION_REVIEW_CHANGED','Native verdict link belongs to another reviewer.');
   if(!known)await records.save('operations',operation.id,{...recordData(operation),applicationReviewRefs:[...(operation.applicationReviewRefs||[]),c.link]},operation.revision);
  });
  return this.readCurrent(ref,{...args,required:true});
 }
 async readCurrent(ref,{required=false,...args}={}){
  const {operation}=await this.adapter.read(ref),link=operation.applicationReviewRefs?.find(item=>item.reviewerInvocationId===operation.turn?.id&&item.reviewInputHash===operation.turn?.reviewInputRef?.hash);
  if(!link){invariant(!required,'CONTENT_APPLICATION_REVIEW_UNAVAILABLE','No current independent application verdict.');return null;}
  const c=await this.evidence(ref,args),file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,link.fileId,{section:'receipts'}),value=await new AtomicJsonStore({filePath:file}).read(null);
  invariant(fingerprint(link)===fingerprint(c.link)&&value&&fingerprint(value)===link.hash&&fingerprint(value)===fingerprint(c.value),'CONTENT_APPLICATION_REVIEW_CHANGED','Independent verdict no longer matches its stopped reviewer and current candidate.');
  c.guard();return {value,link:clone(link)};
 }
 async readRecorded(ref,link){
  const {operation,input}=await this.adapter.read(ref,{verifyRuntime:false});invariant(isApplicationOperation(operation)&&operation.applicationReviewRefs?.some(item=>fingerprint(item)===fingerprint(link)),'CONTENT_APPLICATION_REVIEW_CHANGED','Recorded verdict is not owned by this application.');
  const file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,link.fileId,{section:'receipts'}),value=await new AtomicJsonStore({filePath:file}).read(null);
  invariant(value&&fingerprint(value)===link.hash&&value.reviewerInvocationId===link.reviewerInvocationId&&value.applicationReviewInputRef?.hash===link.reviewInputHash,'CONTENT_APPLICATION_REVIEW_CHANGED','Recorded verdict bytes differ from the native reference.');
  const snapshot=await this.snapshots.readRecorded(ref,value.applicationReviewInputRef),receiptFile=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,`turn-${value.reviewerInvocationId}`,{section:'receipts'}),raw=await new AtomicJsonStore({filePath:receiptFile}).read(null);
  invariant(raw&&fingerprint(raw)===value.reviewerReceiptRef?.hash,'CONTENT_APPLICATION_REVIEW_CHANGED','Recorded verdict lost its independent native receipt.');
  const turn={id:value.reviewerInvocationId,role:'implementation-reviewer',promptRef:input.roleAssignments['implementation-reviewer'].promptRef,threadId:raw.native?.threadId,turnId:raw.native?.turnId,receiptRef:value.reviewerReceiptRef,reviewInputRef:snapshot.link},receipt=await this.receipts.readReceipt(ref,operation,turn),inspections=await require('./application-inspection').readApplicationInspections({store:this.store,ref,operation,turn,snapshot}),expected=reviewValue(ref,{...operation,turn},input,snapshot,receipt,inspections);
  invariant(link.fileId===`application-review-${fingerprint({reviewInputRef:snapshot.link,reviewerReceiptRef:turn.receiptRef}).slice(7,47)}`&&fingerprint(expected)===link.hash,'CONTENT_APPLICATION_REVIEW_CHANGED','Recorded verdict differs from its exact reviewer and selected candidate.');
  return {value,link:clone(link)};
 }
}
module.exports={ContentApplicationReviewPublication};
