"use strict";
const {part:instructionPart}=require("./instruction-parts");
const fs = require("fs/promises"), path = require("path"), os = require("os"), crypto = require("crypto");
const {EventEmitter} = require("events");
const {UiDesignTaskStore, ROLES, defaults, mergeSettings} = require("./task-store");
const {UiDesignRuntime} = require("./runtime");
const {toolsForRole} = require("./tools");
const {instructionsFor, OUTCOME_SCHEMA} = require("./instructions");
const {savedRevision}=require("../multi-project/control-center-read-utils");

class UiDesignService extends EventEmitter {
  constructor({chatService, modelCatalog, runAdmission = async (_owner, action) => action(), implementation = null, accountGeneration = () => 0,queueAdapter=null,getInstructionLocale=()=>"ru"} = {}) {
    super(); this.chatService = chatService; this.modelCatalog = modelCatalog; this.runAdmission = runAdmission;
    this.implementation = implementation; this.owners = new Map(); this.accountGeneration = accountGeneration; this.lastAccountGeneration = accountGeneration();
    this.queueAdapter=queueAdapter; this.getInstructionLocale=getInstructionLocale;
    this.recoveryTimer = setInterval(() => void this.recoverAvailable().catch(error => this.emit("changed", {error: error.message})), 15000); this.recoveryTimer.unref?.();
  }
  owner(context) {
    if (!context?.projectId || !context.canvasStoreRoot || !context.sourceRoot) throw new Error("Сначала выберите проект.");
    if (!this.owners.has(context.projectId)) {
      const store = new UiDesignTaskStore({root: path.join(context.canvasStoreRoot, "ui-design"), projectId: context.projectId,captureInstructions:()=>require('./instruction-parts').capture(this.getInstructionLocale())});
      const processes=typeof this.chatService.inspectManagedTerminalProcesses==='function'?new (require('./turn-processes').UiDesignTurnProcesses)({store,chatService:this.chatService,context:()=>this.owners.get(context.projectId).context}):null;
      const runtime = new UiDesignRuntime({store,
        runTurn: input => {const current = this.owners.get(context.projectId).context; return this.runAdmission({...current, ownerId: input.taskId, operationId: input.job.id, signal: input.signal}, () => this.runTurn(current, store, input));},
        steerTurn: request => this.chatService.steerManagedTurn(request),
        interruptTurn: (threadId, turnId) => this.chatService.interruptRecordedTurn(threadId, turnId),
        ...(processes?{stopTurn:(taskId,jobId,expected)=>processes.inspect(taskId,jobId,{...expected,stop:true}),inspectTurn:(taskId,jobId)=>processes.inspect(taskId,jobId,{checkpoint:true})}:{}),
        reconcileTurn: (threadId, turnId) => this.reconcile(threadId, turnId),queueAdapter:this.queueAdapter
      });
      runtime.on("changed", value => this.emit("changed", value));
      runtime.on("runtime-error", value => this.emit("changed", {...value, projectId: context.projectId, error: value.message}));
      this.owners.set(context.projectId, {store, runtime, processes, context: {...context}});
    }
    const owner = this.owners.get(context.projectId);
    if (path.resolve(owner.context.canvasStoreRoot) !== path.resolve(context.canvasStoreRoot)) throw new Error("Хранилище проекта сменилось; откройте задачу заново.");
    owner.context = {...context};
    return owner;
  }
  async overview(context) {const {store} = this.owner(context); return {projectId: context.projectId, tasks: await store.list(), defaults: defaults(), modelCatalog: this.modelCatalog.getState()};}
  async executionContextReadonly(context,{signal}={}){
    const {physicalPath}=require('../multi-project/model-source-permissions'),{invariant}=require('../multi-project/errors'),store=new UiDesignTaskStore({root:path.join(context.canvasStoreRoot,'ui-design'),projectId:context.projectId}),saved=await store.readExecutionContextReadonly({signal});if(!saved)return {status:'unavailable',reason:'NATIVE_EXECUTION_NOT_RECORDED',allowedActions:[]};
    const ref=saved.reference;invariant(ref.sourceRoot===physicalPath(context.sourceRoot)&&ref.workingRoot===physicalPath(context.workingRoot||context.sourceRoot)&&ref.storeRoot===physicalPath(store.root),'TARGET_MISMATCH','Retained UI execution roots changed.');
    const state=await store.readReadonly(ref.taskId,{signal});invariant(!state.recoveryWarning,'UI_CONTROL_RECOVERY_REQUIRED','Backup UI state cannot authorize execution control.');
    if(ref.kind==='job'){const job=state.jobs.find(item=>item.id===ref.jobId);invariant(job?.queueInvocation?.commandId===ref.invocationId&&job.queueInvocation.nativeStartAcknowledged&&job.threadId&&job.turnId&&['sourceRoot','workingRoot','storeRoot'].every(key=>job.queueInvocation[key]===ref[key]),'TARGET_MISMATCH','Retained UI native job changed.');}
    else{const handoff=state.implementationHandoffs?.find(item=>item.handoffId===ref.handoffId);invariant(handoff?.native?.runId===ref.runId&&handoff.childTaskId===ref.childTaskId&&handoff.status!=='historical'&&handoff.handoffId===ref.invocationId&&['sourceRoot','workingRoot'].every(key=>handoff[key]===ref[key])&&physicalPath(path.join(handoff.canvasRoot,'ui-design'))===physicalPath(store.root),'TARGET_MISMATCH','Retained UI implementation changed.');}
    invariant(savedRevision(saved)===savedRevision(await store.readExecutionContextReadonly({signal})),'CENTER_READ_CHANGED','UI execution context changed during read.');
    const unfinished=state.jobs.some(job=>!job.cancelRequested&&!['complete','cancelled','error'].includes(job.status))||(state.implementationHandoffs||[]).some(h=>!h.cancelRequested&&!['historical','completed','stopped'].includes(h.status));
    const latest=state.controlReceipts?.at(-1),busy=state.jobs.some(job=>['dispatching','running','stopping','reconciling'].includes(job.status));if(latest)store.controlReceipt(state,{commandId:latest.commandId},latest.fingerprint);
    const assistantWait=require('./assistant-gates').holds(state);
    return {status:'available',context:saved,taskId:ref.taskId,title:state.title,taskRevision:savedRevision(state),hold:state.hold===true,assistantWait,stopProofRequired:state.executionStopProofRequired===true,busy,control:latest||null,allowedActions:this.queueAdapter?.controlTask&&unfinished?[...(assistantWait?[]:['continue']),'pause','interrupt']:[],reason:assistantWait?'Ожидается ваша проверка результата Ассистента':unfinished?'':'Выполнение завершено'};
  }
  async controlExecution(context,request){
    const {invariant}=require('../multi-project/errors'),{physicalPath}=require('../multi-project/model-source-permissions');
    invariant(request&&Object.keys(request).every(key=>['taskId','commandId','action','contextRevision','expectedRevision'].includes(key))&&['continue','pause-boundary','interrupt'].includes(request.action)&&Number.isSafeInteger(request.contextRevision)&&request.contextRevision>0&&typeof request.taskId==='string','INVALID_UI_CONTROL','Не получена точная цель общего управления UI-дизайном.');
    invariant(this.queueAdapter?.controlTask,'ACTION_NOT_ALLOWED','Native UI execution control is unavailable.');
    const owner=this.owner(context),binding=crypto.createHash('sha256').update(JSON.stringify([context.projectId,physicalPath(context.sourceRoot),physicalPath(context.workingRoot||context.sourceRoot),physicalPath(context.canvasStoreRoot),request.taskId,request.contextRevision])).digest('hex');
    const native={action:request.action,commandId:request.commandId,expectedRevision:request.expectedRevision,binding};
    const rootsGuard=this.queueAdapter.nativeGeneralGuard(owner.runtime,request.taskId);
    const replay=await owner.store.controlReceiptReadonly(request.taskId,native);if(replay){const retained=await owner.store.readExecutionContextReadonly();if(retained?.revision!==request.contextRevision||retained.reference.taskId!==request.taskId)return {accepted:true,commandId:replay.commandId,controlReceipt:replay,nativeConfirmation:'pending',superseded:true};}
    native.beforeCommit=async()=>{await rootsGuard();const retained=await owner.store.readExecutionContextReadonly();invariant(retained?.revision===request.contextRevision&&retained.reference.taskId===request.taskId,'TARGET_MISMATCH','Подтверждённое выполнение UI-дизайна сменилось.');};
    // A committed intent keeps its exact native owner after UI selection changes.
    native.effectGuard=rootsGuard;
    const result=await this.queueAdapter.controlTask(owner.runtime,request.taskId,native);owner.runtime.changed(request.taskId);return result;
  }
  async create(context, request) {const state = await this.owner(context).store.create(request); this.emit("changed", {projectId: context.projectId, taskId: state.taskId}); return state;}
  async centerControlRequest(context,request){
    const {invariant}=require('../multi-project/errors');
    invariant(request.ownerType==='ui-design'&&request.nativeKind==='ui-task'&&request.projectId===context.projectId&&request.taskId===request.ownerId&&typeof request.assertCurrent==='function'&&!['jobId','runId','operationId','handoffId','nativeRef','queueTarget','nativeProjectId','attempt','attemptId','sessionId','threadId','turnId','workItemId','workspaceId','planId','planWorkspaceId'].some(key=>request[key]!==undefined)&&(request.expectedNativeRevision===undefined||request.expectedNativeRevision===request.expectedRevision),'TARGET_MISMATCH','Whole UI control must target its exact native task.');
    const host=await request.assertCurrent();invariant(typeof host==='string'&&/^[a-f0-9]{64}$/.test(host),'TARGET_MISMATCH','UI control requires captured host authority.');
    const binding=crypto.createHash('sha256').update(JSON.stringify([host,context.projectId,context.projectUuid,context.sourceRoot,context.workingRoot,context.canvasStoreRoot,context.namespace,context.contextEpoch,request.taskId])).digest('hex');
    return {action:request.action,commandId:request.commandId,expectedRevision:request.expectedRevision,binding,replayOnly:request.replayOnly===true,effectGuard:request.effectGuard,beforeCommit:async()=>{invariant(await request.assertCurrent()===host,'TARGET_MISMATCH','UI control host binding changed before commit.');}};
  }
  centerDetail(detail){const {nativeTaskActions,...visible}=detail;return {...visible,allowedActions:nativeTaskActions||[]};}
  async centerControlReceiptReadonly(context,request){
    const native=await this.centerControlRequest(context,request),store=new UiDesignTaskStore({root:path.join(context.canvasStoreRoot,'ui-design'),projectId:context.projectId});
    return store.controlReceiptReadonly(request.ownerId,native);
  }
  async controlFromCenter(context,request){
    const {invariant}=require('../multi-project/errors');invariant(this.queueAdapter?.controlTask&&typeof request.effectGuard==='function','ACTION_NOT_ALLOWED','Native whole UI control is unavailable.');
    const native=await this.centerControlRequest(context,request),owner=this.owner(context);
    return this.queueAdapter.controlTask(owner.runtime,request.ownerId,native);
  }
  registerProject(context) {
    const {store,runtime}=this.owner(context);runtime.suspended=Boolean(this.suspendedForAccount);
    if(context.lifecycle && context.lifecycle!=="open") {runtime.suspended=true;return;}
    void (async()=>{for(const task of await store.list())if(!task.error&&!task.hold&&!runtime.suspended){
      const saved=await store.read(task.taskId);
      if(saved.jobs.some(job=>job.status==="error"&&job.errorCode==="application_closing"))await store.mutate(task.taskId,state=>{for(const job of state.jobs)if(job.status==="error"&&job.errorCode==="application_closing")job.status="waiting";});
      await runtime.recover(task.taskId);
    }})().catch(error=>this.emit("changed",{projectId:context.projectId,error:error.message}));
  }
  async detail(context, taskId) {
    const {store} = this.owner(context);
    const state = await store.read(taskId);
    if (state.plan) {
      state.documents["План экранов"] = `Версия ${state.plan.revision} · ${state.plan.acceptedBy ? "принят" : "предложен"}\n` + state.plan.units.map((unit,index) => `${index+1}. ${unit.title} (${unit.screenId})${unit.dependsOn.length ? "\n   После: "+unit.dependsOn.join(", ") : ""}`).join("\n");
      if(state.plan.units.some(unit=>unit.purpose))state.documents["Назначение экранов"]=state.plan.units.filter(unit=>unit.purpose).map(unit=>`${unit.title}\n${unit.purpose}`).join("\n\n");
    }
    return {state,settingsRevision:savedRevision(state.settings),canvas:await (await store.canvas(taskId)).transportSnapshot(),modelCatalog:this.modelCatalog.getState()};
  }
  async recoverAvailable() {
    if (this.recovering) return;
    this.recovering = true;
    try {
      const generation = this.accountGeneration(), changed = generation !== this.lastAccountGeneration;
      this.lastAccountGeneration = generation;
      for (const {store, runtime} of this.owners.values()) for (const entry of await store.list()) {
        if (entry.error || entry.hold || runtime.suspended) continue;
        const state = await store.read(entry.taskId);
        await this.observeImplementation(entry.taskId, state, store, runtime);
        if (state.jobs.some(job => job.status === "reconciling" || ["dispatching", "running", "stopping"].includes(job.status) && !runtime.active.has(runtime.key(entry.taskId, job.role)) || job.status === "queued" || changed && job.status === "waiting")) await runtime.recover(entry.taskId, {resourceAvailable: changed});
      }
    } finally {this.recovering = false;}
  }
  async runTurn(context, store, input) {
    const {taskId, role, job} = input, state = require("./job-scope").scopedState(input.state,job.scope), workingDirectory = await store.within(taskId, `roles/${role}`);
    await fs.mkdir(path.join(workingDirectory, "results"), {recursive: true});
    const profile = state.settings.profiles[role] || {}, attachments = [];
    const materialIds = [...new Set([...job.materialIds, ...Object.values(state.currentAssembly.selections)])];
    const sources = [];
    for (const material of state.materials.filter(item => materialIds.includes(item.id) || !item.screenId)) {
      const sourcePath = await store.materialPath(taskId, material.id);
      attachments.push({name: path.basename(sourcePath), sourcePath, size: material.size});
      let text = "";
      // Large plain originals are already native immutable assets. Read them by path,
      // rather than making another full copy inside the context index.
      if ([".md", ".txt", ".csv"].includes(material.extension)&&(await fs.stat(sourcePath)).size<=require("./context-delivery").INLINE_FIELD_BYTES) text = await fs.readFile(sourcePath, "utf8");
      if (material.extension === ".xlsx") text = (await store.readMaterial(taskId, material.id)).text;
      sources.push({id: material.id, title: material.title, screenId: material.screenId, partId: material.partId, sourcePath, ...(text ? {text} : {})});
    }
    const workingPreviews = [];
    for (const preview of state.workingPreviews || []) {
      if (preview.relativePath !== `assets/${preview.id}.html`) throw new Error("Недопустимый файл работающего образца.");
      workingPreviews.push({...preview,sourcePath:await store.within(taskId,preview.relativePath)});
    }
    const inspectionRoot = workingPreviews.length ? path.join(store.taskRoot(taskId), "assets") : context.workingRoot || context.sourceRoot;
    const delivery=await require("./context-delivery").buildUiRoleContext({store,state:{...state,documents:Object.fromEntries(["preferences","interface",role].map(name=>[name,state.documents[name]]))},role,job,sources,workingPreviews});
    const instructions = await instructionsFor(role,state);
    const part=require('./instruction-parts').parts(state);
    let result; const generation = this.accountGeneration();
    const observeModel=operation=>this.queueAdapter?.observeModel?this.queueAdapter.observeModel(operation):operation();
    try {result = await observeModel(()=>this.chatService.sendTaskMessage({text: [delivery.instructionText,delivery.amendmentText,...(role === "reviewer" ? [part('inspection',{root:inspectionRoot})] : []), part('program',{root:context.workingRoot || context.sourceRoot}), part('taskData',{context:delivery.contextText})].filter(Boolean).join("\n\n")}, {
      instructionScope: "role-isolated", ownerKind: "ui-design", userRulesLocale:state.instructionSet?.locale, ownerId: taskId, taskId, runId: job.id, role, channel: role,
      taskTitle: `${state.title} · ${role}`, projectRoot: context.sourceRoot, workingDirectory, controlPlaneRoot: workingDirectory,
      accessMode: "workflowArtifactWrite", networkAccess: true, readablePaths: [context.sourceRoot, context.workingRoot || context.sourceRoot,...delivery.readablePaths, ...sources.map(item => item.sourcePath), ...workingPreviews.map(item=>item.sourcePath)],
      modelId: profile.modelId || undefined, reasoningEffort: profile.reasoningEffort || undefined, agentMode: "solo",maxRequestBytes:256*1024,
      developerInstructions: instructions, replacementDeveloperInstructions: instructions + part('savedHistory') + delivery.historyText,
      attachments, replacementAttachments: attachments, outputSchema: OUTCOME_SCHEMA,
      ...(role === "reviewer" ? {enableHtmlInspection: true, screenshotProjectRoot: inspectionRoot, screenshotEvidenceRoot: path.join(workingDirectory, "results")} : {}),
      ...(state.chats[role].threadId ? {threadId: state.chats[role].threadId, appliedInstructionHash: state.chats[role].instructionHash} : {}),
      signal: input.signal, onThreadSelected: input.onThreadSelected, onStarting: input.onStarting, onStarted: native=>input.onStarted?.({...native,settingsSnapshot:structuredClone(state.settings)}),
      uiDesign: {handleTool: (tool, args) => this.executeTool(context, {taskId, role, jobId: job.id, workingDirectory}, tool, args)}
    }));} catch (error) {error.accountGeneration = generation; throw error;}
    if(this.owner(context).processes){const proof=await this.owner(context).processes.inspect(taskId,job.id,{checkpoint:true});if(!proof.effectStopped||proof.effectActive||proof.unknown)throw Object.assign(Error('UI role turn ended but its native processes are not stopped.'),{code:'NATIVE_STOP_UNCONFIRMED'});}
    await store.mutate(taskId, saved => {saved.chats[role].instructionHash = result.staticInstructionHash;});
    return result;
  }
  async executeTool(context, address, tool, args) {
    const {store, runtime} = this.owner(context), {taskId, role, jobId} = address;
    if (!toolsForRole(role).some(item => item.name === tool)) throw new Error("Инструмент не разрешён этой роли.");
    const state = await store.read(taskId), job = state.jobs.find(item => item.id === jobId);
    if (!job || job.cancelRequested || job.role !== role || !["dispatching", "running", "stopping"].includes(job.status)) throw new Error("Поручение уже не выполняется.");
    const pick = () => {require("./assistant-gates").assertUnheld(state);if (state.hold) throw new Error("Задача на ручной паузе."); if (state.settings.choiceOwner !== "advisor" && job.source !== "user" && job.source !== "answer") throw new Error("Этот выбор ожидает пользователя.");};
    let result;
    if (tool === "ui_design_read") {
      const {state:current}=await store.mutate(taskId,saved=>{const running=saved.jobs.find(item=>item.id===jobId); if(!running || !["dispatching","running","stopping"].includes(running.status))throw new Error("Поручение уже не выполняется.");running.planRevisionAtDispatch=saved.plan?.revision||0;});
      return (await require("./context-delivery").buildUiRoleContext({store,state:current,role,job:current.jobs.find(j=>j.id===jobId),fullTask:true})).data;
    }
    if (tool === "ui_design_plan" || tool === "ui_design_accept_plan") {
      if (tool === "ui_design_accept_plan") pick();
      result = await store.mutate(taskId, saved => {
        const current = saved.jobs.find(item => item.id === jobId);
        if (saved.hold || !current || !["dispatching", "running"].includes(current.status)) throw new Error("Поручение приостановлено или уже не выполняется.");
        if (tool === "ui_design_accept_plan" && saved.settings.choiceOwner !== "advisor" && !["user", "answer"].includes(current.source)) throw new Error("Этот выбор ожидает пользователя.");
        const options = {expectedRevision:current.planRevisionAtDispatch ?? 0, authorJobId:jobId, jobId};
        const plan = tool === "ui_design_plan" ? require("./page-plan").proposePlan(saved, JSON.parse(args.json), options) : require("./page-plan").acceptPlan(saved, options);
        current.planRevisionAtDispatch = plan.revision;
        return plan;
      });
    }
    else if (tool === "ui_design_document") result = await store.putDocument(taskId, role, args.document, args.text, {jobId});
    else if (tool === "ui_design_screens") result = await store.setScreens(taskId, JSON.parse(args.json), {jobId});
    else if (tool === "ui_design_preview") {
      const filename = path.resolve(String(args.path || ""));let real;
      try{real=await fs.realpath(filename);}catch(error){if(error.code!=="ENOENT"||!args.resultId||!state.workingPreviews?.some(item=>item.resultId===args.resultId))throw error;real=filename;}
      const roots = await Promise.all([address.workingDirectory, context.workingRoot || context.sourceRoot].filter(Boolean).map(root => fs.realpath(root)));
      if (!roots.some(root => {const relative = path.relative(root, real); return relative && !relative.startsWith("..") && !path.isAbsolute(relative);})) throw new Error("Образец находится вне рабочей области роли/проекта.");
      result = await require("./working-preview").importWorkingPreview(store, taskId, {sourcePath: filename, title: args.title, screenId: args.screenId || null,partId:args.partId||null,themeId: args.themeId || "base", limitations: args.limitations,jobId,resultId:args.resultId||null,kind:args.kind||"sample"});
    }
    else if (tool === "ui_design_import") {
      const filename = await fs.realpath(path.resolve(String(args.path || ""))), generatedRoot = path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "generated_images");
      const roots = await Promise.all([address.workingDirectory, generatedRoot, context.sourceRoot, store.taskRoot(taskId)].filter(Boolean).map(root => fs.realpath(root).catch(() => null)));
      const allowed = roots.filter(Boolean).some(root => {const relative = path.relative(root, filename); return relative && !relative.startsWith("..") && !path.isAbsolute(relative);});
      if (!allowed) throw new Error("Результат находится вне разрешённых материалов.");
      if(args.kind&&!['variant','scene'].includes(args.kind))throw new Error("Недопустимый тип материала.");
      result = await store.importMaterial(taskId, {sourcePath: filename, resultId: args.resultId, title: args.title, screenId: args.screenId || null, partId: args.partId || null, sourceMaterialId: args.sourceMaterialId || null, themeId:args.themeId || null, kind: args.kind||"variant",jobId});
    } else if (tool === "ui_design_variation") result = await store.createTheme(taskId,args.title,args.description);
    else if (tool === "ui_design_assign") result = await store.assign(taskId, args.materialId, args.screenId, args.partId || null,{jobId});
    else if (tool === "ui_design_select") {
      pick(); const preview = (state.workingPreviews || []).find(item => item.id === args.materialId);
      if(preview?.kind==="scene")throw new Error("Сцена выбирается отдельно от основного образца.");
      result = preview ? await store.mutate(taskId, saved => {const current=saved.jobs.find(j=>j.id===jobId);if(current?.scope){require("./job-scope").assertScopeWrite(saved,current);if(preview.screenId!==current.scope.screenId)throw new Error("Образец вне порученного экрана.");if(current.scope.partIds.length)throw new Error("Образец целой страницы выбирается поручением целой страницы; частичная правка не заменяет соседей.");}if (saved.currentAssembly.theme !== preview.themeId) store.activateTheme(saved, preview.themeId); (saved.currentAssembly.previewSelections ||= {})[preview.screenId || "whole"] = preview.id;if(current?.scope)current.scope.basis=require("./job-scope").pageBasis(saved,current.scope.screenId);}) : await store.select(taskId, args.materialId,{jobId});
    }
    else if (tool === "ui_design_scene") {pick();result=await store.selectScene(taskId,args.materialId,{enabled:args.enabled!==false,jobId});}
    else if (tool === "ui_design_approve") {pick(); result = await store.approve(taskId, args.title, {screenId:args.screenId||job.scope?.screenId||null,jobId});if(result.result?.acceptedPage)await runtime.wakePreparedPages(taskId);}
    else if (tool === "ui_design_delegate") {
      require("./assistant-gates").assertUnheld(state);
      if (state.hold) throw new Error("Задача на ручной паузе.");
      if (args.amendmentJobId && !state.jobs.some(item => item.id === args.amendmentJobId && item.role === args.role && item.role !== "advisor")) throw new Error("amendmentJobId должен указывать существующее поручение выбранного работника. Для нового поручения оставь amendmentJobId пустым; ID своего поручения советника сюда не передаётся.");
      result = args.amendmentJobId ? await runtime.amend(taskId, args.amendmentJobId, args.text,{sourceJobId:jobId}) : await runtime.enqueue(taskId, args.role, args.text, {materialIds: args.materialIds || [], parentJobId: jobId, source: "advisor",scope:args.screenId?{screenId:args.screenId,partIds:args.partIds||[]}:null});
    } else if (tool === "ui_design_answer") {if (state.settings.choiceOwner !== "advisor" || state.questions.find(q => q.id === args.questionId)?.needsUser) throw new Error("Вопрос ожидает пользователя."); result = await this.answer(context, taskId, args.questionId, args.text);}
    else if (tool === "ui_design_implement") {pick(); result = await this.implement(context, taskId, args.text);}
    else if (tool === "ui_design_settings") {
      pick(); const patch = JSON.parse(args.json);
      if (Object.keys(patch).some(key => !["preferences", "criteria", "variation", "review"].includes(key))) throw new Error("Изменение полномочий недоступно через эту операцию.");
      result = await store.mutate(taskId, saved => {saved.settings=mergeSettings(saved.settings,patch);});
    } else throw new Error("Неизвестный инструмент UI-дизайна.");
    runtime.changed(taskId); return result?.result ?? result;
  }
  async reconcile(threadId, turnId) {
    try {
      await this.chatService.ensureConnected();
      const read = await this.chatService.historyService.read(threadId), turn = read.thread?.turns?.find(item => item.id === turnId);
      if (!turn) return {status: "unknown"};
      if (["inProgress", "in_progress"].includes(turn.status)) return {status: "active"};
      if (turn.status === "completed") {
        const messages = (turn.items || []).filter(item => item.type === "agentMessage").map(item => item.text || item.content || "");
        for (const text of messages.reverse()) try {const outcome = JSON.parse(typeof text === "string" ? text : JSON.stringify(text)); if (outcome.outcome) return {status: "completed", result: {threadId, turnId, structuredOutput: outcome}};} catch {}
        return {status: "unknown"};
      }
      return {status: turn.status==="failed"?"failed":"interrupted",threadId,turnId};
    } catch {return {status: "unknown"};}
  }
  async command(context, request) {
    const {store, runtime} = this.owner(context), {taskId, type} = request;
    if (type === "send") {
      if (!ROLES.includes(request.role)) throw new Error("Неизвестная роль.");
      const text = String(request.text || "");
      await store.mutate(taskId, state => {state.chats[request.role].messages.push({id: crypto.randomUUID(), role: "user", text, materialIds: request.materialIds || [], at: store.clock()}); state.chats[request.role].draft = {text: "", materialIds: []};});
      const active = [...runtime.active.values()].find(item => (runtime.active.get(runtime.key(taskId, request.role))) === item);
      if (request.amend && active && !request.materialIds?.length) await runtime.amend(taskId, active.jobId, text);
      else if (request.amend && active) await runtime.enqueue(taskId, request.role, instructionPart(await store.read(taskId),'materialAmendment',{job:active.jobId,text:text}), {materialIds: request.materialIds, parentJobId: active.jobId, source: "user"});
      else await runtime.enqueue(taskId, request.role, text, {materialIds: request.materialIds || [], source: "user",scope:request.screenId?{screenId:request.screenId,partIds:request.partIds||[]}:null});
    } else if (type === "draft") await store.mutate(taskId, state => {if (!ROLES.includes(request.role)) throw new Error("Неизвестная роль."); state.chats[request.role].draft = {text: String(request.text || ""), materialIds: request.materialIds || []};});
    else if (type === "select") await store.select(taskId, request.materialId);
    else if (type === "scene") await store.selectScene(taskId,request.materialId,{enabled:request.enabled!==false});
    else if (type === "select-working-preview") await store.mutate(taskId, state => {
      if (!request.previewId) {delete (state.currentAssembly.previewSelections ||= {})[request.screenId || "whole"]; return;}
      const preview = (state.workingPreviews || []).find(item => item.id === request.previewId);
      if(preview?.kind==="scene")throw new Error("Сцена выбирается отдельно от основного образца.");
      if (!preview || preview.themeId !== state.currentAssembly.theme) throw new Error("Образец принадлежит другой теме.");
      (state.currentAssembly.previewSelections ||= {})[preview.screenId || "whole"] = preview.id;
    });
    else if (type === "approve") {const result=await store.approve(taskId, request.title,{screenId:request.screenId||null});if(result.result?.acceptedPage)await runtime.wakePreparedPages(taskId);}
    else if (type === "base") await store.useAsBase(taskId, request.demonstrationId);
    else if (type === "assign") await store.assign(taskId, request.materialId, request.screenId, request.partId || null);
    else if (type === "screens") await store.setScreens(taskId, request.screens);
    else if (type === "answer") await this.answer(context, taskId, request.questionId, request.text);
    else if (type === "pause") {await runtime.pause(taskId); const saved = await store.read(taskId); if (saved.implementation?.runId&&saved.implementation.status!=="historical"&&!saved.implementationHandoffs?.some(handoff=>handoff.handoffId===saved.implementation.handoffId)) await this.implementation?.control(context.projectId, saved.implementation, "PAUSE_RUN");}
    else if (type === "resume") {const saved = await store.read(taskId); if (saved.implementation?.runId&&saved.implementation.status!=="historical"&&!saved.implementationHandoffs?.some(handoff=>handoff.handoffId===saved.implementation.handoffId)) await this.implementation?.control(context.projectId, saved.implementation, "RESUME_RUN"); await runtime.recover(taskId, {resume: true});}
    else if (type === "choice-owner") {
      if (!["user", "advisor"].includes(request.value)) throw new Error("Неизвестный режим выбора.");
      await store.mutate(taskId, state => {state.settings.choiceOwner = request.value;}); await runtime.deliverAutomaticQuestions(taskId);
    } else if (type === "settings") await store.mutate(taskId, state => {
      if(request.expectedSettingsRevision!==undefined){if(typeof request.expectedSettingsRevision!=='string'||!/^sha256:[a-f0-9]{64}$/u.test(request.expectedSettingsRevision))throw Object.assign(Error('Версия настроек UI-дизайна некорректна.'),{code:'UI_DESIGN_SETTINGS_REVISION_INVALID'});if(savedRevision(state.settings)!==request.expectedSettingsRevision)throw Object.assign(Error('Настройки UI-дизайна уже изменились. Откройте форму заново.'),{code:'UI_DESIGN_SETTINGS_REVISION_MISMATCH'});}
      const patch = request.settings || {};
      if (Object.keys(patch).some(key => !Object.hasOwn(defaults(), key))) throw new Error("Неизвестная настройка.");
      state.settings=mergeSettings(state.settings,patch);
    });
    else if (type === "comment") await store.mutate(taskId, state => {const material = state.materials.find(item => item.id === request.materialId); if (!material) throw new Error("Материал не найден."); material.comment = String(request.text || "");});
    else if (type === "move-group") await store.serial(taskId, async () => {
      const repository = await store.canvas(taskId);
      await repository.updateGroup(await store.command(repository), request.groupId, {position: request.position});
    });
    else if (type === "theme") await store.useTheme(taskId, request.value);
    else if (type === "create-theme") await store.createTheme(taskId,request.title,request.description);
    else if (type === "implement") {
      const saved=await store.read(taskId);
      if(saved.hold)throw new Error("Задача на ручной паузе.");
      // The button is an explicit implementation request to the existing
      // advisor queue, not a shortcut past the selected-design asset work.
      return this.command(context,{taskId,type:"send",role:"advisor",materialIds:[...new Set(Object.values(saved.currentAssembly.selections))],text:[
        instructionPart(saved,'implementationRequested'),
        String(request.text||""),
        instructionPart(saved,'selectionHeading')+JSON.stringify(saved.currentAssembly),
        instructionPart(saved,'prepareIcons'),
        instructionPart(saved,'prepareOrder')
      ].filter(Boolean).join("\n\n")});
    }
    else throw new Error("Неизвестная команда UI-дизайна.");
    runtime.changed(taskId); return this.detail(context, taskId);
  }
  async material(context, taskId, materialId) {
    const {store} = this.owner(context), material = await store.readMaterial(taskId, materialId);
    if (material.kind === "image") {
      const extension = path.extname(material.path), mime = extension === ".jpg" || extension === ".jpeg" ? "image/jpeg" : extension === ".webp" ? "image/webp" : "image/png";
      return {kind: "image", url: `data:${mime};base64,${(await fs.readFile(material.path)).toString("base64")}`};
    }
    return material;
  }
  async implement(context, taskId, instruction = "") {
    if (!this.implementation) throw new Error("Штатное внедрение ещё не готово.");
    const {store, runtime} = this.owner(context);
    if (!this.transfers) this.transfers = new Map();
    const key = `${context.projectId}/${taskId}`;
    if (this.transfers.has(key)) return this.transfers.get(key);
    const operation = (async () => {
      let state = await store.read(taskId);
      require("./assistant-gates").assertUnheld(state);
      if (state.hold) throw new Error("Задача на ручной паузе.");
      if (state.implementation && !["completed", "error", "stopped", "historical"].includes(state.implementation.status)) return state.implementation;
      const handoffId = state.implementation?.status === "error" ? state.implementation.handoffId : "handoff-" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
      // Retry reconciles this same request; a newer draft cannot relabel its frozen packet.
      instruction=state.implementation?.status==="error"?String(state.implementation.instruction??instruction):String(instruction);
      await store.mutate(taskId, saved => {require("./assistant-gates").assertUnheld(saved);saved.implementation = {handoffId, status: "transferring", instruction: String(instruction)};});
      state = await store.read(taskId);
      try {
        if(this.queueAdapter?.implementation){const receipt=await this.queueAdapter.implementation.reserve({context,state,store,handoffId,instruction});runtime.changed(taskId);return receipt;}
        const receipt = await this.implementation.start({context, state, store, handoffId, instruction});
        await store.mutate(taskId, saved => {saved.implementation = {...saved.implementation, ...receipt, status: "running"};});
        if ((await store.read(taskId)).hold) await this.implementation.control(context.projectId, receipt, "PAUSE_RUN");
        runtime.changed(taskId); return receipt;
      } catch (error) {
        await store.mutate(taskId, saved => {saved.implementation.status = "error"; saved.implementation.error = error.message;});
        throw error;
      }
    })().finally(() => this.transfers.delete(key));
    this.transfers.set(key, operation); return operation;
  }
  async observeImplementation(taskId, state, store, runtime) {
    const receipt = state.implementation;
    if (!receipt?.runId || receipt.status !== "running" || !this.implementation?.status) return;
    const run = await this.implementation.status(store.projectId, receipt);
    if (!run) return;
    const current=saved=>saved.implementation?.status==="running"&&saved.implementation.runId===receipt.runId&&saved.implementation.handoffId===receipt.handoffId;
    if(!current(await store.read(taskId)))return;
    const normalStatus=String(run.status||""),normalStage=String(run.stage||""),incidentKind=run.incidentKind||null;
    if(receipt.normalStatus!==normalStatus||receipt.normalStage!==normalStage||receipt.incidentKind!==incidentKind){
      await store.mutate(taskId,saved=>{if(current(saved))Object.assign(saved.implementation,{normalStatus,normalStage,incidentKind});});
      runtime.changed(taskId);
    }
    if (!run.pendingQuestion && state.questions.some(q=>q.external?.runId===receipt.runId && q.status==="open")) await store.mutate(taskId,saved=>{if(!current(saved))return;for(const q of saved.questions)if(q.external?.runId===receipt.runId&&q.status==="open")q.status="resolved";});
    if (run.pendingQuestion) {
      const pending = run.pendingQuestion;
      const nativeRole=require('./native-answer').nativeQuestionRole(run);
      await store.mutate(taskId, saved => {
        if(!current(saved))return;
        for (const old of saved.questions.filter(q => q.external && q.status === "open")) {
          if (old.external.runId !== receipt.runId || old.external.questionId !== pending.questionId || old.external.revision !== pending.revision) old.status = "superseded";
        }
        const existing=saved.questions.find(q => q.external?.runId === receipt.runId && q.external.questionId === pending.questionId && q.external.revision === pending.revision);
        if(existing){if(existing.status==='open'){if(nativeRole)existing.external.role=nativeRole;else delete existing.external.role;}return;}
        saved.questions.push({id: "question-" + crypto.randomUUID(), role: "advisor", text: String(pending.question?.prompt || "Вопрос штатного внедрения"), choices: (pending.question?.options || []).map(option => option.label), needsUser: true, status: "open", external: {runId: receipt.runId, questionId: pending.questionId, revision: pending.revision,...(nativeRole?{role:nativeRole}:{})}});
      });
      runtime.changed(taskId); await runtime.deliverAutomaticQuestions(taskId);
    }
    if (run.status === "COMPLETED") {
      if(run.executionParent?.ownerType==="ui-design"){
        const ref=this.queueAdapter.implementation.reference(store.projectId,taskId,receipt.handoffId),job=this.queueAdapter.implementation.find(ref);if(job)await this.queueAdapter.coordinator.refresh(job.jobId);runtime.changed(taskId);return;
      }
      await runtime.enqueue(taskId, "reviewer", instructionPart(state,'nativeReview',{instruction:receipt.instruction || instructionPart(state,'implementationFallback'),run:receipt.runId,criteria:state.settings.review.criteria.join(", "),strictness:state.settings.review.strictness,comment:state.settings.review.comment}), {eventId: "implementation-review-" + receipt.runId, source: "implementation", expectedImplementation:receipt});
      await store.mutate(taskId, saved => {if(!current(saved))return;saved.implementation.status = "completed"; saved.implementation.result = run.result || null;});
    } else if (run.status === "STOPPED") {
      if(run.executionParent?.ownerType==="ui-design"){const ref=this.queueAdapter.implementation.reference(store.projectId,taskId,receipt.handoffId),job=this.queueAdapter.implementation.find(ref);if(job)await this.queueAdapter.coordinator.refresh(job.jobId);runtime.changed(taskId);return;}
      await store.mutate(taskId, saved => {if(current(saved))saved.implementation.status = "stopped";}); runtime.changed(taskId);
    }
  }
  async answer(context, taskId, questionId, text,{expectedQuestionRevision=null,assertCurrent}={}) {
    if (!String(text || "").trim()) throw new Error("Введите ответ на вопрос.");
    const {store, runtime} = this.owner(context), state = await store.read(taskId), question = state.questions.find(q => q.id === questionId && q.status === "open");
    if (!question) throw new Error("Вопрос уже закрыт или не найден.");
    assertCurrent?.();if(expectedQuestionRevision&&crypto.createHash("sha256").update(JSON.stringify(question)).digest("hex")!==expectedQuestionRevision)throw Object.assign(Error("Вопрос UI изменился."),{code:"ADVISOR_QUESTION_STALE"});
    if (!question.external) return runtime.answer(taskId, questionId, text,{expectedQuestionRevision,assertCurrent});
    if (state.hold) throw new Error("Задача на ручной паузе.");
    if (!this.implementation?.answer || state.implementation?.status === "historical" || state.implementation?.runId !== question.external.runId) throw new Error("Запуск вопроса больше не активен.");
    await this.implementation.answer(context.projectId, state.implementation, question.external, String(text));
    await store.mutate(taskId, saved => {
      if(saved.implementation?.runId!==state.implementation.runId||saved.implementation.handoffId!==state.implementation.handoffId)return;
      const q=saved.questions.find(q=>q.id===questionId&&q.status==="open"&&q.external?.runId===question.external.runId&&q.external.questionId===question.external.questionId&&q.external.revision===question.external.revision);
      if(q){q.status="answered";q.answer=String(text);}
    });
    runtime.changed(taskId); return {questionId, status:"answered"};
  }
  async pauseAll() {for (const {store, runtime} of this.owners.values()) for (const task of await store.list()) if (!task.error) await runtime.pause(task.taskId);}
  async ownsImplementationRun(projectId, runId) {
    const owner=this.owners.get(String(projectId));if(!owner)return false;
    for(const task of await owner.store.list())if(!task.error){const state=await owner.store.read(task.taskId);if(state.implementation?.runId===runId||state.implementationHandoffs?.some(h=>h.native?.runId===runId))return true;}
    return false;
  }
  async pauseProject(projectId) {const owner = this.owners.get(String(projectId)); if (owner) for (const task of await owner.store.list()) if (!task.error) await owner.runtime.pause(task.taskId);}
  async suspendProject(projectId) {
    const owner=this.owners.get(String(projectId));if(!owner)return;
    owner.runtime.suspended=true;
    for(const [key,active] of owner.runtime.active)await owner.runtime.suspendJob(key.slice(0,key.lastIndexOf('/')),active.jobId);
  }
  async pauseOperation(projectId, jobId) {
    const owner = this.owners.get(String(projectId)); if (!owner) return;
    for (const task of await owner.store.list()) if (!task.error && (await owner.store.read(task.taskId)).jobs.some(job => job.id === jobId)) {
      await owner.runtime.pause(task.taskId); return;
    }
  }
  async suspendForAccountSwitch() {
    this.suspendedForAccount=true;
    for (const {runtime} of this.owners.values()) runtime.suspended = true;
    for (const {runtime} of this.owners.values()) for (const [key,active] of runtime.active) await runtime.suspendJob(key.slice(0,key.lastIndexOf('/')),active.jobId);
    return {status: "checkpointed", safeContinuation: true};
  }
  async resumeAfterAccountSwitch() {
    this.suspendedForAccount=false;
    for (const {store, runtime} of this.owners.values()) {
      runtime.suspended = false;
      for (const task of await store.list()) if (!task.error && !task.hold) await runtime.recover(task.taskId, {resourceAvailable: true});
    }
    return {status: "resumed"};
  }
}
module.exports = {UiDesignService};
