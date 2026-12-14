"use strict";
const {physicalPath}=require("../multi-project/model-source-permissions");

function cleanupClaims({sourceRoot,targetRoot,workspaceRoot=null,artifactRoot=null,sessionId,kind}){
 const source=(root,mode)=>({resourceRoot:root,namespace:"project-baseline",domain:"source",mode,confidence:"exact"});
 const claims=[source(sourceRoot,kind==="advisor"?"read":"write")];
 if(targetRoot!==sourceRoot)claims.push(source(targetRoot,kind==="advisor"?"read":"write"));
 if(workspaceRoot&&kind!=="advisor")claims.push(source(workspaceRoot,"write"));
 if(artifactRoot)claims.push({resourceRoot:artifactRoot,namespace:`cleanup-session:${sessionId}`,domain:"cleanup",mode:"write",confidence:"exact"});
 return claims;
}

function createCleanupLifecycle({runtimes,admission,context,accountGeneration=()=>0,pathsForSession=null}){
  return {run:async(input,operation)=>{
    const runtime=runtimes.get(input.projectId,{allowClosing:true}),ownerId=String(input.ownerId);
    const advisor=input.kind==='advisor',sourceRoot=input.sourceRoot||runtime.sourceRoot,targetRoot=input.targetRoot||runtime.workingRoot||sourceRoot,paths=pathsForSession?.(input.projectId,input.sessionId),claims=cleanupClaims({sourceRoot,targetRoot,workspaceRoot:paths?.workspace,artifactRoot:paths?.root,sessionId:input.sessionId,kind:input.kind}),cycle=input.cyclePermit?.validate(claims,{requiresModel:false});
    const boundSource=sourceRoot?physicalPath(sourceRoot):null,boundTarget=targetRoot?physicalPath(targetRoot):null;
    if(runtime.projectId&&String(runtime.projectId)!==String(input.projectId)||runtime.sourceRoot&&boundSource!==physicalPath(runtime.sourceRoot))throw Object.assign(Error("Очистка относится к другому проекту."),{code:"TARGET_MISMATCH"});
    const lease=await admission.acquire({projectId:input.projectId,ownerType:"project-cleanup",ownerId,class:advisor?'interactive':"background",requiresModel:false,idempotencyKey:`project-cleanup:${input.operationId}`,accountGeneration:Number(accountGeneration()),resourceClaims:claims,...(cycle?{resourceParent:{leaseId:cycle.leaseId,generation:cycle.generation,parentOwnerType:cycle.ownerType,parentOwnerId:cycle.ownerId}}:{})},{signal:input.signal,requestScopedCancellation:true});
    let heartbeat=null,record=null,outcome="completed",failure=null;
    try{
      admission.validateLease(lease.leaseId,{projectId:input.projectId,ownerId});
      const fresh=runtimes.get(input.projectId,{allowClosing:true});
      if(fresh!==runtime||fresh.sourceRoot&&physicalPath(fresh.sourceRoot)!==boundSource||fresh.workingRoot&&physicalPath(fresh.workingRoot)!==boundTarget||fresh.lifecycle&&fresh.lifecycle!=="open")throw Object.assign(Error("Адрес очистки изменился во время ожидания."),{code:"TARGET_MISMATCH"});
      if(input.signal?.aborted)throw Object.assign(new Error("Очистка остановлена до выполнения."),{code:"OPERATION_STOPPED"});
      record=Object.freeze({ownerType:"project-cleanup",ownerId,sessionId:input.sessionId,operationId:input.operationId,kind:input.kind,admissionLeaseId:lease.leaseId});
      runtime.activeExecutions.set(ownerId,record);
      heartbeat=setInterval(()=>admission.heartbeat(lease.leaseId).catch(()=>{}),10000);heartbeat.unref?.();
      return await context.run(runtime,operation);
    }catch(error){failure=error;outcome=input.signal?.aborted||["OPERATION_STOPPED","turn_interrupted","ADMISSION_INTERRUPTED"].includes(error?.code)?"stopped":"error";throw error;}
    finally{
      clearInterval(heartbeat);
      if(record&&runtime.activeExecutions.get(ownerId)===record)runtime.activeExecutions.delete(ownerId);
      await admission.release(lease.leaseId,{outcome,error:failure});
    }
  }};
}
module.exports={createCleanupLifecycle,cleanupClaims};
