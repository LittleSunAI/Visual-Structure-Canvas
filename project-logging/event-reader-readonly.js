'use strict';
// Passive product-log paging owned by Logging. Never uses the legacy full
// directory/timestamp tail reader and never initializes/repairs a runtime.
const fs=require('node:fs/promises'),path=require('node:path');
const {invariant}=require('../multi-project/errors'),{savedRevision}=require('../multi-project/control-center-read-utils'),{readNativeBytes}=require('../multi-project/bounded-file-read');
const same=(a,b)=>['dev','ino','size','mtimeMs','ctimeMs'].every(k=>a[k]===b[k]);
const descriptor=s=>Object.fromEntries(['dev','ino','size','mtimeMs','ctimeMs'].map(k=>[k,s[k]]));
const segment=/^[a-f0-9-]{36}-\d+-\d+(?:\.closed)?\.jsonl$/i,status=/^[a-f0-9-]{36}-\d+-status\.json$/i;
async function named(root,name,expected,signal){
 signal?.throwIfAborted();const file=path.join(root,name),link=await fs.lstat(file);
 invariant(link.isFile()&&!link.isSymbolicLink()&&await fs.realpath(file)===file,'LOGGING_EVENT_SOURCE_INVALID','Product log is not a regular owned file.');
 if(expected)invariant(same(link,expected),'CENTER_READ_CHANGED','Product log changed.');return {file,stat:link};
}
async function chunk(root,item,start,end,signal){
 const {file,stat}=await named(root,item.name,item,signal),handle=await fs.open(file,'r');
 try{invariant(same(stat,await handle.stat()),'CENTER_READ_CHANGED','Product log handle changed.');const buffer=Buffer.alloc(end-start);let n=0;
  while(n<buffer.length){signal?.throwIfAborted();const read=await readNativeBytes(handle,buffer,n,buffer.length-n,start+n);invariant(read.bytesRead>0,'CENTER_READ_CHANGED','Product log was truncated.');n+=read.bytesRead;}
  invariant(same(stat,await handle.stat()),'CENTER_READ_CHANGED','Product log changed during read.');await named(root,item.name,stat,signal);return buffer;
 }finally{await handle.close();}
}
async function readProductEventsReadonly(root,projectId,{operationId,pointIds,sourceRevision,limit=30,cursor=null,signal}={}){
 signal?.throwIfAborted();
 invariant(typeof operationId==='string'&&typeof sourceRevision==='string'&&Array.isArray(pointIds)&&pointIds.length<=10000&&pointIds.every(v=>typeof v==='string'&&v.length<=200),'TARGET_MISMATCH','Exact installed-point scope is required.');
 invariant(Number.isSafeInteger(limit)&&limit>0&&limit<=100,'CENTER_READ_LIMIT','Invalid product-event page size.');
 const scope=savedRevision([String(projectId),operationId,sourceRevision,[...new Set(pointIds)].sort()]),issues=[],files=[],statuses=[],points=new Set(pointIds);let directory,rootStat,physical,entries=0;
 try{rootStat=await fs.lstat(root);invariant(rootStat.isDirectory()&&!rootStat.isSymbolicLink(),'LOGGING_EVENT_SOURCE_INVALID','Product log directory is not regular.');physical=await fs.realpath(root);directory=await fs.opendir(physical);
  try{for await(const entry of directory){signal?.throwIfAborted();if(++entries>256){issues.push({code:'LOGGING_EVENT_DIRECTORY_LIMIT'});break;}if(!segment.test(entry.name)&&!status.test(entry.name))continue;
   if(!entry.isFile()||entry.isSymbolicLink()){issues.push({code:'LOGGING_EVENT_SOURCE_INVALID',file:entry.name});continue;}
   const item=await named(physical,entry.name,null,signal),record={name:entry.name,...descriptor(item.stat)};(status.test(entry.name)?statuses:files).push(record);
  }}finally{await directory.close().catch(e=>{if(e.code!=='ERR_DIR_CLOSED')throw e;});}
 }catch(e){if(e.code!=='ENOENT')throw e;invariant(!rootStat&&!cursor,'CENTER_READ_CHANGED','Captured product log source disappeared.');return {items:[],cursor:null,runtimeStatus:[],scope:'selected-operation-points',pointCount:points.size,total:null,bytesRead:0,coverage:{complete:true,issues:[]},sourceRevision:savedRevision([scope,'missing'])};}
 files.sort((a,b)=>b.mtimeMs-a.mtimeMs||a.name.localeCompare(b.name));statuses.sort((a,b)=>b.mtimeMs-a.mtimeMs||a.name.localeCompare(b.name));
 if(files.length>30)issues.push({code:'LOGGING_EVENT_SEGMENT_LIMIT'});if(statuses.length>8)issues.push({code:'LOGGING_RUNTIME_STATUS_LIMIT'});const selected=files.slice(0,30),runtimeFiles=statuses.slice(0,8),revision=savedRevision([scope,selected,runtimeFiles,issues]);
 invariant(cursor===null||cursor&&cursor.scope===scope&&cursor.revision===revision&&Number.isSafeInteger(cursor.index)&&cursor.index>=0&&cursor.index<selected.length&&Number.isSafeInteger(cursor.offset)&&cursor.offset>0&&cursor.offset<=selected[cursor.index].size,'CENTER_READ_CHANGED','Product-event cursor no longer matches its captured scope.');
 const items=[],runtimeStatus=[];let bytesRead=0,index=cursor?.index??0,end=cursor?.offset??selected[0]?.size??0,remaining=256*1024;
 while(index<selected.length&&items.length<limit&&remaining>0){signal?.throwIfAborted();const item=selected[index];if(end===0){index++;end=selected[index]?.size??0;continue;}const start=Math.max(0,end-Math.min(64*1024,remaining)),buffer=await chunk(physical,item,start,end,signal);bytesRead+=buffer.length;remaining-=buffer.length;
  let first=0;if(start>0){const newline=buffer.indexOf(10);if(newline<0){issues.push({code:'LOGGING_EVENT_RECORD_LIMIT',file:item.name});end=start;continue;}first=newline+1;}
  const lines=[];let begin=first;for(let i=first;i<buffer.length;i++)if(buffer[i]===10){lines.push([begin,i]);begin=i+1;}
  if(begin<buffer.length)issues.push({code:'LOGGING_EVENT_PARTIAL_LINE',file:item.name});let next=start+first;
  if(!lines.length&&start>0&&next===end){issues.push({code:'LOGGING_EVENT_RECORD_LIMIT',file:item.name});next=start;}
  for(let i=lines.length-1;i>=0;i--){const [from,to]=lines[i];if(items.length>=limit){next=start+to+1;break;}next=start+from;if(to===from)continue;
   if(to-from>32768){issues.push({code:'LOGGING_EVENT_RECORD_LIMIT',file:item.name});continue;}let event;
   try{event=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(from,to)));}catch(_){issues.push({code:'LOGGING_EVENT_CORRUPT_LINE',file:item.name,offset:start+from});continue;}
   if(event?.projectId!==String(projectId)||event.source!=='product'||!points.has(event.pointId))continue;
   if(event.schemaVersion!==1||typeof event.timestamp!=='string'||!Number.isFinite(Date.parse(event.timestamp))||typeof event.category!=='string'||!Number.isInteger(event.level)||event.level<1||event.level>4){issues.push({code:'LOGGING_EVENT_INVALID_RECORD',file:item.name,offset:start+from});continue;}
   items.push({...event,recordRef:{segment:item.name,offset:start+from}});
  }end=next;if(end===0){index++;end=selected[index]?.size??0;}
 }
 while(index<selected.length&&end===0){index++;end=selected[index]?.size??0;}
 for(const item of runtimeFiles){if(item.size>16384){issues.push({code:'LOGGING_RUNTIME_STATUS_LIMIT',file:item.name});continue;}try{const buffer=await chunk(physical,item,0,item.size,signal);bytesRead+=buffer.length;const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer));if(value.projectId===String(projectId)&&value.source==='product')runtimeStatus.push(value);}catch(e){if(signal?.aborted||['CENTER_READ_CHANGED','CENTER_READ_LIMIT','LOGGING_EVENT_SOURCE_INVALID'].includes(e.code))throw e;issues.push({code:'LOGGING_RUNTIME_STATUS_INVALID',file:item.name});}}
 // Recheck all captured names, not just files used for this page. A late append,
 // rotation, replacement or deletion cannot yield a silently mixed receipt.
 for(const item of [...selected,...runtimeFiles])await named(physical,item.name,item,signal);
 invariant(await fs.realpath(root)===physical&&same(rootStat,await fs.lstat(root)),'CENTER_READ_CHANGED','Product log directory changed during read.');
 const nextCursor=index<selected.length?{scope,revision,index,offset:end}:null;
 return {items,cursor:nextCursor,runtimeStatus,scope:'selected-operation-points',pointCount:points.size,total:null,order:'newest-segment-reverse-byte-position',bytesRead,sourceRevision:revision,coverage:{complete:issues.length===0,issues:issues.slice(0,30)}};
}
module.exports={readProductEventsReadonly};
