'use strict';
const {invariant}=require('../multi-project/errors');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {isMetadataObservation}=require('./metadata-access');
const {normalizeClaim}=require('../multi-project/resource-coordinator');
const {fingerprint}=require('./contracts');
const fs=require('node:fs/promises');

// The existing native process ledger, admitted by its one exact file path.
// Recovery observes it without writes; a live terminal can checkpoint it
// before its model slot settles. No new store, owner exemption or model call.
class ContentNativeTerminalAccess {
 constructor({metadataAccess,chatService}){Object.assign(this,{metadataAccess,chatService});this.active=new Map();this.inquiries=new Set();}
 isCheckpointRequest(request){
  if(request?.requiresModel!==false||request.ownerType!=='project-content-metadata'||!Array.isArray(request.resourceClaims))return false;
  return [...this.inquiries].some(entry=>{const captured=entry.request;
   return captured&&!entry.controller.signal.aborted&&captured.projectId===request.projectId&&captured.ownerId===request.ownerId&&captured.idempotencyKey===request.idempotencyKey&&captured.accountGeneration===request.accountGeneration
    &&fingerprint(captured.resourceClaims.map(claim=>normalizeClaim(captured.projectId,claim)))===fingerprint(request.resourceClaims.map(claim=>normalizeClaim(request.projectId,claim)));
  });
 }
 cancelPending(){
  // Withdraw only a host inquiry which has not acquired its exact grant.
  // Admitted IO and unknown persisted owners still need their original proof.
  for(const entry of this.inquiries)if(!this.isAdmitted(entry))entry.controller.abort('application-shutdown');
 }
 async waitForIdle(){while(this.inquiries.size)await Promise.allSettled([...this.inquiries].map(entry=>entry.pending));}
 isAdmitted(entry){
  if(entry?.admitted)return true;const identity=entry?.request;
  if(!identity)return false;
  // Broker persistence/drain may still be awaited by acquire(), even though
  // this exact addressed writer already owns a live, validated resource grant.
  const broker=this.metadataAccess.admission,request=broker.snapshot().requests.find(value=>value.projectId===identity.projectId&&value.ownerType===identity.ownerType&&value.ownerId===identity.ownerId&&value.idempotencyKey===identity.idempotencyKey);
  if(request?.status!=='running'||!request.lease?.leaseId)return false;
  try{broker.validateLease(request.lease.leaseId,{projectId:identity.projectId,ownerType:identity.ownerType,ownerId:identity.ownerId,requiresModel:false});return true;}catch{return false;}
 }
 async reconcileCheckpoint(projectId,request,captured,context){
  const broker=this.metadataAccess.admission;
  if(!request.expectedTurnId||request.stop)return false;
  const candidates=broker.snapshot().requests.filter(value=>value.status==='unconfirmed'&&value.reasonCode==='RECOVERY_RECONCILIATION_REQUIRED'&&value.requiresModel===false&&value.ownerType==='project-content-metadata'&&value.projectId===projectId&&value.accountGeneration===context.accountGeneration&&!value.nativeEffect&&!value.nativeDispatch&&!value.resourceParent&&value.lease?.leaseId&&value.resourceClaims?.length===1&&value.resourceClaims.every(raw=>{const claim=normalizeClaim(projectId,raw);return ['read','write'].includes(claim.mode)&&claim.domain==='documents'&&claim.namespace==='project-conversation-documents'&&claim.confidence==='exact'&&claim.resourceRoot===captured;}));
  if(candidates.length!==1)return false;
  const previous=candidates[0],identity=fingerprint(previous);
  if([...this.inquiries].some(entry=>entry.request?.ownerId===previous.ownerId&&!entry.controller.signal.aborted))return false;
  const check=async()=>{
   const current=broker.snapshot().requests.find(value=>value.requestId===previous.requestId);
   invariant(current&&fingerprint(current)===identity,'CONTENT_NATIVE_CHECKPOINT_CHANGED','Previous checkpoint admission changed during recovery.');
   const resource=previous.lease.resourceLease,held=resource&&broker.resources?.snapshot().leases.find(value=>value.leaseId===resource.leaseId);
   invariant(held&&held.generation===resource.generation&&held.projectId===projectId&&held.ownerType===previous.ownerType&&held.ownerId===previous.ownerId&&fingerprint(held.claims.map(claim=>normalizeClaim(projectId,claim)))===fingerprint(previous.resourceClaims.map(claim=>normalizeClaim(projectId,claim))),'CONTENT_NATIVE_CHECKPOINT_CHANGED','Recovery must retain the original exact metadata resource grant.');
   const live=await this.metadataAccess.captureContext(projectId);invariant(fingerprint(live)===fingerprint(context),'STALE_PROJECT_CONTEXT','Checkpoint recovery belongs to its original project and generation.');
   invariant(physicalPath(`${this.chatService.registry.snapshotFilePath(request.projectRoot,request.threadId)}.terminal-processes.json`)===captured,'CONTENT_METADATA_SCOPE_REQUIRED','Checkpoint recovery cannot address a different file.');
   invariant(!(await fs.lstat(captured)).isSymbolicLink()&&physicalPath(await fs.realpath(captured))===captured,'CONTENT_METADATA_SCOPE_REQUIRED','Checkpoint recovery cannot follow a redirected receipt.');
   await this.chatService.registry.assertThreadOwner(request.projectRoot,request.threadId,request.owner);
  };
  // Observe only the outcome of the former exact checkpoint read/write grant. The grant
  // stays held throughout; no new reader/model is admitted on unknown claims.
  await check();const bytes=await fs.readFile(captured),saved=JSON.parse(bytes);
  invariant(saved.version===1&&saved.projectRoot===request.projectRoot&&saved.threadId===request.threadId&&fingerprint(saved.owner)===fingerprint(request.owner)&&saved.stopCheckpoint?.turnId===request.expectedTurnId,'CONTENT_NATIVE_STOP_UNCONFIRMED','Unconfirmed checkpoint must retain its exact stopped-turn identity.');
  const proof=await this.chatService.inspectManagedTerminalProcesses({...request,stop:false,interrupt:null,recordCheckpoint:false,validateReceipt:check});
  await check();invariant(proof?.effectStopped===true&&proof.effectActive===false&&proof.unknown!==true,'CONTENT_NATIVE_STOP_UNCONFIRMED','An old metadata grant cannot settle an active or unknown native effect.');
  invariant((await fs.readFile(captured)).equals(bytes),'CONTENT_NATIVE_CHECKPOINT_CHANGED','Original checkpoint changed during native proof.');
  const result=await broker.release(previous.lease.leaseId,{outcome:'stopped',evidence:{nativeTerminalConfirmed:true,threadId:request.threadId,turnId:request.expectedTurnId}});
  invariant(result.released===true,'CONTENT_NATIVE_STOP_UNCONFIRMED','Checkpoint admission did not confirm its exact release.');return true;
 }
 async inspect(projectId,request){
  const readOnly=isMetadataObservation();
  invariant(!readOnly||!request.stop,'CONTENT_METADATA_SCOPE_REQUIRED','Recovery cannot stop or write native process receipts.');
  const file=()=>physicalPath(`${this.chatService.registry.snapshotFilePath(request.projectRoot,request.threadId)}.terminal-processes.json`),captured=file();
  const context=await this.metadataAccess.captureContext(projectId),key=JSON.stringify([projectId,captured,request.expectedTurnId||null,request.owner,context.identity,context.accountGeneration,request.stop===true]);
  await this.reconcileCheckpoint(projectId,request,captured,context);
  // A confirmed live host writer is still native local work. Reporting its
  // temporary READ conflict as unknown would fence that writer's own cycle.
  // This reports activity, never a stopped proof or permission to bypass IO.
  const existing=this.active.get(key);
  if(readOnly&&this.isAdmitted(existing))return {effectStopped:false,effectActive:true,receiptPublishing:true};
  if(!readOnly&&!request.stop&&existing?.pending)return existing.pending;
  const claims=[{resourceRoot:captured,domain:'documents',namespace:'project-conversation-documents',mode:readOnly?'read':'write',confidence:'exact'}];
  const entry={admitted:false,pending:null,controller:new AbortController()};if(!readOnly){invariant(!existing,'CONTENT_NATIVE_PROCESS_BUSY','The exact native process receipt already has a live writer.');this.active.set(key,entry);}
  this.inquiries.add(entry);entry.pending=this.metadataAccess.run(context,claims,async validate=>{await validate();entry.admitted=true;return this.chatService.inspectManagedTerminalProcesses({...request,recordCheckpoint:!readOnly,validateReceipt:async()=>{await validate();invariant(file()===captured,'CONTENT_METADATA_SCOPE_REQUIRED','Native process receipt address changed during IO.');}});},null,{signal:entry.controller.signal,captureRequest:value=>{entry.request=value;}});
  try{return await entry.pending;}
  catch(error){
   // Admission can yield after the first lookup: the same exact host writer
   // may acquire its grant before this passive read is rejected by that grant.
   // Recheck the live entry, never interpret the admission error as stopped.
   if(readOnly&&error.code==='CONTENT_METADATA_NOT_READY'&&this.isAdmitted(this.active.get(key)))return {effectStopped:false,effectActive:true,receiptPublishing:true};
   throw error;
  }
  finally{this.inquiries.delete(entry);if(this.active.get(key)===entry)this.active.delete(key);}
 }
}
module.exports={ContentNativeTerminalAccess};
