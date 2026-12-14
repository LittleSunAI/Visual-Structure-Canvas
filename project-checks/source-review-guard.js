"use strict";
const fs=require("node:fs/promises"),{randomUUID,createHash}=require("node:crypto"),{NATIVE_QUEUE_CONTROL}=require("./native-queue-control");
const SOURCE_REVIEW_PERMIT=Symbol("project-check-source-review-permit");
const SOURCE_REVIEW_FINGERPRINT=Symbol("project-check-source-review-fingerprint");
const fail=(code,message)=>Object.assign(new Error(message),{code});
const NO_EFFECT_ERRORS=new Set(["PROJECT_CHECK_CANCEL_REVIEW_REQUIRED","PROJECT_CHECK_RESTORE_REVIEW_REQUIRED","RESTORE_PREVIEW_STALE","BASELINE_UNAVAILABLE","PROJECT_CHECK_CANCEL_CONFLICT","INVALID_PROJECT_CHECK_TRANSITION","STALE_PROJECT_CHECK_REVISION"]);

// Pause/observe the existing native owner before a reviewed local source
// action. The permit is internal and never supplied by renderer JSON.
class CheckSourceReviewGuard{
 constructor({service,boundary,resources,contextForProject,confirmStopped,timeoutMs=4000}){Object.assign(this,{service,boundary,resources,contextForProject,confirmStopped,timeoutMs});this.tails=new Map();}
 run(root,request,operation){
  const key=JSON.stringify([root,String(request.sessionId)]),previous=this.tails.get(key)||Promise.resolve();
  const pending=previous.catch(()=>{}).then(()=>this.execute(root,request,operation)).finally(()=>{if(this.tails.get(key)===pending)this.tails.delete(key);});this.tails.set(key,pending);return pending;
 }
 async validateReceipt(root,request,saved,fingerprint){
  const runtime=await this.validateSavedBinding(root,saved);
  if(saved.sessionId!==String(request.sessionId)||saved.commandId!==String(request.commandId))throw fail("TARGET_MISMATCH","Квитанция восстановления относится к другому проекту или поручению.");
  if(saved.sourceCommandFingerprint!==fingerprint)throw fail("ADMISSION_IDEMPOTENCY_CONFLICT","Повтор команды восстановления содержит другое поручение.");return runtime;
 }
 async validateSavedBinding(root,saved){
  const runtime=await this.contextForProject(saved.projectId),actionId=createHash("sha256").update(JSON.stringify(["source-review",String(saved.sessionId),String(saved.commandId)])).digest("hex");
  if(saved.schemaVersion!==1||saved.kind!=="source-control"||!["restore-baseline","cancel-session"].includes(saved.sourceType)||saved.operationId!==actionId||!saved.commandId||!/^[0-9a-f]{64}$/u.test(saved.sourceCommandFingerprint||"")||saved.sourceRoot!==await fs.realpath(root)||saved.sourceRoot!==await fs.realpath(runtime.sourceRoot)||String(runtime.projectId)!==saved.projectId)throw fail("TARGET_MISMATCH","Квитанция восстановления относится к другому проекту или поручению.");
  return runtime;
 }
 async nativeAck(root,saved){
  if(saved.sourceType==="cancel-session"){
   const ack=await this.service.store.cancellationReceipt(root,saved.sessionId,saved.commandId);
   return ack?.recoveryMarker?.projectId===saved.projectId?ack:null;
  }
  const session=await this.service.get(root,saved.sessionId).catch(error=>error.code==="PROJECT_CHECK_NOT_FOUND"?null:Promise.reject(error));
  return session?.restore?.verified===true&&session.restore.commandId===saved.commandId?{sessionId:saved.sessionId,restore:session.restore}:null;
 }
 async commitAck(root,intent,sourceAck){
  const saved=await this.boundary.receipts.update(root,intent.sessionId,intent.operationId,current=>({...current,...intent,state:sourceAck.cancelled?"cancelled":"completed",effectStopped:true,sourceAck,finishedAt:new Date().toISOString()}));
  if(saved.cycleOperationId)await this.boundary.receipts.update(root,saved.sessionId,saved.cycleOperationId,current=>{
   if(!current||current.projectId!==saved.projectId||current.sessionId!==saved.sessionId||current.sourceRoot!==saved.sourceRoot||current.kind==="source-control")throw fail("TARGET_MISMATCH","Связанный цикл восстановления относится к другому исполнению.");
   if(["completed","cancelled","error"].includes(current.state)&&current.effectStopped===true)return current;
   return {...current,state:sourceAck.cancelled?"cancelled":"completed",effectStopped:true,...(sourceAck.cancelled?{nativeCancellationVerified:true}:{}),finishedAt:new Date().toISOString()};
  });
  if(saved.cycleOperationId){const cycle=await this.boundary.receipts.read(root,saved.sessionId,saved.cycleOperationId),job=this.boundary.find(cycle);if(job)await this.boundary.coordinator.refresh(job.jobId);}
  if(saved.sourceLease&&!saved.sourceLease.borrowed){
   const lease=this.resources.activeForProject(saved.projectId).find(value=>value.leaseId===saved.sourceLease.leaseId);
   if(lease){if(lease.ownerType!=="project-check"||lease.ownerId!==saved.sourceLease.ownerId||lease.generation!==saved.sourceLease.generation)throw fail("TARGET_MISMATCH","Владение source action изменилось.");await this.resources.release(lease.leaseId,lease.generation);}
  }
  return saved;
 }
 async replay(root,saved){
  await this.validateSavedBinding(root,saved);
  const ack=saved.sourceAck||await this.nativeAck(root,saved);
  if(!ack)throw fail("NATIVE_SOURCE_RESULT_UNCONFIRMED","Итог прежнего восстановления ещё не подтверждён. Новая запись не выполнялась.");
  const settled=await this.commitAck(root,saved,ack);
  return ack.cancelled?{...ack,replayed:true}:{...await this.service.get(root,saved.sessionId),restore:settled.sourceAck.restore,replayed:true};
 }
 async reconcileProject(projectId){
  const runtime=await this.contextForProject(String(projectId)),root=await fs.realpath(runtime.sourceRoot),results=[];
  for(const sessionId of await this.boundary.receipts.sessionIds(root))for(const saved of await this.boundary.receipts.list(root,sessionId)){
   if(saved.kind!=="source-control")continue;
   await this.validateSavedBinding(root,saved);
   if(saved.projectId!==String(projectId)||saved.sessionId!==sessionId)throw fail("TARGET_MISMATCH","Квитанция восстановления находится в другом проекте или сессии.");
   if(saved.noEffectError)continue;
   const ack=saved.sourceAck||await this.nativeAck(root,saved);
   if(ack){await this.commitAck(root,saved,ack);results.push({sessionId,operationId:saved.operationId,state:ack.cancelled?"cancelled":"completed"});}
   else results.push({sessionId,operationId:saved.operationId,state:"unconfirmed"});
  }
  return results;
 }
 async execute(root,request,operation){
  const actionId=createHash("sha256").update(JSON.stringify(["source-review",String(request.sessionId),String(request.commandId)])).digest("hex"),fingerprint=createHash("sha256").update(JSON.stringify(request)).digest("hex"),saved=await this.boundary.receipts.read?.(root,String(request.sessionId),actionId);
  if(saved){
   await this.validateReceipt(root,request,saved,fingerprint);
   if(saved.noEffectError)throw fail(saved.noEffectError.code,saved.noEffectError.message);
   return this.replay(root,saved);
  }
  const session=await this.service.get(root,String(request.sessionId));if(!this.service.validateCommand(session,request))return session;
  const runtime=await this.contextForProject(session.projectId),sourceRoot=await fs.realpath(runtime.sourceRoot);
  if(sourceRoot!==await fs.realpath(root)||session.projectId!==runtime.projectId)throw fail("TARGET_MISMATCH","Поручение восстановления относится к другому проекту.");
  let records=await this.boundary.receipts.list(root,session.sessionId);
  for(const pending of records.filter(value=>value.kind==="source-control"&&!["completed","cancelled","error"].includes(value.state)))await this.replay(root,pending);
  records=await this.boundary.receipts.list(root,session.sessionId);
  const receipt=records.find(value=>value.kind!=="source-control"&&!["completed","cancelled","error"].includes(value.state)),job=receipt&&this.boundary.find(receipt);
  const guarded=()=>this.operate(sourceRoot,session,request,operation,runtime,receipt,job,{actionId,fingerprint});
  return job?this.boundary.coordinator.withNativeControl(job.jobId,guarded):guarded();
 }
 async operate(root,session,request,operation,runtime,receipt,job,identity){
  let timeout,lease=null,ownedLease=false,recordKey=null,heartbeat=null,operationReturned=false,originalClaims=null,uncertainResult=false,intent=null,ackCommitted=false,noEffect=false,operationInvoked=false;
  try{
   const stop=receipt?this.boundary.controlAdmitted({...job,nativeRef:job.nativeRef},{action:"pause",scope:"project"}):this.service.pause(root,session.sessionId,{commandId:`source-review-pause:${request.commandId}:${session.revision}`,expectedRevision:session.revision,[NATIVE_QUEUE_CONTROL]:true});
   await Promise.race([stop,new Promise((_resolve,reject)=>{timeout=setTimeout(()=>reject(fail("NATIVE_STOP_UNCONFIRMED","Прежнее исполнение ещё не подтвердило остановку. Восстановление не начато.")),this.timeoutMs);})]);clearTimeout(timeout);
   if(!await this.confirmStopped({projectId:session.projectId,sessionId:session.sessionId,root,receipt}))throw fail("NATIVE_STOP_UNCONFIRMED","Исход прежнего исполнения неизвестен. Восстановление не начато.");
   const currentRuntime=await this.contextForProject(session.projectId);
   if(currentRuntime!==runtime||currentRuntime.projectId!==session.projectId||await fs.realpath(currentRuntime.sourceRoot)!==root)throw fail("TARGET_MISMATCH","Исходный проект изменился во время подтверждения остановки.");
   const claim={resourceRoot:root,domain:"source",namespace:"project-baseline",mode:"write",confidence:"exact"},currentJob=job&&this.boundary.queue.job(job.jobId);
   if(currentJob?.resourceLease){
    const held=this.resources.activeForProject(session.projectId).find(value=>value.leaseId===currentJob.resourceLease.leaseId);
    if(!held||held.ownerType!=="project-check"||held.ownerId!==session.sessionId||held.requiresReconciliation)throw fail("NATIVE_STOP_UNCONFIRMED","Владение проверкой ещё требует сверки.");
    originalClaims=structuredClone(held.claims);const expanded=await this.resources.expand(held.leaseId,[claim]);if(!expanded.expanded)throw fail("RESOURCE_BUSY","Проект ещё используется другой работой. Восстановление не начато.");lease=expanded.lease;
    await this.boundary.receipts.update(root,session.sessionId,receipt.operationId,current=>({...current,claim}));
   }else{
    const acquired=await this.resources.acquire({projectId:session.projectId,ownerType:"project-check",ownerId:`source-review:${session.sessionId}:${request.commandId}`,claims:[claim]});
    if(!acquired.granted)throw fail("RESOURCE_BUSY","Проект ещё используется другой работой. Восстановление не начато.");lease=acquired.lease;ownedLease=true;
   }
   recordKey=`check-source-review:${randomUUID()}`;runtime.activeExecutions.set(recordKey,Object.freeze({ownerType:"project-check",ownerId:session.sessionId,resourceLeaseId:lease.leaseId,kind:"source-review"}));
   heartbeat=setInterval(()=>this.resources.heartbeat(lease.leaseId,lease.generation).catch(()=>{}),10000);heartbeat.unref?.();
   const validate=()=>{if(runtime.lifecycle&&runtime.lifecycle!=="open")throw fail("CLOSING_IN_PROGRESS","Проект больше не принимает изменения.");if(runtime.projectId!==session.projectId||require("../multi-project/model-source-permissions").physicalPath(runtime.sourceRoot)!==require("../multi-project/model-source-permissions").physicalPath(root))throw fail("TARGET_MISMATCH","Адрес исходного проекта изменился перед восстановлением.");return this.resources.validateDelegation({leaseId:lease.leaseId,generation:lease.generation,projectId:session.projectId,parentOwnerType:lease.ownerType,parentOwnerId:lease.ownerId,claims:[claim]});};
   const fresh=await this.service.get(root,session.sessionId),secured={...request,expectedRevision:fresh.revision,[SOURCE_REVIEW_PERMIT]:Object.freeze({projectId:session.projectId,sessionId:session.sessionId,leaseId:lease.leaseId,validate})};
   validate();
   if(request.confirmed===true){
    intent={schemaVersion:1,projectId:session.projectId,sessionId:session.sessionId,sourceRoot:root,operationId:identity.actionId,commandId:request.commandId,kind:"source-control",sourceType:request.type,claim,state:"prepared",effectStopped:false,sourceCommandFingerprint:identity.fingerprint,acceptedAt:new Date().toISOString(),sourceLease:{leaseId:lease.leaseId,generation:lease.generation,ownerId:lease.ownerId,borrowed:!ownedLease},...(receipt?{cycleOperationId:receipt.operationId}:{})};
    await this.boundary.receipts.update(root,session.sessionId,identity.actionId,()=>intent);
   }
   operationInvoked=true;const result=await operation(secured);
   uncertainResult=request.confirmed===true&&result?.restore&&result.restore.verified!==true;
   if(request.confirmed===true&&(result?.cancelled===true||result?.restore?.verified===true)){
    if(result.cancelled&&(result.recoveryMarker?.sessionId!==session.sessionId||result.recoveryMarker?.projectId!==session.projectId||result.recoveryMarker?.restore?.verified!==true))throw fail("NATIVE_CANCEL_UNCONFIRMED","Результат полной отмены пока не подтверждён.");
    const sourceAck=result.cancelled===true?{sessionId:session.sessionId,cancelled:true,recoveryMarker:result.recoveryMarker,cleanupDeferred:result.cleanupDeferred,cleanupError:result.cleanupError}:{sessionId:session.sessionId,restore:result.restore};
    await this.commitAck(root,intent,sourceAck);ackCommitted=true;
   }
   operationReturned=true;return result;
  }catch(error){
   noEffect=!operationInvoked||NO_EFFECT_ERRORS.has(error.code)||error.nativeEffectNotStarted===true;
   if(intent&&noEffect)await this.boundary.receipts.update(root,session.sessionId,identity.actionId,current=>({...current,state:"error",effectStopped:true,noEffectError:{code:error.code,message:String(error.message)}}));
   throw error;
  }finally{
   clearTimeout(timeout);clearInterval(heartbeat);if(recordKey)runtime.activeExecutions.delete(recordKey);
   if(ownedLease&&lease){
    let durable=null;try{durable=await this.service.get(root,session.sessionId);}catch(error){if(error.code!=="PROJECT_CHECK_NOT_FOUND")throw error;}
    // A failed restoration/deletion remains fenced for native reconciliation.
    // Missing session data after an unacknowledged deletion is not stop proof.
    if(!ackCommitted&&!uncertainResult&&(!intent||noEffect)&&(operationReturned&&!durable||durable&&!durable.pendingRestore&&!durable.pendingCancellation))await this.resources.release(lease.leaseId,lease.generation);
   }
   if(!ownedLease&&lease&&originalClaims&&!uncertainResult){
    let durable=null;try{durable=await this.service.get(root,session.sessionId);}catch(error){if(error.code!=="PROJECT_CHECK_NOT_FOUND")throw error;}
    if(durable&&!durable.pendingRestore&&!durable.pendingCancellation&&(!intent||noEffect)&&(!request.confirmed||!operationReturned)){
      await this.resources.narrow(lease.leaseId,lease.generation,originalClaims);await this.boundary.receipts.update(root,session.sessionId,receipt.operationId,current=>({...current,claim:receipt.claim}));
    }
   }
  }
 }
}
module.exports={CheckSourceReviewGuard,SOURCE_REVIEW_PERMIT,SOURCE_REVIEW_FINGERPRINT};
