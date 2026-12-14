"use strict";

const crypto = require("crypto");
const {EventEmitter} = require("events");
const {invariant} = require("./errors");
const {notifyObservers} = require("./notify-observers");
const {normalizeClaim,claimsConflict} = require("./resource-coordinator");

const CLASSES = new Set(["interactive", "background"]);

const scopeRequestTarget=(request,{wholeInvocation=false}={})=>{
  const dispatch=request.nativeEffect||request.nativeDispatch,claimsFingerprint=crypto.createHash('sha256').update(JSON.stringify(request.resourceClaims)).digest('hex');
  const reference={requestId:request.requestId,idempotencyKey:request.idempotencyKey,accountGeneration:request.accountGeneration,commandFingerprint:request.commandFingerprint??null,claimsFingerprint,resourceParentLeaseId:request.resourceParent?.leaseId??null,resourceParentGeneration:request.resourceParent?.generation??null};
  if(wholeInvocation)reference.nativeKind=request.requiresModel===false?'admission-resource-cycle':'admission-model-cycle';
  else Object.assign(reference,{threadId:dispatch?.threadId??null,turnId:dispatch?.turnId??null,leaseId:request.lease?.leaseId??request.leaseId??null});
  return require('./tool-queue-store').nativeScopeTarget({kind:'admission',projectId:request.projectId,ownerType:request.ownerType,ownerId:request.ownerId,reference});
};

class ExecutionAdmissionBroker extends EventEmitter {
  constructor({hardCeiling = 3, effectiveCapacity = hardCeiling, reservedInteractive = 1, accountGeneration = () => 0, clock = Date.now, idFactory = crypto.randomUUID, persist = async () => {}, resourceCoordinator = null, dispatchAllowed = () => true} = {}) {
    super();
    invariant(Number.isInteger(hardCeiling) && hardCeiling >= 1, "INVALID_ADMISSION_CONFIGURATION", "hardCeiling must be positive.");
    invariant(Number.isInteger(reservedInteractive) && reservedInteractive >= 0 && reservedInteractive < hardCeiling, "INVALID_ADMISSION_CONFIGURATION", "reservedInteractive is invalid.");
    this.hardCeiling = hardCeiling;
    this.effectiveCapacity = Math.max(1, Math.min(hardCeiling, effectiveCapacity));
    this.reservedInteractive = reservedInteractive;
    this.accountGeneration = accountGeneration;
    this.clock = clock;
    this.idFactory = idFactory;
    this.persist = persist;
    this.resources = resourceCoordinator;
    invariant(typeof dispatchAllowed === "function", "INVALID_ADMISSION_CONFIGURATION", "Dispatch gate must be a function.");
    this.dispatchAllowed = dispatchAllowed;
    this.requests = new Map();
    this.idempotency = new Map();
    this.leases = new Map();
    this.projectFence = new Set();
    this.globalFence = false;
    this.rateLimitedUntil = 0;
    this.projectCursor = 0;
    this.serial = Promise.resolve();
    this.waiters = new Map();
    this.providerBlocked = false;
    this.committed = this.#capture();
  }

