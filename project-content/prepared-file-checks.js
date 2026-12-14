"use strict";
const {invariant}=require('../multi-project/errors'),{clone,hash,serialize,fingerprint}=require('./contracts'),{preparedFileInput}=require('./prepared-file-input');
// Route-independent descriptor. Only an actual guarded byte reader may promote
// binaryHashesVerified later; metadata/extension never proves codec or content.
function preparedFileCandidate(input,{jobId,assignmentId,description=''}){
 invariant(typeof description==='string'&&description.length<=2048,'CONTENT_PREPARED_FILE_INVALID','Connection purpose must be bounded text.');
 const selected=preparedFileInput(input,{jobId,assignmentId}),file={assignmentId,importRef:clone(selected.assignment.importRef),material:clone(selected.assignment.material),description};
 return {schemaVersion:'ContentPreparedFile.v1',contentHash:hash(Buffer.from(serialize(file))),file,checks:checkPreparedFile(selected.job,file)};
}
function checkPreparedFile(job,file){
 const material=file?.material,type=job?.kind==='existing'?job.material?.type:job?.destination?.type;
 invariant(require('./preparation-capability').filePreparationJob(job)&&['audio','video'].includes(type)&&material?.file?.type===type&&material.source?.method!=='link'&&material.asset?.hash===material.capture?.hash&&Number.isSafeInteger(material.asset?.byteLength)&&typeof file.description==='string'&&file.description.length<=2048,'CONTENT_PREPARED_FILE_INVALID','Media connection measurements require its exact owned destination.');
 const requirements=job.requirements||{};invariant(requirements&&typeof requirements==='object'&&!Array.isArray(requirements),'CONTENT_FILE_CONSTRAINT_INVALID','Media requirements cannot be silently discarded.');
 for(const kind of ['image','audio','video'])if(requirements[kind]!==undefined&&requirements[kind]!==null){invariant(typeof requirements[kind]==='object'&&!Array.isArray(requirements[kind]),'CONTENT_FILE_CONSTRAINT_INVALID','Media requirements must be native objects.');invariant(Object.keys(requirements[kind]).length===0,'CONTENT_FILE_CRITERION_UNAVAILABLE','Codec, duration and semantic media criteria require connected actual inspection; a byte hash is insufficient.',{kind});}
 invariant(!(job.instructions||[]).some(i=>i.mode==='literal'),'CONTENT_FILE_CRITERION_UNAVAILABLE','Literal binary replacement needs actual supplied replacement bytes, not a text descriptor.');
 return {measurements:{resourceType:type,bytes:material.asset.byteLength,descriptionCharacters:Array.from(file.description).length},issues:[],pending:[{kind:'owned-media-connection-purpose',requirements:clone(requirements),instructions:clone(job.instructions||[])},{kind:'actual-display',availableBeforeApplication:false}],mechanicalValid:true,binaryHashesVerified:false,formatValidated:false,semanticReviewed:false,mediaDecoded:false,actualDisplayChecked:false,accepted:false};
}
function validatePreparedFileCandidate(input,job,value){
 const selected=preparedFileInput(input,{jobId:job.id,assignmentId:value?.file?.assignmentId});
 invariant(fingerprint(value.file.importRef)===fingerprint(selected.assignment.importRef)&&fingerprint(value.file.material)===fingerprint(selected.assignment.material),'CONTENT_PREPARED_FILE_SOURCE_INVALID','Prepared media cannot change its frozen assigned native source.');
 const candidate=preparedFileCandidate(input,{jobId:job.id,assignmentId:value.file.assignmentId,description:value.file.description});
 invariant(value.schemaVersion===candidate.schemaVersion&&value.contentHash===candidate.contentHash&&fingerprint(value.file)===fingerprint(candidate.file)&&fingerprint(value.checks)===fingerprint({...candidate.checks,binaryHashesVerified:true}),'CONTENT_PREPARED_FILE_CHANGED','Owned media descriptor or verified measurements changed.');
 return candidate;
}
module.exports={preparedFileCandidate,checkPreparedFile,validatePreparedFileCandidate};
