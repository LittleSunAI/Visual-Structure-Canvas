'use strict';
const {createHash}=require('node:crypto');
const fail=(code,message)=>Object.assign(Error(message),{code});
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
class AdvisorWorkflowSteps{
 constructor({store,center}){Object.assign(this,{store,center});}
 async readStep(draft){
  const address=draft.receipt,task=await this.store.readTaskReadonly(draft.projectId,address.taskId),run=await this.store.readRunStateReadonly(draft.projectId,address.runId);
  if(!task||task.recordStatus!=='ACTIVE'||task.selectedRunId!==address.runId||run?.projectId!==draft.projectId||run.taskId!==address.taskId||run.runId!==address.runId)throw fail('TARGET_MISMATCH','Прежнее внедрение больше не является выбранной задачей этого поручения.');
  if(run.executionParent||run.status!=='PAUSED'||run.executionStopProofRequired||run.activeWorkItemIds.length||run.mutationLease)return {available:false,reason:'Продолжение доступно только после подтверждённой паузы этого внедрения.'};
  return {available:true,action:'workflow-resume',nativeRevision:run.stateRevision,taskRevision:task.transferRevision,lifecycleRevision:task.lifecycleRevision||0,runId:run.runId,taskId:run.taskId,stateHash:hash([task.lifecycleRevision,task.transferRevision,run])};
 }
 async advanceStep(draft,step,{assertCurrent}){
  const current=await this.readStep(draft);assertCurrent();
  if(!current.available||current.stateHash!==step.stateHash||current.nativeRevision!==step.nativeRevision)throw fail('STALE_REVISION','Состояние внедрения изменилось; прочитайте его заново.');
  const session=await this.center.openSession(draft.projectId);
  const beforeCommit=async()=>{assertCurrent();const latest=await this.readStep(draft);assertCurrent();if(!latest.available||latest.stateHash!==step.stateHash)throw fail('STALE_REVISION','Новая команда или изменение задачи отменили прежнее продолжение.');};
  try{
   await this.center.command(session.projectCenterSessionId,{commandId:step.commandId,projectCenterSessionId:session.projectCenterSessionId,projectId:draft.projectId,projectTaskId:step.taskId,type:'RESUME_RUN',expectedTaskRevision:step.taskRevision,expectedLifecycleRevision:step.lifecycleRevision,expectedRunRevision:step.nativeRevision,payload:{runId:step.runId}},{beforeCommit});
   return {accepted:true,projectId:draft.projectId,ownerType:'project-workflow',nativeKind:'workflow-task',ownerId:step.taskId,taskId:step.taskId,runId:step.runId};
  }finally{this.center.closeSession(session.projectCenterSessionId);}
 }
}
module.exports={AdvisorWorkflowSteps};
