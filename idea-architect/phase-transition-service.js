"use strict";

const fs = require("fs/promises");
const path = require("path");
const {AsyncLocalStorage}=require('node:async_hooks');
const {IDEA_STAGE} = require("./constants");
const {sha256} = require("./atomic-store");
const {patchPhaseOperation}=require("./phase-operation-runner");

function sessionKey(stage, technicalWorkspaceId = null) { return `${stage}:${technicalWorkspaceId || "idea"}`; }

const TECHNICAL_STARTUP_DOCUMENTS = Object.freeze([
  "final/TECHNICAL_DESIGN.md",
  "DECISIONS.md",
  "RISKS_AND_GAPS.md"
]);
const MAX_STARTUP_DOCUMENT_BYTES = 256 * 1024;
const MAX_STARTUP_CONTEXT_BYTES = 384 * 1024;

async function buildTechnicalStartupPrompt(transactionRoot,instructionSet=null) {
  const part=require("./stage-instruction-parts").renderParts(instructionSet);
  const blocks=[];
  let totalBytes=0;
  for(const relative of TECHNICAL_STARTUP_DOCUMENTS){
    const file=path.join(transactionRoot,...relative.split("/"));
    const stat=await fs.lstat(file).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
    if(!stat||!stat.isFile()||stat.isSymbolicLink())throw new Error(`Не удалось безопасно подготовить стартовый TECH-контекст: ${relative}.`);
    if(stat.size>MAX_STARTUP_DOCUMENT_BYTES)throw new Error(`TECH-документ слишком велик для полного стартового контекста: ${relative}.`);
    const content=await fs.readFile(file);
    const text=content.toString("utf8");
    if(!Buffer.from(text,"utf8").equals(content))throw new Error(`TECH-документ не является UTF-8: ${relative}.`);
    totalBytes+=content.length;
    if(totalBytes>MAX_STARTUP_CONTEXT_BYTES)throw new Error("Комплект TECH-документов слишком велик для полного стартового контекста.");
    const marker=`TECH-DOCUMENT:${relative}`;
    if(text.includes(`<<<END-${marker}>>>`))throw new Error(`TECH-документ содержит служебный разделитель: ${relative}.`);
    blocks.push([
      `<<<${marker} bytes=${content.length} sha256=${sha256(content)}>>>`,
      text,
      `<<<END-${marker}>>>`
    ].join("\n"));
  }
  return [part('technicalStartup'),part('startupContext'),blocks.join("\n\n")].join("\n\n");
}

class PhaseTransitionService {
  constructor({runner, storeProvider, activateStage, startWorkingStage, reconcileStartup,projectRootProvider=null,captureActivation=null} = {}) {
    Object.assign(this, {runner, storeProvider, activateStage, startWorkingStage, reconcileStartup,projectRootProvider,captureActivation});
    this.activationScope=new AsyncLocalStorage();
    this.activeWorkspaces=new Set();
    this.activeStartups=new Set();
  }

  async guarded(workspaceId,operation,{activationBinding=undefined}={}){const store=this.storeProvider(),key=JSON.stringify([store.projectId,store.paths?.root,workspaceId]),binding=activationBinding===undefined?this.captureActivation?.(workspaceId)||null:activationBinding;if(this.activeWorkspaces.has(key))throw new Error("Технический переход уже выполняется.");this.activeWorkspaces.add(key);try{return await this.activationScope.run({binding},async()=>{await require("./deletion-fence").assertAccepting(store.paths.workspace(workspaceId).root);return operation();});}finally{this.activeWorkspaces.delete(key);}}

