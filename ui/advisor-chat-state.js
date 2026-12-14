"use strict";

// Snapshot refreshes and Live captions share this state to keep a bubble on
// screen while its saved version is still on its way to the renderer.
class AdvisorChatState {
  constructor(){this.presentationAt=new Map();this.lastPresentationAt=0;this.state=null;this.pending=new Map();this.acceptedInputs=new Map();this.captions=new Map();this.codexStream=null;this.archiveView=null;this.archiveRequest=0;}
  acceptSnapshot(next){
    if(!next?.settings||!next?.documents)return false;
    if(this.state&&Number(next.stateVersion)<Number(this.state.stateVersion))return false;
    if(this.state&&(this.state.accountGeneration!==next.accountGeneration||this.state.threadId&&next.threadId&&this.state.threadId!==next.threadId)){this.pending.clear();this.captions.clear();this.codexStream=null;}
    if(this.state&&(this.state.conversationEpoch!==next.conversationEpoch||this.state.accountGeneration!==next.accountGeneration))this.acceptedInputs.clear();
    for(const [id,entry] of this.acceptedInputs)if(next.messageQueue?.revision>=entry.revision)this.acceptedInputs.delete(id);
    const previous=this.state?.timeline,incoming=next.timeline;
    if(previous&&incoming){
      if(incoming.generation<previous.generation||incoming.generation===previous.generation&&incoming.revision<previous.revision)next={...next,timeline:previous};
      else if(incoming.generation>previous.generation){this.pending.clear();this.captions.clear();}
    }
    this.state=next;
    if(this.archiveView&&Array.isArray(next.conversationArchives)&&!next.conversationArchives.some(item=>item.id===this.archiveView.archiveId))this.closeArchive();
    if(!next.busy||this.codexStream?.inputId!==next.activeInputId)this.codexStream=null;
    const timeline=next.timeline,ids=new Set((timeline?.events||[]).map(event=>event.eventId));
    for(const [id,event] of this.pending)if(ids.has(id)||timeline?.generation>event.timelineGeneration||timeline?.generation===event.timelineGeneration&&timeline.revision>=event.timelineRevision)this.pending.delete(id);
    for(const id of ids)this.captions.delete(id);
    return true;
  }
  acceptMessage({event,queuedInput,queueRevision,conversationEpoch,accountGeneration}={}){
    if(!this.state||conversationEpoch!==this.state.conversationEpoch||accountGeneration!==this.state.accountGeneration)return false;
    if(queuedInput?.id){
      if((this.state.messageQueue?.revision??-1)<queueRevision)this.acceptedInputs.set(queuedInput.id,{item:queuedInput,revision:queueRevision});
      return true;
    }
    if(!event?.eventId)return false;
    if(!(this.state.timeline?.events||[]).some(item=>item.eventId===event.eventId)){
      this.pending.set(event.eventId,event);
      if(event.kind==="system"&&!this.presentationAt.has(event.eventId)){
        const now=Date.now(),at=Math.max(now,this.lastPresentationAt+250);
        this.presentationAt.set(event.eventId,at);this.lastPresentationAt=at;
      }
    }
    return true;
  }
  beginArchive(archiveId){const token={archiveId,request:++this.archiveRequest};this.archiveView={...token,loading:true,data:null};return token;}
  acceptArchive(token,data){if(!this.archiveView||this.archiveView.request!==token.request||this.archiveView.archiveId!==token.archiveId)return false;if(!Array.isArray(data?.events))return false;this.archiveView={...token,loading:false,data};return true;}
  closeArchive(){this.archiveRequest++;this.archiveView=null;}
  acceptCodexStream(event){
    if(!event?.inputId||!this.state||this.state.threadId&&event.threadId!==this.state.threadId)return false;
    if(event.conversationEpoch!==undefined){if(event.conversationEpoch!==this.state.conversationEpoch||event.accountGeneration!==this.state.accountGeneration)return false;}
    else if(!this.state.busy||event.inputId!==this.state.activeInputId)return false;
    if(Array.isArray(event.messages)){
      const saved=new Set((this.state.timeline?.events||[]).map(item=>item.eventId));
      for(const item of event.messages){
        if(item.kind!=='assistantMessage'||item.threadId!==event.threadId||!item.eventId||saved.has(item.eventId))continue;
        this.pending.set(item.eventId,{...item,timelineGeneration:this.state.timeline?.generation});
      }
      this.codexStream={inputId:event.inputId,threadId:event.threadId,text:''};return true;
    }
    this.codexStream={inputId:event.inputId,threadId:event.threadId,text:String(event.text||'')};return true;
  }
  acceptTranscript({role,segmentId,delta,final,event}={}){
    if(!segmentId||!["user","assistant"].includes(role))return;
    if(final){
      if(!event?.eventId)return;
      const timeline=this.state?.timeline;
      if(timeline?.generation>event.timelineGeneration){this.captions.delete(segmentId);return;}
      if(!(timeline?.generation===event.timelineGeneration&&timeline.revision>=event.timelineRevision))this.pending.set(event.eventId,event);
      this.captions.delete(segmentId);return;
    }
    const current=this.captions.get(segmentId)||{eventId:segmentId,kind:role==="user"?"userMessage":"assistantMessage",text:"",status:"live"};
    this.captions.set(segmentId,{...current,text:current.text+String(delta||"")});
  }
  events(){
    const events=new Map((this.state?.timeline?.events||[]).map(event=>[event.eventId,event]));
    for(const [id,event] of this.pending)events.set(id,event);
    const ordered=[...events.values()].sort((a,b)=>Number(a.sequence)-Number(b.sequence));
    const cards=new Map();
    for(const event of ordered){
      const previous=event.updatesEventId&&cards.get(event.updatesEventId);
      if(previous){
        const preserved=(previous.sourceRefs||[]).filter(ref=>ref.kind!=="canvas-attention");
        cards.set(previous.eventId,{...previous,...event,eventId:previous.eventId,sequence:previous.sequence,sourceRefs:[...(event.sourceRefs||[]),...preserved]});
      }else cards.set(event.eventId,event);
    }
    const saved=[...cards.values()];
    for(const [id,event] of this.captions)if(!events.has(id))saved.push(event);
    return saved;
  }
  conversationEvents(){
    const events=this.events().filter(event=>(this.presentationAt.get(event.eventId)||0)<=Date.now()),savedIds=new Set(events.map(event=>event.eventId));
    const inputs=new Map((this.state?.messageQueue?.entries||[]).map(item=>[item.id,item]));
    for(const {item} of this.acceptedInputs.values())inputs.set(item.id,item);
    for(const item of inputs.values()){
      if(item.role!=="advisor"||item.epoch!==this.state.conversationEpoch||savedIds.has(item.id)||item.settingsBasis||item.transferCommandId)continue;
      events.push({eventId:item.id,threadId:item.threadId,kind:"userMessage",text:item.text,queuedAt:item.createdAt,queueState:item.state});
    }
    if(this.codexStream?.text){
      const {inputId,threadId,text}=this.codexStream;
      events.push({eventId:"codex-stream",replyTo:inputId,threadId,text,kind:"assistantMessage",status:"streaming"});
    }
    return AdvisorChatState.orderEvents(events);
  }
  static orderEvents(events){
    const roots=[],queued=[],replies=new Map();
    const byId=new Map(events.map(event=>[event.eventId,event]));
    for(const event of events){
      const parent=event.replyTo&&byId.get(event.replyTo);
      if(parent&&parent!==event&&!parent.replyTo&&(!parent.threadId||!event.threadId||parent.threadId===event.threadId)){
        const children=replies.get(parent.eventId)||[];
        children.push(event);
        replies.set(parent.eventId,children);
      }else if(Number.isFinite(Date.parse(event.queuedAt))){
        queued.push(event);
      }else{
        roots.push(event);
      }
    }
    // The queued and durable forms share the original acceptance time. Keep
    // legacy history in its existing order and insert new requests into it.
    queued.sort((a,b)=>Date.parse(a.queuedAt)-Date.parse(b.queuedAt));
    const ordered=[];
    let next=0;
    const append=event=>ordered.push(event,...(replies.get(event.eventId)||[]));
    for(const root of roots){
      const time=Date.parse(root.finalizedAt||root.createdAt);
      while(next<queued.length&&Date.parse(queued[next].queuedAt)<time)append(queued[next++]);
      append(root);
    }
    while(next<queued.length)append(queued[next++]);
    return ordered;
  }
}
if(typeof module!=="undefined")module.exports={AdvisorChatState};
else window.AdvisorChatState=AdvisorChatState;
