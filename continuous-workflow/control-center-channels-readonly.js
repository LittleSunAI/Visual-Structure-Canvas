'use strict';
const {invariant}=require('../multi-project/errors');
const {savedRevision,savedFields,savedPage}=require('../multi-project/control-center-read-utils');
const {sameThreadOwner}=require('../codex/thread-registry');
const nativeIdentity=require('../codex/native-message-binding');

// This is a display manifest of ONE already-verified run, not a thread finder.
// In particular replacementOf does not carry the original conversation role.
const validId=(value,max=250)=>typeof value==='string'&&value.length>0&&value.length<=max&&value.trim()===value&&!/[\r\n\0]/u.test(value);
const ownerFor=(taskId,role)=>({kind:'smart-memory',ownerId:taskId,taskId,role});
const compare=(left,right)=>{const a=left??'',b=right??'';return a<b?-1:a>b?1:0;};
function buildChannelManifest({state,projectId,taskId,runId}){
 const entries=new Map(),issues=[],contexts=state?.workerContexts??{},roleConflicts=new Set(),blockedTurns=new Map();
 const belongs=value=>['projectId','taskId','runId'].every(key=>value?.[key]===undefined||value[key]==={projectId,taskId,runId}[key]);
 // Negative saved facts apply to the identity, not just an invalid manifest
 // row: a valid parent/current row must not erase a contradictory receipt.
 const blockForeignTurn=(value,parent=value)=>{
  if((!belongs(value)||!belongs(parent))&&validId(value?.threadId)&&validId(value?.turnId)){
   if(!blockedTurns.has(value.threadId))blockedTurns.set(value.threadId,new Set());
   blockedTurns.get(value.threadId).add(value.turnId);
  }
 };
 const add=({threadId,role,contextKey=null,current=false,ref,turns=[],invalid=false})=>{
  const reasons=[];
  if(!validId(threadId)||!validId(role)||contextKey!==null&&!validId(contextKey,1024)||invalid)reasons.push('SAVED_CHANNEL_BINDING_INCOMPLETE');
  const key=JSON.stringify([role??null,threadId??null,contextKey]),existing=reasons.length?null:entries.get(key);
  if(existing){existing.current||=current;existing.provenance.push(ref);existing.turnIds.push(...turns);existing.reasons.push(...reasons);return;}
  entries.set(reasons.length?key+':partial:'+entries.size:key,{threadId:threadId??null,role:role??null,contextKey,current,provenance:[ref],turnIds:[...turns],reasons});
 };
 for(const [contextKey,worker]of Object.entries(contexts)){
  const active=state?.lightweightFlow?.current,part=state?.partSnapshot;
  const liveBound=validId(state?.activeTurnId)&&(active?.contextKey===contextKey||part?.contextKey===contextKey)&&[active,part].every(value=>belongs(value)&&(value?.contextKey===undefined||value.contextKey===contextKey)&&(value?.threadId===undefined||value.threadId===worker?.contextId)&&(value?.role===undefined||value.role===worker?.kind));
  add({threadId:worker?.contextId,role:worker?.kind,contextKey,current:true,invalid:!belongs(worker),turns:liveBound?[state.activeTurnId]:[],ref:{source:'workerContexts',...savedFields(worker,['createdAt','lastPartId','lastOperationKind','lastPurposeCode','lastAssignmentId']),...(liveBound?{turnId:state.activeTurnId}:{} )}});
 }
 for(const part of Array.isArray(state?.completedParts)?state.completedParts:[]){
  const refs={source:'completedParts',...savedFields(part,['partId','contractId','generation','contextKey','settingsRevision','modelProfile','actualModelProfile','completedAt'])};
  const receipts=Array.isArray(part?.nativeTurnReceipts)?part.nativeTurnReceipts:[];
  blockForeignTurn(part);
  if(part?.threadId!==undefined||!receipts.length)add({threadId:part?.threadId,role:part?.role,contextKey:part?.contextKey??null,turns:validId(part?.turnId)?[part.turnId]:[],invalid:!belongs(part)||part?.turnId!==undefined&&!validId(part.turnId),ref:{...refs,...savedFields(part,['turnId'])}});
  for(const receipt of receipts){
   blockForeignTurn(receipt,part);
   if(validId(receipt?.threadId)&&receipt?.role!==undefined&&receipt.role!==part?.role)roleConflicts.add(receipt.threadId);
   add({threadId:receipt?.threadId,role:part?.role,contextKey:part?.contextKey??null,turns:validId(receipt?.turnId)?[receipt.turnId]:[],invalid:!belongs(part)||!belongs(receipt)||receipt?.role!==undefined&&receipt.role!==part?.role||!validId(receipt?.turnId),ref:{...refs,source:'completedParts.nativeTurnReceipts',receipt:savedFields(receipt,['threadId','turnId','role','projectId','taskId','runId','modelId','reasoningEffort','status'])}});
  }
 }
 const rows=[...entries.values()],roles=new Map();
 for(const row of rows)if(validId(row.threadId)){if(!roles.has(row.threadId))roles.set(row.threadId,new Set());roles.get(row.threadId).add(row.role);}
 for(const row of rows){
  row.channelId=row.current&&row.provenance.every(ref=>ref.source==='workerContexts')?row.contextKey:'historical:'+row.threadId;
  row.historicalChannelId=validId(row.threadId)?'historical:'+row.threadId:null;
  if(roles.get(row.threadId)?.size>1||roleConflicts.has(row.threadId))row.reasons.push('SAVED_CHANNEL_ROLE_CONFLICT');
  if(Object.hasOwn(contexts,row.historicalChannelId))row.reasons.push('SAVED_CHANNEL_ID_CONFLICT');
  row.blockedTurnIds=[...(blockedTurns.get(row.threadId)??[])].sort(compare);
  row.turnIds=[...new Set(row.turnIds)].filter(turnId=>!blockedTurns.get(row.threadId)?.has(turnId)).sort(compare);row.reasons=[...new Set(row.reasons)];
  row.selectable=!row.reasons.length;row.retainedTurns='retained-turns-not-enumerated';
  if(!row.selectable)issues.push({code:'MANAGED_CHANNEL_BINDING_PARTIAL',channelId:row.channelId,reasons:row.reasons});
  if(row.blockedTurnIds.length)issues.push({code:'MANAGED_CHANNEL_TURN_BINDING_CONFLICT',channelId:row.channelId,threadId:row.threadId,turnIds:row.blockedTurnIds});
 }
 rows.sort((a,b)=>compare(a.channelId,b.channelId)||compare(a.role,b.role)||compare(a.threadId,b.threadId)||compare(a.contextKey,b.contextKey));
 return {rows,issues};
}

