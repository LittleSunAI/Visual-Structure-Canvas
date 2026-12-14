"use strict";

const {AsyncLocalStorage} = require("node:async_hooks");
const {invariant} = require("../multi-project/errors");
const {validateExecutionParent,sameExecutionParent,assertTransferredExecutionParent} = require("../project-workflow/execution-parent");
const {safeId, fingerprint, recordData} = require("./contracts");
const {contentReference} = require("./queue-adapter");
const {validateRunPolicySnapshot} = require("../project-workflow/authoritative-records");
const {workflowResourceClaims} = require("../multi-project/workflow-resource-claims");
const {withMetadataObservation} = require("./metadata-access");
const {physicalPath}=require('../multi-project/model-source-permissions');

// Durable references under the existing parent operation; no copied child
// stages, private queue, independent executor, or persisted permission lease.
class ContentWorkflowLinks {
  static async readReadonlyExecutionTargets({context,store,operation,reader,queueSnapshot,signal}){
    if(!operation)return {targets:[],coverage:{complete:true,issues:[]}};
    const before=fingerprint(operation),handoffs=operation.handoffs||[],selected=handoffs.filter(h=>h.native&&(queueSnapshot.jobs.some(j=>j.projectId===context.projectId&&j.ownerType==='project-workflow'&&j.ownerId===h.native.runId&&j.nativeRef?.runId===h.native.runId&&j.nativeRef?.taskId===h.childTaskId&&(!['completed','cancelled','error'].includes(j.state)||j.resourceLease))||!['completed','cancelled','failed'].includes(operation.status)&&h===handoffs.at(-1)));
    invariant(selected.length<=3,'CENTER_READ_LIMIT','Opened Content parent has too many unresolved linked children.');
    const targets=[],issues=[];
    for(const handoff of selected){
      try{const child=await ContentWorkflowLinks.readReadonlyLinkedRun({context,store,reader,operation,handoff,queueSnapshot,signal});targets.push({projectId:child.projectId,ownerType:'project-workflow',ownerId:child.runId});}
      catch(error){if(signal?.aborted||['CENTER_READ_CHANGED','CENTER_READ_LIMIT','READ_LIMIT','READ_SOURCE_CHANGED'].includes(error.code))throw error;issues.push({code:'CONTENT_CHILD_EXECUTION_UNCONFIRMED',reason:error.code||'CONTENT_LINKED_RUN_UNAVAILABLE'});}
    }
    invariant(before===fingerprint(await store.readReadonly(context.projectId,'operations',operation.id,{signal})),'CENTER_READ_CHANGED','Content parent changed during child activity proof.');
    return {targets,coverage:{complete:issues.length===0,issues}};
  }
  // Presentation only: use the same immutable transfer predicate as native
  // ownership. A handoff ACK alone cannot supply a child state or acceptance.
  static async readReadonlyLinkedRun({context,store,reader,operation,handoff,queueSnapshot,signal}){
    const budget=require('../multi-project/bounded-file-read').createNativeReadBudget(4*1024*1024);
    return budget.run(async()=>{
      invariant(reader?.run&&reader.store?.assertRunSnapshotCurrentReadonly&&handoff?.native?.runId&&handoff.childTaskId,'CONTENT_LINKED_RUN_UNAVAILABLE','Exact saved native child is unavailable.');
      const result=await reader.run(context,context.projectId,handoff.native.runId,{signal,maxJournalBytes:1024*1024,eventTail:0}),run=result.state;
      invariant(run?.projectId===context.projectId&&run.taskId===handoff.childTaskId&&run.runId===handoff.native.runId,'CONTENT_PARENT_UNCONFIRMED','Saved native run differs from the selected handoff.');
      const snapshot=await result.documents.store.readImmutableRevisionReadonly(run.documentRefs.taskSnapshot,{signal});
      const proof=await ContentWorkflowLinks.verifyReadonlyLink({run,context,store,snapshot,queueSnapshot,signal});
      invariant(proof.operationId===operation.id&&proof.taskId===operation.taskId&&proof.handoffId===handoff.handoffId,'CONTENT_PARENT_UNCONFIRMED','Native child belongs to another Content operation.');
      await reader.store.assertRunSnapshotCurrentReadonly(run,{signal});
      return {identityAndParentVerified:true,projectId:run.projectId,taskId:run.taskId,runId:run.runId,status:run.status,stage:run.stage,updatedAt:run.updatedAt,stateRevision:run.stateRevision,currentSourceVerified:false,proof:proof.proof,readIo:budget.snapshot()};
    });
  }
  static async verifyReadonlyLink({run,context,store,snapshot,queueSnapshot,signal}){
    const parent=validateExecutionParent(run.executionParent);
    invariant(parent.ownerType==='project-content'&&context.projectId===run.projectId,'CONTENT_PARENT_UNCONFIRMED','Content native parent belongs to another captured project.');
    const operation=await store.readReadonly(run.projectId,'operations',parent.ownerId,{signal});
    invariant(operation&&['apply','prepare-and-apply'].includes(operation.type),'CONTENT_PARENT_UNCONFIRMED','Content application parent is unavailable.');
    const input=await store.readReadonly(run.projectId,'inputs',operation.id,{signal}),request=input?.request,binding=request?.binding;
    invariant(input&&operation.inputHash===fingerprint(input)&&input.requestHash===operation.requestHash&&request.projectId===operation.projectId&&request.taskId===operation.taskId&&request.commandId===operation.commandId&&request.type===operation.type,'CONTENT_INPUT_CORRUPT','Content parent lost its immutable request.');
    const locations=await store.locationsReadonly(run.projectId,{signal});
    invariant(binding&&binding.sourceRoot===physicalPath(context.sourceRoot)&&binding.workingRoot===physicalPath(context.workingRoot||context.sourceRoot)&&binding.canvasRoot===physicalPath(context.canvasStoreRoot)&&binding.owned?.root===physicalPath(locations.root),'CONTENT_PARENT_UNCONFIRMED','Content parent roots changed.');
    const ref=contentReference(operation),job=queueSnapshot.jobs.find(value=>value.projectId===ref.projectId&&value.ownerType===ref.ownerType&&value.ownerId===ref.ownerId&&value.commandId===ref.commandId&&fingerprint(value.nativeRef)===fingerprint(ref.nativeRef));
    invariant(job,'CONTENT_PARENT_UNCONFIRMED','Content parent has no exact native queue reference.');
    const handoff=operation.handoffs?.find(value=>value.handoffId===parent.handoffId);
    invariant(handoff?.acceptedSetRef?.kind==='accepted','CONTENT_PARENT_UNCONFIRMED','Content handoff is unavailable.');
    validateRunPolicySnapshot(handoff.childPolicy);
    const accepted=await store.readReadonly(run.projectId,'accepted',handoff.acceptedSetRef.id,{signal});
    invariant(accepted&&accepted.taskId===operation.taskId&&fingerprint(accepted)===handoff.acceptedSetHash,'CONTENT_ACCEPTED_SET_CHANGED','Content parent lost its accepted input.');
    let application=input.application;
    if(operation.applicationInputRef){
      const link=operation.applicationInputRef;invariant(link.fileId===`application-input-${operation.id}`,'CONTENT_APPLICATION_INPUT_CHANGED','Paired application address changed.');
      const derived=await store.readOperationArtifactReadonly(run.projectId,operation.id,link.fileId,{signal,section:'receipts'});invariant(derived&&fingerprint(derived)===link.hash,'CONTENT_APPLICATION_INPUT_CHANGED','Paired application changed.');
      application=require('./paired-application-input').validatePairedApplicationInput(ref,operation,input,derived).application;
    }
    if(application){require('./application-input').validateApplicationInput(application,{projectId:run.projectId,taskId:operation.taskId});invariant(application.acceptedSetRef.id===handoff.acceptedSetRef.id&&application.acceptedSetHash===handoff.acceptedSetHash&&fingerprint(application.acceptedSetSnapshot)===fingerprint(accepted),'CONTENT_HANDOFF_CONFLICT','Native handoff substituted its accepted set.');}
    assertTransferredExecutionParent({run,handoff,snapshot,commandId:handoff.transferCommandId,policy:handoff.childPolicy,baselineRef:handoff.baselineRef,fingerprint,code:'CONTENT_PARENT_UNCONFIRMED'});
    return {taskId:operation.taskId,operationId:operation.id,handoffId:handoff.handoffId,jobId:job.jobId,proof:'immutable-native-transfer-v5'};
  }
  constructor({service, adapter, coordinator, readSnapshot, observeChild=null, readRun=null, controlChild=null}) {
    Object.assign(this, {service, adapter, coordinator, readSnapshot, observeChild, readRun, controlChild});
    this.transferScope = new AsyncLocalStorage();
    this.activeTransfers = new Set();
  }

