"use strict";
const path=require('node:path'),{invariant}=require('../multi-project/errors'),{physicalPath}=require('../multi-project/model-source-permissions'),{safeId,fingerprint}=require('./contracts'),{fingerprintMedia}=require('./media-fingerprint');
// Host-only baseline identity for addressed existing audio/video replacement.
// No staging, decoder, model capability, prepared artifact or source mutation.
async function readSourceMediaInput({sourceRoot,input,jobId,validate,signal=null,maxBytes=undefined}){
 safeId(jobId);invariant(path.isAbsolute(sourceRoot||'')&&typeof validate==='function','CONTENT_SOURCE_MEDIA_INVALID','Media baseline needs a trusted root and synchronous native reader.');
 const job=input.preparation?.jobs.find(j=>j.id===jobId),material=job?.material,selected=input.preparation?.selection?.materials.find(m=>m.materialId===job?.materialId);
 invariant(job?.kind==='existing'&&['audio','video'].includes(material?.type)&&material.materialId===job.materialId&&selected&&fingerprint(selected)===fingerprint(material)&&!job.scope&&material.source?.locator?.kind==='file'&&Object.keys(material.source.locator).length===1&&/^sha256:[a-f0-9]{64}$/u.test(material.sourceVersion||'')&&material.source.hash===material.sourceVersion&&Number.isSafeInteger(material.measurements?.bytes)&&material.measurements.bytes>=0,'CONTENT_SOURCE_MEDIA_INVALID','Only an exact frozen whole audio/video source can supply baseline identity.');
 const expectedId=`cm-${fingerprint({scopeKey:fingerprint(physicalPath(sourceRoot)),path:material.source.relativePath,locator:{kind:'file'},type:material.type}).slice(7,47)}`;
 invariant(material.materialId===expectedId,'CONTENT_SOURCE_MEDIA_INVALID','Baseline media belongs to another captured root or address.');
 const actual=await fingerprintMedia({sourceRoot,relativePath:material.source.relativePath,contentType:material.type,validate,signal,...(maxBytes!==undefined?{maxBytes}:{})});
 invariant(actual.hashAvailable===true,'CONTENT_SOURCE_MEDIA_UNAVAILABLE','Baseline bytes exceed the connected streaming verification bound; no codec/quality pass is available.');
 invariant('sha256:'+actual.sha256===material.sourceVersion&&actual.byteLength===material.measurements.bytes,'CONTENT_SOURCE_MEDIA_CHANGED','Actual media no longer matches its frozen catalog source.');
 return {jobId,materialId:material.materialId,sourceVersion:material.sourceVersion,hash:material.sourceVersion,byteLength:actual.byteLength,resourceType:material.type,binaryHashesVerified:true,formatValidated:false,semanticReviewed:false,mediaDecoded:false,actualDisplayChecked:false};
}
module.exports={readSourceMediaInput};
