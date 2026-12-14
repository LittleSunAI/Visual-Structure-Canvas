'use strict';
const {invariant}=require('../multi-project/errors'),{physicalPath}=require('../multi-project/model-source-permissions');
const {readNativeTurnHistory}=require('../codex/managed-terminal-processes');

// UI preparation uses its saved job address and the existing SDK/Windows drain.
// No provider start/resume, second executor or renderer-supplied process identity.
class UiDesignTurnProcesses {
 constructor({store,chatService,context}){Object.assign(this,{store,chatService,context});}
 async inspect(taskId,jobId,{stop=false,checkpoint=false,threadId,turnId}={}){
  const context=this.context(),state=await this.store.read(taskId),job=state.jobs.find(j=>j.id===jobId);
  invariant(state.projectId===context.projectId&&job?.threadId&&job.turnId,'NATIVE_STOP_UNCONFIRMED','UI process proof needs its saved task/job/thread/turn.');
  invariant((threadId===undefined||threadId===job.threadId)&&(turnId===undefined||turnId===job.turnId),'NATIVE_STOP_UNCONFIRMED','UI stop belongs to a different native turn.');
  const binding=job.queueInvocation,identity=JSON.stringify([job.id,job.role,job.threadId,job.turnId,binding?.commandId]);
  const validateReceipt=async()=>{
   const current=this.context(),saved=await this.store.read(taskId),latest=saved.jobs.find(j=>j.id===jobId),b=latest?.queueInvocation;
   invariant(current.projectId===context.projectId&&physicalPath(current.sourceRoot)===physicalPath(context.sourceRoot)&&physicalPath(current.workingRoot||current.sourceRoot)===physicalPath(context.workingRoot||context.sourceRoot)&&physicalPath(current.canvasStoreRoot)===physicalPath(context.canvasStoreRoot)&&saved.projectId===context.projectId&&JSON.stringify([latest?.id,latest?.role,latest?.threadId,latest?.turnId,b?.commandId])===identity,'NATIVE_STOP_UNCONFIRMED','UI process address changed while observing.');
   if(b)invariant(b.sourceRoot===physicalPath(context.sourceRoot)&&b.workingRoot===physicalPath(context.workingRoot||context.sourceRoot)&&b.storeRoot===physicalPath(this.store.root),'NATIVE_STOP_UNCONFIRMED','UI queue binding differs from its original roots.');
  };
  await validateReceipt();const owner=await this.chatService.registry.threadOwner(context.sourceRoot,job.threadId);
  invariant(owner?.kind==='ui-design'&&owner.ownerId===taskId&&owner.taskId===taskId&&owner.role===job.role&&owner.channel===job.role,'NATIVE_STOP_UNCONFIRMED','Native UI thread belongs to another task or role.');
  const readHistory=()=>readNativeTurnHistory(()=>this.chatService.historyService.read(job.threadId),validateReceipt,{liveStop:stop});
  // Latest, not merely a matching historic turn. A newer unacknowledged effect
  // cannot be stopped or covered by the old job's terminal result.
  const latest=await readHistory(),turn=latest.thread?.turns?.at(-1);
  invariant(latest.thread?.id===job.threadId&&turn?.id===job.turnId&&['inProgress','in_progress','completed','interrupted','failed'].includes(turn.status),'NATIVE_STOP_UNCONFIRMED','UI saved job is not the latest observable native turn.');
  if(!stop&&['inProgress','in_progress'].includes(turn.status))return {effectActive:true,effectStopped:false,unknown:false};
  if(stop&&['completed','interrupted','failed'].includes(turn.status)){
   // A repeated Pause after cold startup must reuse exact durable stop proof.
   // An unloaded SDK thread alone is not proof, and is never resumed here.
   const proof=await this.chatService.inspectManagedTerminalProcesses({projectRoot:context.sourceRoot,threadId:job.threadId,owner,expectedTurnId:job.turnId,recordCheckpoint:true,stop:false,validateReceipt});
   if(proof.effectStopped&&!proof.effectActive&&!proof.unknown)return proof;
  }
  return this.chatService.inspectManagedTerminalProcesses({projectRoot:context.sourceRoot,threadId:job.threadId,owner,expectedTurnId:job.turnId,recordCheckpoint:stop||checkpoint,stop,validateReceipt,
   interrupt:stop?async()=>{const read=await readHistory(),current=read.thread?.turns?.at(-1);await validateReceipt();invariant(read.thread?.id===job.threadId&&current?.id===job.turnId,'NATIVE_STOP_UNCONFIRMED','Latest native turn changed before interruption.');if(['inProgress','in_progress'].includes(current.status))await this.chatService.interruptRecordedTurn(job.threadId,job.turnId);else invariant(['completed','interrupted','failed'].includes(current.status),'NATIVE_STOP_UNCONFIRMED','Native turn cannot confirm interruption.');}:null});
 }
}
module.exports={UiDesignTurnProcesses};