  async parent(projectId, operationId, {verifyRuntime=false} = {}) {
    const operation = await this.service.store.read(projectId, "operations", safeId(operationId));
    invariant(operation, "CONTENT_PARENT_UNCONFIRMED", "Native content parent is missing.");
    const ref = contentReference(operation); await this.adapter.read(ref, {verifyRuntime});
    const job = this.coordinator.queue.snapshot().jobs.find(value => value.projectId === projectId && value.ownerType === ref.ownerType && value.ownerId === ref.ownerId && value.commandId === ref.commandId);
    invariant(job, "CONTENT_PARENT_UNCONFIRMED", "Native content parent has no saved queue reference.");
    return {operation, job};
  }

  async accepted(projectId, operation, handoff) {
    invariant(handoff.acceptedSetRef?.kind === "accepted", "CONTENT_HANDOFF_INVALID", "Handoff requires an immutable accepted set.");
    const accepted = await this.service.store.read(projectId, "accepted", safeId(handoff.acceptedSetRef.id));
    invariant(accepted && accepted.taskId === operation.taskId && fingerprint(accepted) === handoff.acceptedSetHash,
      "CONTENT_ACCEPTED_SET_CHANGED", "Accepted content set is missing, altered or belongs to another task.");
    const input=await this.service.store.read(projectId,'inputs',operation.id),derived=operation.applicationInputRef?await require('./paired-application-input').readPairedApplicationInput({store:this.service.store,ref:contentReference(operation),operation,input,required:true}):null,application=derived?.application||input?.application;
    if(application){
      invariant(operation.inputHash===fingerprint(input),'CONTENT_INPUT_CORRUPT','Native parent lost its immutable application input.');
      require('./application-input').validateApplicationInput(application,{projectId,taskId:operation.taskId});
      invariant(application.acceptedSetRef.id===handoff.acceptedSetRef.id&&application.acceptedSetHash===handoff.acceptedSetHash&&fingerprint(application.acceptedSetSnapshot)===fingerprint(accepted),
        'CONTENT_HANDOFF_CONFLICT','A native child cannot substitute another accepted set for its captured application.');
    }
    return accepted;
  }

