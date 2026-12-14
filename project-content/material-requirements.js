"use strict";
const {invariant}=require('../multi-project/errors'),{clone,fingerprint,object,safeId}=require('./contracts');
const own=(o,k)=>o&&Object.hasOwn(o,k),dictionary=v=>v&&typeof v==='object'&&!Array.isArray(v);
const inherited=v=>v===undefined||v==='';
function overlay(base,patch){
  const out=clone(base||{});
  for(const [key,value]of Object.entries(patch||{})){
    invariant(!['__proto__','prototype','constructor'].includes(key),'CONTENT_REQUIREMENTS_INVALID','Requirement key is unsafe.');
    if(inherited(value))continue;
    if(value===null)delete out[key];else if(dictionary(value)){let inheritedBase=dictionary(out[key])?out[key]:{};if(key==='length'&&value.unit&&inheritedBase.unit&&value.unit!==inheritedBase.unit)inheritedBase={};const resolved=overlay(inheritedBase,value);if(Object.keys(resolved).length)out[key]=resolved;else delete out[key];}else out[key]=clone(value);
  }
  return out;
}
function peerRequirements(values,local={},prefix=''){
  const result={};
  for(const key of [...new Set(values.flatMap(v=>Object.keys(v)))].sort()){
    invariant(!['__proto__','prototype','constructor'].includes(key),'CONTENT_REQUIREMENTS_INVALID','Requirement key is unsafe.');
    const path=prefix?prefix+'.'+key:key,items=values.filter(v=>own(v,key)&&!inherited(v[key])).map(v=>v[key]);
    if(!items.length)continue;
    if(own(local,key)&&!inherited(local[key])&&!dictionary(local[key]))continue;
    if(items.every(dictionary)){result[key]=peerRequirements(items,dictionary(local[key])?local[key]:{},path);continue;}
    if(items.every(v=>fingerprint(v)===fingerprint(items[0]))){result[key]=clone(items[0]);continue;}
    if(/(?:^|\.)(style|structure|topic|visualRequirements)$/u.test(path)&&items.every(v=>typeof v==='string')){result[key]=[...new Set(items)].sort().join('; ');continue;}
    if(/(?:^|\.)length\.(min|max)$/u.test(path)&&items.every(Number.isSafeInteger)){result[key]=key==='min'?Math.max(...items):Math.min(...items);continue;}
    invariant(false,'CONTENT_REQUIREMENTS_CONFLICT',`Groups assign incompatible requirements at ${path}; use an explicit material override or clear.`);
  }
  return result;
}
function resolveMaterialRequirements(task,materialId){
  safeId(materialId);const local=own(task.materialRequirements,materialId)?task.materialRequirements[materialId]:{};
  object(local,'material requirements');
  const groups=task.groups.filter(g=>(g.materialIds||[]).includes(materialId)&&g.requirements).sort((a,b)=>a.id.localeCompare(b.id)).map(g=>object(g.requirements,'group requirements'));
  const peers=peerRequirements(groups,local),value=overlay(overlay(task.requirements,peers),local),text=value.text||value,length=text.length;
  if(length!==undefined&&length!==null)invariant(dictionary(length)&&['characters','words','paragraphs'].includes(length.unit)&&['min','max'].every(k=>length[k]===undefined||Number.isSafeInteger(length[k])&&length[k]>=0)&&(length.min===undefined||length.max===undefined||length.min<=length.max),'CONTENT_REQUIREMENTS_CONFLICT','Resolved length needs one explicit unit and coherent bounds.');
  return value;
}
function validateMaterialRequirements(value){object(value,'material requirements');for(const [id,requirements]of Object.entries(value)){safeId(id,'materialId');object(requirements,'material requirements');}}
module.exports={resolveMaterialRequirements,validateMaterialRequirements};
