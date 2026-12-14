"use strict";
const path=require("node:path"),{randomUUID}=require("node:crypto"),{physicalPath}=require("../multi-project/model-source-permissions"),{invariant}=require("../multi-project/errors");

function uiDesignClaims(context){
 invariant(/^[a-zA-Z0-9_-]{1,100}$/.test(context.ownerId||""),"TARGET_MISMATCH","UI admission needs an exact native task.");
 return [...new Set([physicalPath(context.sourceRoot),physicalPath(context.workingRoot||context.sourceRoot)])].map(resourceRoot=>({resourceRoot,namespace:"project-baseline",domain:"source",mode:"read",confidence:"exact"})).concat({resourceRoot:physicalPath(path.join(context.canvasStoreRoot,"ui-design","tasks",context.ownerId)),namespace:"ui-design",domain:context.ownerId,mode:"write",confidence:"exact"});
}
function createUiDesignTurnAdapter({runtimes,admission,context,executionContext,accountGeneration=()=>0,cycleFor=null,observeWait=operation=>operation()}){
 return async(input,operation)=>{
  const runtime=runtimes.get(input.projectId),epoch=runtime.contextEpoch,ownerId=`ui-design:${input.operationId}`,claims=uiDesignClaims(input),cycle=cycleFor?.(input)?.validate(claims,{requiresModel:true});
  if(input.signal?.aborted)throw Object.assign(Error("UI role paused"),{code:"turn_interrupted"});
  const lease=await observeWait(()=>admission.acquire({projectId:runtime.projectId,ownerType:"auxiliary",ownerId,class:"background",idempotencyKey:ownerId+":"+randomUUID(),accountGeneration:Number(accountGeneration()),resourceClaims:claims,...(cycle?{resourceParent:{leaseId:cycle.leaseId,generation:cycle.generation,parentOwnerType:cycle.ownerType,parentOwnerId:cycle.ownerId}}:{})},{signal:input.signal,requestScopedCancellation:true}));
  const heartbeat=setInterval(()=>admission.heartbeat(lease.leaseId).catch(()=>{}),10000);heartbeat.unref?.();let failure=null;
  try{
   invariant(runtimes.get(runtime.projectId,{epoch})===runtime&&physicalPath(runtime.sourceRoot)===physicalPath(input.sourceRoot)&&physicalPath(runtime.canvasStoreRoot)===physicalPath(input.canvasStoreRoot)&&physicalPath(runtime.workingRoot||runtime.sourceRoot)===physicalPath(input.workingRoot||input.sourceRoot),"TARGET_MISMATCH","UI project changed while waiting for model capacity.");
   admission.validateLease(lease.leaseId,{projectId:runtime.projectId,ownerType:"auxiliary",ownerId,requiresModel:true});cycleFor?.(input)?.validate(claims,{requiresModel:true});
   if(input.signal?.aborted)throw Object.assign(Error("UI role paused"),{code:"turn_interrupted"});
   runtime.activeExecutions.set(ownerId,Object.freeze({ownerType:"auxiliary",ownerId,jobId:input.operationId,admissionLeaseId:lease.leaseId}));
   const invoke=()=>context.run(runtime,operation);return await executionContext.run({admission,lease,projectId:runtime.projectId,ownerType:"auxiliary",ownerId},invoke);
  }catch(error){failure=error;throw error;}
  finally{clearInterval(heartbeat);const released=await admission.release(lease.leaseId,{outcome:failure?failure.code==="turn_interrupted"?"stopped":"error":"completed",error:failure});if(released.released&&runtime.activeExecutions.get(ownerId)?.admissionLeaseId===lease.leaseId)runtime.activeExecutions.delete(ownerId);}
 };
}
module.exports={createUiDesignTurnAdapter,uiDesignClaims};
