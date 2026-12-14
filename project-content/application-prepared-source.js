'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const {invariant}=require('../multi-project/errors');
const {fingerprint}=require('./contracts');
const {validateApplicationInput}=require('./application-input');
const {applicationReadClaims}=require('./application-read-claims');

// Reuse the accepted preparation's native frozen assignments, never live draft
// instructions. Native source results and owned bytes are read again under the
// current application owner; historical network availability is not refreshed.
async function verifyApplicationPreparedSource({adapter,ref,jobId,permit,signal=null}){
 const {operation,input,binding}=await adapter.read(ref),application=input.application,store=adapter.service.store;
 invariant(isApplicationOperation(operation)&&operation.status==='running'&&operation.executionStarted===true&&!operation.controlRequest&&!operation.resultRef,'CONTENT_APPLICATION_NOT_READY','Media verification requires an admitted active application.');
 validateApplicationInput(application,{projectId:ref.projectId,taskId:operation.taskId});
 const accepted=application.acceptedSetSnapshot,item=accepted.items.find(item=>item.job.id===jobId),root=(await store.locations(ref.projectId)).root,claims=applicationReadClaims(application,root,{projectId:ref.projectId,taskId:operation.taskId}).filter(claim=>operation.type!=='prepare-and-apply'||claim.resourceRoot!==require('../multi-project/model-source-permissions').physicalPath(require('./contracts').recordPath(root,'accepted',application.acceptedSetRef.id)));
 invariant(item&&item.prepared.schemaVersion!=='ContentPreparedText.v1','CONTENT_APPLICATION_SOURCE_INVALID','Use a selected accepted media source.');
 const check=()=>{
  invariant(!signal?.aborted,'OPERATION_STOPPED','Application media verification stopped.');
  const owner=permit.validate(binding.claims,{requiresModel:false});
  if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Application media verification needs synchronous native guards.');}
  invariant(owner?.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId,'TARGET_MISMATCH','Media verification needs its exact current application owner.');
  permit.validate(claims,{requiresModel:false});
 };
 check();const oldInput=await store.read(ref.projectId,'inputs',accepted.sourceOperationId);check();
 invariant(oldInput&&fingerprint(oldInput)===accepted.inputHash&&fingerprint(oldInput.preparation)===accepted.preparationHash&&oldInput.projectId===ref.projectId&&oldInput.taskSnapshot.id===operation.taskId&&fingerprint(oldInput.preparation.jobs.find(job=>job.id===jobId))===fingerprint(item.job),'CONTENT_APPLICATION_SOURCE_INVALID','Accepted media lost its exact native preparation input.');
 const value=item.prepared,source=value.image||value.file||value.link,link=accepted.proofs.wholeResult.preparedRefs.find(link=>link.jobId===jobId);
 require('./prepared-artifact-validation').validatePreparedArtifact({value,link,job:item.job,projectId:ref.projectId,taskId:operation.taskId,operationId:accepted.sourceOperationId,inputHash:accepted.inputHash,input:oldInput});
 let result;
 const args={input:oldInput,jobId,assignmentId:source.assignmentId,store,permit,signal,validate:check};
 if(value.schemaVersion==='ContentPreparedFile.v1')result=await require('./prepared-file-input').inspectPreparedFileInput(args);
 else if(value.schemaVersion==='ContentPreparedLink.v1')result=await require('./prepared-link-input').inspectPreparedLinkInput(args);
 else{
  const selected=require('./prepared-image-input').preparedImageInput(oldInput,{jobId,assignmentId:source.assignmentId});
  // Membership was validated against the immutable preparation above. This
  // read-only source probe uses task scope only to avoid rereading mutable
  // draft new-destination/group records; no assignment is saved or widened.
  const assignments=await require('./import-assignments').captureImportAssignments({records:{read:(kind,id)=>store.read(ref.projectId,kind,id)},store,projectId:ref.projectId,task:oldInput.taskSnapshot,assignments:[{id:selected.assignment.id,importRef:selected.assignment.importRef,scope:{kind:'task'}}],assertArtifactRead:()=>check()});
  invariant(fingerprint(assignments[0].material)===fingerprint(source.material),'CONTENT_APPLICATION_SOURCE_INVALID','Accepted image differs from its exact native whole source.');
  result=await require('./prepared-image-input').verifyPreparedImageBytes({...args,expectedImage:source});
 }
 check();invariant(fingerprint(await store.read(ref.projectId,'inputs',accepted.sourceOperationId))===fingerprint(oldInput),'CONTENT_APPLICATION_SOURCE_INVALID','Frozen preparation changed during media verification.');
 const live=await adapter.read(ref);invariant(isApplicationOperation(live.operation)&&live.operation.status==='running'&&live.operation.executionStarted===true&&!live.operation.controlRequest&&!live.operation.resultRef&&live.operation.inputHash===operation.inputHash&&fingerprint(live.input.application)===fingerprint(application),'CONTENT_APPLICATION_NOT_READY','Application stopped or changed during media verification.');check();return result;
}
module.exports={verifyApplicationPreparedSource};
