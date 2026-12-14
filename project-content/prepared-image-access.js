"use strict";
const {invariant}=require('../multi-project/errors'),{preparedImageInput,verifyPreparedImageBytes}=require('./prepared-image-input'),{cacheClaim}=require('./owned-material-cache'),{ownedMetadataPermit}=require('./owned-material-permit');
// Same native parent permit during work; after terminal, the same broker admits
// a short exact cached-material read. No model slot or new execution engine.
async function verifyPreparedImageAccess({adapter,receipts,ref,saved,job,value,validate=()=>{},permit=null,signal=null}){
 const selected=preparedImageInput(saved.input,{jobId:job.id,assignmentId:value.image.assignmentId}),args={input:saved.input,jobId:job.id,assignmentId:value.image.assignmentId,expectedImage:value.image,store:adapter.service.store,signal};
 await validate();if(permit){const result=await verifyPreparedImageBytes({...args,permit});await validate();return result;}
 invariant(receipts?.admission&&typeof adapter.contextForProject==='function','CONTENT_PREPARED_IMAGE_IO_REQUIRED','Prepared image consumer needs its native admission/runtime context.');
 const metadata=new (require('./metadata-access').ContentMetadataAccess)({admission:receipts.admission,contextForProject:adapter.contextForProject}),context=await metadata.captureContext(ref.projectId);
 return metadata.run(context,[cacheClaim(selected.assignment.material.capture.cacheRoot,'read')],async(check,{lease})=>{await check();await validate();const result=await verifyPreparedImageBytes({...args,permit:ownedMetadataPermit({admission:receipts.admission,lease,projectId:ref.projectId})});await check();await validate();return result;});
}
module.exports={verifyPreparedImageAccess};
