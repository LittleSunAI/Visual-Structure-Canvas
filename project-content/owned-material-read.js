"use strict";
const fs=require('node:fs/promises'),path=require('node:path'),{constants}=require('node:fs'),{TextDecoder}=require('node:util'),{invariant}=require('../multi-project/errors'),{physicalPath}=require('../multi-project/model-source-permissions'),{fingerprint,hash}=require('./contracts'),{cacheClaim}=require('./owned-material-cache');
async function readOwnedBytes({cache,material,validate,maxBytes}){
 invariant(Number.isSafeInteger(maxBytes)&&maxBytes>=0&&material.asset.byteLength<=maxBytes,'CONTENT_IMPORT_PREVIEW_LIMIT','Owned material exceeds its bounded consumer size.');
 const root=await cache.assertCapture(material.capture),check=()=>validate([cacheClaim(root,'read')]);check();
 const ref=await cache.readBack(material.capture,{validate});invariant(fingerprint(ref)===fingerprint(material.asset),'CONTENT_IMPORT_CACHE_CORRUPT','Consumer bytes do not match the exact verified owned asset.');
 check();return readBoundedBytes({file:path.join(root,material.asset.fileId),asset:material.asset,validate:check,maxBytes});
}
async function readBoundedBytes({file,asset,validate:check,maxBytes}){
 invariant(Number.isSafeInteger(asset.byteLength)&&asset.byteLength>=0&&Number.isSafeInteger(maxBytes)&&asset.byteLength<=maxBytes,'CONTENT_IMPORT_PREVIEW_LIMIT','Bounded consumer size is invalid.');check();invariant(physicalPath(await fs.realpath(file))===physicalPath(file)&&!(await fs.lstat(file)).isSymbolicLink(),'CONTENT_IMPORT_PATH_CHANGED','Owned asset was redirected.');
 const handle=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));let bytes;
 try{
  const before=await handle.stat();invariant(before.isFile()&&before.size===asset.byteLength&&before.size<=maxBytes,'CONTENT_IMPORT_CACHE_CORRUPT','Owned size changed before bounded reading.');bytes=Buffer.alloc(before.size);let offset=0;
  while(offset<bytes.length){check();const read=await handle.read(bytes,offset,Math.min(65536,bytes.length-offset),offset);invariant(read.bytesRead>0,'CONTENT_IMPORT_CACHE_CORRUPT','Owned material was truncated during reading.');offset+=read.bytesRead;}
  const extra=await handle.read(Buffer.alloc(1),0,1,offset),after=await handle.stat(),named=await fs.lstat(file);
  invariant(extra.bytesRead===0&&['dev','ino','size','mtimeMs','ctimeMs'].every(key=>before[key]===after[key]&&after[key]===named[key])&&!named.isSymbolicLink()&&physicalPath(await fs.realpath(file))===physicalPath(file),'CONTENT_IMPORT_CACHE_CORRUPT','Owned material changed during bounded read.');
 }finally{await handle.close();}
 check();invariant(hash(bytes)===asset.hash,'CONTENT_IMPORT_CACHE_CORRUPT','Actual consumer bytes changed after verified read-back.');return bytes;
}
function ownedUtf8(bytes){let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{invariant(false,'CONTENT_IMPORT_TEXT_ENCODING_UNSUPPORTED','Imported text is not supported UTF-8.');}invariant(!text.includes('\0'),'CONTENT_IMPORT_TEXT_ENCODING_UNSUPPORTED','Binary NUL bytes are not supported text.');return text;}
module.exports={readOwnedBytes,readBoundedBytes,ownedUtf8};