  async enqueueTechnical({workspaceId,operationId=null,technicalWorkspaceId=null,expectedRevision=null}){
    const projectPath=this.projectRootProvider?.()||null,store=this.storeProvider(),activationBinding=this.captureActivation?.(workspaceId)||null;
    const prepared=await this.guarded(workspaceId,async()=>{
      const workspace=await store.getWorkspace(workspaceId),operations=await store.listOperations(workspaceId),unfinished=new Set(['PREPARING','RUNNING','PAUSED','COMMITTING']);
      let operation=operationId?operations.find(row=>row.operation_id===operationId):technicalWorkspaceId?operations.find(row=>row.operation_kind==='TRANSITION_TECHNICAL'&&row.technical_workspace_id===technicalWorkspaceId):operations.find(row=>row.operation_kind==='TRANSITION_TECHNICAL'&&unfinished.has(row.status));
      if(operationId&&!operation||technicalWorkspaceId&&!operation)throw new Error('Сохранённый технический переход не найден.');
      if(!operation&&workspace.metadata.current_stage==='IDEA')operation=operations.find(row=>row.operation_kind==='TRANSITION_TECHNICAL'&&row.status==='COMMITTED'&&workspace.technicalWorkspaces.some(technical=>technical.technical_workspace_id===row.technical_workspace_id)&&workspace.sessions.stages?.[sessionKey('TECHNICAL',row.technical_workspace_id)]?.status!=='ACTIVE');
      if(operation){
        if(operation.operation_kind!=='TRANSITION_TECHNICAL'||!['COMMITTED',...unfinished].includes(operation.status))throw new Error('Этот переход нельзя продолжить.');
        const technical=workspace.technicalWorkspaces.find(row=>row.technical_workspace_id===operation.technical_workspace_id);if(!technical)throw new Error('Техническая проработка этого перехода не найдена.');
        const session=workspace.sessions.stages?.[sessionKey('TECHNICAL',operation.technical_workspace_id)];if(operation.status==='COMMITTED'&&session?.status==='ACTIVE'&&session.last_turn_id)return{completed:{...technical,startup_completed:true,already_completed:true}};
        return{operation};
      }
      const technical=await store.createTechnicalWorkspace(workspaceId,{expectedIdeaRevision:expectedRevision,activate:false});
      return{operation:await this.runner.prepare({store,workspaceId,stage:'TECHNICAL',technicalWorkspaceId:technical.technical_workspace_id,kind:'TRANSITION_TECHNICAL',promptKind:'transition',promptName:'IDEA_TO_TECHNICAL',expectedRevision:technical.workspace_revision,label:'Подготовка технической основы'})};
    },{activationBinding});
    if(prepared.completed)return prepared.completed;
    return this.queueAdapter.run(this.queueService,{store,projectPath,workspaceId,operationId:prepared.operation.operation_id,resume:Boolean(operationId||prepared.operation.queue_invocation)},()=>this.guarded(workspaceId,()=>this.continueTechnicalUnlocked({workspaceId,operationId:prepared.operation.operation_id}),{activationBinding}));
  }

  async freshStageSession(store, workspaceId, stage, technicalWorkspaceId = null) {
    await store.updateStageSession(workspaceId, sessionKey(stage, technicalWorkspaceId), {
      thread_id:null,
      instruction_hash:null,
      last_turn_id:null,
      last_outcome:null,
      last_message:null,
      last_revision:null,
      last_usage:null,
      model_id:null,
      status:"STARTING"
    });
  }

  async toTechnical({workspaceId, expectedRevision = null} = {}) {
    if(this.queueAdapter&&!this.queueAdapter.isNative())return this.enqueueTechnical({workspaceId,expectedRevision});
    return this.guarded(workspaceId,()=>this.toTechnicalUnlocked({workspaceId,expectedRevision}));
  }

  async toTechnicalUnlocked({workspaceId, expectedRevision = null} = {}) {
    const projectPath=this.projectRootProvider?.()||null;
    const store = this.storeProvider();
    const pending=await store.pendingOperation(workspaceId,"TRANSITION_TECHNICAL");
    if(pending)return this.continueTechnicalUnlocked({workspaceId,operationId:pending.operation_id});
    const before = await store.getWorkspace(workspaceId);
    const technical = await store.createTechnicalWorkspace(workspaceId, {expectedIdeaRevision:expectedRevision, activate:false});
    let result;
    try {
      result = await this.runner.run({
        store,
        projectPath,
        workspaceId,
        stage:IDEA_STAGE.TECHNICAL,
        technicalWorkspaceId:technical.technical_workspace_id,
        kind:"TRANSITION_TECHNICAL",
        promptKind:"transition",
        promptName:"IDEA_TO_TECHNICAL",
        expectedRevision:technical.workspace_revision,
        label:"Подготовка технической основы"
      });
    } catch (error) {
      await store.updateMetadata(workspaceId, {current_stage:before.metadata.current_stage, active_technical_workspace_id:before.metadata.active_technical_workspace_id || null}).catch(() => {});
      throw error;
    }
    return this.completeTechnical({store,workspaceId,technicalWorkspaceId:technical.technical_workspace_id,result});
  }

