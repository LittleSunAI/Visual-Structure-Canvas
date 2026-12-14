"use strict";

const {randomUUID} = require("node:crypto");
const {AsyncLocalStorage}=require("node:async_hooks");
const {ProjectContentStore} = require("./store");
const {ProjectContentService} = require("./service");
const {ContentQueueAdapter, contentReference} = require("./queue-adapter");
const {ContentCommandBoundary} = require("./command-boundary");
const {createContentStorageProvider} = require("./storage-root");
const {contentSaveAdmission, contentCaptureClaims} = require("./metadata-admission");
const {registerProjectContentIpc} = require("../ipc/project-content");
const {ContentMetadataCommands} = require("./metadata-commands");
const {invariant} = require("../multi-project/errors");
const {operationIdFor,recordPath} = require("./contracts");
const {physicalPath} = require("../multi-project/model-source-permissions");
const {notifyObservers} = require("../multi-project/notify-observers");
const {ContentWorkflowLinks} = require("./workflow-links");
const {ContentMaterialReader} = require("./material-reader");
const {ContentConversations} = require("./conversations");
const {ContentPromptPins} = require("./prompt-pins");
const {ContentMetadataAccess} = require("./metadata-access");
const {captureRoleAssignments} = require("./role-assignments");

function installContentRuntime({ipcMain, userDataRoot, contextForProject, getContext, coordinator, adapters, admission, ownerBindings, runner = null, previewFile = null, promptStore = null, selectRoleProfiles = null, getInstructionLocale = () => "ru", sendEvent = () => {}}) {
  const provider = createContentStorageProvider({userDataRoot, contextForProject});
  const store = new ProjectContentStore(provider),captureScope=new AsyncLocalStorage();
  const service = new ProjectContentService({store,assertCaptureRead:(projectId,kind,id)=>{
    const lease=captureScope.getStore()?.lease;
    invariant(lease?.projectId===projectId,"CONTENT_METADATA_SCOPE_REQUIRED","Native capture read needs its addressed metadata grant.");
    const current=admission.validateLease(lease.leaseId,{projectId,ownerType:lease.ownerType,ownerId:lease.ownerId}),root=physicalPath(recordPath(provider.rootForProject(projectId),kind,id));
    invariant(current.requiresModel===false&&current.resourceClaims.some(claim=>claim.resourceRoot===root&&claim.domain==="documents"&&claim.namespace==="project-content-documents"&&claim.confidence==="exact"),"CONTENT_METADATA_SCOPE_REQUIRED","Changed catalog/instruction address is outside the captured native read claims.");
  },assertCaptureArtifactRead:(projectId,operationId)=>{
    const lease=captureScope.getStore()?.lease;invariant(lease?.projectId===projectId,'CONTENT_METADATA_SCOPE_REQUIRED','Imported proof capture requires its addressed admission.');
    const checked=admission.validateLease(lease.leaseId,{projectId,ownerType:lease.ownerType,ownerId:lease.ownerId}),root=physicalPath(require('node:path').join(provider.rootForProject(projectId),'artifacts','operations',operationId));
    invariant(checked.requiresModel===false&&checked.resourceClaims.some(claim=>claim.resourceRoot===root&&claim.domain==='documents'&&claim.namespace==='project-content-artifacts'&&claim.confidence==='exact'),'CONTENT_METADATA_SCOPE_REQUIRED','Imported proof is outside the exact capture claims.');
  }});
  const metadataAccess=new ContentMetadataAccess({admission,contextForProject});
  const conversations = new ContentConversations({store,metadataAccess}), promptPins = promptStore ? new ContentPromptPins({store,promptStore,metadataAccess}) : null;
  const registerOwner = async ref => {
    if (!ownerBindings) return;
    const runtime = await contextForProject(ref.projectId);
    await ownerBindings.resolveOrClaim({projectId: ref.projectId, contextEpoch: runtime.contextEpoch, ownerType: ref.ownerType, ownerId: ref.ownerId, target: {...ref.nativeRef}});
  };
  const adapter = new ContentQueueAdapter({service, coordinator, contextForProject, runner, registerOwner, conversations, metadataAccess, captureGrant:()=>captureScope.getStore()||null,
    captureAssignments:promptPins && selectRoleProfiles ? request=>captureRoleAssignments({
      ...request,promptPins,selectProfiles:selectRoleProfiles,locale:getInstructionLocale()
    }) : null, permitFor: ref => {
    const job = coordinator.queue.snapshot().jobs.find(value => value.projectId === ref.projectId && value.ownerType === ref.ownerType && value.ownerId === ref.ownerId && value.commandId === ref.commandId);
    return job ? {validate: (claims, options) => coordinator.validateCycle(job.jobId, claims, options)} : null;
  }});
  const boundary = new ContentCommandBoundary({adapter});
  const workflowLinks = new ContentWorkflowLinks({service, adapter, coordinator});
  const materialReader = new ContentMaterialReader({service, previewFile});
  const importedReader = new (require('./imported-material-reader').ContentImportedMaterialReader)({adapter,metadataAccess,inspectImage:bytes=>require('./native-image-inspection').inspectNativeImage(bytes,{preview:true})});
  const metadata = new ContentMetadataCommands({service, validateInstruction: (projectId, request) => {
    const runtime = getContext(); invariant(runtime?.projectId === projectId, "TARGET_MISMATCH", "Поручение относится к другому проекту.");
    return materialReader.validateInstruction(runtime, request);
  }});
  adapters.register("project-content", adapter);
  const executionProjection=new (require("./execution-projection").ContentExecutionProjection)({service,adapter,coordinator,conversations,importedReader});
  let modelExecutionContext=null;
  const saveMetadata=async(projectId,request,nativeGrant=null)=>{
    if(request.type!=='acceptance')return metadata.save(projectId,request,{assertCurrent:nativeGrant?.assertCurrent,assistantCreation:nativeGrant?.assistantCreation});
    invariant(runtime.modelBoundary?.runner.preparationResults,'CONTENT_RUNTIME_NOT_READY','Reviewed material acceptance needs the native preparation boundary.');
    const operation=await store.read(projectId,'operations',require('./contracts').safeId(request.operationId));
    invariant(operation?.taskId===request.taskId,'TARGET_MISMATCH','Acceptance belongs to another content task.');
    invariant(Object.keys(request).every(key=>['type','projectId','taskId','operationId','commandId','resultHash','jobIds'].includes(key)),'CONTENT_ACCEPTANCE_INVALID','Acceptance does not take artifact paths or altered requirements.');
    const acceptance=new (require('./prepared-acceptance').ContentPreparedAcceptance)({adapter,results:runtime.modelBoundary.runner.preparationResults,metadataAccess});
    const grant=nativeGrant||modelExecutionContext?.getStore();
    invariant(grant?.lease&&(grant.projectId===undefined||grant.projectId===projectId),'CONTENT_METADATA_SCOPE_REQUIRED','Native acceptance must borrow its exact admitted save invocation.');
    const ref=contentReference(operation),selection={commandId:request.commandId,resultHash:request.resultHash,jobIds:request.jobIds},worker=runtime.modelBoundary.runner;
    invariant(operation.type!=='prepare-and-apply'||worker.pairedAcceptance,'CONTENT_RUNTIME_NOT_READY','Full-cycle acceptance is not connected.');
    const accepted=operation.type==='prepare-and-apply'?await worker.pairedAcceptance.accept(ref,selection,{nativeGrant:grant,permit:operation.resultRef?null:worker.pairedAcceptance.nativePermit(ref)}):await acceptance.accept(ref,selection,grant);
    if(operation.type==='prepare-and-apply'){const job=worker.job(ref);if(job)await coordinator.refresh(job.jobId);coordinator.wake();}
    return {commandId:request.commandId,taskId:request.taskId,recordRef:{kind:'accepted',id:accepted.id},revision:accepted.revision,acceptedSetHash:require('./contracts').fingerprint(accepted),applied:false};
  };
  const removeExecutionEvents=registerProjectContentIpc({ipcMain, service, adapter, coordinator, getContext, materialReader, importedReader, conversations, executionProjection, saveMetadata,sendEvent,readAccepted:async(projectId,request)=>{
    const accepted=await store.read(projectId,'accepted',require('./contracts').safeId(request.acceptedSetId));invariant(accepted?.taskId===request.taskId,'TARGET_MISMATCH','Accepted set belongs to another task.');
    return new (require('./prepared-acceptance').ContentPreparedAcceptance)({adapter,results:runtime.modelBoundary?.runner.preparationResults||{},metadataAccess}).validate(accepted);
  },readNativeMessage:(projectId,request)=>{
    invariant(runtime.modelBoundary?.mailboxCommands,'CONTENT_CHANNEL_UNAVAILABLE','Native message reader is not connected.');
    return runtime.modelBoundary.mailboxCommands.inspectCommand(projectId,request);
  }, metadataFailure: (projectId,request) => metadata.settledWithoutCapture(projectId,request)});
  const pendingRecovery = new Set(), recoveries = new Map(), nativeDeliveries = new Map();
  let disposed = false;
  const runtime = {
    service, adapter, provider, boundary, workflowLinks, conversations, promptPins, executionProjection,
    activateModelBoundary({chatService,providerAccess,runtimes,context,executionContext,codeMapService=null}) {
      invariant(!disposed && !adapter.runner,"CONTENT_RUNTIME_ALREADY_CONNECTED","Native Content model boundary can only be connected once to a live runtime.");
      invariant(promptPins && chatService && providerAccess,"CONTENT_TURN_BOUNDARY_REQUIRED","Content dispatch needs native pinned instructions and provider access confirmation.");
      const {ContentRoleTurnAdapter}=require("./role-turn-adapter"),{ContentTurnReceipts}=require("./turn-receipts"),{ContentRoleTransport}=require("./role-transport"),{ContentNativeEffects}=require("./native-effects"),{ContentDiscussionCache}=require("./discussion-cache"),{ContentDiscussionRunner}=require("./discussion-runner");
      // Advisor writes only frozen-address draft metadata. Fragment wishes
      // retain their captured quote/version; preparation checks actual source
      // later. Keep the normal UI's live preview validator unchanged.
      const advisorMetadata=new ContentMetadataCommands({service});
      const turns=new ContentRoleTurnAdapter({adapter,promptPins,admission,runtimes,context,executionContext,advisorMetadata,modelCapabilities:modelId=>chatService.exactConfiguredModel?.(modelId)||null});
      const receipts=new ContentTurnReceipts({adapter,resources:coordinator.resources,admission});
      const terminalProcesses=new (require('./native-terminal-access').ContentNativeTerminalAccess)({metadataAccess,chatService});
      const transport=new ContentRoleTransport({adapter,turns,receipts,conversations,chatService,admission,providerAccess,terminalProcesses});
      const effects=new ContentNativeEffects({adapter,receipts,chatService,terminalProcesses}),cache=new ContentDiscussionCache({adapter});
      const analysisCache=codeMapService?new (require("./analysis-cache").ContentAnalysisCache)({adapter,codeMapService,validateRuntime:(_ref,binding)=>{
        const live=runtimes.get(_ref.projectId);invariant((!live.lifecycle||live.lifecycle==="open")&&physicalPath(live.sourceRoot)===binding.sourceRoot&&physicalPath(live.canvasStoreRoot)===binding.canvasRoot,"STALE_PROJECT_CONTEXT","Analysis belongs to another native project runtime.");return live;
      }}):null;
      const publication=analysisCache?new (require("./discovery-publication").ContentDiscoveryPublication)({adapter,receipts,admission,metadataAccess}):null;
      const worker=new ContentDiscussionRunner({adapter,transport,receipts,effects,cache,admission,coordinator,analysisCache,publication});
      const mailbox=new (require('./native-mailbox').ContentNativeMailbox)({adapter,chatService,workflowLinks,contextForProject,providerAccess,validateContinuation:(ref,operation,turn,originId)=>receipts.assertMailboxContinuation(ref,operation,turn,originId)});
      const mailboxCommands=new (require('./native-mailbox-commands').ContentNativeMailboxCommands)({mailbox,boundary,metadataAccess});
      conversations.nativeMessageReader=(projectId,request)=>mailboxCommands.inspectCommand(projectId,request);
      runtime.modelBoundary={turns,receipts,transport,effects,terminalProcesses,cache,analysisCache,publication,mailbox,mailboxCommands,runner:worker};adapter.runner=worker;
      transport.flushNativeMessages=(ref,role,threadId)=>runtime.deliverNativeMessages(ref.projectId,ref.nativeRef.taskId,role,threadId);
      modelExecutionContext=executionContext;
      executionProjection.liveReader=async(projectId,taskId,operation)=>{
        if(typeof chatService.readContentLocalTurnProjection!=="function")return null;
        const current=await service.task(projectId,taskId);if(current.operation?.id!==operation.id || current.operation.turn?.id!==operation.turn.id)return null;
        const binding=(await adapter.read(contentReference(operation),{verifyRuntime:false})).binding;
        return chatService.readContentLocalTurnProjection({threadId:operation.turn.threadId,turnId:operation.turn.turnId,projectRoot:binding.sourceRoot,ownerOptions:{ownerKind:"project-content",ownerId:`${projectId}:${taskId}`,taskId,role:operation.turn.role}});
      };
      coordinator.wake();return runtime.modelBoundary;
    },
    async saveAdmission(scope) {
      const request=scope.envelope?.payload?.args?.[0]||{};let preparedReadClaims=[],pairedAcceptance=false;
      if(request.type==='acceptance'){
        const op=await store.read(scope.runtime.projectId,'operations',require('./contracts').safeId(request.operationId));
        invariant(op?.taskId===request.taskId,'TARGET_MISMATCH','Acceptance belongs to another native task.');
        const saved=await adapter.read(contentReference(op),{verifyRuntime:false});
        pairedAcceptance=op.type==='prepare-and-apply';
        if(!pairedAcceptance)preparedReadClaims=require('./prepared-read-claims').preparedReadClaims(saved.input,(await store.locations(scope.runtime.projectId)).root);
      }
      return contentSaveAdmission({...scope,rootForProject:provider.rootForProject,bindingFileForProject:provider.bindingFileForProject,preparedReadClaims,pairedAcceptance});
    },
    async recoverProject(projectId) {
      try { await store.initialize(projectId); }
      catch (error) {if (error.code === "CONTENT_ROOT_MISSING") return {initialized: false, adopted: 0}; throw error;}
      let afterId = null, adopted = 0, repaired = 0;
      const pendingCaptures = [];
      // A crash may save the frozen input before its operation/task link. Only
      // repair native metadata under exact common resources; startup never
      // takes a model slot or runs the captured worker.
      do {
        const page = await store.list(projectId, "inputs", {afterId, limit: 100});
        for (const input of page.records) {
          const request = input.request, operationId = operationIdFor(projectId, request.taskId, request.commandId);
          invariant(request.projectId === projectId && input.id === operationId && request.binding?.owned?.root === physicalPath((await store.locations(projectId)).root),
            "TARGET_MISMATCH", "Captured content input belongs to another native storage binding.");
          const operation = await store.read(projectId, "operations", operationId), task = await store.read(projectId, "tasks", request.taskId);
          if (operation && (["completed", "cancelled", "failed"].includes(operation.status) || task?.currentOperationRef === operationId || operation.type === "discuss" && operation.status === "created" && input.taskSnapshot.currentOperationRef)) continue;
          const claims = await contentCaptureClaims({store, projectId, taskId: request.taskId, commandId: request.commandId});
          const grant = await coordinator.resources.acquire({projectId, ownerType: "project-content-recovery", ownerId: operationId,
            generation: Number(coordinator.accountGeneration()), claims});
          if (!grant.granted) {pendingRecovery.add(projectId); pendingCaptures.push({operationId, reason: "RESOURCE_BUSY"}); continue;}
          try {
            await service.persistCommand(projectId, request.taskId, {commandId: request.commandId, type: request.type, payload: request.payload, expectedTaskRevision: request.expectedTaskRevision}, request.binding);
            repaired += 1;
          } catch (error) {pendingCaptures.push({operationId, reason: error.code || "CONTENT_RECOVERY_FAILED"});}
          finally {await coordinator.resources.release(grant.lease.leaseId, grant.lease.generation);}
        }
        afterId = page.nextCursor;
      } while (afterId);
      afterId = null;
      do {
        const page = await store.list(projectId, "operations", {afterId, limit: 100});
        for (const operation of page.records) {
          const ref = contentReference(operation);
          const saved=await adapter.read(ref, {verifyRuntime: false});
          // Recovery must not park Main behind its still-closed admission gate.
          // Only the unused short metadata request is withdrawn; the native
          // operation, queue owner, manual pauses and cycle holds stay intact.
          const queueState=coordinator.queue.snapshot({includeControlReceipts:false}),queued=queueState.jobs.find(job=>job.projectId===projectId&&job.ownerType==='project-content'&&job.ownerId===operation.id),held=queueState.globalPaused||coordinator.queue.projectPaused(projectId)||coordinator.queue.scopeStopCommitBlocked(projectId)||queued?.manualPaused||queued?.stopRequested;
          // Foreground editing retains its normal metadata access; background
          // restoration of old history waits for existing explicit native holds.
          if(held){const payload=saved.input.request.payload,needsCapture=operation.type==='discuss'&&operation.executionStarted!==true&&typeof payload?.text==='string'&&payload.text.trim();if(needsCapture&&!await conversations.capturedReadonly(projectId,operation.taskId,{role:require('./discussion-role').discussionRole(payload),speaker:'user',text:payload.text,attachments:payload.attachments||[],clientRequestId:operation.id})){pendingRecovery.add(projectId);pendingCaptures.push({operationId:operation.id,reason:'CONTENT_RECOVERY_MANUAL_HOLD'});}}
          else try{await adapter.captureUserMessage(operation,saved.input.request.payload,{waitForAdmission:false});}
          catch(error){if(error.code!=="CONTENT_METADATA_NOT_READY")throw error;pendingRecovery.add(projectId);pendingCaptures.push({operationId:operation.id,reason:error.code});}
          await registerOwner(ref);
          await coordinator.accept(ref); adopted += 1;
        }
        afterId = page.nextCursor;
      } while (afterId);
      return {initialized: true, adopted, repaired, pendingCaptures};
    },
    async replaySave(scope,{assertCurrent,assistantCreation}={}) {
      assertCurrent?.();
      const descriptor = await runtime.saveAdmission(scope);
      const lease = await admission.acquire({projectId: scope.runtime.projectId, ownerType: "project-content-command", ownerId: scope.envelope.commandId,
        idempotencyKey: `content-save-repair:${randomUUID()}`, accountGeneration: scope.envelope.accountGeneration, requiresModel: false, resourceClaims: descriptor.claims});
      try {
        const live = await contextForProject(scope.runtime.projectId);
        invariant(live.contextEpoch === scope.runtime.contextEpoch && live.sourceRoot === scope.runtime.sourceRoot, "STALE_PROJECT_CONTEXT", "Content metadata retry belongs to an obsolete project context.");
        invariant(!live.lifecycle || live.lifecycle === "open", "CLOSING_IN_PROGRESS", "Content metadata retry cannot write a closing project.");
        admission.validateLease(lease.leaseId);
        assertCurrent?.();return await saveMetadata(scope.runtime.projectId, scope.args[0],{lease,ownerType:'project-content-command',ownerId:lease.ownerId,assertCurrent,assistantCreation});
      } finally { await admission.release(lease.leaseId, {outcome: "completed"}); }
    },
    async deliverNativeMessages(projectId,taskId,role,threadId=null) {
      if(disposed||!runtime.modelBoundary?.mailboxCommands)return {state:'unavailable',delivered:0};
      const key=JSON.stringify([projectId,taskId,role,threadId]);
      if(nativeDeliveries.has(key))return nativeDeliveries.get(key);
      const delivery=runtime.modelBoundary.mailboxCommands.flush(projectId,taskId,role,{expectedThreadId:threadId}).catch(error=>{
        // A durable message remains pending on pause, quota, changed thread or
        // an unknown native ACK. Never substitute an operation or start a turn.
        notifyObservers(coordinator,'diagnostic',{projectId,taskId,code:error.code||'CONTENT_NATIVE_MAILBOX_WAITING',message:String(error.message)});
        return {state:'pending',delivered:0};
      }).finally(()=>{if(nativeDeliveries.get(key)===delivery)nativeDeliveries.delete(key);});
      nativeDeliveries.set(key,delivery);return delivery;
    },
    async executeCommand(request) {
      const input = request.args[0] || {}, projectId = request.runtime.projectId;
      if(input.type==='discuss'&&runtime.modelBoundary?.mailboxCommands){
        const ack=await runtime.modelBoundary.mailboxCommands.execute(request);
        if(ack){await runtime.deliverNativeMessages(projectId,input.taskId,ack.nativeRef.role,ack.nativeRef.threadId);return ack;}
      }
      const claims = await contentCaptureClaims({store, projectId, taskId: input.taskId, commandId: request.envelope.commandId,type:input.type,payload:input.payload});
      const lease = await admission.acquire({projectId, ownerType: "project-content-command", ownerId: request.envelope.commandId,
        idempotencyKey: `content-capture:${randomUUID()}`, accountGeneration: request.envelope.accountGeneration, requiresModel: false, resourceClaims: claims});
      try {
        const context=await metadataAccess.captureContext(projectId);
        return await captureScope.run({lease,context},()=>boundary.executeCommand(request));
      } finally { await admission.release(lease.leaseId, {outcome: "completed"}); }
    }
  };
  runtime.adoptProject = projectId => {
    if (recoveries.has(projectId)) return recoveries.get(projectId);
    pendingRecovery.delete(projectId);
    const recovery = runtime.recoverProject(projectId).finally(() => recoveries.delete(projectId));
    recoveries.set(projectId, recovery);
    return recovery;
  };
  // Retry only blocked native metadata on actual shared-resource changes. This
  // is not a worker queue, polling loop, or permission to resume a paused model.
  const released = event => {
    if (disposed || coordinator.closed || !["released", "narrowed"].includes(event.type) || event.payload?.ownerType === "project-content-recovery") return;
    for (const projectId of pendingRecovery) {
      const current = recoveries.get(projectId);
      const retry = () => {
        if (disposed || coordinator.closed || !pendingRecovery.has(projectId)) return;
        void runtime.adoptProject(projectId).catch(error => notifyObservers(coordinator, "diagnostic", {projectId, code: error.code || "CONTENT_RECOVERY_FAILED", message: String(error.message)}));
      };
      if (current) void current.then(retry, () => {}); else retry();
    }
  };
  // Retry this owner's incomplete metadata only on proven startup readiness,
  // native pause transitions or existing resource releases. No polling/worker.
  // An event retry removes its pending key before awaited I/O. Explicit callers
  // must also join that already running recovery instead of observing an empty set.
  runtime.retryPendingRecovery=()=>Promise.all([...new Set([...pendingRecovery,...recoveries.keys()])].map(projectId=>runtime.adoptProject(projectId)));
  let previousPauses=JSON.stringify([coordinator.queue.snapshot().globalPaused,coordinator.queue.snapshot().pausedProjects]);
  const pausesChanged=snapshot=>{const next=JSON.stringify([snapshot.globalPaused,snapshot.pausedProjects]);if(next===previousPauses)return;previousPauses=next;
    void runtime.retryPendingRecovery().catch(error=>notifyObservers(coordinator,"diagnostic",{code:error.code||"CONTENT_RECOVERY_FAILED",message:String(error.message)}));};
  coordinator.queue.on("changed",pausesChanged);
  coordinator.resources.on("changed", released);
  runtime.dispose = () => {disposed = true; pendingRecovery.clear(); removeExecutionEvents?.();coordinator.resources.off("changed", released);coordinator.queue.off("changed",pausesChanged);runtime.modelBoundary?.terminalProcesses?.cancelPending();};
  return runtime;
}

module.exports = {installContentRuntime};
