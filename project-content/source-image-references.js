"use strict";
const {invariant}=require('../multi-project/errors'),{fingerprint,serialize}=require('./contracts'),{readSourceImage}=require('./source-image-input');
// Host-only source reads. Models receive these pixels only after private native
// staging, never live project paths or a widened model permission profile.
async function sourceImageReferences({input,sourceRoot,validate,signal=null,jobIds=null,inspectImage=undefined}){
 const jobs=(input.preparation?.jobs||[]).filter(job=>job.kind==='existing'&&job.material?.type==='image'&&(!jobIds||jobIds.includes(job.id))),results=[];
 for(const job of jobs){const image=await readSourceImage({sourceRoot,input,jobId:job.id,validate,signal,...(inspectImage?{inspectImage}:{})});results.push({hash:image.hash,materialId:image.materialId,sourceVersion:image.sourceVersion,container:image.container,width:image.width,height:image.height,sourceJobIds:[job.id],assignmentIds:[],attachment:{name:'baseline-'+image.hash.slice(7)+(image.container==='jpeg'?'.jpg':'.'+image.container),size:image.bytes.length}});}
 return results;
}
async function withSourceImageReferences(capture,args){
 const images=await sourceImageReferences(args);if(!images.length)return capture;
 const references=images.map(image=>({jobId:image.sourceJobIds[0],materialId:image.materialId,sourceVersion:image.sourceVersion,hash:image.hash,name:image.attachment.name,container:image.container,width:image.width,height:image.height,bytes:image.attachment.size,role:'existing-destination-baseline',semanticReviewed:false})),redactedTexts=new Map(capture.snapshot.redactedTexts);redactedTexts.set('source-image-references.json',serialize(references));
 const index={...capture.index,sourceFingerprint:fingerprint({source:capture.index.sourceFingerprint,sourceImages:references}).slice(7),sourceImageReferences:references};
 return {index,snapshot:{...capture.snapshot,redactedTexts,readInputs:[...redactedTexts.keys()].map(path=>({path}))},verify:async()=>{await capture.verify();const current=await sourceImageReferences(args);invariant(fingerprint(current)===fingerprint(images),'CONTENT_SOURCE_IMAGE_CHANGED','Baseline image inputs changed after snapshot capture.');return index.sourceFingerprint;}};
}
module.exports={sourceImageReferences,withSourceImageReferences};
