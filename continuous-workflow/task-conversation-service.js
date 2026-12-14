const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {PromptContractRegistry} = require("./prompt-contract-registry");
const {isActivePhase, allowedDialogueActions, stableId} = require("./smart-memory-domain");
const {classifyFailure,retryDelay}=require("./workflow-failure-policy");
const {assertManagedProvenance}=require("./message-provenance");

function explicitRestartIntent(text) {
  const value=String(text||"").trim();
  if(!value)return false;
  if(/(?:заново|с\s+самого\s+начала|с\s+нуля|повтор(?:и|ить|им)|нов(?:ый|ого)\s+(?:run|проход)|перезапуст|\brestart\b|\bredo\b|from\s+scratch|start\s+over)/iu.test(value))return true;
  return /(?:задач|работ|проект|выполн|сдела|начн|запуст).{0,40}\bсначала\b|\bсначала\b.{0,40}(?:задач|работ|проект|выполн|сдела|начн|запуст)/iu.test(value);
}

function explicitContinuationIntent(text) {
  const value=String(text||"").trim();
  if(!value||explicitRestartIntent(value))return false;
  if(/(?:не|пока\s+не|не\s+надо|не\s+нужно)\s+(?:начинай|начинать|продолжай|продолжать|делай|запускай)/iu.test(value))return false;
  return /(?:продолж|начинай|начать|запускай|делай\s+дальше|поехали|впер[её]д|можно\s+делать|приступай|go\s+on|continue)/iu.test(value);
}

