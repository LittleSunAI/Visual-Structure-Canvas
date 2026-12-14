"use strict";

const {EventEmitter}=require("events");
const path=require("path");
const crypto=require("crypto");
const {createToolArgumentValidator}=require("./tool-arguments");
const {AtomicRevisionStore}=require("./atomic-revision-store");
const {AdvisorDocumentStore}=require("./document-store");
const {AdvisorWorkingDocumentsService}=require("./working-documents-service");
const {AdvisorQuestionViewService}=require("./question-view-service");
const {contextPolicy}=require("./context-policy");
const {notificationPatch}=require("./record-tools");
const {AdvisorTimelineStore}=require("./timeline-store");
const {AttachedScopeStore}=require("./attached-scope-store");
const {MessageStreamService}=require("../codex/message-stream-service");
const {exportAdvisorTimeline}=require("./export-service");
const {AdvisorActionGateway}=require("./action-gateway");
const {AdvisorNativeToolObserver}=require("./native-tool-observer");
const {AdvisorRetentionService}=require("./retention-service");
const {createLiveSession,liveHistory,LIVE_VOICES,LIVE_TOOLS,liveSessionConfig,LIVE_CAPABILITIES,LIVE_MESSAGE_MAX_BYTES,liveOverviewPage,liveProjectPage,liveDocumentPage}=require("./live-service");
const {validateWakePhrase}=require("./wake-service");
const {LiveFileService}=require("./live-file-service");
const {AdvisorAnalysisService}=require("./analysis-service");
const {AdvisorDirectService}=require("./direct-service");
const {AdvisorIntentStore}=require("./intent-store");
const {AdvisorActivityQueue}=require("./activity-queue");
const {AdvisorMaterialStore}=require("./material-store");
const {toMessage}=require("../codex/thread-history-service");
const {audible,content:notificationContent}=require("../ui/advisor-notifications");

const PROFILE_IDS=new Set(["advice_read_only","attached_projects","full_computer"]);
const instructions=require("./instructions");
const {localizeToolDefinitions}=require("./tool-localization");
const DEVELOPER_CONTRACT=instructions.roleText("principal-codex");

const LEGACY_ADVISOR_DYNAMIC_TOOLS=[{
  type:"namespace",name:"advisor",description:"Актуальные глобальные документы и обзор ассистента Canvas.",tools:[
    {type:"function",name:"read_document",description:"Прочитать один глобальный документ ассистента из app-owned хранилища.",inputSchema:{type:"object",additionalProperties:false,properties:{document:{type:"string",enum:["notes","assignments","observations","questions","memory","permissions","prohibitions"]}},required:["document"]}},
    {type:"function",name:"mutate_document",description:"Атомарно изменить глобальный документ ассистента с обязательной проверкой revision.",inputSchema:{type:"object",additionalProperties:false,properties:{document:{type:"string",enum:["notes","assignments","observations","questions","memory","permissions","prohibitions"]},expectedRevision:{type:"integer",minimum:0},command:{type:"object"}},required:["document","expectedRevision","command"]}},
    {type:"function",name:"read_global_overview",description:"Перечитать текущий агрегированный обзор зарегистрированных проектов; обзор не выдаёт доступ к проектам.",inputSchema:{type:"object",additionalProperties:false,properties:{}}}
    ,{type:"function",name:"find_advisor_chats",description:"Найти рабочие чаты Canvas и поручения Аналитика в открытых проектах.",inputSchema:{type:"object",additionalProperties:false,properties:{projectId:{type:"string"},query:{type:"string"},offset:{type:"integer"}}}}
    ,{type:"function",name:"read_advisor_chat",description:"Прочитать сообщения выбранного чата Canvas без нового хода.",inputSchema:{type:"object",additionalProperties:false,properties:{threadId:{type:"string"},offset:{type:"integer"}},required:["threadId"]}}
    ,{type:"function",name:"start_advisor_analysis",description:"Создать отдельный чат Аналитика Codex для сложного исследования. Не запускает внедрение.",inputSchema:{type:"object",additionalProperties:false,properties:{projectId:{type:["string","null"]},request:{type:"string"}},required:["projectId","request"]}}
    ,{type:"function",name:"send_advisor_analysis_message",description:"Продолжить прежнее поручение Аналитика в том же чате.",inputSchema:{type:"object",additionalProperties:false,properties:{assignmentId:{type:"string"},text:{type:"string"}},required:["assignmentId","text"]}}
    ,{type:"function",name:"read_advisor_analysis",description:"Прочитать свежий статус и результат Аналитика.",inputSchema:{type:"object",additionalProperties:false,properties:{assignmentId:{type:"string"}},required:["assignmentId"]}}
  ]
}];
const ADVISOR_DYNAMIC_TOOLS=[{...LEGACY_ADVISOR_DYNAMIC_TOOLS[0],tools:[
  ...LEGACY_ADVISOR_DYNAMIC_TOOLS[0].tools.filter(tool=>!LIVE_TOOLS.some(item=>item.name===tool.name)),
  ...LIVE_TOOLS.map(({name,description,parameters})=>({type:"function",name,description,inputSchema:parameters}))
]}];
const BRIDGE_TOOLS=require(path.join(require("./manual-root"),"contracts","model-tools.json")).newTools.filter(tool=>["read_canvas_manual","read_canvas_control","control_canvas_execution","set_assistant_policy","set_assistant_request","set_assistant_voice_state","prepare_canvas_work","launch_canvas_work","advance_canvas_work","ack_advisor_attention"].includes(tool.name)).map(tool=>({type:"function",name:tool.name,description:tool.purpose+". References are issued by Canvas, not paths. Read detail before control; follow nextCursor until coverage is complete.",inputSchema:tool.parameters}));
ADVISOR_DYNAMIC_TOOLS[0].tools.push(...BRIDGE_TOOLS);
const validateAdvisorArguments=createToolArgumentValidator(ADVISOR_DYNAMIC_TOOLS[0].tools);
const validateLiveArguments=createToolArgumentValidator([...LIVE_TOOLS,...BRIDGE_TOOLS],{unknownCode:"UNKNOWN_LIVE_TOOL"});

function initialSettings(){return {schemaVersion:1,revision:0,updatedAt:new Date(0).toISOString(),profileId:"attached_projects",profileRevision:0,selfFixEnabled:false,conversationMode:"live",advisorModelId:"gpt-6-luna",advisorReasoningEffort:"high",codexEnabled:false,memoryEnabled:true,proactivityMode:"onDemand",dnd:false,liveVoice:"marin",liveFileScope:"attached_projects",wakePhrase:"",wakePhraseVerified:false,pausePhrase:"советник пауза",liveIdleSeconds:45,liveReadyConfirmation:"chime",liveVolumePercent:100,analystModelId:"gpt-6-luna",analystReasoningEffort:"high",notifications:{speak:{question:true,error:true,completed:true,started:false,stage:false,progress:false,"analysis-result":true},detail:"important",wakePriority:"high",errorAnalysis:"ask"},historyRetention:{mode:"keepUntilDeleted"},overviewExclusions:[]};}
function initialManifest(){return {schemaVersion:1,revision:0,updatedAt:new Date(0).toISOString(),advisorThreadId:null,retiredThreadIds:[],runtimeGeneration:1,conversationEpoch:1};}
function threadIdFrom(result){return String(result?.thread?.id||result?.threadId||result?.id||"").trim()||null;}