  async prepare(projectId, operationId, input) {
    const handoff = {handoffId: safeId(input.handoffId), acceptedSetRef: {kind: "accepted", id: safeId(input.acceptedSetRef?.id)},
      acceptedSetHash: String(input.acceptedSetHash), childTaskId: safeId(input.childTaskId), transferCommandId: safeId(input.transferCommandId),
      childPolicy: JSON.parse(JSON.stringify(validateRunPolicySnapshot(input.childPolicy))),
      ...(input.baselineRef===undefined?{}:{baselineRef:JSON.parse(JSON.stringify(input.baselineRef))})};
    if(input.correctionReviewRef!==undefined)handoff.correctionReviewRef=JSON.parse(JSON.stringify(input.correctionReviewRef));
    invariant(input.acceptedSetRef?.kind === "accepted", "CONTENT_HANDOFF_INVALID", "Handoff requires the accepted native content set.");
    const {operation, job} = await this.parent(projectId, operationId, {verifyRuntime:true});
    invariant(["apply", "prepare-and-apply"].includes(operation.type), "CONTENT_HANDOFF_INVALID", "This operation does not own an application cycle.");
    await this.accepted(projectId, operation, handoff);
    const {binding} = await this.adapter.read(contentReference(operation));
    const childClaims = workflowResourceClaims({sourceRoot: binding.sourceRoot, canvasRoot: binding.canvasRoot, mutating: true, fullComputer: handoff.childPolicy.accessMode === "fullComputer"});
    this.coordinator.validateCycle(job.jobId, childClaims);
    if (!operation.handoffs?.some(value => value.handoffId === handoff.handoffId)) {
      for (const previous of operation.handoffs || []) {
        invariant(previous.native && typeof this.observeChild === "function", "CONTENT_CHILD_STOP_UNCONFIRMED", "A correction requires proof that the previous native child stopped.");
        const proof = await withMetadataObservation(() => this.observeChild(projectId, previous));
        invariant(proof?.terminal === true && proof.effectStopped === true && proof.effectActive === false,
          "CONTENT_CHILD_STOP_UNCONFIRMED", "A previous child ACK or step completion cannot start another handoff.");
      }
    }
    return this.service.store.withProject(projectId, async records => {
      const current = await records.read("operations", operation.id), previous = current.handoffs?.find(value => value.handoffId === handoff.handoffId);
      if (previous) {
        const identity = ({handoffId, acceptedSetRef, acceptedSetHash, childTaskId, transferCommandId, childPolicy, baselineRef,correctionReviewRef}) => ({handoffId, acceptedSetRef, acceptedSetHash, childTaskId, transferCommandId, childPolicy,...(baselineRef===undefined?{}:{baselineRef}),...(correctionReviewRef===undefined?{}:{correctionReviewRef})});
        invariant(fingerprint(identity(previous)) === fingerprint(handoff), "CONTENT_HANDOFF_CONFLICT", "Handoff identity cannot change on retry.");
        return previous;
      }
      this.coordinator.validateCycle(job.jobId, childClaims);
      // Stop observation happened outside this short metadata lock. If another
      // handoff was published meanwhile, that proof does not cover its child.
      // An exact retry above remains valid; a new correction must observe again.
      invariant(fingerprint(current.handoffs || []) === fingerprint(operation.handoffs || []),
        "CONTENT_HANDOFF_CONFLICT", "Native handoffs changed after the previous child stop observation.");
      invariant(!(current.handoffs || []).some(value => value.childTaskId === handoff.childTaskId || value.transferCommandId === handoff.transferCommandId),
        "CONTENT_HANDOFF_CONFLICT", "Every handoff uses its own native task and transfer identity.");
      const saved = await records.save("operations", current.id, {...recordData(current), handoffs: [...(current.handoffs || []), handoff]}, current.revision);
      return saved.handoffs.at(-1);
    });
  }

