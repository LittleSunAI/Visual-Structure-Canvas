"use strict";

const TOOL_ITEM_TYPES=new Set(["commandExecution","fileChange","mcpToolCall","dynamicToolCall","webSearch","imageGeneration","collabToolCall"]);

class AdvisorNativeToolObserver{
  constructor({audit,getThreadId}={}){this.audit=audit;this.getThreadId=getThreadId;}
  observe({method,params={}}={}){
    if(!["item/started","item/completed"].includes(method))return false;
    const item=params.item||{},threadId=String(params.threadId||item.threadId||""),advisorThreadId=String(this.getThreadId?.()||"");
    if(!advisorThreadId||threadId!==advisorThreadId||!TOOL_ITEM_TYPES.has(String(item.type||"")))return false;
    const stage=method==="item/started"?"started":"completed",itemId=String(item.id||params.itemId||"");if(!itemId)return false;
    const body={schemaVersion:1,event:`nativeTool.${stage}`,threadId,turnId:params.turnId||null,itemId,itemType:String(item.type),tool:item.tool?String(item.tool):null,status:stage==="started"?"running":String(item.status||(item.success===false?"failed":"completed")),observedAt:new Date().toISOString()};
    // Arguments, output and paths intentionally remain in their canonical
    // source. The audit keeps only correlation and terminal evidence.
    this.audit.append({eventId:`native:${itemId}:${stage}`,threadId,turnId:body.turnId,upstreamItemId:itemId,kind:"tool",inputMode:"system",status:body.status,text:JSON.stringify(body)}).catch(()=>{});
    return true;
  }
}

module.exports={AdvisorNativeToolObserver,TOOL_ITEM_TYPES};
