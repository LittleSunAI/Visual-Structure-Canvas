"use strict";
const fs=require("node:fs/promises"),path=require("node:path");
async function tail(file,size,budget){const length=Math.min(size,budget),offset=Math.max(0,size-length),handle=await fs.open(file,"r");try{const buffer=Buffer.alloc(length),{bytesRead}=await handle.read(buffer,0,length,offset);let text=buffer.subarray(0,bytesRead).toString("utf8");if(offset)text=text.slice(text.indexOf("\n")+1);return {text,limited:offset>0,bytes:bytesRead};}finally{await handle.close();}}
async function readEvents(root,projectId,{limit=200,before=null,pointId=null,category=null,query=""}={}){
  const take=Math.min(500,Math.max(1,Number(limit)||200)),all=await fs.readdir(root,{withFileTypes:true}).catch(cause=>{if(cause.code==="ENOENT")return [];throw cause;}),files=[],errors=[],runtimeStatus=[];let corruptLines=0,bytesRead=0,historyLimited=false;
  for(const entry of all){if(!entry.isFile()||!entry.name.endsWith(".jsonl")&&!entry.name.endsWith("status.json"))continue;try{const file=path.join(root,entry.name),stat=await fs.stat(file);files.push({file,name:entry.name,size:stat.size,time:stat.mtimeMs,status:entry.name.endsWith("status.json")});}catch(cause){if(cause.code!=="ENOENT")errors.push({file:entry.name,message:cause.message});}}
  files.sort((a,b)=>b.time-a.time||b.name.localeCompare(a.name));const segments=files.filter(item=>!item.status);if(segments.length>30)historyLimited=true;const rows=[],term=String(query).toLocaleLowerCase();
  for(const item of segments.slice(0,30)){
    try{const read=await tail(item.file,item.size,256*1024);bytesRead+=read.bytes;historyLimited||=read.limited;
      for(const line of read.text.split(/\r?\n/)){if(!line.trim())continue;let event;try{event=JSON.parse(line);}catch(_){corruptLines++;continue;}if(event.projectId!==String(projectId)||event.source!=="product")continue;if(before&&event.timestamp>=before||pointId&&event.pointId!==pointId||category&&event.category!==category)continue;if(term&&!line.toLocaleLowerCase().includes(term))continue;rows.push(event);}
    }catch(cause){if(cause.code!=="ENOENT")errors.push({file:item.name,message:cause.message});}
  }
  const statuses=files.filter(item=>item.status);if(statuses.length>30)historyLimited=true;
  for(const item of statuses.slice(0,30)){try{if(item.size>65536){errors.push({file:item.name,message:"Состояние runtime превышает предел чтения."});continue;}const value=JSON.parse(await fs.readFile(item.file,"utf8"));if(value.projectId===String(projectId)&&value.source==="product")runtimeStatus.push(value);}catch(cause){if(cause.code!=="ENOENT")errors.push({file:item.name,message:cause.message});}}
  rows.sort((a,b)=>String(b.timestamp).localeCompare(String(a.timestamp)));
  return {items:rows.slice(0,take),hasMore:rows.length>take||historyLimited,historyLimited,corruptLines,errors:errors.slice(0,20),runtimeStatus,bytesRead,source:"product",projectId:String(projectId)};
}
module.exports={readEvents};
