"use strict";
const {invariant}=require('../multi-project/errors'),{preparedFileInput,inspectPreparedFileInput}=require('./prepared-file-input'),{importReadClaims}=require('./import-assignments'),{ownedMetadataPermit}=require('./owned-material-permit');
// Every consumer rechecks actual owned bytes and native provenance. This grants
// neither audio/video decoding nor model input nor source application.
async function verifyPreparedFileAccess({adapter,receipts,ref,saved,job,value,validate=()=>{},permit=null,signal=null}){
 const selected=preparedFileInput(saved.input,{jobId:job.id,assignmentId:value.file.assignmentId}),args={input:saved.input,jobId:job.id,assignmentId:value.file.assignmentId,store:adapter.service.store,signal};
 await validate();if(permit){const result=await inspectPreparedFileInput({...args,permit});await validate();return result;}
 invariant(receipts?.admission&&typeof adapter.contextForProject==='function','CONTENT_PREPARED_FILE_IO_REQUIRED','Owned media needs native admission for its exact bytes and source receipts.');
 const metadata=new(require('./metadata-access').ContentMetadataAccess)({admission:receipts.admission,contextForProject:adapter.contextForProject}),context=await metadata.captureContext(ref.projectId),claims=importReadClaims((await adapter.service.store.locations(ref.projectId)).root,[selected.assignment.importRef],{materials:true});
 return metadata.run(context,claims,async(check,{lease})=>{await check();await validate();const result=await inspectPreparedFileInput({...args,permit:ownedMetadataPermit({admission:receipts.admission,lease,projectId:ref.projectId})});await check();await validate();return result;},null,{signal});
}
module.exports={verifyPreparedFileAccess};
