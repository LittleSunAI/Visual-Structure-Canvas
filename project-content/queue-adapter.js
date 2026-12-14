"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const {invariant} = require("../multi-project/errors");
const {physicalPath} = require("../multi-project/model-source-permissions");
const {workflowResourceClaims} = require("../multi-project/workflow-resource-claims");
const {fingerprint, recordData, operationIdFor, recordPath} = require("./contracts");

const TERMINAL = {completed: "completed", cancelled: "cancelled", failed: "error"};
const reference = op => ({projectId: op.projectId, ownerType: "project-content", ownerId: op.id, commandId: op.commandId, nativeRef: {taskId: op.taskId, operationId: op.id}});

class ContentQueueAdapter extends require('node:events').EventEmitter {
  constructor({service, contextForProject, coordinator, runner = null, permitFor = null, captureAssignments = null, conversations = null, metadataAccess = null, captureGrant = () => null, registerOwner = async () => {}} = {}) {
    super();this.generalSignals=new Map();this.generalContinuations=new Map();
    invariant(service && typeof contextForProject === "function", "CONTENT_CONTEXT_REQUIRED", "Content queue requires a trusted project runtime.");
    invariant(runner === null || ["start", "control", "observe"].every(method => typeof runner[method] === "function"),
      "CONTENT_RUNTIME_INVALID", "Native content runner must provide execution, control and effect observation.");
    Object.assign(this, {service, contextForProject, coordinator, runner, permitFor, captureAssignments, conversations, metadataAccess, captureGrant, registerOwner});
  }
  notifyExecution(ref){require('../multi-project/notify-observers').notifyObservers(this,'execution-changed',{projectId:ref.projectId,taskId:ref.nativeRef.taskId,operationId:ref.ownerId});}
  controlCenterAdapter(options){return require('./center-control').createAdapter({owner:this,...options});}
  async recordExecutionStarted(ref){const {operation}=await this.read(ref,{verifyRuntime:false});if(operation.type==='discuss')return;const job=this.coordinator.queue.snapshot({includeControlReceipts:false}).jobs.find(job=>fingerprint(reference(operation))===fingerprint({projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId,commandId:job.commandId,nativeRef:job.nativeRef}));invariant(job?.resourceLease&&!job.stopRequested,'CYCLE_LEASE_REQUIRED','Native Content dispatch needs its retained cycle.');await this.service.store.recordExecutionContext(ref.projectId,{...reference(operation),jobId:job.jobId,attempt:job.attempt});this.notifyExecution(ref);}
  async executionContextReadonly(projectId,{signal}={}){
    const store=this.service.store,saved=await store.readExecutionContextReadonly(projectId,{signal});if(!saved)return {status:'unavailable',allowedActions:[]};const {context,operation}=saved,ref=context.reference,input=await store.readReadonly(projectId,'inputs',operation.id,{signal,maxBytes:4*1024*1024}),task=await store.readReadonly(projectId,'tasks',operation.taskId,{signal,maxBytes:4*1024*1024}),runtime=await this.contextForProject(projectId),locations=await store.locationsReadonly(projectId,{signal}),binding=input?.request?.binding,job=this.coordinator.queue.job(ref.jobId);
    invariant(input&&operation.inputHash===fingerprint(input)&&input.requestHash===operation.requestHash&&task&&binding&&binding.sourceRoot===physicalPath(runtime.sourceRoot)&&binding.canvasRoot===physicalPath(runtime.canvasStoreRoot)&&binding.owned.root===physicalPath(locations.root)&&job.projectId===ref.projectId&&job.ownerType===ref.ownerType&&job.ownerId===ref.ownerId&&job.commandId===ref.commandId&&job.attempt===ref.attempt&&fingerprint(job.nativeRef)===fingerprint(ref.nativeRef),'TARGET_MISMATCH','Retained Content execution binding changed.');invariant(fingerprint(context)===fingerprint((await store.readExecutionContextReadonly(projectId,{signal}))?.context),'CENTER_READ_CHANGED','Content execution changed during observation.');
    const busy=Boolean(this.runner?.active?.get(ref.ownerId)&&!this.runner.active.get(ref.ownerId).localStopped),unknown=operation.status==='unknown'||job.state==='unconfirmed',terminal=Boolean(TERMINAL[operation.status]||operation.resultRef),available=!unknown&&!terminal&&!job.stopRequested&&operation.controlRequest!=='cancel';return {status:'available',context,operationId:operation.id,taskId:operation.taskId,title:task.title,type:operation.type,revision:operation.revision,nativeStatus:operation.status,busy,effectUnconfirmed:unknown,control:operation.generalExecutionControl||null,stopProofRequired:operation.executionStopProofRequired===true,pauseRequested:operation.controlRequest==='pause',held:!busy&&operation.status==='paused',allowedActions:available?['continue','pause','interrupt']:[],reason:unknown?'Остановка native выполнения не подтверждена.':terminal?'Это выполнение завершено.':''};
  }
  async commitGeneralControl(projectId,request,{beforeCommit=null,sourceQueueRevision=null,centerBinding=null}={}){
    const control=require('./execution-control');let committed;const state=await this.service.store.withProject(projectId,async records=>{const current=await records.read('operations',request.operationId),known=control.receipt(current,request);if(known){if(centerBinding)invariant(fingerprint(known.centerBinding||null)===fingerprint(centerBinding),'EXECUTION_CONTROL_CONFLICT','Native Center binding differs from accepted intent.');committed={state:current,receipt:known,replayed:true};return current;}await beforeCommit?.();committed=control.apply(current,request,{sourceQueueRevision});if(centerBinding){committed.receipt.centerBinding=structuredClone(centerBinding);committed.state.generalExecutionReceipts=require('../multi-project/bounded-control-receipts').retainNativeControlReceipts(committed.state.generalExecutionReceipts);}return records.save('operations',current.id,committed.state,current.revision);});const ref=reference(state);this.notifyExecution(ref);return {...committed,state};
  }
  async controlExecution(projectId,request,{centerBinding=null,beforeCommit=null}={}){
    const control=require('./execution-control');control.fingerprint(request);const saved=await this.service.store.readReadonly(projectId,'operations',request.operationId,{maxBytes:4*1024*1024}),known=control.receipt(saved,request);if(known&&centerBinding)invariant(fingerprint(known.centerBinding||null)===fingerprint(centerBinding),'EXECUTION_CONTROL_CONFLICT','Native Content Center binding changed.');if(known&&(saved.resultRef||TERMINAL[saved.status]))return {accepted:true,receipt:known,replayed:true,superseded:true};const view=await this.executionContextReadonly(projectId),ref=view.context?.reference,same=ref?.ownerId===request.operationId&&view.context.revision===request.contextRevision;if(known&&!same)return {accepted:true,receipt:known,replayed:true,superseded:true};if(known)return this.applyGeneralControl(reference(saved),{state:saved,receipt:known,replayed:true});invariant(same&&view.allowedActions.includes(request.action==='pause-boundary'?'pause':request.action),'EXECUTION_CONTROL_UNAVAILABLE','Native выполнение Наполнения недоступно.');
    const guard=async()=>{await beforeCommit?.();const current=await this.service.store.readExecutionContextReadonly(projectId);invariant(current?.context.revision===request.contextRevision&&fingerprint(current.context.reference)===fingerprint(ref),'TARGET_MISMATCH','Content execution changed before control commit.');};const committed=await this.commitGeneralControl(projectId,request,{beforeCommit:guard,centerBinding,sourceQueueRevision:this.coordinator.queue.snapshot({includeControlReceipts:false}).revision});return this.applyGeneralControl(reference(committed.state),committed);
  }
  async applyGeneralControl(ref,committed){
    const accepted=committed.receipt,ack={accepted:true,receipt:accepted,replayed:committed.replayed,nativeConfirmation:'pending'},key=JSON.stringify([ref.projectId,ref.ownerId]);
    if(accepted.action==='interrupt'&&committed.state.generalExecutionControl?.commandId===accepted.commandId&&!this.generalSignals.has(key)){
      const signal=Promise.resolve().then(()=>this.runner.interruptGeneral(ref,committed.state)).catch(error=>require('../multi-project/notify-observers').notifyObservers(this.coordinator,'diagnostic',{projectId:ref.projectId,operationId:ref.ownerId,code:error.code||'CONTENT_NATIVE_UNCONFIRMED'})).finally(()=>{if(this.generalSignals.get(key)===signal)this.generalSignals.delete(key);this.scheduleGeneralContinuation(ref);});this.generalSignals.set(key,signal);
    }
    const guard=async()=>{const operation=await this.service.store.readReadonly(ref.projectId,'operations',ref.ownerId,{maxBytes:4*1024*1024});invariant(operation.generalExecutionControl?.commandId===accepted.commandId&&operation.generalExecutionControl.fingerprint===accepted.fingerprint&&operation.controlRequest!=='cancel','EXECUTION_CONTROL_SUPERSEDED','Content execution intent changed.');return operation;};
    try{let state=await guard();const continuing=accepted.action==='continue';if(continuing&&state.executionStopProofRequired){if(this.generalSignals.has(key)||this.runner.active?.get(ref.ownerId)&&!this.runner.active.get(ref.ownerId).localStopped)return ack;const proof=await this.runner.quiescent(ref);if(!proof.effectStopped||proof.effectActive||proof.unknown)return ack;state=await this.service.store.withProject(ref.projectId,async records=>{await guard();const current=await records.read('operations',ref.ownerId);invariant(current.generalExecutionControl?.commandId===accepted.commandId&&!this.generalSignals.has(key)&&(!this.runner.active?.get(ref.ownerId)||this.runner.active.get(ref.ownerId).localStopped),'EXECUTION_CONTROL_SUPERSEDED','Content stop proof changed.');const data=recordData(current);delete data.controlRequest;return records.save('operations',current.id,{...data,executionStopProofRequired:false},current.revision);});}
      const job=this.coordinator.queue.snapshot({includeControlReceipts:false}).jobs.find(job=>job.projectId===ref.projectId&&job.ownerType===ref.ownerType&&job.ownerId===ref.ownerId&&job.commandId===ref.commandId);invariant(job&&!job.stopRequested,'EXECUTION_CONTROL_UNAVAILABLE','Original Content queue cycle is unavailable.');if(['completed','cancelled','error'].includes(job.state))return ack;
      await this.coordinator.pause({scope:'task',jobId:job.jobId,paused:!continuing,target:{jobId:job.jobId,projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId,attempt:job.attempt,nativeRef:job.nativeRef},beforeCommit:guard,beforeEffect:guard,nativeIntent:{kind:'content-general',commandId:accepted.commandId,fingerprint:accepted.fingerprint}});this.notifyExecution(ref);return ack;
    }catch(error){return {...ack,...(error.code==='EXECUTION_CONTROL_SUPERSEDED'?{superseded:true}:{error:{code:error.code||'CONTENT_NATIVE_UNCONFIRMED'}})};}
  }
  scheduleGeneralContinuation(ref){const key=JSON.stringify([ref.projectId,ref.ownerId]);if(this.generalContinuations.has(key))return;const work=new Promise(resolve=>setImmediate(resolve)).then(async()=>{const operation=await this.service.store.readReadonly(ref.projectId,'operations',ref.ownerId,{maxBytes:4*1024*1024}),receipt=operation?.generalExecutionControl;if(receipt?.action==='continue'&&!operation.resultRef&&(operation.executionStopProofRequired||operation.status==='paused'))await this.applyGeneralControl(ref,{state:operation,receipt,replayed:true});}).catch(error=>require('../multi-project/notify-observers').notifyObservers(this.coordinator,'diagnostic',{projectId:ref.projectId,code:error.code||'CONTENT_NATIVE_UNCONFIRMED'})).finally(()=>this.generalContinuations.delete(key));this.generalContinuations.set(key,work);}
  async prepareTaskControl(ref,command){
    if(command.nativeIntent?.kind==='content-general')return;let operation;try{operation=await this.service.store.readReadonly(ref.projectId,'operations',ref.ownerId,{maxBytes:4*1024*1024});}catch(error){if(command.paused){require('../multi-project/notify-observers').notifyObservers(this.coordinator,'diagnostic',{projectId:ref.projectId,code:error.code||'CONTENT_READ_FAILED'});return;}throw error;}if(!operation?.generalExecutionControl||(operation.generalExecutionControl.sourceQueueRevision??-1)>=command.controlRevision)return;await command.beforeEffect?.(ref);command.assertEffectCurrent?.();const request={operationId:operation.id,commandId:'queue-'+(command.controlCommandId||command.controlRevision),contextRevision:operation.generalExecutionControl.contextRevision,expectedRevision:operation.revision,action:command.paused?'interrupt':'continue'},committed=await this.commitGeneralControl(ref.projectId,request,{sourceQueueRevision:command.controlRevision,beforeCommit:()=>{command.assertEffectCurrent?.();invariant(this.coordinator.queue.job(ref.jobId).manualPaused===command.paused&&!this.coordinator.queue.job(ref.jobId).stopRequested,'EXECUTION_CONTROL_SUPERSEDED','Content queue intent changed.');}});if(command.paused)void this.applyGeneralControl(reference(committed.state),committed);else this.scheduleGeneralContinuation(reference(committed.state));
  }

