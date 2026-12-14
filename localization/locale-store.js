'use strict';
const fs=require('node:fs'),path=require('node:path');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {validatePreference,localeError}=require('./locale-contract');
function readBoundedPreference(file){const fd=fs.openSync(file,'r');try{if(!fs.fstatSync(fd).isFile())throw localeError('LOCALE_PREFERENCE_INVALID','Preference source is not a file.');const bytes=Buffer.alloc(4097);let length=0;while(length<bytes.length){const n=fs.readSync(fd,bytes,length,bytes.length-length,null);if(!n)break;length+=n;}return bytes.subarray(0,length);}finally{fs.closeSync(fd);}}
class LocaleStore{
 constructor({dataRoot,writer,readFile=readBoundedPreference,clock=()=>new Date().toISOString()}={}){
  if(!dataRoot||!path.isAbsolute(dataRoot))throw new TypeError('Existing absolute Canvas data root required.');
  this.filePath=path.join(dataRoot,'preferences','interface-locale.v1.json');this.writer=writer||new AtomicJsonStore({filePath:this.filePath});this.clock=clock;this.readFile=readFile;this.diagnostic=null;this.writeBlocked=false;
 }
 load(){
  try{
   const bytes=this.readFile(this.filePath);if(bytes.length>4096)throw localeError('LOCALE_PREFERENCE_LIMIT','Locale preference is too large.');
   const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
   if(value?.schemaVersion>1){this.writeBlocked=true;throw localeError('LOCALE_NEWER_SCHEMA','Locale preference belongs to a newer version.');}
   return validatePreference(value);
  }catch(error){if(error.code!=='ENOENT')this.diagnostic={code:error.code||'LOCALE_PREFERENCE_INVALID'};return {schemaVersion:1,revision:0,interfaceLocale:error.code==='ENOENT'?'en':'ru',updatedAt:this.clock()};}
 }
 async write(value){if(this.writeBlocked)throw localeError('LOCALE_NEWER_SCHEMA','Do not overwrite newer locale preferences.');return this.writer.write(validatePreference(value));}
}
module.exports={LocaleStore};
