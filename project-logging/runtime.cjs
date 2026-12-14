"use strict";
/* VSC-MANAGED-LOGGING-RUNTIME:v1 */
const fs=require("node:fs"),fsp=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto");
const config=require("./config.json"),sessionId=crypto.randomUUID(),startedAt=new Date().toISOString(),levels={essential:1,normal:2,detailed:3,complete:4};
const defaults={queueRecords:4096,recordBytes:16384,segmentBytes:4194304,totalBytes:268435456,retentionDays:14,messageChars:2048,fields:32,depth:4},minimum={queueRecords:1,recordBytes:512,segmentBytes:1024,totalBytes:2048,retentionDays:1,messageChars:32,fields:1,depth:1};
function limitsFor(input={}){const result={};for(const [key,max] of Object.entries(defaults)){const n=Number(input?.[key]);result[key]=Number.isFinite(n)&&n>0?Math.min(max,Math.max(minimum[key],Math.trunc(n))):max;}result.segmentBytes=Math.min(result.segmentBytes,result.totalBytes);result.recordBytes=Math.min(result.recordBytes,result.segmentBytes);return result;}
let profile=null,checkedAt=0,profileMtime=null,profileError=null,queue=[],flushing=null,inFlight=0,dropped=0,segment=0,segmentBytes=0,writeError=null,diskBytes=0,statusSignature=null,retired=false;
const windows=new Map(),lastValues=new Map(),losses={queue:0,record:0,rate:0,storage:0,transport:0},prefix=sessionId+"-"+process.pid+"-";
const currentFile=()=>path.join(config.eventsRoot,prefix+segment+".jsonl"),statusFile=path.join(config.eventsRoot,prefix+"status.json");
function currentProfile(){
  const now=Date.now();if(now-checkedAt<500&&profile)return profile;checkedAt=now;
  try{const stat=fs.statSync(config.profilePath);if(profile&&profileMtime===stat.mtimeMs)return profile;
    const p=JSON.parse(fs.readFileSync(config.profilePath,"utf8"));if(p.schemaVersion!==1||typeof p.enabled!=="boolean"||!Array.isArray(p.categories)||p.categories.some(item=>typeof item!=="string")||!levels[p.activeLevel])throw Error("Недопустимый профиль логирования");
    if(p.perCategory&&Object.values(p.perCategory).some(level=>!levels[level]))throw Error("Недопустимая полнота категории");
    profile={...p,perCategory:p.perCategory||{},pointRules:p.pointRules||{},runtimeLimits:limitsFor(p.runtimeLimits)};profileMtime=stat.mtimeMs;profileError=null;
  }catch(cause){profileError=cause.message;if(!profile)profile={enabled:false,categories:[],activeLevel:"essential",perCategory:{},pointRules:{},runtimeLimits:limitsFor()};}
  return profile;
}
function allowed(p,id,category,required){return p.enabled&&p.categories.includes(category)&&p.pointRules[id]!=="off"&&(levels[p.perCategory[category]||p.activeLevel]||0)>=required;}
function loss(kind,count=1){dropped+=count;losses[kind]+=count;}
function enabled(id,category,required){try{const p=currentProfile();if(!allowed(p,id,category,required))return false;const minute=Math.floor(Date.now()/60000),old=windows.get(id),state=old?.minute===minute?old:{minute,count:0};windows.set(id,state);if(windows.size>8192)windows.delete(windows.keys().next().value);if(state.count>=Math.max(1,Number(p.maxPerMinute)||600)){loss("rate");return false;}state.count++;return true;}catch(_){loss("transport");return false;}}
const isProxy=require('node:util').types.isProxy;
const sensitive=/password|secret|token|auth|cookie|credential|private|email|phone|address|body|content|header|key/i;
function captureValues(inputs){const out={};try{for(const [name,descriptor] of Object.entries(Object.getOwnPropertyDescriptors(inputs)).slice(0,8)){if(sensitive.test(name)||!Object.hasOwn(descriptor,"value"))continue;const value=descriptor.value;if(typeof value==="number"&&Number.isFinite(value)||typeof value==="boolean"){out[name]=value;continue;}if(typeof value==="string"&&/^(mode|state|status|phase|kind|result)$/i.test(name)&&/^[a-z0-9_-]{1,32}$/i.test(value)){out[name]=value;continue;}if(!value||typeof value!=="object"||isProxy(value)||Array.isArray(value)||Object.getPrototypeOf(value)!==Object.prototype)continue;const safe={};for(const [key,item] of Object.entries(Object.getOwnPropertyDescriptors(value)).slice(0,16)){if(sensitive.test(key)||!Object.hasOwn(item,"value"))continue;if(typeof item.value==="boolean"||typeof item.value==="number"&&Number.isFinite(item.value))safe[key]=item.value;if(Object.keys(safe).length>=6)break;}if(Object.keys(safe).length)out[name]=safe;}}catch(_){}return out;}
function redact(value,depth=0,seen=new WeakSet()){
  const limits=currentProfile().runtimeLimits;if(depth>=limits.depth)return "[depth-limited]";
  if(value===null||typeof value==="boolean"||typeof value==="number")return value;
  if(typeof value==="string")return value.slice(0,limits.messageChars).replace(/(bearer\s+)[^\s]+/ig,"$1[REDACTED]").replace(/(password|secret|token|api[_-]?key)(\s*[:=]\s*)[^\s,;]+/ig,"$1$2[REDACTED]");
  if(typeof value!=="object")return `[${typeof value}]`;if(isProxy(value))return "[proxy]";if(seen.has(value))return "[circular]";seen.add(value);
  const output=Array.isArray(value)?[]:{};for(const [key,item] of Object.entries(Object.getOwnPropertyDescriptors(value)).filter(([key])=>key!=="length").slice(0,limits.fields))output[key]=sensitive.test(key)?"[REDACTED]":Object.hasOwn(item,"value")?redact(item.value,depth+1,seen):"[accessor]";return output;
}
function event(id,category,level,details){return {schemaVersion:1,source:"product",projectId:config.projectId,sessionId,processId:process.pid,timestamp:new Date().toISOString(),pointId:id,category,level,severity:details?.severity||"info",details};}
function enqueue(record,wake=true){const limits=currentProfile().runtimeLimits;let text=JSON.stringify(record)+"\n";if(Buffer.byteLength(text)>limits.recordBytes){record={...record,details:{observation:record.details?.observation,eventType:String(record.details?.eventType||"").slice(0,64),truncated:true}};text=JSON.stringify(record)+"\n";if(Buffer.byteLength(text)>limits.recordBytes){loss("record");return false;}}
  if(queue.length+inFlight>=limits.queueRecords){loss("queue");return false;}retired=false;queue.push(text);if(wake&&queue.length>=100)void flush();return true;
}
function emit(id,category,required,details){try{const p=currentProfile();if(!allowed(p,id,category,required))return false;const safe=redact(typeof details==="function"?details():details),rule=p.pointRules[id]||"all",fingerprint=JSON.stringify(safe),prior=lastValues.get(id);
  if((rule==="changes"||rule==="summary")&&prior?.fingerprint===fingerprint){if(rule==="summary"){prior.repeat++;prior.lastAt=Date.now();}return false;}
  if(rule==="summary"&&prior?.repeat)enqueue(event(id,category,required,{observation:"repeat-summary",eventType:prior.eventType,repeated:prior.repeat,summary:true}));
  lastValues.set(id,{fingerprint,repeat:0,lastAt:Date.now(),category,level:required,eventType:safe?.eventType||id});if(lastValues.size>2048)lastValues.delete(lastValues.keys().next().value);
  return enqueue(event(id,category,required,safe));
}catch(_){loss("transport");return false;}}
function observe(id,category,required,severity,args){if(enabled(id,category,required))emit(id,category,required,()=>({observation:"console-call",eventType:"console."+severity,severity:severity==="error"?"error":severity==="warn"?"warn":"info",arguments:args}));}
function diagnostics(){return {schemaVersion:1,source:"product",projectId:config.projectId,sessionId,processId:process.pid,startedAt,timestamp:new Date().toISOString(),dropped,losses:{...losses},queued:queue.length+inFlight,profileEnabled:Boolean(currentProfile().enabled),profileError,writeError,diskBytes,runtimeLimits:currentProfile().runtimeLimits};}
const alive=pid=>{try{process.kill(pid,0);return true;}catch(cause){return cause.code!=="ESRCH";}};
async function lock(){const file=path.join(config.eventsRoot,".vsc-log-write.lock");for(let i=0;i<100;i++){try{const handle=await fsp.open(file,"wx",0o600);await handle.writeFile(JSON.stringify({pid:process.pid,sessionId}));await handle.close();return async()=>{await fsp.unlink(file);};}catch(cause){if(cause.code!=="EEXIST")throw cause;try{const stat=await fsp.stat(file);if(Date.now()-stat.mtimeMs>15000){const value=JSON.parse(await fsp.readFile(file,"utf8"));if(!alive(value.pid))await fsp.unlink(file);}}catch(error){if(error.code!=="ENOENT"&&!(error instanceof SyntaxError))throw error;}await new Promise(resolve=>setTimeout(resolve,10));}}throw Error("Запись занята другим процессом");}
async function closedSegments(){const records=[];for(const name of await fsp.readdir(config.eventsRoot)){if(!/^[a-f0-9-]{36}-\d+-\d+\.closed\.jsonl$/i.test(name))continue;const file=path.join(config.eventsRoot,name),stat=await fsp.stat(file).catch(cause=>cause.code==="ENOENT"?null:Promise.reject(cause));if(!stat)continue;const handle=await fsp.open(file,"r");let header;try{const buffer=Buffer.alloc(16384),read=await handle.read(buffer,0,buffer.length,0);header=JSON.parse(buffer.subarray(0,read.bytesRead).toString().split("\n")[0]);}catch(_){continue;}finally{await handle.close();}if(header.projectId===config.projectId&&header.source==="product")records.push({file,size:stat.size,time:stat.mtimeMs});}return records.sort((a,b)=>a.time-b.time);}
async function trim(bytes){const limits=currentProfile().runtimeLimits,closed=await closedSegments(),cutoff=Date.now()-limits.retentionDays*86400000;for(const item of closed.filter(item=>item.time<cutoff))await fsp.unlink(item.file).catch(cause=>{if(cause.code!=="ENOENT")throw cause;});
  let total=0;for(const name of await fsp.readdir(config.eventsRoot)){if(!name.endsWith(".jsonl"))continue;try{total+=(await fsp.stat(path.join(config.eventsRoot,name))).size;}catch(cause){if(cause.code!=="ENOENT")throw cause;}}
  const remaining=closed.filter(item=>item.time>=cutoff);let count=remaining.length;for(const item of remaining){if(total+bytes<=limits.totalBytes&&count<=256)break;await fsp.unlink(item.file).catch(cause=>{if(cause.code!=="ENOENT")throw cause;});total-=item.size;count--;}diskBytes=total;return total+bytes<=limits.totalBytes;
}
async function writeBatch(batch){await fsp.mkdir(config.eventsRoot,{recursive:true});const release=await lock();try{let cursor=0,limited=false;while(cursor<batch.length){const limits=currentProfile().runtimeLimits,firstBytes=Buffer.byteLength(batch[cursor]);if(segmentBytes+firstBytes>limits.segmentBytes&&segmentBytes){await fsp.rename(currentFile(),currentFile().replace(/\.jsonl$/,".closed.jsonl"));segment++;segmentBytes=0;}
    let text="",count=0,bytes=0;while(cursor<batch.length){const size=Buffer.byteLength(batch[cursor]);if(bytes+size>limits.segmentBytes-segmentBytes)break;text+=batch[cursor++];bytes+=size;count++;}
    if(!count){loss("record");cursor++;continue;}if(!await trim(bytes)){loss("storage",count);limited=true;continue;}await fsp.appendFile(currentFile(),text,{encoding:"utf8",mode:0o600});segmentBytes+=bytes;diskBytes+=bytes;
  }writeError=limited?"Достигнут предел хранилища; активные и чужие сегменты сохранены.":null;}finally{await release();}}
