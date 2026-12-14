"use strict";

const path=require("path"),crypto=require("crypto"),fs=require("fs/promises");
const {invariant}=require("../multi-project/errors"),{physicalPath}=require("../multi-project/model-source-permissions"),{exactPlanTerminal}=require("./plan-checkpoint-proof");
const sameRoot=(left,right)=>path.resolve(left||"").toLowerCase()===path.resolve(right||"").toLowerCase();
const unknownWriter=job=>["dispatching","running"].includes(job.record?.checkpoint?.status);

function createPlanTurnAdapter({runtimes,admission,context,executionContext=null,accountGeneration=()=>0,cycleForJob=null,observeWait=operation=>operation(),recordExecutionStarted=null}={}){
  const find=job=>{
    const found=runtimes.list({includeClosing:true}).find(runtime=>sameRoot(runtime.sourceRoot,job.projectPath));
    if(!found)throw Object.assign(new Error("Исходный проект подготовки плана закрыт."),{code:"PROJECT_NOT_OPEN"});
    return runtimes.get(found.projectId);
  };
  const release=async(job,runtime,leaseId,outcome,options={})=>{
    const result=await admission.release(leaseId,{outcome,...options});
    if(!result.released)return false;
    if(runtime.activeExecutions.get(job.ownerId)?.admissionLeaseId===leaseId)runtime.activeExecutions.delete(job.ownerId);
    await job.save({admission_lease_id:null,admission_command_id:null,waiting_for:null});return true;
  };
  const adapter=async({job,signal},operation)=>{
    const runtime=find(job),epoch=runtime.contextEpoch,sourceCandidate=runtime.sourceRoot,documentCandidate=job.store?.paths?.workspace?.(job.workspaceId)?.root||job.projectPath,sourceRoot=await fs.realpath(sourceCandidate).catch(()=>path.resolve(sourceCandidate)),documentRoot=await fs.realpath(documentCandidate).catch(()=>path.resolve(documentCandidate));
    const commandId=`${job.ownerId}:${crypto.randomUUID()}`;
    await job.save({waiting_for:"capacity",admission_command_id:commandId});
    const claims=[{resourceRoot:sourceRoot,namespace:"project-baseline",domain:"source",mode:"read",confidence:"exact"},{resourceRoot:documentRoot,namespace:"idea-architect-documents",domain:job.workspaceId,mode:"write",confidence:"exact"}],cycle=cycleForJob?.(job)?.validate(claims,{requiresModel:true});
    const lease=await observeWait(()=>admission.acquire({projectId:runtime.projectId,ownerType:"idea-architect",ownerId:job.ownerId,class:"background",idempotencyKey:commandId,accountGeneration:Number(accountGeneration()),resourceClaims:claims,...(cycle?{resourceParent:{leaseId:cycle.leaseId,generation:cycle.generation,parentOwnerType:cycle.ownerType,parentOwnerId:cycle.ownerId}}:{})},{signal,requestScopedCancellation:true}));
    let error=null;
    const heartbeat=setInterval(()=>admission.heartbeat(lease.leaseId).catch(()=>job.control("pause",{reason:"admission-lost"}).catch(()=>{})),10000);heartbeat.unref?.();
    try{
      invariant(runtimes.get(runtime.projectId,{epoch})===runtime&&physicalPath(runtime.sourceRoot)===physicalPath(sourceRoot)&&physicalPath(documentCandidate)===physicalPath(documentRoot),"TARGET_MISMATCH","Plan model scope changed while waiting.");admission.validateLease(lease.leaseId,{projectId:runtime.projectId,ownerType:"idea-architect",ownerId:job.ownerId});cycleForJob?.(job)?.validate(claims,{requiresModel:true});await job.boundary();
      runtime.activeExecutions.set(job.ownerId,Object.freeze({ownerType:"idea-architect",ownerId:job.ownerId,workspaceId:job.workspaceId,planWorkspaceId:job.planId,operationId:job.operationId,admissionLeaseId:lease.leaseId}));
      await job.save({admission_lease_id:lease.leaseId,waiting_for:null});
      const execute=()=>context.run(runtime,operation),admitted={admission,lease,projectId:runtime.projectId,ownerType:"idea-architect",ownerId:job.ownerId};
      return executionContext?.run?await executionContext.run(admitted,execute):await execute();
    }catch(cause){error=cause;throw cause;}
    finally{
      clearInterval(heartbeat);
      let checkpoint=job.record?.checkpoint,physicalError=null;
      if(error&&unknownWriter(job)&&!["turn_interrupted","turn_failed"].includes(error.code)){
        const recovered=typeof job.chatService.reconcileIdeaArchitectRoleCheckpoint==="function"?await observeWait(()=>job.chatService.reconcileIdeaArchitectRoleCheckpoint(checkpoint)).catch(()=>null):null;
        const resolved=exactPlanTerminal(checkpoint,recovered);
        if(resolved){await job.save({checkpoint:resolved});checkpoint=resolved;}
      }
      try{await job.inspectProcesses?.({stop:true});}catch(cause){physicalError=cause;}
      if(physicalError||error&&unknownWriter(job)){
        await release(job,runtime,lease.leaseId,"unconfirmed",{error:Object.assign(new Error(physicalError?.message||error.message),{nativeEffectUnknown:true,nativeThreadId:checkpoint?.threadId||null,nativeTurnId:checkpoint?.turnId||null,code:physicalError?.code||error.code||"PLAN_TURN_UNCONFIRMED"})});
        if(!error&&physicalError)throw physicalError;
      }else await release(job,runtime,lease.leaseId,error?"error":"completed",{error,...(checkpoint?.threadId&&checkpoint.turnId?{evidence:{nativeTerminalConfirmed:true,threadId:checkpoint.threadId,turnId:checkpoint.turnId}}:{})});
    }
  };
  adapter.observeModel=observeWait;
  adapter.reconcile=async job=>{
    const leaseId=job.record?.admission_lease_id;if(!leaseId||unknownWriter(job))return;
    await job.inspectProcesses?.({stop:true});
    const found=runtimes.list({includeClosing:true}).find(runtime=>sameRoot(runtime.sourceRoot,job.projectPath));
    if(!found)throw Object.assign(new Error("Проект прежнего lease недоступен."),{code:"PROJECT_NOT_OPEN"});
    const runtime=runtimes.get(found.projectId,{allowClosing:true});
    const request=admission.snapshot().requests.find(value=>value.lease?.leaseId===leaseId);
    if(request){
      invariant(request.projectId===runtime.projectId&&request.ownerType==="idea-architect"&&request.ownerId===job.ownerId&&(!job.record.admission_command_id||request.idempotencyKey===job.record.admission_command_id),"TARGET_MISMATCH","Plan checkpoint refers to another model command.");
      let evidence=null;
      if(request.nativeEffect){const checkpoint=job.record.checkpoint,native=request.nativeEffect;if(!checkpoint?.threadId||!checkpoint.turnId||checkpoint.threadId!==native.threadId||checkpoint.turnId!==native.turnId||!["completed","interrupted"].includes(checkpoint.status))return; evidence={nativeTerminalConfirmed:true,threadId:checkpoint.threadId,turnId:checkpoint.turnId};}
      if(!await release(job,runtime,leaseId,"recovered",{evidence}))return;
      return;
    }
    if(runtime.activeExecutions.get(job.ownerId)?.admissionLeaseId===leaseId)runtime.activeExecutions.delete(job.ownerId);
    await job.save({admission_lease_id:null,admission_command_id:null,waiting_for:null});
  };
  if(recordExecutionStarted)adapter.recordExecutionStarted=recordExecutionStarted;
  return adapter;
}

module.exports={createPlanTurnAdapter,unknownWriter};