  async binding(projectId, type, {taskId, commandId, payload = {},importRefs=undefined,application=null}) {
    const operationId = operationIdFor(projectId, taskId, commandId);
    const runtime = await this.contextForProject(projectId);
    invariant(String(runtime.projectId) === projectId, "TARGET_MISMATCH", "Runtime belongs to another project.");
    const sourceRoot = physicalPath(await fs.realpath(runtime.sourceRoot));
    const canvasRoot = physicalPath(await fs.realpath(runtime.canvasStoreRoot));
    const workingRoot = physicalPath(await fs.realpath(runtime.workingRoot || runtime.sourceRoot));
    const locations = await this.service.store.locations(projectId);
    const owned = Object.fromEntries(Object.entries(locations).map(([key, value]) => [key, physicalPath(value)]));
    const mutating = ["apply", "prepare-and-apply"].includes(type);
    // Source-free discussion is limited to the pinned/cached materials. Its
    // eventual model permission profile must enforce this same boundary.
    const imported = type === "import" && Array.isArray(payload.files) ? require("./import-request").importRequest(payload) : null;
    const receiving=type==="receive"?require("./receiving-plan").captureReceivingRequest(payload):null;
    const claims = receiving ? [] : imported ? imported.files.map(file => require("./owned-material-cache").readClaim(file.sourcePath)) : type === "discuss" ? [] : workflowResourceClaims({sourceRoot, canvasRoot, mutating});
    if (!receiving && !imported && type !== "discuss" && workingRoot !== sourceRoot) claims.push({resourceRoot: workingRoot, domain: "source", namespace: "project-baseline", mode: mutating ? "write" : "read", confidence: "exact"});
    const operationRoot = physicalPath(path.join(locations.runtime, "operations", operationId));
    const artifactRoot = physicalPath(path.join(locations.artifacts, "operations", operationId));
    for (const [key, resourceRoot] of [["runtime", operationRoot], ["artifacts", artifactRoot]]) claims.push({resourceRoot, domain: "documents", namespace: `project-content-${key}`, mode: "write", confidence: "exact"});
    if(receiving?.method==="file"){claims.push(require("./owned-material-cache").cacheClaim(path.join(artifactRoot,"cache","materials")));for(let index=0;index<(receiving.searches?100:receiving.items.length);index++)claims.push(require("./owned-material-cache").readClaim(require("./received-file-cache").receiveSourcePath(artifactRoot,index)));}
    if (imported) claims.push(require("./owned-material-cache").cacheClaim(path.join(artifactRoot, "cache", "materials")));
    let refs=[];if(['prepare','prepare-and-apply'].includes(type)){refs=importRefs===undefined?require('./import-assignments').assignmentRefs((await this.service.store.read(projectId,'tasks',taskId))?.importAssignments||[]):importRefs;claims.push(...require('./import-assignments').importReadClaims(locations.root,refs,{materials:true}));}
    if(type==='apply'){
      if(!application){
        await this.service.assertCaptureRead?.(projectId,'accepted',require('./contracts').safeId(payload.acceptedSetRef?.id));
        application=await this.service.store.withProject(projectId,async records=>require('./application-input').captureApplicationInput(records,await records.read('tasks',taskId),payload));
      }
      require('./application-input').validateApplicationInput(application,{projectId,taskId});
      invariant(fingerprint(application.acceptedSetRef)===fingerprint(payload.acceptedSetRef)&&application.acceptedSetHash===payload.acceptedSetHash,'CONTENT_ACCEPTED_SET_CHANGED','Apply binding must retain the requested accepted version.');
      claims.push(...require('./application-read-claims').applicationReadClaims(application,locations.root,{projectId,taskId}));
    }
    // Project catalog publication uses short metadata CAS, not a whole-cycle
    // writer that would serialize independent readers/cached conversations.
    return {projectId, operationId, sourceRoot, canvasRoot, workingRoot, owned, operationRoot, artifactRoot, claims, requiresModel: Boolean(receiving?.searches)||!["import","receive"].includes(type),...(refs.length?{importRefs:refs}:{}),...(application?{applicationHash:fingerprint(application)}:{})};
  }

