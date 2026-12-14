"use strict";

const path=require('node:path');
const {UiDesignTaskStore}=require('../ui-design/task-store');
const {IdeaArchitectStore}=require('../idea-architect/store');
const {PLAN_STATE}=require('../idea-architect/constants');
const {AuthoredMapJob}=require('../implementation-map/authored-map-job');
const {HistoryStore}=require('../implementation-map/history-store');
const {canonicalStatus}=require('./status-projection');
const {invariant}=require('./errors');
const {ProjectAutotestsStore}=require('../project-autotests/store');
const {ProjectCheckStore}=require('../project-checks/store');
const {ProjectCleanupStore}=require('../project-cleanup/store');
const {ExperimentalTestingStore}=require('../experimental-testing/store');
const {DatasetStore}=require('../experimental-testing/dataset-store');
const {ProjectLoggingService}=require('../project-logging/service');
const {resolveProjectCleanupStorage}=require('../project-cleanup/storage-root');
const {OperationStateStore}=require('../operation-state/operation-store');
const {ProjectWorkflowReadonlyReader,incidentBrief}=require('../project-workflow/project-readonly-context');
const {UsageStatisticsStore}=require('../codex/usage-statistics-store');
const {readUiTaskSection}=require('../ui-design/control-center-readonly');
const {readAutotestRunSection,readAutotestConversationSection}=require('../project-autotests/control-center-readonly');
const {readIdeaSection}=require('../idea-architect/control-center-readonly');
const {readCheckSessionSection}=require('../project-checks/control-center-readonly');
const {readLoggingSection}=require('../project-logging/control-center-readonly');
const {readTestingSection,readTestingInvocationReadonly}=require('../experimental-testing/control-center-readonly');
const {readPreparationReadonly,preparationHoldReadonly}=require('../experimental-testing/preparation-readonly');
const {readCleanupSection}=require('../project-cleanup/control-center-readonly');
const {readContentSection,readContentSelectionReadonly,readContentOverviewBriefReadonly}=require('../project-content/control-center-readonly');
const {readManagedSection}=require('../continuous-workflow/control-center-readonly');
const {readCodeMapSection}=require('./code-map-control-center-readonly');
const {descriptionInvocationFingerprint}=require('../code-map-description-queue');
const {readImplementationMapSection}=require('../implementation-map/control-center-readonly');
const {readOrdinaryThreadSection}=require('../codex/control-center-readonly');
const {ManagedThreadMailbox}=require('../codex/managed-thread-mailbox');
const {savedRevision,savedBriefText}=require('./control-center-read-utils');
const {NativeInvocationReceiptStore}=require('./native-invocation-receipt-store');
const {physicalPath}=require('./model-source-permissions');

const target=(projectId,ownerType,ownerId)=>({projectId,ownerType,ownerId});
function card(context,ownerType,nativeKind,ownerId,value={},extra={}){
  invariant(typeof ownerId==='string'&&ownerId.length>0,'CENTER_PROVIDER_INVALID','Native task identity is missing.');
  const rawStatus=value.status??value.runStatus??value.phase??value.current_stage??'unknown';
  const rawPhase=value.rawPhase??value.phase??value.current_stage??'';
  // ACTIVE describes a workspace container, not an executing native operation.
  // Physical work is represented by its exact operation/queue/admission cards.
  const idleIdeaContainer=ownerType==='idea-architect'&&nativeKind==='idea-workspace'&&['ACTIVE','ARCHIVED'].includes(value.status);
  // A persisted Content command exists before its queue worker starts. This
  // initial state is known, while execution/queue evidence remains separate.
  const idleContentCommand=ownerType==='project-content'&&nativeKind==='content-task'&&rawStatus==='created'&&!rawPhase;
  return {projectId:context.projectId,ownerType,nativeKind,ownerId,title:typeof value.title==='string'?value.title.slice(0,500):null,
    status:idleIdeaContainer||idleContentCommand?'idle':canonicalStatus(['ui-design','project-content','code-map','implementation-map'].includes(ownerType)?'auxiliary':ownerType,{rawStatus,rawPhase}).status,rawStatus:String(rawStatus),rawPhase:String(rawPhase),revision:value.revision??null,
    createdAt:value.createdAt??value.created_at??null,updatedAt:value.updatedAt??value.updated_at??null,
    nativeTargets:[target(context.projectId,ownerType,ownerId)],...(value.overviewBrief?{overviewBrief:value.overviewBrief}:{}),...extra};
}
const mapped=(page,map)=>({...page,records:page.records.map(map)});
// Analysis can finish its execution cycle while the native task still waits
// for review. Keep physical cycle proof separate from task completion.
function applyCycleStatus(record,status){
  record.executionCycleStatus=status;
  if(status==='completed'&&record.status!=='completed')return;
  record.status=status;record.rawStatus=status;
}
function pageOf(values,id,{afterId=null,limit=30}={}){
  invariant(Number.isSafeInteger(limit)&&limit>0&&limit<=100,'CENTER_READ_LIMIT','Invalid summary page size.');
  const seen=new Set(),issues=[],available=[];
  for(const value of values){const key=id(value);if(typeof key!=='string'||!key||seen.has(key)){issues.push({code:'CENTER_NATIVE_IDENTITY_INVALID'});continue;}seen.add(key);if(afterId===null||key>afterId)available.push({key,value});}
  available.sort((a,b)=>a.key<b.key?-1:a.key>b.key?1:0);
  return {records:available.slice(0,limit).map(item=>item.value),nextCursor:available.length>limit?available[limit-1].key:null,coverage:{complete:!issues.length,issues}};
}

