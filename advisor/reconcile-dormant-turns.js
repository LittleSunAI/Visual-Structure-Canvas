'use strict';
// A new human input must not leave a prior crashed coordinator occupying a
// model slot forever. Native terminal evidence, never absence, releases it.
async function reconcileDormantTurns(runtime){
 if(!runtime.reconcileModelTurn)return;
 runtime.reconciledDormantTurns??=new Set();
 const pending=runtime.pendingModelTurns?new Set(runtime.pendingModelTurns()):null;
 if(pending&&pending.size===0)return;
 const rows=(await runtime.textInputsStore.get()).entries.filter(e=>e.startRequested&&e.threadId&&e.turnId&&e.admissionCommandId&&(!pending||pending.has(e.admissionCommandId))&&!runtime.reconciledDormantTurns.has(e.admissionCommandId));
 if(!rows.length)return;
 const generation=runtime.accountGeneration();await runtime.connectionService.ensureAuthenticated();
 const rpc=runtime.connectionService.getRpc(),threads=new Map();
 for(const row of rows){
  if(runtime.accountGeneration()!==generation)return;
  if(!threads.has(row.threadId)){try{threads.set(row.threadId,await rpc.request('thread/read',{threadId:row.threadId,includeTurns:true}));}catch{threads.set(row.threadId,null);}}
  const response=threads.get(row.threadId),turn=response?.thread?.id===row.threadId?response.thread.turns?.find(t=>t.id===row.turnId):null;
  if(runtime.accountGeneration()!==generation)return;
  if(!['completed','interrupted','failed'].includes(turn?.status))continue;
  await runtime.reconcileModelTurn({projectId:row.admissionProjectId||row.projectId||'global-advisor',ownerType:'auxiliary',ownerId:'advisor:'+row.id,commandId:row.admissionCommandId,threadId:row.threadId,turnId:row.turnId,status:turn.status});
  runtime.reconciledDormantTurns.add(row.admissionCommandId);
 }
}
module.exports={reconcileDormantTurns};
