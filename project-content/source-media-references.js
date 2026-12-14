"use strict";
const {invariant}=require('../multi-project/errors'),{fingerprint,serialize}=require('./contracts'),{readSourceMediaInput}=require('./source-media-input');
// Source-free baseline descriptors, not model audio/video attachments. This is
// shared by selection, editor, review and acceptance without model file access.
async function sourceMediaReferences({input,sourceRoot,validate,signal=null,jobIds=null}){
 const results=[];for(const job of(input.preparation?.jobs||[]).filter(j=>j.kind==='existing'&&['audio','video'].includes(j.material?.type)&&(!jobIds||jobIds.includes(j.id))))results.push(await readSourceMediaInput({sourceRoot,input,jobId:job.id,validate,signal}));return results;
}
async function withSourceMediaReferences(capture,args){
 const sources=await sourceMediaReferences(args);if(!sources.length)return capture;
 const references=sources.map(value=>({...value,role:'existing-destination-baseline'})),redactedTexts=new Map(capture.snapshot.redactedTexts);redactedTexts.set('source-media-references.json',serialize(references));
 const index={...capture.index,sourceFingerprint:fingerprint({source:capture.index.sourceFingerprint,sourceMedia:references}).slice(7),sourceMediaReferences:references};
 return {index,snapshot:{...capture.snapshot,redactedTexts,readInputs:[...redactedTexts.keys()].map(path=>({path}))},verify:async()=>{await capture.verify();const current=await sourceMediaReferences(args);invariant(fingerprint(current)===fingerprint(sources),'CONTENT_SOURCE_MEDIA_CHANGED','Baseline media changed after snapshot capture.');return index.sourceFingerprint;}};
}
module.exports={sourceMediaReferences,withSourceMediaReferences};
