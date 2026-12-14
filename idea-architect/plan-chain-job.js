"use strict";

const path=require("path"),crypto=require("crypto");
const {sha256,now}=require("./atomic-store");
const {exactPlanTerminal}=require("./plan-checkpoint-proof");
const {invariant}=require('../multi-project/errors'),{physicalPath}=require('../multi-project/model-source-permissions');

const stopped=(intent)=>Object.assign(new Error(intent==="stop"?"Подготовка плана остановлена пользователем.":"Подготовка плана приостановлена."),{code:intent==="stop"?"PLAN_STOPPED":"PLAN_PAUSED"});
const sameHashes=(left,right)=>{const keys=Object.keys(left||{});return keys.length===Object.keys(right||{}).length&&keys.every(key=>left[key]===right[key]);};
const manualControl=record=>record?.control_intent&&(record.control_intent==="stop"||!record.control_reason||record.control_reason==="user");

// This is the durable record of one PLAN chain, not a capacity lease or a new scheduler.
class PlanChainJob {
  constructor({store,workspaceId,planId,projectPath,chatService,turnAdapter=null}={}){
    Object.assign(this,{store,workspaceId,planId,projectPath,chatService,turnAdapter});
    const storageKey=store.paths.planStorageKey(workspaceId,planId);
    this.operationId=`plan-${storageKey.length<=64?storageKey:sha256(storageKey).slice(0,20)}`;
    this.ownerId=`plan:${planId}`;this.abort=new AbortController();this.record=null;
  }
  observeModel(operation){return this.turnAdapter?.observeModel?this.turnAdapter.observeModel(operation):operation();}
  async save(patch,mutate=null,options={}){this.record=await this.store.recordOperation(this.workspaceId,{operation_id:this.operationId,...patch},mutate,options);return this.record;}
  async nativePlanOwner(kind){
    const plan=await this.store.readPlanMetadataReadonly?.(this.workspaceId,this.planId);
    if(typeof this.chatService.inspectNativePlanProcesses==='function')invariant(plan?.metadata?.idea_workspace_id===this.workspaceId&&plan.metadata.plan_id===this.planId,'NATIVE_STOP_UNCONFIRMED','Native PLAN role metadata is unavailable.');
    return {workspaceId:this.workspaceId,planId:this.planId,operationId:this.operationId,kind,profile:plan?.metadata?.profile||'PLAN',technicalWorkspaceId:plan?.metadata?.technical_workspace_id||null};
  }
  async validateNativeThread({threadId,turnId=null,legacyTurnId=null,unstarted=false,nativePlanOwner=null},expected,previous=null){
    const current=await this.store.getOperation(this.workspaceId,this.operationId),checkpoint=current?.checkpoint,binding=current?.queue_invocation;
    invariant(current?.operation_kind==='PLAN_CHAIN'&&current.idea_workspace_id===this.workspaceId&&current.plan_workspace_id===this.planId&&physicalPath(current.project_path)===physicalPath(this.projectPath)&&checkpoint?.threadId===threadId&&checkpoint.tag===expected.tag&&checkpoint.signature===expected.signature&&checkpoint.kind===expected.kind&&(!turnId||checkpoint.turnId===turnId),'NATIVE_STOP_UNCONFIRMED','Native PLAN checkpoint changed while inspecting its role.');
    if(nativePlanOwner){const currentOwner=await this.nativePlanOwner(checkpoint.kind);invariant(nativePlanOwner.profile===currentOwner.profile&&nativePlanOwner.technicalWorkspaceId===currentOwner.technicalWorkspaceId,'NATIVE_STOP_UNCONFIRMED','PLAN role profile or technical scope changed.');invariant(nativePlanOwner.workspaceId===this.workspaceId&&nativePlanOwner.planId===this.planId&&nativePlanOwner.operationId===this.operationId&&nativePlanOwner.kind===checkpoint.kind,'NATIVE_STOP_UNCONFIRMED','PLAN thread owner differs from its native operation.');}
    if(expected.binding)invariant(binding?.projectId===expected.binding.projectId&&binding.commandId===expected.binding.commandId&&binding.sourceRoot===physicalPath(this.projectPath)&&binding.documentRoot===physicalPath(this.store.paths.workspace(this.workspaceId).root),'NATIVE_STOP_UNCONFIRMED','Native PLAN process roots or cycle changed.');
    if(unstarted)invariant(['prepared','rejected'].includes(checkpoint.status)&&!checkpoint.turnId,'NATIVE_STOP_UNCONFIRMED','PLAN thread was not confirmed unstarted.');
    if(legacyTurnId&&checkpoint.turnId!==legacyTurnId&&!(previous?.threadId===threadId&&previous.kind===checkpoint.kind&&previous.turnId===legacyTurnId)){
      const plan=await this.store.readPlanMetadataReadonly(this.workspaceId,this.planId),role=checkpoint.kind==='PLAN_AUTHOR'?'author':'reviewer',response=plan?.metadata?.['last_'+role+'_response'];
      invariant(plan?.metadata?.[role+'_thread_id']===threadId&&response?.threadId===threadId&&response.turnId===legacyTurnId,'NATIVE_STOP_UNCONFIRMED','Unowned legacy PLAN thread has no exact saved role response.');
    }
  }
  async inspectProcesses({stop=false}={}){
    if(typeof this.chatService.inspectNativePlanProcesses!=='function')return null;
    let checkpoint=this.record?.checkpoint;
    if(!checkpoint?.threadId){invariant(!checkpoint||["prepared","rejected"].includes(checkpoint.status),"NATIVE_STOP_UNCONFIRMED","PLAN dispatched role has no native thread identity.");return null;}
    if(!checkpoint.turnId&&['prepared','rejected'].includes(checkpoint.status))return {effectStopped:true,effectActive:false,notStarted:true};
    if(!checkpoint.turnId){
      const observed=await this.observeModel(()=>this.chatService.reconcileIdeaArchitectRoleCheckpoint(checkpoint));
      invariant(observed.turnId,'NATIVE_STOP_UNCONFIRMED','PLAN dispatch has no confirmed native turn identity.');
      await this.save({},current=>{invariant(current.checkpoint?.tag===checkpoint.tag&&current.checkpoint.signature===checkpoint.signature,'NATIVE_STOP_UNCONFIRMED','PLAN dispatch changed before turn recovery.');return {checkpoint:{...current.checkpoint,turnId:observed.turnId}};});checkpoint=this.record.checkpoint;
    }
    const expected={...checkpoint,binding:this.record.queue_invocation},nativePlanOwner=await this.nativePlanOwner(checkpoint.kind),validateReceipt=input=>this.validateNativeThread({...input,threadId:checkpoint.threadId,turnId:checkpoint.turnId,nativePlanOwner},expected);
    const proof=await this.chatService.inspectNativePlanProcesses({projectRoot:this.projectPath,nativePlanOwner,checkpoint,stop,validateReceipt});
    invariant(proof?.effectStopped&&!proof.effectActive&&!proof.unknown,'NATIVE_STOP_UNCONFIRMED','PLAN native terminal descendants are still active or unknown.');return proof;
  }
  async begin({resume=false}={}){
    const previous=await this.store.getOperation(this.workspaceId,this.operationId);
    if(previous&&(previous.operation_kind!=="PLAN_CHAIN"||previous.plan_workspace_id!==this.planId||previous.idea_workspace_id&&previous.idea_workspace_id!==this.workspaceId||previous.checkpoint&&!['prepared','dispatching','running','completed','interrupted','rejected'].includes(previous.checkpoint.status)))throw Object.assign(new Error("PLAN checkpoint owner/status mismatch; исходная запись сохранена."),{code:"PLAN_CHECKPOINT_INVALID"});
    this.record=previous;
    if(manualControl(previous)&&!resume)throw stopped(previous.control_intent);
    if(previous?.checkpoint&&["dispatching","running"].includes(previous.checkpoint.status)){
      if(typeof this.chatService.reconcileIdeaArchitectRoleCheckpoint!=="function")throw Object.assign(new Error("Состояние прежнего модельного хода неизвестно. Новое назначение не отправлено."),{code:"PLAN_TURN_UNCONFIRMED"});
      const recovered=await this.observeModel(()=>this.chatService.reconcileIdeaArchitectRoleCheckpoint(previous.checkpoint));
      const checkpoint=exactPlanTerminal(previous.checkpoint,recovered);
      if(!checkpoint)throw Object.assign(new Error("Прежний модельный ход ещё не завершён. Продолжение остаётся в прежнем чате."),{code:"PLAN_TURN_UNCONFIRMED"});
      await this.save({checkpoint});
    }
    if(this.record?.checkpoint?.threadId&&this.record.checkpoint.turnId)await this.inspectProcesses({stop:true});
    await this.turnAdapter?.reconcile?.(this);
    if(!previous?.model_profile)await this.observeModel(()=>this.chatService.ensureConnected?.());
    const profile=previous?.model_profile||this.captureModelProfile();
    await this.save({operation_kind:"PLAN_CHAIN",idea_workspace_id:this.workspaceId,plan_workspace_id:this.planId,project_path:this.projectPath,model_profile:profile,started_at:previous?.started_at||now(),last_error:null},current=>{
      if(current.control_intent&&((manualControl(current)&&!resume)||current.control_intent!==previous?.control_intent||current.control_requested_at!==previous?.control_requested_at))throw stopped(current.control_intent);
      return {status:"RUNNING",control_intent:null};
    });
  }
  captureModelProfile(){
    if(typeof this.chatService.resolveIdeaArchitectModel!=="function")return null;
    const selected=this.chatService.resolveIdeaArchitectModel();return {modelId:selected.model.id,reasoningEffort:selected.effort};
  }
  async boundary(){
    const current=await this.store.getOperation(this.workspaceId,this.operationId);
    if(current?.control_intent)throw stopped(current.control_intent);
    if(this.abort.signal.aborted)throw stopped(this.record?.control_intent||"pause");
    if(current)this.record=current;
    if(['completed','interrupted'].includes(current?.checkpoint?.status))await this.inspectProcesses({stop:true});
  }
  signature(options){return sha256(JSON.stringify({kind:options.kind,stage:options.stage,text:options.text}));}
  reusable(options){const checkpoint=this.record?.checkpoint;return checkpoint&&!checkpoint.applied&&checkpoint.signature===this.signature(options)&&sameHashes(checkpoint.input_hashes,options.planInputHashes)&&["completed","interrupted","prepared"].includes(checkpoint.status);}
  async turn(options,invoke){
    await this.boundary();const signature=this.signature(options),previous=this.record?.checkpoint;
    if(this.reusable(options)&&previous.status==="completed")return previous.result;
    const token=crypto.randomBytes(8).toString("hex"),tag=`PLAN assignment ${this.operationId}/${token}`;
    await this.save({checkpoint:{signature,kind:options.kind,status:"prepared",threadId:options.threadId||null,turnId:null,tag,prepared_at:now(),input_hashes:options.planInputHashes||null,assignment:options.planAssignment||null,result:null,applied:false}});
    const expected={...this.record.checkpoint,binding:this.record.queue_invocation},nativePlanOwner=await this.nativePlanOwner(options.kind);
    const checkpointOptions={...options,nativePlanOwner,validateNativePlanBinding:input=>this.validateNativeThread({...input,nativePlanOwner},expected,previous),signal:this.abort.signal,modelProfile:this.record.model_profile,text:`${options.text}\n\n${tag}`,
      onThreadCreated:async threadId=>{await options.onThreadCreated?.(threadId);await this.save({checkpoint:{...this.record.checkpoint,threadId}});},
      onDispatching:async()=>{await this.boundary();await this.save({checkpoint:{...this.record.checkpoint,status:"dispatching"}});},
      onDispatchCanceled:async()=>{await this.save({checkpoint:{...this.record.checkpoint,status:"prepared"}});},
      onStarted:async details=>{await this.save({checkpoint:{...this.record.checkpoint,status:"running",threadId:details.threadId,turnId:details.turnId}});await this.turnAdapter?.recordExecutionStarted?.(this,details);await options.onStarted?.(details);if(this.abort.signal.aborted){if(typeof this.chatService.inspectNativePlanProcesses==="function")await this.inspectProcesses({stop:true});else await this.chatService.stopIdeaArchitectOperation?.({projectPath:this.projectPath,workspaceId:this.workspaceId,operationId:this.ownerId});}}
    };
    const operation=async()=>{await this.boundary();const result=await this.observeModel(()=>invoke(checkpointOptions));await this.save({checkpoint:{...this.record.checkpoint,status:"completed",result,completed_at:now()}});await this.inspectProcesses({stop:true});return result;};
    try{
      const result=this.turnAdapter?await this.turnAdapter({job:this,signal:this.abort.signal},operation):await operation();
      return result;
    }catch(error){
      // A local cancellation/timeout is not proof that the provider has stopped writing.
      const terminal=error.code==="turn_interrupted"||error.code==="turn_failed";
      const checkpoint=this.record.checkpoint;
      await this.save({status:"PAUSED",checkpoint:{...checkpoint,status:terminal?"interrupted":checkpoint.status},last_error:{code:error.code||null,message:String(error.message||error),at:now()}}).catch(()=>{});
      throw error;
    }
  }
  async applied(){if(this.record?.checkpoint)await this.save({checkpoint:{...this.record.checkpoint,applied:true}});await this.boundary();}
  async control(intent,{reason="user"}={}){
    if(!["pause","stop"].includes(intent))throw new Error("Unknown PLAN control.");
    await this.save({},current=>(current.control_intent==="stop"&&intent==="pause"||manualControl(current)&&reason!=="user")?{}:{control_intent:intent,status:intent==="stop"?"STOPPED":"PAUSED",control_reason:reason,control_requested_at:now()});
    if(this.record?.checkpoint?.threadId&&typeof this.chatService.inspectNativePlanProcesses==='function'){try{await this.inspectProcesses({stop:true});}finally{this.abort.abort();}return this.record;}
    this.abort.abort();
    const stoppedTurn=await this.chatService.stopIdeaArchitectOperation?.({projectPath:this.projectPath,workspaceId:this.workspaceId,operationId:this.ownerId});
    if(!stoppedTurn?.stopped&&["dispatching","running"].includes(this.record?.checkpoint?.status)){
      try{const interrupted=await this.chatService.interruptIdeaArchitectRoleCheckpoint?.(this.record.checkpoint);if(interrupted?.turnId&&!this.record.checkpoint.turnId)await this.save({checkpoint:{...this.record.checkpoint,turnId:interrupted.turnId}});}
      catch(error){const recovered=await this.chatService.reconcileIdeaArchitectRoleCheckpoint?.(this.record.checkpoint),checkpoint=exactPlanTerminal(this.record.checkpoint,recovered);if(!checkpoint)throw error;await this.save({checkpoint});await this.turnAdapter?.reconcile?.(this);}
    }
    return this.record;
  }
  async finish(error=null){
    return this.save({finished_at:now(),last_error:error?{code:error.code||null,message:String(error.message||error),at:now()}:null},current=>({status:current.control_intent==="stop"?"STOPPED":current.control_intent||error?"PAUSED":"COMMITTED"}));
  }
  projection(projectId){
    const checkpoint=this.record?.checkpoint,paused=["PAUSED","STOPPED"].includes(this.record?.status),uncertain=!this.running&&["dispatching","running"].includes(checkpoint?.status);
    return {projectId,ownerType:"idea-architect",ownerId:this.ownerId,workspaceId:this.workspaceId,operationId:this.operationId,planWorkspaceId:this.planId,projectPath:this.projectPath,threadId:checkpoint?.threadId||null,turnId:checkpoint?.turnId||null,status:uncertain?"unconfirmed":paused?"paused":this.abort.signal.aborted?"pausing":this.record?.waiting_for?"queued-capacity":"running",rawStatus:this.record?.status||"PREPARING",revision:Date.parse(this.record?.updated_at)||0,durable:true};
  }
}

module.exports={PlanChainJob,sameHashes};
