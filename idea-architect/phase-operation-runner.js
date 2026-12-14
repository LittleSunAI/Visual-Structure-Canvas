"use strict";

const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");
const {sha256} = require("./atomic-store");
const {definition} = require("./stage-policy");

function operationId() { return `op-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`; }
function patchPhaseOperation(store,workspaceId,operation,patch){return store.recordOperation(workspaceId,{...operation,...patch},current=>({...current,...patch}));}

const TRANSITION_AUDIT_OUTPUT_SCHEMA = Object.freeze({
  type:"object",
  additionalProperties:false,
  properties:{outcome:{type:"string",enum:["READY_TO_ENTER","NEEDS_WORK"]},message:{type:"string"}},
  required:["outcome","message"]
});

function transitionAuditResult(result) {
  const direct=result?.structuredOutput;
  if (direct && ["READY_TO_ENTER","NEEDS_WORK"].includes(direct.outcome) && typeof direct.message === "string") return direct;
  try {
    const parsed=JSON.parse(String(result?.response || ""));
    return ["READY_TO_ENTER","NEEDS_WORK"].includes(parsed?.outcome) && typeof parsed.message === "string" ? parsed : null;
  } catch (_) { return null; }
}

function publicModelTurn(result) {
  if (!result) return null;
  return {
    threadId:result.threadId || null,
    turnId:result.turnId || null,
    modelId:result.modelId || null,
    reasoningEffort:result.reasoningEffort || null,
    usage:result.usage ? {...result.usage} : null
  };
}

class PhaseOperationRunner {
  constructor({chatService, promptLibrary} = {}) {
    this.chatService = chatService;
    this.promptLibrary = promptLibrary;
    this.localExecutions = new Set();
  }

  async worktreeFingerprint(root) {
    const rows=[];
    const visit=async directory=>{for(const entry of await fs.readdir(directory,{withFileTypes:true}).catch(()=>[])){const absolute=path.join(directory,entry.name);if(entry.isDirectory()){if(!entry.name.startsWith(".idea-"))await visit(absolute);}else if(entry.isFile()&&/\.md$/i.test(entry.name)){const relative=path.relative(root,absolute).replace(/\\/g,"/");rows.push(`${relative}:${sha256(await fs.readFile(absolute))}`);}}};
    await visit(root);return `sha256:${sha256(rows.sort().join("\n"))}`;
  }

