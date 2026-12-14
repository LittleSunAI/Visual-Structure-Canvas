'use strict';
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {invariant}=require('../multi-project/errors');
const {fingerprint}=require('./contracts');
// A missing SDK rollout is replaceable only for this channel's proven first
// unsent invocation. Existing history, unknown turns and native pending mail
// never receive this authorization. No renderer option can supply this proof.
async function readUnstartedChannelOrigin({store,records=store,projectId,operation,role,channel}){
 if(!channel?.threadId||channel.workspaceOperationId!==operation.id||channel.workspaceReceiptRef?.nativeStatus!=='not-started'||channel.appliedInstructionHash||channel.messageIds.some(id=>id.startsWith('native:')))return null;
 const firstId=`ctr-${fingerprint({operationId:operation.id,role,sequence:1,afterTurnId:null}).slice(7,47)}`;
 if(channel.workspaceInvocationId!==firstId||channel.workspaceReceiptRef.fileId!==`turn-${firstId}`)return null;
 const read=(kind,id)=>records===store?store.read(projectId,kind,id):records.read(kind,id);
 for(const id of channel.messageIds){const row=await read('chat-messages',id);if(!row||row.taskId!==operation.taskId||row.channelRole!==role||row.speaker==='assistant')return null;}
 const file=await store.operationArtifactPath(projectId,operation.id,`turn-${firstId}`,{section:'receipts'}),receipt=await new AtomicJsonStore({filePath:file}).read(null);
 invariant(receipt&&fingerprint(receipt)===channel.workspaceReceiptRef.hash&&receipt.schemaVersion==='ContentNativeTurnReceipt.v1'&&receipt.projectId===projectId&&receipt.taskId===operation.taskId&&receipt.operationId===operation.id&&receipt.inputHash===operation.inputHash&&receipt.id===firstId&&receipt.role===role&&receipt.native?.threadId===channel.threadId&&receipt.native.status==='not-started'&&receipt.native.nativeNotDispatched===true&&receipt.native.nativeTerminalConfirmed===false&&!receipt.native.turnId&&receipt.result===null,'CONTENT_CHANNEL_THREAD_CHANGED','Unstarted channel origin is missing, corrupt or has possible native work.');
 return receipt;
}
async function validateUnstartedChannelHandoff({store,records,projectId,taskId,role,threadId,prior,proof}){
 const guard=()=>{invariant(typeof proof.validateNative==='function','CONTENT_CHANNEL_THREAD_CHANGED','Unstarted replacement needs its current native permit.');const lease=proof.validateNative();invariant(lease&&typeof lease.then!=='function'&&lease.projectId===projectId&&lease.ownerType==='project-content'&&lease.ownerId===proof.operationId,'CONTENT_CHANNEL_THREAD_CHANGED','Unstarted replacement belongs to another native parent.');};guard();
 const task=await records.read('tasks',taskId),operation=await records.read('operations',proof.operationId),turn=operation?.turn;
 invariant(task?.currentOperationRef===operation?.id&&operation.status==='running'&&!operation.controlRequest&&!operation.resultRef&&turn?.role===role&&turn.id===proof.invocationId&&turn.threadId===threadId&&!turn.startRequested&&!turn.turnId&&!turn.receiptRef&&threadId!==prior.threadId,'CONTENT_CHANNEL_THREAD_CHANGED','Unstarted channel replacement needs its exact unstarted successor.');
 invariant(await readUnstartedChannelOrigin({store,records,projectId,operation,role,channel:prior}),'CONTENT_CHANNEL_THREAD_CHANGED','An existing or unknown native history cannot be replaced.');guard();
}
module.exports={readUnstartedChannelOrigin,validateUnstartedChannelHandoff};
