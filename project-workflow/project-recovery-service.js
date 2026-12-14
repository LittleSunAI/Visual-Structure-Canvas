"use strict";

function recoveryError(message){const error=new Error(message);error.code="PROJECT_RECOVERY_INVALID";return error;}

class ProjectRecoveryService {
  constructor({store,runtimeProvider,operationObserver=null,receiptStore=null,resultProcessor=null,supervisorProvider=null,mutationSnapshotProvider=null,runControl=null}={}) {
    if(!store||typeof store.listProjects!=="function"||typeof store.listRuns!=="function")throw recoveryError("Project recovery requires ProjectWorkflowStore.");
    if(typeof runtimeProvider!=="function")throw recoveryError("Project recovery requires runtimeProvider.");
    if(operationObserver!==null&&typeof operationObserver!=="function")throw recoveryError("operationObserver must be a function.");
    if(receiptStore!==null&&typeof receiptStore.read!=="function")throw recoveryError("receiptStore must expose read().");
    if(resultProcessor!==null&&typeof resultProcessor!=="function")throw recoveryError("resultProcessor must be a function.");
    if(supervisorProvider!==null&&typeof supervisorProvider!=="function")throw recoveryError("supervisorProvider must be a function.");
    if(mutationSnapshotProvider!==null&&typeof mutationSnapshotProvider!=="function")throw recoveryError("mutationSnapshotProvider must be a function.");
    this.runControl=runControl;this.store=store;this.runtimeProvider=runtimeProvider;this.operationObserver=operationObserver;this.receiptStore=receiptStore;this.resultProcessor=resultProcessor;this.supervisorProvider=supervisorProvider;this.mutationSnapshotProvider=mutationSnapshotProvider;
  }

  async recoverAll({startupPaused=false,projectIds=null}={}) {
    const report=[];
    const ids=projectIds||(await this.store.listProjects()).map(project=>project.projectId);
    for(const projectId of ids) {
      try{
        for(const run of await this.store.listRuns(projectId)) {
          if(["STOPPED","COMPLETED"].includes(run.status))continue;
          const task=await this.store.readTask(projectId,run.taskId);
          if(!task||!["ACTIVE","DELETING"].includes(task.recordStatus))continue;
          try{report.push(...await this.recoverRun(projectId,run.runId,{startupPaused}));}
          catch(error){report.push({projectId,runId:run.runId,action:"RECOVERY_FAILED",errorCode:error?.code||"PROJECT_RECOVERY_FAILED"});}
        }
        const runtime=await this.runtimeProvider(projectId),transfers=await runtime.recoverPendingTransfers?.();
        for(const transfer of transfers||[])report.push({projectId,runId:transfer.run.runId,action:"TRANSFER_RESUMED"});
      }catch(error){report.push({projectId,action:"RECOVERY_FAILED",errorCode:error?.code||"PROJECT_RECOVERY_FAILED"});}
    }
    return report;
  }

