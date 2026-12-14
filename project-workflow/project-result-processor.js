"use strict";

const path=require("path");
const {screenshotPolicy}=require("./project-scheduler");

function processorError(message,code="PROJECT_RESULT_PROCESSOR_INVALID"){const error=new Error(message);error.code=code;return error;}
function resultKind(item){return item.kind==="THINK"?(item.role==="thinker"?"projectThinker":"workAuthor"):item.kind==="EXECUTE"?"executor":item.kind==="CHECK"?"workCheck":"workCheckAndFix";}
function outcome(kind,result){return ["check","workCheck"].includes(kind)?result?.verdict:result?.outcome;}
function assignmentProtect(item){
  let assignment=null;try{assignment=JSON.parse(String(item?.objective||""));}catch{return [];}
  const values=[...(Array.isArray(assignment?.group?.protect)?assignment.group.protect:[]),...(Array.isArray(assignment?.step?.protect)?assignment.step.protect:[])],seen=new Set(),result=[];
  for(const value of values){const relative=String(value||"").replace(/\\/gu,"/").replace(/^\.\//u,"");if(!relative||path.isAbsolute(relative)||relative===".."||relative.startsWith("../")||seen.has(relative.toLowerCase()))continue;seen.add(relative.toLowerCase());result.push(relative);}
  return result;
}
function changedProductPaths(projectRoot,activities){
  const root=path.resolve(projectRoot),result=[];
  for(const activity of Array.isArray(activities)?activities:[]){if(activity?.activityType!=="file-change"||activity.status!=="completed")continue;for(const value of Array.isArray(activity.paths)?activity.paths:[]){const target=path.isAbsolute(String(value||""))?path.resolve(String(value)):path.resolve(root,String(value||"")),relative=path.relative(root,target).replace(/\\/gu,"/");if(relative&&relative!==".."&&!relative.startsWith("../")&&!path.isAbsolute(relative))result.push(relative);}}
  return [...new Set(result)];
}
function protectedPathMutations(projectRoot,item,activities){
  const changed=changedProductPaths(projectRoot,activities),protect=assignmentProtect(item);
  return changed.filter(relative=>protect.some(value=>relative.toLowerCase()===value.toLowerCase()||relative.toLowerCase().startsWith(`${value.toLowerCase()}/`)));
}
function protectedSnapshotMutations(item,changedPaths){
  const protect=assignmentProtect(item);
  return (Array.isArray(changedPaths)?changedPaths:[]).filter(relative=>protect.some(value=>relative.toLowerCase()===value.toLowerCase()||relative.toLowerCase().startsWith(`${value.toLowerCase()}/`)));
}
function successfulToolReceiptRefs(rawResultRef,activities){
  return (Array.isArray(activities)?activities:[]).flatMap((activity,index)=>{
    const confirmedTool=activity?.activityType==="tool"&&activity.success===true;
    const confirmedFileChange=activity?.activityType==="file-change"&&activity.status==="completed"&&Array.isArray(activity.paths)&&activity.paths.length>0;
    const confirmedCommand=activity?.activityType==="command"&&activity.status==="completed"&&[0,null,undefined].includes(activity.exitCode)&&["success","no-matches",null,undefined].includes(activity.outcome);
    if(!confirmedTool&&!confirmedFileChange&&!confirmedCommand)return [];
    return [`${rawResultRef}#activity=${index+1}`];
  });
}
function turnReference(accepted){
  const thread=String(accepted?.threadId||"unknown-thread").replace(/[^A-Za-z0-9._-]/gu,"_");
  const turn=String(accepted?.turnId||"unknown-turn").replace(/[^A-Za-z0-9._-]/gu,"_");
  return `project-turns/${thread}/${turn}.json`;
}
function acceptsBoundaryResult(state){
  return state?.controlIntent?.action==="PAUSE"&&state.executionControl?.action==="PAUSE_BOUNDARY"
    &&!state.interruptRequested&&!state.executionStopProofRequired&&!state.resumeRequestedAt;
}
function compatibleActiveDispatch(dispatchedState,currentState,item){
  const current=currentState?.workItems?.[item?.workItemId];
  return Boolean(currentState
    &&(!currentState.controlIntent||acceptsBoundaryResult(currentState))
    &&currentState.projectId===dispatchedState.projectId
    &&currentState.taskId===dispatchedState.taskId
    &&currentState.runId===dispatchedState.runId
    &&currentState.generation===dispatchedState.generation
    &&currentState.stage===dispatchedState.stage
    &&currentState.route===dispatchedState.route
    &&currentState.transferRevision===dispatchedState.transferRevision
    &&JSON.stringify(currentState.documentRefs||{})===JSON.stringify(dispatchedState.documentRefs||{})
    &&current?.workItemId===item.workItemId
    &&current.state==="RUNNING"
    &&current.attemptNo===item.attemptNo
    &&current.kind===item.kind
    &&current.role===item.role
    &&JSON.stringify(current.pinned||{})===JSON.stringify(item.pinned||{})
    &&Array.isArray(currentState.activeWorkItemIds)
    &&currentState.activeWorkItemIds.includes(item.workItemId));
}
function verifiedStepNoChange(state,item,mutationEvidence,activityReceiptRefs){
  if(!mutationEvidence||mutationEvidence.changedPaths.length!==0||activityReceiptRefs.length===0)return false;
  const stepMode=state.stage==="EXECUTION"&&state.settingsSnapshot?.executionMode==="steps"&&(state.settingsSnapshot?.localStepCheck??state.settingsSnapshot?.stepCheckEnabled)===true;
  const hasGate=Object.values(state.workItems||{}).some(candidate=>candidate.role==="stepVerifier"&&candidate.dependsOn?.includes(item.workItemId)&&!["DONE","CANCELLED"].includes(candidate.state));
  return stepMode&&hasGate;
}

class ProjectResultProcessor {
  constructor({projectRootProvider,fingerprintProjectRoot,snapshotProjectRoot=null,diffProjectSnapshots=null,writeTurnReceipt,documentAcceptor=null,taskRecordProvider=null,onMutationObserved=null}={}){
    if(typeof projectRootProvider!=="function"||typeof fingerprintProjectRoot!=="function")throw processorError("ProjectResultProcessor requires project root and fingerprint providers.","PROJECT_RESULT_PROCESSOR_CONFIGURATION_INVALID");
    if(typeof writeTurnReceipt!=="function")throw processorError("ProjectResultProcessor requires a durable turn receipt writer.","PROJECT_RESULT_PROCESSOR_CONFIGURATION_INVALID");
    if(documentAcceptor!==null&&typeof documentAcceptor.accept!=="function")throw processorError("documentAcceptor must expose accept().","PROJECT_RESULT_PROCESSOR_CONFIGURATION_INVALID");
    if((snapshotProjectRoot===null)!==(diffProjectSnapshots===null))throw processorError("Project snapshot and diff providers must be configured together.","PROJECT_RESULT_PROCESSOR_CONFIGURATION_INVALID");
    this.projectRootProvider=projectRootProvider;this.fingerprintProjectRoot=fingerprintProjectRoot;this.snapshotProjectRoot=snapshotProjectRoot;this.diffProjectSnapshots=diffProjectSnapshots;this.writeTurnReceipt=writeTurnReceipt;this.documentAcceptor=documentAcceptor;this.taskRecordProvider=taskRecordProvider;this.onMutationObserved=onMutationObserved;
  }

  async process({runtime,dispatchedState,item,accepted,invokeKey=null}={}){
    if(!runtime||typeof runtime.applyRoleResult!=="function"||!dispatchedState||!item)throw processorError("A dispatched project WorkItem is required.");
    const storedTurn=await this.writeTurnReceipt({projectId:dispatchedState.projectId,runId:dispatchedState.runId,workItemId:item.workItemId,accepted});
    const rawResultRef=storedTurn.reference;
    const expectedLifecycleRevision=accepted?.taskLifecycleRevision??0;
    const assertActiveTask=async()=>{
      if(!this.taskRecordProvider)return;
      const task=await this.taskRecordProvider(dispatchedState.projectId,dispatchedState.taskId);
      if(!task||task.recordStatus!=="ACTIVE"||(task.lifecycleRevision||0)!==expectedLifecycleRevision)throw processorError("Project task changed while its result was pending.","PROJECT_RESULT_STALE_TASK");
    };
    const modelResult=accepted?.structuredOutput;
    if(!modelResult||typeof modelResult!=="object"||Array.isArray(modelResult))throw processorError("Project model turn returned no structured output.","PROJECT_MODEL_RESULT_MISSING");
    let effectiveState=dispatchedState,effectiveItem=item;
    if(typeof runtime.readRunState==="function"){
      const currentState=await runtime.readRunState(dispatchedState.runId);
      // A soft hold stops admission of the next role, not acceptance of the
      // exact running role's completed result. Hard holds retain their receipt
      // until the existing native stop/replay fence has been satisfied.
      if(currentState.controlIntent&&!acceptsBoundaryResult(currentState)){
        if(currentState.interruptRequested&&currentState.activeWorkItemIds.includes(item.workItemId)){
          const interrupted=await runtime.applyCommand({runId:currentState.runId,expectedStateRevision:currentState.stateRevision,command:{type:"INTERRUPT_WORK",workItemId:item.workItemId}});
          return {...interrupted,turnReceiptRef:rawResultRef,transition:"STOP_RESULT_HELD"};
        }
        return {state:currentState,turnReceiptRef:rawResultRef,transition:"STOP_RESULT_HELD"};
      }
      if(currentState.stateRevision!==dispatchedState.stateRevision){
        if(!compatibleActiveDispatch(dispatchedState,currentState,item))throw processorError("Project run changed incompatibly while the model turn was active.","PROJECT_RESULT_STALE");
        effectiveState=currentState;effectiveItem=currentState.workItems[item.workItemId];
      }
    }
    await assertActiveTask();
    const kind=resultKind(effectiveItem),modelStatus=outcome(kind,modelResult),writingHandoff=(kind==="executor"&&modelStatus==="complete")||(kind==="workCheckAndFix"&&["clean","fixed","revise"].includes(modelStatus));let root=null,fingerprint=null,mutationEvidence=null,fileState=null,afterEntries=null;
    if(writingHandoff){
      root=await this.projectRootProvider(effectiveState.projectId);
      const previousFingerprint=effectiveState.candidateRef?.fingerprint??effectiveState.baselineRef.fingerprint;
      if(storedTurn.payload?.mutationEvidence){
        mutationEvidence=storedTurn.payload.mutationEvidence;
        fingerprint={rootHash:mutationEvidence.afterFingerprint};
      }else if(accepted.mutationBaseline&&this.snapshotProjectRoot&&this.diffProjectSnapshots){
        const after=await this.snapshotProjectRoot(root),diff=this.diffProjectSnapshots(accepted.mutationBaseline,after);afterEntries=after.entries;
        fingerprint={rootHash:after.rootHash};
        mutationEvidence={schemaVersion:"ProjectMutationEvidence.v1",invokeKey:String(invokeKey||"recovery"),beforeFingerprint:accepted.mutationBaseline.rootHash,afterFingerprint:after.rootHash,added:diff.added,modified:diff.modified,deleted:diff.deleted,changedPaths:diff.changedPaths};
      }else fingerprint=await this.fingerprintProjectRoot(root);
      fileState=mutationEvidence?(mutationEvidence.changedPaths.length?"CHANGED":"UNCHANGED"):(fingerprint.rootHash!==previousFingerprint?"CHANGED":"UNCHANGED");
    }
    if(mutationEvidence&&!storedTurn.payload?.mutationEvidence)await this.writeTurnReceipt({projectId:effectiveState.projectId,runId:effectiveState.runId,workItemId:effectiveItem.workItemId,accepted:{...accepted,mutationEvidence,fileState}});
    if(mutationEvidence?.changedPaths?.length&&this.onMutationObserved){
      try{Promise.resolve(this.onMutationObserved({projectId:effectiveState.projectId,taskId:effectiveState.taskId,runId:effectiveState.runId,workItemId:effectiveItem.workItemId,turnId:accepted.turnId,root,mutationEvidence,afterEntries})).catch(()=>{});}catch(_){}
    }
    let result=modelResult,publishedSpecification=null;
    if(this.documentAcceptor&&typeof this.documentAcceptor.publishSpecificationTarget==="function"&&kind==="workAuthor"&&modelResult.outcome==="complete"&&effectiveState.stage==="EXECUTION"&&effectiveItem.specificationContext&&["AUTHOR","ANALYZE","EDIT"].includes(effectiveItem.specificationContext.purpose)){await assertActiveTask();publishedSpecification=await this.documentAcceptor.publishSpecificationTarget({runtime,state:effectiveState,item:effectiveItem,turnId:accepted.turnId});}
    if(effectiveItem.specificationContext&&publishedSpecification){
      const context=effectiveItem.specificationContext;
      if(context.purpose==="AUTHOR")effectiveState=(await runtime.applyCommand({runId:effectiveState.runId,expectedStateRevision:effectiveState.stateRevision,expectedLifecycleRevision,command:{type:"BIND_SPEC_ARTIFACT",purpose:"draft",unitId:context.unitId,artifactRef:publishedSpecification.revisionRef}})).state;
      else if(context.purpose==="ANALYZE")effectiveState=(await runtime.applyCommand({runId:effectiveState.runId,expectedStateRevision:effectiveState.stateRevision,expectedLifecycleRevision,command:{type:"BIND_SPEC_ARTIFACT",purpose:"analysis",artifactRef:publishedSpecification.revisionRef,phase:"EDITING"}})).state;
      else if(context.purpose==="EDIT")for(const receipt of publishedSpecification)effectiveState=(await runtime.applyCommand({runId:effectiveState.runId,expectedStateRevision:effectiveState.stateRevision,expectedLifecycleRevision,command:{type:"BIND_SPEC_ARTIFACT",purpose:"draft",unitId:receipt.unitId,artifactRef:receipt.revisionRef,phase:"REVIEWING"}})).state;
      effectiveItem=effectiveState.workItems[item.workItemId];
    }
    if(this.documentAcceptor&&typeof this.documentAcceptor.publishThinkerTarget==="function"&&kind==="projectThinker"&&modelResult.outcome==="complete"&&["TECH","PLAN"].includes(effectiveState.stage))await assertActiveTask();
    const publishedThinker=this.documentAcceptor&&typeof this.documentAcceptor.publishThinkerTarget==="function"&&kind==="projectThinker"&&modelResult.outcome==="complete"&&["TECH","PLAN"].includes(effectiveState.stage)?await this.documentAcceptor.publishThinkerTarget({runtime,state:effectiveState,item:effectiveItem}):null;
    if(this.documentAcceptor&&kind==="workCheck"&&effectiveItem.role==="documentChecker"&&modelResult.verdict==="pass"&&["TECH","PLAN"].includes(effectiveState.stage)){
      try{
        if(effectiveState.stage==="PLAN")await this.documentAcceptor.validatePlanTarget({runtime,state:effectiveState,item:effectiveItem});
        else if(/#verification-plan$/u.test(effectiveItem.targetRef||""))await this.documentAcceptor.validateVerificationPlanTarget({runtime,state:effectiveState,item:effectiveItem});
        else await this.documentAcceptor.validateTechTarget({runtime,state:effectiveState,item:effectiveItem});
      }catch(error){
        if(!["PROJECT_DOCUMENT_INVALID","PROJECT_ACCEPTED_DOCUMENT_MISSING","PROJECT_DOCUMENT_ACCEPTANCE_INVALID"].includes(error?.code))throw error;
        result={verdict:"revise",issues:[{problem:`Нельзя прочитать данные для следующего этапа: ${String(error.message||error)}`,expected:"Исправить только указанную форму или отсутствующий файл, сохранив смысл уже проверенной работы.",evidence:rawResultRef}],evidence:rawResultRef,reason:"Требуется читаемый формат для маршрута."};
      }
    }
    if(kind==="workCheck"&&result.verdict==="pass"&&screenshotPolicy(effectiveState.settingsSnapshot||{},effectiveItem)?.mode==="required"){
      const captured=(accepted.activities||[]).some(activity=>activity?.activityType==="tool"&&activity.tool==="capture_project_screenshot"&&activity.success===true);
      if(!captured)result={verdict:"revise",issues:[{problem:"Обязательный HTML-скриншот не создан штатным инструментом в этом проверочном ходе.",expected:"Вызвать capture_project_screenshot для актуального HTML и подтвердить PNG до pass.",evidence:rawResultRef}],evidence:rawResultRef,reason:"Нет подтверждённого снимка для обязательной визуальной проверки."};
    }
    if(kind==="workCheckAndFix"&&result.outcome==="clean"&&fileState==="CHANGED")result={...result,outcome:"fixed"};
    const status=outcome(kind,result);
    const input={runId:effectiveState.runId,expectedStateRevision:effectiveState.stateRevision,expectedLifecycleRevision,workItemId:effectiveItem.workItemId,generation:effectiveState.generation,result,rawResultRef};
    if(publishedThinker?.fileState||publishedSpecification?.fileState)input.fileState=publishedThinker?.fileState||publishedSpecification.fileState;
    if(kind==="projectThinker"&&status==="ask")input.questionContext={channel:`project:${effectiveState.projectId}:${effectiveState.taskId}`,chatEntryRef:rawResultRef,revision:effectiveState.stateRevision};
    if(writingHandoff){
      const activityReceiptRefs=successfulToolReceiptRefs(rawResultRef,accepted.activities),receiptRefs=mutationEvidence?.changedPaths?.length?[`${rawResultRef}#mutation-evidence`,...activityReceiptRefs]:activityReceiptRefs;
      const currentRevision=effectiveState.candidateRef?.revision??effectiveState.baselineRef.revision;
      const previousFingerprint=effectiveState.candidateRef?.fingerprint??effectiveState.baselineRef.fingerprint;
      if(receiptRefs.length)input.receiptRefs=receiptRefs;
      input.fileState=fileState;
      if(!effectiveState.candidateRef||fingerprint.rootHash!==previousFingerprint)input.candidateRef={revision:currentRevision+1,fingerprint:fingerprint.rootHash,receiptRef:rawResultRef};
    }
    let applied=null;
    for(let attempt=0;attempt<3&&!applied;attempt+=1){
      try{await assertActiveTask();applied=await runtime.applyRoleResult(input);}
      catch(error){
        if(error?.code!=="PROJECT_STORE_REVISION_CONFLICT"||typeof runtime.readRunState!=="function"||attempt===2)throw error;
        const currentState=await runtime.readRunState(effectiveState.runId);
        if(currentState.controlIntent&&!acceptsBoundaryResult(currentState))return {state:currentState,turnReceiptRef:rawResultRef,transition:"STOP_RESULT_HELD"};
        if(!compatibleActiveDispatch(dispatchedState,currentState,item))throw processorError("Project run changed incompatibly while the model result was being committed.","PROJECT_RESULT_STALE");
        effectiveState=currentState;effectiveItem=currentState.workItems[item.workItemId];input.expectedStateRevision=currentState.stateRevision;
        if(input.questionContext)input.questionContext={...input.questionContext,revision:currentState.stateRevision};
      }
    }
    if(effectiveItem.specificationContext&&kind==="workCheck"&&status==="pass"){
      const context=effectiveItem.specificationContext;
      if(context.purpose==="CHECK"){
        const draft=applied.state.specificationSet?.units?.[context.unitId]?.draftRef;if(!draft)throw processorError("Passing specification check has no immutable draft.","PROJECT_SPECIFICATION_DRAFT_MISSING");
        applied=await runtime.applyCommand({runId:applied.state.runId,expectedStateRevision:applied.state.stateRevision,expectedLifecycleRevision,command:{type:"BIND_SPEC_ARTIFACT",purpose:"accepted",unitId:context.unitId,artifactRef:draft}});
      }else if(context.purpose==="SET_CHECK")applied=await runtime.applyCommand({runId:applied.state.runId,expectedStateRevision:applied.state.stateRevision,expectedLifecycleRevision,command:{type:"ACCEPT_SPEC_SET"}});
    }
    if(this.documentAcceptor&&kind==="workCheck"&&status==="pass"&&["TECH","PLAN"].includes(applied.state.stage)&&applied.transition==="READY_DOCUMENT_ACTIVATION"){
      await assertActiveTask();
      const state=await this.documentAcceptor.accept({runtime,state:applied.state,item:effectiveItem});
      return {...applied,state,documentActivated:state!==applied.state};
    }
    return applied;
  }
}

module.exports={ProjectResultProcessor,resultKind,turnReference,successfulToolReceiptRefs,compatibleActiveDispatch,assignmentProtect,changedProductPaths,protectedPathMutations,protectedSnapshotMutations,verifiedStepNoChange};