// Optional retainedTurnBindings are observational invocation identities, never
// execution receipts. No position, timestamp, message role or model is a turn ID.
// Each entry explicitly saves projectId/taskId/runId/role/threadId/turnId, plus
// optional messageIds (locally observed invocation output). An optional owner
// must match the durable owner too. Missing metadata grants no new turn access.
function retainedBindings(snapshot,identity,owner){
 const groups=new Map(),invalidTurns=new Set(),messageTurns=new Map(),claimedMessageIds=new Set();
 const validMessageId=value=>typeof value==='string'&&value.length>0;
 let malformed=false;
 const raw=snapshot?.retainedTurnBindings;
 if(raw!==undefined&&!Array.isArray(raw))return {selected:[],blocked:new Set(),claimedMessageIds,invalid:true};
 for(const value of raw??[]){
  for(const id of Array.isArray(value?.messageIds)?value.messageIds:[])if(validMessageId(id)){
   claimedMessageIds.add(id);
   if(!messageTurns.has(id))messageTurns.set(id,new Set());messageTurns.get(id).add(value.turnId);
  }
  if(!validId(value?.turnId)){malformed=true;continue;}
  const valid=['projectId','taskId','role','threadId'].every(key=>value[key]===identity[key])&&validId(value.runId)&&(value.version===undefined||value.version===1)&&(value.observedOutcome===undefined||['completed','failed','interrupted','error-unconfirmed'].includes(value.observedOutcome))&&(value.terminalConfirmed===undefined||typeof value.terminalConfirmed==='boolean')&&(value.observedAt===undefined||typeof value.observedAt==='string'&&value.observedAt.length<=100)&&(value.owner===undefined||sameThreadOwner(value.owner,owner))&&(value.messageIds===undefined||Array.isArray(value.messageIds)&&value.messageIds.every(validMessageId));
  if(!valid){invalidTurns.add(value.turnId);continue;}
  const binding={...savedFields(value,['version','projectId','taskId','runId','role','threadId','turnId','observedOutcome','terminalConfirmed','observedAt']),...(value.owner?{owner}:{}),...(Array.isArray(value.itemIds)&&value.itemIds.length<=100&&value.itemIds.every(validMessageId)?{itemIds:[...new Set(value.itemIds)].sort(compare)}:{}),messageIds:[...new Set(value.messageIds??[])].sort(compare)};
  const previous=groups.get(value.turnId);
  if(previous&&savedRevision(previous)!==savedRevision(binding))invalidTurns.add(value.turnId);
  else groups.set(value.turnId,binding);
 }
 for(const turns of messageTurns.values())if(turns.size>1)for(const turn of turns)invalidTurns.add(turn);
 const selected=[],blocked=new Set(invalidTurns);
 for(const binding of groups.values())if(binding.runId!==identity.runId)blocked.add(binding.turnId);else if(!blocked.has(binding.turnId))selected.push(binding);
 return {selected,blocked,claimedMessageIds,invalid:malformed||invalidTurns.size>0};
}

