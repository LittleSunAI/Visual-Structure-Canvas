"use strict";
const {isApplicationOperation}=require('./paired-application-input');
const {invariant}=require("../multi-project/errors");
const {fingerprint,safeId}=require("./contracts");
const {messageIdFor}=require("./conversations");
const turnTag=id=>`CanvasContent invocation ${safeId(id)}`;

const unknown=(turn,cause=null)=>Object.assign(new Error("The saved native invocation needs exact reconciliation; it must not be sent again."),{code:"CONTENT_NATIVE_UNCONFIRMED",nativeEffectUnknown:true,nativeThreadId:turn?.threadId||null,nativeTurnId:turn?.turnId||null,...(cause?{cause}:{})});
const compactResult=result=>result?Object.fromEntries(["response","structuredOutput","modelId","reasoningEffort","usage","turnCommentary","activities","staticInstructionHash","instructionDelivery","instructionBootstrapApplied"].filter(key=>result[key]!==undefined).map(key=>[key,result[key]])):null;

// Exactly one provider invocation, using the existing chat service. Scheduling,
// worker continuation and whole-cycle completion belong to the native owner.
class ContentRoleTransport {
  constructor({adapter,turns,receipts,conversations,chatService,admission,providerAccess=null,terminalProcesses=null}) {
    Object.assign(this,{adapter,turns,receipts,conversations,chatService,admission,providerAccess,terminalProcesses});this.active=new Map();
  }
  async confirmProcesses(ref,binding,turn){
    if(!this.terminalProcesses)return;
    const stopped=await this.terminalProcesses.inspect(ref.projectId,{projectRoot:binding.sourceRoot,threadId:turn.threadId,expectedTurnId:turn.turnId,owner:this.chatService.managedConversationOwner({ownerKind:'project-content',ownerId:`${ref.projectId}:${ref.nativeRef.taskId}`,taskId:ref.nativeRef.taskId,role:turn.role})});
    invariant(stopped.effectStopped&&!stopped.effectActive,'NATIVE_STOP_UNCONFIRMED','Completed native response still has unconfirmed processes.');
  }
  dispatchFacts(ref,turn) {
    const selected=turn?.admissionRef,request=selected && this.admission.snapshot().requests.find(value=>value.leaseId===selected.leaseId && value.projectId===ref.projectId && value.ownerType===selected.ownerType && value.ownerId===selected.ownerId && value.idempotencyKey===selected.commandId && value.resourceParent?.parentOwnerType===ref.ownerType && value.resourceParent?.parentOwnerId===ref.ownerId);
    const native=request?.nativeDispatch;
    return native?.threadId===turn.threadId ? {...turn,turnId:turn.turnId||native.turnId||null} : turn;
  }
  send(request) {
    const key=`${request.ref.projectId}/${request.ref.nativeRef.taskId}/${request.role}`;
    invariant(!this.active.has(key),"CONTENT_ROLE_BUSY","Additional messages must remain in the addressed mailbox until this turn settles.");
    const pending=this.execute(request).finally(()=>{if(this.active.get(key)===pending)this.active.delete(key);});this.active.set(key,pending);return pending;
  }
  async execute({ref,role,permit,signal=null,afterTurnId=null,makeMessage,prepared=null}) {
    const saved=await this.adapter.read(ref),current=saved.operation.turn;
    const reviewInputRef=isApplicationOperation(saved.operation)?prepared?.link||null:null;
    const priorChannel=await this.adapter.service.store.read(ref.projectId,'channels',require('./conversations').channelIdFor(ref.nativeRef.taskId,role));
    const unstartedOrigin=current?.receiptRef?.nativeStatus==='not-started'&&current.role===role?await require('./unstarted-channel-handoff').readUnstartedChannelOrigin({store:this.adapter.service.store,projectId:ref.projectId,operation:saved.operation,role,channel:priorChannel}):null;
    let turn=current?.role===role && current.afterTurnId===afterTurnId ? current : await this.receipts.begin(ref,role,permit,{afterTurnId,reviewInputRef,...(unstartedOrigin?{unstartedThreadId:unstartedOrigin.native.threadId}:{})});
    if(isApplicationOperation(saved.operation))invariant(role==='implementation-reviewer'&&reviewInputRef&&fingerprint(turn.reviewInputRef||null)===fingerprint(reviewInputRef),'CONTENT_APPLICATION_REVIEW_CHANGED','Replay cannot attach a prior reviewer response to another candidate.');
    invariant(saved.input.roleAssignments?.[role] && fingerprint(turn.promptRef)===fingerprint(saved.input.roleAssignments[role].promptRef),"CONTENT_TURN_IDENTITY_CHANGED","Native invocation lost its captured role instruction.");
    if(turn.receiptRef)return this.recover(ref,turn.id);
    if(turn.startRequested)return this.recover(ref,turn.id);
    if(turn.threadCreating && !turn.threadId)throw unknown(turn);
    invariant(typeof makeMessage==="function","CONTENT_ROLE_MESSAGE_REQUIRED","A native role needs its addressed context builder.");
    return this.turns.run({ref,role,permit,signal,prepared},async({options,input,pin,admitted})=>{
      const lease=permit.validate(saved.binding.claims,{requiresModel:true});
      await this.receipts.checkpoint(ref,turn.id,{type:"admission-selected",leaseId:admitted.lease.leaseId},lease);
      let result,channel,nativeCalled=false;
      try {
        channel=await this.conversations.read(ref.projectId,ref.nativeRef.taskId,{role});const message=await makeMessage({input,turn,pin});
        invariant(typeof message==="string" && message.trim(),"CONTENT_ROLE_MESSAGE_REQUIRED","Native context builder returned no message.");
        const capturedMessage=turn.sequence===1 ? await this.adapter.service.store.read(ref.projectId,"chat-messages",messageIdFor(ref.nativeRef.taskId,role,"user",ref.ownerId)) : null;
        // New intake messages already exist before queue ACK; old invocations
        // retain their original turn-based message identity on recovery.
        await this.conversations.append(ref.projectId,ref.nativeRef.taskId,{role,speaker:"user",clientRequestId:capturedMessage?ref.ownerId:turn.id,text:turn.sequence===1?input.request.payload.text||message:message,attachments:input.request.payload.attachments||[]});
        nativeCalled=true;
        result=await this.chatService.sendTaskMessage({text:`${message}\n\n${turnTag(turn.id)}`},{...options,
          threadId:turn.threadId||(isApplicationOperation(saved.operation)?null:channel.threadId)||null,appliedInstructionHash:channel.appliedInstructionHash,includeTurnCommentary:true,...(unstartedOrigin?{confirmedUnstartedThreadId:unstartedOrigin.native.threadId}:{}),
          onThreadCreating:()=>this.receipts.checkpoint(ref,turn.id,{type:"thread-creating"},lease),
          onThreadCreated:threadId=>this.receipts.checkpoint(ref,turn.id,{type:"thread-selected",threadId},lease),
          onThreadSelected:async threadId=>{
            await this.receipts.checkpoint(ref,turn.id,{type:"thread-selected",threadId},lease);
            const replacingUnstarted=unstartedOrigin&&threadId!==unstartedOrigin.native.threadId;
            const validateNative=()=>{this.admission.validateLease(admitted.lease.leaseId,{projectId:ref.projectId,ownerType:'auxiliary',ownerId:admitted.lease.ownerId,requiresModel:true});return permit.validate(saved.binding.claims,{requiresModel:false});};
            await this.conversations.bindThread(ref.projectId,ref.nativeRef.taskId,{role,threadId,workspaceOperationId:options.contentWorkspaceOperationId||(isApplicationOperation(saved.operation)?ref.ownerId:null),workspaceInvocationId:replacingUnstarted?turn.id:options.contentWorkspaceInvocationId||null,signal,...(replacingUnstarted?{unstartedHandoff:{operationId:ref.ownerId,invocationId:turn.id,validateNative}}:isApplicationOperation(saved.operation)?{applicationHandoff:{operationId:ref.ownerId,invocationId:turn.id,validateNative}}:{})});
          },
          onStarting:async()=>{await options.onStarting();await this.receipts.checkpoint(ref,turn.id,{type:"start-requested"},lease);},
          onStarted:async({threadId,turnId})=>{
            await this.receipts.checkpoint(ref,turn.id,{type:"started",threadId,turnId},lease);
            if(this.flushNativeMessages)await this.flushNativeMessages(ref,role,threadId);
          }
        });
        turn=(await this.adapter.read(ref,{verifyRuntime:false})).operation.turn;
        invariant(result?.threadId===turn.threadId && result?.turnId===turn.turnId,"CONTENT_TURN_TARGET_MISMATCH","Provider result belongs to another native invocation.");
        const checkpoint=await this.chatService.readManagedTurnCheckpoint(turn.threadId,turn.turnId);
        invariant(checkpoint.terminal===true && checkpoint.status==="completed" && checkpoint.threadId===turn.threadId && checkpoint.turnId===turn.turnId,"CONTENT_NATIVE_TERMINAL_REQUIRED","A provider response alone does not prove its native terminal.");
         await this.confirmProcesses(ref,saved.binding,turn);
        await this.receipts.finish(ref,turn.id,{native:{...checkpoint,nativeTerminalConfirmed:true},result:{...compactResult(result),priorInstructionHash:channel.appliedInstructionHash}},lease);
      } catch(error) {
        if(!nativeCalled){error.nativeNotDispatched=true;error.nativeEffectUnknown=false;}
        // Close the existing global provider gate before this model lease can
        // settle. Its captured account generation cannot fence a newer account.
        if(this.providerAccess)try{await this.providerAccess.reportCapacityFailure({error,accountGeneration:admitted.lease.accountGeneration});}
        catch(fenceError){error.providerFenceError={code:fenceError.code||"PROVIDER_FENCE_FAILED",message:String(fenceError.message)};}
        const operation=(await this.adapter.read(ref,{verifyRuntime:false})).operation;turn=operation.turn;
        if(turn.receiptRef)throw error; // Publication succeeded; retry only projects that exact receipt.
        if(error.nativeThreadCreationAcknowledged===true && error.nativeNotDispatched===true && error.nativeThreadId && !turn.startRequested && !turn.turnId){
          try{turn=await this.receipts.checkpoint(ref,turn.id,{type:"thread-selected",threadId:error.nativeThreadId},lease);}
          catch(_){throw unknown({...turn,threadId:error.nativeThreadId},error);}
        }
        if(error.nativeNotDispatched===true && error.nativeEffectUnknown!==true && !turn.turnId && (!turn.threadCreating || turn.threadId)) {
          await this.receipts.finishUndispatched(ref,turn.id,error,lease);throw error;
        }
        // The native stream may receive turn/start ACK and then lose its
        // broker persistence ACK before our onStarted callback runs. Those
        // exact trusted error IDs are still evidence of dispatch, not terminal.
        if(!turn.turnId && turn.startRequested && error.nativeEffectUnknown===true && error.nativeThreadId===turn.threadId && error.nativeTurnId) {
          try {turn=await this.receipts.checkpoint(ref,turn.id,{type:"started",threadId:error.nativeThreadId,turnId:error.nativeTurnId},lease);}catch(_) {throw unknown({...turn,turnId:error.nativeTurnId},error);}
        }
        if(turn.turnId) {
          try {
            const checkpoint=await this.chatService.readManagedTurnCheckpoint(turn.threadId,turn.turnId);
            if(checkpoint.terminal===true && checkpoint.threadId===turn.threadId && checkpoint.turnId===turn.turnId) {
               await this.confirmProcesses(ref,saved.binding,turn);
              await this.receipts.finish(ref,turn.id,{native:{...checkpoint,nativeTerminalConfirmed:true},result:compactResult(checkpoint.result)},lease);
              if(checkpoint.status==="completed")return this.projectReceipt(ref,await this.receipts.readReceipt(ref,(await this.adapter.read(ref,{verifyRuntime:false})).operation));
              error.nativeEffectUnknown=false;error.nativeTerminalConfirmed=true;throw error;
            }
          } catch(observationError) {if(observationError===error)throw error;}
        }
        if(turn.startRequested || turn.threadCreating && !turn.threadId || turn.turnId)throw unknown(this.dispatchFacts(ref,turn),error);
        throw error;
      }
      return this.projectReceipt(ref,await this.receipts.readReceipt(ref,(await this.adapter.read(ref,{verifyRuntime:false})).operation));
    });
  }
  async recover(ref,id) {
    let {operation,binding}=await this.adapter.read(ref,{verifyRuntime:false}),turn=operation.turn;
    invariant(turn?.id===id,"CONTENT_TURN_TARGET_MISMATCH","Recovery belongs to another invocation.");
    let receipt;
    if(turn.receiptRef)receipt=await this.receipts.readReceipt(ref,operation);
    else {
      let dispatched=this.dispatchFacts(ref,turn),checkpoint;
      if(!dispatched.threadId)throw unknown(dispatched);
      if(!dispatched.turnId && this.chatService.readManagedTurnByTag) {
        checkpoint=await this.chatService.readManagedTurnByTag({threadId:dispatched.threadId,tag:turnTag(turn.id),projectRoot:binding.sourceRoot,ownerOptions:{ownerKind:"project-content",ownerId:`${ref.projectId}:${ref.nativeRef.taskId}`,taskId:ref.nativeRef.taskId,role:turn.role}});
        if(checkpoint.threadId!==dispatched.threadId || !checkpoint.turnId)throw unknown(dispatched);
        dispatched={...dispatched,turnId:checkpoint.turnId};
      }
      if(!dispatched.turnId)throw unknown(dispatched);
      checkpoint||=await this.chatService.readManagedTurnCheckpoint(dispatched.threadId,dispatched.turnId);
      if(checkpoint.threadId!==dispatched.threadId || checkpoint.turnId!==dispatched.turnId)throw unknown(dispatched);
      const lease=this.receipts.resources.activeForProject(ref.projectId).find(value=>value.ownerType===ref.ownerType && value.ownerId===ref.ownerId);
      this.receipts.ownership(ref,binding,lease); // Unknown startup owners first need native reconciliation.
      if(!turn.turnId)turn=await this.receipts.checkpoint(ref,id,{type:"started",threadId:dispatched.threadId,turnId:dispatched.turnId},lease);
      if(checkpoint.terminal!==true)throw unknown(dispatched);
      await this.confirmProcesses(ref,binding,turn);
      await this.receipts.finish(ref,id,{native:{...checkpoint,nativeTerminalConfirmed:true},result:compactResult(checkpoint.result)},lease);
      operation=(await this.adapter.read(ref,{verifyRuntime:false})).operation;receipt=await this.receipts.readReceipt(ref,operation);
    }
    if(turn.admissionRef) {
      const selected=turn.admissionRef,request=this.admission.snapshot().requests.find(value=>value.leaseId===selected.leaseId);
      invariant(!request || request.projectId===ref.projectId && request.ownerType===selected.ownerType && request.ownerId===selected.ownerId && request.idempotencyKey===selected.commandId && request.resourceParent?.parentOwnerType===ref.ownerType && request.resourceParent?.parentOwnerId===ref.ownerId,"CONTENT_TURN_TARGET_MISMATCH","Receipt cannot release another admitted owner.");
      if(request?.status==="unconfirmed" && receipt.native.status!=="not-started") {
        const native=request.nativeEffect||request.nativeDispatch;
        invariant(native?.threadId===receipt.native.threadId && (!native.turnId || native.turnId===receipt.native.turnId) && (!request.nativeDispatch?.turnId || request.nativeDispatch.turnId===receipt.native.turnId),"CONTENT_TURN_TARGET_MISMATCH","Recovered native proof cannot retarget an acknowledged dispatch.");
        if(!request.nativeEffect?.turnId)await this.admission.release(selected.leaseId,{outcome:"unconfirmed",evidence:{threadId:receipt.native.threadId,turnId:receipt.native.turnId,reasonCode:"CONTENT_RECOVERED_EXACT_INVOCATION"}});
      }
      if(request && receipt.native.status==="not-started" && ["running","pausing","unconfirmed"].includes(request.status)) {
        await this.admission.release(selected.leaseId,{outcome:"stopped",evidence:{nativeNotDispatched:true,projectId:ref.projectId,ownerType:selected.ownerType,ownerId:selected.ownerId,commandId:selected.commandId,threadId:receipt.native.threadId}});
      } else if(request && ["running","pausing"].includes(request.status)) {
        invariant(request.nativeDispatch?.threadId===receipt.native.threadId && request.nativeDispatch?.turnId===receipt.native.turnId,"CONTENT_TURN_TARGET_MISMATCH","Durable release repair needs the exact recorded dispatch.");
        await this.admission.release(selected.leaseId,{outcome:receipt.native.status==="completed"?"completed":receipt.native.status==="interrupted"?"stopped":"error",evidence:{nativeTerminalConfirmed:true,threadId:receipt.native.threadId,turnId:receipt.native.turnId}});
      } else await this.admission.reconcileNativeTurn({threadId:receipt.native.threadId,turnId:receipt.native.turnId,status:receipt.native.status,projectId:ref.projectId,ownerType:selected.ownerType,ownerId:selected.ownerId,commandId:selected.commandId});
    }
    return this.projectReceipt(ref,receipt);
  }
  async projectReceipt(ref,receipt) {
    const {operation}=await this.adapter.read(ref,{verifyRuntime:false}),currentTask=await this.adapter.service.store.read(ref.projectId,"tasks",ref.nativeRef.taskId),result=receipt.result;
    const channel=await this.adapter.service.store.read(ref.projectId,"channels",require("./conversations").channelIdFor(ref.nativeRef.taskId,receipt.role));
    // Seal the original role workspace before another role replaces the current
    // operation turn. A later correction keeps this addressed receipt, never
    // adopts whichever role happened to run last.
    if(channel?.workspaceOperationId===operation.id && channel.workspaceInvocationId===receipt.id && operation.turn?.id===receipt.id && receipt.native.threadId===channel.threadId && (receipt.native.nativeTerminalConfirmed===true || receipt.native.status==="not-started" && receipt.native.nativeNotDispatched===true))
      await this.conversations.bindThread(ref.projectId,ref.nativeRef.taskId,{role:receipt.role,threadId:receipt.native.threadId,workspaceReceiptRef:operation.turn.receiptRef});
    // A late reply remains in its own immutable history. It cannot roll back
    // the instruction checkpoint of a newer invocation/task operation.
    if(currentTask?.currentOperationRef===ref.ownerId && operation.turn?.id===receipt.id && result?.staticInstructionHash)await this.conversations.bindThread(ref.projectId,ref.nativeRef.taskId,{role:receipt.role,threadId:receipt.native.threadId,appliedInstructionHash:result.staticInstructionHash,expectedInstructionHash:result.priorInstructionHash||null});
    if(result?.response?.trim())await this.conversations.append(ref.projectId,ref.nativeRef.taskId,{role:receipt.role,speaker:"assistant",clientRequestId:receipt.id,text:result.response});
    return receipt; // Native terminal != worker complete/reviewer pass/full cycle terminal.
  }
}
module.exports={ContentRoleTransport,turnTag};