  async accept(projectId, taskId, command,{assertCurrent}={}) {
    assertCurrent?.();
    invariant(this.coordinator, "QUEUE_NOT_READY", "Common content queue is not registered yet.");
    if (command.type === "import") require("./import-request").importRequest(command.payload);
    if (command.type === "receive") require("./receiving-plan").captureReceivingRequest(command.payload);
    const previousInput=await this.service.store.read(projectId,'inputs',operationIdFor(projectId,taskId,command.commandId));
    const binding = await this.binding(projectId, command.type, {taskId, commandId: command.commandId, payload: command.payload,...(previousInput?{importRefs:previousInput.request.binding?.importRefs||[],application:previousInput.application||null}:{})});
    const assignments=!previousInput && this.captureAssignments ? await this.captureAssignments({projectId,type:command.type,payload:command.payload,task:(await this.service.task(projectId,taskId)).task}) : null;
    const operation = await this.service.persistCommand(projectId, taskId, command, binding, assignments,{assertCurrent});
    await this.captureUserMessage(operation, command.payload);
    await this.registerOwner(reference(operation));
    const job = await this.coordinator.accept(reference(operation),{assertCurrent});
    return {operationId: operation.id, revision: operation.revision, jobId: job.jobId, state: job.state};
  }

  async captureUserMessage(operation,payload,{waitForAdmission=true}={}) {
    if(operation.type==="discuss" && operation.executionStarted!==true && typeof payload?.text==="string" && payload.text.trim() && this.conversations) {
      return this.conversations.append(operation.projectId,operation.taskId,{role:require("./discussion-role").discussionRole(payload),speaker:"user",text:payload.text,attachments:payload.attachments||[],clientRequestId:operation.id},this.captureGrant(),{waitForAdmission});
    }
  }

