'use strict';
const {isApplicationOperation}=require('./paired-application-input');
const {invariant}=require('../multi-project/errors');
const {fingerprint,recordPath}=require('./contracts');
const {physicalPath}=require('../multi-project/model-source-permissions');
const {stageApplicationTransfer,readApplicationTransferArtifacts}=require('./application-transfer-snapshot');
const {applicationChildPolicy}=require('./application-child-policy');
const {applicationCurrentTask,ensureApplicationNativeTask}=require('./application-native-task');
const {normalizeTransferCommand}=require('../project-workflow/project-task-transfer');

// One coordinated handoff into the existing native DIRECT executor. This is
// not a scheduler/runner and deliberately does not dispatch or complete work.
// The native baseline is frozen with the handoff BEFORE transfer's fault window;
// a replay never re-fingerprints changed source or current project settings.
class ContentApplicationNativeHandoff{
 constructor({adapter,workflowLinks,projectStore,documentsForProject,runtimeForProject,promptPins,metadataAccess,baselineProvider,captureChildPromptSelection=null}){
  invariant([documentsForProject,runtimeForProject,baselineProvider].every(fn=>typeof fn==='function')&&promptPins&&metadataAccess,'CONTENT_NATIVE_HANDOFF_UNAVAILABLE','Native handoff requires trusted native providers.');
  if(captureChildPromptSelection!==null&&typeof captureChildPromptSelection!=='function')throw new TypeError('Content requires a trusted native instruction capture.');
  Object.assign(this,{adapter,workflowLinks,projectStore,documentsForProject,runtimeForProject,promptPins,metadataAccess,baselineProvider,captureChildPromptSelection});
 }
 async ensure({ref,permit,signal=null}){
  let saved=await this.adapter.read(ref);const hash=fingerprint(saved.input.application),stamp=fingerprint({operationId:ref.ownerId,applicationHash:hash}).slice(7,47),handoffId=`ch-${stamp}`;
  const check=async()=>{
   invariant(!signal?.aborted,'OPERATION_STOPPED','Native handoff was stopped.');saved=await this.adapter.read(ref);
   invariant(isApplicationOperation(saved.operation)&&saved.operation.status==='running'&&saved.operation.executionStarted===true&&!saved.operation.controlRequest&&!saved.operation.resultRef&&fingerprint(saved.input.application)===hash,'CONTENT_APPLICATION_NOT_READY','Native handoff requires its active accepted application.');
   const owner=permit.validate(saved.binding.claims,{requiresModel:false});if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Native handoff requires synchronous full-cycle guards.');}
   invariant(owner?.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId,'CONTENT_PARENT_UNCONFIRMED','Native handoff lost its exact parent.');return saved;
  };
  await check();let handoff=saved.operation.handoffs?.find(item=>item.handoffId===handoffId);
  invariant(!(saved.operation.handoffs?.length&&!handoff),'CONTENT_HANDOFF_CONFLICT','Further corrections use their own explicit handoff, never replace the initial child.');
  const args={adapter:this.adapter,ref,permit,signal};let transfer;
  if(!handoff){
   transfer=await stageApplicationTransfer(args);await check();
   const assignment=saved.input.roleAssignments?.executor;invariant(assignment,'CONTENT_ROLE_ASSIGNMENT_MISSING','Native handoff needs its captured executor.');
   const root=(await this.adapter.service.store.locations(ref.projectId)).root,context=await this.metadataAccess.captureContext(ref.projectId),claim={resourceRoot:physicalPath(recordPath(root,'prompt-pins',assignment.promptRef.id)),namespace:'project-content-documents',domain:'documents',mode:'read',confidence:'exact'};
   const executorPin=await this.metadataAccess.run(context,[claim],async validate=>{await validate();await check();const pin=await this.promptPins.resolve(ref.projectId,assignment.promptRef,'executor');await validate();await check();return pin;});
   const project=await this.projectStore.readProject(ref.projectId);await check();const childPolicy=applicationChildPolicy({project,input:saved.input,executorPin});
   if(executorPin.localization&&this.captureChildPromptSelection){
    const revision=await this.captureChildPromptSelection({projectId:ref.projectId,sourceRevision:childPolicy.promptSelectionRevision,locale:executorPin.localization.locale,beforeCommit:check,signal});
    invariant(Number.isSafeInteger(revision)&&revision>0,'CONTENT_PROMPT_PIN_CHANGED','Native child instruction revision was not confirmed.');
    childPolicy.promptSelectionRevision=revision;
    await check();
   }
   // Use the existing native whole-project fingerprint provider, not the
   // manifest hash or a hand-made second mutation baseline implementation.
   const baseline=await this.baselineProvider(ref.projectId,saved.binding,signal);await check();
   invariant(typeof baseline?.rootHash==='string'&&baseline.rootHash.trim(),'CONTENT_NATIVE_BASELINE_INVALID','Native project fingerprint is unavailable.');
   handoff=await this.workflowLinks.prepare(ref.projectId,ref.ownerId,{handoffId,childTaskId:`ct-${stamp}`,transferCommandId:`cx-${stamp}`,acceptedSetRef:transfer.value.acceptedSetRef,acceptedSetHash:transfer.value.acceptedSetHash,childPolicy,baselineRef:{revision:0,fingerprint:baseline.rootHash}});
  }else transfer=await readApplicationTransferArtifacts(args);
  await check();invariant(handoff.baselineRef,'CONTENT_NATIVE_BASELINE_INVALID','Native handoff lost its immutable baseline.');
  if(handoff.native){
   const run=await this.projectStore.readRunState(ref.projectId,handoff.native.runId);
   if(run){await this.workflowLinks.resolveRunParent(run);await check();return {run,handoff,transferRef:transfer.ref,replayed:true,sourceApplied:false,childComplete:false};}
  }
  const documents=await this.documentsForProject(ref.projectId),ready=await ensureApplicationNativeTask({...args,handoffId,projectStore:this.projectStore,documents});await check();
  const command=normalizeTransferCommand({type:'TRANSFER_TO_WORK',route:'DIRECT',commandId:handoff.transferCommandId,taskId:handoff.childTaskId,expectedTaskGeneration:1,expectedTransferRevision:0,expectedLifecycleRevision:0,currentTask:applicationCurrentTask(transfer),baselineRef:handoff.baselineRef});
  const runtime=await this.runtimeForProject(ref.projectId);await check();const result=await this.workflowLinks.withTransfer(ref.projectId,ref.ownerId,handoffId,()=>runtime.transferToWork(command));
  await this.workflowLinks.resolveRunParent(result.run);await check();return {...result,handoff:(await this.adapter.read(ref)).operation.handoffs.find(item=>item.handoffId===handoffId),transferRef:transfer.ref,replayed:false,sourceApplied:false,childComplete:false};
 }
 async ensureCorrection({ref,permit,reviewRef,signal=null}){
  invariant(this.reviews,'CONTENT_APPLICATION_REVIEW_UNAVAILABLE','Correction needs the independent native application review.');
  const stamp=fingerprint({operationId:ref.ownerId,correctionReviewRef:reviewRef}).slice(7,47),handoffId=`ch-${stamp}`;
  const check=async()=>{
   invariant(!signal?.aborted,'OPERATION_STOPPED','Native correction stopped.');const saved=await this.adapter.read(ref);
   invariant(isApplicationOperation(saved.operation)&&saved.operation.status==='running'&&saved.operation.executionStarted===true&&!saved.operation.controlRequest&&!saved.operation.resultRef,'CONTENT_APPLICATION_NOT_READY','Correction requires its active held parent.');
   const owner=permit.validate(saved.binding.claims,{requiresModel:false});if(owner&&typeof owner.then==='function'){Promise.resolve(owner).catch(()=>{});invariant(false,'CONTENT_IMPORT_GUARD_ASYNC','Correction requires synchronous owner guards.');}
   invariant(owner?.projectId===ref.projectId&&owner.ownerType===ref.ownerType&&owner.ownerId===ref.ownerId,'CONTENT_PARENT_UNCONFIRMED','Correction lost its full-cycle owner.');return saved;
  };
  let saved=await check(),handoff=saved.operation.handoffs?.find(item=>item.handoffId===handoffId),correction=await this.reviews.readRecorded(ref,reviewRef);
  invariant(correction.value.verdict==='revise'&&correction.value.issues.length>0,'CONTENT_APPLICATION_CORRECTION_INVALID','A successful or empty review cannot create a correction child.');
  const args={adapter:this.adapter,ref,permit,signal},transfer=await readApplicationTransferArtifacts(args);
  if(!handoff){
   const current=await this.reviews.readCurrent(ref,{permit,signal,required:true});invariant(fingerprint(current.link)===fingerprint(reviewRef),'CONTENT_APPLICATION_CORRECTION_INVALID','Only the current independent revise can start a correction.');
   const snapshot=await this.reviews.snapshots.read(ref,{permit,signal,link:correction.value.applicationReviewInputRef,required:true});saved=await check();
   invariant(snapshot.value.candidates.length===saved.operation.handoffs.length&&fingerprint(snapshot.value.candidates.map(item=>({handoffId:item.handoffId,native:item.native})))===fingerprint(saved.operation.handoffs.map(item=>({handoffId:item.handoffId,native:item.native}))),'CONTENT_APPLICATION_CORRECTION_INVALID','An old review cannot start another child after a newer handoff.');
   const previous=saved.operation.handoffs.at(-1),candidate=snapshot.value.candidates.at(-1).candidateRef;
   // The full candidate (including its native receipt) remains in the frozen
   // review input. A transfer baseline is its revision/fingerprint projection.
   const baselineRef={revision:candidate.revision,fingerprint:candidate.fingerprint};
   handoff=await this.workflowLinks.prepare(ref.projectId,ref.ownerId,{handoffId,childTaskId:`ct-${stamp}`,transferCommandId:`cx-${stamp}`,acceptedSetRef:transfer.value.acceptedSetRef,acceptedSetHash:transfer.value.acceptedSetHash,childPolicy:previous.childPolicy,baselineRef,correctionReviewRef:reviewRef});
  }
  invariant(fingerprint(handoff.correctionReviewRef)===fingerprint(reviewRef)&&handoff.baselineRef?.fingerprint===correction.value.sourceFingerprint.rootHash,'CONTENT_APPLICATION_CORRECTION_INVALID','Correction handoff lost its frozen independent candidate baseline.');
  await check();if(handoff.native){const run=await this.projectStore.readRunState(ref.projectId,handoff.native.runId);if(run){await this.workflowLinks.resolveRunParent(run);await check();return {run,handoff,transferRef:transfer.ref,replayed:true,sourceApplied:false,childComplete:false};}}
  const documents=await this.documentsForProject(ref.projectId);await ensureApplicationNativeTask({...args,handoffId,projectStore:this.projectStore,documents,correction});await check();
  const command=normalizeTransferCommand({type:'TRANSFER_TO_WORK',route:'DIRECT',commandId:handoff.transferCommandId,taskId:handoff.childTaskId,expectedTaskGeneration:1,expectedTransferRevision:0,expectedLifecycleRevision:0,currentTask:applicationCurrentTask(transfer,correction),baselineRef:handoff.baselineRef}),runtime=await this.runtimeForProject(ref.projectId);await check();
  const result=await this.workflowLinks.withTransfer(ref.projectId,ref.ownerId,handoffId,()=>runtime.transferToWork(command));await this.workflowLinks.resolveRunParent(result.run);await check();
  return {...result,handoff:(await this.adapter.read(ref)).operation.handoffs.find(item=>item.handoffId===handoffId),transferRef:transfer.ref,replayed:false,sourceApplied:false,childComplete:false};
 }
}
module.exports={ContentApplicationNativeHandoff};
