"use strict";
const {randomUUID}=require("node:crypto");
const {physicalPath}=require("../multi-project/model-source-permissions");
function claimsForKind(kind,{sourceRoot=null,testingRoot=null}={}){
 const source=mode=>({namespace:"project-baseline",domain:"source",mode,confidence:"exact",...(sourceRoot?{resourceRoot:sourceRoot}:{})}),testing=mode=>({namespace:"experimental-worktree",domain:"testing",mode,confidence:"exact",...(testingRoot?{resourceRoot:testingRoot}:{})});
 if(kind==="advisor")return [{namespace:"experimental-documents",domain:"discussion",mode:"read",confidence:"exact",...(testingRoot?{resourceRoot:testingRoot}:{})}];
 if(kind==="preparation")return [source("read"),testing("write")];
 if(kind==="promotion-prepare")return [source("read"),testing("read")];
 if(["promotion-confirm","promotion-revert","file-recovery"].includes(kind))return [source("write"),testing("read")];
 return [testing(kind==="analysis"?"read":"write")];
}
function createExperimentalTestingLifecycle({runtimes,admission,context,accountGeneration=()=>0,testingRootForProject=null}){
 return {run:async(request,operation)=>{
  const runtime=runtimes.get(request.projectId,{allowClosing:true}),attempt=request.operationAttemptId||randomUUID(),executionKey=`experimental-testing:${request.ownerId}:${attempt}`;
  const boundRoot=request.sourceRoot||runtime.sourceRoot,sourceRoot=boundRoot?physicalPath(boundRoot):null,rawTestingRoot=typeof testingRootForProject==="function"?await testingRootForProject(request.projectId):null,testingRoot=rawTestingRoot?physicalPath(rawTestingRoot):null;
  if(runtime.sourceRoot&&sourceRoot!==physicalPath(runtime.sourceRoot)||runtime.projectId&&String(runtime.projectId)!==String(request.projectId))throw Object.assign(new Error("Полигон относится к другому проекту."),{code:"TARGET_MISMATCH"});
  const claims=claimsForKind(request.kind==="file-recovery"?request.resourceKind||"promotion-confirm":request.kind,{sourceRoot,testingRoot}),cycle=request.cyclePermit?.validate(claims,{requiresModel:false});
  const lease=await admission.acquire({projectId:request.projectId,ownerType:"experimental-testing",ownerId:String(request.ownerId),class:"background",requiresModel:false,idempotencyKey:`experimental-testing:${request.kind}:${attempt}`,accountGeneration:Number(accountGeneration()),resourceClaims:claims,...(cycle?{resourceParent:{leaseId:cycle.leaseId,generation:cycle.generation,parentOwnerType:cycle.ownerType,parentOwnerId:cycle.ownerId}}:{})},{signal:request.signal,requestScopedCancellation:true});
  let heartbeat,outcome="completed",failure=null,evidence=null;
  try{
   admission.validateLease(lease.leaseId,{projectId:request.projectId,ownerId:String(request.ownerId)});
   const fresh=runtimes.get(request.projectId,{allowClosing:true}),currentTestingRoot=typeof testingRootForProject==="function"?await testingRootForProject(request.projectId):null;
   if(fresh!==runtime||fresh.sourceRoot&&physicalPath(fresh.sourceRoot)!==sourceRoot||(currentTestingRoot?physicalPath(currentTestingRoot):null)!==testingRoot||fresh.lifecycle&&fresh.lifecycle!=="open")throw Object.assign(new Error("Адрес полигона изменился во время ожидания."),{code:"TARGET_MISMATCH"});
   if(request.signal?.aborted)throw Object.assign(new Error("Операция остановлена."),{code:"OPERATION_STOPPED"});
   runtime.activeExecutions.set(executionKey,Object.freeze({ownerType:"experimental-testing",ownerId:String(request.ownerId),taskId:request.taskId||null,runId:request.runId||null,kind:request.kind,admissionLeaseId:lease.leaseId}));
   heartbeat=setInterval(()=>admission.heartbeat(lease.leaseId).catch(()=>{}),10000);heartbeat.unref?.();
   const result=await context.run(runtime,operation);if(result?.executionConfirmation?.state==="unconfirmed"){outcome="unconfirmed";evidence=result.executionConfirmation;}return result;
  }catch(error){failure=error;outcome=["OPERATION_STOPPED","turn_interrupted","ADMISSION_INTERRUPTED"].includes(error.code)?"stopped":"error";throw error;}
  finally{if(heartbeat)clearInterval(heartbeat);if(runtime.activeExecutions.get(executionKey)?.admissionLeaseId===lease.leaseId)runtime.activeExecutions.delete(executionKey);await admission.release(lease.leaseId,{outcome,error:failure,evidence});}
 }};
}
module.exports={createExperimentalTestingLifecycle,claimsForKind};
