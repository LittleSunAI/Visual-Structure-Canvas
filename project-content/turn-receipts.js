"use strict";
const {isApplicationOperation}=require('./paired-application-input');
const {AtomicJsonStore}=require("../multi-project/atomic-json-store");
const {invariant}=require("../multi-project/errors");
const {safeId,fingerprint,recordData,clone,serialize}=require("./contracts");
const {ROLES}=require("./roles");

// Native facts/checkpoints, not an execution loop. One current turn pointer in
// the native operation, separate immutable receipts under its existing hold.
class ContentTurnReceipts {
  constructor({adapter,resources,admission=null}) {this.adapter=adapter;this.store=adapter.service.store;this.resources=resources;this.admission=admission;}
  ownership(ref,binding,lease) {
    const claims=binding.claims.filter(claim=>claim.mode==='write'&&claim.domain==='documents'&&claim.confidence==='exact'&&(claim.namespace==='project-content-runtime'&&claim.resourceRoot===binding.operationRoot||claim.namespace==='project-content-artifacts'&&claim.resourceRoot===binding.artifactRoot));
    invariant(lease && claims.length===2,"CYCLE_LEASE_REQUIRED","Native checkpoints need their exact full-cycle resource owner.");
    return this.resources.validateDelegation({leaseId:lease.leaseId,generation:lease.generation,projectId:ref.projectId,parentOwnerType:ref.ownerType,parentOwnerId:ref.ownerId,claims});
  }
  async readReceipt(ref,operation,turn=operation.turn) {
    invariant(turn?.receiptRef,"CONTENT_NATIVE_TERMINAL_REQUIRED","Continuation needs a saved native terminal receipt.");
    const expectedId=`turn-${safeId(turn.id)}`;
    invariant(turn.receiptRef.fileId===expectedId,"CONTENT_NATIVE_RECEIPT_CHANGED","Receipt address belongs to another invocation.");
    const file=await this.store.operationArtifactPath(ref.projectId,operation.id,expectedId,{section:"receipts"}),value=await new AtomicJsonStore({filePath:file}).read(null);
    invariant(fingerprint(value?.reviewInputRef||null)===fingerprint(turn.reviewInputRef||null),'CONTENT_NATIVE_RECEIPT_CHANGED','Native reviewer receipt differs from its captured candidate input.');
    invariant(value && fingerprint(value)===turn.receiptRef.hash && value.schemaVersion==="ContentNativeTurnReceipt.v1" && value.projectId===ref.projectId && value.taskId===operation.taskId && value.operationId===operation.id && value.inputHash===operation.inputHash && value.id===turn.id && value.role===turn.role && fingerprint(value.promptRef)===fingerprint(turn.promptRef) && value.native?.threadId===turn.threadId && value.native.turnId===turn.turnId && value.native.status===turn.receiptRef.nativeStatus,"CONTENT_NATIVE_RECEIPT_CHANGED","Saved native receipt is missing, corrupt or belongs to another turn.");
    const localUnsent=value.native.nativeLocalNotStarted===true && !turn.admissionRef && !turn.threadCreating && !turn.startRequested && !turn.turnId && value.native.admissionRef===null && value.result===null;
    if(localUnsent)await this.assertInheritedThread(ref,operation,turn);
    invariant(value.native.status==="not-started" ? value.native.nativeNotDispatched===true && value.native.nativeTerminalConfirmed===false && !turn.turnId && (localUnsent || turn.admissionRef && fingerprint(value.native.admissionRef)===fingerprint(turn.admissionRef)) : value.native.nativeTerminalConfirmed===true && ["completed","interrupted","failed"].includes(value.native.status),"CONTENT_NATIVE_RECEIPT_CHANGED","Receipt has no exact terminal or proven pre-dispatch outcome.");
    return value;
  }
  async assertInheritedThread(ref,operation,turn) {
    if(!turn.threadId)return;
    if(operation.type==='receive'){
      const input=await this.store.read(ref.projectId,'inputs',operation.id);
      if(require('./receiving-plan').isSearchReceiving(input?.receiving)){
        const previous=await require('./receiving-plan').readDecisionChain(this.store,ref,{input,operation});
        await require('./search-causality').readSearchBridge(this.store,ref,{input,operation:{...operation,turn}},previous);return;
      }
    }
    // begin() alone can retain the previous role's thread before admission.
    // Prove that exact immutable predecessor; an arbitrary thread or a thread
    // creation/start marker cannot turn absence of a turn ID into stop proof.
    invariant(turn.sequence>1&&turn.afterTurnId&&turn.id===`ctr-${fingerprint({operationId:operation.id,role:turn.role,sequence:turn.sequence,afterTurnId:turn.afterTurnId}).slice(7,47)}`,"CONTENT_NATIVE_NOT_DISPATCHED_REQUIRED","Unsent continuation lost its predecessor identity.");
    const file=await this.store.operationArtifactPath(ref.projectId,operation.id,`turn-${safeId(turn.afterTurnId)}`,{section:"receipts"}),prior=await new AtomicJsonStore({filePath:file}).read(null);
    invariant(prior?.schemaVersion==="ContentNativeTurnReceipt.v1"&&prior.id===turn.afterTurnId&&prior.projectId===ref.projectId&&prior.taskId===operation.taskId&&prior.operationId===operation.id&&prior.inputHash===operation.inputHash&&prior.role===turn.role&&fingerprint(prior.promptRef)===fingerprint(turn.promptRef)&&prior.native?.threadId===turn.threadId&&prior.native.nativeTerminalConfirmed===true&&prior.native.turnId&&["completed","interrupted","failed"].includes(prior.native.status),"CONTENT_NATIVE_NOT_DISPATCHED_REQUIRED","Unsent continuation needs its own immutable stopped predecessor.");
  }
  async assertMailboxContinuation(ref,operation,turn,originId) {
    safeId(originId);let current=turn;
    // Walk existing immutable receipts; never retarget a queued message or
    // reconstruct a missing link from the current thread/owner alone.
    while(current.id!==originId){
      invariant(Number.isSafeInteger(current.sequence)&&current.sequence>1&&current.afterTurnId&&current.id===`ctr-${fingerprint({operationId:operation.id,role:current.role,sequence:current.sequence,afterTurnId:current.afterTurnId}).slice(7,47)}`,"CONTENT_NATIVE_MAILBOX_CHANGED","Message continuation lost its predecessor identity.");
      const file=await this.store.operationArtifactPath(ref.projectId,operation.id,`turn-${safeId(current.afterTurnId)}`,{section:"receipts"}),prior=await new AtomicJsonStore({filePath:file}).read(null);
      invariant(prior?.schemaVersion==="ContentNativeTurnReceipt.v1"&&prior.id===current.afterTurnId&&prior.projectId===ref.projectId&&prior.taskId===operation.taskId&&prior.operationId===operation.id&&prior.inputHash===operation.inputHash&&prior.role===turn.role&&fingerprint(prior.promptRef)===fingerprint(turn.promptRef)&&fingerprint(prior.reviewInputRef||null)===fingerprint(turn.reviewInputRef||null)&&prior.native?.threadId===turn.threadId&&prior.native.nativeTerminalConfirmed===true&&prior.native.turnId&&["completed","interrupted","failed"].includes(prior.native.status),"CONTENT_NATIVE_NOT_DISPATCHED_REQUIRED","Message needs its own immutable stopped continuation chain.");
      if(prior.id===originId)return;
      invariant(prior.sequence===current.sequence-1&&prior.afterTurnId,"CONTENT_NATIVE_MAILBOX_CHANGED","Message predecessor chain is missing or out of order.");
      current={...prior,threadId:prior.native.threadId};
    }
  }
  async settleUnselectedAdmission(ref,id,lease,{confirmLocalStopped}) {
    const check=async()=>{
      const saved=await this.adapter.read(ref,{verifyRuntime:false}),turn=saved.operation.turn;this.ownership(ref,saved.binding,lease);
      invariant(turn?.id===id&&!turn.admissionRef&&!turn.threadCreating&&!turn.startRequested&&!turn.turnId&&confirmLocalStopped(ref)===true,"CONTENT_NATIVE_NOT_DISPATCHED_REQUIRED","Local dispatch must stop before its durable admission-selected barrier can prove an unsent grant.");
      await this.assertInheritedThread(ref,saved.operation,turn);return saved;
    };
    const saved=await check(),turn=saved.operation.turn,requests=this.admission.snapshot().requests.filter(r=>r.projectId===ref.projectId&&r.requiresModel&&r.resourceParent?.parentOwnerType===ref.ownerType&&r.resourceParent?.parentOwnerId===ref.ownerId&&!['completed','error','stopped','paused'].includes(r.status));
    // Transport persists admission-selected before any thread/start RPC.
    // A missing barrier is meaningful only together with stopped local work,
    // the exact inherited predecessor and the exact broker/parent binding.
    // Validate the entire set before changing any request; known dispatch,
    // another role, lost parent or an arbitrary unknown remains held.
    for(const request of requests){
      invariant(request.ownerType==="auxiliary"&&request.ownerId.startsWith(`${ref.ownerId}:${turn.role}:`)&&request.idempotencyKey.startsWith(`auxiliary:${request.ownerId}:`)&&request.leaseId&&request.resourceParent.leaseId===lease.leaseId&&request.resourceParent.generation===lease.generation&&!request.nativeDispatch&&!request.nativeEffect,"CONTENT_NATIVE_NOT_DISPATCHED_REQUIRED","Unselected grant cannot cover another role, parent or any possible native dispatch.");
      this.resources.validateDelegation({leaseId:lease.leaseId,generation:lease.generation,projectId:ref.projectId,parentOwnerType:ref.ownerType,parentOwnerId:ref.ownerId,claims:request.resourceClaims});
    }
    for(const request of requests){await check();await this.admission.release(request.leaseId,{outcome:"stopped",evidence:{nativeNotDispatched:true,projectId:ref.projectId,ownerType:request.ownerType,ownerId:request.ownerId,commandId:request.idempotencyKey}});}
  }
  async begin(ref,role,permit,{afterTurnId=null,reviewInputRef=null,unstartedThreadId=null}={}) {
    invariant(ROLES.includes(role) && role!=="executor","CONTENT_EXECUTOR_NATIVE_CHANNEL","Content execution belongs to the native Workflow.");
    const saved=await this.adapter.read(ref),assignment=saved.input.roleAssignments?.[role];
    invariant(assignment,"CONTENT_ROLE_ASSIGNMENT_MISSING","Turn needs an immutable role assignment.");
    const lease=permit.validate(saved.binding.claims,{requiresModel:true});
    this.ownership(ref,saved.binding,lease);
    return this.store.withProject(ref.projectId,async records=>{
      this.ownership(ref,saved.binding,lease);
      const operation=await records.read("operations",ref.ownerId),prior=operation.turn;
      invariant(operation.status==="running","CONTENT_ROLE_NOT_RUNNING","A paused/unknown operation cannot begin a provider turn.");
      invariant(!operation.controlRequest,"CONTENT_CONTROL_PENDING","Pending native pause/cancel cannot begin another invocation.");
      if(isApplicationOperation(operation))invariant(role==='implementation-reviewer'&&reviewInputRef&&operation.applicationReviewInputRefs?.some(link=>fingerprint(link)===fingerprint(reviewInputRef)),'CONTENT_APPLICATION_REVIEW_UNAVAILABLE','Application has only its captured independent reviewer; execution uses native Workflow.');
      else invariant(!reviewInputRef,'CONTENT_APPLICATION_REVIEW_CHANGED','Other operations cannot adopt an application review input.');
      if(["discuss","evaluate"].includes(operation.type)) {
        const finalFile=await this.store.operationArtifactPath(ref.projectId,operation.id,`cycle-${operation.id}`,{section:"receipts"});
        invariant(!operation.resultRef && !await new AtomicJsonStore({filePath:finalFile}).read(null),"CONTENT_CYCLE_RESULT_PENDING","Repair the committed final decision before any new model invocation.");
      }
      if(operation.type==="discover")for(const fileId of ["discovery-catalog-intent","discovery-catalog"]){
        const file=await this.store.operationArtifactPath(ref.projectId,operation.id,fileId,{section:"receipts"});
        invariant(!await new AtomicJsonStore({filePath:file}).read(null),"CONTENT_CYCLE_RESULT_PENDING","Repair the frozen discovery publication before any new analyst invocation.");
      }
      if(operation.type==="evaluate"){const file=await this.store.operationArtifactPath(ref.projectId,operation.id,"evaluation-report",{section:"receipts"});invariant(!await new AtomicJsonStore({filePath:file}).read(null),"CONTENT_CYCLE_RESULT_PENDING","Repair the committed evaluation report before a new analyst invocation.");}
      if(["prepare","prepare-and-apply","apply"].includes(operation.type)){const file=await this.store.operationArtifactPath(ref.projectId,operation.id,`cycle-${operation.id}`,{section:"receipts"});invariant(!operation.resultRef&&!await new AtomicJsonStore({filePath:file}).read(null),"CONTENT_CYCLE_RESULT_PENDING","Repair the committed whole result before a new editor or reviewer invocation.");}
      if(operation.type==='receive'&&require('./receiving-plan').isSearchReceiving(saved.input.receiving)){
        invariant(role==='analyst','CONTENT_ROLE_SCOPE_INVALID','Search has one captured analyst channel.');
        const file=await this.store.operationArtifactPath(ref.projectId,operation.id,`cycle-${operation.id}`,{section:'receipts'}),decision=await require('./receiving-plan').readDecisionChain(this.store,ref,{input:saved.input,operation});
        invariant(!operation.resultRef&&!await new AtomicJsonStore({filePath:file}).read(null)&&decision?.outcome!=='complete','CONTENT_CYCLE_RESULT_PENDING','Repair a committed whole search/receive result before any new invocation.');
        invariant(prior?.receiptRef?.nativeStatus!=='completed'||decision?.invocationId===prior.id,'CONTENT_SEARCH_DECISION_UNACKNOWLEDGED','Confirm completed native search choices before another invocation.');
      }
      if(prior?.afterTurnId===afterTurnId && prior.role===role) {invariant(fingerprint(prior.promptRef)===fingerprint(assignment.promptRef)&&fingerprint(prior.reviewInputRef||null)===fingerprint(reviewInputRef),"CONTENT_TURN_IDENTITY_CHANGED","Replayed turn lost its immutable role assignment or review input.");return clone(prior);}
      invariant(prior ? afterTurnId===prior.id && prior.receiptRef : afterTurnId===null,"CONTENT_TURN_SEQUENCE_CHANGED","A previous native turn must have its receipt before continuation.");
      if(prior)await this.readReceipt(ref,operation,prior);
      const sequence=(prior?.sequence||0)+1,id=`ctr-${fingerprint({operationId:operation.id,role,sequence,afterTurnId}).slice(7,47)}`;
      // The prior immutable receipt already proved this role's selected
      // thread. Preserve that identity during continuation, including the
      // interval before a new provider ACK; another role must select its own.
      const sameReviewInput=!isApplicationOperation(operation)||prior?.receiptRef?.nativeStatus!=='not-started'&&fingerprint(prior?.reviewInputRef||null)===fingerprint(reviewInputRef);
      if(unstartedThreadId!==null){
        const channel=await records.read('channels',require('./conversations').channelIdFor(operation.taskId,role));
        invariant(prior?.receiptRef?.nativeStatus==='not-started'&&prior.threadId===unstartedThreadId&&channel?.threadId===unstartedThreadId&&await require('./unstarted-channel-handoff').readUnstartedChannelOrigin({store:this.store,records,projectId:ref.projectId,operation,role,channel}),'CONTENT_CHANNEL_THREAD_CHANGED','Replacement must follow this exact proven unsent channel.');
      }
      const turn={id,sequence,afterTurnId,role,promptRef:assignment.promptRef,threadCreating:false,threadId:unstartedThreadId===null&&prior?.role===role&&sameReviewInput?prior.threadId:null,startRequested:false,turnId:null,receiptRef:null};
      if(reviewInputRef)turn.reviewInputRef=clone(reviewInputRef);
      await records.save("operations",operation.id,{...recordData(operation),turn},operation.revision);return clone(turn);
    });
  }
  async checkpoint(ref,id,event,lease) {
    const saved=await this.adapter.read(ref,{verifyRuntime:false});this.ownership(ref,saved.binding,lease);
    return this.store.withProject(ref.projectId,async records=>{
      this.ownership(ref,saved.binding,lease);
      const operation=await records.read("operations",ref.ownerId),turn=operation.turn;
      invariant(turn?.id===id,"CONTENT_TURN_TARGET_MISMATCH","Checkpoint belongs to another native invocation.");
      const next=clone(turn);
      if(event.type==="admission-selected") {
        const requests=this.admission?.snapshot().requests||[],request=requests.find(value=>value.leaseId===event.leaseId);
        invariant(request && request.projectId===ref.projectId && request.ownerType==="auxiliary" && request.ownerId.startsWith(`${ref.ownerId}:${turn.role}:`) && request.status==="running" && request.resourceParent?.parentOwnerType===ref.ownerType && request.resourceParent?.parentOwnerId===ref.ownerId && request.resourceParent?.leaseId===lease.leaseId && request.resourceParent?.generation===lease.generation,"CONTENT_TURN_TARGET_MISMATCH","Native invocation needs its exact admitted model owner.");
        const selected={leaseId:request.leaseId,ownerType:request.ownerType,ownerId:request.ownerId,commandId:request.idempotencyKey};
        if(turn.admissionRef && fingerprint(turn.admissionRef)!==fingerprint(selected)) {
          const previous=requests.find(value=>value.leaseId===turn.admissionRef.leaseId);
          invariant(!turn.startRequested && (!turn.threadCreating || turn.threadId) && previous && ["completed","error","stopped","paused"].includes(previous.status) && !previous.nativeDispatch?.turnId && !previous.nativeEffect?.turnId,"CONTENT_NATIVE_UNCONFIRMED","An unsettled native dispatch cannot get a replacement model owner.");
        }
        next.admissionRef=selected;
      }
      else if(event.type==="thread-creating") {invariant(!turn.threadId,"CONTENT_TURN_TARGET_MISMATCH","Selected thread cannot be created again.");next.threadCreating=true;}
      else if(event.type==="thread-selected") {safeId(event.threadId);invariant(!turn.threadId || turn.threadId===event.threadId,"CONTENT_TURN_TARGET_MISMATCH","Native thread identity cannot change after selection.");next.threadId=event.threadId;}
      else if(event.type==="start-requested") {invariant(turn.threadId,"CONTENT_TURN_TARGET_MISMATCH","Native start needs its selected thread checkpoint.");next.startRequested=true;}
      else if(event.type==="started") {safeId(event.threadId);safeId(event.turnId);invariant(turn.startRequested && turn.threadId===event.threadId && (!turn.turnId || turn.turnId===event.turnId),"CONTENT_TURN_TARGET_MISMATCH","Provider ACK belongs to another native turn.");next.turnId=event.turnId;}
      else invariant(false,"CONTENT_UNKNOWN_COMMAND","Unknown native turn checkpoint.");
      const changed=fingerprint(next)!==fingerprint(turn);
      invariant(!changed || !turn.receiptRef,"CONTENT_NATIVE_TURN_TERMINAL","A terminal native turn cannot change its dispatch identity.");
      if(changed)await records.save("operations",operation.id,{...recordData(operation),turn:next},operation.revision);return next;
    });
  }
  async finish(ref,id,{native,result=null},lease) {
    const saved=await this.adapter.read(ref,{verifyRuntime:false});this.ownership(ref,saved.binding,lease);
    return this.store.withProject(ref.projectId,async records=>{
      this.ownership(ref,saved.binding,lease);
      const operation=await records.read("operations",ref.ownerId),turn=operation.turn;
      invariant(turn?.id===id && turn.threadId && turn.turnId && native?.nativeTerminalConfirmed===true && native.threadId===turn.threadId && native.turnId===turn.turnId && ["completed","interrupted","failed"].includes(native.status),"CONTENT_NATIVE_TERMINAL_REQUIRED","An exact authoritative terminal is required; an interrupt ACK or model text is not proof.");
      const value={schemaVersion:"ContentNativeTurnReceipt.v1",projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,id,role:turn.role,inputHash:operation.inputHash,promptRef:turn.promptRef,native:{threadId:native.threadId,turnId:native.turnId,status:native.status,nativeTerminalConfirmed:true},result:clone(result)};
      return this.publish(ref,saved.binding,operation,turn,value,lease,records);
    });
  }
  async finishUndispatched(ref,id,nativeError,lease) {
    const saved=await this.adapter.read(ref,{verifyRuntime:false});this.ownership(ref,saved.binding,lease);
    return this.store.withProject(ref.projectId,async records=>{
      this.ownership(ref,saved.binding,lease);
      const operation=await records.read("operations",ref.ownerId),turn=operation.turn,selected=turn?.admissionRef,request=selected && this.admission?.snapshot().requests.find(value=>value.leaseId===selected.leaseId);
      invariant(turn?.id===id && !turn.turnId && (!turn.threadCreating || turn.threadId) && nativeError?.nativeNotDispatched===true && nativeError.nativeEffectUnknown!==true && request && request.projectId===ref.projectId && request.ownerType===selected.ownerType && request.ownerId===selected.ownerId && request.idempotencyKey===selected.commandId && request.resourceParent?.parentOwnerType===ref.ownerType && request.resourceParent?.parentOwnerId===ref.ownerId && !request.nativeDispatch?.turnId && !request.nativeEffect?.turnId && (!request.nativeDispatch?.threadId || request.nativeDispatch.threadId===turn.threadId),"CONTENT_NATIVE_NOT_DISPATCHED_REQUIRED","Only exact native pre-dispatch proof can close an unsent invocation.");
      const value={schemaVersion:"ContentNativeTurnReceipt.v1",projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,id,role:turn.role,inputHash:operation.inputHash,promptRef:turn.promptRef,native:{threadId:turn.threadId,turnId:null,status:"not-started",nativeNotDispatched:true,nativeTerminalConfirmed:false,admissionRef:selected,reasonCode:String(nativeError.code||"NATIVE_NOT_DISPATCHED")},result:null};
      return this.publish(ref,saved.binding,operation,turn,value,lease,records);
    });
  }
  async finishBeforeTurnStart(ref,id,lease,{confirmLocalStopped}) {
    const check=async()=>{
      const saved=await this.adapter.read(ref,{verifyRuntime:false});this.ownership(ref,saved.binding,lease);
      const turn=saved.operation.turn,selected=turn?.admissionRef,requests=this.admission?.snapshot().requests;
      const request=requests?.find(value=>value.projectId===ref.projectId&&value.ownerType===selected?.ownerType&&value.ownerId===selected?.ownerId&&value.idempotencyKey===selected?.commandId);
      // The stopped local caller cannot cross its durable start-requested
      // barrier. A restored broker must independently have no dispatch intent;
      // an empty remote thread or missing turn ACK alone proves nothing.
      invariant(turn?.id===id&&turn.threadId&&!turn.startRequested&&!turn.turnId&&selected?.ownerType==='auxiliary'&&selected.ownerId.startsWith(`${ref.ownerId}:${turn.role}:`)&&typeof confirmLocalStopped==='function'&&confirmLocalStopped(ref)===true&&request?.requiresModel===true&&['unconfirmed','completed','error','stopped','paused'].includes(request.status)&&request.leaseId===selected.leaseId&&request.resourceParent?.parentOwnerType===ref.ownerType&&request.resourceParent.parentOwnerId===ref.ownerId&&request.resourceParent.leaseId===lease.leaseId&&request.resourceParent.generation===lease.generation&&!request.nativeDispatch&&!request.nativeEffect&&!requests.some(value=>value!==request&&value.projectId===ref.projectId&&value.requiresModel&&value.resourceParent?.parentOwnerType===ref.ownerType&&value.resourceParent.parentOwnerId===ref.ownerId&&!['completed','error','stopped','paused'].includes(value.status)),'CONTENT_NATIVE_NOT_DISPATCHED_REQUIRED','Selected thread recovery needs both durable pre-start barriers and a stopped exact local owner.');
      this.resources.validateDelegation({leaseId:lease.leaseId,generation:lease.generation,projectId:ref.projectId,parentOwnerType:ref.ownerType,parentOwnerId:ref.ownerId,claims:request.resourceClaims});
      return {saved,turn,selected,request};
    };
    let value=await check();
    if(value.request.status==='unconfirmed'){
      await this.admission.release(value.selected.leaseId,{outcome:'stopped',evidence:{nativeNotDispatched:true,projectId:ref.projectId,ownerType:value.selected.ownerType,ownerId:value.selected.ownerId,commandId:value.selected.commandId}});
      value=await check();
    }
    return this.store.withProject(ref.projectId,async records=>{
      const {saved,turn,selected}=await check(),current=await records.read('operations',ref.ownerId);
      invariant(fingerprint(current.turn)===fingerprint(turn),'CONTENT_TURN_TARGET_MISMATCH','Pre-start recovery changed invocation before its receipt.');
      const receipt={schemaVersion:'ContentNativeTurnReceipt.v1',projectId:ref.projectId,taskId:current.taskId,operationId:current.id,id,role:turn.role,inputHash:current.inputHash,promptRef:turn.promptRef,native:{threadId:turn.threadId,turnId:null,status:'not-started',nativeNotDispatched:true,nativeTerminalConfirmed:false,admissionRef:selected,reasonCode:'CONTENT_STOPPED_BEFORE_TURN_START'},result:null};
      return this.publish(ref,saved.binding,current,turn,receipt,lease,records);
    });
  }
  async finishBeforeThreadCreation(ref,id,lease,{confirmLocalStopped}) {
    const saved=await this.adapter.read(ref,{verifyRuntime:false});this.ownership(ref,saved.binding,lease);
    return this.store.withProject(ref.projectId,async records=>{
      this.ownership(ref,saved.binding,lease);
      const operation=await records.read("operations",ref.ownerId),turn=operation.turn,selected=turn?.admissionRef,requests=this.admission?.snapshot().requests;
      // thread-creating is durably ACKed before thread/start; start-requested
      // precedes turn/start. This is a causal barrier, not absence of a PID.
      // Restore may omit the settled broker lease ID; the immutable command,
      // owner and parent still have to match the selected admission exactly.
      const request=requests?.find(value=>value.projectId===ref.projectId&&value.ownerType===selected?.ownerType&&value.ownerId===selected?.ownerId&&value.idempotencyKey===selected?.commandId);
      invariant(turn?.id===id&&selected&&selected.ownerType==="auxiliary"&&selected.ownerId.startsWith(`${ref.ownerId}:${turn.role}:`)&&!turn.threadId&&!turn.threadCreating&&!turn.startRequested&&!turn.turnId&&typeof confirmLocalStopped==="function"&&confirmLocalStopped(ref)===true&&request?.requiresModel===true&&["completed","error","stopped","paused"].includes(request.status)&&(!request.leaseId||request.leaseId===selected.leaseId)&&request.resourceParent?.parentOwnerType===ref.ownerType&&request.resourceParent?.parentOwnerId===ref.ownerId&&request.resourceParent?.leaseId===lease.leaseId&&request.resourceParent?.generation===lease.generation&&!request.nativeDispatch&&!request.nativeEffect&&!requests.some(value=>value.projectId===ref.projectId&&value.requiresModel&&value.resourceParent?.parentOwnerType===ref.ownerType&&value.resourceParent?.parentOwnerId===ref.ownerId&&!["completed","error","stopped","paused"].includes(value.status)),"CONTENT_NATIVE_NOT_DISPATCHED_REQUIRED","Selected admission needs a settled exact broker and stopped local owner behind both durable native RPC barriers.");
      const value={schemaVersion:"ContentNativeTurnReceipt.v1",projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,id,role:turn.role,inputHash:operation.inputHash,promptRef:turn.promptRef,native:{threadId:null,turnId:null,status:"not-started",nativeNotDispatched:true,nativeTerminalConfirmed:false,admissionRef:selected,reasonCode:"CONTENT_STOPPED_BEFORE_THREAD_CREATION"},result:null};
      return this.publish(ref,saved.binding,operation,turn,value,lease,records);
    });
  }
  async finishBeforeAdmission(ref,id,lease,{confirmLocalStopped}) {
    const saved=await this.adapter.read(ref,{verifyRuntime:false});this.ownership(ref,saved.binding,lease);
    return this.store.withProject(ref.projectId,async records=>{
      this.ownership(ref,saved.binding,lease);
      const operation=await records.read("operations",ref.ownerId),turn=operation.turn;
      // Admission-selected is persisted before any native thread/start RPC.
      // A stopped caller and settled broker requests close the capacity-wait
      // window; absent thread IDs or files alone never establish this proof.
      const requests=this.admission?.snapshot().requests;
      invariant(turn?.id===id && !turn.admissionRef && !turn.threadCreating && !turn.startRequested && !turn.turnId && typeof confirmLocalStopped==="function" && confirmLocalStopped(ref)===true && requests && !requests.some(value=>value.projectId===ref.projectId && value.requiresModel && value.resourceParent?.parentOwnerType===ref.ownerType && value.resourceParent?.parentOwnerId===ref.ownerId && !["completed","error","stopped","paused"].includes(value.status)),"CONTENT_NATIVE_NOT_DISPATCHED_REQUIRED","A capacity-wait invocation needs a stopped local owner and settled admission before it can close.");
      await this.assertInheritedThread(ref,operation,turn);
      const value={schemaVersion:"ContentNativeTurnReceipt.v1",projectId:ref.projectId,taskId:operation.taskId,operationId:operation.id,id,role:turn.role,inputHash:operation.inputHash,promptRef:turn.promptRef,native:{threadId:turn.threadId||null,turnId:null,status:"not-started",nativeNotDispatched:true,nativeLocalNotStarted:true,nativeTerminalConfirmed:false,admissionRef:null,reasonCode:"CONTENT_STOPPED_BEFORE_ADMISSION"},result:null};
      return this.publish(ref,saved.binding,operation,turn,value,lease,records);
    });
  }
  async publish(ref,binding,operation,turn,value,lease,records) {
      if(turn.reviewInputRef)value={...value,reviewInputRef:clone(turn.reviewInputRef)};
      const fileId=`turn-${safeId(turn.id)}`,file=await this.store.operationArtifactPath(ref.projectId,operation.id,fileId,{section:"receipts"}),json=new AtomicJsonStore({filePath:file}),prior=await json.read(null);
      // Existing search receipt fields also prove a mailbox's resume chain.
      // Preserve legacy receipts byte-for-byte; missing ancestry is not guessed.
      if(!prior||prior.sequence!==undefined||operation.type==='receive'&&binding.requiresModel===true)value={...value,sequence:turn.sequence,afterTurnId:turn.afterTurnId};
      invariant(Buffer.byteLength(serialize(value))<=this.store.maxRecordBytes,"CONTENT_RECORD_TOO_LARGE","Native result needs bounded metadata/artifact references.");
      invariant(!prior || fingerprint(prior)===fingerprint(value),"CONTENT_NATIVE_RECEIPT_CHANGED","A native receipt cannot be overwritten by another observation/result.");
      if(!prior){this.ownership(ref,binding,lease);await json.write(value);}
      await this.store.operationArtifactPath(ref.projectId,operation.id,fileId,{section:"receipts"});
      invariant(fingerprint(await json.read(null))===fingerprint(value),"CONTENT_NATIVE_RECEIPT_CHANGED","Published receipt must be read back before linking it.");
      this.ownership(ref,binding,lease);
      const receiptRef={fileId,hash:fingerprint(value),nativeStatus:value.native.status};
      invariant(!turn.receiptRef || fingerprint(turn.receiptRef)===fingerprint(receiptRef),"CONTENT_NATIVE_RECEIPT_CHANGED","Native operation points to another terminal receipt.");
      if(!turn.receiptRef)await records.save("operations",operation.id,{...recordData(operation),turn:{...turn,receiptRef}},operation.revision);
      // A finished native turn is not a whole Content result. This never
      // changes operation.status and never releases the full-cycle resource.
      return receiptRef;
  }
}
module.exports={ContentTurnReceipts};