  async read(ref, {verifyRuntime = true} = {}) {
    const operation = await this.service.store.read(ref.projectId, "operations", ref.nativeRef?.operationId);
    invariant(operation && fingerprint(reference(operation)) === fingerprint({projectId: ref.projectId, ownerType: ref.ownerType, ownerId: ref.ownerId, commandId: ref.commandId, nativeRef: ref.nativeRef}),
      "TARGET_MISMATCH", "Content queue reference belongs to another native operation.");
    const input = await this.service.store.read(ref.projectId, "inputs", operation.id);
    invariant(input && operation.inputHash === fingerprint(input) && input.requestHash === operation.requestHash,
      "CONTENT_INPUT_CORRUPT", "Content queue input is missing or inconsistent.");
    invariant(input.request.projectId === operation.projectId && input.request.taskId === operation.taskId && input.request.commandId === operation.commandId && input.request.type === operation.type,
      "TARGET_MISMATCH", "Content operation no longer matches its captured request.");
    const binding = input.request.binding;
    invariant(binding && Array.isArray(binding.claims), "CONTENT_BINDING_MISSING", "Content command has no captured resource binding.");
    if (verifyRuntime) invariant(fingerprint(binding) === fingerprint(await this.binding(ref.projectId, operation.type, {...operation, payload: input.request.payload,importRefs:binding.importRefs||[],application:input.application||null})),
      "TARGET_MISMATCH", "Content roots/resource binding changed after command capture.");
    if(operation.applicationInputRef){
      const derived=await require('./paired-application-input').readPairedApplicationInput({store:this.service.store,ref,operation,input,required:true});
      // Read projection only: persisted input/hash/type remain the original
      // full-cycle request, never a rewritten apply command or second owner.
      return {operation,input:{...input,application:derived.application},capturedInput:input,binding};
    }
    return {operation, input, binding};
  }