async function readSavedChannels({snapshot,context,target,registry,liveRead=null}){
 const {task,state,selectedRunId:runId}=snapshot,taskId=task.taskId,{signal}=target,projectId=context.projectId;
 signal?.throwIfAborted();
 invariant(taskId===(target.taskId??target.ownerId)&&(target.projectId===undefined||target.projectId===projectId)&&(target.runId===undefined||target.runId===runId)&&(!state||state.taskId===taskId&&state.runId===runId),'TARGET_MISMATCH','Native channels belong to another task, project or run.');
 for(const key of ['threadId','turnId'])invariant(target[key]===undefined||validId(target[key]),'TARGET_MISMATCH','Invalid native channel identity.');
 invariant(target.channel===undefined||validId(target.channel,1024),'TARGET_MISMATCH','Invalid native channel selection.');
 invariant(target.list===undefined||['channels','messages','activities'].includes(target.list),'TARGET_MISMATCH','Unknown native channel list.');
 invariant(Number.isSafeInteger(target.limit??30)&&(target.limit??30)>0&&(target.limit??30)<=100,'CENTER_READ_LIMIT','Invalid native display page size.');
 const manifest=buildChannelManifest({state,projectId,taskId,runId}),issues=[...manifest.issues];
 if(target.list==='channels'){
  invariant(target.threadId===undefined&&target.turnId===undefined,'TARGET_MISMATCH','Channel manifest is not a transcript selection.');
  invariant(registry,'CENTER_SECTION_UNAVAILABLE','Native managed worker snapshot owner is unavailable.');
  const source=await registry.readBucketReadonly(context.sourceRoot,{signal,maxBytes:2*1024*1024});
  const bindings=manifest.rows.map(row=>[row.threadId,source.bucket?.threadOwners?.[row.threadId]??null]);
  const revision=savedRevision([projectId,taskId,runId,'channels',manifest.rows,bindings]);
  const channels=savedPage(manifest.rows,target,revision);
  channels.items=channels.items.map(row=>{const matches=sameThreadOwner(source.bucket?.threadOwners?.[row.threadId],ownerFor(taskId,row.role));return {...row,selectable:row.selectable&&matches,reasons:[...row.reasons,...(!matches?['REGISTRY_OWNER_MISMATCH']:[])]};});
  if(channels.items.some(row=>!row.selectable))issues.push({code:'MANAGED_CHANNEL_OWNER_NOT_RECORDED'});
  issues.push(...(source.coverage.issues??[]),{code:'MANAGED_CHANNEL_HISTORY_INCOMPLETE',reason:'retained-turns-not-enumerated'});
  return {revision,issues,data:{scope:'selected-run-channel-manifest',channels,sourceCoverage:source.coverage,fullThreadHistoryKnown:false}};
 }
 const channel=target.channel;
 const aliases=manifest.rows.filter(row=>row.historicalChannelId===channel);
 invariant(!aliases.length||!Object.hasOwn(state?.workerContexts??{},channel),'TARGET_MISMATCH','Historical channel collides with a native context key.');
 let selected=aliases.length?aliases:manifest.rows.filter(row=>row.contextKey===channel&&(target.threadId!==undefined||row.current));
 if(target.threadId!==undefined)selected=selected.filter(row=>row.threadId===target.threadId);
 selected=selected.filter(row=>row.selectable);
 invariant(selected.length&&new Set(selected.map(row=>row.threadId)).size===1&&new Set(selected.map(row=>row.role)).size===1,'TARGET_MISMATCH','Select a known unambiguous native managed channel.');
 invariant(registry,'CENTER_SECTION_UNAVAILABLE','Native managed worker snapshot owner is unavailable.');
 const {threadId,role}=selected[0];
 invariant(target.role===undefined||target.role===role,'TARGET_MISMATCH','Requested role differs from original native owner.');
 const owner=ownerFor(taskId,role),identity={projectId,taskId,runId,role,threadId};
 const savedBlockedTurns=new Set(selected.flatMap(row=>row.blockedTurnIds));
 invariant(target.turnId===undefined||!savedBlockedTurns.has(target.turnId),'TARGET_MISMATCH','Saved native turn has a conflicting task or run binding.');
 // This API checks the durable ORIGINAL owner before opening any snapshot bytes,
 // and rechecks both owner and snapshot afterward. No writer cache or SDK read.
 const source=await registry.readOwnedThreadReadonly(context.sourceRoot,threadId,{owner,signal,maxBytes:2*1024*1024});
 const threadBindings=manifest.rows.filter(row=>row.threadId===threadId&&row.role===role&&row.selectable);
 const retained=retainedBindings(source.snapshot,identity,owner),known=new Set(threadBindings.flatMap(row=>row.turnIds));
 for(const turn of savedBlockedTurns)retained.blocked.add(turn);
 for(const binding of retained.selected)known.add(binding.turnId);
 for(const turn of retained.blocked)known.delete(turn);
 invariant(target.turnId===undefined||known.has(target.turnId),'TARGET_MISMATCH','Native turn is not bound to this selected run.');
 const liveTurn=target.turnId??(selected.some(row=>row.current&&row.turnIds.includes(state?.activeTurnId))?state.activeTurnId:null);
 let live={available:false,source:'owned-native-runtime',threadId,turnId:liveTurn,terminalProof:false,coverage:{complete:false,reason:'NO_EXACT_ACTIVE_OWNED_TURN'},[target.list==='activities'?'activities':'messages']:{items:[],cursor:null,total:0}};
 if(liveRead&&liveTurn)live=await liveRead({projectRoot:context.sourceRoot,...identity,turnId:liveTurn,signal,limit:target.limit??30,cursor:target.liveCursor??null,list:target.list==='activities'?'activities':'messages',channel});
 else invariant(target.liveCursor===undefined||target.liveCursor===null,'CENTER_READ_CHANGED','Managed live source is no longer active.');
 const refs=retained.selected.filter(row=>known.has(row.turnId)),byMessage=new Map();
 if(target.list==='activities'){
  const activity=require('../codex/public-activity'),rows=[];
  for(const raw of source.snapshot?.publicActivities??[]){
   const row=activity.normalize(raw);if(!row){issues.push({code:'MANAGED_PUBLIC_ACTIVITY_INVALID'});continue;}
   if(['projectId','taskId','runId','threadId'].some(key=>row[key]!==identity[key])||row.nativeRole!==role||!sameThreadOwner(row.owner,owner)||!known.has(row.turnId)||target.turnId!==undefined&&row.turnId!==target.turnId)continue;
   // A failed invocation has no completedPart. It must match its exact saved
   // owner binding, including the item, rather than borrowing another run.
   const nativeTurn=threadBindings.some(binding=>binding.turnIds.includes(row.turnId));
   if(!nativeTurn&&!refs.some(ref=>ref.turnId===row.turnId&&ref.itemIds?.includes(row.itemId)))continue;
   rows.push(row);
  }
  const revision=savedRevision([projectId,taskId,runId,channel,role,threadId,target.turnId??null,'activities',source.sourceRevision,threadBindings,refs]);
  const availability=source.snapshot?.publicActivities===undefined?'legacy-not-recorded':'recorded';
  issues.push(...(source.coverage.issues||[]),{code:'MANAGED_PUBLIC_ACTIVITY_PARTIAL',reason:availability==='legacy-not-recorded'?availability:'provider-completeness-unknown'});
  if(retained.invalid)issues.push({code:'MANAGED_RETAINED_TURN_BINDING_PARTIAL'});
  return {revision,issues,identity:{threadId,...savedFields(target,['turnId'])},data:{scope:'saved-native-managed-worker-activities',channel,role,threadId,runId,availability,activities:savedPage(rows,target,revision),publicActivityRetention:activity.selectedRetention(rows,source.snapshot?.publicActivityRetention),live,sourceCoverage:{...source.coverage,complete:false},fullThreadHistoryKnown:false}};
 }
 for(const ref of refs)for(const id of ref.messageIds)byMessage.set(id,ref.turnId);
 const messages=[];
 for(const raw of source.snapshot?.messages??[]){
  const message=nativeIdentity.sanitize(raw,{...identity,nativeRole:role});
  if(message.nativeBinding?.reason==='native-owner-conflict'){issues.push({code:'MANAGED_MESSAGE_NATIVE_BINDING_CONFLICT',messageId:message.id});continue;}
  const invalidNative=message.nativeBinding?.source==='validation'&&message.nativeBinding?.provenance==='invalid';
  if(invalidNative)issues.push({code:'MANAGED_MESSAGE_NATIVE_BINDING_INVALID',messageId:message.id});
  if(message.nativeBinding===undefined)message.nativeIdentityStatus='legacy-not-recorded';
  if(invalidNative){
   if(target.turnId===undefined)messages.push({...message,binding:'unknown-run',scope:'saved-owned-thread-unbound',provenance:'saved-native-managed-worker-snapshot',turnRefs:[]});
   continue;
  }
  if(['projectId','taskId','runId','threadId'].some(key=>message[key]!==undefined&&message[key]!==identity[key]))continue;
  if(message.turnId!==undefined&&message.turnId!==null&&!validId(message.turnId))continue;
  const explicit=validId(message.turnId),observed=byMessage.get(message.id),turnId=explicit?message.turnId:observed;
  // A saved invocation belonging to another run is not a legacy unknown row.
  if(retained.claimedMessageIds.has(message.id)&&observed===undefined)continue;
  if(explicit&&observed&&observed!==message.turnId){issues.push({code:'MANAGED_MESSAGE_NATIVE_BINDING_CONFLICT',messageId:message.id});continue;}
  if(turnId!==undefined){
   if(!known.has(turnId)||target.turnId!==undefined&&target.turnId!==turnId)continue;
   messages.push({...message,binding:explicit?'native-turn':'observed-invocation-message',scope:explicit?'selected-run-native-turn':'selected-run-observed-invocation',provenance:'saved-native-managed-worker-snapshot',turnRefs:[{...identity,turnId}]});
  }else if(target.turnId===undefined&&(message.turnId===undefined||message.turnId===null))messages.push({...message,binding:'unknown-run',scope:'saved-owned-thread-unbound',provenance:'saved-native-managed-worker-snapshot',turnRefs:[]});
 }
 const policy={knownTurnIds:[...known].sort(compare),retainedTurnBindings:refs,blockedTurnIds:[...retained.blocked].sort(compare),claimedMessageIds:[...retained.claimedMessageIds].sort(compare),legacy:'unknown-run'};
 const revision=savedRevision([projectId,taskId,runId,channel,role,threadId,target.turnId??null,target.list??null,source.sourceRevision,threadBindings,policy]);
 issues.push(...(source.coverage.issues??[]),{code:'MANAGED_WORKER_SNAPSHOT_NOT_FULL_SERVER_HISTORY'});
 if(retained.invalid)issues.push({code:'MANAGED_RETAINED_TURN_BINDING_PARTIAL'});
 if(target.turnId!==undefined&&!messages.length)issues.push({code:'MANAGED_WORKER_TURN_NOT_RECORDED',threadId,turnId:target.turnId});
 if(messages.some(row=>row.binding==='unknown-run'))issues.push({code:'MANAGED_WORKER_MESSAGE_RUN_NOT_RECORDED'});
 signal?.throwIfAborted();
 return {revision,issues,identity:{threadId,...savedFields(target,['turnId'])},data:{scope:'saved-native-managed-worker-snapshot',channel,role,threadId,runId,channelBindings:selected,contextKeys:[...new Set(selected.map(row=>row.contextKey).filter(key=>key!==null))],turnIds:policy.knownTurnIds,retainedTurnBindings:refs,messages:savedPage(messages,target,revision),retention:require('../codex/managed-display-snapshot').metadata({retention:source.snapshot?.retention}).retention??{reason:'unknown'},live,sourceCoverage:source.coverage,fullThreadHistoryKnown:false}};
}
module.exports={buildChannelManifest,readSavedChannels};
