"use strict";
const {experimentalNativeTurnId}=require("./turn-runner"),{invariant}=require("../multi-project/errors"),{normalizeClaim}=require("../multi-project/resource-coordinator");
const MODEL_KINDS=new Set(["advisor","probe","analysis","changes"]),LIVE=new Set(["running","pausing","unconfirmed"]);

// Observe the native invocation, not the latest task or an unrelated advisor.
// A finished model turn permits native continuation; only the native operation
// result permits releasing the complete queue cycle.
function createExperimentalQueueObserver({store,service,admission,turnRunner,findJob}){
 return async({receipt,error=null})=>{
  const part=receipt.continuation,projectId=receipt.projectId,locallyActive=service.queueOperationActive(receipt),fileProof=!locallyActive?await service.reconcileQueuedFiles?.(receipt,{error}):null,state=await store.read(projectId),task=state?.tasks.find(item=>item.taskId===part.taskId);
  const model=MODEL_KINDS.has(receipt.kind),modelProof=model?await turnRunner.observe({projectId,sourceRoot:receipt.sourceRoot,taskId:part.taskId,kind:receipt.kind,nativeId:experimentalNativeTurnId(part,receipt.kind)}):null;
  const prefix={probe:"RUN",analysis:"ANALYSIS",changes:"CHANGE"}[receipt.kind],nativeId=experimentalNativeTurnId(part,receipt.kind),result=prefix?await store.readTaskJson(projectId,part.taskId,`${prefix}-${nativeId}.json`,null):null;
  if(result)invariant(result.taskId===part.taskId&&result[{probe:"runId",analysis:"analysisId",changes:"changeId"}[receipt.kind]]===nativeId,"TARGET_MISMATCH","Polygon native result belongs to another assignment.");
  const terminalState=fileProof?.terminalState||(result&&["COMPLETED","PARTIAL","BLOCKED"].includes(result.status)?"completed":receipt.kind==="preparation"&&state?.preparation.status==="FAILED"?"error":receipt.kind==="preparation"&&state?.preparation.status==="READY"?"completed":null);
  const job=findJob(receipt),parentId=job?.resourceLease?.leaseId;
  const owners=()=>admission.snapshot().requests.filter(request=>request.projectId===projectId&&LIVE.has(request.status)&&(
   parentId&&request.lease?.resourceParent?.leaseId===parentId||request.ownerType==="experimental-testing"&&request.ownerId===receipt.nativeOwnerId&&request.idempotencyKey===`experimental-testing:${receipt.kind}:${receipt.nativeAttemptId}`||modelProof?.dispatchCommandId&&request.ownerType==="experimental-testing-turn"&&request.ownerId===part.taskId&&request.idempotencyKey===modelProof.dispatchCommandId
  ));
  // A durable native terminal/checkpoint and exact model proof can settle the
  // orphan resource-only lifecycle ACK after a process crash. Never clear an
  // unknown model request, an in-process invocation, or a partial file journal.
  if(!locallyActive&&!task?.pendingJournalId&&(terminalState||fileProof?.resumeSafe||modelProof?.resumeSafe))for(const request of owners()){
   if(request.status!=="unconfirmed"||request.requiresModel!==false||request.ownerType!=="experimental-testing"||request.ownerId!==receipt.nativeOwnerId||request.idempotencyKey!==`experimental-testing:${receipt.kind}:${receipt.nativeAttemptId}`||request.nativeEffect)continue;
   invariant(JSON.stringify(request.resourceClaims)===JSON.stringify(receipt.claims.map(claim=>normalizeClaim(projectId,claim))),"TARGET_MISMATCH","Recovered polygon lifecycle claims changed.");
   if(!owners().some(child=>child.requiresModel!==false))await admission.release(request.lease.leaseId,{outcome:terminalState==="error"?"error":"stopped"});
  }
  const remaining=owners();if(remaining.length||locallyActive)return {effectStopped:false,effectActive:locallyActive||remaining.some(request=>request.status==="running")};
  if(fileProof?.effectStopped===false||task?.pendingJournalId||model&&modelProof?.effectStopped!==true)return {effectStopped:false,effectActive:false};
  return {effectStopped:true,effectActive:false,resumeSafe:fileProof?.resumeSafe===true||modelProof?.resumeSafe===true,...(terminalState?{terminalState}:{})};
 };
}
module.exports={createExperimentalQueueObserver};
