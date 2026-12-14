"use strict";

const pageSize=value=>Math.max(1,Math.min(100,Number(value)||50));
const clip=value=>String(value??"").slice(0,1000);
function boundedTask(task){
 const result={...task,viewTotals:{}};
 for(const [name,limit] of [["messages",100],["runs",50],["analyses",20],["changes",20],["applicationCandidates",10],["applications",10]]){
  const rows=task[name]||[];result.viewTotals[name]=task.viewTotals?.[name]??rows.length;
  result[name]=name==="messages"?rows.slice(-limit):rows.slice(0,limit);
 }
 return result;
}
function historyRows(task){
 const rows=[];
 for(const [key,role,idKey] of [["runs","collector","runId"],["analyses","analyst","analysisId"],["changes","executor","changeId"],["applicationCandidates","candidate","candidateId"],["applications","application","applicationId"]])for(const row of task[key]||[])rows.push({id:row[idKey],role,at:row.completedAt||row.createdAt||row.startedAt,status:row.status,summary:clip(row.summary||row.error?.message),threadId:row.threadId||null,turnId:row.turnId||null,modelId:row.modelId||null,reasoningEffort:row.reasoningEffort||null,responseFile:row.responseFile||null});
 for(const row of task.messages||[])if(row.role!=="user"&&(row.responseFile||row.errorCode))rows.push({id:row.messageId,role:row.kind==="analysis"?"analyst":row.kind==="changes"?"executor":row.kind||"advisor",at:row.createdAt,status:row.errorCode?"FAILED":"COMPLETED",summary:clip(row.text),threadId:row.threadId||null,turnId:row.turnId||null,modelId:row.modelId||null,reasoningEffort:row.reasoningEffort||null,responseFile:row.responseFile||null});
 // Analysis/executor summaries in CHAT are the same turn, not another paid turn.
 const seen=new Set();return rows.sort((a,b)=>String(b.at||"").localeCompare(String(a.at||""))).filter(row=>{const key=row.responseFile||row.id;if(seen.has(key))return false;seen.add(key);return true;});
}
function historyPage(task,{role="all",status="all",query="",offset=0,limit=50}={}){
 const term=String(query).toLocaleLowerCase("ru-RU"),rows=historyRows(task).filter(row=>(role==="all"||row.role===role)&&(status==="all"||row.status===status)&&(!term||[row.summary,row.modelId,row.id].join(" ").toLocaleLowerCase("ru-RU").includes(term))),start=Math.max(0,Number(offset)||0),size=pageSize(limit);
 return {records:rows.slice(start,start+size),total:rows.length,offset:start,hasMore:start+size<rows.length,recordErrors:task.recordErrors||[]};
}
function conversations(task,{offset=0,limit=50,role="all"}={}){
 const rows=historyRows(task),groups=new Map();
 for(const row of rows)if(row.threadId&&!groups.has(row.threadId))groups.set(row.threadId,{...row,preview:row.summary});
 const live=[{role:"advisor",threadId:task.threadId,status:task.advisorStatus,modelId:task.settings?.advisorModel},...(task.runs||[]).filter(row=>row.status==="RUNNING").map(row=>({...row,role:"collector"})),...(task.analyses||[]).filter(row=>row.status==="RUNNING").map(row=>({...row,role:"analyst"})),...(task.changes||[]).filter(row=>row.status==="RUNNING").map(row=>({...row,role:"executor"}))];
 for(const row of live)if(row.threadId){const prior=groups.get(row.threadId)||{};groups.set(row.threadId,{...prior,...row,preview:prior.preview||clip(row.summary),reasoningEffort:row.reasoningEffort||task.settings?.reasoningEffort});}
 const all=[...groups.values()].filter(row=>role==="all"||role===row.role).sort((a,b)=>String(b.at||b.startedAt||"").localeCompare(String(a.at||a.startedAt||""))),start=Math.max(0,Number(offset)||0),size=pageSize(limit);
 return {conversations:all.slice(start,start+size),total:all.length,offset:start,hasMore:start+size<all.length};
}
function ownsThread(task,threadId){return task.threadId===threadId||historyRows(task).some(row=>row.threadId===threadId)||(task.runs||[]).some(row=>row.threadId===threadId)||(task.analyses||[]).some(row=>row.threadId===threadId)||(task.changes||[]).some(row=>row.threadId===threadId);}
module.exports={boundedTask,historyRows,historyPage,conversations,ownsThread};
