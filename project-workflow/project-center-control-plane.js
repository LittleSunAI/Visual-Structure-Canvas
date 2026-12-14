"use strict";

const {projectRunControlView}=require("./project-run-control");
const {projectRunActivity}=require("./project-run-activity");
const {EventEmitter}=require("events");
const {notifyObservers}=require("../multi-project/notify-observers");
const crypto=require("crypto");
const {normalizeProjectSettings,updateUnifiedSettings}=require("./unified-project-settings");

const COMMANDS=new Set(["TRANSFER_TO_WORK","SEND_TO_THINKER","ANSWER_QUESTION","RESOLVE_USER_ACCEPTANCE","COMMENT_USER_ACCEPTANCE","CREATE_VARIANT","PAUSE_RUN","RESUME_RUN","STOP_RUN","REORDER_WAITING","ARCHIVE_TASK","DELETE_TASK","RESTORE_TASK","MAP_REFRESH"]);
const LIFECYCLE_COMMANDS=new Set(["ARCHIVE_TASK","DELETE_TASK","RESTORE_TASK"]);
// Session IDs are transient host handles, never the durable command subject.
const lifecycleRequestHash=envelope=>hash({...envelope,projectCenterSessionId:undefined});

function centerError(message,code="PROJECT_CENTER_INVALID_REQUEST") { const error=new Error(message);error.code=code;return error; }
function clone(value){return JSON.parse(JSON.stringify(value));}
function hash(value){return crypto.createHash("sha256").update(JSON.stringify(value),"utf8").digest("hex");}
function safeId(value,label){const normalized=String(value||"");if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(normalized))throw centerError(`${label} is invalid.`);return normalized;}
function safeWorkItem(item){return {workItemId:item.workItemId,kind:item.kind,role:item.role,state:item.state,waitReason:item.waitReason||null,mutating:item.mutating,attemptNo:item.attemptNo,updatedAt:item.updatedAt};}
function safeIssue(issue){return {issueId:issue.issueId,criterionRef:issue.criterionRef,problem:issue.problem,expected:issue.expected,evidenceRef:issue.evidenceRef,scope:issue.scope||null,severity:issue.severity,causeLevel:issue.causeLevel,status:issue.status,updatedAt:issue.updatedAt};}
function safePendingQuestion(value){
  if(!value)return null;
  const question=value.question||{};
  return {questionId:value.questionId,questionRevision:value.revision,channel:value.channel,kind:question.kind||"input",prompt:String(question.prompt||"Требуется решение пользователя"),options:(question.options||[]).map(option=>({id:option.id,label:option.label,how:option.how,pros:[...(option.pros||[])],cons:[...(option.cons||[])],consequences:[...(option.consequences||[])]})),recommendedOptionId:question.recommendedOptionId??null,recommendationReason:String(question.recommendationReason||"")};
}
function safeUserAcceptance(value){if(!value)return null;const active=value.items?.find(item=>item.acceptanceId===value.activeAcceptanceId)||null;return {candidateRevision:value.candidateRevision,completed:Number(value.items?.filter(item=>["PASSED","SKIPPED"].includes(item.status)).length||0),total:Number(value.items?.length||0),active:active?{acceptanceId:active.acceptanceId,checkNumber:active.checkNumber,action:active.action,expected:active.expected}:null};}
function quiescent(runs){return !runs.some(run=>(run.activeWorkItemIds||[]).length||run.mutationLease||run.executionStopProofRequired);}
function selectedRun(task,runs){return task.selectedRunId?runs.find(item=>item.runId===task.selectedRunId)||runs.at(-1):runs.at(-1);}
function reorderable(task,runs){const run=selectedRun(task,runs);return task.recordStatus==="ACTIVE"&&quiescent(runs)&&(!run||run.status==="WAITING");}
function nonEmptyText(value,label){const normalized=String(value||"").trim();if(!normalized)throw centerError(`${label} must be non-empty.`);return normalized;}
function projectSettings(project){const value=normalizeProjectSettings(project);return {projectSettingsRevision:project.projectSettingsRevision,projectAutonomyMode:project.projectAutonomyMode||"COLLABORATIVE",projectAutonomyModeRevision:project.projectAutonomyModeRevision||1,workflowProfile:value.workflowProfile,planningMode:value.planningMode,planDetail:value.planDetail,executionMode:value.executionMode,checkAfterEachStep:value.checkAfterEachStep,localStepCheck:value.localStepCheck,specConsistencyEnabled:value.specConsistencyEnabled,specRoleInstructions:clone(value.specRoleInstructions),finalVerificationEnabled:value.finalVerificationEnabled,enabledFinalChecks:[...value.enabledFinalChecks],finalCheckScope:value.finalCheckScope,finalCheckBehavior:value.finalCheckBehavior,verificationPlanMode:value.verificationPlanMode,verificationPlanExecutionMode:value.verificationPlanExecutionMode,maxCheckSweeps:value.maxCheckSweeps,screenshotMode:value.screenshotMode,screenshotInstructions:value.screenshotInstructions,verificationParticipation:value.verificationParticipation,preparationInstructions:value.preparationInstructions,executionInstructions:value.executionInstructions,verificationInstructions:value.verificationInstructions,helperAgents:value.helperAgents,accessMode:value.accessMode,applyProjectRules:value.applyProjectRules,savedCustomPolicy:clone(value.savedCustomPolicy&&Object.keys(value.savedCustomPolicy).length?value.savedCustomPolicy:require("./unified-project-settings").processPolicy(value)),usePlan:value.usePlan,projectPlanDetailProfile:value.projectPlanDetailProfile,stepCheckEnabled:value.stepCheckEnabled,verificationPlanEnabled:value.verificationPlanEnabled,projectRoleProfiles:clone(value.projectRoleProfiles),projectCheckPolicy:clone(value.projectCheckPolicy),projectMapSettings:clone(value.projectMapSettings)};}
function runSettingsProjection(snapshot){const value=normalizeProjectSettings(snapshot);return {schemaVersion:snapshot.schemaVersion||"ProjectSettingsSnapshot.v1",planningMode:value.planningMode,planDetail:value.planDetail,executionMode:value.executionMode,checkAfterEachStep:value.checkAfterEachStep,localStepCheck:value.localStepCheck,specificationWorkflowVersion:snapshot.specificationWorkflowVersion||null,specConsistencyEnabled:value.specConsistencyEnabled,finalVerificationEnabled:value.finalVerificationEnabled,enabledFinalChecks:[...value.enabledFinalChecks],finalCheckScope:value.finalCheckScope,finalCheckBehavior:value.finalCheckBehavior,verificationPlanMode:value.verificationPlanMode,verificationPlanExecutionMode:value.verificationPlanExecutionMode,maxCheckSweeps:value.maxCheckSweeps,screenshotMode:value.screenshotMode,verificationParticipation:value.verificationParticipation,helperAgents:value.helperAgents,accessMode:value.accessMode,applyProjectRules:value.applyProjectRules,usePlan:value.usePlan,stepCheckEnabled:value.stepCheckEnabled,projectPlanDetailProfile:value.projectPlanDetailProfile,verificationPlanEnabled:value.verificationPlanEnabled,enabledChecks:[...value.enabledFinalChecks],projectAutonomyMode:value.projectAutonomyMode||"COLLABORATIVE",projectAutonomyModeRevision:value.projectAutonomyModeRevision||1};}
function normalizeSettings(current,input){
  if(!input||typeof input!=="object"||Array.isArray(input))throw centerError("Project settings payload is required.");
  const allowed=["projectAutonomyMode","projectAutonomyModeRevision","workflowProfile","planningMode","planDetail","executionMode","checkAfterEachStep","localStepCheck","specConsistencyEnabled","specRoleInstructions","finalVerificationEnabled","enabledFinalChecks","finalCheckScope","finalCheckBehavior","verificationPlanMode","verificationPlanExecutionMode","maxCheckSweeps","screenshotMode","screenshotInstructions","verificationParticipation","preparationInstructions","executionInstructions","verificationInstructions","helperAgents","accessMode","applyProjectRules","savedCustomPolicy","projectPlanDetailProfile","usePlan","stepCheckEnabled","verificationPlanEnabled","projectRoleProfiles","projectCheckPolicy","projectMapSettings"];
  if(Object.keys(input).some(key=>!allowed.includes(key)))throw centerError("Project settings contain an unknown field.");
  const requested={...clone(input)};
  if(requested.planningMode===undefined&&typeof requested.usePlan==="boolean")requested.planningMode=requested.usePlan?(normalizeProjectSettings(current).planningMode==="none"?"generate":normalizeProjectSettings(current).planningMode):"none";
  if(requested.planDetail===undefined&&requested.projectPlanDetailProfile!==undefined)requested.planDetail=requested.projectPlanDetailProfile==="high_guidance"?"highGuidance":"standard";
  if(requested.verificationPlanMode===undefined&&typeof requested.verificationPlanEnabled==="boolean")requested.verificationPlanMode=requested.verificationPlanEnabled?"generate":"none";
  if(requested.enabledFinalChecks===undefined&&Array.isArray(requested.projectCheckPolicy?.enabledChecks))requested.enabledFinalChecks=[...requested.projectCheckPolicy.enabledChecks];
  delete requested.localStepCheck;delete requested.stepCheckEnabled;delete requested.usePlan;delete requested.verificationPlanEnabled;delete requested.projectPlanDetailProfile;
  let next=updateUnifiedSettings(current,requested);
  next={...next,projectRoleProfiles:clone(input.projectRoleProfiles||current.projectRoleProfiles),projectMapSettings:clone(input.projectMapSettings||current.projectMapSettings)};
  next.projectAutonomyMode=next.projectAutonomyMode||current.projectAutonomyMode||"COLLABORATIVE";
  if(!["USER_LEADS","COLLABORATIVE","AI_LEADS","AUTONOMOUS"].includes(next.projectAutonomyMode))throw centerError("projectAutonomyMode is invalid.");
  const priorMode=current.projectAutonomyMode||"COLLABORATIVE",priorRevision=current.projectAutonomyModeRevision||1;
  next.projectAutonomyModeRevision=next.projectAutonomyMode===priorMode?priorRevision:priorRevision+1;
  const policy=next.projectCheckPolicy;
  if(!policy||typeof policy!=="object"||Array.isArray(policy)||!Array.isArray(policy.enabledChecks))throw centerError("projectCheckPolicy is invalid.");
  if(policy.enabledChecks.some(check=>!["SPEC","FUNCTIONAL","UI_QUALITY","SAFETY","PERFORMANCE"].includes(check))||!["off","relevant","required"].includes(policy.screenshotMode))throw centerError("Project check policy contains an unsupported check or screenshot mode.");
  policy.enabledChecks=[...next.enabledFinalChecks];
  if(!["whole","items"].includes(policy.finalCheckScope)||!["independent_audit","check_and_fix"].includes(policy.finalCheckBehavior)||!Number.isSafeInteger(policy.maxCheckSweeps)||policy.maxCheckSweeps<1||policy.maxCheckSweeps>10)throw centerError("Project check policy is invalid.");
  if(!next.usePlan&&policy.finalCheckScope==="items")policy.finalCheckScope="whole";
  if(!next.projectMapSettings||typeof next.projectMapSettings.enabled!=="boolean"||typeof next.projectMapSettings.runAfterComplete!=="boolean")throw centerError("projectMapSettings is invalid.");
  if(!next.projectMapSettings.enabled)next.projectMapSettings.runAfterComplete=false;
  return next;
}

class ProjectCenterControlPlane extends EventEmitter {
  constructor({store,runtimeProvider,taskDraftProvider=null,executionControlProvider=null,transferProvider=null,transferPreviewProvider=null,mapRefreshProvider=null,documentProvider=null,documentSaveProvider=null,documentWriteContextProvider=null,draftReferenceProvider=null,attachmentProvider=null,advisorProvider=null,thinkerProvider=null,channelInstructionProvider=null,replyStopProvider=null,replyAdmissionProvider=null,materialProvider=null,incomingTransferProvider=null,variantProvider=null,promptStore=null,conversationStore=null,journalStore=null,interruptRun=null,resumeIncident=null,resumeHeldResult=null,resumeRun=null,runLifecycleControl=null,now=()=>new Date().toISOString(),createId=()=>crypto.randomUUID()}={}) {
    super();
    if(!store||typeof store.listTasks!=="function"||typeof store.listRuns!=="function"||typeof store.readProject!=="function")throw centerError("Project Center requires ProjectWorkflowStore.","PROJECT_CENTER_CONFIGURATION_INVALID");
    if(typeof runtimeProvider!=="function")throw centerError("Project Center requires runtimeProvider.","PROJECT_CENTER_CONFIGURATION_INVALID");
    this.store=store;this.runtimeProvider=runtimeProvider;this.transferProvider=transferProvider;this.transferPreviewProvider=transferPreviewProvider;this.mapRefreshProvider=mapRefreshProvider;this.documentProvider=documentProvider;this.documentSaveProvider=documentSaveProvider;this.documentWriteContextProvider=documentWriteContextProvider;this.draftReferenceProvider=draftReferenceProvider;this.attachmentProvider=attachmentProvider;this.advisorProvider=advisorProvider;this.thinkerProvider=thinkerProvider;this.channelInstructionProvider=channelInstructionProvider;this.replyStopProvider=replyStopProvider;this.replyAdmissionProvider=replyAdmissionProvider;this.materialProvider=materialProvider;this.incomingTransferProvider=incomingTransferProvider;this.variantProvider=variantProvider;this.promptStore=promptStore;this.conversationStore=conversationStore;this.journalStore=journalStore;this.interruptRun=interruptRun;this.resumeIncident=resumeIncident;this.resumeHeldResult=resumeHeldResult;this.resumeRun=resumeRun;this.runLifecycleControl=runLifecycleControl;this.now=now;this.createId=createId;
    this.taskDraftProvider=taskDraftProvider;this.executionControlProvider=executionControlProvider;
    this.sessions=new Map();this.channelControllers=new Map();this.epoch=Date.now();this.sequence=0;
  }

  async createTaskDraft(sessionId,request,{beforeCommit}={}) {
    const session=this.#session(sessionId);
    if(!request||typeof request!=="object"||Array.isArray(request)||Object.keys(request).some(key=>!["commandId","title","expectedSettingsRevision"].includes(key)))throw centerError("New task request contains unsupported fields.");
    const commandId=safeId(request.commandId,"commandId"),title=String(request.title??"Новая задача").trim();
    if(!title||title.length>240||!Number.isSafeInteger(request.expectedSettingsRevision)||request.expectedSettingsRevision<1)throw centerError("New task title or settings revision is invalid.");
    if(typeof this.taskDraftProvider!=="function"||typeof this.store.createTaskDraft!=="function")throw centerError("New native tasks are unavailable.","PROJECT_CENTER_UNAVAILABLE");
    const creationHash=hash([session.projectId,commandId,title,request.expectedSettingsRevision]),taskId=`manual-${hash([session.projectId,commandId]).slice(0,32)}`;
    const existing=await this.store.readTaskReadonly(session.projectId,taskId);
    if(existing){if(existing.preparation?.creationCommandId!==commandId||existing.preparation.creationHash!==creationHash)throw centerError("Creation command was reused with another payload.","PROJECT_CENTER_COMMAND_CONFLICT");await beforeCommit?.();return {taskId,task:clone(existing),replayed:true};}
    const project=await this.store.readProject(session.projectId);
    if(!project||project.projectSettingsRevision!==request.expectedSettingsRevision)throw centerError("Project defaults changed before task creation.","PROJECT_CENTER_REVISION_CONFLICT");
    await beforeCommit?.();
    if(this.promptStore)await this.promptStore.read(session.projectId,project.projectCheckPolicy.promptSelectionRevision);
    const createdAt=this.now(),reference=await this.taskDraftProvider({projectId:session.projectId,project,taskId,createdAt,beforeCommit});
    const record={schemaVersion:"ProjectTaskRecord.v1",projectId:session.projectId,taskId,title,intent:"Поручение ещё обсуждается",currentTaskGeneration:1,currentTaskDraftRef:reference,transferRevision:0,dialogContextId:`dialog-${hash([session.projectId,commandId,"discussion"]).slice(0,32)}`,runIds:[],recordStatus:"ACTIVE",waitingOrder:0,accessMode:"READ_WRITE",createdAt,updatedAt:createdAt,preparation:{revision:1,creationCommandId:commandId,creationHash,baseProjectSettingsRevision:project.projectSettingsRevision,settings:projectSettings(project)}};
    const result=await this.store.createTaskDraft(record,{beforeCommit});
    if(!result.replayed)this.#publish(session.projectId,taskId,"TASK_CREATED");
    return {taskId,task:clone(result.task),replayed:result.replayed};
  }

