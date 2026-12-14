'use strict';
const path=require('node:path');
const {invariant}=require('../multi-project/errors');
const {savedRevision,savedPage,savedFields}=require('../multi-project/control-center-read-utils');
const {sameThreadOwner}=require('./thread-registry');
const {notifyObservers}=require('../multi-project/notify-observers');
const nativeIdentity=require('./native-message-binding');
const activities=require('./public-activity');
const validId=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=250&&!/[\r\n\0]/u.test(value);
const rootKey=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
const sameRoot=(a,b)=>typeof a==='string'&&typeof b==='string'&&rootKey(a)===rootKey(b);
const publicMessage=message=>({...nativeIdentity.normalize(message),...Object.fromEntries(Object.entries(savedFields(message,['id','role','text','createdAt','streaming','stopped','commentary','progressMessage','activityProgress','activityType','conciseText','detailedText'])).filter(([,value])=>value===null||['string','boolean'].includes(typeof value)))});
function diagnostic(service,error){try{service.logEvent?.({level:'warn',category:'codex',action:'managed-observation-failed',message:'Не удалось обновить отображаемую историю рабочего чата.',data:{code:'OPTIONAL_MANAGED_DISPLAY_FAILED'}});}catch{}}
function safe(service,operation){try{return operation();}catch(error){diagnostic(service,error);return null;}}
async function prepare(service,runtime,stream,options){
 try{
  if((options.ownerKind||'smart-memory')!=='smart-memory')return null;
  runtime.managedDisplayOwned=true;
  const generation=(runtime.managedObservationGeneration||0)+1;runtime.managedObservationGeneration=generation;runtime.managedObservation=null;
  if(![options.taskId,options.runId,options.role].every(validId)||!service.managedObservationProject)return null;
  const sourceRoot=runtime.projectPath,owner=service.managedConversationOwner(options);
  const projectId=await service.managedObservationProject(sourceRoot);
  if(!validId(projectId))return null;
  const source=await service.registry.readOwnedThreadReadonly(sourceRoot,runtime.threadId,{owner,withSnapshot:false,maxBytes:2*1024*1024});
  if(!sameThreadOwner(source.owner,owner)||runtime.managedObservationGeneration!==generation||!sameRoot(runtime.projectPath,sourceRoot))return null;
  const displayIdentity=savedRevision([rootKey(sourceRoot),projectId,owner]);
  if(runtime.managedDisplayIdentity!==displayIdentity){runtime.managedRetainedTurnBindings=[];runtime.managedDisplaySnapshot=null;runtime.managedDisplayIdentity=displayIdentity;}
  const address=Object.freeze({sourceRoot,projectId,taskId:options.taskId,runId:options.runId,role:options.role,threadId:runtime.threadId,owner:Object.freeze({...owner}),stream,generation});
  // Transfer the same bounded display buffer between invocations; live reads
  // still filter to this exact turn. Do not accumulate a second thread history.
  const prior=runtime.managedDisplaySnapshot,publicActivities=prior?.publicActivities||[];
  if(prior){const {publicActivities:ignored,...rest}=prior;runtime.managedDisplaySnapshot=rest;}
  const observation={address,turnId:null,bindings:new Map(),dropped:0,terminal:false,publicActivities,publicActivityRetention:activities.retention(prior?.publicActivityRetention)};
  runtime.managedObservation=observation;return observation;
 }catch(error){diagnostic(service,error);return null;}
}
function current(runtime,observation){return !!observation&&runtime.managedObservation===observation&&runtime.managedObservationGeneration===observation.address.generation&&runtime.threadId===observation.address.threadId&&sameRoot(runtime.projectPath,observation.address.sourceRoot);}
function capabilityMatches(capability,address,turnId){return capability?.turnId===turnId&&capability.threadId===address.threadId&&capability.taskId===address.taskId&&capability.runId===address.runId&&sameRoot(capability.projectRoot,address.sourceRoot);}
function confirm(runtime,observation,turnId,started=null){
 if(!current(runtime,observation)||!validId(turnId)||turnId.startsWith('starting-'))return false;
 const native=observation.address.stream.active;
 if(!(started?.threadId===observation.address.threadId&&started.turnId===turnId)&&(native?.threadId!==observation.address.threadId||native.turnId!==turnId||native.settled))return false;
 if(observation.turnId&&observation.turnId!==turnId)return false;
 observation.turnId=turnId;return true;
}
function bind(service,runtime,observation,{messageId,itemId=null,turnId=null,local=false}){
 safe(service,()=>{
  if(!current(runtime,observation)||observation.terminal||runtime.stream!==observation.address.stream)return;
  if(!local&&!confirm(runtime,observation,turnId))return;
  if(local&&!observation.turnId)return;
  const a=observation.address,cap=service.turnCapabilities?.get(observation.turnId),pending=service.pendingTurnCapabilities?.get(a.threadId);
  if(!capabilityMatches(cap,a,observation.turnId)&&!(pending?.threadId===a.threadId&&pending.taskId===a.taskId&&pending.runId===a.runId&&sameRoot(pending.projectRoot,a.sourceRoot)&&a.stream.active?.threadId===a.threadId&&a.stream.active.turnId===observation.turnId))return;
  if(!validId(messageId))return;
  const previous=observation.bindings.get(messageId);
  if(previous&&previous.itemId!==null&&previous.itemId!==itemId)return;
  const message=runtime.messages.find(row=>row.id===messageId);if(!message)return;
  if(local){
   if(message.nativeBinding?.source==='stream-notification'||message.nativeBinding?.source==='validation')return;
   const refs=nativeIdentity.make({threadId:a.threadId,turnId:observation.turnId,source:'native-invocation-start',provenance:'captured-start',reason:'native-item-not-recorded',projectId:a.projectId,taskId:a.taskId,runId:a.runId,nativeRole:a.role});
   Object.assign(message,nativeIdentity.merge(message,refs,{threadId:a.threadId}));
  }
  observation.bindings.set(messageId,{turnId:observation.turnId,itemId:validId(itemId)?itemId:null,...(!validId(itemId)?{itemBindingReason:'local-invocation-message'}:{}),message:publicMessage(message)});
  while(observation.bindings.size>1000){observation.bindings.delete(observation.bindings.keys().next().value);observation.dropped++;}
 });
}
function notify(service,runtime,observation=runtime?.managedObservation){
 safe(service,()=>{
  if(!current(runtime,observation)||!observation.turnId)return;
  const a=observation.address;
  notifyObservers(service,'managed-observation-changed',{projectId:a.projectId,ownerType:'smart-memory',ownerId:a.taskId,taskId:a.taskId,runId:a.runId,role:a.role,threadId:a.threadId,turnId:observation.turnId,kind:'native'});
 });
}
function captureActivity(service,runtime,observation,event){
 // Never log sanitizer/listener exceptions: even their message may contain input.
 try{
  if(!current(runtime,observation)||observation.terminal||runtime.stream!==observation.address.stream)return;
  if(event.sourceItemLimit){observation.publicActivityRetention.sourceItemLimit=true;observation.publicActivityRetention.reasons=[...new Set([...observation.publicActivityRetention.reasons,'source-item-limit'])];return;}
  const identity=event.nativeIdentity;
  if(!identity?.itemId||!identity?.turnId||!confirm(runtime,observation,identity.turnId)){
   if(['commandExecution','fileChange'].includes(event.item?.type))observation.publicActivityRetention.reasons=[...new Set([...observation.publicActivityRetention.reasons,'identity-unavailable'])];
   return;
  }
  const a=observation.address,cap=service.turnCapabilities?.get(identity.turnId),pending=service.pendingTurnCapabilities?.get(a.threadId);
  if(!capabilityMatches(cap,a,identity.turnId)&&!(pending?.threadId===a.threadId&&pending.taskId===a.taskId&&pending.runId===a.runId&&sameRoot(pending.projectRoot,a.sourceRoot)))return;
  const row=activities.capture(event.item,identity,a,event.stage,new Date().toISOString(),event.eventTimes);if(!row)return;
  const index=observation.publicActivities.findIndex(old=>activities.key(old)===activities.key(row)),old=observation.publicActivities[index];
  if(old?.stage==='completed'&&row.stage==='started')return;
  // Completion augments explicitly supplied fields; missing output is not empty output.
  if(old){
   row.observedAt=old.observedAt;
   for(const key of ['command','displayCommand','startedAt'])if(row[key]===undefined&&old[key]!==undefined)row[key]=old[key];
   for(const key of ['status','exitCode','durationMs'])if(!Object.hasOwn(event.item,key)&&old[key]!==undefined)row[key]=old[key];
   if(row.command?.availability==='recorded')row.commandAvailability='recorded-public-command';
   if(row.output?.availability==='not-recorded'&&old.output?.availability==='recorded')row.output=old.output;
   if(row.boundary)row.boundary={...old.boundary,...row.boundary,...(old.boundary?.sensitiveSource?{sensitiveSource:true}:{})};
   if(row.boundary?.sensitiveSource)row.output={availability:'unavailable',reason:'redacted-or-sensitive'};
   if(row.itemType==='fileChange'&&!Array.isArray(event.item.changes)&&!Array.isArray(event.item.files))for(const key of ['entries','entryCount','entriesTruncated'])row[key]=old[key];
  }
  const rows=[...observation.publicActivities];if(index<0)rows.push(row);else rows[index]=row;
  Object.assign(observation,activities.bounded(rows,observation.publicActivityRetention));
  service.queueTransientPatch(runtime,{observedAddress:observation,observationalOnly:true});
 }catch{}
}
async function read(service,options){
 const {projectRoot,projectId,taskId,runId,role,threadId,turnId,signal,limit=30,cursor=null,list='messages'}=options;
 invariant(['messages','activities'].includes(list),'TARGET_MISMATCH','Unknown managed live list.');
 invariant([projectId,taskId,runId,role,threadId].every(validId)&&typeof projectRoot==='string'&&path.isAbsolute(projectRoot)&&(turnId===undefined||validId(turnId)),'TARGET_MISMATCH','Exact managed live identity is required.');
 invariant(Number.isSafeInteger(limit)&&limit>=1&&limit<=100,'CENTER_READ_LIMIT','Invalid managed live page size.');
 const owner={kind:'smart-memory',ownerId:taskId,taskId,role};
 signal?.throwIfAborted();
 const check=async()=>{const source=await service.registry.readOwnedThreadReadonly(projectRoot,threadId,{owner,signal,withSnapshot:false,maxBytes:2*1024*1024});invariant(sameThreadOwner(source.owner,owner),'TARGET_MISMATCH','Managed live registry owner differs.');return source;};
 await check();
 const runtime=service.runtimes.get(threadId),observation=runtime?.managedObservation,a=observation?.address;
 const unavailable=()=>{invariant(!cursor,'CENTER_READ_CHANGED','Managed live source is no longer active.');return {available:false,source:'owned-native-runtime',threadId,turnId:turnId??null,[list]:{items:[],cursor:null,total:0},coverage:{complete:false,reason:'NO_EXACT_ACTIVE_OWNED_TURN'},terminalProof:false};};
 const matches=()=>current(runtime,observation)&&a.projectId===projectId&&a.taskId===taskId&&a.runId===runId&&a.role===role&&sameThreadOwner(a.owner,owner)&&sameRoot(a.sourceRoot,projectRoot)&&runtime.stream===a.stream&&!observation.terminal&&a.stream.active?.threadId===threadId&&a.stream.active?.turnId===observation.turnId&&a.stream.active?.settled!==true&&validId(observation.turnId)&&!observation.turnId.startsWith('starting-')&&(turnId===undefined||turnId===observation.turnId)&&capabilityMatches(service.turnCapabilities?.get(observation.turnId),a,observation.turnId);
 if(!observation||!matches())return unavailable();
 // Capture detached public strings synchronously, before the second owner await.
 const rows=[];const unbound=runtime.messages.filter(message=>!observation.bindings.has(message.id)).length;
 if(list==='activities')for(const raw of observation.publicActivities){const row=activities.normalize(raw);if(row&&row.projectId===projectId&&row.taskId===taskId&&row.runId===runId&&row.nativeRole===role&&row.threadId===threadId&&row.turnId===observation.turnId)rows.push(row);}
 else for(const {message,...binding} of observation.bindings.values())rows.push({...message,...binding,threadId,nativeRole:role,binding:'observed-invocation-message'});
 const revision=savedRevision([a.projectId,a.taskId,a.runId,a.role,a.threadId,a.generation,observation.turnId,options.channel??null,list,runtime.status,rows,observation.dropped,observation.publicActivityRetention]);
 const page=savedPage(rows,{section:'managed-live',channel:threadId,limit,cursor},revision);
 const result={available:true,source:'owned-native-runtime',threadId,turnId:observation.turnId,role,revision,sourceRevision:revision,[list]:page,...(list==='activities'?{availability:'recorded',publicActivityRetention:activities.selectedRetention(rows,observation.publicActivityRetention)}:{}),coverage:{complete:list==='messages'&&observation.dropped===0,droppedMessageCount:observation.dropped,unboundMessageCount:unbound,...(observation.dropped?{reason:'LIVE_BINDING_RETENTION'}:list==='activities'?{reason:'PUBLIC_PROVIDER_COMPLETENESS_UNKNOWN'}:{})},terminalProof:false};
 invariant(Buffer.byteLength(JSON.stringify(result))<=2*1024*1024,'CENTER_READ_LIMIT','Managed live page exceeds its byte budget.');
 await check();signal?.throwIfAborted();
 invariant(matches(),'CENTER_READ_CHANGED','Managed live address changed during read.');
 return result;
}
function terminal(service,runtime,observation,outcome,terminalConfirmed){
 safe(service,()=>{
  if(!current(runtime,observation))return;
  observation.terminal=true;
  if(observation.turnId&&(observation.bindings.size||observation.publicActivities.length)){
   const a=observation.address;
   const binding={version:1,projectId:a.projectId,owner:{...a.owner},taskId:a.taskId,runId:a.runId,role:a.role,threadId:a.threadId,turnId:observation.turnId,observedOutcome:outcome,terminalConfirmed:terminalConfirmed===true,observedAt:new Date().toISOString(),messageIds:[...observation.bindings.keys()],itemIds:observation.publicActivities.filter(row=>row.turnId===observation.turnId&&row.runId===a.runId&&row.nativeRole===a.role).map(row=>row.itemId)};
   runtime.managedRetainedTurnBindings=[...(runtime.managedRetainedTurnBindings||[]).filter(row=>row.turnId!==binding.turnId),binding];
  }
  safe(service,()=>service.scheduleThreadSnapshot(runtime));
  notify(service,runtime,observation);
 });
}
function settleMessages(service,runtime,observation,{stopped=false}={}){
 safe(service,()=>{
  if(!current(runtime,observation))return;
  for(const binding of observation.bindings.values()){
   binding.message={...binding.message,streaming:false,...(stopped?{stopped:true}:{})};
  }
 });
}
function present(service,runtime,observation,messageId,patch){
 safe(service,()=>{
  if(!current(runtime,observation)||observation.terminal)return;
  const binding=observation.bindings.get(messageId);
  if(binding)binding.message={...binding.message,...publicMessage(patch)};
 });
}
module.exports={prepare,bind,confirm,notify,read,terminal,current,diagnostic,safe,publicMessage,settleMessages,present,captureActivity};
