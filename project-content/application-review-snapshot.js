'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {invariant}=require('../multi-project/errors');
const {fingerprint,clone,serialize,recordData}=require('./contracts');
const {readApplicationTransferArtifacts}=require('./application-transfer-snapshot');
const {withMetadataObservation}=require('./metadata-access');

// References for the independent post-application reviewer, not a copy of the
// native candidate, its phases, or a completion receipt. Native admission and
// effect observation remain authoritative; a child terminal alone is not pass.
class ContentApplicationReviewSnapshot {
 constructor({adapter,workflowLinks,children,fingerprintProvider}) {
  invariant(typeof fingerprintProvider==='function'&&children&&workflowLinks,'CONTENT_APPLICATION_REVIEW_UNAVAILABLE','Review needs trusted native source and effect providers.');
  Object.assign(this,{adapter,workflowLinks,children,fingerprintProvider});
  this.store=adapter.service.store;
 }
 async context(ref,permit,signal) {
  const saved=await this.adapter.read(ref),{operation,input,binding}=saved;
  const guard=()=>{
   invariant(!signal?.aborted,'OPERATION_STOPPED','Application review stopped.');
   const owner=permit?.validate(binding.claims,{requiresModel:false});
   if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Review requires synchronous native guards.');}
   invariant(owner?.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId,'TARGET_MISMATCH','Review needs its exact full-cycle owner.');
  };
  invariant(isApplicationOperation(operation)&&operation.status==='running'&&operation.executionStarted===true&&!operation.controlRequest&&!operation.resultRef,'CONTENT_APPLICATION_REVIEW_UNAVAILABLE','Only the active application can prepare its independent review.');
  guard();
  const transfer=await readApplicationTransferArtifacts({adapter:this.adapter,ref,permit,signal});
  // Candidate validation observes current native effects without publishing
  // another stop checkpoint or waking its own common queue. Exact READ
  // admission and SDK/OS proof remain mandatory; unknown stays held.
  const proof=await withMetadataObservation(()=>this.children.observe(ref));
  invariant(proof.nativeOnly===true&&proof.nativeChildrenTerminal===true&&proof.nativeChildrenStopped===true&&proof.effectStopped===true&&!proof.effectActive&&!proof.unknown&&operation.handoffs?.length>0,'CONTENT_APPLICATION_CHILD_INCOMPLETE','All linked native effects must be terminal and stopped before post-review.');
  const candidates=[];
  for(const handoff of operation.handoffs){
   invariant(handoff.native,'CONTENT_PARENT_UNCONFIRMED','A pending native binding cannot enter review.');
   const run=await this.workflowLinks.readRun(ref.projectId,handoff.native.runId);
   invariant(run?.status==='COMPLETED'&&run.candidateRef&&Number.isSafeInteger(run.candidateRef.revision)&&run.candidateRef.revision>=0&&typeof run.candidateRef.fingerprint==='string'&&run.candidateRef.fingerprint.trim(),'CONTENT_APPLICATION_CHILD_INCOMPLETE','Review needs the actual completed native candidate, not a turn, cancellation or executor assertion.');
   await this.workflowLinks.resolveRunParent(run);
   candidates.push({handoffId:handoff.handoffId,native:clone(handoff.native),candidateRef:clone(run.candidateRef)});
  }
  const identity={projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,inputHash:operation.inputHash,applicationHash:fingerprint(input.application),transferRef:clone(transfer.ref),candidates,...(this.inspectionAvailable?{displayInspection:'isolated-dom-v1'}:{})};
  const live=async()=>{
   guard();const current=await this.adapter.read(ref);
   invariant(current.operation.status==='running'&&!current.operation.controlRequest&&!current.operation.resultRef&&current.operation.inputHash===operation.inputHash&&fingerprint(current.operation.handoffs)===fingerprint(operation.handoffs),'CONTENT_APPLICATION_REVIEW_CHANGED','Application changed during candidate inspection.');
   const effects=await withMetadataObservation(()=>this.children.observe(ref));
   invariant(effects.nativeChildrenTerminal===true&&effects.nativeChildrenStopped===true&&!effects.effectActive&&!effects.unknown,'CONTENT_APPLICATION_CHILD_INCOMPLETE','Native effects ceased being fully stopped.');
   for(const candidate of candidates){const run=await this.workflowLinks.readRun(ref.projectId,candidate.native.runId);invariant(run?.status==='COMPLETED'&&fingerprint(run.candidateRef)===fingerprint(candidate.candidateRef),'CONTENT_APPLICATION_REVIEW_CHANGED','Native candidate changed during independent review.');await this.workflowLinks.resolveRunParent(run);}
   guard();return current;
  };
  const source=async()=>{
   await live();const actual=await this.fingerprintProvider(ref.projectId,binding,signal);await live();
   invariant(actual&&typeof actual.rootHash==='string'&&actual.rootHash===candidates.at(-1).candidateRef.fingerprint,'CONTENT_APPLICATION_CANDIDATE_CHANGED','Actual source no longer matches the completed native candidate.');
   // Native fingerprint projection only. No paths, exclusions or hashes are
   // inferred from the model's statement that application is complete.
   return clone(actual);
  };
  await live();return {saved,transfer,identity,guard,live,source};
 }
 async publish(ref,{permit,signal=null}) {
  const c=await this.context(ref,permit,signal),sourceFingerprint=await c.source();
  const value={schemaVersion:'ContentApplicationReviewInput.v1',...c.identity,sourceFingerprint,reviewedJobIds:c.transfer.value.materials.map(item=>item.jobId),verdict:null,sourceApplied:false,cycleComplete:false};
  const link={fileId:`application-review-input-${fingerprint(value).slice(7,47)}`,hash:fingerprint(value)};
  invariant(Buffer.byteLength(serialize(value))<=this.store.maxRecordBytes,'CONTENT_RECORD_TOO_LARGE','Post-review input must remain bounded references.');
  const file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,link.fileId,{section:'receipts'}),json=new AtomicJsonStore({filePath:file}),prior=await json.read(null);
  invariant(!prior||fingerprint(prior)===link.hash,'CONTENT_APPLICATION_REVIEW_CHANGED','Immutable post-review input is corrupt.');
  c.guard();if(!prior)await json.write(value);
  invariant(fingerprint(await json.read(null))===link.hash,'CONTENT_APPLICATION_REVIEW_CHANGED','Post-review bytes must be read back before CAS.');
  invariant(fingerprint(await c.source())===fingerprint(sourceFingerprint),'CONTENT_APPLICATION_CANDIDATE_CHANGED','Source changed while publishing review input.');
  await this.store.withProject(ref.projectId,async records=>{
   c.guard();const operation=await records.read('operations',ref.ownerId);
   invariant(operation.status==='running'&&!operation.controlRequest&&!operation.resultRef&&operation.inputHash===c.identity.inputHash&&fingerprint(operation.handoffs)===fingerprint(c.saved.operation.handoffs)&&(await records.read('tasks',operation.taskId))?.currentOperationRef===operation.id,'CONTENT_APPLICATION_REVIEW_CHANGED','Post-review lost its exact native head before CAS.');
   const known=operation.applicationReviewInputRefs?.find(item=>item.fileId===link.fileId);
   invariant(!known||fingerprint(known)===fingerprint(link),'CONTENT_APPLICATION_REVIEW_CHANGED','Post-review reference differs from its published bytes.');
   if(!known)await records.save('operations',operation.id,{...recordData(operation),applicationReviewInputRefs:[...(operation.applicationReviewInputRefs||[]),link]},operation.revision);
  });
  return this.read(ref,{permit,signal,link,required:true});
 }
 async read(ref,{permit,signal=null,link=null,required=false,verifySource=true}={}) {
  const saved=await this.adapter.read(ref),selected=link||saved.operation.applicationReviewInputRefs?.at(-1);
  if(!selected){invariant(!required,'CONTENT_APPLICATION_REVIEW_UNAVAILABLE','No published post-review input.');return null;}
  invariant(saved.operation.applicationReviewInputRefs?.some(item=>fingerprint(item)===fingerprint(selected)),'CONTENT_APPLICATION_REVIEW_CHANGED','Post-review input is not linked to this operation.');
  const file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,selected.fileId,{section:'receipts'}),value=await new AtomicJsonStore({filePath:file}).read(null),c=await this.context(ref,permit,signal);
  const expected={schemaVersion:'ContentApplicationReviewInput.v1',...c.identity,sourceFingerprint:value?.sourceFingerprint,reviewedJobIds:c.transfer.value.materials.map(item=>item.jobId),verdict:null,sourceApplied:false,cycleComplete:false};
  invariant(value&&fingerprint(value)===selected.hash&&selected.fileId===`application-review-input-${selected.hash.slice(7,47)}`&&fingerprint(value)===fingerprint(expected)&&typeof value.sourceFingerprint?.rootHash==='string'&&value.sourceFingerprint.rootHash===c.identity.candidates.at(-1).candidateRef.fingerprint,'CONTENT_APPLICATION_REVIEW_CHANGED','Post-review input belongs to different bytes, input or native candidates.');
  if(verifySource)invariant(fingerprint(await c.source())===fingerprint(value.sourceFingerprint),'CONTENT_APPLICATION_CANDIDATE_CHANGED','Current source differs from the independent review input.');
  await c.live();return {value,link:clone(selected),path:file,transfer:c.transfer};
 }
 async readRecorded(ref,link){
  const saved=await this.adapter.read(ref,{verifyRuntime:false}),{operation,input}=saved;
  invariant(isApplicationOperation(operation)&&operation.applicationReviewInputRefs?.some(item=>fingerprint(item)===fingerprint(link)),'CONTENT_APPLICATION_REVIEW_CHANGED','Recorded review input is not owned by this application.');
  const file=await this.store.operationArtifactPath(ref.projectId,ref.ownerId,link.fileId,{section:'receipts'}),value=await new AtomicJsonStore({filePath:file}).read(null);
  invariant(value&&fingerprint(value)===link.hash&&link.fileId===`application-review-input-${link.hash.slice(7,47)}`&&value.schemaVersion==='ContentApplicationReviewInput.v1'&&value.projectId===ref.projectId&&value.taskId===operation.taskId&&value.operationId===operation.id&&value.inputHash===operation.inputHash&&value.applicationHash===fingerprint(input.application)&&fingerprint(value.transferRef)===fingerprint(operation.applicationTransferRef)&&fingerprint(value.reviewedJobIds)===fingerprint(input.application.acceptedSetSnapshot.items.map(item=>item.job.id))&&value.verdict===null&&value.sourceApplied===false&&value.cycleComplete===false&&value.candidates?.length>0,'CONTENT_APPLICATION_REVIEW_CHANGED','Recorded review input differs from its immutable selected application.');
  for(const [index,candidate]of value.candidates.entries()){
   const handoff=operation.handoffs?.[index];invariant(handoff?.handoffId===candidate.handoffId&&fingerprint(handoff.native)===fingerprint(candidate.native),'CONTENT_APPLICATION_REVIEW_CHANGED','Recorded candidate lost its ordered immutable handoff.');
   const run=await this.workflowLinks.readRun(ref.projectId,candidate.native.runId);invariant(run?.status==='COMPLETED'&&fingerprint(run.candidateRef)===fingerprint(candidate.candidateRef),'CONTENT_APPLICATION_REVIEW_CHANGED','Recorded review lost its completed native candidate.');await this.workflowLinks.resolveRunParent(run);
  }
  invariant(typeof value.sourceFingerprint?.rootHash==='string'&&value.sourceFingerprint.rootHash===value.candidates.at(-1).candidateRef.fingerprint,'CONTENT_APPLICATION_REVIEW_CHANGED','Recorded source evidence differs from its native candidate.');
  // Historical evidence deliberately does not read current product bytes or
  // grant new model/source access. Later user edits cannot rewrite old checks.
  return {value,link:clone(link),path:file};
 }
 async readPinned(ref,{permit,signal=null,link}){
  // The current model already crossed the full native/source start gate.
  // Host reads recheck its immutable candidate and full owner; they neither
  // publish a verdict nor replace the fresh effects/source checks at finish.
  const check=async()=>{
   invariant(!signal?.aborted,'OPERATION_STOPPED','Application reviewer read stopped.');
   const saved=await this.adapter.read(ref),owner=permit?.validate(saved.binding.claims,{requiresModel:false});
   if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Pinned read requires synchronous native guards.');}
   invariant(owner&&owner.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId,'TARGET_MISMATCH','Pinned review needs its exact full-cycle owner.');
   const operation=saved.operation;
   invariant(isApplicationOperation(operation)&&operation.status==='running'&&!operation.controlRequest&&!operation.resultRef&&fingerprint(operation.turn?.reviewInputRef||null)===fingerprint(link),'CONTENT_APPLICATION_REVIEW_CHANGED','Pinned read lost its current reviewer input.');
   return saved;
  };
  const saved=await check(),recorded=await this.readRecorded(ref,link),transfer=await readApplicationTransferArtifacts({adapter:this.adapter,ref,permit,signal}),current=await check();
  invariant(recorded.value.candidates.length===saved.operation.handoffs.length&&fingerprint(current.operation.handoffs)===fingerprint(saved.operation.handoffs)&&fingerprint(transfer.ref)===fingerprint(recorded.value.transferRef),'CONTENT_APPLICATION_REVIEW_CHANGED','Pinned candidate or selected transfer changed during read.');
  return {...recorded,transfer};
 }
}
function validateApplicationReviewContext(saved,review) {
 invariant(isApplicationOperation(saved.operation)&&saved.operation.status==='running'&&!saved.operation.controlRequest&&!saved.operation.resultRef&&review?.value?.schemaVersion==='ContentApplicationReviewInput.v1'&&review.value.projectId===saved.operation.projectId&&review.value.operationId===saved.operation.id&&review.value.taskId===saved.operation.taskId&&review.value.inputHash===saved.operation.inputHash&&review.value.applicationHash===fingerprint(saved.input.application)&&fingerprint(review.value)===review.link?.hash&&saved.operation.applicationReviewInputRefs?.some(link=>fingerprint(link)===fingerprint(review.link)),'CONTENT_APPLICATION_REVIEW_CHANGED','Reviewer requires its exact native post-application input.');
}
module.exports={ContentApplicationReviewSnapshot,validateApplicationReviewContext};
