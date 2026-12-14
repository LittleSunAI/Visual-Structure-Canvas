"use strict";
const {invariant}=require('../multi-project/errors'),{clone}=require('./contracts'),{preparedLinkInput,inspectPreparedLinkInput}=require('./prepared-link-input');
// Only source-addressed connection evidence enters the immutable model input.
// No HTTP dispatch, remote media, native image attachment or quality verdict.
async function linkReferences({input,store,permit,validate=()=>{},signal=null,jobIds=null}){
 const references=[];
 for(const assignment of (input.preparation?.importAssignments||[]).filter(a=>a.material?.source?.method==='link')){
  const jobs=input.preparation.jobs.filter(j=>j.importAssignmentIds?.includes(assignment.id)&&(!jobIds||jobIds.includes(j.id)));if(jobIds&&!jobs.length)continue;
  invariant(jobs.length,'CONTENT_PREPARED_LINK_SOURCE_INVALID','An external reference needs a frozen explicit destination, not an unassigned URL.');
  // Every destination must match this frozen assignment. Its native source
  // receipt is shared: read it once here, retaining all IO owner/stop guards.
  for(const job of jobs)preparedLinkInput(input,{jobId:job.id,assignmentId:assignment.id});
  const inspected=await inspectPreparedLinkInput({input,jobId:jobs[0].id,assignmentId:assignment.id,store,permit,validate,signal});
  const evidence=assignment.material.link.evidence;
  references.push({assignmentId:assignment.id,importRef:clone(assignment.importRef),scope:clone(assignment.scope),text:assignment.text||'',jobIds:jobs.map(job=>job.id),connection:{kind:'external-link',resourceType:assignment.material.file.type,url:assignment.material.source.url,finalUrl:evidence.finalUrl,sourceReceiptHash:inspected.sourceReceiptHash,availability:{status:evidence.status,checkedAt:evidence.checkedAt,contentType:evidence.contentType},downloaded:false,formatValidated:false,semanticReviewed:false,remoteMediaReviewed:false,actualDisplayChecked:false}});
 }
 return references;
}
module.exports={linkReferences};