  async recoverRun(projectId,runId,{startupPaused=false}={}) {
    let state=await this.store.readRunState(projectId,runId);
    if(!state)return [];
    const task=await this.store.readTask(projectId,state.taskId);
    if(!task||!["ACTIVE","DELETING"].includes(task.recordStatus))return [];
    if(state.controlIntent&&this.runControl){
      if(startupPaused){this.runControl.schedule(projectId,runId);return [{projectId,runId,action:"CONTROL_SCHEDULED"}];}
      await this.runControl.reconcile(projectId,runId);return [{projectId,runId,action:"CONTROL_SETTLED"}];
    }
    const events=await this.store.readRunEvents(projectId,runId),runtime=await this.runtimeProvider(projectId),results=[];
    if(state.controlIntent){
      for(const workItemId of [...state.activeWorkItemIds]){
        const item=state.workItems[workItemId];
        const continuation=await this.receiptStore?.readContinuation?.({projectId,runId,workItemId});
        const dispatch=[...events].reverse().find(event=>event.type==="DISPATCH_STARTED"&&event.workItemId===workItemId&&event.generation===state.generation&&event.payload?.attemptNo===item?.attemptNo);
        if(state.controlIntent.action==="PAUSE"&&dispatch&&this.receiptStore&&this.resultProcessor){
          const received=events.find(event=>event.type==="RESULT_RECEIVED"&&event.workItemId===workItemId&&event.payload?.dispatchEventId===dispatch.eventId);
          const bound=continuation?.invokeKey===dispatch.payload?.invokeKey&&["turn-running","interrupted"].includes(continuation?.phase);
          const reference=received?.payload?.rawResultRef||received?.payloadRef||(bound&&continuation?.threadId&&continuation?.turnId?`project-turns/${projectId}/${continuation.threadId}/${continuation.turnId}.json`:null);
          let receipt=null;
          try{receipt=reference?await this.receiptStore.read(reference):null;}
          catch(error){
            if(error?.code!=="PROJECT_TURN_RECEIPT_MISSING"){
              const latest=await runtime.readRunState(runId);
              if(latest.activeWorkItemIds.includes(workItemId)){const reduced=await runtime.applyCommand({runId,expectedStateRevision:latest.stateRevision,command:{type:"RECOVER_WORK",workItemId,decision:"NEEDS_ATTENTION",evidenceRef:`held-result-unreadable:${dispatch.eventId}`,incidentKind:"RESULT_REPLAY_FAILED"}});state=reduced.state;}
              results.push({projectId,runId,workItemId,action:"HELD_RESULT_UNREADABLE",errorCode:error?.code||"PROJECT_RECOVERY_REPLAY_FAILED"});continue;
            }
          }
          if(receipt?.payload?.structuredOutput&&receipt.payload.projectId===projectId&&receipt.payload.runId===runId&&receipt.payload.workItemId===workItemId){
            try{const replayed=await this.resultProcessor({runtime,dispatchedState:state,item,accepted:receipt.payload,invokeKey:dispatch.payload.invokeKey,recovery:true});state=replayed.state;results.push({projectId,runId,workItemId,action:"HELD_RESULT_REPLAYED"});continue;}
            catch(error){
              const latest=await runtime.readRunState(runId);
              if(latest.activeWorkItemIds.includes(workItemId)){const reduced=await runtime.applyCommand({runId,expectedStateRevision:latest.stateRevision,command:{type:"RECOVER_WORK",workItemId,decision:"NEEDS_ATTENTION",evidenceRef:`held-result-replay-failed:${reference}`,incidentKind:"RESULT_REPLAY_FAILED"}});state=reduced.state;}
              results.push({projectId,runId,workItemId,action:"HELD_RESULT_REPLAY_FAILED",errorCode:error?.code||"PROJECT_RECOVERY_REPLAY_FAILED"});continue;
            }
          }
        }
        if((!continuation?.threadId||!continuation?.turnId)&&!(startupPaused&&!continuation?.threadId)){results.push({projectId,runId,workItemId,action:"HELD_OUTCOME_UNCONFIRMED"});continue;}
        const observation=continuation?.threadId&&continuation?.turnId?await this.operationObserver?.({projectId,runId,workItemId,threadId:continuation.threadId,turnId:continuation.turnId,startupPaused:true}):null;
        const terminal=startupPaused&&!continuation?.threadId||observation?.state==="stopped"||String(observation?.evidenceRef||"").startsWith("provider:terminal:");
        if(!terminal){results.push({projectId,runId,workItemId,action:"HELD_TURN_UNCONFIRMED"});continue;}
        const latest=await runtime.readRunState(runId);if(!latest.activeWorkItemIds.includes(workItemId))continue;
        if(!latest.interruptRequested){const interrupted=await runtime.applyCommand({runId,expectedStateRevision:latest.stateRevision,command:{type:"REQUEST_INTERRUPT"}});state=interrupted.state;}else state=latest;
        const settled=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"INTERRUPT_WORK",workItemId}});state=settled.state;
        results.push({projectId,runId,workItemId,action:"HELD_TURN_SETTLED"});
      }
      state=await runtime.readRunState(runId);
      if(!state.activeWorkItemIds.length&&!state.mutationLease&&state.controlIntent.action==="STOP"&&["RUNNING","WAITING"].includes(state.status)){
        const paused=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"PAUSE"}});state=paused.state;results.push({projectId,runId,action:"USER_STOP_SETTLED"});
      }else if(!state.activeWorkItemIds.length&&!state.mutationLease&&state.controlIntent.action==="PAUSE"&&["RUNNING","WAITING"].includes(state.status)){
        const paused=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"PAUSE"}});state=paused.state;results.push({projectId,runId,action:"USER_PAUSE_SETTLED"});
      }
      if(state.resumeRequestedAt&&state.status==="PAUSED"&&!state.activeWorkItemIds.length&&!state.mutationLease){
        const resumed=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"RESUME"}});state=resumed.state;results.push({projectId,runId,action:"QUEUED_RESUME_APPLIED"});
      }
      return results;
    }
    const legacyExecutor={projectId:"p-c14b2",runId:"run-10061cd03ac319de99128a8464a083b12d6d8201",taskId:"implementation-70c8be83547f916902138f94",executorWorkItemId:"work-ba19437d-8c8c-47ee-8e48-20c2b5b407aa",thinkerWorkItemId:"work-06a70ae0-4d8a-463b-9661-c75c8627778e",issueId:"issue-d86e3216-d49d-4fa8-969d-6ff5333ab3c0",blockedReceiptRef:"project-turns/p-c14b2/01a0d50e-3713-7dc3-8f18-188bd17ffc55/01a0d50e-37ea-7c83-b590-6ebf94952ea0.json"};
    const legacyBlocked=projectId===legacyExecutor.projectId&&runId===legacyExecutor.runId&&state.taskId===legacyExecutor.taskId&&state.stage==="TECH"&&state.status==="NEEDS_ATTENTION"&&state.activeIncident?.kind==="DISPATCH_FAILED"&&state.activeIncident.status==="OPEN"&&String(state.activeIncident.evidenceRef||"").includes("PROJECT_CONTEXT_REQUIRED_MISSING")&&!state.pauseRequested&&!state.interruptRequested&&!state.activeIncident.pauseOnResolve&&state.activeWorkItemIds.length===0&&state.workItems[legacyExecutor.executorWorkItemId]?.state==="DONE"&&state.workItems[legacyExecutor.thinkerWorkItemId]?.state==="WAITING"&&state.issues[legacyExecutor.issueId]?.evidenceRef===legacyExecutor.blockedReceiptRef;
    if(!startupPaused&&legacyBlocked&&this.receiptStore){
      try{
        const receipt=await this.receiptStore.read(legacyExecutor.blockedReceiptRef);
        if(receipt.payload?.projectId!==projectId||receipt.payload?.runId!==runId||receipt.payload?.workItemId!==legacyExecutor.executorWorkItemId||receipt.payload?.structuredOutput?.outcome!=="blocked")throw recoveryError("The original blocked executor receipt does not match the confirmed legacy run.");
        const reconciled=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"RECONCILE_LEGACY_BLOCKED_EXECUTOR",executorWorkItemId:legacyExecutor.executorWorkItemId,thinkerWorkItemId:legacyExecutor.thinkerWorkItemId,blockedReceiptRef:legacyExecutor.blockedReceiptRef,issueId:legacyExecutor.issueId}});
        state=reconciled.state;results.push({projectId,runId,workItemId:legacyExecutor.executorWorkItemId,action:"LEGACY_BLOCKED_EXECUTOR_CONTINUED"});
      }catch(error){results.push({projectId,runId,workItemId:legacyExecutor.executorWorkItemId,action:"LEGACY_BLOCKED_EXECUTOR_RECONCILE_FAILED",errorCode:error?.code||"PROJECT_RECOVERY_RECONCILE_FAILED"});}
    }
    const acceptedUserIssueIncident=state.status==="NEEDS_ATTENTION"&&state.activeIncident?.kind==="PLANNER_FAILED"&&state.activeIncident.status==="OPEN"&&state.userAcceptance&&!state.userAcceptance.activeAcceptanceId&&!state.userAcceptance.items.some(item=>item.status==="PENDING")&&Object.values(state.issues).some(issue=>issue.status==="OPEN"&&/^user-acceptance:\d+$/u.test(issue.scope||""));
    if(acceptedUserIssueIncident){
      try{const reconciled=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"RECONCILE_ACCEPTED_USER_ISSUES",evidenceRef:state.activeIncident.evidenceRef}});state=reconciled.state;results.push({projectId,runId,action:"ACCEPTED_USER_ISSUES_RECONCILED"});}
      catch(error){results.push({projectId,runId,action:"ACCEPTED_USER_ISSUES_RECONCILE_FAILED",errorCode:error?.code||"PROJECT_RECOVERY_RECONCILE_FAILED"});}
    }
    const legacyReceiptIncident=state.status==="NEEDS_ATTENTION"&&state.activeIncident?.status==="OPEN"&&["PROJECT_MUTATION_RECEIPT_MISSING","PROJECT_MUTATION_NOT_OBSERVED"].some(code=>String(state.activeIncident.evidenceRef||"").includes(code));
    if(legacyReceiptIncident&&this.receiptStore&&this.resultProcessor){
      const waiting=Object.values(state.workItems).find(item=>item.state==="WAITING"&&item.waitReason==="RECOVERY"&&item.mutating);
      const receipt=waiting?await this.receiptStore.latestForWorkItem?.({projectId,runId,workItemId:waiting.workItemId}):null;
      const dispatch=waiting?[...events].reverse().find(event=>event.type==="DISPATCH_STARTED"&&event.workItemId===waiting.workItemId&&event.generation===state.generation&&event.payload?.attemptNo===waiting.attemptNo):null;
      if(receipt&&dispatch&&["complete","fixed"].includes(receipt.payload?.structuredOutput?.outcome)){
        try{
          const reopened=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"RECONCILE_RECOVERY_RESULT",workItemId:waiting.workItemId,evidenceRef:receipt.reference}});state=reopened.state;
          const replayed=await this.resultProcessor({runtime,dispatchedState:state,item:state.workItems[waiting.workItemId],accepted:receipt.payload,invokeKey:dispatch.payload.invokeKey,recovery:true});state=replayed.state;results.push({projectId,runId,workItemId:waiting.workItemId,action:"LEGACY_MUTATION_RESULT_RECONCILED"});
        }catch(error){
          const current=await runtime.readRunState(runId).catch(()=>null),currentItem=current?.workItems?.[waiting.workItemId];
          if(current&&currentItem?.state==="RUNNING"){const held=await runtime.applyCommand({runId,expectedStateRevision:current.stateRevision,command:{type:"RECOVER_WORK",workItemId:waiting.workItemId,decision:"NEEDS_ATTENTION",evidenceRef:`legacy-result-reconcile-failed:${receipt.reference}`,incidentKind:"RESULT_REPLAY_FAILED"}});state=held.state;}
          results.push({projectId,runId,workItemId:waiting.workItemId,action:"LEGACY_MUTATION_RESULT_RECONCILE_FAILED",errorCode:error?.code||"PROJECT_RECOVERY_REPLAY_FAILED"});
        }
      }
    }
    for(const workItemId of [...state.activeWorkItemIds]) {
      const item=state.workItems[workItemId];
      if(!item||item.state!=="RUNNING")continue;
      const dispatch=[...events].reverse().find(event=>event.type==="DISPATCH_STARTED"&&event.workItemId===workItemId&&event.generation===state.generation&&event.payload?.attemptNo===item.attemptNo);
      const received=dispatch&&events.find(event=>event.type==="RESULT_RECEIVED"&&event.workItemId===workItemId&&event.payload?.dispatchEventId===dispatch.eventId);
      if(received){
        try{
          if(!this.receiptStore||!this.resultProcessor)throw recoveryError("Durable result replay is not configured.");
          const reference=received.payload?.rawResultRef||received.payloadRef;
          const receipt=await this.receiptStore.read(reference);
          if(receipt.payload.projectId!==projectId||receipt.payload.runId!==runId||receipt.payload.workItemId!==workItemId)throw recoveryError("Durable result receipt does not belong to the recovered WorkItem.");
          const replayed=await this.resultProcessor({runtime,dispatchedState:state,item,accepted:receipt.payload,recovery:true});
          state=replayed.state;results.push({projectId,runId,workItemId,action:"RESULT_REPLAYED"});continue;
        }catch(error){
          const reduced=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"RECOVER_WORK",workItemId,decision:"NEEDS_ATTENTION",evidenceRef:`result-replay-failed:${received.eventId}`,incidentKind:"RESULT_REPLAY_FAILED"}});
          state=reduced.state;results.push({projectId,runId,workItemId,action:"RESULT_REPLAY_FAILED",errorCode:error?.code||"PROJECT_RECOVERY_REPLAY_FAILED"});continue;
        }
      }
      const continuation=await this.receiptStore?.readContinuation?.({projectId,runId,workItemId});
      if(dispatch&&continuation?.invokeKey===dispatch.payload?.invokeKey&&["turn-running","interrupted"].includes(continuation.phase)&&continuation.threadId&&continuation.turnId&&this.receiptStore&&this.resultProcessor){
        const reference=`project-turns/${projectId}/${continuation.threadId}/${continuation.turnId}.json`;
        const saved=await this.receiptStore.read(reference).catch(error=>error?.code==="PROJECT_TURN_RECEIPT_MISSING"?null:Promise.reject(error));
        if(saved?.payload?.structuredOutput&&saved.payload.projectId===projectId&&saved.payload.runId===runId&&saved.payload.workItemId===workItemId){
          try{
            const replayed=await this.resultProcessor({runtime,dispatchedState:state,item,accepted:saved.payload,invokeKey:dispatch.payload.invokeKey,recovery:true});
            state=replayed.state;results.push({projectId,runId,workItemId,action:"SAVED_TURN_REPLAYED"});continue;
          }catch(error){results.push({projectId,runId,workItemId,action:"SAVED_TURN_REPLAY_FAILED",errorCode:error?.code||"PROJECT_RECOVERY_REPLAY_FAILED"});}
        }
      }
      let observation=null;
      if(dispatch&&typeof this.operationObserver==="function")observation=await this.operationObserver({projectId,runId,workItemId,invokeKey:dispatch.payload.invokeKey,threadId:continuation?.threadId||null,turnId:continuation?.invokeKey===dispatch.payload.invokeKey?continuation?.turnId||null:null,startupPaused});
      if(observation?.state==="active"){results.push({projectId,runId,workItemId,action:"OBSERVED_ACTIVE"});continue;}
      if(startupPaused&&["indeterminate","unavailable"].includes(observation?.state)){results.push({projectId,runId,workItemId,action:"RECOVERY_UNCONFIRMED"});continue;}
      if(continuation?.threadId){
        await this.receiptStore.updateContinuation?.({projectId,runId,workItemId,patch:{phase:"recovered"}});
        const shouldAutoResume=!startupPaused&&state.pauseRequested!==true&&state.interruptRequested!==true;
        if(state.interruptRequested!==true){const requested=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"REQUEST_INTERRUPT"}});state=requested.state;}
        const interrupted=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"INTERRUPT_WORK",workItemId}});
        state=interrupted.state;
        if(shouldAutoResume&&state.status==="PAUSED"){const resumed=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"RESUME"}});state=resumed.state;}
        results.push({projectId,runId,workItemId,action:shouldAutoResume?"CONTINUATION_RESUMED":"CONTINUATION_PAUSED",threadId:continuation.threadId});
        continue;
      }
      const decision=item.mutating?"NEEDS_ATTENTION":"REDISPATCH";
      let evidenceRef=observation?.evidenceRef||`recovery:${dispatch?.eventId||workItemId}`,supervised=false;
      if(!startupPaused&&item.mutating&&this.supervisorProvider){try{const review=await this.supervisorProvider({projectId,runId,item,dispatch,observation,events});if(review?.evidenceRef)evidenceRef=review.evidenceRef;supervised=true;}catch(error){results.push({projectId,runId,workItemId,action:"SUPERVISOR_FAILED",errorCode:error?.code||"PROJECT_SUPERVISOR_FAILED"});}}
      const reduced=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"RECOVER_WORK",workItemId,decision,evidenceRef}});
      state=reduced.state;results.push({projectId,runId,workItemId,action:decision,...(supervised?{supervised:true}:{})});
    }
    return results;
  }
}

module.exports={ProjectRecoveryService};
