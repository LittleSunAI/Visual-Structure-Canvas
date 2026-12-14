'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const {invariant}=require('../multi-project/errors');
const {withMetadataObservation}=require('./metadata-access');

// A projection over native child controls/observations, never a second queue,
// loop or copied phase/status store. Native children stopped != parent finished:
// preparation/review/correction and parent local effects remain separate proof.
class ContentApplicationChildren{
 constructor({adapter,workflowLinks}){Object.assign(this,{adapter,workflowLinks});}
 async observe(ref){
  return withMetadataObservation(async()=>{
  const base={nativeOnly:true,cycleTerminal:false,resumeSafe:false};
  try{
   const saved=await this.adapter.read(ref,{verifyRuntime:false});
   invariant(isApplicationOperation(saved.operation),'CONTENT_APPLICATION_NOT_READY','Observe only the addressed native application children.');
   const children=[];
   for(const handoff of saved.operation.handoffs||[]){
    if(!handoff.native){children.push({handoffId:handoff.handoffId,runId:null,bindingPending:true});continue;}
    // Binding precedes immutable snapshot/run publication. Only this exact
    // live host transfer is activity during that window; after settle/crash a
    // missing run remains unknown. This never grants dispatch or stopped proof.
    if(this.workflowLinks.isTransferActive?.(ref.projectId,ref.ownerId,handoff.handoffId)){
     children.push({handoffId:handoff.handoffId,runId:handoff.native.runId,terminal:false,effectStopped:false,effectActive:true,unknown:false});continue;
    }
    invariant(typeof this.workflowLinks.readRun==='function'&&typeof this.workflowLinks.observeChild==='function','CONTENT_CHILD_CONTROL_UNAVAILABLE','Native child observation is unavailable.');
    const run=await this.workflowLinks.readRun(ref.projectId,handoff.native.runId);
    invariant(run,'CONTENT_PARENT_UNCONFIRMED','Missing bound run is an unknown result, never stopped proof.');
    await this.workflowLinks.resolveRunParent(run);
    const proof=await this.workflowLinks.observeChild(ref.projectId,handoff);
    invariant(proof&&typeof proof.effectStopped==='boolean'&&typeof proof.effectActive==='boolean','CONTENT_CHILD_STOP_UNCONFIRMED','Native child observer returned no effect proof.');
    children.push({handoffId:handoff.handoffId,runId:run.runId,status:run.status,terminal:proof.terminal===true,effectStopped:proof.effectStopped,effectActive:proof.effectActive,unknown:proof.unknown===true});
   }
   // Unbound reservations have not granted a native run; their parent host
   // work must independently drain before pause/cancel can be acknowledged.
   const bound=children.filter(child=>child.runId),effectActive=bound.some(child=>child.effectActive),effectStopped=bound.every(child=>child.effectStopped&&!child.effectActive&&!child.unknown);
   return {...base,children,effectActive,effectStopped,unknown:bound.some(child=>child.unknown)||!effectStopped&&!effectActive,nativeChildrenStopped:effectStopped,nativeChildrenTerminal:children.length>0&&children.every(child=>child.terminal&&child.effectStopped&&!child.effectActive&&!child.unknown)};
  }catch(error){return {...base,children:[],effectActive:false,effectStopped:false,nativeChildrenStopped:false,nativeChildrenTerminal:false,unknown:true,nativeError:error.code||'CONTENT_CHILD_STOP_UNCONFIRMED'};}
  });
 }
 async control(ref,command){
  invariant(['pause','resume','cancel'].includes(command?.action),'INVALID_QUEUE_CONTROL','Unknown native application control.');
  const saved=await this.adapter.read(ref,{verifyRuntime:false});invariant(isApplicationOperation(saved.operation),'CONTENT_APPLICATION_NOT_READY','Control only the addressed native application children.');
  await this.workflowLinks.controlChildren(ref.projectId,ref.ownerId,command);
  // The return of controlChildren is merely ACK; only the original native
  // observer can confirm effects stopped. The parent cycle stays nonterminal.
  return this.observe(ref);
 }
}
module.exports={ContentApplicationChildren};
