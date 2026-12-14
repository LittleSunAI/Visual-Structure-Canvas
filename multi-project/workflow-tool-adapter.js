"use strict";
const fs=require("node:fs/promises");
const {invariant}=require("./errors");

function workflowMapEffectStopped({requiresMap,map,candidateFingerprint}){
 if(!requiresMap)return true;
 if(!map||map.sourceFingerprint!==candidateFingerprint)return false;
 if(map.status==="NEEDS_ATTENTION"&&map.failureCode==="PROJECT_MAP_RECOVERY_UNKNOWN_EFFECT")return false;
 return ["COMPLETE","NEEDS_ATTENTION"].includes(map.status);
}

// One queue reference is one existing native run, including its planner,
// executor, checkers and accepted revisions. No native phases are copied here.
function createWorkflowToolAdapter({store,sourceRoot,resourceClaims=null,wake,control,observe}){
 invariant(store&&[sourceRoot,wake,control,observe].every(fn=>typeof fn==="function"),"INVALID_TOOL_ADAPTER","Workflow adapter requires native storage, controls and effect observation.");
 async function read(ref,linked=false){
  invariant(ref.ownerType==="project-workflow"&&ref.nativeRef.runId===ref.ownerId,"TARGET_MISMATCH","Workflow owner must identify its complete native run.");
  const run=await store.readRunState(ref.projectId,ref.nativeRef.runId);
  invariant(run&&run.projectId===ref.projectId&&run.runId===ref.ownerId&&run.taskId===ref.nativeRef.taskId,"TARGET_MISMATCH","Native run/task binding changed.");
  invariant(linked?run.executionParent!==undefined:run.executionParent===undefined,"LINKED_WORKFLOW_REQUIRES_PARENT","Linked native work cannot enter an independent Workflow queue.");
  return run;
 }
 const adapter={
  async describe(ref){
   const run=await read(ref),task=await store.readTask(ref.projectId,run.taskId);
   // Resolve junction/symlink aliases at the trusted native boundary. Physical
   // roots, not UI project IDs, determine whether two projects share files.
   const root=await fs.realpath(await sourceRoot(ref.projectId));
   const claims=typeof resourceClaims==="function"?await resourceClaims(ref,run,root):[{resourceRoot:root,domain:"source",namespace:"project-baseline",mode:"write",confidence:"exact"}];
   return {...ref,exists:Boolean(task),requiresModel:true,ready:task?.recordStatus==="ACTIVE"&&["RUNNING","WAITING"].includes(run.status)&&!run.controlIntent&&!run.resumeRequestedAt&&!run.pauseRequested&&!run.interruptRequested,
    reason:task?.recordStatus!=="ACTIVE"?"NATIVE_TASK_UNAVAILABLE":"NATIVE_RUN_PAUSED",
    claims};
  },
  async start(ref,permit){await read(ref);permit.validate();await wake(ref.projectId,ref.ownerId,permit);return {accepted:true};},
  async control(ref,command){const run=await read(ref);const afterClose=command.scope==='technical:TECHNICAL_APPLICATION_RESUME';if(command.action==='resume'&&String(command.scope).startsWith('technical:')&&!afterClose&&run.controlIntent?.source==='APP_CLOSE')return {blocked:true,reason:'NATIVE_RUN_HELD',runId:run.runId};if((afterClose||['global','project'].includes(command.scope))&&['pause','resume'].includes(command.action)&&(run.controlIntent?.source==='USER'||run.controlIntent?.action==='STOP'))return {blocked:true,reason:'NATIVE_RUN_HELD',runId:run.runId};if(command.beforeEffect)await command.beforeEffect(ref);command.assertEffectCurrent?.();return control(ref,command);},
  async reconcile(ref,linked=false){
   const run=await read(ref,linked),effect=await observe(ref,run);
   invariant(effect&&typeof effect.effectStopped==="boolean"&&typeof effect.effectActive==="boolean","NATIVE_OBSERVATION_REQUIRED","Workflow effect requires an explicit native observation.");
   invariant(!(effect.effectStopped&&effect.effectActive),"INVALID_NATIVE_RECEIPT","A native effect cannot be both active and stopped.");
   const terminal=run.status==="STOPPED"||run.status==="COMPLETED"&&run.stage==="COMPLETE";
   return {...ref,terminal,state:run.status==="STOPPED"?"cancelled":"completed",effectStopped:effect.effectStopped,effectActive:effect.effectActive,...(effect.unknown===true?{unknown:true,unconfirmed:true}:{}),
    resumeSafe:!terminal&&effect.effectStopped&&effect.resumeSafe===true,
    // APP_CLOSE is a native hold established before startup recovery. Observing
    // its safe checkpoint is not a fresh request to continue the old project.
    // Explicit queue/general controls still reach control() with their scope.
    resumeRequired:!terminal&&run.status==="PAUSED"&&!run.controlIntent&&effect.resumeSafe===true,
    notStarted:!terminal&&effect.notStarted===true};
  }
 };
 // Observation only; this cannot adopt, start, control, or release a parent.
 adapter.observeLinkedChild=ref=>adapter.reconcile(ref,true);
 adapter.controlLinkedChild=async(ref,command)=>{
  const run=await read(ref,true);
  invariant(["pause","resume","cancel"].includes(command.action),"INVALID_QUEUE_CONTROL","Linked child control is invalid.");
  // Parent lifecycle control never clears an independent native USER hold or
  // downgrades an already requested stop into a pause. Explicit child Resume
  // continues through the existing native control plane instead.
  if(command.action==="resume"&&run.controlIntent?.action==="STOP")return {blocked:true,reason:"NATIVE_CHILD_STOPPING",runId:run.runId};
  if(command.action==="resume"&&run.controlIntent?.source==="USER")return {blocked:true,reason:"NATIVE_CHILD_PAUSED",runId:run.runId};
  if(command.interruptHeld)invariant(command.action==='pause'&&['ui-design','project-content'].includes(run.executionParent?.ownerType),'INVALID_QUEUE_CONTROL','Only its native owning UI or Content parent may interrupt the held child.');
  if(command.action==="pause"&&run.controlIntent&&(run.controlIntent.source==="USER"||run.controlIntent.action==="STOP")){
   if(command.interruptHeld){await command.beforeEffect?.(ref);command.assertEffectCurrent?.();return control(ref,{...command,scope:'parent',preserveUserHold:true});}
   return {blocked:true,reason:"NATIVE_CHILD_HELD",runId:run.runId};
  }
  // Cancel is the explicit cancellation of the owning cycle, including a
  // manually paused child. Native APP_CLOSE deliberately preserves USER holds;
  // use its existing USER stop route rather than changing that native rule.
  return control(ref,{...command,scope:command.action==="cancel"?"task":"parent"});
 };
 return adapter;
}
module.exports={createWorkflowToolAdapter,workflowMapEffectStopped};
