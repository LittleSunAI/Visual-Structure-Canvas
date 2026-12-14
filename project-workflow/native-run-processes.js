"use strict";
const {ContentNativeRunProcesses}=require("../project-content/native-run-processes");
const {invariant}=require("../multi-project/errors");
// Only native continuation storage supplies this checkpoint to the scheduler.
function confirmedUnstartedUiThread(run,value){return run?.executionParent?.ownerType==='ui-design'&&value?.schemaVersion==='ProjectWorkContinuation.v1'&&value.projectId===run.projectId&&value.runId===run.runId&&run.workItems?.[value.workItemId]?.workItemId===value.workItemId&&typeof value.threadId==='string'&&value.threadId.length>0&&value.firstTurnStarted===false&&value.startUnconfirmed===false&&value.startRequestedAt==null&&!value.turnId&&!value.lastTurnId&&['dispatch-preparing','thread-selected'].includes(value.phase);}

// Ordinary Workflow uses the same native SDK/Windows drain as linked Content.
// Authority comes from its own task and immutable transfer, never a UI thread ID.
class NativeWorkflowRunProcesses extends ContentNativeRunProcesses {
 constructor({store,receipts,chatService,projectRoot,readSnapshot,terminalProcesses=null,resolveParent=null}) {
  super({store,receipts,chatService,projectRoot,terminalProcesses,
   bindingForRun:run=>({projectId:run.projectId,taskId:run.taskId,runId:run.runId,transferRevision:run.transferRevision,taskSnapshot:run.documentRefs?.taskSnapshot,executionParent:run.executionParent||null}),
   validateRun:async(projectId,run)=>{
    if(resolveParent){invariant(run.projectId===projectId&&run.executionParent?.ownerType==="ui-design","NATIVE_OWNER_UNCONFIRMED","Linked UI process proof requires its original owner.");await resolveParent(run);return;}
    invariant(run.projectId===projectId&&!run.executionParent,"NATIVE_OWNER_UNCONFIRMED","Ordinary process proof cannot adopt a linked owner.");
    const task=await store.readTask(projectId,run.taskId),snapshot=await readSnapshot(projectId,run.documentRefs?.taskSnapshot),meta=snapshot?.artifact?.metadata;
    invariant(task?.projectId===projectId&&task.taskId===run.taskId&&task.runIds?.includes(run.runId)&&/^ProjectTaskTransfer\.v[1-5]$/.test(meta?.schemaVersion||"")&&meta.projectId===projectId&&meta.taskId===run.taskId&&meta.runId===run.runId&&meta.transferRevision===run.transferRevision&&!meta.executionParent,"NATIVE_OWNER_UNCONFIRMED","Native task/run and immutable transfer do not match.");
   },
   validateContinuation:async({run,item,value,addresses})=>{
    const hasReceipt=[...addresses.values()].some(address=>address.workItemIds.includes(item.workItemId));
    let legacyContextFault=false;
    if(!value&&item.attemptNo>0&&!hasReceipt&&run.executionParent?.ownerType==="ui-design"&&run.stage==="SOURCE_IDEA_CHECK"){
     // The initial UI-parent build's Content-only context provider failed
     // before thread selection. Require both the verified native journal and
     // no registered native thread for this exact task/role; absence alone fails.
     const events=await store.readRunEvents(run.projectId,run.runId),dispatch=[...events].reverse().find(e=>e.type==="DISPATCH_STARTED"&&e.workItemId===item.workItemId&&e.generation===run.generation),after=dispatch?events.slice(events.indexOf(dispatch)+1):[];
     const fault=after.find(e=>e.type==="WORK_QUEUED"&&e.workItemId===item.workItemId&&e.payload?.command==="RECOVER_WORK"&&e.payload.evidenceRef===`dispatch-error:CONTENT_ROOT_MISSING:${dispatch.payload?.invokeKey}`);
     if(fault&&!after.some(e=>e.workItemId===item.workItemId&&["DISPATCH_STARTED","RESULT_RECEIVED","RECEIPTS_CAPTURED"].includes(e.type))){const bucket=await chatService.registry.get(await projectRoot(run.projectId));legacyContextFault=bucket&&Object.values(bucket.threadOwners||{}).every(owner=>owner.kind!=="project-workflow"||owner.taskId!==run.taskId||owner.role!==item.role);}
    }
    invariant(value||item.attemptNo===0||hasReceipt||legacyContextFault,"NATIVE_STOP_UNCONFIRMED","Attempted native work lost its dispatch continuation and receipt.");
    if(value&&!value.threadId)invariant(!value.startUnconfirmed&&!value.firstTurnStarted&&!value.turnId&&!value.lastTurnId&&["dispatch-preparing","thread-creating","waiting-capacity"].includes(value.phase),"NATIVE_STOP_UNCONFIRMED","Missing thread ID cannot prove an unknown native start stopped.");
   },
   resolveAddress:async({threadId,address,stop,run})=>{
    // No turn ID is a dispatch fault window, not an idle-turn shortcut. A
    // preceding completed receipt cannot cover an unacknowledged newer start.
    const continuationValues=await Promise.all(Object.values(run.workItems).map(item=>receipts.readContinuation({projectId:run.projectId,runId:run.runId,workItemId:item.workItemId,includeBaseline:false})));
    const unknown=continuationValues.filter(value=>value?.threadId===threadId&&value.startUnconfirmed&&!value.turnId);
    if(address.turnId&&!unknown.length)return address;
    const pristine=continuationValues.filter(value=>value?.threadId===threadId);
    const neverStarted=value=>value?.schemaVersion==='ProjectWorkContinuation.v1'&&['dispatch-preparing','thread-selected'].includes(value.phase)&&value.firstTurnStarted===false&&value.startUnconfirmed===false&&value.startRequestedAt==null&&!value.turnId&&!value.lastTurnId;
    if(!address.turnId&&pristine.length&&pristine.every(neverStarted)){
     // SDK cannot list turns of a freshly created thread with no first turn.
     // The awaited start barrier is unsent: this thread cannot own a process
     // from a model turn yet. A cold SDK reports it as notLoaded rather than
     // idle. This exact proof never applies after a start attempt or lost ACK.
     const root=await projectRoot(run.projectId),owner=await chatService.registry.threadOwner(root,threadId);
     invariant(owner?.kind==='project-workflow'&&owner.taskId===run.taskId&&owner.role===address.role,'CONTENT_NATIVE_OWNER_REQUIRED','Pristine thread belongs to another native role.');
     const validateReceipt=async()=>{for(const value of pristine){const current=await receipts.readContinuation({projectId:run.projectId,runId:run.runId,workItemId:value.workItemId,includeBaseline:false});invariant(current?.threadId===threadId&&neverStarted(current),'NATIVE_STOP_UNCONFIRMED','Native first-start barrier changed during empty-thread proof.');}};
     await validateReceipt();let thread,coldNotLoaded=false;
     try{({thread}=await chatService.connectionService.getRpc().request('thread/read',{threadId,includeTurns:false}));}
     catch(error){
      // A never-started thread has no rollout to reload after a cold SDK.
      // Accept only its exact protocol representation, with the awaited
      // durable first-start barrier still unsent before and after the read.
      if(error?.code==='rpc_error'&&String(error.message).trim()===`thread/read: thread not loaded: ${threadId}`)coldNotLoaded=true;else throw error;
     }
     await validateReceipt();
     invariant(coldNotLoaded||thread?.id===threadId&&['idle','notLoaded'].includes(thread.status?.type)&&Array.isArray(thread.turns)&&thread.turns.length===0,'NATIVE_STOP_UNCONFIRMED','First native thread is not demonstrably unsent.');
     return {...address,notStarted:true,validateReceipt};
    }
    for(const value of unknown){
     const age=Date.now()-Date.parse(value.startRequestedAt||"");
     invariant(Number.isFinite(age)&&age>=10000,"NATIVE_STOP_UNCONFIRMED","Native turn/start ACK is still unresolved.");
    }
    const observed=await chatService.observeManagedTurn(threadId,null);
    invariant(["active","terminal"].includes(observed?.outcome)&&(!observed.turnId||typeof observed.turnId==="string"),"NATIVE_STOP_UNCONFIRMED","Latest native turn is not observable.");
    invariant(stop||observed.outcome==="terminal","NATIVE_STOP_UNCONFIRMED","Latest native turn is still active.");
    invariant(!unknown.length||observed.turnId&&unknown.every(value=>observed.turnId!==value.lastTurnId),"NATIVE_STOP_UNCONFIRMED","Absence or the preceding turn cannot settle an unacknowledged newer start.");
    return {...address,turnId:observed.turnId||null};
   }
  });
  this.pendingProcessProofs=new Set();
 }
 trackProcessProof(action){
  const pending=Promise.resolve().then(action);this.pendingProcessProofs.add(pending);
  return pending.finally(()=>this.pendingProcessProofs.delete(pending));
 }
 checkpoint(projectId,run,native){return this.trackProcessProof(()=>super.checkpoint(projectId,run,native));}
 stop(projectId,run){return this.trackProcessProof(()=>super.stop(projectId,run));}
 async waitForIdle(){while(this.pendingProcessProofs.size)await Promise.allSettled([...this.pendingProcessProofs]);}
}
module.exports={NativeWorkflowRunProcesses,confirmedUnstartedUiThread};
