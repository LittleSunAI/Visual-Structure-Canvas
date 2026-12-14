"use strict";
const {invariant}=require('../multi-project/errors'),{clone}=require('./contracts'),{ContentPreparedArtifactRegistry}=require('./prepared-artifact-registry'),{inspectPreparedImageInput}=require('./prepared-image-input');
// Registered only for an exact frozen native image job with assigned owned bytes.
// Whole review, acceptance and preview validate the same typed artifact separately.
class ContentPreparedImageRegistry extends ContentPreparedArtifactRegistry{
 validateArgs(args){invariant(args&&typeof args.assignmentId==='string'&&Object.keys(args).every(key=>['jobId','assignmentId','replaceHash'].includes(key)),'CONTENT_PREPARED_IMAGE_INVALID','Choose an assigned image reference, never a filesystem path or binary payload.');}
 async candidate({saved,job,args,owner}){
  const selected=await inspectPreparedImageInput({input:saved.input,jobId:job.id,assignmentId:args.assignmentId,store:this.store,permit:this.permit,signal:this.signal,validate:owner}),image={assignmentId:args.assignmentId,importRef:clone(selected.assignment.importRef),material:clone(selected.assignment.material),container:selected.image.container,width:selected.image.width,height:selected.image.height};
  return {schemaVersion:'ContentPreparedImage.v1',contentHash:image.material.asset.hash,image,checks:{...require('./prepared-image-checks').checkPreparedImage(job,image),binaryHashesVerified:true}};
 }
}
module.exports={ContentPreparedImageRegistry};
