"use strict";
const {invariant}=require('../multi-project/errors'),{clone}=require('./contracts'),{preparedFileInput,inspectPreparedFileInput}=require('./prepared-file-input');
// Bounded connection metadata only: actual bytes are checked by the host, never
// attached as decoded audio/video or falsely described as model-inspected media.
async function fileReferences({input,store,permit,validate=()=>{},signal=null,jobIds=null}){
 const references=[];
 for(const assignment of(input.preparation?.importAssignments||[]).filter(a=>a.material?.source?.method!=='link'&&['audio','video'].includes(a.material?.file?.type))){
  const jobs=input.preparation.jobs.filter(j=>j.importAssignmentIds?.includes(assignment.id)&&(!jobIds||jobIds.includes(j.id)));if(jobIds&&!jobs.length)continue;
  invariant(jobs.length,'CONTENT_PREPARED_FILE_SOURCE_INVALID','An owned media reference needs an explicit frozen destination.');
  for(const job of jobs)preparedFileInput(input,{jobId:job.id,assignmentId:assignment.id});
  const inspected=await inspectPreparedFileInput({input,jobId:jobs[0].id,assignmentId:assignment.id,store,permit,validate,signal});
  references.push({assignmentId:assignment.id,importRef:clone(assignment.importRef),scope:clone(assignment.scope),text:assignment.text||'',jobIds:jobs.map(job=>job.id),connection:{kind:'owned-media-file',resourceType:assignment.material.file.type,hash:inspected.connection.hash,byteLength:inspected.connection.byteLength,binaryHashesVerified:true,formatValidated:false,semanticReviewed:false,mediaDecoded:false,actualDisplayChecked:false}});
 }
 return references;
}
module.exports={fileReferences};