  async restore(snapshot) {
    invariant(!snapshot || snapshot.schemaVersion === 1, "ADMISSION_SCHEMA_UNSUPPORTED", "Admission snapshot schema is unsupported.");
    if (!snapshot) return this.snapshot();
    this.effectiveCapacity = Math.max(1, Math.min(this.hardCeiling, Number(snapshot.effectiveCapacity) || this.effectiveCapacity));
    this.rateLimitedUntil = Number(snapshot.rateLimitedUntil) || 0;
    this.providerBlocked = snapshot.providerBlocked === true || this.rateLimitedUntil > 0;
    this.projectFence = new Set(Array.isArray(snapshot.fencedProjects) ? snapshot.fencedProjects.map(String) : []);
    this.globalFence = Boolean(snapshot.admissionOpen === false);
    this.requests.clear(); this.idempotency.clear(); this.leases.clear();
    for (const raw of Array.isArray(snapshot.requests) ? snapshot.requests : []) {
      const request = {...raw,requiresModel:raw.requiresModel!==false,resourceClaims:Array.isArray(raw.resourceClaims)?raw.resourceClaims.map(item=>normalizeClaim(raw.projectId,item)):[]};
      if (["running", "pausing"].includes(request.status)) { request.status = "unconfirmed"; request.reasonCode = "RECOVERY_RECONCILIATION_REQUIRED"; }
      else if (String(request.status).startsWith("queued")) { request.status = "paused"; request.reasonCode = "RECOVERED_PAUSED"; }
      if(request.status==="unconfirmed"&&!request.nativeEffect&&request.nativeDispatch?.threadId)request.nativeEffect={threadId:request.nativeDispatch.threadId,turnId:request.nativeDispatch.turnId||null,reasonCode:"PROCESS_RESTARTED_WITH_NATIVE_DISPATCH"};
      const recoveredLease=request.lease;
      delete request.lease; delete request.leaseId;
      if((request.status==="unconfirmed"||['completed','error','stopped','paused'].includes(request.status)&&Number.isFinite(request.finishedAt))&&recoveredLease?.leaseId){
        invariant(recoveredLease.requestId===request.requestId&&recoveredLease.projectId===request.projectId&&recoveredLease.ownerType===request.ownerType&&recoveredLease.ownerId===request.ownerId,"ADMISSION_SNAPSHOT_INVALID","Restored lease belongs to another request.");
        this.leases.set(recoveredLease.leaseId,structuredClone(recoveredLease));request.leaseId=recoveredLease.leaseId;
      }
      if (request.requestId) this.requests.set(String(request.requestId), request);
      if (request.idempotencyKey) this.idempotency.set(this.#identity(request), String(request.requestId));
    }
    await this.#changed();
    await this.#recoverTerminalResources(snapshot);
    return this.snapshot();
  }

  async #recoverTerminalResources(snapshot) {
    if(!this.resources)return;
    const requests=Array.isArray(snapshot.requests)?snapshot.requests:[];
    const terminal=new Set(['completed','error','stopped','paused']);
    for(const raw of requests){
      if(!terminal.has(raw.status)||!Number.isFinite(raw.finishedAt))continue;
      const owned=this.resources.snapshot().leases.filter(resource=>resource.projectId===raw.projectId&&resource.ownerType===raw.ownerType&&resource.ownerId===raw.ownerId&&resource.accountGeneration===raw.accountGeneration&&resource.acquiredAt>=raw.acceptedAt&&resource.acquiredAt<=raw.finishedAt&&JSON.stringify(resource.claims)===JSON.stringify(raw.resourceClaims));
      // New checkpoints retain the precise lease until its second store has
      // durably released it. A missing resource means that release persisted
      // before the final admission ACK; native work must never be repeated.
      const proof=raw.lease;
      if(proof&&(proof.requestId!==raw.requestId||proof.projectId!==raw.projectId||proof.ownerType!==raw.ownerType||proof.ownerId!==raw.ownerId||proof.accountGeneration!==raw.accountGeneration))continue;
      // Legacy renderer command IDs were unique per invocation and also the
      // resource owner. Only their completed local IPC checkpoint can prove
      // an orphan release without a retained lease; arbitrary model/native
      // owners or reused resource generations remain unknown.
      const legacy=!proof&&raw.status==='completed'&&raw.requiresModel===false&&raw.ownerType==='auxiliary'&&/^renderer-/u.test(raw.ownerId)&&raw.idempotencyKey===raw.ownerId;
      if(!proof&&!legacy)continue;
      const clearCheckpoint=()=>{if(proof?.leaseId)this.leases.delete(proof.leaseId);};
      if(proof&&(!proof.resourceLease||!this.resources.snapshot().leases.some(item=>item.leaseId===proof.resourceLease.leaseId))){clearCheckpoint();continue;}
      const resource=proof?.resourceLease?owned.find(item=>item.leaseId===proof.resourceLease.leaseId&&item.generation===proof.resourceLease.generation):legacy&&owned.length===1&&owned[0].generation===1?owned[0]:null;
      if(!resource)continue;
      if(requests.some(other=>other.requestId!==raw.requestId&&(other.resourceParent?.leaseId===resource.leaseId&&['running','pausing','unconfirmed'].includes(other.status)||other.projectId===raw.projectId&&other.ownerType===raw.ownerType&&other.ownerId===raw.ownerId&&!terminal.has(other.status))))continue;
      if(raw.managedResourceStopProof){
        const stop=raw.managedResourceStopProof;
        if(raw.ownerType!=='smart-memory'||raw.requiresModel!==false||raw.status!=='stopped'||stop.targetId!==scopeRequestTarget(raw).id||!/^sha256:[a-f0-9]{64}$/u.test(stop.evidenceHash)||!Number.isFinite(stop.at)||requests.some(other=>other.resourceParent?.leaseId===resource.leaseId&&other.resourceParent.generation===resource.generation&&(['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(other.status)||other.lease)))continue;
        await this.resources.reconcileOwner({leaseId:resource.leaseId,generation:resource.generation,projectId:raw.projectId,ownerType:raw.ownerType,ownerId:raw.ownerId,stopped:true,expectedClaims:structuredClone(raw.resourceClaims),expectedAccountGeneration:proof.resourceLease.accountGeneration});
      }else await this.resources.release(resource.leaseId,resource.generation);
      clearCheckpoint();
    }
    await this.#changed();
  }

  accept(input) {
    return this.#serialize(async () => {
      invariant(!this.globalFence, "ADMISSION_CLOSED", "Execution admission is closed.");
      const request = this.#normalize(input);
      invariant(!this.projectFence.has(request.projectId), "CLOSING_IN_PROGRESS", "Project admission is closed.");
      const existingId = this.idempotency.get(this.#identity(request));
      if (existingId) {
        const existing=this.requests.get(existingId);
        invariant(JSON.stringify(existing.resourceClaims) === JSON.stringify(request.resourceClaims) && JSON.stringify(existing.resourceParent)===JSON.stringify(request.resourceParent) && existing.class===request.class&&existing.requiresModel===request.requiresModel&&(existing.commandFingerprint||null)===(request.commandFingerprint||null), "ADMISSION_IDEMPOTENCY_CONFLICT", "An accepted request cannot change its resource scope or command.");
        await this.#drain();
        return this.#publicRequest(this.requests.get(existingId));
      }
      invariant(!this.requests.has(request.requestId), "ADMISSION_REQUEST_ID_CONFLICT", "Request ID belongs to another command.");
      this.requests.set(request.requestId, request);
      this.idempotency.set(this.#identity(request), request.requestId);
      await this.#changed();
      await this.#drain();
      return this.#publicRequest(this.requests.get(request.requestId));
    });
  }

  async acquire(input, {signal, requestScopedCancellation = false} = {}) {
    const aborted=request=>Object.assign(new Error("Admission request interrupted."),{code:"ADMISSION_INTERRUPTED",...(request?{admissionNotDelivered:true,request}: {})});
    if(signal?.aborted)throw aborted();
    const accepted = await this.accept(input);
    const interrupt=()=>requestScopedCancellation?this.interruptRequest(accepted.requestId):this.interruptOwner(input.projectId,input.ownerType,input.ownerId);
    if(signal?.aborted){await interrupt();throw aborted(this.#publicRequest(this.requests.get(accepted.requestId)));}
    return new Promise((resolve, reject) => {
      const abort=()=>interrupt().catch(reject);
      const cleanup=()=>signal?.removeEventListener("abort",abort);
      this.#serialize(()=>{
        const latest=this.#publicRequest(this.requests.get(accepted.requestId));
        if(signal?.aborted){reject(aborted(latest));interrupt().catch(()=>{});return;}
        if(latest?.status==="running"){resolve(latest.lease);return;}
        if(!["queued-capacity","queued-resource"].includes(latest?.status)){
          reject(Object.assign(new Error("Admission request is already terminal."),{code:"ADMISSION_ALREADY_TERMINAL",admissionNotDelivered:true,request:latest}));return;
        }
        const waiting=this.waiters.get(accepted.requestId)||new Set();
        waiting.add({resolve:value=>{cleanup();resolve(value);},reject:cause=>{cleanup();reject(cause);}});
        this.waiters.set(accepted.requestId,waiting);
        signal?.addEventListener("abort",abort,{once:true});
      }).catch(reject);
    });
  }

  release(leaseId, {outcome = "completed",evidence=null,error=null} = {}) {
    return this.#serialize(async () => {
      const lease = this.leases.get(String(leaseId));
      invariant(lease, "ADMISSION_LEASE_NOT_FOUND", "Admission lease not found.");
      const request = this.requests.get(lease.requestId);
      if(error?.nativeEffectUnknown===true){outcome="unconfirmed";evidence={threadId:error.nativeThreadId||null,turnId:error.nativeTurnId||null,reasonCode:error.code||"NATIVE_OUTCOME_UNKNOWN"};}
      const unknownChild=lease.resourceLease&&[...this.leases.values()].find(child=>child.resourceParent?.leaseId===lease.resourceLease.leaseId&&this.requests.get(child.requestId)?.status==="unconfirmed");
      const notDispatched=evidence?.nativeNotDispatched===true;
      if(notDispatched)invariant(request.requiresModel===true&&evidence.projectId===request.projectId&&evidence.ownerType===request.ownerType&&evidence.ownerId===request.ownerId&&evidence.commandId===request.idempotencyKey&&!request.nativeDispatch?.turnId&&!request.nativeEffect?.turnId&&(!request.nativeDispatch?.threadId||evidence.threadId===request.nativeDispatch.threadId)&&(!request.nativeEffect?.threadId||evidence.threadId===request.nativeEffect.threadId),"NATIVE_TERMINAL_MISMATCH","A pre-dispatch checkpoint must bind the exact command and cannot clear an acknowledged turn.");
      const needsProof=request?.nativeEffect&&evidence?.nativeTerminalConfirmed!==true&&!notDispatched;
      if(request?.nativeEffect&&evidence?.nativeTerminalConfirmed===true){
        invariant(evidence.threadId===request.nativeEffect.threadId&&request.nativeEffect.turnId&&evidence.turnId===request.nativeEffect.turnId,"NATIVE_TERMINAL_MISMATCH","A terminal observation must identify the exact unknown turn.");
      }
      if(outcome==="unconfirmed"||unknownChild||needsProof){
        request.status="unconfirmed";request.reasonCode="RECOVERY_RECONCILIATION_REQUIRED";
        if(evidence)request.nativeEffect=structuredClone(evidence);
        if(unknownChild&&outcome!=="unconfirmed")request.terminalPending=outcome;
        await this.#changed();return {released:false,request:this.#publicRequest(request)};
      }
      if (request) {
        // A native executor that reaches its requested pause boundary normally
        // returns without throwing. Preserve the already-recorded pause intent
        // instead of reporting that clean boundary as completed work.
        request.status = request.status === "pausing" && outcome === "completed" ? "paused" : outcome;
        request.finishedAt = this.clock();
      }
      // Persist terminal proof WITH its exact lease before touching the
      // resource store. A failed second write/restart can finish this release
      // without rerunning the native listener or guessing a full-cycle owner.
      await this.#changed();
      await this.#finishRelease(lease);
      await this.#changed();
      await this.#drain();
      return {released: true, request: this.#publicRequest(request)};
    });
  }

  async #finishRelease(lease){
    if(lease.resourceLease&&this.resources&&this.resources.snapshot().leases.some(resource=>resource.leaseId===lease.resourceLease.leaseId)){
      const request=this.requests.get(lease.requestId);
      if(request?.managedResourceStopProof)await this.resources.reconcileOwner({leaseId:lease.resourceLease.leaseId,generation:lease.resourceLease.generation,projectId:request.projectId,ownerType:request.ownerType,ownerId:request.ownerId,stopped:true,expectedClaims:structuredClone(request.resourceClaims),expectedAccountGeneration:lease.resourceLease.accountGeneration});
      else await this.resources.release(lease.resourceLease.leaseId,lease.resourceLease.generation);
    }
    this.leases.delete(lease.leaseId);
    // Keep the historical admission ID: native role receipts use it to
    // identify their settled turn. The absent live lease is the release ACK.
  }

  recordNativeDispatch(leaseId,{threadId,turnId=null}){
    return this.#serialize(async()=>{
      const lease=this.leases.get(String(leaseId)),request=lease&&this.requests.get(lease.requestId);
      invariant(request&&request.requiresModel&&["running","pausing"].includes(request.status),"ADMISSION_NOT_RUNNING","Native dispatch checkpoint needs its live model owner.");
      invariant(typeof threadId==="string"&&threadId&&(!turnId||typeof turnId==="string"),"NATIVE_DISPATCH_INVALID","Native checkpoint needs exact thread/turn IDs.");
      const previous=request.nativeDispatch;
      invariant(!previous||previous.terminalStatus||previous.threadId===threadId&&(!previous.turnId||previous.turnId===turnId),"NATIVE_TERMINAL_MISMATCH","A checkpoint cannot replace the owner native turn.");
      request.nativeDispatch={threadId,turnId:turnId||null,preparedAt:!previous?.terminalStatus&&previous?.preparedAt||this.clock(),...(turnId?{acknowledgedAt:this.clock()}:{} )};
      await this.#changed();return structuredClone(request.nativeDispatch);
    });
  }