// Each dependency below is an existing native owner. No renderer paths, runtime
// creation, recovery, catalog registration, scheduling or generic record parser.
function createNativeControlCenterProviders({workflowStore,projectWorkflowStore,projectOwnerLayout,projectPromptStore,projectConversationStore,projectTurnReceipts,workJournalStore,checks,autotests,testing,testingRootForContext,testingExecutionReadonly=null,cleanup,cleanupExecutionReadonly=null,logging,loggingExecutionReadonly=null,contentStoreForContext,threadRegistry,codeMapService,queueSnapshotReadonly=null,outboxReadonly=null,managedLiveReadonly=null,ordinaryJournalReadonly=null,ordinaryFutureSettingsReadonly=null}={}){
  const providers={};
  const nativeMailbox=threadRegistry?new ManagedThreadMailbox({registry:threadRegistry}):null;
  const ownedRoot=(context,root)=>id=>{invariant(id===context.projectId,'TARGET_MISMATCH','Native reader requested another project.');return root;};
  const autoOwner=context=>autotests||new ProjectAutotestsStore({rootForProject:ownedRoot(context,context.paths.projectAutotests)});
  const checksOwner=context=>checks||new ProjectCheckStore({rootProvider:root=>{invariant(root===context.sourceRoot,'TARGET_MISMATCH','Native check source changed.');return context.paths.projectChecks;}});
  const cleanupOwner=context=>cleanup||new ProjectCleanupStore({rootForProject:ownedRoot(context,resolveProjectCleanupStorage(context).storeRoot)});
  const loggingOwner=context=>logging||new ProjectLoggingService({rootForProject:ownedRoot(context,context.paths.projectLogging)});
  const terminalReceipt=(context,receipt)=>{
    if(!receipt||!['completed','cancelled','error'].includes(receipt.state)||receipt.effectStopped!==true)return null;
    invariant(receipt.projectId===context.projectId&&physicalPath(receipt.sourceRoot)===physicalPath(context.sourceRoot),'TARGET_MISMATCH','Retained native terminal receipt belongs to another source.');
    return {source:'native-execution-cycle',projectId:receipt.projectId,state:receipt.state,effectStopped:true,...Object.fromEntries(['sessionId','operationId','invocationId','finishedAt'].filter(key=>receipt[key]!==undefined).map(key=>[key,receipt[key]]))};
  };
  const uiChildExecution=(context,store,state,signal)=>require('../ui-design/workflow-boundary').UiDesignWorkflowBoundary.readReadonlyExecutionTargets({context,store,state,reader:projectWorkflowStore&&projectOwnerLayout?new ProjectWorkflowReadonlyReader({store:projectWorkflowStore,layout:projectOwnerLayout}):null,queueSnapshot:queueSnapshotReadonly?queueSnapshotReadonly():{jobs:[]},signal});
  const contentChildExecution=(context,store,operation,signal)=>require('../project-content/workflow-links').ContentWorkflowLinks.readReadonlyExecutionTargets({context,store,operation,reader:projectWorkflowStore&&projectOwnerLayout?new ProjectWorkflowReadonlyReader({store:projectWorkflowStore,layout:projectOwnerLayout}):null,queueSnapshot:queueSnapshotReadonly?queueSnapshotReadonly():{jobs:[]},signal});
  const usageForContext=context=>new UsageStatisticsStore({filePathForProject:()=>path.join(context.paths.chats,'statistics.json'),readonlyRootForProject:()=>context.canvasStoreRoot});
  providers['ui-design']={section:(context,request)=>{
    const store=new UiDesignTaskStore({root:path.join(context.canvasStoreRoot,'ui-design'),projectId:context.projectId});
    return readUiTaskSection({store,context,target:request,usageForContext,linkedExecutionReadonly:({state})=>uiChildExecution(context,store,state,request.signal),linkedWorkflowReadonly:projectWorkflowStore&&projectOwnerLayout&&queueSnapshotReadonly?({state,handoff})=>require('../ui-design/workflow-boundary').UiDesignWorkflowBoundary.readReadonlyLinkedRun({context,store,state,handoff,reader:new ProjectWorkflowReadonlyReader({store:projectWorkflowStore,layout:projectOwnerLayout}),queueSnapshot:queueSnapshotReadonly(),signal:request.signal}):null});
  },list:async(context,options)=>{
    const store=new UiDesignTaskStore({root:path.join(context.canvasStoreRoot,'ui-design'),projectId:context.projectId});
    return mapped(await store.listReadonly(options),row=>card(context,'ui-design','ui-task',row.taskId,row,{taskId:row.taskId,hold:row.hold,...(row.assistantWait?{assistantWait:true}:{}),...(row.summaryUnavailable?{reasonCode:'UI_TASK_SUMMARY_LIMIT',summaryUnavailable:true,allowedActions:[]}:{}),
      status:row.summaryUnavailable?'unconfirmed':row.assistantWait?'waiting-user':row.hold?'paused':row.phase==='discussion'?'idle':row.phase==='completed'?'completed':'unconfirmed',nativeTargets:[target(context.projectId,'ui-design',row.taskId),...(row.executionOwnerIds||[]).map(id=>target(context.projectId,'ui-design',id))]}));
  }};
  providers['ui-design'].detail=async(context,request)=>{
    invariant(request.nativeKind==='ui-task'&&(request.taskId===undefined||request.taskId===request.ownerId),'TARGET_MISMATCH','Exact native UI task is required.');
    const store=new UiDesignTaskStore({root:path.join(context.canvasStoreRoot,'ui-design'),projectId:context.projectId}),state=await store.readReadonly(request.ownerId,{signal:request.signal}),jobs=new Map(state.jobs.map(job=>[job.id,job]));
    const live=queueSnapshotReadonly?queueSnapshotReadonly().jobs.filter(job=>job.projectId===context.projectId&&job.ownerType==='ui-design'&&job.nativeRef.taskId===state.taskId&&(!['completed','cancelled','error'].includes(job.state)||job.resourceLease)&&job.nativeRef.jobId&&job.ownerId==='ui-design:'+job.nativeRef.jobId&&jobs.get(job.nativeRef.jobId)?.queueInvocation?.commandId===job.commandId).map(job=>job.ownerId):state.jobs.slice(-100).map(job=>'ui-design:'+job.id);
    const legacy=state.implementation?.runId&&state.implementation.status!=='historical'&&!state.implementationHandoffs?.some(handoff=>handoff.handoffId===state.implementation.handoffId&&handoff.status!=='historical');
    const unavailable=state.recoveryWarning?'UI_CONTROL_RECOVERY_REQUIRED':legacy?'UI_PARENT_UNCONFIRMED':null;
    const executionChildren=await uiChildExecution(context,store,state,request.signal);
    const finished=state.phase==='completed'&&!live.length&&!state.jobs.some(job=>['dispatching','running','stopping','reconciling'].includes(job.status))&&!state.implementationHandoffs?.some(handoff=>!['historical','completed','stopped'].includes(handoff.status));
    return card(context,'ui-design','ui-task',state.taskId,state,{status:require('../ui-design/assistant-gates').holds(state)?'waiting-user':finished?'completed':state.hold?'paused':state.phase==='discussion'&&!live.length&&!unavailable&&!(state.implementationHandoffs||[]).some(h=>!['historical','completed','stopped'].includes(h.status))?'idle':'unconfirmed',taskId:state.taskId,hold:state.hold,revision:savedRevision(state),executionChildCoverage:executionChildren.coverage,nativeTaskActions:unavailable||finished?[]:require('../ui-design/assistant-gates').holds(state)?['pause','stop']:state.hold?['resume','stop']:['pause','stop'],...(unavailable?{controlUnavailable:unavailable}:{}),nativeTargets:[target(context.projectId,'ui-design',state.taskId),...live.map(ownerId=>target(context.projectId,'ui-design',ownerId)),...executionChildren.targets]});
  };
  const ideaOperationCard=(context,workspaceId,operation,workspaceTitle=null)=>{
    const phaseRoot=!operation.phase_parent&&operation.queue_invocation?.nativeStartAcknowledged===true&&require('../idea-architect/center-control').phaseKinds.has(operation.operation_kind);
    return card(context,'idea-architect',operation.operation_kind==='PLAN_CHAIN'?'plan-chain':'idea-operation',operation.operation_id,operation,{workspaceId,operationId:operation.operation_id,...(operation.plan_workspace_id?{planId:operation.plan_workspace_id}:{}),workspaceTitle:typeof workspaceTitle==='string'?workspaceTitle.slice(0,500):null,createdAt:operation.created_at??operation.started_at??null,updatedAt:operation.updated_at??null,...(operation.ownerIdentityRecorded===false||operation.idea_workspace_id===undefined||operation.project_id===undefined?{coverage:{complete:false,issues:[{code:'IDEA_LEGACY_OPERATION_OWNER_NOT_RECORDED'}]}}:{}),...(operation.phase_parent?{parentControlled:true,controlUnavailable:'PARENT_NATIVE_CONTROL_REQUIRED'}:{}),...(phaseRoot?{nativePhaseControl:true}:{}),nativeTargets:operation.operation_kind==='PLAN_CHAIN'?[{...target(context.projectId,'idea-architect','plan:'+operation.plan_workspace_id),nativeRef:{operationId:operation.operation_id,workspaceId,planWorkspaceId:operation.plan_workspace_id}}]:phaseRoot?[{...target(context.projectId,'idea-architect','phase:'+workspaceId+':'+operation.operation_id),nativeRef:{operationId:operation.operation_id,workspaceId}}]:[target(context.projectId,'idea-architect',operation.operation_id)]});
  };
  const ideaPlanCard=(context,workspaceId,plan,workspaceTitle=null)=>{
    const saved=Object.values(PLAN_STATE).includes(plan.state);
    const status=plan.state===PLAN_STATE.READY?'completed':saved&&plan.state!==PLAN_STATE.BLOCKED?'idle':'unconfirmed';
    const detailed=plan.profile==='detailed',prefix=detailed?'Подробный план':'Стандартный план';
    const suffix=workspaceTitle?' · '+workspaceTitle:'';
    const title=(prefix+suffix).slice(0,500);
    const titlePresentation={
      key:detailed?'cc.idea.generated.detailedPlan':'cc.idea.generated.standardPlan',
      source:prefix+'{suffix}',args:{suffix:title.slice(prefix.length)}
    };
    return card(context,'idea-architect','idea-plan',plan.plan_id,{...plan,status:plan.state,title},{status,titlePresentation,workspaceId,planId:plan.plan_id,planWorkspaceId:plan.plan_id,revision:savedRevision(plan),historyOnly:true,nativeTargets:[],controlUnavailable:'IDEA_PLAN_HISTORY_READONLY'});
  };
  providers['idea-architect']={detail:async(context,request)=>{
    invariant(['idea-workspace','idea-operation','plan-chain','idea-plan'].includes(request.nativeKind),'TARGET_MISMATCH','Unknown native Idea record kind.');
    const store=new IdeaArchitectStore({projectStore:context.canvasStoreRoot,projectId:context.projectId,deferLayoutRead:true}),workspaceId=request.nativeKind==='idea-workspace'?request.ownerId:request.workspaceId;
    invariant(typeof workspaceId==='string'&&(request.workspaceId===undefined||request.workspaceId===workspaceId),'TARGET_MISMATCH','Exact native Idea workspace is required.');
    const workspace=await store.readWorkspaceMetadataReadonly(workspaceId,{signal:request.signal});if(!workspace)return null;
    if(request.nativeKind==='idea-workspace')return card(context,'idea-architect','idea-workspace',workspaceId,workspace.metadata,{workspaceId,revision:savedRevision(workspace.metadata),nativeTargets:[target(context.projectId,'idea-architect',workspaceId)]});
    if(request.nativeKind==='idea-plan'){invariant(request.operationId===undefined&&(request.planId===undefined||request.planId===request.ownerId)&&(request.planWorkspaceId===undefined||request.planWorkspaceId===request.ownerId)&&workspace.metadata.plan_workspace_ids?.includes(request.ownerId),'TARGET_MISMATCH','Standalone plan differs from its exact native workspace membership.');const plan=await store.readPlanMetadataReadonly(workspaceId,request.ownerId,{signal:request.signal});if(!plan)return null;const latest=await store.readWorkspaceMetadataReadonly(workspaceId,{signal:request.signal});invariant(JSON.stringify(latest)===JSON.stringify(workspace),'CENTER_READ_CHANGED','Native plan parent changed.');return ideaPlanCard(context,workspaceId,plan.metadata,workspace.metadata.title);}
    const operation=await store.readOperationReadonly(workspaceId,request.ownerId,{signal:request.signal});if(!operation)return null;
    invariant((operation.operation_kind==='PLAN_CHAIN')===(request.nativeKind==='plan-chain')&&(request.operationId===undefined||request.operationId===operation.operation_id)&&(request.planId===undefined||request.planId===operation.plan_workspace_id)&&(request.planWorkspaceId===undefined||request.planWorkspaceId===operation.plan_workspace_id),'TARGET_MISMATCH','Native Idea operation/plan identity differs.');
    const plan=operation.plan_workspace_id?await store.readPlanMetadataReadonly(workspaceId,operation.plan_workspace_id,{signal:request.signal}):null;
    return {...ideaOperationCard(context,workspaceId,operation,workspace.metadata.title),revision:savedRevision([workspace.metadata,operation,plan?.metadata??null]),...(operation.operation_kind==='PLAN_CHAIN'&&!plan?{resumeUnavailable:'IDEA_PLAN_METADATA_UNAVAILABLE',coverage:{complete:false,issues:[{code:'IDEA_PLAN_METADATA_UNAVAILABLE'}]}}:{})};
  },section:(context,target)=>readIdeaSection({store:new IdeaArchitectStore({projectStore:context.canvasStoreRoot,projectId:context.projectId,deferLayoutRead:true}),context,target,registry:threadRegistry,outboxReadonly,journal:workJournalStore}),list:async(context,options)=>{
    const store=new IdeaArchitectStore({projectStore:context.canvasStoreRoot,projectId:context.projectId,deferLayoutRead:true});
    const operationCard=(workspaceId,operation,workspaceTitle=null)=>ideaOperationCard(context,workspaceId,operation,workspaceTitle);
    if(options.scopeRef){if(options.scopeRef.kind==='plans'){invariant(Object.keys(options.scopeRef).length===2&&typeof options.scopeRef.workspaceId==='string','TARGET_MISMATCH','Invalid native plan history scope.');const w=await store.readWorkspaceMetadataReadonly(options.scopeRef.workspaceId,{signal:options.signal});return mapped(await store.listPlansReadonly(options.scopeRef.workspaceId,options),plan=>ideaPlanCard(context,options.scopeRef.workspaceId,plan.metadata,w?.metadata.title));}invariant(Object.keys(options.scopeRef).length===1&&typeof options.scopeRef.workspaceId==='string','TARGET_MISMATCH','Invalid native Idea history scope.');const workspace=await store.readWorkspaceMetadataReadonly(options.scopeRef.workspaceId,{signal:options.signal});return mapped(await store.listOperationsReadonly(options.scopeRef.workspaceId,options),operation=>operationCard(options.scopeRef.workspaceId,operation,workspace?.metadata.title));}
    const page=await store.listWorkspacesReadonly(options),records=[],sources=[];let workspaceCount=0;
    for(const row of page.records){if(records.length>=100)break;workspaceCount++;let metadata=null;try{metadata=(await store.readWorkspaceMetadataReadonly(row.idea_workspace_id,{signal:options.signal,maxBytes:64*1024}))?.metadata??null;invariant(metadata,'CENTER_DETAIL_UNAVAILABLE','Idea overview metadata is absent.');}catch(error){if(options.signal?.aborted)throw error;sources.push({workspaceId:row.idea_workspace_id,kind:'summary',complete:false,code:'CENTER_IDEA_SUMMARY_UNAVAILABLE'});}const revision=metadata?savedRevision(metadata):null;records.push(card(context,'idea-architect','idea-workspace',row.idea_workspace_id,metadata??row,{workspaceId:row.idea_workspace_id,revision,...(metadata?{overviewBrief:{binding:{projectId:context.projectId,ownerType:'idea-architect',nativeKind:'idea-workspace',ownerId:row.idea_workspace_id,revision},operationKind:'idea-workspace',subject:savedBriefText(metadata.subject?.title,240),stage:metadata.current_stage??null,savedOnly:true,partial:!metadata.subject?.title}}:{summaryUnavailable:true}),nativeTargets:[target(context.projectId,'idea-architect',row.idea_workspace_id)]}));
      if(records.length===100){sources.push({workspaceId:row.idea_workspace_id,complete:false,code:'CENTER_IDEA_PAGE_LIMIT'});break;}
      try{const plans=await store.listPlansReadonly(row.idea_workspace_id,{...options,afterId:null,limit:Math.min(30,100-records.length)});sources.push({workspaceId:row.idea_workspace_id,kind:'plans',...plans.coverage,complete:plans.coverage.complete&&plans.nextCursor===null,nextCursor:plans.nextCursor,scopeRef:{workspaceId:row.idea_workspace_id,kind:'plans'}});records.push(...plans.records.map(plan=>ideaPlanCard(context,row.idea_workspace_id,plan.metadata,row.title)));}catch(error){if(options.signal?.aborted||error.code==='CENTER_READ_LIMIT')throw error;sources.push({workspaceId:row.idea_workspace_id,kind:'plans',complete:false,code:'CENTER_IDEA_PLANS_UNAVAILABLE'});}
      if(records.length>=100)break;
      try{const operations=await store.listOperationsReadonly(row.idea_workspace_id,{...options,afterId:null,limit:100-records.length});sources.push({workspaceId:row.idea_workspace_id,...operations.coverage,nextCursor:operations.nextCursor});
        records.push(...operations.records.map(operation=>operationCard(row.idea_workspace_id,operation,row.title)));
      }catch(error){if(options.signal?.aborted)throw error;sources.push({workspaceId:row.idea_workspace_id,complete:false,code:'CENTER_IDEA_OPERATIONS_UNAVAILABLE'});}
      if(records.length>=100)break;
    }
    return {...page,records,coverage:{...page.coverage,complete:page.coverage.complete&&workspaceCount===page.records.length&&sources.every(source=>source.complete),workspacePageLimited:workspaceCount<page.records.length,sources}};
  }};
  providers['idea-architect'].terminalProof=async(context,request)=>{
    const queued=request.queueTarget,ref=queued?.nativeRef;
    invariant(request.nativeKind==='plan-chain'&&queued?.projectId===context.projectId&&queued.ownerType==='idea-architect'&&typeof queued.jobId==='string'&&Number.isSafeInteger(queued.attempt)&&queued.attempt>0&&Object.keys(ref||{}).length===3&&ref?.operationId===request.ownerId&&ref.workspaceId===request.workspaceId&&ref.planWorkspaceId===request.planId&&queued.ownerId==='plan:'+ref.planWorkspaceId,'TARGET_MISMATCH','Retained PLAN proof needs the exact operation/workspace/plan/attempt.');
    const store=new IdeaArchitectStore({projectStore:context.canvasStoreRoot,projectId:context.projectId,deferLayoutRead:true}),receipt=await new NativeInvocationReceiptStore({rootForProject:ownedRoot(context,store.paths.root)}).readReadonly(context.projectId,queued.jobId,{signal:request.signal});
    if(receipt){
      const documentRelative=typeof receipt.documentRoot==='string'?path.relative(physicalPath(store.paths.root),physicalPath(receipt.documentRoot)):null;
      invariant(receipt.operationId===ref.operationId&&receipt.invocationId===queued.jobId&&receipt.ownerId===queued.ownerId&&receipt.attempt===queued.attempt&&Object.keys(receipt.nativeRef||{}).length===3&&Object.entries(ref).every(([key,value])=>receipt.nativeRef[key]===value)&&physicalPath(receipt.sourceRoot)===physicalPath(context.sourceRoot)&&documentRelative&&!documentRelative.startsWith('..')&&!path.isAbsolute(documentRelative),'TARGET_MISMATCH','Retained PLAN receipt belongs to another native attempt.');
    }
    return terminalReceipt(context,receipt);
  };
  if(workflowStore){
    const managedCard=(context,row)=>{const fingerprint=row.runId?require('../continuous-workflow/runtime-contract').managedRunAdmissionFingerprint({projectId:context.projectId,sourceRoot:context.sourceRoot,taskId:row.taskId,runId:row.runId}):null;return card(context,'smart-memory','managed-task',row.taskId,row,{taskId:row.taskId,runId:row.runId,taskRevision:row.taskRevision,coverage:row.coverage,...(fingerprint?{nativeAdmissionFingerprint:fingerprint,nativeTargets:[{...target(context.projectId,'smart-memory',row.taskId),commandFingerprint:fingerprint}]}:{})});};
    providers['smart-memory']={section:(context,target)=>readManagedSection({store:workflowStore,context,target,usageForContext,registry:threadRegistry,managedLiveReadonly}),list:async(context,options)=>mapped(await workflowStore.listTasksReadonly(context.sourceRoot,options),row=>managedCard(context,row)),detail:async(context,request)=>{
      invariant(request.nativeKind==='managed-task'&&request.ownerId===(request.taskId??request.ownerId)&&(request.runId===undefined||typeof request.runId==='string'&&request.runId),'TARGET_MISMATCH','Exact native Managed task/run required.');
      const snapshot=await workflowStore.getTaskReadonly(context.sourceRoot,request.ownerId,{signal:request.signal,...(request.runId===undefined?{}:{runId:request.runId})});if(!snapshot)return null;const {task,state}=snapshot;
      invariant(task.projectId===context.projectId&&(request.runId===undefined||task.runIds.includes(request.runId)),'TARGET_MISMATCH','Native Managed project/run membership differs.');
      return managedCard(context,{taskId:task.taskId,title:task.title,runId:snapshot.selectedRunId,taskRevision:task.revision,revision:state?.revision??null,phase:state?.phase??null,runStatus:state?.runStatus??null,createdAt:task.createdAt,updatedAt:state?.updatedAt??task.updatedAt,coverage:snapshot.coverage});
    }};
  }
  const checkCard=(context,row)=>{const result=row.resultSummary??row.result;return card(context,'project-check','check-session',row.sessionId,row,{sessionId:row.sessionId,mode:row.mode,phase:row.phase,recordedCheckOutcome:{status:typeof (result?.status??row.resultStatus)==='string'?(result?.status??row.resultStatus):null,...Object.fromEntries(['activeFindings','incompleteCriteria','gaps','unverifiedSteps'].map(key=>[key,Number.isSafeInteger(result?.[key])&&result[key]>=0?result[key]:null]))}});};
  providers['project-check']={
    terminalProof:async(context,request)=>{const ref=request.queueTarget.nativeRef;invariant(ref.sessionId===request.ownerId,'TARGET_MISMATCH','Retained check cycle belongs to another session.');return terminalReceipt(context,await checksOwner(context).readCycleReceiptReadonly(context.sourceRoot,ref.sessionId,ref.operationId,{projectId:context.projectId,signal:request.signal}));},
    detail:async(context,target)=>{invariant(target.nativeKind==='check-session'&&(target.sessionId===undefined||target.sessionId===target.ownerId),'TARGET_MISMATCH','Exact native check session is required.');const value=await checksOwner(context).getReadonly(context.sourceRoot,target.ownerId,{projectId:context.projectId,signal:target.signal});return value?checkCard(context,value):null;},
    section:(context,target)=>readCheckSessionSection({store:checksOwner(context),journal:workJournalStore,context,target}),list:async(context,options)=>mapped(await checksOwner(context).listReadonly(context.sourceRoot,{...options,projectId:context.projectId}),row=>checkCard(context,row))};
  const autotestCard=(context,row,historical=false)=>{const attemptId=row.attemptId??row.queueAttemptId;return card(context,'project-autotests','autotest-run',row.runId,row,{runId:row.runId,...(attemptId?{attemptId,nativeTargets:[{...target(context.projectId,'project-autotests',row.runId),nativeRef:{runId:row.runId,operationId:attemptId}}]}:{}),currentPath:row.currentPath??null,recordedTestOutcome:{failedFiles:Number.isSafeInteger(row.summary?.failed)&&row.summary.failed>=0?row.summary.failed:null,errorFiles:Number.isSafeInteger(row.summary?.error)&&row.summary.error>=0?row.summary.error:null,partial:typeof row.summary?.partial==='boolean'?row.summary.partial:null,stale:typeof row.summary?.staleResult==='boolean'?row.summary.staleResult:null},...(historical?{historical:true,nativeTargets:[]}: {})});};
  const autotestHistoryCard=(context,row)=>card(context,'project-autotests','autotest-role-history','role-history',{...row,title:'Беседы ролей Автотестов',status:'unknown'},{nativeTargets:[],status:'ready-unread',historyScope:'project-role-history',contentValidated:false,titlePresentation:{key:'cc.autotestCenter.roleHistoryTitle',source:'Беседы ролей Автотестов'}});
  providers['project-autotests']={
    terminalProof:async(context,request)=>{const ref=request.queueTarget.nativeRef;invariant(ref.runId===request.ownerId,'TARGET_MISMATCH','Retained autotest cycle belongs to another run.');const value=await autoOwner(context).attemptReadonly(context.projectId,ref.runId,ref.operationId,{signal:request.signal});if(value)invariant(physicalPath(value.acceptedCodeRoot)===physicalPath(context.workingRoot||context.sourceRoot),'TARGET_MISMATCH','Retained autotest source changed.');return value?.queueEffectStopped===true&&['COMPLETED','CANCELED','ERROR'].includes(value.status)?{source:'native-autotest-attempt',projectId:context.projectId,runId:value.runId,attemptId:value.queueAttemptId,state:value.status,effectStopped:true}:null;},
    detail:async(context,target)=>{if(target.nativeKind==='autotest-role-history'){invariant(target.ownerId==='role-history'&&target.runId===undefined&&target.attemptId===undefined,'TARGET_MISMATCH','Exact role history is required.');const value=await autoOwner(context).conversationSummaryReadonly(context.projectId,{signal:target.signal});return value?autotestHistoryCard(context,value):null;}invariant(target.nativeKind==='autotest-run'&&(target.runId===undefined||target.runId===target.ownerId),'TARGET_MISMATCH','Exact native autotest run is required.');const owner=autoOwner(context),current=await owner.runReadonly(context.projectId,target.ownerId,{signal:target.signal}),historical=target.attemptId!==undefined&&target.attemptId!==current?.queueAttemptId,value=historical?await owner.attemptReadonly(context.projectId,target.ownerId,target.attemptId,{signal:target.signal}):current;return value?autotestCard(context,value,historical):null;},
    section:(context,target)=>(target.nativeKind==='autotest-role-history'?readAutotestConversationSection:readAutotestRunSection)({store:autoOwner(context),context,target}),list:async(context,options)=>{
      const owner=autoOwner(context),first=options.afterId==null,history=first?await owner.conversationSummaryReadonly(context.projectId,{signal:options.signal}):null;
      const scope=savedRevision([context.projectId,context.sourceRoot,owner.paths(context.projectId).root]);let afterId=options.afterId??null;
      if(afterId&&typeof afterId==='object'){invariant(afterId.kind==='autotest-runs'&&afterId.scope===scope,'CENTER_READ_CHANGED','Native role history page belongs to another scope.');afterId=afterId.afterId;}
      const limit=options.limit??30;invariant(Number.isSafeInteger(limit)&&limit>0&&limit<=100,'CENTER_READ_LIMIT','Invalid native history page size.');
      if(history&&limit===1)return {records:[autotestHistoryCard(context,history)],nextCursor:{kind:'autotest-runs',scope,afterId:null},coverage:{complete:true}};
      const result=mapped(await owner.runsReadonly(context.projectId,{...options,afterId,limit:limit-(history?1:0)}),row=>autotestCard(context,row));return {...result,records:[...(history?[autotestHistoryCard(context,history)]:[]),...result.records],nextCursor:result.nextCursor===null?null:{kind:'autotest-runs',scope,afterId:result.nextCursor}};
    }};
  const optionalExecution=async(reader,projectId,options)=>{if(!reader)return null;try{return await reader(projectId,options);}catch(error){if(error.code==='PROJECT_NOT_OPEN')return null;throw error;}};
  const loggingCard=(context,row,execution=null)=>{
    const record=card(context,'project-logging','logging-operation',row.operationId,row,{operationId:row.operationId,stage:row.stage}),native=require('../project-logging/center-control'),subject={projectId:context.projectId,operationId:row.operationId,revision:row.revision},status=native.executionStatusReadonly(execution,subject);
    if(status){applyCycleStatus(record,status);record.revision=savedRevision([row.revision,execution.revision]);const hold=native.executionHoldReadonly(execution,subject,record.revision);if(hold)record.nativeExecutionHold=hold;}return record;
  };
  providers['project-logging']={detail:async(context,target)=>{invariant(target.nativeKind==='logging-operation'&&(target.operationId===undefined||target.operationId===target.ownerId),'TARGET_MISMATCH','Exact native logging operation is required.');const state=await loggingOwner(context).operationReadonly(context.projectId,target.ownerId,{signal:target.signal});return state?loggingCard(context,state,await optionalExecution(loggingExecutionReadonly,context.projectId,{signal:target.signal})):null;},section:(context,target)=>readLoggingSection({service:loggingOwner(context),context,target}),list:async(context,options)=>{const execution=await optionalExecution(loggingExecutionReadonly,context.projectId,{signal:options.signal});return mapped(await loggingOwner(context).operationsReadonly(context.projectId,options),row=>loggingCard(context,row,execution));}};
  providers['project-logging'].terminalProof=async(context,request)=>{const ref=request.queueTarget.nativeRef;invariant(ref.operationId===request.ownerId,'TARGET_MISMATCH','Retained logging invocation belongs to another operation.');const root=loggingOwner(context).paths(context.projectId).root,receipt=await new NativeInvocationReceiptStore({rootForProject:ownedRoot(context,root)}).readReadonly(context.projectId,ref.invocationId,{signal:request.signal});if(receipt)invariant(receipt.operationId===ref.operationId&&receipt.invocationId===ref.invocationId&&physicalPath(receipt.loggingRoot)===physicalPath(root),'TARGET_MISMATCH','Retained logging scope changed.');return terminalReceipt(context,receipt);};
  const testingOwner=async context=>testing||new ExperimentalTestingStore({rootForProject:ownedRoot(context,await testingRootForContext(context))});
  const testingCard=(context,row,state,receipt=null,execution=null)=>{
    const taskId=row.taskId??row.id,ref=execution?.context?.reference,exactExecution=!receipt&&execution?.taskId===taskId&&ref?.projectId===context.projectId&&ref.ownerType==='experimental-testing'&&ref.ownerId===taskId&&ref.nativeRef?.taskId===taskId&&ref.nativeRef.operationId===execution.operationId?ref:null;
    const nativeTargets=receipt?[{...target(context.projectId,'experimental-testing',receipt.ownerId),nativeRef:{operationId:receipt.operationId,taskId}}]:exactExecution?[{...target(context.projectId,'experimental-testing',exactExecution.ownerId),nativeRef:exactExecution.nativeRef}]:[target(context.projectId,'experimental-testing',taskId),target(context.projectId,'experimental-testing','advisor:'+taskId)];
    const executionStatus=execution?.status==='available'?require('../experimental-testing/center-control').executionStatusReadonly(execution,{projectId:context.projectId,taskId,operationId:receipt?.operationId||null}):null;
    const executionHold=executionStatus?require('../experimental-testing/center-control').executionHoldReadonly(execution,{projectId:context.projectId,taskId,operationId:receipt?.operationId||null}):null;
    const terminal=receipt&&['completed','cancelled','error'].includes(receipt.state),value=executionStatus?{...row,status:executionStatus}:terminal?{...row,status:receipt.effectStopped===true?receipt.state:'unconfirmed'}:row;
    return card(context,'experimental-testing','testing-task',taskId,value,{taskId,...(executionHold?{nativeExecutionHold:executionHold}:{}),...(receipt?{taskStatus:row.status??null}:{}),sourceRevision:state.revision,revision:savedRevision(executionStatus?[state.revision,row,receipt,execution.revision]:[state.revision,row,receipt]),overviewBrief:{binding:{projectId:context.projectId,ownerType:'experimental-testing',nativeKind:'testing-task',ownerId:taskId,revision:savedRevision(executionStatus?[state.revision,row,receipt,execution.revision]:[state.revision,row,receipt])},operationKind:'testing-task',state:(executionStatus||row.status)??null,savedOnly:true,partial:false},nativeTargets,...(receipt||exactExecution?{operationId:receipt?.operationId||execution.operationId,nativeInvocationOwnerId:receipt?.ownerId||exactExecution.ownerId,controlScope:'native-invocation'}:{controlUnavailable:'TESTING_SELECT_NATIVE_INVOCATION'})});
  };
  const preparationCard=(context,record,execution=null)=>{
    const {state,receipt,operationId}=record,matching=execution?.kind==='preparation'&&execution.operationId===operationId?execution:null;
    const status=matching?require('../experimental-testing/center-control').executionStatusReadonly(matching,{projectId:context.projectId,taskId:null,operationId}):null;
    const hold=preparationHoldReadonly(matching,{projectId:context.projectId,operationId}),revision=savedRevision([record.current,receipt,matching?.revision||null]);
    const raw=status||({accepted:'queued-resource',started:'running',checkpointed:'paused',completed:'completed',cancelled:'stopped',error:'error',unconfirmed:'unconfirmed'}[receipt.state]||'unconfirmed');
    return card(context,'experimental-testing','testing-preparation',operationId,{title:'Подготовка рабочей копии Полигона',status:raw,createdAt:receipt.acceptedAt,updatedAt:receipt.finishedAt||null},{titlePresentation:{key:'cc.testing.preparation.title',source:'Подготовка рабочей копии Полигона'},operationId,nativeInvocationOwnerId:receipt.ownerId,sourceRevision:state.revision,revision,nativeTargets:[{...target(context.projectId,'experimental-testing',receipt.ownerId),nativeRef:{operationId}}],...(hold?{nativeExecutionHold:hold}:{}),overviewBrief:{binding:{projectId:context.projectId,ownerType:'experimental-testing',nativeKind:'testing-preparation',ownerId:operationId,revision},operationKind:'testing-preparation',state:raw,purpose:'Изолированная рабочая копия; это не выполненный эксперимент.',savedOnly:true,partial:false}});
  };
  const testingTaskCard=async(context,owner,row,state,execution,signal)=>{
    const taskId=row.taskId??row.id,advisor=row.advisorStatus==='RUNNING'||row.status==='ADVISOR_RUNNING';
    if(!advisor&&(execution?.taskId===taskId||row.status!=='DISCUSSION'))return testingCard(context,row,state,null,execution);
    const operationId=advisor?(row.advisorRequest?.rootOperationId||row.advisorRequest?.operationId||row.lastAdvisorOperationId):row.lastAdvisorOperationId;
    if(!operationId)return testingCard(context,row,state,null,execution);
    try{const receipt=await readTestingInvocationReadonly({store:owner,context,target:{nativeKind:'testing-task',ownerId:taskId,taskId,operationId,signal}});return testingCard(context,row,state,receipt,execution);}
    catch(error){return {...testingCard(context,{...row,status:'unconfirmed'},state,null,null),operationId,controlUnavailable:'TESTING_INVOCATION_UNAVAILABLE',coverage:{complete:false,issues:[{code:error.code||'TESTING_INVOCATION_UNAVAILABLE'}]}};}
  };
  if(testing||testingRootForContext)providers['experimental-testing']={
    detail:async(context,request)=>{
      if(request.nativeKind==='testing-preparation'){
        invariant(request.ownerId===request.operationId&&request.taskId===undefined,'TARGET_MISMATCH','Exact preparation operation is required.');
        const owner=await testingOwner(context),execution=testingExecutionReadonly?await testingExecutionReadonly(context):null,record=await readPreparationReadonly({store:owner,context,operationId:request.operationId,execution,signal:request.signal});return record?preparationCard(context,record,execution):null;
      }
      invariant(request.nativeKind==='testing-task'&&(request.taskId===undefined||request.taskId===request.ownerId),'TARGET_MISMATCH','Exact native testing task is required.');
      const owner=await testingOwner(context),state=await owner.readReadonly(context.projectId,{signal:request.signal}),task=state?.tasks.find(row=>(row.taskId??row.id)===request.ownerId);if(!task)return null;
      const receipt=request.operationId!==undefined?await readTestingInvocationReadonly({store:owner,context,target:request}):null;const execution=testingExecutionReadonly?await testingExecutionReadonly(context):null;return testingCard(context,task,state,receipt,execution);
    },
    terminalProof:async(context,request)=>{
      if(request.nativeKind==='testing-preparation'){
        const ref=request.queueTarget.nativeRef;invariant(request.ownerId===request.operationId&&request.taskId===undefined&&Object.keys(ref).length===1&&ref.operationId===request.operationId,'TARGET_MISMATCH','Exact preparation queue reference is required.');
        const owner=await testingOwner(context),record=await readPreparationReadonly({store:owner,context,operationId:request.operationId,signal:request.signal});invariant(record&&record.receipt.ownerId===request.queueTarget.ownerId,'TARGET_MISMATCH','Preparation owner changed.');return terminalReceipt(context,record.receipt);
      }
      const ref=request.queueTarget.nativeRef;invariant(request.nativeKind==='testing-task'&&ref.taskId===request.ownerId&&ref.operationId===request.operationId,'TARGET_MISMATCH','Retained testing proof needs its exact task and operation.');
      const owner=await testingOwner(context),receipt=await readTestingInvocationReadonly({store:owner,context,target:request});invariant(receipt.ownerId===request.queueTarget.ownerId,'TARGET_MISMATCH','Retained testing owner changed.');return terminalReceipt(context,receipt);
    },
    section:async(context,request)=>{
      const store=await testingOwner(context);
      if(request.nativeKind==='testing-preparation'){
        invariant(request.ownerId===request.operationId&&request.taskId===undefined,'TARGET_MISMATCH','Exact preparation operation is required.');
        const record=await readPreparationReadonly({store,context,operationId:request.operationId,signal:request.signal});invariant(record,'TARGET_MISMATCH','Preparation is unavailable.');const receipt=record.receipt;
        const data={operationKind:'testing-preparation',operationId:record.operationId,purpose:'Подготовка изолированной рабочей копии проекта; не результат эксперимента.',purposePresentation:{key:'cc.testing.preparation.purpose',source:'Подготовка изолированной рабочей копии проекта; не результат эксперимента.'},state:receipt.state,effectStopped:receipt.effectStopped,pauseRequested:receipt.pauseRequested===true,progress:record.current?.progress||null,preparationStatus:record.current?.status||null,error:record.current?.error||null,modelRequired:false};
        invariant(['overview','work','settings','events','errors','chats','materials'].includes(request.section),'CENTER_SECTION_UNAVAILABLE','This preparation has no requested section.');
        return {projectId:context.projectId,ownerType:'experimental-testing',nativeKind:'testing-preparation',ownerId:record.operationId,operationId:record.operationId,nativeInvocationOwnerId:receipt.ownerId,section:request.section,data:['chats','materials'].includes(request.section)?{items:[],reason:'Подготовка копирует проект и не создаёт диалог или вложения задачи.',reasonPresentation:{key:'cc.testing.preparation.reason',source:'Подготовка копирует проект и не создаёт диалог или вложения задачи.'}}:data,sourceRevision:savedRevision([record.current,receipt]),coverage:{complete:true}};
      }
      return readTestingSection({store,context,target:request,datasets:new DatasetStore({store})});
    },
    list:async(context,options={})=>{
      const owner=await testingOwner(context),state=await owner.readReadonly(context.projectId,options);if(state===null)return {records:[],coverage:{complete:true,storeAbsent:true}};
      const execution=testingExecutionReadonly?await testingExecutionReadonly(context):null,issues=[];let preparation=null;
      try{preparation=await readPreparationReadonly({store:owner,context,state,execution,signal:options.signal});}catch(error){issues.push({code:error.code||'TESTING_PREPARATION_UNAVAILABLE'});}
      if(!preparation){const afterId=typeof options.afterId==='string'&&options.afterId.startsWith('task:')?options.afterId.slice(5):typeof options.afterId==='string'&&options.afterId.startsWith('preparation:')?null:options.afterId;const page=pageOf(state.tasks,row=>row?.taskId??row?.id,{...options,afterId:afterId??null}),records=await Promise.all(page.records.map(row=>testingTaskCard(context,owner,row,state,execution,options.signal)));return {...page,records,coverage:{complete:page.coverage.complete&&!issues.length,issues:[...page.coverage.issues,...issues]}};}
      const values=[{id:'preparation:'+preparation.operationId,preparation},...state.tasks.map(row=>{const id=row?.taskId??row?.id;return {id:typeof id==='string'&&id?'task:'+id:null,task:row};})],afterId=typeof options.afterId==='string'&&!/^(preparation|task):/.test(options.afterId)?'task:'+options.afterId:options.afterId;
      const page=pageOf(values,row=>row.id,{...options,afterId:afterId??null});
      return {...page,records:await Promise.all(page.records.map(row=>row.preparation?preparationCard(context,row.preparation,execution):testingTaskCard(context,owner,row.task,state,execution,options.signal)))};
    }
  };
  const cleanupCard=(context,state,execution=null)=>{const revision=savedRevision(state),counts=Object.fromEntries(['found','admitted','removed','returned','deferred','errors'].map(key=>[key,Number.isSafeInteger(state.summary?.[key])&&state.summary[key]>=0?state.summary[key]:null])),record=card(context,'project-cleanup','cleanup-session',state.sessionId,state,{sessionId:state.sessionId,stage:state.stage??null,revision,overviewBrief:{binding:{projectId:context.projectId,ownerType:'project-cleanup',nativeKind:'cleanup-session',ownerId:state.sessionId,revision},operationKind:'cleanup-session',counts,savedOnly:true,partial:Object.values(counts).some(value=>value===null)}}),native=require('../project-cleanup/center-control'),subject={projectId:context.projectId,sessionId:state.sessionId,operationId:state.queueInvocation?.operationId,revision:state.revision},status=native.executionStatusReadonly(execution,subject);if(status){applyCycleStatus(record,status);record.revision=savedRevision([revision,execution.revision]);const hold=native.executionHoldReadonly(execution,subject,record.revision);if(hold)record.nativeExecutionHold=hold;}return record;};
  providers['project-cleanup']={detail:async(context,target)=>{invariant(target.nativeKind==='cleanup-session'&&(target.sessionId===undefined||target.sessionId===target.ownerId),'TARGET_MISMATCH','Exact native cleanup session is required.');const state=await cleanupOwner(context).readStateReadonly(context.projectId,target.ownerId,{signal:target.signal});return state?cleanupCard(context,state,await optionalExecution(cleanupExecutionReadonly,context.projectId,{signal:target.signal})):null;},section:(context,target)=>readCleanupSection({store:cleanupOwner(context),context,target}),list:async(context,options)=>{
    const cleanup=cleanupOwner(context),index=await cleanup.overviewReadonly(context.projectId,options);if(index===null)return {records:[],coverage:{complete:true,storeAbsent:true}};
    const page=pageOf(index.sessions,row=>row.sessionId,options),records=[];
    const execution=await optionalExecution(cleanupExecutionReadonly,context.projectId,{signal:options.signal});
    for(const summary of page.records){options.signal?.throwIfAborted();try{const state=await cleanup.readStateReadonly(context.projectId,summary.sessionId,options);invariant(state,'CENTER_PROVIDER_INVALID','Indexed cleanup session is missing.');records.push(cleanupCard(context,state,execution));}catch(error){if(options.signal?.aborted)throw error;page.coverage.complete=false;page.coverage.issues.push({code:'CENTER_CLEANUP_SESSION_UNAVAILABLE'});}}
    return {...page,records};
  }};
  providers['project-cleanup'].terminalProof=async(context,request)=>{const ref=request.queueTarget.nativeRef;invariant(ref.sessionId===request.ownerId,'TARGET_MISMATCH','Retained cleanup cycle belongs to another session.');const owner=cleanupOwner(context),receipt=await new NativeInvocationReceiptStore({rootForProject:ownedRoot(context,owner.projectPaths(context.projectId).root)}).readReadonly(context.projectId,ref.operationId,{signal:request.signal});if(receipt)invariant(receipt.sessionId===ref.sessionId&&receipt.operationId===ref.operationId&&physicalPath(receipt.artifactRoot)===physicalPath(owner.sessionPaths(context.projectId,ref.sessionId).root),'TARGET_MISMATCH','Retained cleanup scope changed.');return terminalReceipt(context,receipt);};
  if(contentStoreForContext)providers['project-content']={detail:async(context,request)=>{
    const store=await contentStoreForContext(context),{task,operation,input}=await readContentSelectionReadonly({store,context,target:request}),executionChildren=await contentChildExecution(context,store,operation,request.signal);
    return card(context,'project-content','content-task',task.id,{...task,status:operation?.status??'idle'},{taskId:task.id,operationId:operation?.id??null,revision:savedRevision([task,operation,input]),executionChildCoverage:executionChildren.coverage,nativeTargets:[...(operation?[target(context.projectId,'project-content',operation.id)]:[]),...executionChildren.targets]});
  },section:async(context,target)=>{const store=await contentStoreForContext(context);return readContentSection({store,context,target,nativeMailbox,linkedExecutionReadonly:({operation})=>contentChildExecution(context,store,operation,target.signal),linkedWorkflowReadonly:projectWorkflowStore&&projectOwnerLayout&&queueSnapshotReadonly?({operation,handoff})=>require('../project-content/workflow-links').ContentWorkflowLinks.readReadonlyLinkedRun({context,store,operation,handoff,reader:new ProjectWorkflowReadonlyReader({store:projectWorkflowStore,layout:projectOwnerLayout}),queueSnapshot:queueSnapshotReadonly(),signal:target.signal}):null});},list:async(context,options)=>{
    const store=await contentStoreForContext(context);
    if((await store.presenceReadonly(context.projectId,options)).storeAbsent)return {records:[],coverage:{complete:true,storeAbsent:true}};
    const page=await store.listReadonly(context.projectId,'tasks',{...options,limit:Math.min(options.limit??30,5)}),records=[];
    for(const task of page.records){options.signal?.throwIfAborted();let operation=null;
      try{if(task.currentOperationRef){operation=await store.readReadonly(context.projectId,'operations',task.currentOperationRef,options);invariant(operation?.taskId===task.id,'CENTER_PROVIDER_INVALID','Content task operation belongs to another task.');}}
      catch(error){if(options.signal?.aborted)throw error;page.coverage.complete=false;page.coverage.issues.push({code:'CENTER_CONTENT_OPERATION_UNAVAILABLE'});}
      let summary=null;try{if(!task.currentOperationRef||operation)summary=await readContentOverviewBriefReadonly({store,context,task,operation,signal:options.signal});}catch(error){if(options.signal?.aborted)throw error;page.coverage.complete=false;page.coverage.issues.push({code:'CENTER_CONTENT_SUMMARY_UNAVAILABLE'});}
      records.push(card(context,'project-content','content-task',task.id,{...task,status:operation?.status??'idle'},{taskId:task.id,operationId:operation?.id??null,...(summary?{revision:summary.revision,overviewBrief:summary.brief}:{summaryUnavailable:true}),
        nativeTargets:operation?[target(context.projectId,'project-content',operation.id)]:[],...(task.currentOperationRef&&!operation?{status:'unconfirmed',coverage:{operationUnavailable:true}}:{})}));
    }
    return {...page,records};
  }};
  if(threadRegistry)providers['ordinary-chat']={detail:async(context,request)=>{
    invariant(request.nativeKind==='ordinary-thread'&&(request.threadId===undefined||request.threadId===request.ownerId),'TARGET_MISMATCH','Exact ordinary thread identity is required.');
    const {bucket,coverage}=await threadRegistry.readBucketReadonly(context.sourceRoot,{signal:request.signal});
    if(!bucket?.threadIds.includes(request.ownerId))return null;
    const titles=await threadRegistry.readOrdinarySummariesReadonly(context.sourceRoot,{threadIds:[request.ownerId],expectedBucketRevision:savedRevision(bucket),signal:request.signal});
    const summary=titles.summaries[request.ownerId];
    return card(context,'ordinary-chat','ordinary-thread',request.ownerId,{status:'idle',title:summary?.title??null},{threadId:request.ownerId,titleSource:summary?.source??null,titleRecordedAt:summary?.titleRecordedAt??null,titleUnavailable:!summary,coverage:{complete:coverage.complete&&titles.coverage.complete,issues:[...(coverage.issues||[]),...(titles.coverage.issues||[])]}});
  },section:(context,target)=>readOrdinaryThreadSection({registry:threadRegistry,context,target,usageForContext,outboxReadonly,futureSettingsReadonly:ordinaryFutureSettingsReadonly,journalReadonly:ordinaryJournalReadonly||((captured,threadId,options)=>new (require('../codex/chat-recovery-journal').ChatRecoveryJournal)({directoryForProject:()=>captured.paths.chats}).readReadonly(captured.sourceRoot,threadId,options))}),list:async(context,options)=>{
    const {bucket,coverage}=await threadRegistry.readBucketReadonly(context.sourceRoot,options);if(!bucket)return {records:[],coverage};
    const page=pageOf(bucket.threadIds,id=>id,options);
    const titles=typeof threadRegistry.readOrdinarySummariesReadonly==='function'?await threadRegistry.readOrdinarySummariesReadonly(context.sourceRoot,{threadIds:page.records,expectedBucketRevision:savedRevision(bucket),signal:options.signal}):{summaries:{},coverage:{complete:false,issues:[{code:'THREAD_SUMMARY_HEADER_UNAVAILABLE'}]}};
    return {...page,coverage:{...coverage,complete:coverage.complete&&page.coverage.complete&&titles.coverage.complete,issues:[...(coverage.issues||[]),...page.coverage.issues,...titles.coverage.issues]},records:page.records.map(threadId=>card(context,'ordinary-chat','ordinary-thread',threadId,{status:'idle',title:titles.summaries[threadId]?.title??null},{threadId,titleSource:titles.summaries[threadId]?.source??null,titleRecordedAt:titles.summaries[threadId]?.titleRecordedAt??null,titleUnavailable:!titles.summaries[threadId]}))};
  }};
  const codeMapOperations=context=>new OperationStateStore({directoryForProject:root=>{invariant(root===context.sourceRoot,'TARGET_MISMATCH','Native operation source changed.');return context.paths.operations;}});
  const codeMapOutcome=job=>({itemErrorCount:Array.isArray(job.metrics?.errors)?job.metrics.errors.length:null});
  const codeMapReferences=(context,row)=>row.operationId&&row.attemptId?{operationId:row.operationId,attemptId:row.attemptId,nativeTargets:[{...target(context.projectId,'auxiliary',row.id),commandFingerprint:descriptionInvocationFingerprint(context.sourceRoot,{operationId:row.operationId,attemptId:row.attemptId,jobId:row.id,jobType:row.mode==='code'?'code-map-code-description':'code-map-description'})}]}:{nativeTargets:[],controlUnavailable:'CODE_MAP_OPERATION_REF_UNAVAILABLE'};
  if(codeMapService)providers['code-map']={detail:async(context,request)=>{
    const value=await readCodeMapSection({service:codeMapService,operations:codeMapOperations(context),context,target:{...request,section:'overview'}}),job=value.data.job,historical=request.nativeKind==='code-map-operation',status=historical?(job.result==='success'?'completed':job.result==='stopped'?'stopped':job.result==='error'?'error':'unconfirmed'):job.status;
    return card(context,'code-map',request.nativeKind,request.ownerId,{...job,status},{jobId:value.jobId,recordedDescriptionOutcome:codeMapOutcome(job),...(value.operationId?{operationId:value.operationId,attemptId:value.attemptId}:{}),revision:value.sourceRevision,nativeTargets:value.nativeAdmissionFingerprint?[{...target(context.projectId,'auxiliary',value.jobId),commandFingerprint:value.nativeAdmissionFingerprint}]:[],...(!value.nativeAdmissionFingerprint?{controlUnavailable:'CODE_MAP_OPERATION_REF_UNAVAILABLE'}:{})});
  },section:(context,target)=>readCodeMapSection({service:codeMapService,operations:codeMapOperations(context),context,target}),list:async(context,options)=>{
    const operations=codeMapOperations(context);
    const history=await operations.listReadonly(context.sourceRoot,{...options,afterId:options.scopeRef?.kind==='activity'?options.afterId:null,owner:'auxiliary-llm'}),historyCards=history.records.filter(row=>['code-map-description','code-map-code-description'].includes(row.ownerRef.jobType)).map(row=>card(context,'code-map','code-map-operation',row.operationId,{status:row.result==='success'?'completed':row.result==='stopped'?'stopped':row.result==='error'?'error':'unconfirmed',createdAt:row.createdAt,updatedAt:row.updatedAt},{operationId:row.operationId,jobId:row.ownerRef.jobId,attemptId:row.attemptId,nativeTargets:[{...target(context.projectId,'auxiliary',row.ownerRef.jobId),commandFingerprint:descriptionInvocationFingerprint(context.sourceRoot,{operationId:row.operationId,attemptId:row.attemptId,jobId:row.ownerRef.jobId,jobType:row.ownerRef.jobType})}]}));
    if(options.scopeRef?.kind==='activity')return {...history,records:historyCards};
    const current=mapped(await codeMapService.descriptionJobsReadonly(context.sourceRoot,options),row=>{const revision=savedRevision(row),scope=row.scope&&['project','folder','file'].includes(row.scope.kind)?{kind:row.scope.kind,path:savedBriefText(row.scope.path,240)}:null;return card(context,'code-map','code-map-description',row.id,row,{jobId:row.id,scope:row.scope,revision,attemptId:row.attemptId??null,recordedDescriptionOutcome:codeMapOutcome(row),...codeMapReferences(context,row),overviewBrief:{binding:{projectId:context.projectId,ownerType:'code-map',nativeKind:'code-map-description',ownerId:row.id,revision,...(row.attemptId?{attemptId:row.attemptId}:{})},operationKind:'code-map-description',mode:typeof row.mode==='string'?row.mode:null,scope,savedOnly:true,partial:!scope||scope.kind!=='project'&&!scope.path?.text}});});
    return {...current,records:[...current.records,...historyCards.filter(record=>!current.records.some(row=>row.jobId===record.jobId))],coverage:{complete:current.coverage.complete&&history.coverage.complete,sources:[{kind:'descriptions',...current.coverage,nextCursor:current.nextCursor},{kind:'activity',...history.coverage,nextCursor:history.nextCursor}]}};
  }};
  const authoredCard=(context,session)=>card(context,'implementation-map','authored-map-session',session.sessionId,session,{sessionId:session.sessionId,revision:savedRevision(session),overviewBrief:{binding:{projectId:context.projectId,ownerType:'implementation-map',nativeKind:'authored-map-session',ownerId:session.sessionId,revision:savedRevision(session)},operationKind:'authored-map',command:typeof session.command==='string'?session.command:null,selectedCount:Array.isArray(session.selectedIds)?session.selectedIds.length:null,assignment:null,work:['RUNNING','WAITING','PAUSED'].includes(session.status)&&require('../implementation-map/authored-settings').ROLES.includes(session.progress?.role)?[{role:session.progress.role,status:'saved',text:savedBriefText(session.progress.title,240),subjectCurrent:true}]:[],savedOnly:true,partial:false},...(session.status==='SUCCEEDED'?{status:'completed'}:{}),nativeTargets:[target(context.projectId,'implementation-map','implementation-map:'+session.sessionId)]});
  const legacyMapCard=(context,row)=>{const rawStatus=row.payload.error?'FAILED':row.payload.result?.status??'unknown',status=row.payload.error?'error':['CURRENT','CURRENT_WITH_ATTENTION','MISSING_CHECKED_NOT_FULLY_VERIFIED'].includes(rawStatus)?'completed':'unconfirmed';return card(context,'implementation-map','legacy-map-session',row.sessionId,{status:rawStatus,createdAt:row.payload.startedAt,updatedAt:row.payload.finishedAt},{status,sessionId:row.sessionId,nativeTargets:[]});};
  providers['implementation-map']={detail:async(context,request)=>{
    invariant(request.sessionId===undefined||request.sessionId===request.ownerId,'TARGET_MISMATCH','Exact native code capsule session is required.');
    if(request.nativeKind==='legacy-map-session'){
      const history=await new HistoryStore({projectId:context.projectId,storeRoot:path.join(context.canvasStoreRoot,'implementation-map','history')}).read({signal:request.signal}),row=history.find(row=>row.sessionId===request.ownerId);
      return row?legacyMapCard(context,row):null;
    }
    invariant(request.nativeKind==='authored-map-session','TARGET_MISMATCH','Native code capsule kind is required.');
    const session=await AuthoredMapJob.readReadonly({projectId:context.projectId,storeRoot:context.canvasStoreRoot,signal:request.signal});
    return session?.sessionId===request.ownerId?authoredCard(context,session):null;
  },section:(context,target)=>readImplementationMapSection({context,target}),list:async(context,options)=>{
    const issues=[];let session=null,history=[];
    try{session=await AuthoredMapJob.readReadonly({projectId:context.projectId,storeRoot:context.canvasStoreRoot,...options});}catch(error){if(options.signal?.aborted)throw error;issues.push({code:'CENTER_AUTHORED_MAP_UNAVAILABLE'});}
    try{history=await new HistoryStore({projectId:context.projectId,storeRoot:path.join(context.canvasStoreRoot,'implementation-map','history')}).read({signal:options.signal});}catch(error){if(options.signal?.aborted)throw error;issues.push({code:'CENTER_MAP_HISTORY_UNAVAILABLE'});}
    const page=pageOf(history,row=>row.sessionId,options);
    const records=page.records.map(row=>legacyMapCard(context,row));
    if(session)records.push(authoredCard(context,session));
    return {...page,records,coverage:{...page.coverage,complete:page.coverage.complete&&!issues.length,issues:[...page.coverage.issues,...issues],history:'retained-native',durableOnly:true}};
  }};
  if(projectWorkflowStore&&projectOwnerLayout)providers['project-workflow']={assertControlBinding:(context,request)=>{invariant(projectOwnerLayout.ownedProjectIdsReadonly(context.projectId,{ownerRoot:context.canvasStoreRoot}).includes(request.nativeProjectId),'TARGET_MISMATCH','Native Workflow command no longer belongs to this captured catalog owner.');},detail:async(context,request)=>{
    invariant(request.nativeKind==='workflow-task'&&typeof request.nativeProjectId==='string'&&(request.taskId===undefined||request.taskId===request.ownerId),'TARGET_MISMATCH','Exact native Workflow task is required.');
    const snapshot=await new ProjectWorkflowReadonlyReader({store:projectWorkflowStore,layout:projectOwnerLayout}).task(context,request.nativeProjectId,request.ownerId,{runId:request.runId,signal:request.signal,eventTail:0}),{task,run}=snapshot;
    return card(context,'project-workflow','workflow-task',task.taskId,{...task,status:run?.status??'idle'},{nativeProjectId:request.nativeProjectId,taskId:task.taskId,runId:run?.runId??null,incident:incidentBrief(run),...(task.recordStatus==='ACTIVE'&&run?.status==='WAITING'&&run.pendingQuestion?{questionTarget:{taskRevision:task.transferRevision,runRevision:run.stateRevision,questionId:run.pendingQuestion.questionId,questionRevision:run.pendingQuestion.revision}}:{}),...(task.recordStatus==='ACTIVE'&&run?.status==='WAITING'&&run.stage==='VERIFICATION_PLAN_CHECKS'&&run.userAcceptance?.activeAcceptanceId?{acceptanceTarget:{taskRevision:task.transferRevision,runRevision:run.stateRevision,acceptanceId:run.userAcceptance.activeAcceptanceId,candidateRevision:run.candidateRef.revision}}:{}),recordStatus:task.recordStatus,lifecycleTarget:{taskRevision:task.transferRevision,lifecycleRevision:task.lifecycleRevision??0,taskGeneration:task.currentTaskGeneration,runRevision:run?.stateRevision??null,selectedRunId:task.selectedRunId??null,recordStatus:task.recordStatus,terminal:Boolean(run&&['STOPPED','COMPLETED'].includes(run.status)&&!run.activeWorkItemIds.length&&!run.mutationLease),runIds:[...task.runIds]},taskGeneration:task.currentTaskGeneration,revision:savedRevision(snapshot.sourceRevision),parentControlled:run?.executionParent!==undefined,nativeTargets:run?[target(request.nativeProjectId,'project-workflow',run.runId)]:[],coverage:snapshot.coverage});
  },section:async(context,request)=>{
    invariant(request.nativeKind==='workflow-task'&&typeof request.nativeProjectId==='string'&&(request.taskId===undefined||request.taskId===request.ownerId),'TARGET_MISMATCH','Exact native Workflow task identity is required.');
    return new ProjectWorkflowReadonlyReader({store:projectWorkflowStore,layout:projectOwnerLayout,prompts:projectPromptStore,conversations:projectConversationStore,journal:workJournalStore,receipts:projectTurnReceipts,usageForContext}).section(context,request.nativeProjectId,request.ownerId,request);
  },list:async(context,options)=>{
    const ids=projectOwnerLayout.ownedProjectIdsReadonly(context.projectId,{ownerRoot:context.canvasStoreRoot}),records=[],sources=[],projectBindings=[];
    const cursor=options.afterId??null;
    invariant(cursor===null||typeof cursor==='object'&&ids.includes(cursor.nativeProjectId)&&(cursor.afterId===null||typeof cursor.afterId==='string'),'CENTER_PROVIDER_INVALID','Workflow inventory cursor is unavailable.');
    const start=cursor===null?0:ids.indexOf(cursor.nativeProjectId);
    let nextCursor=null,visited=start;
    for(const nativeProjectId of ids.slice(start,start+30)){
      options.signal?.throwIfAborted();
      if(records.length>=options.limit){nextCursor={nativeProjectId,afterId:null};break;}
      visited++;projectBindings.push({projectId:context.projectId,nativeProjectId});
      try{const page=await projectWorkflowStore.listTasksReadonly(nativeProjectId,{...options,includeTombstoned:true,afterId:cursor?.nativeProjectId===nativeProjectId?cursor.afterId:null,limit:options.limit-records.length});sources.push({nativeProjectId,...page.coverage});
        for(const row of page.records){
          let workContext=null;
          try{const summary=await new ProjectWorkflowReadonlyReader({store:projectWorkflowStore,layout:projectOwnerLayout}).summary(context,nativeProjectId,row.taskId,{runId:row.selectedRunId??null,signal:options.signal});invariant(summary.sourceRevision.taskRecordRevision===savedRevision(row),'CENTER_READ_CHANGED','Overview task changed after inventory capture.');workContext=summary;}
          catch(error){if(options.signal?.aborted)throw error;sources.push({nativeProjectId,complete:false,code:'CENTER_WORKFLOW_SUMMARY_UNAVAILABLE'});}
          records.push(card(context,'project-workflow','workflow-task',row.taskId,{...row,status:row.selectedRunId?(workContext?.coverage.complete===true?workContext.status:'unknown'):'idle'},{nativeProjectId,taskId:row.taskId,runId:row.selectedRunId??null,recordStatus:row.recordStatus,taskRevision:row.transferRevision,lifecycleRevision:row.lifecycleRevision??0,nativeDraft:row.recordStatus==='ACTIVE'&&!row.selectedRunId&&row.runIds.length===0&&Boolean(row.currentTaskDraftRef),taskGeneration:row.currentTaskGeneration,workContext,
            nativeTargets:row.runIds.map(runId=>target(nativeProjectId,'project-workflow',runId)),coverage:{runStateLoaded:false,summaryAvailable:workContext!==null}}));
        }
        if(page.nextCursor){nextCursor={nativeProjectId,afterId:page.nextCursor};break;}
      }catch(error){if(options.signal?.aborted)throw error;sources.push({nativeProjectId,complete:false,code:'CENTER_WORKFLOW_TASKS_UNAVAILABLE'});}
    }
    // Empty variants also consume a page. Continue the outer inventory even
    // when none of its first thirty owners contains a task.
    if(!nextCursor&&visited<ids.length)nextCursor={nativeProjectId:ids[visited],afterId:null};
    invariant(JSON.stringify(ids)===JSON.stringify(projectOwnerLayout.ownedProjectIdsReadonly(context.projectId,{ownerRoot:context.canvasStoreRoot})),'TARGET_MISMATCH','Native Workflow owner bindings changed during read.');
    return {records,nextCursor,projectBindings,coverage:{complete:sources.every(source=>source.complete),hasMore:nextCursor!==null,variantsVisited:visited-start,sources}};
  }};
  return providers;
}

module.exports={createNativeControlCenterProviders};

