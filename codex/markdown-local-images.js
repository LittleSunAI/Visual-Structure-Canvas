'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),{createHash}=require('node:crypto');
const markdown=require('../ui/safe-markdown'),{regularSourceFile}=require('../project-content/material-reader'),{imagePreflight,MAX_BYTES}=require('../project-content/image-preflight');
const hash=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
// Only references actually emitted by SafeMarkdown, inside the caller's known
// project. These bytes are transient preview inputs, never another content store.
async function readMarkdownImages({projectRoot,documentPath,content}){
 const root=path.resolve(projectRoot),documentRelative=path.relative(root,path.resolve(documentPath));await regularSourceFile(root,documentRelative);
 const targets=new Set();markdown.render(content,{resolveImage:target=>{if(targets.size<64&&target.length<=2048)targets.add(target);return null;}});
 const images=[];let total=0;
 for(const target of targets){
  let relative;
  try{const decoded=decodeURIComponent(target);if(!decoded||path.isAbsolute(decoded)||decoded.includes(':')||decoded.includes('\0')||!['.png','.jpg','.jpeg','.webp'].includes(path.extname(decoded).toLowerCase()))continue;
   relative=path.relative(root,path.resolve(path.dirname(documentPath),decoded));const file=await regularSourceFile(root,relative),handle=await fs.open(file,'r');let bytes;
   try{const stat=await handle.stat();if(!stat.isFile()||stat.size>MAX_BYTES||total+stat.size>MAX_BYTES)continue;bytes=await handle.readFile();if(bytes.length!==stat.size||total+bytes.length>MAX_BYTES)continue;}finally{await handle.close();}
   const dimensions=imagePreflight(bytes);await regularSourceFile(root,relative);total+=bytes.length;images.push({target,relativePath:relative.replaceAll('\\','/'),hash:hash(bytes),bytes:bytes.length,...dimensions,dataUrl:'data:image/'+dimensions.container+';base64,'+bytes.toString('base64')});
  }catch(error){if(['ENOENT','ENOTDIR','EACCES','EPERM','CONTENT_SOURCE_UNSAFE','CONTENT_IMPORT_IMAGE_INVALID','CONTENT_IMPORT_IMAGE_UNSUPPORTED'].includes(error.code))continue;throw error;}
 }
 const changed=()=>Object.assign(Error('Markdown image changed during preview'),{code:'CONTENT_SOURCE_CHANGED'});
 const verify=async()=>{await regularSourceFile(root,documentRelative);for(const image of images){
  const file=await regularSourceFile(root,image.relativePath),handle=await fs.open(file,'r');let bytes;
  try{const stat=await handle.stat();if(!stat.isFile()||stat.size!==image.bytes)throw changed();bytes=await handle.readFile();}finally{await handle.close();}
  if(bytes.length!==image.bytes||hash(bytes)!==image.hash)throw changed();await regularSourceFile(root,image.relativePath);
 }};
 await verify();return {images,verify};
}
module.exports={readMarkdownImages};
