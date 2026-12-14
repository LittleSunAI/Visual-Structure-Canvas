"use strict";
function runSummary({events,results,baseline,...run}){return {...run,durationMs:(results||[]).reduce((sum,value)=>sum+Number(value.durationMs||0),0),resultCount:results?.length||0,results:(results||[]).map(({stdout,stderr,assertions,...result})=>result)};}
function conversationPage(conversation,{before,limit=40}={}){
  const all=conversation.messages||[],end=Number.isInteger(before)?Math.max(0,Math.min(all.length,before)):all.length,start=Math.max(0,end-Math.max(1,Math.min(200,Number(limit)||40)));
  const {pendingChats,...visible}=conversation;
  return {...visible,messages:all.slice(start,end),total:all.length,offset:start,hasOlder:start>0};
}
module.exports={runSummary,conversationPage};
