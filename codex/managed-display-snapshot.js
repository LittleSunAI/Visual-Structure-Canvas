'use strict';
const activities=require('./public-activity');
// Optional display retention only. None of these fields is execution evidence.
const fields=(value,keys)=>Object.fromEntries(keys.filter(key=>value?.[key]!==undefined&&value[key]!==null&&['string','number','boolean'].includes(typeof value[key])).map(key=>[key,value[key]]));
const bytes=value=>Buffer.byteLength(JSON.stringify(value,null,2)+'\n');
const validId=value=>typeof value==='string'&&value.length>0&&value.length<=250&&!/[\r\n\0]/u.test(value);
function metadata(value){
 const result={};
 if(value?.retention&&typeof value.retention==='object'){
  const r=value.retention;
  result.retention={version:1,policy:'managed-public-snapshot',reason:typeof r.reason==='string'?r.reason.slice(0,100):'unknown',droppedMessageCount:Number.isSafeInteger(r.droppedMessageCount)&&r.droppedMessageCount>=0?r.droppedMessageCount:0,droppedBindingCount:Number.isSafeInteger(r.droppedBindingCount)&&r.droppedBindingCount>=0?r.droppedBindingCount:0};
 }
 if(Array.isArray(value?.retainedTurnBindings))result.retainedTurnBindings=value.retainedTurnBindings.filter(row=>row&&['projectId','taskId','runId','role','threadId','turnId'].every(key=>validId(row[key]))).map(row=>({...fields(row,['version','projectId','taskId','runId','role','threadId','turnId','observedOutcome','terminalConfirmed','observedAt']),...(row.owner?{owner:fields(row.owner,['kind','ownerId','taskId','role'])}:{}),messageIds:Array.isArray(row.messageIds)?row.messageIds.filter(validId).slice(-1000):[],...(Array.isArray(row.itemIds)?{itemIds:row.itemIds.filter(validId).slice(-100)}:{})}));
 if(value?.publicActivities!==undefined){
  try{
   const raw=Array.isArray(value.publicActivities)?value.publicActivities:[],excess=Math.max(0,raw.length-100),prior=activities.retention(value.publicActivityRetention);
   if(excess){prior.droppedCount+=excess;prior.reasons=[...new Set([...prior.reasons,'activity-retention'])];}
   Object.assign(result,activities.bounded(raw.slice(-100),prior));
   if(!Array.isArray(value.publicActivities))result.publicActivityRetention.reasons.push('invalid-optional-row');
  }catch{Object.assign(result,{publicActivities:[],publicActivityRetention:{...activities.retention(),reasons:['invalid-optional-row']}});}
 }
 return result;
}
function bounded(snapshot,previous=null){
 const current=metadata(snapshot),prior=metadata(previous),currentIds=new Set(snapshot.messages.map(row=>row.id)),previousIds=new Set((prior.retainedTurnBindings||[]).flatMap(row=>row.messageIds));
 const activityData=current.publicActivities||prior.publicActivities?activities.bounded([...(prior.publicActivities||[]),...(current.publicActivities||[])],{...current.publicActivityRetention,droppedCount:Math.max(prior.publicActivityRetention?.droppedCount||0,current.publicActivityRetention?.droppedCount||0),reasons:[...(prior.publicActivityRetention?.reasons||[]),...(current.publicActivityRetention?.reasons||[])],sourceItemLimit:prior.publicActivityRetention?.sourceItemLimit||current.publicActivityRetention?.sourceItemLimit}):{};
 // A cold SDK runtime need not contain the local presentation IDs saved by an
 // earlier invocation. Keep those earlier retained rows from this same bounded
 // owner snapshot, never reconstruct their IDs from native array positions.
 const messages=[...(previous?.messages||[]).filter(row=>previousIds.has(row.id)&&!currentIds.has(row.id)),...snapshot.messages];
 snapshot={...snapshot,messages};
 const ids=new Set(messages.map(row=>row.id));
 const turns=new Map();
 for(const row of [...(prior.retainedTurnBindings||[]),...(current.retainedTurnBindings||[])]){turns.delete(row.turnId);turns.set(row.turnId,row);}
 let droppedBindingCount=Math.max(current.retention?.droppedBindingCount||0,prior.retention?.droppedBindingCount||0),droppedMessageCount=Math.max(current.retention?.droppedMessageCount||0,prior.retention?.droppedMessageCount||0);
 const all=[...turns.values()],retained=[];
 for(const row of all){const messageIds=row.messageIds.filter(id=>ids.has(id)),itemIds=(row.itemIds||[]).filter(id=>(activityData.publicActivities||[]).some(item=>item.itemId===id&&item.turnId===row.turnId&&item.runId===row.runId&&item.taskId===row.taskId&&item.projectId===row.projectId&&item.nativeRole===row.role&&item.threadId===row.threadId));if(messageIds.length||itemIds.length)retained.push({...row,messageIds,...(row.itemIds?{itemIds}:{})});else droppedBindingCount++;}
 while(retained.length>100||bytes(retained)>64*1024){retained.shift();droppedBindingCount++;}
 const result={...snapshot,...activityData,retainedTurnBindings:retained,retention:{version:1,policy:'managed-public-snapshot',reason:droppedBindingCount?'binding-retention':'bounded-public-history',droppedMessageCount,droppedBindingCount}};
 const trimActivities=()=>{if(!result.publicActivities)return;const before=result.publicActivities.length;result.publicActivities=result.publicActivities.filter(item=>result.retainedTurnBindings.some(row=>row.projectId===item.projectId&&row.taskId===item.taskId&&row.runId===item.runId&&row.role===item.nativeRole&&row.threadId===item.threadId&&row.turnId===item.turnId&&row.itemIds?.includes(item.itemId)));if(before!==result.publicActivities.length){result.publicActivityRetention.droppedCount+=before-result.publicActivities.length;result.publicActivityRetention.reasons=[...new Set([...result.publicActivityRetention.reasons,'activity-retention'])];}};
 const finalizeActivities=()=>{
  if(!result.publicActivities)return;
  Object.assign(result,activities.bounded(result.publicActivities,result.publicActivityRetention));
  for(const row of result.retainedTurnBindings)if(row.itemIds)row.itemIds=row.itemIds.filter(id=>result.publicActivities.some(item=>item.itemId===id&&item.turnId===row.turnId&&item.runId===row.runId));
 };
 trimActivities();
 finalizeActivities();
 // Evict optional details before any additional existing message is removed.
 while(result.publicActivities?.length&&bytes(result)>2*1024*1024){result.publicActivities.shift();result.publicActivityRetention.droppedCount++;result.publicActivityRetention.reasons=[...new Set([...result.publicActivityRetention.reasons,'snapshot-byte-retention'])];finalizeActivities();}
 // Include pretty-print indentation and trailing newline in the actual file cap.
 while(result.messages.length>1000||bytes(result)>2*1024*1024){
  if(!result.messages.length)throw new Error('Managed display metadata exceeds snapshot budget.');
  const removed=result.messages.shift();droppedMessageCount++;ids.delete(removed.id);
  result.retention.reason='message-or-byte-retention';
  result.retainedTurnBindings=result.retainedTurnBindings.map(row=>({...row,messageIds:row.messageIds.filter(id=>ids.has(id))})).filter(row=>{if(row.messageIds.length||result.publicActivities?.some(item=>row.itemIds?.includes(item.itemId)&&row.turnId===item.turnId&&row.runId===item.runId))return true;droppedBindingCount++;return false;});
  result.retention.droppedMessageCount=droppedMessageCount;result.retention.droppedBindingCount=droppedBindingCount;
  finalizeActivities();
 }
 return result;
}
module.exports={metadata,bounded};
