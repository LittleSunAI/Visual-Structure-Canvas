"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{randomUUID}=require("node:crypto");

const READ_KINDS=new Set(["scope-mapping","semantic-analysis","fix-analysis","global-fix-plan","fix-specifications","check-preflight","quick-series","structured-audit","final-recheck","step-check-retry"]);
function checkSourceClaim(context,session,sourceRoot,artifactRoot=null){
 const commandMethod=(session?.dynamicPlan?.methods||[]).some(method=>method.method==="command")||(session?.checkerSnapshots||[]).some(checker=>(checker.criteria||[]).some(criterion=>criterion?.method==="command"));
 const automaticFix=session?.mode==="structured"&&session?.setup?.participationMode==="automatic",permissionMode=session?.setup?.permissionMode||(session?.setup?.participationMode==="automatic"?"automatic-safe":"review-required"),automaticWriteGrant=["automatic-safe","project-full"].includes(permissionMode);
 const relative=artifactRoot?path.relative(sourceRoot,artifactRoot):null,nestedArtifacts=relative!==null&&(relative===""||!relative.startsWith("..")&&!path.isAbsolute(relative));
 const knownReader=READ_KINDS.has(context.kind)&&!commandMethod&&!automaticFix&&!automaticWriteGrant&&!nestedArtifacts;
 return {resourceRoot:sourceRoot,namespace:"project-baseline",domain:"source",mode:knownReader?"read":"write",confidence:knownReader?"exact":"fallback"};
}

// Keep the native session runner and phase engine. Admission owns its complete
// invocation, while each provider turn borrows that scope and takes one slot.
function createCheckLifecycle({runtimes,admission,executionContext,accountGeneration,readSession,artifactRootForProject=()=>null}){
 return {run:async(context,operation)=>{
  const runtime=runtimes.get(String(context.projectId),{allowClosing:true}),sourceRoot=await fs.realpath(runtime.sourceRoot);
  if(await fs.realpath(context.projectRoot)!==sourceRoot)throw Object.assign(new Error("Корень проверки больше не соответствует исходному проекту."),{code:"TARGET_MISMATCH"});
  const session=await readSession(context.projectRoot,context.sessionId);
  if(String(session.projectId)!==String(context.projectId)||String(session.sessionId)!==String(context.ownerId))throw Object.assign(new Error("Сессия проверки относится к другому владельцу."),{code:"TARGET_MISMATCH"});
  const artifactRoot=await artifactRootForProject(context.projectRoot,context.sessionId),physicalArtifacts=artifactRoot?await fs.realpath(artifactRoot):null,claim=checkSourceClaim(context,session,sourceRoot,physicalArtifacts),cycle=context.cyclePermit?.validate([claim],{requiresModel:false}),lease=await admission.acquire({projectId:String(context.projectId),ownerType:"project-check",ownerId:String(context.ownerId),class:"background",requiresModel:false,idempotencyKey:`project-check:${context.sessionId}:${context.kind}:${randomUUID()}`,accountGeneration:Number(accountGeneration()),resourceClaims:[claim],...(cycle?{resourceParent:{leaseId:cycle.leaseId,generation:cycle.generation,parentOwnerType:cycle.ownerType,parentOwnerId:cycle.ownerId}}:{})});
  const key=`project-check:${lease.leaseId}`;
  let outcome="completed",failure=null,evidence=null,heartbeat=null;
  try{
   const fresh=await readSession(context.projectRoot,context.sessionId);
   if(String(fresh.projectId)!==String(context.projectId)||String(fresh.sessionId)!==String(context.ownerId)||await fs.realpath(context.projectRoot)!==sourceRoot)throw Object.assign(new Error("Сохранённая адресация проверки изменилась во время ожидания."),{code:"TARGET_MISMATCH"});
   if(["paused","stopped"].includes(fresh.phase))throw Object.assign(new Error("Проверка приостановлена до начала исполнения."),{code:"OPERATION_STOPPED"});
   const freshArtifactRoot=await artifactRootForProject(context.projectRoot,context.sessionId),freshPhysicalArtifacts=freshArtifactRoot?await fs.realpath(freshArtifactRoot):null;
   if(freshPhysicalArtifacts!==physicalArtifacts||checkSourceClaim(context,fresh,sourceRoot,freshPhysicalArtifacts).mode!==claim.mode)throw Object.assign(new Error("Ресурсная область проверки изменилась во время ожидания."),{code:"NATIVE_CHECK_SCOPE_CHANGED"});
   admission.validateLease(lease.leaseId,{projectId:String(context.projectId),ownerType:"project-check",ownerId:String(context.ownerId),requiresModel:false});
   heartbeat=setInterval(()=>admission.heartbeat(lease.leaseId).catch(()=>{}),10000);heartbeat.unref?.();
   runtime.activeExecutions.set(key,Object.freeze({ownerType:"project-check",ownerId:String(context.ownerId),sessionId:context.sessionId,kind:context.kind,admissionLeaseId:lease.leaseId}));
   const result=await executionContext.run(runtime,operation);
   if(result?.executionConfirmation?.state==="unconfirmed"){outcome="unconfirmed";evidence=result.executionConfirmation;}
   return result;
  }catch(error){failure=error;outcome=["OPERATION_STOPPED","turn_interrupted"].includes(error?.code)?"stopped":"error";throw error;}
  finally{clearInterval(heartbeat);runtime.activeExecutions.delete(key);await admission.release(lease.leaseId,{outcome,error:failure,evidence});}
 }};
}
module.exports={createCheckLifecycle,checkSourceClaim};
