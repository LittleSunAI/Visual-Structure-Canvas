"use strict";

const crypto=require("crypto");
const {AsyncLocalStorage}=require("node:async_hooks");
const {getProjectPrompt,selectPlanPrompt,applyVerificationPlanContract}=require("./project-prompt-registry");

function schedulerError(message,code="PROJECT_SCHEDULER_INVALID"){const error=new Error(message);error.code=code;return error;}

const CAPACITY_ERROR_CODES=new Set([
  "usage_limit_exceeded","rate_limit_exceeded","insufficient_quota",
  "quota_exceeded","resource_exhausted",
  "capacity_exceeded","model_capacity_exceeded","too_many_requests",
  "server_overloaded"
]);
const TRANSIENT_TRANSPORT_ERROR_CODES=new Set(["rpc_timeout","etimedout","econnreset","connection_reset","connection_closed","transport_closed","account_switch_interrupted"]);
const SPECIFICATION_PREPARATION_PURPOSES=new Set(["AUTHOR","CHECK","ANALYZE","EDIT","SET_CHECK"]);

function errorCodes(error){
  const codes=new Set();
  for(let current=error,depth=0;current&&depth<6;current=current.cause,depth++){
    for(const value of [current.code,current.type,current.error?.code,current.error?.type,current.data?.code,current.data?.error?.code])if(value)codes.add(String(value).toLowerCase());
  }
  return codes;
}

function isCapacityError(error){return [...errorCodes(error)].some(code=>CAPACITY_ERROR_CODES.has(code));}
function isTransientTransportError(error){return [...errorCodes(error)].some(code=>TRANSIENT_TRANSPORT_ERROR_CODES.has(code));}

function screenshotPolicy(snapshot,item){if(!item||item.specificationContext||snapshot.screenshotMode==="off"||!["CHECK","FIX"].includes(item.kind)||!(item.role==="stepVerifier"||String(item.role||"").startsWith("final")))return null;if(snapshot.screenshotMode==="relevant"&&item.role!=="finalUiQuality")return null;return {mode:snapshot.screenshotMode,instructions:snapshot.screenshotInstructions||""};}
function dispatchSettings(snapshot,item){
  const screenshot=screenshotPolicy(snapshot,item);
  if(snapshot.schemaVersion!=="RunPolicySnapshot.v1")return {usePlan:snapshot.usePlan,executionMode:snapshot.executionMode,stepCheckEnabled:snapshot.stepCheckEnabled,projectPlanDetailProfile:snapshot.projectPlanDetailProfile,verificationPlanEnabled:snapshot.verificationPlanEnabled,enabledChecks:[...snapshot.enabledChecks],finalCheckScope:snapshot.finalCheckScope,finalCheckBehavior:snapshot.finalCheckBehavior,maxCheckSweeps:snapshot.maxCheckSweeps,...(screenshot?{screenshotPolicy:screenshot}:{})};
  const fields=[
    "schemaVersion","planningMode","planDetail","executionMode","localStepCheck",
    "finalVerificationEnabled","enabledFinalChecks","finalCheckScope","finalCheckBehavior",
    "verificationPlanMode","verificationPlanExecutionMode","maxCheckSweeps","screenshotMode",
    "screenshotInstructions","verificationParticipation","preparationInstructions",
    "executionInstructions","verificationInstructions","helperAgents","accessMode",
    "applyProjectRules","usePlan","stepCheckEnabled","projectPlanDetailProfile",
    "verificationPlanEnabled","enabledChecks","promptSelectionRevision",
    "projectAutonomyMode","projectAutonomyModeRevision","specificationWorkflowVersion",
    "specConsistencyEnabled","specRoleInstructions"
  ];
  const result=Object.fromEntries(fields.filter(field=>snapshot[field]!==undefined).map(field=>[field,Array.isArray(snapshot[field])?[...snapshot[field]]:snapshot[field]]));
  return {...result,...(screenshot?{screenshotPolicy:screenshot}:{})};
}

function defaultPrompt(state,item){
  if(item.role==="mapBuilder")return getProjectPrompt("project-map.map-builder.v1");
  if(item.specificationContext){const ids={AUTHOR:"project-spec.author.v1",CHECK:"project-spec.check.v1",ANALYZE:"project-spec.analyze.v1",EDIT:"project-spec.edit.v1",SET_CHECK:"project-spec.set-check.v1"};if(ids[item.specificationContext.purpose])return getProjectPrompt(ids[item.specificationContext.purpose]);}
  if(state.stage==="PLAN"){
    const profile=state.planContractSnapshot?.profile||state.settingsSnapshot.projectPlanDetailProfile;
    const operation=item.kind==="THINK"?"build":item.role==="documentChecker"?"coverage":"execution";
    const targetKind=/whole/iu.test(item.targetRef)?"whole":/group/iu.test(item.targetRef)?"group":"map";
    return selectPlanPrompt({profile,operation,targetKind});
  }
  const prompt=getProjectPrompt(`project-role.${item.role}.v1`);
  return state.stage==="TECH"&&/#verification-plan$/iu.test(item.targetRef||"")?applyVerificationPlanContract(prompt):prompt;
}

