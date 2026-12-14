"use strict";
const {invariant}=require('../multi-project/errors');
function imagePreparationJob(job){return job?.kind==='new'&&job.destination?.type==='image'||job?.kind==='existing'&&job.material?.type==='image'&&!job.scope&&job.material.source?.locator?.kind==='file';}
function filePreparationJob(job){return job?.kind==='new'&&['audio','video'].includes(job.destination?.type)||job?.kind==='existing'&&['audio','video'].includes(job.material?.type)&&!job.scope&&job.material.source?.locator?.kind==='file';}
function assertPreparationJob(job,assignments=[],groups=[]){
 if(filePreparationJob(job)){
  invariant(assignments.some(a=>require('./import-assignments').appliesToJob(a,job,groups)),'CONTENT_PREPARATION_MEDIA_UNAVAILABLE','Audio/video preparation needs an actual assigned owned replacement; generation and semantic decoding are unavailable.');return;
 }
 if(imagePreparationJob(job)){
  const assigned=assignments.filter(a=>require('./import-assignments').appliesToJob(a,job,groups));
  invariant(assigned.length>0,'CONTENT_PREPARATION_MEDIA_UNAVAILABLE','Image preparation needs an actual assigned owned image; download/generation are not connected.');
  const format=job.requirements?.image?.format;
  invariant(format===undefined||['png','jpeg','jpg','webp'].includes(format),'CONTENT_IMAGE_FORMAT_UNSUPPORTED','Requested image format has no connected handler.');
  return;
 }
 require('./text-material-checks').assertTextPreparation(job);
}
function assertPreparationInput(input){
 const imports=input.preparation.importAssignments||[],groups=input.preparation.groups||[],links=imports.filter(a=>a.material?.source?.method==='link');
 for(const assignment of links)invariant(input.preparation.jobs.some(job=>job.importAssignmentIds?.includes(assignment.id)&&require('./import-assignments').appliesToJob(assignment,job,groups)),'CONTENT_PREPARED_LINK_JOB_INVALID','An external connection needs a frozen explicit new destination; availability alone cannot create material work.');
 for(const job of input.preparation.jobs){
  const assignedLinks=links.filter(a=>job.importAssignmentIds?.includes(a.id)&&require('./import-assignments').appliesToJob(a,job,groups));
  if(assignedLinks.length){for(const a of assignedLinks)require('./prepared-link-checks').preparedLinkCandidate(input,{jobId:job.id,assignmentId:a.id});continue;}
  const files=imports.filter(a=>a.material?.source?.method!=='link'&&['audio','video'].includes(a.material?.file?.type)&&job.importAssignmentIds?.includes(a.id)&&require('./import-assignments').appliesToJob(a,job,groups));
  if(files.length){for(const a of files)require('./prepared-file-checks').preparedFileCandidate(input,{jobId:job.id,assignmentId:a.id});continue;}
  assertPreparationJob(job,input.preparation.importAssignments||[],input.preparation.groups||[]);
  if(filePreparationJob(job))invariant(false,'CONTENT_PREPARATION_MEDIA_UNAVAILABLE','A captured audio/video job needs a matching assigned owned audio/video file; another imported type cannot replace it.');
  if(imagePreparationJob(job)){
   const assignments=(input.preparation.importAssignments||[]).filter(a=>job.importAssignmentIds?.includes(a.id)&&a.material?.file?.type==='image');
   invariant(assignments.length>0,'CONTENT_PREPARATION_MEDIA_UNAVAILABLE','An image description or a text import cannot replace an actual assigned image.');
   for(const a of assignments)require('./prepared-image-input').preparedImageInput(input,{jobId:job.id,assignmentId:a.id});
  }
 }
}
module.exports={imagePreparationJob,filePreparationJob,assertPreparationJob,assertPreparationInput};
