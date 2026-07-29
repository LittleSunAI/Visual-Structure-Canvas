"use strict";

const {createHash}=require("crypto");

function slash(value){
  return String(value||"").replace(/\\/g,"/").replace(/^\/+|\/+$/g,"");
}

function contentHash(value){
  return createHash("sha256").update(String(value||"")).digest("hex");
}

function fileFingerprint(entry){
  return `${entry?.path||""}|${entry?.size||0}|${entry?.mtimeMs||0}`;
}

function scopeIncludes(scope,pathValue){
  const target=slash(pathValue);
  if(scope?.kind==="project")return true;
  const root=slash(scope?.path);
  if(scope?.kind==="file")return target===root;
  return target===root||target.startsWith(`${root}/`);
}

function folderFingerprint(pathValue,fileEntries=[]){
  const folderPath=slash(pathValue);
  const children=fileEntries
    .filter(item=>item?.type==="file"&&(folderPath?item.path.startsWith(`${folderPath}/`):true))
    .map(fileFingerprint)
    .sort();
  return folderPath?`${folderPath}|${children.join("|")}`:`project|${children.join("|")}`;
}

function folderContentHash(pathValue,fileEntries=[],descriptions={}){
  const folderPath=slash(pathValue);
  const parts=fileEntries
    .filter(item=>item?.type==="file"&&(folderPath?item.path.startsWith(`${folderPath}/`):true))
    .map(item=>{
      const description=descriptions?.files?.[item.path];
      return `${item.path}|${description?.contentHash||fileFingerprint(item)}`;
    })
    .sort();
  return contentHash(parts.join("\n"));
}

function descriptionQueue(tree,scope){
  const entries=Array.isArray(tree?.entries)?tree.entries:[];
  const files=entries
    .filter(item=>item.type==="file"&&scopeIncludes(scope,item.path))
    .sort((left,right)=>left.path.localeCompare(right.path,undefined,{numeric:true,sensitivity:"base"}))
    .map(entry=>({kind:"file",path:entry.path,entry}));
  if(scope?.kind==="file")return files;
  const folders=entries
    .filter(item=>item.type==="directory"&&scopeIncludes(scope,item.path))
    .sort((left,right)=>{
      const depthDifference=right.path.split("/").length-left.path.split("/").length;
      return depthDifference||left.path.localeCompare(right.path,undefined,{numeric:true,sensitivity:"base"});
    })
    .map(entry=>({kind:"folder",path:entry.path,entry}));
  const rootPath=scope?.kind==="project"?"":slash(scope?.path);
  if(!folders.some(item=>item.path===rootPath)){
    folders.push({kind:"folder",path:rootPath,entry:{path:rootPath,name:rootPath.split("/").pop()||tree?.rootName||"project",type:"directory",synthetic:rootPath===""}});
  }
  return [...files,...folders];
}

function addUsage(total={},usage={}){
  const number=value=>Number.isFinite(Number(value))?Number(value):0;
  return {
    inputTokens:number(total.inputTokens)+number(usage?.inputTokens),
    outputTokens:number(total.outputTokens)+number(usage?.outputTokens),
    totalTokens:number(total.totalTokens)+number(usage?.totalTokens)
  };
}

module.exports={
  addUsage,
  contentHash,
  descriptionQueue,
  fileFingerprint,
  folderContentHash,
  folderFingerprint,
  scopeIncludes
};
