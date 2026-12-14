"use strict";
const {invariant}=require('../multi-project/errors'),{clone,fingerprint,hash,serialize}=require('./contracts'),{preparedLinkInput}=require('./prepared-link-input');
// A prepared connection descriptor is its own data type. Hashes certify this
// descriptor and the observed source receipt, never remote media bytes/pixels.
function preparedLinkCandidate(input,{jobId,assignmentId,description=''}){
 invariant(typeof description==='string'&&description.length<=2048,'CONTENT_PREPARED_LINK_INVALID','Connection description must be bounded text, not markup or a filesystem address.');
 const selected=preparedLinkInput(input,{jobId,assignmentId}),material=selected.assignment.material;
 const link={assignmentId,importRef:clone(selected.assignment.importRef),material:clone(material),description},checks=checkPreparedLink(selected.job,link);
 return {schemaVersion:'ContentPreparedLink.v1',contentHash:hash(Buffer.from(serialize(link))),link,checks};
}
function checkPreparedLink(job,link){
 const material=link?.material,evidence=material?.link?.evidence;
 invariant(job?.kind==='new'&&['text','image','audio','video'].includes(job.destination?.type)&&material?.file?.type===job.destination.type&&material.source?.method==='link'&&typeof link.description==='string'&&link.description.length<=2048&&!Object.hasOwn(material,'asset')&&!Object.hasOwn(material,'capture')&&!Object.hasOwn(material.file,'sourcePath'),'CONTENT_PREPARED_LINK_INVALID','Connection checks cannot claim an owned text or media asset.');
 require('./received-link-reader').validateLinkEvidence({url:material.source.url,type:material.file.type},evidence);
 const requirements=job.requirements||{};
 invariant(requirements&&typeof requirements==='object'&&!Array.isArray(requirements),'CONTENT_LINK_CONSTRAINT_INVALID','Connection requirements must be a native requirement object.');
 // Pixel/codec/music/video criteria need real corresponding media inspection.
 // Refuse them as unavailable, rather than issuing a fake pass or retrying an
 // editor forever to change an inaccessible remote resource.
 for(const kind of ['image','audio','video'])if(requirements[kind]!==undefined&&requirements[kind]!==null){invariant(typeof requirements[kind]==='object'&&!Array.isArray(requirements[kind]),'CONTENT_LINK_CONSTRAINT_INVALID','Media requirements cannot be silently discarded.');if(Object.keys(requirements[kind]).length)invariant(false,'CONTENT_LINK_CRITERION_UNAVAILABLE','Remote media quality/format criteria need supported actual inspection; HEAD proves availability only.',{kind});}
 return {measurements:{resourceType:material.file.type,descriptionCharacters:Array.from(link.description).length,availabilityStatus:evidence.status,availabilityCheckedAt:evidence.checkedAt},issues:[],pending:[{kind:'external-connection-purpose',requirements:clone(requirements),instructions:clone(job.instructions||[])},{kind:'actual-display',availableBeforeApplication:false}],mechanicalValid:true,downloaded:false,formatValidated:false,semanticReviewed:false,remoteMediaReviewed:false,actualDisplayChecked:false,accepted:false};
}
function validatePreparedLinkCandidate(input,job,value){
 const selected=preparedLinkInput(input,{jobId:job.id,assignmentId:value?.link?.assignmentId});
 invariant(fingerprint(value.link.importRef)===fingerprint(selected.assignment.importRef)&&fingerprint(value.link.material)===fingerprint(selected.assignment.material),'CONTENT_PREPARED_LINK_SOURCE_INVALID','Prepared connection lost its frozen native source.');
 const candidate=preparedLinkCandidate(input,{jobId:job.id,assignmentId:value.link.assignmentId,description:value.link.description});invariant(value.schemaVersion===candidate.schemaVersion&&value.contentHash===candidate.contentHash&&fingerprint(value.link)===fingerprint(candidate.link)&&fingerprint(value.checks)===fingerprint(candidate.checks),'CONTENT_PREPARED_LINK_CHANGED','Connection descriptor hash or checks changed.');return candidate;
}
module.exports={preparedLinkCandidate,checkPreparedLink,validatePreparedLinkCandidate};