  async roleWorkspace(ref, role="advisor") {
    const saved=await this.read(ref,{verifyRuntime:false}),channel=await this.service.store.read(ref.projectId,"channels",require("./conversations").channelIdFor(saved.operation.taskId,role));
    let workspaceOperationId=channel?.workspaceOperationId || null;
    if(!workspaceOperationId && channel?.threadId){
      // Legacy channels retain their original actual native workspace. A
      // confirmed turn ACK, exact task/role/thread and captured input are
      // required; neither the latest operation nor an idle thread is proof.
      let cursor=null,candidates=[];do{const page=await this.service.store.list(ref.projectId,"operations",{afterId:cursor,limit:100});candidates.push(...page.records.filter(op=>op.taskId===saved.operation.taskId && op.turn?.role===role && op.turn.threadId===channel.threadId && op.turn.turnId));cursor=page.nextCursor;}while(cursor);
      candidates.sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
      invariant(candidates.length && (candidates.length===1 || candidates[0].createdAt!==candidates[1].createdAt),"CONTENT_NATIVE_UNCONFIRMED","Legacy channel needs an unambiguous original native workspace.");workspaceOperationId=candidates[0].id;
    }
    workspaceOperationId ||= saved.operation.id;
    const operation=await this.service.store.read(ref.projectId,"operations",workspaceOperationId),input=await this.service.store.read(ref.projectId,"inputs",workspaceOperationId);
    invariant(operation?.taskId===saved.operation.taskId && input && operation.inputHash===fingerprint(input) && input.request.taskId===operation.taskId && input.request.projectId===ref.projectId,"CONTENT_CHANNEL_WORKSPACE_CHANGED","Native workspace must reference this task's immutable operation.");
    let invocationId=channel?.workspaceInvocationId || operation.turn?.id || null;
    if(channel?.workspaceOperationId){
      invariant(input.roleAssignments?.[role],"CONTENT_CHANNEL_WORKSPACE_CHANGED","Workspace has no captured native role assignment.");
      if(channel.workspaceReceiptRef){
        const file=await this.service.store.operationArtifactPath(ref.projectId,workspaceOperationId,channel.workspaceReceiptRef.fileId,{section:"receipts"});
        const receipt=await new (require("../multi-project/atomic-json-store").AtomicJsonStore)({filePath:file}).read(null);
        invariant(receipt && fingerprint(receipt)===channel.workspaceReceiptRef.hash && receipt.schemaVersion==="ContentNativeTurnReceipt.v1" && receipt.projectId===ref.projectId && receipt.taskId===saved.operation.taskId && receipt.operationId===workspaceOperationId && receipt.inputHash===operation.inputHash && receipt.id===invocationId && receipt.role===role && fingerprint(receipt.promptRef)===fingerprint(input.roleAssignments[role].promptRef) && receipt.native?.threadId===channel.threadId && (receipt.native.turnId && receipt.native.nativeTerminalConfirmed===true && ["completed","interrupted","failed"].includes(receipt.native.status) || receipt.native.status==="not-started" && receipt.native.nativeNotDispatched===true && receipt.native.nativeTerminalConfirmed===false && !receipt.native.turnId && receipt.native.admissionRef),"CONTENT_CHANNEL_WORKSPACE_CHANGED","Workspace origin receipt is missing, changed or belongs to another native role/thread.");
      }else invariant(operation.turn?.role===role && operation.turn.threadId===channel.threadId && (!channel.workspaceInvocationId || operation.turn.id===channel.workspaceInvocationId),"CONTENT_CHANNEL_WORKSPACE_CHANGED","Workspace belongs to another native role or thread.");
    }
    const file=await this.service.store.operationArtifactPath(ref.projectId,workspaceOperationId,"workspace-proof"),root=physicalPath(path.dirname(path.dirname(file)));
    invariant(input.request.binding?.artifactRoot===root,"CONTENT_CHANNEL_WORKSPACE_CHANGED","Native workspace no longer matches its canonical captured artifact root.");
    return {root,operationId:workspaceOperationId,invocationId};
  }