  executionActivityReadonly(){
    if(this.localExecutions.size>1000)throw Object.assign(Error('Native Idea operation activity exceeds its bound.'),{code:'CENTER_READ_LIMIT'});
    const active=[...this.localExecutions].filter(frame=>frame.active&&frame.modelWaits===0);if(active.some(frame=>frame.captureError||frame.projectId!==frame.store.projectId||frame.storeRoot!==frame.store.paths.root))throw Object.assign(Error('Native Idea operation local binding is unavailable.'),{code:'CENTER_LOCAL_ACTIVITY_UNAVAILABLE'});return active.map(frame=>({projectId:frame.projectId,ownerType:'idea-architect',ownerId:frame.operationId,status:'running'}));
  }
  activityChanged(frame){try{this.chatService?.emit?.('idea-phase-activity-changed',{projectId:frame.projectId,ownerType:'idea-architect',ownerId:frame.operationId});}catch{}}
  async execute(request){
    const {store,workspaceId,operation}=request;
    const captureError=typeof store?.projectId!=='string'||!store.projectId||typeof store.paths?.root!=='string'||typeof workspaceId!=='string'||!workspaceId||typeof operation?.operation_id!=='string'||!operation.operation_id;
    const frame={store,captureError,projectPath:request.projectPath||this.chatService?.projectContextService?.getContext?.().currentProjectDirectory||null,projectId:store?.projectId,storeRoot:store?.paths?.root,workspaceId,operationId:operation.operation_id,active:true,modelWaits:0};this.localExecutions.add(frame);this.activityChanged(frame);
    try{return await this.executeNative({...request,activity:frame});}finally{frame.active=false;this.localExecutions.delete(frame);this.activityChanged(frame);}
  }
  async executeNative({store,workspaceId,operation,label=null,activity}) {
    let current=operation;
    const transaction=await store.getTransaction(workspaceId,current.transaction_id);
    if(!transaction){const error=new Error("Сохранённая транзакция перехода не найдена.");error.code="TRANSITION_TRANSACTION_MISSING";throw error;}
    const workspace=await store.getWorkspace(workspaceId),stage=current.stage,promptKind=current.prompt_kind,promptName=current.prompt_name,kind=current.operation_kind;
    const stageInstructions=require('./stage-instruction-parts');
    const instructionSet=stageInstructions.selection(workspace.metadata),part=stageInstructions.renderParts(instructionSet);
    const prompt=promptKind==="transition"?await this.promptLibrary.transition(promptName,instructionSet):await this.promptLibrary.adaptation(promptName);
    const auditPrompt=promptKind==="transition"?await this.promptLibrary.transitionAudit(instructionSet):null;
    if(instructionSet&&current.prompt_hash!==`sha256:${sha256(prompt)}`)throw Object.assign(Error('Saved transition and Idea Architect instructions no longer match.'),{code:'IDEA_STAGE_INSTRUCTION_CHANGED'});
    if(current.assistant_settings){
      const saved=current.assistant_settings,technical=workspace.technicalWorkspaces.find(row=>row.technical_workspace_id===current.technical_workspace_id);
      if(saved.autonomyMode!==technical?.autonomy_mode||saved.accessMode!==(workspace.metadata.access_mode||'partial')||saved.transitionPromptHash!==`sha256:${sha256(prompt)}`||saved.auditPromptHash!==(auditPrompt?`sha256:${sha256(auditPrompt)}`:null))throw Object.assign(Error('Настройки или инструкции принятого технического перехода изменились.'),{code:'STALE_REVISION',nativeDispatchNotStarted:!current.native_execution_checkpoint});
    }
    const documents=definition(stage).documents.join(", ");
    const developerInstructions=[prompt.trim(),part('outputDocuments',{documents}),part('outputBoundary'),part('transactionBoundary'),part('isolatedOperation')].join("\n\n---\n\n");
    const update=async patch=>(current=await patchPhaseOperation(store,workspaceId,current,patch));
    const turn=async({text,outputSchema=null,developer=developerInstructions,turnKind=kind,title=label||current.label||"Операция Idea Architect"})=>{
      await store.restoreTransactionReadOnlyInputs(workspaceId,current.transaction_id);
      activity.modelWaits++;this.activityChanged(activity);
      try{const invoke=async signal=>this.chatService.runIdeaArchitectOperation({signal,userRulesLocale:instructionSet?.locale,...require('./phase-turn-proof').phaseTurnBinding({store,workspaceId,operation:current,projectPath:activity.projectPath}),projectPath:activity.projectPath,workspaceId,operationId:current.operation_id,technicalWorkspaceId:current.technical_workspace_id||null,kind:turnKind,title,text,stage,...(current.model_profile?{selectedProfile:current.model_profile}:{}),accessMode:workspace.metadata.access_mode||"partial",transactionRoot:transaction.worktree,instructionRoot:this.promptLibrary.root,developerInstructions:developer,outputSchema,threadId:current.thread_id||null,replaceMissingThread:true,preserveThread:true,onThreadCreated:async threadId=>{await update({thread_id:threadId});},onStarted:async turnId=>{current=(await (this.turnAdapter?.recordExecutionStarted?this.turnAdapter.recordExecutionStarted({store,workspaceId,operationId:current.operation_id},{threadId:current.thread_id,turnId}):store.recordExecutionStarted(workspaceId,current.operation_id,{threadId:current.thread_id,turnId}))).operation;this.activityChanged(activity);}});return this.turnAdapter?await this.turnAdapter({store,workspaceId,operationId:current.operation_id,conversation:false},invoke):await invoke(null);}finally{activity.modelWaits--;this.activityChanged(activity);}
    };
    try{
      if(operation.current_step==='PUBLISH'&&current.thread_id){
        const checkpoint=current.native_execution_checkpoint?.reference;
        if(!checkpoint?.turnId||checkpoint.threadId!==current.thread_id||typeof this.chatService.confirmIdeaArchitectPhaseStopped!=='function')throw Object.assign(Error('Saved publication has no exact native stopped-turn proof.'),{code:'NATIVE_STOP_UNCONFIRMED',nativeEffectUnknown:true,nativeThreadId:current.thread_id,nativeTurnId:checkpoint?.turnId||null});
        const binding=require('./phase-turn-proof').phaseTurnBinding({store,workspaceId,operation:current,projectPath:activity.projectPath});
        await this.chatService.confirmIdeaArchitectPhaseStopped({projectRoot:activity.projectPath,nativePhaseOwner:binding.nativePhaseOwner,checkpoint:{threadId:checkpoint.threadId,turnId:checkpoint.turnId},validateReceipt:binding.validateNativePhaseBinding,stop:false,expectedStatus:'completed'});
      }
      if(!["AUDIT","CORRECTION","PUBLISH"].includes(current.current_step)){
        await update({status:"RUNNING",current_step:"TRANSFORM",last_error:null});
        const result=await turn({text:part(promptName==='IDEA_TO_TECHNICAL'?'transformCommand':'operationCommand')});
        await update({status:"RUNNING",current_step:auditPrompt?"AUDIT":"PUBLISH",thread_id:result.threadId||current.thread_id,last_turn_id:result.turnId||null,model_id:result.modelId||null,reasoning_effort:result.reasoningEffort||null,usage:result.usage||null});
      }
      while(auditPrompt&&current.current_step!=="PUBLISH"){
        if(current.current_step==="CORRECTION"){
          const correction=await turn({text:part('correctTransition',{message:current.transition_audit?.message||part('checkTransfer')}),turnKind:`${kind}_CORRECTION`,title:`Исправление перехода · ${label||current.label||""}`});
          await update({status:"RUNNING",current_step:"AUDIT",thread_id:correction.threadId||current.thread_id,last_turn_id:correction.turnId||null,usage:correction.usage||null});
        }
        const inputs=Object.keys(transaction.read_only_input_hashes||{}).join(", ")||part('transitionSource');
        const auditDeveloper=[auditPrompt.trim(),part('transitionScope',{source:current.source_stage,target:stage}),part('targetDocuments',{documents}),part('transitionInputs',{files:inputs}),part('auditBoundary')].join("\n\n---\n\n");
        await update({status:"RUNNING",current_step:"AUDIT",last_error:null});
        const auditModel=await turn({text:part('auditCommand'),outputSchema:TRANSITION_AUDIT_OUTPUT_SCHEMA,developer:auditDeveloper,turnKind:`${kind}_AUDIT`,title:`Проверка перехода · ${label||current.label||""}`});
        const audit=transitionAuditResult(auditModel);
        if(!audit){const error=new Error("Проверка перехода не вернула проверяемый структурированный итог.");error.code="TRANSITION_AUDIT_INVALID";throw error;}
        const fingerprint=await this.worktreeFingerprint(transaction.worktree),same=Boolean(current.transition_audit?.outcome==="NEEDS_WORK"&&current.transition_audit?.message===audit.message&&current.transition_audit?.fingerprint===fingerprint);
        await update({thread_id:auditModel.threadId||current.thread_id,last_turn_id:auditModel.turnId||null,transition_audit:{...audit,fingerprint,thread_id:auditModel.threadId||null,turn_id:auditModel.turnId||null,model_id:auditModel.modelId||null,usage:auditModel.usage||null,prompt_hash:`sha256:${sha256(auditPrompt)}`}});
        if(audit.outcome==="READY_TO_ENTER"){await update({current_step:"PUBLISH"});break;}
        if(same){const error=new Error(`Переход приостановлен: проверка повторила то же замечание без изменения документов: ${audit.message}`);error.code="TRANSITION_NO_PROGRESS";throw error;}
        await update({current_step:"CORRECTION"});
      }
      await this.turnAdapter?.boundary?.({store,workspaceId,operationId:current.operation_id});
      await update({status:"COMMITTING",current_step:"PUBLISH",last_error:null});
      const journal=await store.commitTransaction(workspaceId,current.transaction_id);
      const completed=await update({status:"COMMITTED",completed_at:new Date().toISOString(),changed_documents:journal.changed_documents||[],committed_revision:journal.revision,last_error:null});
      if(!completed.queue_invocation)await this.chatService.deleteIdeaArchitectOperationThread?.(completed.thread_id);
      return {operation:completed,journal,model:{threadId:completed.thread_id||null,turnId:completed.last_turn_id||null,modelId:completed.model_id||null,reasoningEffort:completed.reasoning_effort||null,usage:completed.usage||null},transitionAudit:completed.transition_audit?{outcome:completed.transition_audit.outcome,message:completed.transition_audit.message}:null};
    }catch(error){
      await update({status:"PAUSED",last_error:{message:String(error?.message||error),code:error?.code||null}}).catch(()=>{});
      throw error;
    }
  }