  async withTransfer(projectId, operationId, handoffId, transfer) {
    const {operation} = await this.parent(projectId, operationId, {verifyRuntime:true});
    invariant(operation.handoffs?.some(value => value.handoffId === handoffId), "CONTENT_HANDOFF_INVALID", "Persist the handoff before invoking native transfer.");
    const identity={projectId, ownerType:"project-content", ownerId:operationId, handoffId};
    this.activeTransfers.add(identity);
    try{return await this.transferScope.run(identity,transfer);}
    finally{this.activeTransfers.delete(identity);}
  }

  isTransferActive(projectId,operationId,handoffId){
    return [...this.activeTransfers].some(value=>value.projectId===projectId&&value.ownerId===operationId&&value.handoffId===handoffId);
  }

  async resolveTransferParent(identity) {
    const scope = this.transferScope.getStore(), previous = identity.previousParent;
    if (!scope && !previous) {
      // A reserved child task cannot be launched as ordinary work during the
      // interval before its immutable native receipt exists. Only new transfer
      // calls need this paged lookup; run dispatch resolves its parent directly.
      try {await this.service.store.initialize(identity.projectId);}
      catch (error) {if (error.code === "CONTENT_ROOT_MISSING") return null; throw error;}
      let afterId = null;
      do {
        const page = await this.service.store.list(identity.projectId, "operations", {afterId, limit: 100});
        invariant(!page.records.some(operation => operation.handoffs?.some(handoff => handoff.childTaskId === identity.taskId)),
          "EXECUTION_PARENT_CONTEXT_REQUIRED", "A reserved native child requires the trusted Content transfer context.");
        afterId = page.nextCursor;
      } while (afterId);
      return null;
    }
    const binding = previous ? validateExecutionParent(previous) : validateExecutionParent({ownerType: scope.ownerType, ownerId: scope.ownerId, handoffId: scope.handoffId});
    invariant(!scope || scope.projectId === identity.projectId && sameExecutionParent(binding, scope), "CONTENT_HANDOFF_CONFLICT", "Trusted transfer scope differs from the saved parent.");
    const {operation, job} = await this.parent(identity.projectId, binding.ownerId, {verifyRuntime:!previous});
    const handoff = operation.handoffs?.find(value => value.handoffId === binding.handoffId);
    invariant(handoff && handoff.childTaskId === identity.taskId && handoff.transferCommandId === identity.commandId,
      "CONTENT_HANDOFF_CONFLICT", "Native transfer belongs to another parent handoff.");
    await this.accepted(identity.projectId, operation, handoff);
    const native = {runId: identity.runId, transferRevision: identity.transferRevision, commandHash: identity.commandHash,
      taskSnapshotRef: identity.taskSnapshotRef, taskSnapshotHash: identity.taskSnapshotHash};
    if (handoff.native) {
      invariant(fingerprint(handoff.native) === fingerprint(native), "CONTENT_HANDOFF_CONFLICT", "Native transfer IDs or immutable input changed.");
      return binding;
    }
    invariant(!previous, "CONTENT_PARENT_UNCONFIRMED", "An existing immutable receipt cannot invent a missing parent binding.");
    this.coordinator.validateCycle(job.jobId);
    await this.service.store.withProject(identity.projectId, async records => {
      const current = await records.read("operations", operation.id), saved = current.handoffs?.find(value => value.handoffId === binding.handoffId);
      if (saved?.native) {
        invariant(fingerprint(saved.native) === fingerprint(native), "CONTENT_HANDOFF_CONFLICT", "Concurrent native transfer belongs to another immutable input.");
        return; // A concurrent exact retry already made this binding durable.
      }
      invariant(saved && fingerprint(saved) === fingerprint(handoff), "CONTENT_HANDOFF_CONFLICT", "Parent handoff changed while binding native transfer.");
      this.coordinator.validateCycle(job.jobId);
      await records.save("operations", current.id, {...recordData(current), handoffs: current.handoffs.map(value => value.handoffId === binding.handoffId ? {...value, native} : value)}, current.revision);
    });
    return binding;
  }

