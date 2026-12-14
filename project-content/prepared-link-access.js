"use strict";
const {invariant}=require('../multi-project/errors'),{preparedLinkInput,inspectPreparedLinkInput}=require('./prepared-link-input'),{importReadClaims}=require('./import-assignments'),{ownedMetadataPermit}=require('./owned-material-permit');
// Native source receipt IO only. HEAD availability remains historical evidence,
// not current media bytes/quality or an external player/network capability.
async function verifyPreparedLinkAccess({adapter,receipts,ref,saved,job,value,validate=()=>{},permit=null,signal=null}){
 const selected=preparedLinkInput(saved.input,{jobId:job.id,assignmentId:value.link.assignmentId}),args={input:saved.input,jobId:job.id,assignmentId:value.link.assignmentId,store:adapter.service.store,signal};
 await validate();if(permit){const result=await inspectPreparedLinkInput({...args,permit});await validate();return result;}
 invariant(receipts?.admission&&typeof adapter.contextForProject==='function','CONTENT_PREPARED_LINK_IO_REQUIRED','Connection consumer needs exact native source receipt admission.');
 const metadata=new (require('./metadata-access').ContentMetadataAccess)({admission:receipts.admission,contextForProject:adapter.contextForProject}),context=await metadata.captureContext(ref.projectId),claims=importReadClaims((await adapter.service.store.locations(ref.projectId)).root,[selected.assignment.importRef],{materials:false});
 return metadata.run(context,claims,async(check,{lease})=>{await check();await validate();const result=await inspectPreparedLinkInput({...args,permit:ownedMetadataPermit({admission:receipts.admission,lease,projectId:ref.projectId})});await check();await validate();return result;},null,{signal});
}
module.exports={verifyPreparedLinkAccess};
