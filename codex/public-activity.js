'use strict';
// Optional public display facts, never native execution evidence. No raw item is retained.
const {redactText}=require('../project-checks/redaction');
const {validId}=require('./native-message-binding');
const LIMITS=Object.freeze({input:65536,command:8192,output:32768,path:1024,entries:50,record:65536,items:100,total:524288});
const size=value=>Buffer.byteLength(JSON.stringify(value));
const reasonSet=new Set(['input-limit','redacted-or-sensitive','not-recorded','not-yet-recorded','field-limit','record-limit','source-item-limit','identity-unavailable','activity-retention','snapshot-byte-retention','invalid-optional-row']);
const integer=value=>Number.isSafeInteger(value)&&value>=0;
function cut(value,limit){const bytes=Buffer.from(value);if(bytes.length<=limit)return value;let end=limit;while(end>0&&(bytes[end]&192)===128)end--;return bytes.subarray(0,end).toString('utf8');}
function field(value,limit,missing='not-recorded'){
 if(typeof value!=='string')return {availability:missing};
 if(value.length>LIMITS.input)return {availability:'unavailable',reason:'input-limit',sourceBytes:'unknown'};
 const sourceBytes=Buffer.byteLength(value);
 if(sourceBytes>LIMITS.input)return {availability:'unavailable',reason:'input-limit',sourceBytes};
 if(/[\uD800-\uDFFF]/u.test(value))return {availability:'unavailable',reason:'redacted-or-sensitive'};
 if(/\bsk-[A-Za-z0-9_-]{0,15}$|\bBearer\s+[A-Za-z0-9._~+/-]{0,7}$/iu.test(value))return {availability:'unavailable',reason:'redacted-or-sensitive'};
 // Never process a prefix of a credential. Incomplete quoted fields are unsafe.
 if(/-----BEGIN (?:[A-Z ]*PRIVATE KEY)-----/u.test(value))return {availability:'unavailable',reason:'redacted-or-sensitive'};
 let unsafe=false;
 let clean=value.replace(/((?:[\\`]*["'])?(?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|passwd|secret|authorization)(?:[\\`]*["'])?\s*[:=]\s*|--(?:token|password|secret|api-key)(?:=|\s+))([\\`]*)(["'])([\s\S]*?)(\3|$)/giu,(all,prefix,escape,quote,body,end,offset)=>{
  // JSON/backslash, PowerShell backtick and doubled-quote escaping have
  // different grammars. Omit the whole field rather than retain a suffix
  // after an ambiguous closing quote (including shell concatenation).
  const next=value[offset+all.length];
  if(!end||escape||/[\\`]/u.test(prefix+body)||next&&!/[\s,;|&)}\]]/u.test(next))unsafe=true;
  return prefix+quote+'[REDACTED]'+end;
 });
 if(unsafe)return {availability:'unavailable',reason:'redacted-or-sensitive'};
 clean=clean.replace(/(\bAuthorization\s*:\s*)[^\r\n]+/giu,'$1[REDACTED]')
  .replace(/(--(?:token|password|secret|api-key)(?:=|\s+))[^\s;|]+/giu,'$1[REDACTED]')
  .replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|passwd|secret)["']?\s*[:=]\s*)(?!["'])[^\s,"';}]+/giu,'$1[REDACTED]')
  .replace(/(https?:\/\/[^\s:@/]+:)[^\s@/]+@/giu,'$1[REDACTED]@');
 clean=clean.replace(/\bsk-[A-Za-z0-9_-]{16,}\b|\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/giu,match=>redactText(match));
 const originalPublicBytes=Buffer.byteLength(clean),retained=cut(clean,limit);
 return {value:retained,availability:'recorded',providerCompleteness:'unknown',originalPublicBytes,retainedBytes:Buffer.byteLength(retained),truncated:originalPublicBytes>limit,...(originalPublicBytes>limit?{reason:'field-limit'}:{})};
}
const text=value=>typeof value==='string'&&value.length<=100&&!/[\r\n\0]/u.test(value)?field(value,100).value:undefined;
const stamp=value=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?value:typeof value==='string'&&value.length<=40&&/^\d{4}-\d\d-\d\dT[\d:.]+Z$/u.test(value)?value:undefined;
const ownerFor=a=>({kind:'smart-memory',ownerId:a.taskId,taskId:a.taskId,role:a.role});
const sensitiveSource=value=>typeof value==='string'&&(value.length>LIMITS.input||/(?:\b(?:id_rsa|id_ed25519|credentials(?:\.json)?)\b|(?:^|[\s/\\'"])\.(?:env|npmrc|netrc|aws)(?:[\s'"/\\.]|$))/iu.test(value));
function capture(item,identity,address,stage,observedAt=new Date().toISOString(),eventTimes={}){
 if(!['commandExecution','fileChange'].includes(item?.type))return null;
 if(!['threadId','turnId','itemId'].every(key=>validId(identity?.[key]))||identity.nativeBinding?.state!=='exact-turn-item'||identity.threadId!==address.threadId)return null;
 const row={source:'native-public-item',projectId:address.projectId,owner:ownerFor(address),taskId:address.taskId,runId:address.runId,nativeRole:address.role,threadId:identity.threadId,turnId:identity.turnId,itemId:identity.itemId,itemType:item.type,stage,observedAt,providerCompleteness:'unknown'};
 for(const key of ['startedAt','completedAt'])if(stamp(item[key])!==undefined)row[key]=item[key];
 for(const key of ['nativeEventAt','nativeTurnStartedAt','nativeTurnCompletedAt'])if(stamp(eventTimes[key])!==undefined)row[key]=stamp(eventTimes[key]);
 row.status=text(item.status)??null;
 if(item.type==='commandExecution'){
  const sensitive=sensitiveSource(item.command)||sensitiveSource(item.displayCommand);
  if(typeof item.command==='string'){row.command=field(item.command,LIMITS.command);row.commandAvailability=row.command.availability==='recorded'?'recorded-public-command':'unavailable';}
  else {row.commandAvailability=typeof item.displayCommand==='string'?'display-command-only':'not-recorded';if(typeof item.displayCommand==='string')row.displayCommand=field(item.displayCommand,LIMITS.command);}
  row.output=sensitive?{availability:'unavailable',reason:'redacted-or-sensitive'}:field(item.aggregatedOutput,LIMITS.output,stage==='started'?'not-yet-recorded':'not-recorded');
  row.exitCode=Number.isSafeInteger(item.exitCode)?item.exitCode:null;
  row.durationMs=typeof item.durationMs==='number'&&Number.isFinite(item.durationMs)&&item.durationMs>=0?item.durationMs:null;
  row.boundary={providerCompleteness:'unknown'};
  if(sensitive)row.boundary.sensitiveSource=true;
  for(const key of ['truncated','outputTruncated','commandTruncated'])if(typeof item[key]==='boolean')row.boundary[key]=item[key];
  for(const key of ['outputLimit','maxOutputBytes'])if(integer(item[key]))row.boundary[key]=item[key];
 }else{
  const entries=Array.isArray(item.changes)?item.changes:Array.isArray(item.files)?item.files:[];
  row.entries=entries.slice(0,LIMITS.entries).map(entry=>({path:field(typeof entry==='string'?entry:entry?.path,LIMITS.path),...(text(entry?.kind)?{kind:text(entry.kind)}:{}),...(text(entry?.action)?{action:text(entry.action)}:{})}));
  row.entryCount=entries.length;row.entriesTruncated=entries.length>LIMITS.entries;
 }
 if(size(row)>LIMITS.record){delete row.command;delete row.displayCommand;delete row.output;delete row.entries;row.detailAvailability='record-limit';}
 return row;
}
// The same field sanitizer runs on read; saved metadata cannot smuggle raw objects.
function savedField(value,limit){
 if(value===undefined||value===null)return {availability:'not-recorded'};
 if(typeof value!=='object')return {availability:'unavailable',reason:'invalid-optional-row'};
 if(value.availability==='recorded'&&typeof value.value==='string'){
  const clean=field(value.value,limit);
  if(clean.availability!=='recorded')return clean;
  if(integer(value.originalPublicBytes)&&value.originalPublicBytes>=clean.retainedBytes)clean.originalPublicBytes=value.originalPublicBytes;
  clean.truncated||=value.truncated===true; if(clean.truncated)clean.reason='field-limit';return clean;
 }
 return {availability:['unavailable','not-recorded','not-yet-recorded'].includes(value.availability)?value.availability:'unavailable',...(reasonSet.has(value.reason)?{reason:value.reason}:!['unavailable','not-recorded','not-yet-recorded'].includes(value.availability)?{reason:'invalid-optional-row'}:{}),...(value.sourceBytes==='unknown'?{sourceBytes:'unknown'}:integer(value.sourceBytes)?{sourceBytes:value.sourceBytes}:{})};
}
function normalize(row){
 if(!row||row.source!=='native-public-item'||!['commandExecution','fileChange'].includes(row.itemType)||!['started','completed'].includes(row.stage)||!['projectId','taskId','runId','nativeRole','threadId','turnId','itemId'].every(key=>validId(row[key])))return null;
 const a={projectId:row.projectId,taskId:row.taskId,runId:row.runId,role:row.nativeRole,threadId:row.threadId},owner=ownerFor(a);
 if(!row.owner||Object.keys(owner).some(key=>row.owner[key]!==owner[key])||Object.keys(row.owner).some(key=>!Object.hasOwn(owner,key)))return null;
 const clean={source:'native-public-item',projectId:a.projectId,owner,taskId:a.taskId,runId:a.runId,nativeRole:a.role,threadId:a.threadId,turnId:row.turnId,itemId:row.itemId,itemType:row.itemType,stage:row.stage,providerCompleteness:'unknown',status:text(row.status)??null};
 for(const key of ['observedAt','startedAt','completedAt','nativeEventAt','nativeTurnStartedAt','nativeTurnCompletedAt'])if(stamp(row[key])!==undefined)clean[key]=row[key];
 if(row.itemType==='commandExecution'){
  if(row.command)clean.command=savedField(row.command,LIMITS.command);
  if(row.displayCommand)clean.displayCommand=savedField(row.displayCommand,LIMITS.command);
  clean.commandAvailability=clean.command?.availability==='recorded'?'recorded-public-command':clean.displayCommand?'display-command-only':row.command?'unavailable':'not-recorded';
  clean.output=savedField(row.output,LIMITS.output);clean.exitCode=Number.isSafeInteger(row.exitCode)?row.exitCode:null;clean.durationMs=typeof row.durationMs==='number'&&Number.isFinite(row.durationMs)&&row.durationMs>=0?row.durationMs:null;
  clean.boundary={providerCompleteness:'unknown'};
  if(row.boundary?.sensitiveSource===true||sensitiveSource(clean.command?.value)||sensitiveSource(clean.displayCommand?.value)){clean.boundary.sensitiveSource=true;clean.output={availability:'unavailable',reason:'redacted-or-sensitive'};}
  for(const key of ['truncated','outputTruncated','commandTruncated'])if(typeof row.boundary?.[key]==='boolean')clean.boundary[key]=row.boundary[key];
  for(const key of ['outputLimit','maxOutputBytes'])if(integer(row.boundary?.[key]))clean.boundary[key]=row.boundary[key];
 }else{
  clean.entries=(Array.isArray(row.entries)?row.entries:[]).slice(0,LIMITS.entries).map(entry=>({path:savedField(entry?.path,LIMITS.path),...(text(entry?.kind)?{kind:text(entry.kind)}:{}),...(text(entry?.action)?{action:text(entry.action)}:{})}));
  clean.entryCount=integer(row.entryCount)?row.entryCount:clean.entries.length;clean.entriesTruncated=row.entriesTruncated===true||clean.entryCount>LIMITS.entries;
 }
 if(row.detailAvailability==='record-limit')clean.detailAvailability='record-limit';
 return size(clean)<=LIMITS.record?clean:null;
}
const key=row=>JSON.stringify([row.projectId,row.taskId,row.runId,row.nativeRole,row.threadId,row.turnId,row.itemId]);
function retention(value={}){
 return {version:1,policy:'bounded-public-items',droppedCount:integer(value.droppedCount)?value.droppedCount:0,reasons:[...new Set((Array.isArray(value.reasons)?value.reasons:[]).filter(reason=>reasonSet.has(reason)))],...(value.sourceItemLimit===true?{sourceItemLimit:true,unexaminedPublicActivityCount:'unknown'}:{}),...(['threadId','turnId','itemId'].every(key=>validId(value.oldestRetainedRef?.[key]))?{oldestRetainedRef:{threadId:value.oldestRetainedRef.threadId,turnId:value.oldestRetainedRef.turnId,itemId:value.oldestRetainedRef.itemId}}:{})};
}
function bounded(rows,prior={}){
 const items=new Map(),meta=retention(prior);
 for(const raw of rows){let row;try{row=normalize(raw);}catch{}if(!row){if(!meta.reasons.includes('invalid-optional-row'))meta.reasons.push('invalid-optional-row');continue;}const id=key(row),old=items.get(id);if(old?.stage==='completed'&&row.stage==='started')continue;items.set(id,row);}
 let total=2+Math.max(0,items.size-1);for(const row of items.values())total+=size(row);
 while(items.size>LIMITS.items||total>LIMITS.total){const id=items.keys().next().value;total-=size(items.get(id))+(items.size>1?1:0);items.delete(id);meta.droppedCount++;if(!meta.reasons.includes('activity-retention'))meta.reasons.push('activity-retention');}
 const values=[...items.values()];delete meta.oldestRetainedRef;if(values.length)meta.oldestRetainedRef={threadId:values[0].threadId,turnId:values[0].turnId,itemId:values[0].itemId};
 return {publicActivities:values,publicActivityRetention:meta};
}
function selectedRetention(rows,value){
 const meta={...retention(value),scope:'owned-thread'};
 if(meta.oldestRetainedRef&&!rows.some(row=>['threadId','turnId','itemId'].every(key=>row[key]===meta.oldestRetainedRef[key])))delete meta.oldestRetainedRef;
 return meta;
}
module.exports={LIMITS,field,capture,normalize,bounded,retention,selectedRetention,key};
