"use strict";

// A server terminal belongs to this assignment only when its native identity
// matches. A dispatch whose ACK was lost is resolved by the server tag lookup;
// that lookup must still return the actual thread and turn IDs.
function exactPlanTerminal(checkpoint, observation) {
  const threadId=observation?.threadId||observation?.result?.threadId;
  const turnId=observation?.turnId||observation?.result?.turnId;
  if(!observation?.terminal||!["completed","interrupted","failed"].includes(observation.status)
      ||!checkpoint?.threadId||threadId!==checkpoint.threadId||!turnId
      ||checkpoint.turnId&&turnId!==checkpoint.turnId)return null;
  return {...checkpoint,threadId,turnId,status:observation.result?"completed":"interrupted",
    result:observation.result||null,terminal_status:observation.status};
}

function planThreadOwner({workspaceId,planId,operationId,kind,profile="PLAN",technicalWorkspaceId=null}={}){
  if(![workspaceId,planId,operationId].every(value=>typeof value==='string'&&value.length>0)||!['PLAN_AUTHOR','PLAN_REVIEWER'].includes(kind))throw Object.assign(Error('Exact native PLAN role identity is unavailable.'),{code:'NATIVE_STOP_UNCONFIRMED'});
  return {kind:'idea-architect',ownerId:workspaceId,workspaceId,stage:String(profile||'PLAN'),...(technicalWorkspaceId?{technicalWorkspaceId}:{}),planId,role:kind==='PLAN_AUTHOR'?'plan-author':'plan-reviewer'};
}
module.exports={exactPlanTerminal,planThreadOwner};