  async resolveRunParent(run) {
    const binding = validateExecutionParent(run.executionParent), {operation, job} = await this.parent(run.projectId, binding.ownerId);
    const handoff = operation.handoffs?.find(value => value.handoffId === binding.handoffId);
    invariant(handoff?.native && handoff.childTaskId === run.taskId && handoff.native.runId === run.runId
      && handoff.native.transferRevision === run.transferRevision && handoff.native.taskSnapshotRef === run.documentRefs?.taskSnapshot,
      "CONTENT_PARENT_UNCONFIRMED", "Native child and parent disagree on their immutable transfer.");
    await this.accepted(run.projectId, operation, handoff);
    invariant(typeof this.readSnapshot === "function", "CONTENT_PARENT_UNCONFIRMED", "Native snapshot resolver is unavailable.");
    const snapshot = await this.readSnapshot(run.projectId, handoff.native.taskSnapshotRef);
    assertTransferredExecutionParent({run,handoff,snapshot,commandId:handoff.transferCommandId,policy:handoff.childPolicy,baselineRef:handoff.baselineRef,fingerprint,code:'CONTENT_PARENT_UNCONFIRMED'});
    return {jobId: job.jobId};
  }

  async resolveLinkedPolicy({projectId, executionParent}) {
    const binding = validateExecutionParent(executionParent), {operation} = await this.parent(projectId, binding.ownerId);
    const handoff = operation.handoffs?.find(value => value.handoffId === binding.handoffId);
    invariant(handoff?.native && handoff.childPolicy, "CONTENT_PARENT_UNCONFIRMED", "Linked native run policy was not pinned before transfer.");
    return validateRunPolicySnapshot(handoff.childPolicy);
  }

  async controlChildren(projectId, operationId, command) {
    invariant(["pause", "resume", "cancel"].includes(command.action), "INVALID_QUEUE_CONTROL", "Content child control is invalid.");
    const {operation, job} = await this.parent(projectId, operationId, {verifyRuntime: command.action === "resume"});
    if (command.action === "resume") this.coordinator.validateCycle(job.jobId);
    const results = [];
    for (const handoff of operation.handoffs || []) {
      if (!handoff.native) continue; // No native run can exist before this binding.
      invariant(typeof this.readRun === "function" && typeof this.controlChild === "function", "CONTENT_CHILD_CONTROL_UNAVAILABLE", "Native child controls are unavailable.");
      const run = await this.readRun(projectId, handoff.native.runId);
      invariant(run, "CONTENT_PARENT_UNCONFIRMED", "Bound native child is missing; stopping is unconfirmed.");
      await this.resolveRunParent(run);
      if (["COMPLETED", "STOPPED"].includes(run.status) && command.action !== 'cancel') continue;
      results.push(await this.controlChild(projectId, handoff, command));
    }
    return results; // ACK/control results are not proof of stopped effects.
  }
}

module.exports = {ContentWorkflowLinks};