class ProjectScheduler {
  constructor({store,runtimeProvider,invocationBuilder,promptSelector=defaultPrompt,workPlanner=null,resultProcessor=null,mutationSnapshotProvider=null,continuationStore=null,openProjectIds=null,maxConcurrent=3,reservedInteractiveSlots=1,maxReadOnlyDispatchAttempts=3,capacityBackoffMs=60000,transientBackoffMs=15000,onDispatchError=null,startPaused=false,cycleAdmission=null,onExecutionConfirmed=null}={}){
    if(onExecutionConfirmed!==null&&typeof onExecutionConfirmed!=='function')throw schedulerError('Execution observer must be a native callback.');this.onExecutionConfirmed=onExecutionConfirmed;
    if(!store||typeof store.listTasks!=="function"||typeof store.listRuns!=="function")throw schedulerError("Project scheduler requires ProjectWorkflowStore.");
    if(typeof runtimeProvider!=="function"||typeof invocationBuilder!=="function")throw schedulerError("Project scheduler requires runtimeProvider and invocationBuilder.");
    if(!Number.isInteger(maxConcurrent)||maxConcurrent<1||!Number.isInteger(reservedInteractiveSlots)||reservedInteractiveSlots<0||reservedInteractiveSlots>=maxConcurrent)throw schedulerError("Scheduler capacity settings are invalid.");
    if(!Number.isInteger(maxReadOnlyDispatchAttempts)||maxReadOnlyDispatchAttempts<1)throw schedulerError("maxReadOnlyDispatchAttempts must be a positive integer.");
    if(!Number.isInteger(capacityBackoffMs)||capacityBackoffMs<1000)throw schedulerError("capacityBackoffMs must be an integer of at least 1000ms.");
    if(!Number.isInteger(transientBackoffMs)||transientBackoffMs<1000)throw schedulerError("transientBackoffMs must be an integer of at least 1000ms.");
    if(onDispatchError!==null&&typeof onDispatchError!=="function")throw schedulerError("onDispatchError must be a function.");
    if(workPlanner!==null&&typeof workPlanner.reconcile!=="function")throw schedulerError("workPlanner must expose reconcile().");
    if(resultProcessor!==null&&typeof resultProcessor!=="function")throw schedulerError("resultProcessor must be a function.");
    if(mutationSnapshotProvider!==null&&typeof mutationSnapshotProvider!=="function")throw schedulerError("mutationSnapshotProvider must be a function.");
    if(continuationStore!==null&&typeof continuationStore.updateContinuation!=="function")throw schedulerError("continuationStore must support durable work continuations.");
    if(cycleAdmission!==null&&!["admit","validate","settled"].every(method=>typeof cycleAdmission[method]==="function"))throw schedulerError("cycleAdmission requires admit, validate and settled.");
    this.cycleAdmission=cycleAdmission;
    this.store=store;this.runtimeProvider=runtimeProvider;this.invocationBuilder=invocationBuilder;this.promptSelector=promptSelector;this.workPlanner=workPlanner;this.resultProcessor=resultProcessor;this.mutationSnapshotProvider=mutationSnapshotProvider;this.continuationStore=continuationStore;this.openProjectIds=openProjectIds;this.maxReadOnlyDispatchAttempts=maxReadOnlyDispatchAttempts;this.capacityBackoffMs=capacityBackoffMs;this.transientBackoffMs=transientBackoffMs;this.onDispatchError=onDispatchError;this.capacity=Math.max(1,maxConcurrent-reservedInteractiveSlots);this.admissionOpen=!startPaused;this.startupReady=!startPaused;this.permanentlyClosed=false;this.accountSwitchPaused=false;this.running=new Map();this.localScope=new AsyncLocalStorage();this.resourceOwners=new Map();this.ticking=new Map();this.admissionBackoff=new Map();this.retryTimers=new Map();
  }

  executionActivityReadonly(){const owners=new Map();for(const a of this.running.values()){if(!a.callbackActive||a.modelPending>0)continue;const row={projectId:a.projectId,ownerType:"project-workflow",ownerId:a.runId,status:a.controller?.signal.aborted?"pausing":"running"},key=JSON.stringify([row.projectId,row.ownerId]);if(!owners.has(key)||row.status==="pausing")owners.set(key,row);}return [...owners.values()];}
  async observeModel(operation){const a=this.localScope.getStore();if(a)a.modelPending++;try{return await operation();}finally{if(a)a.modelPending--;}}

  requestInterrupt(projectId,runId){
    let requested=0;
    for(const entry of this.running.values())if(entry.projectId===projectId&&entry.runId===runId){entry.controller?.abort("user-stop");requested++;}
    return {requested};
  }

  async tickAll(){
    if(!this.admissionOpen)return [];
    const projectIds=this.openProjectIds?this.openProjectIds():(await this.store.listProjects()).map(project=>project.projectId),started=[];
    for(const projectId of projectIds){
      try{started.push(...await this.tickProject(projectId));}
      catch(error){
        // A damaged/unavailable native owner remains blocked in its own
        // project. It must not prevent independent registered projects ticking.
        try{this.onDispatchError?.({projectId,runId:null,workItemId:null,attemptNo:0,decision:"NEEDS_ATTENTION",errorCode:error.code||"PROJECT_ADMISSION_FAILED",message:String(error.message)});}catch{}
      }
    }
    return started;
  }

  tickProject(projectId){
    if(!this.admissionOpen||this.openProjectIds&&!this.openProjectIds().includes(projectId))return Promise.resolve([]);
    if(this.ticking.has(projectId))return this.ticking.get(projectId);
    const tick=this.#tick(projectId).finally(()=>this.ticking.delete(projectId));this.ticking.set(projectId,tick);return tick;
  }

