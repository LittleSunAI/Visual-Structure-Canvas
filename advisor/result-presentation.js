"use strict";
const fail=(message)=>Object.assign(Error(message),{code:"ADVISOR_RESULT_UNAVAILABLE"});

// Timeline records contain only a native identity. Image bytes are fetched by
// the trusted renderer on demand, never appended to a model prompt or copied
// into a second material library. Viewing cannot release an execution gate.
class AdvisorResultPresentation{
 constructor(runtime){this.runtime=runtime;}
 async reference(event){
  if(event?.source!=="ui-design"||event.type!=="reminder"||!event.requestId)return null;
  const request=(await this.runtime.documents.get("notes")).entries.find(e=>e.id===event.requestId);
  if(!request||request.kind!=="assistant-request"||request.requestRevision!==event.requestRevision||request.archivedAt||request.state==="cancelled"||request.accountGeneration!==this.runtime.accountGeneration()||request.lastOccurrenceRef!==event.sourceId)return null;
  const condition=request.condition,result=request.resultRef;
  if(condition?.toolId!=="ui-design"||condition.projectId!==event.projectId||condition.taskId!==event.taskId||!result?.jobId||!result.version)return null;
  return {kind:"native-result-images",sourceId:event.sourceId,requestId:request.id,requestRevision:request.requestRevision,projectId:condition.projectId,taskId:condition.taskId,role:condition.role,jobId:result.jobId,version:result.version};
 }
 async read({eventId}={}){
  if(typeof eventId!=="string"||!eventId||eventId.length>4000)throw fail("Не указан адрес сообщения результата.");
  const frame=await this.runtime.canvasBridge.frame(),message=await this.runtime.timeline.find(eventId),input=(await this.runtime.textInputsStore.get()).entries.find(e=>e.id===eventId);
  if(message?.kind!=="system"||message.inputMode!=="system"||input?.origin!=="event"||!input.eventSourceId)throw fail("Изображения доступны только у подтверждённого события результата.");
  const event=await this.runtime.activityQueue.find(input.eventSourceId),reference=await this.reference(event);
  if(!reference||!message.sourceRefs?.some(r=>JSON.stringify(r)===JSON.stringify(reference)))throw fail("Этот результат изменён или больше не доступен в текущем разговоре.");
  if(!frame.projects.some(p=>p.projectId===reference.projectId))throw fail("Проект результата не открыт в разрешённой области.");
  const adapter=this.runtime.canvasBridge.launchAdapters["ui-design"];
  if(!adapter?.readResultImages)throw fail("Просмотр материалов этого владельца ещё не подключён.");
  const result=await adapter.readResultImages(reference,{assertCurrent:this.runtime.canvasBridge.commitGuard(frame)});
  await this.runtime.canvasBridge.assertFrame(frame);
  return {...result,projectId:reference.projectId,taskId:reference.taskId,jobId:reference.jobId,version:reference.version,executionChanged:false};
 }
}
module.exports={AdvisorResultPresentation};
