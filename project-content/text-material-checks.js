"use strict";
const {invariant}=require("../multi-project/errors"),{hash,clone}=require("./contracts");
function textMeasurements(content){
 invariant(typeof content==="string","CONTENT_PREPARED_TEXT_INVALID","Prepared content must be text.");
 return {bytes:Buffer.byteLength(content),characters:Array.from(content).length,words:(content.match(/\S+/gu)||[]).length,paragraphs:content.trim()?content.trim().split(/(?:\r?\n)[ \t]*(?:\r?\n)+/u).filter(value=>value.trim()).length:0};
}
// Mechanical checks cannot replace independent semantic or visual review.
function assertTextPreparation(job){
 const type=job.kind==='existing'?job.material?.type:job.destination?.type;
 invariant(type===undefined||type==='text','CONTENT_PREPARATION_MEDIA_UNAVAILABLE','Text preparation cannot produce a binary media artifact; its native media handler is not connected.');
}
function checkPreparedText(job,content){
 assertTextPreparation(job);
 const measures=textMeasurements(content),requirements=job.requirements?.text||job.requirements||{},issues=[],pending=[];
 const range=requirements.length;
 if(range!==undefined&&range!==null){
  invariant(range&&["characters","words","paragraphs"].includes(range.unit)&&["min","max"].every(key=>range[key]===undefined||Number.isSafeInteger(range[key])&&range[key]>=0)&&(range.min===undefined||range.max===undefined||range.min<=range.max),"CONTENT_LENGTH_CONSTRAINT_INVALID","Length uses an explicit supported unit and coherent optional bounds.");
  const actual=measures[range.unit];if(range.min!==undefined&&actual<range.min||range.max!==undefined&&actual>range.max)issues.push({code:"CONTENT_LENGTH_MISMATCH",expected:clone(range),actual});
 }
 const fragmentTarget=scope=>scope?.kind==='fragment'&&job.scope?.kind==='fragment'&&job.materialId===scope.materialId&&scope.sourceVersion===job.material?.sourceVersion&&fingerprintTarget(scope)===fingerprintTarget(job.scope);
 const literal=job.instructions.filter(wish=>wish.mode==="literal"&&(wish.scope.kind!=="fragment"||fragmentTarget(wish.scope)));
 if(literal.length){
  const values=new Set(literal.map(w=>w.text));if(values.size>1)issues.push({code:"CONTENT_LITERAL_CONFLICT",instructionIds:literal.map(w=>w.id)});
  else if(content!==literal[0].text)issues.push({code:"CONTENT_LITERAL_MISMATCH",instructionIds:literal.map(w=>w.id),expectedHash:hash(Buffer.from(literal[0].text)),actualHash:hash(Buffer.from(content))});
 }
 for(const wish of job.instructions.filter(w=>w.mode==="literal"&&w.scope.kind==="fragment"&&!fragmentTarget(w.scope))){issues.push({code:'CONTENT_LITERAL_ADDRESS_UNVERIFIED',instructionIds:[wish.id]});pending.push({kind:"literal-fragment-address",instructionId:wish.id,scope:clone(wish.scope)});}
 for(const key of ["language","style","structure","theme"])if(requirements[key]!==undefined&&requirements[key]!==null&&requirements[key]!=="")pending.push({kind:key,expected:clone(requirements[key])});
 if(requirements.typography&&Object.keys(requirements.typography).length)pending.push({kind:"actual-display",expected:clone(requirements.typography),availableBeforeApplication:false});
 return {measurements:measures,issues,pending,mechanicalValid:issues.length===0,semanticReviewed:false,actualDisplayChecked:false,accepted:false};
}
module.exports={textMeasurements,checkPreparedText,assertTextPreparation};
function fingerprintTarget(scope){return require('./contracts').fingerprint({materialId:scope.materialId,sourceVersion:scope.sourceVersion,quote:scope.quote,locator:scope.locator});}
