'use strict';
const crypto=require('node:crypto');
const {invariant}=require('./errors');
const savedRevision=value=>'sha256:'+crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const savedFields=(value,keys)=>Object.fromEntries(keys.filter(key=>value?.[key]!==undefined).map(key=>[key,value[key]]));
// Small human text from an already bounded owner snapshot; no record/path I/O.
function savedBriefText(value,max=420){
 if(typeof value!=='string'||!value.trim())return null;
 const points=Array.from(value.trim());return {text:points.slice(0,max).join('')+(points.length>max?'…':''),truncated:points.length>max};
}
// Pure display pages of an already owner-validated bounded snapshot. This
// helper opens no paths and grants no identity, execution or acceptance rights.
function savedPage(values,target,revision){
 invariant(Array.isArray(values),'CENTER_PROVIDER_INVALID','Native saved list is invalid.');
 const limit=target.limit??30,cursor=target.cursor??null;
 invariant(Number.isSafeInteger(limit)&&limit>0&&limit<=100,'CENTER_READ_LIMIT','Invalid native display page size.');
 const scope=JSON.stringify([target.section,target.channel??null,target.list??null]);
 invariant(cursor===null||cursor&&typeof cursor==='object'&&cursor.revision===revision&&cursor.scope===scope&&Number.isSafeInteger(cursor.offset)&&cursor.offset>=0&&cursor.offset<values.length,'CENTER_READ_CHANGED','Native display page changed.');
 const offset=cursor?.offset??0;return {items:values.slice(offset,offset+limit),cursor:offset+limit<values.length?{revision,scope,offset:offset+limit}:null,total:values.length};
}
module.exports={savedRevision,savedFields,savedPage,savedBriefText};
