'use strict';
const {invariant}=require('../multi-project/errors');
const {fingerprint}=require('./contracts');
const {withMetadataObservation,isMetadataObservation}=require('./metadata-access');

// Inspect the existing child's native continuations/receipts. No thread ID
// comes from the renderer and no second native job is created here.
class ContentNativeRunProcesses{
 constructor({store,receipts,chatService,projectRoot,resolveParent,terminalProcesses=null,validateRun=null,bindingForRun=null,validateContinuation=null,resolveAddress=null}){Object.assign(this,{store,receipts,chatService,projectRoot,resolveParent,terminalProcesses,validateRun,bindingForRun,validateContinuation,resolveAddress});}
 async stop(projectId,run){
  // A paused child may already have exact SDK/OS stop evidence. Its native
  // logical STOP must still commit; repeating physical termination against
  // an unloaded thread cannot replace that evidence or manufacture new proof.
  let proof;
  try{proof=await withMetadataObservation(()=>this.inspect(projectId,run));}
  catch(error){if(!['NATIVE_STOP_UNCONFIRMED','CONTENT_NATIVE_UNCONFIRMED','CONTENT_METADATA_NOT_READY','rpc_error','rpc_timeout'].includes(error.code))throw error;}
  if(proof?.effectStopped===true&&proof.effectActive===false)return proof;
  return this.inspect(projectId,run,{stop:true});
 }
 async checkpoint(projectId,run,native){
  invariant(!isMetadataObservation(),'CONTENT_METADATA_SCOPE_REQUIRED','Passive recovery cannot create terminal checkpoints.');
  invariant(native?.threadId&&native?.turnId,'CONTENT_NATIVE_RECEIPT_MISMATCH','Terminal checkpoint needs the exact completed native address.');
  return this.inspect(projectId,run,{checkpoint:native});
 }
 async inspect(projectId,run,{stop=false,checkpoint=null}={}){
  const inspect=async()=>{
  const validate=async value=>{if(this.validateRun)return this.validateRun(projectId,value);invariant(value.projectId===projectId&&value.executionParent?.ownerType==='project-content','CONTENT_PARENT_UNCONFIRMED','Process proof needs the linked Content owner.');await this.resolveParent(value);};
  const identity=value=>this.bindingForRun?this.bindingForRun(value):value.executionParent;
  await validate(run);
  const binding=fingerprint(identity(run)),addresses=new Map(),root=await this.projectRoot(projectId);
  const add=(value)=>{
   const item=run.workItems[value.workItemId];
   invariant(value.projectId===projectId&&value.runId===run.runId&&item&&item.workItemId===value.workItemId,'CONTENT_NATIVE_RECEIPT_MISMATCH','Process proof belongs to another native work item.');
   if(!value.threadId)return;
   const old=addresses.get(value.threadId);
   invariant(!old||old.role===item.role,'CONTENT_NATIVE_OWNER_REQUIRED','One native thread cannot represent different roles.');
   // Native scheduler saves dispatch-preparing before provider admission and
   // clears turnId while retaining lastTurnId. Its awaited turn-starting
   // barrier must commit before any new turn RPC. Only this unsent boundary
   // can use the preceding exact turn's existing live stop checkpoint.
   const preceding=value.schemaVersion==='ProjectWorkContinuation.v1'&&value.phase==='dispatch-preparing'&&value.firstTurnStarted===true&&value.startUnconfirmed===false&&value.startRequestedAt==null&&!value.turnId&&typeof value.lastTurnId==='string'&&value.lastTurnId?value.lastTurnId:null;
   addresses.set(value.threadId,{role:item.role,workItemIds:[...new Set([...(old?.workItemIds||[]),item.workItemId])],turnId:value.turnId||old?.turnId||preceding||null});
  };
  for(const receipt of await this.receipts.listForRun({projectId,runId:run.runId}))add(receipt.payload);
  for(const item of Object.values(run.workItems)){
   const value=await this.receipts.readContinuation({projectId,runId:run.runId,workItemId:item.workItemId,includeBaseline:false});if(this.validateContinuation)await this.validateContinuation({run,item,value,addresses});if(value)add(value);
  }
  if(checkpoint)invariant(addresses.get(checkpoint.threadId)?.turnId===checkpoint.turnId,'CONTENT_NATIVE_RECEIPT_MISMATCH','Completed turn differs from its durable linked continuation.');
  const current=async()=>{
   const latest=await this.store.readRunState(projectId,run.runId);
   invariant(latest?.taskId===run.taskId&&fingerprint(identity(latest))===binding,'CONTENT_PARENT_UNCONFIRMED','Native process owner changed during observation.');
   await validate(latest);
  };
  const proofs=[];
  if(addresses.size)await this.chatService.connectionService?.ensureAuthenticated?.();
  for(const [threadId,savedAddress]of addresses){
   const address=this.resolveAddress?await this.resolveAddress({threadId,address:savedAddress,stop,run}):savedAddress;
   if(checkpoint&&threadId!==checkpoint.threadId)continue;
   const owner=await this.chatService.registry.threadOwner(root,threadId);
   invariant(owner?.kind==='project-workflow'&&owner.taskId===run.taskId&&owner.role===address.role,'CONTENT_NATIVE_OWNER_REQUIRED','Native process thread belongs to a different task or role.');
   await current();
   if(address.notStarted){await address.validateReceipt();await current();proofs.push({effectStopped:true,effectActive:false,notStarted:true});continue;}
   const inspect=request=>this.terminalProcesses?this.terminalProcesses.inspect(projectId,request):this.chatService.inspectManagedTerminalProcesses({...request,recordCheckpoint:stop||Boolean(checkpoint)});
   proofs.push(await inspect({projectRoot:root,threadId,owner,expectedTurnId:address.turnId,stop,validateReceipt:async()=>{await current();await address.validateReceipt?.();},interrupt:stop&&address.turnId?async()=>{
    await current();const observed=await this.chatService.observeManagedTurn(threadId,address.turnId);
    invariant(['active','terminal'].includes(observed.outcome),'NATIVE_STOP_UNCONFIRMED','Exact native turn interruption is unknown.');
    if(observed.outcome==='active')await this.chatService.interruptRecordedTurn(threadId,address.turnId);
   }:null}));
  }
  await current();
  return {effectStopped:proofs.every(p=>p.effectStopped&&!p.effectActive&&p.unknown!==true),effectActive:proofs.some(p=>p.effectActive)};
  };
  return stop||checkpoint?inspect():withMetadataObservation(inspect);
 }
}
module.exports={ContentNativeRunProcesses};