function pathInside(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function samePath(left, right) {
  const a=path.resolve(left),b=path.resolve(right);
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function implementationPackageError(code, userMessage, message = userMessage) {
  const error = new Error(userMessage);
  error.code = code;
  error.userMessage = userMessage;
  error.technicalMessage = message;
  return error;
}

async function verifyOrdinaryHandoffAttachment(value) {
  const attachment={...value};
  const candidate=attachment.sourcePath||attachment.stagedPath||attachment.openPath;
  if(!candidate)throw Object.assign(new Error(`У вложения ${attachment.name||"без имени"} нет доступного оригинала.`),{code:"HANDOFF_ATTACHMENT_UNAVAILABLE"});
  const resolved=path.resolve(String(candidate));
  let info,content;
  try{
    info=await fs.lstat(resolved);
    if(!info.isFile()||info.isSymbolicLink())throw Object.assign(new Error("Источник не является обычным файлом."),{code:"HANDOFF_ATTACHMENT_UNAVAILABLE"});
    content=await fs.readFile(resolved);
  }catch(error){
    if(error?.code==="HANDOFF_ATTACHMENT_UNAVAILABLE")throw error;
    const wrapped=new Error(`Не удалось передать файл «${attachment.name||path.basename(resolved)}»: исходный файл недоступен.`);
    wrapped.code="HANDOFF_ATTACHMENT_UNAVAILABLE";
    wrapped.cause=error;
    throw wrapped;
  }
  return {...attachment,size:info.size,contentHash:`sha256:${crypto.createHash("sha256").update(content).digest("hex")}`,verifiedAt:new Date().toISOString()};
}

async function prepareImplementationHandoff(projectRoot, store, value, {sourceThreadId = null} = {}) {
  if (!value || typeof value !== "object") return null;
  const packageId=String(value.packageId||"").trim(),packageRoot=value.packageRoot?path.resolve(String(value.packageRoot)):null;
  const canonicalDocument=String(value.canonicalDocument||"").replace(/\\/gu,"/").replace(/^\/+|\/+$/gu,"");
  if(!packageId||!packageRoot||!canonicalDocument)throw implementationPackageError("IMPLEMENTATION_PACKAGE_INVALID","Технический пакет реализации неполон. Откройте чат реализации заново.");
  const workingRoot=path.resolve(await store.workingRoot(projectRoot));
  const declaredWorkingRoot=value.workingRoot?path.resolve(String(value.workingRoot)):workingRoot;
  if(!samePath(workingRoot,declaredWorkingRoot)||!pathInside(workingRoot,packageRoot))throw implementationPackageError("IMPLEMENTATION_PACKAGE_OUTSIDE_PROJECT","Технический пакет не принадлежит текущему рабочему проекту. Откройте чат реализации заново.");
  let realWorkingRoot,realPackageRoot,realDocumentsRoot;
  try{realWorkingRoot=await fs.realpath(workingRoot);realPackageRoot=await fs.realpath(packageRoot);realDocumentsRoot=await fs.realpath(path.join(packageRoot,"documents"));}
  catch(error){if(["ENOENT","ENOTDIR"].includes(error?.code))throw implementationPackageError("IMPLEMENTATION_PACKAGE_MISSING","Технический пакет отсутствует. Создайте его повторно.");throw error;}
  if(!pathInside(realWorkingRoot,realPackageRoot)||!pathInside(realPackageRoot,realDocumentsRoot))throw implementationPackageError("IMPLEMENTATION_PACKAGE_OUTSIDE_PROJECT","Технический пакет выходит за границы текущего рабочего проекта.");
  const documentsRoot=path.join(packageRoot,"documents"),documents=[];
  for(const item of Array.isArray(value.documents)?value.documents:[]){
    const relativePath=String(item?.relativePath||"").replace(/\\/gu,"/").replace(/^\/+|\/+$/gu,"");
    if(!relativePath||relativePath.split("/").some(part=>!part||part==="."||part===".."))throw implementationPackageError("IMPLEMENTATION_PACKAGE_INVALID","В техническом пакете обнаружен некорректный путь документа.");
    const sourcePath=path.resolve(documentsRoot,...relativePath.split("/"));
    if(!pathInside(documentsRoot,sourcePath))throw implementationPackageError("IMPLEMENTATION_PACKAGE_INVALID","Документ технического пакета выходит за его границы.");
    let content,realSourcePath;
    try{realSourcePath=await fs.realpath(sourcePath);if(!pathInside(realDocumentsRoot,realSourcePath))throw implementationPackageError("IMPLEMENTATION_PACKAGE_OUTSIDE_PROJECT","Документ технического пакета выходит за его границы.");content=await fs.readFile(realSourcePath);}catch(error){if(["ENOENT","ENOTDIR"].includes(error?.code))throw implementationPackageError("IMPLEMENTATION_PACKAGE_MISSING","Документ технического пакета отсутствует. Создайте пакет повторно.");throw error;}
    const actualHash=`sha256:${crypto.createHash("sha256").update(content).digest("hex")}`,expectedHash=String(item?.contentHash||"").trim();
    if(expectedHash&&actualHash!==expectedHash)throw implementationPackageError("IMPLEMENTATION_PACKAGE_CHANGED","Проверенный технический пакет изменился. Создайте его повторно после проверки.");
    documents.push({relativePath,title:String(item?.title||path.basename(relativePath)),purpose:String(item?.purpose||"Технический документ."),canonical:Boolean(item?.canonical),size:content.length,contentHash:expectedHash||actualHash,sourcePath:realSourcePath});
  }
  const canonical=documents.find(item=>item.canonical&&item.relativePath===canonicalDocument);
  if(!canonical)throw implementationPackageError("IMPLEMENTATION_PACKAGE_INVALID","Главный технический документ пакета недоступен.");
  const canonicalHash=String(value.canonicalHash||canonical.contentHash||"").trim();
  if(canonicalHash&&canonical.contentHash!==canonicalHash)throw implementationPackageError("IMPLEMENTATION_PACKAGE_CHANGED","Проверенный главный технический документ изменился. Создайте пакет повторно после проверки.");
  documents.sort((left,right)=>Number(right.canonical)-Number(left.canonical)||left.relativePath.localeCompare(right.relativePath));
  const declaredSessionId=String(value.implementationSessionId||"").trim();
  const legacySeed=`${packageId}|${String(sourceThreadId||"draft")}`;
  const implementationSessionId=declaredSessionId||`legacy-${crypto.createHash("sha256").update(legacySeed,"utf8").digest("hex").slice(0,16)}`;
  return {
    packageId,
    implementationSessionId,
    launchKey:`implementation:${packageId}:${implementationSessionId}`,
    packageRoot,
    ideaWorkspaceId:String(value.ideaWorkspaceId||""),
    technicalWorkspaceId:String(value.technicalWorkspaceId||""),
    planWorkspaceId:String(value.planWorkspaceId||"")||null,
    planProfile:["standard","detailed"].includes(value.planProfile)?value.planProfile:null,
    preplanned:value.preplanned===true,
    sourceStage:String(value.sourceStage||"TECHNICAL"),
    sourceRevision:Number(value.sourceRevision??value.technicalRevision??0),
    title:String(value.title||"Реализация"),
    workingRoot,
    technicalRevision:Number(value.technicalRevision||0),
    generation:Number(value.generation||0),
    checkId:String(value.checkId||""),
    canonicalDocument,
    canonicalHash,
    technicalManifestHash:String(value.technicalManifestHash||""),
    stepIndex:Array.isArray(value.stepIndex)?value.stepIndex.map(item=>({...item})):[],
    documents
  };
}

class TaskConversationService {
  constructor({store, orchestrator, chatService, modelCatalogService = null, promptRegistry = new PromptContractRegistry(), onChanged = null}) {
    Object.assign(this, {store, orchestrator, chatService, modelCatalogService, promptRegistry});
    this.onChanged = typeof onChanged === "function" ? onChanged : () => {};
  }

  async promoteOrdinaryChat(projectRoot, origin = {}) {
    const threadId=String(origin.threadId||"").trim()||null;
    const draftId=threadId?null:(String(origin.draftId||"").trim()||null);
    const messages=(Array.isArray(origin.messages)?origin.messages:[])
      .filter(item=>["user","assistant"].includes(item?.role)&&String(item?.text||"").trim())
      .map(item=>({id:String(item.id||stableId("origin-message")),role:item.role,text:String(item.text||""),createdAt:item.createdAt||null,attachments:Array.isArray(item.attachments)?item.attachments.map(value=>({...value})):[]}));
    const pendingQueue=(Array.isArray(origin.pendingQueue)?origin.pendingQueue:[]).map(item=>({...item,attachments:Array.isArray(item?.attachments)?item.attachments.map(value=>({...value})):[]}));
    const implementationHandoff=await prepareImplementationHandoff(projectRoot,this.store,origin.implementationContext,{sourceThreadId:threadId});
    const attachmentInputs=[];
    for(const attachment of origin.attachments||[])attachmentInputs.push(await verifyOrdinaryHandoffAttachment(attachment));
    const hasMaterial=Boolean(attachmentInputs.length||origin.canvasContext||implementationHandoff||pendingQueue.length);
    const fingerprintAttachments=attachmentInputs.map(({verifiedAt,...attachment})=>attachment);
    const fingerprintPayload={draftId,threadId,title:String(origin.title||""),messages,pendingQueue,attachments:fingerprintAttachments,canvasContext:origin.canvasContext||null,implementationSessionId:implementationHandoff?.implementationSessionId||null};
    const sourceRevision=String(origin.sourceRevision||"").trim()||`sha256:${crypto.createHash("sha256").update(JSON.stringify(fingerprintPayload),"utf8").digest("hex")}`;
    const handoffId=String(origin.handoffId||"").trim()||`handoff-${sourceRevision.replace(/^sha256:/u,"").slice(0,16)}`;
    const launchKey=implementationHandoff?.launchKey||`ordinary:${threadId||"draft"}:${handoffId}`;
    const existing=(await this.store.listTasks(projectRoot)).find(task=>task.launchKey===launchKey);
    if (existing) {
      await this.store.setCurrentTask(projectRoot, existing.taskId);
      return {created:false, task:await this.store.getTask(projectRoot, existing.taskId), reused:true};
    }
    const transcript=messages.map(item=>`${item.role==="user"?"Пользователь":"Codex"} (${item.id}):\n${item.text}`).join("\n\n");
    const queuedText=pendingQueue.map(item=>`Ожидает отправки (${item.id}):\n${String(item.text||"Контекст Canvas")}`).join("\n\n");
    const contextText=[transcript,queuedText,implementationHandoff&&!transcript&&!queuedText?`Внедрить проверенный технический пакет ${implementationHandoff.packageId}.`:""].filter(Boolean).join("\n\n");
    const title=String((!messages.length&&!hasMaterial&&origin.title==="Новый чат"?null:origin.title)||implementationHandoff?.title||messages.find(item=>item.role==="user")?.text||"Новая задача").replace(/\s+/gu," ").trim().slice(0,120);
    const messageId=messages.find(item=>item.role==="user")?.id||pendingQueue[0]?.id||`handoff-${handoffId}`;
    const attachments=await this.store.materializeMessageAttachments(projectRoot,attachmentInputs,messageId);
    const created = await this.store.createTask(projectRoot, {
      originalMessageId: messageId,
      instruction: contextText,
      title: `${title} · Smart Memory`,
      launchKey,
      sourcePaths:implementationHandoff?.documents.map(item=>item.sourcePath)||[],
      implementationHandoff,
      attachments,
      canvasContext:origin.canvasContext||null,
      origin: {
        kind: "ordinary-thread",
        draftId,
        threadId,
        title: String(origin.title || title),
        messageIds: messages.map(item => item.id),
        messageCount: messages.length,
        snapshot: contextText,
        transcript:messages,
        pendingQueue,
        materialManifest:{attachmentCount:attachments.length,canvasAttached:Boolean(origin.canvasContext),implementationSessionId:implementationHandoff?.implementationSessionId||null,items:attachments.map((item,index)=>({id:String(attachmentInputs[index]?.id||item?.id||""),name:String(attachmentInputs[index]?.name||item?.name||"attachment"),kind:String(attachmentInputs[index]?.kind||item?.kind||"file"),size:Math.max(0,Number(attachmentInputs[index]?.size)||0),contentHash:String(attachmentInputs[index]?.contentHash||""),origin:String(attachmentInputs[index]?.origin||"ordinary-chat"),provenance:{origin:String(attachmentInputs[index]?.origin||"ordinary-chat"),sourceAttachmentId:String(attachmentInputs[index]?.id||"")},sourceDelivery:String(attachmentInputs[index]?.delivery||"embedded_copy"),taskDelivery:item?.documentId?"embedded_copy":String(item?.delivery||"project_path"),documentId:item?.documentId||null,relativePath:attachmentInputs[index]?.relativePath||null,verifiedAt:attachmentInputs[index]?.verifiedAt||null}))},
        sourceCleanup:{draftAttachmentIds:[...(origin.draftAttachmentIds||[])],pendingImplementationContext:Boolean(origin.implementationContext)},
        sourceRevision,
        handoffId,
        status:"prepared",
        snapshotCreatedAt: origin.snapshotCreatedAt || new Date().toISOString()
      },
      initialRequirements: [],
      allowEmptyInstruction:true,
      recordInitialMessage:false,
      provenance: {source:"ordinary-chat-promotion",mode:"managed-dialogue",threadId,messageId,handoffId,sourceRevision,implementationSessionId:implementationHandoff?.implementationSessionId||null},
      settings: origin.settings || await this.store.getSettings(projectRoot)
    });
    this.onChanged();
    return {created:true, task:created, reused:false};
  }

  promotionTaskId(promotion) {
    return String(promotion?.task?.task?.taskId || promotion?.task?.task?.id || promotion?.task?.taskId || promotion?.task?.id || "").trim() || null;
  }

  async ensureTaskDialogueContext(projectRoot, promotion) {
    const taskId=this.promotionTaskId(promotion);
    if(!taskId)return {created:false,taskId:null,threadId:null,reason:"task-missing"};
    let current=await this.store.getTask(projectRoot,taskId);
    if(!current)return {created:false,taskId,threadId:null,reason:"task-missing"};
    if(current.task.dialogContextId)return {created:false,taskId,threadId:current.task.dialogContextId,reused:true};
    const route=current.task.settingsBaseline.routes.analysisPlan;
    const workingRoot=await this.store.workingRoot(projectRoot);
    const created=await this.chatService.createManagedTaskChat({
      instructionScope:"continuous-managed",
      role:"task-dialogue",
      taskId:current.task.taskId,
      runId:current.task.selectedRunId,
      mode:"task-dialogue",
      hiddenContext:true,
      taskTitle:`${current.task.title} · диалог`,
      disableDynamicTools:true,
      modelId:route.modelId,
      reasoningEffort:route.reasoningEffort,
      accessMode:"readOnly",
      projectRoot,
      workingDirectory:workingRoot,
      controlPlaneRoot:current.paths.store,
      agentMode:"solo",
      applyProjectRulesToSmartMemory:current.task.settingsBaseline.applyProjectRulesToSmartMemory===true,
      onThreadSelected:async contextId=>{
        const latest=await this.store.getTask(projectRoot,current.task.taskId);
        if(latest&&!latest.task.dialogContextId)await this.store.updateTask(projectRoot,current.task.taskId,{dialogContextId:contextId},latest.task.revision);
      }
    });
    current=await this.store.getTask(projectRoot,taskId);
    const threadId=current?.task?.dialogContextId||created?.threadId||null;
    if(!threadId)throw Object.assign(new Error("Не удалось связать новый чат Умной памяти с задачей."),{code:"MANAGED_TASK_CHAT_NOT_BOUND"});
    this.onChanged({projectRoot,taskId});
    return {created:true,taskId,threadId,reused:false};
  }

  async markOrdinaryHandoff(projectRoot, promotion, status, error = null) {
    const taskId=this.promotionTaskId(promotion);
    if(!taskId)return null;
    const current=await this.store.getTask(projectRoot,taskId);
    if(!current?.task?.origin||current.task.origin.kind!=="ordinary-thread")return current?.task||null;
    if(current.task.origin.status===status&&!error)return current.task;
    const at=new Date().toISOString(),origin={...current.task.origin,status};
    if(status==="committed"){origin.committedAt=at;delete origin.failedAt;delete origin.failure;}
    if(status==="failed"){origin.failedAt=at;origin.failure=String(error?.message||error||"handoff commit failed").slice(0,1000);}
    return this.store.updateTask(projectRoot,taskId,{origin},current.task.revision);
  }

  async recoverableOrdinaryHandoff(projectRoot) {
    const current=await this.store.getCurrentTask(projectRoot);
    const origin=current?.task?.origin;
    if(origin?.kind!=="ordinary-thread"||!["prepared","failed"].includes(origin.status))return null;
    return {task:current,cleanup:{projectPath:projectRoot,draftAttachmentIds:[...(origin.sourceCleanup?.draftAttachmentIds||[])],implementationContext:origin.sourceCleanup?.pendingImplementationContext?{}:null}};
  }

  async send(projectRoot, payload = {}) {
    const body = String(payload.text || "").trim();
    const requestedTaskId=String(payload.taskId||"").trim()||null;
    const requestedRunId=String(payload.runId||"").trim()||null;
    const requestedThreadId=String(payload.threadId||"").trim()||null;
    const messageId = String(payload.messageId || stableId("message"));
    const provenance=assertManagedProvenance(payload.provenance||payload,{projectRoot,taskId:requestedTaskId,runId:requestedRunId,threadId:requestedThreadId,mode:payload.mode||"managed-dialogue",accountGeneration:payload.accountGeneration,messageId});
    if (!body && !(payload.attachments || []).length && !payload.canvasContext) throw new Error("Введите сообщение или добавьте материал.");
    const handoff=await prepareImplementationHandoff(projectRoot,this.store,payload.implementationContext,{sourceThreadId:requestedThreadId});
    const workflow = await this.store.getWorkflowState(projectRoot);
    let current;
    if(handoff){
      const linked=(await this.store.listTasks(projectRoot)).find(task=>task.launchKey===handoff.launchKey);
      current=linked?await this.store.getTask(projectRoot,linked.taskId):null;
      if(current&&workflow.selectedTaskId!==current.task.taskId)await this.store.setCurrentTask(projectRoot,current.task.taskId);
    }else current=requestedTaskId ? await this.store.getTask(projectRoot, requestedTaskId) : (workflow.selectedTaskId ? await this.store.getTask(projectRoot, workflow.selectedTaskId) : null);
    if(requestedTaskId&&!current)throw Object.assign(new Error("Managed task was not found."),{code:"MANAGED_TASK_NOT_FOUND"});
    if(requestedRunId&&current&&current.task.selectedRunId!==requestedRunId)throw Object.assign(new Error("Managed message targets a different run."),{code:"MANAGED_RUN_MISMATCH"});
    if (current && isActivePhase(current.state.phase)) {
      const error = new Error("Выбранная задача сейчас выполняется. Дождитесь границы хода или поставьте её на паузу.");
      error.code = "TASK_ACTIVE";
      throw error;
    }
    const attachments = await this.store.materializeMessageAttachments(projectRoot, payload.attachments || [], messageId);
    if (!current) {
      current = await this.store.createTask(projectRoot, {
        originalMessageId: messageId,
        instruction: body,
        title: handoff?.title || body.replace(/\s+/g, " ").slice(0, 140) || "Новая задача",
        launchKey:handoff?.launchKey || null,
        sourcePaths:handoff?.documents.map(item=>item.sourcePath) || [],
        implementationHandoff:handoff,
        attachments,
        canvasContext: payload.canvasContext || null,
        initialRequirements: [],
        provenance,
        settings: await this.store.getSettings(projectRoot)
      });
    } else {
      await this.store.appendUserMessageWithSources(projectRoot, current.task.taskId, {messageId, body, attachments, canvasContext: payload.canvasContext || null, provenance});
      current = await this.store.getTask(projectRoot, current.task.taskId);
    }
    const baseTaskRevision = current.task.revision;
    const baseRunRevision = current.state.revision;
    const taskInput = await this.store.refreshTaskInput(projectRoot, current.task.taskId);
    const foundationDescriptor = await this.store.foundationDescriptor(projectRoot, current.task.taskId);
    const foundation = {
      mode: foundationDescriptor.mode,
      taskInput: foundationDescriptor.taskInput,
      directSourceIds: foundationDescriptor.directSources.map(source => source.sourceId),
      basis: foundationDescriptor.basis,
      addendum: foundationDescriptor.addendum,
      unrestrictedSourceReading: true
    };
    const packageValue = {
      taskId: current.task.taskId, runId: current.task.selectedRunId, partId: `dialogue:${messageId}`,
      generation: current.state.dispatchGeneration, phase: current.state.phase, workspaceRoot:projectRoot,
      requirementsRevision: current.task.requirements.activeRevision, sourceSetRevision: current.task.sourceSet.revision,
      planRevision: current.state.planRevision || null, settingsRevision: current.task.settingsHistory.at(-1)?.revision || 1,
      taskInput,
      foundation,
      sourceSet: current.task.sourceSet.members.filter(source => !source.removedAt),
      implementationHandoff:current.task.implementationHandoff||null,
      currentMessageId: messageId, currentMessage: body,
      runProgress:{hasStarted:current.state.phase!=="discussion",completedParts:current.state.completedParts?.length||0,completedSteps:(current.state.completedParts||[]).filter(part=>part.contractId==="PC-05").length,planSteps:current.state.planSteps?.length||0},
      allowedActions: allowedDialogueActions(current.state.phase),
      outputSchema: "TaskDialogueResult"
    };
    const route = current.task.settingsBaseline.routes.analysisPlan;
    const workingRoot = await this.store.workingRoot(projectRoot);
    const assembled = this.promptRegistry.assemble({phaseContractId: "PC-01", partPackage: packageValue, modelProfile: route, toolProfile: "dialogue",instructionSet:current.task.instructionSet});
    const dispatch = async isolateThread => this.chatService.sendManagedTurn({
      instructionScope:"continuous-managed",
      instructionSet:current.task.instructionSet,
      role:"task-dialogue",
      taskId: current.task.taskId, runId: current.task.selectedRunId,
      threadId: isolateThread ? null : current.task.dialogContextId,
      isolateThread, hiddenContext: true, taskTitle: `${current.task.title} · диалог`, mode: "task-dialogue",
      disableDynamicTools: true,
      text: body || "Обработай добавленные материалы задачи.", displayText: body || "Материалы задачи",
      developerInstructions: assembled.developerInstructions, outputSchema: assembled.outputSchema,
      modelId: route.modelId, reasoningEffort: route.reasoningEffort,
      turnTimeoutMs:180000,
      accessMode: "readOnly", projectRoot, workingDirectory: workingRoot, controlPlaneRoot: current.paths.store,
      agentMode: "solo",
      applyProjectRulesToSmartMemory:current.task.settingsBaseline.applyProjectRulesToSmartMemory===true,
      statistics: {
        projectRoot,
        text: body || "Материалы задачи",
        canvasContext: payload.canvasContext || null,
        attachments
      },
      onThreadSelected: async contextId => {
        const latest = await this.store.getTask(projectRoot, current.task.taskId);
        if (latest) await this.store.updateTask(projectRoot, current.task.taskId, {dialogContextId: contextId}, latest.task.revision);
      }
    });
    let turn,dialogueAttempt=0,isolate=!current.task.dialogContextId;
    while(!turn){
      try{turn=await dispatch(isolate);}
      catch(error){
        current=await this.store.getTask(projectRoot,current.task.taskId)||current;
        isolate=!current.task.dialogContextId;
        const decision=classifyFailure(error);
        if(!decision.retryable)throw error;
        dialogueAttempt+=1;const delay=retryDelay(decision,dialogueAttempt,{baseMs:1000,maxMs:30000});
        await this.store.appendEvent(projectRoot,{type:"workflow.dialogue.retry",taskId:current.task.taskId,attempt:dialogueAttempt,delay,class:decision.class});
        this.onChanged({projectRoot,taskId:current.task.taskId});
        await new Promise(resolve=>setTimeout(resolve,delay));
      }
    }
    let result = {...turn.structuredOutput,messageId,baseRequirementRevision:current.task.requirements.activeRevision};
    if(result.status!=="completed"){result.phaseOutcome=null;result.requestedActions=[];result.requirementDelta=null;}
    else result.blocker=null;
    result=this.promptRegistry.validate("PC-01", result);
    let rejectedAmbiguousRestart=false;
    const actions = [];
    for(const original of Array.isArray(result.requestedActions)?result.requestedActions:[]){
      let action=original?.type==="redo-from-beginning"?{...original,type:"restart"}:original;
      if(action?.type==="start"&&["paused","needs-attention"].includes(current.state.phase))action={...action,type:"continue"};
      if(action?.type==="continue"&&explicitRestartIntent(body)&&allowedDialogueActions(current.state.phase).includes("restart"))action={...action,type:"restart"};
      if(action?.type==="restart"&&!explicitRestartIntent(body)){
        rejectedAmbiguousRestart=true;
        if(["paused","needs-attention"].includes(current.state.phase))action={...action,type:"continue"};
        else continue;
      }
      actions.push(action);
    }
    let hasLifecycle=actions.some(action=>["start","continue","restart","select-step","verify-scope","reanalyze","change-plan"].includes(action?.type));
    if(!hasLifecycle&&explicitRestartIntent(body)&&allowedDialogueActions(current.state.phase).includes("restart")){actions.push({type:"restart",request:body});hasLifecycle=true;}
    if(!hasLifecycle&&["paused","needs-attention"].includes(current.state.phase)&&explicitContinuationIntent(body))actions.push({type:"continue"});
    result.requestedActions=actions.map(action=>action.type==="restart"?{...action,type:"redo-from-beginning"}:action);
    const requirementDelta = result.requirementDelta && typeof result.requirementDelta === "object"
      ? {...result.requirementDelta, messageId, baseRevision: Number(result.baseRequirementRevision)}
      : null;
    const latest = await this.store.getTask(projectRoot, current.task.taskId);
    if (latest.task.revision !== baseTaskRevision && latest.task.dialogContextId !== current.task.dialogContextId) {
      // The only allowed concurrent change here is binding/replacing the hidden dialogue context.
      current = latest;
    }
    const applied = await this.store.applyTaskActionBatch(projectRoot, {
      taskId: current.task.taskId,
      expectedTaskRevision: current.task.revision,
      expectedRunRevision: baseRunRevision,
      messageId,
      requirementDelta,
      actions
    });
    const response = rejectedAmbiguousRestart&&["completed","closed"].includes(current.state.phase)
      ? "Задача уже завершена. Если нужно повторить её, явно попросите выполнить заново."
      : String(result.response || result.summary || "Готово.");
    await this.store.appendTaskMessage(projectRoot, current.task.taskId, {kind: "assistant", messageId: stableId("message"), body: response, provenance: {...provenance, source:"managed-composer"}});
    const restartConfirmation=applied.lifecycleIntent?.action==="restart"?this.restartConfirmation(current,applied.lifecycleIntent):null;
    if (applied.lifecycleIntent&&!restartConfirmation) await this.executeIntent(projectRoot, current.task.taskId, applied.lifecycleIntent);
    this.onChanged({projectRoot, taskId: current.task.taskId});
    return {taskId: current.task.taskId, threadId: turn.threadId, turnId: turn.turnId, response, result, lifecycleIntent: applied.lifecycleIntent, restartConfirmation, task: (await this.store.getTask(projectRoot, current.task.taskId)).task};
  }

  restartConfirmation(current,intent){return {taskId:current.task.taskId,runId:current.task.selectedRunId,intentId:intent.intentId,title:current.task.title,phase:current.state.phase,defaultAction:["paused","needs-attention"].includes(current.state.phase)?"continue":"keep-current"};}

  async requestRestart(projectRoot,taskId,{expectedRunRevision=null,source="ui"}={}){
    const current=await this.store.getTask(projectRoot,taskId);if(!current)throw new Error("Задача не найдена.");
    const intent=await this.store.requestRestart(projectRoot,taskId,{expectedRunRevision,source});
    this.onChanged({projectRoot,taskId});
    return this.restartConfirmation(current,intent);
  }

  async resolveRestart(projectRoot,taskId,intentId,confirmed){
    const consumed=await this.store.consumePendingIntent(projectRoot,taskId,intentId);
    if(consumed.intent.action!=="restart")throw new Error("Ожидалось подтверждение перезапуска.");
    if(confirmed)await this.orchestrator.restart(projectRoot,taskId);
    else if(["paused","needs-attention"].includes(consumed.state.phase))await this.orchestrator.continue(projectRoot,taskId);
    await this.store.appendEvent(projectRoot,{type:"workflow.restart.resolved",taskId,intentId,confirmed:Boolean(confirmed),fallback:confirmed?"restart":(["paused","needs-attention"].includes(consumed.state.phase)?"continue":"keep-current")});
    this.onChanged({projectRoot,taskId});
    return {confirmed:Boolean(confirmed),task:(await this.store.getTask(projectRoot,taskId))?.task||null};
  }

  async executeIntent(projectRoot, taskId, intent) {
    const {action, payload} = intent;
    if (action === "start") return this.orchestrator.startLifecycle(projectRoot, taskId);
    if (action === "continue") return this.orchestrator.continue(projectRoot, taskId);
    if (action === "restart") return this.requestRestart(projectRoot, taskId, {source:"task-action"});
    if (action === "select-step") return this.orchestrator.selectStep(projectRoot, taskId, payload.stepId);
    if (action === "verify-scope") return this.orchestrator.verifyScope(projectRoot, taskId, payload);
    if (action === "reanalyze") return this.orchestrator.reanalyze(projectRoot,taskId);
    if (action === "change-plan") return this.orchestrator.changePlan(projectRoot, taskId, payload);
    return null;
  }
}

module.exports = {TaskConversationService, explicitRestartIntent, explicitContinuationIntent, prepareImplementationHandoff};
