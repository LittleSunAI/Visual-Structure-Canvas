"use strict";
const ACTIVE=new Set(["running","pausing","unconfirmed","queued-capacity","queued-resource"]);
const priority=status=>status==="unconfirmed"?5:status==="pausing"?4:ACTIVE.has(status)?3:0;
// A typed receipt proof from the native polygon owner, cross-checked against
// the exact retained queue attempt. Generic paused labels or missing activity
// are not a stop proof; unknown requests and live effects still take priority.
function verifiedPolygonHold(card,pending,localKnown){
 const h=card.nativeExecutionHold;if(!localKnown||card.ownerType!=='experimental-testing'||card.nativeKind!=='testing-task'||!h||h.schemaVersion!==1||Object.keys(h).length!==13||Object.keys(h.nativeRef||{}).length!==2||h.held!==true||h.effectStopped!==true||typeof h.stopProofRequired!=='boolean'||!/^sha256:[a-f0-9]{64}$/u.test(h.sourceRevision||'')||h.projectId!==card.projectId||h.ownerType!==card.ownerType||h.ownerId!==card.ownerId||h.taskId!==card.ownerId||card.operationId!==undefined&&card.operationId!==h.operationId||!Number.isSafeInteger(h.attempt)||h.attempt<1||h.nativeRef?.taskId!==h.taskId||h.nativeRef?.operationId!==h.operationId)return false;
 const jobs=pending.filter(j=>j.projectId===h.projectId&&j.ownerType===h.ownerType&&j.ownerId===h.ownerId&&j.jobId===h.jobId&&j.attempt===h.attempt&&JSON.stringify(j.nativeRef)===JSON.stringify(h.nativeRef));return jobs.length===1&&jobs[0].manualPaused===true&&jobs[0].resourceLease&&!jobs[0].stopRequested&&!['completed','cancelled','error','unconfirmed'].includes(jobs[0].state);
}
const identity=item=>JSON.stringify([item.projectId,item.ownerType,item.ownerId]);
function verifiedPolygonPreparationHold(card,pending,localKnown,queueSnapshot){
 const h=card.nativeExecutionHold;if(!localKnown||card.ownerType!=='experimental-testing'||card.nativeKind!=='testing-preparation'||!h||h.schemaVersion!==1||Object.keys(h).length!==12||Object.keys(h.nativeRef||{}).length!==1||h.held!==true||h.effectStopped!==true||typeof h.stopProofRequired!=='boolean'||!/^sha256:[a-f0-9]{64}$/u.test(h.sourceRevision||'')||h.projectId!==card.projectId||h.ownerType!==card.ownerType||h.ownerId!=='preparation:'+card.projectId||h.operationId!==card.ownerId||h.operationId!==card.operationId||!Number.isSafeInteger(h.attempt)||h.attempt<1||h.nativeRef.operationId!==h.operationId)return false;
 const jobs=pending.filter(job=>job.projectId===h.projectId&&job.ownerType===h.ownerType&&job.ownerId===h.ownerId&&job.jobId===h.jobId&&job.attempt===h.attempt&&JSON.stringify(job.nativeRef)===JSON.stringify(h.nativeRef));return jobs.length===1&&(jobs[0].manualPaused===true||queueSnapshot.globalPaused===true||queueSnapshot.pausedProjects?.includes(h.projectId))&&jobs[0].resourceLease&&!jobs[0].stopRequested&&!['completed','cancelled','error','unconfirmed'].includes(jobs[0].state);
}
function verifiedLoggingHold(card,pending,localKnown){
 const h=card.nativeExecutionHold;if(!localKnown||card.ownerType!=='project-logging'||card.nativeKind!=='logging-operation'||!h||h.schemaVersion!==1||Object.keys(h).length!==13||Object.keys(h.nativeRef||{}).length!==2||h.held!==true||h.effectStopped!==true||typeof h.stopProofRequired!=='boolean'||!/^sha256:[a-f0-9]{64}$/u.test(h.sourceRevision||'')||h.sourceRevision!==card.revision||h.projectId!==card.projectId||h.ownerType!==card.ownerType||h.ownerId!==card.ownerId||h.operationId!==card.ownerId||h.operationId!==card.operationId||!Number.isSafeInteger(h.attempt)||h.attempt<1||h.nativeRef?.operationId!==h.operationId||h.nativeRef?.invocationId!==h.invocationId)return false;
 const jobs=pending.filter(job=>job.projectId===h.projectId&&job.ownerType===h.ownerType&&job.ownerId===h.ownerId&&job.jobId===h.jobId&&job.attempt===h.attempt&&JSON.stringify(job.nativeRef)===JSON.stringify(h.nativeRef));return jobs.length===1&&jobs[0].manualPaused===true&&jobs[0].resourceLease&&!jobs[0].stopRequested&&!['completed','cancelled','error','unconfirmed'].includes(jobs[0].state);
}
function verifiedCleanupHold(card,pending,localKnown){
 const h=card.nativeExecutionHold;if(!localKnown||card.ownerType!=='project-cleanup'||card.nativeKind!=='cleanup-session'||!h||h.schemaVersion!==1||Object.keys(h).length!==13||Object.keys(h.nativeRef||{}).length!==2||h.held!==true||h.effectStopped!==true||typeof h.stopProofRequired!=='boolean'||!/^sha256:[a-f0-9]{64}$/u.test(h.sourceRevision||'')||h.sourceRevision!==card.revision||h.projectId!==card.projectId||h.ownerType!==card.ownerType||h.ownerId!==card.ownerId||h.sessionId!==card.ownerId||h.sessionId!==card.sessionId||!Number.isSafeInteger(h.attempt)||h.attempt<1||h.nativeRef?.sessionId!==h.sessionId||h.nativeRef?.operationId!==h.operationId)return false;
 const jobs=pending.filter(job=>job.projectId===h.projectId&&job.ownerType===h.ownerType&&job.ownerId===h.ownerId&&job.jobId===h.jobId&&job.attempt===h.attempt&&JSON.stringify(job.nativeRef)===JSON.stringify(h.nativeRef));return jobs.length===1&&jobs[0].manualPaused===true&&jobs[0].resourceLease&&!jobs[0].stopRequested&&!['completed','cancelled','error','unconfirmed'].includes(jobs[0].state);
}
const {queueRecord}=require('./tool-queue-control-adapter');
// Readonly display identity only. A direct first ordinary turn is admitted
// before its thread exists, so its durable owner can be the renderer command.
// The broker's exact native dispatch binds that effect to the saved thread.
// Keep admission/control/recovery ownership and parent leases unchanged.
function displayExecutionOwner(item){
 const ownerType=item.resourceParent?.parentOwnerType||String(item.ownerType).replace(/-turn$/u,''),ownerId=item.resourceParent?.parentOwnerId||item.ownerId,turn=item.nativeDispatch;
 if(!item.resourceParent&&ownerType==='ordinary-chat'&&item.requiresModel===true&&typeof turn?.threadId==='string'&&turn.threadId&&typeof turn.turnId==='string'&&turn.turnId)return {...item,ownerType,ownerId:turn.threadId};
 return {...item,ownerType,ownerId};
}
function createNativeTargetMatcher(queueSnapshot){
 const leases=new Map(),leaseKey=(item,lease)=>JSON.stringify([item.projectId,item.ownerType,item.ownerId,lease.leaseId,lease.generation]);
 for(const job of queueSnapshot.jobs||[])if(job.resourceLease){const key=leaseKey(job,job.resourceLease),old=leases.get(key);leases.set(key,leases.has(key)&&(old===null||JSON.stringify(old)!==JSON.stringify(job.nativeRef))?null:job.nativeRef);}
 const owner=displayExecutionOwner;
 const reference=item=>item.nativeRef||(item.resourceParent?leases.get(leaseKey(owner(item),item.resourceParent)):item.workspaceId&&item.operationId&&item.planWorkspaceId?{workspaceId:item.workspaceId,operationId:item.operationId,planWorkspaceId:item.planWorkspaceId}:null);
 const matches=(target,item)=>{
  const canonical=owner(item);if(identity(target)!==identity(canonical))return false;
  if(target.commandFingerprint!==undefined&&target.commandFingerprint!==item.commandFingerprint)return false;
  if(!target.nativeRef)return true;
  const ref=reference(item);
  return Boolean(ref&&Object.entries(target.nativeRef).every(([key,value])=>ref[key]===value));
 };
 return Object.assign(matches,{reference,hasReference:(target,item)=>target.commandFingerprint!==undefined?typeof item.commandFingerprint==='string'&&/^[a-f0-9]{64}$/u.test(item.commandFingerprint):Boolean(reference(item))});
}
function executionRecords(requests){
 const records=new Map();
 for(const item of requests){
  const parent=item.resourceParent,turn=String(item.ownerType).endsWith("-turn"),record={...item,ownerType:parent?.parentOwnerType||(turn?item.ownerType.slice(0,-5):item.ownerType),ownerId:parent?.parentOwnerId||item.ownerId,revision:Number(item.finishedAt||item.startedAt||item.acceptedAt||0),rawStatus:item.status};
  const key=identity(record),previous=records.get(key);
  if(!previous||priority(record.status)>priority(previous.status)||priority(record.status)===priority(previous.status)&&record.revision>=previous.revision)records.set(key,record);
 }
 return [...records.values()];
}
function retainUnknownRecords(records,requests){
 for(const unknown of executionRecords(requests).filter(item=>item.status==="unconfirmed")){
  const current=records.find(item=>identity(item)===identity(unknown));
  if(current)Object.assign(current,{status:"unconfirmed",rawStatus:"unconfirmed",reasonCode:unknown.reasonCode,nativeEffect:unknown.nativeEffect,revision:Math.max(current.revision||0,unknown.revision)});
  else records.push(unknown);
 }
 return records;
}
function ownerAdmissions(requests,{projectId,ownerType,ownerId,commandFingerprint}){
 if(commandFingerprint!==undefined&&(typeof commandFingerprint!=='string'||!/^[a-f0-9]{64}$/u.test(commandFingerprint)))throw Object.assign(Error('Exact operation fingerprint is invalid.'),{code:'TARGET_MISMATCH'});
 return requests.filter(item=>(commandFingerprint===undefined||item.commandFingerprint===commandFingerprint)&&item.projectId===String(projectId)&&ACTIVE.has(item.status)&&((item.ownerType===String(ownerType)||item.ownerType===`${ownerType}-turn`)&&item.ownerId===String(ownerId)||item.resourceParent?.parentOwnerType===String(ownerType)&&item.resourceParent?.parentOwnerId===String(ownerId)));
}

