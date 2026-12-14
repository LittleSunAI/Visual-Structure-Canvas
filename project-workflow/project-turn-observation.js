'use strict';
const {invariant}=require('../multi-project/errors');

// Transient projection of a validated native journal, not a dispatch registry.
function createRunTurnReadIndex({projectId,limit,page=null}){
 invariant(Number.isSafeInteger(limit)&&limit>0&&limit<=1000,'CENTER_READ_LIMIT','Invalid native turn reference limit.');
 invariant(page===null||page&&Number.isSafeInteger(page.offset)&&page.offset>=0&&page.selectors&&typeof page.selectors==='object','CENTER_READ_LIMIT','Invalid native turn page.');
 const dispatches=new Map(),receipts=new Map(),issues=[];let count=0,limited=false,rejected=0;
 const invalid=code=>{rejected++;if(issues.length<100)issues.push({code});};
 return {
  accept(event){
   if(event.type==='DISPATCH_STARTED'){
    count++;if(!page&&dispatches.size>=limit){limited=true;return;}
    dispatches.set(event.eventId,{dispatchEventId:event.eventId,workItemId:event.workItemId,attempt:event.payload.attemptNo,invokeKey:event.payload.invokeKey,startedAt:event.at,configuredProfile:{modelId:event.payload.modelId??null,reasoningEffort:event.payload.reasoningEffort??null},receiptRef:null});
   }
   if(event.type!=='RESULT_RECEIVED')return;
   const dispatch=dispatches.get(event.payload?.dispatchEventId);if(!dispatch){if(!limited)invalid('TURN_DISPATCH_UNAVAILABLE');return;}
   if(dispatch.workItemId!==event.workItemId||dispatch.invokeKey!==event.payload.invokeKey||dispatch.attempt!==event.payload.attemptNo){invalid('TURN_DISPATCH_MISMATCH');return;}
   const reference=event.payload.rawResultRef,match=/^project-turns\/([^/]+)\/([^/]+)\/([^/]+)\.json$/u.exec(String(reference||''));
   if(!match||match[1]!==projectId){invalid('TURN_NATIVE_RECEIPT_UNAVAILABLE');return;}
   if(dispatch.receiptRef&&dispatch.receiptRef!==reference||receipts.has(reference)&&receipts.get(reference)!==dispatch.dispatchEventId){invalid('TURN_RECEIPT_CONFLICT');return;}
   dispatch.receiptRef=reference;dispatch.threadId=match[2];dispatch.turnId=match[3];dispatch.receivedAt=event.at;dispatch.outcome=event.payload.outcome??null;receipts.set(reference,dispatch.dispatchEventId);
  },
  result(){
   if(!page)return {items:[...dispatches.values()],coverage:{complete:!limited&&!rejected,limited,dispatchCount:count,boundResultCount:receipts.size,unboundDispatchCount:count-receipts.size,rejected,issues}};
   // The input journal is byte bounded by its native reader. Keep this transient
   // metadata projection until binding validation finishes, then filter BEFORE
   // paging. A late worker/turn must not disappear behind the first100 dispatches.
   const all=[...dispatches.values()],threadMap=new Map();for(const item of all){if(page.selectors.workItemId!==undefined&&item.workItemId!==page.selectors.workItemId||!item.threadId)continue;const prior=threadMap.get(item.threadId);threadMap.delete(item.threadId);threadMap.set(item.threadId,{threadId:item.threadId,turns:(prior?.turns||0)+1,lastStartedAt:item.startedAt});}
   const conversations=[...threadMap.values()].reverse(),selectedThreadId=page.selectors.threadId??(page.latestThread?conversations[0]?.threadId:null)??null,selectors={...page.selectors,...(selectedThreadId?{threadId:selectedThreadId}:{})};
   const selected=all.filter(item=>Object.entries(selectors).every(([key,value])=>value===undefined||item[key]===value));if(page.newestFirst)selected.reverse();const items=selected.slice(page.offset,page.offset+limit),bound=selected.filter(item=>item.receiptRef).length;
   return {items,conversations,selectedThreadId,page:{offset:page.offset,total:selected.length,nextOffset:page.offset+items.length<selected.length?page.offset+items.length:null},coverage:{complete:!rejected,limited:false,dispatchCount:selected.length,boundResultCount:bound,unboundDispatchCount:selected.length-bound,rejected,issues}};
  }
 };
}
module.exports={createRunTurnReadIndex};
