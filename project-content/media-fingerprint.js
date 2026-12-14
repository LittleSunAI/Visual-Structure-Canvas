"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{constants}=require("node:fs"),{createHash}=require("node:crypto");
const {regularSourceFile}=require("./material-reader"),{actualSourcePath,classifyAuthoredSourcePath}=require("../implementation-map/source-policy"),{invariant}=require("../multi-project/errors");
const MEDIA={image:new Set(["png","jpg","jpeg","gif","webp","bmp","ico","svg"]),video:new Set(["mp4","webm","mov","avi","mkv"]),audio:new Set(["mp3","wav","ogg","m4a","flac","aac"])};
const MAX_BYTES=512*1024*1024,CHUNK=64*1024;
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;

// Backend-owned selected scanner candidates only. Streaming identity/hash
// verification reads no more than one bounded buffer, publishes no raw bytes
// and is never a semantic/visual/audio review or a renderer filesystem API.
async function fingerprintMedia({sourceRoot,relativePath,contentType,validate,signal=null,maxBytes=MAX_BYTES}) {
  actualSourcePath(relativePath);
  const classification=classifyAuthoredSourcePath(relativePath),extension=path.posix.extname(relativePath).slice(1).toLowerCase();
  invariant(MEDIA[contentType]?.has(extension)&&classification.kind!=="ignored"&&!(classification.kind==="denied"&&classification.category!=="binary"),"CONTENT_MEDIA_SCOPE_INVALID","Hashing needs a selected allowed media candidate, not a private or generated file.");
  invariant(path.isAbsolute(sourceRoot||"")&&typeof validate==="function"&&Number.isSafeInteger(maxBytes)&&maxBytes>=0&&maxBytes<=MAX_BYTES,"CONTENT_MEDIA_SCOPE_INVALID","Media hashing needs its bounded native source scope.");
  const check=()=>{invariant(!signal?.aborted,"OPERATION_STOPPED","Media hashing was stopped.");const result=validate();if(result&&typeof result.then==="function"){Promise.resolve(result).catch(()=>{});invariant(false,"CONTENT_ANALYSIS_GUARD_ASYNC","Media reads need synchronous native resource validation.");}invariant(!signal?.aborted,"OPERATION_STOPPED","Media hashing was stopped at its native guard.");};
  check();const file=await regularSourceFile(sourceRoot,relativePath),before=await fs.lstat(file);check();
  invariant(before.isFile()&&!before.isSymbolicLink()&&Number.isSafeInteger(before.size),"CONTENT_MEDIA_CHANGED","Media candidate changed before hashing.");
  if(before.size>maxBytes){check();invariant(await regularSourceFile(sourceRoot,relativePath)===file&&same(before,await fs.lstat(file)),"CONTENT_MEDIA_CHANGED","Unavailable media address changed.");return {byteLength:before.size,hashAvailable:false,reasonCode:"CONTENT_MEDIA_HASH_LIMIT"};}
  const handle=await fs.open(file,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
  try{
    const opened=await handle.stat();invariant(same(before,opened),"CONTENT_MEDIA_CHANGED","Media file identity changed before reading.");
    const hash=createHash("sha256"),buffer=Buffer.alloc(CHUNK);let offset=0;
    for(;;){check();const {bytesRead}=await handle.read(buffer,0,buffer.length,offset);check();if(!bytesRead)break;offset+=bytesRead;invariant(offset<=opened.size&&offset<=maxBytes,"CONTENT_MEDIA_CHANGED","Media grew while being read.");hash.update(buffer.subarray(0,bytesRead));}
    check();invariant(offset===opened.size&&same(opened,await handle.stat()),"CONTENT_MEDIA_CHANGED","Media bytes changed while hashing.");
    // Windows can defer/coarsen write timestamps while a shared read handle
    // stays open. Stats alone must not publish a digest assembled from two
    // versions. Verify the same bounded bytes in a second streaming pass.
    const digest=hash.digest('hex'),verify=createHash('sha256');let verified=0;
    for(;;){check();const {bytesRead}=await handle.read(buffer,0,buffer.length,verified);check();if(!bytesRead)break;verified+=bytesRead;invariant(verified<=opened.size&&verified<=maxBytes,'CONTENT_MEDIA_CHANGED','Media grew during hash verification.');verify.update(buffer.subarray(0,bytesRead));}
    invariant(verified===opened.size&&verify.digest('hex')===digest&&same(opened,await handle.stat()),'CONTENT_MEDIA_CHANGED','Actual media bytes changed between bounded hash passes.');
    invariant(await regularSourceFile(sourceRoot,relativePath)===file&&same(opened,await fs.lstat(file)),"CONTENT_MEDIA_CHANGED","Media file was replaced or redirected.");check();
    return {byteLength:offset,sha256:digest,hashAvailable:true};
  }finally{await handle.close();}
}
module.exports={fingerprintMedia,MEDIA,MAX_BYTES};
