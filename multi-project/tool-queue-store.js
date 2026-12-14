"use strict";
const crypto=require("node:crypto"),{EventEmitter}=require("node:events");
const {AtomicJsonStore}=require("./atomic-json-store"),{invariant}=require("./errors"),{notifyObservers}=require("./notify-observers");
const STATES=new Set(["waiting","active","stopping","unconfirmed","completed","cancelled","error"]);
const TERMINAL=new Set(["completed","cancelled","error"]);
const REF_KEYS=new Set(["taskId","runId","sessionId","operationId","stageOperationId","invocationId","jobId","threadId","workspaceId","planWorkspaceId"]);
const copy=value=>structuredClone(value);
const identity=job=>JSON.stringify([job.projectId,job.ownerType,job.ownerId,job.commandId]);
const queueControlRevision=job=>crypto.createHash('sha256').update(JSON.stringify([job.projectId,job.ownerType,job.ownerId,job.commandId,job.jobId,job.attempt,Object.entries(job.nativeRef).sort(([a],[b])=>a.localeCompare(b)),job.state,job.manualPaused,job.resourceLease??null,job.technicalCheckpoint??null,job.stopRequested??false])).digest('hex');
function pausePayload({scope,projectId,jobId,paused=true,expectedRevision,expectedJobRevision,target,binding}){
 const value=["pause",scope,projectId??null,jobId??null,paused,expectedRevision??null,target?[target.jobId,target.projectId,target.ownerType,target.ownerId,target.attempt,Object.entries(target.nativeRef||{}).sort(([a],[b])=>a.localeCompare(b))]:null];
 if(expectedJobRevision!==undefined)value.push(['job-revision',expectedJobRevision]);if(binding!==undefined)value.push(binding);return value;
}
const controlFingerprint=payload=>crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
const cancelPayload=({jobId,target,expectedJobRevision,binding})=>['cancel',jobId,target?[target.jobId,target.projectId,target.ownerType,target.ownerId,target.attempt,Object.entries(target.nativeRef||{}).sort(([a],[b])=>a.localeCompare(b))]:null,expectedJobRevision??null,binding??null];
const reorderPayload=request=>['reorder',request.beforeJobId??null,request.expectedRevision??null,...cancelPayload(request).slice(1)];
const NATIVE_SCOPE_REF_KEYS=new Set(['requestId','idempotencyKey','accountGeneration','commandFingerprint','claimsFingerprint','threadId','turnId','leaseId','resourceParentLeaseId','resourceParentGeneration','targetKey','workspaceId','stage','technicalWorkspaceId','sessionKey','queueId','messageId','attempt','nativeKind','taskId','operationId','attemptId','runId','jobId','planId','sessionId','analysisId','changeId','invocationId','revision','expectedTaskRevision','expectedRunRevision','basisRevision','projectRevision','jobType','parentResourceBinding']);
function nativeScopeTarget(input){
 const valid=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=4096&&!/[\r\n\0]/u.test(value),ref=input?.reference;
 invariant(input&&['admission','outbox','native-owner'].includes(input.kind)&&[input.projectId,input.ownerType,input.ownerId].every(valid)&&ref&&typeof ref==='object'&&!Array.isArray(ref)&&Object.keys(ref).length>0&&Object.keys(ref).length<=24&&Object.entries(ref).every(([key,value])=>NATIVE_SCOPE_REF_KEYS.has(key)&&(value===null||valid(value)||Number.isSafeInteger(value)&&value>=0)),'INVALID_NATIVE_SCOPE_TARGET','Scope stop needs bounded exact native references, without paths or payloads.');
 invariant(input.kind==='admission'?valid(ref.requestId):input.kind==='outbox'?valid(ref.targetKey)&&valid(ref.queueId):valid(ref.nativeKind),'INVALID_NATIVE_SCOPE_TARGET','Native scope target lacks its addressed reference.');
 const reference=Object.fromEntries(Object.entries(ref).sort(([a],[b])=>a<b?-1:a>b?1:0)),value={kind:input.kind,projectId:input.projectId,ownerType:input.ownerType,ownerId:input.ownerId,reference};
 if(input.originalSubject!==undefined){invariant(input.kind==='native-owner'&&input.ownerType==='execution-outbox'&&ref.nativeKind==='execution-outbox-project-batch','INVALID_NATIVE_SCOPE_TARGET','Only the native project outbox supports an original subject.');value.originalSubject=require('../codex/ordinary-queue-store').outboxOriginalSubject(input.originalSubject);}
 invariant(Buffer.byteLength(JSON.stringify({...value,originalSubject:undefined}))<=16*1024,'QUEUE_CONTROL_LIMIT','Native scope target exceeds its byte budget.');return {id:controlFingerprint(value),...value};
}
function scopeProjectBindings(values,scope,projectId){
 invariant(Array.isArray(values)&&values.length<=1000,'QUEUE_CONTROL_LIMIT','Native scope project bindings exceed their bound.');
 const valid=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=4096&&!/[\r\n\0]/u.test(value),seen=new Set();
 const rows=values.map(value=>{invariant(value&&Object.keys(value).length===3&&Object.keys(value).every(key=>['projectId','catalogProjectId','binding'].includes(key))&&['projectId','catalogProjectId'].every(key=>valid(value[key]))&&typeof value.binding==='string'&&/^[a-f0-9]{64}$/u.test(value.binding)&&!seen.has(value.projectId)&&(scope==='global'||value.catalogProjectId===projectId),'INVALID_SCOPE_PROJECT_BINDING','Original project binding must contain only exact unique native/catalog IDs and a host hash.');seen.add(value.projectId);return {projectId:value.projectId,catalogProjectId:value.catalogProjectId,binding:value.binding};}).sort((a,b)=>a.projectId<b.projectId?-1:a.projectId>b.projectId?1:0),byId=new Map(rows.map(row=>[row.projectId,row]));
 for(const row of rows){const parent=byId.get(row.catalogProjectId);invariant(parent&&parent.projectId===parent.catalogProjectId&&parent.binding===row.binding,'INVALID_SCOPE_PROJECT_BINDING','Native variant lacks its original canonical owner binding.');}
 invariant(Buffer.byteLength(JSON.stringify(rows))<=256*1024,'QUEUE_CONTROL_LIMIT','Native scope project binding bytes exceed their bound.');return rows;
}
const scopeIncludesProject=(id,scope,projectId,projectBindings)=>scope==='global'||id===projectId||projectBindings?.some(row=>row.projectId===id&&row.catalogProjectId===projectId)===true;
function nativeScopeTargets(values,scope,projectId,projectBindings){
 invariant(Array.isArray(values)&&values.length<=1000,'QUEUE_CONTROL_LIMIT','Native stop scope exceeds its target budget.');const ids=new Set(),targets=values.map(input=>{const target=nativeScopeTarget(input);invariant(Object.keys(input).length===(input.originalSubject===undefined?6:7)&&Object.keys(input).every(key=>['id','kind','projectId','ownerType','ownerId','reference','originalSubject'].includes(key))&&input.id===target.id&&!ids.has(target.id)&&scopeIncludesProject(target.projectId,scope,projectId,projectBindings),'INVALID_NATIVE_SCOPE_TARGET','Native scope target identity, uniqueness or project changed.');ids.add(target.id);return target;}).sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
 invariant(Buffer.byteLength(JSON.stringify(targets))<=2*1024*1024,'QUEUE_CONTROL_LIMIT','Native stop references exceed their byte budget.');return targets;
}
const cancelScopePayload=request=>{const payload=['cancel-scope',request.scope,request.projectId??null,request.expectedRevision??null,request.binding??null],projectBindings=request.projectBindings!==undefined?scopeProjectBindings(request.projectBindings,request.scope,request.projectId):undefined;if(request.nativeTargets!==undefined)payload.push(['native-targets',nativeScopeTargets(request.nativeTargets,request.scope,request.projectId,projectBindings)]);if(projectBindings!==undefined)payload.push(['project-bindings',projectBindings]);if(request.confirmationRevision!==undefined)payload.push(['confirmation-revision',request.confirmationRevision]);return payload;};
// Reserve the fixed-schema final proofs before accepting new commands. This is
// admission accounting only: retained legacy receipts keep their original
// fingerprints and may already exceed that admission budget after proof writes.
const scopeWithNativeProofBudget=scope=>scope?.nativeTargets?{...scope,nativeProofs:scope.nativeTargets.map(target=>({targetId:target.id,effectStopped:true,evidenceHash:'sha256:'+'0'.repeat(64)}))}:scope;
const assertControlReceiptBudget=receipts=>invariant(Buffer.byteLength(JSON.stringify(receipts.map(receipt=>({...receipt,...(receipt.stopScope?{stopScope:scopeWithNativeProofBudget(receipt.stopScope)}:{}),...(receipt.resumeScope?{resumeScope:{...receipt.resumeScope,settled:receipt.resumeScope.targets.map(target=>target.jobId)}}:{})}))))<=8*1024*1024,'QUEUE_CONTROL_LIMIT','Native control receipts including reserved proofs exceed their byte budget.');
// Retained pre-reservation commands may already fill the original 8 MiB.
// Only their separately validated, fixed-size, one-per-original-target proofs
// may extend that storage budget. No original composition bytes are exempt.
// Existing limits allow at most 256 * 1000 proofs, each 189 ASCII bytes
// plus its separator; the proof schema below rejects variable-size values.
const controlReceiptsWithoutNativeProofs=receipts=>receipts.map(receipt=>receipt.stopScope?.nativeTargets?{...receipt,stopScope:{...receipt.stopScope,nativeProofs:[]}}:receipt);
const heldJobIds=state=>new Set(state.jobs.filter(job=>!TERMINAL.has(job.state)||job.resourceLease).map(job=>job.jobId));
const pendingScopeStop=(receipt,held)=>receipt.stopScope?.targets.some(target=>held.has(target.jobId))===true||receipt.stopScope?.nativeTargets?.some(target=>!receipt.stopScope.nativeProofs?.some(proof=>proof.targetId===target.id))===true;
// An open upper flag is not proof that its accepted native Resume completed.
// Keep the original subject until settlement or the existing terminal+release
// lifecycle removes its hold; unknown/nonterminal owners remain protected.
const pendingScopeResume=(receipt,held)=>{const scope=receipt.resumeScope;if(!scope)return false;const settled=new Set(scope.settled);return scope.targets.some(target=>held.has(target.jobId)&&!settled.has(target.jobId));};
const pendingScopeControl=(receipt,held)=>pendingScopeStop(receipt,held)||pendingScopeResume(receipt,held);
function reference(input){
 const projectId=String(input?.projectId||""),ownerType=String(input?.ownerType||""),ownerId=String(input?.ownerId||""),commandId=String(input?.commandId||"");
 invariant(projectId&&ownerType&&ownerId&&commandId,"INVALID_QUEUE_REFERENCE","Queue reference requires a project, native owner and command.");
 const nativeRef=input.nativeRef||{};
 invariant(nativeRef&&typeof nativeRef==="object"&&!Array.isArray(nativeRef)&&Object.keys(nativeRef).length&&Object.entries(nativeRef).every(([key,value])=>REF_KEYS.has(key)&&typeof value==="string"&&value.length>0),"INVALID_QUEUE_REFERENCE","Only stable native IDs belong in the queue.");
 return {projectId,ownerType,ownerId,commandId,nativeRef:Object.fromEntries(Object.entries(nativeRef).sort(([a],[b])=>a.localeCompare(b)))};
}
function empty(){return {schemaVersion:1,revision:0,globalPaused:false,pausedProjects:[],jobs:[]};}
function validate(snapshot){
 invariant(snapshot?.schemaVersion===1,"QUEUE_SCHEMA_UNSUPPORTED","Queue snapshot schema is unsupported.");
 invariant(Number.isInteger(snapshot.revision)&&snapshot.revision>=0&&typeof snapshot.globalPaused==="boolean"&&Array.isArray(snapshot.pausedProjects)&&snapshot.pausedProjects.every(id=>typeof id==="string")&&Array.isArray(snapshot.jobs),"QUEUE_SNAPSHOT_INVALID","Queue snapshot is incomplete.");
 if(snapshot.controlReceipts!==undefined){
  invariant(Array.isArray(snapshot.controlReceipts)&&snapshot.controlReceipts.length<=256,"QUEUE_SNAPSHOT_INVALID","Queue control receipts are invalid.");const receiptIds=new Set();
  for(const item of snapshot.controlReceipts){invariant(item&&typeof item.commandId==="string"&&item.commandId.length>0&&item.commandId.length<=200&&!receiptIds.has(item.commandId)&&/^[a-f0-9]{64}$/u.test(item.fingerprint)&&Number.isSafeInteger(item.revision)&&item.revision>0&&item.revision<=snapshot.revision,"QUEUE_SNAPSHOT_INVALID","Queue control receipt identity is invalid.");receiptIds.add(item.commandId);
   if(item.resumeScope){const scope=item.resumeScope,ids=new Set();invariant(scope.accountGeneration===undefined||Number.isSafeInteger(scope.accountGeneration)&&scope.accountGeneration>=0,'QUEUE_SNAPSHOT_INVALID','Original Resume account generation is invalid.');invariant(['global','project'].includes(scope.scope)&&(scope.scope==='global'?scope.projectId===null:typeof scope.projectId==='string'&&scope.projectId)&&Array.isArray(scope.targets)&&scope.targets.length<=10000&&Array.isArray(scope.settled),'QUEUE_SNAPSHOT_INVALID','Native scope resume receipt is invalid.');const bindings=scope.projectBindings!==undefined?scopeProjectBindings(scope.projectBindings,scope.scope,scope.projectId):null;for(const target of scope.targets){reference(target);invariant(typeof target.jobId==='string'&&target.jobId&&!ids.has(target.jobId)&&Number.isSafeInteger(target.attempt)&&target.attempt>0&&(!bindings||bindings.some(row=>row.projectId===target.projectId)),'QUEUE_SNAPSHOT_INVALID','Native scope resume target is invalid.');ids.add(target.jobId);}invariant(new Set(scope.settled).size===scope.settled.length&&scope.settled.every(id=>ids.has(id)),'QUEUE_SNAPSHOT_INVALID','Native scope resume settlement is invalid.');}
   if(item.stopScope){const scope=item.stopScope;invariant(['global','project'].includes(scope.scope)&&(scope.scope==='global'?scope.projectId===null:typeof scope.projectId==='string'&&scope.projectId)&&Array.isArray(scope.targets)&&scope.targets.length<=10000,'QUEUE_SNAPSHOT_INVALID','Native scope stop receipt is invalid.');const projectBindings=scope.projectBindings!==undefined?scopeProjectBindings(scope.projectBindings,scope.scope,scope.projectId):undefined,targets=new Set();for(const target of scope.targets){reference(target);invariant(typeof target.jobId==='string'&&target.jobId&&!targets.has(target.jobId)&&Number.isSafeInteger(target.attempt)&&target.attempt>0&&scopeIncludesProject(target.projectId,scope.scope,scope.projectId,projectBindings),'QUEUE_SNAPSHOT_INVALID','Native scope stop target is invalid.');targets.add(target.jobId);}if(scope.confirmationRevision!==undefined)invariant(typeof scope.confirmationRevision==='string'&&/^[a-f0-9]{64}$/u.test(scope.confirmationRevision),'QUEUE_SNAPSHOT_INVALID','Original scope confirmation revision is invalid.');if(scope.nativeTargets!==undefined){const native=nativeScopeTargets(scope.nativeTargets,scope.scope,scope.projectId,projectBindings),ids=new Set(native.map(target=>target.id)),proofIds=new Set();invariant(Array.isArray(scope.nativeProofs)&&scope.nativeProofs.length<=native.length,'QUEUE_SNAPSHOT_INVALID','Native scope stop proofs are invalid.');for(const proof of scope.nativeProofs){invariant(proof&&Object.keys(proof).length===3&&ids.has(proof.targetId)&&!proofIds.has(proof.targetId)&&proof.effectStopped===true&&typeof proof.evidenceHash==='string'&&/^sha256:[a-f0-9]{64}$/u.test(proof.evidenceHash),'QUEUE_SNAPSHOT_INVALID','Native scope proof differs from its exact target.');proofIds.add(proof.targetId);}}} 
  }
  if(snapshot.controlReceipts.some(item=>item.stopScope||item.resumeScope))invariant(Buffer.byteLength(JSON.stringify(controlReceiptsWithoutNativeProofs(snapshot.controlReceipts)))<=8*1024*1024,'QUEUE_CONTROL_LIMIT','Native control receipts exceed their byte budget.');
 }
 const ids=new Set(),commands=new Set();
 for(const job of snapshot.jobs){reference(job);invariant(job.jobId&&!ids.has(job.jobId)&&!commands.has(identity(job))&&STATES.has(job.state)&&Number.isInteger(job.attempt)&&job.attempt>0&&typeof job.manualPaused==="boolean"&&(job.stopRequested===undefined||typeof job.stopRequested==='boolean'),"QUEUE_SNAPSHOT_INVALID","Queue job identity or state is invalid.");if(job.resourceLease)invariant(typeof job.resourceLease.leaseId==="string"&&job.resourceLease.leaseId&&Number.isInteger(job.resourceLease.generation)&&job.resourceLease.generation>0,"QUEUE_SNAPSHOT_INVALID","Queue cycle lease is invalid.");ids.add(job.jobId);commands.add(identity(job));}
 return snapshot;
}
class ToolQueueStore extends EventEmitter{
 constructor({filePath,store=filePath?new AtomicJsonStore({filePath}):null,idFactory=crypto.randomUUID,clock=Date.now,terminalRetention=1000,projectScopeReadonly=id=>id}={}){
  super();invariant(store?.read&&store?.write,"INVALID_QUEUE_STORE","A durable queue store is required.");invariant(typeof projectScopeReadonly==='function','INVALID_QUEUE_CONFIGURATION','Project scope resolver must be a trusted readonly backend function.');this.projectScopeReadonly=projectScopeReadonly;this.store=store;this.idFactory=idFactory;this.clock=clock;this.terminalRetention=Math.max(1,Number(terminalRetention)||1000);this.state=empty();this.serial=Promise.resolve();this.initialized=false;this.scopeStopFences=new Map();
 }
 async initialize(){this.state=validate(await this.store.read(empty()));this.initialized=true;return this.snapshot();}
 snapshot({includeControlReceipts=true}={}){if(includeControlReceipts)return copy(this.state);const {controlReceipts,...execution}=this.state;return copy(execution);}
 job(jobId){const job=this.state.jobs.find(j=>j.jobId===String(jobId));invariant(job,"QUEUE_JOB_NOT_FOUND","Queue job was not found.");return copy(job);}
 projectScopeIdReadonly(projectId){const id=this.projectScopeReadonly(String(projectId));invariant(typeof id==='string'&&id.trim()===id&&id.length>0&&id.length<=4096,'PROJECT_SCOPE_UNAVAILABLE','Native project scope is unavailable.');return id;}
 projectScopeContains(nativeProjectId,projectId){return String(nativeProjectId)===String(projectId)||this.projectScopeIdReadonly(nativeProjectId)===String(projectId);}
 projectPaused(projectId){return this.state.pausedProjects.includes(String(projectId))||this.state.pausedProjects.length>0&&this.state.pausedProjects.includes(this.projectScopeIdReadonly(projectId));}
 blocked(jobOrId){const job=this.job(typeof jobOrId==="object"?jobOrId.jobId:jobOrId);return this.scopeStopCommitBlocked(job.projectId)|| (this.state.globalPaused?"GLOBAL_PAUSE":this.projectPaused(job.projectId)?"PROJECT_PAUSE":job.stopRequested?"TASK_STOP":job.manualPaused?"TASK_PAUSE":null);}
 holdImmediateStop({scope,projectId,commandId}){
  invariant(['global','project'].includes(scope)&&(scope==='global'?projectId===null:typeof projectId==='string'&&projectId),'INVALID_QUEUE_CONTROL','Exact stop gate is required.');
  this.immediateStopHolds??=new Map();const key=scope==='global'?'global':'project:'+projectId;const tokens=this.immediateStopHolds.get(key)||new Set();tokens.add(commandId);this.immediateStopHolds.set(key,tokens);
  return ()=>{invariant(scope==='global'?this.state.globalPaused:this.state.globalPaused||this.projectPaused(projectId),'NATIVE_STOP_UNCONFIRMED','A volatile stop gate needs its durable pause before release.');tokens.delete(commandId);if(!tokens.size)this.immediateStopHolds.delete(key);};
 }
 scopeStopCommitBlocked(projectId){if(this.immediateStopHolds?.has('global')||this.immediateStopHolds?.has('project:'+String(projectId))||this.immediateStopHolds?.size&&this.immediateStopHolds.has('project:'+this.projectScopeIdReadonly(projectId)))return 'IMMEDIATE_STOP_REQUESTED';if(this.scopeStopFences.has('global')||this.scopeStopFences.has('project:'+String(projectId)))return 'SCOPE_STOP_COMMITTING';return this.scopeStopFences.size&&this.scopeStopFences.has('project:'+this.projectScopeIdReadonly(projectId))?'SCOPE_STOP_COMMITTING':null;}
 blockedRequest(request){
  // A manual execution pause must not prevent editing/saving local documents,
  // including the renderer save-before-close handshake. These exact backend
  // metadata claims still acquire resources; source writes and model turns do
  // not qualify, nor do requests with an unknown or mixed resource scope.
  const metadataNamespaces=new Set(["canvas-metadata","project-conversation-documents","idea-architect-documents","code-map-documents","idea-exchange","idea-exchange-snapshots","idea-exchange-transfers","project-content-documents"]);
  if(request.requiresModel===false&&request.resourceClaims?.length&&request.resourceClaims.every(claim=>claim.domain==="documents"&&claim.confidence==="exact"&&claim.resourceRoot&&(metadataNamespaces.has(claim.namespace)||['project-content-artifacts','project-content-materials'].includes(claim.namespace)&&claim.mode==='read')))return null;
  const stopCommit=this.scopeStopCommitBlocked(request.projectId);if(stopCommit)return stopCommit;
  if(this.state.globalPaused)return "GLOBAL_PAUSE";
  if(this.projectPaused(request.projectId))return "PROJECT_PAUSE";
  const ownerType=request.resourceParent?.parentOwnerType||String(request.ownerType).replace(/-turn$/u,""),ownerId=request.resourceParent?.parentOwnerId||String(request.ownerId);
  if(this.state.jobs.some(job=>job.projectId===String(request.projectId)&&job.ownerType===ownerType&&job.ownerId===ownerId&&!TERMINAL.has(job.state)&&job.stopRequested))return "TASK_STOP";
  return this.state.jobs.some(job=>job.projectId===String(request.projectId)&&job.ownerType===ownerType&&job.ownerId===ownerId&&!TERMINAL.has(job.state)&&job.manualPaused)?"TASK_PAUSE":null;
 }
 enqueue(input,{nativeTerminal=null,assertCurrent}={}){
  const ref=reference(input);
  return this.#change(next=>{
   const existing=next.jobs.find(job=>identity(job)===identity(ref));
   if(existing){invariant(JSON.stringify(existing.nativeRef)===JSON.stringify(ref.nativeRef),"QUEUE_IDEMPOTENCY_CONFLICT","Command cannot change its native target.");return existing;}
   invariant(!nativeTerminal||TERMINAL.has(nativeTerminal),"INVALID_QUEUE_STATE","Native receipt is not terminal.");
   const previous=next.jobs.filter(j=>j.projectId===ref.projectId&&j.ownerType===ref.ownerType&&j.ownerId===ref.ownerId);
   invariant(!previous.some(job=>!TERMINAL.has(job.state)||job.resourceLease),"QUEUE_NATIVE_OWNER_BUSY","A native owner already has an unfinished or unreconciled queue attempt.");
   const job={...ref,jobId:this.idFactory(),attempt:Math.max(0,...previous.map(j=>j.attempt))+1,createdAt:this.clock(),state:nativeTerminal||"waiting",manualPaused:false,reason:null};
   next.jobs.push(job);this.#prune(next);return job;
  },{assertCurrent});
 }
 pauseReceiptReadonly(request){
  const known=this.state.controlReceipts?.find(item=>item.commandId===request?.commandId);if(!known)return null;
  invariant(known.fingerprint===controlFingerprint(pausePayload(request)),"QUEUE_CONTROL_IDEMPOTENCY_CONFLICT","Control command cannot change its payload or native binding.");
  return {commandId:known.commandId,revision:known.revision,replayed:true};
 }
 upperPauseReceiptReadonly(request){
  const known=this.state.controlReceipts?.find(item=>item.commandId===request?.commandId);if(!known)return null;
  const basisRevision=known.revision-1;
  return {...this.pauseReceiptReadonly({...request,expectedRevision:basisRevision}),basisRevision};
 }
 resumeScopeReadonly(request){
  if(!this.pauseReceiptReadonly(request))return null;
  return copy(this.state.controlReceipts.find(item=>item.commandId===request.commandId).resumeScope??null);
 }
 pendingResumeForJobReadonly(jobId){
  return (this.state.controlReceipts||[]).some(receipt=>receipt.resumeScope&&!receipt.resumeScope.settled.includes(jobId)&&receipt.resumeScope.targets.some(target=>target.jobId===jobId));
 }
 settleResumeTarget(request,target,{assertCurrent}={}){
  const commandId=request.commandId,fingerprint=controlFingerprint(pausePayload(request));target=copy(target);
  return this.#change(next=>{
   const known=next.controlReceipts?.find(item=>item.commandId===commandId);
   invariant(known&&known.fingerprint===fingerprint&&known.resumeScope,'QUEUE_CONTROL_RECEIPT_UNAVAILABLE','Original resume composition is required.');
   const saved=known.resumeScope.targets.find(item=>item.jobId===target.jobId);
   invariant(saved&&JSON.stringify(saved)===JSON.stringify(target),'TARGET_MISMATCH','Resume settlement belongs to another native attempt.');
   if(!known.resumeScope.settled.includes(target.jobId))known.resumeScope.settled.push(target.jobId);
  },{assertCurrent});
 }
 cancelReceiptReadonly(request){
  const known=this.state.controlReceipts?.find(item=>item.commandId===request?.commandId);if(!known)return null;
  invariant(known.fingerprint===controlFingerprint(cancelPayload(request)),"QUEUE_CONTROL_IDEMPOTENCY_CONFLICT","Cancel command cannot change its payload or native binding.");
  return {commandId:known.commandId,revision:known.revision,replayed:true};
 }
 reorderReceiptReadonly(request){
  const known=this.state.controlReceipts?.find(item=>item.commandId===request?.commandId);if(!known)return null;
  invariant(known.fingerprint===controlFingerprint(reorderPayload(request)),"QUEUE_CONTROL_IDEMPOTENCY_CONFLICT","Reorder command cannot change its payload or native binding.");
  return {commandId:known.commandId,revision:known.revision,replayed:true};
 }
 cancelScopeReceiptReadonly(request){
  const known=this.state.controlReceipts?.find(item=>item.commandId===request?.commandId);if(!known)return null;
  invariant(known.fingerprint===controlFingerprint(cancelScopePayload(request))&&known.stopScope,'QUEUE_CONTROL_IDEMPOTENCY_CONFLICT','Scope stop cannot change its original payload or host binding.');
  return {commandId:known.commandId,revision:known.revision,replayed:true,...(known.stopScope.confirmationRevision!==undefined?{confirmationRevision:known.stopScope.confirmationRevision}:{}),targets:copy(known.stopScope.targets),...(known.stopScope.projectBindings!==undefined?{projectBindings:copy(known.stopScope.projectBindings)}:{}),...(known.stopScope.nativeTargets!==undefined?{nativeTargets:copy(known.stopScope.nativeTargets),nativeProofs:copy(known.stopScope.nativeProofs)}:{})};
 }
 scopeControlReadonly({scope,projectId=null}={}){
  invariant(['global','project'].includes(scope)&&(scope==='global'?projectId===null:typeof projectId==='string'&&projectId.trim()===projectId&&projectId.length>0&&projectId.length<=4096),'INVALID_QUEUE_CONTROL','Exact native pause scope is required.');
  const stops=(this.state.controlReceipts||[]).filter(receipt=>receipt.stopScope&&(receipt.stopScope.scope==='global'||scope==='project'&&this.projectScopeContains(projectId,receipt.stopScope.projectId)));
  const held=stops.length?heldJobIds(this.state):new Set(),pendingStops=stops.filter(receipt=>pendingScopeStop(receipt,held)).map(receipt=>({commandId:receipt.commandId,scope:receipt.stopScope.scope,projectId:receipt.stopScope.projectId,replayAvailable:receipt.stopScope.confirmationRevision!==undefined,...(receipt.stopScope.confirmationRevision!==undefined?{expectedRevision:receipt.stopScope.confirmationRevision}:{}),queueTargets:receipt.stopScope.targets.length,nativeTargets:receipt.stopScope.nativeTargets?.length??0}));
  return {revision:this.state.revision,paused:scope==='global'?this.state.globalPaused:this.state.pausedProjects.includes(projectId),globalPaused:this.state.globalPaused,projectPaused:scope==='project'?this.projectPaused(projectId):null,pendingStops};
 }
 nativeScopeIntentReadonly({scope,projectId=null,commandId,binding}={}){
  invariant(['global','project'].includes(scope)&&(scope==='global'?projectId===null:typeof projectId==='string'&&projectId.trim()===projectId&&projectId.length>0&&projectId.length<=4096)&&typeof commandId==='string'&&commandId.trim()&&commandId.length<=200&&typeof binding==='string'&&/^[a-f0-9]{64}$/u.test(binding),'INVALID_QUEUE_CONTROL','Original native scope identity and host binding are required.');
  const known=this.state.controlReceipts?.find(item=>item.commandId===commandId);if(!known)return null;
  invariant(known.stopScope?.nativeTargets!==undefined,'QUEUE_CONTROL_IDEMPOTENCY_CONFLICT','Original command was not a complete native scope capture.');
  const expectedRevision=known.revision-1;
  const receipt=this.cancelScopeReceiptReadonly({scope,projectId,commandId,binding,expectedRevision,...(known.stopScope.confirmationRevision!==undefined?{confirmationRevision:known.stopScope.confirmationRevision}:{}),nativeTargets:copy(known.stopScope.nativeTargets),...(known.stopScope.projectBindings!==undefined?{projectBindings:copy(known.stopScope.projectBindings)}:{})});
  return {...receipt,basisRevision:expectedRevision};
 }
 async cancelScopeIntentWithNativeCapture(input,{captureNativeTargets,beforeCommit}={}){
  const request=copy(input),{scope,projectId=null,commandId,binding}=request;
  invariant(Object.keys(request).every(key=>['scope','projectId','expectedRevision','commandId','binding','replayOnly','confirmationRevision'].includes(key))&&['global','project'].includes(scope)&&(scope==='global'?projectId===null:typeof projectId==='string'&&projectId)&&typeof commandId==='string'&&commandId.trim()&&commandId.length<=200&&typeof binding==='string'&&/^[a-f0-9]{64}$/u.test(binding),'INVALID_QUEUE_CONTROL','Native capture needs exact host scope and command without supplied targets.');
  const known=this.state.controlReceipts?.find(item=>item.commandId===commandId);
  if(known){
   invariant(known.stopScope?.nativeTargets!==undefined,'QUEUE_CONTROL_IDEMPOTENCY_CONFLICT','Original command was not a complete native capture.');
   return this.cancelScopeIntent({...request,projectId,nativeTargets:copy(known.stopScope.nativeTargets),...(known.stopScope.projectBindings!==undefined?{projectBindings:copy(known.stopScope.projectBindings)}:{}),replayOnly:true});
  }
  invariant(request.replayOnly!==true,'QUEUE_CONTROL_RECEIPT_UNAVAILABLE','Original native capture receipt is no longer retained.');
  invariant(typeof captureNativeTargets==='function'&&typeof beforeCommit==='function','INVALID_QUEUE_CONTROL','Native scope capture owner and publication authority are required.');
  const key=scope==='global'?'global':'project:'+projectId;
  this.scopeStopFences.set(key,(this.scopeStopFences.get(key)||0)+1);
  try{
   // No queue writer held across owner reads. Existing counted dispatch fence
   // spans asynchronous native capture AND durable intent publication.
   const captured=await captureNativeTargets({scope,projectId});
   invariant(Array.isArray(captured)||captured&&Object.keys(captured).length===2&&Object.hasOwn(captured,'targets')&&Object.hasOwn(captured,'projectBindings'),'INVALID_QUEUE_CONTROL','Native capture must return only original targets and optional project bindings.');
   const projectBindings=Array.isArray(captured)?undefined:scopeProjectBindings(captured.projectBindings,scope,projectId),nativeTargets=nativeScopeTargets(Array.isArray(captured)?captured:captured.targets,scope,projectId,projectBindings);
   return await this.cancelScopeIntent({...request,projectId,nativeTargets,...(projectBindings!==undefined?{projectBindings}:{}),beforeCommit});
  }finally{
   const remaining=(this.scopeStopFences.get(key)||1)-1;
   if(remaining)this.scopeStopFences.set(key,remaining);else{this.scopeStopFences.delete(key);notifyObservers(this,'changed',this.snapshot());}
  }
 }
 cancelScopeIntent({scope,projectId=null,expectedRevision,commandId,binding,beforeCommit,replayOnly=false,nativeTargets=undefined,projectBindings=undefined,confirmationRevision=undefined}){
  invariant(confirmationRevision===undefined||typeof confirmationRevision==='string'&&/^[a-f0-9]{64}$/u.test(confirmationRevision),'INVALID_QUEUE_CONTROL','Native scope confirmation revision is invalid.');
  if(projectBindings!==undefined)projectBindings=scopeProjectBindings(projectBindings,scope,projectId);
  if(nativeTargets!==undefined)nativeTargets=nativeScopeTargets(nativeTargets,scope,projectId,projectBindings);
  invariant(['global','project'].includes(scope)&&(scope==='global'?projectId===null:typeof projectId==='string'&&projectId)&&typeof commandId==='string'&&commandId.trim()&&commandId.length<=200&&typeof binding==='string'&&/^[a-f0-9]{64}$/u.test(binding),'INVALID_QUEUE_CONTROL','Scope stop requires its exact level, command and host binding.');
  if(expectedRevision===undefined){const saved=this.state.controlReceipts?.find(r=>r.commandId===commandId);if(saved)expectedRevision=saved.revision-1;}
  const key=scope==='global'?'global':'project:'+projectId;let known;try{known=this.cancelScopeReceiptReadonly({scope,projectId,expectedRevision,commandId,binding,nativeTargets,projectBindings,confirmationRevision});}catch(error){return Promise.reject(error);}
  if(!known)this.scopeStopFences.set(key,(this.scopeStopFences.get(key)||0)+1);
  const change=this.#change(next=>{
   if(expectedRevision===undefined)expectedRevision=next.revision;
   const result=this.#controlReceipt(next,commandId,cancelScopePayload({scope,projectId,expectedRevision,binding,nativeTargets,projectBindings,confirmationRevision}),expectedRevision,undefined,replayOnly,()=>{
    this.#assertControl(next,null,{expectedRevision});const jobs=next.jobs.filter(job=>(!TERMINAL.has(job.state)||job.resourceLease)&&scopeIncludesProject(job.projectId,scope,projectId,projectBindings));
    invariant(jobs.length<=10000,'QUEUE_CONTROL_LIMIT','Native stop scope is too large.');
    const targets=jobs.map(job=>({...reference(job),jobId:job.jobId,attempt:job.attempt}));
    if(scope==='global')next.globalPaused=true;else if(!next.pausedProjects.includes(projectId))next.pausedProjects.push(projectId);
    for(const job of jobs)if(!TERMINAL.has(job.state))this.#requestCancel(job);
    return {targets};
   });
   const receipt=next.controlReceipts.find(item=>item.commandId===commandId);
   if(!result.replayed)receipt.stopScope={scope,projectId,targets:result.targets,...(confirmationRevision!==undefined?{confirmationRevision}:{}),...(projectBindings!==undefined?{projectBindings}:{}),...(nativeTargets!==undefined?{nativeTargets,nativeProofs:[]}:{})};
   if(!result.replayed){
    invariant(Buffer.byteLength(JSON.stringify(scopeWithNativeProofBudget(receipt.stopScope),null,2))<=2*1024*1024,'QUEUE_CONTROL_LIMIT','Aggregate native stop composition including reserved proofs exceeds its byte budget.');
    assertControlReceiptBudget(next.controlReceipts);
   }
   invariant(receipt.stopScope,'QUEUE_CONTROL_IDEMPOTENCY_CONFLICT','Original command was not a native scope stop.');
   return {...result,...(receipt.stopScope.confirmationRevision!==undefined?{confirmationRevision:receipt.stopScope.confirmationRevision}:{}),targets:receipt.stopScope.targets,...(receipt.stopScope.projectBindings!==undefined?{projectBindings:receipt.stopScope.projectBindings}:{}),...(receipt.stopScope.nativeTargets!==undefined?{nativeTargets:receipt.stopScope.nativeTargets,nativeProofs:receipt.stopScope.nativeProofs}:{})};
  },{beforeCommit:known?undefined:beforeCommit});
  return change.finally(()=>{if(!known){const remaining=(this.scopeStopFences.get(key)||1)-1;if(remaining)this.scopeStopFences.set(key,remaining);else{this.scopeStopFences.delete(key);notifyObservers(this,'changed',this.snapshot());}}});
 }
 settleScopeNativeTarget(request,{targetId,confirmEffect}={}){
  invariant(typeof confirmEffect==='function'&&typeof targetId==='string','INVALID_QUEUE_CONTROL','Native scope settlement requires a trusted exact effect proof.');
  request={scope:request.scope,projectId:request.projectId??null,expectedRevision:request.expectedRevision,commandId:request.commandId,binding:request.binding,...(request.confirmationRevision!==undefined?{confirmationRevision:request.confirmationRevision}:{}),...(request.projectBindings!==undefined?{projectBindings:copy(request.projectBindings)}:{}),...(request.nativeTargets!==undefined?{nativeTargets:copy(request.nativeTargets)}:{})};
  const initial=this.cancelScopeReceiptReadonly(request);invariant(initial&&initial.nativeTargets?.some(target=>target.id===targetId),'TARGET_MISMATCH','Native target is not in the accepted stop scope.');
  const known=initial.nativeProofs.find(proof=>proof.targetId===targetId);if(known)return Promise.resolve({...known,replayed:true});let proof;
  return this.#change(next=>{
   const receipt=next.controlReceipts?.find(item=>item.commandId===request.commandId);invariant(receipt?.fingerprint===controlFingerprint(cancelScopePayload(request))&&receipt.stopScope.nativeTargets?.some(target=>target.id===targetId),'TARGET_MISMATCH','Native scope receipt changed before proof commit.');
   const saved=receipt.stopScope.nativeProofs.find(value=>value.targetId===targetId);if(saved)return {...saved,replayed:true};
   const value={targetId,effectStopped:true,evidenceHash:proof.evidenceHash};receipt.stopScope.nativeProofs.push(value);return {...value,replayed:false};
  },{beforeCommit:async()=>{
   if(this.cancelScopeReceiptReadonly(request)?.nativeProofs.some(value=>value.targetId===targetId))return;
   proof=await confirmEffect(copy(initial.nativeTargets.find(target=>target.id===targetId)));
   invariant(proof?.targetId===targetId&&proof.effectStopped===true&&proof.effectActive===false&&proof.unknown===false&&typeof proof.evidenceHash==='string'&&/^sha256:[a-f0-9]{64}$/u.test(proof.evidenceHash),'NATIVE_STOP_UNCONFIRMED','Native scope target is not proven stopped.');
  }});
 }
 cancelIntent({jobId,target,expectedJobRevision,commandId,binding,beforeCommit,replayOnly=false}){
  invariant(typeof binding==='string'&&/^[a-f0-9]{64}$/u.test(binding)&&target&&typeof commandId==='string'&&commandId.trim().length>0&&commandId.length<=200&&typeof expectedJobRevision==='string'&&/^[a-f0-9]{64}$/u.test(expectedJobRevision),'INVALID_QUEUE_CONTROL','Native cancellation requires its command, exact CAS and captured owner binding.');
  return this.#change(next=>this.#controlReceipt(next,commandId,cancelPayload({jobId,target,expectedJobRevision,binding}),undefined,expectedJobRevision,replayOnly,()=>{
   this.#assertControl(next,jobId,{target,expectedJobRevision});const job=this.#find(next,jobId);invariant(!TERMINAL.has(job.state),'ACTION_NOT_ALLOWED','A terminal native cycle is read-only.');
   // Fence a waiting start without losing the native queued-cancel distinction.
   // A running/unknown cycle retains its lease until native terminal proof.
   this.#requestCancel(job);return {jobId};
  }),{beforeCommit});
 }
 requestCancel(jobId,{target,beforeCommit}={}){return this.#change(next=>{if(target)this.#assertControl(next,jobId,{target});const job=this.#find(next,jobId);if(!TERMINAL.has(job.state))this.#requestCancel(job);return job;},{beforeCommit});}
 #requestCancel(job){job.stopRequested=true;job.manualPaused=true;if(job.state!=='waiting')job.state='stopping';job.reason='USER_CANCEL';}
 pause({scope,projectId,jobId,paused=true,expectedRevision,expectedJobRevision,target,beforeCommit,commandId,binding,replayOnly=false,projectBindings,accountGeneration,assertEffectCurrent}){
  invariant(["global","project","task"].includes(scope)&&typeof paused==="boolean","INVALID_PAUSE_SCOPE","Pause scope is invalid.");
  invariant(commandId===undefined||scope!=="task"||target,"INVALID_QUEUE_CONTROL","A durable task control requires its exact native target.");
  invariant(binding===undefined||typeof binding==="string"&&/^[a-f0-9]{64}$/u.test(binding),"INVALID_QUEUE_CONTROL","Native control binding must be a host fingerprint.");
  if(projectBindings!==undefined){invariant(!paused&&scope!=='task','INVALID_QUEUE_CONTROL','Original root bindings belong to upper Resume.');projectBindings=scopeProjectBindings(projectBindings,scope,projectId);}
  invariant(accountGeneration===undefined||!paused&&scope!=='task'&&Number.isSafeInteger(accountGeneration)&&accountGeneration>=0,'INVALID_QUEUE_CONTROL','Original account generation belongs to upper Resume.');
  const payload=pausePayload({scope,projectId,jobId,paused,expectedRevision,expectedJobRevision,target,binding});
  return this.#change(next=>this.#controlReceipt(next,commandId,payload,expectedRevision,expectedJobRevision,replayOnly,()=>{
   this.#assertControl(next,jobId,{expectedRevision,expectedJobRevision,target});
   if(!paused&&scope!=='task'){const held=heldJobIds(next);invariant(!(next.controlReceipts||[]).some(receipt=>receipt.stopScope&&(receipt.stopScope.scope==='global'||scope==='project'&&this.projectScopeContains(projectId,receipt.stopScope.projectId))&&pendingScopeStop(receipt,held)),'STOP_IN_PROGRESS','This scope still has an unfinished native stop.');}
   if(scope==="global")next.globalPaused=paused;
   else if(scope==="project"){invariant(projectId,"INVALID_PAUSE_SCOPE","Project pause requires a project.");const id=String(projectId);next.pausedProjects=next.pausedProjects.filter(p=>p!==id);if(paused)next.pausedProjects.push(id);}
   else {const job=this.#find(next,jobId);invariant(paused||!job.stopRequested||TERMINAL.has(job.state),'STOP_IN_PROGRESS','An unfinished cancellation cannot be resumed.');job.manualPaused=paused;}
   return {scope,paused,projectId:projectId||null,jobId:jobId||null};
  },()=>!paused&&scope!=='task'?{resumeScope:{scope,projectId:projectId??null,targets:next.jobs.filter(job=>!TERMINAL.has(job.state)&&(job.state!=='waiting'||job.resourceLease)&&(scope==='global'||this.projectScopeContains(job.projectId,projectId))).map(job=>({...reference(job),jobId:job.jobId,attempt:job.attempt})),settled:[],...(projectBindings!==undefined?{projectBindings}:{}),...(accountGeneration!==undefined?{accountGeneration}:{})}}:{}),{beforeCommit,assertCurrent:assertEffectCurrent});
 }
 reorder(jobId,{beforeJobId=null,expectedRevision,expectedJobRevision,target,beforeCommit,commandId,binding,replayOnly=false}={}){
  if(commandId!==undefined)invariant(typeof binding==='string'&&/^[a-f0-9]{64}$/u.test(binding)&&target,'INVALID_QUEUE_CONTROL','Addressed reorder needs its captured host binding.');
  const payload=reorderPayload({jobId,beforeJobId,expectedRevision,expectedJobRevision,target,binding});
  return this.#change(next=>this.#controlReceipt(next,commandId,payload,expectedRevision,expectedJobRevision,replayOnly,()=>{
   this.#assertControl(next,jobId,{expectedRevision,expectedJobRevision,target});
   invariant(expectedRevision===next.revision,"STALE_REVISION","Queue order changed.");
   const job=this.#find(next,jobId);invariant(job.state==="waiting"&&!job.resourceLease&&!job.stopRequested,"QUEUE_JOB_NOT_WAITING","Only waiting jobs without a retained cycle can be reordered.");
   let before=null;if(beforeJobId){before=this.#find(next,beforeJobId);invariant(before.projectId===job.projectId&&before.state==="waiting"&&!before.resourceLease&&!before.stopRequested&&before.jobId!==job.jobId,"INVALID_QUEUE_ORDER","Reorder target must be another waiting job of the same project.");}
   next.jobs=next.jobs.filter(j=>j.jobId!==job.jobId);
   const index=before?next.jobs.findIndex(j=>j.jobId===before.jobId):next.jobs.reduce((last,j,index)=>j.projectId===job.projectId?index+1:last,next.jobs.length);
   next.jobs.splice(index,0,job);return job;
  }),{beforeCommit});
 }
 mark(jobId,state,{reason=null,resourceLease=null,expectedState=null,expectedRevision,expectedJobRevision,target,beforeCommit}={}){
  invariant(STATES.has(state),"INVALID_QUEUE_STATE","Queue admission state is invalid.");
  return this.#change(next=>{
   this.#assertControl(next,jobId,{expectedRevision,expectedJobRevision,target});
   const job=this.#find(next,jobId);if(expectedState)invariant(job.state===expectedState,"STALE_QUEUE_JOB","Queue job changed.");
   invariant(!TERMINAL.has(job.state)||state===job.state,"QUEUE_JOB_TERMINAL","A terminal queue attempt cannot be restarted.");
   job.state=state;job.reason=reason;
   if(resourceLease)job.resourceLease={leaseId:String(resourceLease.leaseId),generation:Number(resourceLease.generation)};
   if(TERMINAL.has(state))job.finishedAt=this.clock();this.#prune(next);return job;
  },{beforeCommit});
 }
 park(jobId,{reason="TECHNICAL_CHECKPOINT",expectedState="active"}={}){
  return this.#change(next=>{const job=this.#find(next,jobId);if(expectedState)invariant(job.state===expectedState,"STALE_QUEUE_JOB","Queue job changed.");invariant(!TERMINAL.has(job.state),"QUEUE_JOB_TERMINAL","A terminal queue attempt cannot be parked.");job.state="waiting";job.reason=String(reason);job.technicalCheckpoint={reason:String(reason),savedAt:this.clock()};return job;});
 }
 authorizeShutdownResume(jobId){
  return this.#change(next=>{
   const job=this.#find(next,jobId);
   if(job.technicalCheckpoint?.reason==="TECHNICAL_APPLICATION_SHUTDOWN")job.technicalCheckpoint.reason="TECHNICAL_APPLICATION_RESUME";
   if(["APPLICATION_SHUTDOWN_HOLD","APPLICATION_SHUTDOWN_NOT_STARTED"].includes(job.reason))job.reason=null;
   return job;
  });
 }
 clearTechnicalCheckpoint(jobId){return this.#change(next=>{const job=this.#find(next,jobId);delete job.technicalCheckpoint;return job;});}
 clearResourceLease(jobId,leaseId){return this.#change(next=>{const job=this.#find(next,jobId);invariant(!job.resourceLease||job.resourceLease.leaseId===String(leaseId),"TARGET_MISMATCH","Resource cleanup belongs to another cycle.");delete job.resourceLease;this.#prune(next);return job;});}
 #find(next,id){const job=next.jobs.find(j=>j.jobId===String(id));invariant(job,"QUEUE_JOB_NOT_FOUND","Queue job was not found.");return job;}
 #controlReceipt(next,commandId,payload,expectedRevision,expectedJobRevision,replayOnly,apply,capture=()=>({})){
  if(commandId===undefined){invariant(!replayOnly,"INVALID_QUEUE_CONTROL","Replay requires a native command identity.");return apply();}
  invariant(typeof commandId==="string"&&commandId.trim().length>0&&commandId.length<=200&&(Number.isSafeInteger(expectedRevision)&&expectedRevision>=0||typeof expectedJobRevision==='string'&&/^[a-f0-9]{64}$/u.test(expectedJobRevision)),"INVALID_QUEUE_CONTROL","A durable control requires a command identity and native revision.");
  const fingerprint=controlFingerprint(payload),known=next.controlReceipts?.find(item=>item.commandId===commandId);
  if(known){invariant(known.fingerprint===fingerprint,"QUEUE_CONTROL_IDEMPOTENCY_CONFLICT","Control command cannot change its payload or native target.");return {commandId,revision:known.revision,replayed:true};}
  invariant(!replayOnly,"QUEUE_CONTROL_RECEIPT_UNAVAILABLE","The original native control receipt is no longer retained.");
  const value=apply(),receipt={commandId,fingerprint,revision:next.revision+1,...capture()};
  const all=[...(next.controlReceipts||[]),receipt],held=heldJobIds(next),retained=all.filter(item=>pendingScopeControl(item,held));
  invariant(retained.length<256,'QUEUE_CONTROL_LIMIT','Pending native control receipts must be retained.');
  const recent=all.filter(item=>!pendingScopeControl(item,held)).slice(-(256-retained.length)),keep=new Set([...retained,...recent]);next.controlReceipts=all.filter(item=>keep.has(item));assertControlReceiptBudget(next.controlReceipts);
  return {...value,commandId,revision:receipt.revision,replayed:false};
 }
 #assertControl(next,jobId,{expectedRevision,expectedJobRevision,target}){
  if(expectedRevision!==undefined)invariant(expectedRevision===next.revision,"STALE_REVISION","Queue control state changed.");
  if(expectedJobRevision!==undefined){invariant(target&&typeof expectedJobRevision==='string'&&/^[a-f0-9]{64}$/u.test(expectedJobRevision),'INVALID_QUEUE_CONTROL','Exact job control basis is required.');invariant(queueControlRevision(this.#find(next,jobId))===expectedJobRevision,'STALE_REVISION','Native queue attempt changed.');}
  if(target===undefined)return;
  invariant(target&&target.jobId===jobId,"TARGET_MISMATCH","Queue control must name the exact job.");
  const job=this.#find(next,jobId);
  for(const key of ["projectId","ownerType","ownerId","attempt"])invariant(target[key]===job[key],"TARGET_MISMATCH","Queue control belongs to another native attempt.");
  if(target.commandId!==undefined)invariant(target.commandId===job.commandId,'TARGET_MISMATCH','Queue control belongs to another native command.');
  invariant(target.nativeRef&&typeof target.nativeRef==="object"&&!Array.isArray(target.nativeRef)&&Object.keys(target.nativeRef).length===Object.keys(job.nativeRef).length&&Object.entries(job.nativeRef).every(([key,value])=>target.nativeRef[key]===value),"TARGET_MISMATCH","Queue control native reference changed.");
 }
 #prune(next){const terminal=next.jobs.filter(j=>TERMINAL.has(j.state)&&!j.resourceLease);const removed=new Set(terminal.slice(0,Math.max(0,terminal.length-this.terminalRetention)).map(j=>j.jobId));next.jobs=next.jobs.filter(j=>!removed.has(j.jobId));}
 #change(update,{beforeCommit,assertCurrent}={}){const result=this.serial.catch(()=>{}).then(async()=>{
  invariant(this.initialized,"QUEUE_NOT_INITIALIZED","Queue must be loaded before mutation.");
  if(beforeCommit!==undefined){invariant(typeof beforeCommit==="function","INVALID_QUEUE_CONTROL","Native precommit validation must be a function.");await beforeCommit();}
  assertCurrent?.();
  const next=this.snapshot(),value=update(next);
  if(JSON.stringify(next)!==JSON.stringify(this.state)){next.revision++;validate(next);await this.store.write(next,{assertCurrent});this.state=next;notifyObservers(this,"changed",this.snapshot());}
  return copy(value);
 });this.serial=result;return result;}
}
module.exports={ToolQueueStore,reference,identity,STATES,TERMINAL,queueControlRevision,nativeScopeTarget,scopeProjectBindings};
