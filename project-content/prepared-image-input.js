"use strict";
const {invariant}=require('../multi-project/errors'),{safeId,clone,fingerprint}=require('./contracts');
// Source selection for a future addressed media host writer. This does not
// publish an artifact, accept a bundle or enable an unsupported worker route.
function preparedImageInput(input,{jobId,assignmentId}){
 safeId(jobId);safeId(assignmentId);const job=input.preparation?.jobs.find(job=>job.id===jobId),assignment=input.preparation?.importAssignments?.find(item=>item.id===assignmentId);
 invariant(require('./preparation-capability').imagePreparationJob(job),'CONTENT_PREPARED_IMAGE_JOB_INVALID','An image writer needs its frozen new-image or whole existing-image job.');
 if(job.kind==='existing')invariant(job.material.materialId===job.materialId&&/^sha256:[a-f0-9]{64}$/u.test(job.material.sourceVersion||'')&&job.material.source.hash===job.material.sourceVersion&&Object.keys(job.material.source.locator).length===1&&input.preparation.selection?.materials.some(material=>material.materialId===job.materialId&&fingerprint(material)===fingerprint(job.material)),'CONTENT_PREPARED_IMAGE_JOB_INVALID','An existing image destination must keep its exact frozen catalog source.');
 invariant(assignment&&job.importAssignmentIds?.includes(assignmentId)&&assignment.material?.file?.type==='image'&&require('./import-assignments').appliesToJob(assignment,job,input.preparation.groups||[]),'CONTENT_PREPARED_IMAGE_SOURCE_INVALID','Choose only an actual image assigned to this exact job.');
 const material=assignment.material,{asset,capture}=material;
 invariant(asset?.schemaVersion==='ContentOwnedMaterial.v1'&&capture?.schemaVersion==='ContentMaterialCapture.v1'&&asset.projectId===input.projectId&&capture.projectId===input.projectId&&asset.taskId===input.taskSnapshot.id&&capture.taskId===input.taskSnapshot.id&&asset.operationId===assignment.importRef.operationId&&capture.operationId===asset.operationId&&asset.inputHash===capture.inputHash&&asset.captureHash===fingerprint(capture)&&asset.hash===capture.hash&&asset.byteLength===capture.byteLength,'CONTENT_PREPARED_IMAGE_SOURCE_INVALID','Prepared image source lost its captured import identity.');
 return {job:clone(job),assignment:clone(assignment)};
}
async function inspectPreparedImageInput({input,jobId,assignmentId,store,permit,signal=null,validate=()=>{},inspectImage=undefined}){
 const selected=preparedImageInput(input,{jobId,assignmentId}),images=await require('./image-references').imageReferences({input:{...input,preparation:{...input.preparation,importAssignments:[selected.assignment]}},store,permit,signal,validate,jobIds:[jobId],...(inspectImage?{inspectImage}:{})}),image=images.find(image=>image.assignmentIds.includes(assignmentId));
 invariant(image&&image.hash===selected.assignment.material.asset.hash,'CONTENT_PREPARED_IMAGE_SOURCE_INVALID','Image selection needs verified owned bytes and actual bounded native pixels.');
 return {...selected,image};
}
async function verifyPreparedImageBytes({input,jobId,assignmentId,expectedImage,store,permit,signal=null,validate=()=>{}}){
 const selected=preparedImageInput(input,{jobId,assignmentId}),material=selected.assignment.material;
 invariant(fingerprint(expectedImage.importRef)===fingerprint(selected.assignment.importRef)&&fingerprint(expectedImage.material)===fingerprint(material),'CONTENT_PREPARED_IMAGE_SOURCE_INVALID','Prepared image cannot change its frozen owned reference.');
 // The immutable producer artifact attests its prior native decode. Re-read
 // actual bytes/hash and header bounds for consumers; do not spawn a renderer
 // on every queue reconciliation. Actual model input still uses native decode.
 const cache=new (require('./owned-material-cache').ContentOwnedMaterialCache)({store}),check=claims=>{invariant(!signal?.aborted,'OPERATION_STOPPED','Prepared image verification stopped.');const result=validate();invariant(!result||typeof result.then!=='function','CONTENT_IMPORT_GUARD_ASYNC','Owned image read needs synchronous guards.');return permit.validate(claims,{requiresModel:false});},bytes=await require('./owned-material-read').readOwnedBytes({cache,material,validate:check,maxBytes:32*1024*1024}),before=require('./image-preflight').imagePreflight(bytes);
 const exact=expectedImage.width===before.width&&expectedImage.height===before.height,oriented=before.container==='jpeg'&&expectedImage.width===before.height&&expectedImage.height===before.width;
 invariant(expectedImage.container===before.container&&(exact||oriented),'CONTENT_PREPARED_IMAGE_SOURCE_INVALID','Prepared decoded pixels differ from the exact owned image header.');
 return {image:{hash:material.asset.hash,container:before.container,width:expectedImage.width,height:expectedImage.height}};
}
module.exports={preparedImageInput,inspectPreparedImageInput,verifyPreparedImageBytes};
