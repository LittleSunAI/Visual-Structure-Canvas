"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");
const crypto=require("node:crypto");
const {EventEmitter}=require("node:events");
const {normalizeSettings,TERMINAL_STATES,SEARCH_PRESETS}=require("./constants");
const {safePath,hashFile}=require("./workspace-service");
const {canonical}=require("./storage-root");
const {verificationPassed,specificationAccepted,specificationCorresponds}=require("./model-acceptance");
const {ToolPreferencesStore}=require("../multi-project/tool-preferences-store");
const {InstructionCatalog}=require("../localization/instruction-catalog");
const cleanupInstructions=require("./instruction-parts");

const now=()=>new Date().toISOString();
const id=prefix=>`${prefix}-${crypto.randomUUID()}`;
const MAX_VERIFIER_FILE_BYTES=16*1024;
const workspaceStateForPlan=state=>Boolean(state?.workspaceGeneration);
const modelInputHash=request=>crypto.createHash("sha256").update(JSON.stringify({...request,signal:undefined,registerStop:undefined})).digest("hex");

async function verifierFileText(file,entry){
  if(!entry)return null;
  if(entry.size>MAX_VERIFIER_FILE_BYTES)return {omitted:"file-too-large",size:entry.size};
  const content=await fs.readFile(file);
  if(content.includes(0))return {omitted:"binary-file",size:entry.size};
  return {text:content.toString("utf8")};
}

