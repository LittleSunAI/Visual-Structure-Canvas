"use strict";

const TRANSIENT_CONTROL_ERRORS=new Set(["connection_closed","rpc_timeout","rpc_closed","app_server_stopped","process_stopped","transport_closed","econnreset","etimedout","account_switch_interrupted"]);

// Control owns interruption and continuation, never the choice of workflow stage.
// The durable run is authoritative; this map only coalesces concurrent wake-ups.
class ProjectRunControl {
  constructor({store,runtimeProvider,receipts,observe,processResult,isRunning,wake,proveStopped=null,onError=()=>{}}){
    Object.assign(this,{store,runtimeProvider,receipts,observe,processResult,isRunning,wake,proveStopped,onError});
    this.pending=new Map();this.reconciling=new Map();this.unsettled=new Map();this.closed=false;
  }
  close(){this.closed=true;}
  hasInFlightWork(state){
    // activeWorkItemIds also contains a revision queued by an accepted check.
    // That work needs admission; it is not an old provider turn to wait for.
    return Boolean(state.mutationLease)||state.activeWorkItemIds.some(id=>["RUNNING","CHECKING"].includes(state.workItems[id]?.state)||this.isRunning(state.projectId,state.runId,id));
  }
  hasUnsettledStopWork(state){
    return this.hasInFlightWork(state)||state.activeWorkItemIds.some(id=>state.workItems[id]?.state!=="QUEUED"||state.workItems[id]?.attemptNo!==0);
  }
  retryPending(projectIds){
    for(const [key,entry] of this.unsettled){
      if(!projectIds.includes(entry.projectId)){this.unsettled.delete(key);continue;}
      this.schedule(entry.projectId,entry.runId);
    }
  }
  schedule(projectId,runId){
    if(this.closed)return;
    const key=`${projectId}/${runId}`;
    if(this.pending.has(key)){this.pending.get(key).dirty=true;return;}
    const entry={dirty:false};this.pending.set(key,entry);
    setImmediate(async()=>{
      try{do{entry.dirty=false;await this.reconcile(projectId,runId);}while(entry.dirty&&!this.closed);}
      catch(error){this.onError({projectId,runId,error});}
      finally{this.pending.delete(key);}
    });
  }
  async requestResume({projectId,runId,state,runtime,beforeCommit}){
    const result=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"REQUEST_RESUME"},...(beforeCommit?{beforeCommit}:{})});
    this.schedule(projectId,runId);
    return result;
  }
  reconcile(projectId,runId){
    const key=`${projectId}/${runId}`;
    if(this.reconciling.has(key))return this.reconciling.get(key);
    const operation=this.settle(projectId,runId).catch(async error=>{
      if(error.code!=="PROJECT_STORE_REVISION_CONFLICT"){
        const runtime=await this.runtimeProvider(projectId),state=await runtime.readRunState(runId);
        if(state.resumeRequestedAt)await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:TRANSIENT_CONTROL_ERRORS.has(String(error.code||"").toLowerCase())?"CONTROL_RETRY_WAIT":"CONTROL_FAILED",reason:String(error.message)}}).catch(()=>{});
      }
      throw error;
    }).finally(async()=>{
      this.reconciling.delete(key);
      const state=await this.store.readRunState(projectId,runId).catch(()=>null);
      if(state?.executionStopProofRequired||state?.resumeRequestedAt||state?.controlIntent&&(state.activeWorkItemIds.length||state.controlIntent.action==="STOP"&&!['STOPPED','COMPLETED'].includes(state.status)))this.unsettled.set(key,{projectId,runId});
      else this.unsettled.delete(key);
    });
    this.reconciling.set(key,operation);return operation;
  }
  async settle(projectId,runId){
    if(this.closed)return;
    const runtime=await this.runtimeProvider(projectId);
    let state=await runtime.readRunState(runId);
    const task=await this.store.readTask(projectId,state.taskId);
    if(!task||!["ACTIVE","DELETING"].includes(task.recordStatus))return;
    if(!state.controlIntent){
      if(task.recordStatus==="ACTIVE"&&state.resumeRequestedAt&&!this.hasInFlightWork(state)){
        await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"FINISH_RESUME"}});
        if(!this.closed)this.wake(projectId);
      }
      return;
    }
    // Soft pause leaves the current native callback/result owner untouched.
    // Its normal commit reaches the scheduler's existing safe boundary. A
    // superseded fast interrupt remains latched until that exact work settles.
    if(state.executionControl?.action==="PAUSE_BOUNDARY"&&!state.interruptRequested&&!state.resumeRequestedAt&&!state.executionStopProofRequired
      &&Object.values(state.workItems).some(item=>this.isRunning(projectId,runId,item.workItemId)))return;
    const resumeToken=task.recordStatus==="ACTIVE"?state.resumeRequestedAt:null;
    const resumeRevision=state.executionControl?.revision;
    const sameResume=value=>Boolean(resumeToken&&value.resumeRequestedAt===resumeToken&&value.executionControl?.revision===resumeRevision);
    const events=await this.store.readRunEvents(projectId,runId);
    for(const original of Object.values(state.workItems)){
      if(!["RUNNING","WAITING"].includes(original.state))continue;
      if(original.state==="WAITING"&&!["INTERRUPTED","RECOVERY"].includes(original.waitReason))continue;
      const workItemId=original.workItemId;
      // A live callback owns its result. Never race a second replay against it.
      if(this.isRunning(projectId,runId,workItemId))continue;
      const continuation=await this.receipts.readContinuation({projectId,runId,workItemId,includeBaseline:false});
      const dispatch=[...events].reverse().find(event=>event.type==="DISPATCH_STARTED"&&event.workItemId===workItemId&&event.generation===state.generation);
      const received=dispatch&&events.find(event=>event.type==="RESULT_RECEIVED"&&event.workItemId===workItemId&&event.payload?.dispatchEventId===dispatch.eventId);
      const bound=continuation&&dispatch&&continuation.invokeKey===dispatch.payload?.invokeKey;
      const recordedTurn=bound&&["turn-running","interrupted"].includes(continuation.phase)&&continuation.threadId&&continuation.turnId;
      const reference=received?.payload?.rawResultRef||received?.payloadRef||(recordedTurn?`project-turns/${projectId}/${continuation.threadId}/${continuation.turnId}.json`:null);
      let receipt=null;
      if(reference)receipt=await this.receipts.read(reference).catch(error=>error.code==="PROJECT_TURN_RECEIPT_MISSING"?null:Promise.reject(error));
      if(receipt&&(receipt.payload.projectId!==projectId||receipt.payload.runId!==runId||receipt.payload.workItemId!==workItemId||continuation?.threadId&&receipt.payload.threadId!==continuation.threadId||recordedTurn&&receipt.payload.turnId!==continuation.turnId))throw new Error("Сохранённый ответ относится к другой работе.");
      // Restoring a deleted task preserves its files/chat, but does not publish
      // an answer belonging to the lifecycle that was explicitly deleted.
      if(receipt&&(receipt.payload.taskLifecycleRevision||0)!==(task.lifecycleRevision||0))receipt=null;
      let terminal=original.state==="WAITING"&&original.waitReason==="INTERRUPTED"||Boolean(receipt?.payload?.structuredOutput)||Boolean(bound&&continuation.phase==="interrupted");
      if(!terminal&&continuation?.threadId){
        const observation=await this.observe({projectId,runId,workItemId,threadId:continuation.threadId,turnId:bound?continuation.turnId:null,phase:continuation.phase,startupPaused:true});
        if(resumeToken&&observation?.state==="unavailable"){
          const latest=await runtime.readRunState(runId);
          if(sameResume(latest))await runtime.applyCommand({runId,expectedStateRevision:latest.stateRevision,command:{type:"CONTROL_FAILED",reason:`Прежний чат недоступен: ${observation.reason||"Codex не открыл сохранённый ID."}`}});
          return;
        }
        if(resumeToken&&observation?.reason){
          const latest=await runtime.readRunState(runId);
          if(sameResume(latest))state=(await runtime.applyCommand({runId,expectedStateRevision:latest.stateRevision,command:{type:"CONTROL_RETRY_WAIT",reason:`Ожидается связь с прежним чатом: ${observation.reason}`}})).state;
        }
        terminal=observation?.state==="stopped"||observation?.outcome==="terminal"||String(observation?.evidenceRef||"").startsWith("provider:terminal:");
        if(terminal&&continuation.startUnconfirmed&&!continuation.turnId&&(!observation?.turnId||observation.turnId===continuation.lastTurnId)&&Date.now()-Date.parse(continuation.startRequestedAt||"")<10000)terminal=false;
      }
      // No selected chat means preparation never reached turn/start. A known
      // chat with an unknown start must instead be observed, not guessed idle.
      if(!continuation?.threadId)terminal=true;
      if(!terminal)continue;
      state=await runtime.readRunState(runId);
      if(!state.controlIntent&&(!resumeToken||!sameResume(state)))return;
      let item=state.workItems[workItemId];
      if(item?.state==="RUNNING"){
        if(!state.interruptRequested)state=(await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"REQUEST_INTERRUPT"}})).state;
        state=(await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"INTERRUPT_WORK",workItemId}})).state;
      }else if(item?.waitReason==="RECOVERY"&&state.activeIncident?.kind==="UNKNOWN_MUTATING_EFFECT"){
        state=(await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"SETTLE_INTERRUPTED_RECOVERY",workItemId}})).state;
      }
      if(state.executionStopProofRequired)continue;
      if(!resumeToken||!sameResume(state)||this.closed)continue;
      if(receipt?.payload?.structuredOutput){
        item=state.workItems[workItemId];
        const type=item.waitReason==="RECOVERY"?"RECONCILE_RECOVERY_RESULT":"REPLAY_HELD_RESULT";
        if(type==="RECONCILE_RECOVERY_RESULT"&&state.controlIntent)state=(await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"RELEASE_HOLD_FOR_REPLAY"}})).state;
        const reopened=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type,workItemId,evidenceRef:receipt.reference}});
        try{state=(await this.processResult({runtime,dispatchedState:reopened.state,item:reopened.state.workItems[workItemId],accepted:receipt.payload,invokeKey:dispatch.payload.invokeKey,recovery:true})).state;}
        catch(error){
          const latest=await runtime.readRunState(runId);
          if(latest.activeWorkItemIds.includes(workItemId))await runtime.applyCommand({runId,expectedStateRevision:latest.stateRevision,command:{type:"RECOVER_WORK",workItemId,decision:"NEEDS_ATTENTION",incidentKind:"RESULT_REPLAY_FAILED",evidenceRef:`result-replay-failed:${reference}`}});
          throw error;
        }
      }
    }
    state=await runtime.readRunState(runId);
    if(state.executionStopProofRequired){
      if(this.hasInFlightWork(state)||!this.proveStopped)return;
      const revision=state.stateRevision,proof=await this.proveStopped(projectId,state);
      const latest=await runtime.readRunState(runId);
      if(this.closed||latest.stateRevision!==revision||proof?.effectStopped!==true||proof.effectActive!==false||proof.unknown===true)return;
      state=(await runtime.applyCommand({runId,expectedStateRevision:revision,command:{type:"CONFIRM_EXECUTION_STOP",expectedControlRevision:state.executionControl?.revision||0}})).state;
      // Re-read the desired intent and the held receipt after process proof.
      // Applying a stored result before this proof could race a surviving writer.
      return this.settle(projectId,runId);
    }
    if(!this.closed&&state.controlIntent?.action==="STOP"&&!state.resumeRequestedAt&&!this.hasUnsettledStopWork(state)&&!['STOPPED','COMPLETED'].includes(state.status)&&this.proveStopped){
      const revision=state.stateRevision,proof=await this.proveStopped(projectId,state);
      const latest=await runtime.readRunState(runId);
      // The proof is for this exact held revision; concurrent resume/cancel or
      // a late result must be observed again before the native STOP commits.
      if(proof?.effectStopped===true&&proof.effectActive===false&&proof.unknown!==true&&latest.stateRevision===revision&&latest.controlIntent?.action==="STOP"&&!latest.resumeRequestedAt&&!this.hasUnsettledStopWork(latest)){
        await runtime.applyCommand({runId,expectedStateRevision:revision,command:{type:"STOP"}});return;
      }
    }
    if(this.closed||!resumeToken||!sameResume(state)||this.hasInFlightWork(state))return;
    if(state.status==="PAUSED"||state.status==="NEEDS_ATTENTION"&&["DISPATCH_FAILED","PLANNER_FAILED","PREPARATION_FAILED","FINAL_CHECK_SWEEP_LIMIT"].includes(state.activeIncident?.kind)){
      await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"RESUME"}});
      this.wake(projectId);
    }else if(!state.controlIntent){
      await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command:{type:"FINISH_RESUME"}});this.wake(projectId);
    }
  }
}

