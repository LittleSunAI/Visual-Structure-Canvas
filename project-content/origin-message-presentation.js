'use strict';
const {invariant}=require('../multi-project/errors'),{safeId,fingerprint}=require('./contracts'),{savedRevision}=require('../multi-project/control-center-read-utils'),{contentMessagePresentation}=require('./turn-presentation');

// The native channel already retains its workspace's exact originating receipt.
// It is a foreign key, not a history search or a guess from message JSON.
async function readOriginMessagePresentations({store,projectId,taskId,role,channel,messages,signal}){
 const operationId=channel?.workspaceOperationId,invocationId=channel?.workspaceInvocationId,ref=channel?.workspaceReceiptRef;
 if(!operationId||!invocationId||!ref||!messages.some(m=>m.speaker==='assistant'&&m.clientRequestId===invocationId))return messages;
 safeId(operationId);safeId(invocationId);invariant(ref.fileId==='turn-'+invocationId,'CONTENT_NATIVE_RECEIPT_CHANGED','Native channel origin has another invocation.');
 const operation=await store.readReadonly(projectId,'operations',operationId,{signal});invariant(operation?.taskId===taskId&&operation.inputRef?.kind==='inputs','CONTENT_NATIVE_RECEIPT_CHANGED','Native channel origin belongs to another task.');
 const input=await store.readReadonly(projectId,'inputs',safeId(operation.inputRef.id),{signal});invariant(input&&fingerprint(input)===operation.inputHash&&input.taskSnapshot?.id===taskId&&input.requestHash===operation.requestHash&&fingerprint(input.request)===operation.requestHash&&input.request.projectId===projectId&&input.request.taskId===taskId&&input.request.type===operation.type&&input.request.commandId===operation.commandId,'CONTENT_INPUT_CORRUPT','Native channel origin input is missing, changed or foreign.');
 const receipt=await store.readOperationArtifactReadonly(projectId,operationId,ref.fileId,{section:'receipts',signal,maxBytes:2*1024*1024});
 invariant(receipt&&fingerprint(receipt)===ref.hash&&receipt.schemaVersion==='ContentNativeTurnReceipt.v1'&&receipt.projectId===projectId&&receipt.taskId===taskId&&receipt.operationId===operationId&&receipt.inputHash===operation.inputHash&&receipt.id===invocationId&&receipt.role===role&&input.roleAssignments?.[role]&&fingerprint(receipt.promptRef)===fingerprint(input.roleAssignments[role].promptRef)&&receipt.native?.threadId===channel.threadId&&receipt.native.status===ref.nativeStatus,'CONTENT_NATIVE_RECEIPT_CHANGED','Saved native channel origin receipt differs from its exact owner/input/role/thread/hash.');
 invariant(savedRevision(operation)===savedRevision(await store.readReadonly(projectId,'operations',operationId,{signal})),'CENTER_READ_CHANGED','Native origin operation changed during read.');
 return messages.map(message=>{const presentation=contentMessagePresentation(receipt,message);return presentation?{...message,presentation:{...presentation,operationId,reference:ref.fileId,receiptHash:ref.hash}}:message;});
}
module.exports={readOriginMessagePresentations};
