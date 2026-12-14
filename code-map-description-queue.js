"use strict";

const {createHash}=require("crypto");
const path=require("node:path");

function descriptionInvocationFingerprint(projectRoot,{operationId,attemptId,jobId,jobType}={}){
  const valid=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=160&&!/[\r\n\0]/u.test(value);
  if(typeof projectRoot!=='string'||!path.isAbsolute(projectRoot)||![operationId,attemptId,jobId].every(valid)||!['code-map-description','code-map-code-description'].includes(jobType))throw Object.assign(Error('Exact native Code Map operation binding is invalid.'),{code:'TARGET_MISMATCH'});
  return createHash('sha256').update(JSON.stringify(['code-map-native-operation',path.resolve(projectRoot).toLowerCase(),operationId,attemptId,jobId,jobType])).digest('hex');
}

function descriptionActivityReadonly(jobs){
  const rows=[];for(const [projectRoot,job]of jobs){
    if(job?.localCallbackActive!==true||job.modelPending===true||typeof job.executionProjectId!=='string'||!job.executionProjectId||!job.activityOperationId||!job.activityAttemptId)continue;
    let commandFingerprint;try{commandFingerprint=descriptionInvocationFingerprint(projectRoot,{operationId:job.activityOperationId,attemptId:job.activityAttemptId,jobId:job.id,jobType:job.mode==='code'?'code-map-code-description':'code-map-description'});}catch{continue;}
    rows.push({projectId:job.executionProjectId,ownerType:'auxiliary',ownerId:job.id,commandFingerprint,status:job.controller?.signal.aborted||job.requestedAction?'pausing':'running'});
  }return rows;
}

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
  descriptionActivityReadonly,
  descriptionInvocationFingerprint,
  addUsage,
  contentHash,
  descriptionQueue,
  fileFingerprint,
  folderContentHash,
  folderFingerprint,
  scopeIncludes
};
