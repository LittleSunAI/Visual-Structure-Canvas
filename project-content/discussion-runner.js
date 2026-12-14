"use strict";
const {invariant}=require("../multi-project/errors");
const {recordData,fingerprint}=require("./contracts");
const {isProviderAccessFailure}=require("../multi-project/provider-access-binding");
const {ContentDiscussionResults}=require("./discussion-results");
const {notifyObservers}=require("../multi-project/notify-observers");
const {isApplicationOperation}=require("./paired-application-input");

// One native worker loop. The existing coordinator owns ordering,
// resources, provider readiness and all three independent manual pause scopes.
class ContentDiscussionRunner {
  constructor({adapter,transport,receipts,effects,cache,admission,coordinator,analysisCache=null,publication=null}) {
    Object.assign(this,{adapter,transport,receipts,effects,cache,admission,coordinator,analysisCache,publication});this.active=new Map();this.controls=new Map();
    this.results=new ContentDiscussionResults({adapter,receipts,admission,confirmLocalStopped:ref=>!this.active.has(ref.ownerId)||this.active.get(ref.ownerId).localStopped===true});
    this.evaluationPublication=analysisCache?new (require("./evaluation-report").ContentEvaluationReport)({adapter,receipts,admission}):null;
    this.evaluationResults=this.evaluationPublication?new (require("./discovery-results").ContentDiscoveryResults)({adapter,receipts,admission,publication:this.evaluationPublication,evaluation:true,confirmLocalStopped:ref=>!this.active.has(ref.ownerId)||this.active.get(ref.ownerId).localStopped===true}):null;
    this.discoveryResults=analysisCache&&publication?new (require("./discovery-results").ContentDiscoveryResults)({adapter,receipts,admission,publication,confirmLocalStopped:ref=>!this.active.has(ref.ownerId)||this.active.get(ref.ownerId).localStopped===true}):null;
    this.materialReviews=analysisCache?new (require("./material-review-publication").ContentMaterialReviewPublication)({adapter,receipts,admission}):null;
    this.preparationSnapshots=this.materialReviews?.snapshots||null;
    this.preparationResults=this.materialReviews?new (require("./preparation-results").ContentPreparationResults)({adapter,receipts,admission,reviews:this.materialReviews,confirmLocalStopped:ref=>!this.active.has(ref.ownerId)||this.active.get(ref.ownerId).localStopped===true}):null;
    this.importCache=new (require("./owned-material-cache").ContentOwnedMaterialCache)({store:adapter.service.store});
    this.importResults=new (require("./import-results").ContentImportResults)({adapter,receipts,admission,confirmLocalStopped:ref=>!this.active.has(ref.ownerId)||this.active.get(ref.ownerId).localStopped===true});
    this.receiveResults=new (require("./receive-results").ContentReceiveResults)({adapter,receipts,admission,confirmLocalStopped:ref=>!this.active.has(ref.ownerId)||this.active.get(ref.ownerId).localStopped===true});
    this.searchDecisions=new (require('./search-decisions').ContentSearchDecisions)({adapter,receipts});
  }
  connectApplication({handoff,children,snapshots,reviews,wakeNative,paired=false}){
    invariant(!this.applicationResults&&handoff&&children&&snapshots&&reviews&&typeof wakeNative==='function','CONTENT_APPLICATION_NOT_READY','Application connects once to existing native boundaries.');
    this.application={handoff,children,snapshots,reviews,wakeNative,paired};
    if(this.preparationResults&&this.adapter.metadataAccess){
      this.pairedBoundary=new (require('./paired-preparation-boundary').ContentPairedPreparationBoundary)({adapter:this.adapter,receipts:this.receipts,reviews:this.materialReviews});
      this.pairedAcceptance=new (require('./paired-prepared-acceptance').ContentPairedPreparedAcceptance)({adapter:this.adapter,boundary:this.pairedBoundary,receipts:this.receipts,metadataAccess:this.adapter.metadataAccess,confirmTerminal:async ref=>{
        const job=this.job(ref);invariant(job&&['completed','cancelled'].includes(job.state)&&!job.resourceLease&&!this.receipts.resources.activeForProject(ref.projectId).some(owner=>owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId),'CONTENT_NATIVE_UNCONFIRMED','Acceptance replay waits for the proven whole result and common release.');
        await (await this.resultFor(ref)).read(ref,{required:true});
      }});
      this.pairedApplicationInput=new (require('./paired-application-input').ContentPairedApplicationInput)({adapter:this.adapter,boundary:this.pairedBoundary,receipts:this.receipts,metadataAccess:this.adapter.metadataAccess});
      this.pairedCancellationResults=new (require('./preparation-results').ContentPreparationResults)({adapter:this.adapter,receipts:this.receipts,admission:this.admission,reviews:this.materialReviews,pairedCancellation:true,confirmLocalStopped:ref=>!this.active.has(ref.ownerId)||this.active.get(ref.ownerId).localStopped===true});
    }
    this.applicationEffects=new (require('./application-effects').ContentApplicationEffects)({adapter:this.adapter,children});
    this.applicationResults=new (require('./application-results').ContentApplicationResults)({adapter:this.adapter,receipts:this.receipts,admission:this.admission,children,reviews,confirmLocalStopped:ref=>!this.active.has(ref.ownerId)||this.active.get(ref.ownerId).localStopped===true});
  }
  supports(type,input=null){return type==='prepare-and-apply'&&Boolean(this.application?.paired&&this.pairedApplicationInput&&this.applicationResults)||type==='apply'&&Boolean(this.applicationResults)||type==="receive"&&['file','link'].includes(input?.receiving?.method)&&(!require('./receiving-plan').isSearchReceiving(input.receiving)||typeof this.transport?.chatService?.readContentSearchTurn==='function')||type==="import"||type==="discuss"||type==="discover"&&Boolean(this.discoveryResults)||type==="evaluate"&&Boolean(this.evaluationResults)||type==="prepare"&&Boolean(this.preparationResults);}
  async resultFor(ref){const {operation,input}=await this.adapter.read(ref,{verifyRuntime:false});invariant(this.supports(operation.type,input),"CONTENT_OPERATION_NOT_READY","This Content operation has no native worker yet.");return isApplicationOperation(operation)?this.applicationResults:operation.type==='prepare-and-apply'?this.pairedCancellationResults:operation.type==="receive"?this.receiveResults:operation.type==="import"?this.importResults:operation.type==="discover"?this.discoveryResults:operation.type==="evaluate"?this.evaluationResults:operation.type==="prepare"?this.preparationResults:this.results;}
  job(ref){return this.coordinator.queue.snapshot().jobs.find(value=>value.projectId===ref.projectId && value.ownerType===ref.ownerType && value.ownerId===ref.ownerId && value.commandId===ref.commandId);}
  action(ref,operation){return this.job(ref)?.state==="stopping"?"cancel":operation.controlRequest||this.active.get(ref.ownerId)?.intent||null;}
  executionActivityReadonly(){
    const owners=new Map(),rank={running:1,pausing:2};
    for(const entry of this.active.values()){
      const ref=entry.ref;if(entry.localStopped!==false||entry.modelPending>0||!ref?.projectId||!ref.nativeRef?.taskId||ref.nativeRef.operationId!==ref.ownerId)continue;
      const status=entry.controller.signal.aborted||entry.intent?'pausing':'running',key=JSON.stringify([ref.projectId,ref.ownerId]),row={projectId:ref.projectId,ownerType:'project-content',ownerId:ref.ownerId,status};
      if(!owners.has(key)||rank[status]>rank[owners.get(key).status])owners.set(key,row);
    }return [...owners.values()];
  }
  async observeModel(ref,operation){const entry=this.active.get(ref.ownerId);if(entry)entry.modelPending=(entry.modelPending||0)+1;try{return await operation();}finally{if(entry)entry.modelPending--;}}
  send(request){return this.observeModel(request.ref,()=>this.transport.send(request));}
  recover(ref,...args){return this.observeModel(ref,()=>this.transport.recover(ref,...args));}
  async lease(ref,binding,{stopped=false}={}) {
    let lease=this.coordinator.resources.activeForProject(ref.projectId).find(value=>value.ownerType===ref.ownerType&&value.ownerId===ref.ownerId);
    invariant(lease,"CYCLE_LEASE_REQUIRED","Native discussion must retain its full-cycle resource owner.");
    if(stopped && (lease.requiresReconciliation || lease.outcome==="unconfirmed"))lease=await this.coordinator.resources.reconcileOwner({leaseId:lease.leaseId,generation:lease.generation,projectId:ref.projectId,ownerType:ref.ownerType,ownerId:ref.ownerId});
    return this.receipts.ownership(ref,binding,lease);
  }
  async update(ref,change,{stopped=false}={}) {
    const saved=await this.adapter.read(ref,{verifyRuntime:false}),lease=await this.lease(ref,saved.binding,{stopped});
    return this.adapter.service.store.withProject(ref.projectId,async records=>{
      this.receipts.ownership(ref,saved.binding,lease);const operation=await records.read("operations",ref.ownerId);
      if(operation.resultRef)return operation;
      return records.save("operations",operation.id,change(recordData(operation)),operation.revision);
    });
  }
  start({ref},permit){return this.launch(ref,permit);}
  launch(ref,permit) {
    const prior=this.active.get(ref.ownerId);if(prior)return prior.pending;
    const entry={ref,controller:new AbortController(),localStopped:false,intent:null};this.active.set(ref.ownerId,entry);
    const abort=()=>entry.controller.abort(permit.signal?.reason);if(permit.signal?.aborted)abort();else permit.signal?.addEventListener("abort",abort,{once:true});
    entry.pending=require('./metadata-access').withMetadataExecution(()=>this.work(ref,permit,entry)).finally(async()=>{
      permit.signal?.removeEventListener("abort",abort);if(this.active.get(ref.ownerId)===entry)this.active.delete(ref.ownerId);
      const job=this.job(ref);if(job)try{await this.coordinator.refresh(job.jobId);}catch(error){notifyObservers(this.coordinator,"diagnostic",{projectId:ref.projectId,code:error.code||"CONTENT_RECONCILIATION_FAILED",message:String(error.message)});}
      this.adapter?.notifyExecution?.(ref);this.adapter?.scheduleGeneralContinuation?.(ref);
      this.coordinator.wake();
    });return entry.pending;
  }
  async quiescent(ref) {
    // Pure effect observation never requests another terminal checkpoint
    // writer. Live transport/Stop still publish their original native proof.
    return require('./metadata-access').withMetadataObservation(async()=>{
      const parent=await this.parentQuiescent(ref),{operation}=await this.adapter.read(ref,{verifyRuntime:false});
      if(this.receiveResults.isPublishing(ref))return {effectStopped:false,effectActive:true,resumeSafe:false,cycleTerminal:false};
      return isApplicationOperation(operation)&&this.applicationEffects?this.applicationEffects.combine(ref,parent):parent;
    });
  }
  async parentQuiescent(ref) {
    if(this.receiveResults.isPublishing(ref))return {effectStopped:false,effectActive:true,resumeSafe:false,cycleTerminal:false};
    if(this.active.has(ref.ownerId)&&!this.active.get(ref.ownerId).localStopped)return {effectStopped:false,effectActive:true,resumeSafe:false,cycleTerminal:false};
    const {operation,binding}=await this.adapter.read(ref,{verifyRuntime:false});
    if(isApplicationOperation(operation)){
      const pending=this.admission.snapshot().requests.filter(request=>request.projectId===ref.projectId&&request.resourceParent?.parentOwnerType===ref.ownerType&&request.resourceParent?.parentOwnerId===ref.ownerId&&!['completed','error','stopped','paused'].includes(request.status));
      // A borrowed child/reviewer grant that is still running or queued is
      // active local work, not an unknown outcome. Calling it unknown would
      // fence the very parent grant its native onStarting is about to validate.
      // Actual unconfirmed/unsupported broker states remain unknown and held.
      // The exact restored reviewer also needs to reach the existing durable
      // pre-start reconciliation below. It proves local stop, both dispatch
      // barriers, broker identity and the original parent before settling.
      // Other pending owners or uncertain thread creation remain held.
      if(pending.length){const turn=operation.turn,unknown=pending.some(request=>!['running','pausing','queued-capacity','queued-resource'].includes(request.status)),exactUnconfirmedReviewer=turn?.admissionRef&&(turn.startRequested||turn.threadId&&!turn.turnId)&&pending.every(request=>request.status==='unconfirmed'&&request.leaseId===turn.admissionRef.leaseId);if(!exactUnconfirmedReviewer)return {effectStopped:false,effectActive:!unknown,unknown,resumeSafe:false,cycleTerminal:false};}
    }
    if(!operation.turn) {
      if(isApplicationOperation(operation))return {effectStopped:true,effectActive:false,resumeSafe:true,notStarted:operation.executionStarted!==true&&!operation.handoffs?.length,cycleTerminal:false};
      if(['import','receive'].includes(operation.type)){
        // Pure host IO has no provider turn. A drained copy is stopped, but
        // executionStarted/captures cannot be relabelled as never started.
        const pending=this.admission.snapshot().requests.some(value=>value.projectId===ref.projectId&&value.resourceParent?.parentOwnerType===ref.ownerType&&value.resourceParent?.parentOwnerId===ref.ownerId&&['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(value.status));
        return pending?{effectStopped:false,effectActive:false,unknown:true,resumeSafe:false,cycleTerminal:false}:{effectStopped:true,effectActive:false,hostIOStopped:true,resumeSafe:true,notStarted:operation.executionStarted!==true&&!operation.importCaptureRefs?.length&&!operation.importedItems?.length&&!operation.receivedItems?.length,cycleTerminal:false};
      }
      // begin() is durable before any admitted model/RPC. Combine that causal
      // barrier with a stopped local owner and no admitted request, never just
      // an absent artifact or an idle/empty remote thread.
      const request=this.admission.snapshot().requests.some(value=>value.projectId===ref.projectId&&value.requiresModel&&value.resourceParent?.parentOwnerType===ref.ownerType&&value.resourceParent?.parentOwnerId===ref.ownerId);
      return request?{effectStopped:false,effectActive:false,unknown:true,resumeSafe:false,cycleTerminal:false}:{effectStopped:true,effectActive:false,resumeSafe:true,notStarted:true,cycleTerminal:false};
    }
    const turn=operation.turn;
    if(!turn.receiptRef && turn.admissionRef && turn.threadId && !turn.startRequested && !turn.turnId) {
      try {
        const lease=await this.lease(ref,binding,{stopped:true});
        await this.receipts.finishBeforeTurnStart(ref,turn.id,lease,{confirmLocalStopped:()=>!this.active.has(ref.ownerId)||this.active.get(ref.ownerId).localStopped===true});
      } catch(error) {if(error.code!=="CONTENT_NATIVE_NOT_DISPATCHED_REQUIRED")throw error;}
    }
    if(!turn.receiptRef && turn.admissionRef && !turn.threadId && !turn.threadCreating && !turn.startRequested && !turn.turnId) {
      try {
        const lease=await this.lease(ref,binding,{stopped:true});
        await this.receipts.finishBeforeThreadCreation(ref,turn.id,lease,{confirmLocalStopped:()=>!this.active.has(ref.ownerId)||this.active.get(ref.ownerId).localStopped===true});
      } catch(error) {if(error.code!=="CONTENT_NATIVE_NOT_DISPATCHED_REQUIRED")throw error;}
    }
    if(!turn.receiptRef && !turn.admissionRef && !turn.threadCreating && !turn.startRequested && !turn.turnId) {
      try {
        const lease=await this.lease(ref,binding,{stopped:true});
        await this.receipts.settleUnselectedAdmission(ref,turn.id,lease,{confirmLocalStopped:()=>!this.active.has(ref.ownerId)||this.active.get(ref.ownerId).localStopped===true});
        await this.receipts.finishBeforeAdmission(ref,turn.id,lease,{confirmLocalStopped:()=>!this.active.has(ref.ownerId)||this.active.get(ref.ownerId).localStopped===true});
      } catch(error) {if(error.code!=="CONTENT_NATIVE_NOT_DISPATCHED_REQUIRED")throw error;}
    }
    return this.effects.observeTurn(ref);
  }
  async settleControl(ref,action) {
    const proof=await this.quiescent(ref);if(!proof.effectStopped)return proof;
    let saved=await this.adapter.read(ref,{verifyRuntime:false});await this.lease(ref,saved.binding,{stopped:true});
    if(saved.operation.turn)await this.recover(ref,saved.operation.turn.id);
    const settled=await this.update(ref,data=>({...data,controlRequest:data.controlRequest==="cancel"||this.action(ref,data)==="cancel"?"cancel":action,status:"paused"}),{stopped:true});
    // A late stop acknowledgement cannot downgrade an already requested cancel.
    if(settled.resultRef)return (await this.resultFor(ref)).observe(ref);
    if(action!=="cancel"&&settled.controlRequest==="cancel")return {...proof,resumeRequired:false};
    if(action==="cancel") {
      saved=await this.adapter.read(ref,{verifyRuntime:false});const lease=await this.lease(ref,saved.binding);
      const results=await this.resultFor(ref);await results.publish(ref,{state:"cancelled",lease,notStarted:!saved.operation.turn,...(saved.operation.type==="receive"?{items:saved.operation.receivedItems||[]}:saved.operation.type==="import"?{items:saved.operation.importedItems||[]}:{})});return results.observe(ref);
    }
    return {...proof,resumeRequired:false};
  }
  async work(ref,permit,entry) {
    try {
      await this.adapter.recordExecutionStarted?.(ref);
      let saved=await this.adapter.read(ref);const results=await this.resultFor(ref),evaluation=saved.operation.type==="evaluate",discovery=saved.operation.type==="discover",analysis=discovery||evaluation,publication=evaluation?this.evaluationPublication:this.publication;
      const committed=await results.read(ref,isApplicationOperation(saved.operation)?{checkLocalStopped:false}:{});
      if(committed){if(["import","receive","apply","prepare-and-apply"].includes(saved.operation.type))entry.localStopped=true;await results.publish(ref,{state:committed.state,lease:await this.lease(ref,saved.binding)});return;}
      if(isApplicationOperation(saved.operation)){await this.workApplication(ref,permit,entry);return;}
      if(saved.operation.type==='prepare-and-apply'){await this.workPaired(ref,permit,entry);return;}
      if(saved.operation.type==="receive"){await this.workReceive(ref,permit,entry);return;}
      if(saved.operation.type==="import"){await this.workImport(ref,permit,entry);return;}
      if(saved.operation.type==="prepare"){await this.workPreparation(ref,permit,entry);return;}
      const check=async(requiresModel=true)=>{saved=await this.adapter.read(ref);invariant(!entry.controller.signal.aborted&&!this.action(ref,saved.operation),"OPERATION_STOPPED","Native discussion was paused or cancelled.");permit.validate(saved.binding.claims,{requiresModel});};
      // A committed historical catalog is recovered before source capture or
      // any new model invocation. Later source edits cannot replace that proof.
      if(analysis&&await publication.read(ref)){await check(false);await results.publish(ref,{state:"completed",lease:await this.lease(ref,saved.binding)});return;}
      const role=analysis?"analyst":require("./discussion-role").discussionRole(saved.input.request.payload);
      let receipt=saved.operation.turn?.receiptRef||saved.operation.turn?.startRequested||saved.operation.turn?.threadCreating?await this.recover(ref,saved.operation.turn.id):null;
      await check(!(receipt?.native.status==="completed"&&receipt.result?.structuredOutput?.outcome==="complete"));
      const cache=analysis?await this.analysisCache.ensure(ref,permit,{signal:entry.controller.signal}):await this.cache.ensure(ref,permit);
      let previousContinue=null;
      for(;;) {
        const complete=receipt?.native.status==="completed" && require("./discussion-role").discussionComplete(role,receipt.result?.structuredOutput);
        await check(!complete);
        if(complete) {
          permit.validate(saved.binding.claims,{requiresModel:false});
          if(analysis)await publication.publish(ref,cache,permit,{signal:entry.controller.signal});
          await check(false);await results.publish(ref,{state:"completed",lease:await this.lease(ref,saved.binding)});return;
        }
        if(receipt?.native.status==="completed") {
          invariant(receipt.result?.structuredOutput?.outcome==="continue","CONTENT_WORKER_RESULT_INVALID","Native discussion must return the worker complete/continue contract.");
          const progress=fingerprint({response:receipt.result.response||"",output:receipt.result.structuredOutput});
          invariant(progress!==previousContinue,"CONTENT_DISCUSSION_NO_PROGRESS","The worker repeated the same unfinished answer; preserve it without dispatching another identical continuation.");previousContinue=progress;
        }
        const first=!receipt||receipt.native.status==="not-started",afterTurnId=receipt?.id||saved.operation.turn?.afterTurnId||null;
        const makeMessage=async({pin}={})=>{
          if(evaluation)return require("./evaluation-request").evaluationMessage(saved,cache,{first,pin});
          if(discovery)return require("./discovery-message").discoveryMessage(saved,cache,{first,pin});
          return require("./discussion-message").discussionMessage(saved,cache,{first,role,pin});
        };
        receipt=await this.send({ref,role,permit,signal:entry.controller.signal,afterTurnId,makeMessage,...(analysis?{prepared:cache}:{})});
      }
    } catch(error) {
      entry.localStopped=true;
      const saved=await this.adapter.read(ref,{verifyRuntime:false}),action=this.action(ref,saved.operation)||(entry.controller.signal.aborted?"pause":null);
      if(action){await this.settleControl(ref,action);return;}
        await this.update(ref,data=>({...data,status:error.nativeEffectUnknown===true?"unknown":isProviderAccessFailure(error)||error.code==="PROVIDER_ACCESS_BLOCKED"?"waiting":"paused",lastError:{code:error.code||"CONTENT_NATIVE_FAILED",message:String(error.message)+(error.cause?` Native cause ${String(error.cause.code||'').slice(0,80)}: ${String(error.cause.message||'').slice(0,1200)}`:'')}}));
    }
  }
  async workPaired(ref,permit,entry){
    const saved=await this.adapter.read(ref);
    if(!saved.operation.preparationBoundaryRef){await this.workPreparation(ref,permit,entry);return;}
    await this.pairedBoundary.read(ref,{required:true});
    if(saved.operation.pairedAcceptanceRef){await this.pairedApplicationInput.publish(ref,{permit,signal:entry.controller.signal});await this.workApplication(ref,permit,entry);return;}
    invariant(!entry.controller.signal.aborted&&!this.action(ref,saved.operation),'OPERATION_STOPPED','Full cycle was stopped before awaiting acceptance.');permit.validate(saved.binding.claims,{requiresModel:false});
    await this.update(ref,data=>{invariant(!data.controlRequest&&!data.applicationInputRef,'CONTENT_CONTROL_PENDING','Acceptance wait cannot replace a requested stop.');return {...data,status:'paused'};});entry.localStopped=true;
  }
  async workApplication(ref,permit,entry){
    const {handoff,children,snapshots,reviews,wakeNative}=this.application,signal=entry.controller.signal;
    let saved=await this.adapter.read(ref);
    const check=async(requiresModel=false)=>{saved=await this.adapter.read(ref);invariant(!signal.aborted&&!this.action(ref,saved.operation),'OPERATION_STOPPED','Application was paused or cancelled.');permit.validate(saved.binding.claims,{requiresModel});};
    await check();
    if(!saved.operation.handoffs?.length){const linked=await handoff.ensure({ref,permit,signal});await check();await wakeNative(ref.projectId,linked.run.runId);entry.localStopped=true;return;}
    // The native scheduler owns its whole child. Its settled callback wakes
    // this parent through the existing common queue, without a polling loop.
    const latest=saved.operation.handoffs.at(-1),links=handoff.workflowLinks;
    if(!latest.native){const linked=latest.correctionReviewRef?await handoff.ensureCorrection({ref,permit,signal,reviewRef:latest.correctionReviewRef}):await handoff.ensure({ref,permit,signal});await check();await wakeNative(ref.projectId,linked.run.runId);entry.localStopped=true;return;}
    const run=await links.readRun(ref.projectId,latest.native.runId);invariant(run,'CONTENT_PARENT_UNCONFIRMED','Missing bound native child cannot be relaunched as new work.');await links.resolveRunParent(run);await check();
    const proof=await children.observe(ref);
    invariant(!proof.unknown,'CONTENT_NATIVE_UNCONFIRMED','Native application effects need reconciliation before parent continuation.');
    if(run.status!=='COMPLETED'||!proof.nativeChildrenTerminal){
      invariant(run.status!=='STOPPED','CONTENT_APPLICATION_CHILD_STOPPED','Native child was stopped; retain partial source and parent until explicit cancellation or recovery.');
      if(['RUNNING','WAITING'].includes(run.status))await wakeNative(ref.projectId,run.runId);
      entry.localStopped=true;return;
    }
    let prepared=await snapshots.publish(ref,{permit,signal});await check();
    let receipt=null,currentTurn=saved.operation.turn;
    if(currentTurn?.receiptRef||currentTurn?.startRequested||currentTurn?.threadCreating)receipt=await this.recover(ref,currentTurn.id);
    // Old review is historical correction input. It must never be reused as
    // the successful review of the new native candidate.
    if(receipt&&fingerprint(receipt.reviewInputRef||null)!==fingerprint(prepared.link)){invariant(currentTurn?.receiptRef,'CONTENT_NATIVE_UNCONFIRMED','Prior independent review must stop before a new candidate review.');receipt=null;}
    if(receipt?.native.status==='completed'){
      const review=await reviews.publish(ref,{permit,signal});await check();
      if(review.value.verdict==='pass'){entry.localStopped=true;await this.applicationResults.publish(ref,{state:'completed',lease:await this.lease(ref,saved.binding)});return;}
      if(review.value.mechanicalIssues.some(issue=>issue.code==='CONTENT_ACTUAL_DISPLAY_UNVERIFIED')){
        invariant(snapshots.inspectionAvailable&&snapshots.documentInspectionAvailable,'CONTENT_ACTUAL_DISPLAY_UNVERIFIED','Mandatory display inspection has no confirmed evidence; model pass cannot replace it.');
        // Resume the same read-only reviewer/candidate through its native
        // continuation. Missing evidence is not permission to reapply bytes.
        // At most one follow-up per existing runner invocation; the check
        // after send still retains the whole hold if evidence is unavailable.
        receipt=null;
      }else{const linked=await handoff.ensureCorrection({ref,permit,signal,reviewRef:review.link});await check();await wakeNative(ref.projectId,linked.run.runId);entry.localStopped=true;return;}
    }
    await check(true);const afterTurnId=currentTurn?.receiptRef?currentTurn.id:currentTurn?.afterTurnId||null;
    const {applicationReviewMessage}=require('./application-review-message');
    await this.send({ref,role:'implementation-reviewer',permit,signal,prepared,afterTurnId,
      makeMessage:async({pin}={})=>applicationReviewMessage(prepared,{documentInspectionAvailable:snapshots.documentInspectionAvailable,pin})});
    await check();const review=await reviews.publish(ref,{permit,signal});await check();
    if(review.value.verdict==='pass'){entry.localStopped=true;await this.applicationResults.publish(ref,{state:'completed',lease:await this.lease(ref,saved.binding)});return;}
    invariant(!review.value.mechanicalIssues.some(issue=>issue.code==='CONTENT_ACTUAL_DISPLAY_UNVERIFIED'),'CONTENT_ACTUAL_DISPLAY_UNVERIFIED','Mandatory display inspection has no connected evidence handler.');
    const linked=await handoff.ensureCorrection({ref,permit,signal,reviewRef:review.link});await check();await wakeNative(ref.projectId,linked.run.runId);entry.localStopped=true;
  }
  async workSearch(ref,permit,entry){
    const {readDecisionChain}=require('./receiving-plan'),{prepareSearchContext,searchMessage}=require('./search-context');
    let saved=await this.adapter.read(ref),receipt=null,previousContinue=null;
    const check=async(requiresModel=false)=>{saved=await this.adapter.read(ref);invariant(!entry.controller.signal.aborted&&!this.action(ref,saved.operation),'OPERATION_STOPPED','Search was paused or cancelled.');permit.validate(saved.binding.claims,{requiresModel});};
    if(saved.operation.turn?.receiptRef||saved.operation.turn?.startRequested||saved.operation.turn?.threadCreating)receipt=await this.recover(ref,saved.operation.turn.id);
    for(;;){
      await check();let decision=await readDecisionChain(this.adapter.service.store,ref,saved);
      if(decision?.outcome==='complete')return;
      if(receipt?.native.status==='completed'){
        if(decision?.invocationId!==saved.operation.turn.id){
          const turn=saved.operation.turn,nativeTurn=await this.transport.chatService.readContentSearchTurn({threadId:turn.threadId,turnId:turn.turnId,projectRoot:saved.binding.sourceRoot,ownerOptions:{ownerKind:'project-content',ownerId:`${ref.projectId}:${ref.nativeRef.taskId}`,taskId:ref.nativeRef.taskId,role:'analyst'}});
          await check();const registry=new(require('./search-choice-registry').ContentSearchChoiceRegistry)({adapter:this.adapter,ref,permit,validateCall:async()=>{throw Error('Readonly choice inspection cannot invoke a model tool.');}}),choices=await registry.readChoices(saved.operation);
          decision=(await this.searchDecisions.publish(ref,{permit,nativeTurn,choices,signal:entry.controller.signal})).decision;await check();
        }
        if(decision.outcome==='complete')return;
        // Different summaries cannot turn an unregistered resource into
        // progress. Only a new native-confirmed selection advances intake.
        const progress=fingerprint(decision.selections.map(s=>s.searchIndex+':'+s.url));
        invariant(progress!==previousContinue,'CONTENT_DISCUSSION_NO_PROGRESS','Search repeated the same unfinished work; retain it without another identical model turn.');previousContinue=progress;
      }
      await check(true);const prepared=await prepareSearchContext(this.adapter.service.store,ref,saved),first=!receipt||receipt.native.status==='not-started',afterTurnId=receipt?.id||saved.operation.turn?.afterTurnId||null;
      receipt=await this.send({ref,role:'analyst',permit,signal:entry.controller.signal,afterTurnId,prepared,makeMessage:async({pin}={})=>searchMessage(prepared,{first,pin})});
    }
  }
  async workReceive(ref,permit,entry){
    let saved=await this.adapter.read(ref);if(require('./receiving-plan').isSearchReceiving(saved.input.receiving)){await this.workSearch(ref,permit,entry);saved=await this.adapter.read(ref);}const {receiving}=await require('./receiving-plan').readReceivingPlan(this.adapter.service.store,ref,saved);const Cache=receiving.method==='link'?require('./received-link-cache').ContentReceivedLinkCache:require('./received-file-cache').ContentReceivedFileCache,cache=new Cache({adapter:this.adapter,ref}),items=[];
    const check=()=>{invariant(!entry.controller.signal.aborted&&!this.action(ref,saved.operation),'OPERATION_STOPPED','Receive was paused or cancelled.');permit.validate(saved.binding.claims,{requiresModel:false});};
    try{for(const [index]of receiving.items.entries()){check();saved=await this.adapter.read(ref);check();const item=await cache.receive(index,{permit,signal:entry.controller.signal});check();items.push(item);await this.update(ref,data=>{const old=data.receivedItems||[];invariant(old.length<=receiving.items.length&&(!old[index]||fingerprint(old[index])===fingerprint(item)),'CONTENT_RECEIVE_RESULT_CHANGED','Receive replay changed an already recorded item.');return {...data,receivedItems:old[index]?old:[...items]};});}check();await cache.waitForIdle();entry.localStopped=true;await this.receiveResults.publish(ref,{state:'completed',items,lease:await this.lease(ref,saved.binding),signal:entry.controller.signal});}finally{await cache.waitForIdle();}
  }
  async workImport(ref,permit,entry){
    const {AtomicJsonStore}=require("../multi-project/atomic-json-store"),{physicalPath}=require("../multi-project/model-source-permissions");
    const store=this.adapter.service.store;let saved=await this.adapter.read(ref),files=require("./import-request").importRequest(saved.input.request.payload).files;
    const check=()=>{invariant(!entry.controller.signal.aborted&&!this.action(ref,saved.operation),"OPERATION_STOPPED","Import was paused or cancelled.");return permit.validate(saved.binding.claims,{requiresModel:false});};
    const validate=claims=>{check();return permit.validate(claims,{requiresModel:false});};
    const items=[];
    for(const [index,file]of files.entries()){
      check();saved=await this.adapter.read(ref);check();
      const fileId=`import-capture-${index}`,json=new AtomicJsonStore({filePath:await store.operationArtifactPath(ref.projectId,ref.ownerId,fileId)});let capture=await json.read(null),linked=saved.operation.importCaptureRefs?.[index];
      if(linked)invariant(linked.fileId===fileId&&capture&&linked.hash===fingerprint(capture),"CONTENT_IMPORT_CAPTURE_CHANGED","Saved import capture lost its exact native ACK link.");
      if(!capture){invariant(!linked,"CONTENT_IMPORT_CAPTURE_CHANGED","Linked capture is missing.");capture=await this.importCache.capture({projectId:ref.projectId,operationId:ref.ownerId,sourcePath:file.sourcePath,validate,signal:entry.controller.signal});check();await json.write(capture);}
      await this.importCache.assertCapture(capture);
      invariant(capture.sourcePath===physicalPath(file.sourcePath)&&fingerprint(await json.read(null))===fingerprint(capture),"CONTENT_IMPORT_CAPTURE_CHANGED","Material capture no longer matches its selected file.");check();
      if(!linked)await this.update(ref,data=>{const refs=data.importCaptureRefs||[];invariant(refs.length===index,"CONTENT_IMPORT_CAPTURE_CHANGED","Material capture order changed.");return {...data,importCaptureRefs:[...refs,{fileId,hash:fingerprint(capture)}]};});
      const asset=await this.importCache.ensure(capture,{validate,signal:entry.controller.signal});check();
      const item={index,origin:"user",file,capture,asset};items.push(item);
      await this.update(ref,data=>{const old=data.importedItems||[];invariant(old.length<=files.length&&(!old[index]||fingerprint(old[index])===fingerprint(item)),"CONTENT_IMPORT_CAPTURE_CHANGED","Verified copy order or identity changed.");return {...data,importedItems:old[index]?old:[...items]};});
    }
    check();entry.localStopped=true;await this.importResults.publish(ref,{state:"completed",items,lease:await this.lease(ref,saved.binding)});
  }
  async workPreparation(ref,permit,entry){
    let saved=await this.adapter.read(ref),cache=null,receipt=null;const progressSeen=new Set();
    const plan=saved.input.preparation;invariant(plan?.schemaVersion==="ContentPreparationInput.v1"&&plan.jobs.length>0,"CONTENT_PREPARATION_EMPTY","No assigned preparation work was captured; an empty request is not successful content creation.");
    require('./preparation-capability').assertPreparationInput(saved.input);
    const nextReview=async()=>{if(plan.fixMode!=='immediate'||plan.jobs.length===1)return null;const completed=await this.materialReviews.completedJobs(ref,{permit,signal:entry.controller.signal}),next=plan.jobs.find(job=>!completed.has(job.id));return next?[next.id]:null;};
    const check=async requiresModel=>{saved=await this.adapter.read(ref);invariant(!entry.controller.signal.aborted&&!this.action(ref,saved.operation),"OPERATION_STOPPED","Preparation was paused or cancelled.");permit.validate(saved.binding.claims,{requiresModel});};
    if(saved.operation.turn?.receiptRef||saved.operation.turn?.startRequested||saved.operation.turn?.threadCreating)receipt=await this.recover(ref,saved.operation.turn.id);
    for(;;){
      await check(false);let role="editor",prepared=null,correction=null,missingAssignedJobs=null;
      if(receipt?.role==="material-reviewer"&&receipt.native.status!=="completed"){role="material-reviewer";prepared=await this.preparationSnapshots.read(ref,{required:true,permit,signal:entry.controller.signal});}
      if(receipt?.native.status==="completed"&&receipt.role==="material-reviewer"){
        const review=await this.materialReviews.publish(ref,permit);
        if(review.value.verdict==="pass"){
          if(review.value.reviewedJobIds.length===plan.jobs.length){await check(false);if(saved.operation.type==='prepare-and-apply'){await this.pairedBoundary.publish(ref,{permit,signal:entry.controller.signal});await this.workPaired(ref,permit,entry);}else await this.preparationResults.publish(ref,{state:"completed",lease:await this.lease(ref,saved.binding)});return;}
          await check(false);cache=cache||await this.analysisCache.ensure(ref,permit,{signal:entry.controller.signal});prepared=await this.preparationSnapshots.publish(ref,cache,permit,{signal:entry.controller.signal,jobIds:await nextReview()});role='material-reviewer';
        }else correction={issues:review.value.issues,reviewedJobIds:review.value.reviewedJobIds,previousPreparedRefs:review.value.preparedRefs,reviewInputRef:review.value.reviewInputRef};
      }
      if(receipt?.native.status==="completed"&&receipt.role==="editor"){
        invariant(["complete","continue"].includes(receipt.result?.structuredOutput?.outcome),"CONTENT_WORKER_RESULT_INVALID","Editor uses its simple complete/continue contract.");
        const missing=plan.jobs.filter(job=>!saved.operation.preparedRefs?.some(link=>link.jobId===job.id)).map(job=>job.id);
        if(receipt.result.structuredOutput.outcome==="complete"&&!missing.length){
          await check(false);cache=cache||await this.analysisCache.ensure(ref,permit,{signal:entry.controller.signal});prepared=await this.preparationSnapshots.publish(ref,cache,permit,{signal:entry.controller.signal,jobIds:await nextReview()});role="material-reviewer";
        }else if(receipt.result.structuredOutput.outcome==="complete")missingAssignedJobs=missing;
      }
      if(receipt?.native.status==="completed"){
        const progress=fingerprint({role:receipt.role,outcome:receipt.result?.structuredOutput?.outcome||null,correction:correction?.issues||null,reviewJobs:prepared?.value?.reviewJobIds||null,prepared:(saved.operation.preparedRefs||[]).map(link=>({jobId:link.jobId,contentHash:link.contentHash,...(plan.jobs.find(job=>job.id===link.jobId)?.destination?.type==="image"?{artifactHash:link.hash}:{})}))});
        invariant(!progressSeen.has(progress),"CONTENT_PREPARATION_NO_PROGRESS","The same unfinished work repeated without prepared-material progress; preserve it instead of starting an identical loop.");progressSeen.add(progress);
      }
      if(role==="editor"){
        await check(true);cache=cache||await this.analysisCache.ensure(ref,permit,{signal:entry.controller.signal});prepared=cache;
        if(!correction){const prior=await this.materialReviews.readLatest(ref);if(prior?.value.verdict==="revise")correction={issues:prior.value.issues,previousPreparedRefs:prior.value.preparedRefs,reviewInputRef:prior.value.reviewInputRef};}
      }
      await check(true);const first=!receipt||receipt.role!==role||receipt.native.status==="not-started",afterTurnId=receipt?.id||saved.operation.turn?.afterTurnId||null;
      receipt=await this.send({ref,role,permit,signal:entry.controller.signal,afterTurnId,prepared,makeMessage:async({pin}={})=>{
        const selection=pin?.preparationInstructions;
        const language=selection?require('./preparation-language').resolvePreparationLanguage(selection,pin.localization?.locale,role):{};
        if(missingAssignedJobs)return (language.stage||'')+require('./preparation-editor-language').missingPreparationMessage(missingAssignedJobs,language.editorInstructions);
        return require('./preparation-message').preparationMessage(saved,prepared,{first,role,correction,...language});
      }});
    }
  }
  control({ref},command,permit) {
    if(this.controls.has(ref.ownerId))return this.controls.get(ref.ownerId).catch(()=>{}).then(()=>this.control({ref},command,permit));
    const pending=this.controlNative(ref,command,permit).finally(()=>{if(this.controls.get(ref.ownerId)===pending)this.controls.delete(ref.ownerId);this.adapter.notifyExecution?.(ref);this.adapter.scheduleGeneralContinuation?.(ref);this.coordinator.wake();});this.controls.set(ref.ownerId,pending);return pending;
  }
  async interruptGeneral(ref,captured){
    const saved=await this.adapter.read(ref,{verifyRuntime:false});invariant(saved.operation.inputHash===captured.inputHash&&saved.operation.taskId===captured.taskId,'TARGET_MISMATCH','Content interrupt belongs to another native cycle.');if(saved.operation.resultRef)return;invariant(saved.operation.executionStopProofRequired===true,'CONTENT_NATIVE_STOP_REQUIRED','Content interrupt requires its retained stop fence.');
    const entry=this.active.get(ref.ownerId);if(entry)entry.controller.abort('pause');
    if(isApplicationOperation(saved.operation))await this.application.children.control(ref,{action:'pause',scope:'parent',interruptHeld:true});
    if(saved.operation.turn)await this.effects.requestStop(ref);return this.settleControl(ref,'pause');
  }
  async controlNative(ref,{action},permit) {
    let saved=await this.adapter.read(ref,{verifyRuntime:action==="resume"});
    if(saved.operation.resultRef){await (await this.resultFor(ref)).read(ref,{required:true});return;}
    if(action==="resume") {
      invariant(!saved.operation.executionStopProofRequired,'CONTENT_NATIVE_STOP_REQUIRED','General Content interruption still needs native proof.');
      invariant(permit&&this.action(ref,saved.operation)!=="cancel","CONTENT_CONTROL_PENDING","A cancelled discussion cannot resume.");permit.validate(saved.binding.claims,{requiresModel:saved.binding.requiresModel});
      const stopped=await this.quiescent(ref);
      if((isApplicationOperation(saved.operation)||saved.operation.generalExecutionControl?.action==='continue')&&saved.operation.status==='running'&&!saved.operation.controlRequest&&stopped.effectActive===true&&!stopped.unknown){const current=await this.adapter.read(ref);invariant(current.operation.status==='running'&&!current.operation.controlRequest&&this.action(ref,current.operation)!=='cancel','CONTENT_CONTROL_PENDING','A duplicate Resume cannot override a newly requested stop.');permit.validate(current.binding.claims,{requiresModel:current.binding.requiresModel});return {alreadyRunning:true};}
      invariant(stopped.effectStopped===true,"CONTENT_NATIVE_STOP_REQUIRED","Resume must wait for the previous native/local stop, not its interrupt ACK.");
      const active=this.active.get(ref.ownerId);if(active)await active.pending;
      permit.validate(saved.binding.claims,{requiresModel:saved.binding.requiresModel});
      await this.update(ref,data=>{const {controlRequest,lastError,...rest}=data;return {...rest,status:"running",executionStarted:true};});
      if(isApplicationOperation(saved.operation))await this.application.children.control(ref,{action:'resume',scope:'parent'});
      // Queue control must not wait for the next whole discussion/model cycle.
      void this.launch(ref,permit).catch(error=>notifyObservers(this.coordinator,"diagnostic",{projectId:ref.projectId,code:error.code||"CONTENT_RESUME_FAILED",message:String(error.message)}));return;
    }
    invariant(["pause","cancel"].includes(action),"INVALID_QUEUE_CONTROL","Unknown native discussion control.");
    action=this.action(ref,saved.operation)==="cancel"?"cancel":action;
    const entry=this.active.get(ref.ownerId);if(entry){entry.intent=action;entry.controller.abort(action);}
    try{await this.update(ref,data=>({...data,controlRequest:action}));}catch(error){if(!["RESOURCE_RECONCILIATION_REQUIRED","STALE_RESOURCE_LEASE"].includes(error.code))throw error;}
    saved=await this.adapter.read(ref,{verifyRuntime:false});
    if(isApplicationOperation(saved.operation))try{await this.application.children.control(ref,{action,scope:'parent'});}catch(error){if(!['CONTENT_NATIVE_UNCONFIRMED','NATIVE_STOP_UNCONFIRMED','CONTENT_CHILD_STOP_UNCONFIRMED'].includes(error.code))throw error;}
    if(saved.operation.turn)try{await this.effects.requestStop(ref);}catch(error){if(error.code!=="CONTENT_NATIVE_UNCONFIRMED")throw error;}
    return this.settleControl(ref,action);
  }
  async observe({ref}) {
    const final=await (await this.resultFor(ref)).observe(ref);if(final)return final;
    const proof=await this.quiescent(ref),{operation}=await this.adapter.read(ref,{verifyRuntime:false}),action=this.action(ref,operation);
    if(action==="cancel"&&proof.effectStopped&&!this.receiveResults.isPublishing(ref))return this.settleControl(ref,action);
    if(isApplicationOperation(operation)){
      const latest=operation.handoffs?.at(-1),run=latest?.native?await this.application.handoff.workflowLinks.readRun(ref.projectId,latest.native.runId):null;
      const childResume=(run?.status==='PAUSED'||require('./application-native-resume').contentNativeDispatchRetry(run))&&run.controlIntent?.source!=='USER'&&run.controlIntent?.action!=='STOP';
      const unfinishedControl=operation.controlRequest==='pause'||operation.status!=='paused'&&!operation.handoffs?.length;
      return {...proof,resumeRequired:proof.effectStopped===true&&action!=='cancel'&&(proof.nativeChildrenTerminal===true||childResume||unfinishedControl),nativeChildPaused:run?.controlIntent?.source==='USER',nativeChildRunId:run?.runId||null};
    }
    if(operation.type==='prepare-and-apply'&&operation.preparationBoundaryRef){
      await this.pairedBoundary.read(ref,{required:true});
      return {...proof,awaitingAcceptance:!operation.pairedAcceptanceRef,resumeRequired:proof.effectStopped===true&&action!=='cancel'&&Boolean(operation.pairedAcceptanceRef)};
    }
    // Manual/technical scope flags remain solely in the common queue. A native
    // pause can request continuation once stopped; its queue gate still blocks
    // every separately paused scope and an unfinished stop never reaches here.
    return {...proof,resumeRequired:proof.effectStopped===true && (operation.status!=="paused"||operation.controlRequest==="pause") && action!=="cancel"};
  }
}
module.exports={ContentDiscussionRunner};
