"use strict";
const known=new Set(['CAUSED_BY_CLEANUP','INCOMPLETE_CLEANUP','EVIDENCE_GAP','PREEXISTING','OUT_OF_SCOPE_OBSERVATION','SAFETY_BLOCK']);
const blocking=new Set(['CAUSED_BY_CLEANUP','INCOMPLETE_CLEANUP','EVIDENCE_GAP','SAFETY_BLOCK']);
const {createPathPolicy}=require('./path-policy');
function specificationCorresponds(spec,items,settings){
 if(!spec||!Array.isArray(spec.operations)||!Array.isArray(spec.allowedPaths))return false;
 const expected=items.flatMap(item=>item.operationType==='manifest-update'?(item.impact?.paths||[item.path]).map((relative,i)=>({path:relative,type:i===0?'manifest-update':'lockfile-refresh'})):[{path:item.path,type:item.operationType==='edit-required'?'edit':'delete',beforeHash:item.beforeHash}]);
 const allowed=[...new Set(items.flatMap(item=>item.impact?.paths||[item.path]))],policy=createPathPolicy(settings);
 if(JSON.stringify(spec.candidateRevisions)!==JSON.stringify(items.map(item=>`${item.candidateId}@${item.revision}`)))return false;
 if(spec.allowedPaths.length!==allowed.length||spec.allowedPaths.some(p=>!allowed.includes(p)||!policy.inScope(p)||policy.isProtected(p)))return false;
 if(spec.operations.length!==expected.length)return false;
 const remaining=[...expected];
 return spec.operations.every(op=>{
  const index=remaining.findIndex(e=>e.path===op?.path&&e.type===op.type),corresponding=remaining[index];
  if(!corresponding||!allowed.includes(op.path)||typeof op.beforeHash!=='string'||!/^sha256:[a-f0-9]{64}$/u.test(op.beforeHash)||(corresponding.beforeHash!==undefined&&op.beforeHash!==corresponding.beforeHash))return false;
  remaining.splice(index,1);return true;
 });
}
function verificationPassed(value){
 if(value?.verdict!=='PASS')return false;
 if(value.findings===undefined)return true;
 if(!Array.isArray(value.findings))return false;
 return value.findings.every(f=>f&&known.has(f.classification)&&!blocking.has(f.classification));
}
function specificationAccepted(spec,review){
 if(!review||typeof review!=='object'||Array.isArray(review))return false;
 if(review.verdict!==undefined&&review.verdict!=='PASS')return false;
 if(review.operations!==undefined&&!Array.isArray(review.operations))return false;
 const operations=review.operations||[],remaining=[...(spec.operations||[])];
 for(const op of operations){
  const relative=typeof op?.path==='string'?op.path.replace(/\\/gu,'/'):null;
  const index=remaining.findIndex(expected=>expected.path===relative&&expected.type===op.type);
  if(!relative||!spec.allowedPaths?.includes(relative)||index<0)return false;
  remaining.splice(index,1);
 }
 // Plain PASS reviews the host-owned spec. Legacy no-verdict replies must
 // contain the complete corresponding operations, rather than a summary alone.
 return review.verdict==='PASS'||(operations.length>0&&remaining.length===0);
}
module.exports={verificationPassed,specificationAccepted,specificationCorresponds};
