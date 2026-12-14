"use strict";
const {invariant}=require('../multi-project/errors'),{fingerprint}=require('./contracts');
function reviewJobIds(input,value){
 const all=input.preparation.jobs.map(job=>job.id),ids=value?.reviewJobIds||all;
 invariant(Array.isArray(ids)&&ids.length>0&&new Set(ids).size===ids.length&&ids.every(id=>all.includes(id))&&(fingerprint(ids)===fingerprint(all)||input.preparation.fixMode==='immediate'&&ids.length===1),'CONTENT_PREPARATION_REVIEW_CHANGED','Review must address the whole assigned bundle or one exact immediate job.');return ids;
}
function reviewVersion(inputHash,editorReceiptRef,links,reviewJobIds){return fingerprint({inputHash,editorReceiptRef,links,...(reviewJobIds?{reviewJobIds}:{})}).slice(7,47);}
module.exports={reviewJobIds,reviewVersion};