  async prepare({store,workspaceId,stage,technicalWorkspaceId=null,kind,promptKind,promptName,expectedRevision=null,forceRevision=false,label,operationId:ownedId=null,transactionId=null,assertCurrent,assistantCreation=null,assistantSettings=null}){
    assertCurrent?.();
    const instructionSet=promptKind==="transition"?require('./stage-instruction-parts').selection((await store.getWorkspace(workspaceId)).metadata):null;
    const prompt=promptKind==="transition"?await this.promptLibrary.transition(promptName,instructionSet):await this.promptLibrary.adaptation(promptName);
    const transaction=await store.prepareTransaction(workspaceId,stage,{technicalWorkspaceId,kind,expectedRevision,forceRevision,transactionId,assertCurrent});
    const operation=await store.recordOperation(workspaceId,{operation_id:ownedId||operationId(),operation_kind:kind,prompt_kind:promptKind,prompt_name:promptName,prompt_hash:`sha256:${sha256(prompt)}`,source_stage:promptName==="IDEA_TO_TECHNICAL"?"IDEA":null,target_stage:stage,stage,technical_workspace_id:technicalWorkspaceId,source_revision:transaction.source_idea_revision??transaction.base_revision,target_base_revision:transaction.base_revision,source_document_hashes:{...(transaction.read_only_input_hashes||{})},transaction_id:transaction.transaction_id,label,status:"PREPARING",current_step:"TRANSFORM",started_at:new Date().toISOString(),...(assistantCreation?{assistant_creation:assistantCreation,assistant_settings:assistantSettings,model_profile:assistantSettings.selectedProfile}:{})},null,{assertCurrent});
    return operation;
  }
  async run(request){
    const projectPath=request.projectPath||this.chatService?.projectContextService?.getContext?.().currentProjectDirectory||null,operation=await this.prepare(request);
    return this.execute({store:request.store,workspaceId:request.workspaceId,operation,label:request.label,projectPath});
  }

  async resume({store,workspaceId,operationId,label=null,projectPath:providedProjectPath=null}){
    const projectPath=providedProjectPath||this.chatService?.projectContextService?.getContext?.().currentProjectDirectory||null;
    const operation=await store.getOperation(workspaceId,operationId);
    if(!operation)throw new Error("Сохранённая операция перехода не найдена.");
    if(!["PREPARING","RUNNING","PAUSED","COMMITTING"].includes(operation.status))throw new Error("Эту операцию перехода уже нельзя продолжить.");
    return this.execute({store,workspaceId,operation,label:label||operation.label,projectPath});
  }
}

module.exports = {PhaseOperationRunner, TRANSITION_AUDIT_OUTPUT_SCHEMA, transitionAuditResult, publicModelTurn,patchPhaseOperation};