  async completeTechnical({store,workspaceId,technicalWorkspaceId,result}) {
    const before=await store.getWorkspace(workspaceId);
    const session=before.sessions.stages?.[sessionKey(IDEA_STAGE.TECHNICAL,technicalWorkspaceId)]||{};
    if(!session.thread_id&&session.status!=="STARTING"&&session.status!=="ACTIVE")await this.freshStageSession(store, workspaceId, IDEA_STAGE.TECHNICAL, technicalWorkspaceId);
    await store.updateMetadata(workspaceId, {current_stage:IDEA_STAGE.TECHNICAL, active_technical_workspace_id:technicalWorkspaceId});
    const startup = await this.startTechnicalStage({store,workspaceId,technicalWorkspaceId,parentOperationId:result?.operation?.operation_id||null});
    const workspace = await store.getWorkspace(workspaceId);
    return {...workspace.technicalWorkspaces.find(item => item.technical_workspace_id === technicalWorkspaceId), transition:result, startup_completed:startup.completed, startup_error:startup.error};
  }

  startupOperationId(technicalWorkspaceId) { return `technical-startup-${technicalWorkspaceId}`.slice(0,96); }

  async ensureStartupOperation({store,workspaceId,technicalWorkspaceId,parentOperationId=null}) {
    const operationId=this.startupOperationId(technicalWorkspaceId);
    const parent=parentOperationId?await store.getOperation(workspaceId,parentOperationId):null;
    let operation=await store.getOperation(workspaceId,operationId);
    if(operation&&["PREPARING","RUNNING","PAUSED","COMMITTING","COMMITTED"].includes(operation.status)){
      if(parent?.model_profile&&JSON.stringify(parent.model_profile)!==JSON.stringify(operation.model_profile))throw this.unconfirmedPhase(Object.assign(Error('Сохранённая модель первого технического ответа отличается от родительского перехода.'),{code:'NATIVE_STOP_UNCONFIRMED'}),operation);
      if(parentOperationId)return this.bindStartup({store,workspaceId,parentOperationId,operation});
      if(operation.phase_parent)try{return (await store.readPhaseStartupBindingReadonly(workspaceId,operation.phase_parent.operationId,operation.operation_id)).child;}catch(error){throw this.unconfirmedPhase(error,operation);}
      return operation;
    }
    const workspace=await store.getWorkspace(workspaceId);
    const technical=workspace.technicalWorkspaces.find(item=>item.technical_workspace_id===technicalWorkspaceId);
    if(!technical)throw new Error("Техническая проработка для запуска диалога не найдена.");
    const session=workspace.sessions.stages?.[sessionKey(IDEA_STAGE.TECHNICAL,technicalWorkspaceId)]||{};
    const transaction=await store.prepareTransaction(workspaceId,IDEA_STAGE.TECHNICAL,{technicalWorkspaceId,kind:"TECHNICAL_STARTUP",expectedRevision:Number(technical.workspace_revision||technical.revision)});
    operation=await store.recordOperation(workspaceId,{
      operation_id:operationId,
      operation_kind:"TECHNICAL_STARTUP",
      stage:IDEA_STAGE.TECHNICAL,
      technical_workspace_id:technicalWorkspaceId,
      source_revision:transaction.base_revision,
      transaction_id:transaction.transaction_id,
      client_request_id:`technical-startup:${workspaceId}:${technicalWorkspaceId}`,
      thread_id:session.thread_id||null,
      last_turn_id:session.last_turn_id||null,
      label:"Запуск технического диалога",
      status:"PREPARING",
      current_step:"START_CHAT",
      started_at:new Date().toISOString(),
      last_error:null,
      ...(parent?.model_profile?{model_profile:parent.model_profile,assistant_stage_settings:{autonomyMode:parent.assistant_settings.autonomyMode,accessMode:parent.assistant_settings.accessMode}}:{})
    });
    await store.updateStageSession(workspaceId,sessionKey(IDEA_STAGE.TECHNICAL,technicalWorkspaceId),{status:"STARTING",startup_operation_id:operation.operation_id});
    return parentOperationId?this.bindStartup({store,workspaceId,parentOperationId,operation}):operation;
  }