  async nativeExecutionClaims(operation,binding){
    const claims=this.executionClaims(operation,binding);
    if(operation.type==='prepare-and-apply')claims.push({resourceRoot:physicalPath(recordPath(binding.owned.root,'inputs',operation.id)),domain:'documents',namespace:'project-content-documents',mode:'read',confidence:'exact'});
    if(["discuss","discover","evaluate","prepare","prepare-and-apply"].includes(operation.type)||operation.type==='receive'&&binding.requiresModel===true){
      const input=await this.service.store.read(operation.projectId,"inputs",operation.id);
      if(operation.type==='discover'&&input.analysisBaseline)claims.push(require('./analysis-baseline').baselineClaim(input.analysisBaseline));
      const roles=["prepare","prepare-and-apply"].includes(operation.type)?["editor","material-reviewer"]:[["discover","evaluate","receive"].includes(operation.type)?"analyst":require("./discussion-role").discussionRole(input.request.payload)];
      for(const role of roles){const workspace=await this.roleWorkspace(reference(operation),role);
        if((input.preparation?.importAssignments?.some(a=>a.material.source?.method!=='link'&&a.material.file.type==='image')||input.preparation?.jobs.some(job=>job.kind==='existing'&&job.material?.type==='image'))&&workspace.root!==binding.artifactRoot){const stage=require('./image-input-staging').imageStage(binding,workspace,operation.id);if(!claims.some(c=>c.resourceRoot===stage.claim.resourceRoot&&c.namespace===stage.claim.namespace))claims.push(stage.claim);}
        if(workspace.root!==binding.artifactRoot&&!claims.some(claim=>claim.resourceRoot===workspace.root&&claim.domain==="documents"&&claim.namespace==="project-content-artifacts"&&claim.mode==="read"))claims.push({resourceRoot:workspace.root,domain:"documents",namespace:"project-content-artifacts",mode:"read",confidence:"exact"});
      }
    }
    return claims;
  }

  executionClaims(operation, binding) {
    // Logical native execution ownership, anchored to the canonical task path.
    // It serializes whole cycles of this task, independently of document CAS.
    // No same-owner bypass: metadata uses documents; execution uses its own
    // domain. FullComputer/source baseline still conflicts physically.
    const retained=this.coordinator?.resources?.activeForProject(operation.projectId).find(lease=>lease.ownerType==="project-content" && lease.ownerId===operation.id);
    // Existing persisted cycles may predate the task execution claim. Keep
    // their admitted scope on recovery; pending mail cannot replace their head
    // until full native proof AND common release, so no second turn can start.
    if(retained && !retained.claims.some(claim=>claim.domain==="native-execution"))return binding.claims;
    return [...binding.claims, {resourceRoot:physicalPath(recordPath(binding.owned.root,"tasks",operation.taskId)),domain:"native-execution",namespace:"project-content-task-execution",mode:"write",confidence:"exact"}];
  }

  async taskHeadProof(ref, saved, task) {
    if (task?.currentOperationRef === saved.operation.id) return {linked:true};
    const {operation,input}=saved;
    if (!task?.currentOperationRef || operation.type!=="discuss" || operation.executionStarted===true || !["created","waiting","paused"].includes(operation.status) || operation.turn || !input.taskSnapshot.currentOperationRef) return null;
    let previous,proof;try{previous=await this.service.store.read(ref.projectId,"operations",task.currentOperationRef);}catch{return null;}
    if (!previous || previous.taskId!==operation.taskId || !TERMINAL[previous.status]) return null;
    try{proof=await this.reconcile(reference(previous));}catch{return null;}
    if (!proof.terminal || !proof.effectStopped) return null;
    // Durable terminal must also have passed the common queue release window.
    // Native status/result alone cannot bypass a retained/unknown old lease.
    if (this.coordinator?.resources?.activeForProject(ref.projectId).some(lease=>lease.ownerType==="project-content" && lease.ownerId===previous.id)) return null;
    const priorJob=this.coordinator?.queue?.snapshot().jobs.find(job=>job.projectId===ref.projectId && job.ownerType==="project-content" && job.ownerId===previous.id);
    if(priorJob && (!['completed','cancelled','error'].includes(priorJob.state) || priorJob.resourceLease)) return null;
    return {linked:false,taskRevision:task.revision,previous};
  }

