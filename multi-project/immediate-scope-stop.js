"use strict";
const {createHash}=require('node:crypto');
const {invariant}=require('./errors');
const {nativeScopeTarget}=require('./tool-queue-store');
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pending=row=>['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(row.status)||Boolean(row.lease);

// STOP is a control operation over existing native owners, not a presentation
// request. It never reads transcripts, historical tasks, provider quotas or
// source files. The existing queue retains its exact stop receipt and proofs.
class ImmediateScopeStop {
 constructor({queue,coordinator,broker,resources,projectIdsReadonly,signalOwner,stopOwner,record=()=>{}}){
  Object.assign(this,{queue,coordinator,broker,resources,projectIdsReadonly,signalOwner,stopOwner,record});this.pending=new Map();
 }
 #identity(request){
  invariant(request&&Object.keys(request).every(k=>['scope','projectId','commandId'].includes(k))&&['global','project'].includes(request.scope)&&(request.scope==='global'?request.projectId===null:typeof request.projectId==='string'&&request.projectId.trim()===request.projectId&&request.projectId.length>0&&request.projectId.length<=200)&&typeof request.commandId==='string'&&/^[a-zA-Z0-9_-]{1,200}$/u.test(request.commandId),'INVALID_QUEUE_CONTROL','Exact stop scope and command are required.');
  return {...request,binding:digest(['immediate-native-stop-v1',request.scope,request.projectId])};
 }
 async stop(input){
  const request=this.#identity(structuredClone(input)),old=this.pending.get(request.commandId);
  if(old){invariant(old.binding===request.binding,'QUEUE_CONTROL_IDEMPOTENCY_CONFLICT','Stop command belongs to another scope.');return old.acceptance;}
  // Capture the domain's in-memory project membership, including native aliases.
  // A disappeared source folder does not erase ownership of an existing process.
  const projectIds=this.projectIdsReadonly(request),members=new Set(projectIds);
  invariant(Array.isArray(projectIds)&&projectIds.length<=1000&&projectIds.every(id=>typeof id==='string'&&id),'TARGET_MISMATCH','Native stop scope membership is unavailable.');
  const includes=id=>request.scope==='global'||members.has(id);
  const retained=this.queue.nativeScopeIntentReadonly(request),snapshot=this.broker.snapshot(),selected=snapshot.requests.filter(r=>includes(r.projectId)&&pending(r)&&!(r.requiresModel===false&&r.ownerType==='auxiliary'&&!r.resourceParent&&!r.nativeDispatch&&!r.nativeEffect&&r.resourceClaims?.length&&r.resourceClaims.every(c=>c.domain==='documents'&&c.namespace==='canvas-metadata'))),rows=retained?retained.nativeTargets.filter(t=>t.kind==='admission').map(t=>this.broker.scopeStopTargetReadonly(t)).filter(pending):selected;
  const ids=[...new Set(rows.map(r=>r.projectId))],types=[...new Set(rows.map(r=>r.ownerType))];
  const captured=retained?.nativeTargets||(ids.length&&types.length?this.broker.scopeStopTargetsReadonly({projectIds:ids,ownerTypes:types,wholeInvocations:true}).targets.filter(t=>rows.some(r=>r.requestId===t.reference.requestId)):[]);
  if(!retained){
   // An orphan hold cannot be silently dropped from the result. Its addressed
   // marker remains pending; it never grants permission to kill a guessed PID.
   const held=this.resources.snapshot().leases,jobs=this.queue.snapshot({includeControlReceipts:false}).jobs;
   for(const lease of held.filter(l=>includes(l.projectId))){
    if(rows.some(r=>r.lease?.resourceLease?.leaseId===lease.leaseId)||jobs.some(j=>j.resourceLease?.leaseId===lease.leaseId))continue;
    captured.push(nativeScopeTarget({kind:'native-owner',projectId:lease.projectId,ownerType:lease.ownerType,ownerId:lease.ownerId,reference:{nativeKind:'orphan-resource-hold',leaseId:lease.leaseId,revision:lease.generation,claimsFingerprint:digest(lease.claims)}}));
   }
  }
  // No await before the gate and all live cancellation signals. Persistence or
  // a failed/slow proof for owner A cannot prevent signalling owner B.
  const releaseGate=retained?()=>{}:this.queue.holdImmediateStop(request);
  this.coordinator.signalImmediateStop({includes:job=>retained?retained.targets.some(t=>t.jobId===job.jobId&&t.attempt===job.attempt):includes(job.projectId)});
  const signals=rows.filter(r=>r.requiresModel!==false).map(row=>Promise.resolve().then(()=>this.signalOwner(structuredClone(row))).catch(error=>this.record({code:error.code||'NATIVE_INTERRUPT_UNCONFIRMED',requestId:row.requestId})));
  const entry={binding:request.binding,releaseGate,acceptance:null};
  entry.acceptance=(async()=>{
   let receipt;
   try{
    const bindings=request.scope==='global'?undefined:projectIds.map(projectId=>({projectId,catalogProjectId:request.projectId,binding:request.binding}));
    receipt=await this.queue.cancelScopeIntentWithNativeCapture({...request,...(retained?{expectedRevision:retained.basisRevision,...(retained.confirmationRevision?{confirmationRevision:retained.confirmationRevision}:{})}:{confirmationRevision:digest([request.binding,request.commandId])})},{captureNativeTargets:async()=>bindings?{targets:captured,projectBindings:bindings}:captured,beforeCommit:async()=>{}});
    releaseGate();
   }catch(error){
    // Keep the in-memory stop gate when the disk cannot acknowledge the intent.
    // Live signals have already been sent. A retry may persist the same command.
    this.pending.delete(request.commandId);this.record({code:error.code||'STOP_PERSISTENCE_FAILED',commandId:request.commandId});throw error;
   }
   const accepted={...request,expectedRevision:receipt.revision-1,...(receipt.confirmationRevision?{confirmationRevision:receipt.confirmationRevision}:{})};
   const work=this.coordinator.cancelNativeScopeExact(accepted,{
    captureNativeTargets:async()=>captured,
    cancelNativeTarget:async target=>{if(target.kind==='admission')await this.stopOwner(target);},
    confirmNativeTarget:async target=>{
     invariant(target.kind==='admission','NATIVE_STOP_UNCONFIRMED','Original orphan resource hold requires owner reconciliation.');
     const row=this.broker.scopeStopTargetReadonly(target),stopped=!pending(row)&&Number.isFinite(row.finishedAt);
     invariant(stopped,'NATIVE_STOP_UNCONFIRMED','Original native owner remains active or unconfirmed.');
     return {targetId:target.id,effectStopped:true,effectActive:false,unknown:false,evidenceHash:'sha256:'+digest([target.id,row.status,row.finishedAt,row.nativeDispatch,row.nativeEffect])};
    }
   }).then(result=>{entry.result=result;return result;}).catch(error=>{entry.error=error.code||'NATIVE_STOP_UNCONFIRMED';this.record({code:entry.error,commandId:request.commandId});});
   entry.work=Promise.allSettled([work,...signals]).finally(()=>{entry.done=true;const completed=[...this.pending].filter(([,v])=>v.done);for(const [id]of completed.slice(0,-32))this.pending.delete(id);});
   return {accepted:true,commandId:request.commandId,scope:request.scope,projectId:request.projectId,nativeConfirmation:'pending',requestedOwners:signals.length};
  })();
  this.pending.set(request.commandId,entry);
  return entry.acceptance;
 }
 async status(input){
  const request=this.#identity(structuredClone(input));let receipt;
  try{receipt=this.queue.nativeScopeIntentReadonly(request);}catch(error){if(error.code==='QUEUE_CONTROL_IDEMPOTENCY_CONFLICT')return {owned:false};throw error;}
  if(!receipt)return {owned:false};
  // A native terminal event may arrive after the first confirmation attempt.
  // Persist only the exact original broker's terminal+released proof; never
  // infer it from an absent UI row, pause flag or another same-name owner.
  for(const target of receipt.nativeTargets.filter(t=>t.kind==='admission'&&!receipt.nativeProofs.some(p=>p.targetId===t.id))){
    try{
      const row=this.broker.scopeStopTargetReadonly(target);if(pending(row)||!Number.isFinite(row.finishedAt))continue;
      await this.queue.settleScopeNativeTarget({...request,expectedRevision:receipt.basisRevision,...(receipt.confirmationRevision?{confirmationRevision:receipt.confirmationRevision}:{}),nativeTargets:receipt.nativeTargets,...(receipt.projectBindings?{projectBindings:receipt.projectBindings}:{})},{targetId:target.id,confirmEffect:async original=>{
        const current=this.broker.scopeStopTargetReadonly(original);invariant(!pending(current)&&Number.isFinite(current.finishedAt),'NATIVE_STOP_UNCONFIRMED','Original owner has not finished.');
        return {targetId:original.id,effectStopped:true,effectActive:false,unknown:false,evidenceHash:'sha256:'+digest([original.id,current.status,current.finishedAt,current.nativeDispatch,current.nativeEffect])};
      }});
    }catch(error){this.record({code:error.code||'NATIVE_STOP_UNCONFIRMED',commandId:request.commandId});}
  }
  receipt=this.queue.nativeScopeIntentReadonly(request);
  const jobs=this.queue.snapshot({includeControlReceipts:false}).jobs;
  const pendingJobs=receipt.targets.filter(t=>{const j=jobs.find(j=>j.jobId===t.jobId&&j.attempt===t.attempt);return !j||!['completed','cancelled','error'].includes(j.state)||j.resourceLease;});
  const pendingNative=receipt.nativeTargets.filter(t=>!receipt.nativeProofs.some(p=>p.targetId===t.id));
  const entry=this.pending.get(request.commandId),errors=entry?.result?.nativeResults?.filter(r=>r.error).map(r=>({ownerType:r.ownerType,ownerId:r.ownerId,code:r.error.code}))||[];
  return {owned:true,accepted:true,commandId:request.commandId,nativeConfirmation:!pendingJobs.length&&!pendingNative.length?'terminal':'pending',pendingOwners:pendingJobs.length+pendingNative.length,processing:Boolean(entry&&!entry.done),errors};
 }
 async settled(commandId){const entry=this.pending.get(commandId);if(!entry)return null;await entry.acceptance;await entry.work;return entry.result||{nativeConfirmation:'pending',error:entry.error};}
}
module.exports={ImmediateScopeStop};