  executionContextChanged(context){this.#publish(context.projectId,context.taskId,'EXECUTION_CONTEXT_CONFIRMED');}
  #chatTransferRequest(taskId,request){
    if(!request||typeof request!=='object'||Array.isArray(request)||Object.keys(request).some(key=>!['commandId','expectedTaskRevision','expectedLifecycleRevision','expectedPreparationRevision','source'].includes(key))||!Number.isSafeInteger(request.expectedTaskRevision)||request.expectedTaskRevision<0||!Number.isSafeInteger(request.expectedLifecycleRevision)||request.expectedLifecycleRevision<0||request.expectedPreparationRevision!==undefined&&(!Number.isSafeInteger(request.expectedPreparationRevision)||request.expectedPreparationRevision<1)||!request.source||typeof request.source!=='object')throw centerError('Нужна точная команда приёма материалов.');
    const commandId=safeId(request.commandId,'commandId');return {commandId,fingerprint:'sha256:'+hash([taskId,request])};
  }
  async chatTransferReceiptReadonly(sessionId,taskId,request,options={}){return this.chatTransferReceiptForProjectReadonly(this.#session(sessionId).projectId,taskId,request,options);}
  async chatTransferReceiptForProjectReadonly(projectId,taskId,request,{beforeCommit}={}){
    const session={projectId:safeId(projectId,'projectId')},id=safeId(taskId,'taskId'),{commandId,fingerprint}=this.#chatTransferRequest(id,request);
    if(!await this.store.readProjectReadonly(session.projectId))throw centerError('Проект получателя не найден.','PROJECT_CENTER_NOT_FOUND');
    if(!this.conversationStore?.findChatTransferReadonly||typeof this.incomingTransferProvider!=='function')throw centerError('Приём материалов недоступен.','PROJECT_CENTER_UNAVAILABLE');
    const task=await this.store.readTaskReadonly(session.projectId,id);if(!task)throw centerError('Задача получателя не найдена.','PROJECT_CENTER_NOT_FOUND');
    const receipt=await this.conversationStore.findChatTransferReadonly(session.projectId,id,commandId,{maxBytes:4*1024*1024});if(!receipt)return null;
    if(receipt.metadata.transferFingerprint!==fingerprint)throw centerError('Команда передачи уже использована для других материалов.','PROJECT_CENTER_COMMAND_CONFLICT');
    await this.incomingTransferProvider({operation:'verify-receipt',projectId:session.projectId,task,materials:[...receipt.metadata.attachments,...(receipt.metadata.transferSettingsFile?[receipt.metadata.transferSettingsFile]:[])]});const after=await this.conversationStore.findChatTransferReadonly(session.projectId,id,commandId,{maxBytes:4*1024*1024});if(JSON.stringify(after)!==JSON.stringify(receipt))throw centerError('Квитанция получателя изменилась во время проверки.','PROJECT_CENTER_REVISION_CONFLICT');await beforeCommit?.();
    return {taskId:id,messageId:receipt.messageId,source:clone(receipt.metadata.transferSource),futureSettings:clone(receipt.metadata.futureSettings),materials:clone(receipt.metadata.attachments),...(receipt.metadata.transferSettingsFile?{settingsFile:clone(receipt.metadata.transferSettingsFile)}:{}),replayed:true};
  }
  async receiveChatTransfer(sessionId,taskId,request,{beforeCommit}={}){
    const session=this.#session(sessionId),id=safeId(taskId,'taskId'),{commandId}=this.#chatTransferRequest(id,request),key=this.store.paths.task(session.projectId,id).taskRecord+'.incoming-'+hash(commandId);
    return require('../idea-architect/atomic-store').withLock(key,()=>this.#receiveChatTransfer(sessionId,id,request,{beforeCommit}));
  }
  async #receiveChatTransfer(sessionId,taskId,request,{beforeCommit}={}){
    const session=this.#session(sessionId),id=safeId(taskId,'taskId'),{commandId,fingerprint}=this.#chatTransferRequest(id,request),existing=await this.chatTransferReceiptReadonly(sessionId,id,request,{beforeCommit});if(existing)return existing;
    if(typeof this.materialProvider!=='function')throw centerError('Копирование материалов недоступно.','PROJECT_CENTER_UNAVAILABLE');
    const task=await this.store.readTaskReadonly(session.projectId,id),guardTask=current=>{if(!current||current.recordStatus!=='ACTIVE'||!current.preparation||current.selectedRunId||current.runIds.length||current.transferRevision!==request.expectedTaskRevision||(current.lifecycleRevision||0)!==request.expectedLifecycleRevision||current.preparation.revision!==(request.expectedPreparationRevision??1))throw centerError('Задача получателя изменилась или уже запущена.','PROJECT_CENTER_REVISION_CONFLICT');};guardTask(task);await beforeCommit?.();
    const freshConversation=async()=>{const page=await this.conversationStore.pageReadonly(session.projectId,id,{limit:1,maxBytes:128*1024});if(page.items.length||page.cursor)throw centerError('Для передачи создайте новое обсуждение задачи.','PROJECT_CENTER_REVISION_CONFLICT');};await freshConversation();
    const bundle=await this.incomingTransferProvider({operation:'read-source',projectId:session.projectId,task,source:request.source});
    if(!bundle||!/^sha256:[a-f0-9]{64}$/.test(bundle.fingerprint||'')||!Array.isArray(bundle.attachments)||bundle.attachments.length<1||bundle.attachments.length>13)throw centerError('Native комплект передачи не подтверждён.','PROJECT_CENTER_MATERIAL_INVALID');
    const limits=require('../codex/attachment-config'),batches=[];let batch=[],batchBytes=0,totalBytes=0;for(const item of bundle.attachments){if(!Number.isSafeInteger(item?.size)||item.size<0||item.size>limits.maxFileBytes)throw centerError('Размер материала не подтверждён.','PROJECT_CENTER_MATERIAL_INVALID');totalBytes+=item.size;if(totalBytes>limits.maxTotalBytes+8*1024*1024)throw centerError('Слишком большой комплект передачи.','PROJECT_CENTER_MATERIAL_INVALID');if(batch.length&&(batch.length>=limits.maxFiles||batchBytes+item.size>limits.maxTotalBytes)){batches.push(batch);batch=[];batchBytes=0;}batch.push(item);batchBytes+=item.size;}if(batch.length)batches.push(batch);
    const delivery=await this.incomingTransferProvider({operation:'bind-source-delivery',projectId:session.projectId,task,source:request.source,recipient:{projectId:session.projectId,taskId:id,request:clone(request),fingerprint},beforeCommit:async()=>{await beforeCommit?.();guardTask(await this.store.readTaskReadonly(session.projectId,id));}});
    if(delivery?.recipient?.fingerprint!==fingerprint||delivery.recipient.taskId!==id||delivery.recipient.projectId!==session.projectId)throw centerError('Источник не подтвердил адрес получателя.','PROJECT_CENTER_MATERIAL_INVALID');
    const materials=[];for(const attachments of batches){await beforeCommit?.();guardTask(await this.store.readTaskReadonly(session.projectId,id));const copied=await this.materialProvider({projectId:session.projectId,task,attachments});if(!Array.isArray(copied)||copied.length!==attachments.length||copied.some((item,index)=>item.sourcePath!==attachments[index].sourcePath||item.contentHash!==attachments[index].contentHash||item.size!==attachments[index].size))throw centerError('Файлы изменились между закреплением источника и копированием получателю.','CHAT_TRANSFER_CHANGED');materials.push(...copied);}
    const settingsFile=await this.incomingTransferProvider({operation:'capture-settings',projectId:session.projectId,task,commandId,beforeCommit:async()=>{await beforeCommit?.();guardTask(await this.store.readTaskReadonly(session.projectId,id));}});
    if(!settingsFile||settingsFile.name!=='CANVAS-TRANSFER-SETTINGS.json'||!/^sha256:[a-f0-9]{64}$/.test(settingsFile.contentHash||''))throw centerError('Не подтверждён файл настроек получателя.','PROJECT_CENTER_MATERIAL_INVALID');
    const metadata={transferCommandId:commandId,transferFingerprint:fingerprint,transferSource:{...clone(bundle.source),bundleFingerprint:bundle.fingerprint},futureSettings:clone(task.preparation.settings),transferSettingsFile:settingsFile,attachments:materials},text=String(bundle.instruction||'Переданы материалы и история обсуждения. Выполнение не запущено.');
    const accepted=await this.store.withActiveTask(session.projectId,id,request.expectedLifecycleRevision,async current=>{guardTask(current);if(JSON.stringify(current.preparation.settings)!==JSON.stringify(task.preparation.settings))throw centerError('Настройки получателя изменились во время передачи.','PROJECT_CENTER_REVISION_CONFLICT');await beforeCommit?.();const known=await this.conversationStore.findChatTransferReadonly(session.projectId,id,commandId);if(known){if(known.metadata.transferFingerprint!==fingerprint)throw centerError('Команда передачи уже использована.','PROJECT_CENTER_COMMAND_CONFLICT');return {message:known,replayed:true};}return {message:await this.conversationStore.append(session.projectId,id,{channel:'advisor',role:'system',text,metadata,clientRequestId:commandId,beforeCommit:async()=>{await beforeCommit?.();await freshConversation();await this.incomingTransferProvider({operation:'verify-receiver',projectId:session.projectId,task,materials:[...materials,settingsFile]});await beforeCommit?.();}}),replayed:false};});
    if(!accepted.replayed)this.#publish(session.projectId,id,'CHAT_MATERIALS_RECEIVED');return {taskId:id,messageId:accepted.message.messageId,source:clone(accepted.message.metadata.transferSource),futureSettings:clone(accepted.message.metadata.futureSettings),settingsFile:clone(accepted.message.metadata.transferSettingsFile),materials:clone(accepted.message.metadata.attachments),replayed:accepted.replayed};
  }
  async readChatMaterial(sessionId,taskId,request={}, {beforeCommit}={}){
    const session=this.#session(sessionId),id=safeId(taskId,'taskId');
    if(!request||typeof request!=='object'||Array.isArray(request)||Object.keys(request).some(key=>!['channel','name','contentHash','offset'].includes(key))||!['advisor','thinker'].includes(request.channel)||typeof request.name!=='string'||!/^sha256:[a-f0-9]{64}$/.test(request.contentHash||'')||!Number.isSafeInteger(request.offset??0)||(request.offset??0)<0)throw centerError('Нужна точная ссылка на материал разговора.');
    if(!this.conversationStore?.findMaterialReadonly||typeof this.incomingTransferProvider!=='function')throw centerError('Просмотр материалов пока недоступен.','PROJECT_CENTER_UNAVAILABLE');
    const task=await this.store.readTaskReadonly(session.projectId,id);if(!task)throw centerError('Задача не найдена.','PROJECT_CENTER_NOT_FOUND');await beforeCommit?.();
    const source=await this.conversationStore.findMaterialReadonly(session.projectId,id,request),page=await this.incomingTransferProvider({operation:'read-material',projectId:session.projectId,task,material:source.material,offset:request.offset??0});
    const after=await this.conversationStore.findMaterialReadonly(session.projectId,id,request);if(after.sourceRevision!==source.sourceRevision)throw centerError('Привязка материала изменилась.','PROJECT_CENTER_REVISION_CONFLICT');await beforeCommit?.();return page;
  }
  async executionContext(sessionId){
    const session=this.#session(sessionId),project=await this.store.readProjectReadonly(session.projectId),context=project?.workflowExecutionContext;
    if(!context)return {status:'unavailable',code:'NO_CONFIRMED_EXECUTION',context:null,allowedActions:[]};
    const [task,run]=await Promise.all([this.store.readTaskReadonly(session.projectId,context.taskId),this.store.readRunStateReadonly(session.projectId,context.runId)]);
    if(!task||!run||run.taskId!==context.taskId)throw centerError('Saved execution context no longer has its exact native owner.','PROJECT_EXECUTION_CONTEXT_MISMATCH');
    const latest=await this.store.readProjectReadonly(session.projectId);if(latest.workflowExecutionContext?.revision!==context.revision||latest.workflowExecutionContext.runId!==context.runId)throw centerError('Execution context changed during read.','PROJECT_STORE_READ_CHANGED');
    await this.store.assertRunSnapshotCurrentReadonly(run);
    const view=projectRunControlView(run),supported=typeof this.executionControlProvider==='function'&&!run.executionParent&&task.recordStatus==='ACTIVE';
    return {status:'available',source:'native-confirmed-turn',context:clone(context),taskStatus:task.recordStatus,run:this.#runSummary(run),executionControl:clone(run.executionControl||null),allowedActions:supported?[...(view.canResume?['continue']:[]),...(view.canPause?['pause']:[]),...(view.canStop?['interrupt']:[])]:[],controlCoverage:supported?'NATIVE_WORKFLOW_CONTROL':'RESUMABLE_GENERAL_CONTROL_NOT_CONNECTED'};
  }

  async controlExecution(sessionId,request,{beforeCommit}={}) {
    const session=this.#session(sessionId);
    if(!request||typeof request!=="object"||Array.isArray(request)||Object.keys(request).some(key=>!["commandId","taskId","runId","contextRevision","expectedStateRevision","expectedControlRevision","action"].includes(key)))throw centerError("Invalid general execution request.");
    const commandId=safeId(request.commandId,"commandId"),taskId=safeId(request.taskId,"taskId"),runId=safeId(request.runId,"runId");
    if(!["PAUSE_BOUNDARY","INTERRUPT_NOW","CONTINUE"].includes(request.action)||!Number.isSafeInteger(request.contextRevision)||request.contextRevision<1)throw centerError("Invalid execution action or context revision.");
    if(typeof this.executionControlProvider!=="function")throw centerError("Native execution control is unavailable.","PROJECT_CENTER_UNAVAILABLE");
    const assertCurrent=async()=>{
      await beforeCommit?.();
      const project=await this.store.readProjectReadonly(session.projectId),context=project?.workflowExecutionContext;
      if(!context||context.revision!==request.contextRevision||context.taskId!==taskId||context.runId!==runId)throw centerError("Execution context changed. Refresh its native state.","PROJECT_EXECUTION_CONTEXT_MISMATCH");
    };
    await assertCurrent();
    const task=await this.store.readTaskReadonly(session.projectId,taskId),run=await this.store.readRunStateReadonly(session.projectId,runId);
    if(!task||task.recordStatus!=="ACTIVE"||!run||run.taskId!==taskId||run.executionParent)throw centerError("Exact independent execution owner is unavailable.","PROJECT_EXECUTION_CONTEXT_MISMATCH");
    const runtime=await this.runtimeProvider(session.projectId);
    const accepted=await runtime.applyExecutionControl({runId,expectedStateRevision:request.expectedStateRevision,expectedControlRevision:request.expectedControlRevision,expectedLifecycleRevision:task.lifecycleRevision||0,commandId,action:request.action,beforeCommit:assertCurrent});
    // Native callback commits no second desired state. ACK describes acceptance;
    // observation/events separately confirm that the effect actually stopped.
    if(!accepted.replayed)this.#publish(session.projectId,taskId,"EXECUTION_CONTROL_ACCEPTED");
    if(accepted.state.executionControl?.commandId===accepted.receipt.commandId)this.executionControlProvider({projectId:session.projectId,taskId,runId,receipt:accepted.receipt,state:accepted.state});
    return {receipt:accepted.receipt,replayed:accepted.replayed,run:this.#runSummary(accepted.state)};
  }

  async taskDraftReceiptReadonly(sessionId,request) {
    const session=this.#session(sessionId),commandId=safeId(request?.commandId,"commandId"),title=String(request?.title??"Новая задача").trim();
    if(!title||title.length>240||!Number.isSafeInteger(request.expectedSettingsRevision)||request.expectedSettingsRevision<1)throw centerError("Task creation receipt identity is invalid.");
    const creationHash=hash([session.projectId,commandId,title,request.expectedSettingsRevision]),taskId=`manual-${hash([session.projectId,commandId]).slice(0,32)}`,task=await this.store.readTaskReadonly(session.projectId,taskId);
    if(!task||task.preparation?.creationCommandId!==commandId||task.preparation.creationHash!==creationHash)throw centerError("The original task creation receipt is unavailable.","PROJECT_TASK_CREATION_UNCONFIRMED");
    return {taskId,task:clone(task),replayed:true};
  }

  async openSession(projectId,{hostBinding=null}={}) {
    const id=safeId(projectId,"projectId"),project=await this.store.readProject(id);
    if(!project)throw centerError(`Project ${id} does not exist.`,"PROJECT_CENTER_NOT_FOUND");
    const sessionId=`pcs-${safeId(this.createId(),"generated session id")}`;
    this.sessions.set(sessionId,{sessionId,projectId:id,commands:new Map(),hostBinding:hostBinding?clone(hostBinding):null,openedAt:this.now()});
    return {projectCenterSessionId:sessionId,projectId:id,epoch:this.epoch};
  }

  sessionHostBindingReadonly(sessionId){return clone(this.#session(sessionId).hostBinding);}

  sessionProjectIdReadonly(sessionId){return this.#session(sessionId).projectId;}

  async screenRoute(sessionId,taskId){
    const projectId=this.sessionProjectIdReadonly(sessionId),id=safeId(taskId,"taskId");
    const task=await this.store.readTaskReadonly(projectId,id);
    if(!task)throw centerError("Project task does not exist.","PROJECT_CENTER_NOT_FOUND");
    return {projectId,taskId:id};
  }

  closeSession(sessionId){return this.sessions.delete(String(sessionId||""));}

  async catalog(){const projects=await this.store.listProjects(),items=[];for(const project of projects){const tasks=await this.store.listTasks(project.projectId);items.push({projectId:project.projectId,projectUuid:project.projectUuid,parentProjectId:project.parentProjectId||null,parentBaselineRevision:project.parentBaselineRevision??null,taskCount:tasks.filter(task=>task.recordStatus==="ACTIVE").length,projectSettingsRevision:project.projectSettingsRevision,mapSettings:clone(project.projectMapSettings)});}const projection=this.#projection(projects,[],[]);return {schemaVersion:"ProjectCenterCatalog.v1",items,generatedAt:projection.generatedAt,projection};}

  async overview(sessionId,{screen=false,signal}={}) {
    signal?.throwIfAborted();
    const session=this.#session(sessionId),project=await this.store.readProject(session.projectId);
    signal?.throwIfAborted();
    const tasks=await this.store.listTasks(session.projectId);
    signal?.throwIfAborted();
    const cards=[],runsByTask=new Map();
    const allRuns=screen?await this.#screenRuns(session.projectId,tasks,signal):await this.store.listRuns(session.projectId);
    for(const run of allRuns){if(!runsByTask.has(run.taskId))runsByTask.set(run.taskId,[]);runsByTask.get(run.taskId).push(run);}
    for(const task of tasks){
      const runs=runsByTask.get(task.taskId)||[];
      const run=task.selectedRunId?runs.find(item=>item.runId===task.selectedRunId)||runs.at(-1):runs.at(-1);
      cards.push({taskId:task.taskId,title:task.title,recordStatus:task.recordStatus,waitingOrder:task.waitingOrder,transferRevision:task.transferRevision,lifecycleRevision:task.lifecycleRevision||0,currentTaskGeneration:task.currentTaskGeneration,run:run?this.#runSummary(run):null});
    }
    const projection=this.#projection([project],tasks,allRuns);
    return {schemaVersion:"ProjectCenterOverview.v1",project:{projectId:project.projectId,projectUuid:project.projectUuid,thinkerWorkspaceId:project.thinkerWorkspaceId,projectSettingsRevision:project.projectSettingsRevision,map:project.projectMapState||{status:"IDLE"},mapSettings:clone(project.projectMapSettings)},tasks:cards,generatedAt:projection.generatedAt,projection};
  }

  async #screenRuns(projectId,tasks,signal){
    const runs=[];
    for(const task of tasks){
      signal?.throwIfAborted();
      const runId=task.selectedRunId||task.runIds.at(-1);
      if(!runId)continue;
      const run=await this.store.readRunStateReadonly(projectId,runId,{signal});
      if(run?.taskId===task.taskId)runs.push(run);
    }
    return runs;
  }

  async trash(sessionId){
    const session=this.#session(sessionId),tasks=await this.store.listTasks(session.projectId,{includeTombstoned:true});
    return {tasks:tasks.filter(task=>["DELETING","TOMBSTONED"].includes(task.recordStatus)).map(task=>({taskId:task.taskId,title:task.title,recordStatus:task.recordStatus,lifecycleRevision:task.lifecycleRevision||0,transferRevision:task.transferRevision,deletion:task.deletion||null}))};
  }

  async journalPage(sessionId,taskId,options={}){
    const session=this.#session(sessionId),id=safeId(taskId,"taskId");
    if(!await this.store.readTask(session.projectId,id))throw centerError("Project task does not exist.","PROJECT_CENTER_NOT_FOUND");
    if(!this.journalStore)return {items:[],cursor:null};
    return this.journalStore.page({projectId:session.projectId,ownerType:"project-workflow",ownerId:id,filter:options.filter,density:options.density,cursor:options.cursor,limit:options.limit});
  }

  async journalFile(sessionId,taskId,{entryId,relativePath,versionId=null}={}){
    const session=this.#session(sessionId),id=safeId(taskId,"taskId");
    if(!await this.store.readTask(session.projectId,id))throw centerError("Project task does not exist.","PROJECT_CENTER_NOT_FOUND");
    if(!this.journalStore)throw centerError("Work journal is unavailable.","PROJECT_CENTER_UNAVAILABLE");
    return this.journalStore.readFile({projectId:session.projectId,ownerType:"project-workflow",ownerId:id,entryId,relativePath,versionId});
  }

  async detail(sessionId,taskId) {
    const session=this.#session(sessionId),id=safeId(taskId,"taskId"),task=await this.store.readTask(session.projectId,id);
    if(!task)throw centerError(`Project task ${id} does not exist.`,"PROJECT_CENTER_NOT_FOUND");
    const allRuns=await this.store.listRuns(session.projectId),runsByTask=new Map();
    for(const run of allRuns){if(!runsByTask.has(run.taskId))runsByTask.set(run.taskId,[]);runsByTask.get(run.taskId).push(run);}
    const runs=runsByTask.get(id)||[];
    const run=task.selectedRunId?runs.find(item=>item.runId===task.selectedRunId)||runs.at(-1):runs.at(-1);
    const project=await this.store.readProject(session.projectId),tasks=await this.store.listTasks(session.projectId);
    for(const item of tasks)if(!runsByTask.has(item.taskId))runsByTask.set(item.taskId,[]);
    const actions=this.#taskActions(task,tasks,runsByTask);
    const launchPreview=!run&&typeof this.transferPreviewProvider==="function"?await this.transferPreviewProvider({projectId:session.projectId,task,project}):null,attachments=typeof this.attachmentProvider==="function"?await this.attachmentProvider({projectId:session.projectId,task,run:run||null,operation:"summary"}):null;
    const events=run?await this.store.readRunEvents(session.projectId,run.runId):[];
    return {schemaVersion:"ProjectCenterDetail.v1",project:{projectId:project.projectId,projectSettingsRevision:project.projectSettingsRevision,mapSettings:clone(project.projectMapSettings)},task:{taskId:task.taskId,title:task.title,intent:task.intent,preparation:task.preparation?clone(task.preparation):null,recordStatus:task.recordStatus,waitingOrder:task.waitingOrder,currentTaskGeneration:task.currentTaskGeneration,transferRevision:task.transferRevision,lifecycleRevision:task.lifecycleRevision||0,deletion:task.deletion||null,selectedRunId:task.selectedRunId||null,actions},run:run?{...this.#runDetail(run,events),progress:require("./project-progress").projectProgress(run,events)}:null,...(launchPreview?{launchPreview:clone(launchPreview)}:{}),...(attachments?{attachments:clone(attachments)}:{}),projection:this.#projection([project],tasks,[...runsByTask.values()].flat())};
  }

  async section(sessionId,taskId,section,{runId=null,screen=false,signal}={}) {
    const session=this.#session(sessionId),id=safeId(taskId,"taskId");
    const task=await this.store.readTask(session.projectId,id);
    if(!task)throw centerError(`Project task ${id} does not exist.`,"PROJECT_CENTER_NOT_FOUND");
    signal?.throwIfAborted();
    const selected=runId||task.selectedRunId||task.runIds.at(-1);
    const addressed=screen&&section!=="runs";
    if(addressed&&runId&&!task.runIds.includes(runId))throw centerError("Run does not belong to this task.","PROJECT_CENTER_SCOPE_MISMATCH");
    const stored=addressed&&selected?await this.store.readRunStateReadonly(session.projectId,selected,{signal}):null;
    signal?.throwIfAborted();
    const runs=addressed?(stored?.taskId===id?[stored]:[]):await this.store.listRuns(session.projectId,{taskId:id});
    const run=runId?runs.find(item=>item.runId===runId):runs.find(item=>item.runId===task.selectedRunId)||runs.at(-1);
    if(section==="runs")return {section,runs:runs.map(item=>this.#runSummary(item))};
    if(section==="channels"){const items=this.conversationStore?await this.conversationStore.list(session.projectId,id):[];return {section,runId:run?.runId||null,items};}
    if(section==="documents"){
      if(typeof this.documentProvider!=="function")return {section,runId:run?.runId||null,documentRefs:clone(run?.documentRefs||{}),items:[]};
      const documents=await this.documentProvider({projectId:session.projectId,task,run:run||null,signal});
      signal?.throwIfAborted();
      return {section,runId:run?.runId||null,documentRefs:clone(run?.documentRefs||{}),items:clone(documents||[])};
    }
    if(section==="attachments"){
      if(typeof this.attachmentProvider!=="function")return {section,items:[]};
      return {section,...clone(await this.attachmentProvider({projectId:session.projectId,task,run:run||null,operation:"list"}))};
    }
    if(!run)return {section,runId:null,items:[]};
    if(section==="work")return {section,runId:run.runId,items:Object.values(run.workItems).map(safeWorkItem),activeWorkItemIds:[...run.activeWorkItemIds]};
    if(section==="issues")return {section,runId:run.runId,items:Object.values(run.issues).map(safeIssue)};
    if(section==="events")return {section,runId:run.runId,items:(await this.store.readRunEvents(session.projectId,run.runId)).map(event=>({eventId:event.eventId,type:event.type,workItemId:event.workItemId||null,generation:event.generation,at:event.at}))};
    throw centerError(`Unknown project section ${section}.`);
  }

  async settings(sessionId,taskId=null,{signal}={}){
    const session=this.#session(sessionId),project=await this.store.readProject(session.projectId);if(!project)throw centerError('Project does not exist.','PROJECT_CENTER_NOT_FOUND');
    signal?.throwIfAborted();
    if(!taskId)return projectSettings(project);
    const task=await this.store.readTaskReadonly(session.projectId,safeId(taskId,'taskId'),{signal});if(!task)throw centerError('Task does not exist.','PROJECT_CENTER_NOT_FOUND');
    return task.preparation?this.#taskSettingsProjection(task,project):projectSettings(project);
  }
  #taskSettingsProjection(task,project){return {...projectSettings({...project,...task.preparation.settings,projectSettingsRevision:task.preparation.revision}),settingsScope:'task-preparation',settingsTaskId:task.taskId,projectDefaultsRevision:task.preparation.baseProjectSettingsRevision,settingsLocked:Boolean(task.selectedRunId||task.runIds.length||task.transferRevision)};}
  async #updateTaskSettings(projectId,taskId,update,{beforeCommit}={}){
    return require('./project-task-transfer').withProjectTransferLock(projectId,async()=>{
      const task=await this.store.readTask(projectId,safeId(taskId,'taskId')),project=await this.store.readProject(projectId);
      if(!task?.preparation||task.recordStatus!=='ACTIVE')throw centerError('Task preparation is unavailable.','PROJECT_CENTER_TASK_IN_TRASH');
      if(task.selectedRunId||task.runIds.length||task.transferRevision)throw centerError('Task settings were frozen by execution.','PROJECT_TASK_SETTINGS_FROZEN');
      const current={...project,...task.preparation.settings,projectSettingsRevision:task.preparation.revision};if(!current.savedCustomPolicy||!Object.keys(current.savedCustomPolicy).length)current.savedCustomPolicy=require("./unified-project-settings").processPolicy(current);const changed=await update(current);
      if(changed===current)return this.#taskSettingsProjection(task,project);
      require('./authoritative-records').serializeProjectRecord(changed);
      const next={...task,preparation:{...task.preparation,revision:task.preparation.revision+1,settings:projectSettings(changed)},updatedAt:this.now()};
      await this.store.saveTask(next,{expectedTaskGeneration:task.currentTaskGeneration,expectedLifecycleRevision:task.lifecycleRevision||0,expectedTransferRevision:task.transferRevision,beforeCommit});
      this.#publish(projectId,task.taskId,'TASK_SETTINGS_UPDATED');return this.#taskSettingsProjection(next,project);
    });
  }

  async #saveTaskPrompt(sessionId,taskId,expectedPromptRevision,save,{beforeCommit}={}){
    const session=this.#session(sessionId);if(!this.promptStore)throw centerError('Project prompt storage is unavailable.','PROJECT_CENTER_UNAVAILABLE');let snapshot;
    await this.#updateTaskSettings(session.projectId,taskId,async current=>{
      if(expectedPromptRevision!==current.projectCheckPolicy.promptSelectionRevision)throw centerError('Prompt revision conflict.','PROJECT_CENTER_REVISION_CONFLICT');
      await beforeCommit?.();snapshot=await save(session.projectId);
      return {...current,projectSettingsRevision:current.projectSettingsRevision+1,projectCheckPolicy:{...current.projectCheckPolicy,promptSelectionRevision:snapshot.revision}};
    },{beforeCommit});return snapshot;
  }
  async prompts(sessionId,taskId=null){if(taskId){const session=this.#session(sessionId),settings=await this.settings(sessionId,taskId);if(!this.promptStore)throw centerError('Project prompt storage is unavailable.','PROJECT_CENTER_UNAVAILABLE');const {snapshot}=await this.promptStore.readReadonly(session.projectId,settings.projectCheckPolicy.promptSelectionRevision);if(!snapshot)throw centerError('Original prompt snapshot is unavailable.','PROJECT_PROMPT_SNAPSHOT_MISSING');return snapshot;}const session=this.#session(sessionId),project=await this.store.readProject(session.projectId);if(!this.promptStore)throw centerError("Project prompt storage is unavailable.","PROJECT_CENTER_UNAVAILABLE");return this.promptStore.read(session.projectId,project.projectCheckPolicy.promptSelectionRevision);}

  async savePrompt(sessionId,{expectedPromptRevision,promptId,body,taskId=null}={},options={}){if(taskId)return this.#saveTaskPrompt(sessionId,taskId,expectedPromptRevision,projectId=>this.promptStore.save(projectId,{expectedRevision:expectedPromptRevision,promptId,body,savedOnly:true}),options);const session=this.#session(sessionId);if(!this.promptStore)throw centerError("Project prompt storage is unavailable.","PROJECT_CENTER_UNAVAILABLE");let snapshot;await this.store.updateProjectSettings(session.projectId,async project=>{if(expectedPromptRevision!==project.projectCheckPolicy.promptSelectionRevision)throw centerError("Prompt revision conflict.","PROJECT_CENTER_REVISION_CONFLICT");snapshot=await this.promptStore.save(session.projectId,{expectedRevision:expectedPromptRevision,promptId,body});return {...project,projectSettingsRevision:project.projectSettingsRevision+1,projectCheckPolicy:{...project.projectCheckPolicy,promptSelectionRevision:snapshot.revision},updatedAt:this.now()};});this.#publish(session.projectId,null,"PROMPT_UPDATED");return snapshot;}

  async previewPromptBundle(sessionId,{expectedPromptRevision,bundle,taskId=null}={}){if(taskId){const session=this.#session(sessionId),settings=await this.settings(sessionId,taskId);if(expectedPromptRevision!==settings.projectCheckPolicy.promptSelectionRevision)throw centerError('Prompt revision conflict.','PROJECT_CENTER_REVISION_CONFLICT');return this.promptStore.previewBundle(session.projectId,{revision:expectedPromptRevision,bundle,savedOnly:true});}const session=this.#session(sessionId),project=await this.store.readProject(session.projectId);if(!this.promptStore)throw centerError("Project prompt storage is unavailable.","PROJECT_CENTER_UNAVAILABLE");if(expectedPromptRevision!==project.projectCheckPolicy.promptSelectionRevision)throw centerError("Prompt revision conflict.","PROJECT_CENTER_REVISION_CONFLICT");return this.promptStore.previewBundle(session.projectId,{revision:expectedPromptRevision,bundle});}

  async savePromptBundle(sessionId,{expectedPromptRevision,bundle,taskId=null}={},options={}){if(taskId)return this.#saveTaskPrompt(sessionId,taskId,expectedPromptRevision,projectId=>this.promptStore.saveBundle(projectId,{expectedRevision:expectedPromptRevision,bundle,savedOnly:true}),options);const session=this.#session(sessionId);if(!this.promptStore)throw centerError("Project prompt storage is unavailable.","PROJECT_CENTER_UNAVAILABLE");let snapshot;await this.store.updateProjectSettings(session.projectId,async project=>{if(expectedPromptRevision!==project.projectCheckPolicy.promptSelectionRevision)throw centerError("Prompt revision conflict.","PROJECT_CENTER_REVISION_CONFLICT");snapshot=await this.promptStore.saveBundle(session.projectId,{expectedRevision:expectedPromptRevision,bundle});return {...project,projectSettingsRevision:project.projectSettingsRevision+1,projectCheckPolicy:{...project.projectCheckPolicy,promptSelectionRevision:snapshot.revision},updatedAt:this.now()};});this.#publish(session.projectId,null,"PROMPT_BUNDLE_UPDATED");return snapshot;}

  async stopChannelReply(sessionId,taskId,request={}, {beforeCommit=async()=>{}}={}){
    const session=this.#session(sessionId),id=safeId(taskId,'taskId');
    if(Object.keys(request).some(key=>!['commandId','clientRequestId','channel','expectedTaskRevision','expectedLifecycleRevision'].includes(key))||!['advisor','thinker'].includes(request.channel)||!Number.isSafeInteger(request.expectedTaskRevision)||!Number.isSafeInteger(request.expectedLifecycleRevision))throw centerError('Требуется точный адрес ответа.','TARGET_MISMATCH');
    const commandId=safeId(request.commandId,'commandId'),clientRequestId=safeId(request.clientRequestId,'clientRequestId'),fingerprint='sha256:'+hash([session.projectId,id,commandId,clientRequestId,request.channel,request.expectedTaskRevision,request.expectedLifecycleRevision]),known=await this.conversationStore.replyControlReadonly(session.projectId,id,commandId);
    if(known){if(known.fingerprint!==fingerprint)throw centerError('Команда остановки уже принадлежит другому ответу.','PROJECT_CENTER_COMMAND_CONFLICT');return {...known,replayed:true};}
    const task=await this.store.readTaskReadonly(session.projectId,id),controllers=this.channelControllers.get(`${session.projectId}\0${id}`),matches=[...(controllers||[])].filter(controller=>controller.replyTarget?.clientRequestId===clientRequestId&&controller.replyTarget.channel===request.channel&&controller.replyTarget.taskRevision===request.expectedTaskRevision&&controller.replyTarget.lifecycleRevision===request.expectedLifecycleRevision);
    const assertTarget=async()=>{await beforeCommit();const current=await this.store.readTaskReadonly(session.projectId,id);if(!current||current.recordStatus!=='ACTIVE'||current.transferRevision!==request.expectedTaskRevision||(current.lifecycleRevision||0)!==request.expectedLifecycleRevision||matches.length!==1||!controllers.has(matches[0]))throw centerError('Ответ или задача изменились; другая работа не остановлена.','TARGET_MISMATCH');};
    if(!task)throw centerError('Задача не найдена.','PROJECT_CENTER_NOT_FOUND');await assertTarget();
    const checkpoint=matches[0].replyCheckpoint?clone(matches[0].replyCheckpoint):null,receipt={commandId,clientRequestId,channel:request.channel,fingerprint,state:'REQUESTED',requestedAt:this.now(),checkpoint};const accepted=await this.conversationStore.commitReplyControl(session.projectId,id,receipt,{beforeCommit:assertTarget});if(accepted.replayed)return accepted;
    // Persist intent before signalling; never await the reply under a store or
    // coordinator lock. Only this native controller owns the captured request.
    const controller=matches[0];let proof=null,proofError=null;this.#publish(session.projectId,id,'LOCAL_REPLY_STOP_REQUESTED');
    const interrupt=async()=>{controller.abort('local-reply-stop');return controller.replyCompletion;};
    try{if(checkpoint&&typeof this.replyStopProvider==='function')proof=await this.replyStopProvider({projectId:session.projectId,task,channel:request.channel,checkpoint,interrupt,assertCurrent:async()=>{const current=await this.store.readTaskReadonly(session.projectId,id);if(!current||current.recordStatus!=='ACTIVE'||current.transferRevision!==request.expectedTaskRevision||(current.lifecycleRevision||0)!==request.expectedLifecycleRevision||JSON.stringify(controller.replyCheckpoint)!==JSON.stringify(checkpoint))throw centerError('Native reply changed during stop proof.','TARGET_MISMATCH');}});else await interrupt();}catch(error){proofError=error;controller.abort('local-reply-stop');}
    const outcome=await controller.replyCompletion;
    const stopped=!proofError&&proof?.effectStopped===true&&proof.effectActive===false&&proof.unknown===false;
    const unsent=!checkpoint&&outcome.error?.nativeNotDispatched===true&&outcome.error.nativeEffectUnknown!==true;
    const state=proofError||outcome.error?.nativeEffectUnknown===true?'UNCONFIRMED':outcome.error?(stopped||unsent?'STOPPED':'UNCONFIRMED'):checkpoint?(stopped?'COMPLETED':'UNCONFIRMED'):'COMPLETED';

    const result=await this.conversationStore.commitReplyControl(session.projectId,id,{...receipt,state,settledAt:this.now(),...(proofError||outcome.error?{reasonCode:proofError?.code||outcome.error?.code||'NATIVE_OUTCOME_UNKNOWN'}:{}),...(proof?{proof:clone(proof)}:{})});this.#publish(session.projectId,id,'LOCAL_REPLY_STOP_SETTLED');return result;
  }
  async sendChannelMessage(sessionId,taskId,{channel,message,expectedTaskRevision,expectedRunRevision=null,clientRequestId=null,attachments=[]}={}, {beforeCommit=async()=>{},nativeRunId=null}={}){
    const session=this.#session(sessionId),id=safeId(taskId,"taskId"),task=await this.store.readTask(session.projectId,id);
    await beforeCommit();
    if(!task)throw centerError(`Project task ${id} does not exist.`,"PROJECT_CENTER_NOT_FOUND");
    if(task.recordStatus!=="ACTIVE")throw centerError("Восстановите задачу перед отправкой сообщения.","PROJECT_CENTER_TASK_IN_TRASH");
    if(expectedTaskRevision!==task.transferRevision)throw centerError("Task revision conflict.","PROJECT_CENTER_REVISION_CONFLICT");
    if(!["advisor","thinker"].includes(channel)||!this.conversationStore)throw centerError("Project conversation channel is unavailable.","PROJECT_CENTER_UNAVAILABLE");
    const text=nonEmptyText(message,"message"),requestId=clientRequestId==null?null:safeId(clientRequestId,"clientRequestId");let run=null;
    if(channel==="thinker"){
      if(typeof this.thinkerProvider!=="function")throw centerError("Thinker channel is unavailable.","PROJECT_CENTER_UNAVAILABLE");
      run=await this.store.readRunState(session.projectId,nativeRunId??task.selectedRunId);
      if(!run||run.taskId!==id)throw centerError("Thinker channel requires the selected run.","PROJECT_CENTER_NOT_FOUND");
      if(expectedRunRevision!==run.stateRevision)throw centerError("Run revision conflict.","PROJECT_CENTER_REVISION_CONFLICT");
    }
    const before=await this.conversationStore.list(session.projectId,id),completed=requestId&&before.find(item=>item.channel===channel&&item.role==="assistant"&&item.metadata?.clientRequestId===requestId);
    const previous=requestId&&before.find(item=>item.channel===channel&&item.role==="user"&&item.metadata?.clientRequestId===requestId);
    if(previous&&previous.text!==text||completed&&channel==='thinker'&&completed.metadata?.runId&&completed.metadata.runId!==run.runId)throw centerError('Reply identity was reused with another message or run.','PROJECT_CENTER_COMMAND_CONFLICT');
    if(completed){const response=clone(completed.metadata||{});delete response.clientRequestId;return {channel,response};}
    if(!Array.isArray(attachments))throw centerError("Список прикреплённых файлов некорректен.","PROJECT_CENTER_MATERIAL_INVALID");
    if(attachments.length&&!this.materialProvider)throw centerError("Прикрепление файлов пока недоступно. Сообщение не отправлено.","PROJECT_CENTER_UNAVAILABLE");
    const materials=previous?.metadata?.attachments||(attachments.length?await this.materialProvider({projectId:session.projectId,task,attachments}):[]);
    const assertInstructionOwner=async()=>{await beforeCommit();const current=await this.store.readTaskReadonly(session.projectId,id);if(!current||current.recordStatus!=="ACTIVE"||current.transferRevision!==task.transferRevision||(current.lifecycleRevision||0)!==(task.lifecycleRevision||0)||current.preparation?.revision!==task.preparation?.revision)throw centerError("Channel instruction owner changed before capture.","TARGET_MISMATCH");};
    const channelInstructions=previous?require('./channel-instructions').bindingForMessage(previous,before,{projectId:session.projectId,taskId:id,channel}):this.channelInstructionProvider?await this.channelInstructionProvider({projectId:session.projectId,task,run,channel,history:before,beforeCommit:assertInstructionOwner}):null;
    const savedInstructionBinding=channelInstructions?(before.some(item=>item.role==='user'&&item.channel===channel&&item.metadata?.projectChannelInstructions?.hash===channelInstructions.hash)?{projectChannelInstructionRef:channelInstructions.hash}:{projectChannelInstructions:channelInstructions}):{};
    await this.conversationStore.append(session.projectId,id,{channel,role:"user",text,metadata:{attachments:materials,...savedInstructionBinding},clientRequestId:requestId,beforeCommit:assertInstructionOwner});let response=null;
    const channelKey=`${session.projectId}\0${id}`,controller=new AbortController(),controllers=this.channelControllers.get(channelKey)||new Set();
    if(requestId&&[...controllers].some(item=>item.replyTarget?.clientRequestId===requestId&&item.replyTarget.channel===channel))throw centerError('Этот ответ уже выполняется.','PROJECT_REPLY_BUSY');
    let finishReply,replyError=null;controller.replyTarget={clientRequestId:requestId,channel,taskRevision:task.transferRevision,lifecycleRevision:task.lifecycleRevision||0};controller.replyCompletion=new Promise(resolve=>{finishReply=resolve;});controllers.add(controller);this.channelControllers.set(channelKey,controllers);this.#publish(session.projectId,id,"LOCAL_REPLY_QUEUED",null,{channel,clientRequestId:requestId,sessionId});
    try{
      const current=await this.store.readTask(session.projectId,id);
      if(current?.recordStatus!=="ACTIVE"||(current.lifecycleRevision||0)!==(task.lifecycleRevision||0))throw centerError("Задача остановлена перед ответом.","PROJECT_CENTER_TASK_IN_TRASH");
      const invoke=async()=>{
      if(channel==="advisor"&&this.advisorProvider){run=task.selectedRunId?await this.store.readRunState(session.projectId,task.selectedRunId):null;response=await this.advisorProvider({projectId:session.projectId,task,run,channelInstructions,message:text,history:await this.conversationStore.list(session.projectId,id),signal:controller.signal,onStarted:checkpoint=>{if(!checkpoint?.threadId||!checkpoint.turnId||controller.replyCheckpoint)throw centerError("Native reply checkpoint is not exact.","TARGET_MISMATCH");controller.replyCheckpoint={threadId:checkpoint.threadId,turnId:checkpoint.turnId};}});}
      if(channel==="thinker")response=await this.thinkerProvider({projectId:session.projectId,task,run,channelInstructions,message:text,documentRefs:clone(run.documentRefs),history:await this.conversationStore.list(session.projectId,id),signal:controller.signal,onStarted:checkpoint=>{if(!checkpoint?.threadId||!checkpoint.turnId||controller.replyCheckpoint)throw centerError("Native reply checkpoint is not exact.","TARGET_MISMATCH");controller.replyCheckpoint={threadId:checkpoint.threadId,turnId:checkpoint.turnId};}});
        return response;
      };
      const assertCurrent=async()=>{await beforeCommit();const current=await this.store.readTaskReadonly(session.projectId,id);if(!current||current.recordStatus!=="ACTIVE"||(current.lifecycleRevision||0)!==(task.lifecycleRevision||0)||current.transferRevision!==task.transferRevision)throw centerError("Адрес обсуждения изменился до отправки.","TARGET_MISMATCH");};
      response=this.replyAdmissionProvider?await this.replyAdmissionProvider({projectId:session.projectId,task,channel,clientRequestId:requestId,signal:controller.signal,assertCurrent},invoke):await invoke();
    }catch(error){replyError=error;throw error;}finally{finishReply({error:replyError});controllers.delete(controller);if(!controllers.size)this.channelControllers.delete(channelKey);}
    if(response)await this.store.withActiveTask(session.projectId,id,task.lifecycleRevision||0,()=>this.conversationStore.append(session.projectId,id,{channel,role:"assistant",text:response.message||`${channel} accepted the message (${response.status||"complete"}).`,metadata:response,clientRequestId:requestId}));
    this.#publish(session.projectId,id,channel==="advisor"?"ADVISOR_MESSAGE":"THINKER_MESSAGE");return {channel,response};
  }

  async saveSettings(sessionId,{expectedSettingsRevision,settings}={},{beforeCommit}={}){
    const session=this.#session(sessionId),project=await this.store.readProject(session.projectId);
    if(!project)throw centerError("Project does not exist.","PROJECT_CENTER_NOT_FOUND");
    if(expectedSettingsRevision!==project.projectSettingsRevision)throw centerError(`Project settings revision conflict: expected ${expectedSettingsRevision}, actual ${project.projectSettingsRevision}.`,"PROJECT_CENTER_REVISION_CONFLICT");
    const normalized=normalizeSettings(project,settings),next={...project,...normalized,projectSettingsRevision:project.projectSettingsRevision+1,updatedAt:this.now()};
    await this.store.saveProject(next,{expectedLineageRevision:project.lineageRevision,expectedSettingsRevision:project.projectSettingsRevision,...(beforeCommit!==undefined?{beforeCommit}:{})});
    this.#publish(project.projectId,null,"SETTINGS_UPDATED");return projectSettings(next);
  }

  async patchSettings(sessionId,{changes,expectedSettingsRevision,taskId=null}={},{beforeCommit}={}){
    if(taskId&&(!Number.isSafeInteger(expectedSettingsRevision)||expectedSettingsRevision<1))throw centerError('Task preparation settings require an exact revision.','PROJECT_SETTINGS_REVISION_INVALID');
    if(expectedSettingsRevision!==undefined&&(!Number.isSafeInteger(expectedSettingsRevision)||expectedSettingsRevision<0))throw centerError('Версия настроек проекта некорректна.','PROJECT_SETTINGS_REVISION_INVALID');
    const session=this.#session(sessionId);
    if(!changes||typeof changes!=="object"||Array.isArray(changes))throw centerError("Settings changes are required.");
    const forbidden=new Set(["projectSettingsRevision","projectAutonomyModeRevision","savedCustomPolicy"]);
    if(Object.keys(changes).some(key=>forbidden.has(key)))throw centerError("Settings changes contain a managed field.");
    const update=current=>{
      if(expectedSettingsRevision!==undefined&&current.projectSettingsRevision!==expectedSettingsRevision)throw centerError('Настройки проекта уже изменились. Черновик сохранён; откройте форму заново.','PROJECT_SETTINGS_REVISION_MISMATCH');
      const nested={};
      for(const key of ["specRoleInstructions","projectRoleProfiles","projectMapSettings","projectCheckPolicy"]){
        if(!Object.prototype.hasOwnProperty.call(changes,key))continue;
        const value=changes[key];
        if(!value||typeof value!=="object"||Array.isArray(value))throw centerError(`Invalid ${key} changes.`);
        if(key==="projectRoleProfiles")nested[key]={...current[key],...Object.fromEntries(Object.entries(value).map(([role,fields])=>{
          if(!fields||typeof fields!=="object"||Array.isArray(fields)||!Object.prototype.hasOwnProperty.call(current[key]||{},role))throw centerError("Invalid role profile changes.");
          return [role,{...current[key][role],...fields}];
        }))};
        else if(key==="projectCheckPolicy"){
          if(Object.keys(value).some(field=>!["enabledChecks","screenshotMode","finalCheckScope","finalCheckBehavior","maxCheckSweeps","screenshotInstructions"].includes(field)))throw centerError("Invalid check policy changes.");
          nested[key]={...current[key],...value};
        }else nested[key]={...current[key],...value};
      }
      const requested={...changes,...nested};
      if(Object.prototype.hasOwnProperty.call(requested,"finalCheckChanges")){
        const delta=requested.finalCheckChanges;
        if(!delta||!Array.isArray(delta.add)||!Array.isArray(delta.remove))throw centerError("Invalid final check changes.");
        const values=new Set(current.enabledFinalChecks||[]);for(const item of delta.add)values.add(item);for(const item of delta.remove)values.delete(item);
        requested.enabledFinalChecks=[...values];delete requested.finalCheckChanges;
      }
      const normalized=normalizeSettings(current,requested);
      const candidate={...current,...normalized};
      if(JSON.stringify(projectSettings(candidate))===JSON.stringify(projectSettings(current)))return current;
      return {...candidate,projectSettingsRevision:current.projectSettingsRevision+1,updatedAt:this.now()};
    };
    if(taskId)return this.#updateTaskSettings(session.projectId,taskId,update,{beforeCommit});
    const next=await this.store.updateProjectSettings(session.projectId,update,{beforeCommit});
    this.#publish(session.projectId,null,"SETTINGS_UPDATED");return projectSettings(next);
  }

  async saveDocument(sessionId,taskId,{scope,relativePath,content,expectedRevision}={}){
    const session=this.#session(sessionId),id=safeId(taskId,"taskId"),task=await this.store.readTask(session.projectId,id);
    if(!task)throw centerError(`Project task ${id} does not exist.`,"PROJECT_CENTER_NOT_FOUND");
    if(task.recordStatus!=="ACTIVE")throw centerError("Восстановите задачу перед изменением документов.","PROJECT_CENTER_TASK_IN_TRASH");
    if(typeof this.documentSaveProvider!=="function")throw centerError("Project document editing is unavailable.","PROJECT_CENTER_UNAVAILABLE");
    const writeContext=this.documentWriteContextProvider?await this.documentWriteContextProvider(session.projectId):null;
    const result=await this.store.withActiveTask(session.projectId,id,task.lifecycleRevision||0,current=>this.documentSaveProvider({projectId:session.projectId,task:current,scope,relativePath,content:String(content??""),expectedRevision,writeContext}));
    this.#publish(session.projectId,id,"DOCUMENT_SAVED");return clone(result);
  }

  controlCenterAdapter({base,catalog,resources,queue,admission}){
    const lifecycle=this.lifecycleCenterControl({base,catalog,resources,queue,admission});
    const service=this,actions=new Set(['answer-question','resolve-acceptance','comment-acceptance']),contextKey=value=>JSON.stringify([value.projectId,value.projectUuid,value.sourceRoot,value.workingRoot,value.canvasStoreRoot,value.namespace,value.contextEpoch,value.accessMode,value.accessRevision,value.policyRevision,value.status]),bindingName=request=>request.action==='answer-question'?'questionTarget':'acceptanceTarget',bindingKey=(value,question)=>JSON.stringify((question?['taskRevision','runRevision','questionId','questionRevision']:['taskRevision','runRevision','acceptanceId','candidateRevision']).map(key=>value?.[key]??null));
    const envelope=request=>{
      const question=request.action==='answer-question',q=request[bindingName(request)];
      if(request.ownerType!=='project-workflow'||request.nativeKind!=='workflow-task'||request.taskId!==request.ownerId||!q||Object.keys(q).length!==4||!Number.isSafeInteger(q.taskRevision)||q.taskRevision<0||!Number.isSafeInteger(q.runRevision)||q.runRevision<1)throw centerError('Exact native interaction binding is required.','TARGET_MISMATCH');
      safeId(request.runId,'runId');let type,payload;
      if(question){
        if(!Number.isSafeInteger(q.questionRevision)||q.questionRevision<1)throw centerError('Exact native question revision is required.','TARGET_MISMATCH');safeId(q.questionId,'questionId');
        if(typeof request.answer!=='string'||request.optionId!==undefined&&request.optionId!==null&&typeof request.optionId!=='string')throw centerError('Native answer text and optional choice must be strings.');
        type='ANSWER_QUESTION';payload={questionId:q.questionId,questionRevision:q.questionRevision,answer:nonEmptyText(request.answer,'answer'),...(request.optionId!==undefined?{optionId:request.optionId}:{})};
      }else{
        if(!Number.isSafeInteger(q.candidateRevision)||q.candidateRevision<0)throw centerError('Exact native acceptance candidate is required.','TARGET_MISMATCH');safeId(q.acceptanceId,'acceptanceId');
        if(request.action==='comment-acceptance'){if(typeof request.comment!=='string')throw centerError('Native acceptance comment must be a string.');type='COMMENT_USER_ACCEPTANCE';payload={comment:nonEmptyText(request.comment,'comment')};}
        else{if(!['passed','skipped'].includes(request.decision))throw centerError('Native acceptance decision must be passed or skipped.');type='RESOLVE_USER_ACCEPTANCE';payload={action:request.decision};}
        payload={...payload,acceptanceId:q.acceptanceId,candidateRevision:q.candidateRevision};
      }
      return {commandId:request.commandId,projectId:request.nativeProjectId,projectTaskId:request.taskId,type,expectedTaskRevision:q.taskRevision,expectedRunRevision:q.runRevision,payload:{runId:request.runId,...payload}};
    };
    const find=async request=>{const context=await catalog.resolveReadonly(request.projectId),command=envelope(request);return request.action==='answer-question'?service.answerCommandReceiptReadonly(context,command):service.acceptanceCommandReceiptReadonly(context,command);};
    return {...base,
      detail:async request=>{const value=await base.detail(request),extra=[...(value?.questionTarget?['answer-question']:[]),...(value?.acceptanceTarget?['resolve-acceptance','comment-acceptance']:[]),...lifecycle.actions(value)];return extra.length?{...value,allowedActions:[...new Set([...(value.allowedActions||[]),...extra])]}:value;},
      findCommand:request=>lifecycle.handles(request.action)?lifecycle.find(request):actions.has(request.action)?find(request):base.findCommand?.(request)??null,
      command:async request=>{
        if(lifecycle.handles(request.action))return lifecycle.command(request);
        if(!actions.has(request.action))return base.command(request);
        if(typeof request.assertCurrent!=='function')throw centerError('Captured native host binding is required.','TARGET_MISMATCH');
        const command=envelope(request),known=await find(request);
        if(known)return {commandId:request.commandId,controlReceipt:{commandId:request.commandId,eventId:known.eventId,replayed:true},nativeConfirmation:'committed',result:known};
        if(request.replayOnly)throw centerError('Original native interaction command receipt is unavailable.','PROJECT_CENTER_REVISION_CONFLICT');
        const context=await catalog.resolveReadonly(request.projectId),captured=contextKey(context),current=await base.detail(request),binding=bindingName(request),question=request.action==='answer-question';
        if(current.nativeProjectId!==request.nativeProjectId||current.runId!==request.runId||current.taskId!==request.taskId||current.ownerId!==request.ownerId||current.revision!==(request.expectedNativeRevision??request.expectedRevision)||(current.controlRevision??current.revision)!==request.expectedRevision||!current[binding]||bindingKey(current[binding],question)!==bindingKey(request[binding],question))throw centerError('Native interaction changed before delivery.','STALE_REVISION');
        const beforeCommit=async()=>{
          await request.assertCurrent();const latest=await catalog.resolveReadonly(request.projectId);
          if(contextKey(latest)!==captured||!service.store.paths.layout.ownedProjectIdsReadonly(latest.projectId,{ownerRoot:latest.canvasStoreRoot}).includes(command.projectId))throw centerError('Native interaction owner changed before commit.','TARGET_MISMATCH');
        };
        await beforeCommit();const session=await service.openSession(command.projectId);
        try{const result=await service.command(session.projectCenterSessionId,{...command,projectCenterSessionId:session.projectCenterSessionId},{beforeCommit});return {commandId:request.commandId,controlReceipt:{commandId:request.commandId,replayed:false},nativeConfirmation:'committed',result};}
        finally{service.closeSession(session.projectCenterSessionId);}
      }
    };
  }

  lifecycleCenterControl({base,catalog,resources,queue,admission}){
    const service=this,types={archive:'ARCHIVE_TASK',trash:'DELETE_TASK',restore:'RESTORE_TASK'},fields=['taskRevision','lifecycleRevision','taskGeneration','runRevision','selectedRunId','recordStatus','terminal','runIds'];
    const binding=value=>JSON.stringify(fields.map(key=>value?.[key]??null));
    const contextKey=value=>JSON.stringify([value.projectId,value.projectUuid,value.sourceRoot,value.workingRoot,value.canvasStoreRoot,value.namespace,value.contextEpoch,value.accessMode,value.accessRevision,value.policyRevision,value.status]);
    const idle=value=>{
      const t=value?.lifecycleTarget;
      if(!t||value.parentControlled||value.coverage?.complete!==true||!resources?.snapshot||!queue?.snapshot||!admission?.snapshot)return false;
      const ids=new Set(t.runIds),projects=new Set([value.projectId,value.nativeProjectId]),matches=item=>projects.has(item.projectId)&&((['project-workflow','project-workflow-turn'].includes(item.ownerType)&&ids.has(item.ownerId))||(item.resourceParent?.parentOwnerType==='project-workflow'&&ids.has(item.resourceParent.parentOwnerId)));
      const q=queue.snapshot(),a=admission.snapshot(),r=resources.snapshot();
      if(!Array.isArray(q.jobs)||!Array.isArray(a.requests)||!Array.isArray(r.leases))return false;
      return !q.jobs.some(item=>matches(item)&&(!['completed','cancelled','error'].includes(item.state)||item.resourceLease))&&!a.requests.some(item=>matches(item)&&(['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(item.status)||item.lease))&&!r.leases.some(matches);
    };
    const actions=value=>{
      try{if(!idle(value))return [];const t=value.lifecycleTarget;if(t.selectedRunId!==(value.runId??null))return [];
        return t.recordStatus==='TOMBSTONED'?['restore']:t.recordStatus==='ARCHIVED'?['trash']:t.recordStatus==='ACTIVE'&&t.terminal?['archive','trash']:[];
      }catch{return [];}
    };
    const envelope=request=>{
      const t=request.lifecycleTarget;
      if(!Object.hasOwn(types,request.action)||request.ownerType!=='project-workflow'||request.nativeKind!=='workflow-task'||request.ownerId!==request.taskId||!t||Object.keys(t).length!==fields.length||fields.some(key=>!Object.hasOwn(t,key))||!['taskRevision','lifecycleRevision','taskGeneration'].every(key=>Number.isSafeInteger(t[key])&&t[key]>=0)||!Array.isArray(t.runIds)||t.runIds.length>1000||t.runIds.some(id=>typeof id!=='string')||typeof t.terminal!=='boolean'||!['ACTIVE','ARCHIVED','DELETING','TOMBSTONED'].includes(t.recordStatus)||t.selectedRunId!==(request.runId??null)||!(t.runRevision===null||Number.isSafeInteger(t.runRevision)&&t.runRevision>=1))throw centerError('Exact native lifecycle target is required.','TARGET_MISMATCH');
      safeId(request.nativeProjectId,'nativeProjectId');safeId(request.taskId,'taskId');if(request.runId!==null)safeId(request.runId,'runId');
      return {commandId:request.commandId,projectId:request.nativeProjectId,projectTaskId:request.taskId,type:types[request.action],expectedTaskRevision:t.taskRevision,expectedLifecycleRevision:t.lifecycleRevision,expectedRunRevision:t.runRevision,payload:{runId:request.runId??null,lifecycleBinding:hash(binding(t))}};
    };
    const find=async request=>service.lifecycleCommandReceiptReadonly(await catalog.resolveReadonly(request.projectId),envelope(request));
    return {handles:action=>Object.hasOwn(types,action),actions,find,command:async request=>{
      if(typeof request.assertCurrent!=='function')throw centerError('Captured native host binding is required.','TARGET_MISMATCH');
      const command=envelope(request),known=await find(request);
      if(known){await request.assertCurrent();return {commandId:request.commandId,controlReceipt:{commandId:request.commandId,replayed:true},nativeConfirmation:'committed',result:known};}
      if(request.replayOnly)throw centerError('Original lifecycle receipt is unavailable.','PROJECT_CENTER_REVISION_CONFLICT');
      const context=await catalog.resolveReadonly(request.projectId),captured=contextKey(context),current=await base.detail(request);
      if(current.nativeProjectId!==request.nativeProjectId||current.taskId!==request.taskId||current.ownerId!==request.ownerId||current.runId!==request.runId||current.revision!==(request.expectedNativeRevision??request.expectedRevision)||(current.controlRevision??current.revision)!==request.expectedRevision||binding(current.lifecycleTarget)!==binding(request.lifecycleTarget))throw centerError('Native lifecycle target changed.','STALE_REVISION');
      if(!actions(current).includes(request.action))throw centerError('Native lifecycle action requires terminal, quiescent ownership.','PROJECT_CENTER_TASK_BUSY');
      const beforeCommit=async()=>{
        await request.assertCurrent();const latest=await catalog.resolveReadonly(request.projectId);
        if(contextKey(latest)!==captured||!service.store.paths.layout.ownedProjectIdsReadonly(latest.projectId,{ownerRoot:latest.canvasStoreRoot}).includes(command.projectId))throw centerError('Native lifecycle owner changed.','TARGET_MISMATCH');
        if(!idle(current))throw centerError('Native lifecycle owner acquired active work or a hold.','PROJECT_CENTER_TASK_BUSY');
        await require('../multi-project/bounded-file-read').createNativeReadBudget(1024*1024).run(async()=>{
          for(const runId of current.lifecycleTarget.runIds){
            const run=await service.store.readRunStateReadonly(command.projectId,runId,{maxBytes:128*1024});
            if(!run||run.taskId!==command.projectTaskId||!['STOPPED','COMPLETED'].includes(run.status)||!quiescent([run])||run.executionParent!==undefined)throw centerError('A native run is not terminal and quiescent.','PROJECT_CENTER_TASK_BUSY');
            if(runId===request.runId&&run.stateRevision!==command.expectedRunRevision)throw centerError('Native lifecycle run revision changed.','PROJECT_CENTER_REVISION_CONFLICT');
          }
        });
        // Reads may yield while another native owner acquires a hold or the
        // inspector changes scope. Repeat the captured gate after those awaits.
        await request.assertCurrent();
        if(contextKey(await catalog.resolveReadonly(request.projectId))!==captured)throw centerError('Native lifecycle owner changed during validation.','TARGET_MISMATCH');
        if(!idle(current))throw centerError('Native lifecycle owner acquired work during validation.','PROJECT_CENTER_TASK_BUSY');
      };
      const session=await service.openSession(command.projectId);
      try{const result=await service.command(session.projectCenterSessionId,{...command,projectCenterSessionId:session.projectCenterSessionId},{beforeCommit});return {commandId:request.commandId,controlReceipt:{commandId:request.commandId,replayed:false},nativeConfirmation:'committed',result};}
      finally{service.closeSession(session.projectCenterSessionId);}
    }};
  }

  async lifecycleCommandReceiptReadonly(context,envelope){
    if(!LIFECYCLE_COMMANDS.has(envelope?.type)||!this.store.paths?.layout)throw centerError('Native passive lifecycle receipts are unavailable.','PROJECT_CENTER_UNAVAILABLE');
    const projectId=safeId(envelope.projectId,'projectId'),taskId=safeId(envelope.projectTaskId,'taskId');safeId(envelope.commandId,'commandId');
    if(!this.store.paths.layout.ownedProjectIdsReadonly(context.projectId,{ownerRoot:context.canvasStoreRoot}).includes(projectId))throw centerError('Native lifecycle receipt belongs to another owner.','TARGET_MISMATCH');
    const task=await this.store.readTaskReadonly(projectId,taskId,{maxBytes:128*1024}),receipt=task?.lifecycleCommand;
    if(receipt?.commandId!==envelope.commandId)return null;
    if(receipt.type!==envelope.type||receipt.requestHash!==lifecycleRequestHash(envelope))throw centerError('Lifecycle command subject changed.','PROJECT_CENTER_COMMAND_CONFLICT');
    if(receipt.lifecycleRevision!==(task.lifecycleRevision||0))throw centerError('Lifecycle state advanced after the receipt.','PROJECT_CENTER_REVISION_CONFLICT');
    return {commandId:envelope.commandId,taskId,recordStatus:task.recordStatus,lifecycleRevision:receipt.lifecycleRevision};
  }

  async answerCommandReceiptReadonly(context,envelope){
    if(envelope?.type!=="ANSWER_QUESTION"||typeof this.conversationStore?.findAnswerReadonly!=="function"||!this.store.paths?.layout)throw centerError("Native passive answer receipts are unavailable.","PROJECT_CENTER_UNAVAILABLE");
    const projectId=safeId(envelope.projectId,"projectId"),taskId=safeId(envelope.projectTaskId,"taskId");safeId(envelope.commandId,"commandId");const runId=safeId(envelope.payload?.runId,"runId"),reader=new (require('./project-readonly-context').ProjectWorkflowReadonlyReader)({store:this.store,layout:this.store.paths.layout}),snapshot=await reader.task(context,projectId,taskId,{runId,eventTail:0});
    const result=await this.#replayQuestionAnswer(projectId,taskId,envelope,{state:snapshot.run,readSnapshot:options=>reader.run(context,projectId,runId,{...options,maxJournalBytes:4*1024*1024})});
    return result?{commandId:envelope.commandId,...result}:null;
  }

  async #replayQuestionAnswer(projectId,taskId,envelope,observation=null){
    if(envelope.type!=="ANSWER_QUESTION"||!this.conversationStore)return null;
    const payload=envelope.payload||{},entry=typeof this.conversationStore.findAnswerReadonly==='function'?await this.conversationStore.findAnswerReadonly(projectId,taskId,envelope.commandId):(await this.conversationStore.list(projectId,taskId)).find(value=>value.metadata?.answerCommandId===envelope.commandId);
    if(!entry)return null;
    const metadata=entry.metadata,answer=nonEmptyText(payload.answer,"payload.answer");
    if(entry.text!==answer||metadata.questionId!==payload.questionId||metadata.questionRevision!==payload.questionRevision||(metadata.optionId||null)!==(payload.optionId||null))throw centerError("Answer command was reused with different content.","PROJECT_CENTER_COMMAND_CONFLICT");
    // Legacy messages have no immutable run/revision binding. They can still
    // answer a currently matching question, but cannot authorize a replay.
    if(metadata.runId===undefined)return null;
    if(payload.runId!==undefined&&metadata.runId!==payload.runId||metadata.expectedTaskRevision!==envelope.expectedTaskRevision||metadata.expectedRunRevision!==envelope.expectedRunRevision)throw centerError("Answer command binding changed.","PROJECT_CENTER_COMMAND_CONFLICT");
    if(typeof this.store.readRunStateReadonly!=='function')throw centerError("Passive native answer state is unavailable.","PROJECT_CENTER_UNAVAILABLE");
    const state=observation?observation.state:await this.store.readRunStateReadonly(projectId,metadata.runId);
    if(!state||state.taskId!==taskId)throw centerError("Saved answer run no longer belongs to this task.","PROJECT_CENTER_SCOPE_MISMATCH");
    if(state.stateRevision===metadata.expectedRunRevision)return null;
    if(state.stateRevision<metadata.expectedRunRevision||typeof this.store.readRunSnapshotReadonly!=="function")throw centerError("Saved answer effect requires native reconciliation.","PROJECT_CENTER_REVISION_CONFLICT");
    const options={eventTail:0,eventPage:{offset:metadata.expectedRunRevision,limit:1}},snapshot=observation?await observation.readSnapshot(options):await this.store.readRunSnapshotReadonly(projectId,metadata.runId,options),event=snapshot.events[0];
    if(snapshot.state?.projectId!==projectId||snapshot.state?.taskId!==taskId||snapshot.state?.runId!==metadata.runId||snapshot.coverage?.completeNativeJournal!==true||event?.projectId!==projectId||event.taskId!==taskId||event.runId!==metadata.runId||event.type!=="QUESTION_ANSWERED"||event.expectedStateRevision!==metadata.expectedRunRevision||event.payload?.questionId!==metadata.questionId||event.payloadRef!==`project-conversation/${taskId}/${entry.messageId}`)throw centerError("Saved answer has no matching committed native effect.","PROJECT_CENTER_REVISION_CONFLICT");
    return {transition:"QUESTION_ANSWERED_WORK_REQUEUED",run:this.#runSummary(snapshot.state),eventId:event.eventId,replayed:true};
  }

  async acceptanceCommandReceiptReadonly(context,envelope){
    if(!['RESOLVE_USER_ACCEPTANCE','COMMENT_USER_ACCEPTANCE'].includes(envelope?.type)||typeof this.conversationStore?.findAcceptanceReadonly!=='function'||!this.store.paths?.layout)throw centerError('Native passive acceptance receipts are unavailable.','PROJECT_CENTER_UNAVAILABLE');
    const projectId=safeId(envelope.projectId,'projectId'),taskId=safeId(envelope.projectTaskId,'taskId');safeId(envelope.commandId,'commandId');const runId=safeId(envelope.payload?.runId,'runId'),reader=new (require('./project-readonly-context').ProjectWorkflowReadonlyReader)({store:this.store,layout:this.store.paths.layout}),snapshot=await reader.task(context,projectId,taskId,{runId,eventTail:0});
    const result=await this.#replayUserAcceptance(projectId,taskId,envelope,{state:snapshot.run,readSnapshot:options=>reader.run(context,projectId,runId,{...options,maxJournalBytes:4*1024*1024})});return result?{commandId:envelope.commandId,...result}:null;
  }

  async #replayUserAcceptance(projectId,taskId,envelope,observation=null){
    if(!['RESOLVE_USER_ACCEPTANCE','COMMENT_USER_ACCEPTANCE'].includes(envelope.type)||!this.conversationStore)return null;
    const payload=envelope.payload||{},entry=typeof this.conversationStore.findAcceptanceReadonly==='function'?await this.conversationStore.findAcceptanceReadonly(projectId,taskId,envelope.commandId):(await this.conversationStore.list(projectId,taskId)).find(value=>value.metadata?.acceptanceCommandId===envelope.commandId);
    if(!entry)return null;
    const metadata=entry.metadata,commented=envelope.type==='COMMENT_USER_ACCEPTANCE',action=commented?'commented':payload.action;
    if(metadata.acceptanceId!==payload.acceptanceId||metadata.action!==action||commented&&entry.text!==nonEmptyText(payload.comment,'payload.comment')||payload.candidateRevision!==undefined&&metadata.candidateRevision!==payload.candidateRevision)throw centerError('Acceptance command was reused with different content.','PROJECT_CENTER_COMMAND_CONFLICT');
    if(metadata.runId===undefined)return null;
    if(payload.runId!==undefined&&metadata.runId!==payload.runId||metadata.expectedTaskRevision!==envelope.expectedTaskRevision||metadata.expectedRunRevision!==envelope.expectedRunRevision)throw centerError('Acceptance command binding changed.','PROJECT_CENTER_COMMAND_CONFLICT');
    if(typeof this.store.readRunStateReadonly!=='function')throw centerError('Passive native acceptance state is unavailable.','PROJECT_CENTER_UNAVAILABLE');
    const state=observation?observation.state:await this.store.readRunStateReadonly(projectId,metadata.runId);
    if(!state||state.taskId!==taskId)throw centerError('Saved acceptance run no longer belongs to this task.','PROJECT_CENTER_SCOPE_MISMATCH');
    if(state.stateRevision===metadata.expectedRunRevision)return null;
    if(state.stateRevision<metadata.expectedRunRevision||typeof this.store.readRunSnapshotReadonly!=='function')throw centerError('Saved acceptance effect requires native reconciliation.','PROJECT_CENTER_REVISION_CONFLICT');
    const options={eventTail:0,eventPage:{offset:metadata.expectedRunRevision,limit:1}},snapshot=observation?await observation.readSnapshot(options):await this.store.readRunSnapshotReadonly(projectId,metadata.runId,options),event=snapshot.events[0];
    if(snapshot.state?.projectId!==projectId||snapshot.state?.taskId!==taskId||snapshot.state?.runId!==metadata.runId||snapshot.coverage?.completeNativeJournal!==true||event?.projectId!==projectId||event.taskId!==taskId||event.runId!==metadata.runId||event.type!==(commented?'USER_ACCEPTANCE_COMMENTED':'USER_ACCEPTANCE_RECORDED')||event.expectedStateRevision!==metadata.expectedRunRevision||event.payload?.acceptanceId!==metadata.acceptanceId||event.payload?.acceptanceAction!==metadata.action||event.payloadRef!==`project-conversation/${taskId}/${entry.messageId}`)throw centerError('Saved acceptance has no matching committed native effect.','PROJECT_CENTER_REVISION_CONFLICT');
    return {transition:commented?'USER_ACCEPTANCE_COMMENT_TO_EXECUTOR':event.payload.toStage==='FINAL_CHECKS'?'USER_ACCEPTANCE_COMPLETE':'NEXT_USER_ACCEPTANCE',run:this.#runSummary(snapshot.state),eventId:event.eventId,replayed:true};
  }

  transferCommandReceiptCachedReadonly(sessionId,envelope){
    const session=this.#session(sessionId);
    if(envelope?.type!=='TRANSFER_TO_WORK'||envelope.projectCenterSessionId!==session.sessionId||envelope.projectId!==session.projectId)throw centerError('Transfer receipt session/project mismatch.','PROJECT_CENTER_SCOPE_MISMATCH');
    const known=session.commands.get(safeId(envelope.commandId,'commandId'));
    if(!known)throw centerError('Completed transfer is not retained by this native session.','PROJECT_TRANSFER_RECEIPT_UNAVAILABLE');
    if(known.fingerprint!==hash(envelope))throw centerError('Transfer command was reused with different content.','PROJECT_CENTER_COMMAND_CONFLICT');
    // This is only a historical ACK. Never invoke the transfer provider, create
    // a new run, or select instructions again to replay a terminal IPC command.
    return clone(known.result);
  }

  async command(sessionId,envelope,{beforeCommit}={}) {
    const session=this.#session(sessionId);
    if(!envelope||typeof envelope!=="object"||Array.isArray(envelope))throw centerError("Project command envelope is required.");
    if(beforeCommit!==undefined&&(typeof beforeCommit!=="function"||!["TRANSFER_TO_WORK","RESUME_RUN","SEND_TO_THINKER","ANSWER_QUESTION","RESOLVE_USER_ACCEPTANCE","COMMENT_USER_ACCEPTANCE",...LIFECYCLE_COMMANDS].includes(envelope.type)))throw centerError("An addressed native interaction requires a trusted mutation callback.");
    const allowed=["commandId","projectCenterSessionId","projectId","projectTaskId","type","expectedTaskRevision","expectedLifecycleRevision","expectedRunRevision","payload"];
    if(Object.keys(envelope).some(key=>!allowed.includes(key)))throw centerError("Project command envelope contains an unknown field.");
    const commandId=safeId(envelope.commandId,"commandId"),projectId=safeId(envelope.projectId,"projectId"),taskId=safeId(envelope.projectTaskId,"projectTaskId");
    if(envelope.projectCenterSessionId!==session.sessionId||projectId!==session.projectId)throw centerError("Project command session/project mismatch.","PROJECT_CENTER_SCOPE_MISMATCH");
    if(!COMMANDS.has(envelope.type))throw centerError(`Unknown project command ${envelope.type}.`);
    const fingerprint=hash(envelope),known=session.commands.get(commandId);
    if(known){
      if(known.fingerprint!==fingerprint)throw centerError("commandId was reused with a different payload.","PROJECT_CENTER_COMMAND_CONFLICT");
      if(["DELETE_TASK","RESTORE_TASK"].includes(envelope.type)){
        const current=await this.store.readTask(projectId,taskId);
        if(!current||(current.lifecycleRevision||0)!==known.result.lifecycleRevision)throw centerError("Состояние задачи изменилось после команды.","PROJECT_CENTER_REVISION_CONFLICT");
        return {...clone(known.result),recordStatus:current.recordStatus};
      }
      return clone(known.result);
    }
    const task=await this.store.readTask(projectId,taskId);
    if(!task)throw centerError(`Project task ${taskId} does not exist.`,"PROJECT_CENTER_NOT_FOUND");
    if(LIFECYCLE_COMMANDS.has(envelope.type)&&task.lifecycleCommand?.commandId===commandId){
      const receipt=task.lifecycleCommand;
      if(receipt.type!==envelope.type||receipt.requestHash!==lifecycleRequestHash(envelope))throw centerError("Lifecycle command was reused with a different subject.","PROJECT_CENTER_COMMAND_CONFLICT");
      if(receipt.lifecycleRevision!==(task.lifecycleRevision||0))throw centerError("Lifecycle state advanced after the retained receipt.","PROJECT_CENTER_REVISION_CONFLICT");
      const replay={taskId,recordStatus:task.recordStatus,lifecycleRevision:receipt.lifecycleRevision};
      session.commands.set(commandId,{fingerprint,result:clone(replay)});return replay;
    }
    const answerReplay=await this.#replayQuestionAnswer(projectId,taskId,envelope)||await this.#replayUserAcceptance(projectId,taskId,envelope);
    if(answerReplay){session.commands.set(commandId,{fingerprint,result:clone(answerReplay)});return answerReplay;}
    if(envelope.type==="DELETE_TASK"&&task.deletion?.commandId===commandId&&["DELETING","TOMBSTONED"].includes(task.recordStatus)){
      if(envelope.expectedLifecycleRevision!==(task.lifecycleRevision||0)-1||envelope.expectedTaskRevision!==task.transferRevision)throw centerError("Повтор команды удаления не совпадает с сохранённым состоянием.","PROJECT_CENTER_COMMAND_CONFLICT");
      return {taskId,recordStatus:task.recordStatus,lifecycleRevision:task.lifecycleRevision||0};
    }
    if(envelope.expectedTaskRevision!==task.transferRevision)throw centerError(`Task revision conflict: expected ${envelope.expectedTaskRevision}, actual ${task.transferRevision}.`,"PROJECT_CENTER_REVISION_CONFLICT");
    if((["DELETE_TASK","RESTORE_TASK"].includes(envelope.type)||envelope.type==="ARCHIVE_TASK"&&envelope.expectedLifecycleRevision!==undefined)&&envelope.expectedLifecycleRevision!==(task.lifecycleRevision||0))throw centerError("Состояние задачи изменилось. Обновите карточку.","PROJECT_CENTER_REVISION_CONFLICT");
    if(!["PAUSE_RUN","STOP_RUN","DELETE_TASK","RESTORE_TASK"].includes(envelope.type)&&task.recordStatus!=="ACTIVE")throw centerError("Задача находится в корзине или архиве.","PROJECT_CENTER_TASK_IN_TRASH");
    const payload=envelope.payload&&typeof envelope.payload==="object"&&!Array.isArray(envelope.payload)?envelope.payload:{};
    const humanCommand=['ANSWER_QUESTION','RESOLVE_USER_ACCEPTANCE','COMMENT_USER_ACCEPTANCE'].includes(envelope.type),mutationGuard=humanCommand&&typeof this.store.readTaskReadonly==='function'?async()=>{
      await beforeCommit?.();const latest=await this.store.readTaskReadonly(projectId,taskId);
      if(!latest||latest.recordStatus!=='ACTIVE'||latest.transferRevision!==task.transferRevision||latest.currentTaskGeneration!==task.currentTaskGeneration||(latest.lifecycleRevision||0)!==(task.lifecycleRevision||0))throw centerError('Native task changed before interaction commit.','PROJECT_CENTER_REVISION_CONFLICT');
    }:beforeCommit;
    let result;
    if(["PAUSE_RUN","RESUME_RUN","STOP_RUN","ANSWER_QUESTION","RESOLVE_USER_ACCEPTANCE","COMMENT_USER_ACCEPTANCE"].includes(envelope.type)){
      const runId=safeId(["PAUSE_RUN","RESUME_RUN","STOP_RUN"].includes(envelope.type)?payload.runId:payload.runId||task.selectedRunId,"runId"),runtime=await this.runtimeProvider(projectId);let state=await this.store.readRunState(projectId,runId);
      if(!state||state.taskId!==taskId)throw centerError("Run does not belong to the selected task.","PROJECT_CENTER_SCOPE_MISMATCH");
      if(envelope.expectedRunRevision!==state.stateRevision&&(beforeCommit||!["PAUSE_RUN","STOP_RUN","RESUME_RUN"].includes(envelope.type)))throw centerError(`Run revision conflict: expected ${envelope.expectedRunRevision}, actual ${state.stateRevision}.`,"PROJECT_CENTER_REVISION_CONFLICT");
      if(envelope.type==="RESUME_RUN"&&state.status==="STOPPED")throw centerError("Запуск остановлен старой версией. Откройте историю и сверите уже сделанные изменения перед новым запуском.","PROJECT_CENTER_LEGACY_STOP");
      let command=envelope.type==="PAUSE_RUN"?{type:"HOLD_RUN",action:"PAUSE",source:"USER"}:envelope.type==="RESUME_RUN"?{type:"RESUME"}:envelope.type==="STOP_RUN"?{type:"HOLD_RUN",action:"STOP",source:"USER"}:null;
      if(envelope.type==="ANSWER_QUESTION"){
        if(!state.pendingQuestion||payload.questionId!==state.pendingQuestion.questionId||payload.questionRevision!==state.pendingQuestion.revision)throw centerError("Pending question revision conflict.","PROJECT_CENTER_REVISION_CONFLICT");
        if(!this.conversationStore)throw centerError("Project conversation storage is unavailable.","PROJECT_CENTER_UNAVAILABLE");
        const answer=nonEmptyText(payload.answer,"payload.answer");
        let entry=typeof this.conversationStore.findAnswerReadonly==='function'?await this.conversationStore.findAnswerReadonly(projectId,taskId,commandId):(await this.conversationStore.list(projectId,taskId)).find(item=>item.metadata?.answerCommandId===commandId);
        if(entry&&(entry.text!==answer||entry.metadata.questionId!==payload.questionId||entry.metadata.questionRevision!==payload.questionRevision||(entry.metadata.optionId||null)!==(payload.optionId||null)))throw centerError("Answer command was reused with different content.","PROJECT_CENTER_COMMAND_CONFLICT");
        if(!entry)entry=await this.conversationStore.append(projectId,taskId,{channel:"thinker",role:"user",text:answer,clientRequestId:commandId,...(mutationGuard?{beforeCommit:mutationGuard}:{}),metadata:{answerCommandId:commandId,questionId:payload.questionId,questionRevision:payload.questionRevision,optionId:payload.optionId||null,runId,expectedTaskRevision:envelope.expectedTaskRevision,expectedRunRevision:envelope.expectedRunRevision}});
        command={type:"ANSWER_QUESTION",questionId:payload.questionId,questionRevision:payload.questionRevision,answerRef:`project-conversation/${taskId}/${entry.messageId}`};
      }
      if(envelope.type==="RESOLVE_USER_ACCEPTANCE"){
        if(!state.userAcceptance?.activeAcceptanceId||payload.acceptanceId!==state.userAcceptance.activeAcceptanceId||payload.candidateRevision!==undefined&&payload.candidateRevision!==state.candidateRef?.revision)throw centerError("User acceptance card revision conflict.","PROJECT_CENTER_REVISION_CONFLICT");
        if(!["passed","skipped"].includes(payload.action))throw centerError("User acceptance action must be passed or skipped.");
        if(!this.conversationStore)throw centerError("Project conversation storage is unavailable.","PROJECT_CENTER_UNAVAILABLE");
        let entry=typeof this.conversationStore.findAcceptanceReadonly==='function'?await this.conversationStore.findAcceptanceReadonly(projectId,taskId,commandId):(await this.conversationStore.list(projectId,taskId)).find(item=>item.metadata?.acceptanceCommandId===commandId);
        if(entry&&(entry.metadata.acceptanceId!==payload.acceptanceId||entry.metadata.action!==payload.action||entry.metadata.candidateRevision!==(state.candidateRef?.revision??null)))throw centerError("Acceptance command was reused with different content.","PROJECT_CENTER_COMMAND_CONFLICT");
        if(!entry)entry=await this.conversationStore.append(projectId,taskId,{channel:"thinker",role:"system",text:payload.action==="passed"?"Пользователь подтвердил проверку.":"Пользователь пропустил проверку.",clientRequestId:commandId,...(mutationGuard?{beforeCommit:mutationGuard}:{}),metadata:{acceptanceCommandId:commandId,acceptanceId:payload.acceptanceId,action:payload.action,candidateRevision:state.candidateRef?.revision??null,runId,expectedTaskRevision:envelope.expectedTaskRevision,expectedRunRevision:envelope.expectedRunRevision}});
        command={type:"RESOLVE_USER_ACCEPTANCE",acceptanceId:payload.acceptanceId,action:payload.action,evidenceRef:`project-conversation/${taskId}/${entry.messageId}`};
      }
      if(envelope.type==="COMMENT_USER_ACCEPTANCE"){
        if(!state.userAcceptance?.activeAcceptanceId||payload.acceptanceId!==state.userAcceptance.activeAcceptanceId||payload.candidateRevision!==undefined&&payload.candidateRevision!==state.candidateRef?.revision)throw centerError("User acceptance card revision conflict.","PROJECT_CENTER_REVISION_CONFLICT");
        if(!this.conversationStore)throw centerError("Project conversation storage is unavailable.","PROJECT_CENTER_UNAVAILABLE");
        const comment=nonEmptyText(payload.comment,"payload.comment");let entry=typeof this.conversationStore.findAcceptanceReadonly==='function'?await this.conversationStore.findAcceptanceReadonly(projectId,taskId,commandId):(await this.conversationStore.list(projectId,taskId)).find(item=>item.metadata?.acceptanceCommandId===commandId);
        if(entry&&(entry.text!==comment||entry.metadata.acceptanceId!==payload.acceptanceId||entry.metadata.action!=="commented"||entry.metadata.candidateRevision!==(state.candidateRef?.revision??null)))throw centerError("Acceptance command was reused with different content.","PROJECT_CENTER_COMMAND_CONFLICT");
        if(!entry)entry=await this.conversationStore.append(projectId,taskId,{channel:"thinker",role:"user",text:comment,clientRequestId:commandId,...(mutationGuard?{beforeCommit:mutationGuard}:{}),metadata:{acceptanceCommandId:commandId,acceptanceId:payload.acceptanceId,action:"commented",candidateRevision:state.candidateRef?.revision??null,runId,expectedTaskRevision:envelope.expectedTaskRevision,expectedRunRevision:envelope.expectedRunRevision}});
        command={type:"COMMENT_USER_ACCEPTANCE",acceptanceId:payload.acceptanceId,comment,commentRef:`project-conversation/${taskId}/${entry.messageId}`};
      }
      const controlCommand=["PAUSE_RUN","STOP_RUN","RESUME_RUN"].includes(envelope.type);
      for(let attempt=0;attempt<(controlCommand?5:1);attempt++){
        try{
          if(controlCommand&&this.runLifecycleControl)result=await this.runLifecycleControl({projectId,runId,state,runtime,type:envelope.type,beforeCommit:mutationGuard});
          if(!result&&envelope.type==="RESUME_RUN"&&this.resumeRun)result=await this.resumeRun({projectId,runId,state,runtime,beforeCommit:mutationGuard});
          if(!result&&envelope.type==="RESUME_RUN"&&state.status==="PAUSED"&&state.controlIntent&&typeof this.resumeHeldResult==="function")result=await this.resumeHeldResult({projectId,runId,state,runtime});
          if(!result&&envelope.type==="RESUME_RUN"&&state.status==="NEEDS_ATTENTION"&&!["DISPATCH_FAILED","PLANNER_FAILED","PREPARATION_FAILED","FINAL_CHECK_SWEEP_LIMIT"].includes(state.activeIncident?.kind)){
            if(typeof this.resumeIncident!=="function")throw centerError(`Cannot safely continue ${state.activeIncident?.kind||"this incident"} without a confirmed result.`,"PROJECT_CENTER_RECOVERY_UNCONFIRMED");
            const replayed=await this.resumeIncident({projectId,runId,state,runtime});
            const latest=replayed?.state||await runtime.readRunState(runId);
            if(latest.status==="NEEDS_ATTENTION")throw centerError(`The saved result could not resolve ${latest.activeIncident?.kind||"this incident"}.`,"PROJECT_CENTER_RECOVERY_UNCONFIRMED");
            if(latest.controlIntent?.action!=="PAUSE")result={transition:replayed?.transition||"RECOVERY_RESULT_REPLAYED",state:latest};
            else result=await runtime.applyCommand({runId,expectedStateRevision:latest.stateRevision,command});
          }
          if(!result)result=await runtime.applyCommand({runId,expectedStateRevision:state.stateRevision,command,...(humanCommand?{expectedLifecycleRevision:task.lifecycleRevision||0}:{}),...(mutationGuard?{beforeCommit:mutationGuard}:{})});
          break;
        }catch(error){
          if(beforeCommit||!controlCommand||error?.code!=="PROJECT_STORE_REVISION_CONFLICT"||attempt===4)throw error;
          state=await this.store.readRunState(projectId,runId);
          if(!state||state.taskId!==taskId)throw centerError("Run no longer belongs to the selected task.","PROJECT_CENTER_SCOPE_MISMATCH");
          result=null;
        }
      }
      if(["PAUSE_RUN","STOP_RUN"].includes(envelope.type)&&result.state.interruptRequested)await this.interruptRun?.(projectId,runId);
      result={transition:result.transition,run:this.#runSummary(result.state)};
    }else if(["ARCHIVE_TASK","DELETE_TASK","RESTORE_TASK"].includes(envelope.type)){
      const revision=task.lifecycleRevision||0;
      const lifecycleCommand={commandId,type:envelope.type,requestHash:lifecycleRequestHash(envelope),lifecycleRevision:revision+1};
      const saveLifecycle=next=>this.store.saveTask({...next,lifecycleCommand},{expectedTaskGeneration:task.currentTaskGeneration,expectedLifecycleRevision:revision,expectedTransferRevision:task.transferRevision,...(beforeCommit?{beforeCommit}:{})});
      if(envelope.type==="ARCHIVE_TASK"){
        const runs=await this.store.listRuns(projectId,{taskId});
        if(task.recordStatus!=="ACTIVE"||!quiescent(runs))throw centerError("Архивировать можно только остановленную активную задачу.","PROJECT_CENTER_TASK_BUSY");
        const next={...task,recordStatus:"ARCHIVED",lifecycleRevision:revision+1,updatedAt:this.now()};
        await saveLifecycle(next);result={taskId,recordStatus:next.recordStatus,lifecycleRevision:next.lifecycleRevision};
      }else if(envelope.type==="DELETE_TASK"){
        if(!["ACTIVE","ARCHIVED"].includes(task.recordStatus))throw centerError("Задача уже удаляется или находится в корзине.","PROJECT_CENTER_TASK_IN_TRASH");
        const next={...task,recordStatus:"DELETING",lifecycleRevision:revision+1,deletion:{commandId,priorStatus:task.recordStatus,requestedAt:this.now()},updatedAt:this.now()};
        await saveLifecycle(next);
        result={taskId,recordStatus:"DELETING",lifecycleRevision:next.lifecycleRevision};
        void this.settleDeletion(projectId,taskId).catch(()=>{});
      }else{
        if(task.recordStatus!=="TOMBSTONED")throw centerError("Восстановление доступно после завершения остановки.","PROJECT_CENTER_TASK_BUSY");
        const draftRef=task.deletion?.priorStatus==="ACTIVE"&&this.draftReferenceProvider?await this.draftReferenceProvider(projectId,task):task.currentTaskDraftRef;
        const restored=task.deletion?.priorStatus==="ACTIVE"&&draftRef?"ACTIVE":"ARCHIVED";
        const next={...task,...(draftRef?{currentTaskDraftRef:draftRef}:{}),recordStatus:restored,lifecycleRevision:revision+1,updatedAt:this.now()};
        await saveLifecycle(next);
        result={taskId,recordStatus:restored,lifecycleRevision:next.lifecycleRevision};
      }
    }else if(envelope.type==="REORDER_WAITING"){
      const tasks=await this.store.listTasks(projectId),beforeId=payload.beforeTaskId||null,afterId=payload.afterTaskId||null;
      if(Boolean(beforeId)===Boolean(afterId))throw centerError("REORDER_WAITING requires exactly one relative neighbor.");
      const ordered=tasks.filter(item=>item.recordStatus==="ACTIVE").sort((left,right)=>left.waitingOrder-right.waitingOrder||left.taskId.localeCompare(right.taskId,"en")),index=ordered.findIndex(item=>item.taskId===taskId),neighborIndex=index+(beforeId?-1:1),neighbor=ordered[neighborIndex];
      if(index<0||!neighbor||(beforeId||afterId)!==neighbor.taskId)throw centerError("REORDER_WAITING relative neighbor is stale.","PROJECT_CENTER_REVISION_CONFLICT");
      const [taskRuns,neighborRuns]=await Promise.all([this.store.listRuns(projectId,{taskId}),this.store.listRuns(projectId,{taskId:neighbor.taskId})]);
      if(!reorderable(task,taskRuns)||!reorderable(neighbor,neighborRuns))throw centerError("Only adjacent waiting tasks without an active WorkItem or mutation lease can be reordered.","PROJECT_CENTER_TASK_BUSY");
      const taskRun=selectedRun(task,taskRuns),neighborRun=selectedRun(neighbor,neighborRuns);
      if(envelope.expectedRunRevision!==(taskRun?.stateRevision??null)||payload.expectedNeighborRunRevision!==(neighborRun?.stateRevision??null)||payload.expectedWaitingOrder!==task.waitingOrder||payload.expectedNeighborWaitingOrder!==neighbor.waitingOrder||payload.expectedNeighborTaskRevision!==neighbor.transferRevision)throw centerError("REORDER_WAITING task, run, or neighbor revision is stale.","PROJECT_CENTER_REVISION_CONFLICT");
      const at=this.now(),nextNeighbor={...neighbor,waitingOrder:task.waitingOrder,updatedAt:at},next={...task,waitingOrder:neighbor.waitingOrder,updatedAt:at};
      await this.store.saveTask(nextNeighbor,{expectedTaskGeneration:neighbor.currentTaskGeneration});await this.store.saveTask(next,{expectedTaskGeneration:task.currentTaskGeneration});result={taskId,waitingOrder:next.waitingOrder,neighborTaskId:neighbor.taskId,neighborWaitingOrder:nextNeighbor.waitingOrder};
    }else if(envelope.type==="SEND_TO_THINKER"){
      if(typeof this.thinkerProvider!=="function")throw centerError("Thinker channel is unavailable.","PROJECT_CENTER_UNAVAILABLE");
      const runId=safeId(payload.runId||task.selectedRunId,"runId"),run=await this.store.readRunState(projectId,runId);
      if(!run||run.taskId!==taskId)throw centerError("Run does not belong to the selected task.","PROJECT_CENTER_SCOPE_MISMATCH");
      if(envelope.expectedRunRevision!==run.stateRevision)throw centerError(`Run revision conflict: expected ${envelope.expectedRunRevision}, actual ${run.stateRevision}.`,"PROJECT_CENTER_REVISION_CONFLICT");
      // Both native entry points use the same durable conversation, language
      // binding, retry identity and model-turn admission. The optional run is
      // already validated above and cannot be supplied through send-message.
      result=(await this.sendChannelMessage(sessionId,taskId,{channel:'thinker',message:nonEmptyText(payload.message,"payload.message"),expectedTaskRevision:envelope.expectedTaskRevision,expectedRunRevision:envelope.expectedRunRevision,clientRequestId:commandId},{nativeRunId:runId,beforeCommit})).response;
    }else if(envelope.type==="CREATE_VARIANT"){
      if(typeof this.variantProvider!=="function")throw centerError("Project variants are unavailable.","PROJECT_CENTER_UNAVAILABLE");
      const runId=safeId(payload.runId||task.selectedRunId,"runId"),run=await this.store.readRunState(projectId,runId);
      if(!run||run.taskId!==taskId)throw centerError("Run does not belong to the selected task.","PROJECT_CENTER_SCOPE_MISMATCH");
      if(envelope.expectedRunRevision!==run.stateRevision)throw centerError(`Run revision conflict: expected ${envelope.expectedRunRevision}, actual ${run.stateRevision}.`,"PROJECT_CENTER_REVISION_CONFLICT");
      const actualBaseline=run.candidateRef?.revision??run.baselineRef.revision;
      if(payload.parentBaselineRevision!==actualBaseline)throw centerError(`Variant baseline conflict: expected ${payload.parentBaselineRevision}, actual ${actualBaseline}.`,"PROJECT_CENTER_REVISION_CONFLICT");
      result=await this.variantProvider({projectId,task,run,parentBaselineRevision:actualBaseline,title:payload.title||`${task.title} · вариант`});
    }else if(envelope.type==="MAP_REFRESH"){
      if(typeof this.mapRefreshProvider!=="function")throw centerError("Project map refresh is unavailable.","PROJECT_CENTER_UNAVAILABLE");
      const project=await this.store.readProject(projectId);if(!project.projectMapSettings.enabled)throw centerError("Project map is disabled in project settings.","PROJECT_MAP_DISABLED");
      result=await this.mapRefreshProvider({projectId,taskId,payload});
    }else if(envelope.type==="TRANSFER_TO_WORK"){
      if(typeof this.transferProvider!=="function")throw centerError("Project transfer is unavailable.","PROJECT_CENTER_UNAVAILABLE");
      await mutationGuard?.();
      if(this.promptStore){const settings=await this.settings(sessionId,taskId);await this.promptStore.ensureRecordedForLaunch(projectId,settings.projectCheckPolicy.promptSelectionRevision,{beforeCommit:mutationGuard});}
      result=await this.transferProvider({projectId,taskId,payload,commandId,taskBinding:{revision:task.transferRevision,generation:task.currentTaskGeneration,lifecycleRevision:task.lifecycleRevision||0},...(mutationGuard?{beforeCommit:mutationGuard}:{})});
    }else throw centerError(`${envelope.type} is not available in this build.`,"PROJECT_CENTER_UNAVAILABLE");
    session.commands.set(commandId,{fingerprint,result:clone(result)});this.#publish(projectId,taskId,envelope.type);return result;
  }

  async settleDeletion(projectId,taskId){
    const task=await this.store.readTask(projectId,taskId);
    if(task?.recordStatus!=="DELETING")return task;
    for(const controller of this.channelControllers.get(`${projectId}\0${taskId}`)||[])controller.abort("task-deleted");
    let runtime;
    for(const listed of await this.store.listRuns(projectId,{taskId})){
      let run=await this.store.readRunState(projectId,listed.runId);
      if(!run||["STOPPED","COMPLETED"].includes(run.status))continue;
      if(run.controlIntent?.action!=="STOP"){
        runtime??=await this.runtimeProvider(projectId);
        try{run=(await runtime.applyCommand({runId:run.runId,expectedStateRevision:run.stateRevision,command:{type:"HOLD_RUN",action:"STOP",source:"USER"}})).state;}
        catch(error){if(error?.code==="PROJECT_STORE_REVISION_CONFLICT")continue;throw error;}
      }
      if(run.activeWorkItemIds.length)await this.interruptRun?.(projectId,run.runId);
    }
    const unsettled=(await this.store.listRuns(projectId,{taskId})).some(run=>run.activeWorkItemIds.length||run.mutationLease);
    if(unsettled||this.channelControllers.get(`${projectId}\0${taskId}`)?.size)return this.store.readTask(projectId,taskId);
    const current=await this.store.readTask(projectId,taskId);
    if(current?.recordStatus!=="DELETING")return current;
    const next={...current,recordStatus:"TOMBSTONED",deletion:{...current.deletion,completedAt:this.now()},updatedAt:this.now()};
    await this.store.saveTask(next,{expectedTaskGeneration:current.currentTaskGeneration,expectedLifecycleRevision:current.lifecycleRevision||0});
    this.#publish(projectId,taskId,"DELETE_TASK");return next;
  }

  async reconcileDeletions(projectIds=null){
    const ids=projectIds||(await this.store.listProjects()).map(project=>project.projectId);
    for(const projectId of ids)for(const task of await this.store.listTasks(projectId,{includeTombstoned:true}))if(task.recordStatus==="DELETING")await this.settleDeletion(projectId,task.taskId).catch(()=>{});
  }

  #session(sessionId){const found=this.sessions.get(String(sessionId||""));if(!found)throw centerError("Project Center session is missing or closed.","PROJECT_CENTER_SESSION_INVALID");return found;}
  #runSummary(run){return {control:projectRunControlView(run),runId:run.runId,taskId:run.taskId,route:run.route,stage:run.stage,status:run.status,stateRevision:run.stateRevision,generation:run.generation,baselineRevision:run.baselineRef.revision,candidateRevision:run.candidateRef?.revision??null,activeWorkItemCount:run.activeWorkItemIds.length,waitReason:run.pendingQuestion?"USER":run.userAcceptance?.activeAcceptanceId?"USER_ACCEPTANCE":Object.values(run.workItems).find(item=>item.state==="WAITING")?.waitReason||null,recoveryAvailable:run.status==="NEEDS_ATTENTION"&&run.activeIncident?.kind==="DISPATCH_FAILED"&&run.activeIncident.status==="OPEN"&&run.activeWorkItemIds.length===0&&!run.mutationLease&&Object.values(run.workItems).filter(item=>item.state==="WAITING"&&item.waitReason==="RECOVERY").length===1,controlIntent:run.controlIntent?clone(run.controlIntent):null,resumeRequestedAt:run.resumeRequestedAt||null,incidentKind:run.activeIncident?.status==="OPEN"?run.activeIncident.kind:null,pauseRequested:Boolean(run.pauseRequested),interruptRequested:Boolean(run.interruptRequested),createdAt:run.createdAt,updatedAt:run.updatedAt,mapEligible:run.status==="COMPLETED"};}
  #runDetail(run,events=[]){return {...this.#runSummary(run),documentRefs:clone(run.documentRefs),settings:runSettingsProjection(run.settingsSnapshot),activity:projectRunActivity(run,events),specificationSet:run.specificationSet?{epoch:run.specificationSet.epoch,phase:run.specificationSet.phase,total:Object.keys(run.specificationSet.units).length,accepted:Object.values(run.specificationSet.units).filter(unit=>unit.acceptedRef).length,consistencyEnabled:Boolean(run.settingsSnapshot.specConsistencyEnabled),units:Object.values(run.specificationSet.units).map(unit=>({unitId:unit.unitId,status:unit.acceptedRef?"accepted":unit.draftRef?"checking":"preparing"}))}:null,workItems:Object.values(run.workItems).map(safeWorkItem),issues:Object.values(run.issues).map(safeIssue),pendingQuestion:safePendingQuestion(run.pendingQuestion),userAcceptance:safeUserAcceptance(run.userAcceptance),finalChecks:clone(run.finalChecks),activeIncident:run.activeIncident?clone(run.activeIncident):null,result:run.result?clone(run.result):null};}
  #taskActions(task,tasks,runsByTask){
    const runs=runsByTask.get(task.taskId)||[],ordered=tasks.filter(item=>item.recordStatus==="ACTIVE").sort((left,right)=>left.waitingOrder-right.waitingOrder||left.taskId.localeCompare(right.taskId,"en")),index=ordered.findIndex(item=>item.taskId===task.taskId),canReorder=reorderable(task,runs);
    const neighbor=value=>{const neighborRuns=value?runsByTask.get(value.taskId)||[]:[],run=value?selectedRun(value,neighborRuns):null;return value&&reorderable(value,neighborRuns)?{taskId:value.taskId,taskRevision:value.transferRevision,runRevision:run?.stateRevision??null,waitingOrder:value.waitingOrder}:null;};
    return {canArchive:task.recordStatus==="ACTIVE"&&quiescent(runs),canDelete:["ACTIVE","ARCHIVED"].includes(task.recordStatus),canRestore:task.recordStatus==="TOMBSTONED",reorderBefore:canReorder?neighbor(ordered[index-1]):null,reorderAfter:canReorder?neighbor(ordered[index+1]):null};
  }
  #projection(projects,tasks,runs){
    const generatedAt=this.now(),dates=[...projects,...tasks,...runs].map(item=>Date.parse(item?.updatedAt||item?.createdAt||"")).filter(Number.isFinite),sourceUpdatedAt=dates.length?new Date(Math.max(...dates)).toISOString():generatedAt,lagMs=Math.max(0,Date.parse(generatedAt)-Date.parse(sourceUpdatedAt));
    const revision=`sha256:${hash({projects:projects.map(item=>[item.projectId,item.projectSettingsRevision,item.lineageRevision,item.projectMapState?.operationId,item.projectMapState?.status]),tasks:tasks.map(item=>[item.taskId,item.transferRevision,item.lifecycleRevision||0,item.currentTaskGeneration,item.recordStatus,item.waitingOrder]),runs:runs.map(item=>[item.runId,item.stateRevision,item.status])})}`;
    return {epoch:this.epoch,sequence:this.sequence,revision,sourceUpdatedAt,generatedAt,lagMs,freshness:"fresh"};
  }
  invalidateTransition({state,event}={}){if(!state?.projectId)return null;return this.#publish(state.projectId,state.taskId,event?.type||"RUNTIME_TRANSITION",state.stateRevision);}
  invalidateProject({projectId,taskId=null,reason="PROJECT_CHANGED",revision=null}={}){if(!projectId)return null;return this.#publish(projectId,taskId,reason,revision);}
  #publish(projectId,taskId,reason,revision=null,conversation=null){const event={...(conversation?{conversation:clone(conversation)}:{}),domain:"project",projectId,taskId,epoch:this.epoch,sequence:++this.sequence,revision,invalidatedSections:["overview","detail"],reason,at:this.now()};notifyObservers(this,"changed",event);return event;}
}

module.exports={COMMANDS,ProjectCenterControlPlane};