const {AdvisorMessageQueue}=require("./message-queue");
class AdvisorRuntime extends EventEmitter{
  constructor({dataRoot,appRoot,connectionService,threadRegistry,permissionPolicyService=null,projectOverview=null,projectCatalog=null,workspaceSnapshot=null,readImplementationMap=null,credentialsService=null,usageStatisticsService=null,acquireModelTurn=null,reconcileModelTurn=null,pendingModelTurns=null,inputWasNotDispatched=null,actionAdmission=null,accountGeneration=()=>0,controlCenter=()=>null,launchAdapters={},clock=Date.now,turnTimeoutMs=600000,backgroundCapacity=()=>false,confirmProjectAction=null,getInstructionLocale=()=>"ru"}={}){
    if(typeof accountGeneration!=="function")throw new TypeError("accountGeneration must be a trusted callback.");
    super();this.dataRoot=path.resolve(dataRoot);this.appRoot=path.resolve(appRoot);this.connectionService=connectionService;this.threadRegistry=threadRegistry;this.permissionPolicyService=permissionPolicyService;this.projectOverview=projectOverview;this.projectCatalog=projectCatalog;this.workspaceSnapshot=workspaceSnapshot;this.readImplementationMap=readImplementationMap;this.clock=clock;this.turnTimeoutMs=turnTimeoutMs;this.usageStatisticsService=usageStatisticsService;this.phase="stopped";this.busy=false;this.stopGeneration=0;this.stream=null;this.initialized=false;this.queue=Promise.resolve();this.profileQueue=Promise.resolve();this.lastError=null;
    this.accountGeneration=accountGeneration;
    this.getInstructionLocale=getInstructionLocale;
    if(confirmProjectAction!==null&&typeof confirmProjectAction!=="function")throw new TypeError("confirmProjectAction must be a trusted backend callback.");
    this.confirmProjectAction=confirmProjectAction;
    if(inputWasNotDispatched!==null&&typeof inputWasNotDispatched!=="function")throw new TypeError("inputWasNotDispatched must be a trusted backend callback.");
    this.inputWasNotDispatched=inputWasNotDispatched;
    // Activation belongs to this application session, never to saved preferences.
    this.availability="off";
    this.canvasBridge=new(require("./canvas-bridge").AdvisorCanvasBridge)(this,{center:controlCenter,launchAdapters});
    this.operatingPolicy=new(require("./operating-policy").AdvisorOperatingPolicy)(this);
    this.conditionalRequests=new(require("./conditional-requests").AdvisorConditionalRequests)(this);
    this.resultPresentation=new(require("./result-presentation").AdvisorResultPresentation)(this);
    this.workPreparation=new(require("./work-preparation").AdvisorWorkPreparation)(this);
    this.workSteps=new(require("./work-steps").AdvisorWorkSteps)(this);
    this.canvasBridge.launchAdapters["project-workflow"]={describe:id=>this.workPreparation.describe(id)};
    this.manifestStore=new AtomicRevisionStore({filePath:path.join(this.dataRoot,"manifest.json"),clock,initialValue:initialManifest});
    this.settingsStore=new AtomicRevisionStore({filePath:path.join(this.dataRoot,"settings.json"),clock,initialValue:initialSettings,validate:value=>PROFILE_IDS.has(value.profileId)});
    this.messages=new AdvisorMessageQueue(this);
    this.textInputsStore=new AtomicRevisionStore({filePath:path.join(this.dataRoot,"text-inputs.json"),clock,initialValue:()=>({schemaVersion:1,revision:0,entries:[]}),validate:value=>Array.isArray(value.entries)});
    this.documents=new AdvisorDocumentStore({root:path.join(this.dataRoot,"documents"),clock});
    this.workingDocuments=new AdvisorWorkingDocumentsService({documents:this.documents,getProjects:()=>this.liveProjectRoots(),getSettings:()=>this.settingsStore.get(),resolveEvidence:(ref,scope)=>this.recordEvidenceExists(ref,scope),clock});
    this.intents=new AdvisorIntentStore({root:path.join(this.dataRoot,"projects")});
    this.activityQueue=new AdvisorActivityQueue({root:path.join(this.dataRoot,"activity"),clock});
    this.materials=new AdvisorMaterialStore({root:path.join(this.dataRoot,"attachments"),clock});
    this.timeline=new AdvisorTimelineStore({root:path.join(this.dataRoot,"timeline"),clock});
    this.audit=new AdvisorTimelineStore({root:path.join(this.dataRoot,"audit"),clock});
    this.scopes=new AttachedScopeStore({filePath:path.join(this.dataRoot,"access","attached-scopes.json"),protectedRoots:[this.dataRoot],clock});
    this.liveFiles=new LiveFileService({getRoots:()=>this.liveProjectRoots(),settingsStore:this.settingsStore});
    this.analysis=new AdvisorAnalysisService({runtime:this});
    this.direct=new AdvisorDirectService({runtime:this});
    this.questionView=new AdvisorQuestionViewService({runtime:this,clock});
    this.backgroundCapacity=backgroundCapacity;
    this.backgroundEvents=new(require("./background-events").AdvisorBackgroundEvents)(this);
    this.notificationPresentation=new(require("./notification-presentation").AdvisorNotificationPresentation)(this);
    this.projectLauncher=null;this.activity=null;this.analyzingIncidentIds=new Set();
    this.actions=projectCatalog?new AdvisorActionGateway({projectCatalog,scopes:this.scopes,settingsStore:this.settingsStore,audit:this.audit,admit:actionAdmission,clock}):null;
    this.nativeToolObserver=new AdvisorNativeToolObserver({audit:this.audit,getThreadId:()=>this.manifestStore.value?.advisorThreadId||null});
    this.retention=new AdvisorRetentionService({timeline:this.timeline,audit:this.audit,clock});
    this.realtime={state:"unavailable",reason:"capability_not_probed",sessionId:null,threadId:null};this.resetPreviews=new Map();this.realtimeWaiter=null;this.boundRealtimeRpc=null;this.realtimeSequence=0;
    if(acquireModelTurn!==null&&typeof acquireModelTurn!=="function")throw new TypeError("acquireModelTurn must be a trusted backend callback.");
    if(reconcileModelTurn!==null&&typeof reconcileModelTurn!=="function")throw new TypeError("reconcileModelTurn must be a trusted backend callback.");
    if(pendingModelTurns!==null&&typeof pendingModelTurns!=="function")throw new TypeError("pendingModelTurns must be a trusted backend callback.");this.pendingModelTurns=pendingModelTurns;this.acquireModelTurn=acquireModelTurn;this.reconcileModelTurn=reconcileModelTurn;this.pendingAdmissionAbort=null;
    this.credentialsService=credentialsService;this.live={state:"unavailable",reason:"not_started",sessionId:null,usageSeconds:0};this.livePending=new Map();this.liveEventIds=new Set();this.liveToolCalls=new Set();this.liveTranscript={user:"",assistant:""};this.liveTranscriptTimers={};this.liveTranscriptIds={};this.liveTranscriptWrites=new Set();this.stateVersion=0;this.liveStartedSessionId=null;this.liveReadyConfirmation="chime";
    this.connectionService.on?.("rpc-ready",rpc=>{this.bindRealtimeRpc(rpc);if(this.initialized)void this.messages.resumeRestartHold().catch(()=>{});});
  }
  async initialize(){
    if(this.initialized)return this.publicState();this.phase="initializing";
    await Promise.all([this.manifestStore.load(),this.settingsStore.load(),this.documents.initialize(),this.timeline.initialize(),this.audit.initialize(),this.scopes.initialize(),this.activityQueue.initialize()]);await this.analysis.initialize();await this.direct.initialize();await this.messages.initialize();await this.notificationPresentation.initialize();await this.retention.apply(await this.settingsStore.get());
    this.initialized=true;this.phase="textReady";this.publish();return this.publicState();
  }
  async ensureInitialized(){if(!this.initialized)await this.initialize();}
  async overview(){return this.liveOverview();}
  async publicState(){
    const current={stateVersion:++this.stateVersion,availability:this.availability,accountGeneration:this.accountGeneration(),phase:this.phase,busy:this.busy,activeInputId:this.currentInputId||null,lastError:this.lastError,realtime:{...this.realtime},live:{...this.live}};
    if(!this.initialized)return {...current,threadId:null};
    // The queue is acknowledged only after the history event is durable. Read it first.
    const messageQueue=await this.messages.list();
    const [manifest,settings,scopes,timeline,documents,overview,activityInbox]=await Promise.all([this.manifestStore.get(),this.settingsStore.get(),this.scopes.list(),this.timeline.list({limit:200}),this.documents.list(),this.overview(),this.readActivityInbox({limit:20})]);
    const focusEntry=documents.assignments?.entries?.find(item=>item.id===documents.assignments.currentFocus&&item.kind==="work-item"),focusProject=focusEntry?.projectId?overview.projects.find(item=>item.projectId===focusEntry.projectId):null,visibleFocus=focusEntry&&(!focusEntry.projectId||focusProject)?{workItemId:focusEntry.id,projectId:focusEntry.projectId||null,projectName:focusProject?.name||null,title:focusEntry.title}:null;
    const ownsAutonomousQuestion=item=>item.type==="question"&&documents.assignments.entries.some(entry=>entry.id===item.workItemId&&(entry.acceptedLaunch||entry.launchPassport)?.questionMode==="advisor_answers"||entry.id===item.assignmentId&&entry.mode==="direct"&&entry.questionMode==="advisor_answers");
    const notificationInbox=await this.activityQueue.list({limit:20,projectIds:(await this.liveProjectRoots()).map(root=>root.projectId),eligible:item=>!ownsAutonomousQuestion(item)&&!item.notificationDeliveredAt&&!item.notificationAttempt&&audible(item,settings)});
    const activeLive=["connecting","active","closing"].includes(this.live.state);
    const liveContext=this.contextPackage(settings,documents,overview,visibleFocus||{},activeLive?this.liveInstructionSet??null:manifest.advisorInstructionSet??null);
    const questionView=await this.questionView.list({limit:200});
    const materials=await this.materials.list(),presentedTimeline=this.chatTransfer?{...timeline,events:timeline.events.map(event=>this.chatTransfer.presentMessageReadonly(event))}:timeline;
    const usage=this.latestTextUsage;
    const textUsage=usage?.threadId===manifest.advisorThreadId&&usage?.conversationEpoch===manifest.conversationEpoch&&
      usage?.accountGeneration===current.accountGeneration?usage:null;
    return {schemaVersion:1,questionView,messageQueue,conversationArchives:manifest.archives||[],materials,notificationInbox,...current,liveContext,threadId:manifest.advisorThreadId,conversationEpoch:manifest.conversationEpoch,textUsage,settings,scopes,timeline:presentedTimeline,documents,overview,activityInbox,currentFocus:visibleFocus,actions:this.actions?.state()||{running:[]}};
  }
  publish(){
    void this.notificationPresentation.schedule().catch(error=>{if(error.code!=="ADVISOR_EVENT_STALE")this.emit("delivery-error",{code:error.code||"ADVISOR_NOTIFICATION_FAILED",message:error.message});});
    void this.dispatchCodexEvents().catch(()=>{});
    this.publicState().then(state=>this.emit("state",state)).catch(()=>{});
  }
  async setAvailability({state,assertCurrent}={}){
    if(!["off","sleep","active"].includes(state))throw Object.assign(Error("Неизвестное состояние Ассистента."),{code:"ADVISOR_AVAILABILITY_INVALID"});
    await this.ensureInitialized();assertCurrent?.();if(state==='off')this.liveStartGeneration=(this.liveStartGeneration||0)+1;if(this.availability===state)return {availability:state};
    const enabling=this.availability==="off"&&state!=="off";
    this.availability=state;
    if(state==="off"){this.stopGeneration++;this.pendingAdmissionAbort?.abort("assistant-off");this.backgroundEvents.active?.controller.abort("assistant-off");}
    this.publish();
    if(enabling){
      this.eventFailures?.clear();
      this.conditionalRequests.nativeDirty=true;
      void this.conditionalRequests.tick().then(()=>{if(this.availability!=="off")this.publish();}).catch(error=>{this.lastError={code:error.code||"ADVISOR_RESTORE_FAILED",message:error.message};this.publish();});
      void this.messages.resumeRestartHold().then(async()=>{if(this.availability==="off")return;const queue=await this.messages.list();for(const key of new Set(queue.entries.map(item=>this.messages.key(item))))void this.messages.drain(key).catch(()=>{});}).catch(error=>{this.lastError={code:error.code||"ADVISOR_QUEUE_RESTORE_FAILED",message:error.message};this.publish();});
    }
    return {availability:state};
  }
  async dispatchCodexEvents(){
    if(!this.initialized||this.availability==="off"||this.conversationChanging||this.resetting||this.dispatchingEvents||!this.backgroundCapacity())return;
    this.dispatchingEvents=true;this.eventFailures||=new Set();
    let attempted=false;
    try{
      const settings=await this.settingsStore.get(),roots=await this.liveProjectRoots(),entries=(await this.documents.get("assignments")).entries;
      const autonomous=item=>item.type==="question"&&entries.some(entry=>entry.id===item.workItemId&&(entry.acceptedLaunch||entry.launchPassport)?.questionMode==="advisor_answers"||entry.id===item.assignmentId&&entry.mode==="direct"&&entry.questionMode==="advisor_answers");
      const eligible=item=>item.delivery!=="resolved"&&!this.eventFailures.has(item.sourceId)&&item.processing?.state!=="handled"&&
        (autonomous(item)||settings.proactivityMode!=="onDemand"&&audible(item,settings)&&item.type==="analysis-result"&&item.presentation&&!item.presentation.historical);
      const page=await this.activityQueue.list({projectIds:roots.map(root=>root.projectId),limit:1,includeDelivered:true,eligible}),item=page.items[0];
      if(!item)return;
      const queue=await this.messages.list();
      if(!this.busy&&queue.entries.some(entry=>entry.role==="advisor"&&entry.state==="pending"))return;
      if(!await this.conditionalRequests.eventCurrent(item)){await this.activityQueue.resolve(item.sourceId);return;}
      attempted=true;
      const handled=await this.backgroundEvents.process(item,{autonomous:autonomous(item)});
      if(!handled)this.eventFailures.add(item.sourceId);
    }finally{
      this.dispatchingEvents=false;
      if(attempted)setImmediate(()=>this.publish());
    }
  }
  policy(settings,scopes){
    // The coordinator reads and delegates. Writable profiles belong to the
    // addressed native workers; raw writes here would bypass their admission.
    return {approvalPolicy:"never",threadSandbox:"read-only",sandboxPolicy:{type:"readOnly",networkAccess:true},cwd:this.dataRoot};
  }
  async ensureThread(){
    await this.ensureInitialized();let manifest=await this.manifestStore.get();if(manifest.advisorThreadId)return manifest.advisorThreadId;
    const instructionSet=this.captureAdvisorInstructions();
    await this.connectionService.ensureAuthenticated();const settings=await this.settingsStore.get(),scopes=await this.scopes.list(),policy=this.policy(settings,scopes),rpc=this.connectionService.getRpc();
    this.bindRealtimeRpc(rpc);const result=await rpc.request("thread/start",{approvalPolicy:policy.approvalPolicy,ephemeral:false,developerInstructions:"",dynamicTools:localizeToolDefinitions(ADVISOR_DYNAMIC_TOOLS,"principal",instructionSet),sandbox:policy.threadSandbox,cwd:policy.cwd,model:settings.advisorModelId||"gpt-6-luna",runtimeWorkspaceRoots:policy.sandboxPolicy?.writableRoots||[policy.cwd]});
    const threadId=threadIdFrom(result);if(!threadId)throw Object.assign(new Error("App Server did not return an advisor thread ID."),{code:"ADVISOR_THREAD_START_FAILED"});
    manifest=await this.manifestStore.update(manifest.revision,current=>({...current,advisorThreadId:threadId,advisorInstructionSet:instructionSet}));await this.threadRegistry.register(null,threadId,{makeActive:true});
    await rpc.request("thread/name/set",{threadId,name:"Глобальный Ассистент Canvas"}).catch(()=>{});return threadId;
  }
  captureAdvisorInstructions(){
    return instructions.conversationInstructions.capture(this.getInstructionLocale());
  }
  contextPackage(settings,documents,overview,address={},instructionSet=this.manifestStore.value?.advisorInstructionSet??null){
    const effective=this.userRulesService?.resolve({projectId:address.projectId||null,instrument:"assistant",role:address.role||"advisor"},{nativeDocuments:documents,workItemId:address.workItemId||null});
    const value=contextPolicy({settings,documents,instructionSet,projectId:address.projectId||null,workItemId:address.workItemId||null,role:address.role||"advisor",openProjectIds:(overview.projects||[]).filter(p=>p.included!==false).map(p=>p.projectId),effectiveRules:effective?effective.entries.map(e=>({id:e.id,text:e.text,scope:e.target,type:"rule"})):null});
    if(effective)value.userRulesDelivery={hash:effective.hash,target:effective.target,entries:effective.entries.map(({id,revision})=>({id,revision}))};
    const backend=instructions.roleText("principal-live-backend",{instructionSet}),backendModel=settings.advisorModelId||"gpt-6-luna",backendEffort=settings.advisorReasoningEffort||"high",token=crypto.createHash("sha256").update(JSON.stringify({frontend:value.frontend,backend,backendModel,backendEffort,packed:value.packed})).digest("hex");return {...value,backend,backendModel,backendEffort,token};
  }
  async readContext(address={},instructionSet){
    const scope=await this.workingDocuments.scope(address.workItemId?{kind:"work-item",...address}:address.projectId?{kind:"project",...address}:{});
    const context=this.contextPackage(await this.settingsStore.get(),await this.documents.list(),await this.overview(),{...address,...scope},instructionSet);const voice=await this.voiceController?.identity();if(voice)context.packed={...context.packed,assistantVoice:voice};return context;
  }
  startupContext(settings,documents,overview,address={}){
    // The stable role is delivered exactly once through inject_items. Config
    // replacement on resume must not add a second copy to each model request.
    return "";
  }
  async deliverCodexContext(rpc,threadId,settings,documents,overview,address={}, {assertCurrent:validate=()=>{}}={}){
    validate();
    const manifest=await this.manifestStore.get(),accountGeneration=this.accountGeneration(),conversationEpoch=manifest.conversationEpoch,contextGeneration=Number(manifest.contextGeneration||0);
    const identity={threadId,accountGeneration,conversationEpoch,contextGeneration,instructionVersion:instructions.version};
    const instructionSet=manifest.advisorInstructionSet??null,part=instructions.conversationInstructions.render(instructionSet);
    const contract=instructions.roleText("principal-codex",{instructionSet}),prior=manifest.advisorContextDelivery||{},baseHash=instructions.hash(contract),context=this.contextPackage(settings,documents,overview,address);
    const recentEvents=(await this.activityQueue.store.get()).items.filter(item=>item.presentation?.epoch===conversationEpoch).slice(-8).map(item=>({sourceId:item.sourceId,type:item.type,projectId:item.projectId,taskId:item.taskId,runId:item.runId,at:item.at,text:item.type==="reminder"?item.text:require("./event-delivery").eventSummary(item)}));
    const data={...instructions.contextData(context),assistantVoice:await this.voiceController?.identity()||null,recentEvents,settings:{profileId:settings.profileId,proactivityMode:settings.proactivityMode,dnd:settings.dnd},projects:(overview.projects||[]).filter(p=>p.included!==false).map(p=>({projectId:p.projectId,name:p.name}))};
    const text=part("snapshot")+"\n"+JSON.stringify(data),contextHash=instructions.hash(text);
    const same=Object.entries(identity).every(([key,value])=>prior[key]===value),items=[];
    if(!same||prior.baseHash!==baseHash)items.push({type:"message",role:"developer",content:[{type:"input_text",text:contract}]});
    if(!same||prior.contextHash!==contextHash)items.push({type:"message",role:"assistant",content:[{type:"output_text",text}]});
    if(!items.length)return prior;
    validate();await rpc.request("thread/inject_items",{threadId,items});
    const assertCurrent=()=>{const current=this.manifestStore.value;if(this.accountGeneration()!==accountGeneration||current.advisorThreadId!==threadId||current.conversationEpoch!==conversationEpoch||Number(current.contextGeneration||0)!==contextGeneration)throw Object.assign(Error("Контекст доставки изменился"),{code:"ADVISOR_CONTEXT_STALE"});};
    validate();assertCurrent();await this.manifestStore.update(null,current=>{validate();assertCurrent();current.advisorContextDelivery={...identity,baseHash,contextHash,appliedAt:new Date(this.clock()).toISOString()};return current;},{assertCurrent:()=>{validate();assertCurrent();}});
    return this.manifestStore.value.advisorContextDelivery;
  }
  invalidateInstructionContext(){
    // Publish the wait synchronously: the next tool request can arrive before
    // the atomic manifest write finishes processing a compaction notification.
    this.instructionInvalidationSerial=Number(this.instructionInvalidationSerial||0)+1;
    const pending=(this.instructionContextInvalidation||Promise.resolve()).catch(()=>{}).then(()=>this.manifestStore.update(null,current=>{current.contextGeneration=Number(current.contextGeneration||0)+1;delete current.advisorContextDelivery;return current;}));
    this.instructionContextInvalidation=pending;this.instructionContextInvalidationError=null;
    void pending.catch(error=>{if(this.instructionContextInvalidation===pending)this.instructionContextInvalidationError=error;});return pending;
  }
  async restoreActiveCodexContext(rpc,stream,assertCurrent){
    if(this.instructionContextInvalidationError)this.invalidateInstructionContext();
    let invalidation;do{invalidation=this.instructionContextInvalidation;await invalidation;}while(invalidation!==this.instructionContextInvalidation);assertCurrent();
    const manifest=this.manifestStore.value,delivered=manifest.advisorContextDelivery;
    if(delivered?.threadId===manifest.advisorThreadId&&delivered.contextGeneration===Number(manifest.contextGeneration||0)&&delivered.instructionVersion===instructions.version)return;
    if(stream.advisorContextRefresh){await stream.advisorContextRefresh;assertCurrent();return;}
    const serial=this.instructionInvalidationSerial||0,guard=()=>{assertCurrent();if((this.instructionInvalidationSerial||0)!==serial)throw Object.assign(Error("Контекст снова изменился во время восстановления."),{code:"ADVISOR_CONTEXT_STALE"});};
    const refresh=(async()=>{const [settings,documents,overview]=await Promise.all([this.settingsStore.get(),this.documents.list(),this.overview()]);guard();await this.deliverCodexContext(rpc,stream.advisorFrame.threadId,settings,documents,overview,stream.advisorFrame.contextAddress||{},{assertCurrent:guard});guard();stream.contextCompacted=false;})();
    stream.advisorContextRefresh=refresh;
    try{await refresh;}finally{if(stream.advisorContextRefresh===refresh)delete stream.advisorContextRefresh;}
  }
  async reconcileNativeAttention(){
    if(!this.canvasBridge.centerFor())return {unavailable:true};
    const frame=await this.canvasBridge.frame(),records=[];
    for(const project of frame.projects){const session=await this.canvasBridge.session(project.projectId,frame),snapshot=await session.center.overview(session.id);for(const row of snapshot.aggregate.breakdown)if(row.ownerType!=="project-workflow"&&!await this.conditionalRequests.coversNativeAttention(row))records.push(row);}
    await this.canvasBridge.assertFrame(frame);const result=await this.activityQueue.observeNative(records,{projectIds:frame.projects.map(p=>p.projectId)});if(result.inserted)this.publish();return result;
  }
  async sendText({clientMessageId,text,contextRefs=[],eventSourceId=null,projectId=null,queueKey=null,queuedAt=null,capturedSettingsBasis=null,capturedTransferCommandId=null,capturedEpoch=null,capturedAccountGeneration=null}={}){
    if(eventSourceId)projectId=null;
    const requestText=String(text||"").trim();if(!requestText||requestText.length>100000)throw Object.assign(new Error("Введите сообщение короче 100 000 символов."),{code:"INVALID_MESSAGE"});
    const inputId=String(clientMessageId||crypto.randomUUID()),digest=crypto.createHash("sha256").update(projectId?`${projectId}\0${requestText}`:requestText).digest("hex");
    if(!eventSourceId)this.eventFailures?.clear();
    // Internal queue callers only need the durable outcome. The full view is
    // already published separately and must not delay the next queued turn.
    const result=()=>queueKey||eventSourceId?{completed:true}:this.publicState();
    const operation=this.queue.catch(()=>{}).then(async()=>{
      await this.ensureInitialized();if((queueKey||eventSourceId)&&this.availability==="off")throw Object.assign(Error("Ассистент выключен; сообщение сохранено."),{code:"ADVISOR_DISABLED",nativeNotDispatched:true});if(capturedSettingsBasis&&(this.realtime.state==='active'||['active','connecting'].includes(this.live.state)))throw Object.assign(Error('Постоянный голосовой режим включён; переданное поручение сохранено без запуска.'),{code:'ADVISOR_TRANSFER_TARGET_CHANGED'});if(this.realtime.state==="active")return this.appendRealtimeText({clientMessageId,text:requestText});if(this.busy||this.conversationChanging||this.resetting)throw Object.assign(new Error("Ассистент уже отвечает или меняет разговор."),{code:"ADVISOR_BUSY"});this.busy=true;this.currentInputId=inputId;this.uncertainToolCalls=new Set();this.lastError=null;this.publish();
      const stopGeneration=this.stopGeneration,accountGeneration=this.accountGeneration(),conversationEpoch=this.manifestStore.value.conversationEpoch,settleQueueKey=queueKey||`advisor:${conversationEpoch}`,publicMessageWrites=[];let stream=null,onNotification=null,userEvent=null,turnAdmission=null,turnFailure=null,receipt=null,dispatchCalled=false,transcript=null,statisticsPromise=null;const admissionAbort=new AbortController();this.pendingAdmissionAbort=admissionAbort;
      try{
        if(queueKey&&(await this.messages.list()).paused[queueKey])throw Object.assign(new Error("Очередь остановлена."),{code:"turn_interrupted"});
        const prior=(await this.textInputsStore.get()).entries.find(entry=>entry.id===inputId);
        if(prior&&prior.digest!==digest)throw Object.assign(new Error("Адрес сообщения уже принадлежит другому тексту."),{code:"ADVISOR_INPUT_CONFLICT"});
        if(prior?.state==="completed"){await this.reconcileModelTurn?.({projectId:prior.admissionProjectId||prior.projectId||"global-advisor",ownerType:"auxiliary",ownerId:`advisor:${inputId}`,commandId:prior.admissionCommandId,threadId:prior.threadId,turnId:prior.turnId,status:"completed"});return result();}
        if(prior?.startRequested){
          await this.connectionService.ensureAuthenticated();const response=await this.connectionService.getRpc().request("thread/read",{threadId:prior.threadId,includeTurns:true}),turn=response.thread?.id===prior.threadId&&prior.turnId?response.thread.turns?.find(value=>value.id===prior.turnId):null;
          if(["completed","interrupted","failed"].includes(turn?.status))await this.reconcileModelTurn?.({projectId:prior.admissionProjectId||prior.projectId||"global-advisor",ownerType:"auxiliary",ownerId:`advisor:${inputId}`,commandId:prior.admissionCommandId,threadId:prior.threadId,turnId:prior.turnId,status:turn.status});
          if(turn?.status==="completed"){
            const restoredTranscript=new(require("./codex-transcript").AdvisorCodexTranscript)(prior.threadId,inputId);
            await restoredTranscript.persist(this.timeline,{turnId:prior.turnId,items:(turn.items||[]).filter(item=>item.type==="agentMessage")});await this.saveTextInput({...prior,state:"completed"});return result();
          }
          if(["interrupted","failed"].includes(turn?.status)){await this.saveTextInput({...prior,state:turn.status});throw Object.assign(new Error("Предыдущий ход завершён с остановкой или ошибкой. Этот адрес не отправляется повторно."),{code:"ADVISOR_INPUT_TERMINATED",nativeTerminalConfirmed:true});}
          throw Object.assign(new Error("Предыдущая отправка ещё выполняется или не подтверждена. Она не отправлена повторно."),{code:"ADVISOR_INPUT_UNCONFIRMED",nativeEffectUnknown:true,nativeThreadId:prior.threadId,nativeTurnId:prior.turnId});
        }
        const transferItem=capturedTransferCommandId?{transferCommandId:capturedTransferCommandId,id:inputId,text:requestText,projectId,epoch:capturedEpoch,settingsBasis:capturedSettingsBasis}:null;let transferPresentation=null;if(transferItem){try{transferPresentation=await this.chatTransfer?.messageReadonly(transferItem);if(!transferPresentation)throw Object.assign(Error('Приём материалов ещё не завершён.'),{code:'ADVISOR_TRANSFER_UNCONFIRMED'});}catch(error){error.nativeDispatchNotStarted=true;throw error;}}
        if(capturedEpoch!==null&&(await this.manifestStore.get()).conversationEpoch!==capturedEpoch||capturedAccountGeneration!==null&&this.accountGeneration()!==capturedAccountGeneration)throw Object.assign(Error("Разговор очереди изменился."),{code:"ADVISOR_QUEUE_ADDRESS_CHANGED"});
        const settings=await this.settingsStore.get(),scopes=await this.scopes.list(),documents=await this.documents.list(),overview=await this.overview(),policy=this.policy(settings,scopes);
        const sourceEvent=eventSourceId?await this.activityQueue.find(eventSourceId):null;
        if(sourceEvent&&!await this.conditionalRequests.eventCurrent(sourceEvent))throw Object.assign(Error("Просьба события отменена или изменена"),{code:"ADVISOR_EVENT_STALE"});
        if(eventSourceId&&!sourceEvent)throw Object.assign(Error("Источник события не найден"),{code:"ADVISOR_EVENT_MISSING"});
        if(sourceEvent?.projectId){await this.analysis.project(sourceEvent.projectId);projectId=sourceEvent.projectId;}
        if(capturedSettingsBasis&&require('./settings-basis')(settings,scopes)!==capturedSettingsBasis)throw Object.assign(Error('Настройки Ассистента изменились до запуска переданного поручения.'),{code:'ADVISOR_TRANSFER_SETTINGS_CHANGED'});
        await require('./reconcile-dormant-turns').reconcileDormantTurns(this);
        try{turnAdmission=await this.acquireModelTurn?.({ownerId:`advisor:${inputId}`,projectId:"global-advisor",coordinator:true,resourceMode:"read",resourceRoots:[],systemWide:false,signal:admissionAbort.signal});}catch(error){error.nativeDispatchNotStarted=true;if(error.code==='ADMISSION_CLOSED')error.userMessage='Система ещё не готова к запуску. Сообщение сохранено; продолжение возможно после восстановления доступа.';throw error;}
        const threadId=await this.ensureThread();
        statisticsPromise=this.usageStatisticsService?.beginTurn({projectRoot:null,threadId,text:requestText,modelId:settings.advisorModelId||"gpt-6-luna",reasoningEffort:settings.advisorReasoningEffort||"high",issuedSettings:{threadId,modelId:settings.advisorModelId||"gpt-6-luna",reasoningEffort:settings.advisorReasoningEffort||"high"}}).catch(()=>null)||null;
        await this.connectionService.ensureAuthenticated();const rpc=this.connectionService.getRpc();
        const selectedProject=projectId?await this.analysis.project(projectId):null;
        const instructionSet=this.manifestStore.value.advisorInstructionSet??null,part=instructions.conversationInstructions.render(instructionSet);
        const projectArgs=selectedProject&&!sourceEvent?{name:selectedProject.name,id:selectedProject.projectId,root:selectedProject.canonicalRoot,request:requestText}:null;
        const modelText=projectArgs?part("userProject",projectArgs):requestText;
        const turnInstructions=[this.startupContext(settings,documents,overview,{projectId:selectedProject?.projectId||null}),sourceEvent?instructions.eventText(sourceEvent.source,sourceEvent.type,{instructionSet}):null,projectArgs?part("selectedProject",projectArgs):""].filter(Boolean).join("\n\n");
        await rpc.request("thread/resume",{threadId,cwd:policy.cwd,model:settings.advisorModelId||"gpt-6-luna",developerInstructions:turnInstructions,dynamicTools:localizeToolDefinitions(ADVISOR_DYNAMIC_TOOLS,"principal",instructionSet),runtimeWorkspaceRoots:policy.sandboxPolicy?.writableRoots||[policy.cwd]});
        await this.deliverCodexContext(rpc,threadId,settings,documents,overview,{projectId:selectedProject?.projectId||null});
        const resultPresentation=sourceEvent?await this.resultPresentation.reference(sourceEvent):null;
        const attentionRef=sourceEvent?this.canvasBridge.issue("attention",{sourceId:sourceEvent.sourceId},await this.canvasBridge.frame()):null;
        userEvent=await this.timeline.append({eventId:inputId,threadId,queuedAt:queueKey&&!sourceEvent?queuedAt:null,kind:sourceEvent?"system":"userMessage",inputMode:sourceEvent?"system":"text",text:transferPresentation?.text||requestText,status:"final",projectRefs:selectedProject?[selectedProject.projectId]:[],sourceRefs:sourceEvent?[{kind:"canvas-attention",sourceId:sourceEvent.sourceId,summary:require("./event-delivery").eventSummary(sourceEvent)},...(resultPresentation?[resultPresentation]:[])]:transferPresentation?[transferPresentation]:Array.isArray(contextRefs)?contextRefs:[]});this.currentInputId=inputId;
        if(!userEvent.duplicate&&!sourceEvent)this.emit("message",{event:userEvent,conversationEpoch,accountGeneration});
        if(userEvent.duplicate&&!prior&&!queueKey)return result();
        receipt={id:inputId,digest,threadId,projectId,admissionProjectId:turnAdmission?.projectId||projectId||"global-advisor",admissionCommandId:turnAdmission?.commandId||null,state:"prepared",origin:eventSourceId?"event":"human",eventSourceId,startRequested:false,turnId:null};await this.saveTextInput(receipt);
        const frame={threadId,inputId,conversationEpoch,accountGeneration,stopGeneration,eventSourceId:sourceEvent?.sourceId||null,contextAddress:{projectId:selectedProject?.projectId||null,workItemId:sourceEvent?.workItemId||null}};
        stream=new MessageStreamService({rpc,timeoutMs:this.turnTimeoutMs,beforeStart:()=>this.assertToolFrame(frame,{stream,frame,starting:true})});stream.advisorFrame=frame;this.stream=stream;onNotification=notification=>stream.handleNotification(notification);rpc.on("notification",onNotification);
        transcript=new(require("./codex-transcript").AdvisorCodexTranscript)(threadId,inputId);stream.on("message",message=>{
          transcript.observe(message);
          // Service processing is not yet a user notification. Hold only this
          // background turn until its addressed ACK decides visibility. Human
          // turns retain immediate durable public items and streaming.
          if(!sourceEvent)this.emit("stream",{threadId,inputId,conversationEpoch,accountGeneration,messages:transcript.messages()});
          if(message.completed&&!sourceEvent){const saving=transcript.persistCompleted(this.timeline,message,{assertCurrent:()=>{if(accountGeneration!==this.accountGeneration()||conversationEpoch!==this.manifestStore.value.conversationEpoch)throw Object.assign(Error('Conversation changed before saving the public message.'),{code:'ADVISOR_REFERENCE_STALE'});}});publicMessageWrites.push(saving);void saving.then(()=>this.publish()).catch(()=>{});}
        });
        if(stopGeneration!==this.stopGeneration||(queueKey||sourceEvent)&&this.availability==="off")throw Object.assign(new Error("Ход остановлен пользователем."),{code:"turn_interrupted",nativeNotDispatched:true});
        await turnAdmission?.recordNativeDispatch?.({threadId});
        receipt={...receipt,startRequested:true,state:"starting"};await this.saveTextInput(receipt);
        const startTurn=async()=>{if(transferItem){try{if(!await this.chatTransfer.messageReadonly(transferItem))throw Object.assign(Error('Приём материалов ещё не подтверждён.'),{code:'ADVISOR_TRANSFER_UNCONFIRMED'});}catch(error){error.nativeDispatchNotStarted=true;throw error;}}if(capturedSettingsBasis&&(await require('./settings-basis').readonly(this)).basis!==capturedSettingsBasis)throw Object.assign(Error('Настройки Ассистента изменились на границе запуска.'),{code:'ADVISOR_TRANSFER_SETTINGS_CHANGED'});dispatchCalled=true;return stream.start({threadId,input:sourceEvent?require("./event-delivery").eventInput({sourceId:sourceEvent.sourceId,attentionRef,owner:sourceEvent.source,nativeTarget:sourceEvent.nativeTarget||null,projectId:sourceEvent.projectId,workItemId:sourceEvent.workItemId,assignmentId:sourceEvent.assignmentId,taskId:sourceEvent.taskId,runId:sourceEvent.runId,requestId:sourceEvent.requestId,requestRevision:sourceEvent.requestRevision,presentation:resultPresentation?{...resultPresentation,surface:"event-card",label:"Материалы результата",readBy:"renderer-on-demand",executionChanged:false}:null,text:requestText},{instructionSet}):[{type:"text",text:modelText,text_elements:[]}],approvalPolicy:policy.approvalPolicy,sandboxPolicy:policy.sandboxPolicy,cwd:policy.cwd,model:settings.advisorModelId||"gpt-6-luna",effort:settings.advisorReasoningEffort||"high",collaborationMode:{mode:"default",settings:{model:settings.advisorModelId||"gpt-6-luna",reasoning_effort:settings.advisorReasoningEffort||"high",developer_instructions:turnInstructions}}});};
        const started=await (turnAdmission?.run?turnAdmission.run(startTurn):startTurn());void started.completion.catch(()=>{});
        if(statisticsPromise)statisticsPromise=statisticsPromise.then(async handle=>{
          if(handle)await this.usageStatisticsService.bindTurn(handle,started.turnId).catch(()=>{});
          return handle;
        });
        receipt={...receipt,turnId:started.turnId,state:"running"};await this.saveTextInput(receipt);await turnAdmission?.recordNativeDispatch?.({threadId,turnId:started.turnId});
        if(stopGeneration!==this.stopGeneration){await rpc.request("turn/interrupt",{threadId,turnId:started.turnId});throw Object.assign(new Error("Ход остановлен пользователем."),{code:"turn_interrupted"});}
        const completed=await started.completion;if(stream.contextCompacted)await this.invalidateInstructionContext();const answer=String(completed||stream.active?.text||stream.messages.map(item=>item.text).join("\n")||"").trim();
        await Promise.all(publicMessageWrites);
        const attention=sourceEvent?await this.activityQueue.find(sourceEvent.sourceId):null;
        const quiet=attention?.processing?.state==="handled"&&attention.processing.notifyUser===false&&attention.processing.inputId===inputId;
        const assertPublicCurrent=()=>{const current=this.manifestStore.value;if(accountGeneration!==this.accountGeneration()||conversationEpoch!==current.conversationEpoch||current.advisorThreadId!==threadId)throw Object.assign(Error('Conversation changed before publishing the response.'),{code:'ADVISOR_REFERENCE_STALE'});};
        assertPublicCurrent();
        if(!sourceEvent||!quiet)await transcript.persist(this.timeline,{turnId:started.turnId,items:stream.messages,fallback:answer,assertCurrent:assertPublicCurrent});
        await this.saveTextInput({...receipt,state:"completed",...(sourceEvent?{notificationVisibility:quiet?"quiet":"public"}:{})});
        if(!sourceEvent){
          const usage=stream.lastUsage;
          this.latestTextUsage=usage?.counterBasis==="explicit-last"?{
            threadId,turnId:started.turnId,conversationEpoch,accountGeneration,
            inputTokens:usage.inputTokens,outputTokens:usage.outputTokens,totalTokens:usage.totalTokens
          }:null;
          if(answer){
            const events=await this.timeline.list({limit:30});
            const reply=events.events.filter(event=>event.replyTo===inputId&&event.kind==="assistantMessage").at(-1);
            for(const event of events.events.filter(event=>event.replyTo===inputId))this.emit("message",{event,conversationEpoch,accountGeneration});
            this.emit("completed-reply",{threadId,turnId:started.turnId,conversationEpoch,accountGeneration,eventId:reply?.eventId,text:answer});
          }
        }else if(answer&&!quiet){
          this.emit("completed-reply",{threadId,turnId:started.turnId,conversationEpoch,accountGeneration,notificationId:sourceEvent.sourceId});
        }
        if(statisticsPromise){const usage=stream.lastUsage;void statisticsPromise.then(handle=>handle&&this.usageStatisticsService.completeTurn(handle,{status:"completed",response:answer,usage})).catch(()=>{});}
        return result();
      }catch(error){
        turnFailure=error;
        // Dispatch guards can reject inside stream.start before its RPC. Keep
        // that confirmed non-dispatch distinct from a lost turn/start reply.
        if(!receipt?.turnId&&!error.nativeEffectUnknown&&(!dispatchCalled||error.nativeNotDispatched===true||error.rpcNotSent===true||error.rpcRequestRejected===true)){
          error.nativeNotDispatched=true;
          if(receipt)await this.saveTextInput({...receipt,startRequested:false,state:"prepared"});
        }
        if(stream?.active){const {threadId,turnId}=stream.active;await this.connectionService.getRpc().request("turn/interrupt",{threadId,turnId}).catch(()=>{});if(stream.active){error.nativeEffectUnknown=true;error.nativeThreadId=threadId;error.nativeTurnId=turnId;}}
        await Promise.allSettled(publicMessageWrites);if(transcript&&accountGeneration===this.accountGeneration()&&conversationEpoch===this.manifestStore.value.conversationEpoch)await transcript.persist(this.timeline,{turnId:receipt?.turnId,status:"interrupted"}).catch(()=>{});this.lastError={code:String(error?.code||"ADVISOR_TURN_FAILED"),message:String(error?.userMessage||error?.message||error)};if(statisticsPromise){const usage=stream?.lastUsage,errorDetails=this.lastError;void statisticsPromise.then(handle=>handle&&this.usageStatisticsService.completeTurn(handle,{status:error?.code==="turn_interrupted"?"stopped":"error",error:errorDetails.message,errorCode:errorDetails.code,usage})).catch(()=>{});}if(userEvent)await this.timeline.append({eventId:`failure:${inputId}`,replyTo:inputId,threadId:userEvent.threadId,kind:"system",inputMode:"system",text:this.lastError.message,status:"failed"}).catch(()=>{});throw error;
      }finally{
        if(stream&&onNotification){try{this.connectionService.getRpc().off("notification",onNotification);}catch(_){}}
        const releaseEvidence=turnFailure?.nativeEffectUnknown?{threadId:turnFailure.nativeThreadId||null,turnId:turnFailure.nativeTurnId||null,reasonCode:turnFailure.code||"NATIVE_OUTCOME_UNKNOWN"}:turnFailure?.nativeNotDispatched===true&&turnAdmission?.commandId?{nativeNotDispatched:true,projectId:turnAdmission.projectId||projectId||"global-advisor",ownerType:turnAdmission.ownerType||"auxiliary",ownerId:turnAdmission.ownerId||`advisor:${inputId}`,commandId:turnAdmission.commandId,threadId:receipt?.threadId||null}:null;
        const release=await turnAdmission?.release(turnFailure?.nativeEffectUnknown?"unconfirmed":this.lastError?(admissionAbort.signal.aborted?"stopped":"error"):"completed",releaseEvidence);
        if(release?.error)this.emit("delivery-error",{code:release.error.code,message:release.error.message});
        if(this.pendingAdmissionAbort===admissionAbort)this.pendingAdmissionAbort=null;this.stream=null;this.currentInputId=null;this.busy=false;this.publish();await this.messages.settle(settleQueueKey,!this.lastError,this.lastError?.message);
      }
    });this.queue=operation;return operation;
  }
  async saveTextInput(entry,options={}){await this.textInputsStore.update(null,current=>{const index=current.entries.findIndex(value=>value.id===entry.id);if(index<0)current.entries.push(entry);else current.entries[index]=entry;return current;},options);}
  async newConversation(){
    await this.ensureInitialized();if(this.busy||this.conversationChanging||["active","connecting"].includes(this.live.state)||this.realtime.state==="active")throw Object.assign(new Error("Завершите текущую реплику и голосовое соединение перед новым разговором."),{code:"ADVISOR_BUSY"});
    this.conversationChanging=true;
    try{await this.notificationPresentation.running?.catch(()=>{});const manifest=await this.manifestStore.get(),archiveId=crypto.randomUUID(),relativePath=`archives/${archiveId}/timeline.json`;await this.timeline.archiveAndReset(path.join(this.dataRoot,relativePath));
      await this.manifestStore.update(manifest.revision,current=>({...current,advisorThreadId:null,advisorInstructionSet:null,retiredThreadIds:manifest.advisorThreadId?[...new Set([...(current.retiredThreadIds||[]),manifest.advisorThreadId])]:current.retiredThreadIds,conversationEpoch:Number(current.conversationEpoch||0)+1,runtimeGeneration:Number(current.runtimeGeneration||0)+1,archives:[...(current.archives||[]),{id:archiveId,path:relativePath,threadId:manifest.advisorThreadId,createdAt:new Date(this.clock()).toISOString()}]}));
      if(manifest.advisorThreadId)await this.threadRegistry.clearActive?.(null,manifest.advisorThreadId);this.publish();return {changed:true,archiveId};
    }finally{this.conversationChanging=false;}
  }
  async readConversationArchive(archiveId){
    const fs=require('node:fs/promises'),{plain,signature}=require('../codex/ordinary-library-files'),same=(a,b)=>JSON.stringify(signature(a))===JSON.stringify(signature(b));
    return require('../multi-project/bounded-file-read').createNativeReadBudget(34*1024*1024).run(async()=>{
      const manifest=await this.manifestStore.readReadonly({maxBytes:1024*1024}),archive=(manifest.archives||[]).find(item=>item.id===archiveId);if(!archive)throw Object.assign(Error('Архив разговора не найден.'),{code:'ADVISOR_ARCHIVE_NOT_FOUND'});
      const root=path.join(this.dataRoot,'archives'),file=path.resolve(this.dataRoot,archive.path),relative=path.relative(root,file);if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw Object.assign(Error('Неверный адрес архива.'),{code:'ADVISOR_ARCHIVE_INVALID'});
      const before=await plain(file);if(!before.isFile()||before.size>32*1024*1024)throw Object.assign(Error('Архив превышает допустимый объём чтения.'),{code:'READ_LIMIT'});const handle=await fs.open(file,'r');let saved;try{if(!same(before,await handle.stat()))throw Object.assign(Error('Архив изменился.'),{code:'ADVISOR_READ_CHANGED'});const bytes=await require('../multi-project/bounded-file-read').readBoundedBuffer(handle,{maxBytes:32*1024*1024});if(!same(before,await handle.stat())||!same(before,await plain(file)))throw Object.assign(Error('Архив изменился во время чтения.'),{code:'ADVISOR_READ_CHANGED'});saved=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}finally{await handle.close();}
      if(!Array.isArray(saved.events)||saved.events.length>10000)throw Object.assign(Error('Состав архива не подтверждён.'),{code:'READ_LIMIT'});return {...saved,events:saved.events.map(event=>this.chatTransfer?.presentMessageReadonly(event)||event)};
    });
  }
  async stop({role="advisor",assignmentId=null}={}){
    await this.ensureInitialized();
    if(role!=="advisor"&&role!=="analyst")throw Object.assign(new Error("Неверный адрес остановки."),{code:"ADVISOR_STOP_ADDRESS"});
    const manifest=await this.manifestStore.get(),entry=role==="analyst"?await this.analysis.entry(assignmentId):null;
    if(role==="analyst"&&this.analysis.queueAdapter){const queued=await this.analysis.queueAdapter.pauseAssignment(entry.id);if(queued){await this.messages.pause(`analyst:${entry.id}`,"Остановлено пользователем; досылка ждёт явного продолжения.");return queued;}}
    if(role==="advisor"){this.stopGeneration++;this.pendingAdmissionAbort?.abort("user-stop");}else{this.analysis.stopGenerations.set(entry.id,(this.analysis.stopGenerations.get(entry.id)||0)+1);this.analysis.abortPending(entry.id);}
    await this.messages.pause(role==="analyst"?`analyst:${entry.id}`:`advisor:${manifest.conversationEpoch}`,"Остановлено пользователем; досылка ждёт явного продолжения.");
    const active=role==="analyst"?this.analysis.active.get(entry.id):this.stream?.active;
    if(!active)return {requested:false,queuePaused:true};
    const {threadId,turnId}=active;await this.connectionService.getRpc().request("turn/interrupt",{threadId,turnId});return {requested:true,queuePaused:true,threadId,turnId};
  }
  setProfile(request={}){const operation=this.profileQueue.catch(()=>{}).then(()=>this._setProfile(request));this.profileQueue=operation;return operation;}
  async _setProfile({profileId,expectedRevision=null}={}){
    const requested=String(profileId);if(!PROFILE_IDS.has(requested))throw Object.assign(new Error("Unknown advisor profile."),{code:"INVALID_PROFILE"});if(this.busy||this.actions?.state().running.length)throw Object.assign(new Error("Дождитесь завершения текущего действия."),{code:"ADVISOR_BUSY"});await this.ensureInitialized();
    const current=await this.settingsStore.get();if(expectedRevision!==null&&expectedRevision!==current.revision)throw Object.assign(new Error("Настройки изменились. Перечитайте их перед сохранением."),{code:"STALE_REVISION"});if(current.profileId===requested)return current;
    if(["active","connecting"].includes(this.realtime.state))await this.stopRealtime({reason:"profile_changed"});
    const candidate={...current,profileId:requested,profileRevision:Number(current.profileRevision||0)+1},manifest=await this.manifestStore.get(),scopes=await this.scopes.list();let rpc=null;
    if(manifest.advisorThreadId){
      await this.connectionService.ensureAuthenticated();rpc=this.connectionService.getRpc();const documents=await this.documents.list(),overview=await this.overview(),nextPolicy=this.policy(candidate,scopes);
      try{await rpc.request("thread/resume",{threadId:manifest.advisorThreadId,cwd:nextPolicy.cwd,developerInstructions:this.startupContext(candidate,documents,overview),dynamicTools:localizeToolDefinitions(ADVISOR_DYNAMIC_TOOLS,"principal",manifest.advisorInstructionSet??null),runtimeWorkspaceRoots:nextPolicy.sandboxPolicy?.writableRoots||[nextPolicy.cwd]});}
      catch(error){this.lastError={code:"PROFILE_PROBE_FAILED",message:String(error?.technicalMessage||error?.message||error)};this.realtime={state:"unavailable",reason:"profile_probe_failed",sessionId:null,threadId:manifest.advisorThreadId};this.publish();throw Object.assign(new Error("Новый технический профиль не подтверждён хостом; сохранён прежний профиль."),{code:"PROFILE_PROBE_FAILED",cause:error});}
    }
    let next;
    try{next=await this.settingsStore.update(expectedRevision,value=>({...value,profileId:requested,profileRevision:Number(value.profileRevision||0)+1}));}
    catch(error){if(rpc&&manifest.advisorThreadId){const oldPolicy=this.policy(current,scopes),documents=await this.documents.list(),overview=await this.overview();await rpc.request("thread/resume",{threadId:manifest.advisorThreadId,cwd:oldPolicy.cwd,developerInstructions:this.startupContext(current,documents,overview),dynamicTools:localizeToolDefinitions(ADVISOR_DYNAMIC_TOOLS,"principal",manifest.advisorInstructionSet??null),runtimeWorkspaceRoots:oldPolicy.sandboxPolicy?.writableRoots||[oldPolicy.cwd]}).catch(()=>{});}throw error;}
    this.lastError=null;this.realtime={state:"unavailable",reason:"profile_changed_realtime_closed",sessionId:null,threadId:manifest.advisorThreadId};this.publish();return next;
  }
  async setBehavior({...patch}={}){
    const allowed={};
    if("materialModels"in patch){const profiles=patch.materialModels,current=(await this.settingsStore.get()).materialModels||{};if(!profiles||typeof profiles!=="object"||Object.keys(profiles).some(key=>!["document","image"].includes(key)))throw Object.assign(new Error("Неверные настройки моделей материалов."),{code:"INVALID_MATERIAL_MODELS"});if(JSON.stringify(profiles)!==JSON.stringify(current)){const catalog=await this.analysis.models();for(const profile of Object.values(profiles)){const model=catalog.find(item=>item.id===profile?.modelId);if(!model||!model.supportedReasoningEfforts.includes(profile.effort))throw Object.assign(new Error("Модель материалов или глубина рассуждения недоступна."),{code:"INVALID_MATERIAL_MODELS"});}allowed.materialModels=profiles;}}
    if("codexEnabled"in patch)allowed.codexEnabled=Boolean(patch.codexEnabled);
    if("localWakeEnabled"in patch)allowed.localWakeEnabled=patch.localWakeEnabled===true;
    if("localWakeEngine"in patch){
      if(!["vosk","openwakeword"].includes(patch.localWakeEngine))throw Object.assign(new Error("Неизвестный движок пробуждения."),{code:"INVALID_WAKE_ENGINE"});
      allowed.localWakeEngine=patch.localWakeEngine;
    }
    if("localWakeModelId"in patch)allowed.localWakeModelId=String(patch.localWakeModelId);
    if("localWakeModelPhrase"in patch)allowed.localWakeModelPhrase=validateWakePhrase(patch.localWakeModelPhrase);
    if("conversationMode"in patch){if(!["live","codex","codex-wake"].includes(patch.conversationMode))throw Object.assign(new Error("Выберите Live или Codex."),{code:"INVALID_ADVISOR_MODE"});if(patch.conversationMode!==((await this.settingsStore.get()).conversationMode||"live")&&(this.busy||["active","connecting"].includes(this.live.state)))throw Object.assign(new Error("Завершите текущий разговор перед переключением режима."),{code:"ADVISOR_BUSY"});allowed.conversationMode=patch.conversationMode;}
    if("advisorModelId"in patch||"advisorReasoningEffort"in patch){
      const current=await this.settingsStore.get(),modelId=String(patch.advisorModelId??current.advisorModelId??"gpt-6-luna"),effort=String(patch.advisorReasoningEffort??current.advisorReasoningEffort??"high");
      if(modelId!==(current.advisorModelId||"gpt-6-luna")||effort!==(current.advisorReasoningEffort||"high")){
        if(this.busy)throw Object.assign(new Error("Ассистент ещё отвечает."),{code:"ADVISOR_BUSY"});
        const model=(await this.analysis.models()).find(item=>item.id===modelId);if(!model||!model.supportedReasoningEfforts.includes(effort))throw Object.assign(new Error("Модель или глубина рассуждения ассистента недоступна в Codex."),{code:"ADVISOR_MODEL_UNAVAILABLE"});allowed.advisorModelId=modelId;allowed.advisorReasoningEffort=effort;
      }
    }
    if("selfFixEnabled"in patch)allowed.selfFixEnabled=Boolean(patch.selfFixEnabled);
    if("memoryEnabled"in patch)allowed.memoryEnabled=Boolean(patch.memoryEnabled);
    if(["onDemand","importantNotifications","periodicSummaries"].includes(patch.proactivityMode))allowed.proactivityMode=patch.proactivityMode;
    if("dnd"in patch)allowed.dnd=Boolean(patch.dnd);
    if(LIVE_VOICES.has(patch.liveVoice))allowed.liveVoice=patch.liveVoice;
    if(["attached_projects","full_computer"].includes(patch.liveFileScope))allowed.liveFileScope=patch.liveFileScope;
    if("liveIdleSeconds"in patch){const seconds=Number(patch.liveIdleSeconds);if(![15,30,45,60,120].includes(seconds))throw Object.assign(new Error("Выберите время сна из списка."),{code:"INVALID_LIVE_IDLE_SECONDS"});allowed.liveIdleSeconds=seconds;}
    if("localSegmentSilenceSeconds"in patch||"localListenSilenceSeconds"in patch){const current=await this.settingsStore.get(),short=Number(patch.localSegmentSilenceSeconds??current.localSegmentSilenceSeconds??2),long=Number(patch.localListenSilenceSeconds??current.localListenSilenceSeconds??60);if(!Number.isInteger(short)||short<1||short>10||!Number.isInteger(long)||long<=short||long>60)throw Object.assign(Error("Пауза отправки: 1–10 секунд. Возврат к обращению: дольше этой паузы и не более 60 секунд."),{code:"INVALID_DICTATION_SILENCE"});allowed.localSegmentSilenceSeconds=short;allowed.localListenSilenceSeconds=long;}
    if("liveReadyConfirmation"in patch){if(!["chime","speech","none"].includes(patch.liveReadyConfirmation))throw Object.assign(new Error("Выберите подтверждение готовности из списка."),{code:"INVALID_LIVE_READY_CONFIRMATION"});allowed.liveReadyConfirmation=patch.liveReadyConfirmation;}
    if("liveVolumePercent"in patch){const volume=Number(patch.liveVolumePercent);if(!Number.isInteger(volume)||volume<0||volume>200)throw Object.assign(new Error("Громкость должна быть от 0 до 200%."),{code:"INVALID_LIVE_VOLUME"});allowed.liveVolumePercent=volume;}
    if("analystModelId"in patch||"analystReasoningEffort"in patch){const current=await this.settingsStore.get(),modelId=String(patch.analystModelId??current.analystModelId??"gpt-6-luna"),effort=String(patch.analystReasoningEffort??current.analystReasoningEffort??"high");if(modelId!==String(current.analystModelId||"gpt-6-luna")||effort!==String(current.analystReasoningEffort||"high")){const model=(await this.analysis.models()).find(item=>item.id===modelId);if(!model||!model.supportedReasoningEfforts.includes(effort))throw Object.assign(new Error("Выбранная модель или глубина рассуждения Аналитика недоступна в Codex."),{code:"ANALYST_MODEL_UNAVAILABLE"});allowed.analystModelId=modelId;allowed.analystReasoningEffort=effort;}}
    if("wakePhrase"in patch){allowed.wakePhrase=String(patch.wakePhrase||"").trim()?validateWakePhrase(patch.wakePhrase):"";allowed.wakePhraseVerified=Boolean(patch.wakePhraseVerified)&&Boolean(allowed.wakePhrase);}
    if("wakePhraseVerified"in patch&&!("wakePhrase"in patch)){const current=await this.settingsStore.get();if(current.wakePhrase)allowed.wakePhraseVerified=Boolean(patch.wakePhraseVerified);}
    if("pausePhrase"in patch)allowed.pausePhrase=String(patch.pausePhrase||"").trim()?validateWakePhrase(patch.pausePhrase):"";
    if("notifications"in patch){
      const value=patch.notifications,types=Object.keys(initialSettings().notifications.speak);
      const invalid=()=>{throw Object.assign(new Error("Некорректные настройки уведомлений."),{code:"INVALID_ADVISOR_NOTIFICATIONS"});};
      if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(key=>!["speak","detail","wakePriority","errorAnalysis"].includes(key)))invalid();
      if("speak"in value&&(!value.speak||typeof value.speak!=="object"||Array.isArray(value.speak)||Object.entries(value.speak).some(([key,v])=>!types.includes(key)||typeof v!=="boolean")))invalid();
      if("detail"in value&&!["final","important","detailed"].includes(value.detail)||"wakePriority"in value&&!["off","critical","high","normal","background"].includes(value.wakePriority)||"errorAnalysis"in value&&!["never","ask","automatic"].includes(value.errorAnalysis))invalid();
      allowed.notifications={...value,...(value.speak?{speak:{...value.speak}}:{})};
    }
    if("pausePhrase"in patch||"wakePhrase"in patch){const current=await this.settingsStore.get(),wake=allowed.wakePhrase??current.wakePhrase,pause=allowed.pausePhrase??current.pausePhrase??"советник пауза";if(wake&&wake===pause)throw Object.assign(new Error("Фразы пробуждения и паузы должны различаться."),{code:"IDENTICAL_VOICE_PHRASES"});}
    if("historyRetention"in patch){const {mode,periodMonths}=patch.historyRetention||{};if(!["keepUntilDeleted","autoDelete"].includes(mode)||mode==="autoDelete"&&![3,18,36].includes(Number(periodMonths)))throw Object.assign(new Error("Неверный срок хранения истории."),{code:"INVALID_RETENTION"});allowed.historyRetention={mode,...(mode==="autoDelete"?{periodMonths:Number(periodMonths)}:{})};}
    const previous=await this.settingsStore.get(),next=await this.settingsStore.update(patch.expectedRevision??null,current=>({...current,...allowed,...(allowed.notifications?{notifications:{...current.notifications,...allowed.notifications,speak:{...current.notifications.speak,...allowed.notifications.speak}}}:{})})).catch(error=>{if(error.code==="STALE_REVISION")error.message="Настройки изменились. Закройте и снова откройте настройки; свежие значения не перезаписаны.";throw error;});this.publish();
    if(allowed.historyRetention&&JSON.stringify(previous.historyRetention)!==JSON.stringify(allowed.historyRetention))try{await this.retention.apply(next);}catch(cause){throw Object.assign(new Error("Настройки сохранены; применение срока хранения истории не завершено."),{code:"ADVISOR_RETENTION_APPLY_FAILED",cause,settings:next});}
    return next;
  }
  async setHistoryRetention({mode,periodMonths=null}={}){if(!["keepUntilDeleted","autoDelete"].includes(mode)||mode==="autoDelete"&&![3,18,36].includes(Number(periodMonths)))throw Object.assign(new Error("Invalid history retention."),{code:"INVALID_RETENTION"});const next=await this.settingsStore.update(null,current=>({...current,historyRetention:{mode,...(mode==="autoDelete"?{periodMonths:Number(periodMonths)}:{})}}));this.publish();try{const retentionResult=await this.retention.apply(next);return {...next,retentionResult};}catch(cause){throw Object.assign(new Error("Политика сохранена, но применение к истории не завершено."),{code:"ADVISOR_RETENTION_APPLY_FAILED",cause,settings:next});}}
  async mutateDocument(input,actor={role:"user"}){const result=await this.workingDocuments.mutateLegacy(input,actor);this.publish();return result;}
  async saveRecord(input,actor={role:"user"}){const result=await this.workingDocuments.save(input,actor);this.publish();return result;}
  async recordEvidenceExists(ref,scope={}){
    const assignments=(await this.documents.get("assignments")).entries,owners=new Set([scope.workItemId,...assignments.filter(e=>e.workItemId===scope.workItemId).map(e=>e.id)]);
    const related=event=>(!scope.projectId||(event.projectRefs||[]).includes(scope.projectId))&&(!scope.workItemId||(event.taskRefs||[]).some(id=>owners.has(id)));
    for(const store of [this.timeline,this.audit]){const events=await store.all();if(events.some(event=>event.eventId===ref&&related(event)&&["final","completed"].includes(event.status)&&event.kind!=="userMessage"))return true;if(ref.startsWith("analysis-turn:")&&events.some(event=>`analysis-turn:${event.threadId}:${event.turnId}`===ref&&related(event)&&event.kind==="assistantMessage"&&event.status==="final"))return true;}
    const items=(await this.activityQueue.store.get()).items||[];return items.some(item=>item.sourceId===ref&&item.type==="completed"&&(!scope.projectId||scope.projectId===item.projectId)&&(!scope.workItemId||scope.workItemId===item.workItemId));
  }
  async archiveRecord(input,actor={role:"user"}){const result=await this.workingDocuments.archive(input,actor);this.publish();return result;}
  async startLive({offerSdp,notificationWake=false}={}){
    await this.ensureInitialized();if(!this.credentialsService)throw Object.assign(new Error("Подключение OpenAI API не настроено."),{code:"LIVE_CREDENTIALS_UNAVAILABLE"});
    if(["connecting","active","closing"].includes(this.live.state))throw Object.assign(new Error("Live-разговор уже запущен."),{code:"LIVE_BUSY"});
    const startupGeneration=this.liveStartGeneration=(this.liveStartGeneration||0)+1;
    const manifest=await this.manifestStore.get();
    const instructionSet=manifest.advisorThreadId?manifest.advisorInstructionSet??null:this.captureAdvisorInstructions();
    const [timeline,settings,context]=await Promise.all([this.timeline.list({limit:24}),this.settingsStore.get(),this.readContext({},instructionSet)]);this.live={state:"connecting",reason:null,sessionId:null,usageSeconds:0};this.liveInstructionSet=instructionSet;this.liveFrame=this.captureLiveFrame();this.lastLiveUserInputId=null;this.liveConsumedInputId=null;this.liveResponseFrames=new Map();this.liveReadyConfirmation=notificationWake?"none":settings.liveReadyConfirmation||"chime";this.liveStartedSessionId=null;this.publish();
    this.liveFinishedDelegations=new Set();this.liveCompletedResponses=new Set();this.liveNotificationFrame=null;
    try{const result=await createLiveSession({credentialsService:this.credentialsService,offerSdp,history:liveHistory(timeline.events),voice:settings.liveVoice,backendModel:settings.advisorModelId,backendEffort:settings.advisorReasoningEffort,context,instructionSet});if(startupGeneration!==this.liveStartGeneration)throw Object.assign(Error('Подключение Live отменено.'),{code:'LIVE_START_CANCELLED'});this.assertLiveIdentity(this.liveFrame);this.live={state:"connecting",reason:null,sessionId:result.sessionId,usageSeconds:0};this.livePending.clear();this.liveEventIds.clear();this.liveToolCalls.clear();this.publish();return {...result,readyConfirmation:this.liveReadyConfirmation,contextToken:context.token};}
    catch(error){if(startupGeneration===this.liveStartGeneration){this.live={state:"unavailable",reason:String(error.message||error),sessionId:null,usageSeconds:0};this.publish();}throw error;}
  }
  async flushLiveTranscript(role){
    clearTimeout(this.liveTranscriptTimers[role]);
    const text=String(this.liveTranscript[role]||"").trim(),segmentId=this.liveTranscriptIds[role],sessionId=this.live.sessionId;
    this.liveTranscript[role]="";delete this.liveTranscriptIds[role];if(!text)return;
    const eventId=segmentId||`live:${sessionId||"session"}:${crypto.randomUUID()}`,frame=this.liveFrame||this.captureLiveFrame(),assertCurrent=()=>this.assertLiveIdentity(frame);
    const write=(async()=>{
      // Voice has no Codex turn receipt. Persist its human provenance before a
      // prepared passport can refer to it from a later background event.
      assertCurrent();if(role==="user")await this.saveTextInput({id:eventId,origin:"human",inputMode:"voice",realtimeSessionId:sessionId,accountGeneration:frame.account,state:"completed",digest:crypto.createHash("sha256").update(text).digest("hex")},{assertCurrent});
      return this.timeline.append({eventId,realtimeSessionId:sessionId,threadId:null,kind:role==="user"?"userMessage":"assistantMessage",inputMode:"voice",text,status:"final"},{assertCurrent});
    })();
    this.liveTranscriptWrites.add(write);
    try{const event=await write;this.emit("live-transcript",{role,segmentId:event.eventId,final:true,event});this.publish();}
    catch(error){this.lastError={code:"LIVE_TRANSCRIPT_SAVE_FAILED",message:`Не удалось сохранить реплику: ${error.message||error}`};this.publish();throw error;}
    finally{this.liveTranscriptWrites.delete(write);}
  }
  async saveLiveEntry(document,entry){for(let attempt=0;attempt<3;attempt++){const current=await this.documents.get(document);try{const result=await this.documents.mutate(document,current.revision,{type:"upsert",entry});this.publish();return result;}catch(error){if(error?.code!=="STALE_REVISION"||attempt===2)throw error;}}}
  async readWorkItems({offset=0}={}){
    const roots=await this.liveProjectRoots(),open=new Map(roots.map(item=>[item.projectId,item])),document=await this.documents.get("assignments"),visible=document.entries.filter(item=>item.kind==="work-item"&&(!item.projectId||open.has(item.projectId))),start=Math.max(0,Number(offset)||0),page=visible.slice(start,start+12);
    return {total:visible.length,offset:start,nextOffset:start+page.length<visible.length?start+page.length:null,currentFocus:visible.some(item=>item.id===document.currentFocus)?document.currentFocus:null,items:page.map(item=>({workItemId:item.id,projectId:item.projectId||null,projectName:item.projectId?open.get(item.projectId)?.name||null:null,title:item.title,description:item.description,state:item.state,authorAssignmentId:item.authorAssignmentId||null,intentRevision:item.intentRevision||null,intentCheck:item.intentCheck||null,updatedAt:item.updatedAt}))};
  }
  async saveWorkItem(args,item){
    if(!Object.prototype.hasOwnProperty.call(args,"projectId"))throw Object.assign(new Error("Укажите открытый проект или явно выберите общий вопрос."),{code:"ADVISOR_PROJECT_REQUIRED"});
    const projectId=args.projectId===null?null:String(args.projectId||""),root=projectId?(await this.liveProjectRoots()).find(value=>value.projectId===projectId):null;
    if(args.projectId!==null&&!projectId)throw Object.assign(new Error("Укажите ID открытого проекта или null для общего вопроса."),{code:"ADVISOR_PROJECT_REQUIRED"});
    if(projectId&&!root)throw Object.assign(new Error("Проект не открыт в Canvas."),{code:"ADVISOR_PROJECT_NOT_OPEN"});
    const title=String(args.title||"").trim().slice(0,200),description=String(args.description||"").trim().slice(0,10000);
    if(!title||!description)throw Object.assign(new Error("Нужны название и смысл дела."),{code:"INVALID_ADVISOR_WORK_ITEM"});
    const workItemId=`work:${item.originSessionId||this.live.sessionId}:${item.call_id}`;
    await this.documents.saveWorkItem({id:workItemId,title,description,projectId,projectName:root?.name||null,origin:item.originSessionId?.startsWith("codex:")?"codex":"openai-live"});this.publish();
    return {saved:true,started:false,workItemId,projectId,currentFocus:workItemId};
  }
  async setWorkItemFocus({workItemId}={}){
    if(workItemId!==null&&typeof workItemId!=="string")throw Object.assign(new Error("Укажите адрес дела или null."),{code:"INVALID_ADVISOR_FOCUS"});
    if(workItemId!==null){const record=(await this.documents.get("assignments")).entries.find(item=>item.id===workItemId&&item.kind==="work-item");if(!record)throw Object.assign(new Error("Дело не найдено."),{code:"ADVISOR_WORK_ITEM_NOT_FOUND"});if(record.projectId&&!(await this.liveProjectRoots()).some(root=>root.projectId===record.projectId))throw Object.assign(new Error("Проект этого дела сейчас закрыт."),{code:"ADVISOR_PROJECT_NOT_OPEN"});}
    await this.documents.setCurrentFocus(workItemId);this.publish();return {currentFocus:workItemId};
  }
  async openWorkItem(workItemId){
    const item=(await this.documents.get("assignments")).entries.find(value=>value.id===String(workItemId)&&value.kind==="work-item");
    if(!item)throw Object.assign(new Error("Дело ассистента не найдено."),{code:"ADVISOR_WORK_ITEM_NOT_FOUND"});
    if(!item.projectId)throw Object.assign(new Error("Для подготовки INTENT.md выберите проект."),{code:"ADVISOR_PROJECT_REQUIRED"});
    const project=(await this.liveProjectRoots()).find(root=>root.projectId===item.projectId);
    if(!project)throw Object.assign(new Error("Проект этого дела сейчас закрыт."),{code:"ADVISOR_PROJECT_NOT_OPEN"});
    return {item,project};
  }
  async readWorkItemIntent(workItemId){const {item}=await this.openWorkItem(workItemId);return this.intents.read(item.projectId,item.id);}
  async writeWorkItemIntent(workItemId,{text,expectedRevision=null}={},options={}){
    const {item}=await this.openWorkItem(workItemId),saved=await this.intents.write({projectId:item.projectId,workItemId:item.id,text,expectedRevision},options);
    await this.documents.setWorkItemIntent(item.id,saved.revision,saved.filePath);this.publish();return saved;
  }
  async liveProjectRoots(){
    const workspace=this.workspaceSnapshot?.()||{openProjectIds:[],slots:{}},openIds=new Set((workspace.openProjectIds||[]).filter(id=>workspace.slots?.[id]?.state==="open").map(String));
    const catalog=await (this.projectCatalog?.list?.()||[]);
    return catalog.filter(item=>openIds.has(String(item.projectId))).map(item=>({grantId:`project:${item.projectId}`,projectId:String(item.projectId),name:String(item.displayName||item.name||path.basename(item.sourceRoot)),canonicalRoot:item.sourceRoot,status:"available"}));
  }
  async readActivityInbox({limit=20}={}){
    await this.ensureInitialized();const [roots,settings]=await Promise.all([this.liveProjectRoots(),this.settingsStore.get()]);
    return {...await this.activityQueue.list({limit,projectIds:roots.map(item=>item.projectId)}),errorAnalysis:settings.notifications?.errorAnalysis||"ask"};
  }
  async claimLiveNotification({sourceId,attemptId,sessionId}={}){
    if(this.live.state!=="active"||this.live.sessionId!==sessionId||typeof attemptId!=="string"||!attemptId||attemptId.length>100)throw Object.assign(new Error("Сеанс уведомления изменён."),{code:"ADVISOR_NOTIFICATION_SESSION"});
    const item=await this.activityQueue.find(String(sourceId)),settings=await this.settingsStore.get();if(!item||!audible(item,settings)||item.projectId&&!(await this.liveProjectRoots()).some(root=>root.projectId===item.projectId))throw new Error("Уведомление сейчас недоступно.");
    const frame=this.captureLiveFrame();
    if(this.liveNotificationFrame||this.livePending.size||this.liveResponseFrames?.size)throw Object.assign(Error("Live ещё обрабатывает предыдущий ответ."),{code:"ADVISOR_NOTIFICATION_BUSY"});
    this.assertLiveIdentity(this.liveFrame);
    // Reserve before the durable claim so concurrent IPC claims cannot both
    // enter. A service response must not borrow the last spoken permission.
    const reservation={sourceId:item.sourceId,attemptId,sessionId};this.liveNotificationFrame=reservation;this.liveConsumedInputId=this.lastLiveUserInputId;
    try{await this.activityQueue.claimNotification(item.sourceId,{attemptId,sessionId});this.assertLiveFrame(frame,sessionId);}
    catch(error){if(this.liveNotificationFrame===reservation)this.liveNotificationFrame=null;throw error;}
    this.publish();return {accepted:true};
  }
  async finishLiveNotification({sourceId,attemptId,outcome}={}){
    if(!["observed-quiet-tail","uncertain"].includes(outcome))throw new Error("Неверный исход озвучки.");const item=await this.activityQueue.find(String(sourceId));if(outcome==="observed-quiet-tail"&&this.live.sessionId!==item?.notificationAttempt?.sessionId)outcome="uncertain";
    await this.activityQueue.notificationOutcome(String(sourceId),{attemptId,outcome});if(this.liveNotificationFrame?.sourceId===String(sourceId)&&this.liveNotificationFrame.attemptId===attemptId)this.liveNotificationFrame=null;this.publish();return {outcome};
  }
  async retryLiveNotification({sourceId}={}){await this.activityQueue.retryNotification(String(sourceId));this.publish();return {reset:true};}
  async markActivityDelivered(sourceId){
    const item=await this.activityQueue.find(String(sourceId));
    if(!item)throw Object.assign(new Error("Событие не найдено среди доступных ожидающих."),{code:"ADVISOR_ACTIVITY_NOT_FOUND"});
    if(item.projectId&&!(await this.liveProjectRoots()).some(root=>root.projectId===item.projectId))throw Object.assign(new Error("Проект события закрыт."),{code:"ADVISOR_PROJECT_NOT_OPEN"});
    await this.activityQueue.delivered(item.sourceId);this.publish();return {sourceId:item.sourceId,delivered:item.type!=="question"};
  }
  async handleProjectActivity(change){
    if(!this.initialized||change?.kind!=="runtime")return;
    const entries=(await this.documents.get("assignments")).entries;
    const workItem=entries.find(item=>item.kind==="work-item"&&item.projectId===change.state?.projectId&&item.launchResult?.taskId===change.state?.taskId&&item.launchResult?.runId===change.state?.runId);
    await this.activityQueue.projectTransition({...change,workItemId:workItem?.id||null});
    if(change.state?.projectId&&change.state?.runId)await this.activityQueue.reconcileQuestion({projectId:change.state.projectId,runId:change.state.runId,pendingQuestion:change.state.pendingQuestion});
    await this.maybeAnalyzeIncident(change.state);
    this.publish();
  }
  async maybeAnalyzeIncident(state){
    const incident=state?.activeIncident,incidentId=incident?.incidentId;
    if(state?.status!=="NEEDS_ATTENTION"||incident?.status!=="OPEN"||!incidentId)return;
    const settings=await this.settingsStore.get();if(settings.notifications?.errorAnalysis!=="automatic")return;
    if(!(await this.liveProjectRoots()).some(root=>root.projectId===state.projectId))return;
    const requestId=`incident:${state.projectId}:${state.runId}:${incidentId}`;
    if(this.analyzingIncidentIds.has(requestId))return;
    this.analyzingIncidentIds.add(requestId);
    try{await this.analysis.startIncident(state);}
    finally{this.analyzingIncidentIds.delete(requestId);}
  }
  async reconcileActivity(projectStore){
    await this.ensureInitialized();
    const openIds=new Set((await this.liveProjectRoots()).map(item=>item.projectId)),entries=(await this.documents.get("assignments")).entries;
    for(const entry of entries){
      if(entry.kind==="advisor-analysis"&&entry.mode==="direct"&&openIds.has(entry.projectId)){if(["running","starting","unconfirmed"].includes(entry.state))await this.analysis.read(entry.id);else if(["waiting","completed"].includes(entry.state))await this.direct.finishTurn(entry,entry.turnId,entry.result||"");}
      if(entry.kind==="advisor-analysis"&&entry.mode!=="direct"&&entry.state==="completed"&&(!entry.projectId||openIds.has(entry.projectId)))await this.activityQueue.analysisResult({assignmentId:entry.id,projectId:entry.projectId,workItemId:entry.workItemId,turnId:entry.turnId});
      if(entry.kind!=="work-item"||!entry.launchResult?.runId||!openIds.has(entry.projectId))continue;
      const state=await projectStore.readRunState(entry.projectId,entry.launchResult.runId);
      if(state){
        if(state.pendingQuestion)await this.activityQueue.projectTransition({event:{eventId:`reconcile-${state.runId}`,type:"RUN_WAITING",at:state.updatedAt},state,workItemId:entry.id});
        else if(state.status==="NEEDS_ATTENTION")await this.activityQueue.projectTransition({event:{eventId:`reconcile-${state.runId}`,type:"RUN_WAITING",at:state.updatedAt},state,workItemId:entry.id});
        else if(state.status==="COMPLETED")await this.activityQueue.projectTransition({event:{eventId:`reconcile-${state.runId}`,type:"RUN_COMPLETED",at:state.updatedAt},state,workItemId:entry.id});
      }
      if(state)await this.maybeAnalyzeIncident(state);
      await this.activityQueue.reconcileQuestion({projectId:entry.projectId,runId:entry.launchResult.runId,pendingQuestion:state?.pendingQuestion||null});
    }
    this.publish();
  }
  async liveOverview(){const [roots,settings]=await Promise.all([this.liveProjectRoots(),this.settingsStore.get()]),allowed=new Set(roots.map(item=>item.projectId)),overview=this.projectOverview?await this.projectOverview.snapshot({excludedProjectIds:settings.overviewExclusions||[],includedProjectIds:[...allowed]}):{completeness:"unavailable",projects:[]};return {...overview,projects:overview.projects.filter(item=>allowed.has(String(item.projectId)))};}
  async liveImplementation(action,args){
    const projectId=String(args.projectId||"");
    if(!(await this.liveProjectRoots()).some(item=>item.projectId===projectId))throw Object.assign(new Error("Проект не открыт в Canvas."),{code:"LIVE_PROJECT_NOT_OPEN"});
    if(typeof this.readImplementationMap!=="function")throw Object.assign(new Error("Чтение карты реализации недоступно."),{code:"LIVE_IMPLEMENTATION_UNAVAILABLE"});
    return this.readImplementationMap(projectId,action,args);
  }
  async findAdvisorChats({projectId,query="",offset=0}={}){
    await this.ensureInitialized();const roots=await this.liveProjectRoots(),allowed=new Map(roots.map(item=>[item.projectId,item])),selected=projectId==null?roots:[allowed.get(String(projectId))].filter(Boolean);if(projectId!=null&&!selected.length)throw Object.assign(new Error("Проект не открыт."),{code:"ADVISOR_PROJECT_NOT_OPEN"});
    const assignments=(await this.documents.get("assignments")).entries.filter(item=>item.kind==="advisor-analysis"&&(!item.projectId||allowed.has(item.projectId))&&(projectId==null||item.projectId===projectId));
    const rows=assignments.map(item=>({threadId:item.threadId||null,assignmentId:item.id,projectId:item.projectId||null,title:item.title,state:item.state,updatedAt:item.updatedAt}));
    for(const root of selected){const bucket=await this.threadRegistry.get(root.canonicalRoot);for(const [threadId,owner] of Object.entries(bucket.threadOwners||{}))rows.push({threadId,assignmentId:null,projectId:root.projectId,title:owner.kind==="ordinary"?"Обычный чат проекта":`Рабочий чат · ${owner.kind}`,state:"saved"});}
    if(projectId==null){const global=(await this.manifestStore.get()).advisorThreadId;if(global)rows.push({threadId:global,assignmentId:null,projectId:null,title:"Общий текстовый чат ассистента",state:"saved"});}
    const needle=String(query||"").trim().toLocaleLowerCase("ru"),matched=rows.filter(item=>!needle||`${item.title||""} ${item.projectId||""} ${item.threadId||""}`.toLocaleLowerCase("ru").includes(needle)),start=Math.max(0,Number(offset)||0);return {total:matched.length,offset:start,nextOffset:start+10<matched.length?start+10:null,chats:matched.slice(start,start+10)};
  }
  async assertReadableAdvisorChat(threadId){
    const id=String(threadId||""),roots=await this.liveProjectRoots(),assignments=(await this.documents.get("assignments")).entries,owned=assignments.some(item=>item.kind==="advisor-analysis"&&item.threadId===id&&(!item.projectId||roots.some(root=>root.projectId===item.projectId)));
    let allowed=owned||id===(await this.manifestStore.get()).advisorThreadId;
    if(!allowed)for(const root of roots){const bucket=await this.threadRegistry.get(root.canonicalRoot);if(Object.prototype.hasOwnProperty.call(bucket.threadOwners||{},id)){allowed=true;break;}}
    if(!allowed)throw Object.assign(new Error("Чат не относится к открытым проектам Canvas или ассистенту."),{code:"ADVISOR_CHAT_NOT_ALLOWED"});
    return id;
  }
  async readAdvisorChat(args={},actor={}){
    this.chatReader||=new(require("./chat-reader").AdvisorChatReader)(this);return this.chatReader.read(args,actor);
  }
  async readRoleChat({role,assignmentId,workItemId,threadId=null,offset=null}={}){
    let id,pendingQuestion=null,threads=[],passport=null;
    if(role==="analyst"){
      const entry=await this.analysis.entry(String(assignmentId||""));if(entry.projectId)await this.analysis.project(entry.projectId);id=entry.threadId;pendingQuestion=entry.pendingQuestion?.status==="open"?entry.pendingQuestion:null;
    }else if(role==="executor"){
      const {item}=await this.openWorkItem(workItemId);passport=item.acceptedLaunch||item.launchPassport||null;
      if(!item.launchResult)return {messages:[],threads:[],passport,pendingQuestion:null,nextOffset:null};
      const owned=await this.activity.threads(workItemId);threads=owned.threads;pendingQuestion=owned.pendingQuestion;
      const selected=threadId?threads.find(entry=>entry.threadId===threadId):[...threads].reverse().find(entry=>entry.role==="executor")||threads.at(-1);
      if(threadId&&!selected)throw Object.assign(new Error("Чат не относится к этому запуску."),{code:"ADVISOR_CHAT_NOT_ALLOWED"});id=selected?.threadId;
    }else throw Object.assign(new Error("Выберите Аналитика или Исполнителя."),{code:"INVALID_ADVISOR_ROLE"});
    if(!id)return {messages:[],threads,passport,pendingQuestion,nextOffset:null};
    await this.connectionService.ensureAuthenticated();const response=await this.connectionService.getRpc().request("thread/read",{threadId:id,includeTurns:true});
    const messages=(response.thread?.turns||[]).flatMap(turn=>(turn.items||[]).map(item=>toMessage(item,turn.completedAt||turn.startedAt||null)).filter(item=>item?.text)).map((item,ordinal)=>({...item,ordinal}));
    const start=offset==null?Math.max(0,messages.length-50):Math.max(0,Math.min(messages.length,Number(offset)||0));
    return {threadId:id,threads,passport,pendingQuestion,total:messages.length,offset:start,nextOffset:start>0?Math.max(0,start-50):null,messages:messages.slice(start,start+50)};
  }
  async sendRoleMessage({role,assignmentId,workItemId,text,questionId,questionRevision,clientMessageId}={}){
    if(role==="analyst"){if(questionId)return this.direct.answer({assignmentId,questionId,questionRevision,answer:text,approved:true});return this.analysis.followup({assignmentId,text});}
    if(role==="executor"&&questionId)return this.activity.answer({workItemId,questionId,questionRevision,answer:text,approved:true});
    throw Object.assign(new Error("Свободное сообщение исполнителю не продолжает внедрение. Ответьте на действующий вопрос или откройте Центр задач."),{code:"ADVISOR_ROLE_QUESTION_REQUIRED"});
  }
  async executeLiveTool(item){
    const argumentsSnapshot=validateLiveArguments(item.name,item.arguments);
    const effect=!/^(read_|list_|find_)/.test(item.name)&&item.name!=="ack_advisor_attention"&&!(item.name==="advance_canvas_work"&&argumentsSnapshot.action==="read");
    try{
      const result=await this._executeLiveTool(item);
      if(effect&&(result?.state==="uncertain"||result?.outcome==="unknown"||result?.accepted===false))this.uncertainToolCalls?.add(item.call_id);
      return result;
    }catch(error){
      // A failed native dispatch may have committed. Conservatively retain the
      // attention until a later read reconciles it; never turn failure into ACK.
      if(effect&&error.nativeDispatchNotStarted!==true)this.uncertainToolCalls?.add(item.call_id);
      throw error;
    }
  }
  async _executeLiveTool(item){const args=validateLiveArguments(item.name,item.arguments),originSessionId=item.originSessionId||this.live.sessionId;
    
    const actor={role:"advisor",instructionSet:originSessionId?.startsWith("codex:")?this.manifestStore.value.advisorInstructionSet??null:this.liveInstructionSet??null,requestId:`${originSessionId}:${item.call_id}`,threadId:item.threadId,turnId:item.turnId,inputId:Object.hasOwn(item,"inputId")?item.inputId:this.currentInputId||null,assertCurrent:item.assertCurrent};
    if(item.assertCurrent&&((args.approved===true&&["start_advisor_direct_work","answer_advisor_direct_question","launch_advisor_work","launch_advisor_work_current","answer_advisor_question","answer_advisor_inbox_question"].includes(item.name))||item.name==="set_advisor_notification_preferences"))await this.canvasBridge.requireHuman(actor);
    if(this.confirmProjectAction&&item.assertCurrent&&args.approved===true&&["launch_advisor_work","launch_advisor_work_current"].includes(item.name)){
      const {item:work}=await this.openWorkItem(args.workItemId);
      await this.canvasBridge.confirmProjectAction(actor,{action:"Запустить внедрение",projectId:work.projectId,targetId:work.id,title:work.title,details:JSON.stringify({route:args.route,settingsMode:args.settingsMode,settingsOverride:args.settingsOverride,questionMode:args.questionMode,instruction:work.description,clarifications:work.clarifications})});
    }
    if(this.confirmProjectAction&&item.assertCurrent&&(item.name==="start_advisor_direct_work"&&args.approved===true||item.name==="send_advisor_analysis_message")){
      const entry=await this.analysis.entry(args.assignmentId);
      if(item.name==="start_advisor_direct_work"||entry.mode==="direct")
        await this.canvasBridge.confirmProjectAction(actor,{action:item.name==="start_advisor_direct_work"?"Запустить прямое выполнение":"Продолжить прямое выполнение",projectId:entry.projectId,targetId:entry.id,title:entry.title,details:args.request||args.text});
    }
    if(this.confirmProjectAction&&item.assertCurrent&&args.approved===true&&["answer_advisor_question","answer_advisor_direct_question"].includes(item.name)){
      const work=args.workItemId?(await this.openWorkItem(args.workItemId)).item:await this.analysis.entry(args.assignmentId);
      await this.canvasBridge.confirmProjectAction(actor,{action:"Передать ответ пользователя",projectId:work.projectId,targetId:args.questionId,title:work.title,details:args.answer});
    }
    if(item.name==="read_advisor_questions")return this.questionView.readForModel(args);
    if(item.name==="answer_advisor_inbox_question")return this.questionView.answer({questionKey:args.questionKey,answer:args.answer,approved:args.approved===true,acceptOnly:true,actor});
    if(item.name==="read_canvas_manual")return this.canvasBridge.manual(args,actor);
    if(item.name==="read_canvas_control")return this.canvasBridge.controlRead(args,actor);
    if(item.name==="control_canvas_execution")return this.canvasBridge.control(args,actor);
    if(item.name==="prepare_canvas_work")return this.workPreparation.prepare(args,actor,this.canvasBridge);
    if(item.name==="launch_canvas_work")return this.workPreparation.launch(args,actor,this.canvasBridge);
    if(item.name==="advance_canvas_work")return this.workSteps.change(args,actor);
    if(item.name==='set_assistant_voice_state'){if(!this.voiceController)throw Error('Голосовой контроллер недоступен.');return this.voiceController.modelState(args,actor,this.canvasBridge);}
    if(item.name==="set_assistant_request")return this.conditionalRequests.change(args,actor,this.canvasBridge);
    if(item.name==="set_assistant_policy")return this.operatingPolicy.set(args,actor,this.canvasBridge);
    if(item.name==="read_advisor_context")return this.canvasBridge.contextRead(args,actor);
    if(item.name==="save_advisor_record")return this.saveRecord(args,actor);
    if(item.name==="archive_advisor_record")return this.archiveRecord(args,actor);
    if(item.name==="set_advisor_notification_preferences"){
      const patch=notificationPatch(args.patch||{});return Object.keys(patch).length?this.setBehavior(patch):this.settingsStore.get();
    }
    if(item.name==="start_advisor_direct_work")return this.direct.begin({...args,acceptOnly:true});
    if(item.name==="answer_advisor_direct_question")return this.direct.answer({...args,acceptOnly:true});
    if(item.name==="list_advisor_materials"){const all=await this.materials.list(),offset=Math.max(0,Number(args.offset)||0),limit=Math.min(10,Math.max(1,Number(args.limit)||10));return {total:all.length,nextOffset:offset+limit<all.length?offset+limit:null,materials:all.slice(offset,offset+limit).map(({id,name,kind,size,projectId,links,createdAt})=>({id,name,kind,size,projectId,links,createdAt}))};}
    if(item.name==="bind_advisor_materials"){const {item:work}=await this.openWorkItem(args.workItemId);if(work.launchPassport||work.acceptedLaunch)throw Object.assign(new Error("Материалы уже передаваемой задачи менять нельзя."),{code:"ADVISOR_WORK_ALREADY_LAUNCHED"});await this.materials.bind(args.materialIds,work.id,args.purpose,work.projectId);this.publish();return {bound:true,workItemId:work.id};}
    if(item.name==="analyze_advisor_materials")return this.analysis.start({request:args.request,projectId:args.projectId,materialIds:args.materialIds,requestId:`materials:${originSessionId}:${item.call_id}`,originSessionId,acceptOnly:true});
    if(item.name==="clarify_advisor_work"){await this.openWorkItem(args.workItemId);await this.documents.clarifyWorkItem(args.workItemId,{id:`${originSessionId}:${item.call_id}`,text:args.text});this.publish();return {saved:true,workItemId:args.workItemId};}
    if(item.name==="read_advisor_work_items")return this.readWorkItems(args);
    if(item.name==="set_advisor_focus")return this.setWorkItemFocus(args);
    if(item.name==="save_advisor_assignment")return this.saveWorkItem(args,item);
    if(item.name==="start_advisor_intent")return this.analysis.startIntent({workItemId:args.workItemId,request:args.request,requestId:`live:${originSessionId}:${item.call_id}`,originSessionId:originSessionId,acceptOnly:true});
    if(item.name==="read_advisor_intent")return this.readWorkItemIntent(args.workItemId);
    if(item.name==="check_advisor_intent")return this.analysis.startIntentReview({workItemId:args.workItemId,originSessionId:originSessionId,acceptOnly:true});
    if(item.name==="read_project_launch_settings")return this.projectLauncher.settings(args.projectId);
    if(item.name==="launch_advisor_work_current")return this.projectLauncher.launch({...args,settingsMode:"current",assertCurrent:item.assertCurrent});
    if(item.name==="launch_advisor_work")return this.projectLauncher.launch({...args,assertCurrent:item.assertCurrent});
    if(item.name==="read_advisor_work_activity")return this.activity.read(args.workItemId);
    if(item.name==="read_advisor_work_journal")return this.activity.journal(args);
    if(item.name==="answer_advisor_question")return this.activity.answer(args);
    if(item.name==="read_advisor_inbox")return this.canvasBridge.attentionRead(args,actor);
    if(item.name==="ack_advisor_attention")return this.canvasBridge.attentionAck(args,actor);
    if(item.name==="find_advisor_chats")return this.findAdvisorChats(args);
    if(item.name==="read_advisor_chat")return this.readAdvisorChat(args,actor);
    if(item.name==="start_advisor_analysis"){
      const sourceId=this.stream?.advisorFrame?.eventSourceId;
      if(sourceId?.startsWith("project:incident:")){
        const existing=(await this.documents.get("assignments")).entries.find(entry=>entry.id===sourceId.slice("project:".length)&&entry.kind==="advisor-analysis"&&entry.projectId===args.projectId);
        if(existing)return {...this.analysis.receipt(existing),reusedIncidentAnalysis:true};
      }
      return this.analysis.start({projectId:args.projectId,request:args.request,requestId:`live:${originSessionId}:${item.call_id}`,originSessionId,acceptOnly:true});
    }
    if(item.name==="send_advisor_analysis_message")return this.analysis.followup({...args,originSessionId:originSessionId,acceptOnly:true});
    if(item.name==="read_advisor_analysis")return this.analysis.read(args.assignmentId);
    if(item.name==="read_canvas_capabilities")return LIVE_CAPABILITIES;
    if(item.name==="read_advisor_document"){
      const document=await this.workingDocuments.read(args.document,{actor,projectId:args.projectId,workItemId:args.workItemId});
      if(args.document==="assignments"){const open=new Set((await this.liveProjectRoots()).map(root=>root.projectId));document.entries=document.entries.filter(entry=>!entry.projectId||open.has(entry.projectId));}
      return liveDocumentPage(args.document,document,args);
    }
    if(item.name==="read_canvas_overview")return liveOverviewPage(await this.liveOverview(),args);
    if(item.name==="read_canvas_project")return liveProjectPage(await this.liveOverview(),args);
    if(item.name==="read_implementation_map")return this.liveImplementation("status",args);
    if(item.name==="read_technical_capsule")return this.liveImplementation("document",args);
    if(item.name==="list_accessible_roots")return this.liveFiles.roots(args);
    if(item.name==="list_files")return this.liveFiles.list(args);
    if(item.name==="read_file")return this.liveFiles.read(args);
    if(item.name!=="save_advisor_note")throw Object.assign(new Error("Недоступный инструмент Live."),{code:"UNKNOWN_LIVE_TOOL"});
    const title=String(args.title||"").trim().slice(0,200),description=String(args.text??args.description??"").trim().slice(0,10000);
    if(!title||!description)throw Object.assign(new Error("Нужны название и текст."),{code:"INVALID_LIVE_ENTRY"});
    if(item.name==="save_advisor_note")return this.saveRecord({document:"notes",title,text:description},actor);
  }
  captureLiveFrame(){return {account:this.accountGeneration(),epoch:this.manifestStore.value?.conversationEpoch,profile:this.settingsStore.value?.profileId,workspace:JSON.stringify(this.workspaceSnapshot?.()||null)};}
  assertLiveIdentity(frame){if(frame&&["account","epoch","profile"].some(key=>this.captureLiveFrame()[key]!==frame[key]))throw Object.assign(Error("Область Live-сеанса изменилась."),{code:"STALE_ADVISOR_TOOL"});}
  assertLiveFrame(frame,sessionId){if(this.live.sessionId!==sessionId||JSON.stringify(this.captureLiveFrame())!==JSON.stringify(frame))throw Object.assign(Error("Live-сеанс или его область изменились."),{code:"STALE_ADVISOR_TOOL"});}
  async handleLiveEvent({sessionId,event}={}){
    if(!sessionId||sessionId!==this.live.sessionId||!event||typeof event!=="object")return [];
    try{this.assertLiveIdentity(this.liveFrame);}catch(_){for(const timer of Object.values(this.liveTranscriptTimers))clearTimeout(timer);this.liveTranscript={user:"",assistant:""};this.liveTranscriptIds={};this.live={...this.live,state:"unavailable",reason:"context_changed",sessionId:null};this.publish();return [];}
    const eventId=String(event.event_id||"");if(eventId){if(this.liveEventIds.has(eventId))return [];this.liveEventIds.add(eventId);if(this.liveEventIds.size>3000)this.liveEventIds.delete(this.liveEventIds.values().next().value);}
    if(event.type==="session.started"){
      if(this.liveStartedSessionId===sessionId)return [];
      this.liveStartedSessionId=sessionId;this.live={...this.live,state:"active",reason:null};this.publish();
      if(this.liveReadyConfirmation!=="speech")return [];
      return [{type:"session.instructions.append",event_id:`ready:${sessionId}`,delegation_id:null,content:instructions.conversationInstructions.resolve(this.liveInstructionSet)("liveReady")}];
    }
    if(event.type==="session.usage.updated"){this.live={...this.live,usageSeconds:Number(event.usage?.seconds||0)};this.publish();return [];}
    if(event.type==="session.closed"){await Promise.all([this.flushLiveTranscript("user"),this.flushLiveTranscript("assistant")]);await Promise.all([...this.liveTranscriptWrites]);this.live={state:"unavailable",reason:String(event.reason||"closed"),sessionId:null,usageSeconds:Number(event.usage?.seconds||this.live.usageSeconds||0)};this.publish();return [];}
    if(event.type==="error"){this.lastError={code:String(event.error?.code||"LIVE_EVENT_ERROR"),message:String(event.error?.message||"Ошибка Live-сеанса")};this.publish();return [];}
    if(event.type==="session.input_transcript.delta"||event.type==="session.output_transcript.delta"){
      const role=event.type==="session.input_transcript.delta"?"user":"assistant",delta=String(event.delta||"");if(!delta)return [];
      if(!this.liveTranscriptIds[role])this.liveTranscriptIds[role]=`live:${sessionId}:${crypto.randomUUID()}`;if(role==="user")this.lastLiveUserInputId=this.liveTranscriptIds[role];
      this.liveTranscript[role]+=delta;this.emit("live-transcript",{role,segmentId:this.liveTranscriptIds[role],delta});clearTimeout(this.liveTranscriptTimers[role]);this.liveTranscriptTimers[role]=setTimeout(()=>this.flushLiveTranscript(role).catch(()=>{}),1800);return [];
    }
    if(event.type!=="response.event")return [];
    const inner=event.event||{},key=String(event.delegation_id||inner.response_id||inner.response?.id||"default");
    this.liveFinishedDelegations||=new Set();this.liveCompletedResponses||=new Set();
    const responseId=String(inner.response_id||inner.response?.id||"");
    if(this.liveFinishedDelegations.has(key)||responseId&&this.liveCompletedResponses.has(key+"\0"+responseId))return [];
    this.liveResponseFrames||=new Map();
    if(!this.liveResponseFrames.has(key)){
      if(this.liveResponseFrames.size>=256)throw Object.assign(Error("Слишком много незавершённых голосовых обращений."),{code:"LIVE_DELEGATIONS_LIMIT"});
      const inputId=!this.liveNotificationFrame&&this.lastLiveUserInputId!==this.liveConsumedInputId?this.lastLiveUserInputId:null;
      this.liveResponseFrames.set(key,{base:this.captureLiveFrame(),inputId:inputId||null});
      if(inputId)this.liveConsumedInputId=inputId;
    }
    const responseFrame=this.liveResponseFrames.get(key);
    if(inner.type==="response.output_item.done"&&inner.item?.type==="function_call"){
      const callId=String(inner.item.call_id||"");if(!callId||this.liveToolCalls.has(callId))return [];this.liveToolCalls.add(callId);const pending=this.livePending.get(key)||[];pending.push({...inner.item,originSessionId:sessionId,inputId:responseFrame.inputId,assertCurrent:()=>this.assertLiveFrame(responseFrame.base,sessionId)});this.livePending.set(key,pending);return [];
    }
    if(inner.type!=="response.completed")return [];
    const pending=this.livePending.get(key)||[];this.livePending.delete(key);
    if(responseId){this.liveCompletedResponses.add(key+"\0"+responseId);if(this.liveCompletedResponses.size>3000)this.liveCompletedResponses.delete(this.liveCompletedResponses.values().next().value);}
    // response.completed finishes one backend response, not the delegation:
    // tools cause another response with the same original human authority.
    if(!pending.length){this.liveResponseFrames.delete(key);this.liveFinishedDelegations.add(key);if(this.liveFinishedDelegations.size>3000)this.liveFinishedDelegations.delete(this.liveFinishedDelegations.values().next().value);return [];}
    await this.flushLiveTranscript("user");await Promise.all([...this.liveTranscriptWrites]);
    const outgoing=[];for(const item of pending){let result;try{result={ok:true,value:await this.executeLiveTool(item)};}catch(error){result={ok:false,error:{code:String(error.code||"LIVE_TOOL_FAILED"),message:String(error.message||error).slice(0,600)}};}let command={type:"response.item.create",event_id:crypto.randomUUID(),item:{type:"function_call_output",call_id:item.call_id,output:JSON.stringify(result)}};if(Buffer.byteLength(JSON.stringify(command),"utf8")>LIVE_MESSAGE_MAX_BYTES)command={...command,item:{...command.item,output:JSON.stringify({ok:false,error:{code:"LIVE_RESULT_TOO_LARGE",message:"Ответ не помещается в канал. Запросите более узкую часть данных или следующую страницу."}})}};outgoing.push(command);}
    outgoing.push({type:"response.create",event_id:crypto.randomUUID()});return outgoing;
  }
  async abandonLive({reason="connection_lost"}={}){this.liveStartGeneration=(this.liveStartGeneration||0)+1;await Promise.all([this.flushLiveTranscript("user"),this.flushLiveTranscript("assistant")]);await Promise.all([...this.liveTranscriptWrites]);this.live={...this.live,state:"unavailable",reason:String(reason),sessionId:null};this.publish();return {stopped:true};}
  async attachRoot(root,options){const result=await this.scopes.attach(root,options);this.publish();return result;}
  async detachRoot(grantId,expectedRevision){if(this.busy||this.actions?.state().running.length)throw Object.assign(new Error("Дождитесь завершения текущего действия."),{code:"ADVISOR_BUSY"});const result=await this.scopes.detach(grantId,expectedRevision);this.publish();return result;}
  async runProjectAction(input){if(!this.actions)throw Object.assign(new Error("Project actions are not configured."),{code:"ACTIONS_UNAVAILABLE"});if(this.busy)throw Object.assign(new Error("Дождитесь завершения текущего ответа."),{code:"ADVISOR_BUSY"});this.publish();try{return await this.actions.run(input||{});}finally{this.publish();}}
  stopAction(actionRunId){if(!this.actions)return {requested:false};const result=this.actions.stop(actionRunId);this.publish();return result;}
  bindRealtimeRpc(rpc){if(!rpc||this.boundRealtimeRpc===rpc)return;if(this.boundRealtimeRpc&&this.realtimeNotification)this.boundRealtimeRpc.off?.("notification",this.realtimeNotification);this.boundRealtimeRpc=rpc;this.realtimeNotification=message=>{this.direct.handleNotification(message);this.handleRealtimeNotification(message);};rpc.on("notification",this.realtimeNotification);}
  assertToolFrame(params,{stream=this.stream,frame=stream?.advisorFrame,starting=false}={}){
    const manifest=this.manifestStore.value,active=stream?.active;
    if(!this.busy||!frame||this.stream!==stream||frame.threadId!==params.threadId||manifest?.advisorThreadId!==frame.threadId||manifest.conversationEpoch!==frame.conversationEpoch||this.currentInputId!==frame.inputId||this.stopGeneration!==frame.stopGeneration||this.accountGeneration()!==frame.accountGeneration||!starting&&(!params.turnId||!active||active.settled||active.threadId!==params.threadId||active.turnId!==params.turnId))throw Object.assign(new Error("Ход ассистента уже закончился или изменился."),{code:"STALE_ADVISOR_TOOL"});
  }
  handleServerRequest(request){
    if(request?.method!=="item/tool/call")return false;
    if(this.backgroundEvents.handleServerRequest(request))return true;
    if(this.direct.handleServerRequest(request))return true;
    if(this.analysis.handleServerRequest(request))return true;
    const params=request.params||{},manifest=this.manifestStore.value;
    if(!manifest?.advisorThreadId||String(params.threadId||"")!==String(manifest.advisorThreadId))return false;
    const rpc=this.connectionService.getRpc(),respond=(success,value)=>rpc.respond(request.id,{contentItems:[{type:"inputText",text:typeof value==="string"?value:JSON.stringify(value)}],success});
    Promise.resolve().then(async()=>{
      if(params.namespace!=="advisor")throw Object.assign(new Error("Unknown advisor tool namespace."),{code:"UNKNOWN_ADVISOR_TOOL"});
      const stream=this.stream,frame=stream?.advisorFrame;let instructionSerial;
      const assertCurrent=()=>{this.assertToolFrame(params,{stream,frame});if(instructionSerial!==undefined&&(this.instructionInvalidationSerial||0)!==instructionSerial)throw Object.assign(Error("Контекст изменился после принятия команды."),{code:"ADVISOR_CONTEXT_STALE"});};assertCurrent();
      const args=validateAdvisorArguments(params.tool,params.arguments);
      await this.restoreActiveCodexContext(rpc,stream,assertCurrent);instructionSerial=this.instructionInvalidationSerial||0;assertCurrent();
      const actor={role:"advisor",requestId:`codex:${params.threadId}:${params.turnId}:${params.callId||request.id}`,threadId:params.threadId,turnId:params.turnId,inputId:this.currentInputId,assertCurrent};
      if(params.tool==="read_document")return this.workingDocuments.read(args.document,{actor});
      if(params.tool==="mutate_document")return this.mutateDocument(args,actor);
      if(params.tool==="read_global_overview")return this.overview();
      if([...LIVE_TOOLS,...BRIDGE_TOOLS].some(tool=>tool.name===params.tool)){
        return this.executeLiveTool({name:params.tool,arguments:args,call_id:String(params.callId||request.id),threadId:params.threadId,turnId:params.turnId,originSessionId:`codex:${params.threadId}:${params.turnId}`,assertCurrent});
      }
      throw Object.assign(new Error("Unknown advisor tool."),{code:"UNKNOWN_ADVISOR_TOOL"});
    }).then(result=>respond(true,result)).catch(error=>respond(false,{code:String(error?.code||"ADVISOR_TOOL_FAILED"),message:String(error?.message||error)}));
    return true;
  }
  handleRealtimeNotification({method,params={}}={}){
    this.nativeToolObserver.observe({method,params});
    const manifest=this.manifestStore.value;if(params.threadId&&manifest?.advisorThreadId&&String(params.threadId)!==String(manifest.advisorThreadId))return;
    if(method==="thread/compacted"||method==="item/completed"&&params.item?.type==="contextCompaction"){
      // Notifications are shared by all native workers. A missing address is
      // not evidence that this principal conversation was compacted.
      const threadId=params.threadId||params.item?.threadId;
      if(!manifest?.advisorThreadId||!threadId||String(threadId)!==String(manifest.advisorThreadId))return;
      void this.invalidateInstructionContext().catch(error=>{this.lastError={code:error.code||"ADVISOR_CONTEXT_INVALIDATION_FAILED",message:error.message};});return;
    }
    if(method==="thread/realtime/started"){this.realtime={state:"connecting",reason:null,sessionId:params.realtimeSessionId||null,threadId:params.threadId||manifest?.advisorThreadId||null,version:params.version||null};this.realtimeWaiter?.started?.(params);this.publish();return;}
    if(method==="thread/realtime/sdp"){this.realtimeWaiter?.sdp?.(params.sdp);return;}
    if(method==="thread/realtime/transcript/done"){const role=String(params.role||"").toLowerCase(),kind=role.includes("assistant")?"assistantMessage":"userMessage",inputMode="voice",text=String(params.text||"").trim();if(text)this.timeline.append({eventId:`realtime:${this.realtime.sessionId||"session"}:${++this.realtimeSequence}`,threadId:params.threadId||manifest?.advisorThreadId,kind,inputMode,text,status:"final"}).then(()=>this.publish()).catch(()=>{});return;}
    if(method==="thread/realtime/error"){const reason=String(params.error?.message||params.message||params.reason||"realtime_error");this.realtime={state:"unavailable",reason,sessionId:null,threadId:manifest?.advisorThreadId||null};this.realtimeWaiter?.error?.(Object.assign(new Error(reason),{code:"REALTIME_ERROR"}));this.realtimeWaiter=null;this.publish();return;}
    if(method==="thread/realtime/closed"){this.realtime={state:"unavailable",reason:params.reason||"closed",sessionId:null,threadId:manifest?.advisorThreadId||null};this.publish();}
  }
  async startRealtime({clientRequestId,offerSdp}={}){
    await this.ensureInitialized();if(!String(offerSdp||"").trim()||String(offerSdp).length>2_000_000)throw Object.assign(new Error("Invalid WebRTC offer."),{code:"INVALID_REALTIME_OFFER"});if(this.busy)throw Object.assign(new Error("Дождитесь завершения текстового ответа."),{code:"ADVISOR_BUSY"});
    const threadId=await this.ensureThread();await this.connectionService.ensureAuthenticated();const rpc=this.connectionService.getRpc();await this.deliverCodexContext(rpc,threadId,await this.settingsStore.get(),await this.documents.list(),await this.overview());this.bindRealtimeRpc(rpc);this.realtime={state:"connecting",reason:null,sessionId:null,threadId};this.publish();
    let settleSdp,settleError,timer;const answer=new Promise((resolve,reject)=>{timer=setTimeout(()=>reject(Object.assign(new Error("Realtime SDP answer timed out."),{code:"REALTIME_TIMEOUT"})),30000);settleSdp=value=>{clearTimeout(timer);resolve(value);};settleError=error=>{clearTimeout(timer);reject(error);};});this.realtimeWaiter={sdp:settleSdp,error:settleError,started:()=>{}};
    try{await rpc.request("thread/realtime/start",{threadId,version:"v3",outputModality:"audio",transport:{type:"webrtc",sdp:String(offerSdp)},initialItems:[],includeStartupContext:true},30000);const answerSdp=await answer;this.realtime={...this.realtime,state:"active",reason:null,clientRequestId:String(clientRequestId||"")};this.realtimeWaiter=null;this.publish();return {threadId,realtimeSessionId:this.realtime.sessionId,answerSdp};}
    catch(error){clearTimeout(timer);settleError?.(error);answer.catch(()=>{});this.realtimeWaiter=null;this.realtime={state:"unavailable",reason:String(error?.technicalMessage||error?.message||error),sessionId:null,threadId};this.publish();throw error;}
  }
  async appendRealtimeText({clientMessageId,text}={}){const value=String(text||"").trim();if(this.realtime.state!=="active")throw Object.assign(new Error("Realtime session is not active."),{code:"REALTIME_NOT_ACTIVE"});const event=await this.timeline.append({eventId:String(clientMessageId||crypto.randomUUID()),threadId:this.realtime.threadId,kind:"userMessage",inputMode:"text",text:value,status:"final"});if(event.duplicate)return this.publicState();try{await this.connectionService.getRpc().request("thread/realtime/appendText",{threadId:this.realtime.threadId,text:value,clientMessageId:String(clientMessageId||"")});return this.publicState();}catch(error){this.lastError={code:"REALTIME_APPEND_FAILED",message:String(error?.technicalMessage||error?.message||error)};this.publish();throw error;}}
  async stopRealtime({reason="user"}={}){if(!["active","connecting"].includes(this.realtime.state))return {stopped:false};const threadId=this.realtime.threadId;try{await this.connectionService.getRpc().request("thread/realtime/stop",{threadId});}finally{this.realtime={state:"unavailable",reason:String(reason),sessionId:null,threadId};this.publish();}return {stopped:true,threadId};}
  async exportTimeline(filePath){await this.ensureInitialized();const [manifest,index,events]=await Promise.all([this.manifestStore.get(),this.timeline.indexStore.get(),this.timeline.all()]);return exportAdvisorTimeline({filePath,events,threadId:manifest.advisorThreadId,generation:index.generation});}
  async previewFullReset(){await this.ensureInitialized();const [manifest,settings,documents,timelineIndex,auditIndex]=await Promise.all([this.manifestStore.get(),this.settingsStore.get(),this.documents.list(),this.timeline.indexStore.get(),this.audit.indexStore.get()]),runningActions=this.actions?.state().running||[],activeAnalyses=[...new Set((documents.assignments?.entries||[]).filter(item=>item.kind==="advisor-analysis"&&!item.projectId&&!item.workItemId&&["preparing","starting","running","unconfirmed"].includes(item.state)).map(item=>item.id))];const counts={timeline:timelineIndex.eventCount,audit:auditIndex.eventCount,...Object.fromEntries(Object.entries(documents).map(([name,value])=>[name,(value.entries||[]).length]))};const scopeDigest=crypto.createHash("sha256").update(JSON.stringify({threadId:manifest.advisorThreadId,manifestRevision:manifest.revision,settingsRevision:settings.revision,documentRevisions:Object.fromEntries(Object.entries(documents).map(([name,value])=>[name,value.revision])),counts,busy:this.busy,runningActionIds:runningActions.map(item=>item.actionRunId).sort(),activeAnalyses})).digest("hex"),preview={previewId:crypto.randomUUID(),createdAt:new Date(this.clock()).toISOString(),expiresAt:new Date(this.clock()+300000).toISOString(),scopeDigest,counts,unresolvedRefs:[...runningActions.map(item=>({kind:"action",id:item.actionRunId})),...activeAnalyses.map(id=>({kind:"analysis",id}))],clears:["personalConversation","personalNotes","personalMemory","personalAnalyst"],preserves:["settings","profile","attachedScopes","permissions","prohibitions","workItems","projectAnalysts","materials","activityInbox","audit"],blocked:this.busy||this.conversationChanging||this.resetting||["active","connecting"].includes(this.live.state)||this.realtime.state==="active"||activeAnalyses.length>0,upstreamDeletion:"not_probed"};this.resetPreviews.set(preview.previewId,preview);return preview;}
  async confirmFullReset({previewId,scopeDigest,decision}={}){
    if(decision!=="confirm")return {cancelled:true};const preview=this.resetPreviews.get(String(previewId||""));if(!preview||preview.scopeDigest!==scopeDigest||Date.parse(preview.expiresAt)<=this.clock())throw Object.assign(new Error("Состояние сброса изменилось."),{code:"STALE_RESET_PREVIEW"});
    if(this.busy||preview.blocked||this.resetting)throw Object.assign(new Error("Сначала завершите текущий разговор."),{code:"RESET_BLOCKED"});const fresh=await this.previewFullReset();if(fresh.scopeDigest!==scopeDigest)throw Object.assign(new Error("Состояние ассистента изменилось после просмотра."),{code:"STALE_RESET_PREVIEW"});
    this.resetting=true;try{const manifest=await this.manifestStore.get(),documents=await this.documents.list(),result=await this.newConversation(),archive=path.join(this.dataRoot,"archives",result.archiveId,"documents.json");await require("node:fs/promises").writeFile(archive,JSON.stringify(documents),{flag:"wx"});await this.documents.resetForFullReset();this.resetPreviews.clear();return {reset:true,oldThreadId:manifest.advisorThreadId,archiveId:result.archiveId,upstreamDeleted:false,upstreamDeletion:"not_probed"};}finally{this.resetting=false;this.publish();}
  }
}

module.exports={AdvisorRuntime,PROFILE_IDS,DEVELOPER_CONTRACT,ADVISOR_DYNAMIC_TOOLS,initialSettings,initialManifest,threadIdFrom};




