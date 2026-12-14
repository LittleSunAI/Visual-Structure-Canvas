"use strict";

const path=require("node:path");
const {AtomicRevisionStore}=require("./atomic-revision-store");

const PRIORITY={critical:0,high:1,normal:2,background:3};
const priorityName={0:"critical",1:"high",2:"normal",3:"background"};
const now=()=>new Date().toISOString();
function classify({event,state}){
  if(state?.pendingQuestion&&["RUN_WAITING","QUESTION_OPENED"].includes(event?.type))return {type:"question",priority:"high",text:"Внедрение ожидает ответа на вопрос."};
  if(state?.status==="NEEDS_ATTENTION"&&event?.type==="RUN_WAITING")return {type:"error",priority:state.activeIncident?.severity==="critical"?"critical":"high",text:"Внедрение требует внимания."};
  if(event?.type==="RUN_COMPLETED")return {type:"completed",priority:"high",text:"Внедрение завершено."};
  if(event?.type==="RUN_STOPPED")return {type:"stopped",priority:"high",text:"Внедрение остановлено."};
  if(event?.type==="RUN_PAUSED")return {type:"paused",priority:"normal",text:"Внедрение поставлено на паузу."};
  if(event?.type==="RUN_CREATED"||event?.type==="RUN_RESUMED")return {type:"started",priority:"normal",text:"Внедрение запущено."};
  if(event?.payload?.fromStage&&event?.payload?.toStage&&event.payload.fromStage!==event.payload.toStage)return {type:"stage",priority:"normal",text:`Этап внедрения: ${state?.stage||"обновлён"}.`};
  if(event?.type==="WORK_DONE")return {type:"progress",priority:"background",text:"Завершена часть работы."};
  return null;
}
function sorted(items){return [...items].sort((a,b)=>PRIORITY[a.priority]-PRIORITY[b.priority]||a.at.localeCompare(b.at)||a.sourceId.localeCompare(b.sourceId));}

