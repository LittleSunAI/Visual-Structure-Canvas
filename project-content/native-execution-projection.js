'use strict';
const {invariant}=require('../multi-project/errors');
const {safeId,clone,fingerprint}=require('./contracts');
const {contentReference}=require('./queue-adapter');
const {projectProgress}=require('../project-workflow/project-progress');
const {activityTexts,completedToolCaption}=require('../codex/activity-progress');

// Native receipts and current public messages remain the only chat canon.
// This reader never selects/resumes a thread, starts work, or releases a hold.
class ContentNativeExecutionProjection {
 constructor({adapter,workflowLinks,turnReceipts,readEvents,liveReader=async()=>null}){Object.assign(this,{adapter,workflowLinks,turnReceipts,readEvents,liveReader});this.pending=new Map();}
 async read(projectId,taskId,operation=null){
  safeId(projectId);safeId(taskId);
  const detail=await this.adapter.service.task(projectId,taskId),op=detail.operation;
  invariant(!operation||operation.projectId===projectId&&operation.taskId===taskId&&operation.id===op?.id&&operation.inputHash===op.inputHash&&fingerprint(operation.handoffs||[])===fingerprint(op.handoffs||[]),'CONTENT_TARGET_MISMATCH','Native execution belongs to another current content task.');
  const key=fingerprint({projectId,taskId,id:op?.id||null,inputHash:op?.inputHash||null,handoffs:op?.handoffs||[]});
  if(!this.pending.has(key)){const reading=Promise.resolve().then(()=>this.readBound(projectId,taskId,op)).finally(()=>{if(this.pending.get(key)===reading)this.pending.delete(key);});this.pending.set(key,reading);}
  // Share only in-flight IO. Each caller owns its projection; no stale cache
  // or duplicate native history is persisted after settlement.
  return clone(await this.pending.get(key));
 }
 async readBound(projectId,taskId,op){
  if(!op?.handoffs?.some(h=>h.native))return {available:false,reason:'Применение ещё не передано дочернему Внедрению.',messages:[],total:0};
  const ref=contentReference(op),captured=fingerprint(op.handoffs),runs=[],messages=[],threads=new Set();let live=null;
  for(const handoff of op.handoffs){
   if(!handoff.native)continue;
   const run=await this.workflowLinks.readRun(projectId,handoff.native.runId);
   invariant(run&&run.projectId===projectId&&run.runId===handoff.native.runId&&run.taskId===handoff.childTaskId&&run.executionParent?.ownerId===op.id&&run.executionParent.handoffId===handoff.handoffId,'CONTENT_PARENT_UNCONFIRMED','Native projection cannot substitute another child.');
   await this.workflowLinks.resolveRunParent(run);
   const receipts=await this.turnReceipts.listForRun({projectId,runId:run.runId});
   for(const receipt of receipts){
    const value=receipt.payload,item=run.workItems?.[value?.workItemId];
    invariant(value?.schemaVersion==='ProjectTurnReceipt.v1'&&value.projectId===projectId&&value.runId===run.runId&&item&&value.threadId&&value.turnId,'CONTENT_NATIVE_RECEIPT_MISMATCH','Native channel receipt belongs to a different run or work item.');
    safeId(value.workItemId);safeId(value.threadId);safeId(value.turnId);
    invariant(receipt.reference===`project-turns/${projectId}/${value.threadId}/${value.turnId}.json`&&item.workItemId===value.workItemId&&Array.isArray(value.activities),'CONTENT_NATIVE_RECEIPT_MISMATCH','Native receipt address or work item identity differs from its payload.');
    threads.add(value.threadId);const id=`${run.runId}:${value.workItemId}:${value.threadId}:${value.turnId}`;
    const add=(suffix,text,kind,toolCaption)=>{if(typeof text==='string'&&text.trim())messages.push({id:`${id}:${suffix}`,speaker:'assistant',kind,text,nativeRole:item.role,runId:run.runId,workItemId:item.workItemId,threadId:value.threadId,turnId:value.turnId,at:value.recordedAt||'',...(toolCaption?{toolCaption}:{})});};
    for(const [index,activity]of(value.activities||[]).entries())add(`activity-${index}`,activityTexts(activity,'completed').detailedText,'activity',completedToolCaption(activity));
    add('answer',typeof value.rawResponse==='string'?value.rawResponse:value.structuredOutput?JSON.stringify(value.structuredOutput):null,'answer');
   }
   runs.push({runId:run.runId,taskId:run.taskId,handoffId:handoff.handoffId,stateRevision:run.stateRevision,status:run.status,stage:run.stage,activeWorkItemIds:run.activeWorkItemIds||[],progress:projectProgress(run,await this.readEvents(projectId,run.runId))});
   if(handoff===op.handoffs.at(-1))live=await this.liveReader(projectId,run);
  }
  // Navigation, a new operation, or a correction published during an async
  // read must not put the old child's history into the current document.
  const current=await this.adapter.service.task(projectId,taskId);
  invariant(current.operation?.id===ref.ownerId&&current.operation.inputHash===op.inputHash&&fingerprint(current.operation.handoffs)===captured,'CONTENT_NATIVE_PROJECTION_CHANGED','Linked execution changed while its history was loading.');
  for(const row of runs){const run=await this.workflowLinks.readRun(projectId,row.runId);await this.workflowLinks.resolveRunParent(run);}
  messages.sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id));
  const total=messages.length,partial=total>100||messages.some(m=>m.text.length>4000),last=runs.at(-1);
  return clone({available:true,operationId:op.id,readOnly:true,sendSupported:false,runs,currentRun:last,threadIds:[...threads],threadId:threads.size===1?[...threads][0]:null,channelRevision:last.stateRevision,total,partial,messages:messages.slice(-100).map(m=>({...m,text:m.text.slice(0,4000)})),live:live||null,terminalProof:false});
 }
 async conversation(projectId,taskId,{beforeId=null,limit=100}={}){
  invariant(Number.isSafeInteger(limit)&&limit>=1&&limit<=100,'CONTENT_INVALID_CURSOR','Native history pages are bounded.');
  const projection=await this.read(projectId,taskId);
  // The bounded native projection is an honest recent view, not a second
  // stored history with fabricated older-page cursors.
  invariant(beforeId===null,'CONTENT_INVALID_CURSOR','Older native history is not available through this recent projection.');
  return clone({projectId,taskId,role:'executor',readOnly:true,sendSupported:false,threadId:projection.threadId||null,channelRevision:projection.channelRevision||0,total:projection.total,beforeId:null,partial:projection.partial||projection.messages.length>limit,messages:projection.messages.slice(-limit),live:projection.live||null,available:projection.available,reason:projection.reason||null});
 }
}
module.exports={ContentNativeExecutionProjection};