  recordNativeTerminal(leaseId,{threadId,turnId,status}){
    return this.#serialize(async()=>{
      const lease=this.leases.get(String(leaseId)),request=lease&&this.requests.get(lease.requestId),dispatch=request?.nativeDispatch;
      invariant(request&&request.requiresModel&&["running","pausing"].includes(request.status),"ADMISSION_NOT_RUNNING","Native terminal checkpoint needs its live model owner.");
      invariant(dispatch?.threadId===threadId&&dispatch?.turnId&&dispatch.turnId===turnId&&["completed","interrupted","failed"].includes(status),"NATIVE_TERMINAL_MISMATCH","Terminal checkpoint must identify the exact acknowledged turn.");
      request.nativeDispatch={...dispatch,terminalStatus:status};
      await this.#changed();return structuredClone(request.nativeDispatch);
    });
  }

  // An interrupt ACK or an idle UI is not a terminal observation. A late
  // authoritative provider terminal can settle only its exact recorded turn.
  async reconcileNativeTurn({threadId,turnId,status,projectId=null,ownerType=null,ownerId=null,commandId=null}){
    if(!threadId||!turnId||!["completed","interrupted","failed"].includes(status))return [];
    const scoped=projectId!==null||ownerType!==null||ownerId!==null||commandId!==null;
    invariant(!scoped||projectId&&ownerType&&ownerId&&commandId,"TARGET_MISMATCH","Scoped native reconciliation requires the full dispatch owner.");
    const matching=this.snapshot().requests.filter(request=>request.status==="unconfirmed"&&request.nativeEffect?.threadId===threadId&&request.nativeEffect?.turnId===turnId&&request.lease?.leaseId&&(!scoped||request.projectId===String(projectId)&&request.ownerType===String(ownerType)&&request.ownerId===String(ownerId)&&request.idempotencyKey===String(commandId)));
    const settled=[],parentIds=new Set(matching.map(request=>request.lease.resourceParent?.leaseId).filter(Boolean));
    for(const request of matching){
      const result=await this.release(request.lease.leaseId,{outcome:status==="completed"?"completed":status==="interrupted"?"stopped":"error",evidence:{nativeTerminalConfirmed:true,threadId,turnId}});
      if(result.released)settled.push(request.requestId);
    }
    for(const request of this.snapshot().requests)if(request.status==="unconfirmed"&&request.terminalPending&&parentIds.has(request.lease?.resourceLease?.leaseId)){
      await this.release(request.lease.leaseId,{outcome:request.terminalPending});
    }
    return settled;
  }

  // Native Managed full-cycle resource parent only. This never grants a model
  // slot, clears a manual dispatch fence, stops a child, or drains another owner.
  // confirmOwner must revalidate READONLY native task/run quiescence evidence.
  recoverManagedResourceParentExact(target, {confirmOwner} = {}) {
    target = structuredClone(target);
    return this.#serialize(async () => {
      const canonical = require('./tool-queue-store').nativeScopeTarget(target);
      invariant(canonical.id === target.id && canonical.kind === 'admission' && canonical.ownerType === 'smart-memory', 'TARGET_MISMATCH', 'Exact native Managed parent target is required.');
      const request = this.requests.get(canonical.reference.requestId), lease = request && this.leases.get(request.leaseId);
      invariant(request && lease && request.requiresModel === false && !request.resourceParent && request.projectId === canonical.projectId && request.ownerType === canonical.ownerType && request.ownerId === canonical.ownerId && lease.resourceLease, 'TARGET_MISMATCH', 'Recovery requires the original nonmodel full parent.');
      const generation = Number(this.accountGeneration()), recovery = request.managedResourceRecovery;
      invariant(!request.nativeDispatch && !request.nativeEffect?.threadId && !request.nativeEffect?.turnId && !request.terminalPending && ['running', 'unconfirmed'].includes(request.status), 'NATIVE_STOP_UNCONFIRMED', 'A stopped/turn-bound parent cannot be adopted by resource recovery.');
      const resource = this.resources?.snapshot().leases.find(value => value.leaseId === lease.resourceLease.leaseId);
      invariant(resource && resource.projectId === request.projectId && resource.ownerType === request.ownerType && resource.ownerId === request.ownerId && resource.generation === lease.resourceLease.generation && JSON.stringify(resource.claims) === JSON.stringify(request.resourceClaims), 'TARGET_MISMATCH', 'Original canonical resource hold changed.');
      if (recovery?.targetId === canonical.id && recovery.accountGeneration === generation && request.accountGeneration === generation && request.status === 'running' && !resource.requiresReconciliation && resource.expiresAt > this.clock()) return {lease: {...structuredClone(lease), resourceClaims: structuredClone(request.resourceClaims)}, replayed: true};
      this.scopeStopTargetReadonly(canonical);
      const children = [...this.requests.values()].filter(value => value.resourceParent?.leaseId === resource.leaseId && value.resourceParent.generation === resource.generation && (['running', 'pausing', 'unconfirmed', 'queued-capacity', 'queued-resource'].includes(value.status) || this.leases.has(value.leaseId)));
      invariant(children.length === 0 && typeof confirmOwner === 'function', 'NATIVE_STOP_UNCONFIRMED', 'Native parent recovery requires all original children settled and independent owner proof.');
      const proof = await confirmOwner(structuredClone(canonical));
      invariant(proof?.targetId === canonical.id && proof.ownerQuiescent === true && proof.effectActive === false && proof.unknown === false && /^sha256:[a-f0-9]{64}$/u.test(proof.evidenceHash), 'NATIVE_STOP_UNCONFIRMED', 'Native owner quiescence is not independently confirmed.');
      invariant(generation === Number(this.accountGeneration()), 'ACCOUNT_GENERATION_CHANGED', 'Account changed during native parent proof.');
      lease.resourceLease = await this.resources.reconcileOwner({leaseId: resource.leaseId, generation: resource.generation, projectId: request.projectId, ownerType: request.ownerType, ownerId: request.ownerId, stopped: false, accountGeneration: generation, expectedClaims: structuredClone(request.resourceClaims), expectedAccountGeneration: resource.accountGeneration});
      invariant(generation === Number(this.accountGeneration()), 'ACCOUNT_GENERATION_CHANGED', 'Account changed before native parent publication.');
      request.accountGeneration = generation; lease.accountGeneration = generation;
      request.status = 'running'; request.reasonCode = null;
      delete request.nativeEffect; delete request.finishedAt;
      request.managedResourceRecovery = {targetId: canonical.id, accountGeneration: generation, evidenceHash: proof.evidenceHash, at: this.clock()};
      await this.#changed();
      return {lease: {...structuredClone(lease), resourceClaims: structuredClone(request.resourceClaims)}, replayed: false};
    });
  }

  // Full native Managed stop only. Physical child effects must already have
  // settled; the trusted callback here performs READONLY owner confirmation.
  // Existing broker serialization excludes new children during proof/release.
  settleManagedResourceParentStopExact(target, {confirmOwner} = {}) {
    target = structuredClone(target);
    return this.#serialize(async () => {
      const canonical = require('./tool-queue-store').nativeScopeTarget(target);
      invariant(canonical.id === target.id && canonical.kind === 'admission' && canonical.ownerType === 'smart-memory', 'TARGET_MISMATCH', 'Exact native Managed stop parent required.');
      const request = this.requests.get(canonical.reference.requestId);
      invariant(request && request.requiresModel === false && !request.resourceParent && request.projectId === canonical.projectId && request.ownerType === canonical.ownerType && request.ownerId === canonical.ownerId && !request.nativeDispatch && !request.nativeEffect?.threadId && !request.nativeEffect?.turnId, 'TARGET_MISMATCH', 'Managed stop requires original resource-only parent.');
      this.scopeStopTargetReadonly(canonical);
      const retained = request.managedResourceStopProof;
      if (retained) invariant(retained.targetId === canonical.id && /^sha256:[a-f0-9]{64}$/u.test(retained.evidenceHash) && Number.isFinite(retained.at) && request.status === 'stopped', 'TARGET_MISMATCH', 'Managed stop proof belongs another captured parent.');
      const lease = this.leases.get(request.leaseId);
      if (!lease) {
        invariant(retained && request.status === 'stopped' && Number.isFinite(request.finishedAt), 'NATIVE_STOP_UNCONFIRMED', 'Managed terminal parent has no exact retained stop proof.');
        return {released:true,replayed:true,request:this.#publicRequest(request)};
      }
      invariant(lease.resourceLease && ['running','pausing','unconfirmed','stopped'].includes(request.status), 'NATIVE_STOP_UNCONFIRMED', 'Original Managed stop lease unavailable.');
      const resource = this.resources?.snapshot().leases.find(value => value.leaseId === lease.resourceLease.leaseId);
      if (!resource && retained) {
        await this.#changed();await this.#finishRelease(lease);await this.#changed();await this.#drain();
        return {released:true,replayed:true,request:this.#publicRequest(request)};
      }
      invariant(resource && resource.projectId === request.projectId && resource.ownerType === request.ownerType && resource.ownerId === request.ownerId && resource.generation === lease.resourceLease.generation && resource.accountGeneration === lease.resourceLease.accountGeneration && JSON.stringify(resource.claims) === JSON.stringify(request.resourceClaims), 'TARGET_MISMATCH', 'Managed original resource hold changed.');
      const pendingChildren = () => [...this.requests.values()].filter(value => value.resourceParent?.leaseId === resource.leaseId && value.resourceParent.generation === resource.generation && (['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(value.status) || this.leases.has(value.leaseId)));
      invariant(pendingChildren().length === 0, 'NATIVE_STOP_UNCONFIRMED', 'Managed full parent still has active, queued or unknown children.');
      if (!retained) {
        invariant(typeof confirmOwner === 'function', 'NATIVE_STOP_UNCONFIRMED', 'Independent Managed stopped owner proof required.');
        const proof = await confirmOwner(structuredClone(canonical));
        invariant(proof?.targetId === canonical.id && proof.ownerQuiescent === true && proof.effectStopped === true && proof.effectActive === false && proof.unknown === false && /^sha256:[a-f0-9]{64}$/u.test(proof.evidenceHash), 'NATIVE_STOP_UNCONFIRMED', 'Native Managed owner has no complete stopped proof.');
        invariant(pendingChildren().length === 0, 'NATIVE_STOP_UNCONFIRMED', 'Managed child appeared during native proof.');
        request.managedResourceStopProof = {targetId:canonical.id,evidenceHash:proof.evidenceHash,at:this.clock()};
      }
      request.status = 'stopped';request.reasonCode = 'NATIVE_MANAGED_STOP_CONFIRMED';request.finishedAt ??= this.clock();delete request.terminalPending;
      // Durable exact terminal+lease before resource ACK. On a second-store fault,
      // retry/restart finishes the same guarded release without rerunning effects.
      await this.#changed();
      await this.#finishRelease(lease);
      await this.#changed();
      await this.#drain();
      return {released:true,replayed:Boolean(retained),request:this.#publicRequest(request)};
    });
  }

  validateLease(leaseId, request = {}) {
    const lease = this.leases.get(String(leaseId));
    invariant(lease, "DISPATCH_WITHOUT_ADMISSION", "A live admission lease is required before dispatch.");
    invariant(this.requests.get(lease.requestId)?.status==="running"||request.allowStopping===true&&this.requests.get(lease.requestId)?.status==="pausing", "ADMISSION_NOT_RUNNING", "Paused or unknown work cannot dispatch another effect.");
    invariant(!this.globalFence && !this.projectFence.has(lease.projectId), "ADMISSION_CLOSED", "Admission lease is fenced.");
    invariant(!request.projectId || lease.projectId === String(request.projectId), "TARGET_MISMATCH", "Admission lease belongs to another project.");
    invariant(!request.ownerId || lease.ownerId === String(request.ownerId), "TARGET_MISMATCH", "Admission lease belongs to another owner.");
    invariant(!request.ownerType || lease.ownerType === String(request.ownerType), "TARGET_MISMATCH", "Admission lease belongs to another owner type.");
    invariant(!request.requiresModel || this.requests.get(lease.requestId)?.requiresModel === true, "MODEL_SLOT_REQUIRED", "A resource-only lease cannot authorize a model turn.");
    invariant(!request.requiresModel||!this.providerBlocked&&this.clock()>=this.rateLimitedUntil, "PROVIDER_ACCESS_BLOCKED", "Provider access is not confirmed.");
    invariant(this.dispatchAllowed(this.requests.get(lease.requestId)), "ADMISSION_CLOSED", "Native dispatch readiness or manual pause is closed.");
    invariant(lease.accountGeneration === Number(this.accountGeneration()), "ACCOUNT_GENERATION_CHANGED", "Admission lease uses a stale account generation.");
    if(lease.resourceParent)this.resources.validateDelegation({...lease.resourceParent,projectId:lease.projectId,claims:this.requests.get(lease.requestId).resourceClaims});
    return {...lease, resourceClaims:structuredClone(this.requests.get(lease.requestId).resourceClaims)};
  }

  async heartbeat(leaseId) {
    const lease=this.leases.get(String(leaseId)),request=lease&&this.requests.get(lease.requestId);
    invariant(lease&&['running','pausing'].includes(request?.status),'ADMISSION_NOT_RUNNING','Only a live native effect can renew ownership.');
    // Renewal belongs to the existing resource writer. Admission's full-history
    // persistence must not queue a timely owner signal behind unrelated writes.
    // No admission state changes, snapshot write, drain or recovery is required.
    // ResourceCoordinator still rejects genuinely late/UNKNOWN generations and
    // durably publishes renewal. A restart always restores that owner UNKNOWN.
    const resourceLease=lease.resourceLease&&this.resources?await this.resources.heartbeat(lease.resourceLease.leaseId,lease.resourceLease.generation,{projectId:lease.projectId,ownerType:lease.ownerType,ownerId:lease.ownerId,accountGeneration:lease.accountGeneration,claims:lease.resourceLease.claims}):lease.resourceLease;
    const current=this.leases.get(String(leaseId));
    invariant(current&&current.requestId===lease.requestId&&current.accountGeneration===lease.accountGeneration&&current.resourceLease?.leaseId===lease.resourceLease?.leaseId&&current.resourceLease?.generation===lease.resourceLease?.generation&&['running','pausing'].includes(this.requests.get(current.requestId)?.status),'ADMISSION_NOT_RUNNING','Native ownership changed during renewal.');
    return structuredClone({...current,...(resourceLease?{resourceLease}:{})});
  }

  // Opt-in cancellation for one pending operation of a shared tool owner.
  // The existing owner-wide stop and all default acquire callers are unchanged.
  interruptRequest(requestId) {
    return this.#serialize(async()=>{
      const request=this.requests.get(String(requestId));if(!request||!["running","queued-capacity","queued-resource"].includes(request.status))return {interrupted:false};
      const lease=[...this.leases.values()].find(item=>item.requestId===request.requestId);
      // An abort requests stopping; it does not prove the native effect has
      // stopped. Its normal completion path must release the live lease.
      if(request.status!=="unconfirmed"){request.status=lease?"pausing":"paused";request.reasonCode="USER_INTERRUPT";}
      if(!lease)request.finishedAt=this.clock();
      await this.#changed();this.#settle(request.requestId,"reject",Object.assign(new Error("Admission request interrupted."),{code:"ADMISSION_INTERRUPTED"}));await this.#drain();return {interrupted:true,requestId:request.requestId};
    });
  }

  // Confirmed app close must save recovery metadata before the global fence.
  // A queued whole-source write can otherwise stand ahead of that save while
  // itself waiting on an unrelated unknown child-directory owner. Pause only
  // undispatched source writers; keep live/unknown leases and metadata saves.
  pauseQueuedSourceWritesForClose() {
    return this.#serialize(async()=>{
      const paused=[];
      for(const request of this.requests.values()){
        if(!["queued-capacity","queued-resource"].includes(request.status)||!request.resourceClaims.some(claim=>claim.domain==="source"&&claim.mode==="write"))continue;
        request.status="paused";request.reasonCode="APPLICATION_CLOSE_CONFIRMED";request.finishedAt=this.clock();paused.push(request.requestId);
      }
      if(!paused.length)return {paused};
      await this.#changed();
      for(const requestId of paused)this.#settle(requestId,"reject",Object.assign(new Error("Queued source write paused for confirmed application close."),{code:"ADMISSION_INTERRUPTED"}));
      await this.#drain();
      return {paused};
    });
  }

  scopeStopTargetsReadonly({projectIds,ownerTypes,maxTargets=1000,wholeInvocations=false}={}){
    const valid=value=>typeof value==='string'&&value.trim()===value&&value&&value.length<=4096;
    invariant(Array.isArray(projectIds)&&projectIds.length>0&&projectIds.length<=1000&&projectIds.every(valid)&&Array.isArray(ownerTypes)&&ownerTypes.length>0&&ownerTypes.length<=100&&ownerTypes.every(valid)&&Number.isSafeInteger(maxTargets)&&maxTargets>0&&maxTargets<=1000&&typeof wholeInvocations==='boolean','INVALID_ADMISSION_TARGET','Captured projects, native owner kinds and a bounded scope are required.');
    const projects=new Set(projectIds),owners=new Set(ownerTypes),targets=[];let scanned=0;
    for(const request of this.requests.values()){
      invariant(++scanned<=100000,'QUEUE_CONTROL_LIMIT','Native admission history scan exceeds its bound.');
      if(!projects.has(request.projectId)||!owners.has(request.ownerType)||!['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(request.status)&&!this.leases.has(request.leaseId))continue;
      invariant(targets.length<maxTargets,'QUEUE_CONTROL_LIMIT','Native admission scope exceeds its target bound.');targets.push(scopeRequestTarget(this.#publicRequest(request),{wholeInvocation:wholeInvocations}));
    }
    return {targets,coverage:{complete:true,source:'native-admission-owner',scanned,targets:targets.length}};
  }
  // Full terminal proof of the ORIGINAL Managed invocation. This reads only
  // authoritative broker/resource snapshots; no recovery, provider or writer.
  managedRunTerminalReadonly({projectId,taskId,commandFingerprint,turns=[],retainedParent=null}={}){
    const valid=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=4096;
    invariant(valid(projectId)&&valid(taskId)&&/^[a-f0-9]{64}$/u.test(commandFingerprint)&&Array.isArray(turns)&&turns.length<=1000&&turns.every(turn=>turn&&valid(turn.turnId)&&(turn.threadId===null||valid(turn.threadId))),'NATIVE_STOP_UNCONFIRMED','Exact bounded Managed invocation and turn references required.');
    const all=this.snapshot().requests,resources=this.resources?.snapshot().leases;
    invariant(all.length<=100000&&Array.isArray(resources)&&resources.length<=10000,'NATIVE_STOP_UNCONFIRMED','Native Managed terminal proof sources are unavailable.');
    const related=all.filter(row=>row.projectId===projectId&&(['smart-memory','smart-memory-turn'].includes(row.ownerType)&&row.ownerId===taskId&&(row.commandFingerprint===commandFingerprint||row.commandFingerprint==null)||row.resourceParent?.parentOwnerType==='smart-memory'&&row.resourceParent.parentOwnerId===taskId&&(row.commandFingerprint===commandFingerprint||row.commandFingerprint==null)));
    invariant(related.length>0&&related.length<=1000&&related.some(row=>row.ownerType==='smart-memory'&&row.ownerId===taskId&&row.requiresModel===false&&!row.resourceParent),'NATIVE_STOP_UNCONFIRMED','Original Managed full parent has no retained native evidence.');
    const rows=related.map(row=>{
      invariant(row.commandFingerprint===commandFingerprint,'NATIVE_STOP_UNCONFIRMED','A delegated Managed invocation has ambiguous original ownership.');
      return this.scopeStopTargetReadonly(scopeRequestTarget(row,{wholeInvocation:true}));
    });
    // terminalPending can retain the prior deferred release request after its
    // native release ACK. Terminal status + absent lease/resources is the ACK;
    // the default full proof never accepts an unconfirmed parent or child.
    // Only the original captured resource-only parent may remain. Children,
    // unknown dispatches and other invocations still require terminal evidence.
    // The caller independently proves terminal lifecycle/local quiescence; this
    // readonly bridge never releases a lease or trusts lifecycle status alone.
    let retained=null,resource=null;
    if(retainedParent){
      const target=retainedParent.target;
      invariant(target?.projectId===projectId&&target.ownerType==='smart-memory'&&target.ownerId===taskId&&target.reference?.commandFingerprint===commandFingerprint,'TARGET_MISMATCH','Retained terminal parent differs from its original invocation.');
      retained=this.scopeStopTargetReadonly(target);
      invariant(retained.requiresModel===false&&!retained.resourceParent&&!retained.nativeDispatch&&!retained.nativeEffect?.threadId&&!retained.nativeEffect?.turnId,'NATIVE_STOP_UNCONFIRMED','Retained terminal parent is not a resource-only owner.');
      if(retained.lease){
        invariant(['running','pausing','unconfirmed','stopped'].includes(retained.status),'NATIVE_STOP_UNCONFIRMED','Retained terminal parent state is unavailable.');
        const lease=retained.lease.resourceLease;
        invariant(lease,'NATIVE_STOP_UNCONFIRMED','Retained terminal parent lacks its original resource lease.');
        resource=resources.find(value=>value.leaseId===lease.leaseId);
        if(resource)invariant(resource.projectId===projectId&&resource.ownerType==='smart-memory'&&resource.ownerId===taskId&&resource.generation===lease.generation&&resource.accountGeneration===lease.accountGeneration&&JSON.stringify(resource.claims)===JSON.stringify(retained.resourceClaims),'TARGET_MISMATCH','Retained terminal resource owner changed.');
        else invariant(retained.status==='stopped'&&Number.isFinite(retained.finishedAt)&&retained.managedResourceStopProof?.targetId===target.id&&/^sha256:[a-f0-9]{64}$/u.test(retained.managedResourceStopProof.evidenceHash),'NATIVE_STOP_UNCONFIRMED','Missing terminal resource lacks its original durable stopped proof.');
        const original=resource||lease;
        const binding=crypto.createHash('sha256').update(JSON.stringify([original.leaseId,original.generation,original.projectId,original.ownerType,original.ownerId,original.accountGeneration,original.claims])).digest('hex');
        invariant(binding===retainedParent.resourceBinding,'TARGET_MISMATCH','Original terminal parent resource binding changed.');
      }
    }
    invariant(rows.every(row=>retained?.lease&&row.requestId===retained.requestId||['completed','error','stopped','paused'].includes(row.status)&&!row.lease&&Number.isFinite(row.finishedAt)),'NATIVE_STOP_UNCONFIRMED','Original Managed parent or child remains active or unknown.');
    invariant(!resources.some(lease=>lease.leaseId!==resource?.leaseId&&lease.projectId===projectId&&(lease.ownerType==='smart-memory'&&lease.ownerId===taskId||rows.some(row=>row.ownerType===lease.ownerType&&row.ownerId===lease.ownerId))),'NATIVE_STOP_UNCONFIRMED','Original Managed resource release remains unconfirmed.');
    if(retainedParent)invariant(!all.some(row=>row.projectId===projectId&&row.commandFingerprint!==commandFingerprint&&(row.ownerType==='smart-memory'&&row.ownerId===taskId||row.resourceParent?.parentOwnerType==='smart-memory'&&row.resourceParent.parentOwnerId===taskId)&&(['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(row.status)||row.lease)),'NATIVE_STOP_UNCONFIRMED','Another Managed invocation still owns this task.');
    const turnOf=row=>row.nativeEffect||row.nativeDispatch;
    invariant(rows.every(row=>!turnOf(row)?.threadId||turnOf(row).turnId||row.nativeEffect?.nativeNotDispatched===true)&&turns.every(turn=>rows.some(row=>row.requiresModel!==false&&turnOf(row)?.turnId===turn.turnId&&(turn.threadId===null||turnOf(row).threadId===turn.threadId))),'NATIVE_STOP_UNCONFIRMED','Original Managed acknowledged physical turn has no terminal native evidence.');
    return {effectStopped:true,effectActive:false,unknown:false,evidenceHash:'sha256:'+crypto.createHash('sha256').update(JSON.stringify([projectId,taskId,commandFingerprint,turns,retainedParent?[retainedParent.target.id,retainedParent.resourceBinding]:null,rows.map(row=>[row.requestId,row.status,row.finishedAt,row.nativeDispatch,row.nativeEffect,row.managedResourceStopProof])])).digest('hex')};
  }

  scopeStopTargetReadonly(target){
    const {nativeScopeTarget}=require('./tool-queue-store');invariant(target?.kind==='admission'&&nativeScopeTarget(target).id===target.id,'TARGET_MISMATCH','Captured native admission reference is invalid.');
    const request=this.requests.get(target.reference.requestId);invariant(request&&target.projectId===request.projectId&&target.ownerType===request.ownerType&&target.ownerId===request.ownerId,'TARGET_MISMATCH','Captured native admission belongs to another owner.');
    const value=this.#publicRequest(request),wholeInvocation=['admission-model-cycle','admission-resource-cycle'].includes(target.reference.nativeKind),current=scopeRequestTarget(value,{wholeInvocation}),terminal=['completed','error','stopped','paused'].includes(value.status)&&!value.lease&&Number.isFinite(value.finishedAt);
    invariant(Object.keys(target.reference).length===Object.keys(current.reference).length&&Object.entries(current.reference).every(([key,expected])=>target.reference[key]===expected||key==='leaseId'&&terminal&&expected===null),'TARGET_MISMATCH','Captured native admission command, generation, claims, turn or lease changed.');
    return value;
  }

  interruptOwner(projectId, ownerType, ownerId, {outcome = "paused", reasonCode = "USER_INTERRUPT", stopped = false, requestId = undefined, scopeTarget = undefined, beforeCommit = undefined} = {}) {
    if(scopeTarget!==undefined)scopeTarget=structuredClone(scopeTarget);
    return this.#serialize(async () => {
      invariant(beforeCommit===undefined||typeof beforeCommit==='function','INVALID_ADMISSION_TARGET','Native interruption binding guard must be trusted.');
      if(beforeCommit)await beforeCommit();
      invariant(requestId===undefined||typeof requestId==='string'&&requestId.trim()===requestId&&requestId.length>0&&requestId.length<=1024,'INVALID_ADMISSION_TARGET','Exact native admission request identity is invalid.');
      const selected=value=>value.projectId===String(projectId)&&value.ownerType===String(ownerType)&&value.ownerId===String(ownerId)&&(requestId===undefined||value.requestId===requestId);
      if(requestId!==undefined)invariant(this.requests.has(requestId)&&selected(this.requests.get(requestId)),'TARGET_MISMATCH','Captured native admission belongs to another request or owner.');
      if(scopeTarget!==undefined){invariant(scopeTarget.reference?.requestId===requestId,'TARGET_MISMATCH','Scope interruption needs its exact captured request.');this.scopeStopTargetReadonly(scopeTarget);}
      const matches = [...this.leases.values()].filter(selected);
      if(stopped)invariant(!matches.some(lease=>{
        const request=this.requests.get(lease.requestId);
        return request?.nativeEffect||request?.status==="unconfirmed"&&request?.requiresModel||lease.resourceLease&&[...this.leases.values()].some(child=>child.resourceParent?.leaseId===lease.resourceLease.leaseId&&this.requests.get(child.requestId)?.status==="unconfirmed");
      }),"NATIVE_STOP_UNCONFIRMED","A stop acknowledgement cannot clear an unknown native turn or its parent.");
      for (const lease of matches) {
        const request = this.requests.get(lease.requestId);
        if (request) { if(stopped||request.status!=="unconfirmed"){request.status = stopped?outcome:"pausing"; request.reasonCode = reasonCode;} if(stopped)request.finishedAt = this.clock(); }
      }
      for (const request of this.requests.values()) if (selected(request) && String(request.status).startsWith("queued")) {
        request.status = outcome; request.reasonCode = reasonCode; request.finishedAt = this.clock();
      }
      await this.#changed();
      if(stopped){for(const lease of matches)await this.#finishRelease(lease);await this.#changed();}
      for(const request of this.requests.values())if(selected(request))this.#settle(request.requestId,"reject",Object.assign(new Error("Admission request interrupted."),{code:"ADMISSION_INTERRUPTED"}));
      await this.#drain();
      return {interrupted:true, leases:matches.map(item => item.leaseId)};
    });
  }

  setEffectiveCapacity(value, {healthyForMs = 0} = {}) {
    return this.#serialize(async () => {
      const next = Math.max(1, Math.min(this.hardCeiling, Number(value) || 1));
      if (next > this.effectiveCapacity) invariant(healthyForMs >= 60000 && next <= this.effectiveCapacity + 1, "CAPACITY_RAMP_TOO_FAST", "Capacity may increase by one only after 60 seconds of healthy signals.");
      this.effectiveCapacity = next;
      await this.#changed();
      await this.#drain();
      return this.snapshot();
    });
  }

  setRateLimit(retryAfterMs) {
    return this.#serialize(async () => {
      this.rateLimitedUntil = Math.max(this.rateLimitedUntil, this.clock() + Math.max(0, Number(retryAfterMs) || 0));
      this.providerBlocked = true;
      await this.#changed();
      return this.snapshot();
    });
  }

  refreshAdmission(){return this.#serialize(()=>this.#drain());}
  isProviderAvailable(){return !this.providerBlocked&&this.clock()>=this.rateLimitedUntil;}

  confirmProviderAccess({accountGeneration = Number(this.accountGeneration())} = {}) {
    return this.#serialize(async()=>{
      invariant(Number(accountGeneration)===Number(this.accountGeneration()),"ACCOUNT_GENERATION_CHANGED","Provider confirmation belongs to a stale account.");
      this.providerBlocked=false;this.rateLimitedUntil=0;await this.#changed();await this.#drain();return this.snapshot();
    });
  }

  fenceProject(projectId) {
    return this.#serialize(async () => {
      const id = String(projectId);
      this.projectFence.add(id);
      const interrupted=[];
      for (const request of this.requests.values()) if (request.projectId === id && request.status.startsWith("queued")) {request.status = "paused";request.reasonCode="PROJECT_FENCED";interrupted.push(request.requestId);}
      await this.#changed();
      for(const requestId of interrupted)this.#settle(requestId,"reject",Object.assign(new Error("Project admission closed."),{code:"ADMISSION_CLOSED"}));
      return this.snapshot();
    });
  }

  reopenProject(projectId) {
    return this.#serialize(async () => { this.projectFence.delete(String(projectId)); await this.#changed(); return this.snapshot(); });
  }

  closeGlobal({reason = "shutdown"} = {}) {
    return this.#serialize(async () => {
      this.globalFence = true;
      for (const request of this.requests.values()) if (request.status.startsWith("queued")) {
        request.status = "paused";
        request.reasonCode = reason;
      }
      await this.#changed();
      for(const request of this.requests.values())if(request.status==="paused"&&request.reasonCode===reason)this.#settle(request.requestId,"reject",Object.assign(new Error("Execution admission closed."),{code:"ADMISSION_CLOSED"}));
      return this.snapshot();
    });
  }

  reopenGlobal() {
    return this.#serialize(async () => {
      this.globalFence = false;
      await this.#changed();
      await this.#drain();
      return this.snapshot();
    });
  }

  projectActivity(projectId) {
    const id = String(projectId);
    return [...this.requests.values()].filter(request => request.projectId === id && ["running", "queued-capacity", "queued-resource", "pausing", "unconfirmed"].includes(request.status)).map(request => this.#publicRequest(request));
  }

  // A short resource action can release its claim without releasing the
  // enclosing execution slot. Wake the existing queue, without another slot.
  refreshResourceWaiters() { return this.#serialize(() => this.#drain()); }

  async #drain() {
    if (this.globalFence) return;
    const attempted = new Set();
    while (true) {
      const request = this.#pickNext(attempted);
      if (!request) break;
      if(!this.dispatchAllowed(request)){attempted.add(request.requestId);continue;}
      if(request.accountGeneration!==Number(this.accountGeneration())){
        request.status="paused";request.reasonCode="ACCOUNT_GENERATION_CHANGED";await this.#changed();
        this.#settle(request.requestId,"reject",Object.assign(new Error("Account changed before dispatch."),{code:"ACCOUNT_GENERATION_CHANGED"}));continue;
      }
      let resourceLease = null;
      if(request.resourceParent){
        try{this.resources.validateDelegation({...request.resourceParent,projectId:request.projectId,claims:request.resourceClaims});}
        catch(error){request.status="paused";request.reasonCode=error.code||"PARENT_RECONCILIATION_REQUIRED";await this.#changed();this.#settle(request.requestId,"reject",error);continue;}
      }else if (request.resourceClaims.length && this.resources) {
        const resource = await this.resources.acquire({projectId: request.projectId, ownerType: request.ownerType, ownerId: request.ownerId, claims: request.resourceClaims, generation: request.accountGeneration});
        if (!resource.granted) { request.status = "queued-resource"; request.reasonCode = "RESOURCE_BUSY"; attempted.add(request.requestId); continue; }
        resourceLease = resource.lease;
      }
      const lease = {
        leaseId: this.idFactory(), requestId: request.requestId, projectId: request.projectId,
        ownerType: request.ownerType, ownerId: request.ownerId, class: request.class, requiresModel: request.requiresModel,
        accountGeneration: request.accountGeneration, grantedAt: this.clock(), resourceLease,...(request.resourceParent?{resourceParent:structuredClone(request.resourceParent)}:{})
      };
      if(request.accountGeneration!==Number(this.accountGeneration())){
        await this.#revokeUnexposedGrant(request,lease,"ACCOUNT_GENERATION_CHANGED");this.#settle(request.requestId,"reject",Object.assign(new Error("Account changed before dispatch."),{code:"ACCOUNT_GENERATION_CHANGED"}));continue;
      }
      if(!this.dispatchAllowed(request)){await this.#revokeUnexposedGrant(request,lease,"DISPATCH_GATE_CHANGED");attempted.add(request.requestId);continue;}
      request.status = "running";
      request.reasonCode = null;
      request.startedAt = this.clock();
      request.leaseId = lease.leaseId;
      this.leases.set(lease.leaseId, lease);
      try{await this.#changed();}catch(error){
        // The grant was not exposed. Drop only the claim acquired here; a
        // failed release retains a conservative unknown hold for recovery.
        if(resourceLease&&this.resources)await this.resources.release(resourceLease.leaseId,resourceLease.generation).catch(()=>{});
        throw error;
      }
      if(!this.dispatchAllowed(request)||request.accountGeneration!==Number(this.accountGeneration())){
        const reason=request.accountGeneration!==Number(this.accountGeneration())?"ACCOUNT_GENERATION_CHANGED":"DISPATCH_GATE_CHANGED";
        await this.#revokeUnexposedGrant(request,lease,reason);
        if(reason==="ACCOUNT_GENERATION_CHANGED")this.#settle(request.requestId,"reject",Object.assign(new Error("Account changed before dispatch."),{code:reason}));
        attempted.add(request.requestId);continue;
      }
      this.#settle(request.requestId,"resolve",structuredClone(lease));
      notifyObservers(this,"granted",structuredClone(lease));
    }
    await this.#changed();
  }

  async #revokeUnexposedGrant(request,lease,reason){
    // Only the in-flight drain owns this grant: no native waiter/listener has
    // received it. Retain the exact stopped boundary across both store ACKs.
    this.leases.set(lease.leaseId,lease);request.leaseId=lease.leaseId;
    request.status="paused";request.reasonCode=reason;request.finishedAt=this.clock();await this.#changed();
    await this.#finishRelease(lease);
    if(reason==="DISPATCH_GATE_CHANGED"){request.status="queued-capacity";delete request.finishedAt;}
    delete request.leaseId;delete request.startedAt;await this.#changed();
  }

  #pickNext(attempted = new Set()) {
    const allQueued=[...this.requests.values()].filter(request=>["queued-capacity","queued-resource"].includes(request.status)&&!this.projectFence.has(request.projectId)&&(!request.requiresModel||!this.providerBlocked&&this.clock()>=this.rateLimitedUntil));
    // A delegated role continues an already admitted resource owner. An
    // external writer queued before that role must still wait for the full
    // parent cycle; putting the role behind it creates a circular wait.
    // The pump separately validates the exact live parent and claim subset.
    const queued = allQueued.filter(request => !attempted.has(request.requestId) && (request.resourceParent || !allQueued.some(earlier=>earlier.acceptedAt<=request.acceptedAt&&earlier.requestId!==request.requestId&&earlier.resourceClaims.some(held=>held.mode==="write"&&request.resourceClaims.some(next=>claimsConflict(normalizeClaim(request.projectId,next),normalizeClaim(earlier.projectId,held))))&&(earlier.acceptedAt<request.acceptedAt||[...this.requests.keys()].indexOf(earlier.requestId)<[...this.requests.keys()].indexOf(request.requestId)))));
    if (!queued.length) return null;
    // Resource ownership lasts for a native cycle; model capacity lasts only
    // for a provider turn. Local work and parent holds cannot consume a slot
    // or self-block their delegated turn at capacity=1.
    const local = queued.filter(request => !request.requiresModel).sort((a,b)=>a.acceptedAt-b.acceptedAt);
    if(local.length)return local[0];
    if(this.#usedModelSlots()>=this.effectiveCapacity)return null;
    const interactive = queued.filter(request => request.requiresModel && request.class === "interactive").sort((a, b) => a.acceptedAt - b.acceptedAt);
    if (interactive.length) return interactive[0];
    const runningBackground = [...this.leases.values()].filter(lease => lease.class === "background" && this.requests.get(lease.requestId)?.requiresModel).length;
    const backgroundLimit = this.effectiveCapacity >= 2 ? Math.max(0, this.effectiveCapacity - this.reservedInteractive) : 1;
    if (runningBackground >= backgroundLimit) return null;
    const projects = [...new Set(queued.filter(request => request.class === "background").map(request => request.projectId))].sort();
    if (!projects.length) return null;
    const index = this.projectCursor % projects.length;
    this.projectCursor = (index + 1) % projects.length;
    const projectId = projects[index];
    return queued.filter(request => request.class === "background" && request.projectId === projectId).sort((a, b) => a.acceptedAt - b.acceptedAt)[0] || null;
  }

  #normalize(input) {
    const projectId = String(input?.projectId || "");
    const ownerType = String(input?.ownerType || "");
    const ownerId = String(input?.ownerId || "");
    const classification = input?.interactive === true ? "interactive" : String(input?.class || "background");
    invariant(projectId && ownerType && ownerId, "INVALID_ADMISSION_REQUEST", "Admission owner binding is required.");
    invariant(CLASSES.has(classification), "INVALID_ADMISSION_REQUEST", "Admission class is invalid.");
    const idempotencyKey = String(input.idempotencyKey || "").trim();
    invariant(idempotencyKey, "INVALID_ADMISSION_REQUEST", "idempotencyKey is required.");
    const generation = input.accountGeneration === undefined ? Number(this.accountGeneration()) : Number(input.accountGeneration);
    invariant(generation === Number(this.accountGeneration()), "ACCOUNT_GENERATION_CHANGED", "Admission request uses a stale account generation.");
    const resourceParent=input.resourceParent?{
      leaseId:String(input.resourceParent.leaseId||""),generation:Number(input.resourceParent.generation),parentOwnerType:String(input.resourceParent.parentOwnerType||""),parentOwnerId:String(input.resourceParent.parentOwnerId||"")
    }:null;
    if(resourceParent)invariant(this.resources&&resourceParent.leaseId&&resourceParent.parentOwnerType&&resourceParent.parentOwnerId&&Number.isInteger(resourceParent.generation)&&resourceParent.generation>0,"INVALID_RESOURCE_PARENT","A trusted full-cycle parent binding is required.");
    return {
      requestId: String(input.requestId || this.idFactory()), projectId, ownerType, ownerId,
      class: classification,requiresModel:input.requiresModel!==false,acceptedAt: this.clock(), accountGeneration: generation, idempotencyKey,commandFingerprint:input.commandFingerprint?String(input.commandFingerprint):null,
      resourceClaims: Array.isArray(input.resourceClaims) ? input.resourceClaims.map(item => normalizeClaim(projectId,item)) : [],
      ...(resourceParent?{resourceParent}:{}),
      status: "queued-capacity", reasonCode: "CAPACITY"
    };
  }

  #publicRequest(request) {
    if (!request) return null;
    return structuredClone({...request, resourceClaims: request.resourceClaims.map(item => ({...item})), ...(request.leaseId ? {lease: this.leases.get(request.leaseId)} : {})});
  }

  snapshot() {
    const counts = {};
    for (const request of this.requests.values()) counts[request.status] = (counts[request.status] || 0) + 1;
    return {
      schemaVersion: 1, admissionOpen: !this.globalFence, hardCeiling: this.hardCeiling,
      effectiveCapacity: this.effectiveCapacity, used: this.#usedModelSlots(),
      available: Math.max(0, this.effectiveCapacity - this.#usedModelSlots()), rateLimitedUntil: this.rateLimitedUntil,providerBlocked:this.providerBlocked,
      fencedProjects: [...this.projectFence], counts,
      requests: [...this.requests.values()].map(request => this.#publicRequest(request))
    };
  }

  inputNeverGrantedReadonly({projectId,ownerType,ownerId,accountGeneration}={}){
    if(!projectId||!ownerType||!ownerId||!Number.isSafeInteger(accountGeneration))return false;
    const rows=[...this.requests.values()].filter(row=>row.projectId===projectId&&row.ownerType===ownerType&&row.ownerId===ownerId);
    return rows.length>0&&rows.every(row=>row.requiresModel===true&&row.accountGeneration===accountGeneration
      &&["queued-capacity","queued-resource","paused","stopped"].includes(row.status)&&row.startedAt==null
      &&!this.leases.has(row.leaseId)&&!row.nativeDispatch&&!row.nativeEffect&&!row.resourceParent&&!row.terminalPending);
  }

  #usedModelSlots(){
    // Old admission history can contain unresolved rows without any granted
    // lease or native checkpoint. Keep that history, but it cannot own a model
    // slot forever. A retained lease or dispatch/effect proof still holds it.
    return [...this.requests.values()].filter(request=>request.requiresModel===true&&["running","pausing","unconfirmed"].includes(request.status)
      &&(this.leases.has(request.leaseId)||request.nativeDispatch||request.nativeEffect||request.resourceParent||request.terminalPending)).length;
  }

  #identity(request){return JSON.stringify([request.projectId,request.ownerType,request.ownerId,request.idempotencyKey]);}
  #settle(id,method,value){const waiting=this.waiters.get(id);this.waiters.delete(id);for(const waiter of waiting||[])waiter[method](value);}
  #capture(){return {requests:structuredClone([...this.requests]),idempotency:[...this.idempotency],leases:structuredClone([...this.leases]),fences:[...this.projectFence],globalFence:this.globalFence,rateLimitedUntil:this.rateLimitedUntil,providerBlocked:this.providerBlocked,effectiveCapacity:this.effectiveCapacity,projectCursor:this.projectCursor};}
  #rollback(){const s=this.committed;this.requests=new Map(structuredClone(s.requests));this.idempotency=new Map(s.idempotency);this.leases=new Map(structuredClone(s.leases));this.projectFence=new Set(s.fences);for(const key of ["globalFence","rateLimitedUntil","providerBlocked","effectiveCapacity","projectCursor"])this[key]=s[key];}
  #retireMetadataHistory(){
    // Private Content IO creates a fresh host UUID for every probe; native
    // stores, public commands and model receipts retain their own ACK history.
    // Only fully released, unbound terminal probes may leave this bookkeeping.
    // Unknown/pending grants and incomplete two-store releases never qualify.
    const held=new Set((this.resources?.snapshot().leases||[]).filter(r=>r.ownerType==='project-content-metadata').map(r=>`${r.projectId}:${r.ownerId}`));
    const closed=[...this.requests.values()].filter(r=>r.ownerType==='project-content-metadata'&&r.requiresModel===false
      &&/^metadata-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(r.ownerId)&&r.idempotencyKey===r.ownerId
      &&['completed','error','stopped','paused'].includes(r.status)&&Number.isFinite(r.finishedAt)
      &&!r.nativeEffect&&!r.nativeDispatch&&!r.resourceParent&&!r.commandFingerprint&&!r.terminalPending
      &&!this.leases.has(r.leaseId)&&!this.waiters.has(r.requestId)&&!held.has(`${r.projectId}:${r.ownerId}`)
      &&r.resourceClaims.length>0&&r.resourceClaims.every(c=>c.domain==='documents'&&c.confidence==='exact'&&typeof c.resourceRoot==='string'&&c.resourceRoot));
    for(const r of closed.slice(0,Math.max(0,closed.length-256))){this.requests.delete(r.requestId);const key=this.#identity(r);if(this.idempotency.get(key)===r.requestId)this.idempotency.delete(key);}
  }
  async #changed() {
    this.#retireMetadataHistory();
    const snapshot = this.snapshot();
    try{await this.persist(snapshot);}catch(error){this.#rollback();throw error;}
    this.committed=this.#capture();notifyObservers(this,"changed",snapshot);
  }
  #serialize(operation) { const result = this.serial.catch(() => {}).then(operation); this.serial = result; return result; }
}

module.exports = {ExecutionAdmissionBroker};