class ProjectCleanupService extends EventEmitter{
  constructor({store,inventoryService,buildContractService,workspaceService,processRunner,modelAdapter=null,lifecycleAdapter=null,getInstructionLocale=()=>"ru"}={}){super();Object.assign(this,{store,inventoryService,buildContractService,workspaceService,processRunner,modelAdapter,lifecycleAdapter,getInstructionLocale});this.instructionCatalog=new InstructionCatalog();this.active=new Map();this.starting=new Set();this.runningChecks=new Map();this.sessionActions=new Map();if(store?.projectPaths)this.preferencesStore=new ToolPreferencesStore({rootForProject:id=>store.projectPaths(id).root,normalize:value=>normalizeSettings({autoContinue:false,...value}),allowedKeys:Object.keys(normalizeSettings({})).filter(key=>key!=="schemaVersion")});}
  async #start(projectId,action){
    const key=String(projectId);
    if(this.starting.has(key))throw Object.assign(new Error("В этом проекте уже выполняется очистка."),{code:"CLEANUP_PROJECT_BUSY"});
    this.starting.add(key);
    try{await this.#settleTerminalOwner(projectId,null,{preserveNewControl:true});if(this.active.has(key)||this.queueAdapter?.hasPending(projectId))throw Object.assign(new Error("В этом проекте уже выполняется очистка."),{code:"CLEANUP_PROJECT_BUSY"});return await action();}finally{this.starting.delete(key);}
  }
  async #settleTerminalOwner(projectId,sessionId=null,{preserveNewControl=false}={}){
    const key=String(projectId),operation=this.active.get(key);
    // A running Advisor retains the preceding cleanup status. Wait only for
    // a cleanup that already persisted its boundary to release its owner.
    if(!operation?.promise||operation.kind==='advisor'||(sessionId&&operation.sessionId!==String(sessionId)))return;
    const controlVersion=operation.controlVersion||0;
    const before=await this.store.readState(projectId,operation.sessionId);
    if(preserveNewControl&&(operation.controlVersion||0)!==controlVersion)throw Object.assign(new Error('Новое действие остановки или паузы сохранено; прежнее продолжение отменено.'),{code:'OPERATION_STOPPED'});
    if(this.active.get(key)!==operation||![...TERMINAL_STATES,'PAUSED','REVIEWING','RECOVERY_REQUIRED'].includes(before?.status))return;
    await operation.promise.catch(()=>{});
    if(preserveNewControl){const after=await this.store.readState(projectId,operation.sessionId);if((operation.controlVersion||0)!==controlVersion||(after?.revision!==before.revision&&(after?.stopRequested||after?.pauseRequested)))throw Object.assign(new Error('Новое действие остановки или паузы сохранено; прежнее продолжение отменено.'),{code:'OPERATION_STOPPED'});}
  }
  async #sessionAction(projectId,sessionId,action){
    const key=String(projectId)+"/"+String(sessionId),previous=this.sessionActions.get(key)||Promise.resolve();
    const current=previous.catch(()=>{}).then(action).finally(()=>{if(this.sessionActions.get(key)===current)this.sessionActions.delete(key);});
    this.sessionActions.set(key,current);return current;
  }
  setReadThread(reader){this.readThread=reader;}
  async viewSession(request){
    const session=await this.session(request),{sourceAnchor,modelTurns,...view}=session;
    return {...view,modelTurns:Object.fromEntries(Object.entries(modelTurns||{}).map(([key,turn])=>[key,this.#turnSummary(turn)]))};
  }
  #turnSummary(turn){const {threadId,turnId,completed,inputHash}=turn;return {threadId,turnId,completed,inputHash};}
  async conversations({projectId,sessionId}){
    const state=await this.store.readState(projectId,sessionId);if(!state)throw Object.assign(new Error("Сессия очистки не найдена."),{code:"CLEANUP_SESSION_NOT_FOUND"});
    const tail=await this.store.readTail(projectId,sessionId,"model-history.jsonl",{limit:100}),groups=new Map();
    for(const turn of tail.records){if(!turn.threadId)continue;groups.set(turn.threadId,{threadId:turn.threadId,role:turn.role,turnId:turn.turnId,model:turn.model,reasoningEffort:turn.reasoningEffort,profileSource:turn.profileSource||"unknown",preview:String(turn.rawText||"").slice(0,200),at:turn.at});}
    for(const [key,turn] of Object.entries(state.modelTurns||{}))if(turn.threadId&&!groups.has(turn.threadId))groups.set(turn.threadId,{threadId:turn.threadId,role:key.split(":")[0],turnId:turn.turnId||null,completed:turn.completed===true,profileSource:"unknown",preview:String(turn.output?.summary||turn.output?.message||"").slice(0,200)});
    return {conversations:[...groups.values()],limited:tail.limited};
  }
  async conversation({projectId,sessionId,threadId}){
    const list=await this.conversations({projectId,sessionId});
    if(!list.conversations.some(turn=>turn.threadId===threadId))throw Object.assign(new Error("Чат не принадлежит выбранному запуску очистки."),{code:"CLEANUP_THREAD_NOT_OWNED"});
    const tail=await this.store.readTail(projectId,sessionId,"model-history.jsonl",{limit:100}),turns=tail.records.filter(turn=>turn.threadId===threadId),messages=[];
    for(const turn of turns){if(turn.messages?.length)messages.push(...turn.messages);else if(turn.rawText)messages.push({role:"assistant",text:turn.rawText});}
    let source="saved",notice=tail.limited?"Показана последняя часть сохранённой истории.":null;
    if(this.readThread)try{const history=await this.readThread(threadId);if(Array.isArray(history?.messages)){messages.splice(0,messages.length,...history.messages.slice(-100));source="thread";if(history.messages.length>100)notice="Показаны последние 100 сообщений чата.";}}catch(error){notice="История сервера недоступна; показана сохранённая копия. "+error.message;}
    if(!messages.length){const state=await this.store.readState(projectId,sessionId);for(const turn of Object.values(state.modelTurns||{}))if(turn.threadId===threadId&&turn.output)messages.push({role:"assistant",text:turn.output.summary||turn.output.message||"Сохранён итог старого хода; полный текст отсутствует."});}
    return {threadId,messages,source,notice};
  }
  async history({projectId,sessionId}){return this.store.readTail(projectId,sessionId,"journal",{limit:100});}
  async createAndStart(request,options={}){return this.#start(request.projectId,()=>this.#createAndStart(request,options));}
  async resume(request){const controlled=await this.queueAdapter?.controlSession(request,"resume");if(controlled)return controlled;return this.#start(request.projectId,()=>this.#sessionAction(request.projectId,request.sessionId,()=>this.#resume(request)));}
  async continueAfterReview(request){return this.#start(request.projectId,()=>this.#sessionAction(request.projectId,request.sessionId,()=>this.#continueAfterReview(request)));}
  async advancePreparedReview(request,options){return this.#sessionAction(request.projectId,request.sessionId,()=>require('./assistant-stage').advance(this,request,options,input=>this.#start(request.projectId,()=>this.#launch(input))));}
  async preferences({projectId}){return {...await this.preferencesStore.read(projectId),searchPresets:SEARCH_PRESETS};}
  async savePreferences({projectId,changes,expectedRevision}){return this.preferencesStore.patch(projectId,changes,{expectedRevision});}
  setModelAdapter(value){this.modelAdapter=value;}
  setTurnRunner(value){this.turnRunner=value;}
  setLifecycleAdapter(value){this.lifecycleAdapter=value;}
  setQueueAdapter(value){this.queueAdapter=value;}
  requestExecutionInterrupt({projectId,sessionId,reason="general-interrupt-now"}){
    const operation=this.active.get(String(projectId));
    if(!operation||operation.sessionId!==String(sessionId)||operation.kind==='advisor')return;
    // The accepted native intent owns flags. This immediate path only signals
    // the exact existing operation and its own processes; no terminal cancel.
    operation.controlVersion=(operation.controlVersion||0)+1;operation.controller.abort(reason);
    const effects=[...(this.runningChecks.get(`${projectId}/${sessionId}`)||[])].map(id=>this.processRunner.stop(id));
    if(operation.stopModel)effects.push(Promise.resolve().then(()=>operation.stopModel()));
    void Promise.allSettled(effects).then(results=>{for(const result of results)if(result.status==='rejected')this.emit('control-diagnostic',{projectId,sessionId,code:result.reason?.code||'NATIVE_STOP_UNCONFIRMED'});});
  }
  async resumeQueuedInvocation(receipt){
    if(!this.queueAdapter?.isNativeControl())throw Object.assign(Error("Продолжение очистки требует допуска сохранённого цикла."),{code:"CYCLE_LEASE_REQUIRED"});
    if(receipt.kind==="advisor"){
      const saved=await this.store.readJson(receipt.projectId,receipt.sessionId,`advisor-requests/${receipt.operationId}.json`,null);
      if(saved?.operationId!==receipt.operationId||saved.projectId!==receipt.projectId||saved.sessionId!==receipt.sessionId)throw Object.assign(Error("Поручение советнику очистки изменилось."),{code:"TARGET_MISMATCH"});
      await this.#launchQueuedAdvisor(saved.request,receipt.operationId);return receipt.operationId;
    }
    const {projectId,sessionId}=receipt,state=await this.store.readState(projectId,sessionId);this.#assertRoots(state,{projectRoot:receipt.sourceRoot,targetRoot:receipt.targetRoot});
    await this.#settleTerminalOwner(projectId,sessionId);if(this.active.has(String(projectId)))throw Object.assign(Error("Прежний исполнитель очистки ещё не остановлен."),{code:"CLEANUP_PROJECT_BUSY"});
    const stoppedManifest=await this.store.readJson(projectId,sessionId,"stoppedWorkspaceManifest",null);if(stoppedManifest){const current=await this.workspaceService.manifest(this.store.sessionPaths(projectId,sessionId).workspace);if(JSON.stringify(current.entries)!==JSON.stringify(stoppedManifest.entries))throw Object.assign(Error("Рабочая копия изменилась после остановки."),{code:"CLEANUP_WORKSPACE_CHANGED_AFTER_STOP"});}
    await this.store.writeState(projectId,sessionId,draft=>{if(draft.executionStopProofRequired||draft.generalExecutionControl&&draft.generalExecutionControl.action!=='CONTINUE')throw Object.assign(Error('Продолжение очистки заменено новым намерением.'),{code:'EXECUTION_CONTROL_CONFLICT'});draft.pauseRequested=false;draft.stopRequested=false;draft.lastError=null;});
    return this.#launch({projectId,sessionId,projectRoot:state.projectRoot,targetRoot:state.targetRoot,startPhase:state.phase||receipt.startPhase});
  }
  async overview({projectId}){return this.store.overview(projectId);}
  async rollbackCancelledInvocation(receipt){
    if(!this.queueAdapter?.isNativeControl())throw Object.assign(Error("Возврат очистки требует допуска сохранённого цикла."),{code:"CYCLE_LEASE_REQUIRED"});
    const {projectId,sessionId}=receipt,state=await this.store.readState(projectId,sessionId);this.#assertRoots(state,{projectRoot:receipt.sourceRoot,targetRoot:receipt.targetRoot});
    if(this.active.get(String(projectId))?.nativeExecuting)throw Object.assign(Error("Прежний исполнитель ещё работает."),{code:"NATIVE_STOP_UNCONFIRMED"});
    const journals=await this.workspaceService.inspectApplications({projectId,sessionId,sourceRoot:state.targetRoot});
    for(const journal of journals){
      if(journal.nativeRunning)throw Object.assign(Error("Файловый процесс ещё работает."),{code:"NATIVE_STOP_UNCONFIRMED"});
      if(["FINALIZED","ROLLED_BACK"].includes(journal.status))continue;
      const result=await this.workspaceService.revert({projectId,sessionId,sourceRoot:state.targetRoot,journalFile:journal.journalFile});
      if(result.recoveryRequired)throw Object.assign(Error("Не все собственные изменения можно вернуть; пользовательские файлы сохранены."),{code:"CLEANUP_RECOVERY_REQUIRED",recoveryRequired:true,rollback:result});
    }
    await this.store.writeState(projectId,sessionId,draft=>{draft.status="STOPPED";draft.stopRequested=true;draft.activeOperation=null;});
  }
  async session({projectId,sessionId}){let state=await this.store.readState(projectId,sessionId);if(!state)throw Object.assign(new Error("Сессия очистки не найдена."),{code:"CLEANUP_SESSION_NOT_FOUND"});let document=await this.store.settingsDocument(projectId,sessionId,{legacyRevision:state.settingsRevision}),settingsProjectionError=null;if(document&&state.settingsRevision!==document.revision){try{state=await this.store.reconcileSettingsRevision(projectId,sessionId);document=await this.store.settingsDocument(projectId,sessionId,{legacyRevision:state.settingsRevision});}catch(error){settingsProjectionError=error.message||String(error);}}const orphaned=Boolean(state.activeOperation)&&!state.pauseRequested&&!state.stopRequested&&!this.active.has(String(projectId));return {...state,...(orphaned?{status:'RECOVERY_REQUIRED',recoveryAvailable:true,recoveryNotice:'Прежний процесс остановился. Продолжение проверит фактические файлы; само открытие ничего не изменяет.'}:{}),settingsRevision:document?.revision||state.settingsRevision,settings:document?.settings||null,settingsProjectionError,candidates:await this.#latestCandidates(projectId,sessionId,{allowCorruption:true}),verificationPlan:await this.store.readJson(projectId,sessionId,"verificationPlan",null),reconciliation:await this.store.readJson(projectId,sessionId,"reconciliation",null),finalReceipt:await this.store.readJson(projectId,sessionId,"finalReceipt",null),advisor:(await this.store.readTail(projectId,sessionId,"advisor.jsonl")).records,events:(await this.store.readTail(projectId,sessionId,"journal")).records,streamWarnings:this.store.warnings(projectId,sessionId)};}
  async #createAndStart({projectId,projectRoot=null,targetRoot=null,sourceRoot=null,title="Очистка проекта",settings={}},{sessionId:fixedSessionId,operationId,assistantCreation=null,assertCurrent,brief=""}={}){
    targetRoot=targetRoot||sourceRoot;projectRoot=projectRoot||targetRoot;
    if(this.active.has(String(projectId)))throw Object.assign(new Error("В этом проекте уже выполняется очистка."),{code:"CLEANUP_PROJECT_BUSY"});
    const sessionId=assistantCreation?fixedSessionId:id("cleanup"),normalized=normalizeSettings(settings);
    if(assistantCreation&&(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(sessionId||"")||!operationId))throw Object.assign(Error("Не задан сохранённый адрес очистки."),{code:"CLEANUP_CREATION_CONFLICT"});
    const state=await this.store.create({projectId,sessionId,projectRoot,targetRoot,settings:normalized,title},{
      assertCurrent,assistantCreation,brief,
      captureInstructions:()=>cleanupInstructions.capture(this.getInstructionLocale(),this.instructionCatalog)
    });
    if(assistantCreation){
      const same=require("node:util").isDeepStrictEqual,saved=await this.store.settings(projectId,sessionId);
      if(!same(state.assistantCreation,assistantCreation)||state.assistantBrief!==brief||canonical(state.projectRoot)!==canonical(projectRoot)||canonical(state.targetRoot)!==canonical(targetRoot)||!same(saved,normalized)||![0,1].includes(state.revision)||state.status!=="ANALYZING"||state.phase!=="analysis"||state.activeOperation||state.workspaceGeneration||state.pauseRequested||state.stopRequested||state.accountSwitchPending||state.generalExecutionControl||state.executionStopProofRequired||Object.keys(state.modelTurns||{}).length||state.queueInvocation&&state.queueInvocation.operationId!==operationId)throw Object.assign(Error("Исходная очистка уже менялась; повторный запуск не выполнен."),{code:"CLEANUP_CREATION_CONFLICT"});
    }
    assertCurrent?.();await this.#launch({projectId,projectRoot,targetRoot,sessionId,startPhase:"analysis",initialOperationId:assistantCreation?operationId:null,assistantCreation,assertCurrent});return {...state,settings:normalized};
  }
  async updateSettings(request){return this.#sessionAction(request.projectId,request.sessionId,()=>this.#updateSettings(request));}
  async #updateSettings({projectId,sessionId,settings,settingsPatch=null,expectedRevision=null}){
    await this.#settleTerminalOwner(projectId,sessionId);
    const patch=settingsPatch&&typeof settingsPatch==="object"&&!Array.isArray(settingsPatch)?settingsPatch:null;
    await this.store.updateSessionSettings(projectId,sessionId,current=>{
      if(!patch)return normalizeSettings(settings);
      const roles={...current.roleProfiles};for(const [role,fields] of Object.entries(patch.roleProfiles||{}))roles[role]={...(roles[role]||{}),...fields};
      return normalizeSettings({...current,...patch,...(patch.roleProfiles?{roleProfiles:roles}:{})});
    },{expectedStateRevision:expectedRevision,canUpdate:state=>!this.active.has(String(projectId))&&["PAUSED","STOPPED","FAILED","REVIEWING"].includes(state.status)});
    this.emit("changed",{projectId,sessionId});return this.session({projectId,sessionId});
  }
  async pause({projectId,sessionId,immediate=false}){
    const controlled=await this.queueAdapter?.controlSession({projectId,sessionId},"pause");if(controlled)return controlled;
    const operation=this.active.get(String(projectId)),own=operation?.sessionId===String(sessionId);
    if(own)operation.controlVersion=(operation.controlVersion||0)+1;
    const state=await this.store.writeState(projectId,sessionId,draft=>{
      if(TERMINAL_STATES.has(draft.status)||draft.status==="PAUSED")return;
      if(!immediate)draft.accountSwitchPending=false;draft.pauseRequested=true;
      draft.status=own?"PAUSE_REQUESTED":"PAUSED";
    });
    if(immediate&&own)this.requestExecutionInterrupt({projectId,sessionId,reason:"application-shutdown"});
    await this.store.append(projectId,sessionId,"journal",{type:"PAUSE_REQUESTED",phase:state.phase});
    this.emit("changed",{projectId,sessionId});return state;
  }
  async stopNow({projectId,sessionId,reason="user-stop"}){
    if(reason!=="account-switch"){const controlled=await this.queueAdapter?.controlSession({projectId,sessionId},"cancel");if(controlled)return controlled;}
    const active=this.active.get(String(projectId)),operation=active?.sessionId===String(sessionId)?active:null;
    if(operation)operation.controlVersion=(operation.controlVersion||0)+1;
    // Emergency stop of our own processes must work even if state storage fails.
    if(operation)operation.controller.abort(reason);
    let stateError=null;
    try{await this.store.writeState(projectId,sessionId,draft=>{
      if(reason!=="account-switch")draft.accountSwitchPending=false;
      if(operation?.kind==="advisor"&&TERMINAL_STATES.has(draft.status))return;
      const closing=operation?.kind!=="advisor"&&[...TERMINAL_STATES,"PAUSED","REVIEWING","RECOVERY_REQUIRED"].includes(draft.status);
      draft.stopRequested=true;
      draft.status=operation&&!closing?"STOPPING":"STOPPED";draft.activeOperation=operation&&!closing?draft.activeOperation:null;
    });}catch(error){stateError=error;}
    if(operation){
      await Promise.allSettled([...(this.runningChecks.get(`${projectId}/${sessionId}`)||[])].map(checkId=>this.processRunner.stop(checkId)));
      await operation.stopModel?.().catch(()=>{});
    }
    if(stateError)throw stateError;
    await this.store.append(projectId,sessionId,"journal",{type:"STOP_REQUESTED",reason});
    this.emit("changed",{projectId,sessionId});return this.session({projectId,sessionId});
  }
  async #resume({projectId,projectRoot=null,targetRoot=null,sourceRoot=null,sessionId}){targetRoot=targetRoot||sourceRoot;projectRoot=projectRoot||targetRoot;if(this.active.has(String(projectId)))throw Object.assign(new Error("Операция очистки уже выполняется."),{code:"CLEANUP_PROJECT_BUSY"});const state=await this.store.readState(projectId,sessionId);this.#assertRoots(state,{projectRoot,targetRoot});if(['COMPLETED','REVIEWING'].includes(state.status)||this.active.has(String(projectId)))throw Object.assign(new Error("Эту сессию сейчас нельзя продолжить."),{code:"CLEANUP_RESUME_INVALID"});if(state.lastError?.code==='CLEANUP_COMPLETED_RESULT_UNSAVED'&&state.lastError.completedRole==='cleanupExecutor')throw Object.assign(new Error('Завершённая правка сохранена в копии, но ответ утрачен. Автоматическая повторная правка запрещена; требуется отдельно проверить сохранённый результат.'),{code:'CLEANUP_EXECUTOR_CHECKPOINT_UNPROVEN'});const stoppedManifest=await this.store.readJson(projectId,sessionId,"stoppedWorkspaceManifest",null);if(stoppedManifest){const current=await this.workspaceService.manifest(this.store.sessionPaths(projectId,sessionId).workspace);if(JSON.stringify(current.entries)!==JSON.stringify(stoppedManifest.entries))throw Object.assign(new Error("Рабочая копия очистки изменилась после остановки; автоматическое продолжение не будет затирать эти изменения."),{code:"CLEANUP_WORKSPACE_CHANGED_AFTER_STOP"});}await this.store.writeState(projectId,sessionId,draft=>{draft.pauseRequested=false;draft.stopRequested=false;draft.status=draft.phase==="analysis"?"ANALYZING":"PLANNING";draft.lastError=null;});await this.#launch({projectId,projectRoot,targetRoot,sessionId,startPhase:state.phase||"analysis"});return this.session({projectId,sessionId});}
  async #continueAfterReview({projectId,projectRoot=null,targetRoot=null,sourceRoot=null,sessionId,expectedRevision=null}){targetRoot=targetRoot||sourceRoot;projectRoot=projectRoot||targetRoot;const state=await this.store.readState(projectId,sessionId);this.#assertRoots(state,{projectRoot,targetRoot});if(expectedRevision!==null&&(!Number.isSafeInteger(expectedRevision)||expectedRevision!==state.revision))throw Object.assign(Error('Сведения очистки изменились; обновите их перед продолжением.'),{code:'STALE_REVISION'});if(state.status!=="REVIEWING")throw Object.assign(new Error("Сессия не ожидает продолжения после анализа."),{code:"CLEANUP_NOT_REVIEWING"});await this.store.writeState(projectId,sessionId,draft=>{draft.status="PLANNING";draft.phase="planning";},{expectedRevision:state.revision});await this.#launch({projectId,projectRoot,targetRoot,sessionId,startPhase:"planning"});return this.session({projectId,sessionId});}
  async decideCandidate(request){return this.#sessionAction(request.projectId,request.sessionId,()=>this.#decideCandidate(request));}
  async #decideCandidate({projectId,sessionId,candidateId,decision}){if(!["admit","protect","defer"].includes(decision))throw Object.assign(new Error("Неизвестное решение по кандидату."),{code:"INVALID_CLEANUP_DECISION"});const state=await this.store.readState(projectId,sessionId);if(!["REVIEWING","PAUSED"].includes(state?.status))throw Object.assign(new Error("Решения по кандидатам доступны во время согласования или паузы."),{code:"CLEANUP_DECISION_LOCKED"});const current=(await this.#latestCandidates(projectId,sessionId)).find(item=>item.candidateId===candidateId);if(!current)throw Object.assign(new Error("Кандидат очистки не найден."),{code:"CLEANUP_CANDIDATE_NOT_FOUND"});if(current.userDecision?.decision===decision)return this.session({projectId,sessionId});const status=decision==="admit"?(current.status==="PROVEN"?"PROVEN":"VERIFIED"):decision==="protect"?"PROTECTED":"DEFERRED",candidate={...current,revision:current.revision+1,status,userDecision:{decision,at:now()}};await this.store.append(projectId,sessionId,"candidates",{type:"CANDIDATE_REVISION",candidate});let decisionHistoryError=null;try{await this.store.append(projectId,sessionId,"decisions",{type:"USER_DECISION",candidateId,decision,status});}catch(error){decisionHistoryError={code:error.code||null,message:error.message};}this.emit("changed",{projectId,sessionId});return {...await this.session({projectId,sessionId}),decisionHistoryError};}
  async advisorMessage(request){
    if(request.attachments!==undefined&&!Array.isArray(request.attachments))throw Object.assign(Error('Некорректный список материалов.'),{code:'CHAT_MATERIAL_SCOPE'});
    if(request.attachments?.length){
      const state=await this.store.readStateReadonly(request.projectId,request.sessionId,{maxBytes:4*1024*1024});
      this.#assertRoots(state,{projectRoot:request.projectRoot||request.sourceRoot,targetRoot:request.targetRoot||request.sourceRoot});
      if(!["REVIEWING","PAUSED","STOPPED","COMPLETED","FAILED","RECOVERY_REQUIRED"].includes(state?.status))throw Object.assign(Error('Обсуждение пока недоступно.'),{code:'CLEANUP_ADVISOR_LOCKED'});
      request={...request,materials:await require('../project-workflow/project-chat-materials').captureChatMaterials({documentRoot:this.store.sessionPaths(request.projectId,request.sessionId).root,taskId:'advisor',attachments:request.attachments}),attachments:undefined};
    }
    if(this.queueAdapter)return this.#start(request.projectId,async()=>{const launched=await this.#launchQueuedAdvisor(request);return launched.promise;});
    return this.#start(request.projectId,async()=>{
      const operation={projectId:request.projectId,sessionId:String(request.sessionId),operationId:id("cleanup-advisor"),kind:"advisor",controller:new AbortController(),stopModel:null,promise:null};
      this.active.set(String(request.projectId),operation);
      let primaryError=null;
      operation.request={text:request.text,materials:request.materials||[]};
      const execute=()=>this.#advisorMessage(request,operation);
      const lifetime=this.lifecycleAdapter?.run?this.lifecycleAdapter.run({projectId:request.projectId,sourceRoot:request.projectRoot||request.sourceRoot||request.targetRoot,targetRoot:request.targetRoot||request.sourceRoot,ownerId:request.sessionId,sessionId:request.sessionId,operationId:operation.operationId,kind:'advisor',signal:operation.controller.signal},execute):execute();
      operation.promise=lifetime.catch(error=>{primaryError=error;throw error;}).finally(async()=>{
        try{
          const state=await this.store.readState(request.projectId,request.sessionId);
          if(state&&(state.pauseRequested||state.stopRequested)&&!TERMINAL_STATES.has(state.status))await this.#pauseBoundary(request.projectId,request.sessionId);
        }catch(error){
          if(!primaryError)throw error;
          primaryError.cleanupFinalizationError={code:error.code||null,message:error.message};
        }finally{
          if(this.active.get(String(request.projectId))===operation)this.active.delete(String(request.projectId));
          this.emit("changed",{projectId:request.projectId,sessionId:request.sessionId});
        }
      });
      return operation.promise;
    });
  }
  async #launchQueuedAdvisor(request,invocationId=null){
    const {projectId,sessionId}=request,state=await this.store.readState(projectId,sessionId);
    this.#assertRoots(state,{projectRoot:request.projectRoot||request.sourceRoot,targetRoot:request.targetRoot||request.sourceRoot});
    if(this.active.has(String(projectId)))throw Object.assign(Error("Прежняя очистка ещё выполняется."),{code:"CLEANUP_PROJECT_BUSY"});
    if(!["REVIEWING","PAUSED","STOPPED","COMPLETED","FAILED","RECOVERY_REQUIRED"].includes(state.status))throw Object.assign(Error("Обсуждение пока недоступно."),{code:"CLEANUP_ADVISOR_LOCKED"});
    const text=String(request.text||"").trim();if(!text)throw Object.assign(Error("Введите сообщение Советчику очистки."),{code:"CLEANUP_ADVISOR_EMPTY"});
    const operationId=id("cleanup-advisor"),nativeId=invocationId||operationId,file=`advisor-requests/${nativeId}.json`;
    if(!invocationId)await this.store.writeJson(projectId,sessionId,file,{schemaVersion:1,projectId:String(projectId),sessionId:String(sessionId),operationId:nativeId,status:"accepted",request:{...request,projectRoot:state.projectRoot,targetRoot:state.targetRoot,text}});
    const operation={projectId,sessionId:String(sessionId),operationId,invocationId:nativeId,kind:"advisor",controller:new AbortController(),stopModel:null,promise:null,request:{text,materials:request.materials||[]}};
    this.active.set(String(projectId),operation);
    const input={projectId,sourceRoot:state.projectRoot,targetRoot:state.targetRoot,ownerId:sessionId,sessionId,operationId,kind:"advisor",signal:operation.controller.signal};
    const execute=async cyclePermit=>{
      operation.nativeExecuting=true;
      try{return await (this.lifecycleAdapter?.run?this.lifecycleAdapter.run({...input,cyclePermit},()=>this.#queuedAdvisorMessage(projectId,sessionId,nativeId,operation)):this.#queuedAdvisorMessage(projectId,sessionId,nativeId,operation));}
      catch(error){await this.queueAdapter.markInvocation(projectId,sessionId,nativeId,{status:"checkpointed",error:{code:error.code||"CLEANUP_ADVISOR_FAILED",message:String(error.message),nativeEffectUnknown:error.nativeEffectUnknown===true}});throw error;}
      finally{operation.nativeExecuting=false;await this.queueAdapter.markInvocation(projectId,sessionId,nativeId,{callbackReturned:true,nativeOperationId:operationId});}
    };
    const scheduled=this.queueAdapter.schedule(input,operation,execute);
    operation.promise=scheduled.finally(()=>{if(this.active.get(String(projectId))===operation)this.active.delete(String(projectId));this.emit("changed",{projectId,sessionId});});operation.promise.catch(()=>{});
    await scheduled.accepted;return {operationId,promise:operation.promise};
  }
  async controlQueuedAdvisor(receipt,action){
    if(!this.queueAdapter?.isNativeControl())throw Object.assign(Error("Остановка советника требует исходного допуска."),{code:"CYCLE_LEASE_REQUIRED"});
    const operation=this.active.get(receipt.projectId);
    if(operation?.kind!=="advisor"||operation.sessionId!==receipt.sessionId||operation.invocationId!==receipt.operationId)return;
    if(action==="pause"&&!operation.nativeExecuting)return;
    operation.controller.abort(action);await operation.stopModel?.();
  }
  async #queuedAdvisorMessage(projectId,sessionId,invocationId,operation){
    const file=`advisor-requests/${invocationId}.json`;let saved=await this.store.readJson(projectId,sessionId,file,null);
    const state=await this.store.readState(projectId,sessionId);this.#assertRoots(state,{projectRoot:saved.request.projectRoot,targetRoot:saved.request.targetRoot});
    if(!saved.payload){
      const history=(await this.store.readTail(projectId,sessionId,"advisor.jsonl",{limit:1000})).records;
      if(!saved.request.continueExistingMessage&&!history.some(value=>value.messageId===invocationId))await this.store.append(projectId,sessionId,"advisor.jsonl",{type:"MESSAGE",role:"user",messageId:invocationId,text:saved.request.text,materials:saved.request.materials||[]});
      saved={...saved,payload:{role:"cleanupAdvisor",projectId,sessionId,projectRoot:state.projectRoot,targetRoot:state.targetRoot,workingDirectory:state.targetRoot,settings:await this.store.settings(projectId,sessionId),sessionState:{status:state.status,phase:state.phase,summary:state.summary,lastError:state.lastError},finalReceipt:await this.store.readJson(projectId,sessionId,"finalReceipt",null),candidates:await this.#latestCandidates(projectId,sessionId),history:(await this.store.readTail(projectId,sessionId,"advisor.jsonl",{limit:30})).records,text:saved.request.text,materials:saved.request.materials||[],materialHistory:require('../project-workflow/project-chat-materials').retainedChatMaterials(saved.request.materials||[],[{materials:state.advisorMaterials||[]}]),accessMode:"readOnly"}};
      await this.store.writeJson(projectId,sessionId,file,saved);
    }
    const result=await this.#model(operation,saved.payload),history=(await this.store.readTail(projectId,sessionId,"advisor.jsonl",{limit:1000})).records;
    if(!history.some(value=>value.replyTo===invocationId))await this.store.append(projectId,sessionId,"advisor.jsonl",{type:"MESSAGE",role:"assistant",replyTo:invocationId,text:String(result?.message||"Советчик не вернул пояснение.")});
    await this.queueAdapter.markInvocation(projectId,sessionId,invocationId,{status:"completed",error:null});return this.session({projectId,sessionId});
  }
  async #advisorMessage({projectId,projectRoot=null,targetRoot=null,sourceRoot=null,sessionId,text,materials=[],continueExistingMessage=false,expectedContinuationRevision=null},operation){targetRoot=targetRoot||sourceRoot;projectRoot=projectRoot||targetRoot;const state=await this.store.readState(projectId,sessionId);this.#assertRoots(state,{projectRoot,targetRoot});if(expectedContinuationRevision!==null&&state.revision!==expectedContinuationRevision)return this.session({projectId,sessionId});if(!["REVIEWING","PAUSED","STOPPED","COMPLETED","FAILED","RECOVERY_REQUIRED"].includes(state?.status))throw Object.assign(new Error("Обсуждение доступно при согласовании, паузе и после завершения работы."),{code:"CLEANUP_ADVISOR_LOCKED"});const message=String(text||"").trim();if(!message)throw Object.assign(new Error("Введите сообщение Советчику очистки."),{code:"CLEANUP_ADVISOR_EMPTY"});if(!continueExistingMessage)await this.store.append(projectId,sessionId,"advisor.jsonl",{type:"MESSAGE",role:"user",text:message,materials});const settings=await this.store.settings(projectId,sessionId),history=(await this.store.readTail(projectId,sessionId,"advisor.jsonl",{limit:30})).records,result=await this.#model(operation,{role:"cleanupAdvisor",projectId,sessionId,projectRoot,targetRoot,workingDirectory:targetRoot,settings,sessionState:{status:state.status,phase:state.phase,summary:state.summary,lastError:state.lastError},finalReceipt:await this.store.readJson(projectId,sessionId,"finalReceipt",null),candidates:await this.#latestCandidates(projectId,sessionId),history,text:message,materials,materialHistory:require('../project-workflow/project-chat-materials').retainedChatMaterials(materials,[{materials:state.advisorMaterials||[]}]),accessMode:"readOnly"});await this.store.append(projectId,sessionId,"advisor.jsonl",{type:"MESSAGE",role:"assistant",text:String(result?.message||"Советчик не вернул пояснение.")});this.emit("changed",{projectId,sessionId});return this.session({projectId,sessionId});}
  async wait({projectId}){const active=this.active.get(String(projectId));if(active?.promise)await active.promise;return this.overview({projectId});}
  async checkpointForAccountSwitch({projectId,sessionId}){
    const active=this.active.get(String(projectId)),before=await this.store.readState(projectId,sessionId);
    const result=state=>({resumable:state?.accountSwitchPending===true&&(Boolean(state.advisorContinuation)||['PAUSED','STOPPED','FAILED'].includes(state.status)),projectId:String(projectId),sessionId:String(sessionId),projectRoot:state?.projectRoot||null,targetRoot:state?.targetRoot||null});
    if(!active||active.sessionId!==String(sessionId))return result(before);
    await this.store.writeState(projectId,sessionId,draft=>{draft.accountSwitchPending=true;if(active.kind==='advisor')draft.advisorContinuation={text:active.request.text,status:before.status,phase:before.phase,pauseRequested:before.pauseRequested,stopRequested:before.stopRequested,lastError:before.lastError};});
    await this.stopNow({projectId,sessionId,reason:'account-switch'});await active.promise?.catch(()=>{});return result(await this.store.readState(projectId,sessionId));
  }
  async resumeAfterAccountSwitch({projectId,sessionId,projectRoot=null,targetRoot=null}){
    if(this.active.has(String(projectId)))return this.session({projectId,sessionId});
    const state=await this.store.readState(projectId,sessionId);if(!state||state.accountSwitchPending!==true)return state;
    if(state.advisorContinuation){
      const saved=state.advisorContinuation;
      let allowed=false;const restored=await this.store.writeState(projectId,sessionId,draft=>{if(draft.accountSwitchPending!==true)return;allowed=true;draft.accountSwitchPending=false;draft.advisorContinuation=null;draft.status=saved.status;draft.phase=saved.phase;draft.pauseRequested=saved.pauseRequested;draft.stopRequested=saved.stopRequested;draft.lastError=saved.lastError;});
      if(!allowed)return this.session({projectId,sessionId});return this.advisorMessage({projectId,sessionId,projectRoot:projectRoot||state.projectRoot,targetRoot:targetRoot||state.targetRoot,text:saved.text,materials:saved.materials||[],continueExistingMessage:true,expectedContinuationRevision:restored.revision});
    }
    if(!['PAUSED','STOPPED','FAILED'].includes(state.status))return state;
    await this.store.writeState(projectId,sessionId,draft=>{draft.accountSwitchPending=false;});return this.resume({projectId,sessionId,projectRoot:projectRoot||state.projectRoot,targetRoot:targetRoot||state.targetRoot});
  }
  async shutdown(){for(const operation of this.active.values()){operation.controller.abort("app-shutdown");await operation.stopModel?.().catch(()=>{});}await this.processRunner.stopAll().catch(()=>{});await Promise.allSettled([...this.active.values()].map(item=>item.promise));}
  async #launch({projectId,projectRoot,targetRoot,sessionId,startPhase,initialOperationId=null,assistantCreation=null,assertCurrent}){
    const controller=new AbortController(),operationId=initialOperationId||id("cleanup-operation"),record={projectId,sessionId,operationId,startPhase,controller,promise:null,stopModel:null};this.active.set(String(projectId),record);
    const input={projectId,sourceRoot:projectRoot,targetRoot,ownerId:sessionId,sessionId,operationId,kind:"cleanup",signal:controller.signal,...(assistantCreation?{assistantCreation,assertCurrent}:{})},execute=async cyclePermit=>{record.nativeExecuting=true;try{return await (this.lifecycleAdapter?.run?this.lifecycleAdapter.run({...input,cyclePermit},()=>this.#run({projectId,projectRoot,targetRoot,sessionId,startPhase,operation:record})):this.#run({projectId,projectRoot,targetRoot,sessionId,startPhase,operation:record}));}catch(error){await this.#fail({projectId,sessionId,error,aborted:controller.signal.aborted,abortReason:controller.signal.reason});if(error.nativeEffectUnknown)await this.store.writeState(projectId,sessionId,state=>{state.lastError={...state.lastError,nativeEffectUnknown:true};});throw error;}finally{record.nativeExecuting=false;if(this.queueAdapter)await this.store.writeState(projectId,sessionId,state=>{state.queueInvocation={...state.queueInvocation,callbackReturned:true,nativeOperationId:operationId};});}};
    const scheduled=this.queueAdapter?this.queueAdapter.schedule(input,record,execute):execute(null),promise=scheduled.catch(()=>{}).finally(()=>{if(this.active.get(String(projectId))?.operationId===operationId)this.active.delete(String(projectId));this.emit("changed",{projectId,sessionId});});record.promise=promise;void promise.catch(()=>{});await scheduled.accepted;return operationId;
  }
  async #run({projectId,projectRoot,targetRoot,sessionId,startPhase,operation}){const signal=operation.controller.signal,settings=await this.store.settings(projectId,sessionId);if(await this.#recoverApplication({projectId,sessionId,projectRoot,targetRoot,settings,operation}))return;let candidates=await this.#latestCandidates(projectId,sessionId),buildContract=await this.store.readJson(projectId,sessionId,"buildContract",null),baselineResults=[];
    if(startPhase==="analysis"){
      await this.#transition(projectId,sessionId,"ANALYZING","analysis",operation.operationId);
      let inventory=await this.store.readJson(projectId,sessionId,"analysisInventory",null);
      if(!inventory){inventory=await this.inventoryService.scan({sourceRoot:targetRoot,settings,signal,onProgress:progress=>this.emit("progress",{projectId,sessionId,phase:"analysis",progress})});await this.store.writeJson(projectId,sessionId,"analysisInventory",inventory);await this.store.writeJson(projectId,sessionId,"analysisSettings",settings);}
      if(!buildContract){buildContract=await this.buildContractService.discover(targetRoot);await this.store.writeJson(projectId,sessionId,"buildContract",buildContract);await this.store.writeJson(projectId,sessionId,"analysisBuildFiles",await Promise.all((buildContract.sourceFiles||[]).map(async relative=>({path:relative,hash:await hashFile(safePath(targetRoot,relative),signal)}))));}
      const savedIds=new Set(candidates.map(candidate=>candidate.candidateId));
      for(const candidate of inventory.candidates)if(!savedIds.has(candidate.candidateId))await this.store.append(projectId,sessionId,"candidates",{type:"CANDIDATE_REVISION",candidate});
      candidates=await this.#latestCandidates(projectId,sessionId);
      if(this.modelAdapter?.run&&(candidates.length||settings.depth!=="fast")){const result=await this.#model(operation,{role:"cleanupAnalyzer",projectId,sessionId,projectRoot,targetRoot,workingDirectory:targetRoot,settings,candidates,buildContract,accessMode:"readOnly"});candidates=await this.#applyModelFindings(projectId,sessionId,candidates,result?.findings||[],"analyzer");candidates=await this.#mergeDiscoveries(projectId,sessionId,candidates,result?.discoveries||[],inventory.sourceAnchor,settings);}
      if(this.modelAdapter?.run&&candidates.some(item=>item.status!=="PROTECTED")){const result=await this.#model(operation,{role:"cleanupSafetyReviewer",projectId,sessionId,projectRoot,targetRoot,workingDirectory:targetRoot,settings,candidates,buildContract,accessMode:"readOnly"});candidates=await this.#applyModelFindings(projectId,sessionId,candidates,result?.findings||[],"safety-review");}
      await this.store.writeState(projectId,sessionId,draft=>{draft.sourceAnchor=inventory.sourceAnchor;draft.summary.found=candidates.length;draft.summary.deferred=candidates.filter(item=>item.status==="DEFERRED"||item.status==="PROTECTED").length;draft.status=settings.autoContinue?"PLANNING":"REVIEWING";draft.phase=settings.autoContinue?"planning":"review";draft.activeOperation=null;});
      await this.store.append(projectId,sessionId,"journal",{type:"ANALYSIS_COMPLETED",found:candidates.length});
      if(await this.#pauseBoundary(projectId,sessionId))return;if(!settings.autoContinue){await this.#sync(projectId,sessionId);return;}
    }
    await this.#transition(projectId,sessionId,"PLANNING","planning",operation.operationId);
    candidates=await this.#latestCandidates(projectId,sessionId);const admitted=candidates.filter(item=>this.#admitted(item,settings)).filter((item,index,items)=>items.findIndex(candidate=>candidate.candidateId===item.candidateId)===index);
    if(!admitted.length){const receipt={schemaVersion:1,status:"PASS",summary:"Допущенных к удалению кандидатов нет.",checks:[],completedAt:now()};await this.store.writeJson(projectId,sessionId,"finalReceipt",receipt);await this.#complete(projectId,sessionId,{admitted:0,removed:0});return;}
    await this.#assertSourceBasis({projectId,sessionId,targetRoot,settings,admitted,signal});
    const strategy=this.#strategy(settings,admitted),confirmation=this.#confirmation(settings,admitted),verificationCommands=this.#verificationCommands(buildContract.commands,confirmation.effective),batches=strategy==="single-safe-pass"?[admitted]:this.#groupBatches(admitted);let verificationPlan=await this.store.readJson(projectId,sessionId,"verificationPlan",null);const planBasis=JSON.stringify({strategy,confirmation,candidates:admitted.map(item=>`${item.candidateId}@${item.revision}`),commands:verificationCommands});if(verificationPlan&&!this.#planMatches(verificationPlan,{planBasis,strategy,confirmation,admitted,verificationCommands})){if(workspaceStateForPlan(await this.store.readState(projectId,sessionId)))throw Object.assign(new Error("План изменён после подготовки рабочей копии. Сохранённые порции не будут повторно исполнены; начните отдельную сессию."),{code:"CLEANUP_PLAN_CHANGED"});verificationPlan=null;await this.store.writeJson(projectId,sessionId,"baselineResults",null);}if(!verificationPlan){verificationPlan={schemaVersion:1,planId:id("cleanup-plan"),revision:1,sessionId,basis:planBasis,sourceAnchorId:(await this.store.readState(projectId,sessionId)).sourceAnchor?.digest||null,buildContractRevision:1,strategy,confirmation,batches:batches.map((items,index)=>({batchId:`batch-${index+1}`,candidateRevisions:items.map(item=>`${item.candidateId}@${item.revision}`),checks:verificationCommands.map(command=>command.id),requiresCleanBuild:confirmation.effective==="full"&&verificationCommands.some(command=>command.kind==="build")})),finalChecks:verificationCommands.map(command=>command.id),status:"PREPARING"};await this.store.writeJson(projectId,sessionId,"verificationPlan",verificationPlan);}if(verificationPlan.status==="PREPARING"){if(this.modelAdapter?.run){const planner=await this.#model(operation,{role:"cleanupVerificationPlanner",projectId,sessionId,projectRoot,targetRoot,workingDirectory:targetRoot,settings,candidates:admitted,buildContract:{...buildContract,commands:verificationCommands},verificationPlan,accessMode:"readOnly"});verificationPlan.advisoryChecks=Array.isArray(planner?.additionalChecks)?planner.additionalChecks:[];verificationPlan.plannerSummary=planner?.summary||"";}verificationPlan.status="ACCEPTED";await this.store.writeJson(projectId,sessionId,"verificationPlan",verificationPlan);}
    baselineResults=await this.store.readJson(projectId,sessionId,"baselineResults",null);
    if(!baselineResults){
      try{baselineResults=await this.#runChecks({projectId,sessionId,root:targetRoot,commands:verificationCommands,signal,phase:"baseline"});await this.#recordBaselineSource({projectId,sessionId,targetRoot,settings,buildContract,admitted,signal});await this.store.writeJson(projectId,sessionId,"baselineResults",baselineResults);}
      catch(error){
        // A stopped build may already have written ordinary outputs. Keep only
        // the guarded source basis; incomplete commands are rerun on resume.
        if(signal.aborted)await this.#recordBaselineSource({projectId,sessionId,targetRoot,settings,buildContract,admitted}).catch(async snapshotError=>{await this.store.append(projectId,sessionId,"journal",{type:"BASELINE_SNAPSHOT_UNAVAILABLE",error:{code:snapshotError.code||null,message:snapshotError.message}}).catch(()=>{});});
        throw error;
      }
    }
    if(await this.#pauseBoundary(projectId,sessionId))return;
    const workspaceState=await this.store.readState(projectId,sessionId),workspaceRoot=this.store.sessionPaths(projectId,sessionId).workspace;
    let prepared;
    if(workspaceState.workspaceGeneration){await fs.access(workspaceRoot);prepared={workspaceRoot,generation:workspaceState.workspaceGeneration};}
    else{await this.#transition(projectId,sessionId,"PREPARING_WORKSPACE","workspace",operation.operationId);prepared=await this.workspaceService.prepare({projectId,sessionId,sourceRoot:targetRoot,signal,includeDependencies:buildContract?.kind==="node"&&verificationCommands.length>0,onProgress:progress=>this.emit("progress",{projectId,sessionId,phase:"workspace",progress})});await this.store.writeState(projectId,sessionId,draft=>{draft.workspaceGeneration=prepared.generation;});}
    let removed=0,returned=0,batchResults=[];
    for(let index=0;index<batches.length;index+=1){
      const items=batches[index],batchId=`batch-${index+1}`;
      const batchDir=path.join(this.store.sessionPaths(projectId,sessionId).batches,batchId);
      const receiptName=path.relative(this.store.sessionPaths(projectId,sessionId).root,path.join(batchDir,"receipt.json"));
      const savedReceipt=await this.store.readJson(projectId,sessionId,receiptName,null);
      if(savedReceipt){
        if(JSON.stringify(savedReceipt.candidateRevisions)!==JSON.stringify(items.map(item=>`${item.candidateId}@${item.revision}`)))throw Object.assign(new Error("Подтверждённая порция очистки изменилась после остановки."),{code:"CLEANUP_BATCH_CHANGED"});
        const savedSpec=await this.store.readJson(projectId,sessionId,path.relative(this.store.sessionPaths(projectId,sessionId).root,path.join(batchDir,"execution-spec.json")),null);
        const authorTurn=(await this.store.readState(projectId,sessionId)).modelTurns?.[`cleanupExecutionSpecifier:${batchId}`];
        const review=savedSpec?.modelReview?.review||(authorTurn?.completed?authorTurn.output:null);
        if(!specificationCorresponds(savedSpec,items,settings)||(this.modelAdapter?.run&&!specificationAccepted(savedSpec,review))||(!['PASS','ROLLBACK','REPLAN','EVIDENCE_GAP'].includes(savedReceipt.status)||(savedReceipt.status==="PASS"&&!verificationPassed({...savedReceipt,verdict:savedReceipt.status}))))throw Object.assign(new Error("Сохранённая порция не подтверждает безопасный перенос. Рабочая копия сохранена; повторное исполнение не запущено."),{code:"CLEANUP_SAVED_BATCH_REJECTED",batchId});
        batchResults.push(savedReceipt);if(savedReceipt.status==="PASS")removed+=items.length;else returned+=items.length;
        continue;
      }
      if(await this.#pauseBoundary(projectId,sessionId))return;
      await this.#transition(projectId,sessionId,"EXECUTING","execution",operation.operationId,{batchId});
      const allowedPaths=[...new Set(items.flatMap(item=>item.impact?.paths||[item.path]))];
      const operations=items.flatMap(item=>item.operationType==="manifest-update"
        ?(item.impact?.paths||[item.path]).map((relative,position)=>({type:position===0?"manifest-update":"lockfile-refresh",path:relative,beforeHash:position===0?item.beforeHash:null,reason:item.reason,evidence:item.evidence||[]}))
        :[{type:item.operationType==="edit-required"?"edit":"delete",path:item.path,beforeHash:item.beforeHash,reason:item.reason,evidence:item.evidence||[]}]);
      for(const operation of operations)if(operation.beforeHash===null)operation.beforeHash=await hashFile(safePath(prepared.workspaceRoot,operation.path),signal);
      const specName=path.relative(this.store.sessionPaths(projectId,sessionId).root,path.join(batchDir,"execution-spec.json"));let spec=await this.store.readJson(projectId,sessionId,specName,null);if(!spec){spec={schemaVersion:1,specId:id("cleanup-spec"),revision:1,batchId,candidateRevisions:items.map(item=>`${item.candidateId}@${item.revision}`),sourceAnchorId:(await this.store.readState(projectId,sessionId)).sourceAnchor?.digest||null,workspaceGeneration:prepared.generation,intent:`Выполнить ${items.length} подтверждённых операций очистки`,operations,allowedPaths,forbiddenPaths:settings.protectedPaths||[],invariants:["Исполнитель очистки изменяет только allowedPaths. Воспроизводимые результаты команд проверки учитываются отдельно и не переносятся как несогласованные изменения исходников."],preconditions:[],expectedDiffBounds:{maxFiles:allowedPaths.length},rollbackPolicy:"REQUIRED",verificationPlanRevision:1,status:"ACCEPTED"};;await this.store.writeJson(projectId,sessionId,specName,spec);}
      if(!specificationCorresponds(spec,items,settings))throw Object.assign(new Error("Спецификация не соответствует допущенным путям, операциям или защищённой области."),{code:"CLEANUP_SPEC_SCOPE_EXPANSION",batchId});
      if(this.modelAdapter?.run){
        let review=spec.modelReview?.review;
        if(!review&&spec.modelReview){const turn=(await this.store.readState(projectId,sessionId)).modelTurns?.[`cleanupExecutionSpecifier:${batchId}`];if(turn?.completed)review=turn.output;}
        if(!spec.modelReview)review=await this.#model(operation,{role:"cleanupExecutionSpecifier",projectId,sessionId,projectRoot,targetRoot,workingDirectory:prepared.workspaceRoot,settings,candidates:items,spec,verificationPlan,accessMode:"readOnly"});
        const unsafe=!specificationAccepted(spec,review);spec.modelReview={summary:review?.summary||"",unsafe,review:review||null};
        if(unsafe)throw Object.assign(new Error(review?.summary||"Автор задания не подтвердил соответствие спецификации допущенным операциям."),{code:"CLEANUP_SPEC_REJECTED",batchId});
      }
      await fs.mkdir(batchDir,{recursive:true});await this.store.writeJson(projectId,sessionId,specName,spec);
      const checkpointName=path.relative(this.store.sessionPaths(projectId,sessionId).root,path.join(batchDir,"before-batch.json"));
      let checkpoint=await this.store.readJson(projectId,sessionId,checkpointName,null);
      if(!checkpoint){
        const before=await this.workspaceService.manifest(prepared.workspaceRoot,{signal});
        await this.#saveBatchObjects(projectId,sessionId,prepared.workspaceRoot,before,spec.allowedPaths);
        checkpoint={manifest:before,executed:false,candidateRevisions:spec.candidateRevisions};
        await this.store.writeJson(projectId,sessionId,checkpointName,checkpoint);
      }
      if(JSON.stringify(checkpoint.candidateRevisions)!==JSON.stringify(spec.candidateRevisions))throw Object.assign(new Error("Контрольная точка порции очистки устарела."),{code:"CLEANUP_BATCH_CHECKPOINT_STALE"});
      const beforeBatch=checkpoint.manifest,beforeMap=new Map(beforeBatch.entries.map(item=>[item.path,item]));
      const executorRequest={role:"cleanupExecutor",projectId,sessionId,projectRoot,targetRoot,workingDirectory:prepared.workspaceRoot,settings,candidates:items,spec,verificationPlan,accessMode:"workspaceWrite"};
      const executorTurn=(await this.store.readState(projectId,sessionId)).modelTurns?.[`cleanupExecutor:${batchId}`],completedExecutor=executorTurn?.completed===true;
      const changedExecutorInstruction=completedExecutor&&executorTurn.inputHash!==modelInputHash(executorRequest);
      if(completedExecutor&&!changedExecutorInstruction){
        if(!executorTurn.workspaceManifest)throw Object.assign(new Error("Завершённый исполнитель не имеет достоверного снимка рабочей копии; повторная правка не запущена."),{code:"CLEANUP_EXECUTOR_CHECKPOINT_UNPROVEN",batchId});
        const actual=await this.workspaceService.manifest(prepared.workspaceRoot,{signal});
        const ownEntries=actual.entries.filter(entry=>spec.allowedPaths.includes(entry.path));
        if(JSON.stringify(ownEntries)!==JSON.stringify(executorTurn.workspaceManifest.entries))throw Object.assign(new Error("Рабочая копия отличается от завершённого результата исполнителя."),{code:"CLEANUP_EXECUTOR_WORKSPACE_CHANGED",batchId});
        if(!checkpoint.executed){checkpoint={...checkpoint,executed:true};await this.store.writeJson(projectId,sessionId,checkpointName,checkpoint);}
      }
      if(changedExecutorInstruction)checkpoint={...checkpoint,executed:false};
      if(!checkpoint.executed){
        if(!changedExecutorInstruction)await this.#restoreIncompleteBatch(projectId,sessionId,prepared.workspaceRoot,beforeBatch,spec.allowedPaths,signal);
        for(const item of items.filter(value=>value.operationType==="delete"))await fs.rm(safePath(prepared.workspaceRoot,item.path),{force:true});
        if(items.some(item=>item.operationType!=="delete")){if(!this.modelAdapter?.run)throw Object.assign(new Error("Точечная очистка требует Исполнителя."),{code:"CLEANUP_EXECUTOR_UNAVAILABLE",batchId});await this.#model(operation,executorRequest);}
        checkpoint={...checkpoint,executed:true};await this.store.writeJson(projectId,sessionId,checkpointName,checkpoint);
      }
      const afterBatch=await this.workspaceService.manifest(prepared.workspaceRoot,{signal}),afterMap=new Map(afterBatch.entries.map(item=>[item.path,item])),changed=[...new Set([...beforeMap.keys(),...afterMap.keys()])].filter(relative=>beforeMap.get(relative)?.hash!==afterMap.get(relative)?.hash),outside=changed.filter(relative=>!spec.allowedPaths.includes(relative)&&!(checkpoint.checksStarted&&this.#isCheckArtifact(relative,buildContract)));if(outside.length)throw Object.assign(new Error(`Исполнитель вышел за разрешённую область: ${outside.join(", ")}`),{code:"CLEANUP_EXECUTOR_SCOPE_VIOLATION",batchId,outside});
      const batchPaths=changed.filter(relative=>spec.allowedPaths.includes(relative)),batchChanges=[];
      for(const relative of batchPaths){
        const prior=beforeMap.get(relative),next=afterMap.get(relative);
        const digest=prior?.hash?.replace(/^sha256:/,"");
        const beforeFile=digest?path.join(this.store.sessionPaths(projectId,sessionId).blobs,digest.slice(0,2),digest):null;
        batchChanges.push({path:relative,type:!prior?"added":!next?"deleted":"modified",beforeHash:prior?.hash||null,afterHash:next?.hash||null,before:await verifierFileText(beforeFile,prior),after:await verifierFileText(next?safePath(prepared.workspaceRoot,relative):null,next)});
      }
      checkpoint={...checkpoint,checksStarted:true};await this.store.writeJson(projectId,sessionId,checkpointName,checkpoint);
      await this.#transition(projectId,sessionId,"VERIFYING_BATCH","batch-verification",operation.operationId,{batchId});const checks=await this.#runChecks({projectId,sessionId,root:prepared.workspaceRoot,commands:verificationCommands,signal,phase:`batch:${batchId}`}),failed=this.#regressions(baselineResults,checks);let modelVerdict={verdict:failed.length?"ROLLBACK":"PASS",summary:failed.length?"Адресная проверка порции не прошла.":"Адресные проверки порции пройдены.",findings:failed.map(item=>({classification:"CAUSED_BY_CLEANUP",criterion:item.commandId,evidence:[item.stderr||item.stdout||"exit code"],message:"Команда стала завершаться ошибкой после очистки."}))};if(this.modelAdapter?.run&&!failed.length)modelVerdict=await this.#model(operation,{role:"cleanupBatchVerifier",projectId,sessionId,projectRoot,targetRoot,workingDirectory:prepared.workspaceRoot,settings,spec,batchChanges,verificationPlan,checks,baselineResults,accessMode:"readExecute"})||modelVerdict;
      if(!verificationPassed(modelVerdict)){modelVerdict={...modelVerdict,verdict:modelVerdict.verdict==="PASS"?"ROLLBACK":modelVerdict.verdict};for(const relative of batchPaths){const prior=beforeMap.get(relative),target=safePath(prepared.workspaceRoot,relative);if(!prior){await fs.rm(target,{force:true,recursive:true});continue;}const digest=prior.hash.replace(/^sha256:/,""),blob=path.join(this.store.sessionPaths(projectId,sessionId).blobs,digest.slice(0,2),digest);await fs.mkdir(path.dirname(target),{recursive:true});await fs.copyFile(blob,target);}returned+=items.length;}else removed+=items.length;const batchReceipt={schemaVersion:1,batchId,status:modelVerdict.verdict,candidateRevisions:items.map(item=>`${item.candidateId}@${item.revision}`),checks,findings:modelVerdict.findings||[],completedAt:now()};batchResults.push(batchReceipt);await this.store.writeJson(projectId,sessionId,path.relative(this.store.sessionPaths(projectId,sessionId).root,path.join(batchDir,"receipt.json")),batchReceipt);await this.store.writeState(projectId,sessionId,draft=>{draft.summary.admitted=admitted.length;draft.summary.removed=removed;draft.summary.returned=returned;});}
    if(await this.#pauseBoundary(projectId,sessionId))return;await this.#transition(projectId,sessionId,"FINAL_VERIFYING","final-verification",operation.operationId);const finalChecks=await this.#runChecks({projectId,sessionId,root:prepared.workspaceRoot,commands:verificationCommands,signal,phase:"final-workspace"}),finalFailures=this.#regressions(baselineResults,finalChecks),workspaceChanges=(await this.workspaceService.diff({projectId,sessionId,signal})).changes,allowed=new Set(admitted.flatMap(item=>item.impact?.paths||[item.path])),checkArtifacts=workspaceChanges.filter(item=>!allowed.has(item.path)&&this.#isCheckArtifact(item.path,buildContract)),outside=workspaceChanges.filter(item=>!allowed.has(item.path)&&!checkArtifacts.includes(item));if(outside.length)throw Object.assign(new Error("Проверка изменила файлы вне согласованной области: "+outside.map(item=>item.path).join(", ")),{code:"CLEANUP_CHECK_SCOPE_VIOLATION",paths:outside.map(item=>item.path)});const changes=workspaceChanges.filter(item=>allowed.has(item.path)),drift=await this.workspaceService.sourceDrift({sourceRoot:targetRoot,changes,signal});if(drift){const error=Object.assign(new Error(`Оригинал изменился перед финальным применением: ${drift.path}`),{code:"CLEANUP_SOURCE_CHANGED",path:drift.path});await this.#recordReconciliation({projectId,sessionId,projectRoot,targetRoot,settings,changes,verificationPlan:{...verificationPlan,batchResults},operation,error});throw error;}let finalVerdict={verdict:finalFailures.length?"ROLLBACK":"PASS",summary:finalFailures.length?"Итоговые проверки рабочей области не прошли.":"Итоговые проверки рабочей области пройдены.",findings:[]};if(this.modelAdapter?.run&&!finalFailures.length)finalVerdict=await this.#model(operation,{role:"cleanupFinalVerifier",projectId,sessionId,projectRoot,targetRoot,workingDirectory:prepared.workspaceRoot,settings,candidates:await this.#latestCandidates(projectId,sessionId),changes,verificationPlan:{...verificationPlan,batchResults},checks:finalChecks,baselineResults,checkArtifacts,accessMode:"readExecute"})||finalVerdict;if(!verificationPassed(finalVerdict))throw Object.assign(new Error(finalVerdict.summary||"Финальная проверка очистки не пройдена."),{code:"CLEANUP_FINAL_VERIFICATION_FAILED",verdict:finalVerdict});
    let application;
    try{
      application=await this.workspaceService.apply({projectId,sessionId,sourceRoot:targetRoot,changes,signal,context:{settings,modelRequired:Boolean(this.modelAdapter?.run),strategy,confirmation,batchResults,changes,checkArtifacts,baselineResults,finalChecks,finalVerdict,verificationCommands,removed,returned,admittedCount:admitted.length}});
    }catch(error){
      if(error.code==="CLEANUP_SOURCE_CHANGED")await this.#recordReconciliation({projectId,sessionId,projectRoot,targetRoot,settings,changes,verificationPlan,operation,error});
      throw error;
    }
    let postApplyChecks=[];
    try{
      postApplyChecks=await this.#runChecks({projectId,sessionId,root:targetRoot,commands:verificationCommands,signal,phase:"post-apply"});
      const postFailures=this.#regressions(baselineResults,postApplyChecks);
      if(postFailures.length)throw Object.assign(new Error("Проверка оригинала после применения не прошла."),{code:"CLEANUP_POST_APPLY_FAILED",postFailures,application});
      const afterDrift=await this.workspaceService.sourceDrift({sourceRoot:targetRoot,changes:changes.map(change=>({...change,beforeHash:change.afterHash})),signal});
      if(afterDrift)throw Object.assign(new Error("После применения файл изменился: "+afterDrift.path),{code:"CLEANUP_POST_APPLY_CHANGED",path:afterDrift.path,application});
    }catch(error){
      const rollback=await this.workspaceService.revert({projectId,sessionId,sourceRoot:targetRoot,changes,applicationId:application.applicationId,journalFile:application.journalFile,error});
      if(rollback.recoveryRequired){error.recoveryRequired=true;error.rollback=rollback;}
      else await this.store.writeState(projectId,sessionId,draft=>{draft.summary.returned=Number(draft.summary.returned||0)+removed;draft.summary.removed=0;});
      throw error;
    }
    const receipt={schemaVersion:1,status:"PASS",strategy,confirmation,batchResults,changes,checkArtifacts,application,baselineResults,finalChecks,postApplyChecks,verdict:finalVerdict,completedAt:now()};
    await this.store.writeJson(projectId,sessionId,"finalReceipt",receipt);
    receipt.application=await this.workspaceService.finalizeApplication({projectId,sessionId,sourceRoot:targetRoot,journalFile:application.journalFile});
    await this.store.writeJson(projectId,sessionId,'finalReceipt',receipt);
    await this.#complete(projectId,sessionId,{admitted:admitted.length,removed,returned});
  }
  async #recoverApplication({projectId,sessionId,targetRoot,settings,operation}){
    const journals=await this.workspaceService.inspectApplications({projectId,sessionId,sourceRoot:targetRoot});
    if(!journals.length)return false;
    if(journals.length!==1||journals[0].nativeRunning)throw Object.assign(new Error('Перенос не завершён прежним процессом; файлы не изменены.'),{code:'CLEANUP_RECOVERY_REQUIRED',recoveryRequired:true});
    const journal=journals[0],context=journal.context;
    if(journal.status==='PREPARED'||journal.status==='RECOVERY_REQUIRED'){
      const rollback=await this.workspaceService.revert({projectId,sessionId,sourceRoot:targetRoot,journalFile:journal.journalFile});
      if(rollback.recoveryRequired)throw Object.assign(new Error('Не все собственные изменения можно безопасно вернуть.'),{code:'CLEANUP_RECOVERY_REQUIRED',recoveryRequired:true,rollback});
      return false;
    }
    try{
      if(!context||JSON.stringify(context.settings)!==JSON.stringify(settings)||!verificationPassed(context.finalVerdict))throw Object.assign(new Error('Основание сохранённого переноса не подтверждено.'),{code:'CLEANUP_SAVED_APPLICATION_REJECTED'});
      const candidates=await this.#latestCandidates(projectId,sessionId),admitted=candidates.filter(item=>this.#admitted(item,settings));
      const paths=this.store.sessionPaths(projectId,sessionId),allowed=new Set();
      const bytes=value=>JSON.stringify((value||[]).map(change=>({path:change.path,beforeHash:change.beforeHash,afterHash:change.afterHash})));
      if(bytes(context.changes)!==bytes(journal.changes))throw Object.assign(new Error('Изменения журнала не совпадают с проверенным diff.'),{code:'CLEANUP_SAVED_APPLICATION_REJECTED'});
      for(const batch of context.batchResults||[]){
        const items=admitted.filter(item=>batch.candidateRevisions.includes(item.candidateId+'@'+item.revision));
        const spec=await this.store.readJson(projectId,sessionId,path.join('batches',batch.batchId,'execution-spec.json'),null);
        const author=(await this.store.readState(projectId,sessionId)).modelTurns?.['cleanupExecutionSpecifier:'+batch.batchId];
        const review=spec?.modelReview?.review||(author?.completed?author.output:null);
        const receipt=await this.store.readJson(projectId,sessionId,path.join('batches',batch.batchId,'receipt.json'),null);
        if(JSON.stringify(receipt)!==JSON.stringify(batch))throw Object.assign(new Error('Квитанция порции изменилась после переноса.'),{code:'CLEANUP_SAVED_BATCH_REJECTED'});
        if(batch.status==='PASS')for(const relative of spec?.allowedPaths||[])allowed.add(relative);
        if(JSON.stringify(items.map(item=>item.candidateId+'@'+item.revision))!==JSON.stringify(batch.candidateRevisions)||!specificationCorresponds(spec,items,settings)||(context.modelRequired&&!specificationAccepted(spec,review))||!['PASS','ROLLBACK','REPLAN','EVIDENCE_GAP'].includes(batch.status)||(batch.status==='PASS'&&!verificationPassed({...batch,verdict:'PASS'})))throw Object.assign(new Error('Сохранённая порция переноса отклонена.'),{code:'CLEANUP_SAVED_BATCH_REJECTED'});
      }
      if(journal.changes.some(change=>!allowed.has(change.path)))throw Object.assign(new Error('Перенос содержит путь вне принятых порций.'),{code:'CLEANUP_SAVED_APPLICATION_REJECTED'});
      const drift=await this.workspaceService.sourceDrift({sourceRoot:targetRoot,changes:journal.changes.map(change=>({...change,beforeHash:change.afterHash})),signal:operation.controller.signal});
      if(drift)throw Object.assign(new Error('Оригинал изменён после переноса: '+drift.path),{code:'CLEANUP_POST_APPLY_CHANGED'});
      if(journal.status==='FINALIZED'){
        const receipt=await this.store.readJson(projectId,sessionId,'finalReceipt',null);
        if(receipt?.application?.applicationId!==journal.applicationId||!verificationPassed(receipt.verdict))throw Object.assign(new Error('Нет подтверждённого результата завершённого переноса.'),{code:'CLEANUP_RECOVERY_REQUIRED',recoveryRequired:true});
        receipt.application=await this.workspaceService.finalizeApplication({projectId,sessionId,sourceRoot:targetRoot,journalFile:journal.journalFile});
        await this.store.writeJson(projectId,sessionId,'finalReceipt',receipt);
        await this.#complete(projectId,sessionId,{admitted:context.admittedCount,removed:context.removed,returned:context.returned});return true;
      }
      await this.#transition(projectId,sessionId,'FINAL_VERIFYING','post-apply',operation.operationId);
      const postApplyChecks=await this.#runChecks({projectId,sessionId,root:targetRoot,commands:context.verificationCommands,signal:operation.controller.signal,phase:'post-apply'});
      if(this.#regressions(context.baselineResults,postApplyChecks).length)throw Object.assign(new Error('Проверки после восстановленного переноса не прошли.'),{code:'CLEANUP_POST_APPLY_FAILED'});
      const after=await this.workspaceService.sourceDrift({sourceRoot:targetRoot,changes:journal.changes.map(change=>({...change,beforeHash:change.afterHash})),signal:operation.controller.signal});
      if(after)throw Object.assign(new Error('Оригинал изменился во время проверок.'),{code:'CLEANUP_POST_APPLY_CHANGED'});
      const {finalVerdict:verdict,verificationCommands:unused,settings:oldSettings,modelRequired,removed,returned,admittedCount,...receiptContext}=context;
      await this.store.writeJson(projectId,sessionId,'finalReceipt',{schemaVersion:1,status:'PASS',...receiptContext,application:require('./application-journal').applicationSummary(journal),postApplyChecks,verdict,completedAt:now(),recovered:true});
      const receipt=await this.store.readJson(projectId,sessionId,'finalReceipt',null);
      receipt.application=await this.workspaceService.finalizeApplication({projectId,sessionId,sourceRoot:targetRoot,journalFile:journal.journalFile});
      await this.store.writeJson(projectId,sessionId,'finalReceipt',receipt);
      await this.#complete(projectId,sessionId,{admitted:admittedCount,removed,returned});return true;
    }catch(error){
      const current=await new (require('../multi-project/atomic-json-store').AtomicJsonStore)({filePath:journal.journalFile}).read(null).catch(()=>null);
      if(journal.status==='FINALIZED'||!current||current.status==='FINALIZED'){error.recoveryRequired=true;throw error;}
      const rollback=await this.workspaceService.revert({projectId,sessionId,sourceRoot:targetRoot,journalFile:journal.journalFile,error});
      if(rollback.recoveryRequired){error.recoveryRequired=true;error.rollback=rollback;}throw error;
    }
  }
  #planMatches(plan,{planBasis,strategy,confirmation,admitted,verificationCommands}){
    if(plan.basis!==undefined)return plan.basis===planBasis;
    // Older sessions have no basis field; use their already saved decisions.
    return plan.strategy===strategy&&JSON.stringify(plan.confirmation)===JSON.stringify(confirmation)
      &&JSON.stringify((plan.batches||[]).flatMap(batch=>batch.candidateRevisions).sort())===JSON.stringify(admitted.map(item=>`${item.candidateId}@${item.revision}`).sort())
      &&JSON.stringify(plan.finalChecks||[])===JSON.stringify(verificationCommands.map(command=>command.id));
  }
  async #assertSourceBasis({projectId,sessionId,targetRoot,settings,admitted,signal}){
    const inventory=await this.store.readJson(projectId,sessionId,"analysisInventory",null);
    if(!inventory?.sourceAnchor)return;
    const analysisSettings=await this.store.readJson(projectId,sessionId,"analysisSettings",null);
    const scope=value=>JSON.stringify(Object.fromEntries(["searchPreset","categories","depth","scopeKind","includePaths","protectedPaths"].map(key=>[key,value[key]])));
    if(analysisSettings&&scope(analysisSettings)!==scope(settings))throw Object.assign(new Error("Область или глубина анализа изменена. Запустите новый анализ очистки; прежние решения сохранены."),{code:"CLEANUP_ANALYSIS_SETTINGS_CHANGED"});
    const current=await this.inventoryService.scan({sourceRoot:targetRoot,settings,signal});
    const protectedPaths=new Set(current.files.filter(file=>file.protected).map(file=>file.path));
    const protectedCandidate=admitted.find(item=>(item.impact?.paths||[item.path]).some(relative=>protectedPaths.has(relative)));
    if(protectedCandidate)throw Object.assign(new Error("Допущенная операция затрагивает защищённый или неоднозначный путь: "+protectedCandidate.path),{code:"CLEANUP_PROTECTED_PATH",path:protectedCandidate.path});
    const basis=await this.store.readJson(projectId,sessionId,"baselineSourceAnchor",null)||inventory.sourceAnchor;
    if(current.sourceAnchor.digest!==basis.digest)throw Object.assign(new Error("Проект изменился после анализа. Прежние решения не будут применены к новым файлам; выполните новый анализ."),{code:"CLEANUP_ANALYSIS_SOURCE_CHANGED"});
    const buildFiles=await this.store.readJson(projectId,sessionId,"analysisBuildFiles",[]);
    for(const file of buildFiles){
      let actual=null;try{actual=await hashFile(safePath(targetRoot,file.path),signal);}catch(error){if(error.code!=="ENOENT")throw error;}
      if(actual!==file.hash)throw Object.assign(new Error("Основание проверки изменилось после анализа: "+file.path),{code:"CLEANUP_ANALYSIS_SOURCE_CHANGED",path:file.path});
    }
  }
  async #recordBaselineSource({projectId,sessionId,targetRoot,settings,buildContract,admitted,signal}){
    const inventory=await this.store.readJson(projectId,sessionId,"analysisInventory",null);
    if(!inventory?.sourceAnchor)return;
    const current=(await this.inventoryService.scan({sourceRoot:targetRoot,settings,signal})).sourceAnchor;
    const before=new Map(inventory.sourceAnchor.files.map(file=>[file.path,file.hash])),after=new Map(current.files.map(file=>[file.path,file.hash]));
    const candidatePaths=new Set(admitted.flatMap(item=>item.impact?.paths||[item.path]));
    const changed=[...new Set([...before.keys(),...after.keys()])].filter(file=>before.get(file)!==after.get(file));
    const outside=changed.filter(file=>candidatePaths.has(file)||!this.#isCheckArtifact(file,buildContract));
    if(outside.length)throw Object.assign(new Error("Исходные файлы изменились во время baseline: "+outside.join(", ")),{code:"CLEANUP_BASELINE_SOURCE_CHANGED",paths:outside});
    // The baseline may produce build outputs. Resume compares this actual state,
    // while approved source files must still match the original analysis.
    await this.store.writeJson(projectId,sessionId,"baselineSourceAnchor",current);
  }
  #isCheckArtifact(file,buildContract){return /(?:^|\/)(?:dist|build|coverage|\.cache|__pycache__)(?:\/|$)/u.test(file)||(buildContract?.kind==="dotnet"&&/(?:^|\/)(?:bin|obj)(?:\/|$)/u.test(file));}
  #groupBatches(items){
    const groups=[];
    for(const item of items){
      const paths=new Set(item.impact?.paths||[item.path]);
      const overlapping=groups.filter(group=>group.some(candidate=>(candidate.impact?.paths||[candidate.path]).some(file=>paths.has(file))));
      if(!overlapping.length){groups.push([item]);continue;}
      const merged=[...overlapping.flat(),item];
      for(const group of overlapping)groups.splice(groups.indexOf(group),1);
      groups.push(merged);
    }
    return groups;
  }
  #strategy(settings,admitted){if(settings.executionStrategy!=="automatic")return settings.executionStrategy;if(admitted.length<=5&&!admitted.some(item=>["migrations","public-contracts","compatibility"].includes(item.category)))return "single-safe-pass";return "batches";}
  #confirmation(settings,admitted){const order=["basic","standard","full"],requested=order.includes(settings.confirmation)?settings.confirmation:"standard";let minimum="basic";for(const item of admitted){if(["dependencies","configuration","compatibility","public-contracts","migrations"].includes(item.category)){minimum="full";break;}if(["code","resources","styles","localization","adapters","feature-flags"].includes(item.category))minimum="standard";}const effective=order[Math.max(order.indexOf(requested),order.indexOf(minimum))];return {requested,minimum,effective,elevated:effective!==requested};}
  #verificationCommands(commands,effective){if(effective==="full")return [...commands];if(effective==="standard")return commands.filter(command=>command.required!==false||["typecheck","lint","test","build"].includes(command.kind));return commands.filter(command=>["typecheck","lint"].includes(command.kind));}
  async #recordReconciliation({projectId,sessionId,projectRoot,targetRoot,settings,changes,verificationPlan,operation,error}){if(!this.modelAdapter?.run)return null;const reconciliation=await this.#model(operation,{role:"cleanupReconciler",projectId,sessionId,projectRoot,targetRoot,workingDirectory:targetRoot,settings,changes,verificationPlan,text:`Оригинал изменился перед применением: ${error.path||"неизвестный путь"}`,accessMode:"readOnly"}).catch(modelError=>({classification:"UNKNOWN",summary:modelError.message}));await this.store.writeJson(projectId,sessionId,"reconciliation",{schemaVersion:1,error:{code:error.code,path:error.path||null},result:reconciliation,createdAt:now()});error.reconciliation=reconciliation;return reconciliation;}
  #assertRoots(state,{projectRoot,targetRoot}){if(!state||canonical(state.projectRoot)!==canonical(projectRoot)||canonical(state.targetRoot)!==canonical(targetRoot))throw Object.assign(new Error("Область проекта изменилась после создания сессии очистки."),{code:"CLEANUP_TARGET_CHANGED"});}
  #admitted(candidate,settings){if(candidate.operationType&&!["delete","edit-required","manifest-update"].includes(candidate.operationType))return false;if(["PROTECTED","DEFERRED","REJECTED"].includes(candidate.status))return false;if(candidate.userDecision?.decision==="admit")return true;if(candidate.status==="PROVEN")return true;return settings.policy!=="proven"&&candidate.status==="VERIFIED";}
  async #applyModelFindings(projectId,sessionId,candidates,findings,source){const byId=new Map(findings.filter(item=>item.candidateId).map(item=>[String(item.candidateId),item])),pathCounts=candidates.reduce((counts,item)=>counts.set(item.path,(counts.get(item.path)||0)+1),new Map()),byUniquePath=new Map(findings.filter(item=>!item.candidateId&&pathCounts.get(String(item.path).replace(/\\/g,"/"))===1).map(item=>[String(item.path).replace(/\\/g,"/"),item])),next=[];for(let candidate of candidates){if(candidate.userDecision){next.push(candidate);continue;}const finding=byId.get(candidate.candidateId)||byUniquePath.get(candidate.path);if(finding&&["ADMIT","DEFER","PROTECT"].includes(finding.classification)){let status;if(finding.classification==="ADMIT"&&!(Array.isArray(finding.evidence)&&finding.evidence.some(value=>typeof value==="string"&&value.trim()))){finding.classification="DEFER";}if(finding.classification==="ADMIT")status=candidate.status==="PROTECTED"?"PROTECTED":candidate.status==="PROVEN"?"PROVEN":"VERIFIED";else status=finding.classification==="PROTECT"?"PROTECTED":"DEFERRED";candidate={...candidate,revision:candidate.revision+1,status,modelReview:{source,reason:finding.reason,evidence:finding.evidence||[]}};await this.store.append(projectId,sessionId,"candidates",{type:"CANDIDATE_REVISION",candidate});}else if(source==="safety-review"&&candidate.status!=="PROVEN"&&candidate.status!=="PROTECTED"){candidate={...candidate,revision:candidate.revision+1,status:"DEFERRED",modelReview:{source,reason:"Ревьюер безопасности не подтвердил кандидата явно по candidateId.",evidence:[]}};await this.store.append(projectId,sessionId,"candidates",{type:"CANDIDATE_REVISION",candidate});}next.push(candidate);}return next;}
  async #mergeDiscoveries(projectId,sessionId,candidates,discoveries,sourceAnchor,settings){const files=new Map((sourceAnchor?.files||[]).map(item=>[item.path,item])),categories=new Set(settings.categories||[]),previous=(await this.#latestCandidates(projectId,sessionId)).filter(item=>item.discoveredBy==="cleanupAnalyzer"),candidateKeys=new Set(candidates.map(item=>`${item.path}\0${item.kind}`)),known=new Set([...candidateKeys,...previous.map(item=>`${item.path}\0${item.kind}`)]),next=[...candidates,...previous.filter(item=>!candidateKeys.has(`${item.path}\0${item.kind}`))];for(const raw of discoveries){const relative=String(raw.path||"").replace(/\\/g,"/"),file=files.get(relative),key=`${relative}\0${String(raw.kind||"")}`;if(!file||file.protected||known.has(key)||!categories.has(raw.category)||!Array.isArray(raw.evidence)||!raw.evidence.length)continue;const protectedReview=["public-contracts","migrations"].includes(raw.category)||raw.operationType==="protected-review",candidate={candidateId:id("candidate"),revision:1,path:relative,category:raw.category,kind:String(raw.kind||"semantic-cleanup"),status:protectedReview?"PROTECTED":"NEEDS_VERIFICATION",reason:String(raw.reason||"Кандидат найден смысловым анализом."),evidence:(raw.evidence||[]).map(value=>({kind:"model-evidence",value:String(value)})),operationType:raw.operationType||"edit-required",size:file.size,beforeHash:file.hash,impact:{paths:[relative],scenarios:[]},discoveredBy:"cleanupAnalyzer"};await this.store.append(projectId,sessionId,"candidates",{type:"CANDIDATE_REVISION",candidate});known.add(key);next.push(candidate);}return next;}
  async #latestCandidates(projectId,sessionId,options={}){const events=await this.store.readLines(projectId,sessionId,"candidates",options),map=new Map();for(const event of events)if(event.candidate?.candidateId)map.set(event.candidate.candidateId,event.candidate);return [...map.values()];}
  async #runChecks({projectId,sessionId,root,commands,signal,phase}){const results=[],key=`${projectId}/${sessionId}`;for(const command of commands){if(signal.aborted)throw Object.assign(new Error("Проверки остановлены."),{code:"OPERATION_STOPPED"});const operationId=id("cleanup-check"),running=this.runningChecks.get(key)||new Set();running.add(operationId);this.runningChecks.set(key,running);let result;try{result=await this.processRunner.run({root,argv:command.argv,cwd:command.cwd,timeoutMs:command.timeoutMs,signal,operationId});}finally{if(!this.processRunner.active?.has(operationId))running.delete(operationId);if(!running.size)this.runningChecks.delete(key);}results.push({commandId:command.id,label:command.label,phase,...result});await this.store.append(projectId,sessionId,"journal",{type:"CHECK_COMPLETED",phase,commandId:command.id,code:result.code,timedOut:result.timedOut,aborted:result.aborted});signal.throwIfAborted();}return results;}
  #regressions(baseline,after){const prior=new Map(baseline.map(item=>[item.commandId,item]));return after.filter(item=>item.code!==0&&prior.get(item.commandId)?.code===0);}
  async #saveBatchObjects(projectId,sessionId,workspaceRoot,manifest,allowedPaths){
    const byPath=new Map(manifest.entries.map(item=>[item.path,item]));
    for(const relative of allowedPaths){
      const item=byPath.get(relative);if(!item)continue;
      const digest=item.hash.replace(/^sha256:/,""),objectPath=path.join(this.store.sessionPaths(projectId,sessionId).blobs,digest.slice(0,2),digest);
      await fs.mkdir(path.dirname(objectPath),{recursive:true});
      try{await fs.copyFile(safePath(workspaceRoot,relative),objectPath,require("node:fs").constants.COPYFILE_EXCL);}catch(error){if(error.code!=="EEXIST")throw error;}
    }
  }
  async #restoreIncompleteBatch(projectId,sessionId,workspaceRoot,before,allowedPaths,signal){
    const current=await this.workspaceService.manifest(workspaceRoot,{signal}),prior=new Map(before.entries.map(item=>[item.path,item])),actual=new Map(current.entries.map(item=>[item.path,item])),allowed=new Set(allowedPaths);
    const changed=[...new Set([...prior.keys(),...actual.keys()])].filter(relative=>prior.get(relative)?.hash!==actual.get(relative)?.hash);
    const outside=changed.filter(relative=>!allowed.has(relative));
    if(outside.length)throw Object.assign(new Error("Рабочая копия очистки изменилась вне порции; автоматическое продолжение небезопасно."),{code:"CLEANUP_BATCH_OUTSIDE_SCOPE",paths:outside});
    for(const relative of changed){
      const item=prior.get(relative),target=safePath(workspaceRoot,relative);
      if(!item){await fs.rm(target,{force:true});continue;}
      const digest=item.hash.replace(/^sha256:/,""),objectPath=path.join(this.store.sessionPaths(projectId,sessionId).blobs,digest.slice(0,2),digest);
      await fs.mkdir(path.dirname(target),{recursive:true});await fs.copyFile(objectPath,target);
    }
  }
  async #model(operation,request){
    const state=await this.store.readState(request.projectId,request.sessionId);
    const {assistantBrief,instructionSet,instructionSetHash}=state||{};
    if((instructionSetHash??null)!==(instructionSet?.hash??null))throw Object.assign(Error("Saved Cleanup instruction set changed."),{code:"CLEANUP_INSTRUCTION_CHANGED"});
    cleanupInstructions.resolve(instructionSet);
    if(assistantBrief)request={...request,userRequest:assistantBrief};
    if(request.role==='cleanupAdvisor'){
      if(!request.materials?.length&&!request.materialHistory?.length){request={...request};delete request.materials;delete request.materialHistory;}
      else{const saved=await this.store.readState(request.projectId,request.sessionId),merge=require('../project-workflow/project-chat-materials').retainedChatMaterials;if(JSON.stringify(saved.advisorMaterials||[])!==JSON.stringify(merge(request.materialHistory||[],[{materials:saved.advisorMaterials||[]}])))await this.store.writeState(request.projectId,request.sessionId,draft=>{draft.advisorMaterials=merge(request.materialHistory||[],[{materials:draft.advisorMaterials||[]}]);});}
    }
    if(operation.kind!=="advisor"&&(await this.store.readState(request.projectId,request.sessionId)).pauseRequested)throw Object.assign(Error("Очистка приостановлена на границе модельного хода."),{code:"CLEANUP_PAUSED"});
    const key=`${request.role}:${request.spec?.batchId||"main"}`;
    const inputHash=modelInputHash(instructionSetHash?{...request,instructionSetHash}:request);
    const previous=(await this.store.readState(request.projectId,request.sessionId)).modelTurns?.[key];
    if(previous?.inputHash===inputHash&&previous.completed===true)return previous.output;
    const saved=(await this.store.readTail(request.projectId,request.sessionId,"model-history.jsonl",{limit:1000})).records.findLast(turn=>turn.key===key&&turn.inputHash===inputHash&&turn.completed===true);
    if(saved){await this.store.writeState(request.projectId,request.sessionId,draft=>{draft.modelTurns||={};draft.modelTurns[key]={inputHash,threadId:saved.threadId,turnId:saved.turnId,completed:true,output:saved.output,...(saved.workspaceManifest?{workspaceManifest:saved.workspaceManifest}:{})};});return saved.output;}
    if(operation.controller.signal.aborted)throw Object.assign(new Error("Операция очистки остановлена."),{code:"OPERATION_STOPPED"});
    const threadId=previous?.threadId||null;
    const modelRequest={...request,...(instructionSet?{instructionSet}:{}),inputHash,threadId,requireExistingThread:Boolean(threadId),signal:operation.controller.signal,
      onThreadSelected:async selected=>{if(operation.controller.signal.aborted)throw Object.assign(new Error("Операция очистки остановлена."),{code:"OPERATION_STOPPED"});await this.store.writeState(request.projectId,request.sessionId,draft=>{draft.modelTurns||={};draft.modelTurns[key]={inputHash,threadId:selected,completed:false};});},
      registerStop:stop=>{if(typeof stop==="function")operation.stopModel=stop;}};
    let result;operation.modelPending=true;try{result=this.turnRunner?await this.turnRunner.run(modelRequest,bindings=>this.modelAdapter.run({...modelRequest,...bindings})):await this.modelAdapter.run(modelRequest);}finally{operation.modelPending=false;}
    if(result?.stop)operation.stopModel=result.stop;
    const decoded=require("./model-reply").decode(request.role,result?.output!==undefined||result?.rawText!==undefined||result?.response!==undefined?result:{output:result});
    const output=decoded.output,rawText=decoded.text;
    const completed=result?.completionStatus==="completed"||(!result?.completionStatus&&!operation.controller.signal.aborted);
    let workspaceManifest=null;
    try{if(completed&&request.role==='cleanupExecutor')workspaceManifest={entries:(await this.workspaceService.manifest(request.workingDirectory)).entries.filter(entry=>request.spec.allowedPaths.includes(entry.path))};}
    catch(error){throw Object.assign(new Error('Завершённый исполнитель не имеет сохранённого подтверждения файлов. Рабочая копия сохранена.'),{code:'CLEANUP_COMPLETED_RESULT_UNSAVED',recoveryRequired:request.role==='cleanupExecutor',completedRole:request.role,cause:error});}
    let checkpointError=null;
    if(completed)try{await this.store.writeState(request.projectId,request.sessionId,draft=>{draft.modelTurns||={};draft.modelTurns[key]={inputHash,threadId:result?.threadId||threadId||draft.modelTurns[key]?.threadId||null,turnId:result?.turnId||null,completed:true,output,...(workspaceManifest?{workspaceManifest}:{})};});}catch(error){checkpointError=error;}
    try{await this.store.append(request.projectId,request.sessionId,"model-history.jsonl",{
      type:"MODEL_TURN",role:request.role,key,inputHash,completed,workspaceManifest,threadId:result?.threadId||threadId,turnId:result?.turnId||null,
      ...(instructionSetHash?{instructionSetHash}:{}),
      rawText,output,at:now(),instructionDelivery:result?.instructionDelivery||null,...(result?.issuedInput?{issuedInput:structuredClone(result.issuedInput)}:{}),...(result?.usage?{usage:structuredClone(result.usage)}:{}),
      model:result?.modelId||result?.instructionDelivery?.resolvedModelId||null,reasoningEffort:result?.reasoningEffort||result?.instructionDelivery?.resolvedReasoningEffort||null,profileSource:result?.modelId?"actual":result?.instructionDelivery?.resolvedModelId?"instruction-delivery":"unknown",
      requestedProfile:request.settings?.roleProfiles?.[request.role]||null,
      messages:result?.messages||[],activities:result?.activities||[],aborted:operation.controller.signal.aborted
    });}catch(error){
      if(completed&&checkpointError)throw Object.assign(new Error('Не сохранились ни завершённый ответ, ни его история. Рабочая копия сохранена.'),{code:'CLEANUP_COMPLETED_RESULT_UNSAVED',recoveryRequired:request.role==='cleanupExecutor',completedRole:request.role,cause:error,checkpointError});
      throw error;
    }
    if(operation.controller.signal.aborted)throw Object.assign(new Error("Операция очистки остановлена."),{code:"OPERATION_STOPPED"});
    if(checkpointError)throw checkpointError;
    if(!completed)throw Object.assign(new Error("Модельный ход не подтвердил завершение."),{code:"CLEANUP_MODEL_INCOMPLETE"});
    return output;
  }
  async #transition(projectId,sessionId,status,phase,operationId,extra={}){const state=await this.store.writeState(projectId,sessionId,draft=>{if(draft.stopRequested)throw Object.assign(new Error("Операция очистки остановлена."),{code:"OPERATION_STOPPED"});draft.status=status;draft.phase=phase;draft.activeOperation={operationId,...extra};});await this.store.append(projectId,sessionId,"journal",{type:"STATE_CHANGED",status,phase,operationId,...extra});await this.store.syncIndex(projectId,state);this.emit("changed",{projectId,sessionId});return state;}
  async #pauseBoundary(projectId,sessionId){const result=await this.store.settlePauseBoundary(projectId,sessionId);if(!result.paused)return false;const paused=result.state;await this.#recordWorkspaceStop(projectId,sessionId,paused);await this.store.append(projectId,sessionId,"journal",{type:paused.status,phase:paused.phase});await this.store.syncIndex(projectId,paused);return true;}
  async #recordWorkspaceStop(projectId,sessionId,state){if(!state.workspaceGeneration)return;const root=this.store.sessionPaths(projectId,sessionId).workspace;try{await this.store.writeJson(projectId,sessionId,"stoppedWorkspaceManifest",await this.workspaceService.manifest(root));}catch(error){if(error.code!=="ENOENT")throw error;}}
  async #complete(projectId,sessionId,summary){const state=await this.store.writeState(projectId,sessionId,draft=>{if(draft.stopRequested)throw Object.assign(new Error("Операция очистки остановлена."),{code:"OPERATION_STOPPED"});draft.status="COMPLETED";draft.phase="completed";draft.activeOperation=null;draft.completedAt=now();Object.assign(draft.summary,summary);});await this.store.append(projectId,sessionId,"journal",{type:"COMPLETED",summary:state.summary});await this.store.syncIndex(projectId,state);}
  async #fail({projectId,sessionId,error,aborted,abortReason}){const current=await this.store.readState(projectId,sessionId).catch(()=>null);if(!current)return;const closing=abortReason==="application-shutdown"&&current.pauseRequested&&!current.stopRequested;const checkpointed=(closing||["CLEANUP_PAUSED","usage_limit_exceeded","ADMISSION_GENERATION_CHANGED","PROVIDER_ACCESS_BLOCKED"].includes(error.code))&&!error.nativeEffectUnknown&&!error.recoveryRequired;const state=await this.store.writeState(projectId,sessionId,draft=>{draft.activeOperation=null;draft.lastError=(aborted&&!error.recoveryRequired)||error.code==="CLEANUP_PAUSED"?null:{code:error.code||"CLEANUP_FAILED",message:error.message,...(error.completedRole?{completedRole:error.completedRole}:{}),...(error.rollback?.conflicts?.length?{conflicts:error.rollback.conflicts}:{})};if(checkpointed){draft.status="PAUSED";}else if(aborted){draft.status=error.recoveryRequired?"RECOVERY_REQUIRED":"STOPPED";}else{draft.status=error.recoveryRequired?"RECOVERY_REQUIRED":"FAILED";draft.summary.errors=Number(draft.summary.errors)+1;}});await this.#recordWorkspaceStop(projectId,sessionId,state).catch(async snapshotError=>{await this.store.append(projectId,sessionId,'journal',{type:'WORKSPACE_SNAPSHOT_UNAVAILABLE',error:{code:snapshotError.code,message:snapshotError.message}}).catch(()=>{});});await this.store.append(projectId,sessionId,"journal",{type:state.status,error:state.lastError});await this.store.syncIndex(projectId,state);}
  async #sync(projectId,sessionId){const state=await this.store.readState(projectId,sessionId);await this.store.syncIndex(projectId,state);this.emit("changed",{projectId,sessionId});}
}

module.exports={ProjectCleanupService};
