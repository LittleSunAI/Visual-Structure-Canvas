"use strict";
const {invariant}=require('../multi-project/errors'),{fingerprint,hash}=require('./contracts'),{checkPreparedText}=require('./text-material-checks'),{checkPreparedImage}=require('./prepared-image-checks');
// Exact immutable metadata checks. A media consumer additionally needs guarded
// actual owned-byte verification; this helper grants no filesystem capability.
function validatePreparedArtifact({value,link,job,projectId,taskId,operationId,inputHash,input=null}){
 const {artifactHash,...body}=value||{};
 invariant(value&&link.jobId===job.id&&fingerprint(value)===link.hash&&artifactHash===fingerprint(body)&&value.projectId===projectId&&value.taskId===taskId&&value.operationId===operationId&&value.inputHash===inputHash&&value.jobId===job.id&&value.jobHash===fingerprint(job)&&value.contentHash===link.contentHash&&value.accepted===false&&value.applied===false,'CONTENT_PREPARED_ARTIFACT_CHANGED','Prepared artifact lost its exact native identity or immutable payload.');
 if(value.schemaVersion==='ContentPreparedText.v1'){
  invariant(typeof value.content==='string'&&hash(Buffer.from(value.content))===link.contentHash&&fingerprint(value.checks)===fingerprint(checkPreparedText(job,value.content)),'CONTENT_PREPARED_ARTIFACT_CHANGED','Prepared text bytes or measurements changed.');
 }else if(value.schemaVersion==='ContentPreparedImage.v1'){
  const image=value.image,material=image?.material,{asset,capture}=material||{};
  invariant(asset?.schemaVersion==='ContentOwnedMaterial.v1'&&capture?.schemaVersion==='ContentMaterialCapture.v1'&&/^sha256:[a-f0-9]{64}$/u.test(asset.hash||'')&&/^sha256:[a-f0-9]{64}$/u.test(asset.inputHash||'')&&asset.projectId===projectId&&capture.projectId===projectId&&asset.taskId===taskId&&capture.taskId===taskId&&asset.operationId===image.importRef?.operationId&&capture.operationId===asset.operationId&&asset.inputHash===capture.inputHash&&asset.captureHash===fingerprint(capture)&&asset.hash===capture.hash&&asset.byteLength===capture.byteLength&&asset.fileId===`asset-${asset.hash.slice(7)}`&&asset.hash===link.contentHash&&material.file?.type==='image'&&job.importAssignmentIds?.includes(image.assignmentId)&&fingerprint(value.checks)===fingerprint({...checkPreparedImage(job,image),binaryHashesVerified:true}),'CONTENT_PREPARED_ARTIFACT_CHANGED','Prepared image needs exact owned native import provenance and measurements.');
  if(input){const selected=require('./prepared-image-input').preparedImageInput(input,{jobId:job.id,assignmentId:image.assignmentId});invariant(fingerprint(selected.assignment.importRef)===fingerprint(image.importRef)&&fingerprint(selected.assignment.material)===fingerprint(material),'CONTENT_PREPARED_ARTIFACT_CHANGED','Image cannot change its frozen assigned source.');}
 }else if(value.schemaVersion==='ContentPreparedLink.v1'){
  invariant(input&&!Object.hasOwn(value,'content')&&!Object.hasOwn(value,'image'),'CONTENT_PREPARED_ARTIFACT_CHANGED','A connection requires its frozen source assignment and cannot impersonate text or decoded image bytes.');
  require('./prepared-link-checks').validatePreparedLinkCandidate(input,job,value);
 }else if(value.schemaVersion==='ContentPreparedFile.v1'){
  invariant(input&&!Object.hasOwn(value,'content')&&!Object.hasOwn(value,'image')&&!Object.hasOwn(value,'link'),'CONTENT_PREPARED_ARTIFACT_CHANGED','An owned media connection requires its frozen assignment and cannot impersonate text, pixels or an external link.');
  require('./prepared-file-checks').validatePreparedFileCandidate(input,job,value);
 }else invariant(false,'CONTENT_PREPARED_ARTIFACT_CHANGED','Unsupported prepared artifact type cannot enter review or acceptance.');
 return value;
}
module.exports={validatePreparedArtifact};
