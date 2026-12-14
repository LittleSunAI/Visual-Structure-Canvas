"use strict";

const {randomUUID}=require("node:crypto");
const {invariant}=require("./errors");

function resourceParentFromLease(lease){
  const parent=lease?.resourceLease;
  if(!parent)return lease?.resourceParent?structuredClone(lease.resourceParent):null;
  return {leaseId:parent.leaseId,generation:parent.generation,parentOwnerType:parent.ownerType,parentOwnerId:parent.ownerId};
}

async function acquireModelTurnAdmission({admission,executionContext=null,projectId,ownerType,ownerId,parentLease=null,claims=[],fallbackClaims=claims,accountGeneration=0,signal=null,idempotencyKey=null,commandFingerprint=null,interactive=false}){
  invariant(admission&&typeof admission.acquire==="function","INVALID_MODEL_TURN_ADMISSION","Model turn admission requires a broker.");
  const project=String(projectId||""),type=String(ownerType||""),owner=String(ownerId||"");
  invariant(project&&type&&owner,"INVALID_MODEL_TURN_ADMISSION","Model turn owner binding is required.");
  invariant(commandFingerprint===null||typeof commandFingerprint==='string'&&/^[a-f0-9]{64}$/u.test(commandFingerprint),"INVALID_MODEL_TURN_ADMISSION","Native operation fingerprint is invalid.");
  invariant(typeof interactive==="boolean","INVALID_MODEL_TURN_ADMISSION","Model admission classification must be a trusted boolean.");
  const commandId=String(idempotencyKey||`${type}:${owner}:${randomUUID()}`),resourceParent=resourceParentFromLease(parentLease),resourceClaims=resourceParent?(claims.length?claims:(parentLease.resourceLease?.claims||parentLease.resourceClaims||[])):fallbackClaims,requestId=randomUUID();let lease;
  try{lease=await admission.acquire({
    projectId:project,ownerType:type,ownerId:owner,class:interactive?"interactive":"background",requiresModel:true,
    requestId,idempotencyKey:commandId,accountGeneration:Number(accountGeneration),...(commandFingerprint?{commandFingerprint}:{}),
    resourceClaims, ...(resourceParent?{resourceParent}:{})
  },{signal,requestScopedCancellation:true});}catch(error){
    const request=error.request;
    // acquire itself proves this lease was never delivered. A fresh random
    // request ID excludes idempotent replay of another consumer's lease.
    // No absence-of-turn/start inference is used for historical recovery.
    if(error.admissionNotDelivered===true&&request?.requestId===requestId&&request.leaseId){
      try{await admission.release(request.leaseId,{outcome:"stopped",evidence:{nativeNotDispatched:true,projectId:project,ownerType:type,ownerId:owner,commandId}});}
      catch(cause){throw Object.assign(new Error("Undelivered model admission could not persist its stop."),{code:"MODEL_ADMISSION_STOP_UNCONFIRMED",nativeEffectUnknown:true,cause});}
    }
    throw error;
  }
  const heartbeat=setInterval(()=>admission.heartbeat(lease.leaseId).catch(()=>{}),10000);heartbeat.unref?.();
  let released=false;
  return {lease,projectId:project,ownerType:type,ownerId:owner,commandId,
    recordNativeDispatch:checkpoint=>admission.recordNativeDispatch(lease.leaseId,checkpoint),
    run:operation=>{invariant(typeof operation==="function","INVALID_MODEL_TURN_ADMISSION","Model turn operation is required.");admission.validateLease(lease.leaseId,{projectId:project,ownerType:type,ownerId:owner,requiresModel:true});if(signal?.aborted)throw Object.assign(new Error("Модельный ход остановлен до отправки."),{code:"OPERATION_STOPPED"});const admitted={admission,lease,projectId:project,ownerType:type,ownerId:owner};return executionContext?.run?executionContext.run(admitted,operation):operation();},
    release:async(outcome="completed",evidence=null)=>{
      if(released)return {released:true};
      clearInterval(heartbeat);
      try{
        const result=await admission.release(lease.leaseId,{outcome,evidence});
        released=result?.released===true;
        return result;
      }catch(error){return {released:false,error:{code:error.code||"ADMISSION_RELEASE_FAILED",message:error.message}};}
    }
  };
}

// Full tool cycles own their native documents/resources without consuming a
// model slot. Each actual provider turn borrows the parent's resource scope and
// acquires exactly one model slot immediately before dispatch.
async function completeNativeModelEffect({confirmNativeEffect,lease,result,error:failure=null,invoked=true,outcome='completed',evidence=null}){
  if(confirmNativeEffect){
      try{const proof=await confirmNativeEffect({lease,result,error:failure,invoked});if(proof!==undefined){invariant(proof?.nativeTerminalConfirmed===true&&proof.threadId&&proof.turnId,'NATIVE_STOP_UNCONFIRMED','Native completion proof must identify the exact terminal turn.');evidence=proof;if(proof.nativeStatus!==undefined){invariant(['completed','interrupted','failed'].includes(proof.nativeStatus),'NATIVE_STOP_UNCONFIRMED','Native completion status is not terminal.');outcome={completed:'completed',interrupted:'stopped',failed:'error'}[proof.nativeStatus];}}}
      catch(error){outcome='unconfirmed';evidence={state:'unconfirmed',threadId:error.nativeThreadId||failure?.nativeThreadId||result?.threadId||null,turnId:error.nativeTurnId||failure?.nativeTurnId||result?.turnId||null,reasonCode:error.code||'NATIVE_STOP_UNCONFIRMED'};
        if(failure)Object.assign(failure,{nativeEffectUnknown:true,nativeThreadId:evidence.threadId,nativeTurnId:evidence.turnId});
        else if(result&&typeof result==='object')result={...result,executionConfirmation:evidence};
        else failure=Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:evidence.threadId,nativeTurnId:evidence.turnId});
      }
    }
  return {result,failure,outcome,evidence};
}

async function withModelTurnAdmission(options,operation){
  invariant(typeof operation==="function","INVALID_MODEL_TURN_ADMISSION","Model turn operation is required.");
  invariant(options.confirmNativeEffect===undefined||typeof options.confirmNativeEffect==='function',"INVALID_MODEL_TURN_ADMISSION","Native completion proof must be a trusted host callback.");
  const handle=await acquireModelTurnAdmission(options);let outcome="completed",evidence=null,result,failure=null,invoked=false;
  try{
    try{
      result=await handle.run(()=>{invoked=true;return operation();});
      if(result?.executionConfirmation?.state==="unconfirmed"){outcome="unconfirmed";evidence=result.executionConfirmation;}
    }catch(error){failure=error;outcome=error?.nativeEffectUnknown===true?"unconfirmed":options.signal?.aborted||["OPERATION_STOPPED","turn_interrupted","ADMISSION_INTERRUPTED"].includes(error?.code)?"stopped":"error";if(outcome==="unconfirmed")evidence={threadId:error.nativeThreadId||null,turnId:error.nativeTurnId||null,reasonCode:error.code||"NATIVE_OUTCOME_UNKNOWN"};}
    ({result,failure,outcome,evidence}=await completeNativeModelEffect({confirmNativeEffect:options.confirmNativeEffect,lease:handle.lease,result,error:failure,invoked,outcome,evidence}));
  }finally{await handle.release(outcome,evidence);}
  if(failure)throw failure;return result;
}

module.exports={completeNativeModelEffect,withModelTurnAdmission,acquireModelTurnAdmission,resourceParentFromLease};