async function flush(){if(flushing)return flushing;
  const now=Date.now();for(const [id,item] of lastValues)if(item.repeat&&now-item.lastAt>1000){const count=item.repeat;item.repeat=0;enqueue(event(id,item.category,item.level,{observation:"repeat-summary",eventType:item.eventType,repeated:count,summary:true}),false);}
  if(!queue.length)return persistStatus();const batch=queue.splice(0,Math.min(queue.length,100));inFlight=batch.length;flushing=(async()=>{try{await writeBatch(batch);}catch(cause){writeError=cause.message;loss("transport",batch.length);}finally{inFlight=0;await persistStatus();flushing=null;}})();return flushing;
}
async function persistStatus(){const data=diagnostics(),{timestamp,...stable}=data,signature=JSON.stringify(stable);if(signature===statusSignature)return;statusSignature=signature;try{await fsp.mkdir(config.eventsRoot,{recursive:true});await fsp.writeFile(statusFile,JSON.stringify(data),{encoding:"utf8",mode:0o600});}catch(cause){writeError=cause.message;}}
const timer=setInterval(()=>{void flush();},250);timer.unref();
process.on("beforeExit",async()=>{while(queue.length||flushing)await flush();if(!retired&&segmentBytes){retired=true;try{const release=await lock();try{await fsp.rename(currentFile(),currentFile().replace(/\.jsonl$/,".closed.jsonl"));segment++;segmentBytes=0;}finally{await release();}}catch(cause){writeError=cause.message;}}});
module.exports={enabled,emit,observe,diagnostics,captureValues,flush};