  async describe(ref) {
    let saved;
    try { saved = await this.read(ref, {verifyRuntime: false}); }
    catch (error) {
      const retained = this.retainedClaims(ref);
      if (!retained) throw error;
      return {...ref, exists: true, ready: false, requiresModel: true, claims: retained, reason: "CONTENT_NATIVE_UNCONFIRMED", nativeError: error.code || "CONTENT_READ_FAILED"};
    }
    const {operation, input, binding} = saved;
    let runtimeMatches = false;
    try { runtimeMatches = fingerprint(binding) === fingerprint(await this.binding(ref.projectId, operation.type, {...operation, payload:saved.input.request.payload,importRefs:binding.importRefs||[],application:saved.input.application||null})); } catch (_) { /* Keep the captured claims and wait for runtime recovery. */ }
    let task;
    try { task = await this.service.store.read(ref.projectId, "tasks", operation.taskId); }
    catch (error) { return {...ref, exists: true, ready: false, requiresModel: binding.requiresModel, claims: binding.claims, reason: "CONTENT_TASK_LINK_MISSING", nativeError: error.code || "CONTENT_READ_FAILED"}; }
    const headProof = await this.taskHeadProof(ref, saved, task);
    const linked = Boolean(headProof);
    const supported=Boolean(this.runner && (typeof this.runner.supports!=="function" || this.runner.supports(operation.type,input)===true));
    const blockedContinuation=["CONTENT_DISCUSSION_NO_PROGRESS","CONTENT_WORKER_RESULT_INVALID","CONTENT_CONTEXT_DELIVERY_TOO_LARGE"].includes(operation.lastError?.code);
    let claims,workspaceError=null;try{claims=await this.nativeExecutionClaims(operation,binding);}catch(error){claims=this.executionClaims(operation,binding);workspaceError=error.code||"CONTENT_CHANNEL_WORKSPACE_CHANGED";}
    const ready = Boolean(linked && runtimeMatches && !workspaceError && supported && !blockedContinuation && this.runner.ready !== false && ["created", "waiting", "paused"].includes(operation.status));
    return {...ref, exists: true, ready, reason: workspaceError || (!linked ? "CONTENT_TASK_LINK_MISSING" : !runtimeMatches ? "CONTENT_BINDING_CHANGED" : !this.runner ? "CONTENT_RUNTIME_NOT_READY" : !supported ? "CONTENT_OPERATION_NOT_READY" : "CONTENT_NATIVE_NOT_READY"), requiresModel: binding.requiresModel, claims};
  }

  retainedClaims(ref) {
    // Only the common durable lease of this exact native identity can replace
    // an unreadable record as a hold. Never substitute the newly selected root.
    if (ref.ownerType !== "project-content" || ref.ownerId !== ref.nativeRef?.operationId || ref.ownerId !== operationIdFor(ref.projectId, ref.nativeRef.taskId, ref.commandId)) return null;
    return this.coordinator?.resources?.activeForProject(ref.projectId).find(lease => lease.ownerType === ref.ownerType && lease.ownerId === ref.ownerId)?.claims || null;
  }

  async prepareStart(ref, permit) {
    invariant(this.runner && this.runner.ready!==false && typeof this.runner.start === "function", "CONTENT_RUNTIME_NOT_READY", "Content native worker is not available.");
    const {operation, input, binding} = await this.read(ref);
    invariant(typeof this.runner.supports!=="function" || this.runner.supports(operation.type,input)===true,"CONTENT_OPERATION_NOT_READY","This native Content operation is not implemented yet.");
    const task=await this.service.store.read(ref.projectId,"tasks",operation.taskId),headProof=await this.taskHeadProof(ref,{operation,input,binding},task);
    invariant(headProof,"CONTENT_TASK_LINK_MISSING","Content start waits for the preceding whole task cycle.");
    const executionClaims=await this.nativeExecutionClaims(operation,binding);
    permit.validate(executionClaims,{requiresModel:binding.requiresModel});
    if(!headProof.linked){
      const transfer=validate=>this.service.store.withProject(ref.projectId,async records=>{
        if(validate)await validate();
        permit.validate(this.executionClaims(operation,binding),{requiresModel:binding.requiresModel});
        const current=await records.read("tasks",operation.taskId),previous=await records.read("operations",headProof.previous.id);
        invariant(current.currentOperationRef===previous?.id && fingerprint(previous)===fingerprint(headProof.previous),"CONTENT_STALE_REVISION","Task head changed before queued discussion admission.");
        // Preserve draft edits made while metadata admission was waiting.
        await records.save("tasks",current.id,{...recordData(current),currentOperationRef:operation.id},current.revision);
      });
      if(this.metadataAccess){
        const context=await this.metadataAccess.captureContext(ref.projectId),claims=[["tasks",operation.taskId,"write"],["operations",headProof.previous.id,"read"]].map(([kind,id,mode])=>({resourceRoot:physicalPath(recordPath(binding.owned.root,kind,id)),domain:"documents",namespace:"project-content-documents",mode,confidence:"exact"}));
        await this.metadataAccess.run(context,claims,transfer);
      }else await transfer(); // Trusted standalone adapter fixtures.
    }
    permit.validate(binding.claims, {requiresModel: binding.requiresModel});
    const started = await this.service.store.withProject(ref.projectId,async records=>{
      permit.validate(binding.claims,{requiresModel:binding.requiresModel});
      const current=await records.read('operations',operation.id),head=await records.read('tasks',operation.taskId);
      invariant(current?.inputHash===operation.inputHash&&current.requestHash===operation.requestHash&&head?.currentOperationRef===operation.id&&!current.resultRef&&!TERMINAL[current.status],
        'CONTENT_TASK_LINK_MISSING','Native startup lost its exact unfinished task/input head.');
      // Resume may already have entered the same worker while description was
      // awaited. Keep its current turn/control metadata and avoid a second
      // revision write; the native runner coalesces the existing local owner.
      if(current.status==='running'&&current.executionStarted===true)return current;
      return records.save('operations',current.id,{...recordData(current),status:'running',executionStarted:true},current.revision);
    });
    permit.validate(binding.claims, {requiresModel: binding.requiresModel});
    // A returned ACK is not a final content outcome. Reconcile observes the
    // entire native cycle, including acceptance and independent post-review.
    return {ref,operation:started,input,binding};
  }

