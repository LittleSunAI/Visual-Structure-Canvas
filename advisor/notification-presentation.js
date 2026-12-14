"use strict";

const {eventSummary}=require("./event-delivery");
const {audible}=require("../ui/advisor-notifications");

// Rendering a fact must never acquire a model slot or wait for a conversation.
class AdvisorNotificationPresentation {
  constructor(runtime){
    this.runtime=runtime;
    this.startedAt=runtime.clock();
    this.baseline=new Set();
    this.running=null;
    this.requested=false;
    this.failures=new Map();
  }

  async initialize(){
    const stored=await this.runtime.activityQueue.store.get();
    this.baseline=new Set(stored.items.map(item=>item.sourceId));
  }

  schedule(){
    this.requested=true;
    if(this.running)return this.running;
    this.running=this.drain().finally(()=>{this.running=null;});
    return this.running;
  }

  async acknowledge({sourceId,conversationEpoch,accountGeneration}={}){
    const runtime=this.runtime;
    if(conversationEpoch!==runtime.manifestStore.value.conversationEpoch||accountGeneration!==runtime.accountGeneration())return {stale:true};
    const event=await runtime.activityQueue.find(sourceId);
    if(!event?.presentation||event.presentation.epoch!==conversationEpoch)return {stale:true};
    await runtime.activityQueue.handled(sourceId);
    await runtime.conditionalRequests.handled(event);
    return {presented:true};
  }

  async drain(){
    const runtime=this.runtime;
    while(this.requested){
      this.requested=false;
      if(!runtime.initialized||runtime.availability==="off"||runtime.conversationChanging)return;
      const manifest=await runtime.manifestStore.get();
      const epoch=manifest.conversationEpoch,account=runtime.accountGeneration();
      const assertCurrent=()=>{
        if(runtime.availability==="off"||runtime.conversationChanging||runtime.manifestStore.value.conversationEpoch!==epoch||runtime.accountGeneration()!==account)
          throw Object.assign(Error("Разговор уведомления изменился."),{code:"ADVISOR_EVENT_STALE"});
      };
      const settings=await runtime.settingsStore.get();
      const roots=await runtime.liveProjectRoots();
      const assignments=(await runtime.documents.get("assignments")).entries;
      const autonomous=item=>item.type==="question"&&assignments.some(entry=>
        entry.id===item.workItemId&&(entry.acceptedLaunch||entry.launchPassport)?.questionMode==="advisor_answers"||
        entry.id===item.assignmentId&&entry.mode==="direct"&&entry.questionMode==="advisor_answers");
      const page=await runtime.activityQueue.list({limit:200,projectIds:roots.map(root=>root.projectId),includeDelivered:true,
        eligible:item=>item.delivery!=="resolved"&&!item.presentation&&!autonomous(item)&&(!this.baseline.has(item.sourceId)||["question","error"].includes(item.type))&&
          (this.failures.get(item.sourceId)?.retryAt||0)<=runtime.clock()});
      for(const item of page.items){
        try{
          assertCurrent();
          if(!await runtime.conditionalRequests.eventCurrent(item)){
            await runtime.activityQueue.resolve(item.sourceId);
            continue;
          }
          const historical=this.baseline.has(item.sourceId)||item.historical===true||Date.parse(item.at)<this.startedAt;
          const id=`notification:${item.sourceId}`;
          const project=roots.find(root=>root.projectId===item.projectId);
          const request=item.requestId?(await runtime.documents.get("notes")).entries.find(entry=>entry.id===item.requestId&&entry.requestRevision===item.requestRevision):null;
          const summary=item.type==="reminder"?request?.text||item.text:eventSummary(item);
          const title=project?.name?`${summary} ${project.name}`:summary;
          const reference=await runtime.resultPresentation.reference(item);
          const event=await runtime.timeline.append({eventId:id,threadId:manifest.advisorThreadId,
            kind:"system",inputMode:"system",status:"final",text:title,createdAt:item.at,finalizedAt:item.at,
            projectRefs:item.projectId?[item.projectId]:[],sourceRefs:[{kind:"canvas-attention",sourceId:item.sourceId,summary:title},...(reference?[reference]:[])]},{assertCurrent});
          await runtime.saveTextInput({id,origin:"event",eventSourceId:item.sourceId,state:"completed",startRequested:false});
          await runtime.activityQueue.store.update(null,current=>{
            const stored=current.items.find(value=>value.sourceId===item.sourceId);
            if(stored)stored.presentation={eventId:id,epoch,at:new Date(runtime.clock()).toISOString(),historical};
            return current;
          },{assertCurrent});
          if(!event.duplicate)runtime.emit("message",{event,conversationEpoch:epoch,accountGeneration:account});
          if(!historical&&!event.duplicate&&audible(item,settings)){
            runtime.emit("completed-reply",{threadId:manifest.advisorThreadId,conversationEpoch:epoch,accountGeneration:account,
              notificationId:item.sourceId,eventId:id,text:title,notificationType:item.type});
          }
          this.failures.delete(item.sourceId);
        }catch(error){
          if(error.code==="ADVISOR_EVENT_STALE")throw error;
          const attempts=(this.failures.get(item.sourceId)?.attempts||0)+1;
          const delay=Math.min(30000,1000*2**Math.min(attempts,5));
          this.failures.set(item.sourceId,{attempts,retryAt:runtime.clock()+delay});
          const timer=setTimeout(()=>void this.schedule().catch(()=>{}),delay);timer.unref?.();
          runtime.emit("delivery-error",{code:error.code||"ADVISOR_NOTIFICATION_FAILED",message:error.message});
        }
      }
    }
  }
}

module.exports={AdvisorNotificationPresentation};