// Display union only. Native cards supply their saved exact execution targets;
// a turn/queue item enriches that card instead of replacing native inventory.
// No admission, control, runtime, file read or new task is created here.
function localActivitySourceKnown(coverage,{ownerType,nativeKind}){
 if(coverage===null)return true; // Legacy internal union callers supply their own complete snapshot.
 const matches=type=>type===ownerType||type===ownerType+':'+nativeKind;
 return coverage.connected===true&&(coverage.ownerTypes===null||coverage.ownerTypes.some(matches))&&!coverage.issues.some(issue=>(issue.ownerType===null||issue.ownerType===ownerType)&&(!issue.nativeKind||issue.nativeKind===nativeKind));
}
function mergeNativeExecutionRecords({nativeRecords=[],queueSnapshot,admissionRequests=[],projectIds,projectBindings=[],verifiedLinks=[],liveOwners=[],localActivityCoverage=null}={}){
 const allowed=new Set(projectIds),cards=new Map(),fallbackCards=new Map(),issues=[],targets=new Map();
 let unmatchedTerminalQueue=0,unmatchedTerminalRequests=0;
 const boundProjects=new Map([...allowed].map(id=>[id,id]));
 for(const binding of projectBindings){if(!allowed.has(binding.projectId)||typeof binding.nativeProjectId!=='string'||!binding.nativeProjectId||boundProjects.has(binding.nativeProjectId)&&boundProjects.get(binding.nativeProjectId)!==binding.projectId){issues.push({code:'CENTER_NATIVE_PROJECT_BINDING_INVALID'});continue;}boundProjects.set(binding.nativeProjectId,binding.projectId);}
 const cardKey=item=>JSON.stringify([item.projectId,item.nativeProjectId||item.projectId,item.ownerType,item.nativeKind||'',item.ownerId]);
 const targetKey=target=>identity({projectId:target.projectId,ownerType:target.ownerType,ownerId:target.ownerId});
 const matchesTarget=createNativeTargetMatcher(queueSnapshot);
 for(const source of nativeRecords){
  if(!allowed.has(source.projectId)||source.nativeProjectId&&boundProjects.get(source.nativeProjectId)!==source.projectId||!source.ownerType||!source.ownerId){issues.push({code:'CENTER_NATIVE_IDENTITY_INVALID'});continue;}
  const key=cardKey(source);if(cards.has(key)){issues.push({code:'CENTER_NATIVE_IDENTITY_DUPLICATE'});continue;}
  const card={...structuredClone(source),allowedActions:[],execution:{queueJobs:[],requests:[],localOwners:[],active:false,activeTurns:0},linkedChildren:[]};cards.set(key,card);
  for(const target of source.nativeTargets||[]){
   if(boundProjects.get(target.projectId)!==source.projectId||!target.ownerType||!target.ownerId){issues.push({code:'CENTER_NATIVE_TARGET_INVALID'});continue;}
   if(target.nativeRef!==undefined&&(!target.nativeRef||typeof target.nativeRef!=='object'||Array.isArray(target.nativeRef)||!Object.keys(target.nativeRef).length||Object.values(target.nativeRef).some(value=>typeof value!=='string'||!value))){issues.push({code:'CENTER_NATIVE_TARGET_INVALID'});continue;}
   if(target.commandFingerprint!==undefined&&(typeof target.commandFingerprint!=='string'||!(/^[a-f0-9]{64}$/u).test(target.commandFingerprint))){issues.push({code:'CENTER_NATIVE_TARGET_INVALID'});continue;}
   const ref=targetKey(target),scope=JSON.stringify([Object.entries(target.nativeRef||{}).sort(([a],[b])=>a.localeCompare(b)),target.commandFingerprint??null]),group=targets.get(ref)||new Map();
   const existing=group.get(scope);if(existing&&existing.key!==key){group.set(scope,{key:null,target});issues.push({code:'CENTER_NATIVE_TARGET_AMBIGUOUS'});}else if(!group.has(scope))group.set(scope,{key,target});targets.set(ref,group);
  }
 }
 const fallback=(item,reason)=>{
  const key=identity(item);if(!fallbackCards.has(key)){const projectId=boundProjects.get(item.projectId),card={projectId,...(projectId!==item.projectId?{nativeProjectId:item.projectId}:{}),ownerType:item.ownerType,ownerId:item.ownerId,nativeKind:'execution-owner',title:null,status:'unconfirmed',nativeUnavailable:true,reasonCode:reason,allowedActions:[],execution:{queueJobs:[],requests:[],localOwners:[],active:false,activeTurns:0},linkedChildren:[]};fallbackCards.set(key,card);cards.set(cardKey(card),card);}return fallbackCards.get(key);
 };
 const locate=(item,reportScope=true)=>{const ref=targetKey(item);if(targets.has(ref)){
  const group=[...targets.get(ref).values()],matches=group.filter(value=>matchesTarget(value.target,item));
  if(matches.length===1&&matches[0].key)return cards.get(matches[0].key);
  if(reportScope&&group.some(value=>value.target.nativeRef||value.target.commandFingerprint!==undefined)&&(matches.length>1||group.every(value=>!matchesTarget.hasReference(value.target,item))))issues.push({code:matches.length>1?'CENTER_NATIVE_TARGET_AMBIGUOUS':'CENTER_EXECUTION_SCOPE_UNCONFIRMED'});
  return null;
 }return fallbackCards.get(ref);};
 // Capture queue once; projection reads never call queue.snapshot per row.
 const queue={snapshot:()=>queueSnapshot};
 for(const [queueIndex,job] of queueSnapshot.jobs.entries()){
  if(!boundProjects.has(job.projectId))continue;
  let card=locate(job,!['completed','cancelled','error'].includes(job.state)||Boolean(job.resourceLease));
  if(!card&&['completed','cancelled','error'].includes(job.state)&&!job.resourceLease){unmatchedTerminalQueue++;continue;}
  card||=fallback(job,'NATIVE_SUMMARY_UNAVAILABLE');
  card.execution.queueJobs.push({...queueRecord(queue,structuredClone(job),queueSnapshot),queuePosition:queueIndex+1});
 }
 const seen=new Set();
 for(const request of admissionRequests){
  if(!boundProjects.has(request.projectId))continue;
  if(typeof request.requestId!=='string'||!request.requestId){issues.push({code:'CENTER_ADMISSION_IDENTITY_INVALID'});continue;}
  if(seen.has(JSON.stringify([request.projectId,request.requestId])))continue;
  seen.add(JSON.stringify([request.projectId,request.requestId]));
  const target=displayExecutionOwner(request);
  let card=locate({...target,resourceParent:request.resourceParent},ACTIVE.has(request.status)||Boolean(request.lease));
  if(!card&&!ACTIVE.has(request.status)){unmatchedTerminalRequests++;continue;}
  card||=fallback(target,'NATIVE_SUMMARY_UNAVAILABLE');card.execution.requests.push(structuredClone(request));
 }
 for(const owner of liveOwners){if(!boundProjects.has(owner.projectId)||!['running','pausing'].includes(owner.status))continue;const card=locate(owner)||fallback(owner,'NATIVE_SUMMARY_UNAVAILABLE');card.execution.localOwners.push({projectId:owner.projectId,ownerType:owner.ownerType,ownerId:owner.ownerId,status:owner.status});}
 const childParents=new Map();
 for(const link of verifiedLinks){
  if(link.verified!==true||!link.parent||!link.child||!['ui-design','project-content'].includes(link.parent.ownerType)||link.child.ownerType!=='project-workflow'||link.parent.projectId!==link.child.projectId||!allowed.has(link.parent.projectId)){issues.push({code:'CENTER_PARENT_LINK_UNCONFIRMED'});continue;}
  const parentKey=cardKey(link.parent),childKey=cardKey(link.child);
  if(parentKey===childKey||!cards.has(parentKey)||!cards.has(childKey)||childParents.has(childKey)){issues.push({code:'CENTER_PARENT_LINK_UNAVAILABLE'});continue;}
  childParents.set(childKey,parentKey);
 }
 // Native executionParent supports UI/content -> Workflow only. Do not invent
 // a general delegation graph or recursively infer any other parent relation.
 for(const [child,parent]of childParents){const target=cards.get(parent),source=cards.get(child);target.linkedChildren.push({projectId:source.projectId,ownerType:source.ownerType,nativeKind:source.nativeKind,ownerId:source.ownerId,nativeStatus:source.status});target.execution.queueJobs.push(...source.execution.queueJobs);target.execution.requests.push(...source.execution.requests);target.execution.localOwners.push(...source.execution.localOwners);}
 const records=[];
 for(const [key,card]of cards){
  if(childParents.has(key))continue;
  const pending=card.execution.queueJobs.filter(job=>!['completed','cancelled','error'].includes(job.state)||job.resourceLease),requests=card.execution.requests;
  const actual=requests.filter(request=>['running','pausing'].includes(request.status)&&request.nativeDispatch?.threadId&&request.nativeDispatch?.turnId&&!request.nativeDispatch.terminalStatus);
  const turns=new Set(actual.map(request=>JSON.stringify([request.projectId,request.nativeDispatch.threadId,request.nativeDispatch.turnId])));
  const localKnown=[card,...card.linkedChildren].every(subject=>localActivitySourceKnown(localActivityCoverage,subject));
  card.execution.active=turns.size>0||card.execution.localOwners.length>0?true:localKnown?false:null;card.execution.activeTurns=turns.size;
  card.nativeStatus=card.status;
  const queuedRequests=requests.filter(request=>['queued-capacity','queued-resource'].includes(request.status)),queuedEffectUnknown=queuedRequests.some(request=>request.nativeEffect||request.nativeDispatch&&!request.nativeDispatch.terminalStatus);
  if(queuedEffectUnknown)issues.push({code:'CENTER_QUEUED_NATIVE_EFFECT_UNCONFIRMED'});
  if(pending.some(job=>job.state==='unconfirmed'||['completed','cancelled','error'].includes(job.state)&&job.resourceLease)||requests.some(request=>request.status==='unconfirmed')||queuedEffectUnknown)card.status='unconfirmed';
  else if(card.execution.active)card.status=actual.some(request=>request.status==='pausing')||card.execution.localOwners.some(owner=>owner.status==='pausing')||pending.some(job=>job.status==='pausing')?'pausing':'running';
  else if(verifiedPolygonHold(card,pending,localKnown)||verifiedPolygonPreparationHold(card,pending,localKnown,queueSnapshot)||verifiedLoggingHold(card,pending,localKnown)||verifiedCleanupHold(card,pending,localKnown))card.status=card.nativeExecutionHold.stopProofRequired?'pausing':'paused';
  else if(card.nativeKind==='testing-preparation'&&pending.some(job=>job.resourceLease))card.status='unconfirmed';
  else if(pending.some(job=>job.status==='waiting-user')||queuedRequests.some(request=>queueSnapshot.globalPaused===true||queueSnapshot.pausedProjects?.includes(request.projectId)))card.status='waiting-user';
  else if(pending.some(job=>job.state==='waiting'))card.status=pending.some(job=>job.reason==='PROVIDER_ACCESS_BLOCKED')?'queued-capacity':'queued-resource';
  else if(queuedRequests.some(request=>request.status==='queued-resource'))card.status='queued-resource';
  else if(queuedRequests.length)card.status='queued-capacity';
  else if(['running','pausing'].includes(card.status))card.status='unconfirmed';
  else if(!localKnown&&card.status==='idle'){card.status='unconfirmed';card.reasonCode='CENTER_LOCAL_ACTIVITY_UNAVAILABLE';}
  const pauseReasons=[...new Set([...pending.filter(job=>job.status==='waiting-user').map(job=>job.reasonCode),...queuedRequests.map(request=>queueSnapshot.globalPaused===true?'GLOBAL_PAUSE':queueSnapshot.pausedProjects?.includes(request.projectId)?'PROJECT_PAUSE':null)].filter(Boolean))];
  card.execution.pauseReasonCode=card.status==='waiting-user'&&pauseReasons.length===1?pauseReasons[0]:null;
  const allJobs=card.execution.queueJobs,allRequests=card.execution.requests;
  const pendingJobSet=new Set(pending);card.execution.queueJobs=[...pending,...allJobs.filter(job=>!pendingJobSet.has(job)).slice(-30)].slice(0,30);
  const currentRequests=allRequests.filter(request=>['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(request.status));
  const currentRequestSet=new Set(currentRequests);
  card.execution.requests=[...currentRequests,...allRequests.filter(request=>!currentRequestSet.has(request)).slice(-30)].slice(0,30).map(request=>({projectId:request.projectId,requestId:request.requestId,ownerType:request.ownerType,ownerId:request.ownerId,status:request.status,nativeDispatch:request.nativeDispatch?{threadId:request.nativeDispatch.threadId??null,turnId:request.nativeDispatch.turnId??null,terminalStatus:request.nativeDispatch.terminalStatus??null}:null,reasonCode:request.reasonCode||null}));
  card.execution.localOwners=card.execution.localOwners.slice(-30);
  card.execution.coverage={complete:localKnown,localActivitySourceConnected:localKnown,totalQueueJobs:allJobs.length,totalRequests:allRequests.length,returnedQueueJobs:card.execution.queueJobs.length,returnedRequests:card.execution.requests.length,hasMore:allJobs.length>30||allRequests.length>30};
  card.linkedChildrenTotal=card.linkedChildren.length;card.linkedChildren=card.linkedChildren.slice(-30);delete card.nativeTargets;delete card.nativeExecutionHold;
  records.push(card);
 }
 return {records,issues,coverage:{unmatchedTerminalQueue,unmatchedTerminalRequests}};
}
module.exports={executionRecords,retainUnknownRecords,ownerAdmissions,mergeNativeExecutionRecords,createNativeTargetMatcher,localActivitySourceKnown,displayExecutionOwner};
