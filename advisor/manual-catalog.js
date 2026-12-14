'use strict';

const fs=require('node:fs');
const files=require('node:fs/promises');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {readBoundedBuffer}=require('../multi-project/bounded-file-read');

const DEFAULT_ROOT=path.resolve(__dirname,'../locales/assistant-manual');
const {LOCALES}=require('../localization/instruction-catalog');
const CARD_IDS=Object.freeze([
 'index','common','assistant','voice','time','model-api','native-api','control-center','ui-design',
 'idea-architect','smart-memory','project-check','project-autotests','project-logging',
 'experimental-testing','project-cleanup','project-content','ordinary-chat','code-map',
 'implementation-map','project-workflow'
]);
const MANUAL_IDS=new Set(CARD_IDS.filter(id=>id!=='index'));
const MAX_DOCUMENT_BYTES=128*1024;
const MAX_INDEX_BYTES=24*1024;
const VERSION=/^manual-[a-f0-9]{64}$/u;
const SHA=/^[a-f0-9]{64}$/u;
const ROOT_FIELDS=['schemaVersion','resources'];
const decode=bytes=>new TextDecoder('utf-8',{fatal:true}).decode(bytes);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const exact=(value,keys)=>Boolean(value&&typeof value==='object'&&!Array.isArray(value)&&
 Object.keys(value).sort().join('\0')===[...keys].sort().join('\0'));
const fail=()=>Object.assign(new Error('The saved Assistant manual revision is unavailable or invalid.'),{code:'ADVISOR_MANUAL_CHANGED'});

function readSync(file,maxBytes){
 let descriptor;
 try{
  descriptor=fs.openSync(file,'r');
  const stat=fs.fstatSync(descriptor);
  if(!stat.isFile()||stat.size>maxBytes)throw fail();
  const bytes=Buffer.alloc(maxBytes+1);
  let length=0;
  while(length<bytes.length){
   const count=fs.readSync(descriptor,bytes,length,bytes.length-length,null);
   if(!count)break;
   length+=count;
  }
  if(length>maxBytes)throw fail();
  return bytes.subarray(0,length);
 }finally{
  if(descriptor!==undefined)fs.closeSync(descriptor);
 }
}

function nativeRelative(id){
 if(!CARD_IDS.includes(id))throw fail();
 return id==='index'?'CANVAS-ENCYCLOPEDIA-RU.md':'encyclopedia/'+id+'.md';
}

function verifyManifest(bytes,version){
 if(!VERSION.test(version)||version!=='manual-'+hash(bytes)||bytes.length>MAX_INDEX_BYTES)throw fail();
 let data;
 try{data=JSON.parse(decode(bytes));}catch{throw fail();}
 if(!exact(data,ROOT_FIELDS)||data.schemaVersion!==1||!exact(data.resources,CARD_IDS))throw fail();
 for(const id of CARD_IDS){
  const entry=data.resources[id];
  if(!exact(entry,['source',...LOCALES])||Object.values(entry).some(value=>typeof value!=='string'||!SHA.test(value)))throw fail();
 }
 return data.resources;
}

async function readFile(file,maxBytes){
 let handle;
 try{
  handle=await files.open(file,'r');
  const stat=await handle.stat();
  if(!stat.isFile()||stat.size>maxBytes)throw fail();
  return await readBoundedBuffer(handle,{maxBytes});
 }catch{throw fail();}
 finally{await handle?.close();}
}

// Consult the current pointer only when capturing a new owner. Existing
// owners address their immutable manifest and the exact bytes of one card.
function currentManualVersion(root=DEFAULT_ROOT){
 const file=path.join(root,'current.json');
 let bytes;
 try{bytes=readSync(file,256);}catch(error){if(error.code==='ENOENT')return null;throw fail();}
 let value;
 if(bytes.length>256)throw fail();
 try{value=JSON.parse(decode(bytes));}catch{throw fail();}
 if(!exact(value,['version'])||typeof value.version!=='string'||!VERSION.test(value.version))throw fail();
 return value.version;
}

function verifyResources(root=DEFAULT_ROOT){
 const current=currentManualVersion(root);
 if(!current)return {current:null,versions:0,documents:0};
 const manifestFiles=resourceFiles(root).filter(file=>file.endsWith('/manifest.json'));
 let documents=0;
 for(const file of manifestFiles){
  const version=file.split('/')[0],manifest=verifyManifest(readSync(path.join(root,file),MAX_INDEX_BYTES),version);
  for(const locale of LOCALES)for(const id of CARD_IDS){
   const bytes=readSync(path.join(root,version,locale,nativeRelative(id)),MAX_DOCUMENT_BYTES);
   if(hash(bytes)!==manifest[id][locale]||!decode(bytes).trim())throw fail();
   documents++;
  }
 }
 return {current,versions:manifestFiles.length,documents};
}

function resourceFiles(root=DEFAULT_ROOT){
 const current=currentManualVersion(root);
 if(!current)return [];
 if(!fs.statSync(path.join(root,current)).isDirectory())throw fail();
 return ['current.json',current+'/manifest.json',
  ...LOCALES.flatMap(locale=>CARD_IDS.map(id=>current+'/'+locale+'/'+nativeRelative(id)))];
}

async function readManualDocument({version,locale,id,root=DEFAULT_ROOT}){
 if(typeof version!=='string'||!VERSION.test(version)||!LOCALES.includes(locale)||!CARD_IDS.includes(id))throw fail();
 const directory=path.join(root,version),relative=nativeRelative(id);
 const manifest=verifyManifest(await readFile(path.join(directory,'manifest.json'),MAX_INDEX_BYTES),version);
 const bytes=await readFile(path.join(directory,locale,relative),MAX_DOCUMENT_BYTES);
 const contentHash=hash(bytes);
 if(contentHash!==manifest[id][locale])throw fail();
 let text;
 try{text=decode(bytes);}catch{throw fail();}
 if(!text.trim())throw fail();
 return {text,contentHash};
}

module.exports={CARD_IDS,MANUAL_IDS,LOCALES,MAX_DOCUMENT_BYTES,nativeRelative,verifyManifest,currentManualVersion,resourceFiles,verifyResources,readManualDocument};
