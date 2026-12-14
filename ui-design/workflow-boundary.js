"use strict";
const executionHeld=state=>state.hold||require("./assistant-gates").holds(state);
const {AsyncLocalStorage}=require("node:async_hooks");
const {physicalPath}=require("../multi-project/model-source-permissions");
const {invariant}=require("../multi-project/errors");
const {workflowResourceClaims}=require("../multi-project/workflow-resource-claims");
const {fingerprint}=require("../project-content/contracts");
const {validateRunPolicySnapshot}=require("../project-workflow/authoritative-records");
const {assertTransferredExecutionParent}=require("../project-workflow/execution-parent");
const {prepareImplementation}=require("./implementation");
const {readPreparedImplementation,publishPreparedImplementation}=require("./handoff-package");

// A durable reference to one native PROJECT cycle, in the existing queue.
// It owns no planner/role phases: native Workflow remains authoritative.
class UiDesignWorkflowBoundary {
 static async readReadonlyExecutionTargets({context,store,state,reader,queueSnapshot,signal}){
  // Only unresolved/current native children need an activity alias. Never scan
  // terminal child histories just to render the opened parent header.
  const selected=(state.implementationHandoffs||[]).filter(h=>h.native&&h.status!=='historical'&&(!['completed','stopped'].includes(h.status)||queueSnapshot.jobs.some(j=>j.projectId===context.projectId&&j.ownerType==='project-workflow'&&j.ownerId===h.native.runId&&j.nativeRef?.runId===h.native.runId&&j.nativeRef?.taskId===h.childTaskId&&(!['completed','cancelled','error'].includes(j.state)||j.resourceLease))));
  invariant(selected.length<=3,'CENTER_READ_LIMIT','Opened UI parent has too many unresolved linked children.');
  const targets=[],issues=[];
  for(const handoff of selected){
   try{const child=await UiDesignWorkflowBoundary.readReadonlyLinkedRun({context,store,state,handoff,reader,queueSnapshot,signal});targets.push({projectId:child.projectId,ownerType:'project-workflow',ownerId:child.runId});}
   catch(error){if(signal?.aborted||['CENTER_READ_CHANGED','CENTER_READ_LIMIT','READ_LIMIT','READ_SOURCE_CHANGED'].includes(error.code))throw error;issues.push({code:'UI_CHILD_EXECUTION_UNCONFIRMED',reason:error.code||'UI_LINKED_RUN_UNAVAILABLE'});}
  }
  return {targets,coverage:{complete:issues.length===0,issues}};
 }
 static async readReadonlyLinkedRun({context,store,state,handoff,reader,queueSnapshot,signal}){
  const budget=require('../multi-project/bounded-file-read').createNativeReadBudget(4*1024*1024);
  invariant(reader?.run&&reader.store?.assertRunSnapshotCurrentReadonly&&handoff?.native?.runId&&handoff.childTaskId,'UI_LINKED_RUN_UNAVAILABLE','Exact saved native UI child is unavailable.');
  const taskId=state.taskId,handoffId=handoff.handoffId,childTaskId=handoff.childTaskId,runId=handoff.native.runId,parentRevision=fingerprint(state);
  return budget.run(async()=>{
   const result=await reader.run(context,context.projectId,runId,{signal,maxJournalBytes:1024*1024,eventTail:0}),run=result.state;
   invariant(run?.projectId===context.projectId&&run.taskId===childTaskId&&run.runId===runId,'UI_PARENT_UNCONFIRMED','Saved native run differs from the selected UI handoff.');
   const snapshot=await result.documents.store.readImmutableRevisionReadonly(run.documentRefs.taskSnapshot,{signal});
   const proof=await UiDesignWorkflowBoundary.verifyReadonlyLink({run,context,store,snapshot,queueSnapshot,signal});
   invariant(proof.taskId===taskId&&proof.handoffId===handoffId,'UI_PARENT_UNCONFIRMED','Native child belongs to another UI task or handoff.');
   invariant(fingerprint(await store.readReadonly(taskId,{signal}))===parentRevision,'CENTER_READ_CHANGED','UI parent changed during linked native read.');
   await reader.store.assertRunSnapshotCurrentReadonly(run,{signal});
   const revision=run.candidateRef?.revision,checks=Object.fromEntries(['UI_QUALITY','FUNCTIONAL'].map(kind=>{const check=run.finalChecks?.[kind];return [kind,{status:check?.status??null,candidateRevision:check?.candidateRevision??null,evidenceRef:check?.evidenceRef??null,subjectMatches:Number.isSafeInteger(revision)&&check?.candidateRevision===revision}];}));
   return {identityAndParentVerified:true,projectId:run.projectId,taskId:run.taskId,runId:run.runId,status:run.status,stage:run.stage,updatedAt:run.updatedAt,stateRevision:run.stateRevision,candidateRevision:revision??null,currentSourceVerified:false,post:{checks,complete:run.status==='COMPLETED'&&run.stage==='COMPLETE'&&Object.values(checks).every(c=>c.status==='PASS'&&c.subjectMatches&&typeof c.evidenceRef==='string'&&c.evidenceRef.length>0)},proof:proof.proof,readIo:budget.snapshot()};
  });
 }
 static async verifyReadonlyLink({run,context,store,snapshot,queueSnapshot,signal}){
  const parent=run.executionParent;invariant(parent?.ownerType==='ui-design'&&context.projectId===run.projectId,'UI_PARENT_UNCONFIRMED','UI native parent is outside its captured project.');
  const state=await store.readReadonly(parent.ownerId,{signal}),handoff=state.implementationHandoffs?.find(value=>value.handoffId===parent.handoffId);
  const roots={sourceRoot:physicalPath(context.sourceRoot),workingRoot:physicalPath(context.workingRoot||context.sourceRoot),canvasRoot:physicalPath(context.canvasStoreRoot),inputRoot:physicalPath(store.taskRoot(state.taskId))};
  invariant(!state.recoveryWarning&&state.projectId===run.projectId&&state.taskId===parent.ownerId&&handoff?.taskId===state.taskId&&handoff.status!=='historical'&&Object.entries(roots).every(([key,value])=>handoff[key]===value),'UI_PARENT_UNCONFIRMED','UI parent lost its saved native roots.');
  validateRunPolicySnapshot(handoff.policy);
  const expected={taskId:state.taskId,operationId:state.taskId,invocationId:handoff.handoffId};
  const job=queueSnapshot.jobs.find(value=>value.projectId===run.projectId&&value.ownerType==='ui-design'&&value.ownerId===state.taskId&&value.commandId===handoff.handoffId&&fingerprint(value.nativeRef)===fingerprint(expected));
  invariant(job,'UI_PARENT_UNCONFIRMED','UI parent has no exact native queue reference.');
  assertTransferredExecutionParent({run,handoff,snapshot,commandId:handoff.handoffId,policy:handoff.policy,fingerprint,code:'UI_PARENT_UNCONFIRMED'});
  return {taskId:state.taskId,handoffId:handoff.handoffId,jobId:job.jobId,proof:'immutable-native-transfer-v5'};
 }
 constructor({queue,coordinator,runtimes,ownerForProject,capturePolicy,startNative,readRun,readSnapshot,observeChild,controlChild}) {
  Object.assign(this,{queue,coordinator,runtimes,ownerForProject,capturePolicy,startNative,readRun,readSnapshot,observeChild,controlChild});
  this.transferScope=new AsyncLocalStorage();this.running=new Map();
 }
 reference(projectId,taskId,handoffId){return {projectId,ownerType:"ui-design",ownerId:taskId,commandId:handoffId,nativeRef:{taskId,operationId:taskId,invocationId:handoffId}};}
 find(ref){return this.queue.snapshot().jobs.find(job=>job.projectId===ref.projectId&&job.ownerType===ref.ownerType&&job.ownerId===ref.ownerId&&job.commandId===ref.commandId);}
 roots(context,store,taskId){return {sourceRoot:physicalPath(context.sourceRoot),workingRoot:physicalPath(context.workingRoot||context.sourceRoot),canvasRoot:physicalPath(context.canvasStoreRoot),inputRoot:physicalPath(store.taskRoot(taskId))};}
 claims(binding){const claims=workflowResourceClaims({sourceRoot:binding.sourceRoot,canvasRoot:binding.canvasRoot,fullComputer:binding.policy.accessMode==="fullComputer"});if(binding.sourceRoot!==binding.workingRoot)claims.push({resourceRoot:binding.workingRoot,domain:"source",namespace:"project-baseline",mode:"write",confidence:"exact"});claims.push({resourceRoot:binding.inputRoot,namespace:"ui-design",domain:binding.taskId,mode:"write",confidence:"exact"});return claims;}
 async read(ref){
  invariant(ref.ownerType==="ui-design"&&ref.ownerId===ref.nativeRef?.taskId&&ref.nativeRef.operationId===ref.ownerId&&ref.nativeRef.invocationId===ref.commandId,"TARGET_MISMATCH","UI implementation reference must retain its complete native identity.");
  const context=this.runtimes.get(ref.projectId,{allowClosing:true}),owner=this.ownerForProject(context),state=await owner.store.read(ref.ownerId),handoff=state.implementationHandoffs?.find(value=>value.handoffId===ref.commandId);
  invariant(handoff&&!state.recoveryWarning&&state.projectId===ref.projectId&&handoff.taskId===state.taskId&&fingerprint(this.roots(context,owner.store,state.taskId))===fingerprint(Object.fromEntries(Object.keys(this.roots(context,owner.store,state.taskId)).map(key=>[key,handoff[key]]))),"TARGET_MISMATCH","UI implementation changed its captured native roots.");
  invariant(handoff.status!=="historical","UI_PARENT_UNCONFIRMED","Imported history cannot authorize its original native cycle.");validateRunPolicySnapshot(handoff.policy);
  const packet=await readPreparedImplementation({workingRoot:handoff.inputRoot,taskId:state.taskId,handoffId:handoff.handoffId,projectId:ref.projectId});
  invariant(packet?.checksum===handoff.packageChecksum,"UI_HANDOFF_PACKAGE_CONFLICT","Native parent lost its exact reserved input packet.");
  if(handoff.native){const delivered=await readPreparedImplementation({workingRoot:handoff.workingRoot,taskId:state.taskId,handoffId:handoff.handoffId,projectId:ref.projectId});invariant(delivered?.checksum===handoff.packageChecksum,"UI_HANDOFF_PACKAGE_CONFLICT","Native child lost its exact delivered input packet.");}
  return {context,owner,state,handoff,packet};
 }
 async reserve({context,state,store,handoffId,instruction}) {
  const existing=state.implementationHandoffs?.find(value=>value.handoffId===handoffId);
  if(!existing){
   const roots=this.roots(context,store,state.taskId),packet=await prepareImplementation({store,state,workingRoot:roots.inputRoot,handoffId,instruction}),policy=structuredClone(validateRunPolicySnapshot(await this.capturePolicy(context.projectId)));
   await store.mutate(state.taskId,saved=>{
    invariant(saved.implementation?.handoffId===handoffId&&!executionHeld(saved),"UI_DESIGN_PAUSED","UI implementation changed before reservation.");
    if(saved.implementationHandoffs?.some(value=>value.handoffId===handoffId))return;
    saved.implementationHandoffs||=[];saved.implementationHandoffs.push({taskId:state.taskId,handoffId,...roots,packageChecksum:packet.checksum,policy,childTaskId:`ui-${handoffId}`,status:"queued"});
    saved.implementation.status="queued";
   });
  }
  const ref=this.reference(context.projectId,state.taskId,handoffId);await this.read(ref);
  const job=await this.coordinator.accept(ref);
  return {projectId:context.projectId,handoffId,jobId:job.jobId,status:"queued",queued:true};
 }
 async describe(ref){const {owner,state,handoff}=await this.read(ref);return {...ref,exists:true,requiresModel:false,ready:!executionHeld(state)&&!owner.runtime.suspended&&!handoff.cancelRequested,claims:this.claims(handoff)};}
 async mutate(ref,action){const {owner}=await this.read(ref);return owner.store.mutate(ref.ownerId,state=>{const handoff=state.implementationHandoffs.find(value=>value.handoffId===ref.commandId);return action(handoff,state);});}
 async start(ref,permit){
  const canonicalRef=this.reference(ref.projectId,ref.ownerId,ref.commandId),key=fingerprint(canonicalRef);invariant(!this.running.has(key),"UI_DESIGN_BUSY","The native UI transfer is already executing.");
  const work=(async()=>{
   const saved=await this.read(ref);invariant(!executionHeld(saved.state)&&!saved.owner.runtime.suspended&&!saved.handoff.cancelRequested,"UI_DESIGN_PAUSED","UI implementation remains held.");permit.validate(this.claims(saved.handoff),{requiresModel:false});
   const prepared=await publishPreparedImplementation({store:saved.owner.store,sourceRoot:saved.handoff.inputRoot,workingRoot:saved.handoff.workingRoot,taskId:ref.ownerId,handoffId:ref.commandId,projectId:ref.projectId,checksum:saved.handoff.packageChecksum});
   const receipt=await this.transferScope.run(canonicalRef,()=>this.startNative({...saved,store:saved.owner.store,state:saved.state,handoffId:ref.commandId,instruction:saved.state.implementation?.instruction||"",prepared}));
   await this.mutate(ref,(handoff,state)=>{
    invariant(handoff.native?.runId===receipt.runId&&handoff.childTaskId===receipt.taskId,"UI_PARENT_UNCONFIRMED","Native receipt differs from the parent bound before transfer.");handoff.status="running";
    if(state.implementation?.handoffId===ref.commandId)Object.assign(state.implementation,receipt,{status:"running"});
   });
   await saved.owner.store.recordExecutionContext({kind:'handoff',taskId:ref.ownerId,handoffId:ref.commandId,invocationId:ref.commandId,runId:receipt.runId,childTaskId:receipt.taskId,sourceRoot:saved.handoff.sourceRoot,workingRoot:saved.handoff.workingRoot,storeRoot:physicalPath(saved.owner.store.root)});
   saved.owner.runtime.changed(ref.ownerId);return receipt;
  })();this.running.set(key,work);try{return await work;}finally{this.running.delete(key);}
 }
 async resolveTransferParent(identity){
  if(identity.previousParent&&identity.previousParent.ownerType!=="ui-design")return null;
  const scope=this.transferScope.getStore(),previous=identity.previousParent;
  if(!scope&&!previous){
   const context=this.runtimes.get(identity.projectId,{allowClosing:true}),owner=this.ownerForProject(context);
   for(const task of await owner.store.list())if(!task.error){const state=await owner.store.read(task.taskId);invariant(!state.implementationHandoffs?.some(h=>h.childTaskId===identity.taskId),"EXECUTION_PARENT_CONTEXT_REQUIRED","Reserved UI child needs its trusted transfer scope.");}return null;
  }
  const ref=previous?this.reference(identity.projectId,previous.ownerId,previous.handoffId):scope;
  invariant(!scope||fingerprint(ref)===fingerprint(scope),"UI_HANDOFF_CONFLICT","Trusted transfer scope differs from durable UI parent.");
  const {handoff}=await this.read(ref),job=this.find(ref);
  invariant(identity.projectId===ref.projectId&&handoff.childTaskId===identity.taskId&&handoff.handoffId===identity.commandId&&job,"UI_HANDOFF_CONFLICT","Native child belongs to another UI handoff.");
  const native={runId:identity.runId,transferRevision:identity.transferRevision,commandHash:identity.commandHash,taskSnapshotRef:identity.taskSnapshotRef,taskSnapshotHash:identity.taskSnapshotHash};
  if(handoff.native)invariant(fingerprint(handoff.native)===fingerprint(native),"UI_HANDOFF_CONFLICT","Native UI transfer identity changed on replay.");
  else{
   invariant(!previous,"UI_PARENT_UNCONFIRMED","An immutable old receipt cannot invent a UI parent.");this.coordinator.validateCycle(job.jobId,this.claims(handoff),{requiresModel:false});
   await this.mutate(ref,(saved,state)=>{invariant(!saved.cancelRequested&&!executionHeld(state),"UI_DESIGN_PAUSED","UI transfer was held before binding.");if(saved.native)invariant(fingerprint(saved.native)===fingerprint(native),"UI_HANDOFF_CONFLICT","Concurrent UI transfer changed native identity.");else saved.native=native;});
  }
  return {ownerType:"ui-design",ownerId:ref.ownerId,handoffId:ref.commandId};
 }
 async resolveLinkedPolicy({projectId,executionParent}){const {handoff}=await this.read(this.reference(projectId,executionParent.ownerId,executionParent.handoffId));invariant(handoff.native,"UI_PARENT_UNCONFIRMED","UI child policy must be bound before immutable transfer.");return handoff.policy;}
 async resolveRunParent(run){
  const parent=run.executionParent;invariant(parent?.ownerType==="ui-design","UI_PARENT_UNCONFIRMED","Native run lacks its UI parent.");
  const ref=this.reference(run.projectId,parent.ownerId,parent.handoffId),{handoff,owner}=await this.read(ref),native=handoff.native,job=this.find(ref);
  invariant(job&&native&&handoff.childTaskId===run.taskId&&native.runId===run.runId&&native.transferRevision===run.transferRevision&&native.taskSnapshotRef===run.documentRefs?.taskSnapshot,"UI_PARENT_UNCONFIRMED","UI parent and native run disagree.");
  const snapshot=await this.readSnapshot(run.projectId,native.taskSnapshotRef);
  assertTransferredExecutionParent({run,handoff,snapshot,commandId:ref.commandId,policy:handoff.policy,fingerprint,code:'UI_PARENT_UNCONFIRMED'});
  const latest=await owner.store.read(ref.ownerId),current=latest.implementationHandoffs?.find(value=>value.handoffId===ref.commandId);
  invariant(!latest.recoveryWarning&&current?.status!=="historical"&&current?.childTaskId===run.taskId&&fingerprint(current.native)===fingerprint(native),"UI_PARENT_UNCONFIRMED","UI parent changed while reading its immutable child snapshot.");
  // Identity/proof inspection must remain possible while held. Dispatch alone
  // consumes this fence; sequential native interruption is not the start gate.
  return {jobId:job.jobId,admissionBlocked:Boolean(latest.hold||owner.runtime.suspended||current.cancelRequested)};
 }
 childRef(ref,handoff){return {projectId:ref.projectId,ownerType:"project-workflow",ownerId:handoff.native.runId,nativeRef:{taskId:handoff.childTaskId,runId:handoff.native.runId}};}
 async reconcile(ref){
  const {handoff}=await this.read(ref),base={...ref,effectActive:false,effectStopped:false};
  if(this.running.has(fingerprint(this.reference(ref.projectId,ref.ownerId,ref.commandId))))return {...base,effectActive:true};
  if(!handoff.native){if(handoff.cancelRequested)await this.mutate(ref,(saved,state)=>{saved.status="stopped";if(state.implementation?.handoffId===ref.commandId)state.implementation.status="stopped";});return {...base,effectStopped:true,notStarted:true,resumeSafe:true,...(handoff.cancelRequested?{terminal:true,state:"cancelled"}:{})};}
  const run=await this.readRun(ref.projectId,handoff.native.runId);if(!run)return {...base,unconfirmed:true};
  await this.resolveRunParent(run);const effect=await this.observeChild(this.childRef(ref,handoff));
  if(!effect.effectStopped||effect.effectActive||effect.unknown===true||effect.unconfirmed===true)return {...base,...effect,...ref,effectStopped:false,unconfirmed:effect.unknown===true||effect.unconfirmed===true};
  if(run.status==="COMPLETED"){
   const accepted=["UI_QUALITY","FUNCTIONAL"].every(check=>run.finalChecks?.[check]?.status==="PASS"&&run.finalChecks[check].candidateRevision===run.candidateRef?.revision&&run.finalChecks[check].evidenceRef);
   invariant(run.stage==="COMPLETE"&&accepted,"UI_POST_UNCONFIRMED","Native completed cannot replace independent UI and functional POST for this candidate.");
   await this.mutate(ref,(saved,state)=>{saved.status="completed";if(state.implementation?.handoffId===ref.commandId)Object.assign(state.implementation,{status:"completed",result:run.result||null});});return {...base,terminal:true,state:"completed",effectStopped:true};
  }
  if(run.status==="STOPPED"){await this.mutate(ref,(saved,state)=>{saved.status="stopped";if(state.implementation?.handoffId===ref.commandId)state.implementation.status="stopped";});return {...base,terminal:true,state:"cancelled",effectStopped:true};}
  return {...base,effectStopped:true,resumeSafe:effect.resumeSafe===true,resumeRequired:effect.resumeRequired===true};
 }
 async control(ref,command){
  const saved=await this.read(ref);
  if(command.nativeIntent?.kind==='ui-task'){
   const intent=command.nativeIntent,receipt=saved.state.controlReceipts?.at(-1);invariant(intent.taskId===saved.state.taskId&&receipt?.commandId===intent.commandId&&receipt.fingerprint===intent.fingerprint,'UI_CONTROL_SUPERSEDED','Native UI parent intent changed.');await command.beforeEffect?.(ref);command.assertEffectCurrent?.();if(command.action==='pause')return;
  }
  if(command.action==="cancel")await this.mutate(ref,handoff=>{handoff.cancelRequested=true;});
  if(command.action==="resume"&&(saved.state.hold||saved.state.executionStopProofRequired||saved.owner.runtime.suspended))return;
  if(command.action==='resume'&&this.running.has(fingerprint(this.reference(ref.projectId,ref.ownerId,ref.commandId))))return;
  if(saved.handoff.native)return this.controlChild(this.childRef(ref,saved.handoff),command);
  if(command.action==="resume"){const job=this.find(ref);return this.start(ref,{validate:(claims,options)=>this.coordinator.validateCycle(job.jobId,claims,options)});}
 }
 async adopt(owner){for(const task of await owner.store.list())if(!task.error){const state=await owner.store.read(task.taskId);for(const handoff of (state.implementationHandoffs||[]).filter(h=>h.status!=="historical")){const ref=this.reference(state.projectId,state.taskId,handoff.handoffId);if(!this.find(ref))await this.coordinator.accept(ref);}}}
}
module.exports={UiDesignWorkflowBoundary};