function projectRunControlView(run){
  const active=Boolean(run.activeWorkItemIds?.length||run.mutationLease||run.executionStopProofRequired),held=run.controlIntent,terminal=["COMPLETED","STOPPED"].includes(run.status);
  const general=run.executionControl;
  const state=terminal?run.status:run.resumeRequestedAt?"RESUMING":run.controlError?"NEEDS_ATTENTION":held?(active?(general?.action==="PAUSE_BOUNDARY"&&!run.interruptRequested&&!run.executionStopProofRequired?"PAUSE_PENDING":"STOPPING"):held.action==="STOP"?"STOPPED":"PAUSED"):run.status;
  const labels={COMPLETED:"Завершена",STOPPED:"Остановлена",RESUMING:"Продолжаем…",STOPPING:"Останавливается…",PAUSE_PENDING:"Пауза после текущего шага",PAUSED:"На паузе",RUNNING:"Выполняется",WAITING:"Ожидает",NEEDS_ATTENTION:"Требуется внимание"};
  return {state,label:state==="RESUMING"&&run.controlError?"Ожидает связь":labels[state]||state,error:run.controlError||null,canResume:!terminal&&!run.resumeRequestedAt&&Boolean(held||["PAUSED","NEEDS_ATTENTION"].includes(run.status)),canPause:!terminal&&(general?general.action!=="PAUSE_BOUNDARY":!held&&!run.resumeRequestedAt),canStop:!terminal&&(general?general.action!=="INTERRUPT_NOW":!held||held.action!=="STOP"||Boolean(run.resumeRequestedAt))};
}
module.exports={ProjectRunControl,projectRunControlView};