  unconfirmedPhase(error,operation){return Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:operation?.thread_id||null,nativeTurnId:operation?.native_execution_checkpoint?.reference?.turnId||operation?.last_turn_id||null});}
  async bindStartup({store,workspaceId,parentOperationId,operation}){
    try{return (await store.linkPhaseStartup(workspaceId,parentOperationId,operation.operation_id)).child;}catch(error){throw this.unconfirmedPhase(error,operation);}
  }

  // Cancellation/restart/source invalidation cannot destroy the transaction or
  // thread while its exact saved turn may still own a process. No recovery or
  // implicit thread claim is allowed when that native ACK is missing.
  async confirmCleanup({store,workspaceId,operation,projectPath}){
    const fail=message=>{throw this.unconfirmedPhase(Object.assign(Error(message),{code:'NATIVE_STOP_UNCONFIRMED'}),operation);};
    const checkpoint=operation.native_execution_checkpoint?.reference;
    const assertUnchanged=async()=>{
      const current=await store.readOperationReadonly(workspaceId,operation.operation_id,{maxBytes:4*1024*1024});
      if(JSON.stringify(current)!==JSON.stringify(operation))fail('Phase target changed before destructive cleanup.');
    };
    await assertUnchanged();
    if((operation.thread_id||checkpoint)&&!require('./phase-cycle-proof').readinessNotDispatched(operation)){
      if(!projectPath||!checkpoint?.turnId||checkpoint.threadId!==operation.thread_id||typeof this.runner?.chatService?.confirmIdeaArchitectPhaseStopped!=='function')fail('Phase cleanup requires its exact native turn ACK and process proof.');
      const binding=require('./phase-turn-proof').phaseTurnBinding({store,workspaceId,operation,projectPath,conversation:operation.operation_kind!=='TRANSITION_TECHNICAL'});
      try{
        const proof=await this.runner.chatService.confirmIdeaArchitectPhaseStopped({projectRoot:projectPath,nativePhaseOwner:binding.nativePhaseOwner,checkpoint:{threadId:checkpoint.threadId,turnId:checkpoint.turnId},validateReceipt:binding.validateNativePhaseBinding,stop:true});
        if(proof?.effectStopped!==true||proof.effectActive!==false||proof.unknown!==false)fail('Phase process stop is not confirmed for cleanup.');
      }catch(error){throw this.unconfirmedPhase(error,operation);}
    }
    await assertUnchanged();return assertUnchanged;
  }

  async cleanupTransition({store,workspaceId,operation,projectPath,status,lastError}){
    const unchanged=await this.confirmCleanup({store,workspaceId,operation,projectPath});
    if(operation.thread_id&&operation.operation_kind==='TRANSITION_TECHNICAL'){await unchanged();await this.runner.chatService.deleteIdeaArchitectOperationThread(operation.thread_id);}
    if(operation.transaction_id){await unchanged();await store.abortTransaction(workspaceId,operation.transaction_id);}
    if(operation.technical_workspace_id&&operation.operation_kind==='TRANSITION_TECHNICAL'){await unchanged();await store.discardInitializingTechnicalWorkspace(workspaceId,operation.technical_workspace_id);}
    return store.recordOperation(workspaceId,{operation_id:operation.operation_id},current=>{
      if(JSON.stringify(current)!==JSON.stringify(operation))throw this.unconfirmedPhase(Object.assign(Error('Phase changed before cleanup receipt.'),{code:'NATIVE_STOP_UNCONFIRMED'}),operation);
      return{status,completed_at:new Date().toISOString(),last_error:lastError};
    });
  }

  async finalizeCommittedStartup({store,workspaceId,technicalWorkspaceId,operation}) {
    if(operation.phase_parent)try{operation=(await store.readPhaseStartupBindingReadonly(workspaceId,operation.phase_parent.operationId,operation.operation_id)).child;}catch(error){throw Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:operation.thread_id||null,nativeTurnId:operation.last_turn_id||null});}
    const key=sessionKey(IDEA_STAGE.TECHNICAL,technicalWorkspaceId),workspace=await store.getWorkspace(workspaceId),session=workspace.sessions.stages?.[key]||{};
    const threadId=operation.thread_id||session.thread_id||null;
    let turnId=operation.last_turn_id||session.last_turn_id||null;
    if(threadId&&(!turnId||operation.native_execution_checkpoint)&&this.reconcileStartup){
      const remote=await this.reconcileStartup({store,workspaceId,technicalWorkspaceId,operation:{...operation,thread_id:threadId}});
      if(operation.native_execution_checkpoint&&(remote?.status!=='completed'||!remote.turnId||turnId&&remote.turnId!==turnId))throw Object.assign(Error('Committed technical startup has no exact stopped completed turn.'),{code:'NATIVE_STOP_UNCONFIRMED',nativeEffectUnknown:true,nativeThreadId:threadId,nativeTurnId:operation.native_execution_checkpoint.reference?.turnId||turnId});
      if(remote?.status==="completed"&&remote.turnId){
        turnId=remote.turnId;
        operation=await patchPhaseOperation(store,workspaceId,operation,{thread_id:threadId,last_turn_id:turnId});
      }
    }
    if(!threadId||!turnId)return{completed:false,error:"Первый технический ответ сохранён, но его чат пока не удалось подтвердить. Повторная отправка остановлена.",operation};
    await store.updateStageSession(workspaceId,key,{
      thread_id:threadId,
      stage:IDEA_STAGE.TECHNICAL,
      technical_workspace_id:technicalWorkspaceId,
      status:"ACTIVE",
      startup_operation_id:operation.operation_id,
      last_turn_id:turnId,
      last_usage:operation.usage||session.last_usage||null,
      model_id:operation.model_id||session.model_id||null,
      instruction_hash:operation.instruction_hash||session.instruction_hash||null
    });
    return {completed:true,error:null,operation};
  }

  async startTechnicalStage({store=this.storeProvider(),workspaceId,technicalWorkspaceId,parentOperationId=null}) {
    if(this.queueAdapter&&!this.queueAdapter.isNative()){
      const operation=await this.ensureStartupOperation({store,workspaceId,technicalWorkspaceId,parentOperationId});
      if(operation.phase_parent)return this.enqueueTechnical({workspaceId,operationId:operation.phase_parent.operationId});
      const projectPath=this.projectRootProvider?.()||null,activationBinding=this.captureActivation?.(workspaceId)||null;
      return this.queueAdapter.run(this.queueService,{store,projectPath,workspaceId,operationId:operation.operation_id,resume:Boolean(operation.queue_invocation)},()=>this.activationScope.run({binding:activationBinding},()=>this.startTechnicalStage({store,workspaceId,technicalWorkspaceId})));
    }
    if(!this.activationScope.getStore())return this.activationScope.run({binding:this.captureActivation?.(workspaceId)||null},()=>this.startTechnicalStage({store,workspaceId,technicalWorkspaceId,parentOperationId}));
    const identity=JSON.stringify([store.projectId,store.paths?.root,workspaceId,technicalWorkspaceId]);
    if(this.activeStartups.has(identity))return{completed:false,error:null,alreadyRunning:true};
    this.activeStartups.add(identity);
    try{
      let operation=await this.ensureStartupOperation({store,workspaceId,technicalWorkspaceId,parentOperationId});
      if(operation.status==="COMMITTED")return this.finalizeCommittedStartup({store,workspaceId,technicalWorkspaceId,operation});
      const receipt=await store.committedMessage?.(workspaceId,operation.client_request_id);
      if(receipt){
        const session=(await store.getWorkspace(workspaceId)).sessions.stages?.[sessionKey(IDEA_STAGE.TECHNICAL,technicalWorkspaceId)]||{};
        operation=await patchPhaseOperation(store,workspaceId,operation,{status:"COMMITTED",thread_id:operation.thread_id||session.thread_id||null,last_turn_id:operation.last_turn_id||session.last_turn_id||null,committed_revision:receipt.revision,completed_at:receipt.committed_at,last_error:null});
        return this.finalizeCommittedStartup({store,workspaceId,technicalWorkspaceId,operation});
      }
      if(operation.thread_id&&this.reconcileStartup){
        const remote=await this.reconcileStartup({store,workspaceId,technicalWorkspaceId,operation});
        if(remote?.status==="completed"){
          const journal=await store.commitTransaction(workspaceId,operation.transaction_id,{clientRequestId:operation.client_request_id});
          operation=await patchPhaseOperation(store,workspaceId,operation,{status:"COMMITTED",last_turn_id:remote.turnId,committed_revision:journal.revision,completed_at:journal.committed_at,last_error:null});
          return this.finalizeCommittedStartup({store,workspaceId,technicalWorkspaceId,operation});
        }
        if(remote?.status==="running")return{completed:false,error:null,alreadyRunning:true,operation};
        if(remote?.status!=="interrupted"&&remote?.status!=="failed"&&remote?.status!=="empty")return{completed:false,error:"Не удалось достоверно сверить первый технический ответ. Повторная отправка остановлена.",operation};
      }
      const activation=this.activationScope.getStore().binding;
      await this.activateStage(workspaceId,IDEA_STAGE.TECHNICAL,technicalWorkspaceId,...(activation?[activation]:[]));
      operation=await patchPhaseOperation(store,workspaceId,operation,{status:"RUNNING",current_step:"START_CHAT",last_error:null});
      const transaction=await store.getTransaction(workspaceId,operation.transaction_id);
      if(!transaction)throw new Error("Сохранённая транзакция запуска технического диалога не найдена.");
      const instructionSet=require("./stage-instruction-parts").selection((await store.getWorkspace(workspaceId)).metadata);
      const startupPrompt=await buildTechnicalStartupPrompt(transaction.worktree,instructionSet);
      const reply=await this.startWorkingStage({
        workspaceId,
        stage:IDEA_STAGE.TECHNICAL,
        technicalWorkspaceId,
        text:startupPrompt,
        operationId:operation.operation_id,
        clientRequestId:operation.client_request_id
      });
      if(reply?.executionConfirmation?.state==='unconfirmed')throw Object.assign(Error('Остановка первого технического хода не подтверждена.'),{code:reply.executionConfirmation.reasonCode||'NATIVE_STOP_UNCONFIRMED',nativeEffectUnknown:true,nativeThreadId:reply.executionConfirmation.threadId||null,nativeTurnId:reply.executionConfirmation.turnId||null});
      const committed=reply?.ideaArchitect?.committed===true;
      const current=await store.getOperation(workspaceId,operation.operation_id);
      if(committed||current?.status==="COMMITTED")return this.finalizeCommittedStartup({store,workspaceId,technicalWorkspaceId,operation:current||operation});
      return{completed:false,error:reply?.error?.userMessage||reply?.error?.message||current?.last_error?.message||"Первый технический ответ не завершён.",operation:current||operation};
    }catch(error){
      const operation=await store.getOperation(workspaceId,this.startupOperationId(technicalWorkspaceId)).catch(()=>null);
      if(operation&&operation.status!=="COMMITTED")await patchPhaseOperation(store,workspaceId,operation,{status:"PAUSED",last_error:{code:error?.code||"TECHNICAL_STARTUP_INTERRUPTED",message:String(error?.message||error)}}).catch(()=>{});
      if(error?.nativeEffectUnknown)throw error;
      return{completed:false,error:String(error?.message||error),operation};
    }finally{this.activeStartups.delete(identity);}
  }

  async prepareTechnicalStartupRecovery(workspaceId) {
    const store=this.storeProvider();
    await store.ensure();
    const workspace=await store.getWorkspace(workspaceId);
    if(workspace.metadata.current_stage!==IDEA_STAGE.TECHNICAL)return null;
    const technicalWorkspaceId=workspace.metadata.active_technical_workspace_id;
    if(!technicalWorkspaceId)return null;
    const key=sessionKey(IDEA_STAGE.TECHNICAL,technicalWorkspaceId),session=workspace.sessions.stages?.[key]||{};
    const operation=await store.getOperation(workspaceId,this.startupOperationId(technicalWorkspaceId));
    if(operation?.status==="COMMITTED"&&session.status!=="ACTIVE"){
      if((operation.thread_id||session.thread_id)&&(operation.last_turn_id||session.last_turn_id))return this.finalizeCommittedStartup({store,workspaceId,technicalWorkspaceId,operation});
      return {completed:false,prepared:true,operation,technicalWorkspaceId};
    }
    if(session.status!=="STARTING"&&!(session.status==="ACTIVE"&&!session.last_turn_id)&&!operation)return null;
    if(session.status==="ACTIVE"&&session.last_turn_id)return null;
    if(!operation){
      const transition=(await store.listOperations(workspaceId)).find(item=>item.operation_kind==="TRANSITION_TECHNICAL"&&item.technical_workspace_id===technicalWorkspaceId&&item.status==="COMMITTED");
      if(!transition)return null;
    }
    // Opening the workspace only reports the unfinished transition. The
    // transaction and first model turn begin when the user continues it.
    return {completed:false,prepared:true,operation:operation||null,technicalWorkspaceId};
  }

  async recoverTechnicalStartup(workspaceId) {
    const prepared=await this.prepareTechnicalStartupRecovery(workspaceId);
    if(!prepared||prepared.completed)return prepared;
    return this.startTechnicalStage({workspaceId,technicalWorkspaceId:prepared.technicalWorkspaceId});
  }

  async continueJourney({workspaceId,technicalWorkspaceId=null,expectedRevision=null}={}){
    if(this.queueAdapter&&!this.queueAdapter.isNative())return this.enqueueTechnical({workspaceId,technicalWorkspaceId,expectedRevision});
    return this.guarded(workspaceId,async()=>{
      const store=this.storeProvider(),workspace=await store.getWorkspace(workspaceId);
      const operations=await store.listOperations(workspaceId);
      const unfinished=new Set(["PREPARING","RUNNING","PAUSED","COMMITTING"]);
      const pending=operations.find(item=>item.operation_kind==="TRANSITION_TECHNICAL"&&unfinished.has(item.status));
      if(technicalWorkspaceId){
        const technical=workspace.technicalWorkspaces.find(item=>item.technical_workspace_id===technicalWorkspaceId);
        if(!technical)throw new Error("Техническая проработка этого перехода не найдена.");
        const transition=operations.find(item=>item.operation_kind==="TRANSITION_TECHNICAL"&&item.technical_workspace_id===technicalWorkspaceId);
        if(!transition)throw new Error("Сохранённый переход к технической проработке не найден.");
        if(unfinished.has(transition.status))return this.continueTechnicalUnlocked({workspaceId,operationId:transition.operation_id});
        if(transition.status!=="COMMITTED")throw new Error("Этот переход не был завершён. Откройте его сохранённое состояние.");
        const session=workspace.sessions.stages?.[sessionKey(IDEA_STAGE.TECHNICAL,technicalWorkspaceId)]||{};
        if(session.status==="ACTIVE"&&session.last_turn_id)return {...technical,startup_completed:true,already_completed:true};
        if(workspace.metadata.current_stage!==IDEA_STAGE.TECHNICAL||workspace.metadata.active_technical_workspace_id!==technicalWorkspaceId)return this.completeTechnical({store,workspaceId,technicalWorkspaceId,result:{operation:transition}});
        const startup=await this.startTechnicalStage({store,workspaceId,technicalWorkspaceId,parentOperationId:transition.operation_id});
        return {...technical,startup_completed:startup.completed,startup_error:startup.error||null};
      }
      if(pending)return this.continueTechnicalUnlocked({workspaceId,operationId:pending.operation_id});
      const committed=operations.find(item=>item.operation_kind==="TRANSITION_TECHNICAL"&&item.status==="COMMITTED"&&workspace.technicalWorkspaces.some(technical=>technical.technical_workspace_id===item.technical_workspace_id));
      if(workspace.metadata.current_stage===IDEA_STAGE.IDEA&&committed){
        const session=workspace.sessions.stages?.[sessionKey(IDEA_STAGE.TECHNICAL,committed.technical_workspace_id)]||{};
        if(session.status!=="ACTIVE"||!session.last_turn_id)return this.completeTechnical({store,workspaceId,technicalWorkspaceId:committed.technical_workspace_id,result:{operation:committed}});
      }
      return this.toTechnicalUnlocked({workspaceId,expectedRevision});
    });
  }

  async continueTechnical({workspaceId,operationId}={}){
    if(this.queueAdapter&&!this.queueAdapter.isNative())return this.enqueueTechnical({workspaceId,operationId});
    return this.guarded(workspaceId,()=>this.continueTechnicalUnlocked({workspaceId,operationId}));
  }

  async continueTechnicalUnlocked({workspaceId,operationId}={}){
    const projectPath=this.projectRootProvider?.()||null;
    const store=this.storeProvider(),operation=await store.getOperation(workspaceId,operationId);
    if(!operation||operation.operation_kind!=="TRANSITION_TECHNICAL")throw new Error("Сохранённый технический переход не найден.");
    const workspace=await store.getWorkspace(workspaceId);
    if(operation.status!=='COMMITTED'&&Number(workspace.metadata.idea_revision)!==Number(operation.source_revision)){
      await this.cleanupTransition({store,workspaceId,operation,projectPath,status:'STALE',lastError:{code:'SOURCE_IDEA_CHANGED',message:'IDEA изменилась после начала перехода.'}});
      throw new Error("IDEA изменилась. Начните технический переход заново.");
    }
    // A published transition may still have an unfinished startup child. Do not
    // transform/audit its already committed documents a second time.
    const result=operation.status==='COMMITTED'?{operation}:await this.runner.resume({store,workspaceId,operationId,label:operation.label,projectPath});
    return this.completeTechnical({store,workspaceId,technicalWorkspaceId:operation.technical_workspace_id,result});
  }

  async cancelTechnical({workspaceId,operationId}={}){
    if(this.queueAdapter&&!this.queueAdapter.isNative()){const result=await this.queueAdapter.controlCycle(this.queueService,{workspaceId,operationId},'cancel');if(result)return result.operation;}
    return this.guarded(workspaceId,()=>this.cancelTechnicalUnlocked({workspaceId,operationId}));
  }

  async cancelTechnicalUnlocked({workspaceId,operationId}={}){
    const projectPath=this.projectRootProvider?.()||null;
    const store=this.storeProvider(),operation=await store.getOperation(workspaceId,operationId);
    if(!operation||operation.operation_kind!=="TRANSITION_TECHNICAL")throw new Error("Сохранённый технический переход не найден.");
    if(["COMMITTED","CANCELLED"].includes(operation.status))return operation;
    return this.cleanupTransition({store,workspaceId,operation,projectPath,status:'CANCELLED',lastError:null});
  }

  async restartTechnical({workspaceId,operationId}={}){
    return this.guarded(workspaceId,async()=>{const old=await this.storeProvider().readOperationReadonly(workspaceId,operationId);if(old?.status==='COMMITTED')throw Object.assign(Error('Опубликованный переход нельзя перезапустить: продолжите его технический диалог.'),{code:'PHASE_ALREADY_PUBLISHED'});await this.cancelTechnicalUnlocked({workspaceId,operationId});
    const workspace=await this.storeProvider().getWorkspace(workspaceId);
    return this.toTechnicalUnlocked({workspaceId,expectedRevision:workspace.metadata.idea_revision});});
  }
}

module.exports = {PhaseTransitionService, TECHNICAL_STARTUP_DOCUMENTS, buildTechnicalStartupPrompt};
