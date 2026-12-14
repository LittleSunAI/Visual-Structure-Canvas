"use strict";
const {invariant}=require('../multi-project/errors');
const {fingerprint}=require('./contracts');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const invocationId=(operationId,sequence,afterTurnId)=>'ctr-'+fingerprint({operationId,role:'analyst',sequence,afterTurnId}).slice(7,47);
// An interrupted/failed/proven-unsent invocation is not a search decision.
// Its immutable native stop receipt bridges continuation; unknown/completed
// work cannot be silently skipped or relabelled as search completion.
function validateSearchBridge({input,operation,previous=null,skippedReceipts=[]}){
 invariant(Array.isArray(skippedReceipts)&&skippedReceipts.length<256,'CONTENT_SEARCH_CHAIN_INVALID','Search recovery remains bounded.');
 let sequence=previous?.sequence||0,afterTurnId=previous?.invocationId||null,threadId=previous?.native.threadId||null;
 for(const receipt of skippedReceipts){
  sequence+=1;
  invariant(receipt?.schemaVersion==='ContentNativeTurnReceipt.v1'&&receipt.projectId===operation.projectId&&receipt.taskId===operation.taskId&&receipt.operationId===operation.id&&receipt.inputHash===operation.inputHash&&receipt.role==='analyst'&&fingerprint(receipt.promptRef)===fingerprint(input.roleAssignments.analyst.promptRef)&&receipt.sequence===sequence&&receipt.afterTurnId===afterTurnId&&receipt.id===invocationId(operation.id,sequence,afterTurnId)&&(!threadId||receipt.native?.threadId===threadId),'CONTENT_SEARCH_CHAIN_INVALID','Skipped search work lost its immutable native identity or causal predecessor.');
  const native=receipt.native,unsent=native?.status==='not-started'&&native.nativeNotDispatched===true&&native.nativeTerminalConfirmed===false&&!native.turnId&&receipt.result===null&&(native.nativeLocalNotStarted===true&&!native.admissionRef||native.admissionRef?.ownerType==='auxiliary'&&native.admissionRef.ownerId?.startsWith(operation.id+':analyst:'));
  invariant(unsent||['interrupted','failed'].includes(native?.status)&&native.nativeTerminalConfirmed===true&&Boolean(native.threadId)&&Boolean(native.turnId),'CONTENT_SEARCH_CHAIN_INVALID','Unknown, running or completed search work cannot be skipped.');
  threadId=native.threadId||threadId;afterTurnId=receipt.id;
 }
 const turn=operation.turn;
 invariant(turn?.sequence===sequence+1&&turn.afterTurnId===afterTurnId&&turn.id===invocationId(operation.id,sequence+1,afterTurnId)&&(!threadId||turn.threadId===threadId),'CONTENT_SEARCH_CHAIN_INVALID','Search continuation needs every skipped native stop proof.');
 return skippedReceipts.map(r=>({fileId:'turn-'+r.id,hash:fingerprint(r),nativeStatus:r.native.status}));
}
async function readSearchBridge(store,ref,saved,previous=null){
 const {operation,input}=saved,receipts=[];let id=operation.turn?.afterTurnId,sequence=operation.turn?.sequence-1;
 while(sequence>(previous?.sequence||0)){
  invariant(receipts.length<255&&/^ctr-[a-f0-9]{40}$/u.test(id||''),'CONTENT_SEARCH_CHAIN_INVALID','Search recovery lost its native predecessor.');
  const file=await store.operationArtifactPath(ref.projectId,ref.ownerId,'turn-'+id,{section:'receipts'}),receipt=await new AtomicJsonStore({filePath:file}).read(null);
  invariant(receipt?.id===id&&receipt.sequence===sequence,'CONTENT_SEARCH_CHAIN_INVALID','Native recovery receipt is missing or has a different sequence.');receipts.unshift(receipt);sequence-=1;id=receipt.afterTurnId;
 }
 validateSearchBridge({input,operation,previous,skippedReceipts:receipts});return receipts;
}
async function readSearchBridgeRefs(store,ref,refs=[]){
 invariant(Array.isArray(refs)&&refs.length<256,'CONTENT_SEARCH_CHAIN_INVALID','Search recovery proof remains bounded.');
 const receipts=[];for(const reference of refs){invariant(/^turn-ctr-[a-f0-9]{40}$/u.test(reference?.fileId||'')&&/^sha256:[a-f0-9]{64}$/u.test(reference.hash||''),'CONTENT_SEARCH_CHAIN_INVALID','Skipped native receipt needs its exact immutable address/hash.');const file=await store.operationArtifactPath(ref.projectId,ref.ownerId,reference.fileId,{section:'receipts'}),value=await new AtomicJsonStore({filePath:file}).read(null);invariant(value&&fingerprint(value)===reference.hash&&'turn-'+value.id===reference.fileId&&value.native.status===reference.nativeStatus,'CONTENT_SEARCH_CHAIN_INVALID','Skipped native stop receipt changed.');receipts.push(value);}return receipts;
}
module.exports={validateSearchBridge,readSearchBridge,readSearchBridgeRefs};