  async start(ref,permit){return this.runner.start(await this.prepareStart(ref,permit),permit);}

  async control(ref, command) {
    const {operation} = await this.read(ref, {verifyRuntime: command.action === "resume"});
    invariant(["pause", "resume", "cancel"].includes(command.action), "INVALID_QUEUE_CONTROL", "Unsupported content control.");
    if (TERMINAL[operation.status]) return;
    if(command.nativeIntent?.kind==='content-general'){invariant(operation.generalExecutionControl?.commandId===command.nativeIntent.commandId&&operation.generalExecutionControl.fingerprint===command.nativeIntent.fingerprint,'EXECUTION_CONTROL_SUPERSEDED','Native Content intent was superseded.');await command.beforeEffect?.(ref);command.assertEffectCurrent?.();if(command.action==='pause'||command.action==='resume'&&(operation.executionStopProofRequired||this.runner.active?.get(ref.ownerId)&&!this.runner.active.get(ref.ownerId).localStopped))return;}
    if(command.action==='resume'&&operation.executionStopProofRequired||command.action==='pause'&&operation.generalExecutionControl&&operation.executionStopProofRequired)return;
    if (command.action === "cancel" && operation.executionStarted !== true && operation.status === "created") {
      if(typeof this.runner?.quiescent==="function"){
        const proof=await this.runner.quiescent(ref);
        invariant(proof.effectStopped===true && proof.notStarted===true,"CONTENT_NATIVE_STOP_REQUIRED","An admitted or unknown startup cannot be cancelled as never started.");
      }
      return this.service.store.save(ref.projectId, "operations", operation.id, {...recordData(operation), status: "cancelled", notStarted: true}, operation.revision);
    }
    invariant(this.runner && typeof this.runner.control === "function", "CONTENT_RUNTIME_NOT_READY", "Content native control is not available.");
    const permit = command.action === "resume" ? this.permitFor?.(ref) : null;
    if (command.action === "resume") invariant(permit, "CYCLE_LEASE_REQUIRED", "Content resume needs the current parent grant.");
    if(command.action==="resume" && operation.executionStarted!==true && !operation.turn){
      // A failed/paused head transfer has not entered a worker. Repair exactly
      // the same native startup metadata before the existing Resume handler.
      const proof=typeof this.runner.quiescent==="function" ? await this.runner.quiescent(ref) : null;
      invariant(proof?.effectStopped===true && proof.notStarted===true,"CONTENT_NATIVE_STOP_REQUIRED","Unfinished native startup must prove no admitted invocation before repair.");
      const started=await this.prepareStart(ref,permit);return this.runner.control(started,command,permit);
    }
    return this.runner.control({ref, operation}, command, permit);
  }

  async reconcile(ref) {
    return require('./metadata-access').withMetadataObservation(async()=>{
    let saved;
    try { saved = await this.read(ref, {verifyRuntime: false}); }
    catch (error) {
      if (!this.retainedClaims(ref)) throw error;
      return {...ref, terminal: false, unconfirmed: true, effectStopped: false, effectActive: false, nativeError: error.code || "CONTENT_READ_FAILED"};
    }
    const {operation} = saved;
    if(operation.executionStarted!==true && ["created","cancelled"].includes(operation.status) && typeof this.runner?.quiescent==="function"){
      const proof=await this.runner.quiescent(ref);if(!proof.effectStopped)return {...ref,...proof,terminal:false,unconfirmed:true};
      if(operation.status==="cancelled")return {...ref,...proof,terminal:true,state:"cancelled"};
      const job=this.coordinator?.queue?.snapshot().jobs.find(job=>job.projectId===ref.projectId && job.ownerType===ref.ownerType && job.ownerId===ref.ownerId);
      return {...ref,...proof,terminal:false,state:null,resumeRequired:Boolean(job?.resourceLease && job.state!=="waiting")};
    }
    if (operation.executionStarted !== true && ["created", "cancelled"].includes(operation.status)) {
      return {...ref, terminal: operation.status === "cancelled", state: operation.status === "cancelled" ? "cancelled" : null, notStarted: true, effectStopped: true, effectActive: false, resumeSafe: true};
    }
    if (!this.runner || typeof this.runner.observe !== "function") return {...ref, terminal: false, unconfirmed: true, effectStopped: false, effectActive: false};
    const observation = await this.runner.observe({ref, operation});
    invariant(observation && typeof observation.effectStopped === "boolean" && typeof observation.effectActive === "boolean" && !(observation.effectStopped && observation.effectActive),
      "NATIVE_OBSERVATION_REQUIRED", "Content needs actual native effect observation.");
    const state = TERMINAL[operation.status] || null;
    // Native observer must confirm the whole-cycle final receipt, not just a
    // settled turn/finished child. Unknown observation retains the reservation.
    const terminal = Boolean(state && observation.cycleTerminal === true && observation.effectStopped);
    return {...observation, ...ref, state: terminal ? state : null, terminal, unconfirmed: !terminal && observation.unknown === true};
    });
  }
}

module.exports = {ContentQueueAdapter, contentReference: reference};
