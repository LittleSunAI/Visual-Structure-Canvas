'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {invariant}=require('../multi-project/errors');
 const {fingerprint,safeId}=require('./contracts');
async function validateApplicationChannelHandoff({store,records,projectId,taskId,role,threadId,prior,proof,metadataAccess=null}){
 const guard=()=>{invariant(typeof proof.validateNative==='function','CONTENT_CHANNEL_THREAD_CHANGED','Native review handoff needs its current inherited grant.');const owner=proof.validateNative();if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_CHANNEL_THREAD_CHANGED','Native channel proof requires a synchronous grant.');}invariant(owner?.projectId===projectId&&owner.ownerType==='project-content'&&owner.ownerId===proof.operationId,'CONTENT_CHANNEL_THREAD_CHANGED','Native channel proof belongs to another full-cycle owner.');};guard();
 const task=await records.read('tasks',taskId),operation=await records.read('operations',proof.operationId),turn=operation?.turn;
 invariant(task?.currentOperationRef===proof.operationId&&isApplicationOperation(operation)&&operation.status==='running'&&!operation.controlRequest&&!operation.resultRef&&role==='implementation-reviewer'&&turn?.id===proof.invocationId&&turn.role===role&&turn.threadId===threadId&&!turn.startRequested&&!turn.turnId&&!turn.receiptRef,'CONTENT_CHANNEL_THREAD_CHANGED','Channel handoff needs the exact unstarted successor reviewer.');
 // A selected reviewer may fail before turn/start after its channel changed.
 // Follow only its existing immutable unsent ancestry, keeping older history;
 // this cannot replace a dispatched/unknown thread or authorize an executor.
 let cursor=turn;
 while(Number.isSafeInteger(cursor.sequence)&&cursor.sequence>1&&cursor.afterTurnId){
  invariant(cursor.id===`ctr-${fingerprint({operationId:operation.id,role,sequence:cursor.sequence,afterTurnId:cursor.afterTurnId}).slice(7,47)}`,'CONTENT_CHANNEL_THREAD_CHANGED','Reviewer retry lost its exact invocation ancestry.');
  const file=await store.operationArtifactPath(projectId,operation.id,`turn-${safeId(cursor.afterTurnId)}`,{section:'receipts'}),receipt=await new AtomicJsonStore({filePath:file}).read(null);
  if(receipt?.native?.status!=='not-started')break;
  invariant(receipt.schemaVersion==='ContentNativeTurnReceipt.v1'&&receipt.id===cursor.afterTurnId&&receipt.sequence===cursor.sequence-1&&receipt.id===`ctr-${fingerprint({operationId:operation.id,role,sequence:receipt.sequence,afterTurnId:receipt.afterTurnId}).slice(7,47)}`&&receipt.operationId===operation.id&&receipt.projectId===projectId&&receipt.taskId===taskId&&receipt.inputHash===operation.inputHash&&receipt.role===role&&fingerprint(receipt.promptRef)===fingerprint(turn.promptRef)&&fingerprint(receipt.reviewInputRef)===fingerprint(turn.reviewInputRef)&&receipt.native.nativeNotDispatched===true&&receipt.native.nativeTerminalConfirmed===false&&!receipt.native.turnId&&receipt.result===null&&receipt.native.admissionRef?.ownerType==='auxiliary'&&receipt.native.admissionRef.ownerId.startsWith(`${operation.id}:${role}:`),'CONTENT_CHANNEL_THREAD_CHANGED','Reviewer retry has no exact immutable never-dispatched predecessor.');
  guard();if(receipt.native.threadId===prior.threadId)return;cursor=receipt;
 }
 // The source-changing executor is never covered by this readonly chat proof.
 // A prior immutable independent review must prove the channel's old thread
 // stopped and addressed a different candidate/capability input.
 for(const link of operation.applicationReviewRefs||[]){
  const file=await store.operationArtifactPath(projectId,operation.id,link.fileId,{section:'receipts'}),review=await new AtomicJsonStore({filePath:file}).read(null);
  invariant(review&&fingerprint(review)===link.hash,'CONTENT_CHANNEL_THREAD_CHANGED','Prior application verdict is corrupt.');
  if(review.applicationReviewInputRef?.hash===turn.reviewInputRef?.hash)continue;
  const receiptFile=await store.operationArtifactPath(projectId,operation.id,review.reviewerReceiptRef.fileId,{section:'receipts'}),receipt=await new AtomicJsonStore({filePath:receiptFile}).read(null);
  invariant(receipt&&fingerprint(receipt)===review.reviewerReceiptRef.hash&&receipt.schemaVersion==='ContentNativeTurnReceipt.v1'&&receipt.operationId===operation.id&&receipt.projectId===projectId&&receipt.taskId===taskId&&receipt.role===role&&receipt.id===review.reviewerInvocationId&&receipt.native?.status==='completed'&&receipt.native.nativeTerminalConfirmed===true,'CONTENT_CHANNEL_THREAD_CHANGED','Prior channel has no exact stopped independent review.');
  guard();if(receipt.native.threadId===prior.threadId)return;
 }
 if(await require('./previous-application-channel').stoppedPreviousApplication({store,records,metadataAccess,projectId,taskId,role,prior,operation,guard}))return;
 invariant(false,'CONTENT_CHANNEL_THREAD_CHANGED','The old channel is not a stopped review of a prior input.');
}
module.exports={validateApplicationChannelHandoff};