class AdvisorActivityQueue{
  constructor({root,clock=Date.now}={}){this.clock=clock;this.store=new AtomicRevisionStore({filePath:path.join(root,"activity-inbox.json"),clock,initialValue:()=>({schemaVersion:1,revision:0,updatedAt:new Date(0).toISOString(),items:[]}),validate:value=>Array.isArray(value.items)});}
  async initialize(){await this.store.load();if((await this.store.get()).items.some(item=>item.notificationAttempt?.state==="sending"))await this.store.update(null,current=>{for(const item of current.items)if(item.notificationAttempt?.state==="sending")item.notificationAttempt.state="uncertain";return current;});}
  async insert(entry){
    if(!entry?.sourceId||!Object.hasOwn(PRIORITY,entry.priority))throw new Error("Activity source and priority are required.");
    let inserted=false;
    await this.store.update(null,current=>{
      if(current.items.some(item=>item.sourceId===entry.sourceId)||(current.processedSourceIds||[]).includes(entry.sourceId))return current;
      current.items.push({sourceId:entry.sourceId,source:entry.source,type:entry.type,priority:entry.priority,at:entry.at||new Date(this.clock()).toISOString(),projectId:entry.projectId||null,taskId:entry.taskId||null,runId:entry.runId||null,workItemId:entry.workItemId||null,assignmentId:entry.assignmentId||null,questionId:entry.questionId||null,questionRevision:entry.questionRevision??null,requestId:entry.requestId||null,requestRevision:entry.requestRevision??null,text:String(entry.text||"").slice(0,180),delivery:"pending",deliveredAt:null,notificationDeliveredAt:null});inserted=true;return current;
    });return {inserted,sourceId:entry.sourceId};
  }
  async projectTransition({event,state,workItemId=null}={}){
    if(!event?.eventId||!state?.projectId||!state?.runId)return {inserted:false};
    const kind=classify({event,state});if(!kind)return {inserted:false};
    const sourceId=kind.type==="question"?`project:question:${state.projectId}:${state.runId}:${state.pendingQuestion.questionId}:${state.pendingQuestion.revision}`:kind.type==="completed"?`project:completed:${state.projectId}:${state.runId}`:kind.type==="error"&&state.activeIncident?.incidentId?`project:incident:${state.projectId}:${state.runId}:${state.activeIncident.incidentId}`:`project:${event.eventId}`;
    return this.insert({sourceId,source:"project-workflow",projectId:state.projectId,taskId:state.taskId,runId:state.runId,workItemId,questionId:kind.type==="question"?state.pendingQuestion.questionId:null,questionRevision:kind.type==="question"?state.pendingQuestion.revision:null,type:kind.type,priority:kind.priority,text:kind.text,at:event.at||state.updatedAt||new Date(this.clock()).toISOString()});
  }
  async analysisResult({assignmentId,projectId=null,workItemId=null,turnId=null}={}){
    if(!assignmentId)throw new Error("Analysis result needs assignment ID.");
    return this.insert({sourceId:`analysis:${assignmentId}:${turnId||"latest"}`,source:"advisor-analysis",projectId,assignmentId,workItemId,type:"analysis-result",priority:"high",text:"Аналитик завершил ответ.",at:new Date(this.clock()).toISOString()});
  }
  async list({limit=20,includeDelivered=false,projectIds=null,eligible=null}={}){
    const current=await this.store.get(),allowed=projectIds?new Set(projectIds):null;
    const items=sorted(current.items.filter(item=>(includeDelivered||item.delivery==="pending")&&(!allowed||!item.projectId||allowed.has(item.projectId))&&(!eligible||eligible(item))));
    return {revision:current.revision,total:items.length,items:items.slice(0,Math.max(1,Math.min(100,Number(limit)||20)))};
  }
  async claimNotification(sourceId,{attemptId,sessionId}){
    await this.store.update(null,current=>{const item=current.items.find(value=>value.sourceId===sourceId);if(!item||item.delivery!=="pending"||item.notificationDeliveredAt||item.notificationAttempt)throw Object.assign(new Error("Уведомление уже принято или исход прошлой озвучки не подтверждён."),{code:"ADVISOR_NOTIFICATION_ALREADY_ATTEMPTED"});item.notificationAttempt={attemptId,sessionId,state:"sending",startedAt:new Date(this.clock()).toISOString()};return current;});
  }
  async notificationOutcome(sourceId,{attemptId,outcome}){
    await this.store.update(null,current=>{const item=current.items.find(value=>value.sourceId===sourceId);if(!item||item.notificationAttempt?.attemptId!==attemptId)return current;if(outcome==="observed-quiet-tail"){item.notificationAttempt.state="delivered";item.notificationAttempt.confirmation="local-audio-and-transcript-quiet-tail";item.notificationDeliveredAt||=new Date(this.clock()).toISOString();if(item.type!=="question"){item.delivery="delivered";item.deliveredAt=item.notificationDeliveredAt;}}else if(item.notificationAttempt.state!=="delivered")item.notificationAttempt.state="uncertain";return this.compact(current);});
  }
  async retryNotification(sourceId){await this.store.update(null,current=>{const item=current.items.find(value=>value.sourceId===sourceId);if(item?.notificationAttempt?.state!=="uncertain")throw new Error("Уведомление не ожидает повторной озвучки.");delete item.notificationAttempt;return current;});}
  async delivered(sourceId){
    await this.store.update(null,current=>{const item=current.items.find(value=>value.sourceId===sourceId);if(item&&item.delivery==="pending"){item.notificationDeliveredAt||=new Date(this.clock()).toISOString();if(item.type!=="question"){item.delivery="delivered";item.deliveredAt=item.notificationDeliveredAt;}}return this.compact(current);});
  }
  async find(sourceId){return (await this.store.get()).items.find(item=>item.sourceId===sourceId)||null;}
  async handled(sourceId,{notifyUser,inputId}={}){await this.store.update(null,current=>{const item=current.items.find(value=>value.sourceId===sourceId);if(item){item.processing={state:"handled",at:new Date(this.clock()).toISOString(),...(notifyUser===false?{notifyUser:false,inputId:inputId||null}:{})};}return current;});}
  async observeNative(records,{projectIds=[]}={}){
    let inserted=0;
    await this.store.update(null,current=>{
      current.observedNative||={};current.observedProjects||=[];const knownProjects=new Set(current.observedProjects);
      for(const record of records){
        // Center projects queue admission pauses as waiting-user. That is not
        // an owner question: preserve the owner's own status for attention.
        // A genuine owner question/error/result remains actionable under pause.
        const queuePause=record.status==='waiting-user'&&['GLOBAL_PAUSE','PROJECT_PAUSE','TASK_PAUSE'].includes(record.execution?.pauseReasonCode);
        const status=queuePause&&typeof record.nativeStatus==='string'?record.nativeStatus:record.status;
        const identity=Object.fromEntries(["projectId","ownerType","ownerId","nativeKind","nativeProjectId","taskId","runId","jobId","attemptId","sessionId","threadId","turnId","workspaceId"].filter(k=>record[k]!==undefined).map(k=>[k,record[k]]));
        const key=require("node:crypto").createHash("sha256").update(JSON.stringify(identity)).digest("hex"),version=JSON.stringify([record.sourceRevision??record.revision??null,status,record.phase,record.reasonCode]),prior=current.observedNative[key];
        if(prior===version)continue;current.observedNative[key]=version;
        const type=["ready-unread","completed"].includes(status)?"completed":status==="error"?"error":status==="waiting-user"?"question":["paused","stopped"].includes(status)?status:null;
        if(!type||prior===undefined&&!knownProjects.has(record.projectId)&&!["error","question"].includes(type))continue;
        const sourceId=`native:${key}:${require("node:crypto").createHash("sha256").update(version).digest("hex")}`;
        if(current.items.some(item=>item.sourceId===sourceId)||(current.processedSourceIds||[]).includes(sourceId))continue;
        current.items.push({sourceId,source:record.ownerType,type,priority:"high",at:new Date(this.clock()).toISOString(),projectId:record.projectId,nativeTarget:identity,text:`${record.ownerType}: ${status}. Прочитайте актуальный результат/вопрос владельца через Центр.`,delivery:"pending",deliveredAt:null,notificationDeliveredAt:null});inserted++;
      }
      current.observedProjects=[...new Set([...current.observedProjects,...projectIds])];return current;
    });return {inserted};
  }
  async resolve(sourceId){await this.store.update(null,current=>{const item=current.items.find(value=>value.sourceId===sourceId);if(item){item.delivery="resolved";item.deliveredAt=new Date(this.clock()).toISOString();}return this.compact(current);});}
  compact(current){
    const candidates=current.items.filter(item=>(item.processing?.state==="handled"&&item.type!=="question"||item.delivery==="resolved")&&item.type!=="error").sort((a,b)=>String(b.deliveredAt||b.at).localeCompare(String(a.deliveredAt||a.at)));
    const removed=new Set(candidates.slice(200).map(item=>item.sourceId));
    if(removed.size){current.processedSourceIds=[...new Set([...(current.processedSourceIds||[]),...removed])];current.items=current.items.filter(item=>!removed.has(item.sourceId));}return current;
  }
  async reconcileQuestion({projectId,runId,pendingQuestion}){
    await this.store.update(null,current=>{for(const item of current.items)if(item.type==="question"&&item.projectId===projectId&&item.runId===runId&&item.delivery==="pending"&&(item.questionId!==pendingQuestion?.questionId||String(item.questionRevision??item.sourceId.split(":").at(-1))!==String(pendingQuestion?.revision))){item.delivery="resolved";item.deliveredAt=new Date(this.clock()).toISOString();}return this.compact(current);});
  }
}

module.exports={AdvisorActivityQueue,PRIORITY,priorityName,classify};
