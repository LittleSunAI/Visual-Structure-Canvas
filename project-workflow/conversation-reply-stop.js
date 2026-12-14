'use strict';
// Reuse the native thread registry and Windows terminal proof. The local
// conversation controller is independent of a task's project execution run.
function replyOwner({chatService,projectId,task,channel}){return chatService.managedConversationOwner(channel==='advisor'?{ownerKind:'project-workflow',ownerId:task.taskId,channel:'advisor',taskId:`advisor-${projectId}-${task.taskId}`}:{ownerKind:'project-workflow',ownerId:`thinker-dialog-${task.taskId}`,channel:'thinker-dialog',taskId:`thinker-dialog-${projectId}-${task.taskId}`});}
async function stopReply({chatService,projectRoot,projectId,task,channel,checkpoint,interrupt,assertCurrent}){
 const requireProof=(value,message)=>{if(!value)throw Object.assign(Error(message),{code:'NATIVE_STOP_UNCONFIRMED'});};
 requireProof(checkpoint?.threadId&&checkpoint.turnId&&['advisor','thinker'].includes(channel),'Exact native reply checkpoint is required.');
 const owner=replyOwner({chatService,projectId,task,channel});
 const validateReceipt=async()=>{await assertCurrent();await chatService.registry.assertThreadOwner(projectRoot,checkpoint.threadId,owner);};
 await validateReceipt();const proof=await chatService.inspectManagedTerminalProcesses({projectRoot,threadId:checkpoint.threadId,owner,expectedTurnId:checkpoint.turnId,recordCheckpoint:true,validateReceipt,stop:true,interrupt});
 requireProof(proof.effectStopped===true&&proof.effectActive===false&&proof.unknown===false,'Native reply process drain is not confirmed.');await validateReceipt();return proof;
}
module.exports={stopReply,replyOwner};
