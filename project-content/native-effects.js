"use strict";
const {invariant}=require("../multi-project/errors");
const {fingerprint}=require("./contracts");
const {turnTag}=require("./role-transport");

// Observation/control of one native role invocation. This never declares the
// Content cycle terminal, publishes a result, releases resources or sends a model.
class ContentNativeEffects {
  constructor({adapter,receipts,chatService,terminalProcesses=null}) {Object.assign(this,{adapter,receipts,chatService,terminalProcesses});}
  inspectProcesses(ref,request){return this.terminalProcesses?this.terminalProcesses.inspect(ref.projectId,request):this.chatService.inspectManagedTerminalProcesses(request);}
  async assertOwner(ref,binding,turn) {
    invariant(typeof this.chatService.registry?.assertThreadOwner==="function" && typeof this.chatService.managedConversationOwner==="function","CONTENT_NATIVE_OWNER_REQUIRED","Native observation needs the exact conversation owner.");
    await this.chatService.registry.assertThreadOwner(binding.sourceRoot,turn.threadId,this.chatService.managedConversationOwner({ownerKind:"project-content",ownerId:`${ref.projectId}:${ref.nativeRef.taskId}`,taskId:ref.nativeRef.taskId,role:turn.role}));
  }
  async resolve(ref) {
    const saved=await this.adapter.read(ref,{verifyRuntime:false}),{operation,binding}=saved,turn=operation.turn;
    invariant(turn && turn.role!=="executor","CONTENT_NATIVE_UNCONFIRMED","No addressed role invocation has been recorded.");
    if(turn.receiptRef) {
      const receipt=await this.receipts.readReceipt(ref,operation);
      if(receipt.native.status==="not-started")return {...saved,turn,checkpoint:{...receipt.native,terminal:true},receipt};
      await this.assertOwner(ref,binding,turn);
      return {...saved,turn,checkpoint:{...receipt.native,terminal:true},receipt};
    }
    invariant(turn.threadId && turn.startRequested,"CONTENT_NATIVE_UNCONFIRMED","Missing thread/start acknowledgement is not proof of an absent native effect.");
    await this.assertOwner(ref,binding,turn);
    const checkpoint=turn.turnId
      ? await this.chatService.readManagedTurnCheckpoint(turn.threadId,turn.turnId)
      : await this.chatService.readManagedTurnByTag({threadId:turn.threadId,tag:turnTag(turn.id),projectRoot:binding.sourceRoot,ownerOptions:{ownerKind:"project-content",ownerId:`${ref.projectId}:${ref.nativeRef.taskId}`,taskId:ref.nativeRef.taskId,role:turn.role}});
    invariant(checkpoint?.threadId===turn.threadId && checkpoint.turnId && (!turn.turnId || checkpoint.turnId===turn.turnId),"CONTENT_NATIVE_UNCONFIRMED","Native observation must identify the exact invocation, not the latest turn.");
    return {...saved,turn,checkpoint};
  }
  proof(value) {
    const {turn,checkpoint}=value,stopped=checkpoint.terminal===true && ["completed","interrupted","failed","not-started"].includes(checkpoint.status),active=checkpoint.status==="inProgress" && checkpoint.terminal!==true;
    return {invocationId:turn.id,threadId:checkpoint.threadId||null,turnId:checkpoint.turnId||null,nativeStatus:checkpoint.status,effectStopped:stopped,effectActive:active,unknown:!stopped&&!active,resumeSafe:stopped,notStarted:checkpoint.status==="not-started",cycleTerminal:false};
  }
  async observeTurn(ref) {
    try{
      const value=await this.resolve(ref),proof=this.proof(value);
      if(proof.effectStopped&&!proof.notStarted&&typeof this.chatService.inspectManagedTerminalProcesses==='function'){
        const processes=await this.inspectProcesses(ref,{projectRoot:value.binding.sourceRoot,threadId:proof.threadId,expectedTurnId:proof.turnId,owner:this.chatService.managedConversationOwner({ownerKind:'project-content',ownerId:`${ref.projectId}:${ref.nativeRef.taskId}`,taskId:ref.nativeRef.taskId,role:value.turn.role})});
        if(!processes.effectStopped)return {...proof,effectStopped:false,effectActive:processes.effectActive===true,unknown:processes.effectActive!==true,resumeSafe:false};
      }
      return proof;
    }
    catch(error){return {effectStopped:false,effectActive:false,unknown:true,resumeSafe:false,cycleTerminal:false,nativeError:error.code||"CONTENT_NATIVE_OBSERVATION_FAILED"};}
  }
  async requestStop(ref) {
    const selected=await this.resolve(ref),proof=this.proof(selected);
    if(proof.notStarted)return {...proof,interruptRequested:false};
    invariant(proof.threadId && proof.turnId,"CONTENT_NATIVE_UNCONFIRMED","An interrupt needs the exact native turn ID.");
    // Recheck after asynchronous history/owner reads. A late stop cannot target
    // a newer invocation, input or resource binding of the same task.
    const current=await this.adapter.read(ref,{verifyRuntime:false});
    invariant(current.operation.turn?.id===selected.turn.id && current.operation.inputHash===selected.operation.inputHash && fingerprint(current.binding)===fingerprint(selected.binding),"CONTENT_TURN_TARGET_MISMATCH","Stop belongs to an obsolete invocation.");
    await this.assertOwner(ref,current.binding,selected.turn);
    // An exact terminal receipt still needs process proof. After restart that
    // proof may be the existing stopped-turn checkpoint plus actual history;
    // do not request a new stop of an already proven quiescent native turn.
    if(proof.effectStopped){
      const stopped=await this.observeTurn(ref);
      if(stopped.effectStopped){
        invariant(stopped.invocationId===selected.turn.id,'CONTENT_TURN_TARGET_MISMATCH','A stopped proof cannot acknowledge another invocation.');
        return {...stopped,interruptRequested:false};
      }
    }
    if(typeof this.chatService.inspectManagedTerminalProcesses==='function')await this.inspectProcesses(ref,{projectRoot:current.binding.sourceRoot,threadId:proof.threadId,expectedTurnId:proof.effectStopped?proof.turnId:null,owner:this.chatService.managedConversationOwner({ownerKind:'project-content',ownerId:`${ref.projectId}:${ref.nativeRef.taskId}`,taskId:ref.nativeRef.taskId,role:selected.turn.role}),stop:true,interrupt:proof.effectStopped?null:()=>this.chatService.interruptRecordedTurn(proof.threadId,proof.turnId)});
    else if(!proof.effectStopped)await this.chatService.interruptRecordedTurn(proof.threadId,proof.turnId);
    const observed=await this.observeTurn(ref);
    invariant(!observed.invocationId || observed.invocationId===selected.turn.id,"CONTENT_TURN_TARGET_MISMATCH","A stop response cannot reconcile another invocation.");
    return {...observed,interruptRequested:!proof.effectStopped}; // Turn ACK alone never means stopped.
  }
}
module.exports={ContentNativeEffects};
