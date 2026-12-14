"use strict";
const fs=require("node:fs/promises"),path=require("node:path");

function normalizeProtectedPath(value){
  const relative=String(value||"").trim().replace(/\\/gu,"/").replace(/^\.\//u,"").replace(/\/+$/u,"");
  if(!relative||relative.startsWith("/")||/^[a-z]:/iu.test(relative)||relative.includes("\0")||relative.split("/").some(part=>part===".."||part==="."||!part)||/[?*]/u.test(relative))throw Object.assign(new Error("Protected paths must be relative file or directory paths."),{code:"INVALID_PROJECT_CHECK_INPUT",path:relative});
  return relative;
}
function protectedPathsFor(session={}){
  return [...new Set([...(session.setup?.protectedPaths||[]),...(session.findingReview?.groups||[]).flatMap(group=>group.protectedPaths||[]),...(session.findingReviewSnapshot?.groups||[]).flatMap(group=>group.protectedPaths||[])].map(normalizeProtectedPath))];
}
function assertWritablePath(relative,protectedPaths=[]){
  const normalized=normalizeProtectedPath(relative),key=process.platform==="win32"?normalized.toLowerCase():normalized;
  for(const value of protectedPaths){const protectedPath=normalizeProtectedPath(value),prefix=process.platform==="win32"?protectedPath.toLowerCase():protectedPath;if(key===prefix||key.startsWith(`${prefix}/`))throw Object.assign(new Error(`The project path is protected from modification: ${normalized}.`),{code:"PROTECTED_PROJECT_PATH",path:normalized,protectedPath});}
  return normalized;
}
async function assertWritableProjectPath(root,relative,protectedPaths=[]){
  const normalized=assertWritablePath(relative,protectedPaths),parts=normalized.split("/");
  let current=path.resolve(root);
  for(const [index,part]of parts.entries()){
    current=path.join(current,part);let info;
    try{info=await fs.lstat(current);}catch(error){if(error.code==="ENOENT")break;throw error;}
    if(info.isSymbolicLink()||(index<parts.length-1?!info.isDirectory():!info.isFile()))throw Object.assign(new Error(`Project write path contains a link or an unsupported object: ${normalized}.`),{code:"STEP_WRITE_TYPE_UNSUPPORTED",path:normalized});
  }
  return normalized;
}
module.exports={normalizeProtectedPath,protectedPathsFor,assertWritablePath,assertWritableProjectPath};