  async #tick(projectId){
    if(!this.admissionOpen)return [];
    const tasks=await this.store.listTasks(projectId,{includeTombstoned:true}),started=[];
    // Native active IDs can also include an accepted, queued successor. It
    // needs admission; reserving its keys would deadlock the predecessor.
    // Running/checking and unknown held work remain conservative blockers.
    const runsByTask=new Map(await Promise.all(tasks.map(async task=>[task.taskId,await this.store.listRuns(projectId,{taskId:task.taskId})]))),unsettledRuns=[...runsByTask.values()].flat(),durableResources=new Set(unsettledRuns.flatMap(run=>(run.activeWorkItemIds||[]).flatMap(id=>["QUEUED","REVISING"].includes(run.workItems?.[id]?.state)?[]:run.workItems?.[id]?.resourceKeys||[])));
      for(const task of tasks){
      if(!this.admissionOpen)break;
      if(task.recordStatus!=="ACTIVE")continue;
      const runs=runsByTask.get(task.taskId)||[];
      for(let state of runs){
        if(state.controlIntent?.action==="STOP"&&!state.activeWorkItemIds.length&&!state.mutationLease&&["RUNNING","WAITING"].includes(state.status)){
          const runtime=await this.runtimeProvider(state.projectId),paused=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"PAUSE"}}).catch(error=>error?.code==="PROJECT_STORE_REVISION_CONFLICT"?null:Promise.reject(error));
          if(paused)state=paused.state;
        }
        if(state.pauseRequested===true&&["RUNNING","WAITING"].includes(state.status)&&state.activeWorkItemIds.length===0&&!state.mutationLease){
          const runtime=await this.runtimeProvider(state.projectId),paused=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"PAUSE"}});state=paused.state;
        }
        if(state.controlIntent||state.resumeRequestedAt||state.pauseRequested===true||state.interruptRequested===true)continue;
        // The final checker result can be durable while its document activation
        // is still running. Do not plan that intermediate TECH state.
        if(state.stage==="TECH"&&Object.values(state.workItems).every(item=>["DONE","CANCELLED"].includes(item.state))&&[...this.running.values()].some(entry=>entry.projectId===state.projectId&&entry.runId===state.runId))continue;
        const admissionWaiting=state.status==="WAITING"&&Object.values(state.workItems).some(item=>item.state==="WAITING"&&["CAPACITY","TRANSPORT","BASELINE"].includes(item.waitReason));
        if(state.status!=="RUNNING"&&!admissionWaiting)continue;
        if(this.cycleAdmission&&!await this.cycleAdmission.admit(state))continue;
        const runtime=await this.runtimeProvider(state.projectId);
        if(this.workPlanner&&state.status==="RUNNING"){
          try{state=await this.workPlanner.reconcile(runtime,state);}
          catch(error){const errorCode=String(error?.code||"PROJECT_PLANNER_FAILED").replace(/[^A-Za-z0-9._-]/gu,"_").slice(0,120),evidenceRef=`planner-error:${errorCode}:${state.runId}:${state.stateRevision}`,raised=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"RAISE_INCIDENT",incidentKind:"PLANNER_FAILED",evidenceRef,reason:String(error?.message||error)}});state=raised.state;this.onDispatchError?.({projectId:state.projectId,runId:state.runId,workItemId:null,attemptNo:0,decision:"NEEDS_ATTENTION",errorCode,message:String(error?.message||error)});continue;}
        }
        const ready=Object.values(state.workItems).filter(item=>(state.status==="WAITING"?item.state==="WAITING"&&["CAPACITY","TRANSPORT","BASELINE"].includes(item.waitReason):item.state==="WAITING"&&["CAPACITY","TRANSPORT","BASELINE","INTERRUPTED"].includes(item.waitReason)||["QUEUED","REVISING"].includes(item.state))&&item.dependsOn.every(id=>state.workItems[id]?.state==="DONE"));
        for(const readyItem of ready){
          let item=readyItem;
          if(!this.admissionOpen)break;
          const key=`${state.projectId}/${state.runId}/${item.workItemId}`;
          // Dispatch can commit after this tick read its run snapshot. The
          // exact in-flight work already owns admission; it is not a competitor.
          if(this.running.has(key))continue;
          const reason=this.running.size>=this.capacity?"CAPACITY":item.resourceKeys.some(key=>this.resourceOwners.has(key)||durableResources.has(key))?"BASELINE":null,notBefore=this.admissionBackoff.get(key)||0;
          if(reason){if(item.waitReason!=="INTERRUPTED"&&(item.state!=="WAITING"||item.waitReason!==reason)){const waited=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"WAIT_ADMISSION",workItemId:item.workItemId,reason}});state=waited.state;this.admissionBackoff.set(key,Date.now()+250);}this.#scheduleRetry(state.projectId,Math.max(Date.now()+250,this.admissionBackoff.get(key)||0));break;}
          if(Date.now()<notBefore){this.#scheduleRetry(state.projectId,notBefore);break;}
          if(item.state==="WAITING"){const resumed=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:item.waitReason==="INTERRUPTED"?"RESUME_INTERRUPTED":"RESUME_ADMISSION",workItemId:item.workItemId}});state=resumed.state;item=state.workItems[item.workItemId];this.admissionBackoff.delete(key);}
          const dispatch=this.#dispatch(state,item,runtime);
          const active=this.running.get(`${state.projectId}/${state.runId}/${item.workItemId}`);
          if(active)Object.defineProperty(active,"promise",{value:dispatch});
          dispatch.catch(()=>{});
          const descriptor={projectId:state.projectId,runId:state.runId,workItemId:item.workItemId};
          Object.defineProperty(descriptor,"completion",{value:dispatch});
          started.push(descriptor);
          break;
        }
      }
    }
    return started;
  }

  async #dispatch(state,item,providedRuntime=null){
    const key=`${state.projectId}/${state.runId}/${item.workItemId}`;
    if(!this.admissionOpen)throw schedulerError("Project scheduler admission is closed.","PROJECT_SCHEDULER_ADMISSION_CLOSED");
    let runtime=null,prompt=null,invokeKey=null,dispatched=null,continuation=null,turnStarting=false;
    const controller=new AbortController();
    for(const resource of item.resourceKeys)this.resourceOwners.set(resource,key);
    const runningEntry={projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,resourceKeys:[...item.resourceKeys]};
    Object.defineProperty(runningEntry,"controller",{value:controller});
    this.running.set(key,runningEntry);
    Object.defineProperties(runningEntry,{callbackActive:{value:true,writable:true},modelPending:{value:0,writable:true}});
    return this.localScope.run(runningEntry,async()=>{try{
      if(this.cycleAdmission)await this.validateCycle(state);
      runtime=providedRuntime||await this.runtimeProvider(state.projectId);
      continuation=await this.continuationStore?.readContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId})||null;
      prompt=await this.promptSelector(state,item);
      if(SPECIFICATION_PREPARATION_PURPOSES.has(item.specificationContext?.purpose)&&this.mutationSnapshotProvider)await this.mutationSnapshotProvider({projectId:state.projectId,run:state,item,invokeKey:null});
      // attemptNo is deliberately restored after capacity/transport waits so
      // those failures do not consume a model attempt. The durable dispatch
      // event still needs a fresh idempotency key when admission resumes.
      invokeKey=`invoke-${crypto.createHash("sha256").update(`${key}:${item.attemptNo+1}:state-${state.stateRevision}`,"utf8").digest("hex").slice(0,32)}`;
      // Retain the existing unsent boundary before dispatch/context building.
      // A builder failure must not lose causal proof that no turn was issued.
      if(this.continuationStore)await this.continuationStore.updateContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,patch:{invokeKey,lastTurnId:continuation?.turnId||continuation?.lastTurnId||null,turnId:null,firstTurnStarted:Boolean(continuation?.threadId&&continuation.phase!=="result-applied"&&(continuation.firstTurnStarted||continuation.turnId)),startUnconfirmed:Boolean(continuation?.startUnconfirmed),phase:"dispatch-preparing"}});
      if(!this.admissionOpen)throw schedulerError("Project scheduler admission is closed.","PROJECT_SCHEDULER_ADMISSION_CLOSED");
      const taskBeforeDispatch=typeof this.store.readTask==="function"?await this.store.readTask(state.projectId,state.taskId):{recordStatus:"ACTIVE"};
      if(taskBeforeDispatch?.recordStatus!=="ACTIVE")throw schedulerError("Project task was removed before dispatch.","PROJECT_CENTER_TASK_IN_TRASH");
      dispatched=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,expectedLifecycleRevision:taskBeforeDispatch.lifecycleRevision||0,command:{type:"DISPATCH_WORK",workItemId:item.workItemId,invokeKey,promptId:prompt.promptId,promptVersion:prompt.version,promptHash:prompt.hash}});
      if(!this.admissionOpen)throw schedulerError("Project scheduler admission closed before model invocation.","PROJECT_SCHEDULER_ADMISSION_CLOSED");
      const current=dispatched.state.workItems[item.workItemId];
      if(controller.signal.aborted)throw schedulerError("The work was interrupted before model invocation.","turn_interrupted");
      if(continuation?.phase==="thread-creating"&&!continuation.threadId)throw schedulerError("Ответ создания прежнего чата не получен. Новый чат не создавался.","thread_start_unconfirmed");
      const screenshot=screenshotPolicy(state.settingsSnapshot,item);
      let dependencyEvidence=null;
      if(item.role==="stepVerifier"&&state.stage==="EXECUTION"){
        const executor=item.dependsOn.map(id=>dispatched.state.workItems[id]).find(work=>work?.kind==="EXECUTE"),events=await this.store.readRunEvents(state.projectId,state.runId),receiptRefs=events.filter(event=>event.type==="RECEIPTS_CAPTURED"&&event.workItemId===executor?.workItemId&&event.generation===dispatched.state.generation&&event.payload?.attemptNo===executor?.attemptNo).flatMap(event=>event.payload?.receiptRefs||[]);
        if(!executor||!dispatched.state.candidateRef||current.pinned.candidateRevision!==dispatched.state.candidateRef.revision)throw schedulerError("Step verifier requires its executor assignment and candidate revision.","PROJECT_STEP_EVIDENCE_MISSING");
        dependencyEvidence={sourceWorkItemId:executor.workItemId,candidateRevision:dispatched.state.candidateRef.revision,receiptRefs:[...new Set(receiptRefs)],assignment:executor.objective};
      }
      const events=typeof this.store.readRunEvents==="function"?await this.store.readRunEvents(state.projectId,state.runId):[],answerOwners=new Set([item.workItemId,...item.dependsOn]),answerRefs=[...new Set(events.filter(event=>event.type==="QUESTION_ANSWERED"&&answerOwners.has(event.workItemId)&&event.payloadRef).map(event=>event.payloadRef))];
      const technicalContinuation=Boolean(continuation?.threadId&&continuation.phase!=="result-applied"&&(continuation.firstTurnStarted||continuation.turnId));
      const invocation=await this.invocationBuilder({projectId:state.projectId,run:dispatched.state,runtime,continuation,technicalContinuation,activation:{workItemId:item.workItemId,attemptNo:current.attemptNo,generation:dispatched.state.generation,kind:item.kind,role:item.role,mutating:item.mutating,contextKey:item.contextKey,objective:item.objective,expectedOutcome:item.expectedOutcome,targetRef:item.targetRef,pinned:{...current.pinned},grantRef:item.grantRef,issues:(item.currentIssueIds||[]).map(id=>dispatched.state.issues[id]).filter(Boolean),...(current.specificationContext?{specificationContext:{...current.specificationContext}}:{}),...(answerRefs.length?{answerRefs}:{}),...(dependencyEvidence?{dependencyEvidence}:{}),...(screenshot?{screenshotPolicy:screenshot}:{})},prompt});
      if(invocation.options?.threadId)invocation.options.requireExistingThread=true;
      // A technical replay keeps the exact instructions of the issued request.
      // Unsent admissions and a new logical step resolve the latest rules.
      if((technicalContinuation||continuation?.startUnconfirmed)&&continuation?.userRulesSnapshot)invocation.options.userRulesSnapshot=continuation.userRulesSnapshot;
      invocation.options.onUserRulesSnapshot=snapshot=>this.continuationStore?.updateContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,patch:{userRulesSnapshot:snapshot}});
      const observedBaseline=current.mutating&&this.mutationSnapshotProvider?await this.mutationSnapshotProvider({projectId:state.projectId,run:dispatched.state,item:current,invokeKey}):null;
      const mutationBaseline=continuation?.mutationBaseline||observedBaseline;
      if(this.continuationStore)await this.continuationStore.updateContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,patch:{invokeKey,mutationBaseline,lastTurnId:continuation?.turnId||continuation?.lastTurnId||null,turnId:null,firstTurnStarted:technicalContinuation,startUnconfirmed:Boolean(continuation?.startUnconfirmed),phase:"dispatch-preparing"}});
      const documentRefs={...state.documentRefs};if(state.stage!=="SOURCE_IDEA_CHECK")delete documentRefs.sourceIdea;
      const boundary={route:state.route,stage:state.stage,settings:dispatchSettings(state.settingsSnapshot,item),documentRefs};
      if(continuation?.threadId){invocation.options.threadId=continuation.threadId;invocation.options.requireExistingThread=true;}
      if(typeof invocation.options.beforeNativeTurnStart==='function'&&require('../project-content/application-native-resume').confirmedUnstartedContentThread(state,continuation))invocation.options.confirmedUnstartedThreadId=continuation.threadId;
      if(require('./native-run-processes').confirmedUnstartedUiThread(state,continuation))invocation.options.confirmedUnstartedThreadId=continuation.threadId;
      invocation.options.signal=controller.signal;
      invocation.options.onThreadCreating=()=>this.continuationStore?.updateContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,patch:{invokeKey,phase:"thread-creating"}});
      invocation.options.onThreadSelected=async(threadId,{lastTurnId}={})=>this.continuationStore?.updateContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,patch:{threadId,invokeKey,...(!continuation?.startUnconfirmed&&lastTurnId?{lastTurnId}:{}),phase:"thread-selected"}});
      invocation.options.onFirstTurnRecovered=async()=>this.continuationStore?.updateContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,patch:{firstTurnStarted:true,startUnconfirmed:false}});
      const beforeNativeTurnStart=invocation.options.beforeNativeTurnStart;
      if(beforeNativeTurnStart!==undefined&&typeof beforeNativeTurnStart!=="function")throw schedulerError("Native turn start guard must be a trusted backend callback.");
      invocation.options.onStarting=async()=>{
        // Opt-in linked source checks run after thread recovery, directly before
        // the native durable start intent. A denied check is not an unknown RPC.
        if(beforeNativeTurnStart){
          await beforeNativeTurnStart({signal:controller.signal});
          const live=typeof runtime.readRunState==="function"?await runtime.readRunState(state.runId):dispatched.state;
          const task=typeof this.store.readTask==="function"?await this.store.readTask(state.projectId,state.taskId):{recordStatus:"ACTIVE"};
          if(controller.signal.aborted||live.controlIntent||live.pauseRequested||task?.recordStatus!=="ACTIVE")throw schedulerError("The work was interrupted before model invocation.","turn_interrupted");
          if(!this.admissionOpen)throw schedulerError("Project scheduler admission closed before turn start.","PROJECT_SCHEDULER_ADMISSION_CLOSED");
          if(this.cycleAdmission)await this.validateCycle(live);
        }
        turnStarting=true;return this.continuationStore?.updateContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,patch:{invokeKey,startUnconfirmed:true,startRequestedAt:new Date().toISOString(),phase:"turn-starting"}});
      };
      invocation.options.onStarted=async({threadId,turnId})=>{
        const confirmed=this.store.recordWorkflowExecution?.({projectId:state.projectId,taskId:state.taskId,runId:state.runId,workItemId:item.workItemId,attemptNo:current.attemptNo,threadId,turnId});
        const [recorded]=await Promise.all([confirmed,this.continuationStore?.updateContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,patch:{threadId,turnId,invokeKey,firstTurnStarted:true,startUnconfirmed:false,startRequestedAt:null,phase:'turn-running'}})]);
        if(recorded&&!recorded.replayed)this.onExecutionConfirmed?.(recorded.context);
      };
      const latestBeforeInvoke=typeof runtime.readRunState==="function"?await runtime.readRunState(state.runId):dispatched.state;
      if(latestBeforeInvoke.controlIntent||latestBeforeInvoke.pauseRequested)controller.abort("user-stop");
      const taskBeforeInvoke=typeof this.store.readTask==="function"?await this.store.readTask(state.projectId,state.taskId):{recordStatus:"ACTIVE"};
      if(taskBeforeInvoke?.recordStatus!=="ACTIVE")controller.abort("task-deleted");
      if(controller.signal.aborted||!this.admissionOpen)throw schedulerError("The work was interrupted before model invocation.",controller.signal.aborted?"turn_interrupted":"PROJECT_SCHEDULER_ADMISSION_CLOSED");
      const cycle=this.cycleAdmission?await this.validateCycle(dispatched.state):null;
      if(cycle?.resourceParent)invocation.options.resourceParent=cycle.resourceParent;
      invocation.options.idempotencyKey=invokeKey;
      const accepted=await this.observeModel(()=>runtime.dispatchWork(boundary,invocation));
      const rulesReceipt=accepted?.instructionDelivery?.userRules;
      const acceptedWithReceipt={...accepted,taskLifecycleRevision:taskBeforeDispatch.lifecycleRevision||0,...(mutationBaseline?{mutationBaseline}:{}),...(invocation.receiptMetadata?{invocationReceipt:{...invocation.receiptMetadata,...(rulesReceipt?{projectRulesApplied:rulesReceipt.entries.length>0,projectRulesRevision:rulesReceipt.revisions,projectRulesHash:rulesReceipt.hash,userRules:rulesReceipt}:{}),contextHash:accepted?.contextDelivery?.contextHash||invocation.receiptMetadata.contextHash,actualInstructionHash:accepted?.staticInstructionHash||null}}:{})};
      if(this.resultProcessor){const applied=await this.resultProcessor({runtime,dispatchedState:dispatched.state,item:current,accepted:acceptedWithReceipt,invokeKey});const nextState=applied?.state?.workItems?.[item.workItemId]?.state;if(nextState==="DONE")await this.continuationStore?.clearContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId});else if(nextState==="QUEUED")await this.continuationStore?.updateContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,patch:{phase:"result-applied"}});this.releaseWork(state.projectId,state.runId,item.workItemId,runningEntry);setTimeout(()=>this.tickProject(state.projectId).catch(()=>{}),0);}
      return {projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,invokeKey,attemptNo:current.attemptNo,accepted:acceptedWithReceipt};
    }catch(error){
      if(error?.code==="PROJECT_CENTER_TASK_IN_TRASH"&&!dispatched){this.releaseWork(state.projectId,state.runId,item.workItemId,runningEntry);return {projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,skipped:true};}
      try{
      if(dispatched&&(error?.code==="turn_interrupted"||controller.signal.aborted&&!turnStarting)){
        let latest=typeof runtime.readRunState==="function"?await runtime.readRunState(state.runId).catch(()=>null):dispatched.state;
        // Deletion closes task admission first. A preparation-time abort may
        // reach this catch before the background delete has written HOLD_RUN.
        // Record that hold here so the active WorkItem can be settled now.
        for(let attempt=0;attempt<3&&latest?.activeWorkItemIds?.includes(item.workItemId)&&!latest.interruptRequested;attempt++){
          const currentTask=await this.store.readTask(state.projectId,state.taskId).catch(()=>null);
          if(currentTask?.recordStatus!=="DELETING"&&currentTask?.recordStatus!=="TOMBSTONED")break;
          try{latest=(await runtime.applyCommand({runId:state.runId,expectedStateRevision:latest.stateRevision,command:{type:"HOLD_RUN",action:"STOP",source:"USER"}})).state;}
          catch(holdError){if(holdError?.code!=="PROJECT_STORE_REVISION_CONFLICT")throw holdError;latest=await runtime.readRunState(state.runId).catch(()=>null);}
        }
        const active=latest?.activeWorkItemIds?.includes(item.workItemId);
        if(active&&latest.interruptRequested===true){
          await this.continuationStore?.updateContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,patch:{phase:"interrupted"}});
          for(let attempt=0;attempt<3;attempt++){
            if(!latest?.activeWorkItemIds?.includes(item.workItemId))break;
            try{await runtime.applyCommand({runId:state.runId,expectedStateRevision:latest.stateRevision,command:{type:"INTERRUPT_WORK",workItemId:item.workItemId}});break;}
            catch(interruptError){if(interruptError?.code!=="PROJECT_STORE_REVISION_CONFLICT"||attempt===2)throw interruptError;latest=await runtime.readRunState(state.runId);}
          }
          this.releaseWork(state.projectId,state.runId,item.workItemId,runningEntry);
          return {projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,interrupted:true};
        }
      }
      if(dispatched&&controller.signal.aborted){
        // The abort request is durable, but a transport error does not prove
        // the writer stopped. The run controller observes this exact turn.
        return {projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,interruptionPending:true};
      }
      if(dispatched){
        const attemptNo=dispatched.state.workItems[item.workItemId]?.attemptNo||item.attemptNo+1,admissionClosed=error?.code==="PROJECT_SCHEDULER_ADMISSION_CLOSED",capacityWaiting=isCapacityError(error),transportWaiting=error?.code!=="thread_start_unconfirmed"&&isTransientTransportError(error),savedContinuation=await this.continuationStore?.readContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId}).catch(()=>null),formatRetry=["PROJECT_MODEL_RESULT_INVALID","PROJECT_MODEL_RESULT_MISSING"].includes(error?.code)&&Boolean(savedContinuation?.threadId),decision=capacityWaiting?"WAIT_CAPACITY":transportWaiting?"WAIT_TRANSIENT":admissionClosed?"REDISPATCH":formatRetry?"REDISPATCH":error?.code==="thread_start_unconfirmed"||item.mutating||attemptNo>=this.maxReadOnlyDispatchAttempts?"NEEDS_ATTENTION":"REDISPATCH",errorCode=String(error?.code||"PROJECT_DISPATCH_FAILED").replace(/[^A-Za-z0-9._-]/gu,"_").slice(0,120),evidenceRef=`dispatch-error:${errorCode}:${invokeKey}`;
        if(capacityWaiting||transportWaiting)await this.continuationStore?.updateContinuation({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,patch:{phase:"waiting-capacity"}});
        const documentValidationCodes=new Set(["PROJECT_DOCUMENT_INVALID","PROJECT_ACCEPTED_DOCUMENT_MISSING","PROJECT_DOCUMENT_ACCEPTANCE_INVALID"]),retryIssue=decision==="REDISPATCH"&&(formatRetry||item.kind==="THINK"&&documentValidationCodes.has(errorCode))?{problem:String(error?.message||error),expected:formatRetry?"Исправить только форму ответа в прежнем чате; выполненную работу и файлы не повторять.":"Исправить только указанный файл или машинно необходимую форму списка, сохранив результат.",evidence:evidenceRef}:null;
        let recoveryState=dispatched.state;
        if(typeof runtime.readRunState==="function"){
          const currentState=await runtime.readRunState(state.runId).catch(()=>null),currentItem=currentState?.workItems?.[item.workItemId],dispatchedItem=dispatched.state.workItems[item.workItemId];
          if(currentState&&currentState.generation===dispatched.state.generation&&currentItem?.state==="RUNNING"&&currentItem.attemptNo===dispatchedItem?.attemptNo)recoveryState=currentState;
          else if(currentState)recoveryState=null;
        }
        if(recoveryState)await this.recoverAttempt(runtime,recoveryState,item,{runId:state.runId,expectedStateRevision:recoveryState.stateRevision,command:{type:"RECOVER_WORK",workItemId:item.workItemId,decision,evidenceRef,...(retryIssue?{retryIssue}:{}),...(decision==="REDISPATCH"&&item.mutating&&savedContinuation?.threadId?{continuationThreadId:savedContinuation.threadId}:{}),...(decision==="NEEDS_ATTENTION"?{incidentKind:"DISPATCH_FAILED"}:{})}});
        try{await this.onDispatchError?.({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,attemptNo,decision,errorCode,message:String(error?.message||error)});}catch(_){}
        if((decision==="REDISPATCH"&&!admissionClosed)||["WAIT_CAPACITY","WAIT_TRANSIENT"].includes(decision)){const backoffMs=decision==="WAIT_CAPACITY"?this.capacityBackoffMs:decision==="WAIT_TRANSIENT"?this.transientBackoffMs:Math.min(30000,1000*(2**Math.max(0,attemptNo-1))),notBefore=Date.now()+backoffMs;this.admissionBackoff.set(key,notBefore);this.#scheduleRetry(state.projectId,notBefore);}
      }else if(this.admissionOpen){
        const errorCode=String(error?.code||"PROJECT_DISPATCH_PREPARATION_FAILED").replace(/[^A-Za-z0-9._-]/gu,"_").slice(0,120),notBefore=Date.now()+this.transientBackoffMs;
        const requiresDecision=await this.retainPreparationIncident(runtime,state,item,error);
        try{await this.onDispatchError?.({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,attemptNo:item.attemptNo,decision:requiresDecision?"NEEDS_ATTENTION":"PREPARE_RETRY",errorCode,message:String(error?.message||error)});}catch(_){}
        if(!requiresDecision){this.admissionBackoff.set(key,notBefore);this.#scheduleRetry(state.projectId,notBefore);}
      }
      this.releaseWork(state.projectId,state.runId,item.workItemId,runningEntry);
      throw error;
      }finally{this.releaseWork(state.projectId,state.runId,item.workItemId,runningEntry);}
    }finally{runningEntry.callbackActive=false;}
    });
  }

  async recoverAttempt(runtime,state,item,request){
    this.pendingRecoveries||=new Map();
    const key=`${state.projectId}/${state.runId}/${item.workItemId}`;
    for(let attempt=0;attempt<3;attempt++){
      try{const result=await runtime.applyCommand(request);this.pendingRecoveries.delete(key);return result;}
      catch(error){
        if(error?.code!=="PROJECT_STORE_REVISION_CONFLICT"||attempt===2){
          this.pendingRecoveries.set(key,{runtime,state,item,request});
          await this.onDispatchError?.({projectId:state.projectId,runId:state.runId,workItemId:item.workItemId,decision:"STATE_SAVE_FAILED",errorCode:error.code||"STATE_SAVE_FAILED",message:String(error.message)});
          throw error;
        }
        const latest=await runtime.readRunState(state.runId),current=latest.workItems[item.workItemId];
        if(latest.generation!==state.generation||current?.attemptNo!==state.workItems[item.workItemId]?.attemptNo||current?.modelProfileSnapshot?.pinnedAt!==state.workItems[item.workItemId]?.modelProfileSnapshot?.pinnedAt||current?.state!=="RUNNING"){this.pendingRecoveries.delete(key);return null;}
        request={...request,expectedStateRevision:latest.stateRevision};
      }
    }
  }

  async retryFailedTransitions(projectIds){
    for(const entry of this.pendingRecoveries?.values()||[]){
      if(!projectIds.includes(entry.state.projectId))continue;
      try{
        const latest=await entry.runtime.readRunState(entry.state.runId),current=latest.workItems[entry.item.workItemId];
        const key=`${latest.projectId}/${latest.runId}/${entry.item.workItemId}`;
        if(latest.generation!==entry.state.generation||current?.attemptNo!==entry.state.workItems[entry.item.workItemId]?.attemptNo||current?.modelProfileSnapshot?.pinnedAt!==entry.state.workItems[entry.item.workItemId]?.modelProfileSnapshot?.pinnedAt||current?.state!=="RUNNING"){this.pendingRecoveries.delete(key);continue;}
        await this.recoverAttempt(entry.runtime,entry.state,entry.item,{...entry.request,expectedStateRevision:latest.stateRevision});
      }catch{/* Keep this exact failed transition for the existing supervisor tick. */}
    }
  }

  async retainPreparationIncident(runtime,state,item,error){
    if(!["PROJECT_PROMPT_SNAPSHOT_MISSING","PROJECT_PROMPT_NOT_RECORDED"].includes(error?.code)||!runtime?.readRunState||!this.admissionOpen)return false;
    const latest=await runtime.readRunState(state.runId),work=latest?.workItems?.[item.workItemId];
    // A stale preparation error cannot overwrite a human hold or a newer
    // attempt. Another active worker must settle before the native safe gate.
    if(!latest||latest.generation!==state.generation||latest.status!=="RUNNING"||latest.controlIntent||latest.pauseRequested||latest.interruptRequested||latest.resumeRequestedAt||latest.mutationLease||!work||work.attemptNo!==item.attemptNo||!["QUEUED","REVISING"].includes(work.state)||Object.values(latest.workItems).some(w=>["RUNNING","CHECKING"].includes(w.state)))return false;
    await runtime.applyCommand({runId:latest.runId,expectedStateRevision:latest.stateRevision,command:{type:"RAISE_INCIDENT",incidentKind:"PREPARATION_FAILED",evidenceRef:`prepare-error:${error.code}:${item.workItemId}:${latest.stateRevision}`,reason:String(error.message||error)}});
    return true;
  }

  async validateCycle(state){
    if(!this.cycleAdmission)return null;
    try{return await this.cycleAdmission.validate(state);}
    catch(cause){throw Object.assign(schedulerError("Full-cycle admission closed before native dispatch.","PROJECT_SCHEDULER_ADMISSION_CLOSED"),{cause});}
  }

  releaseWork(projectId,runId,workItemId,expectedEntry=null){
    const key=`${projectId}/${runId}/${workItemId}`,active=this.running.get(key);if(!active||(expectedEntry&&active!==expectedEntry))return false;
    for(const resource of active.resourceKeys)if(this.resourceOwners.get(resource)===key)this.resourceOwners.delete(resource);
    this.running.delete(key);
    if(this.cycleAdmission)Promise.resolve().then(()=>this.cycleAdmission.settled({projectId,runId})).catch(error=>this.onDispatchError?.({projectId,runId,workItemId,decision:"WAIT_TRANSIENT",errorCode:error.code||"CYCLE_RECONCILIATION_FAILED",message:String(error.message)}));
    if(this.admissionOpen)setTimeout(()=>this.tickAll().catch(()=>{}),0);return true;
  }

  #scheduleRetry(projectId,notBefore){
    if(!this.admissionOpen)return;
    const current=this.retryTimers.get(projectId);if(current&&current.notBefore<=notBefore)return;
    if(current)clearTimeout(current.timer);
    const delay=Math.max(1,notBefore-Date.now()),timer=setTimeout(()=>{this.retryTimers.delete(projectId);this.tickProject(projectId).catch(()=>{});},delay);
    timer.unref?.();this.retryTimers.set(projectId,{notBefore,timer});
  }

  pauseForAccountSwitch(){
    if(this.permanentlyClosed)return {status:"closed",running:[]};
    this.accountSwitchPaused=true;this.admissionOpen=false;
    for(const entry of this.retryTimers.values())clearTimeout(entry.timer);
    this.retryTimers.clear();
    return {status:"paused",running:[...this.running.values()].map(item=>({...item}))};
  }
  async resumeAfterAccountSwitch(){
    if(this.permanentlyClosed)return {resumed:false,reason:"closed"};
    this.accountSwitchPaused=false;this.admissionOpen=this.startupReady;this.admissionBackoff.clear();
    const started=await this.tickAll();
    return {resumed:true,started};
  }
  openAfterStartup(){if(this.permanentlyClosed||this.accountSwitchPaused)return false;this.startupReady=true;this.admissionOpen=true;return true;}
  closeAdmission(){this.permanentlyClosed=true;this.accountSwitchPaused=false;this.admissionOpen=false;this.capacity=0;for(const entry of this.retryTimers.values())clearTimeout(entry.timer);this.retryTimers.clear();this.admissionBackoff.clear();}
  async waitForProjectBoundary(projectId,timeoutMs=3500){
    const deadline=Date.now()+Math.max(0,Number(timeoutMs)||0);
    while([...this.running.values()].some(entry=>entry.projectId===projectId)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
    return ![...this.running.values()].some(entry=>entry.projectId===projectId);
  }
  async waitForSafeBoundary(timeoutMs=4000){
    const deadline=Date.now()+Math.max(0,Number(timeoutMs)||0);
    while((this.ticking.size||this.running.size)&&Date.now()<deadline){const pending=[...this.ticking.values()];if(pending.length)await Promise.race([Promise.allSettled(pending),new Promise(resolve=>setTimeout(resolve,25))]);else await new Promise(resolve=>setTimeout(resolve,25));}
    return {settled:this.ticking.size===0&&this.running.size===0,recoverableIntents:[...this.running.values()].map(item=>({...item}))};
  }
  snapshot(){return {admissionOpen:this.admissionOpen,accountSwitchPaused:this.accountSwitchPaused,permanentlyClosed:this.permanentlyClosed,capacity:this.capacity,running:[...this.running.values()].map(item=>({...item})),resources:Object.fromEntries(this.resourceOwners),retryTimerCount:this.retryTimers.size};}
}

module.exports={ProjectScheduler,defaultPrompt,dispatchSettings,screenshotPolicy,isCapacityError,isTransientTransportError};
