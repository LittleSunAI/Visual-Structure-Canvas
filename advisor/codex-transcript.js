'use strict';

// Public agentMessage items only. Reasoning/tool output never enters this log.
class AdvisorCodexTranscript{
 constructor(threadId,replyTo=null){this.threadId=threadId;this.replyTo=replyTo;this.items=new Map();}
 observe({turnId,itemId,id,text,phase,completed=false,index}={}){
  itemId=itemId||id;if(!turnId||!itemId)return;
  const eventId=`assistant:${this.threadId}:${turnId}:${itemId}`,prior=this.items.get(eventId),value=String(text||'');
  this.items.set(eventId,{eventId,threadId:this.threadId,turnId,upstreamItemId:itemId,kind:'assistantMessage',inputMode:'text',text:value||prior?.text||'',phase:phase||prior?.phase||null,completed:completed||prior?.completed||false,index:prior?.index??index??this.items.size,...(this.replyTo?{replyTo:this.replyTo}:{})});
 }
 messages(){return [...this.items.values()].filter(item=>item.text.trim()).map(({phase,completed,index,...event})=>({...event,status:'streaming'}));}
 async persistCompleted(timeline,message,{assertCurrent}={}){
  const itemId=message.itemId||message.id,item=this.items.get(`assistant:${this.threadId}:${message.turnId}:${itemId}`);
  if(!message.completed||!item?.completed||!item.text.trim())return;
  const {phase,completed,index,...event}=item;
  return timeline.append({...event,status:'final'},{assertCurrent});
 }
 async persist(timeline,{turnId,items=[],fallback='',status='final',assertCurrent}={}){
  for(const [index,item]of items.entries())this.observe({...item,turnId,itemId:item.id||item.itemId,completed:true,index});
  const legacyId=`assistant:${this.threadId}:${turnId}`,legacySaved=timeline.ids?.has(legacyId);
  const rows=[...this.items.values()].filter(item=>item.text.trim());
  for(const {phase,completed,index,...event}of rows){
   if(legacySaved&&phase!=='commentary')continue;
   await timeline.append({...event,status:status==='final'||completed?'final':status},{assertCurrent});
  }
  if(!rows.length&&String(fallback).trim())await timeline.append({eventId:legacyId,threadId:this.threadId,turnId,kind:'assistantMessage',inputMode:'text',text:String(fallback).trim(),status,replyTo:this.replyTo},{assertCurrent});
 }
}
module.exports={AdvisorCodexTranscript};
