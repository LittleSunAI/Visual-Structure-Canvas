"use strict";
const fs=require("node:fs/promises");
const {invariant}=require("./errors");
function autotestsReference(run){return {projectId:run.projectId,ownerType:"project-autotests",ownerId:run.runId,commandId:run.queueAttemptCommandId||run.queueCommandId,nativeRef:{runId:run.runId,operationId:run.queueAttemptId}};}
function createAutotestsToolAdapter({service,contextForProject,permitFor,observe}){
 invariant(service&&[contextForProject,permitFor,observe].every(fn=>typeof fn==="function"),"INVALID_TOOL_ADAPTER","Autotests adapter requires native context, cycle grant and effect observation.");
 async function read(ref,{receipt=false}={}){
  let run=await service.runState(ref.projectId,ref.nativeRef.runId);
  if(receipt&&ref.nativeRef.operationId!==run.queueAttemptId)run=await service.store.attempt(ref.projectId,ref.nativeRef.runId,ref.nativeRef.operationId);
  invariant(run&&ref.ownerType==="project-autotests"&&ref.ownerId===run.runId&&run.queueManaged===true&&ref.nativeRef.operationId===run.queueAttemptId&&ref.commandId===(run.queueAttemptCommandId||run.queueCommandId),"TARGET_MISMATCH","Autotests native attempt binding changed.");return run;
 }
 async function context(ref,run){
  const value=await contextForProject(ref.projectId);
  invariant(String(value.projectId)===ref.projectId&&await fs.realpath(value.codeRoot)===run.acceptedCodeRoot,"TARGET_MISMATCH","Autotests source root changed.");
  return {...value,codeRoot:run.acceptedCodeRoot};
 }
 return {
  async prepareTaskControl(ref,command){
   if(command.paused||command.nativeIntent?.kind==='autotests-general')return;const run=await read(ref);if(!run.executionStopProofRequired)return;const ctx=await context(ref,run);await command.beforeEffect?.(ref);command.assertEffectCurrent?.();const {savedRevision}=require('./control-center-read-utils'),control=require('../project-autotests/execution-control'),request={runId:run.runId,attemptId:run.queueAttemptId,commandId:'queue-continue-'+(command.controlCommandId||command.controlRevision),contextRevision:run.generalExecutionControl?.contextRevision||1,expectedRevision:savedRevision(run),action:'continue'};
   const current=await service.store.commitRun(ref.projectId,run.runId,saved=>{command.assertEffectCurrent?.();return control.apply(saved,request).state;});const entry=service.ownedEntry(ref.projectId,run.runId);if(entry)Object.assign(entry.run,{generalExecutionControl:current.generalExecutionControl,generalExecutionReceipts:current.generalExecutionReceipts,executionStopProofRequired:true,pauseRequested:true,userPaused:true});service.queueAdapter?.settled?.(ctx,current);
  },
  async describe(ref){
   const run=await read(ref,{receipt:true});await context(ref,run);
   return {...ref,exists:true,requiresModel:false,ready:run.status==="QUEUED"&&!run.pauseRequested&&!run.stopRequested&&!run.userStopped,reason:"NATIVE_RUN_PAUSED",
    // node:test/scenario programs run without a read-only sandbox and can
    // modify their cwd. Do not certify arbitrary user tests as pure readers.
    claims:[{resourceRoot:run.acceptedCodeRoot,domain:"source",namespace:"project-baseline",mode:"write",confidence:"fallback"}]};
  },
  async start(ref,permit){const run=await read(ref),ctx=await context(ref,run),claims=(await this.describe(ref)).claims,localPermit={...permit,validate:value=>permit.validate(value||claims,{requiresModel:false})};localPermit.validate(claims);return service.startSavedRun(ctx,run.runId,localPermit);},
  async control(ref,command){
   const run=await read(ref),ctx=await context(ref,run),type={cancel:"stop-now",pause:"pause",resume:"resume"}[command.action];invariant(type,"INVALID_QUEUE_CONTROL","Unsupported native control.");
   command.assertEffectCurrent?.();
   if(command.nativeIntent?.kind==='autotests-general'){
    invariant(run.generalExecutionControl?.commandId===command.nativeIntent.commandId&&run.generalExecutionControl.fingerprint===command.nativeIntent.fingerprint,'EXECUTION_CONTROL_SUPERSEDED','Native Autotests intent changed.');await command.beforeEffect?.(ref);command.assertEffectCurrent?.();
    if(command.action==='pause'||command.action==='resume'&&(service.ownedEntry(ref.projectId,run.runId)||run.status==='COMPLETED'||run.executionStopProofRequired))return;
   }
   if((['global','project'].includes(command.scope)||command.scope==='technical:TECHNICAL_APPLICATION_RESUME')&&['pause','resume'].includes(command.action)&&(run.userPaused||run.userStopped||run.stopRequested||run.accountSwitchPending))return {blocked:true,reason:'NATIVE_RUN_HELD',runId:run.runId};
   if(command.action==='resume'&&run.executionStopProofRequired)return {blocked:true,reason:'NATIVE_STOP_UNCONFIRMED',runId:run.runId};
   if(command.action==='resume'&&(service.ownedEntry(ref.projectId,run.runId)||run.status==='COMPLETED'))return {alreadyActive:true,runId:run.runId};
   const parent=command.action==="resume"?permitFor(ref):null,localPermit=parent?{...parent,validate:claims=>{command.assertEffectCurrent?.();return parent.validate(claims,{requiresModel:false});}}:null;
   if(command.beforeEffect)await command.beforeEffect(ref);command.assertEffectCurrent?.();
   return service.controlAdmitted(ctx,{runId:run.runId,type,pauseScope:command.scope,immediatePause:command.reason==="application-shutdown",assertEffectCurrent:command.assertEffectCurrent},localPermit);
  },
  async reconcile(ref){
   let run=await read(ref,{receipt:true});if(run.lastError?.nativeEffectUnknown){try{run=await service.reconcileProcessStop(ref,run);}catch{return {...ref,effectStopped:false,effectActive:false,unknown:true,unconfirmed:true};}if(run.lastError?.nativeEffectUnknown)return {...ref,effectStopped:false,effectActive:false,unknown:true,unconfirmed:true};}const effect=run.queueEffectStopped===true?{effectStopped:true,effectActive:false}:await observe(ref,run);
   invariant(effect&&typeof effect.effectStopped==="boolean"&&typeof effect.effectActive==="boolean"&&!(effect.effectStopped&&effect.effectActive),"NATIVE_OBSERVATION_REQUIRED","Autotests requires an explicit native process observation.");
   const state={COMPLETED:"completed",CANCELED:"cancelled",ERROR:"error"}[run.status],terminal=Boolean(state);
   return {...ref,terminal,state:state||"completed",effectStopped:effect.effectStopped,effectActive:effect.effectActive,
    notStarted:run.status==="QUEUED"&&run.selectionPending===true&&effect.notStarted===true,
    resumeSafe:!terminal&&effect.effectStopped&&effect.resumeSafe===true,
    resumeRequired:!terminal&&run.status==="PAUSED"&&!run.userPaused&&!run.userStopped&&!run.stopRequested&&!run.accountSwitchPending&&effect.resumeSafe===true};
  }
 };
}
module.exports={createAutotestsToolAdapter,autotestsReference};
