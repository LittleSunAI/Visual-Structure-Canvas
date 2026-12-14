"use strict";
const {AtomicJsonStore}=require("../multi-project/atomic-json-store"),{invariant}=require("../multi-project/errors");
const {safeId,fingerprint,serialize,recordData}=require("./contracts");
// Addressed editor artifacts only. This does not run preparation/review or
// publish an accepted set. Native full-cycle owner and exact call remain needed.
class ContentPreparedArtifactRegistry{
 constructor({adapter,ref,permit,validateCall,signal=null}){invariant(adapter&&ref&&permit&&typeof validateCall==="function","CONTENT_PREPARATION_BOUNDARY_REQUIRED","Preparation needs its native owner and call guard.");Object.assign(this,{adapter,ref,permit,validateCall,signal});this.store=adapter.service.store;this.pending=new Set();this.closed=false;}
 async waitForIdle(){while(this.pending.size)await Promise.allSettled([...this.pending]);}
 get activeCallCount(){return this.pending.size;}
 close(){this.closed=true;return this.waitForIdle();}
 write(args,call){const pending=this.publish(args,call).finally(()=>this.pending.delete(pending));this.pending.add(pending);return pending;}
 async publish(args,call){
  this.validateArgs(args);safeId(args.jobId);
  const {ref}=this,saved=await this.adapter.read(ref),{operation,input,binding}=saved,job=input.preparation?.jobs.find(value=>value.id===args.jobId);
  invariant(job&&input.preparation.schemaVersion==="ContentPreparationInput.v1","CONTENT_PREPARED_JOB_MISSING","The editor cannot invent another assignment or destination.");
  const owner=()=>{invariant(!this.closed&&!this.signal?.aborted,"OPERATION_STOPPED","Preparation artifact IO stopped.");const lease=this.permit.validate(binding.claims.filter(c=>["project-content-runtime","project-content-artifacts"].includes(c.namespace)),{requiresModel:false});invariant(lease.projectId===ref.projectId&&lease.ownerType===ref.ownerType&&lease.ownerId===ref.ownerId,"TARGET_MISMATCH","Prepared text belongs to another full owner.");};
  const current=op=>invariant(["prepare","prepare-and-apply"].includes(op?.type)&&op.status==="running"&&!op.controlRequest&&!op.resultRef&&op.inputHash===operation.inputHash&&op.turn?.id===operation.turn?.id&&op.turn?.role==="editor"&&op.turn.startRequested&&op.turn.threadId&&op.turn.turnId&&!op.turn.receiptRef,"CONTENT_TURN_TARGET_MISMATCH","Only this acknowledged editor invocation may write its prepared text.");
  const check=async()=>{owner();await this.validateCall(call);const live=await this.adapter.read(ref);current(live.operation);invariant((await this.store.read(ref.projectId,"tasks",operation.taskId))?.currentOperationRef===operation.id,"CONTENT_ROLE_NOT_RUNNING","Prepared text belongs to an obsolete task head.");owner();};
  await check();const candidate=await this.candidate({saved,job,args,call,check,owner}),{checks,contentHash}=candidate;await check();
  invariant(Object.keys(candidate).every(key=>["schemaVersion","contentHash","content","checks","image","link","file"].includes(key)),"CONTENT_PREPARED_ARTIFACT_CHANGED","Trusted payload cannot replace native publication identity.");
  const verified=(value,link,{samePayload=true}={})=>{
   const {artifactHash,...body}=value||{};
   invariant(value&&fingerprint(value)===link.hash&&artifactHash===fingerprint(body)&&value.schemaVersion===candidate.schemaVersion&&value.projectId===ref.projectId&&value.taskId===operation.taskId&&value.operationId===operation.id&&value.inputHash===operation.inputHash&&value.jobId===job.id&&value.jobHash===fingerprint(job)&&value.contentHash===contentHash&&(!samePayload||fingerprint(Object.fromEntries(Object.keys(candidate).map(key=>[key,value[key]])))===fingerprint(candidate))&&value.accepted===false&&value.applied===false,"CONTENT_PREPARED_ARTIFACT_CHANGED","Existing prepared artifact is missing, corrupt or belongs to another input.");
  };
  const result=await this.store.withProject(ref.projectId,async records=>{
   owner();const op=await records.read("operations",operation.id);current(op);invariant((await records.read("tasks",op.taskId))?.currentOperationRef===op.id,"CONTENT_ROLE_NOT_RUNNING","Preparation lost its current task.");
   const head=op.preparedRefs?.find(value=>value.jobId===job.id);
   if(head?.contentHash===contentHash){
    const file=await this.store.operationArtifactPath(ref.projectId,op.id,head.fileId),value=await new AtomicJsonStore({filePath:file}).read(null);verified(value,head,{samePayload:false});
    if(fingerprint(Object.fromEntries(Object.keys(candidate).map(key=>[key,value[key]])))===fingerprint(candidate)){
     invariant(args.replaceHash===undefined||args.replaceHash===head.hash||args.replaceHash===value.previousRef?.hash,"CONTENT_PREPARED_REVISION_CHANGED","A retry cannot adopt another correction's predecessor.");return {value,link:head};
    }
    // Same pixels with a different assigned source are a provenance correction,
    // never a replay. Text candidate payload stays solely its exact bytes/checks.
   }
   invariant(head?args.replaceHash===head.hash:args.replaceHash===undefined,"CONTENT_PREPARED_REVISION_CHANGED","Correction must address the previous prepared version; another job cannot be overwritten.");
   // The predecessor distinguishes returning to an earlier text from replaying
   // its old version. File-before-link ACK loss keeps this same address.
   const fileId=`prepared-${fingerprint({jobId:job.id,contentHash,previousHash:args.replaceHash||null,...(candidate.schemaVersion==='ContentPreparedText.v1'?{}:{payloadHash:fingerprint(candidate)})}).slice(7,47)}`,file=await this.store.operationArtifactPath(ref.projectId,op.id,fileId),json=new AtomicJsonStore({filePath:file}),old=await json.read(null);
   const body={schemaVersion:candidate.schemaVersion,projectId:ref.projectId,taskId:op.taskId,operationId:op.id,inputHash:op.inputHash,jobId:job.id,jobHash:fingerprint(job),nativeTurnId:op.turn.id,previousRef:head||null,...candidate,accepted:false,applied:false},value=old||{...body,artifactHash:fingerprint(body)};
   invariant(!old||fingerprint(old)===fingerprint({...body,artifactHash:fingerprint(body)}),"CONTENT_PREPARED_ARTIFACT_CHANGED","Immutable correction artifact cannot change provenance.");invariant(Buffer.byteLength(serialize(value))<=this.store.maxRecordBytes,"CONTENT_RECORD_TOO_LARGE","Prepared text needs bounded artifact chunks.");
   owner();await this.store.operationArtifactPath(ref.projectId,op.id,fileId);if(!old)await json.write(value);
   const link={jobId:job.id,fileId,hash:fingerprint(value),contentHash};owner();await records.save("operations",op.id,{...recordData(op),preparedRefs:[...(op.preparedRefs||[]).filter(value=>value.jobId!==job.id),link]},op.revision);return {value,link};
  });
  await check();const file=await this.store.operationArtifactPath(ref.projectId,operation.id,result.link.fileId);verified(await new AtomicJsonStore({filePath:file}).read(null),result.link);
  return {jobId:job.id,receiptRef:{fileId:result.link.fileId,hash:result.link.hash},contentHash,checks,accepted:false,applied:false};
 }
}
module.exports={ContentPreparedArtifactRegistry};
