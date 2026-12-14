const {app, BrowserWindow, Notification, dialog, ipcMain, shell, Menu, autoUpdater, crashReporter, safeStorage} = require("electron");
const fs = require("fs/promises");
const fsSync = require("fs");
const {constants: fsConstants} = require("fs");
const path = require("path");
const {randomUUID,createHash} = require("crypto");
const {continuationTextFor}=require("./project-workflow/executor-continuation");
const {acceptedAnswerContext}=require("./project-workflow/accepted-answer-context");
const {execFile} = require("child_process");
const {AsyncLocalStorage} = require("async_hooks");
const {CodexProcessManager} = require("./codex/process-manager");
const {CodexConnectionService} = require("./codex/connection-service");
const {ProjectContextService} = require("./codex/project-context-service");
const {CodexChatService} = require("./codex/chat-service");
const {captureProjectHtml} = require("./codex/project-html-capture");
const {OrdinaryQueueStore} = require("./codex/ordinary-queue-store");
const {CodexSettingsService} = require("./codex/codex-settings-service");
const {ModelCatalogService} = require("./codex/model-catalog-service");
const {PermissionPolicyService} = require("./codex/permission-policy-service");
const {AttachmentService} = require("./codex/attachment-service");
const {DocumentExtractionService} = require("./codex/document-extraction-service");
const {ApprovalService} = require("./codex/approval-service");
const {ThreadRegistry} = require("./codex/thread-registry");
const {ChatRecoveryJournal}=require("./codex/chat-recovery-journal");
const {ThreadObservationCoordinator}=require("./codex/thread-observation-coordinator");
const {ThreadHistoryService} = require("./codex/thread-history-service");
const {ThreadEventRouter} = require("./codex/thread-event-router");
const {UsageStatisticsStore} = require("./codex/usage-statistics-store");
const {UsageStatisticsService} = require("./codex/usage-statistics-service");
const {AccountSwitchService}=require("./codex/account-switch-service");
const {CanvasContextService} = require("./codex/canvas-context-service");
const {CanvasDocumentAccessService}=require("./codex/canvas-document-access-service");
const {normalizeCanvasState,resolveCanvasAttachments}=require("./documents/document-reference-service");
const {DocumentCollectionService}=require("./documents/document-collection-service");
const {DocumentExportService,readPortablePackage}=require("./documents/document-export-service");
const {ImplementationDocumentService}=require("./documents/implementation-document-service");
const {CODEX_CONFIG} = require("./codex/config");
const {registerCodexIpc} = require("./ipc/codex");
const {registerCodeMapIpc} = require("./ipc/code-map");
const {registerImplementationMapIpc} = require("./ipc/implementation-map");
const {registerAuthoredMapIpc} = require("./ipc/authored-implementation-map");
const {registerImplementationMapMoveIpc} = require("./ipc/implementation-map-move");
const {registerImplementationProjectionIpc} = require("./ipc/implementation-projection");
const {ImplementationMapReadFacade} = require("./implementation-map/read-facade");
const {ImplementationMapService} = require("./implementation-map/implementation-map-service");
const {AuthoredMapJob} = require("./implementation-map/authored-map-job");
const {InputSnapshotService} = require("./implementation-map/input-snapshot");
const {HistoryStore} = require("./implementation-map/history-store");
const {ImplementationMapEventStream} = require("./implementation-map/event-stream");
const {approvedAdaptersFor} = require("./implementation-map/approved-adapter-registry");
const {createProductionAdapterResolver} = require("./implementation-map/production-adapter");
const {ProjectModelApprovalStore} = require("./implementation-map/project-model-approval-store");
const {registerImplementationModelApprovalIpc} = require("./ipc/implementation-model-approval");
const {canonicalDigest:implementationMapDigest} = require("./implementation-map/canonical");
const {SourceDriftStore} = require("./implementation-map/source-drift-store");
const {StatusInvalidationStore} = require("./implementation-map/status-invalidation-store");
const {ResultStore} = require("./implementation-map/result-store");
const {StartLedger} = require("./implementation-map/start-ledger");
const {RecoveryStore} = require("./implementation-map/recovery-store");
const {ViewPreferencesStore} = require("./implementation-map/view-preferences-store");
const {registerIdeaArchitectIpc} = require("./ipc/idea-architect");
const {registerIdeaExchangeIpc} = require("./ipc/idea-exchange");
const {registerVoiceIpc}=require("./ipc/voice");
const {registerAdvisorIpc}=require("./ipc/advisor");
const {AdvisorProjectLaunchService}=require("./advisor/project-launch-service");
const {registerConnectionsIpc}=require("./ipc/connections");
const {registerProjectChecksIpc}=require("./ipc/project-checks");
const {registerExperimentalTestingIpc}=require("./ipc/experimental-testing");
const {registerProjectCleanupIpc}=require("./ipc/project-cleanup");
const {registerProjectLoggingIpc}=require("./ipc/project-logging");
const {registerProjectAutotestsIpc}=require("./ipc/project-autotests");
const {VoiceSettingsService}=require("./voice/settings-service");
const {SecureCredentialsService}=require("./connections/secure-credentials-service");
const {VoiceModelManager}=require("./voice/model-manager");
const {WhisperTranscriber}=require("./voice/whisper-transcriber");
const {OpenAITranscriber,OpenRouterTranscriber}=require("./voice/cloud-transcribers");
const {VoiceTranscriptionService}=require("./voice/transcription-service");
const {TtsService}=require("./voice/tts-service");
const {AdvisorRuntime}=require("./advisor/runtime");
const {GlobalOverviewService}=require("./advisor/overview-service");
const {IdeaArchitectService} = require("./idea-architect/service");
const {stageAllows}=require("./idea-architect/stage-policy");
const {writeAtomic}=require("./idea-architect/atomic-store");
const {ExchangeService} = require("./idea-architect/exchange/exchange-service");
const {buildMergePrompt} = require("./idea-architect/exchange/merge-prompt");
const {captureTargetState} = require("./idea-architect/exchange/destination-transaction");
const {WorkflowStore} = require("./continuous-workflow/workflow-store");
const {PRESETS: WORKFLOW_PRESETS} = require("./continuous-workflow/workflow-settings");
const {WorkflowPlan} = require("./continuous-workflow/workflow-plan");
const {WorkflowHumanCheck} = require("./continuous-workflow/workflow-human-check");
const {WorkflowProjection} = require("./continuous-workflow/workflow-projection");
const {ControlCenterControlPlane,buildCapabilities} = require("./continuous-workflow/control-center-control-plane");
const {WorkflowOrchestrator} = require("./continuous-workflow/workflow-orchestrator");
const {TaskConversationService} = require("./continuous-workflow/task-conversation-service");
const {ManagedAccessGrantService} = require("./continuous-workflow/managed-access-grant-service");
const {ManagedSessionRegistry} = require("./continuous-workflow/managed-session-registry");
const {messageProvenance} = require("./continuous-workflow/message-provenance");
const {turnModeModuleFile} = require("./continuous-workflow/workflow-prompts");
const {resolveCanvasStorage} = require("./canvas-data-root");
const {LlmActivityService} = require("./llm-activity-service");
const {OperationStateStore}=require("./operation-state/operation-store");
const {OperationProjectionService}=require("./operation-state/operation-projection");
const {OperationStateService}=require("./operation-state/operation-service");
const {CodexExecutionAuthority,AuxiliaryExecutionAuthority}=require("./operation-state/execution-authorities");
const {OperationNotificationService}=require("./operation-state/operation-notification-service");
const {createProjectRuntimeFactory,IaImmutableDocumentRevisionStore}=require("./project-workflow/project-runtime-factory");
const {ProjectWorkflowStore}=require("./project-workflow/project-store");
const {ProjectOwnerLayout}=require("./project-workflow/project-owner-layout");
const {ProjectCenterControlPlane}=require("./project-workflow/project-center-control-plane");
const {ProjectScheduler,defaultPrompt}=require("./project-workflow/project-scheduler");
const {ProjectRunControl}=require("./project-workflow/project-run-control");
const {ProjectRecoveryService}=require("./project-workflow/project-recovery-service");
const {ProjectWorkPlanner}=require("./project-workflow/project-work-planner");
const {ProjectResultProcessor,resultKind}=require("./project-workflow/project-result-processor");
const {WorkJournalStore}=require("./project-workflow/work-journal-store");
const {AdvisorActivityService}=require("./advisor/activity-service");
const {ProjectDocumentAcceptor}=require("./project-workflow/project-document-acceptor");
const {ProjectMapCoordinator}=require("./project-workflow/project-map-coordinator");
const {ProjectMapDriver}=require("./project-workflow/project-map-driver");
const {ProjectNotificationService}=require("./project-workflow/project-notification-service");
const {getProjectPrompt,applyPlanTargetContract,applyVerificationPlanContract,executionScopeSafety}=require("./project-workflow/project-prompt-registry");
const {ProjectTurnReceiptStore}=require("./project-workflow/project-turn-receipt-store");
const {ProjectContextResolver}=require("./project-workflow/project-context-resolver");
const {buildProjectExecutionEvidence}=require("./project-workflow/project-execution-evidence");
const {modeGuard:projectModeGuard,contextProfile:projectAutonomyContext}=require("./project-workflow/project-autonomy");
const {ProjectPromptStore,ProjectConversationStore}=require("./project-workflow/project-workspace-store");
const {RESULT_SCHEMAS,ADVISOR_DIALOGUE_SCHEMA,validateModelResult,validateAdvisorDialogue}=require("./project-workflow/model-output-contracts");
const {ROLE_NAMES}=require("./project-workflow/authoritative-records");
const {validateProjectDocument,serializeProjectDocument}=require("./project-workflow/strict-json-documents");
const {updateUnifiedSettings,normalizeProjectSettings,runSettingsSnapshot}=require("./project-workflow/unified-project-settings");
const {readVerifiedPackage,compileAcceptedPackage,importAcceptedInputSet}=require("./project-workflow/project-accepted-input-set");
const {ProjectTaskAttachmentStore}=require("./project-workflow/project-task-attachment-store");
const {firstStage:projectFirstStage}=require("./project-workflow/project-task-transfer");
const projectExecutionLoop=require("./operation-state/workflow-execution-loop");
const {CodeMapService} = require("./code-map-service");
const {classifySourcePath} = require("./implementation-map/source-policy");
const {ApplicationLogService} = require("./application-log-service");
const {CrashDiagnostics,installAppCrashDiagnostics,installWindowCrashDiagnostics}=require("./crash-diagnostics");
const {WorkspaceService,ProjectCatalogService,ProjectRuntimeRegistry,ProjectCommandGuard,projectEvent,ResourceCoordinator,ExecutionAdmissionBroker,AtomicJsonStore,installProjectIpcBoundary,ProjectOwnerBindingRegistry,ProjectCloseCoordinator,AppShutdownCoordinator,AccountGenerationBarrier,AccountContinuationCoordinator,AccountDrainAdapter,GlobalControlCenter,NotificationAdapter,SelectedProjectAssembler,ProjectUiSessionStore,ToolQueueStore,ToolAdapterRegistry,ToolQueueCoordinator,createToolQueueControlAdapter,queueRecord,createWorkflowToolAdapter,workflowMapEffectStopped,WorkflowQueueBoundary,createAutotestsToolAdapter,AutotestsQueueBoundary,ProviderAccessBinding,withModelTurnAdmission,acquireModelTurnAdmission}=require("./multi-project");
const {RecoveryService,GitChangeService,AiSafetyService,ReleaseService}=require("./productivity-service");
const {ProjectJsonWatchService}=require("./project-json-watch-service");
const {ProjectCheckStore}=require("./project-checks/store");
const {ProjectCheckTurnContinuationStore}=require("./project-checks/turn-continuation-store");
const {ProjectCheckObservationService}=require("./project-checks/observation-service");
const {ExperimentalTestingStore,PreparationService:ExperimentalPreparationService,VariantService:ExperimentalVariantService,DatasetStore:ExperimentalDatasetStore,PromotionService:ExperimentalPromotionService,ExperimentalTestingService}=require("./experimental-testing");
const {ProjectCleanupStore,CleanupInventoryService,CleanupBuildContractService,CleanupProcessRunner,CleanupWorkspaceService,ProjectCleanupService,MODEL_OUTPUT_SCHEMAS,resolveProjectCleanupStorage}=require("./project-cleanup");
const {ProjectLoggingService}=require("./project-logging/service");
const {ProjectAutotestsService,MODEL_OUTPUT_SCHEMA:AUTOTESTS_OUTPUT_SCHEMA}=require("./project-autotests");
const {ScopeInventoryService}=require("./project-checks/inventory-service");
const {StaticAuditRunner}=require("./project-checks/audit-runner");
const {ProjectCheckSessionService,automaticGrantReviewAllowed}=require("./project-checks/session-service");
const {ProjectChecksControlPlane}=require("./project-checks/control-plane");
const {CanvasScopeService}=require("./project-checks/canvas-scope-service");
const {CapsuleImplementationMapService,IMPLEMENTATION_MAP_OUTPUT_SCHEMA}=require("./project-checks/implementation-map-service");
const {SemanticBranchService,SEMANTIC_BRANCH_OUTPUT_SCHEMA}=require("./project-checks/semantic-branch-service");
const {CriteriaPlanService}=require("./project-checks/criteria-plan-service");
const {PermissionGrantService}=require("./project-checks/permission-grant-service");
const {MethodRunner}=require("./project-checks/method-runner");
const {ChatCheckConversationService}=require("./project-checks/chat-check-conversation-service");
const {QuickPassJournal}=require("./project-checks/quick-pass-journal");
const {FixAnalysisService,CampaignPlanner,CampaignRunner}=require("./project-checks/fix-services");
const {adaptStepCheckTurn}=require("./project-checks/step-check-adapter");
const {ProjectCheckpointService}=require("./project-checks/checkpoint-service");
const {ScopedContextService}=require("./project-checks/scoped-context-service");
const {IsolatedStepExecutor}=require("./project-checks/isolated-step-executor");
const {buildExecutionPromptContext,buildStepCheckPromptContext,stepCheckReadPaths}=require("./project-checks/campaign-prompt-context");
const {CampaignCommitService}=require("./project-checks/campaign-commit-service");
const {ProjectCheckReportService,RetentionService}=require("./project-checks/report-service");
const {AuditMapLayer}=require("./project-checks/audit-map-layer");
const {HttpEvidenceBroker,VisualScenarioAdapter,createElectronVisualCapture,VISUAL_ASSESSMENT_SCHEMA,visualAssessmentAssignment}=require("./project-checks/evidence-adapters");
const {CheckerCatalogService}=require("./project-checks/checker-catalog");
const {CheckBriefService}=require("./project-checks/check-brief-service");
const {FindingReviewService}=require("./project-checks/finding-review-service");
const {CheckAdvisorService}=require("./project-checks/check-advisor-service");
const {ProjectCheckContextAdapter,modelProfileForRole}=require("./project-checks/context-adapter");
const {installSpellcheckContextMenu}=require("./spellcheck-context-menu");
const {
  addUsage,
  descriptionQueue,
  fileFingerprint:descriptionFileFingerprint,
  folderContentHash,
  folderFingerprint:descriptionFolderFingerprint,
  scopeIncludes:descriptionScopeIncludes
} = require("./code-map-description-queue");
for (const stream of [process.stdout, process.stderr]) {
  stream?.on?.("error", error => {
    if (error?.code !== "EPIPE") return;
  });
}
app.setName("Visual Structure Canvas");
if(process.platform==="win32")app.setAppUserModelId("com.visualstructure.canvas");

async function copyFileToSystemClipboard(filePath) {
  if(process.platform!=="win32")throw new Error("Копирование файла в буфер пока доступно только в Windows.");
  const script=[
    "$ErrorActionPreference='Stop'",
    "$file=$env:VSC_CLIPBOARD_FILE",
    "if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw 'Export file is unavailable.' }",
    "Add-Type -AssemblyName System.Windows.Forms",
    "$items=New-Object System.Collections.Specialized.StringCollection",
    "[void]$items.Add($file)",
    "[System.Windows.Forms.Clipboard]::SetFileDropList($items)"
  ].join(";");
  const encoded=Buffer.from(script,"utf16le").toString("base64");
  const executable=path.join(process.env.SystemRoot||"C:\\Windows","System32","WindowsPowerShell","v1.0","powershell.exe");
  await new Promise((resolve,reject)=>execFile(executable,["-NoProfile","-NonInteractive","-STA","-EncodedCommand",encoded],{
    windowsHide:true,
    env:{...process.env,VSC_CLIPBOARD_FILE:path.resolve(filePath)},
    timeout:15000
  },error=>error?reject(error):resolve()));
}
const configuredUserData=String(process.env.VSC_USER_DATA_DIR||"").trim()
  ?path.resolve(String(process.env.VSC_USER_DATA_DIR).trim())
  :null;
const automationUserData=process.env.VSC_UI_AUTOMATION==="1"
  ?path.resolve(process.env.VSC_TEST_USER_DATA||path.join(app.getPath("temp"),`visual-structure-canvas-test-${process.pid}`))
  :null;
const startupCanvasStorage=resolveCanvasStorage({env:process.env,isPackaged:app.isPackaged,execPath:process.execPath,sourceDirectory:__dirname});
const automationMode=process.env.VSC_UI_AUTOMATION==="1";
const automationHeadless=automationMode&&process.env.VSC_UI_AUTOMATION_VISIBLE!=="1";
const automationOwnerPid=automationMode?Number(process.env.VSC_AUTOMATION_OWNER_PID||process.ppid):0;
app.setPath("userData",automationUserData||configuredUserData||startupCanvasStorage.userDataRoot);
crashReporter.start({productName:"Visual Structure Canvas",companyName:"Visual Structure Canvas",submitURL:"",uploadToServer:false,compress:true});
let mainWindow = null;
const localizationWindows=new WeakSet();
const {LocaleStore}=require('./localization/locale-store');
const {CatalogLoader}=require('./localization/catalog-loader');
const {LocaleService}=require('./localization/locale-service');
const localeService=new LocaleService({store:new LocaleStore({dataRoot:startupCanvasStorage.dataRoot}),catalogs:new CatalogLoader()});
const {nativeDialogText}=require('./localization/native-dialog-text');
const readNativeDialog=()=>nativeDialogText(localeService);
require('./ipc/localization').registerLocalizationIpc({ipcMain,service:localeService,getMainWindow:()=>mainWindow,isOwnedWindow:contents=>localizationWindows.has(contents),getWindows:()=>BrowserWindow.getAllWindows()});
let mainTitleBarTheme = {color:"#151c2e",symbolColor:"#eef3ff"};
let codexConnectionService = null;
let projectContextService = null;
let workspaceService = null;
let projectCatalogService = null;
let projectRuntimeRegistry = null;
let authoredMapRuntime = null;
let resourceCoordinator = null;
let executionAdmissionBroker = null;
let projectCommandGuard = null;
let projectOwnerBindingRegistry = null;
const projectCommandContext = new AsyncLocalStorage();
const modelAdmissionContext = new AsyncLocalStorage();
let projectCloseCoordinator = null;
let appShutdownCoordinator = null;
let accountGenerationBarrier = null;
let globalControlCenter = null;
let toolQueueStore = null;
let toolAdapterRegistry = null;
let toolQueueCoordinator = null;
let providerAccessBinding = null;
let workflowQueueBoundary = null;
let backendDispatchReady = false;
let contentStartupMetadataReady = false;
let notificationAdapter = null;
let selectedProjectAssembler = null;
let projectUiSessionStore = null;
let projectCheckRecoveryGate = async()=>[];
let codexChatService = null;
let usageStatisticsService = null;
let appIsQuitting = false;
let automationOwnerWatch = null;
let taskCenterWindow = null;
let globalControlCenterWindow = null;
let workflowSettingsWindow = null;
let accountSwitchWindow = null;
let accountSwitchService = null;
let journalWindow = null;
let workflowStore = null;
const workflowAvailabilityByProject = new Map();
let workflowOrchestrator = null;
let workflowProjection = null;
let controlCenterService = null;
let projectCenterService = null;
let projectSchedulerService = null;
let projectRunControlService = null;
let projectMapCoordinatorService = null;
let projectSupervisorTimer = null;
let projectWorkflowReady = Promise.resolve();
let projectWorkflowStartupComplete = false;
let projectWorkflowClosing = false;
let pauseProjectWorkflowRuns = async()=>[];
let waitNativeWorkflowProcessProofs = async()=>{};
let activateProjectWorkflow = async()=>{};
let projectNotificationService = null;
let projectChecksControlPlane = null;
let projectCheckSessionService = null;
let projectCheckVisualAdapter = null;
let experimentalTestingService = null;
let projectCleanupService = null;
let projectContentRuntime = null;
let projectLoggingService = null;
let projectAutotestsService = null;
let taskConversationService = null;
let llmActivityService = null;
let documentExportService = null;
let operationStateStore = null;
let operationProjectionService = null;
let operationStateService = null;
let operationNotificationService = null;
let applicationLogService = null;
let crashDiagnostics = null;
let recoveryService = null;
let gitChangeService = null;
let aiSafetyService = null;
let releaseService = null;
let updateCheckPromise = null;
let projectJsonWatchService = null;
let voiceTranscriptionService=null;
let voiceTtsService=null;
let advisorRuntime=null;
let advisorIpcDisposer=null;let advisorVoiceController=null;
let advisorChatTransfer = null;
let deleteConfirmationWindow = null;
let rendererRecoveryShowing=false;
const recentRendererFailures=[];
const codeMapDescriptionJobs = new Map();
const deleteConfirmationIntents = new Map();
const pendingJournalDiagnostics = new Map();
const pendingCloseSaveRequests = new Map();
const managedSessions = new ManagedSessionRegistry();
const managedModeTransitions = new Map();

function serializeManagedModeTransition(projectRoot, operation) {
  const key=path.resolve(projectRoot);
  const previous=managedModeTransitions.get(key)||Promise.resolve();
  const current=previous.catch(()=>{}).then(operation);
  const tracked=current.finally(()=>{if(managedModeTransitions.get(key)===tracked)managedModeTransitions.delete(key);});
  managedModeTransitions.set(key,tracked);
  return tracked;
}
const DELETE_CONFIRMATION_TTL_MS = 30 * 1000;
function recordStartupFailure(error){
  const message=`[${new Date().toISOString()}] ${error?.stack||error?.message||String(error)}\n`;
  try{
    const directory=app.getPath("userData");
    fsSync.mkdirSync(directory,{recursive:true});
    fsSync.appendFileSync(path.join(directory,"startup-errors.log"),message,"utf8");
  }catch(loggingError){console.error(message);}
}
process.on("uncaughtException",recordStartupFailure);
process.on("unhandledRejection",recordStartupFailure);
let codeMapService = null;

function safeParts(value){
  return String(value || "").replace(/\\/g, "/").split("/")
    .map(part => part.replace(/[<>:"|?*\x00-\x1f]/g, "_").trim())
    .filter(part => part && part !== "." && part !== "..");
}
function projectTargetPath(root,relativePath){
  const parts = safeParts(relativePath);
  if(!parts.length) throw new Error("Empty target path");
  const target = path.resolve(root, ...parts);
  if(target !== root && !target.startsWith(root + path.sep))throw new Error("Unsafe target path");
  return target;
}
async function copyIntoProject(root, relativePath, sourcePath){
  const target=projectTargetPath(root,relativePath);
  await fs.mkdir(path.dirname(target), {recursive:true});
  await fs.copyFile(sourcePath, target);
}
async function syncProjectFiles(root,entries,forceCopy=false){
  let copied=0,unchanged=0,missing=0;
  for(const entry of entries||[]){
    if(!entry.sourcePath){missing++;continue;}
    try{
      const sourceInfo=await fs.stat(entry.sourcePath);
      const target=projectTargetPath(root,entry.relativePath);
      let shouldCopy=forceCopy;
      if(!shouldCopy){
        try{
          const targetInfo=await fs.stat(target);
          shouldCopy=targetInfo.size!==sourceInfo.size||sourceInfo.mtimeMs>targetInfo.mtimeMs+1;
        }catch(error){shouldCopy=true;}
      }
      if(shouldCopy){await copyIntoProject(root,entry.relativePath,entry.sourcePath);copied++;}
      else unchanged++;
    }catch(error){missing++;}
  }
  return {copied,unchanged,missing};
}
async function projectAttachmentSourcePaths(projectRoot,state){
  const paths=workflowStore.paths(projectRoot);
  const [linked,direct]=await Promise.all([
    workflowStore.storage.resolveLinkedDocuments(projectRoot,state),
    resolveCanvasAttachments(state,{projectRoot,storeRoot:paths.store})
  ]);
  return {...linked,...direct.sourcePaths};
}
async function writeProjectState(projectRoot, projectJson){
  await fs.mkdir(projectRoot, {recursive:true});
  await fs.writeFile(path.join(projectRoot, "project.json"), projectJson, "utf8");
  await fs.writeFile(path.join(projectRoot, "README.txt"), "Проект Visual Structure Canvas. Откройте папку проекта через кнопку «Открыть проект». Документы находятся в папке documents.\n", "utf8");
}
async function loadCanvasProject(projectRoot){
  const existing=workflowStore.storage.entryFor(projectRoot);
  const portable=existing?null:await readPortablePackage(projectRoot);
  if(portable?.canonical){
    const provisional=workflowStore.storage.provisionalEntry(projectRoot),paths=workflowStore.storage.pathsFor(projectRoot);
    let importedStoreCreated=false;
    try{
      await documentExportService.importPortable(projectRoot,paths.store,{projectId:provisional.projectId,projectUuid:provisional.projectUuid});
      importedStoreCreated=true;
      await workflowStore.storage.connect(projectRoot,{projectUuid:provisional.projectUuid,displayName:provisional.displayName});
    }catch(error){if(importedStoreCreated)await fs.rm(paths.store,{recursive:true,force:true}).catch(()=>{});throw error;}
  }
  await workflowStore.storage.connect(projectRoot);
  if(portable&&!portable.canonical){
    const paths=workflowStore.paths(projectRoot),state=normalizeCanvasState(portable.state,{projectRoot,storeRoot:paths.store});
    await workflowStore.storage.saveCanvasProject(projectRoot,JSON.stringify(state));
    const resolved=await resolveCanvasAttachments(state,{projectRoot,storeRoot:paths.store});
    await workflowStore.storage.linkDocumentEntries(projectRoot,resolved.entries,"canvas-link");
  }
  const loaded=await workflowStore.storage.loadCanvasProject(projectRoot,{repairInvalid:true});
  return {...loaded,paths:loaded.paths,projectJson:loaded.projectJson,repaired:loaded.repaired||null,migratedLegacy:false,copiedSystemFiles:0,systemFilesAdded:0,portableImported:Boolean(portable)};
}
async function saveCanvasProject(projectRoot,projectJson,options={}){
  await workflowStore.storage.connect(projectRoot);
  return workflowStore.storage.saveCanvasProject(projectRoot,projectJson,options);
}
function watchCanvasProject(projectRoot,projectJson,paths,watchPath=null){
  const target=watchPath||workflowStore.storage.canvasSourcePath(projectRoot);
  projectJsonWatchService.watch(projectRoot,projectJson||"",target,paths.store,async()=>(await workflowStore.storage.loadCanvasProject(projectRoot)).projectJson);
}
async function fileEntry(sourcePath,relativePath=path.basename(sourcePath)){
  const info=await fs.stat(sourcePath);
  return {
    name:path.basename(sourcePath),
    relativePath:relativePath.split(path.sep).join("/"),
    sourcePath,
    size:info.size,
    type:path.extname(sourcePath).slice(1),
    lastModified:Math.round(info.mtimeMs)
  };
}
async function folderEntries(root){
  const directories=[root],files=[];
  for(let offset=0;offset<directories.length;){
    const batch=directories.slice(offset,offset+32);
    offset+=batch.length;
    const listings=await Promise.all(batch.map(async directory=>({directory,items:await fs.readdir(directory,{withFileTypes:true})})));
    for(const {directory,items} of listings)for(const item of items){
      const fullPath=path.join(directory,item.name);
      if(item.isDirectory())directories.push(fullPath);
      else if(item.isFile())files.push({fullPath,relativePath:path.relative(root,fullPath)});
    }
  }
  const entries=[];
  for(let offset=0;offset<files.length;offset+=64){
    entries.push(...await Promise.all(files.slice(offset,offset+64).map(item=>fileEntry(item.fullPath,item.relativePath))));
  }
  return entries
    .sort((left,right)=>left.relativePath.localeCompare(right.relativePath,undefined,{numeric:true,sensitivity:"base"}))
    .map(entry=>({...entry,sourceFolder:root}));
}
async function chooseProjectFolder(title){
  const choice=await dialog.showOpenDialog(mainWindow,{title,properties:["openDirectory","createDirectory"]});
  return choice.canceled||!choice.filePaths[0]?null:choice.filePaths[0];
}
function publishMainWindowCloseState(state){
  if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send("app:close-state",state);
}
function cancelPendingCloseSaveRequests(message="Закрытие окна отменено.",messageKey){
  for(const pending of pendingCloseSaveRequests.values())pending.complete({saved:false,message,messageKey});
  pendingCloseSaveRequests.clear();
}
async function requestMainWindowCloseSave(window){
  if(!window||window.isDestroyed())return {saved:false,message:"Главное окно Canvas недоступно.",messageKey:"windowUnavailable"};
  const requestId=randomUUID();
  return new Promise(resolve=>{
    let settled=false,responsivenessTimer;
    const complete=payload=>{
      if(settled)return;
      settled=true;
      clearTimeout(responsivenessTimer);
      pendingCloseSaveRequests.delete(requestId);
      resolve({saved:Boolean(payload?.saved),message:String(payload?.message||""),...(payload?.messageKey ? {messageKey:payload.messageKey} : {})});
    };
    pendingCloseSaveRequests.set(requestId,{complete});
    try{
      window.webContents.send("project:save-before-close",{requestId});
      // Electron's unresponsive event is not guaranteed after a prevented
      // native close. Check only renderer responsiveness, independently of a
      // slow asynchronous disk save; never wait forever for a blocked JS loop.
      const unavailable=()=>{
        clearTimeout(responsivenessTimer);
        if(!settled&&projectWorkflowClosing)void appShutdownCoordinator?.force();
      };
      responsivenessTimer=setTimeout(unavailable,1500);
      void window.webContents.executeJavaScript("true").then(()=>clearTimeout(responsivenessTimer),unavailable);
    }
    catch(error){complete(error?.message ? {saved:false,message:error.message} : {saved:false,message:"Не удалось запустить сохранение перед закрытием.",messageKey:"saveStartFailed"});}
  });
}
function destroyAuxiliaryWindows() {
  for (const window of [taskCenterWindow,globalControlCenterWindow,workflowSettingsWindow,accountSwitchWindow,journalWindow,deleteConfirmationWindow]) {
    if (window && !window.isDestroyed()) window.destroy();
  }
  deleteConfirmationIntents.clear();
}
function rendererRecoveryDetails(details={}){
  const now=Date.now();while(recentRendererFailures.length&&now-recentRendererFailures[0]>2*60*1000)recentRendererFailures.shift();recentRendererFailures.push(now);
  return {reason:String(details.reason||details.errorDescription||"unknown").slice(0,160),exitCode:Number.isFinite(Number(details.exitCode??details.errorCode))?String(details.exitCode??details.errorCode):"",repeated:recentRendererFailures.length>1?"1":"0"};
}
function showRendererRecovery(window,details={}){
  if(!window||window.isDestroyed()||appIsQuitting)return;
  if(projectWorkflowClosing){void appShutdownCoordinator?.force();return;}
  if(rendererRecoveryShowing)return;
  rendererRecoveryShowing=true;
  const query=rendererRecoveryDetails(details);
  setTimeout(()=>{
    if(!window||window.isDestroyed()||appIsQuitting)return;
    window.loadFile(path.join(__dirname,"crash-recovery.html"),{query}).catch(error=>{
      recordStartupFailure(error);
      const html=require('./localization/recovery-fallback').rendererRecoveryFallback({reason:query.reason,service:localeService});
      window.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(html)).catch(()=>{});
    });
  },100).unref?.();
}
async function requestMainWindowApplicationClose(){
  if(!appShutdownCoordinator){finishApplicationExit();return;}
  if(rendererRecoveryShowing||mainWindow?.webContents.isCrashed()||mainWindow?.webContents.isDestroyed()){
    await appShutdownCoordinator.force();return;
  }
  await appShutdownCoordinator.requestClose();
}
function createWindow(){
  rendererRecoveryShowing=false;
  mainWindow = new BrowserWindow({
    show:!automationHeadless,
    width: 1460,
    height: 920,
    minWidth: 980,
    minHeight: 640,
    icon:path.join(__dirname,"assets","app-icon.png"),
    title: "Visual Structure Canvas",
    frame:false,
    backgroundColor:"#151c2e",
    webPreferences: {contextIsolation:true, sandbox:true, nodeIntegration:false, preload:path.join(__dirname, "preload.js")}
  });
  secureWindow(mainWindow);
  configureMainWindowMicrophone(mainWindow);
  installWindowCrashDiagnostics(mainWindow,crashDiagnostics,{windowType:"main"});
  mainWindow.webContents.on("render-process-gone",(_event,details={})=>showRendererRecovery(mainWindow,details));
  mainWindow.webContents.on("did-fail-load",(_event,errorCode,errorDescription,_validatedURL,isMainFrame)=>{if(isMainFrame!==false&&Number(errorCode)!==-3&&!mainWindow.webContents.getURL().includes("crash-recovery.html"))showRendererRecovery(mainWindow,{errorCode,errorDescription});});
  mainWindow.loadFile(path.join(__dirname, "index.html"));
  const publishWindowState=()=>{
    if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send("ui:window-state-changed",{maximized:mainWindow.isMaximized(),fullScreen:mainWindow.isFullScreen()});
  };
  mainWindow.on("maximize",publishWindowState);
  mainWindow.on("unmaximize",publishWindowState);
  mainWindow.on("enter-full-screen",publishWindowState);
  mainWindow.on("leave-full-screen",publishWindowState);
  mainWindow.on("close", event => {
    if (appIsQuitting) return;
    event.preventDefault();
    void requestMainWindowApplicationClose();
  });
  mainWindow.on("query-session-end",()=>{
    if(!appIsQuitting)void appShutdownCoordinator?.force();
  });
  mainWindow.on("unresponsive",()=>{
    if(projectWorkflowClosing)void appShutdownCoordinator?.force();
  });
  mainWindow.on("closed", () => {
    cancelPendingCloseSaveRequests("Главное окно Canvas закрыто.");
    destroyAuxiliaryWindows();
    mainWindow = null;
  });
}
function configureMainWindowMicrophone(window,file=path.join(__dirname,'index.html')){require('./advisor/media-permissions').registerAudioPage(window,file);}
function secureWindow(window){
  localizationWindows.add(window.webContents);
  window.webContents.setWindowOpenHandler(({url})=>{if(/^https?:\/\//i.test(url))void shell.openExternal(url);return {action:"deny"};});
  window.webContents.on("will-navigate",(event,url)=>{if(url!==window.webContents.getURL())event.preventDefault();});
  installSpellcheckContextMenu(window,Menu,{ipcMain,context:()=>({project:workspaceService?.snapshot?.()?.selectedProjectId,revision:workspaceService?.snapshot?.()?.revision,accountGeneration:accountGenerationBarrier?.generation?.()})});
}
function configureBackgroundUpdates(){
  const feed=String(process.env.VSC_UPDATE_FEED_URL||"").trim();
  if(!app.isPackaged||!feed)return;
  autoUpdater.setFeedURL({url:feed});
  const check=()=>runUpdateCheck().catch(error=>journal({level:"error",category:"release",action:"update-check-failed",message:"Не удалось проверить обновления.",data:{error:String(error?.message||error)}}));
  autoUpdater.on("update-available",()=>journal({level:"important",category:"release",action:"update-available",message:"Найдена новая версия приложения."}));
  autoUpdater.on("update-downloaded",()=>{journal({level:"important",category:"release",action:"update-downloaded",message:"Обновление загружено и будет установлено после закрытия приложения."});mainWindow?.webContents.send("release:update-status",{status:"downloaded"});});
  const initial=setTimeout(check,15000),interval=setInterval(check,6*60*60*1000);initial.unref?.();interval.unref?.();
}
function runUpdateCheck(){
  if(updateCheckPromise)return updateCheckPromise;
  updateCheckPromise=autoUpdater.checkForUpdates().finally(()=>{updateCheckPromise=null;});return updateCheckPromise;
}
function findCanvasLauncher(canvasRoot){
  const configured=String(process.env.VSC_LAUNCHER_PATH||"").trim();
  if(configured&&fsSync.existsSync(configured))return path.resolve(configured);
  try{
    for(const entry of fsSync.readdirSync(canvasRoot,{withFileTypes:true})){
      if(!entry.isFile()||!entry.name.toLowerCase().endsWith(".cmd"))continue;
      const candidate=path.join(canvasRoot,entry.name),source=fsSync.readFileSync(candidate,"utf8");
      if(/launch-stable\.cmd/i.test(source))return candidate;
    }
  }catch(error){}
  return null;
}
function applyMainTitleBarTheme(){
  if(!mainWindow||mainWindow.isDestroyed())return {applied:false};
  const zoomFactor=Math.max(.8,Math.min(1.3,Number(mainWindow.webContents.getZoomFactor())||1));
  return {applied:true,...mainTitleBarTheme,height:Math.round(30*zoomFactor)};
}
const readyAuxiliaryWindows=new WeakSet();
function showReadyAuxiliary(window){
  if(automationHeadless||window.isDestroyed()||!readyAuxiliaryWindows.has(window))return;
  window.show();
  window.focus();
}
function showAuxiliaryWhenReady(window){
  // The preload has applied the initial locale by the end of the document load.
  // Waiting for a hidden compositor frame can keep minimized windows pending.
  window.webContents.once("did-finish-load",()=>{
    readyAuxiliaryWindows.add(window);
    showReadyAuxiliary(window);
  });
}
function auxiliaryWindowTitle(key,fallback){
  try{return localeService.bundle().catalog[key]||fallback;}catch{return fallback;}
}
function createGlobalControlCenterWindow(){
  if(globalControlCenterWindow&&!globalControlCenterWindow.isDestroyed()){
    showReadyAuxiliary(globalControlCenterWindow);
    return globalControlCenterWindow;
  }
  const parent=mainWindow&&!mainWindow.isDestroyed()?mainWindow:null;
  const area=require("electron").screen.getDisplayMatching(parent?parent.getBounds():{x:0,y:0,width:1360,height:900}).workArea;
  const width=Math.min(1360,Math.max(360,area.width-64)),height=Math.min(860,Math.max(480,area.height-64));
  const title=auxiliaryWindowTitle("aux.center.title","Центр управления — Visual Structure Canvas");
  const window=new BrowserWindow({parent:parent||undefined,modal:Boolean(parent),show:false,width,height,minWidth:360,minHeight:480,movable:true,resizable:true,minimizable:false,backgroundColor:"#0b1726",title,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,preload:path.join(__dirname,"preload.js")}});
  globalControlCenterWindow=window;
  window.setMenuBarVisibility(false);
  secureWindow(window);
  showAuxiliaryWhenReady(window);
  window.on("closed",()=>{if(globalControlCenterWindow===window)globalControlCenterWindow=null;});
  window.loadFile(path.join(__dirname,"control-center.html"));
  return window;
}
function createTaskCenterWindow(navigation=null){
  if(navigation?.mode==="global-control-center")return createGlobalControlCenterWindow();
  const navigate=window=>{
    if(!navigation||!Object.keys(navigation).length)return;
    const send=()=>{if(!window.isDestroyed())window.webContents.send("tasks:navigate",navigation);};
    if(window.webContents.isLoadingMainFrame())window.webContents.once("did-finish-load",send);else send();
  };
  if(taskCenterWindow && !taskCenterWindow.isDestroyed()){showReadyAuxiliary(taskCenterWindow);navigate(taskCenterWindow);return taskCenterWindow;}
  const title=auxiliaryWindowTitle("aux.workflowCenter.windowTitle","Центр управления — Visual Structure Canvas");
  taskCenterWindow = new BrowserWindow({show:false,width:1520,height:900,minWidth:1000,minHeight:640,title,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,preload:path.join(__dirname,"preload.js")}});
  secureWindow(taskCenterWindow);
  const window=taskCenterWindow;
  showAuxiliaryWhenReady(window);
  taskCenterWindow.loadFile(path.join(__dirname, "workflow-center.html"));
  navigate(taskCenterWindow);
  taskCenterWindow.on("closed",()=>{taskCenterWindow=null;});
  return taskCenterWindow;
}
function createWorkflowSettingsWindow(parentWindow=null){
  if(workflowSettingsWindow&&!workflowSettingsWindow.isDestroyed()){
    showReadyAuxiliary(workflowSettingsWindow);
    return workflowSettingsWindow;
  }
  const parent=parentWindow&&!parentWindow.isDestroyed()?parentWindow:(mainWindow&&!mainWindow.isDestroyed()?mainWindow:null);
  const title=auxiliaryWindowTitle("aux.smartMemorySettings.title","Настройки умной памяти");
  workflowSettingsWindow=new BrowserWindow({
    show:false,
    parent:parent||undefined,
    modal:Boolean(parent),
    width:880,
    height:760,
    minWidth:700,
    minHeight:620,
    title,
    autoHideMenuBar:true,
    webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,preload:path.join(__dirname,"preload.js")}
  });
  secureWindow(workflowSettingsWindow);
  const window=workflowSettingsWindow;
  showAuxiliaryWhenReady(window);
  workflowSettingsWindow.loadFile(path.join(__dirname,"workflow-settings.html"));
  workflowSettingsWindow.on("closed",()=>{workflowSettingsWindow=null;});
  return workflowSettingsWindow;
}
function createAccountSwitchWindow(){
  if(accountSwitchWindow&&!accountSwitchWindow.isDestroyed()){showReadyAuxiliary(accountSwitchWindow);return accountSwitchWindow;}
  const title=auxiliaryWindowTitle("aux.accounts.title","Аккаунты Codex");
  const window=new BrowserWindow({show:false,parent:mainWindow||undefined,width:860,height:680,minWidth:680,minHeight:520,title,autoHideMenuBar:true,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,preload:path.join(__dirname,"preload.js")}});
  accountSwitchWindow=window;
  secureWindow(window);
  showAuxiliaryWhenReady(window);
  window.loadFile(path.join(__dirname,"account-switch.html"));
  window.on("closed",()=>{if(accountSwitchWindow===window)accountSwitchWindow=null;});
  return window;
}
function createJournalWindow(){
  if(journalWindow && !journalWindow.isDestroyed()){showReadyAuxiliary(journalWindow);return journalWindow;}
  const title=auxiliaryWindowTitle("aux.journal.title","Журнал — Visual Structure Canvas");
  const window=new BrowserWindow({show:false,width:1080,height:760,minWidth:720,minHeight:500,title,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,preload:path.join(__dirname,"preload.js")}});
  journalWindow=window;
  secureWindow(window);
  showAuxiliaryWhenReady(window);
  window.loadFile(path.join(__dirname,"journal.html"));
  window.on("closed",()=>{if(journalWindow===window)journalWindow=null;});
  return window;
}
function activeDeleteIntent(event){
  const intent=deleteConfirmationIntents.get(event.sender.id);
  if(!intent)throw new Error("Подтверждение удаления уже недействительно.");
  if(Date.now()>intent.expiresAt){deleteConfirmationIntents.delete(event.sender.id);if(deleteConfirmationWindow&&!deleteConfirmationWindow.isDestroyed())deleteConfirmationWindow.close();throw new Error("Время подтверждения истекло.");}
  return intent;
}
function openDeleteConfirmation(intent){
  if(deleteConfirmationWindow&&!deleteConfirmationWindow.isDestroyed()){
    deleteConfirmationWindow.show();deleteConfirmationWindow.focus();
    return {pending:true,alreadyOpen:true};
  }
  const window=new BrowserWindow({
    show:!automationHeadless,
    parent:mainWindow||undefined,
    modal:Boolean(mainWindow),
    width:500,height:270,useContentSize:true,
    minWidth:500,minHeight:270,
    maxWidth:500,maxHeight:270,
    resizable:false,minimizable:false,maximizable:false,
    show:false,autoHideMenuBar:true,
    title:"Подтверждение удаления — Visual Structure Canvas",
    webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,preload:path.join(__dirname,"delete-confirmation-preload.js")}
  });
  secureWindow(window);
  deleteConfirmationWindow=window;
  deleteConfirmationIntents.set(window.webContents.id,{...intent,id:randomUUID(),expiresAt:Date.now()+DELETE_CONFIRMATION_TTL_MS});
  window.once("ready-to-show",()=>window.show());
  window.loadFile(path.join(__dirname,"delete-confirmation.html"));
  window.on("closed",()=>{deleteConfirmationIntents.delete(window.webContents.id);if(deleteConfirmationWindow===window)deleteConfirmationWindow=null;});
  return {pending:true,alreadyOpen:false};
}
function notifyTasksChanged(change={}){
  const root=change?.projectRoot||projectContextService?.getContext?.().currentProjectDirectory;
  if(controlCenterService&&root){
    try{const scoped={...change};delete scoped.projectRoot;controlCenterService.markChanged(root,scoped);}catch(error){journal?.({level:"warn",category:"control-center",action:"change-publish-failed",message:String(error?.message||error)});}
  }
  for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send("tasks:changed");
}
function notifyProjectActivated(payload){
  if(mainWindow&&!mainWindow.isDestroyed()&&payload?.projectRoot){
    const activation=payload.projectId&&payload.contextEpoch?projectEvent({eventId:`project-activated:${payload.projectId}:${payload.contextEpoch}:${payload.workspace?.revision??payload.revision??0}`,projectId:payload.projectId,contextEpoch:payload.contextEpoch,accountGeneration:payload.accountGeneration??null,revision:payload.workspace?.revision??payload.revision??null,outcome:"activated"}):null;
    mainWindow.webContents.send("project:activated",activation?{...payload,projectEvent:activation}:payload);
  }
}
function currentProjectRoot(){const root=projectCommandContext.getStore()?.sourceRoot||projectContextService?.getContext().currentProjectDirectory;if(!root)throw new Error("Сначала выберите проект.");return root;}
async function prepareProjectContextActivation(projectRoot){
  const binding=await workflowStore.storage.connect(projectRoot);
  return projectContextService.prepareProjectPath(projectRoot,{workingRoot:binding.workingRoot||projectRoot,codexWorkingDirectory:workflowStore.paths(projectRoot).store,allowExternalWorkingDirectory:true});
}
function commitProjectContextActivation(projectRoot,prepared){
  const context=projectContextService.commitPrepared(prepared);
  projectCheckRecoveryGate().catch(error=>journal({level:"warn",category:"project-checks",action:"recovery-failed",message:"Не удалось восстановить проверку проекта.",projectRoot,data:{error:String(error?.message||error)}}));
  return context;
}
async function activateProjectContext(projectRoot){return commitProjectContextActivation(projectRoot,await prepareProjectContextActivation(projectRoot));}
async function ensureMultiProjectOpen(projectRoot,{select=true}={}){
  const binding=await workflowStore.storage.connect(projectRoot),projectId=binding.projectId;
  let reserved={alreadyOpen:Boolean(workspaceService.snapshot().slots[projectId])};
  if(!reserved.alreadyOpen)reserved=await workspaceService.reserveOpen(projectId,{commandId:`open-reserve-${randomUUID()}`,expectedRevision:workspaceService.snapshot().revision});
  try{
    try{projectRuntimeRegistry.get(projectId,{allowClosing:true});}catch(error){if(error?.code!=="PROJECT_NOT_OPEN")throw error;await projectRuntimeRegistry.open(projectId);}
    if(workspaceService.snapshot().slots[projectId]?.state==="opening")await workspaceService.commitOpen(projectId,{commandId:`open-commit-${randomUUID()}`,expectedRevision:workspaceService.snapshot().revision});
    if(workspaceService.snapshot().slots[projectId]?.state==="open")await toolQueueCoordinator?.releaseSuspension({scope:"project",projectId});
  }catch(error){
    if(workspaceService.snapshot().slots[projectId]?.state==="opening")await workspaceService.failOpen(projectId,String(error?.code||"unavailable"),{commandId:`open-failed-${randomUUID()}`,expectedRevision:workspaceService.snapshot().revision}).catch(()=>{});
    throw error;
  }
  const currentWorkspace=workspaceService.snapshot();
  if(select&&(currentWorkspace.selectedProjectId!==projectId||currentWorkspace.visibleSurface.kind!=="project"))await workspaceService.selectProject(projectId,{commandId:`select-project-${randomUUID()}`,expectedRevision:currentWorkspace.revision});
  if(!reserved.alreadyOpen&&projectWorkflowStartupComplete)await activateProjectWorkflow(projectId);
  return {projectId,contextEpoch:projectRuntimeRegistry.get(projectId).contextEpoch,workspace:workspaceService.snapshot(),accountGeneration:Number(accountGenerationBarrier?.generation?.()??0),alreadyOpen:Boolean(reserved.alreadyOpen)};
}
function scheduleIdeaPlanRecovery(projectId,service){
  if(appIsQuitting||projectWorkflowClosing||!projectWorkflowStartupComplete)return;
  let runtime;
  try{runtime=projectRuntimeRegistry.get(projectId);}
  catch(error){if(["CLOSING_IN_PROGRESS","PROJECT_NOT_OPEN"].includes(error?.code))return;throw error;}
  void projectCommandContext.run(runtime,()=>service.resumePlanProject(runtime.sourceRoot,{onError:(error,job)=>journal({level:"warn",category:"idea-architect",action:"plan-recovery-paused",message:"Продолжение плана сохранено в прежней ветке; требуется сверка причины.",projectRoot:runtime.sourceRoot,data:{planId:job.planId,error:String(error?.message||error)}})})).catch(error=>journal({level:"warn",category:"idea-architect",action:"plan-recovery-unavailable",message:"Не удалось восстановить подготовку плана.",projectRoot:runtime.sourceRoot,data:{error:String(error?.message||error)}}));
}
function workflowAvailabilityKey(projectRoot){return path.resolve(projectRoot).toLowerCase();}
function workflowAvailabilityFor(projectRoot){return workflowAvailabilityByProject.get(workflowAvailabilityKey(projectRoot))||{status:"not-initialized",available:false};}
async function prepareProjectWorkflow(projectRoot){
  const key=workflowAvailabilityKey(projectRoot);
  try{
    await workflowStore.ensureProject(projectRoot);
    const recoveredTaskIds=await workflowStore.recoverProject(projectRoot);
    const continuationRequired=[];
    for(const taskId of recoveredTaskIds){const current=await workflowStore.getTask(projectRoot,taskId);if(current?.state.pendingTransition&&current.state.lightweightFlow?.taskState==="running")continuationRequired.push(taskId);}
    const result={status:"ready",available:true,recoveredTaskIds,continuationRequired,autoResumed:false};
    workflowAvailabilityByProject.set(key,result);
    return result;
  }catch(error){
    const result={status:"recovery-required",available:false,code:String(error?.code||"WORKFLOW_UNAVAILABLE"),message:String(error?.message||error||"Workflow unavailable")};
    workflowAvailabilityByProject.set(key,result);
    journal({level:"warn",category:"workflow",action:"project-workflow-unavailable",message:"Проект открыт без автоматизации: служебному workflow требуется восстановление.",projectRoot,data:{code:result.code,error:result.message}});
    return result;
  }
}
function journal(input){
  const projectRoot=input?.projectRoot||projectContextService?.getContext().currentProjectDirectory||null;
  applicationLogService?.record({...input,projectRoot}).catch(()=>{});
}
async function journalProjectConnectionFailure(action,requestedProjectRoot,error){
  const requested=String(requestedProjectRoot||"").trim();
  await applicationLogService?.record({
    global:true,
    level:"error",
    category:"project",
    action,
    message:"Не удалось подключить папку проекта.",
    data:{
      requestedProjectRoot:requested?(path.isAbsolute(requested)?path.resolve(requested):requested):null,
      code:error?.code||null,
      error:String(error?.message||error)
    }
  }).catch(()=>{});
}
function parseJsonFromModel(text){
  const source=String(text||"").trim();
  const fenced=source.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim()||source;
  const start=fenced.indexOf("{"),end=fenced.lastIndexOf("}");
  if(start<0||end<=start)throw new Error("Модель не вернула JSON описаний.");
  try{return JSON.parse(fenced.slice(start,end+1));}
  catch(error){throw new Error(`Модель вернула некорректный JSON: ${error.message}`);}
}
const SNAPSHOT_ASSEMBLY_OUTPUT_SCHEMA=Object.freeze({
  type:"object",additionalProperties:false,required:["status","summary"],properties:{
    status:{type:"string",enum:["complete","incomplete"]},summary:{type:"string"}
  }
});
const SNAPSHOT_REVIEW_OUTPUT_SCHEMA=Object.freeze({
  type:"object",additionalProperties:false,required:["status","verdict","summary","changes","remaining_gaps"],properties:{
    status:{type:"string",enum:["complete","incomplete"]},
    verdict:{type:"string",enum:["pass","needs_changes"]},
    summary:{type:"string"},
    changes:{type:"object",additionalProperties:false,required:["added_count","removed_count","updated_metadata_count"],properties:{added_count:{type:"integer"},removed_count:{type:"integer"},updated_metadata_count:{type:"integer"}}},
    remaining_gaps:{type:"array",items:{type:"string"}}
  }
});
const MERGE_CANDIDATE_OUTPUT_SCHEMA=Object.freeze({
  type:"object",additionalProperties:false,required:["documents","conflicts","report"],properties:{
    documents:{type:"object",additionalProperties:false,required:["idea","decisions","notes"],properties:{idea:{type:"string"},decisions:{type:"string"},notes:{type:"string"}}},
    conflicts:{type:"array",items:{type:"object",additionalProperties:false,required:["id","document","current","imported","proposed","required"],properties:{id:{type:"string"},document:{type:"string",enum:["idea","decisions","notes"]},current:{type:"string"},imported:{type:"string"},proposed:{type:"string"},required:{type:"boolean"}}}},
    report:{type:"object",additionalProperties:false,required:["summary"],properties:{summary:{type:"string"}}}
  }
});
function normalizeDescriptionItems(items,{allowRoot=false}={}){
  return (Array.isArray(items)?items:[]).map(item=>({
    path:String(item?.path||"").replace(/\\/g,"/").replace(/^\/+|\/+$/g,""),
    officialName:String(item?.officialName||item?.path||"").slice(0,240),
    englishName:String(item?.englishName||"").trim().slice(0,240),
    russianName:String(item?.russianName||item?.name||item?.path||"").slice(0,240),
    description:String(item?.description||"").trim().slice(0,1600),
    responsibilities:(Array.isArray(item?.responsibilities)?item.responsibilities:[]).map(value=>String(value||"").trim()).filter(Boolean).slice(0,5),
    role:String(item?.role||"").slice(0,120),
    fingerprint:String(item?.fingerprint||"").slice(0,200)
  })).filter(item=>allowRoot||item.path);
}
const CODE_INSIGHT_ROLES=new Set(["ui","business","data","network","model","configuration","test","infrastructure","utility","unknown"]);
function normalizeCodeInsightRole(value){
  const source=String(value||"").trim().toLowerCase().replace(/[\s_-]+/g," ");
  const aliases={interface:"ui",presentation:"ui",view:"ui",frontend:"ui",logic:"business",domain:"business",orchestration:"business",storage:"data",database:"data",persistence:"data",io:"data",api:"network",integration:"network",config:"configuration",settings:"configuration",tests:"test",testing:"test",infra:"infrastructure",helper:"utility",utilities:"utility"};
  const normalized=aliases[source]||source.replace(/\s+/g,"-");
  return CODE_INSIGHT_ROLES.has(normalized)?normalized:"unknown";
}
function normalizeCodeInsightConfidence(value){
  const confidence=String(value||"").trim().toLowerCase();
  return ["high","medium","low"].includes(confidence)?confidence:"low";
}
function codeInsightModelResult(state,file,symbols){
  const last=[...(state?.messages||[])].reverse().find(item=>item.role==="assistant"&&!item.streaming),parsed=parseJsonFromModel(last?.text||""),rawFile=parsed.file&&typeof parsed.file==="object"?parsed.file:(Array.isArray(parsed.files)?parsed.files[0]:null);
  if(!rawFile)throw new Error(`Модель не вернула расшифровку кода файла ${file.path}.`);
  const requested=new Map(symbols.map(item=>[item.id,item])),returned=new Map((Array.isArray(parsed.symbols)?parsed.symbols:[]).map(item=>[String(item?.id||""),item]));
  const normalizedSymbols=[];
  for(const [id,symbol] of requested){
    const value=returned.get(id)||{};
    normalizedSymbols.push({
      id,filePath:file.path,officialName:String(value.officialName||symbol.name||id).trim().slice(0,240),russianName:String(value.russianName||value.title||symbol.name||id).trim().slice(0,240),description:String(value.description||"").trim().slice(0,800),roleType:normalizeCodeInsightRole(value.roleType||value.role),confidence:normalizeCodeInsightConfidence(value.confidence),kind:symbol.kind||"symbol"
    });
  }
  return {
    file:{path:file.path,officialName:String(rawFile.officialName||file.name||path.basename(file.path)).trim().slice(0,240),russianName:String(rawFile.russianName||rawFile.title||file.name||path.basename(file.path)).trim().slice(0,240),description:String(rawFile.description||"").trim().slice(0,1200),roleType:normalizeCodeInsightRole(rawFile.roleType||rawFile.role),confidence:normalizeCodeInsightConfidence(rawFile.confidence)},
    symbols:normalizedSymbols
  };
}

function automationOwnerAlive(){
  if(!automationMode||!Number.isInteger(automationOwnerPid)||automationOwnerPid<=0||automationOwnerPid===process.pid)return true;
  try{process.kill(automationOwnerPid,0);return true;}catch(error){return false;}
}
function shutdownAfterAutomationOwnerLoss(){
  if(appIsQuitting)return;
  if(appShutdownCoordinator)void appShutdownCoordinator.force();
  else finishApplicationExit({emergency:true});
}
function startAutomationOwnerWatch(){
  if(!automationMode||!Number.isInteger(automationOwnerPid)||automationOwnerPid<=0||automationOwnerPid===process.pid)return;
  automationOwnerWatch=setInterval(()=>{
    if(automationOwnerAlive())return;
    clearInterval(automationOwnerWatch);
    automationOwnerWatch=null;
    shutdownAfterAutomationOwnerLoss();
  },500);
  automationOwnerWatch.unref?.();
}
const hasSingleInstanceLock=automationMode||app.requestSingleInstanceLock();
app.on("second-instance",()=>{if(mainWindow&&!mainWindow.isDestroyed()){if(mainWindow.isMinimized())mainWindow.restore();mainWindow.show();mainWindow.focus();}});
if(!hasSingleInstanceLock){app.quit();}else app.whenReady().then(async () => {
  startAutomationOwnerWatch();
  Menu.setApplicationMenu(null);
  const canvasStorage=startupCanvasStorage;
  let workJournalStore=null;
  await fs.mkdir(canvasStorage.dataRoot,{recursive:true});
  const credentialsService=new SecureCredentialsService({userDataPath:app.getPath("userData"),safeStorage});
  const implementationModelApprovalStore=new ProjectModelApprovalStore({userDataRoot:app.getPath("userData")});
  await implementationModelApprovalStore.load();
  const productionImplementationAdapterFor=createProductionAdapterResolver({
    approvalStore:implementationModelApprovalStore,credentialsService,
    catalogProvider:()=>modelCatalogService.getState().models});
  const voiceSettingsService=new VoiceSettingsService({dataRoot:canvasStorage.dataRoot,credentialsService});
  try{await voiceSettingsService.migrateLegacySecrets();}
  catch(error){console.warn(`Legacy API credentials were preserved because migration failed: ${error?.message||error}`);}
  const voiceModelManager=new VoiceModelManager({dataRoot:canvasStorage.dataRoot,onProgress:progress=>{if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send("voice:model-progress",progress);}});
  await voiceModelManager.initialize();
  const whisperRuntimeDirectory=app.isPackaged?path.join(process.resourcesPath,"app.asar.unpacked","tools","voice","whisper"):path.join(__dirname,"tools","voice","whisper");
  const openaiTranscriber=new OpenAITranscriber(),openrouterTranscriber=new OpenRouterTranscriber(),whisperTranscriber=new WhisperTranscriber({runtimeDirectory:whisperRuntimeDirectory,modelManager:voiceModelManager});
  voiceTranscriptionService=new VoiceTranscriptionService({dataRoot:canvasStorage.dataRoot,settingsService:voiceSettingsService,whisperTranscriber,openaiTranscriber,openrouterTranscriber,codexTranscriber:new(require("./voice/codex-transcriber").CodexTranscriber)({connection:()=>codexConnectionService,accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0),fetchImpl:(...args)=>require("electron").net.fetch(...args)}),logEvent:journal});
  await voiceTranscriptionService.initialize();
  const ttsWorkerRoot=app.isPackaged?path.join(process.resourcesPath,"app.asar.unpacked"):__dirname;
  voiceTtsService=new TtsService({dataRoot:canvasStorage.dataRoot,workerPath:path.join(ttsWorkerRoot,"voice","tts-worker.py")});
  const codexRuntimeDirectory = path.join(app.getPath("userData"), "codex-runtime");
  await fs.mkdir(codexRuntimeDirectory, {recursive: true});
  const codexProcessManager = new CodexProcessManager({workingDirectory: codexRuntimeDirectory});
  projectContextService = new ProjectContextService({fs, path, fsConstants});
  const managedAccessRoot=automationMode?app.getPath("userData"):path.join(app.getPath("appData"),"Visual Structure Canvas");
  const managedAccessService=new ManagedAccessGrantService({filePath:path.join(managedAccessRoot,"managed-access-grants.json")});
  workflowStore = new WorkflowStore({dataRoot:canvasStorage.dataRoot,managedAccessService,getInstructionLocale:()=>localeService.snapshot().locale});
  projectCatalogService=new ProjectCatalogService({storage:workflowStore.storage,audit:entry=>journal({level:"diagnostic",category:"workspace",action:entry.type,message:entry.type,data:entry})});
  workspaceService=new WorkspaceService({filePath:path.join(canvasStorage.dataRoot,"workspace","v1.json"),maxOpen:5});
  const legacyCatalogEntry=(await projectCatalogService.list())[0]||null;
  await workspaceService.initialize({legacyProjectId:legacyCatalogEntry?.projectId||null});
  projectRuntimeRegistry=new ProjectRuntimeRegistry({catalog:projectCatalogService,serviceFactory:async runtime=>({
    executionContext:Object.freeze({projectId:runtime.projectId,contextEpoch:runtime.contextEpoch,sourceRoot:runtime.sourceRoot,workingRoot:runtime.workingRoot,canvasStoreRoot:runtime.canvasStoreRoot}),
    run:operation=>projectCommandContext.run(runtime,operation)
  })});
  for(const projectId of workspaceService.snapshot().openProjectIds){
    try{await projectRuntimeRegistry.open(projectId);if(workspaceService.snapshot().slots[projectId]?.state==="closing")projectRuntimeRegistry.markLifecycle(projectId,"quiescing");}
    catch(error){await workspaceService.markUnavailable(projectId,String(error?.code||"unavailable"),{commandId:`startup-unavailable-${randomUUID()}`,expectedRevision:workspaceService.snapshot().revision});}
  }
  const multiProjectStateRoot=path.join(canvasStorage.dataRoot,"workspace");
  const detachedDraftStore=new AtomicJsonStore({filePath:path.join(multiProjectStateRoot,"detached-canvas-draft.json")});
  appShutdownCoordinator=new AppShutdownCoordinator({
    filePath:path.join(multiProjectStateRoot,"application-shutdown.v1.json"),
    fence:beginApplicationShutdown,
    capture:()=>captureAppShutdownTargets(),
    save:()=>mainWindow?requestMainWindowCloseSave(mainWindow):{saved:true},
    cancelSave:()=>cancelPendingCloseSaveRequests("Не получено подтверждение сохранения.","saveReceiptMissing"),
    dispose:disposeApplicationServices,
    exit:finishApplicationExit,
    publish:publishMainWindowCloseState,
    describe:item=>describeAppShutdownItem(item),
    resume:item=>resumeAppShutdownItem(item),
    check:item=>checkAppShutdownItem(item),
    changed:()=>globalControlCenter?.notifyChange({kind:"workspace"}),
    record:({action,message,...data})=>journal({level:message?"warn":"work",category:"application",action,message:message||"Закрытие Canvas",data})
  });
  await appShutdownCoordinator.restore().catch(error=>journal({level:"warn",category:"application",action:"app-close-marker-read-failed",message:error.message}));
  projectOwnerBindingRegistry=new ProjectOwnerBindingRegistry({filePath:path.join(multiProjectStateRoot,"owner-bindings.v1.json")});
  await projectOwnerBindingRegistry.initialize();
  const resourceStateStore=new AtomicJsonStore({filePath:path.join(multiProjectStateRoot,"resource-leases.v1.json")});
  const admissionStateStore=new AtomicJsonStore({filePath:path.join(multiProjectStateRoot,"admission.v1.json")});
  resourceCoordinator=new ResourceCoordinator({persist:snapshot=>resourceStateStore.write(snapshot)});
  await resourceCoordinator.restore(await resourceStateStore.read(null));
  executionAdmissionBroker=new ExecutionAdmissionBroker({
    hardCeiling:3,effectiveCapacity:3,reservedInteractive:1,resourceCoordinator,
    accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0),
    dispatchAllowed:request=>((!projectWorkflowClosing&&(backendDispatchReady||contentStartupMetadataReady&&request?.requiresModel===false&&request.ownerType==="project-content-metadata"))||projectWorkflowClosing&&projectContentRuntime?.modelBoundary?.terminalProcesses?.isCheckpointRequest?.(request)===true)&&!appShutdownCoordinator.holdsRequest(request.requestId)&&(require("./advisor/coordinator-admission").isCoordinatorAdmission(request)||!toolQueueStore?.blockedRequest(request))&&(request?.requiresModel===false||Boolean(providerAccessBinding?.isReady())),
    persist:snapshot=>admissionStateStore.write(snapshot)
  });
  await executionAdmissionBroker.restore(await admissionStateStore.read(null));
  const toolQueueStateStore=new AtomicJsonStore({filePath:path.join(multiProjectStateRoot,"tool-queue.v1.json")});
  let queueProjectScopeReadonly=id=>id;
  toolQueueStore=new ToolQueueStore({store:toolQueueStateStore,projectScopeReadonly:id=>queueProjectScopeReadonly(id)});await toolQueueStore.initialize();
  for(const job of toolQueueStore.snapshot({includeControlReceipts:false}).jobs){
    if(job.state==="waiting"&&!job.resourceLease&&(["APPLICATION_SHUTDOWN_HOLD","APPLICATION_SHUTDOWN_NOT_STARTED"].includes(job.reason)||job.technicalCheckpoint?.reason==="TECHNICAL_APPLICATION_SHUTDOWN"))appShutdownCoordinator.restoreJobCheckpoint(job.jobId);
  }
  toolQueueStore.on("changed",()=>executionAdmissionBroker.refreshAdmission().catch(error=>journal({level:"warn",category:"workspace",action:"pause-admission-refresh-failed",message:"Изменение паузы сохранено; повторная сверка допуска пока не завершена.",data:{error:String(error?.message||error)}})));
  toolAdapterRegistry=new ToolAdapterRegistry();
  toolQueueCoordinator=new ToolQueueCoordinator({queue:toolQueueStore,adapters:toolAdapterRegistry,resources:resourceCoordinator,shouldWakeForResourceChange:require('./project-content/metadata-access').shouldWakeForContentResourceChange,providerReady:()=>Boolean(providerAccessBinding?.isReady()),projectReady:projectId=>{if(projectId==="global-advisor")return true;try{return projectRuntimeRegistry.get(String(projectId),{allowClosing:true}).lifecycle==="open";}catch(_){return false;}},accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0),shutdownHeld:id=>appShutdownCoordinator.holdsJob(id),applicationClosing:()=>projectWorkflowClosing});
  projectRuntimeRegistry.on("opened",()=>toolQueueCoordinator.wake());projectRuntimeRegistry.on("changed",()=>toolQueueCoordinator.wake());
  // Reopen only the persisted process-lifetime fence. backendDispatchReady is
  // still false, so no native effect can start before adoption/recovery.
  await executionAdmissionBroker.reopenGlobal();
  const toolParentLease=(projectId,ownerType,ownerId)=>{
    const runtime=projectRuntimeRegistry.get(String(projectId),{allowClosing:true}),active=[...runtime.activeExecutions.values()].find(item=>item?.ownerType===String(ownerType)&&String(item.ownerId)===String(ownerId)&&item.admissionLeaseId);
    return active?executionAdmissionBroker.validateLease(active.admissionLeaseId,{projectId:String(projectId),ownerType:String(ownerType),ownerId:String(ownerId)}):null;
  };
  const runToolModelTurn=({projectId,ownerType,ownerId,turnOwnerId=null,signal=null,claims=[],fallbackClaims=claims,commandFingerprint=null,confirmNativeEffect},operation)=>withModelTurnAdmission({admission:executionAdmissionBroker,executionContext:modelAdmissionContext,projectId,ownerType:`${ownerType}-turn`,ownerId:String(ownerId),idempotencyKey:String(turnOwnerId||`${ownerType}:${ownerId}:${randomUUID()}`),parentLease:toolParentLease(projectId,ownerType,ownerId),claims,fallbackClaims,commandFingerprint,confirmNativeEffect,accountGeneration:Number(accountGenerationBarrier?.generation?.()??0),signal},operation);
  const testingRootForSource=(projectId,source)=>{
    const sourceRoot=path.resolve(source),separate=candidate=>{const resolved=path.resolve(candidate),fromSource=path.relative(sourceRoot,resolved),fromCandidate=path.relative(resolved,sourceRoot);return fromSource!==""&&(fromSource.startsWith("..")||path.isAbsolute(fromSource))&&fromCandidate!==""&&(fromCandidate.startsWith("..")||path.isAbsolute(fromCandidate));};
    const candidates=[path.join(canvasStorage.dataRoot,"experimental-testing"),path.join(app.getPath("userData"),"experimental-testing")];
    const selected=candidates.find(separate);if(!selected)throw Object.assign(new Error("Выберите внешний каталог для полигона: каталоги данных Canvas пересекаются с исходным проектом."),{code:"TESTING_EXTERNAL_ROOT_REQUIRED"});
    return path.join(selected,encodeURIComponent(String(projectId)));
  };
  const testingRootOutsideSource=projectId=>{
    let source;try{source=projectRuntimeRegistry.get(String(projectId),{allowClosing:true}).sourceRoot;}catch(error){if(error.code!=="PROJECT_NOT_OPEN")throw error;source=workflowStore.storage.registry?.projects?.[String(projectId)]?.sourceRoot;if(!source)throw error;}
    return testingRootForSource(projectId,source);
  };
  const experimentalTestingStore=new ExperimentalTestingStore({rootForProject:testingRootOutsideSource,startupRootsForProject:projectId=>[canvasStorage.dataRoot,app.getPath("userData")].map(root=>path.join(root,"experimental-testing",encodeURIComponent(String(projectId))))});
  const experimentalVariantService=new ExperimentalVariantService({store:experimentalTestingStore});
  experimentalTestingService=new ExperimentalTestingService({store:experimentalTestingStore,getInstructionLocale:()=>localeService.snapshot().locale,preparationService:new ExperimentalPreparationService({store:experimentalTestingStore,ignoredRootsProvider:()=>[canvasStorage.dataRoot]}),variantService:experimentalVariantService,datasetStore:new ExperimentalDatasetStore({store:experimentalTestingStore}),promotionService:new ExperimentalPromotionService({store:experimentalTestingStore,variantService:experimentalVariantService})});
  experimentalTestingService.setLifecycleAdapter(require("./experimental-testing/lifecycle-adapter").createExperimentalTestingLifecycle({runtimes:projectRuntimeRegistry,admission:executionAdmissionBroker,context:projectCommandContext,accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0),testingRootForProject:testingRootOutsideSource}));
  projectUiSessionStore=new ProjectUiSessionStore({filePathForProject:(_projectId,runtime)=>path.join(workflowStore.paths(runtime.sourceRoot).store,"ui","session.v1.json")});
  const selectedProjectLoads=new WeakMap();
  selectedProjectAssembler=new SelectedProjectAssembler({runtimes:projectRuntimeRegistry,loaders:{
    project:async runtime=>{
      const loaded=await loadCanvasProject(runtime.sourceRoot),state=JSON.parse(loaded.projectJson),workflow=workflowAvailabilityFor(runtime.sourceRoot).status==="not-initialized"?await prepareProjectWorkflow(runtime.sourceRoot):workflowAvailabilityFor(runtime.sourceRoot);
      const result={canceled:false,projectRoot:runtime.sourceRoot,projectId:runtime.projectId,contextEpoch:runtime.contextEpoch,accountGeneration:Number(accountGenerationBarrier?.generation?.()??0),workingRoot:runtime.workingRoot,projectJson:loaded.projectJson,sourcePaths:await projectAttachmentSourcePaths(runtime.sourceRoot,state),initialized:true,workflow};
      selectedProjectLoads.set(result,loaded);
      return result;
    },
    uiSession:runtime=>projectUiSessionStore.read(runtime.projectId,runtime),
    status:async runtime=>({projectId:runtime.projectId,contextEpoch:runtime.contextEpoch,aggregate:executionAdmissionBroker.projectActivity(runtime.projectId)}),
    chat:async runtime=>{const bucket=await threadRegistry.get(runtime.sourceRoot);return {projectId:runtime.projectId,contextEpoch:runtime.contextEpoch,activeThreadId:bucket.activeThreadId||null,threadIds:[...(bucket.threadIds||[])]};},
    workflow:async runtime=>({projectId:runtime.projectId,contextEpoch:runtime.contextEpoch,tasks:await workflowStore.listTasks(runtime.sourceRoot)}),
    attachments:async runtime=>{const items=attachmentService.listForProject(runtime.projectId);return {projectId:runtime.projectId,contextEpoch:runtime.contextEpoch,count:items.length,items};},
    owners:async runtime=>({projectId:runtime.projectId,contextEpoch:runtime.contextEpoch,bindings:projectOwnerBindingRegistry.forProject(runtime.projectId)}),
    permissions:async runtime=>({projectId:runtime.projectId,contextEpoch:runtime.contextEpoch,capabilities:["canvas","chat","workflow","checks","idea-architect","experimental-testing","project-cleanup","project-logging","project-autotests"],managedAccess:await managedAccessService.record(runtime.projectId),roots:{sourceRoot:runtime.sourceRoot,workingRoot:runtime.workingRoot,canvasStoreRoot:runtime.canvasStoreRoot}})
  }});
  projectCommandGuard=new ProjectCommandGuard({
    workspace:workspaceService,runtimes:projectRuntimeRegistry,
    accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0),
    permission:async({envelope,runtime,claims})=>{
      const args=Array.isArray(envelope.payload?.args)?envelope.payload.args:[];
      for(const value of args){
        if(!value||typeof value!=="object"||Array.isArray(value))continue;
        if(value.projectRoot&&path.resolve(String(value.projectRoot))!==path.resolve(runtime.sourceRoot))return false;
      }
      return (claims||[]).every(claim=>!path.isAbsolute(String(claim?.namespace||""))&&!String(claim?.namespace||"").split(/[\\/]+/).includes(".."));
    },
    audit:entry=>journal({level:"diagnostic",category:"multi-project",action:entry.type,message:entry.type,data:entry})
  });
  installProjectIpcBoundary({ipcMain,guard:projectCommandGuard,context:projectCommandContext,executionContext:modelAdmissionContext,admission:executionAdmissionBroker,assertNativeContext:({channel,runtime,args})=>{
    if(!require('./multi-project/project-ipc-boundary').isMutatingChannel(channel)||!channel.startsWith('project-center:')||['project-center:catalog','project-center:startup-ready','project-center:open-session'].includes(channel))return;
    const nativeProjectId=projectCenterService.sessionProjectIdReadonly(args[0]),owner=projectOwnerLayout.catalogProjectIdReadonly(nativeProjectId);
    const binding=projectCenterService.sessionHostBindingReadonly(args[0]);require('./multi-project/errors').invariant(owner===runtime.projectId&&binding?.projectId===runtime.projectId&&binding.contextEpoch===runtime.contextEpoch,'TARGET_MISMATCH','Native Project Center session belongs to another project context.');
  },resolveTarget:(target,runtime)=>projectOwnerBindingRegistry.resolveOrClaim({projectId:runtime.projectId,contextEpoch:runtime.contextEpoch,ownerType:target.ownerType,ownerId:target.ownerId,target}),resolveAdmission:async scope=>{
    if(scope.channel==="project-content:save")return projectContentRuntime.saveAdmission(scope);
    const configured=scope.channel==="codex:send-chat-message"?codexChatService?.getAccessMode?.()||"none":"none",workflow=scope.channel==="codex:send-chat-message"?await codexChatService?.workflowContext?.("ordinary",scope.runtime.sourceRoot).catch(()=>null):null;
    return require("./multi-project/project-command-admission").projectCommandAdmission({...scope,advisorMaterialRoot:advisorRuntime?.materials?.root,ordinaryAccessMode:workflow?.enabled?"readOnly":configured});
  },confirmNativeEffect:async({channel,lease,result,error,invoked})=>{
    if(lease.requiresModel!==true||!['codex:send-chat-message','idea-architect:send'].includes(channel))return;
    return confirmNativeModelCompletion({lease,result:channel==='codex:send-chat-message'?result?.lastTurn:result?.ideaArchitectTurn,error,invoked,ownerType:lease.ownerType});
  },fingerprintCommand:({channel,args})=>require("./project-workflow/project-command-fingerprint").nativeTaskCommandFingerprint({channel,args,sessionProjectIdReadonly:id=>projectCenterService.sessionProjectIdReadonly(id)})||(channel==="project-content:save"?require("./project-content/contracts").fingerprint([channel,args]):require("node:crypto").createHash("sha256").update(JSON.stringify([channel,args])).digest("hex")),replayMutation:scope=>{if(scope.channel==="project-content:save")return projectContentRuntime.replaySave(scope);if(scope.channel==="project-logging:update-profile")return projectLoggingService.replayProfileMutation(scope);throw scope.error;},nativeExecution:async request=>{
    if(request.channel==="project-content:command"){
      return projectContentRuntime.executeCommand(request);
    }
    const boundary=request.channel.startsWith("project-cleanup:")?projectCleanupService?.queueAdapter:request.channel.startsWith("project-logging:")?projectLoggingService?.queueAdapter:experimentalTestingService.queueAdapter;
    if(!boundary)throw Object.assign(Error("Очередь выполнения ещё не готова."),{code:"QUEUE_NOT_READY"});return boundary.executeCommand(request);
  },onEvent:async eventEnvelope=>{
    await projectOwnerBindingRegistry.resolveOrClaim({projectId:eventEnvelope.projectId,contextEpoch:eventEnvelope.contextEpoch,ownerType:eventEnvelope.ownerType,ownerId:eventEnvelope.ownerId,target:eventEnvelope});
    await projectOwnerBindingRegistry.correlate({projectId:eventEnvelope.projectId,contextEpoch:eventEnvelope.contextEpoch,ownerType:eventEnvelope.ownerType,ownerId:eventEnvelope.ownerId,target:eventEnvelope});
    if(eventEnvelope.ownerType==="ordinary-chat"&&eventEnvelope.threadId&&eventEnvelope.ownerId!==eventEnvelope.threadId)await projectOwnerBindingRegistry.resolveOrClaim({projectId:eventEnvelope.projectId,contextEpoch:eventEnvelope.contextEpoch,ownerType:eventEnvelope.ownerType,ownerId:eventEnvelope.threadId,target:eventEnvelope});
    globalControlCenter?.notifyChange({...eventEnvelope,kind:'native'});
    for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send("project:event",eventEnvelope);
  }});
  registerExperimentalTestingIpc({ipcMain,service:experimentalTestingService,getContext:()=>projectCommandContext.getStore(),sendEvent:(channel,payload)=>{for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send(channel,payload);}});
  const contentOwnedRoot=require("./project-content/storage-root").resolveContentOwnedRoot({userDataRoot:app.getPath("userData"),appDataRoot:app.getPath("appData"),isolated:Boolean(process.env.VSC_TEST_DATA_ROOT||process.env.VSC_UI_AUTOMATION==="1"||automationHeadless)});
  projectContentRuntime=require("./project-content/runtime-integration").installContentRuntime({
    ipcMain,sendEvent:(channel,payload)=>{for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send(channel,payload);},
    userDataRoot:contentOwnedRoot,contextForProject:projectId=>projectRuntimeRegistry.get(projectId,{allowClosing:true}),
    getContext:()=>projectCommandContext.getStore(),coordinator:toolQueueCoordinator,adapters:toolAdapterRegistry,
    admission:executionAdmissionBroker,ownerBindings:projectOwnerBindingRegistry,
    previewFile:target=>codeMapService.readExternalFile(target),
    promptStore:{get:(...args)=>projectPromptStore.get(...args),snapshotPath:(...args)=>projectPromptStore.snapshotPath(...args)},
    getInstructionLocale:()=>localeService.snapshot().locale,
    selectRoleProfiles:async projectId=>{
      const project=await projectCenterStore.readProject(projectId),selected=modelCatalogService.getState();
      return {promptRevision:project?.projectCheckPolicy?.promptSelectionRevision||1,modelId:selected.selectedModelId,reasoningEffort:selected.selectedReasoningEffort};
    }
  });
  projectRuntimeRegistry.on("opened",runtime=>{void projectContentRuntime.adoptProject(runtime.projectId).catch(error=>journal({level:"warn",category:"project-content",action:"adoption-unconfirmed",message:"Данные Наполнения требуют восстановления; запуск не подтверждён.",data:{projectId:runtime.projectId,code:error.code||"CONTENT_RECOVERY_FAILED"}}));});
  const projectCleanupStore=new ProjectCleanupStore({rootForProject:projectId=>resolveProjectCleanupStorage(projectRuntimeRegistry.get(projectId,{allowClosing:true})).storeRoot});
  projectCleanupService=new ProjectCleanupService({store:projectCleanupStore,getInstructionLocale:()=>localeService.snapshot().locale,inventoryService:new CleanupInventoryService(),buildContractService:new CleanupBuildContractService(),processRunner:new CleanupProcessRunner(),workspaceService:new CleanupWorkspaceService({store:projectCleanupStore})});
  projectCleanupService.setLifecycleAdapter(require("./project-cleanup/lifecycle-adapter").createCleanupLifecycle({runtimes:projectRuntimeRegistry,admission:executionAdmissionBroker,context:projectCommandContext,pathsForSession:(projectId,sessionId)=>projectCleanupStore.sessionPaths(projectId,sessionId),accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0)}));
  const cleanupQueueBoundary=new (require("./multi-project/cleanup-queue-boundary").CleanupQueueBoundary)({service:projectCleanupService,receipts:new (require("./multi-project/native-invocation-receipt-store").NativeInvocationReceiptStore)({rootForProject:projectId=>projectCleanupStore.projectPaths(projectId).root}),queue:toolQueueStore,coordinator:toolQueueCoordinator,contextForProject:async projectId=>projectRuntimeRegistry.get(projectId,{allowClosing:true}),observeStopped:require("./project-cleanup/queue-observer").createCleanupQueueObserver({service:projectCleanupService,admission:executionAdmissionBroker})});
  toolAdapterRegistry.register("project-cleanup",cleanupQueueBoundary.adapter());projectCleanupService.setQueueAdapter(cleanupQueueBoundary);
  registerProjectCleanupIpc({ipcMain,service:projectCleanupService,getContext:()=>projectCommandContext.getStore(),sendEvent:(channel,payload)=>{for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send(channel,payload);}});
  projectLoggingService=new ProjectLoggingService({
    rootForProject:projectId=>path.join(projectRuntimeRegistry.get(projectId,{allowClosing:true}).canvasStoreRoot,"project-logging"),
    getInstructionLocale:()=>localeService.snapshot().locale
  });
  projectLoggingService.setLifecycleAdapter(require("./project-logging/lifecycle-adapter").createLoggingLifecycle({runtimes:projectRuntimeRegistry,admission:executionAdmissionBroker,context:projectCommandContext,rootForProject:projectId=>projectLoggingService.paths(projectId).root,cycleForInvocation:input=>loggingQueueBoundary.nativePermit(input),accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0)}));
  const loggingQueueBoundary=new (require("./multi-project/logging-queue-boundary").LoggingQueueBoundary)({service:projectLoggingService,receipts:new (require("./multi-project/native-invocation-receipt-store").NativeInvocationReceiptStore)({rootForProject:projectId=>projectLoggingService.paths(projectId).root}),queue:toolQueueStore,coordinator:toolQueueCoordinator,contextForProject:async projectId=>projectRuntimeRegistry.get(projectId,{allowClosing:true}),observeStopped:require("./project-logging/queue-observer").createLoggingQueueObserver({service:projectLoggingService,admission:executionAdmissionBroker})});
  projectLoggingService.setQueueAdapter(loggingQueueBoundary);toolAdapterRegistry.register("project-logging",loggingQueueBoundary.adapter());
  registerProjectLoggingIpc({ipcMain,service:projectLoggingService,getContext:()=>projectCommandContext.getStore(),sendEvent:(channel,payload)=>{for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send(channel,payload);}});
  projectAutotestsService=new ProjectAutotestsService({
    rootForProject:projectId=>path.join(projectRuntimeRegistry.get(projectId,{allowClosing:true}).canvasStoreRoot,"project-autotests"),
    getInstructionLocale:()=>localeService.snapshot().locale
  });
  projectAutotestsService.setLifecycleAdapter({run:async(context,operation)=>{
    const runtime=projectRuntimeRegistry.get(context.projectId,{allowClosing:true}),ownerId=String(context.ownerId),writing=context.kind==="project-autotests-write"||context.kind==="project-autotests-migration",sourceRoot=await fs.realpath(runtime.workingRoot||runtime.sourceRoot),autotestsRoot=await fs.realpath(path.join(runtime.canvasStoreRoot,"project-autotests")).catch(()=>path.join(runtime.canvasStoreRoot,"project-autotests")),claims=writing?[{resourceRoot:sourceRoot,namespace:context.kind==="project-autotests-migration"?"project-baseline":"source-path:autotests",domain:"source",mode:"write",confidence:"exact"},{resourceRoot:autotestsRoot,namespace:"project-baseline",domain:"autotests",mode:"write",confidence:"exact"}]:[{resourceRoot:sourceRoot,namespace:"project-baseline",domain:"source",mode:"read",confidence:"exact"},{resourceRoot:autotestsRoot,namespace:"project-baseline",domain:"autotests",mode:"read",confidence:"exact"}];
    if(context.cyclePermit){context.cyclePermit.validate(null,{requiresModel:false});runtime.activeExecutions.set(ownerId,Object.freeze({ownerType:"project-autotests",ownerId,runId:context.runId||null,kind:context.kind,cycleLease:true}));try{return await projectCommandContext.run(runtime,operation);}finally{runtime.activeExecutions.delete(ownerId);}}
    const lease=await executionAdmissionBroker.acquire({projectId:context.projectId,ownerType:"project-autotests",ownerId,class:"background",requiresModel:context.kind==="project-autotests-chat",idempotencyKey:`project-autotests:${context.kind}:${context.runId||context.operationId||"operation"}:${randomUUID()}`,accountGeneration:Number(accountGenerationBarrier?.generation?.()??0),resourceClaims:claims},{signal:context.signal});
    executionAdmissionBroker.validateLease(lease.leaseId,{projectId:context.projectId,ownerId});runtime.activeExecutions.set(ownerId,Object.freeze({ownerType:"project-autotests",ownerId,runId:context.runId||null,operationId:context.operationId||null,kind:context.kind,admissionLeaseId:lease.leaseId}));const heartbeat=setInterval(()=>executionAdmissionBroker.heartbeat(lease.leaseId).catch(()=>{}),10000);heartbeat.unref?.();let outcome="completed",failure=null,evidence=null;
    try{const execute=()=>projectCommandContext.run(runtime,operation);const result=context.kind==="project-autotests-chat"?await modelAdmissionContext.run({admission:executionAdmissionBroker,lease,projectId:String(context.projectId),ownerType:"project-autotests",ownerId},execute):await execute();evidence=result?.nativeCompletion??null;return result;}catch(error){failure=error;evidence=error.nativeCompletion??null;outcome=error.nativeCompletion?.nativeStatus==="interrupted"||["AUTOTEST_RUN_CANCELED","turn_interrupted"].includes(error?.code)?"stopped":"error";throw error;}finally{clearInterval(heartbeat);runtime.activeExecutions.delete(ownerId);await executionAdmissionBroker.release(lease.leaseId,{outcome,error:failure,evidence}).catch(()=>{});}
  }});
  const autotestsQueueBoundary=new AutotestsQueueBoundary({service:projectAutotestsService,queue:toolQueueStore,coordinator:toolQueueCoordinator});
  toolAdapterRegistry.register("project-autotests",createAutotestsToolAdapter({service:projectAutotestsService,
    contextForProject:async projectId=>{const runtime=projectRuntimeRegistry.get(projectId,{allowClosing:true});return {projectId:String(projectId),sourceRoot:runtime.sourceRoot,codeRoot:runtime.workingRoot||runtime.sourceRoot,canvasStoreRoot:runtime.canvasStoreRoot,contextEpoch:runtime.contextEpoch};},
    permitFor:ref=>({validate:(claims,options)=>toolQueueCoordinator.validateCycle(ref.jobId,claims,options)}),
    observe:async(ref,run)=>{
      if(projectAutotestsService.ownedEntry(ref.projectId,run.runId))return {effectActive:true,effectStopped:false};
      if(run.status==="QUEUED"&&run.selectionPending===true)return {effectActive:false,effectStopped:true,notStarted:true};
      if(["COMPLETED","CANCELED","ERROR"].includes(run.status)||run.status==="PAUSED"&&!run.currentPath)return {effectActive:false,effectStopped:true,resumeSafe:run.status==="PAUSED"};
      return {effectActive:false,effectStopped:false};
    }}));
  projectAutotestsService.setQueueAdapter({accept:autotestsQueueBoundary.accept.bind(autotestsQueueBoundary),readAcceptanceReadonly:autotestsQueueBoundary.readAcceptanceReadonly.bind(autotestsQueueBoundary),control:autotestsQueueBoundary.control.bind(autotestsQueueBoundary),assertReleased:autotestsQueueBoundary.assertReleased.bind(autotestsQueueBoundary),controlExecution:autotestsQueueBoundary.controlExecution.bind(autotestsQueueBoundary),settled:autotestsQueueBoundary.settled.bind(autotestsQueueBoundary)});
  projectAutotestsService.on("changed",event=>{const runId=event?.runId;if(!runId)return;projectAutotestsService.runState(event.projectId,runId).then(run=>{const job=autotestsQueueBoundary.find(run);if(job)return toolQueueCoordinator.refresh(job.jobId);}).catch(()=>{});});
  registerProjectAutotestsIpc({ipcMain,service:projectAutotestsService,getContext:()=>projectCommandContext.getStore(),chooseAttachments:async()=>{const result=await dialog.showOpenDialog(mainWindow,{title:readNativeDialog()('autotestAdvisorAttachments'),properties:["openFile","multiSelections"]});return result.canceled?[]:result.filePaths;},sendEvent:(channel,payload)=>{for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send(channel,payload);}});
  notificationAdapter=new NotificationAdapter({
    filePath:path.join(multiProjectStateRoot,"notifications.v1.json"),Notification:automationMode?null:Notification,
    validateActivation:async record=>Boolean((await projectCatalogService.get(record.projectId).catch(()=>null))&&record.accountGeneration===Number(accountGenerationBarrier?.generation?.()??0)),
    onNavigate:async target=>{if(mainWindow&&!mainWindow.isDestroyed()){if(mainWindow.isMinimized())mainWindow.restore();mainWindow.show();mainWindow.focus();mainWindow.webContents.send("workspace:navigate",target);}}
  });
  await notificationAdapter.initialize();
  workspaceService.on("changed",snapshot=>{for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send("workspace:changed",snapshot);});
  const projectCheckStore = new ProjectCheckStore({rootProvider:projectRoot=>workflowStore.paths(projectRoot).projectChecks});
  const projectCheckContextAdapter=new ProjectCheckContextAdapter({store:projectCheckStore});
  let projectCheckSourceReviewGuard=null;
  const projectCheckGrantService=new PermissionGrantService();
  const projectCheckChatService=new ChatCheckConversationService();
  const projectCheckCampaignRunner=new CampaignRunner();
  const projectCheckImplementationMap=new CapsuleImplementationMapService();
  const projectCheckSemanticBranches=new SemanticBranchService();
  projectCheckVisualAdapter=new VisualScenarioAdapter({capture:createElectronVisualCapture({BrowserWindow})});
  const projectCheckMethodRunner=new MethodRunner({grantService:projectCheckGrantService,httpAdapter:new HttpEvidenceBroker(),visualAdapter:projectCheckVisualAdapter});
  const projectCheckCheckpointService=new ProjectCheckpointService({store:projectCheckStore,ignoredRootsProvider:()=>[canvasStorage.dataRoot]});
  projectCheckSessionService = new ProjectCheckSessionService({
    store:projectCheckStore,
    getInstructionLocale:()=>localeService.snapshot().locale,
    inventoryService:new ScopeInventoryService({ignoredRootsProvider:()=>[canvasStorage.dataRoot]}),
    auditRunner:new StaticAuditRunner(),
    canvasScopeService:new CanvasScopeService({repositoryProvider:root=>workflowStore.storage.repositoryFor(root)}),
    implementationMapService:projectCheckImplementationMap,
    semanticBranchService:projectCheckSemanticBranches,
    criteriaPlanService:new CriteriaPlanService({methodAvailability:projectCheckMethodRunner.availability()}),
    grantService:projectCheckGrantService,
    methodRunner:projectCheckMethodRunner,
    chatConversationService:projectCheckChatService,
    quickPassJournal:new QuickPassJournal({store:projectCheckStore}),
    scopedContextService:new ScopedContextService({store:projectCheckStore}),
    fixAnalysisService:new FixAnalysisService(),
    campaignPlanner:new CampaignPlanner(),
    campaignRunner:projectCheckCampaignRunner,
    checkpointService:projectCheckCheckpointService,
    campaignCommitService:new CampaignCommitService({store:projectCheckStore,checkpointService:projectCheckCheckpointService}),
    reportService:new ProjectCheckReportService(),
    retentionService:new RetentionService(),
    auditMapLayer:new AuditMapLayer(),
    checkerCatalogService:new CheckerCatalogService({rootProvider:root=>path.join(workflowStore.paths(root).projectChecks,"templates")}),
    checkBriefService:new CheckBriefService(),
    findingReviewService:new FindingReviewService(),
    checkAdvisorService:new CheckAdvisorService(),
    contextAdapter:projectCheckContextAdapter,
    projectIdForRoot:root=>workflowStore.paths(root).projectId
  });
  projectCheckSessionService.setLifecycleAdapter(require("./project-checks/lifecycle-adapter").createCheckLifecycle({runtimes:projectRuntimeRegistry,admission:executionAdmissionBroker,executionContext:projectCommandContext,accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0),readSession:(root,sessionId)=>projectCheckSessionService.get(root,sessionId),artifactRootForProject:root=>projectCheckStore.paths(root).root}));
  projectChecksControlPlane = new ProjectChecksControlPlane({service:projectCheckSessionService,getProjectRoot:currentProjectRoot});
  projectCheckSessionService.on("changed",change=>{
    for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send("project-checks:changed",change);
    const descriptions={"audit-complete":"Аудит завершён.","reaudit-complete":"Повторный аудит завершён.","quick-pass":"Быстрый проход проверки завершён.","campaign-step-result":"Результат шага исправления сохранён.","campaign-blocked":"Исправление требует внимания.","quick-recovery":"После прерывания требуется восстановление проверки.","canvas-scope-changed":"Состав проекта изменился во время проверки."};
    if(workJournalStore&&descriptions[change.reason]&&change.projectId&&change.sessionId)void workJournalStore.append({projectId:change.projectId,ownerType:"project-check",ownerId:change.sessionId,sourceId:`session:${change.revision}:${change.reason}`,type:["campaign-blocked","quick-recovery","canvas-scope-changed"].includes(change.reason)?"error":"check",importance:"key",text:descriptions[change.reason]}).catch(()=>{});
  });
  registerProjectChecksIpc({ipcMain,controlPlane:projectChecksControlPlane,beforeOperation:()=>projectCheckRecoveryGate(),withSourceReview:(request,operation)=>{
    if(!projectCheckSourceReviewGuard)throw Object.assign(new Error("Управление восстановлением ещё не готово."),{code:"STARTUP_NOT_READY"});
    return projectCheckSourceReviewGuard.run(currentProjectRoot(),request,operation);
  },confirmGrant:async request=>{
    if(automationMode&&process.env.VSC_TEST_PROJECT_CHECK_AUTO_APPROVE==="1")return true;
    const reviewedSession=await projectCheckSessionService.get(currentProjectRoot(),String(request.sessionId||"")),grantType=String(request.grantType||"dynamic-execution"),exactGrant=projectCheckSessionService.grantSpecification(reviewedSession,grantType);
    if(automaticGrantReviewAllowed(reviewedSession,grantType,exactGrant))return true;
    const text=readNativeDialog();
    const detail=require("./project-checks/permission-review-summary").permissionReviewSummary(reviewedSession,grantType,exactGrant,text);
    const owner=taskCenterWindow&&!taskCenterWindow.isDestroyed()?taskCenterWindow:mainWindow;
    const response=await dialog.showMessageBox(owner,{type:"warning",buttons:[text('cancel'),text('checkGrantProceed')],defaultId:0,cancelId:0,noLink:true,title:text('checkGrantTitle'),message:text('checkGrantQuestion'),detail});
    return response.response===1;
  },confirmCancel:async request=>{
    if(automationMode&&process.env.VSC_TEST_PROJECT_CHECK_AUTO_APPROVE==="1")return true;
    const changes=request.cancelPreview?.changes||[],conflicts=request.cancelPreview?.conflicts||[];
    const owner=taskCenterWindow&&!taskCenterWindow.isDestroyed()?taskCenterWindow:mainWindow;
    const text=readNativeDialog();
    const detail=text('checkCancelDetail',{changes:changes.length,conflicts:conflicts.length,paths:changes.slice(0,30).join("\n")});
    const response=await dialog.showMessageBox(owner,{type:"warning",buttons:[text('cancel'),text('checkCancelAction')],defaultId:0,cancelId:0,noLink:true,title:text('checkCancelTitle'),message:text('checkCancelQuestion'),detail});
    return response.response===1;
  },confirmRestore:async request=>{
    if(automationMode&&process.env.VSC_TEST_PROJECT_CHECK_AUTO_APPROVE==="1")return true;
    const changes=request.restorePreview?.changes||[],conflicts=request.restorePreview?.conflicts||[],owner=taskCenterWindow&&!taskCenterWindow.isDestroyed()?taskCenterWindow:mainWindow;
    const text=readNativeDialog();
    const detail=text('checkRestoreDetail',{changes:changes.length,conflicts:conflicts.length,paths:changes.slice(0,30).join("\n")});
    const response=await dialog.showMessageBox(owner,{type:"warning",buttons:[text('cancel'),text('checkRestoreAction')],defaultId:0,cancelId:0,noLink:true,title:text('checkRestoreTitle'),message:text('checkRestoreQuestion'),detail});
    return response.response===1;
  },confirmEvidenceDeletion:async request=>{
    const session=await projectCheckSessionService.get(currentProjectRoot(),String(request.sessionId||"")),available=(session.evidence||[]).filter(item=>item.available!==false).length,owner=taskCenterWindow&&!taskCenterWindow.isDestroyed()?taskCenterWindow:mainWindow;
    const text=readNativeDialog();
    const response=await dialog.showMessageBox(owner,{type:"warning",buttons:[text('cancel'),text('checkEvidenceAction')],defaultId:0,cancelId:0,noLink:true,title:text('checkEvidenceTitle'),message:text('checkEvidenceQuestion'),detail:text('checkEvidenceDetail',{available})});
    return response.response===1;
  },confirmExport:async request=>{
    const session=await projectCheckSessionService.get(currentProjectRoot(),String(request.sessionId||"")),owner=taskCenterWindow&&!taskCenterWindow.isDestroyed()?taskCenterWindow:mainWindow;
    const text=readNativeDialog();
    const detail=text('checkExportDetail',{title:session.title,findings:(session.findings||[]).length,gaps:(session.runtimeGaps||[]).length});
    const response=await dialog.showMessageBox(owner,{type:"question",buttons:[text('cancel'),text('checkExportAction')],defaultId:0,cancelId:0,noLink:true,title:text('checkExportTitle'),message:text('checkExportQuestion'),detail});
    return response.response===1;
  }});
  codeMapService = new CodeMapService({
    storageDirectoryProvider: projectRoot => path.join(workflowStore.paths(projectRoot).canvas,"code-map"),
    ignoredRootsProvider:()=>[canvasStorage.dataRoot]
  });
  projectCheckImplementationMap.setCodeMapService(codeMapService);
  projectLoggingService.setCodeMapService(codeMapService);
  applicationLogService = new ApplicationLogService({
    fs,
    userDataPath: app.getPath("userData"),
    getProjectRoot: () => projectContextService?.getContext().currentProjectDirectory || null,
    projectLogsDirectoryProvider: projectRoot => workflowStore.paths(projectRoot).events
  });
  recoveryService=new RecoveryService({
    userDataPath:app.getPath("userData"),
    maxHistory:3,
    projectRecoveryRootProvider: projectRoot => path.join(workflowStore.paths(projectRoot).canvas,"recovery")
  });
  projectJsonWatchService=new ProjectJsonWatchService({fs,fsSync,path});
  projectJsonWatchService.on("changed",async({projectRoot,projectJson,state})=>{
    try{
      const sourcePaths=await projectAttachmentSourcePaths(projectRoot,state);
      if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send("project:external-json-changed",{projectRoot,projectJson,sourcePaths});
      journal({level:"important",category:"project",action:"external-project-json-changed",message:"Внешнее изменение project.json передано на обновление карты.",projectRoot});
    }catch(error){
      journal({level:"error",category:"project",action:"external-project-json-change-failed",message:"Не удалось подготовить внешнее изменение project.json.",projectRoot,data:{error:String(error?.message||error)}});
    }
  });
  projectJsonWatchService.on("watch-error",error=>journal({level:"error",category:"project",action:"external-project-json-watch-failed",message:"Наблюдение за project.json остановлено с ошибкой.",data:{error:String(error?.message||error)}}));
  gitChangeService=new GitChangeService();
  aiSafetyService=new AiSafetyService({userDataPath:app.getPath("userData"),codeMapService});
  releaseService=new ReleaseService({userDataPath:app.getPath("userData"),app,applicationLogService});
  configureBackgroundUpdates();
  codexConnectionService = new CodexConnectionService({
    processManager: codexProcessManager,
    openExternal: url => shell.openExternal(url)
  });
  const settingsService = new CodexSettingsService({userDataPath: app.getPath("userData")});
  const modelCatalogService = new ModelCatalogService({connectionService: codexConnectionService, settingsService});
  const userRulesService=new (require("./context-delivery/user-rules/service").UserRulesService)({storage:workflowStore.storage,onChange:change=>{for(const w of BrowserWindow.getAllWindows())if(!w.isDestroyed())w.webContents.send("user-rules:changed",change);}});
  await userRulesService.initialize();
  const permissionPolicyService = new PermissionPolicyService({
    projectContextService,
    projectRulesProvider: () => null, // Addressed user rules are assembled once at the actual dispatch boundary.
    protectedRootsProvider:()=>[canvasStorage.dataRoot]
  });
  const attachmentService = new AttachmentService({
    userDataPath: app.getPath("userData"),
    extractor: new DocumentExtractionService(),
    getProjectRoot: () => projectContextService?.getContext().currentProjectDirectory || null,
    getProjectBinding:()=>{
      const active=projectCommandContext.getStore();
      if(active?.projectId)return {projectId:active.projectId,contextEpoch:active.contextEpoch,projectRoot:active.sourceRoot};
      const selectedId=workspaceService?.snapshot?.().selectedProjectId;
      if(!selectedId)return null;
      try{const runtime=projectRuntimeRegistry.get(selectedId,{allowClosing:true});return {projectId:runtime.projectId,contextEpoch:runtime.contextEpoch,projectRoot:runtime.sourceRoot};}catch(_){return null;}
    }
  });
  const canvasContextService = new CanvasContextService({projectJsonPathProvider: () => workflowStore.storage.canvasSourcePath(currentProjectRoot())});
  const canvasDocumentAccessService=new CanvasDocumentAccessService({pathsProvider:projectRoot=>workflowStore.paths(projectRoot)});
  const documentCollectionService=new DocumentCollectionService({storage:workflowStore.storage,pathsProvider:projectRoot=>workflowStore.paths(projectRoot)});
  documentExportService=new DocumentExportService({storage:workflowStore.storage,pathsProvider:projectRoot=>workflowStore.paths(projectRoot)});
  const implementationDocumentService=new ImplementationDocumentService({pathsProvider:projectRoot=>workflowStore.paths(projectRoot)});
  const approvalService = new ApprovalService({rpcProvider: () => codexConnectionService?.getRpc()});
  const threadRegistry = new ThreadRegistry({filePathForProject: projectRoot => projectRoot
    ? workflowStore.paths(projectRoot).chatIndex
    : path.join(canvasStorage.dataRoot,"chats","global.json")});
  const chatRecoveryJournal=new ChatRecoveryJournal({directoryForProject:projectRoot=>projectRoot
    ? workflowStore.paths(projectRoot).chats
    : path.join(canvasStorage.dataRoot,"chats")});
  const ordinaryQueueStore = new OrdinaryQueueStore({
    filePathForProject: projectRoot => projectRoot
      ? workflowStore.paths(projectRoot).chatQueue
      : path.join(canvasStorage.dataRoot, "chats", "queue.json"),
    attachmentRootForProject: projectRoot => projectRoot
      ? workflowStore.paths(projectRoot).chatAttachments
      : path.join(canvasStorage.dataRoot, "chats", "attachments")
  });
  const usageStatisticsStore = new UsageStatisticsStore({
    filePathForProject: projectRoot => projectRoot
      ? path.join(workflowStore.paths(projectRoot).chats, "statistics.json")
      : path.join(canvasStorage.dataRoot, "chats", "statistics.json")
  });
  usageStatisticsService = new UsageStatisticsService({
    connectionService: codexConnectionService,
    store: usageStatisticsStore,
    accountFilePath: path.join(canvasStorage.dataRoot, "chats", "rate-limits.json"),
    accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0),
    isAppActive: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized())
  });
  providerAccessBinding=new ProviderAccessBinding({usage:usageStatisticsService,admission:executionAdmissionBroker,accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0),wake:()=>toolQueueCoordinator?.wake?.()});
  operationStateStore=new OperationStateStore({directoryForProject:projectRoot=>projectRoot?workflowStore.paths(projectRoot).operations:path.join(canvasStorage.dataRoot,"operations")});
  operationProjectionService=new OperationProjectionService({store:operationStateStore});
  const ordinaryObservationCoordinator=new ThreadObservationCoordinator();
  const notifyCodeMapCenterChange=(projectRoot,{jobId,operationId,attemptId}={})=>{
    if(!globalControlCenter)return;
    try{globalControlCenter.notifyChange({kind:'native',projectId:workflowStore.paths(projectRoot).projectId,ownerType:'code-map',ownerId:jobId,jobId,operationId,attemptId});}
    catch(error){try{journal({level:'warn',category:'workspace',action:'code-map-center-hint-failed',message:'Не удалось уведомить Центр о сохранённом состоянии карты кода.',data:{code:error.code||'CENTER_OBSERVER_FAILED'}});}catch{}}
  };
  const codeMapDescriptionOwner=(correlation={},context={})=>{
    if(!context||typeof context.projectRoot!=='string'||!path.isAbsolute(context.projectRoot)||typeof context.operationId!=='string'||!context.operationId)return null;
    const job=codeMapDescriptionJobs.get(context.projectRoot),jobType=job?.mode==='code'?'code-map-code-description':'code-map-description';
    return job&&job.id===correlation.jobId&&jobType===correlation.jobType&&job.activityOperationId===context.operationId&&job.activityAttemptId===context.attemptId&&typeof context.attemptId==='string'&&context.ownerRef?.jobId===job.id&&context.ownerRef?.jobType===jobType?job:null;
  };
  operationStateService=new OperationStateService({
    store:operationStateStore,
    projection:operationProjectionService,
    authorities:{
      "ordinary-chat":new CodexExecutionAuthority({rpcProvider:()=>codexConnectionService?.getRpc(),observationCoordinator:ordinaryObservationCoordinator}),
      "managed-task":new CodexExecutionAuthority({rpcProvider:()=>codexConnectionService?.getRpc(),observationCoordinator:ordinaryObservationCoordinator}),
      "project-check":new CodexExecutionAuthority({rpcProvider:()=>codexConnectionService?.getRpc(),observationCoordinator:ordinaryObservationCoordinator}),
      "auxiliary-llm":new AuxiliaryExecutionAuthority({lookup:codeMapDescriptionOwner,requestStop:async(correlation,context)=>{const job=codeMapDescriptionOwner(correlation,context);if(!job)return {requested:false};job.requestedAction="stop";job.controller?.abort?.("stop");return {requested:true};}})
    }
  });
  await Promise.all([
    applicationLogService.load(),
    settingsService.load(),
    threadRegistry.load(),
    usageStatisticsService.initialize(projectContextService.getContext().currentProjectDirectory || null),
    recoveryService.beginSession()
  ]);
  crashDiagnostics=new CrashDiagnostics({
    record:entry=>applicationLogService.record(entry),
    fallback:entry=>recordStartupFailure(new Error(`Crash diagnostics fallback: ${JSON.stringify(entry)}`)),
    metricsProvider:()=>app.getAppMetrics(),
    memoryProvider:()=>process.memoryUsage(),
    contextProvider:()=>{
      const root=projectContextService?.getContext?.().currentProjectDirectory||null;
      const active=codexChatService?.active?.()||null;
      const queueState=codexChatService?.queueState?.(active?.threadId)||null;
      return {
        projectId:root?createHash("sha256").update(path.resolve(root).toLowerCase()).digest("hex").slice(0,16):null,
        threadId:active?.threadId||null,
        turnId:active?.activeTurnId||active?.stream?.active?.turnId||null,
        taskId:active?.implementationContext?.taskId||null,
        operationId:active?.operationId||null,
        status:active?.status||null,
        queues:{count:Array.isArray(queueState?.pendingMessages)?queueState.pendingMessages.length:0}
      };
    }
  });
  installAppCrashDiagnostics(app,crashDiagnostics);
  applicationLogService.subscribe(change => {
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send("journal:changed", change);
  });
  const threadHistoryService = new ThreadHistoryService({
    rpcProvider: () => codexConnectionService?.getRpc(),
    registry: threadRegistry,
    projectContextService,
    taskProvider: projectRoot => workflowStore.listTasks(projectRoot)
  });
  const threadEventRouter = new ThreadEventRouter();
  const workflowPlan = new WorkflowPlan();
  codexChatService = new CodexChatService({
    connectionService: codexConnectionService,
    projectContextService,
    config: CODEX_CONFIG,
    settingsService,
    modelCatalogService,
    permissionPolicyService,
    attachmentService,
    canvasContextService,
    canvasDocumentAccessService,
    approvalService,
    registry: threadRegistry,
    ordinaryQueueStore,
    ordinaryRecoveryJournal:chatRecoveryJournal,
    materialRootProvider:projectRoot=>projectRoot?workflowStore.paths(projectRoot).chatAttachments:path.join(canvasStorage.dataRoot,"chats","attachments"),
    operationService:operationStateService,
    observationCoordinator:ordinaryObservationCoordinator,
    historyService: threadHistoryService,
    ordinaryHistoryRootsReadonly:sourceRoot=>{if(!workflowStore.storage.entryFor(sourceRoot))return [];const owned=workflowStore.paths(sourceRoot);return [owned.agentsOrdinary,owned.agentsOrdinaryDirect];},
    eventRouter: threadEventRouter,
    usageStatisticsService,
    workflowPlan,
    projectIdForSourceReadonly:sourceRoot=>workflowStore.storage.entryFor(sourceRoot)?.[0]||null,
    queuedDispatchAdmission:async(dispatch,operation)=>{
      const {ownerKind,projectPath,ownerId,target}=dispatch,commandFingerprint=require("./codex/ordinary-queue-store").outboxInvocationFingerprint(dispatch);
      const projectId=workflowStore.paths(projectPath).projectId,runtime=projectRuntimeRegistry.get(projectId,{allowClosing:true});
      if(ownerKind==="idea-architect")return runToolModelTurn({projectId,ownerType:"idea-architect",ownerId:String(ownerId),turnOwnerId:`idea-queue:${ownerId}:${randomUUID()}`,commandFingerprint,confirmNativeEffect:turn=>confirmNativeModelCompletion({...turn,ownerType:"idea-architect-turn",result:turn.result?.ideaArchitectTurn}),fallbackClaims:[{resourceRoot:runtime.canvasStoreRoot,namespace:"idea-architect-documents",domain:"documents",mode:"write",confidence:"exact"}]},operation);
      const configured=codexChatService?.getAccessMode?.()||"none",workflow=await codexChatService?.workflowContext?.("ordinary",projectPath).catch(()=>null),accessMode=workflow?.enabled?"readOnly":configured,sourceRoot=await fs.realpath(runtime.sourceRoot),claims=accessMode==="none"?[]:accessMode==="fullAccess"?[{namespace:"system-wide",domain:"source",mode:"write",confidence:"exact"}]:[{resourceRoot:sourceRoot,namespace:"project-baseline",domain:"source",mode:accessMode==="workspaceWrite"?"write":"read",confidence:"exact"}];
      return runToolModelTurn({projectId,ownerType:"ordinary-chat",ownerId:String(ownerId),turnOwnerId:`ordinary-queue:${ownerId}:${randomUUID()}`,commandFingerprint,confirmNativeEffect:turn=>confirmNativeModelCompletion({...turn,ownerType:"ordinary-chat-turn",result:turn.result?.lastTurn}),fallbackClaims:claims},operation);
    },
    modelDispatchGuard:require("./multi-project/model-dispatch-guard").createModelDispatchGuard({admission:executionAdmissionBroker,context:modelAdmissionContext,providerReady:()=>Boolean(providerAccessBinding?.isReady()),validateTarget:({runtime,request,kind,binding,lease})=>{
      if(!runtime?.projectPath||workflowStore.paths(runtime.projectPath).projectId!==binding.projectId)throw Object.assign(new Error("Чат принадлежит другому проекту."),{code:"TARGET_MISMATCH"});
      if(request?.threadId!==runtime.threadId)throw Object.assign(new Error("Запрос принадлежит другому чату."),{code:"TARGET_MISMATCH"});
      if(kind==="start")require("./multi-project/model-source-permissions").validateModelSourcePermissions({request,lease,sourceRoot:projectRuntimeRegistry.get(binding.projectId,{allowClosing:true}).sourceRoot});
    }}),
    modelDispatchCheckpoint:({runtime,request,turnId,terminalStatus})=>terminalStatus
      ?executionAdmissionBroker.recordNativeTerminal(runtime.modelExecution.admissionLeaseId,{threadId:request.threadId,turnId,status:terminalStatus})
      :executionAdmissionBroker.recordNativeDispatch(runtime.modelExecution.admissionLeaseId,{threadId:request.threadId,turnId}),
    projectHtmlCapture: options => captureProjectHtml({BrowserWindow, ...options}),
    logEvent: journal,
    workflowContextProvider: async (projectRoot, turnMode = "ordinary", ordinaryInstructionSet = null,managedInstructionSet=null) => {
      await workflowStore.syncProjectAgentInstructions(projectRoot);
      const workflowPaths = workflowStore.paths(projectRoot);
      const modePath = path.join(workflowPaths.agentsManaged, turnModeModuleFile(turnMode));
      const rawSettings = await fs.readFile(workflowPaths.workflowSettings, "utf8");
      const settings = JSON.parse(rawSettings);
      const managedTurn = turnMode !== "ordinary";
      const routingEnabled = !managedTurn && settings.enabled === true;
      const agentsPath = routingEnabled ? workflowPaths.ordinaryAgent : workflowPaths.ordinaryDirectAgent;
      const localizedOrdinary=!managedTurn&&ordinaryInstructionSet!=null;
      const ordinaryInstructions=localizedOrdinary?workflowStore.ordinaryAgentInstructions(projectRoot,ordinaryInstructionSet,{routing:routingEnabled}):'';
      const dialogue=turnMode==='task-dialogue'?require('./continuous-workflow/localized-task-dialogue').taskDialogue(managedInstructionSet):null;
      const [agentInstructions,modeInstructions] = dialogue
        ?[dialogue.part('dialogueManaged'),dialogue.part('dialogueModule')]
        :managedTurn ? await Promise.all([fs.readFile(workflowPaths.managedCommon,"utf8"),fs.readFile(modePath,"utf8")]) : ["",""];
      return {
        enabled: managedTurn || routingEnabled,
        turnMode,
        applyProjectRulesToSmartMemory: managedTurn && settings.applyProjectRulesToSmartMemory === true,
        routingRoutes: null,
        developerInstructions: managedTurn?[agentInstructions,modeInstructions].filter(Boolean).join("\n\n"):ordinaryInstructions,
        controlPlaneRoot: workflowPaths.store,
        instructionRoot: managedTurn?workflowPaths.agentsManaged:routingEnabled?workflowPaths.agentsOrdinary:workflowPaths.agentsOrdinaryDirect,
        instructionSource: managedTurn||localizedOrdinary?null:agentsPath,
        instructionSourcePaths: managedTurn?[workflowPaths.managedCommon,modePath]:localizedOrdinary?[]:[agentsPath],
        config: {project_doc_max_bytes: managedTurn||localizedOrdinary?0:8192, project_doc_fallback_filenames: []}
      };
    }
  });
  codexChatService.userRulesService=userRulesService;
  codexChatService.getInstructionLocale=()=>localeService.snapshot().locale;
  const confirmNativeModelCompletion=async({lease,result,error,invoked,ownerType='auxiliary-turn'})=>{
    const snapshot=()=>executionAdmissionBroker.snapshot().requests.find(row=>row.requestId===lease.requestId),request=snapshot();
    require('./multi-project/errors').invariant(request&&request.lease?.leaseId===lease.leaseId&&['auxiliary-turn','ordinary-chat-turn','idea-architect-turn','ordinary-chat','idea-architect','smart-memory-turn','project-autotests'].includes(ownerType)&&request.ownerType===ownerType,'NATIVE_STOP_UNCONFIRMED','Native completion lost its admitted request.');
    const checkpoint=request.nativeEffect||request.nativeDispatch;
    // Dispatch is durably recorded by the existing model guard before turn/start.
    // A finished callback that never crossed that guard has no native effect.
    if(!checkpoint){require('./multi-project/errors').invariant(!result?.turnId&&!error?.nativeEffectUnknown,'NATIVE_STOP_UNCONFIRMED','Native reply has no admitted dispatch checkpoint.');return;}
    const threadId=checkpoint.threadId,turnId=checkpoint.turnId;
    try{
      require('./multi-project/errors').invariant(invoked&&threadId&&turnId&&(!result||result.threadId===threadId&&result.turnId===turnId),'NATIVE_STOP_UNCONFIRMED','Native completion differs from its exact admitted turn.');
      const context=await projectCatalogService.resolveReadonly(request.projectId),identity=value=>JSON.stringify([value.projectId,value.projectUuid,value.sourceRoot,value.canvasStoreRoot,value.namespace,value.contextEpoch]),captured=identity(context),signature=value=>JSON.stringify([value.requestId,value.projectId,value.ownerType,value.ownerId,value.idempotencyKey,value.accountGeneration,value.commandFingerprint,value.lease?.leaseId,value.resourceClaims,value.resourceParent,value.nativeDispatch,value.nativeEffect]);
      const nativeAutotestBinding=ownerType==='project-autotests'?await projectAutotestsService.chatTurnBindingReadonly(request.projectId,request.ownerId,threadId):null;if(nativeAutotestBinding)require('./multi-project/errors').invariant(require('./multi-project/model-source-permissions').physicalPath(nativeAutotestBinding.codeRoot)===require('./multi-project/model-source-permissions').physicalPath(context.workingRoot||context.sourceRoot),'NATIVE_STOP_UNCONFIRMED','Autotests native chat targets another working root.');
      const validateReceipt=async()=>{const next=snapshot(),project=await projectCatalogService.resolveReadonly(request.projectId);require('./multi-project/errors').invariant(next&&signature(next)===signature(request)&&identity(project)===captured,'NATIVE_STOP_UNCONFIRMED','Native request or project changed during terminal proof.');if(nativeAutotestBinding)require('./multi-project/errors').invariant(JSON.stringify(await projectAutotestsService.chatTurnBindingReadonly(request.projectId,request.ownerId,threadId))===JSON.stringify(nativeAutotestBinding),'NATIVE_STOP_UNCONFIRMED','Autotests native operation/role/thread changed during proof.');};
      const proof=await codexChatService.inspectAdmittedTurnProcesses({projectRoot:context.sourceRoot,request,checkpoint,stop:false,terminalOnly:true,validateReceipt});
      require('./multi-project/errors').invariant(proof.effectStopped&&!proof.effectActive&&!proof.unknown&&['completed','interrupted','failed'].includes(proof.nativeStatus),'NATIVE_STOP_UNCONFIRMED','Native terminal turn still has unconfirmed process effects.');
      await validateReceipt();return {nativeTerminalConfirmed:true,threadId,turnId,nativeStatus:proof.nativeStatus};
    }catch(cause){throw Object.assign(cause,{nativeThreadId:threadId||null,nativeTurnId:turnId||null});}
  };
  projectContentRuntime.activateModelBoundary({chatService:codexChatService,providerAccess:providerAccessBinding,runtimes:projectRuntimeRegistry,context:projectCommandContext,executionContext:modelAdmissionContext,codeMapService});
  projectCleanupService.setReadThread(threadId=>codexChatService.historyService.read(threadId));
  projectCleanupService.setTurnRunner(new (require("./project-cleanup/turn-runner").CleanupTurnRunner)({store:projectCleanupStore,admission:executionAdmissionBroker,readCheckpoint:(threadId,turnId)=>codexChatService.readManagedTurnCheckpoint(threadId,turnId)}));
  projectCleanupService.setModelAdapter({run:async request=>{
    const {resolve,instructionDeveloper}=require('./project-cleanup/instruction-parts'),part=resolve(request.instructionSet);
    const materialDelivery=await require('./project-workflow/project-chat-materials').chatMaterialDelivery({documentRoot:projectCleanupStore.sessionPaths(request.projectId,request.sessionId).root,taskId:'advisor',materials:request.materials||[],history:[{materials:request.materialHistory||[]},...(request.history||[])],signal:request.signal});
    const profile=request.settings?.roleProfiles?.[request.role]||{},runtime=projectRuntimeRegistry.get(request.projectId,{allowClosing:true}),targetRoot=request.targetRoot||runtime.workingRoot||runtime.sourceRoot,projectRoot=request.projectRoot||runtime.sourceRoot,paths=projectCleanupStore.sessionPaths(request.projectId,request.sessionId),deliveryPath=path.join(paths.deliveries,`${request.role}-${Date.now()}-${randomUUID()}.json`),payload=require("./project-cleanup/model-request").buildModelPayload(request);await fs.mkdir(path.dirname(deliveryPath),{recursive:true});await fs.writeFile(deliveryPath,`${JSON.stringify(payload,null,2)}\n`,"utf8");let threadId=null,isExecutor=request.role==="cleanupExecutor",managedRoot=request.workingDirectory||targetRoot;const turn=await runToolModelTurn({projectId:request.projectId,ownerType:"project-cleanup",ownerId:request.sessionId,turnOwnerId:request.dispatchCommandId||`${request.sessionId}:${request.role}:${request.operationId||randomUUID()}`,signal:request.signal,fallbackClaims:[{resourceRoot:managedRoot,namespace:"project-baseline",domain:"source",mode:isExecutor?"write":"read",confidence:"exact"}]},()=>codexChatService.sendManagedTurn({instructionScope:"role-isolated",ownerKind:"project-cleanup",userRulesLocale:part.locale,captureIssuedInput:true,ownerId:request.sessionId,role:request.role,sessionId:request.sessionId,mode:isExecutor?"implementation":request.role.includes("Verifier")?"verification":"analysis",threadId:request.threadId||null,isolateThread:!request.threadId,requireExistingThread:request.requireExistingThread===true,hiddenContext:true,taskTitle:`Очистка проекта · ${request.role}`,projectRoot:managedRoot,conversationProjectRoot:projectRoot,workingDirectory:managedRoot,scopedReadRoot:managedRoot,permissionProfileMode:"uniformWorkspace",modelId:profile.model||"gpt-5.6-luna",reasoningEffort:profile.reasoningEffort||"high",accessMode:isExecutor?"workspaceWrite":"readOnly",networkAccess:false,disableDynamicTools:true,applyProjectRulesToSmartMemory:false,replaceWorkflowInstructions:true,managedInstructionRoot:null,preferWorkingDirectory:true,signal:request.signal,attachments:[{name:path.basename(deliveryPath),sourcePath:deliveryPath},...materialDelivery.attachments],replacementAttachments:[{name:path.basename(deliveryPath),sourcePath:deliveryPath},...materialDelivery.replacementAttachments],readableAttachments:materialDelivery.readableAttachments,onThreadSelected:async value=>{threadId=value;request.registerStop?.(()=>codexChatService.interruptManagedTurn(value));await request.onThreadSelected?.(value);},onStarting:request.onStarting,onDispatchAcknowledged:request.onDispatchAcknowledged,onStarted:request.onStarted,developerInstructions:instructionDeveloper(request.role,profile.instructions,part),text:request.continuationText?(request.instructionSet?part('continuation'):request.continuationText):require('./project-cleanup/model-request').buildModelRequest({role:request.role,text:request.text,instructions:profile.instructions,payload,part}),displayText:request.role==='cleanupAdvisor'?request.text:part('display').replace('{role}',()=>request.role)}));return {completionStatus:"completed",threadId:turn.threadId||threadId,turnId:turn.turnId,instructionDelivery:turn.instructionDelivery||null,rawText:turn.response,messages:turn.messages,activities:turn.activities,modelId:turn.modelId,reasoningEffort:turn.reasoningEffort,usage:turn.usage||null,...(turn.issuedInput?{issuedInput:turn.issuedInput}:{}),output:turn.structuredOutput};}});
  projectLoggingService.setReadThread(threadId=>codexChatService.historyService.read(threadId));
  projectLoggingService.setTurnRunner(new (require("./project-logging/turn-runner").LoggingTurnRunner)({service:projectLoggingService,admission:executionAdmissionBroker,readCheckpoint:(threadId,turnId)=>codexChatService.readManagedTurnCheckpoint(threadId,turnId)}));
  projectLoggingService.setModelAdapter(require("./project-logging/model-readiness").withReadyLoggingModels({run:async request=>{
    const part=require("./project-logging/instruction-parts").loggingInstructionParts(request.instructionSet);
    const profile=request.settings?.roleProfiles?.[request.role]||{},operationRoot=path.dirname(projectLoggingService.operationPath(request.projectId,request.operationId)),deliveryPath=path.join(operationRoot,"deliveries",`${request.role}-${Date.now()}-${randomUUID()}.md`);
    const materialDelivery=await require('./project-workflow/project-chat-materials').chatMaterialDelivery({documentRoot:operationRoot,taskId:'advisor',materials:request.payload?.materials||[],history:[{materials:request.payload?.materialHistory||[]},...(request.payload?.chat||[])],signal:request.signal});
    await fs.mkdir(path.dirname(deliveryPath),{recursive:true});await fs.writeFile(deliveryPath,request.requestText,"utf8");let threadId=null;
    const turn=await runToolModelTurn({projectId:request.projectId,ownerType:"project-logging",ownerId:request.operationId,turnOwnerId:request.dispatchCommandId||`${request.operationId}:${request.role}:${request.turnId||randomUUID()}`,signal:request.signal,claims:[{resourceRoot:request.projectRoot,namespace:"project-baseline",domain:"source",mode:"read",confidence:"exact"}]},()=>codexChatService.sendManagedTurn({instructionScope:"role-isolated",ownerKind:"project-logging",userRulesLocale:request.instructionSet?.locale,ownerId:request.operationId,role:request.role,sessionId:request.operationId,mode:request.role==="loggingVerifier"?"verification":"analysis",threadId:request.threadId||null,isolateThread:!request.threadId,hiddenContext:true,taskTitle:`Логирование проекта · ${request.role}`,projectRoot:request.projectRoot,conversationProjectRoot:request.projectRoot,workingDirectory:request.projectRoot,scopedReadRoot:request.projectRoot,permissionProfileMode:"uniformWorkspace",modelId:profile.model||"gpt-5.6-luna",reasoningEffort:profile.reasoningEffort||"high",accessMode:"readOnly",networkAccess:false,disableDynamicTools:true,applyProjectRulesToSmartMemory:false,replaceWorkflowInstructions:true,managedInstructionRoot:null,preferWorkingDirectory:true,signal:request.signal,attachments:[{name:path.basename(deliveryPath),sourcePath:deliveryPath},...materialDelivery.attachments],replacementAttachments:[{name:path.basename(deliveryPath),sourcePath:deliveryPath},...materialDelivery.replacementAttachments],readableAttachments:materialDelivery.readableAttachments,onThreadSelected:async value=>{threadId=value;request.registerStop?.(()=>codexChatService.interruptManagedTurn(value));await request.onThreadSelected?.(value);},onStarting:request.onStarting,onDispatchAcknowledged:request.onDispatchAcknowledged,onStarted:turnId=>request.onStarted?.(turnId),developerInstructions:[part(request.role),part("developer"),profile.instructions?`${part("additional")}\n${profile.instructions}`:""].filter(Boolean).join("\n\n"),text:request.continuationText||`${request.requestText}\n\n${part("turn",{role:request.role})}`,displayText:part("display",{role:request.role})}));
    return {threadId:turn.threadId||threadId,turnId:turn.turnId,instructionDelivery:turn.instructionDelivery||null,rawText:turn.response,messages:turn.messages,activities:turn.activities,modelId:turn.modelId,reasoningEffort:turn.reasoningEffort,usage:turn.usage||null};
  }},modelCatalogService));
  projectAutotestsService.setModelAdapter({run:async request=>{
    const role=request.role||"author";
    const modelMessages=require("./project-autotests/instruction-parts").autotestModelMessages({
      role,assignment:request.instructionAssignment,instruction:request.instruction,text:request.text,profile:request.profile
    });
    const registeredOwner=request.threadId?await codexChatService.registry.threadOwner(request.sourceRoot||request.codeRoot,request.threadId):null,chatOwner=require("./project-autotests/conversation-owner").conversationOwner(request.projectId,request.role||"author",registeredOwner);
    const profile=request.profile||{},paths=projectAutotestsService.store.paths(request.projectId),deliveryPath=path.join(paths.root,"deliveries",`${request.operationId||randomUUID()}.json`),payload={schemaVersion:1,operationId:request.operationId||null,role:request.role||"author",text:request.text,history:request.history,catalog:{summary:request.catalog?.summary,files:(request.catalog?.files||[]).map(file=>({relativePath:file.relativePath,kind:file.kind,tests:file.tests?.map(test=>({name:test.name,line:test.line})),lastResult:file.lastResult?{outcome:file.lastResult.outcome,durationMs:file.lastResult.durationMs,exitCode:file.lastResult.exitCode,stderr:String(file.lastResult.stderr||"").slice(-4000),assertions:(file.lastResult.assertions||[]).slice(0,100).map(item=>({name:item.name,outcome:item.outcome,line:item.line,column:item.column,error:item.error?{name:item.error.name,message:String(item.error.message||"").slice(0,2000),code:item.error.code||null}:null}))}:null}))}};
    await fs.mkdir(path.dirname(deliveryPath),{recursive:true});await fs.writeFile(deliveryPath,`${JSON.stringify(payload,null,2)}\n`,"utf8");let threadId=null;const turnAttachments=[{name:path.basename(deliveryPath),sourcePath:deliveryPath},...(request.attachments||[]).map(item=>({name:item.name||path.basename(item.sourcePath),sourcePath:item.sourcePath}))];
    const admitted=modelAdmissionContext.getStore();require('./multi-project/errors').invariant(admitted?.lease&&admitted.projectId===String(request.projectId)&&admitted.ownerType==='project-autotests'&&admitted.ownerId===String(request.operationId),'DISPATCH_WITHOUT_ADMISSION','Autotests model needs its exact native operation lease.');let turn=null,nativeCompletion=null,executionConfirmation=null;try{
    turn=await codexChatService.sendManagedTurn({instructionScope:"role-isolated",ownerKind:"project-autotests",ownerId:chatOwner.ownerId,userRulesLocale:request.instructionAssignment?.locale,role:request.role||"author",sessionId:chatOwner.sessionId,mode:"analysis",threadId:request.threadId||null,isolateThread:!request.threadId,requireExistingThread:Boolean(request.threadId),hiddenContext:true,taskTitle:`Автотесты проекта · ${request.role||"author"}`,projectRoot:request.sourceRoot||request.codeRoot,conversationProjectRoot:request.sourceRoot||request.codeRoot,workingDirectory:request.codeRoot,scopedReadRoot:request.codeRoot,permissionProfileMode:"uniformWorkspace",modelId:profile.model||"gpt-5.6-luna",reasoningEffort:profile.reasoningEffort||"high",accessMode:"readOnly",networkAccess:false,disableDynamicTools:true,applyProjectRulesToSmartMemory:false,replaceWorkflowInstructions:true,managedInstructionRoot:null,preferWorkingDirectory:true,signal:request.signal,attachments:turnAttachments,replacementAttachments:turnAttachments,onThreadSelected:async value=>{threadId=value;await request.onThreadSelected?.(value);},...modelMessages,displayText:`${request.role||"author"} · ${request.text}`});
    }catch(cause){try{const proof=await confirmNativeModelCompletion({lease:admitted.lease,error:cause,invoked:true,ownerType:"project-autotests"});if(proof)cause.nativeCompletion=proof;}catch(proofError){Object.assign(cause,{nativeEffectUnknown:true,nativeThreadId:proofError.nativeThreadId||cause.nativeThreadId||null,nativeTurnId:proofError.nativeTurnId||cause.nativeTurnId||null});}throw cause;}
    try{nativeCompletion=await confirmNativeModelCompletion({lease:admitted.lease,result:turn,invoked:true,ownerType:"project-autotests"});require('./multi-project/errors').invariant(nativeCompletion?.nativeTerminalConfirmed===true,'NATIVE_STOP_UNCONFIRMED','Autotests native role completion proof is missing.');}
    catch(proofError){executionConfirmation={state:"unconfirmed",threadId:proofError.nativeThreadId||turn.threadId||null,turnId:proofError.nativeTurnId||turn.turnId||null,reasonCode:proofError.code||"NATIVE_STOP_UNCONFIRMED"};}
    return {threadId:turn.threadId||threadId,turnId:turn.turnId,modelId:turn.modelId||null,reasoningEffort:turn.reasoningEffort||null,instructionDelivery:turn.instructionDelivery||null,...(nativeCompletion?{nativeCompletion}:{}),...(executionConfirmation?{executionConfirmation}:{}),rawText:turn.response,output:turn.structuredOutput};
  }});
  const testingMaterialOwner=(projectId,taskId)=>`experimental-testing:${projectId}:${taskId}`;
  const testingModelReady=async signal=>{
    await codexChatService.ensureConnected();
    if(modelCatalogService.getState().status!=="ready")await codexChatService.loadModels();
    if(signal?.aborted)throw Object.assign(new Error("Ход тестирования остановлен."),{code:"OPERATION_STOPPED"});
  };
  const testingTurnAttachments=materials=>(materials||[]).filter(item=>item.available!==false&&item.stagedPath).map(item=>({id:item.id,name:item.name,sourcePath:item.stagedPath,originalPath:item.sourcePath||null,kind:item.kind,size:item.size,delivery:"embedded_copy"}));
  const experimentalTurnRunner=new (require("./experimental-testing/turn-runner").ExperimentalTurnRunner)({store:experimentalTestingStore,admission:executionAdmissionBroker,readCheckpoint:(threadId,turnId)=>codexChatService.readManagedTurnCheckpoint(threadId,turnId),inspectProcesses:request=>codexChatService.inspectExperimentalTurnProcesses({...request,validateReceipt:async()=>{
    await request.validateReceipt();const runtime=projectRuntimeRegistry.get(request.projectId,{allowClosing:true});require('./multi-project/errors').invariant(require('./multi-project/model-source-permissions').physicalPath(runtime.sourceRoot)===request.sourceRoot,'TARGET_MISMATCH','Native testing source changed before process control.');
  }})});
  const runExperimentalModelTurn=(request,kind,operation)=>{
    const task=request.task||{},ownerId=String(task.taskId||request.taskId),paths=experimentalTestingStore.paths(request.projectId),discussion=kind==="advisor";
    return experimentalTurnRunner.run(request,kind,bindings=>{
      const runtime=projectRuntimeRegistry.get(String(request.projectId),{allowClosing:true}),active=[...runtime.activeExecutions.values()].find(item=>item.ownerType==="experimental-testing"&&String(item.ownerId)===ownerId&&item.kind===kind);
      const parent=active?executionAdmissionBroker.validateLease(active.admissionLeaseId,{projectId:String(request.projectId),ownerType:"experimental-testing",ownerId}):null;
      return withModelTurnAdmission({admission:executionAdmissionBroker,executionContext:modelAdmissionContext,projectId:request.projectId,ownerType:"experimental-testing-turn",ownerId,idempotencyKey:bindings.dispatchCommandId,parentLease:parent,signal:request.signal,accountGeneration:Number(accountGenerationBarrier?.generation?.()??0),claims:[{resourceRoot:require("./multi-project/model-source-permissions").physicalPath(paths.root),namespace:discussion?"experimental-documents":"experimental-worktree",domain:discussion?"discussion":"testing",mode:["advisor","analysis"].includes(kind)?"read":"write",confidence:"exact"}]},async()=>{
        try{const result=await operation(bindings);await bindings.onNativeResult(result);return result;}
        catch(error){try{await bindings.beforeInterrupt();}catch(proofError){Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:proofError.nativeThreadId||error.nativeThreadId||null,nativeTurnId:proofError.nativeTurnId||error.nativeTurnId||null});}throw error;}
      });
    });
  };
  experimentalTestingService.setMaterialAdapter({
    choose:async()=>{const result=await dialog.showOpenDialog(mainWindow,{title:readNativeDialog()('testingAttachments'),properties:["openFile","multiSelections"]});return result.canceled?[]:result.filePaths;},
    add:async({projectId,sourceRoot,taskId,paths,current})=>{const owner=testingMaterialOwner(projectId,taskId),directory=path.join(experimentalTestingStore.paths(projectId).materials,String(taskId));await attachmentService.restoreOwner(owner,current||[]);await attachmentService.stageFiles(paths,{queueOwner:owner,projectId,projectRoot:sourceRoot,deliveryMode:"embedded_copy",origin:"experimental-testing"});return attachmentService.persistOwner(owner,directory,{snapshotProjectReferences:true,snapshotLiveReferences:true});},
    remove:async({projectId,taskId,materialId,material})=>{attachmentService.remove(materialId);const directory=path.resolve(experimentalTestingStore.paths(projectId).materials,String(taskId)),candidate=material?.stagedPath?path.resolve(material.stagedPath):null;if(candidate){const relative=path.relative(directory,candidate);if(relative&&!relative.startsWith("..")&&!path.isAbsolute(relative))await fs.rm(candidate,{force:true}).catch(()=>{});}},
    status:async records=>Promise.all((records||[]).map(async item=>{const readable=item.stagedPath||item.sourcePath;try{const stat=await fs.lstat(readable);return {...item,available:stat.isFile()&&!stat.isSymbolicLink(),availability:stat.isFile()&&!stat.isSymbolicLink()?"READABLE":"UNREADABLE"};}catch(_){return {...item,available:false,availability:"MISSING"};}}))
  });
  experimentalTestingService.setReadThread(threadId=>codexChatService.historyService.read(threadId));
  experimentalTestingService.setChatAdapter({runTurn:async request=>{
    await testingModelReady(request.signal);
      const {testingInstructionMessages}=require('./experimental-testing/instruction-parts');
      const part=await experimentalTestingService.instructionsFor(request.projectId,request.task);
    const paths=experimentalTestingStore.paths(request.projectId),task=request.task||{},settings=task.settings||{};let selectedThreadId=null;
    const turn=await runExperimentalModelTurn(request,"advisor",bindings=>codexChatService.sendManagedTurn({instructionScope:"role-isolated",
      ownerKind:"experimental-testing",userRulesLocale:part.locale,ownerId:task.taskId,role:"advisor",taskId:task.taskId,
      mode:"analysis",threadId:request.threadId||undefined,isolateThread:!request.threadId,hiddenContext:true,appliedInstructionHash:request.instructionHash||undefined,
      taskTitle:`Советчик тестирования · ${task.title||"Задача"}`,
      projectRoot:paths.worktree,conversationProjectRoot:request.sourceRoot,workingDirectory:paths.worktree,scopedReadRoot:paths.worktree,permissionProfileMode:"uniformWorkspace",
      modelId:settings.advisorModel||settings.analysisModel||"gpt-5.6-luna",reasoningEffort:settings.reasoningEffort||"high",
      accessMode:"readOnly",networkAccess:false,disableDynamicTools:true,applyProjectRulesToSmartMemory:false,
      attachments:testingTurnAttachments(request.materials),replacementAttachments:testingTurnAttachments(request.replacementMaterials),
      replaceWorkflowInstructions:true,managedInstructionRoot:null,preferWorkingDirectory:true,
      signal:request.signal,onThreadSelected:async threadId=>{selectedThreadId=threadId;await request.onStarted?.({threadId});},onStarted:async turnId=>{await request.onStarted?.({threadId:selectedThreadId,turnId});return true;},
      ...testingInstructionMessages({role:'advisor',part,request,settings})
    ,...bindings
      }));
    return {threadId:turn.threadId,turnId:turn.turnId,modelId:turn.modelId||settings.advisorModel||settings.analysisModel||null,reasoningEffort:turn.reasoningEffort||settings.reasoningEffort||null,staticInstructionHash:turn.staticInstructionHash||null,instructionDelivery:turn.instructionDelivery||null,usage:turn.usage||null,rawText:turn.response,output:turn.structuredOutput};
  },stop:(threadId,operation)=>experimentalTurnRunner.stopThread(threadId,operation?{...operation,sourceRoot:projectRuntimeRegistry.get(String(operation.projectId),{allowClosing:true}).sourceRoot}:null)});
  experimentalTestingService.setRunAdapter({
    run:async request=>{
      await testingModelReady(request.signal);
      const {testingInstructionMessages}=require('./experimental-testing/instruction-parts');
      const part=await experimentalTestingService.instructionsFor(request.projectId,request.task);
      const paths=experimentalTestingStore.paths(request.projectId),task=request.task||{},settings=task.settings||{},labRoot=path.join(paths.lab,String(task.taskId),String(request.runId));await fs.mkdir(labRoot,{recursive:true});let selectedThreadId=null;
      const turn=await runExperimentalModelTurn(request,"probe",bindings=>codexChatService.sendManagedTurn({instructionScope:"role-isolated",
        ownerKind:"experimental-testing",userRulesLocale:part.locale,ownerId:task.taskId,role:"collector",taskId:task.taskId,runId:request.runId,
        mode:"implementation",threadId:request.threadId||null,isolateThread:!request.threadId,requireExistingThread:Boolean(request.threadId),hiddenContext:true,taskTitle:`Проба · ${task.title||request.runId}`,
        projectRoot:paths.worktree,conversationProjectRoot:request.sourceRoot,workingDirectory:paths.worktree,controlPlaneRoot:labRoot,
        modelId:settings.collectionModel||"gpt-5.6-luna",reasoningEffort:settings.reasoningEffort||"high",
        accessMode:"workspaceWrite",networkAccess:false,disableDynamicTools:true,applyProjectRulesToSmartMemory:false,
        attachments:testingTurnAttachments(request.materials),replacementAttachments:testingTurnAttachments(request.materials),
        replaceWorkflowInstructions:true,managedInstructionRoot:null,preferWorkingDirectory:true,permissionProfileMode:"uniformWorkspace",signal:request.signal,
        
        onThreadSelected:async threadId=>{selectedThreadId=threadId;await request.onStarted?.({threadId});},
        onStarted:async turnId=>{await request.onStarted?.({threadId:selectedThreadId,turnId});return true;},
        ...testingInstructionMessages({role:'collector',part,request,settings,worktree:paths.worktree,labRoot})
      ,...bindings
      }));
      return {threadId:turn.threadId,turnId:turn.turnId,modelId:turn.modelId,reasoningEffort:turn.reasoningEffort,instructionDelivery:turn.instructionDelivery||null,usage:turn.usage||null,rawText:turn.response,output:turn.structuredOutput};
    },
    stop:(threadId,operation)=>experimentalTurnRunner.stopThread(threadId,operation?{...operation,sourceRoot:projectRuntimeRegistry.get(String(operation.projectId),{allowClosing:true}).sourceRoot}:null)
  });
  experimentalTestingService.setAnalysisAdapter({
    run:async request=>{
      await testingModelReady(request.signal);
      const {testingInstructionMessages}=require('./experimental-testing/instruction-parts');
      const part=await experimentalTestingService.instructionsFor(request.projectId,request.task);
      const paths=experimentalTestingStore.paths(request.projectId),task=request.task||{},settings=task.settings||{};let selectedThreadId=null;
      const compactInputs=(request.inputs||[]).map(item=>({run:item.run,observations:item.observations,total:item.total,previewCount:item.previewCount,hasMore:item.hasMore,summary:item.summary,exports:item.exports})),analysisRoot=path.join(paths.lab,String(task.taskId),String(request.analysisId));
      const turn=await runExperimentalModelTurn(request,"analysis",bindings=>codexChatService.sendManagedTurn({instructionScope:"role-isolated",
        ownerKind:"experimental-testing",userRulesLocale:part.locale,ownerId:task.taskId,role:"analyst",taskId:task.taskId,runId:request.analysisId,
        mode:"analysis",threadId:request.threadId||null,isolateThread:!request.threadId,requireExistingThread:Boolean(request.threadId),hiddenContext:true,taskTitle:`Анализ проб · ${task.title||request.analysisId}`,
        projectRoot:paths.worktree,conversationProjectRoot:request.sourceRoot,workingDirectory:paths.worktree,scopedReadRoot:paths.worktree,controlPlaneRoot:analysisRoot,permissionProfileMode:"uniformWorkspace",
        modelId:settings.analysisModel||"gpt-6-astra",reasoningEffort:settings.reasoningEffort||"high",accessMode:"readOnly",networkAccess:false,disableDynamicTools:true,applyProjectRulesToSmartMemory:false,replaceWorkflowInstructions:true,managedInstructionRoot:null,preferWorkingDirectory:true,signal:request.signal,
        attachments:testingTurnAttachments(task.materials),replacementAttachments:testingTurnAttachments(task.materials),
        onThreadSelected:async threadId=>{selectedThreadId=threadId;await request.onStarted?.({threadId});},
        ...testingInstructionMessages({role:'analyst',part,request,settings,compactInputs})
      ,...bindings
      }));
      return {threadId:turn.threadId||selectedThreadId,turnId:turn.turnId,modelId:turn.modelId,reasoningEffort:turn.reasoningEffort,instructionDelivery:turn.instructionDelivery||null,usage:turn.usage||null,rawText:turn.response,output:turn.structuredOutput};
    },stop:(threadId,operation)=>experimentalTurnRunner.stopThread(threadId,operation?{...operation,sourceRoot:projectRuntimeRegistry.get(String(operation.projectId),{allowClosing:true}).sourceRoot}:null)
  });
  experimentalTestingService.setChangeAdapter({
    run:async request=>{
      await testingModelReady(request.signal);
      const {testingInstructionMessages}=require('./experimental-testing/instruction-parts');
      const part=await experimentalTestingService.instructionsFor(request.projectId,request.task);
      const paths=experimentalTestingStore.paths(request.projectId),task=request.task||{},settings=task.settings||{};let selectedThreadId=null;
      const turn=await runExperimentalModelTurn(request,"changes",bindings=>codexChatService.sendManagedTurn({instructionScope:"role-isolated",
        ownerKind:"experimental-testing",userRulesLocale:part.locale,ownerId:task.taskId,role:"executor",taskId:task.taskId,runId:request.changeId,
        mode:"implementation",threadId:request.threadId||null,isolateThread:!request.threadId,requireExistingThread:Boolean(request.threadId),hiddenContext:true,taskTitle:`Изменения полигона · ${task.title||request.changeId}`,
        projectRoot:paths.worktree,conversationProjectRoot:request.sourceRoot,workingDirectory:paths.worktree,
        modelId:settings.executorModel||"gpt-5.6-luna",reasoningEffort:settings.reasoningEffort||"high",
        accessMode:"workspaceWrite",networkAccess:false,disableDynamicTools:true,applyProjectRulesToSmartMemory:false,
        attachments:testingTurnAttachments(task.materials),replacementAttachments:testingTurnAttachments(task.materials),
        replaceWorkflowInstructions:true,managedInstructionRoot:null,preferWorkingDirectory:true,permissionProfileMode:"uniformWorkspace",signal:request.signal,
        onThreadSelected:async threadId=>{selectedThreadId=threadId;await request.onStarted?.({threadId});},
        ...testingInstructionMessages({role:'executor',part,request,settings,worktree:paths.worktree})
      ,...bindings
      }));
      return {threadId:turn.threadId||selectedThreadId,turnId:turn.turnId,modelId:turn.modelId,reasoningEffort:turn.reasoningEffort,instructionDelivery:turn.instructionDelivery||null,usage:turn.usage||null,rawText:turn.response,output:turn.structuredOutput};
    },stop:(threadId,operation)=>experimentalTurnRunner.stopThread(threadId,operation?{...operation,sourceRoot:projectRuntimeRegistry.get(String(operation.projectId),{allowClosing:true}).sourceRoot}:null)
  });
  const experimentalQueueBoundary=new (require("./multi-project/experimental-queue-boundary").ExperimentalQueueBoundary)({service:experimentalTestingService,receipts:new (require("./experimental-testing/cycle-receipt-store").ExperimentalCycleReceiptStore)({store:experimentalTestingStore}),queue:toolQueueStore,coordinator:toolQueueCoordinator,
    hasDurableOwnerReadonly:projectId=>{
      const owns=row=>String(row.projectId)===String(projectId)&&(String(row.ownerType||'').startsWith('experimental-testing')||(row.claims||row.resourceClaims||[]).some(claim=>String(claim.namespace||'').startsWith('experimental-')));
      return executionAdmissionBroker.snapshot().requests.some(owns)||resourceCoordinator.snapshot().leases.some(owns);
    },
    contextForProject:async projectId=>{try{return projectRuntimeRegistry.get(String(projectId),{allowClosing:true});}catch(error){if(error.code!=="PROJECT_NOT_OPEN")throw error;return projectCatalogService.resolve(String(projectId));}},
    observeStopped:require("./experimental-testing/queue-observer").createExperimentalQueueObserver({store:experimentalTestingStore,service:experimentalTestingService,admission:executionAdmissionBroker,turnRunner:experimentalTurnRunner,findJob:receipt=>experimentalQueueBoundary.find(receipt)})
  });
  toolAdapterRegistry.register("experimental-testing",experimentalQueueBoundary.adapter());experimentalTestingService.setQueueAdapter(experimentalQueueBoundary);
  const projectCheckTurnStore=new ProjectCheckTurnContinuationStore({store:projectCheckStore});
  const {ChecksQueueBoundary}=require("./multi-project/checks-queue-boundary"),{CheckCycleReceiptStore}=require("./project-checks/cycle-receipt-store");
  const checksQueueBoundary=new ChecksQueueBoundary({service:projectCheckSessionService,receipts:new CheckCycleReceiptStore({store:projectCheckStore}),queue:toolQueueStore,coordinator:toolQueueCoordinator,contextForProject:async projectId=>{try{return projectRuntimeRegistry.get(String(projectId),{allowClosing:true});}catch(error){if(error.code!=="PROJECT_NOT_OPEN")throw error;return projectCatalogService.resolve(String(projectId));}},executionContext:projectCommandContext,
    observeStopped:async({ref,receipt})=>{
      const proof=receipt.executionConfirmation;
      if(receipt.state!=="unconfirmed"||!proof?.threadId||!proof?.turnId)return {effectStopped:false,effectActive:false};
      try{
        const observed=await codexChatService.readManagedTurnCheckpoint(proof.threadId,proof.turnId);
        if(observed.terminal){
          const matches=executionAdmissionBroker.snapshot().requests.filter(request=>
            request.projectId===ref.projectId&&request.ownerId===ref.ownerId&&
            ["project-check","project-check-turn"].includes(request.ownerType)&&
            request.status==="unconfirmed"&&request.nativeEffect?.threadId===proof.threadId&&
            request.nativeEffect?.turnId===proof.turnId);
          for(const request of matches.sort((a,b)=>Number(b.requiresModel)-Number(a.requiresModel))){
            await executionAdmissionBroker.reconcileNativeTurn({projectId:ref.projectId,ownerType:request.ownerType,ownerId:ref.ownerId,commandId:request.idempotencyKey,threadId:proof.threadId,turnId:proof.turnId,status:observed.status});
          }
          return {effectStopped:true,effectActive:false,status:observed.status};
        }
        return {effectStopped:false,effectActive:observed.status==="inProgress"};
      }catch(_){return {effectStopped:false,effectActive:false};}
    }
  });
  toolAdapterRegistry.register("project-check",checksQueueBoundary.adapter());projectCheckSessionService.setQueueAdapter(checksQueueBoundary);
  projectCheckSourceReviewGuard=new (require("./project-checks/source-review-guard").CheckSourceReviewGuard)({service:projectCheckSessionService,boundary:checksQueueBoundary,resources:resourceCoordinator,contextForProject:projectId=>projectRuntimeRegistry.get(String(projectId),{allowClosing:true}),confirmStopped:async target=>{
    if(target.receipt){const proof=await checksQueueBoundary.reconcile(require("./multi-project/checks-queue-boundary").checkCycleReference(target.receipt));if(!proof.effectStopped&&!proof.notStarted)return false;}
    const remaining=await stopAdmissionOwner({projectId:target.projectId,ownerType:"project-check",ownerId:target.sessionId});
    return remaining.length===0&&![...projectCheckMethodRunner.active.values()].some(entry=>entry.projectId===String(target.projectId)&&entry.sessionId===String(target.sessionId));
  }});
  projectChecksControlPlane.observation=new ProjectCheckObservationService({turnStore:projectCheckTurnStore,contextAdapter:projectCheckContextAdapter,journalStore:()=>workJournalStore,projectIdForRoot:root=>workflowStore.paths(root).projectId,readThread:threadId=>codexChatService.historyService.read(threadId)});
  const activeProjectCheckTurns=new Map();
  const {checkTurnKey,createCheckTurnControl}=require("./project-checks/turn-control-binding");
  const {reconcileCheckTurn,checkDispatchKey,findAdmittedCheckDispatch}=require("./project-checks/turn-recovery-binding");
  projectCheckSessionService.setTurnControlAdapter(createCheckTurnControl({admission:executionAdmissionBroker,index:activeProjectCheckTurns,interruptTurn:threadId=>codexChatService.interruptManagedTurn(threadId),readTurns:(root,sessionId)=>projectCheckTurnStore.list(root,sessionId),interruptRecordedTurn:(threadId,turnId)=>codexChatService.interruptRecordedTurn(threadId,turnId),stopProcesses:(projectId,sessionId)=>projectCheckMethodRunner.stopSession(projectId,sessionId)}));
  const runProjectCheckManagedTurn=async(request,delivered,options)=>{
    if(options.accessMode==="readOnly"&&delivered.prepared?.readOnlyContextRoot)options={...options,controlPlaneRoot:delivered.prepared.readOnlyContextRoot};
    const projectRoot=request.projectRoot,sessionId=String(request.sessionId||""),role=String(request.deliveryRole||request.role||"project-check");
    const assignmentId=String(request.assignmentId||delivered.prepared?.assignmentId||role);
    const observation={title:String(request.title||options.taskTitle||""),modelId:options.modelId||null,reasoningEffort:options.reasoningEffort||null};
    const pending=delivered.session.pendingRun||delivered.session.suspendedPendingRun;
    const identity={role,assignmentId,operationId:String(request.operationId||pending?.commandId||assignmentId)};
    return projectCheckTurnStore.runOnce(projectRoot,sessionId,identity,async()=>{
    const projectId=workflowStore.paths(projectRoot).projectId;
    const recovered=await reconcileCheckTurn({saved:await projectCheckTurnStore.read(projectRoot,sessionId,identity),readCheckpoint:(threadId,turnId)=>codexChatService.readManagedTurnCheckpoint(threadId,turnId),write:value=>projectCheckTurnStore.write(projectRoot,sessionId,identity,value),findDispatch:commandId=>findAdmittedCheckDispatch(executionAdmissionBroker.snapshot().requests,{projectId,sessionId,commandId})}),saved=recovered.saved;
    if(saved?.nativeTerminalConfirmed===true)await executionAdmissionBroker.reconcileNativeTurn({threadId:saved.threadId,turnId:saved.turnId,status:saved.state});
    if(recovered.turn)return recovered.turn;
    // Persist the selected chat before sending its first turn. A live empty
    // thread resumes through its original runtime; never replace its ID.
    const previousThread=saved?.threadId||options.threadId||null;
    let selected=previousThread;
    const turnKey=checkTurnKey(projectId,sessionId),active=activeProjectCheckTurns.get(turnKey)||new Set();activeProjectCheckTurns.set(turnKey,active);
    const checkStopped=async()=>{const state=await projectCheckSessionService.get(projectRoot,sessionId);if(["stopped","paused"].includes(state.phase))throw Object.assign(new Error("Проверка приостановлена."),{code:"OPERATION_STOPPED"});};
    let turnStarted=false,selectedTurnId=null;
    let dispatchAttempt=Number(saved?.dispatchAttempt||1)+(["interrupted","failed"].includes(saved?.state)||saved?.dispatchFinished===true?1:0);
    const dispatchIdentity=()=>({dispatchAttempt,dispatchCommandId:checkDispatchKey(sessionId,identity,dispatchAttempt)});
    const recordStarted=async turnId=>{
      turnStarted=true;selectedTurnId=turnId;
      await projectCheckTurnStore.write(projectRoot,sessionId,identity,{...observation,...dispatchIdentity(),threadId:selected,turnId,state:"running",createdAt:saved?.createdAt||new Date().toISOString()});
    };
    try{
      const continuing=Boolean(saved?.threadId&&recovered.continuing);
      const send=threadId=>checksQueueBoundary.observeModel(()=>runToolModelTurn({projectId,ownerType:"project-check",ownerId:sessionId,turnOwnerId:dispatchIdentity().dispatchCommandId,signal:options.signal,claims:[{resourceRoot:projectRoot,namespace:"project-baseline",domain:"source",mode:options.accessMode==="workspaceWrite"?"write":"read",confidence:"exact"}]},()=>codexChatService.sendManagedTurn({...options,...(continuing?{text:"Продолжай прежнее назначение в этом чате. Учти уже выполненные действия и текущие файлы; закончи оставшееся и верни требуемый результат.",attachments:[]}:{}),instructionScope:"role-isolated",userRulesLocale:delivered.part?.locale,projectRoot,threadId,isolateThread:!threadId,requireExistingThread:Boolean(threadId),workJournalOwner:{projectId,ownerType:"project-check",ownerId:sessionId,role,stage:delivered.session.phase||null},
        onThreadSelected:async threadId=>{
          selected=threadId;
          await projectCheckTurnStore.write(projectRoot,sessionId,identity,{...saved,...observation,...dispatchIdentity(),threadId,turnId:null,dispatchFinished:false,state:"selected",createdAt:saved?.createdAt||new Date().toISOString()});
          active.add(threadId);await options.onThreadSelected?.(threadId);await checkStopped();
        },
        onStarting:async()=>{await checkStopped();await projectCheckTurnStore.write(projectRoot,sessionId,identity,{...saved,...observation,...dispatchIdentity(),threadId:selected,turnId:null,turn:null,dispatchFinished:false,nativeTerminalConfirmed:false,state:"starting",createdAt:saved?.createdAt||new Date().toISOString()});},
        onDispatchAcknowledged:recordStarted,
        onStarted:async turnId=>{
          if(!turnStarted)await recordStarted(turnId);
          await options.onStarted?.(turnId);if(["stopped","paused"].includes((await projectCheckSessionService.get(projectRoot,sessionId)).phase))await codexChatService.interruptManagedTurn(selected);
        }
      })));
      let turn;
      try{turn=await send(previousThread);}catch(error){
        // Older read-only chats may have been rooted in one assignment's
        // snapshot directory. No turn has started on this failure: keep their
        // history and open one reader with the stable session snapshot root.
        if(error?.code!=="managed_permission_roots_mismatch"||options.accessMode!=="readOnly"||!delivered.prepared?.readOnlyContextRoot||!previousThread||continuing||saved?.turnId||turnStarted)throw error;
        active.delete(selected);observation.previousThreadId=previousThread;dispatchAttempt+=1;
        turn=await send(null);
      }
      const compact={threadId:turn.threadId,turnId:turn.turnId,modelId:turn.modelId||null,reasoningEffort:turn.reasoningEffort||null,usage:turn.usage||null,response:turn.response??"",messages:turn.messages||[],structuredOutput:turn.structuredOutput||null,stepCheckResult:turn.stepCheckResult||null,instructionDelivery:turn.instructionDelivery||null};
      await projectCheckTurnStore.write(projectRoot,sessionId,identity,{...observation,...dispatchIdentity(),dispatchFinished:true,threadId:turn.threadId,turnId:turn.turnId,state:"completed",turn:compact,completedAt:new Date().toISOString()});
      return turn;
    }catch(error){
      const unknown=error?.nativeEffectUnknown===true||turnStarted&&error?.nativeTerminalConfirmed!==true,retryPrior=!unknown&&!turnStarted&&["interrupted","failed"].includes(saved?.state),state=unknown?"unconfirmed":error?.nativeTerminalConfirmed===true?(error?.code==="turn_interrupted"?"interrupted":"failed"):retryPrior?saved.state:"selected";
      if(selected)await projectCheckTurnStore.write(projectRoot,sessionId,identity,{...observation,...dispatchIdentity(),dispatchFinished:!unknown,threadId:error?.nativeThreadId||selected,turnId:error?.nativeTurnId||selectedTurnId||(retryPrior?saved.turnId:null),state,nativeTerminalConfirmed:error?.nativeTerminalConfirmed===true||retryPrior,error:{code:error?.code||"PROJECT_CHECK_TURN_FAILED",message:String(error?.message||error)},createdAt:saved?.createdAt||new Date().toISOString()}).catch(()=>{});
      throw error;
    }finally{if(selected)active.delete(selected);if(!active.size)activeProjectCheckTurns.delete(turnKey);}
    });
  };
  const {renderCheckInstruction}=require("./project-checks/instruction-parts");
  const prepareProjectCheckDelivery=async request=>{
    const projectRoot=request.projectRoot,sessionId=String(request.sessionId||"");
    if(!sessionId)throw Object.assign(new Error("Project-check context delivery requires a session."),{code:"PROJECT_CHECK_CONTEXT_SESSION_REQUIRED"});
    const session=await projectCheckSessionService.get(projectRoot,sessionId),prepared=await projectCheckContextAdapter.prepare({projectRoot,session,request}),receipts=request.threadId?await projectCheckContextAdapter.receipts(projectRoot,sessionId):[],existingThread=Boolean(request.threadId&&receipts.some(item=>item.threadId===request.threadId&&item.assignmentId===prepared.assignmentId&&item.contextHash===prepared.contextHash)),delivery=projectCheckContextAdapter.invocation(prepared,{existingThread}),profile=modelProfileForRole(session,request.deliveryRole);
    const attachments=projectCheckContextAdapter.invocationAttachments(request,delivery);
    return {session,prepared,delivery,attachments,profile,part:require("./project-checks/instruction-parts").sessionInstructions(session)};
  };
  const commitProjectCheckDelivery=async(request,prepared,delivery,turn)=>{
    const response={threadId:turn.threadId,turnId:turn.turnId,modelId:turn.modelId||null,reasoningEffort:turn.reasoningEffort||null,usage:turn.usage||null,instructionDelivery:turn.instructionDelivery||null};
    await projectCheckContextAdapter.commit({projectRoot:request.projectRoot,sessionId:request.sessionId,prepared,response,bootstrapIncluded:delivery.bootstrapIncluded});
    return {...response,response:turn.response??"",messages:turn.messages||[]};
  };
  projectCheckImplementationMap.setAnalyzer({analyze:async request=>{
    const delivered=await prepareProjectCheckDelivery({...request,deliveryRole:"scope-analysis",assignmentId:`scope-analysis-${String(request.canvasSnapshot.hash||"current").slice(0,24)}`,allowedPaths:request.inventory.paths});
    const turn=await runProjectCheckManagedTurn(request,delivered,{instructionScope:"role-isolated",
      ownerKind:"project-check",userRulesRole:"scope-analysis",role:request.deliveryRole||request.role||"project-check",ownerId:request.sessionId||`scope-${String(request.canvasSnapshot.hash||"analysis").slice(0,32)}`,sessionId:request.sessionId||undefined,mode:"analysis",isolateThread:true,hiddenContext:true,
      taskTitle:"Связать капсулы с реализацией",projectRoot:request.projectRoot,workingDirectory:request.projectRoot,...delivered.profile,
      attachments:delivered.attachments,accessMode:"readOnly",networkAccess:false,disableDynamicTools:true,applyProjectRulesToSmartMemory:false,outputSchema:IMPLEMENTATION_MAP_OUTPUT_SCHEMA,
      developerInstructions:`${delivered.delivery.developerInstructions}\n\n${delivered.part("scopeDeveloper")}`,
      text:`${renderCheckInstruction(delivered.part,"scopeTurn",{input:JSON.stringify({capsules:request.canvasSnapshot.capsules,groups:request.canvasSnapshot.groups,availablePaths:request.inventory.paths,lexicalHints:request.lexicalHints})})}`,
      displayText:delivered.part("scopeDisplay")
    });
    const receipt=await commitProjectCheckDelivery(request,delivered.prepared,delivered.delivery,turn);return {...receipt,output:turn.structuredOutput};
  }});
  projectCheckSemanticBranches.setAdapter({analyze:async request=>{
    const delivered=await prepareProjectCheckDelivery({...request,deliveryRole:"semantic-analysis",assignmentId:`semantic-analysis-${request.sessionId}`,allowedPaths:request.availablePaths});
    const selection=request.canvasSnapshot?{capsules:request.canvasSnapshot.capsules||[],groups:request.canvasSnapshot.groups||[],implementationAssertions:request.implementationMap?.assertions||[]}:null;
    const turn=await runProjectCheckManagedTurn(request,delivered,{instructionScope:"role-isolated",
      ownerKind:"project-check",userRulesRole:"semantic-analysis",role:request.deliveryRole||request.role||"project-check",ownerId:request.sessionId,sessionId:request.sessionId,mode:"analysis",isolateThread:true,hiddenContext:true,
      taskTitle:"Разделить проверку на смысловые части",projectRoot:request.projectRoot,workingDirectory:request.projectRoot,...delivered.profile,
      attachments:delivered.attachments,accessMode:"readOnly",networkAccess:false,disableDynamicTools:true,applyProjectRulesToSmartMemory:false,outputSchema:SEMANTIC_BRANCH_OUTPUT_SCHEMA,
      developerInstructions:`${delivered.delivery.developerInstructions}\n\n${delivered.part("semanticDeveloper")}`,
      text:`${renderCheckInstruction(delivered.part,"semanticTurn",{instruction:request.instruction,paths:JSON.stringify(request.availablePaths),selection:selection?"\n\n"+renderCheckInstruction(delivered.part,"semanticSelection",{input:JSON.stringify(selection)}):""})}`,displayText:delivered.part("semanticDisplay")
    });
    const receipt=await commitProjectCheckDelivery(request,delivered.prepared,delivered.delivery,turn);return {...receipt,output:turn.structuredOutput};
  }});
  projectCheckSessionService.setChatAdapter({runTurn:async request=>{
    const delivered=await prepareProjectCheckDelivery(request),preparedDelivery=delivered.prepared,delivery=delivered.delivery,deliveredAttachments=delivered.attachments;
    const selectionText=request.selectionContext?`\n\n${renderCheckInstruction(delivered.part,"quickSelection",{input:JSON.stringify({capsules:request.selectionContext.canvasSnapshot?.capsules||[],groups:request.selectionContext.canvasSnapshot?.groups||[],assertions:request.selectionContext.implementationMap?.assertions||[]})})}`:"";
    const quickWorkspace=Boolean(request.contextRoot);
    const advisorTurn=String(request.deliveryRole||"").startsWith("check-advisor-"),specTurn=String(request.deliveryRole||"").startsWith("fix-specification-");
    const turn=await runProjectCheckManagedTurn(request,delivered,{instructionScope:"role-isolated",
      ownerKind:"project-check",role:request.deliveryRole||request.role||"project-check",ownerId:request.sessionId||"project-check",sessionId:request.sessionId||undefined,
      mode:"analysis",threadId:request.threadId||undefined,isolateThread:!request.threadId,hiddenContext:true,
      taskTitle:request.title,projectRoot:request.projectRoot,workingDirectory:quickWorkspace?request.contextRoot:request.projectRoot,...delivered.profile,
      attachments:deliveredAttachments,
      controlPlaneRoot:quickWorkspace?(request.controlPlaneRoot||request.contextRoot):null,scopedReadRoot:null,accessMode:quickWorkspace?"workflowArtifactWrite":"readOnly",
      preferWorkingDirectory:quickWorkspace,
      disableDynamicTools:true,applyProjectRulesToSmartMemory:false,outputSchema:request.outputSchema,
      developerInstructions:`${delivery.developerInstructions}\n\n${quickWorkspace
        ?`${renderCheckInstruction(delivered.part,"quickDeveloper",{root:request.contextRoot,deletePolicy:delivered.part(request.permissionMode==="project-full"?"quickDeleteAllowed":"quickDeleteForbidden")})}`
        :advisorTurn?delivered.part("advisorTurn")
        :specTurn?delivered.part("specificationTurn")
        :delivered.part("criterionTurn")}`,
      text:quickWorkspace?`${request.instruction}\n\n${delivered.part("quickTurn")}${selectionText}`:request.instruction,displayText:request.instruction
    });
    const response=await commitProjectCheckDelivery(request,preparedDelivery,delivery,turn);return {...response,output:turn.structuredOutput};
  }});
  projectCheckVisualAdapter.setAssessor(async request=>{
    const screenshot=Buffer.from(String(request.screenshot||""),"base64"),blob=await projectCheckStore.putBlob(request.specification.projectRoot,request.grant.sessionId,screenshot),screenshotPath=path.join(projectCheckStore.paths(request.specification.projectRoot,request.grant.sessionId).blobs,blob.hash);
    const assignment=visualAssessmentAssignment(request,blob.hash,screenshot.length);
    const deliveryRequest={projectRoot:request.specification.projectRoot,sessionId:request.grant.sessionId,deliveryRole:"visual-check",assignmentId:assignment.assignmentId,allowedPaths:[],attachments:[{name:"project-check-visual.png",sourcePath:screenshotPath,size:screenshot.length}],deliveryMaterials:[{id:"visual-assignment",label:"VISUAL_ASSIGNMENT.json",content:assignment.content,required:true}]},delivered=await prepareProjectCheckDelivery(deliveryRequest);
    const turn=await runProjectCheckManagedTurn(deliveryRequest,delivered,{instructionScope:"role-isolated",
      ownerKind:"project-check",role:request.deliveryRole||request.role||"project-check",ownerId:request.grant.sessionId,sessionId:request.grant.sessionId,
      mode:"verification",isolateThread:true,hiddenContext:true,taskTitle:`Визуальная проверка ${request.viewport.width}×${request.viewport.height}: ${request.state}`,...delivered.profile,
      projectRoot:request.specification.projectRoot,workingDirectory:request.specification.projectRoot,accessMode:"readOnly",networkAccess:false,disableDynamicTools:true,applyProjectRulesToSmartMemory:false,
      attachments:delivered.attachments,outputSchema:VISUAL_ASSESSMENT_SCHEMA,
      developerInstructions:`${delivered.delivery.developerInstructions}\n\n${delivered.part("visualDeveloper")}`,
      text:`${renderCheckInstruction(delivered.part,"visualTurn",{goal:request.specification.visualGoal||delivered.part("visualGoal"),width:request.viewport.width,height:request.viewport.height,state:request.state,criteria:request.requestedCriteria.join(", "),diagnostics:JSON.stringify(request.observation?.diagnostics||{})})}`,displayText:delivered.part("visualDisplay")
    });
    await commitProjectCheckDelivery(deliveryRequest,delivered.prepared,delivered.delivery,turn);
    return {...turn.structuredOutput,threadId:turn.threadId,turnId:turn.turnId,modelId:turn.modelId||null,reasoningEffort:turn.reasoningEffort||null,usage:turn.usage||null,instructionDelivery:turn.instructionDelivery||null,screenshotBlobHash:blob.hash};
  });
  const recoveredProjectCheckRoots=new Set(),projectCheckRecoveryRuns=new Map();
  const recoverProjectChecks=async()=>{
    const projectRoot=projectContextService.getContext().currentProjectDirectory;if(!projectRoot)return [];
    const key=path.resolve(projectRoot).toLowerCase();if(recoveredProjectCheckRoots.has(key))return [];
    if(projectCheckRecoveryRuns.has(key))return projectCheckRecoveryRuns.get(key);
    const run=projectCheckSessionService.recover(projectRoot).then(async result=>{
      const projectId=workflowStore.paths(projectRoot).projectId;
      try{
        projectRuntimeRegistry.get(projectId,{allowClosing:true});
      }catch(error){
        // A connected project can be selected before its workspace is opened.
        // The next activation retries the live reconciliation.
        if(error?.code==="PROJECT_NOT_OPEN")return result;
        throw error;
      }
      await projectCheckSourceReviewGuard.reconcileProject(projectId);
      await checksQueueBoundary.adopt(projectId);
      recoveredProjectCheckRoots.add(key);
      return result;
    }).catch(error=>{journal({level:"warn",category:"project-checks",action:"startup-recovery-failed",message:"Не удалось восстановить проверку проекта и применить retention.",projectRoot,data:{error:String(error?.message||error)}});return [];}).finally(()=>projectCheckRecoveryRuns.delete(key));
    projectCheckRecoveryRuns.set(key,run);return run;
  };
  projectCheckRecoveryGate=recoverProjectChecks;
  recoverProjectChecks();
  projectContextService.on("changed",()=>recoverProjectChecks());
  const acceptedFixSpecification=async(session,stepId,projectRoot)=>{
    if(Number(session.fixSpecificationVersion||0)!==1)return null;
    const ref=session.fixSpecificationSet?.units?.[stepId]?.acceptedRef;
    if(!ref?.hash)throw Object.assign(new Error("Для шага нет принятой SPEC."),{code:"FIX_SPECIFICATIONS_NOT_READY",stepId});
    const sourcePath=path.join(projectCheckStore.paths(projectRoot,session.sessionId).blobs,ref.hash),markdown=(await projectCheckStore.readBlob(projectRoot,session.sessionId,ref.hash)).toString("utf8");
    return {hash:ref.hash,markdown,attachment:{name:`SPEC-${stepId}.md`,sourcePath}};
  };
  projectCheckCampaignRunner.checkRunner={run:async({session,step,check,projectRoot,execution})=>{
    const spec=await acceptedFixSpecification(session,step.stepId,projectRoot),context=buildStepCheckPromptContext(session,step,check,execution),checkPaths=stepCheckReadPaths(session,step,check),baselineByPath=new Map((session.baseline?.files||[]).map(item=>[item.path,item])),baselineAttachments=[],baselineRefs=[];
    for(const relativePath of checkPaths){const entry=baselineByPath.get(relativePath);if(!entry?.blobHash||!Number.isSafeInteger(entry.size)||entry.size>128*1024||!/(?:\.(?:css|html?|[cm]?jsx?|[cm]?tsx?|json|md|txt|xml|ya?ml))$/iu.test(relativePath))continue;await projectCheckStore.readBlob(projectRoot,session.sessionId,entry.blobHash);const name=`BASELINE-${baselineAttachments.length+1}-${path.basename(relativePath)}`;baselineAttachments.push({name,sourcePath:path.join(projectCheckStore.paths(projectRoot,session.sessionId).blobs,entry.blobHash),size:entry.size});baselineRefs.push({path:relativePath,name,sha256:entry.blobHash});}
    const relatedSpecifications=[];
    for(const related of context.relatedSteps){if(!related.specificationHash)continue;const accepted=await acceptedFixSpecification(session,related.stepId,projectRoot);if(accepted)relatedSpecifications.push(accepted.attachment);}
    const attachments=[...(spec?[spec.attachment]:[]),...relatedSpecifications,...baselineAttachments],request={projectRoot,sessionId:session.sessionId,deliveryRole:"step-check",assignmentId:`step-check-${step.stepId}-${check.checkId}-attempt-${step.attempt||0}${step.checkAttempt?`-check-${step.checkAttempt}`:""}`,allowedPaths:checkPaths,attachments,receiptAttachments:attachments,deliveryMaterials:[{id:"step-check-assignment",label:"STEP_CHECK_ASSIGNMENT.json",content:JSON.stringify({...context,specificationHash:spec?.hash||null,baselineFiles:baselineRefs},null,2),required:true}]},delivered=await prepareProjectCheckDelivery(request);
    const turn=await runProjectCheckManagedTurn(request,delivered,{instructionScope:"role-isolated",ownerKind:"project-check",role:request.deliveryRole||request.role||"project-check",ownerId:session.sessionId,sessionId:session.sessionId,mode:"step-check",isolateThread:true,hiddenContext:true,taskTitle:`${step.title}: ${check.criterion}`,projectRoot,workingDirectory:projectRoot,...delivered.profile,attachments:delivered.attachments,accessMode:"readOnly",disableDynamicTools:true,applyProjectRulesToSmartMemory:false,stepCheckControlMode:"structured",developerInstructions:`${delivered.delivery.developerInstructions}\n\n${delivered.part("stepCheckTurn").replace("{{projectFile}}",()=>delivered.part("projectFile"))}`,text:spec?`${renderCheckInstruction(delivered.part,"stepCheckSpec",{hash:spec.hash,spec:spec.markdown,context:JSON.stringify(context)})}`:`${renderCheckInstruction(delivered.part,"stepCheckNoSpec",{context:JSON.stringify(context)})}`,displayText:check.criterion});
    await commitProjectCheckDelivery(request,delivered.prepared,delivered.delivery,turn);return adaptStepCheckTurn(turn);
  }};
  projectCheckCampaignRunner.executor=new IsolatedStepExecutor({
    preserveContinuation:true,
    workspaceRootProvider:(projectRoot,session)=>path.join(projectCheckStore.paths(projectRoot,session.sessionId).campaign,"workspaces"),
    runTurn:async({session,step,projectRoot,workspaceRoot,allowedPaths})=>{
      const spec=await acceptedFixSpecification(session,step.stepId,projectRoot),executionContext=buildExecutionPromptContext(session,step,allowedPaths),request={projectRoot,sessionId:session.sessionId,deliveryRole:"fix-execution",assignmentId:`fix-execution-${step.stepId}-attempt-${step.attempt||0}`,allowedPaths:session.reviewedScope?.paths||allowedPaths,attachments:spec?[spec.attachment]:[],receiptAttachments:spec?[spec.attachment]:[],deliveryMaterials:[{id:"step-assignment",label:"STEP_ASSIGNMENT.json",content:JSON.stringify({...executionContext,specificationHash:spec?.hash||null},null,2),required:true}]},delivered=await prepareProjectCheckDelivery(request);
      const turn=await runProjectCheckManagedTurn(request,delivered,{instructionScope:"role-isolated",
        ownerKind:"project-check",role:request.deliveryRole||request.role||"project-check",ownerId:session.sessionId,sessionId:session.sessionId,
        mode:"implementation",isolateThread:true,hiddenContext:true,taskTitle:step.title,projectRoot,workingDirectory:workspaceRoot,controlPlaneRoot:workspaceRoot,...delivered.profile,
        attachments:delivered.attachments,accessMode:"workflowArtifactWrite",permissionProfileMode:"uniformWorkspace",networkAccess:false,disableDynamicTools:true,applyProjectRulesToSmartMemory:false,
        developerInstructions:`${delivered.delivery.developerInstructions}\n\n${renderCheckInstruction(delivered.part,"executorDeveloper",{workspace:workspaceRoot,root:projectRoot,paths:allowedPaths.join(", ")})}`,
        text:spec?`${renderCheckInstruction(delivered.part,"executorSpec",{hash:spec.hash,spec:spec.markdown,context:JSON.stringify(executionContext)})}`:`${renderCheckInstruction(delivered.part,"executorNoSpec",{context:JSON.stringify(executionContext)})}`,displayText:step.title
      });
      await commitProjectCheckDelivery(request,delivered.prepared,delivered.delivery,turn);
      return {threadId:turn.threadId,turnId:turn.turnId,modelId:turn.modelId||null,reasoningEffort:turn.reasoningEffort||null,usage:turn.usage||null,instructionDelivery:turn.instructionDelivery||null};
    }
  });
  operationNotificationService=new OperationNotificationService({operationService:operationStateService,isAppActive:()=>automationMode||Boolean(mainWindow&&!mainWindow.isDestroyed()&&mainWindow.isFocused()),showNotification:options=>automationMode?null:new Notification(options),openOwner:ownerRef=>{if(mainWindow&&!mainWindow.isDestroyed()){mainWindow.show();mainWindow.focus();}if(ownerRef?.threadId)codexChatService?.openThread(ownerRef.threadId).catch(()=>{});}});
  operationStateService.on("changed",({projectRoot,record})=>{
    if(record?.owner==='auxiliary-llm'&&['code-map-description','code-map-code-description'].includes(record.ownerRef?.jobType))notifyCodeMapCenterChange(projectRoot,{jobId:record.ownerRef.jobId,operationId:record.operationId,attemptId:record.attemptId});
    const operationThreadId=record?.ownerRef?.threadId||record?.ownerRef?.conversationId||record?.correlation?.threadId||null;
    if(operationThreadId&&operationThreadId===codexChatService?.activeThreadId)codexChatService.publish();
    if(record?.owner==="managed-task"&&record?.ownerRef?.taskId)notifyTasksChanged({projectRoot,taskId:record.ownerRef.taskId,reason:"operation-change"});
    operationNotificationService.handle(projectRoot,record).catch(()=>{});
    if(record?.deletionIntent&&record.result==="stopped"&&record.ownerRef?.threadId)codexChatService?.finalizeThreadDeletion(record.ownerRef.threadId,projectRoot).catch(error=>journal({level:"error",category:"operation",action:"delete-cascade-failed",message:"Не удалось завершить удаление после подтверждённой остановки.",data:{threadId:record.ownerRef.threadId,error:String(error?.message||error)}}));
  });
  const recoveredOperationProjects=new Set();
  const lastOperationObservations=new Map(),operationObservationPromises=new Map();
  const observeOperations=({force=false,afterRestart=false}={})=>{
    const root=projectContextService?.getContext().currentProjectDirectory;
    if(!root)return Promise.resolve([]);
    const key=path.resolve(root).toLowerCase(),foreground=Boolean(mainWindow&&!mainWindow.isDestroyed()&&mainWindow.isVisible()&&mainWindow.isFocused()),minimumInterval=foreground?60000:300000,now=Date.now(),running=operationObservationPromises.get(key);
    if(!force&&now-(lastOperationObservations.get(key)||0)<minimumInterval)return running||Promise.resolve([]);
    if(running)return running;
    lastOperationObservations.set(key,now);
    const observation=operationStateService.observeProject(root,{afterRestart}).finally(()=>{if(operationObservationPromises.get(key)===observation)operationObservationPromises.delete(key);});
    operationObservationPromises.set(key,observation);
    return observation;
  };
  const recoverOperations=async()=>{
    const root=projectContextService?.getContext().currentProjectDirectory;
    if(!root)return;
    const key=path.resolve(root).toLowerCase();
    if(recoveredOperationProjects.has(key))return observeOperations({force:true});
    recoveredOperationProjects.add(key);
    await operationStateStore.list(root);
    await operationStateService.recoverProject(root);lastOperationObservations.set(key,Date.now());
  };
  projectContextService.on("changed",()=>recoverOperations().catch(error=>journal({level:"error",category:"operation",action:"startup-recovery-failed",message:"Не удалось восстановить наблюдение операций.",data:{error:String(error?.message||error)}})));
  recoverOperations().catch(error=>journal({level:"error",category:"operation",action:"startup-recovery-failed",message:"Не удалось восстановить наблюдение операций.",data:{error:String(error?.message||error)}}));
  const operationObservationTimer=setInterval(()=>observeOperations().catch(()=>{}),60000);operationObservationTimer.unref?.();
  app.on("browser-window-focus",(_event,window)=>{if(window===mainWindow){observeOperations({force:true}).catch(()=>{});usageStatisticsService?.onAppFocus().catch(()=>{});}});
  let projectChangeHandler=()=>{};
  let projectCenterStore=null;
  const projectRuntimeFactory=createProjectRuntimeFactory({
    dataRoot:canvasStorage.dataRoot,
    capturePromptSelection:request=>admittedProjectPrompts.select({projectId:request.projectId,sourceRevision:request.settingsSnapshot.promptSelectionRevision,sourcePolicy:'recorded',locale:localeService.snapshot().locale,beforeCommit:request.beforeCommit}),
    resolveExecutionParent:async identity=>await uiDesignQueueBoundary.implementation.resolveTransferParent(identity)||projectContentRuntime.workflowLinks.resolveTransferParent(identity),
    resolveLinkedPolicy:identity=>identity.executionParent.ownerType==='ui-design'?uiDesignQueueBoundary.implementation.resolveLinkedPolicy(identity):projectContentRuntime.workflowLinks.resolveLinkedPolicy(identity),
    projectStoreProvider:()=>projectCenterStore,
    onDurableTransition:change=>projectChangeHandler({kind:"runtime",...change}),
    dispatchProjectWork:async ({projectId,workspaceId,boundary,invocation})=>{
      if(!invocation||typeof invocation!=="object"||!invocation.message||typeof invocation.message.text!=="string"||!invocation.message.text.trim()){
        const error=new Error("Project dispatch invocation is invalid.");
        error.code="PROJECT_DISPATCH_INVOCATION_INVALID";
        throw error;
      }
      const options=invocation.options&&typeof invocation.options==="object"?{...invocation.options}:{};
      journal({level:"work",category:"project-workflow",action:"dispatch-validated",message:"Project WorkItem прошёл обязательную проверку JSON-границы.",data:{workspaceId,route:boundary.route}});
      if(!options.resourceParent)throw Object.assign(new Error("Полный цикл внедрения не получил ресурс проекта."),{code:"CYCLE_LEASE_REQUIRED"});
      const workflowRuntime=projectRuntimeRegistry.get(projectId,{allowClosing:true}),sourceRoot=await fs.realpath(workflowRuntime.sourceRoot),canvasRoot=await fs.realpath(workflowRuntime.canvasStoreRoot),ownerId=String(options.ownerId||options.taskId||workspaceId),mutating=options.accessMode!=="readOnly"||options.canvasAccessMode==="projectMapWrite",lease=await executionAdmissionBroker.acquire({projectId:String(projectId),ownerType:"project-workflow-turn",ownerId,class:"background",requiresModel:true,idempotencyKey:String(options.idempotencyKey||randomUUID()),accountGeneration:Number(accountGenerationBarrier?.generation?.()??0),resourceParent:options.resourceParent,resourceClaims:require("./multi-project/workflow-resource-claims").workflowResourceClaims({sourceRoot,canvasRoot,mutating,fullComputer:options.accessMode==="fullAccess"})},{signal:options.signal});
      executionAdmissionBroker.validateLease(lease.leaseId,{projectId:String(projectId),ownerType:"project-workflow-turn",ownerId});
      let outcome="completed",failure=null,startedNative=null;
      const nativeStarted=options.onStarted;
      options.onStarted=async address=>{startedNative=address;if(nativeStarted)await nativeStarted(address);};
      try{
        const result=await modelAdmissionContext.run({admission:executionAdmissionBroker,lease,projectId:String(projectId),ownerType:"project-workflow-turn",ownerId},()=>codexChatService.sendTaskMessage({text:invocation.message.text},{instructionScope:"role-isolated",...options,projectRoot:options.projectRoot,ownerKind:"project-workflow",ownerId:options.taskId||workspaceId,workingDirectory:options.workingDirectory||options.projectRoot}));
        const run=options.runId?await projectCenterStore.readRunState(projectId,options.runId):null;
        if(run)await nativeRunProcesses(run).checkpoint(projectId,run,result);
        return result;
      }
      catch(error){
        failure=error;outcome=options.signal?.aborted?"stopped":"error";
        // A failed/quota turn may have executed commands before its terminal
        // reply. Capture the live native/OS stop proof just as for success;
        // a missing ACK or a failed inspection still retains the owner's hold.
        if(startedNative?.threadId&&startedNative?.turnId&&options.runId){
          try{const run=await projectCenterStore.readRunState(projectId,options.runId);if(run)await nativeRunProcesses(run).checkpoint(projectId,run,startedNative);}
          catch(proofError){journal({level:"warn",category:"project-workflow",action:"failed-turn-stop-unconfirmed",message:"Остановка завершившегося ошибкой хода пока не подтверждена.",data:{projectId,runId:options.runId,code:proofError.code||"NATIVE_STOP_UNCONFIRMED"}});}
        }
        throw error;
      }
      finally{await executionAdmissionBroker.release(lease.leaseId,{outcome,error:failure}).catch(()=>{});}
    }
  });
  const ideaArchitectService = new IdeaArchitectService({
    workflowStore,
    getInstructionLocale:()=>localeService.snapshot().locale,
    projectContextService,
    projectRootProvider: currentProjectRoot,
    chatService: codexChatService,
    projectRuntimeFactory,
    projectRootsProvider:()=>projectRuntimeRegistry.snapshot().map(item=>item.sourceRoot),
    enterOrdinaryChatMode:async ({projectRoot}={})=>{
      const root=projectRoot||currentProjectRoot();
      await serializeManagedModeTransition(root,async()=>{
        const settings=await workflowStore.getSettings(root);
        if(settings.enabled)await workflowStore.setSettings(root,{enabled:false});
      });
      notifyTasksChanged({projectRoot:root,reason:"idea-implementation-ordinary-chat"});
    }
  });
  const planQueueBoundary=new (require("./multi-project/plan-queue-boundary").PlanQueueBoundary)({queue:toolQueueStore,coordinator:toolQueueCoordinator,admission:executionAdmissionBroker,runtimes:projectRuntimeRegistry,serviceForRuntime:runtime=>ideaArchitectService.planService.forStore(ideaArchitectService.store(runtime.sourceRoot),runtime.sourceRoot)});
  const phaseQueueBoundary=new (require('./multi-project/phase-queue-boundary').PhaseQueueBoundary)({queue:toolQueueStore,coordinator:toolQueueCoordinator,admission:executionAdmissionBroker,runtimes:projectRuntimeRegistry,serviceForRuntime:()=>ideaArchitectService,context:projectCommandContext,executionContext:modelAdmissionContext,accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0)});
  const ideaPlanAdapter=planQueueBoundary.adapter(),ideaPhaseAdapter=phaseQueueBoundary.adapter(),ideaAdapterFor=ref=>Object.prototype.hasOwnProperty.call(ref.nativeRef,'planWorkspaceId')?ideaPlanAdapter:ideaPhaseAdapter;
  toolAdapterRegistry.register('idea-architect',{guardTaskResumeMetadata:ref=>ideaAdapterFor(ref).guardTaskResumeMetadata?.(ref)===true,describe:ref=>ideaAdapterFor(ref).describe(ref),start:(ref,permit)=>ideaAdapterFor(ref).start(ref,permit),control:(ref,command)=>ideaAdapterFor(ref).control(ref,command),reconcile:ref=>ideaAdapterFor(ref).reconcile(ref),prepareTaskControl:(ref,command)=>ideaAdapterFor(ref).prepareTaskControl?.(ref,command)});
  ideaArchitectService.stopWorkspaceForDeletion=request=>require('./idea-architect/workspace-deletion-owner').stopWorkspaceOwned({...request,service:ideaArchitectService,queue:toolQueueStore,coordinator:toolQueueCoordinator,adapters:toolAdapterRegistry});
  ideaArchitectService.onWorkspaceDeleted=(projectId,workspaceId)=>advisorRuntime?.canvasBridge.invalidateOwner(projectId,'idea-architect',workspaceId);
  ideaArchitectService.transitionService.queueAdapter=phaseQueueBoundary;
  ideaArchitectService.transitionService.queueService=ideaArchitectService;
  const phaseTurnAdapter=(request,operation)=>phaseQueueBoundary.isNative()?phaseQueueBoundary.dispatch(request,operation):operation(null);
  phaseTurnAdapter.boundary=request=>phaseQueueBoundary.boundary(request);
  phaseTurnAdapter.recordExecutionStarted=(request,details)=>phaseQueueBoundary.isNative()?phaseQueueBoundary.recordExecutionStarted(request,details):request.store.recordExecutionStarted(request.workspaceId,request.operationId,details);
  ideaArchitectService.operationRunner.turnAdapter=phaseTurnAdapter;
  ideaArchitectService.phaseTurnAdapter=phaseTurnAdapter;
  ideaArchitectService.planService.queueAdapter=planQueueBoundary;
  ideaArchitectService.planService.turnAdapter=require("./idea-architect/plan-turn-adapter").createPlanTurnAdapter({runtimes:projectRuntimeRegistry,admission:executionAdmissionBroker,context:projectCommandContext,executionContext:modelAdmissionContext,accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0),cycleForJob:job=>planQueueBoundary.permit(job),observeWait:operation=>planQueueBoundary.observeModel(operation),recordExecutionStarted:(job,details)=>planQueueBoundary.recordExecutionStarted(job,details)});
  const projectRepairErrors=new Map();
  const uiDesignQueueBoundary=new (require("./multi-project/ui-design-queue-boundary").UiDesignQueueBoundary)({queue:toolQueueStore,coordinator:toolQueueCoordinator,admission:executionAdmissionBroker,runtimes:projectRuntimeRegistry,ownerForProject:runtime=>uiDesignService.owner(runtime)});
  toolAdapterRegistry.register("ui-design",uiDesignQueueBoundary.adapter());
  const uiDesignService = new (require("./ui-design/service").UiDesignService)({chatService: codexChatService, modelCatalog: codexChatService.modelCatalogService, accountGeneration: () => Number(accountGenerationBarrier?.generation?.() ?? 0),queueAdapter:uiDesignQueueBoundary,getInstructionLocale:()=>localeService.snapshot().locale,
    runAdmission:require("./ui-design/turn-adapter").createUiDesignTurnAdapter({runtimes:projectRuntimeRegistry,admission:executionAdmissionBroker,context:projectCommandContext,executionContext:modelAdmissionContext,accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0),cycleFor:context=>uiDesignQueueBoundary.permit(context.projectId,context.operationId),observeWait:operation=>uiDesignQueueBoundary.observeModel(operation)})});
  uiDesignQueueBoundary.implementation=new (require('./ui-design/workflow-boundary').UiDesignWorkflowBoundary)({queue:toolQueueStore,coordinator:toolQueueCoordinator,runtimes:projectRuntimeRegistry,ownerForProject:context=>uiDesignService.owner(context),
    capturePolicy:async projectId=>require('./ui-design/workflow-policy').uiWorkflowPolicy(await ensureProjectRecordV2(await ensureProjectBootstrap(projectId))),
    startNative:args=>uiDesignService.implementation.start(args),readRun:(projectId,runId)=>projectCenterStore.readRunState(projectId,runId),readSnapshot:async(projectId,reference)=>(await projectRuntimeProvider(projectId)).readDocumentReference(reference),
    observeChild:ref=>toolAdapterRegistry.get('project-workflow').observeLinkedChild(ref),controlChild:(ref,command)=>toolAdapterRegistry.get('project-workflow').controlLinkedChild(ref,command)});
  require("./ipc/ui-design").registerUiDesignIpc({ipcMain, service: uiDesignService, getContext: () => projectCommandContext.getStore(),
    sendEvent: (channel, payload) => {for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send(channel, payload);},
    chooseExchange: async (event, kind) => {
      const window = BrowserWindow.fromWebContents(event.sender), filters = [{name: "Задача UI-дизайна", extensions: ["vscdesign"]}];
      if (kind === "export") {const result = await dialog.showSaveDialog(window, {defaultPath: `UI-design-${Date.now()}.vscdesign`, filters}); return result.canceled ? null : result.filePath;}
      const result = await dialog.showOpenDialog(window, {properties: ["openFile"], filters}); return result.canceled ? null : result.filePaths[0];
    },
    chooseFiles: async event => {
      const chosen = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {properties: ["openFile", "multiSelections"], filters: [{name: "Материалы UI-дизайна", extensions: ["png", "jpg", "jpeg", "webp", "txt", "md", "csv", "xlsx"]}]});
      return chosen.canceled ? [] : chosen.filePaths;
    }});
  const projectOwnerContextProvider=async projectId=>{
    if(projectRepairErrors.has(projectId))throw projectRepairErrors.get(projectId);
    let resolvedProjectId=projectId,entry=workflowStore.storage.registry?.projects?.[resolvedProjectId];
    const seen=new Set();
    while(!entry&&projectCenterStore&&!seen.has(resolvedProjectId)){
      seen.add(resolvedProjectId);const record=await projectCenterStore.readProject(resolvedProjectId);
      resolvedProjectId=record?.parentProjectId;entry=resolvedProjectId?workflowStore.storage.registry?.projects?.[resolvedProjectId]:null;
    }
    if(projectRepairErrors.has(resolvedProjectId))throw projectRepairErrors.get(resolvedProjectId);
    if(!entry?.sourceRoot)throw Object.assign(new Error(`Project owner for ${projectId} is unavailable.`),{code:"PROJECT_ROOT_UNAVAILABLE"});
    return projectCatalogService.resolve(resolvedProjectId);
  };
  const projectRootProvider=async projectId=>{
    const context=await projectOwnerContextProvider(projectId),root=context.workingRoot;
    if(!(await fs.stat(root).then(info=>info.isDirectory()).catch(()=>false)))throw Object.assign(new Error(`Project root for ${projectId} is unavailable.`),{code:"PROJECT_ROOT_UNAVAILABLE"});
    return root;
  };
  const projectStorageRootProvider=async projectId=>(await projectOwnerContextProvider(projectId)).sourceRoot;
  const documentRevisionExists=async reference=>{
    const workspaceId=/^ia\/w\/([^/]+)\//u.exec(String(reference||""))?.[1];
    if(!workspaceId||!projectCenterStore)return false;
    const projects=(await projectCenterStore.listProjects()).filter(item=>item.thinkerWorkspaceId===workspaceId);
    if(!projects.length)return false;
    const owners=new Set();
    for(const project of projects)owners.add((await projectOwnerContextProvider(project.projectId)).projectId);
    if(owners.size!==1)return false;
    const root=await projectStorageRootProvider(projects[0].projectId),documentRoot=ideaArchitectService.store(root).paths.workspace(workspaceId).root;
    return new IaImmutableDocumentRevisionStore({documentRoot,workspaceId}).revisionExists(reference);
  };
  const projectOwnerLayout=new ProjectOwnerLayout({dataRoot:canvasStorage.dataRoot,storage:workflowStore.storage});
  const projectLayoutMigration=await projectOwnerLayout.prepare();
  queueProjectScopeReadonly=id=>projectOwnerLayout.catalogProjectIdReadonly(id)||id;
  if(projectLayoutMigration.migrated||projectLayoutMigration.orphaned.length)journal({level:"info",category:"project-workflow",action:"owner-layout-prepared",message:"Пути проектных процессов проверены.",data:projectLayoutMigration});
  projectCenterStore=new ProjectWorkflowStore({dataRoot:canvasStorage.dataRoot,layout:projectOwnerLayout,documentRevisionExists,onTransitionCommitted:change=>projectChangeHandler({kind:"runtime",...change})});
  workflowQueueBoundary=new WorkflowQueueBoundary({queue:toolQueueStore,coordinator:toolQueueCoordinator,resolveParent:run=>run.executionParent.ownerType==='ui-design'?uiDesignQueueBoundary.implementation.resolveRunParent(run):projectContentRuntime.workflowLinks.resolveRunParent(run),readRun:(projectId,runId)=>projectCenterStore.readRunState(projectId,runId)});
  workJournalStore=new WorkJournalStore({dataRoot:canvasStorage.dataRoot,projectRootProvider,onAppend:change=>{
    for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send("project-center:journal-changed",change);
  }});
  codexChatService.on("work-journal-event",entry=>{
    void workJournalStore.append(entry).catch(error=>journal({level:"warn",category:"work-journal",action:"append-failed",message:String(error?.message||error)}));
  });
  const repairProjectWorkflowWorkspace=async projectId=>{const project=await projectCenterStore.readProject(projectId);if(!project)return;
    try{
      const owner=await projectOwnerContextProvider(project.projectId);
      if(path.resolve(owner.sourceRoot)===path.resolve(owner.workingRoot)||workflowStore.storage.entryFor(owner.workingRoot))return;
      const source=ideaArchitectService.store(owner.workingRoot).paths.workspace(project.thinkerWorkspaceId).root;
      const target=ideaArchitectService.store(owner.sourceRoot).paths.workspace(project.thinkerWorkspaceId).root;
      const tasks=await projectCenterStore.listTasks(project.projectId);
      const result=await require("./project-workflow/misrouted-workspace-repair").repairMisroutedWorkspace({sourceRoot:source,targetRoot:target,projectId:project.projectId,workspaceId:project.thinkerWorkspaceId,taskIds:tasks.map(item=>item.taskId)});
      if(result.recovered)journal({level:"info",category:"project-workflow",action:"misrouted-workspace-recovered",message:"Подготовленные материалы возвращены в папку проекта.",data:{projectId:project.projectId,taskCount:result.taskCount}});
    }catch(error){projectRepairErrors.set(project.projectId,error);journal({level:"error",category:"project-workflow",action:"misrouted-workspace-recovery-failed",message:"Не удалось восстановить материалы задачи без конфликта.",data:{projectId:project.projectId,code:error?.code||"PROJECT_WORKSPACE_RECOVERY_FAILED",detail:String(error?.message||error)}});}
  };
  for(const projectId of workspaceService.snapshot().openProjectIds)await repairProjectWorkflowWorkspace(projectId);
  const projectBootstrapLocks=new Map();
  const ensureProjectBootstrap=async requestedProjectId=>{
    const projectId=String(requestedProjectId||workflowStore.paths(currentProjectRoot()).projectId),existing=await projectCenterStore.readProject(projectId);if(existing)return existing;
    if(projectBootstrapLocks.has(projectId))return projectBootstrapLocks.get(projectId);
    const pending=(async()=>{
      const owner=await projectOwnerContextProvider(projectId),root=owner.sourceRoot,ideaStore=ideaArchitectService.store(root),subjectId=`project-root-${projectId}`;
      const stageInstructions=require('./idea-architect/stage-instruction-parts');
      const bootstrapText=require('./localization/workflow-view-texts.json');
      const {LOCALES}=require('./localization/locale-contract');
      const projectName=path.basename(root);
      const currentLanguageIndex=LOCALES.indexOf(localeService.bundle().appliedLocale??localeService.snapshot().locale);
      const existingWorkspaces=await ideaStore.listWorkspaces({subjectType:"CAPSULE",subjectId});
      const workspace=existingWorkspaces[0]
        ?await ideaStore.getWorkspace(existingWorkspaces[0].workspace_id||existingWorkspaces[0].idea_workspace_id)
        :await ideaStore.createWorkspace({subjectType:"CAPSULE",subjectId,subjectTitle:projectName,
          title:bootstrapText['workflow.view.bootstrap.workspace'][currentLanguageIndex].replace('{project}',()=>projectName),
          autonomyMode:"COLLABORATIVE",accessMode:"fullAccess",stageInstructionSet:stageInstructions.capture(LOCALES[currentLanguageIndex])});
      const bootstrapLocale=stageInstructions.selection(workspace.metadata)?.locale??'ru';
      const bootstrapLanguageIndex=LOCALES.indexOf(bootstrapLocale);
      const workspaceId=workspace.metadata.workspace_id,workspacePaths=ideaStore.paths.workspace(workspaceId),documents=new IaImmutableDocumentRevisionStore({documentRoot:workspacePaths.root,workspaceId}),createdAt=new Date().toISOString(),taskId="project-task-main";
      const sourceIdea=await fs.readFile(path.join(workspacePaths.idea,"IDEA.md"),"utf8");
      const bootstrap=await documents.initializeProjectBootstrap({projectId,taskId,generation:1,createdAt,sourceIdea,locale:bootstrapLocale});
      const catalog=modelCatalogService.getState(),modelId=String(catalog.selectedModelId||"gpt-5.1-codex"),reasoningEffort=String(catalog.selectedReasoningEffort||"high"),profiles=Object.fromEntries([...ROLE_NAMES,"advisor"].map(role=>[role,{modelId,reasoningEffort}]));
      const project=updateUnifiedSettings({schemaVersion:"ProjectRecord.v2",projectId,projectUuid:randomUUID(),thinkerWorkspaceId:workspaceId,bootstrapProvenanceRef:bootstrap.sourceIdeaRevision.revisionRef,lineageRevision:1,projectSettingsRevision:1,projectAutonomyMode:"COLLABORATIVE",projectAutonomyModeRevision:1,workflowProfile:"balanced",planningMode:"generate",planDetail:"standard",executionMode:"whole",finalVerificationEnabled:true,enabledFinalChecks:["SPEC","SAFETY","FUNCTIONAL"],finalCheckScope:"whole",finalCheckBehavior:"independent_audit",verificationPlanMode:"generate",verificationPlanExecutionMode:"whole",maxCheckSweeps:3,screenshotMode:"relevant",verificationParticipation:"ai",preparationInstructions:"",executionInstructions:"",verificationInstructions:"",helperAgents:"forbidden",accessMode:"projectWrite",applyProjectRules:false,projectRoleProfiles:profiles,projectCheckPolicy:{enabledChecks:["SPEC","SAFETY","FUNCTIONAL"],screenshotMode:"relevant",promptSelectionRevision:1,finalCheckScope:"whole",finalCheckBehavior:"independent_audit",maxCheckSweeps:3},projectMapSettings:{enabled:false,runAfterComplete:false},projectMapState:{status:"IDLE",updatedAt:createdAt},createdAt,updatedAt:createdAt},{});
      const task={schemaVersion:"ProjectTaskRecord.v1",taskId,projectId,title:bootstrapText['workflow.view.bootstrap.task'][bootstrapLanguageIndex],intent:bootstrapText['workflow.view.bootstrap.intent'][bootstrapLanguageIndex],currentTaskGeneration:1,currentTaskDraftRef:bootstrap.currentTask.reference,transferRevision:0,dialogContextId:`dialog-${randomUUID()}`,runIds:[],recordStatus:"ACTIVE",waitingOrder:0,accessMode:"READ_WRITE",createdAt,updatedAt:createdAt};
      return (await projectCenterStore.bootstrapProject({project,task,documentRevisionExists:reference=>documents.revisionExists(reference)})).project;
    })().finally(()=>projectBootstrapLocks.delete(projectId));projectBootstrapLocks.set(projectId,pending);return pending;
  };
  const ensureProjectRecordV2=async project=>{
    if(project.schemaVersion==="ProjectRecord.v2"&&project.projectRoleProfiles?.advisor)return project;
    const catalog=modelCatalogService.getState(),fallbackProfile={modelId:String(catalog.selectedModelId||"gpt-5.1-codex"),reasoningEffort:String(catalog.selectedReasoningEffort||"high")},updated=updateUnifiedSettings({...project,projectRoleProfiles:{...project.projectRoleProfiles,advisor:project.projectRoleProfiles?.advisor||fallbackProfile}},{}),next={...updated,schemaVersion:"ProjectRecord.v2",projectSettingsRevision:project.projectSettingsRevision+1,projectMapState:project.projectMapState||{status:"IDLE",updatedAt:new Date().toISOString()},updatedAt:new Date().toISOString()};
    try{return await projectCenterStore.saveProject(next,{expectedLineageRevision:project.lineageRevision,expectedSettingsRevision:project.projectSettingsRevision});}
    catch(error){if(error?.code!=="PROJECT_STORE_REVISION_CONFLICT")throw error;const current=await projectCenterStore.readProject(project.projectId);if(current?.schemaVersion==="ProjectRecord.v2"&&current.projectRoleProfiles?.advisor)return current;throw error;}
  };
  const projectDocumentRootProvider=async projectId=>{
    const project=await projectCenterStore.readProject(projectId);
    if(!project)throw Object.assign(new Error(`Project ${projectId} does not exist.`),{code:"PROJECT_CENTER_NOT_FOUND"});
    const root=await projectStorageRootProvider(projectId);
    return ideaArchitectService.store(root).paths.workspace(project.thinkerWorkspaceId).root;
  };
  const projectTaskAttachments=async projectId=>new ProjectTaskAttachmentStore({documentRoot:await projectDocumentRootProvider(projectId)});
  projectContentRuntime.workflowLinks.readSnapshot=async(projectId,reference)=>{
    const project=await projectCenterStore.readProject(projectId);
    if(!project)throw Object.assign(new Error("Linked native project is unavailable."),{code:"CONTENT_PARENT_UNCONFIRMED"});
    return new IaImmutableDocumentRevisionStore({documentRoot:await projectDocumentRootProvider(projectId),workspaceId:project.thinkerWorkspaceId}).readImmutableRevision(reference);
  };
  const projectRunAttachmentDocuments=async(projectId,run)=>{
    const snapshot=run?.acceptedInputSet?.taskInputSnapshot;if(!snapshot)return [];
    const documentRoot=await projectDocumentRootProvider(projectId),attachmentRoot=path.join(path.resolve(documentRoot),"task-attachments"),items=[];
    for(const item of snapshot.documents){const sourcePath=path.resolve(item.snapshotPath),back=path.relative(attachmentRoot,sourcePath);if(!back||back.startsWith("..")||path.isAbsolute(back))throw Object.assign(new Error(`Task input escaped immutable storage: ${item.relativePath}.`),{code:"PROJECT_TASK_ATTACHMENTS_INVALID"});const content=await fs.readFile(sourcePath,"utf8"),contentHash=`sha256:${createHash("sha256").update(content,"utf8").digest("hex")}`;if(contentHash!==item.contentHash)throw Object.assign(new Error(`Task input changed after launch: ${item.relativePath}.`),{code:"PROJECT_TASK_ATTACHMENT_CHANGED"});items.push({documentId:`attachment:${item.attachmentId}`,attachmentId:item.attachmentId,scope:"attachment",relativePath:item.relativePath,title:projectDocumentTitle(item.relativePath),content,revision:item.revision,format:item.format,readOnly:true,available:true,ownerRole:"attachment",sourcePath,contentHash:item.contentHash,role:item.role,origin:"idea-architect",changedInTask:snapshot.taskRevised});}
    return items;
  };
  const projectAdvisorDocumentRevision=content=>`sha256:${createHash("sha256").update(String(content??""),"utf8").digest("hex")}`;
  const readProjectAdvisorDocuments=async({projectId,task})=>{
    const root=await projectDocumentRootProvider(projectId),project=await projectCenterStore.readProjectReadonly(projectId),documents=new IaImmutableDocumentRevisionStore({documentRoot:root,workspaceId:project.thinkerWorkspaceId}),advisorRoot=path.join(root,"advisor"),items=[];
    for(const relativePath of ["USER_CONTEXT.md","AGREEMENTS.md"]){
      const file=path.join(advisorRoot,relativePath),content=task.preparation?(await documents.readTaskAdvisorDocument({taskId:task.taskId,relativePath})).content:await fs.readFile(file,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
      items.push({documentId:`advisor:${relativePath}`,scope:"advisor",relativePath,title:relativePath.replace(/\.md$/u,"").replace(/_/gu," "),content:content||"",revision:content===null?null:projectAdvisorDocumentRevision(content),format:"md",readOnly:false,available:content!==null,ownerRole:"advisor"});
    }
    const stored=await documents.readCurrentTaskGeneration({taskId:task.taskId,generation:task.currentTaskGeneration,...(task.preparation?{maxBytes:1024*1024}:{})}).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error)),body=stored?.body||null;
    items.push({documentId:"advisor:CURRENT_TASK.json",scope:"advisor",relativePath:"CURRENT_TASK.json",title:"CURRENT TASK",content:body?`${JSON.stringify(body,null,2)}\n`:"",revision:body?projectAdvisorDocumentRevision(`${JSON.stringify(body,null,2)}\n`):null,format:"json",readOnly:false,available:Boolean(body),ownerRole:"advisor",generation:task.currentTaskGeneration});
    return items;
  };
  const projectDocumentTitle=relativePath=>path.basename(relativePath).replace(/\.(?:md|json)$/iu,"").replace(/_/gu," ");
  const listFilesUnder=async(root,relativeRoot)=>{
    const directory=path.join(root,...relativeRoot.split("/")),entries=await fs.readdir(directory,{withFileTypes:true}).catch(error=>error?.code==="ENOENT"?[]:Promise.reject(error)),result=[];
    for(const entry of entries){const relative=path.posix.join(relativeRoot,entry.name);if(entry.isDirectory())result.push(...await listFilesUnder(root,relative));else if(entry.isFile())result.push(relative);}
    return result;
  };
  const readProjectThinkerDocuments=async({projectId,project})=>{
    const root=await projectDocumentRootProvider(projectId),allowed=new Set([
      ...await listFilesUnder(root,"thinker/final/TECH"),
      ...await listFilesUnder(root,"thinker/plan/groups"),
      ...await listFilesUnder(root,"accepted-input"),
      "thinker/final/TECH_MANIFEST.json","thinker/plan/PLAN.json","thinker/plan/PLAN_MANIFEST.json",
      ...(project.verificationPlanEnabled?["thinker/VERIFICATION_PLAN.json"]:[])
    ]),items=[];
    for(const relativePath of [...allowed].sort()){
      if(!/\.(?:md|json)$/iu.test(relativePath))continue;
      const file=path.join(root,...relativePath.split("/")),content=await fs.readFile(file,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
      items.push({documentId:`thinker:${relativePath}`,scope:"thinker",relativePath,title:projectDocumentTitle(relativePath),content:content||"",revision:content===null?null:projectAdvisorDocumentRevision(content),format:path.extname(relativePath).slice(1).toLowerCase(),readOnly:true,available:content!==null,ownerRole:"thinker"});
    }
    const sourcePath="source/SOURCE_IDEA.md",source=await fs.readFile(path.join(root,"source","SOURCE_IDEA.md"),"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
    if(source!==null)items.unshift({documentId:`source:${sourcePath}`,scope:"source",relativePath:sourcePath,title:"SOURCE IDEA",content:source,revision:projectAdvisorDocumentRevision(source),format:"md",readOnly:true,available:true,ownerRole:"thinker"});
    return items;
  };
  const saveProjectAdvisorDocument=async({projectId,task,relativePath,content,expectedRevision,writeContext=null})=>{
    if(!["USER_CONTEXT.md","AGREEMENTS.md","CURRENT_TASK.json"].includes(relativePath))throw Object.assign(new Error("Advisor document path is not editable."),{code:"PROJECT_CENTER_DOCUMENT_READ_ONLY"});
    const context=writeContext||{root:await projectDocumentRootProvider(projectId),project:await projectCenterStore.readProject(projectId)};
    if(task.preparation){
      const documents=new IaImmutableDocumentRevisionStore({documentRoot:context.root,workspaceId:context.project.thinkerWorkspaceId});
      const result=relativePath==='CURRENT_TASK.json'?await documents.saveTaskCurrentGeneration({taskId:task.taskId,generation:task.currentTaskGeneration,body:validateProjectDocument('CURRENT_TASK',JSON.parse(String(content||''))),expectedRevision}):await documents.saveTaskAdvisorDocument({taskId:task.taskId,relativePath,content,expectedRevision});
      return {documentId:'advisor:'+relativePath,scope:'advisor',relativePath,revision:result.revision,changed:result.changed};
    }
    const root=context.root,project=context.project,documents=new IaImmutableDocumentRevisionStore({documentRoot:root,workspaceId:project.thinkerWorkspaceId}),file=path.join(root,"advisor",relativePath),current=relativePath==="CURRENT_TASK.json"?await documents.readCurrentTaskGeneration({taskId:task.taskId,generation:task.currentTaskGeneration,...(task.preparation?{maxBytes:1024*1024}:{})}).then(value=>value?.body?`${JSON.stringify(value.body,null,2)}\n`:null):await fs.readFile(file,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
    let currentBody=current;
    if(relativePath==="CURRENT_TASK.json")currentBody=current;
    const actualRevision=currentBody===null?null:projectAdvisorDocumentRevision(currentBody);
    if(expectedRevision!==actualRevision)throw Object.assign(new Error("Advisor document revision conflict."),{code:"PROJECT_CENTER_REVISION_CONFLICT"});
    if(relativePath==="CURRENT_TASK.json"){
      const body=validateProjectDocument("CURRENT_TASK",JSON.parse(String(content||"")));
      await documents.finalizeCurrentTaskGeneration({taskId:task.taskId,generation:task.currentTaskGeneration,body});
      const serialized=serializeProjectDocument("CURRENT_TASK",body);
      return {documentId:"advisor:CURRENT_TASK.json",scope:"advisor",relativePath,revision:projectAdvisorDocumentRevision(serialized),changed:serialized!==currentBody};
    }
    const normalized=String(content??"").replace(/\r\n?/gu,"\n");
    await writeAtomic(file,normalized);
    return {documentId:`advisor:${relativePath}`,scope:"advisor",relativePath,revision:projectAdvisorDocumentRevision(normalized),changed:normalized!==currentBody};
  };
  const projectDocumentAttachments=async(projectId,run,{includeSource=run.stage==="SOURCE_IDEA_CHECK"}={})=>{
    const root=await projectDocumentRootProvider(projectId),items=[];
    for(const [kind,reference] of Object.entries(run.documentRefs||{})){
      if(kind==="sourceIdea"&&!includeSource)continue;
      const relative=String(reference).split("?",1)[0].replace(/^ia\/w\/[^/]+\//u,"");
      if(!relative||relative.startsWith("../"))continue;
      const sourcePath=path.resolve(root,...relative.split("/"));
      if(await fs.stat(sourcePath).then(info=>info.isFile()).catch(()=>false))items.push({name:`${kind}-revision.json`,sourcePath});
    }
    return items;
  };
  const projectRuntimeProvider=async projectId=>{
    const project=await projectCenterStore.readProject(projectId);
    if(!project)throw Object.assign(new Error(`Project ${projectId} does not exist.`),{code:"PROJECT_CENTER_NOT_FOUND"});
    return ideaArchitectService.projectRuntime(project.thinkerWorkspaceId,await projectStorageRootProvider(projectId),projectId);
  };
  const projectTurnReceipts=new ProjectTurnReceiptStore({dataRoot:canvasStorage.dataRoot,layout:projectOwnerLayout});
  const projectPromptStore=new ProjectPromptStore({dataRoot:canvasStorage.dataRoot,layout:projectOwnerLayout});
  const admittedProjectPrompts=new (require('./localization/admitted-prompt-selection').AdmittedPromptSelection)({promptStore:projectPromptStore,captureWorkflowParts:'complete-context',metadataAccess:projectContentRuntime.adapter.metadataAccess,catalogProjectIdFor:projectId=>projectOwnerLayout.catalogProjectIdReadonly(projectId)});
  const projectConversationStore=new ProjectConversationStore({dataRoot:canvasStorage.dataRoot,layout:projectOwnerLayout});
  const projectDocumentAcceptor=new ProjectDocumentAcceptor({documentRootProvider:projectDocumentRootProvider});
  const contentApplicationContext=new (require("./project-content/application-context").ContentApplicationContext)({adapter:projectContentRuntime.adapter,workflowLinks:projectContentRuntime.workflowLinks});
  const contentApplicationStartGuard=new (require("./project-content/application-dispatch-guard").ContentApplicationDispatchGuard)({adapter:projectContentRuntime.adapter,workflowLinks:projectContentRuntime.workflowLinks,readRun:(projectId,runId)=>projectCenterStore.readRunState(projectId,runId),turnReceipts:projectTurnReceipts});
  const contentNativePermit=async run=>{const parent=await projectContentRuntime.workflowLinks.resolveRunParent(run);return {validate:(claims,options)=>toolQueueCoordinator.validateCycle(parent.jobId,claims,options)};};
  const projectContextResolver=new ProjectContextResolver({documentRootProvider:projectDocumentRootProvider,projectRootProvider,onWarning:warning=>journal({level:"warn",category:"project-workflow",action:"context-warning",message:warning.message,data:warning}),linkedContextProvider:async({run,part})=>run.executionParent?.ownerType==='project-content'?contentApplicationContext.resolve({run,permit:await contentNativePermit(run),part}):null});
  const projectResultProcessor=new ProjectResultProcessor({projectRootProvider,fingerprintProjectRoot:projectExecutionLoop.fingerprintProjectRoot,snapshotProjectRoot:projectExecutionLoop.snapshotProjectRoot,diffProjectSnapshots:projectExecutionLoop.diffProjectSnapshots,writeTurnReceipt:value=>projectTurnReceipts.write(value),documentAcceptor:projectDocumentAcceptor,taskRecordProvider:(projectId,taskId)=>projectCenterStore.readTask(projectId,taskId),onMutationObserved:async({projectId,taskId,runId,workItemId,turnId,root,mutationEvidence,afterEntries})=>{
    const digests=new Map((afterEntries||[]).map(item=>[item.path,item.digest]));
    const changes=[...mutationEvidence.added.map(file=>({path:file,change:"added"})),...mutationEvidence.modified.map(file=>({path:file,change:"modified"})),...mutationEvidence.deleted.map(file=>({path:file,change:"deleted"}))];
    const files=await Promise.all(changes.slice(0,100).map(async item=>{
      const expectedDigest=digests.get(item.path)||null;
      const versionId=expectedDigest&&root?await workJournalStore.saveVersion({projectId,root,relativePath:item.path,expectedDigest}).catch(()=>null):null;
      return {...item,expectedDigest,versionId};
    }));
    await workJournalStore.append({projectId,ownerType:"project-workflow",ownerId:taskId,sourceId:`mutation:${runId}:${workItemId}:${mutationEvidence.invokeKey}`,type:"file",turnId,text:`Изменения обнаружены во время хода: ${mutationEvidence.changedPaths.length} файлов.`,files});
  }});
  const projectWorkPlanner=new ProjectWorkPlanner({store:projectCenterStore,planTargetProvider:projectId=>projectDocumentAcceptor.planTargets(projectId),documentAcceptor:projectDocumentAcceptor});
  const openWorkflowProjectIds=()=>workspaceService.snapshot().openProjectIds.filter(projectId=>workspaceService.snapshot().slots[projectId]?.state==="open");
  const liveWorkflowProjectIds=()=>workspaceService.snapshot().openProjectIds.filter(projectId=>["open","closing"].includes(workspaceService.snapshot().slots[projectId]?.state));
  projectSchedulerService=new ProjectScheduler({
    store:projectCenterStore,
    openProjectIds:openWorkflowProjectIds,
    startPaused:true,
    cycleAdmission:workflowQueueBoundary,
    onExecutionConfirmed:context=>projectCenterService?.executionContextChanged(context),
    continuationStore:projectTurnReceipts,
    runtimeProvider:projectRuntimeProvider,
    workPlanner:projectWorkPlanner,
    resultProcessor:request=>projectResultProcessor.process(request),
    mutationSnapshotProvider:async({projectId})=>projectExecutionLoop.snapshotProjectRoot(await projectRootProvider(projectId)),
    onDispatchError:failure=>journal({level:failure.decision==="NEEDS_ATTENTION"?"error":"warn",category:"project-workflow",action:"dispatch-failed",message:failure.decision==="NEEDS_ATTENTION"?"Project WorkItem остановлен после повторных ошибок запуска.":failure.decision==="WAIT_CAPACITY"?"Project WorkItem ждёт возобновления лимита модели; попытка не израсходована.":failure.decision==="WAIT_TRANSIENT"?"Read-only WorkItem ждёт восстановления транспорта; попытка не израсходована.":"Project WorkItem будет повторён после задержки.",data:{projectId:failure.projectId,runId:failure.runId,taskId:failure.workItemId,attempt:failure.attemptNo,reason:failure.decision,code:failure.errorCode,technicalMessage:failure.message}}),
    promptSelector:(state,item)=>require('./localization/workflow-instruction-selection').recordedWorkflowPrompt(projectPromptStore,state,defaultPrompt(state,item)),
    invocationBuilder:async({projectId,run,runtime,activation,prompt,continuation,technicalContinuation=false})=>{
      const platformPart=await require("./localization/workflow-instruction-selection").readWorkflowInstructionParts(projectPromptStore,projectId,run.settingsSnapshot.promptSelectionRevision);
      const task=await projectCenterStore.readTask(projectId,run.taskId),profile=run.settingsSnapshot.projectRoleProfiles[activation.role],kind=resultKind(activation);
      const answerEvents=(await projectCenterStore.readRunEvents(projectId,run.runId)).filter(event=>event.type==="QUESTION_ANSWERED"),answerRefs=activation.answerRefs||[],answerContext=answerEvents.length||answerRefs.length?acceptedAnswerContext({events:answerEvents,messages:await projectConversationStore.list(projectId,run.taskId),answerRefs}):"";
      let previous=await projectTurnReceipts.latestForWorkItem({projectId,runId:run.runId,workItemId:activation.workItemId});
      if(!previous&&activation.kind==="FIX"&&activation.contextKey){
        const priorOwners=Object.values(run.workItems).filter(item=>item.workItemId!==activation.workItemId&&item.contextKey===activation.contextKey).reverse();
        for(const owner of priorOwners){previous=await projectTurnReceipts.latestForWorkItem({projectId,runId:run.runId,workItemId:owner.workItemId});if(previous)break;}
      }
      const existingThreadId=continuation?.threadId||previous?.payload?.threadId||null;
      const contextDelivered=Boolean(previous||technicalContinuation);
      // FIX may deliberately reuse a prior work item's dialogue. Its durable
      // conversation owner is distinct from this dispatch's workItemId.
      let conversationOwnerId=activation.workItemId;
      if(existingThreadId&&previous?.payload?.workItemId&&previous.payload.workItemId!==activation.workItemId){
        const source=run.workItems[previous.payload.workItemId];
        if(source?.contextKey===activation.contextKey&&source.role===activation.role)conversationOwnerId=source.workItemId;
      }
      const contextPackage=await projectContextResolver.resolve({runtime,run,activation,part:platformPart}),turnContext=contextDelivered?(contextPackage.refreshText||""):contextPackage.bootstrapText,continuationText=[technicalContinuation?answerContext:"",continuationTextFor({runId:run.runId,role:activation.role,defaultText:platformPart("continue-default")})].filter(Boolean).join("\n\n"),turnDelivery=technicalContinuation?{schemaVersion:"ProjectContextDelivery.v1",contextHash:`sha256:${createHash("sha256").update(continuationText,"utf8").digest("hex")}`,mode:contextPackage.mode,bootstrapText:continuationText,documents:[],warnings:[]}:contextDelivered?{...contextPackage.deliveryManifest,contextHash:contextPackage.refreshHash,bootstrapText:contextPackage.refreshText||"",documents:[]}:contextPackage.deliveryManifest,preparedContextDelivery=await projectTurnReceipts.prepareContext({projectId,delivery:turnDelivery}),replacementContextDelivery=existingThreadId?await projectTurnReceipts.prepareContext({projectId,delivery:contextPackage.deliveryManifest}):preparedContextDelivery,thinkerContext=activation.role==="thinker"?await projectAutonomyContext({...run.settingsSnapshot,recipientRole:"thinker"},platformPart):"",thinkerAutonomy=activation.role==="thinker"?[previous?"":thinkerContext,projectModeGuard(run.settingsSnapshot,platformPart)].filter(Boolean).join("\n\n"):"";
      let executionEvidence=null;
      if(["FINAL_CHECKS","VERIFICATION_PLAN_CHECKS"].includes(run.stage)){
        const receipts=await projectTurnReceipts.listForRun({projectId,runId:run.runId}),projectRoot=await projectRootProvider(projectId),taskValue=JSON.parse((await runtime.readDocumentReference(run.documentRefs.taskSnapshot)).artifact.serialized);executionEvidence=await buildProjectExecutionEvidence({run,taskValue,projectRoot,receipts});
      }
      const semanticActivation={stage:run.stage,role:activation.role,objective:activation.objective,expectedOutcome:activation.expectedOutcome,targetRef:activation.targetRef,issues:activation.issues,...(activation.specificationContext?{specificationContext:activation.specificationContext}:{}),...(activation.dependencyEvidence?{dependencyEvidence:activation.dependencyEvidence}:{}),...(executionEvidence?{executionEvidence}:{}),...(activation.screenshotPolicy?{screenshotPolicy:activation.screenshotPolicy}:{})};
      const projectRoot=await projectRootProvider(projectId),projectStorageRoot=await projectStorageRootProvider(projectId),rules=run.settingsSnapshot.applyProjectRules?workflowStore.readProjectRulesSync(projectStorageRoot):null,projectRules=rules?.content?.trim()?permissionPolicyService.rulesInstructions(projectStorageRoot):"";
      const uiDesignLinked=await uiDesignService.ownsImplementationRun(projectId,run.runId);
      const uiDesignHtmlInspection=["executor","finalFunctional","finalUiQuality","stepVerifier"].includes(activation.role)&&uiDesignLinked;
      const enableHtmlInspection=uiDesignHtmlInspection||(run.settingsSnapshot.screenshotMode!=="off"&&(activation.role==="executor"||(activation.role==="stepVerifier"&&run.stage==="EXECUTION")||(activation.role==="documentChecker"&&run.stage==="VERIFICATION_PLAN_CHECKS")));
      const specificationInstructionKey={AUTHOR:"specAuthor",ANALYZE:"specAnalyzer",EDIT:"specEditor",CHECK:"specCheck",SET_CHECK:"specSetCheck"}[activation.specificationContext?.purpose],specificationInstructions=specificationInstructionKey?run.settingsSnapshot.specRoleInstructions?.[specificationInstructionKey]:"",preparationRole=activation.role==="thinker"||activation.role==="documentChecker"||["specAuthor","specAnalyzer","specEditor"].includes(activation.role)||(run.stage==="PLAN"&&activation.role==="stepVerifier"),additionalInstructions=[preparationRole?run.settingsSnapshot.preparationInstructions:activation.role==="executor"?run.settingsSnapshot.executionInstructions:["CHECK","FIX"].includes(activation.kind)?run.settingsSnapshot.verificationInstructions:"",specificationInstructions].filter(Boolean).join("\n\n");
      const resultContract=[platformPart('result-base'),kind==="workCheck"?platformPart('result-check'):"",activation.screenshotPolicy?.mode==="required"?platformPart('result-screenshot'):""].filter(Boolean).join(" ");
      const productTreeSafety=activation.role==="executor"
        ?platformPart(require('./localization/workflow-instruction-selection').executionPartKey(activation))
        :activation.mutating?"":platformPart('read-only');
      const screenshotEvidenceRoot=uiDesignHtmlInspection?await require("./codex/project-html-capture").ensureEvidenceDirectory(workflowStore.paths(projectStorageRoot).store,path.join("ui-html-evidence",run.runId,activation.workItemId)):null;
      const htmlInspectionInstruction=enableHtmlInspection?(uiDesignHtmlInspection?[platformPart('html-inspection-owned'),platformPart('html-output',{evidenceRoot:screenshotEvidenceRoot}),platformPart('html-capability')].join(" "):platformPart('html-inspection')):"";
      const assignmentContext=`ProjectAssignment.v1\n${JSON.stringify(semanticActivation)}`,instructionParts=[prompt.body,thinkerAutonomy,projectRules,additionalInstructions,productTreeSafety,resultContract,htmlInspectionInstruction],replacementInstructionParts=[prompt.body,activation.role==="thinker"?thinkerContext:"",activation.role==="thinker"?projectModeGuard(run.settingsSnapshot,platformPart):"",projectRules,additionalInstructions,productTreeSafety,resultContract,htmlInspectionInstruction],developerInstructions=instructionParts.filter(Boolean).join("\n\n"),replacementDeveloperInstructions=replacementInstructionParts.filter(Boolean).join("\n\n");
      const specificationWrite=["specAuthor","specAnalyzer","specEditor"].includes(activation.role),worksWithProjectDocuments=((["thinker","documentChecker"].includes(activation.role)||(run.stage==="PLAN"&&activation.role==="stepVerifier"))&&["SOURCE_IDEA_CHECK","TECH","PLAN"].includes(run.stage))||Boolean(activation.specificationContext),documentRoot=await projectDocumentRootProvider(projectId),thinkerWrite=(activation.role==="thinker"&&run.stage!=="SOURCE_IDEA_CHECK")||specificationWrite,authoringRoot=thinkerWrite?await projectDocumentAcceptor.authoringRoot(projectId,run.runId,activation.workItemId,activation.attemptNo):null,thinkerRoot=authoringRoot?path.join(authoringRoot,"thinker"):path.join(documentRoot,"thinker"),thinkerWorkingDirectory=specificationWrite?path.join(authoringRoot,"specifications"):run.stage==="PLAN"?path.join(thinkerRoot,"plan"):thinkerRoot,accessMode=activation.mutating?(run.settingsSnapshot.accessMode==="fullComputer"?"fullAccess":"workspaceWrite"):thinkerWrite?"workflowArtifactWrite":"readOnly",workingDirectory=worksWithProjectDocuments?(thinkerWrite?thinkerWorkingDirectory:activation.specificationContext?projectRoot:documentRoot):projectRoot,controlPlaneRoot=thinkerWrite?thinkerWorkingDirectory:worksWithProjectDocuments?(activation.specificationContext?workflowStore.paths(projectStorageRoot).store:documentRoot):workflowStore.paths(projectStorageRoot).store;
      if(thinkerWrite)await fs.mkdir(workingDirectory,{recursive:true});
      if(existingThreadId){
        const owner=await codexChatService.registry.threadOwner(projectStorageRoot,existingThreadId),source=run.workItems[owner?.ownerId];
        if(owner?.kind==="project-workflow"&&owner.taskId===run.taskId&&source?.role===activation.role&&source.contextKey===activation.contextKey)conversationOwnerId=owner.ownerId;
      }
      const messageText=technicalContinuation?continuationText:[assignmentContext,answerContext,turnContext||platformPart("continue-assignment")].filter(Boolean).join("\n\n"),replacementText=[assignmentContext,answerContext,contextPackage.bootstrapText].filter(Boolean).join("\n\n");
      const resumedShortDelivery=continuation?.startUnconfirmed&&!technicalContinuation?await projectTurnReceipts.prepareContext({projectId,delivery:{schemaVersion:"ProjectContextDelivery.v1",contextHash:`sha256:${createHash("sha256").update(continuationText,"utf8").digest("hex")}`,mode:contextPackage.mode,bootstrapText:continuationText,documents:[],warnings:[]}}):null;
      const hash=value=>`sha256:${createHash("sha256").update(String(value||""),"utf8").digest("hex")}`,receiptMetadata={schemaVersion:"ProjectInvocationReceipt.v1",promptId:prompt.promptId,promptVersion:prompt.version,promptHash:prompt.hash,promptSelectionRevision:run.settingsSnapshot.promptSelectionRevision,additionalInstructionsHash:hash(additionalInstructions),contextHash:turnDelivery.contextHash,requestedModelId:profile.modelId,requestedReasoningEffort:profile.reasoningEffort,accessMode:run.settingsSnapshot.accessMode,effectiveAccessMode:accessMode,helperAgents:run.settingsSnapshot.helperAgents,projectRulesApplied:Boolean(projectRules),projectRulesRevision:projectRules?rules.updatedAt||null:null,projectRulesHash:hash(projectRules)};
      return {message:{text:messageText},receiptMetadata,options:{userRulesLegacyEnabled:run.settingsSnapshot.applyProjectRules===true,userRulesLocale:platformPart.locale,...(["project-content","ui-design"].includes(run.executionParent?.ownerType)?{userRulesLinkedTarget:{instrument:run.executionParent.ownerType,role:activation.role==="executor"?"executor":null}}:{}),...(run.executionParent?.ownerType==="project-content"?{beforeNativeTurnStart:async({signal})=>contentApplicationStartGuard.beforeStart({run,workItemId:activation.workItemId,permit:await contentNativePermit(run),signal})}:{}),...(existingThreadId?{initialContextIfEmpty:{text:replacementText,attachments:contextPackage.attachments,delivery:replacementContextDelivery}}:{}),...(resumedShortDelivery?{resumeIfTurnAfter:{turnId:continuation.lastTurnId||null,requestedAt:continuation.startRequestedAt||null,text:continuationText,attachments:[],delivery:resumedShortDelivery}}:{}),taskId:run.taskId,runId:run.runId,ownerId:conversationOwnerId,role:activation.role,channel:activation.role,...(uiDesignLinked?{maxRequestBytes:256*1024}:{}),taskTitle:task?.title||run.taskId,workJournalOwner:{projectId,ownerType:"project-workflow",ownerId:run.taskId,role:activation.role,stage:run.stage},modelId:profile.modelId,reasoningEffort:profile.reasoningEffort,accessMode,workingDirectory,controlPlaneRoot,managed:true,projectRoot:projectStorageRoot,...(enableHtmlInspection?{enableHtmlInspection:true,screenshotProjectRoot:projectRoot,...(screenshotEvidenceRoot?{screenshotEvidenceRoot}: {})}:{}),...(activation.screenshotPolicy?{screenshotPolicy:activation.screenshotPolicy,screenshotProjectRoot:projectRoot}:{}),permissionProfileMode:process.platform==="win32"?"uniformWorkspace":null,attachments:contextDelivered?[]:contextPackage.attachments,replacementAttachments:contextPackage.attachments,readablePaths:contextPackage.readablePaths,contextDelivery:preparedContextDelivery,replacementContextDelivery,replacementText,developerInstructions,replacementDeveloperInstructions,outputSchema:RESULT_SCHEMAS[kind],agentMode:run.settingsSnapshot.helperAgents==="allowed"?"free":"solo",applyProjectRulesToSmartMemory:false,...(existingThreadId?{threadId:existingThreadId,appliedInstructionHash:previous?.payload?.actualInstructionHash||null}:{})}};
    }
  });
  const observeProjectTurn=async({projectId,runId,workItemId,threadId,turnId,startupPaused})=>{if(projectSchedulerService.snapshot().running.some(item=>item.projectId===projectId&&item.runId===runId&&item.workItemId===workItemId))return {state:"active",evidenceRef:"scheduler:current-process"};if(!threadId)return null;try{const observed=await codexChatService.observeManagedTurn(threadId,turnId);if(observed.outcome==="active"&&startupPaused){await codexChatService.interruptRecordedTurn(threadId,turnId||observed.turnId);return {state:"indeterminate",turnId:observed.turnId||null,evidenceRef:`provider:interrupt-requested:${observed.turnId||turnId}`};}return {state:observed.outcome==="active"?"active":observed.outcome==="terminal"?"stopped":"indeterminate",turnId:observed.turnId||null,evidenceRef:`provider:${observed.outcome}:${observed.turnId||turnId||"unknown"}`};}catch(error){const reason=String(error?.message||error),unavailable=/thread\/resume:\s*no rollout found for thread id/i.test(reason)||["thread_not_found","managed_permission_roots_mismatch"].includes(String(error?.code||"").toLowerCase());return {state:unavailable?"unavailable":"indeterminate",reason,evidenceRef:`provider:observe-failed:${error?.code||"unknown"}`};}};
  const projectRunControl=projectRunControlService=new ProjectRunControl({store:projectCenterStore,runtimeProvider:projectRuntimeProvider,receipts:projectTurnReceipts,observe:observeProjectTurn,processResult:request=>projectResultProcessor.process(request),isRunning:(projectId,runId,workItemId)=>projectSchedulerService.running.has(`${projectId}/${runId}/${workItemId}`),wake:projectId=>{projectSchedulerService.tickProject(projectId).catch(()=>{});},onError:({projectId,runId,error})=>journal({level:"warn",category:"project-workflow",action:"run-control-failed",message:String(error.message),data:{projectId,runId,code:error.code||"RUN_CONTROL_FAILED"}})});
  const contentNativeRunProcesses=new (require('./project-content/native-run-processes').ContentNativeRunProcesses)({store:projectCenterStore,receipts:projectTurnReceipts,chatService:codexChatService,projectRoot:projectStorageRootProvider,resolveParent:run=>projectContentRuntime.workflowLinks.resolveRunParent(run),terminalProcesses:projectContentRuntime.modelBoundary.terminalProcesses});
  const ordinaryNativeRunProcesses=new (require('./project-workflow/native-run-processes').NativeWorkflowRunProcesses)({store:projectCenterStore,receipts:projectTurnReceipts,chatService:codexChatService,projectRoot:projectStorageRootProvider,readSnapshot:async(projectId,reference)=>(await projectRuntimeProvider(projectId)).readDocumentReference(reference)});
  const uiNativeRunProcesses=new (require('./project-workflow/native-run-processes').NativeWorkflowRunProcesses)({store:projectCenterStore,receipts:projectTurnReceipts,chatService:codexChatService,projectRoot:projectStorageRootProvider,resolveParent:run=>uiDesignQueueBoundary.implementation.resolveRunParent(run)});
  const nativeRunProcesses=run=>run.executionParent?.ownerType==='project-content'?contentNativeRunProcesses:run.executionParent?.ownerType==='ui-design'?uiNativeRunProcesses:ordinaryNativeRunProcesses;
  waitNativeWorkflowProcessProofs=()=>Promise.all([uiNativeRunProcesses.waitForIdle(),ordinaryNativeRunProcesses.waitForIdle()]);
  projectRunControl.proveStopped=(projectId,run)=>nativeRunProcesses(run).inspect(projectId,run);
  const waitWorkflowStopped=async(projectId,runId,expectedStatuses,timeoutMs=5000)=>{
    const deadline=Date.now()+timeoutMs;
    while(Date.now()<deadline){const state=await projectCenterStore.readRunState(projectId,runId),locallyRunning=projectSchedulerService.snapshot().running.some(item=>item.projectId===projectId&&item.runId===runId);if(!locallyRunning&&!projectRunControl.hasUnsettledStopWork(state)&&expectedStatuses.includes(state.status)&&(await nativeRunProcesses(state).inspect(projectId,state)).effectStopped)return state;await new Promise(resolve=>setTimeout(resolve,40));}
    throw Object.assign(new Error("Исполнитель внедрения не подтвердил безопасную остановку."),{code:"NATIVE_STOP_UNCONFIRMED"});
  };
  toolAdapterRegistry.register("project-workflow",createWorkflowToolAdapter({store:projectCenterStore,sourceRoot:projectRootProvider,
    resourceClaims:async(ref,run,sourceRoot)=>{const runtime=projectRuntimeRegistry.get(ref.projectId,{allowClosing:true}),canvasRoot=await fs.realpath(runtime.canvasStoreRoot);return require("./multi-project/workflow-resource-claims").workflowResourceClaims({sourceRoot,canvasRoot,fullComputer:run.settingsSnapshot?.accessMode==="fullComputer"});},
    wake:async projectId=>projectSchedulerService.tickProject(projectId),
    control:async(ref,command)=>{
      const runtime=await projectRuntimeProvider(ref.projectId);let state=await runtime.readRunState(ref.ownerId);
      if(command.nativeIntent){
        const intent=command.nativeIntent,current=state.executionControl;
        require('./multi-project/errors').invariant(command.scope==='task'&&intent.runId===state.runId&&current?.revision===intent.revision&&current.commandId===intent.commandId,'PROJECT_EXECUTION_CONTROL_CONFLICT','General execution intent was superseded.');
        if(command.beforeEffect)await command.beforeEffect(ref);
        command.assertEffectCurrent?.();
        // The native state machine already owns the accepted hold/resume. Do
        // not translate this into legacy cancellation or wait under a queue
        // control tail for the active step which a newer command may interrupt.
        projectRunControl.schedule(ref.projectId,state.runId);
        return state;
      }
      const contentLinked=Boolean(state.executionParent);
      if(command.preserveUserHold){
        require('./multi-project/errors').invariant(command.interruptHeld&&command.action==='pause'&&command.scope==='parent'&&['ui-design','project-content'].includes(state.executionParent?.ownerType)&&(state.controlIntent?.source==='USER'||state.controlIntent?.action==='STOP'),'TARGET_MISMATCH','Native owning parent interrupt must preserve the exact held child.');
        await command.beforeEffect?.(ref);command.assertEffectCurrent?.();projectSchedulerService.requestInterrupt(ref.projectId,state.runId);
        // Signal and prove only this child's native processes. Its independent
        // USER/STOP intent is not rewritten into a parent-owned pause.
        await nativeRunProcesses(state).stop(ref.projectId,state);projectRunControl.schedule(ref.projectId,state.runId);
        return state;
      }
      if(contentLinked&&['COMPLETED','STOPPED'].includes(state.status)){
        if(command.action==='cancel')await nativeRunProcesses(state).stop(ref.projectId,state);
        return state;
      }
      if(command.action==="resume"){
        if(contentLinked)require('./multi-project/errors').invariant((await nativeRunProcesses(state).inspect(ref.projectId,state)).effectStopped,'NATIVE_STOP_UNCONFIRMED','Предыдущие процессы внедрения ещё не подтвердили остановку.');
        if(state.controlIntent||state.status==="PAUSED"||require('./project-content/application-native-resume').contentNativeDispatchRetry(state))state=(await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"RESUME"},beforeCommit:async()=>{await command.beforeEffect?.(ref);command.assertEffectCurrent?.();}})).state;
        command.assertEffectCurrent?.();await projectSchedulerService.tickProject(ref.projectId);return state;
      }
      const action=command.action==="cancel"?"STOP":"PAUSE",source=command.scope==="task"?"USER":"APP_CLOSE";
      if(!state.controlIntent||state.controlIntent.action!==action||state.controlIntent.source!==source)state=(await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"HOLD_RUN",action,source}})).state;
      if(state.interruptRequested||state.activeWorkItemIds.length)projectSchedulerService.requestInterrupt(ref.projectId,state.runId);
      projectRunControl.schedule(ref.projectId,state.runId);
      await nativeRunProcesses(state).stop(ref.projectId,state);
      if(action==='STOP'){
        // Native HOLD_RUN drains work to its pause boundary. Cancellation of
        // a held cycle also commits the existing native STOP after exact
        // process proof, including ordinary DISPATCH_FAILED attention states.
        state=await waitWorkflowStopped(ref.projectId,state.runId,['PAUSED','NEEDS_ATTENTION','STOPPED','COMPLETED']);
        if(!['STOPPED','COMPLETED'].includes(state.status))state=(await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:'STOP'}})).state;
      }
      return waitWorkflowStopped(ref.projectId,state.runId,action==="STOP"?["STOPPED","COMPLETED"]:["PAUSED","STOPPED","COMPLETED"]);
    },
    observe:async(ref,run)=>{
      if(projectSchedulerService.snapshot().running.some(item=>item.projectId===ref.projectId&&item.runId===run.runId))return {effectActive:true,effectStopped:false};
      if(projectRunControl.hasInFlightWork(run)||run.executionStopProofRequired)return {effectActive:false,effectStopped:false};
      if(run.executionParent||run.controlIntent||['PAUSED','STOPPED'].includes(run.status)){
        try{const processes=await nativeRunProcesses(run).inspect(ref.projectId,run);if(!processes.effectStopped)return {...processes,unknown:!processes.effectActive};}
        catch(error){return {effectActive:false,effectStopped:false,unknown:true,nativeError:error.code||'NATIVE_STOP_UNCONFIRMED'};}
      }
      if(run.status==="COMPLETED"){
        const project=await projectCenterStore.readProject(ref.projectId),map=project?.projectMapState,requiresMap=project?.projectMapSettings?.enabled&&project.projectMapSettings.runAfterComplete;
        if(!workflowMapEffectStopped({requiresMap,map,candidateFingerprint:run.candidateRef?.fingerprint}))return {effectActive:false,effectStopped:false};
        return {effectActive:false,effectStopped:true};
      }
      if(run.status==="STOPPED")return {effectActive:false,effectStopped:true};
      return {effectActive:false,effectStopped:true,resumeSafe:true,notStarted:Object.values(run.workItems||{}).every(item=>item.attemptNo===0)};
    }}));
  projectContentRuntime.workflowLinks.observeChild=(projectId,handoff)=>toolAdapterRegistry.get("project-workflow").observeLinkedChild({projectId,ownerType:"project-workflow",ownerId:handoff.native.runId,nativeRef:{runId:handoff.native.runId,taskId:handoff.childTaskId}});
  projectContentRuntime.workflowLinks.readRun=(projectId,runId)=>projectCenterStore.readRunState(projectId,runId);
  projectContentRuntime.modelBoundary.mailbox.readContinuation=request=>projectTurnReceipts.readContinuation(request);
  projectContentRuntime.executionProjection.nativeExecution=new (require('./project-content/native-execution-projection').ContentNativeExecutionProjection)({adapter:projectContentRuntime.adapter,workflowLinks:projectContentRuntime.workflowLinks,turnReceipts:projectTurnReceipts,readEvents:(projectId,runId)=>projectCenterStore.readRunEvents(projectId,runId),liveReader:async(projectId,run)=>codexChatService.readContentLinkedWorkflowLive({projectRoot:await projectStorageRootProvider(projectId),runId:run.runId,taskId:run.taskId})});
  projectContentRuntime.workflowLinks.controlChild=(projectId,handoff,command)=>toolAdapterRegistry.get("project-workflow").controlLinkedChild({projectId,ownerType:"project-workflow",ownerId:handoff.native.runId,nativeRef:{runId:handoff.native.runId,taskId:handoff.childTaskId}},command);
  projectContentRuntime.applicationHandoff=new (require("./project-content/application-native-handoff").ContentApplicationNativeHandoff)({adapter:projectContentRuntime.adapter,workflowLinks:projectContentRuntime.workflowLinks,projectStore:projectCenterStore,promptPins:projectContentRuntime.promptPins,metadataAccess:projectContentRuntime.adapter.metadataAccess,
    captureChildPromptSelection:input=>admittedProjectPrompts.select({...input,sourcePolicy:'recorded'}),
    documentsForProject:async projectId=>new IaImmutableDocumentRevisionStore({documentRoot:await projectDocumentRootProvider(projectId),workspaceId:(await projectCenterStore.readProject(projectId)).thinkerWorkspaceId}),runtimeForProject:projectRuntimeProvider,baselineProvider:(_projectId,binding)=>projectExecutionLoop.fingerprintProjectRoot(binding.sourceRoot)});
  projectContentRuntime.applicationChildren=new (require("./project-content/application-children").ContentApplicationChildren)({adapter:projectContentRuntime.adapter,workflowLinks:projectContentRuntime.workflowLinks});
  projectContentRuntime.applicationSnapshots=new (require("./project-content/application-review-snapshot").ContentApplicationReviewSnapshot)({adapter:projectContentRuntime.adapter,workflowLinks:projectContentRuntime.workflowLinks,children:projectContentRuntime.applicationChildren,fingerprintProvider:(_projectId,binding)=>projectExecutionLoop.fingerprintProjectRoot(binding.sourceRoot)});
  projectContentRuntime.applicationInspection=new (require('./project-content/application-inspection').ContentApplicationInspection)({adapter:projectContentRuntime.adapter,snapshots:projectContentRuntime.applicationSnapshots,inspectHtml:options=>require('./codex/project-html-capture').inspectProjectHtml({BrowserWindow,...options,allowMarkdown:true})});
  projectContentRuntime.applicationSnapshots.inspectionAvailable=true;
  projectContentRuntime.applicationSnapshots.documentInspectionAvailable=true;
  projectContentRuntime.modelBoundary.turns.applicationInspection=projectContentRuntime.applicationInspection;
  projectContentRuntime.modelBoundary.turns.applicationSnapshots=projectContentRuntime.applicationSnapshots;
  projectContentRuntime.applicationReviews=new (require("./project-content/application-review-publication").ContentApplicationReviewPublication)({adapter:projectContentRuntime.adapter,receipts:projectContentRuntime.modelBoundary.receipts,admission:executionAdmissionBroker,snapshots:projectContentRuntime.applicationSnapshots});
  projectContentRuntime.applicationHandoff.reviews=projectContentRuntime.applicationReviews;
  contentApplicationContext.reviews=projectContentRuntime.applicationReviews;
  contentApplicationStartGuard.reviews=projectContentRuntime.applicationReviews;
  contentApplicationStartGuard.fingerprintProvider=(_projectId,binding)=>projectExecutionLoop.fingerprintProjectRoot(binding.sourceRoot);
  projectContentRuntime.modelBoundary.runner.connectApplication({paired:true,handoff:projectContentRuntime.applicationHandoff,children:projectContentRuntime.applicationChildren,snapshots:projectContentRuntime.applicationSnapshots,reviews:projectContentRuntime.applicationReviews,wakeNative:projectId=>projectSchedulerService.tickProject(projectId)});
  const withWorkflowModelTurn=async({projectId,run,ownerId,idempotencyKey,mutating=false,signal=null},operation)=>projectSchedulerService.observeModel(async()=>{
    const cycle=await workflowQueueBoundary.validate(run),runtime=projectRuntimeRegistry.get(projectId,{allowClosing:true}),sourceRoot=await fs.realpath(runtime.sourceRoot),canvasRoot=await fs.realpath(runtime.canvasStoreRoot),turnOwner=String(ownerId),lease=await executionAdmissionBroker.acquire({projectId:String(projectId),ownerType:"project-workflow-turn",ownerId:turnOwner,class:"background",requiresModel:true,idempotencyKey:String(idempotencyKey),accountGeneration:Number(accountGenerationBarrier?.generation?.()??0),resourceParent:cycle.resourceParent,resourceClaims:require("./multi-project/workflow-resource-claims").workflowResourceClaims({sourceRoot,canvasRoot,mutating,fullComputer:run.settingsSnapshot?.accessMode==="fullComputer"})},{signal});
    let outcome="completed",failure=null;try{return await modelAdmissionContext.run({admission:executionAdmissionBroker,lease,projectId:String(projectId),ownerType:"project-workflow-turn",ownerId:turnOwner},operation);}catch(error){failure=error;outcome=signal?.aborted?"stopped":"error";throw error;}finally{await executionAdmissionBroker.release(lease.leaseId,{outcome,error:failure}).catch(()=>{});}
  });
  const projectRecoveryService=new ProjectRecoveryService({store:projectCenterStore,runtimeProvider:projectRuntimeProvider,runControl:projectRunControl,operationObserver:observeProjectTurn,receiptStore:projectTurnReceipts,resultProcessor:request=>projectResultProcessor.process(request),mutationSnapshotProvider:async({projectId})=>projectExecutionLoop.snapshotProjectRoot(await projectRootProvider(projectId)),supervisorProvider:async({projectId,runId,item,dispatch,observation})=>{
    const run=await projectCenterStore.readRunState(projectId,runId);
    if(!run||run.projectId!==projectId||run.runId!==runId)throw Object.assign(new Error("Исходный цикл восстановления изменился."),{code:"TARGET_MISMATCH"});
    const project=normalizeProjectSettings(await projectCenterStore.readProject(projectId)),root=await projectRootProvider(projectId),ownerRoot=await projectStorageRootProvider(projectId),profile=project.projectRoleProfiles.supervisor,prompt=await require("./localization/workflow-instruction-selection").recordedWorkflowPrompt(projectPromptStore,run,getProjectPrompt("project-role.supervisor.v1")),rules=project.applyProjectRules?workflowStore.readProjectRulesSync(ownerRoot):null,projectRules=rules?.content?.trim()?permissionPolicyService.rulesInstructions(ownerRoot):"";
    const part=await require("./localization/workflow-instruction-selection").readWorkflowInstructionParts(projectPromptStore,projectId,run.settingsSnapshot.promptSelectionRevision);
    const accepted=await withWorkflowModelTurn({projectId,run,ownerId:item.workItemId,idempotencyKey:`supervisor:${dispatch?.payload?.invokeKey||item.workItemId}`},()=>codexChatService.sendTaskMessage({text:part("supervisor-request")},{instructionScope:"role-isolated",ownerKind:"project-workflow",ownerId:item.workItemId,channel:"supervisor",userRulesLocale:part.locale,userRulesLegacyEnabled:project.applyProjectRules===true,taskId:`supervisor-${projectId}-${runId}`,runId,taskTitle:`Надзиратель · ${projectId}`,modelId:profile.modelId,reasoningEffort:profile.reasoningEffort,accessMode:"readOnly",workingDirectory:root,projectRoot:ownerRoot,developerInstructions:[prompt.body,projectRules,part("supervisor-boundary"),`RecoveryContext.v1\n${JSON.stringify({projectId,runId,workItemId:item.workItemId,role:item.role,attemptNo:item.attemptNo,dispatchEventId:dispatch?.eventId||null,invokeKey:dispatch?.payload?.invokeKey||null,observation:observation||null})}`].filter(Boolean).join("\n\n"),outputSchema:RESULT_SCHEMAS.author,agentMode:project.helperAgents==="allowed"?"free":"solo",applyProjectRulesToSmartMemory:false}));
    const result=validateModelResult("author",accepted.structuredOutput),receipt=await projectTurnReceipts.write({projectId,runId,workItemId:item.workItemId,accepted});return {evidenceRef:receipt.reference,outcome:result.outcome};
  }});
  projectMapCoordinatorService=new ProjectMapCoordinator({store:projectCenterStore,canvasStoreKeyProvider:async projectId=>workflowStore.paths(await projectStorageRootProvider(projectId)).projectId,onStateChanged:change=>projectChangeHandler({kind:"map",...change}),runner:async({project,run,operationId})=>{
    let receipts=[];
    try{
      project=normalizeProjectSettings(project);const root=await projectRootProvider(project.projectId),ownerRoot=await projectStorageRootProvider(project.projectId),profile=project.projectRoleProfiles.mapBuilder,prompt=await require("./localization/workflow-instruction-selection").recordedWorkflowPrompt(projectPromptStore,run,getProjectPrompt("project-map.map-builder.v1")),rules=project.applyProjectRules?workflowStore.readProjectRulesSync(ownerRoot):null,projectRules=rules?.content?.trim()?permissionPolicyService.rulesInstructions(ownerRoot):"";
      const part=await require("./localization/workflow-instruction-selection").readWorkflowInstructionParts(projectPromptStore,project.projectId,run.settingsSnapshot.promptSelectionRevision);
      const accepted=await withWorkflowModelTurn({projectId:project.projectId,run,ownerId:operationId,idempotencyKey:`project-map:${operationId}`,mutating:true},()=>codexChatService.sendTaskMessage({text:part("map-request")},{instructionScope:"role-isolated",ownerKind:"project-workflow",ownerId:run.taskId,channel:"map",userRulesLocale:part.locale,userRulesLegacyEnabled:project.applyProjectRules===true,taskId:run.taskId,runId:run.runId,taskTitle:`Карта проекта ${project.projectId}`,modelId:profile.modelId,reasoningEffort:profile.reasoningEffort,accessMode:"readOnly",canvasAccessMode:"projectMapWrite",workingDirectory:root,projectRoot:ownerRoot,enableCanvasTools:true,developerInstructions:[prompt.body,projectRules,`ProjectMapActivation.v1\n${JSON.stringify({projectId:project.projectId,runId:run.runId,operationId,candidateRef:run.candidateRef})}`].filter(Boolean).join("\n\n"),outputSchema:RESULT_SCHEMAS.author,agentMode:project.helperAgents==="allowed"?"free":"solo",applyProjectRulesToSmartMemory:false}));
      const turnReceipt=await projectTurnReceipts.write({projectId:project.projectId,runId:run.runId,workItemId:operationId,accepted});
      receipts=(accepted.activities||[]).flatMap((activity,index)=>activity.activityType==="tool"&&activity.success!==false?[`${turnReceipt.reference}#activity=${index+1}`]:[]);
      const inventory=await new ProjectMapDriver({repository:workflowStore.storage.repositoryFor(ownerRoot)}).listMapEntities();
      return {outcome:accepted.structuredOutput?.outcome,reason:accepted.structuredOutput?.reason||"",receipts,canvasRevision:inventory.revision,sourceFingerprint:run.candidateRef?.fingerprint};
    }catch(error){if(receipts.length)error.receiptRefs=[...receipts];throw error;}
  }});
  let supervisingProjectWork=null;
  const superviseProjectWork=()=>{
    if(supervisingProjectWork)return supervisingProjectWork;
    supervisingProjectWork=(async()=>{
    if(appIsQuitting||projectWorkflowClosing||!projectWorkflowStartupComplete)return [];
    const projectIds=openWorkflowProjectIds(),liveProjectIds=liveWorkflowProjectIds();
    await projectCenterService.reconcileDeletions(liveProjectIds);
    projectRunControl.retryPending(liveProjectIds);
    await projectSchedulerService.retryFailedTransitions(liveProjectIds);
    const started=await projectSchedulerService.tickAll();
    for(const projectId of projectIds){const project=await projectCenterStore.readProject(projectId);if(!project?.projectMapSettings.enabled||!project.projectMapSettings.runAfterComplete)continue;
      const eligibleTaskIds=new Set((await projectCenterStore.listTasks(project.projectId)).filter(task=>task.recordStatus==="ACTIVE").map(task=>task.taskId));
      const newestCompleted=(await projectCenterStore.listRuns(project.projectId)).filter(run=>eligibleTaskIds.has(run.taskId)&&run.status==="COMPLETED"&&run.stage==="COMPLETE").at(-1);
      if(newestCompleted&&!completedAtStartup.has(`${project.projectId}/${newestCompleted.runId}`))await projectMapCoordinatorService.start({projectId:project.projectId,automatic:true}).catch(error=>{if(!["PROJECT_MAP_NOT_READY","PROJECT_MAP_DISABLED"].includes(error?.code))throw error;});
    }
    return started;
    })().finally(()=>{supervisingProjectWork=null;});
    return supervisingProjectWork;
  };
  const completedAtStartup=new Set();
  activateProjectWorkflow=async projectId=>{
    await repairProjectWorkflowWorkspace(projectId);
    await pauseProjectWorkflowRuns([projectId]);
    await projectRecoveryService.recoverAll({startupPaused:true,projectIds:[projectId]});
    await projectCenterService.reconcileDeletions([projectId]);
    await projectMapCoordinatorService.recoverPending({resumePending:false,projectIds:[projectId]});
    for(const run of await projectCenterStore.listRuns(projectId))if(run.status==="COMPLETED"&&run.stage==="COMPLETE")completedAtStartup.add(`${projectId}/${run.runId}`);
    scheduleIdeaPlanRecovery(projectId,ideaArchitectService);
  };
  pauseProjectWorkflowRuns=async(projectIds=liveWorkflowProjectIds())=>{
    const report=[];
    for(const projectId of projectIds){
      try{
        for(const listed of await projectCenterStore.listRuns(projectId)){
          for(let attempt=0;attempt<3;attempt++){
            const state=await projectCenterStore.readRunState(projectId,listed.runId);
             if(!state||["STOPPED","COMPLETED"].includes(state.status))break;
             try{
               const runtime=await projectRuntimeProvider(projectId);
               const held=await runtime.applyCommand({runId:state.runId,expectedStateRevision:state.stateRevision,command:{type:"HOLD_RUN",action:"PAUSE",source:"APP_CLOSE"}});
               const current=held.state;
               if((current.activeWorkItemIds.length||current.mutationLease)&&["RUNNING","WAITING"].includes(current.status)){
                 if(!current.interruptRequested)await runtime.applyCommand({runId:current.runId,expectedStateRevision:current.stateRevision,command:{type:"REQUEST_INTERRUPT"}});
                 projectSchedulerService.requestInterrupt(projectId,state.runId);
               }
              report.push({projectId,runId:state.runId,action:"PAUSE_REQUESTED"});break;
            }catch(error){if(error?.code==="PROJECT_STORE_REVISION_CONFLICT"&&attempt<2)continue;throw error;}
          }
        }
      }catch(error){report.push({projectId,action:"PAUSE_FAILED",errorCode:error?.code||"PROJECT_PAUSE_FAILED"});}
    }
    return report;
  };
  const projectChannelResume=(history,channel,modeRevision,currentMessage)=>{
    const messages=(history||[]).filter(item=>item.channel===channel),lastAssistant=[...messages].reverse().find(item=>item.role==="assistant"&&item.metadata?.threadId),threadId=lastAssistant?.metadata?.threadId||null,compatible=Boolean(threadId&&lastAssistant.metadata?.projectAutonomyModeRevision===modeRevision);
    const transcript=messages.filter((item,index)=>!(index===messages.length-1&&item.role==="user"&&item.text===currentMessage)).slice(-20).map(item=>`${item.role}: ${item.text}`).join("\n");
    return {threadId,compatible,transcript,appliedInstructionHash:compatible?lastAssistant?.metadata?.staticInstructionHash||null:null};
  };
  const projectTaskLaunchPackage=async({projectId,task,importIntoRuntime=false})=>{
    const attachmentStore=await projectTaskAttachments(projectId),set=await attachmentStore.read(task.taskId,task.currentTaskGeneration);
    if(!set)return null;
    const snapshot=await attachmentStore.seal(task.taskId,task.currentTaskGeneration,{expectedSetRevision:set.revision}),project=await projectCenterStore.readProject(projectId),settings=runSettingsSnapshot(normalizeProjectSettings(task.preparation?{...project,...task.preparation.settings}:project),"PROJECT");
    const runtime=importIntoRuntime?await projectRuntimeProvider(projectId):null,documentRoot=await projectDocumentRootProvider(projectId),accepted=importIntoRuntime
      ?await importAcceptedInputSet({runtime,documentRoot,packageRoot:snapshot.packageRoot,implementationSessionId:set.implementationSessionId,createdAt:task.createdAt})
      :compileAcceptedPackage(await readVerifiedPackage(snapshot.packageRoot));
    const taskInputSnapshot={schemaVersion:"ProjectTaskInputSnapshot.v1",snapshotHash:snapshot.snapshotHash,generation:task.currentTaskGeneration,setRevision:snapshot.setRevision,taskRevised:snapshot.taskRevised,documents:snapshot.documents.map(item=>({attachmentId:item.attachmentId,relativePath:item.relativePath,role:item.role,format:item.format,revision:item.revision,contentHash:item.contentHash,snapshotPath:path.join(snapshot.packageRoot,"documents",...item.relativePath.split("/"))}))};
    const acceptedInputSet={...accepted,implementationSessionId:set.implementationSessionId,taskInputSnapshot},firstStage=projectFirstStage({route:"PROJECT",settings,acceptedInputSet,bootstrapHistory:true});
    return {set,snapshot,acceptedInputSet,firstStage,projectSettingsRevision:project.projectSettingsRevision,settings};
  };
  const projectTaskLaunchPreview=async({projectId,task})=>{
    try{const prepared=await projectTaskLaunchPackage({projectId,task});if(!prepared)return null;const execution=prepared.firstStage==="EXECUTION",routeLabel=execution?"сразу Исполнитель":prepared.firstStage==="PLAN"?"создание плана":"техническая подготовка";return {kind:"idea-implementation-handoff",canStart:true,route:"PROJECT",actionLabel:execution?"Начать внедрение":"Передать Мыслителю",routeLabel,firstStage:prepared.firstStage,taskGeneration:task.currentTaskGeneration,taskRevision:task.transferRevision,attachmentSetRevision:prepared.set.revision,projectSettingsRevision:prepared.projectSettingsRevision,taskRevised:prepared.snapshot.taskRevised};}
    catch(error){return {kind:"idea-implementation-handoff",canStart:false,route:"PROJECT",actionLabel:"Запуск недоступен",errorCode:error?.code||"PROJECT_ACCEPTED_INPUT_INVALID",errorMessage:String(error?.message||error),taskGeneration:task.currentTaskGeneration,taskRevision:task.transferRevision};}
  };
  projectCenterService=new ProjectCenterControlPlane({
    store:projectCenterStore,
    journalStore:workJournalStore,
    runtimeProvider:projectRuntimeProvider,
    executionControlProvider:({projectId,runId,receipt,state})=>{
      if(receipt.action==='INTERRUPT_NOW'){
        projectSchedulerService.requestInterrupt(projectId,runId);
        // Only this run's existing Windows process owner is allowed to stop its
        // tree. Process proof, not this promise/ACK, releases the native fence.
        void nativeRunProcesses(state).stop(projectId,state).then(()=>projectRunControl.schedule(projectId,runId)).catch(error=>journal({level:'warn',category:'project-workflow',action:'execution-process-stop-unconfirmed',message:String(error.message),data:{projectId,runId,code:error.code}}));
      }
      projectRunControl.schedule(projectId,runId);
      const job=workflowQueueBoundary.find(state);if(!job)return;
      const nativeIntent={runId,revision:receipt.revision,commandId:receipt.commandId};
      const assertIntent=async()=>{
        const latest=await projectCenterStore.readRunStateReadonly(projectId,runId);
        require('./multi-project/errors').invariant(latest?.executionControl?.revision===receipt.revision&&latest.executionControl.commandId===receipt.commandId,'PROJECT_EXECUTION_CONTROL_CONFLICT','General execution intent was superseded.');
      };
      void toolQueueCoordinator.pause({scope:'task',jobId:job.jobId,paused:receipt.action!=='CONTINUE',nativeIntent,beforeCommit:assertIntent,beforeEffect:assertIntent}).then(async()=>{
        await assertIntent();projectRunControl.schedule(projectId,runId);
        if(receipt.action==='CONTINUE')await projectSchedulerService.tickProject(projectId);
      }).catch(error=>{
        if(error.code==='PROJECT_EXECUTION_CONTROL_CONFLICT')return;
        journal({level:'warn',category:'project-workflow',action:'execution-queue-control-unconfirmed',message:String(error.message),data:{projectId,runId,code:error.code}});
      });
    },
    taskDraftProvider:async({projectId,project,taskId,beforeCommit})=>{
      await beforeCommit?.();
      const documentRoot=await projectDocumentRootProvider(projectId),documents=new IaImmutableDocumentRevisionStore({documentRoot,workspaceId:project.thinkerWorkspaceId});
      const draft=await documents.commitDetachedCurrentTaskGeneration({taskId,generation:1,body:null});
      await beforeCommit?.();return draft.reference;
    },
    documentWriteContextProvider:async projectId=>({root:await projectDocumentRootProvider(projectId),project:await projectCenterStore.readProject(projectId)}),
    draftReferenceProvider:async(projectId,task)=>{const project=await projectCenterStore.readProject(projectId),documentRoot=await projectDocumentRootProvider(projectId),documents=new IaImmutableDocumentRevisionStore({documentRoot,workspaceId:project.thinkerWorkspaceId}),stored=await documents.readCurrentTaskGeneration({taskId:task.taskId,generation:task.currentTaskGeneration,...(task.preparation?{maxBytes:1024*1024}:{})}).catch(error=>["ENOENT","RECONCILE_REQUIRED"].includes(error?.code)?null:Promise.reject(error));return stored?documents.currentTaskDraftReference(task.taskId,task.currentTaskGeneration):null;},
    interruptRun:(projectId,runId)=>projectSchedulerService.requestInterrupt(projectId,runId),
    runLifecycleControl:async({projectId,runId,state,type,beforeCommit})=>{
      if(state.executionParent!==undefined){
        const parent=await workflowQueueBoundary.adopt(state);
        // Native child Pause/Resume retain their own USER intent. They cannot
        // clear the Content task's independent manual pause. Stop addresses
        // the complete parent cycle rather than declaring one child finished.
        if(type!=="STOP_RUN")return null;
        const stopped=await toolQueueCoordinator.cancel(parent.jobId);
        return {transition:stopped.state==="cancelled"?"RUN_STOPPED":"RUN_STOP_REQUESTED",state:await projectCenterStore.readRunState(projectId,runId)};
      }
      const job=workflowQueueBoundary.find(state);if(!job)return null;
      if(type==="RESUME_RUN"&&appShutdownCoordinator.holdsJob(job.jobId)){
        await beforeCommit?.();
        if(!await appShutdownCoordinator.continueJob(job.jobId))throw Object.assign(new Error("Эта работа пока не готова к продолжению после закрытия. Проверьте её состояние в Центре управления."),{code:"PROJECT_WORKFLOW_SHUTDOWN_HOLD"});
        return {transition:"RUN_RESUME_REQUESTED",state:await projectCenterStore.readRunState(projectId,runId)};
      }
      if(type==="RESUME_RUN"&&!(state.status==="PAUSED"&&state.controlIntent?.action==="PAUSE"))return null;
      if(type==="STOP_RUN")await toolQueueCoordinator.cancel(job.jobId);
      else await toolQueueCoordinator.pause({scope:"task",jobId:job.jobId,paused:type==="RESUME_RUN"?false:true,...(beforeCommit?{beforeCommit,beforeEffect:beforeCommit}:{})});
      const latest=await projectCenterStore.readRunState(projectId,runId);
      // A cold native hold can outlive the queue's active cycle. Clearing its
      // task flag alone does not issue native Resume. Let the existing run
      // controller reconcile the original turn/result, without another job.
      if(type==='RESUME_RUN'&&latest.controlIntent?.action==='PAUSE'&&!latest.resumeRequestedAt)return null;
      return {transition:type==="PAUSE_RUN"?"RUN_PAUSED":type==="RESUME_RUN"?(latest.resumeRequestedAt?'RUN_RESUME_REQUESTED':'RUN_RESUMED'):"RUN_STOPPED",state:latest};
    },
    resumeRun:request=>projectRunControl.requestResume(request),
    promptStore:projectPromptStore,
    conversationStore:projectConversationStore,
    mapRefreshProvider:({projectId,taskId,payload})=>projectMapCoordinatorService.start({projectId,taskId,automatic:Boolean(payload?.automatic)}),
    transferPreviewProvider:projectTaskLaunchPreview,
    attachmentProvider:async({projectId,task,run,operation})=>{
      if(run?.acceptedInputSet?.taskInputSnapshot){const snapshot=run.acceptedInputSet.taskInputSnapshot,items=await projectRunAttachmentDocuments(projectId,run);if(operation==="list")return {revision:snapshot.setRevision,generation:snapshot.generation,implementationSessionId:run.acceptedInputSet.implementationSessionId,items};return {revision:snapshot.setRevision,generation:snapshot.generation,count:items.length,implementationSessionId:run.acceptedInputSet.implementationSessionId,sourcePackageId:run.acceptedInputSet.source?.packageId||run.acceptedInputSet.packageId,taskRevised:snapshot.taskRevised,locked:true};}
      const store=await projectTaskAttachments(projectId),set=await store.read(task.taskId,task.currentTaskGeneration);
      if(!set)return operation==="list"?{revision:null,generation:task.currentTaskGeneration,items:[]} : null;
      if(operation==="list")return {revision:set.revision,generation:set.generation,implementationSessionId:set.implementationSessionId,items:await store.projectDocuments(task.taskId,task.currentTaskGeneration)};
      return {revision:set.revision,generation:set.generation,count:set.documents.length,implementationSessionId:set.implementationSessionId,sourcePackageId:set.source.packageId,taskRevised:set.documents.some(item=>item.changedInTask),locked:Boolean(task.selectedRunId)};
    },
    transferProvider:async({projectId,taskId,payload,commandId,taskBinding,beforeCommit})=>{
      await beforeCommit?.();
      let project=await projectCenterStore.readProject(projectId);
      if(!project)throw Object.assign(new Error(`Project ${projectId} does not exist.`),{code:"PROJECT_CENTER_NOT_FOUND"});
      project=await ensureProjectRecordV2(project);
      const task=await projectCenterStore.readTask(projectId,taskId);
      if(!task||task.transferRevision!==taskBinding.revision||task.currentTaskGeneration!==taskBinding.generation||(task.lifecycleRevision||0)!==taskBinding.lifecycleRevision)throw Object.assign(new Error("Задача уже изменилась. Проверьте её состояние перед запуском."),{code:"PROJECT_CENTER_REVISION_CONFLICT"});
      const selected=task.selectedRunId?await projectCenterStore.readRunState(projectId,task.selectedRunId):null,root=await projectRootProvider(projectId),fingerprint=await projectExecutionLoop.fingerprintProjectRoot(root),baselineRevision=selected?.candidateRef?.revision??selected?.baselineRef?.revision??0,preparedPreview=await projectTaskLaunchPackage({projectId,task});
      if(preparedPreview){
        if(payload.route==="DIRECT")throw Object.assign(new Error("Подготовленные документы Проработки идеи запускаются только проектным маршрутом."),{code:"PROJECT_ACCEPTED_INPUT_ROUTE_INVALID"});
        const preview=payload.preview||{};for(const [field,actual] of [["taskGeneration",task.currentTaskGeneration],["taskRevision",task.transferRevision],["attachmentSetRevision",preparedPreview.set.revision],["projectSettingsRevision",preparedPreview.projectSettingsRevision]])if(preview[field]!==actual)throw Object.assign(new Error("Настройки или документы изменились после показа маршрута. Обновите задачу перед запуском."),{code:"PROJECT_CENTER_REVISION_CONFLICT"});
      }
      const prepared=preparedPreview?await projectTaskLaunchPackage({projectId,task,importIntoRuntime:true}):null;
      const currentDocuments=new IaImmutableDocumentRevisionStore({documentRoot:await projectDocumentRootProvider(projectId),workspaceId:project.thinkerWorkspaceId}),currentDraft=await currentDocuments.readCurrentTaskGeneration({taskId,generation:task.currentTaskGeneration,...(task.preparation?{maxBytes:1024*1024}:{})}),currentTask=currentDraft.body||{schemaVersion:"CurrentTask.v1",title:String(payload.title||task.title),instruction:String(payload.instruction||task.intent),expectedResult:String(payload.expectedResult||"Задача выполнена и проверена"),materials:Array.isArray(payload.materials)?payload.materials:[],protect:Array.isArray(payload.protect)?payload.protect:[]};
      if(task.preparation&&!currentDraft.body&&!String(payload.instruction||"").trim())throw Object.assign(new Error("Сначала обсудите и подготовьте поручение для этой задачи."),{code:"PROJECT_TASK_NOT_PREPARED"});
      const command=payload.command||{type:"TRANSFER_TO_WORK",route:prepared?"PROJECT":payload.route==="DIRECT"?"DIRECT":"PROJECT",commandId,taskId,expectedTaskGeneration:taskBinding.generation,expectedTransferRevision:taskBinding.revision,expectedLifecycleRevision:taskBinding.lifecycleRevision,currentTask,baselineRef:{revision:baselineRevision,fingerprint:fingerprint.rootHash},...(prepared?{acceptedInputSet:prepared.acceptedInputSet}:{}),...(payload.settingsOverride?{settingsOverride:payload.settingsOverride}:{})};
      const transferred=await (await projectRuntimeProvider(projectId)).transferToWork(command,{beforeCommit});
      setTimeout(()=>projectSchedulerService.tickProject(projectId).catch(()=>{}),0);
      return transferred;
    },
    documentProvider:async({projectId,task:requestedTask,run,signal})=>{
      signal?.throwIfAborted();
      const project=await projectCenterStore.readProject(projectId);
      signal?.throwIfAborted();
       const task=requestedTask||(run?await projectCenterStore.readTask(projectId,run.taskId):(await projectCenterStore.listTasks(projectId)).find(item=>item.recordStatus==="ACTIVE")),documents=[];
      signal?.throwIfAborted();
      if(task){
        const attachments=run?.acceptedInputSet?.taskInputSnapshot?await projectRunAttachmentDocuments(projectId,run):await (await projectTaskAttachments(projectId)).projectDocuments(task.taskId,task.currentTaskGeneration);
        signal?.throwIfAborted();documents.unshift(...attachments);
        documents.unshift(...await readProjectAdvisorDocuments({projectId,task}));
      }
      signal?.throwIfAborted();
      const runtime=await projectRuntimeProvider(projectId);
      for(const [kind,reference] of Object.entries(run?.documentRefs||{})){
        signal?.throwIfAborted();
        const stored=await runtime.readDocumentReference(reference).catch(()=>null);if(!stored)continue;
        documents.push({documentId:`runtime:${kind}`,scope:"runtime",relativePath:kind,title:kind,content:stored.artifact.serialized,revision:stored.artifact.revision,format:"json",readOnly:true,available:true,reference,ownerRole:"thinker",derived:true});
      }
      for(const unit of Object.values(run?.specificationSet?.units||{})){
        signal?.throwIfAborted();
        const reference=unit.acceptedRef||unit.draftRef;if(!reference)continue;const stored=await runtime.readDocumentReference(reference).catch(()=>null);if(!stored)continue;
        documents.push({documentId:`runtime:spec:${unit.unitId}`,scope:"runtime",relativePath:`specifications/${unit.unitId}.md`,title:`Спецификация · ${unit.unitId}`,content:stored.artifact.serialized,revision:stored.artifact.revision,format:"md",readOnly:true,available:true,reference,ownerRole:"thinker",derived:true});
      }
      signal?.throwIfAborted();
      if(run?.specificationSet?.analysisRef){const reference=run.specificationSet.analysisRef,stored=await runtime.readDocumentReference(reference).catch(()=>null);if(stored)documents.push({documentId:"runtime:spec-analysis",scope:"runtime",relativePath:"specifications/SPEC_ANALYSIS.json",title:"Анализ пересечений спецификаций",content:stored.artifact.serialized,revision:stored.artifact.revision,format:"json",readOnly:true,available:true,reference,ownerRole:"thinker",derived:true});}
      return documents;
    },
    documentSaveProvider:async({projectId,task,scope,relativePath,content,expectedRevision,writeContext})=>{
      if(scope==="advisor"){
        if(!task)throw Object.assign(new Error("Active project task is unavailable."),{code:"PROJECT_CENTER_NOT_FOUND"});
        return saveProjectAdvisorDocument({projectId,task,relativePath,content,expectedRevision,writeContext});
      }
      if(scope==="attachment"){
        if(task.selectedRunId)throw Object.assign(new Error("Запущенный снимок документов неизменяем. Создайте новое поколение задачи для правок."),{code:"PROJECT_CENTER_DOCUMENT_READ_ONLY"});
        const store=new ProjectTaskAttachmentStore({documentRoot:writeContext.root}),set=await store.read(task.taskId,task.currentTaskGeneration),item=set?.documents.find(document=>document.relativePath===relativePath);
        if(!item)throw Object.assign(new Error("Переданный документ не принадлежит этой задаче."),{code:"PROJECT_CENTER_SCOPE_MISMATCH"});if(item.revision!==expectedRevision)throw Object.assign(new Error("Документ изменился параллельно."),{code:"PROJECT_CENTER_REVISION_CONFLICT"});
        const next=await store.updateBatch(task.taskId,task.currentTaskGeneration,{expectedSetRevision:set.revision,updates:[{attachmentId:item.attachmentId,content}]});const updated=next.documents.find(document=>document.attachmentId===item.attachmentId);return {documentId:`attachment:${item.attachmentId}`,scope:"attachment",relativePath,revision:updated.revision,changed:true,setRevision:next.revision};
      }
      throw Object.assign(new Error("Документы Мыслителя меняются только его назначенным WorkItem; пользовательский просмотр не расширяет право записи."),{code:"PROJECT_CENTER_DOCUMENT_READ_ONLY"});
    },
    incomingTransferProvider:async({operation,projectId,task,source,materials,material,offset,commandId,beforeCommit,recipient})=>{
      if(operation==='read-source')return codexChatService.readCapturedOrdinaryTransferReadonly(source,{projectId:projectOwnerLayout.catalogProjectIdReadonly(projectId),sourceRoot:await projectRootProvider(projectId)});
      if(operation==='bind-source-delivery')return codexChatService.bindCapturedOrdinaryDelivery(source,{projectId:projectOwnerLayout.catalogProjectIdReadonly(projectId),sourceRoot:await projectRootProvider(projectId)},recipient,{assertCurrent:beforeCommit});
      const helper=require('./project-workflow/project-chat-materials'),documentRoot=await projectDocumentRootProvider(projectId);
      if(operation==='read-material')return helper.readMaterialPageReadonly({documentRoot,taskId:task.taskId,material,offset});
      if(operation==='capture-settings'){
        const prompts=await projectPromptStore.readReadonly(projectId,task.preparation.settings.projectCheckPolicy.promptSelectionRevision,{maxBytes:4*1024*1024});
        if(!prompts.coverage.complete||!prompts.snapshot)throw Object.assign(new Error('Сохранённые промпты настроек передачи не подтверждены.'),{code:'PROJECT_PROMPT_SNAPSHOT_MISSING'});
        return helper.captureTransferSettings({documentRoot,projectId,taskId:task.taskId,commandId,settingsRevision:task.preparation.revision,settings:task.preparation.settings,promptSnapshot:prompts.snapshot,beforeCommit});
      }
      for(let offset=0;offset<materials.length;offset+=12)await helper.verifiedMaterialDelivery({documentRoot,taskId:task.taskId,materials:materials.slice(offset,offset+12)});return {verified:true};
    },
    materialProvider:async({projectId,task,attachments})=>require("./project-workflow/project-chat-materials").captureChatMaterials({documentRoot:await projectDocumentRootProvider(projectId),taskId:task.taskId,attachments}),
    replyStopProvider:async request=>require('./project-workflow/conversation-reply-stop').stopReply({chatService:codexChatService,projectRoot:await projectStorageRootProvider(request.projectId),...request}),
    replyAdmissionProvider:async(request,operation)=>require('./project-workflow/conversation-model-turn').runReplyTurn({...request,admission:executionAdmissionBroker,executionContext:modelAdmissionContext,chatService:codexChatService,projectRoot:await projectStorageRootProvider(request.projectId),resourceRoot:await fs.realpath(projectRuntimeRegistry.get(request.projectId,{allowClosing:true}).canvasStoreRoot),accountGeneration:Number(accountGenerationBarrier?.generation?.()??0)},operation),
    channelInstructionProvider:async({projectId,task,run,channel,history,beforeCommit})=>{
      const stored=await projectCenterStore.readProject(projectId),settings=channel==="thinker"?require("./project-workflow/unified-project-settings").projectSettingsForRecordedRun(stored,run.settingsSnapshot):normalizeProjectSettings(task.preparation?{...stored,...task.preparation.settings}:stored);
      return require("./project-workflow/channel-instructions").selectChannelBinding({projectId,task,channel,history,sourceRevision:settings.projectCheckPolicy.promptSelectionRevision,locale:localeService.snapshot().locale,promptStore:projectPromptStore,selectPrompts:request=>admittedProjectPrompts.select(request),beforeCommit});
    },
    advisorProvider:async({projectId,task,run,message,history,signal,onStarted,channelInstructions=null})=>{
      const channelText=require("./project-workflow/channel-instructions").render(channelInstructions,{projectId,taskId:task.taskId,channel:"advisor"});
      const storedProject=await projectCenterStore.readProject(projectId),project=normalizeProjectSettings(task.preparation?{...storedProject,...task.preparation.settings}:storedProject),root=await projectRootProvider(projectId),documentRoot=await projectDocumentRootProvider(projectId),catalog=modelCatalogService.getState(),profile=project.projectRoleProfiles?.advisor||{modelId:String(catalog.selectedModelId),reasoningEffort:String(catalog.selectedReasoningEffort)},prompt=await (channelInstructions?projectPromptStore.getRecorded(projectId,"project-role.advisor.v1",channelInstructions.promptRevision):task.preparation?projectPromptStore.getRecorded(projectId,"project-role.advisor.v1",project.projectCheckPolicy.promptSelectionRevision):projectPromptStore.get(projectId,"project-role.advisor.v1",project.projectCheckPolicy.promptSelectionRevision)),advisorDocuments=await readProjectAdvisorDocuments({projectId,task}),attachmentStore=await projectTaskAttachments(projectId),attachmentSet=run?null:await attachmentStore.read(task.taskId,task.currentTaskGeneration),attachmentDocuments=run?await projectRunAttachmentDocuments(projectId,run):attachmentSet?await attachmentStore.projectDocuments(task.taskId,task.currentTaskGeneration):[],rules=project.applyProjectRules?workflowStore.readProjectRulesSync(await projectStorageRootProvider(projectId)):null,projectRules=rules?.content?.trim()?permissionPolicyService.rulesInstructions(await projectStorageRootProvider(projectId)):"";
      const resume=projectChannelResume(history,"advisor",project.projectAutonomyModeRevision||1,message),lastAssistant=[...(history||[])].reverse().find(item=>item.channel==="advisor"&&item.role==="assistant"&&item.metadata?.threadId),previousAttachmentRevisions=lastAssistant?.metadata?.attachmentDocumentRevisions||{},deliveredAttachmentDocuments=resume.compatible?attachmentDocuments.filter(item=>previousAttachmentRevisions[item.attachmentId]!==item.revision):attachmentDocuments,acceptedAttachments=deliveredAttachmentDocuments.map(item=>({name:item.relativePath.replaceAll("/","__"),sourcePath:item.sourcePath,contentHash:item.contentHash,attachmentId:item.attachmentId,revision:item.revision})),replacementAttachments=attachmentDocuments.map(item=>({name:item.relativePath.replaceAll("/","__"),sourcePath:item.sourcePath,contentHash:item.contentHash,attachmentId:item.attachmentId,revision:item.revision})),fullAutonomy=await projectAutonomyContext({...project,recipientRole:"advisor"},channelText),guard=projectModeGuard(project,channelText),autonomy=resume.compatible?guard:[fullAutonomy,guard].join("\n\n"),documents=advisorDocuments.map(item=>`${item.relativePath}${item.available?`:\n${item.content}`:channelText("documentEmpty")}`).join("\n\n"),attachmentCatalog=attachmentDocuments.map(item=>`${item.attachmentId} · ${item.relativePath} · revision ${item.revision} · ${item.readOnly?channelText("attachmentReadOnly"):channelText("attachmentEditable")}`).join("\n"),attachmentContext=deliveredAttachmentDocuments.length?["ProjectTaskAttachmentDelivery.v1",...deliveredAttachmentDocuments.map(item=>`--- ${item.relativePath} (${item.attachmentId}, revision ${item.revision}) ---\n${item.content}`)].join("\n\n"):"",replacementAttachmentContext=attachmentDocuments.length?["ProjectTaskAttachmentDelivery.v1",...attachmentDocuments.map(item=>`--- ${item.relativePath} (${item.attachmentId}, revision ${item.revision}) ---\n${item.content}`)].join("\n\n"):"",common=[prompt.body,projectRules,project.preparationInstructions,channelText("advisorIdentity"),channelText("advisorResult"),attachmentCatalog?channelText("attachmentCatalog",{catalog:attachmentCatalog}):"",channelText("advisorDocuments",{documents})].filter(Boolean),materialDelivery=require("./project-workflow/project-chat-materials").channelMaterialDelivery(history,"advisor",Boolean(resume.threadId)),state=await codexChatService.sendTaskMessage({text:message},{instructionScope:"role-isolated",ownerKind:"project-workflow",ownerId:task.taskId,channel:"advisor",userRulesLegacyEnabled:project.applyProjectRules===true,userRulesLocale:channelText.locale,taskId:`advisor-${projectId}-${task.taskId}`,taskTitle:channelText("advisorTitle",{title:task.title}),modelId:profile.modelId,reasoningEffort:profile.reasoningEffort,signal,onStarted,accessMode:"readOnly",workingDirectory:documentRoot,controlPlaneRoot:documentRoot,projectRoot:await projectStorageRootProvider(projectId),...materialDelivery,attachments:[...acceptedAttachments,...materialDelivery.attachments],replacementAttachments:[...replacementAttachments,...materialDelivery.replacementAttachments],developerInstructions:[...common,autonomy,attachmentContext,!resume.compatible&&resume.transcript?channelText("history",{transcript:resume.transcript}):""].filter(Boolean).join("\n\n"),replacementDeveloperInstructions:[...common,fullAutonomy,guard,replacementAttachmentContext,resume.transcript?channelText("recoveredHistory",{transcript:resume.transcript}):""].filter(Boolean).join("\n\n"),...(resume.threadId?{threadId:resume.threadId,appliedInstructionHash:resume.appliedInstructionHash}:{}),outputSchema:ADVISOR_DIALOGUE_SCHEMA,agentMode:project.helperAgents==="allowed"?"free":"solo",applyProjectRulesToSmartMemory:false});
      let attachmentUpdatesRejected=false;
      const result=validateAdvisorDialogue(state?.structuredOutput),currentByPath=new Map(advisorDocuments.map(item=>[item.relativePath,item])),warnings=[];
      for(const update of result.documentUpdates){
        const current=currentByPath.get(update.document);
        try{await projectCenterStore.withActiveTask(projectId,task.taskId,task.lifecycleRevision||0,activeTask=>saveProjectAdvisorDocument({projectId,task:activeTask,relativePath:update.document,content:update.content,expectedRevision:current?.revision??null,writeContext:{root:documentRoot,project:storedProject}}));}
        catch(error){warnings.push(`${update.document}: ${error?.code==="PROJECT_CENTER_REVISION_CONFLICT"?channelText("documentConflict"):error?.message||channelText("updateRejected")}`);}
      }
      if(result.attachmentUpdates.length){try{await projectCenterStore.withActiveTask(projectId,task.taskId,task.lifecycleRevision||0,async activeTask=>{if(run||activeTask.selectedRunId)throw Object.assign(new Error(channelText("immutableAttachments")),{code:"PROJECT_CENTER_DOCUMENT_READ_ONLY"});await attachmentStore.updateBatch(task.taskId,task.currentTaskGeneration,{expectedSetRevision:attachmentSet.revision,updates:result.attachmentUpdates});});}catch(error){attachmentUpdatesRejected=true;warnings.push(channelText("attachmentsWarning",{warning:error?.code==="PROJECT_CENTER_REVISION_CONFLICT"?channelText("attachmentConflict"):error?.message||channelText("updateRejected")}));}}
      const finalAttachmentSet=run?(run.acceptedInputSet?.taskInputSnapshot||null):await attachmentStore.read(task.taskId,task.currentTaskGeneration).catch(()=>null),attachmentDocumentRevisions=Object.fromEntries((run?attachmentDocuments:finalAttachmentSet?.documents||[]).map(item=>[item.attachmentId,item.revision])),answer=warnings.length?channelText("updatesWarning",{message:result.message,warnings:warnings.join("; ")}):result.message;return {channel:"advisor",status:"complete",message:answer,updatedDocuments:result.documentUpdates.map(item=>item.document).filter(name=>!warnings.some(warning=>warning.startsWith(`${name}:`))),updatedAttachments:attachmentUpdatesRejected?[]:result.attachmentUpdates.map(item=>item.attachmentId),attachmentSetRevision:finalAttachmentSet?.revision??finalAttachmentSet?.setRevision??null,attachmentDocumentRevisions,threadId:state?.threadId||null,turnId:state?.turnId||null,projectAutonomyModeRevision:project.projectAutonomyModeRevision||1,modelId:state?.modelId||profile.modelId,reasoningEffort:state?.reasoningEffort||profile.reasoningEffort,staticInstructionHash:state?.staticInstructionHash||null,instructionBootstrapApplied:state?.instructionBootstrapApplied!==false};
    },
    thinkerProvider:async({projectId,task,run,message,history=[],signal,onStarted,channelInstructions=null})=>{
      const channelText=require("./project-workflow/channel-instructions").render(channelInstructions,{projectId,taskId:task.taskId,channel:"thinker"});
      const project=require("./project-workflow/unified-project-settings").projectSettingsForRecordedRun(await projectCenterStore.readProject(projectId),run.settingsSnapshot),root=await projectRootProvider(projectId),documentRoot=await projectDocumentRootProvider(projectId),profile=project.projectRoleProfiles.thinker,acceptedAttachments=await projectDocumentAttachments(projectId,run),prompt=await projectPromptStore.getRecorded(projectId,"project-role.thinker.v1",channelInstructions?.promptRevision??project.projectCheckPolicy.promptSelectionRevision),resume=projectChannelResume(history,"thinker",project.projectAutonomyModeRevision||1,message),fullAutonomy=await projectAutonomyContext({...project,recipientRole:"thinker"},channelText),guard=projectModeGuard(project,channelText),autonomy=resume.compatible?guard:[fullAutonomy,guard].join("\n\n"),documents=(await readProjectThinkerDocuments({projectId,project})).filter(item=>item.available).map(item=>item.relativePath),rules=project.applyProjectRules?workflowStore.readProjectRulesSync(await projectStorageRootProvider(projectId)):null,projectRules=rules?.content?.trim()?permissionPolicyService.rulesInstructions(await projectStorageRootProvider(projectId)):"",common=[prompt.body,projectRules,project.preparationInstructions,channelText("thinkerIdentity"),channelText("thinkerState",{stage:run.stage,status:run.status,documents:documents.join(", ")||channelText("noDocuments")})].filter(Boolean);
      const state=await codexChatService.sendTaskMessage({text:message},{instructionScope:"role-isolated",ownerKind:"project-workflow",ownerId:`thinker-dialog-${task.taskId}`,channel:"thinker-dialog",userRulesLegacyEnabled:project.applyProjectRules===true,userRulesLocale:channelText.locale,taskId:`thinker-dialog-${projectId}-${task.taskId}`,runId:run.runId,taskTitle:channelText("thinkerTitle",{title:task.title}),modelId:profile.modelId,reasoningEffort:profile.reasoningEffort,signal,onStarted,accessMode:"readOnly",workingDirectory:documentRoot,controlPlaneRoot:documentRoot,projectRoot:await projectStorageRootProvider(projectId),...(()=>{const delivery=require("./project-workflow/project-chat-materials").channelMaterialDelivery(history,"thinker",Boolean(resume.threadId));return {...delivery,attachments:[...acceptedAttachments,...delivery.attachments],replacementAttachments:[...acceptedAttachments,...delivery.replacementAttachments]};})(),developerInstructions:[...common,autonomy,!resume.compatible&&resume.transcript?channelText("history",{transcript:resume.transcript}):""].filter(Boolean).join("\n\n"),replacementDeveloperInstructions:[...common,fullAutonomy,guard,resume.transcript?channelText("recoveredHistory",{transcript:resume.transcript}):""].filter(Boolean).join("\n\n"),...(resume.threadId?{threadId:resume.threadId,appliedInstructionHash:resume.appliedInstructionHash}:{}),agentMode:project.helperAgents==="allowed"?"free":"solo",applyProjectRulesToSmartMemory:false});
      return {channel:"thinker",status:"complete",threadId:state?.threadId||null,runId:run.runId,projectAutonomyModeRevision:project.projectAutonomyModeRevision||1,message:String(state?.response||"").trim()||channelText("thinkerCompleted"),staticInstructionHash:state?.staticInstructionHash||null,instructionBootstrapApplied:state?.instructionBootstrapApplied!==false};
    },
    variantProvider:async({projectId,parentBaselineRevision})=>{
      const parent=await projectCenterStore.readProject(projectId),createdAt=new Date().toISOString(),variantProjectId=`variant-${randomUUID()}`;
      const variant={...parent,projectId:variantProjectId,projectUuid:randomUUID(),lineageRevision:1,projectSettingsRevision:1,parentProjectId:projectId,parentBaselineRevision,projectMapState:{status:"IDLE",updatedAt:createdAt},createdAt,updatedAt:createdAt};
      delete variant.bootstrapProvenanceRef;delete variant.workflowExecutionContext;
      await projectCenterStore.saveProject(variant,{expectedLineageRevision:0,expectedSettingsRevision:0});
      return {projectId:variantProjectId,parentProjectId:projectId,parentBaselineRevision};
    }
  });
  projectNotificationService=new ProjectNotificationService({isAppActive:()=>automationMode||Boolean(mainWindow&&!mainWindow.isDestroyed()&&mainWindow.isFocused()),showNotification:options=>automationMode?null:new Notification(options),openProject:({projectId,taskId})=>createTaskCenterWindow({mode:"projects",projectId,taskId})});
  projectChangeHandler=change=>{
    if(change.committed===true&&change.state?.projectId)globalControlCenter?.notifyChange({kind:'native',projectId:change.state.projectId,ownerType:'project-workflow',ownerId:change.state.taskId,taskId:change.state.taskId,runId:change.state.runId});
    if(change.kind==="runtime")void advisorRuntime?.handleProjectActivity(change).catch(error=>journal({level:"warn",category:"advisor",action:"activity-queue-failed",message:String(error?.message||error)}));
    if(change.kind==="runtime"){
      if(change.state)setImmediate(async()=>{try{
        if(change.state.executionParent?.ownerType==='project-content'&&['COMPLETED','STOPPED','PAUSED'].includes(change.state.status))await contentNativeRunProcesses.inspect(change.state.projectId,change.state);
        await workflowQueueBoundary.settled(change.state);
      }catch(error){journal({level:"warn",category:"project-content",action:"native-parent-reconcile-unconfirmed",message:"Результат native процесса требует сверки владельца.",data:{projectId:change.state.projectId,runId:change.state.runId,code:error.code||"NATIVE_RECONCILIATION_FAILED"}});}});
      projectCenterService?.invalidateTransition(change);
      if(change.state?.controlIntent||change.state?.resumeRequestedAt)projectRunControl.schedule(change.state.projectId,change.state.runId);
      const event=change.event,state=change.state;
      const descriptions={RUN_PAUSED:"Работа поставлена на паузу.",RUN_STOPPED:"Работа остановлена.",RUN_RESUMED:"Работа продолжена.",RUN_COMPLETED:"Работа завершена.",USER_ACCEPTANCE_COMMENTED:"Пользователь передал замечание.",USER_ACCEPTANCE_RECORDED:"Пользователь проверил результат."};
      let type=descriptions[event?.type]?"control":null,text=descriptions[event?.type]||"";
      if(event?.type==="WORK_DONE"&&["stepVerifier","documentChecker","finalSpec","finalFunctional","finalUiQuality","finalSafety","finalPerformance"].includes(state?.workItems?.[event.workItemId]?.role)){type="check";text=`Проверка завершена: ${state.workItems[event.workItemId].role}.`;}
      if(state?.status==="NEEDS_ATTENTION"&&event?.type==="RUN_WAITING"){type="error";text=String(state.activeIncident?.message||state.activeIncident?.reason||"Работа требует внимания.");}
      if(type&&state?.projectId&&state?.taskId&&event?.eventId)void workJournalStore.append({projectId:state.projectId,ownerType:"project-workflow",ownerId:state.taskId,sourceId:`event:${event.eventId}`,type,importance:type==="error"||["RUN_COMPLETED","USER_ACCEPTANCE_COMMENTED","USER_ACCEPTANCE_RECORDED"].includes(event.type)?"key":"detail",stage:state.stage,text}).catch(()=>{});
    }
    else {projectCenterService?.invalidateProject({projectId:change.projectId,taskId:change.taskId,reason:`MAP_${change.projectMapState?.status||"CHANGED"}`,revision:change.projectMapState?.operationId||null});for(const job of toolQueueStore.snapshot().jobs.filter(item=>item.projectId===String(change.projectId)&&["project-workflow","project-content"].includes(item.ownerType)))setImmediate(()=>toolQueueCoordinator.refresh(job.jobId).catch(()=>{}));}
    void (async()=>{
      const taskRecord=change.state?.taskId?await projectCenterStore.readTask(change.state.projectId,change.state.taskId):null;
      if(change.state?.runId){const currentRun=await projectCenterStore.readRunState(change.state.projectId,change.state.runId);if(!currentRun||currentRun.stateRevision!==change.state.stateRevision)return;}
      await projectNotificationService?.handle({...change,taskRecord});
    })().catch(()=>{});
  };
  projectCenterService.on("changed",change=>{
    globalControlCenter?.notifyChange({kind:'native',projectId:change.projectId,ownerType:'project-workflow',...(change.taskId?{ownerId:change.taskId,taskId:change.taskId}:{})});
    for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send("project-center:changed",change);
  });
  ideaArchitectService.setProjectImplementationHandler(async context=>{
    const root=context.ideaProjectRoot||currentProjectRoot(),projectId=workflowStore.paths(root).projectId;
    const project=await ensureProjectRecordV2(await ensureProjectBootstrap(projectId));
    const packageRoot=path.resolve(String(context.packageRoot||"")),owner=await projectOwnerContextProvider(projectId),realPackage=await fs.realpath(packageRoot),allowedBases=[path.join(owner.canvasStoreRoot,"ia","published"),path.join(owner.canvasStoreRoot,"idea-architect","published"),path.join(root,"docs",".vsc","ia"),path.join(root,"docs","visual-structure-canvas","ideas")];
    const belongs=await Promise.all(allowedBases.map(async base=>{const realBase=await fs.realpath(base).catch(()=>null);if(!realBase)return false;const relative=path.relative(realBase,realPackage);return Boolean(relative&&!relative.startsWith("..")&&!path.isAbsolute(relative));}));
    if(!belongs.some(Boolean))throw Object.assign(new Error("Опубликованный пакет не принадлежит текущему проекту."),{code:"PROJECT_ACCEPTED_INPUT_SOURCE_MISMATCH"});
    const documentRoot=await projectDocumentRootProvider(projectId),expectedSource={packageId:context.packageId,ideaWorkspaceId:context.ideaWorkspaceId,technicalWorkspaceId:context.technicalWorkspaceId||null,planWorkspaceId:context.planWorkspaceId||null,canonicalDocument:context.canonicalDocument,canonicalHash:context.canonicalHash},verified=await readVerifiedPackage(packageRoot,{expectedSource}),compiled=compileAcceptedPackage(verified),effective=normalizeProjectSettings(project),firstStage=(()=>{try{return projectFirstStage({route:"PROJECT",settings:runSettingsSnapshot(effective,"PROJECT"),acceptedInputSet:{...compiled,implementationSessionId:context.implementationSessionId},bootstrapHistory:true});}catch{return null;}})(),routeSummary={acceptedTech:compiled.hasTech,availableAcceptedPlan:compiled.hasPlan,availableAcceptedVerificationPlan:compiled.hasVerificationPlan,acceptedPlan:compiled.hasPlan&&effective.planningMode==="reuseAccepted",acceptedVerificationPlan:compiled.hasVerificationPlan&&effective.verificationPlanMode==="reuseAccepted"&&effective.finalVerificationEnabled,firstStage,planningMode:effective.planningMode,executionMode:effective.executionMode,finalVerificationEnabled:effective.finalVerificationEnabled,enabledFinalChecks:[...effective.enabledFinalChecks],verificationPlanMode:effective.verificationPlanMode};
    if(context.previewOnly)return {preview:true,projectId,routeSummary,settings:{workflowProfile:effective.workflowProfile,planningMode:effective.planningMode,planDetail:effective.planDetail,executionMode:effective.executionMode,finalVerificationEnabled:effective.finalVerificationEnabled,enabledFinalChecks:[...effective.enabledFinalChecks],finalCheckScope:effective.finalCheckScope,finalCheckBehavior:effective.finalCheckBehavior,verificationPlanMode:effective.verificationPlanMode,verificationPlanExecutionMode:effective.verificationPlanExecutionMode,verificationParticipation:effective.verificationParticipation}};
    const createdAt=new Date().toISOString(),taskId=`implementation-${createHash("sha256").update(String(context.implementationSessionId)).digest("hex").slice(0,24)}`,title=String(context.title||"Внедрение принятой проработки"),existing=await projectCenterStore.readTask(projectId,taskId),attachmentStore=await projectTaskAttachments(projectId);
    let task=existing;
    if(!task){
      const documents=new IaImmutableDocumentRevisionStore({documentRoot,workspaceId:project.thinkerWorkspaceId}),draft=await documents.openEmptyCurrentTaskGeneration({taskId,generation:1,createdAt}),currentTask={schemaVersion:"CurrentTask.v1",title,instruction:"Внедрить принятые материалы Проработки идеи по выбранным пользователем настройкам проектного процесса.",expectedResult:"Принятый проект реализован и проверен в соответствии с настройками запуска.",materials:[],protect:["Сохранять исходную задачу и явно согласованные ограничения переданных документов"]};await documents.finalizeCurrentTaskGeneration({taskId,generation:1,body:currentTask});
      const tasks=await projectCenterStore.listTasks(projectId),waitingOrder=tasks.reduce((maximum,item)=>Math.max(maximum,Number(item.waitingOrder)||0),-1)+1;task={schemaVersion:"ProjectTaskRecord.v1",taskId,projectId,title,intent:"Внедрить проверенные материалы из Проработки идеи",currentTaskGeneration:1,currentTaskDraftRef:draft.reference,transferRevision:0,dialogContextId:`dialog-${randomUUID()}`,runIds:[],recordStatus:"ACTIVE",waitingOrder,accessMode:"READ_WRITE",createdAt,updatedAt:createdAt};await attachmentStore.prepare({projectId,taskId,generation:1,implementationSessionId:context.implementationSessionId,verified});await projectCenterStore.saveTask(task,{expectedTaskGeneration:0});
    }
    if(existing)await attachmentStore.prepare({projectId,taskId,generation:task.currentTaskGeneration,implementationSessionId:context.implementationSessionId,verified});
    setTimeout(()=>{if(!automationHeadless&&workspaceService?.snapshot?.().selectedProjectId===projectId&&mainWindow&&!mainWindow.isDestroyed()){mainWindow.show();mainWindow.focus();mainWindow.webContents.send("project:open-workspace",{projectId,taskId,channel:"advisor"});}},0);
    return {opened:true,prepared:true,projectId,taskId,runId:task.selectedRunId||null,routeSummary};
  });
  uiDesignService.implementation = {
    start: async ({context, state, store, handoffId, instruction}) => {
      await projectWorkflowReady;
      if (projectWorkflowClosing || !projectWorkflowStartupComplete) throw new Error("Штатное внедрение пока восстанавливается.");
      const projectId = context.projectId, project = await ensureProjectRecordV2(await ensureProjectBootstrap(projectId));
      const root = await projectRootProvider(projectId), taskId = `ui-${handoffId}`, createdAt = new Date().toISOString();
      let task = await projectCenterStore.readTask(projectId, taskId);
      if(task&&!task.selectedRunId){
        await (await projectRuntimeProvider(projectId)).recoverProjectTaskTransfer(taskId);
        task=await projectCenterStore.readTask(projectId,taskId);
      }
      const relativeRoot=`ui-design-input/${state.taskId}/${handoffId}`;
      // A native binding is authoritative even if today's designer draft has changed.
      // Replay must never rewrite files underneath its accepted snapshot.
      if(task?.selectedRunId)return {taskId,runId:task.selectedRunId,relativeRoot,projectId};
      const inputs=require("./ui-design/implementation");
      const existingPackage=await inputs.readPreparedImplementation({workingRoot:root,taskId:state.taskId,handoffId,projectId});
      const prepared=existingPackage||(!task?await inputs.prepareImplementation({store,state,workingRoot:root,handoffId,instruction}):null);
      if(task&&!prepared)throw Object.assign(new Error("Сохранённая передача требует native сверки исходного пакета; текущий draft её не заменяет."),{code:"UI_HANDOFF_PACKAGE_UNCONFIRMED"});
      if (!task) {
        const documents = new IaImmutableDocumentRevisionStore({documentRoot: await projectDocumentRootProvider(projectId), workspaceId: project.thinkerWorkspaceId});
        const draftReference=documents.currentTaskDraftReference(taskId,1);
        const existingDraft=await documents.revisionExists(draftReference)?await documents.readCurrentTaskGeneration({taskId,generation:1}):null;
        const serializeCurrent=body=>require("./project-workflow/strict-json-documents").serializeProjectDocument("CURRENT_TASK",body);
        if(existingDraft?.body&&serializeCurrent(existingDraft.body)!==serializeCurrent(prepared.currentTask))throw Object.assign(new Error("Native draft передачи уже содержит другой пакет."),{code:"UI_HANDOFF_PACKAGE_CONFLICT"});
        const draft=existingDraft?{reference:draftReference}:await documents.openEmptyCurrentTaskGeneration({taskId,generation:1,createdAt});
        if(!existingDraft?.body)await documents.finalizeCurrentTaskGeneration({taskId,generation:1,body:prepared.currentTask});
        const tasks = await projectCenterStore.listTasks(projectId), waitingOrder = tasks.reduce((maximum, item) => Math.max(maximum, Number(item.waitingOrder) || 0), -1) + 1;
        task = {schemaVersion: "ProjectTaskRecord.v1", taskId, projectId, title: prepared.currentTask.title, intent: prepared.currentTask.instruction, currentTaskGeneration: 1, currentTaskDraftRef: draft.reference, transferRevision: 0, dialogContextId: `dialog-${randomUUID()}`, runIds: [], recordStatus: "ACTIVE", waitingOrder, accessMode: "READ_WRITE", createdAt, updatedAt: createdAt};
        await projectCenterStore.saveTask(task, {expectedTaskGeneration: 0});
      }
      if (!task.selectedRunId) {
        if ((await store.read(state.taskId)).hold) throw new Error("Задача на ручной паузе.");
        const session = await projectCenterService.openSession(projectId);
        try {await projectCenterService.command(session.projectCenterSessionId, {type: "TRANSFER_TO_WORK", commandId: handoffId, projectCenterSessionId: session.projectCenterSessionId, projectId, projectTaskId: taskId, expectedTaskRevision: task.transferRevision, expectedRunRevision: null, payload: {route: "PROJECT"}});}
        finally {projectCenterService.closeSession(session.projectCenterSessionId);}
        task = await projectCenterStore.readTask(projectId, taskId);
      }
      return {taskId, runId: task.selectedRunId, relativeRoot: prepared.relativeRoot, projectId};
    },
    status: async (projectId, receipt) => projectCenterStore.readRunState(projectId, receipt.runId),
    answer: async (projectId, receipt, question, answer) => {
      return require('./ui-design/native-answer').answerNativeQuestion({store:projectCenterStore,conversation:projectConversationStore,center:projectCenterService,wake:id=>projectSchedulerService.tickProject(id),projectId,receipt,question,answer});
    },
    control: async (projectId, receipt, type) => {
      const task = await projectCenterStore.readTask(projectId, receipt.taskId), run = await projectCenterStore.readRunState(projectId, receipt.runId);
      if (!task || !run || ["COMPLETED", "STOPPED"].includes(run.status)) return;
      const session = await projectCenterService.openSession(projectId);
      try {await projectCenterService.command(session.projectCenterSessionId, {type, commandId: randomUUID(), projectCenterSessionId: session.projectCenterSessionId, projectId, projectTaskId: task.taskId, expectedTaskRevision: task.transferRevision, expectedRunRevision: run.stateRevision, payload: {runId: run.runId}});}
      finally {projectCenterService.closeSession(session.projectCenterSessionId);}
      if (type === "RESUME_RUN") await projectSchedulerService.tickProject(projectId);
    }
  };
  let recoveredWorkflowProjectIds=[];
  const startProjectWorkflowRecovery=async()=>{
    try{
      const pausedBeforeRecovery=await pauseProjectWorkflowRuns();
      for(const entry of pausedBeforeRecovery)if(entry.action==="PAUSE_FAILED")journal({level:"error",category:"project-workflow",action:"startup-pause-failed",message:"Не удалось удержать старую задачу до восстановления.",data:entry});
      const projectIds=liveWorkflowProjectIds();
      recoveredWorkflowProjectIds=projectIds;
      const recovery=await projectRecoveryService.recoverAll({startupPaused:true,projectIds});
      await projectCenterService.reconcileDeletions(projectIds);
      for(const entry of recovery)if(["RECOVERY_FAILED","RECOVERY_UNCONFIRMED","OBSERVED_ACTIVE"].includes(entry.action))journal({level:"warning",category:"project-workflow",action:"startup-recovery-unconfirmed",message:"Результат старой работы требует сверки; новый ход не запускается сам.",data:entry});
      await projectMapCoordinatorService.recoverPending({resumePending:false,projectIds});
      for(const projectId of projectIds)for(const run of await projectCenterStore.listRuns(projectId))if(run.status==="COMPLETED"&&run.stage==="COMPLETE")completedAtStartup.add(`${projectId}/${run.runId}`);
      const paused=await pauseProjectWorkflowRuns();
      for(const entry of paused)if(entry.action==="PAUSE_FAILED")journal({level:"error",category:"project-workflow",action:"startup-pause-failed",message:"Не удалось приостановить старую задачу.",data:entry});
      if(projectWorkflowClosing||appIsQuitting)return;
      projectWorkflowStartupComplete=true;
    }catch(error){journal({level:"error",category:"project-workflow",action:"startup-recovery-failed",message:"Не удалось восстановить проектные WorkItem.",data:{error:String(error?.message||error)}});}
  };
  const openProjectWorkflowAfterQueue=async()=>{
    if(projectWorkflowClosing||appIsQuitting||!projectWorkflowStartupComplete)return;
    projectSchedulerService.openAfterStartup();
    for(const projectId of recoveredWorkflowProjectIds)scheduleIdeaPlanRecovery(projectId,ideaArchitectService);
    projectSupervisorTimer=setInterval(()=>superviseProjectWork().catch(()=>{}),5000);projectSupervisorTimer.unref?.();
    await superviseProjectWork();
  };
  projectWorkflowReady=Promise.resolve();
  codexChatService.setImplementationThreadCreatedHandler((context,threadId)=>ideaArchitectService.linkImplementationChat(context,threadId));
  registerIdeaArchitectIpc({
    ipcMain,
    service: ideaArchitectService,
    sendEvent:(channel,payload)=>{for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send(channel,payload);},
    workflowStore,
    getProjectRoot: currentProjectRoot,
    chooseFoundationFiles: async () => {
      const text=readNativeDialog();
      const result = await dialog.showOpenDialog({
        title:text('ideaFoundation'),
        properties:["openFile","multiSelections"],
        filters:[
          {name:text('supportedMaterials'),extensions:["png","jpg","jpeg","webp","txt","md","markdown","json","jsonl","csv","yaml","yml","xml","js","cjs","mjs","ts","tsx","jsx","html","css","scss","py","java","cs","cpp","h","go","rs","php","sql","sh","ps1","bat","kt","kts","pdf","docx","xlsx","ods","zip"]},
          {name:text('allFiles'),extensions:["*"]}
        ]
      });
      return result.canceled ? [] : result.filePaths;
    }
  });
  let exchangeAutomationImportPaths=[];
  if(process.env.VSC_UI_AUTOMATION==="1"&&process.env.VSC_TEST_IDEA_EXCHANGE_IMPORT_PATHS){try{const parsed=JSON.parse(process.env.VSC_TEST_IDEA_EXCHANGE_IMPORT_PATHS);if(Array.isArray(parsed))exchangeAutomationImportPaths=parsed.map(value=>path.resolve(String(value)));}catch(_){exchangeAutomationImportPaths=[];}}
  let exchangeAutomationExportPaths=[];
  if(process.env.VSC_UI_AUTOMATION==="1"&&process.env.VSC_TEST_IDEA_EXCHANGE_EXPORT_PATHS){try{const parsed=JSON.parse(process.env.VSC_TEST_IDEA_EXCHANGE_EXPORT_PATHS);if(Array.isArray(parsed))exchangeAutomationExportPaths=parsed.map(value=>path.resolve(String(value)));}catch(_){exchangeAutomationExportPaths=[];}}
  const runExchangeModelTurn=(projectRoot,signal,operation)=>{
    const projectId=workflowStore.paths(projectRoot).projectId,runtime=projectRuntimeRegistry.get(projectId,{allowClosing:true}),admitted=modelAdmissionContext.getStore(),ownerId=admitted?.projectId===projectId&&admitted.ownerType==="auxiliary"?admitted.ownerId:`exchange:${randomUUID()}`;
    return runToolModelTurn({projectId,ownerType:"auxiliary",ownerId,signal,fallbackClaims:[{resourceRoot:runtime.sourceRoot,domain:"source",namespace:"project-baseline",mode:"read",confidence:"exact"},{resourceRoot:runtime.canvasStoreRoot,domain:"documents",namespace:"idea-exchange",mode:"write",confidence:"exact"}]},operation);
  };
  const ideaExchangeService = new ExchangeService({
    getInstructionLocale:()=>localeService.snapshot().locale,
    workflowStore,
    projectContextService:{getContext:()=>({...projectContextService.getContext(),currentProjectDirectory:currentProjectRoot()})},
    ideaArchitectService,
    copyExportFileToClipboard:copyFileToSystemClipboard,
    revealExportFileInFolder:async filePath=>{if(process.env.VSC_UI_AUTOMATION!=="1")shell.showItemInFolder(filePath);},
    automaticExportDestination:async()=>{
      if(process.env.VSC_UI_AUTOMATION==="1"&&exchangeAutomationExportPaths.length){const filePath=exchangeAutomationExportPaths.shift(),expectedTargetState=await captureTargetState(filePath);return {filePath,expectedTargetState,overwriteConfirmed:expectedTargetState.kind==="file"};}
      return null;
    },
    chooseSnapshotAdditions:async({kind,projectRoot})=>{
      const folder=kind==="folder";
      const result=await dialog.showOpenDialog(mainWindow,{title:readNativeDialog()(folder?'snapshotAddFolder':'snapshotAddFiles'),defaultPath:projectRoot,properties:folder?["openDirectory"]:["openFile","multiSelections"]});
      return result.canceled?[]:result.filePaths;
    },
    snapshotAssemblyBuilder: async ({instructionSet=null,mode,projectRoot,stagingRoot,filesDirectory="FILES",attempt,validationIssues,modelId,reasoningEffort,signal}) => {
      const instructionText=require("./idea-architect/exchange/instruction-parts").render(instructionSet);
      const catalog=modelCatalogService.getState();
      const modeInstruction=mode==="deep"
        ? [
            instructionText("instruction001"),
            instructionText("instruction002"),
            instructionText("instruction003")
          ].join(" ")
        : [
            instructionText("instruction004"),
            instructionText("instruction005"),
            instructionText("instruction006"),
            instructionText("instruction007")
          ].join(" ");
      const repair=attempt>1
        ? instructionText("instruction008",{p0:(attempt),p1:((validationIssues||[]).map(item=>`- ${item.code}: ${item.message}${item.details&&Object.keys(item.details).length?instructionText("instruction009",{p0:(JSON.stringify(item.details))}):""}`).join("\n"))})
        : instructionText("instruction010");
      const prompt=[
        instructionText("instruction011"),
        modeInstruction,
        instructionText("instruction012",{p0:(projectRoot)}),
        instructionText("instruction013",{p0:(stagingRoot)}),
        repair,
        [
          instructionText("instruction014"),
          instructionText("instruction015",{p0:(filesDirectory)}),
          instructionText("instruction016"),
          instructionText("instruction017"),
          `LLM_RESULT.json — JSON {"status":"complete","mode":"${mode}","summary":"...","files":[{"source":"relative/path","destination":"relative/path","reason":"..."}],"security_reviews":[{"path":"relative/path","decision":"include|exclude","reason":"..."}],"warnings":[]}.`,
          instructionText("instruction018",{p0:(filesDirectory)})
        ].join("\n"),
        [
          instructionText("instruction019"),
          instructionText("instruction020"),
          instructionText("instruction021"),
          instructionText("instruction022"),
          instructionText("instruction023"),
          instructionText("instruction024"),
          instructionText("instruction025"),
          instructionText("instruction026",{p0:(filesDirectory)}),
          instructionText("instruction027")
        ].join("\n"),
        instructionText("instruction028")
      ].join("\n\n");
      const state=await runExchangeModelTurn(projectRoot,signal,()=>codexChatService.sendTaskMessage({text:prompt},{instructionScope:"role-isolated",
        ownerKind:"auxiliary",role:"snapshot-assembler",userRulesLocale:instructionText.locale,
        modelId:modelId||catalog.selectedModelId,
        reasoningEffort:reasoningEffort||catalog.selectedReasoningEffort,
        permissionScope:"projectSnapshot",
        projectRoot,
        workingDirectory:stagingRoot,
        turnTimeoutMs:CODEX_CONFIG.taskTurnTimeoutMs,
        outputSchema:SNAPSHOT_ASSEMBLY_OUTPUT_SCHEMA,
        signal
      }));
      const last=[...(state?.messages||[])].reverse().find(item=>item.role==="assistant"&&!item.streaming);
      if(!String(last?.text||"").trim())throw Object.assign(new Error(instructionText("instruction029")),{code:"snapshot_status_empty"});
      const parsed=parseJsonFromModel(last.text);
      return {status:parsed.status,summary:parsed.summary,model:state.modelId||null,reasoningEffort:state.reasoningEffort||null,usage:state.usage||null,attempt};
    },
    snapshotAssemblyReviewer: async ({instructionSet=null,mode,projectRoot,stagingRoot,filesDirectory="FILES",attempt,validationIssues,initialValidation,modelId,reasoningEffort,signal}) => {
      const instructionText=require("./idea-architect/exchange/instruction-parts").render(instructionSet);
      const catalog=modelCatalogService.getState();
      const modeInstruction=mode==="deep"
        ? [
            instructionText("instruction030"),
            instructionText("instruction031"),
            instructionText("instruction032")
          ].join(" ")
        : [
            instructionText("instruction033"),
            instructionText("instruction034"),
            instructionText("instruction035")
          ].join(" ");
      const correction=attempt>1
        ? instructionText("instruction036",{p0:((validationIssues||[]).map(item=>`- ${item.code}: ${item.message}${item.details&&Object.keys(item.details).length?instructionText("instruction037",{p0:(JSON.stringify(item.details))}):""}`).join("\n"))})
        : instructionText("instruction038");
      const prompt=[
        instructionText("instruction039"),
        modeInstruction,
        instructionText("instruction040",{p0:(projectRoot)}),
        instructionText("instruction041",{p0:(stagingRoot)}),
        instructionText("instruction042",{p0:(Number(initialValidation?.totals?.file_count||0)),p1:(Number(initialValidation?.totals?.total_bytes||0))}),
        correction,
        instructionText("instruction018",{p0:filesDirectory}),
        `LLM_RESULT.json — JSON {"status":"complete","mode":"${mode}","summary":"...","files":[{"source":"relative/path","destination":"relative/path","reason":"..."}],"security_reviews":[{"path":"relative/path","decision":"include|exclude","reason":"..."}],"warnings":[]}.`,
        [
          instructionText("instruction043"),
          instructionText("instruction044",{p0:(filesDirectory)}),
          instructionText("instruction045",{p0:(filesDirectory),p1:(filesDirectory)}),
          instructionText("instruction046",{p0:(filesDirectory)}),
          instructionText("instruction047"),
          instructionText("instruction048",{p0:(filesDirectory)})
        ].join("\n"),
        [
          instructionText("instruction049"),
          instructionText("instruction050"),
          instructionText("instruction051"),
          instructionText("instruction052"),
          instructionText("instruction053")
        ].join("\n"),
        instructionText("instruction054")
      ].join("\n\n");
      const state=await runExchangeModelTurn(projectRoot,signal,()=>codexChatService.sendTaskMessage({text:prompt},{instructionScope:"role-isolated",
        ownerKind:"auxiliary",role:"snapshot-reviewer",userRulesLocale:instructionText.locale,
        modelId:modelId||catalog.selectedModelId,
        reasoningEffort:reasoningEffort||catalog.selectedReasoningEffort,
        permissionScope:"projectSnapshot",
        projectRoot,
        workingDirectory:stagingRoot,
        turnTimeoutMs:CODEX_CONFIG.taskTurnTimeoutMs,
        outputSchema:SNAPSHOT_REVIEW_OUTPUT_SCHEMA,
        signal
      }));
      const last=[...(state?.messages||[])].reverse().find(item=>item.role==="assistant"&&!item.streaming);
      if(!String(last?.text||"").trim())throw Object.assign(new Error(instructionText("instruction055")),{code:"snapshot_review_status_empty"});
      const parsed=parseJsonFromModel(last.text);
      return {status:parsed.status,verdict:parsed.verdict,summary:parsed.summary,changes:parsed.changes,remainingGaps:Array.isArray(parsed.remaining_gaps)?parsed.remaining_gaps:[],model:state.modelId||null,reasoningEffort:state.reasoningEffort||null,usage:state.usage||null,attempt};
    },
    mergeBuilder:async ({input,signal,instructionSet=null})=>{
      const catalog=modelCatalogService.getState();
      const mergePrompt=buildMergePrompt(input,instructionSet);
      const projectRoot=currentProjectRoot();
      const controlPlaneRoot=workflowStore.paths(projectRoot).store;
      const state=await runExchangeModelTurn(projectRoot,signal,()=>codexChatService.sendTaskMessage({text:mergePrompt},{instructionScope:"role-isolated",ownerKind:"auxiliary",role:"merge-builder",userRulesLocale:instructionSet?.locale||"ru",modelId:catalog.selectedModelId,reasoningEffort:catalog.selectedReasoningEffort,accessMode:"none",projectRoot,controlPlaneRoot,workingDirectory:controlPlaneRoot,turnTimeoutMs:CODEX_CONFIG.taskTurnTimeoutMs,outputSchema:MERGE_CANDIDATE_OUTPUT_SCHEMA,signal}));
      const last=[...(state?.messages||[])].reverse().find(item=>item.role==="assistant"&&!item.streaming);return parseJsonFromModel(last?.text||"");
    },
    mergeContextLimitProvider:()=>{const catalog=modelCatalogService.getState(),model=(catalog.models||[]).find(item=>item.id===catalog.selectedModelId);return Number(model?.contextWindowTokens||0)||114688;},
    chooseExportDestination: async ({suggestedName}) => {
      const safeName = String(suggestedName || "idea-package.zip").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").slice(0, 180);
      const text=readNativeDialog();
      const result = await dialog.showSaveDialog(mainWindow, {
        title:text('exchangeSaveCopy'),
        defaultPath:safeName.endsWith(".zip") ? safeName : safeName + ".zip",
        filters:[{name:text('zipArchive'),extensions:["zip"]}],
        properties:["showOverwriteConfirmation"]
      });
      if (result.canceled || !result.filePath) return {cancelled:true};
      const expectedTargetState = await captureTargetState(result.filePath);
      return {
        cancelled:false,
        filePath:result.filePath,
        expectedTargetState,
        overwriteConfirmed:expectedTargetState.kind === "file"
      };
    },
    chooseImportArchive: async () => {
      if(process.env.VSC_UI_AUTOMATION==="1"&&exchangeAutomationImportPaths.length)return {cancelled:false,filePath:exchangeAutomationImportPaths.shift()};
      const text=readNativeDialog();
      const result = await dialog.showOpenDialog(mainWindow, {
        title:text('exchangeImport'),
        properties:["openFile"],
        filters:[{name:text('zipArchive'),extensions:["zip"]}]
      });
      return result.canceled || !result.filePaths?.[0] ? {cancelled:true} : {cancelled:false,filePath:result.filePaths[0]};
    }
  });
  registerIdeaExchangeIpc({ipcMain,service:ideaExchangeService});
  const workflowHumanCheck = new WorkflowHumanCheck({plan: workflowPlan});
  workflowProjection = new WorkflowProjection({store: workflowStore, plan: workflowPlan, operationProjection:operationProjectionService});
  workflowOrchestrator = new WorkflowOrchestrator({
    store: workflowStore,
    plan: workflowPlan,
    humanCheck: workflowHumanCheck,
    chatService: codexChatService,
    managedAccessService,
    runTurn: async (options, invoke) => {
      const projectId=workflowStore.paths(options.projectRoot).projectId,runtime=projectRuntimeRegistry.get(projectId,{allowClosing:true}),taskId=String(options.taskId||""),current=await workflowStore.getTaskReadonly(runtime.sourceRoot,taskId);
      require('./multi-project/errors').invariant(current?.state&&current.task.projectId===projectId&&current.task.selectedRunId===options.runId&&current.state.runId===options.runId,'TARGET_MISMATCH','Managed turn belongs to a different native run.');
      const fingerprint=require('./continuous-workflow/runtime-contract').managedRunAdmissionFingerprint({projectId,sourceRoot:runtime.sourceRoot,taskId,runId:options.runId});
      if(current.state.nativeControls)await workflowStore.assertNativeControlStopsReadonly(runtime.sourceRoot,taskId);
      const result=await runToolModelTurn({projectId,ownerType:'smart-memory',ownerId:taskId,turnOwnerId:`smart-memory-turn:${taskId}:${options.runId}:${randomUUID()}`,commandFingerprint:fingerprint,confirmNativeEffect:turn=>confirmNativeModelCompletion({...turn,ownerType:'smart-memory-turn'})},invoke);
      if(result?.executionConfirmation?.state==='unconfirmed')throw Object.assign(new Error('Managed native turn process outcome is not confirmed.'),{code:'NATIVE_STOP_UNCONFIRMED',nativeEffectUnknown:true,nativeThreadId:result.threadId||null,nativeTurnId:result.turnId||null});
      return result;
    },
    onChanged: notifyTasksChanged
  });
  const nativeWorkflowDispatch=workflowOrchestrator.dispatch.bind(workflowOrchestrator),workflowDispatchAdmissions=new Map(),workflowDispatchSupersessions=new Map(),workflowDispatchParentHeartbeats=new Map();
  workflowOrchestrator.dispatch=(projectRoot,taskId,options={})=>{
    const key=workflowOrchestrator.runKey(projectRoot,taskId),admitted=workflowDispatchAdmissions.get(key);
    if(admitted){
      if(!options?.supersede)return admitted;
      if(workflowDispatchSupersessions.has(key))return workflowDispatchSupersessions.get(key);
      const queued=admitted.catch(()=>null).then(()=>workflowOrchestrator.dispatch(projectRoot,taskId)).finally(()=>{if(workflowDispatchSupersessions.get(key)===queued)workflowDispatchSupersessions.delete(key);});
      workflowDispatchSupersessions.set(key,queued);return queued;
    }
    const runtimeSnapshot=projectRuntimeRegistry.snapshot().find(item=>path.resolve(item.sourceRoot).toLowerCase()===path.resolve(projectRoot).toLowerCase());
    if(!runtimeSnapshot)return Promise.reject(Object.assign(new Error('Managed native project is not open.'),{code:'TARGET_MISMATCH'}));
    const operation=(async()=>{
      const runtime=projectRuntimeRegistry.get(runtimeSnapshot.projectId,{epoch:runtimeSnapshot.contextEpoch}),current=await workflowStore.getTaskReadonly(runtime.sourceRoot,String(taskId));
      if(!current?.state||!require('./continuous-workflow/smart-memory-domain').isActivePhase(current.state.phase))return current?.task||null;
      const runId=current.state.runId,root=require('./multi-project/model-source-permissions').physicalPath(runtime.sourceRoot),fingerprint=require('./continuous-workflow/runtime-contract').managedRunAdmissionFingerprint({projectId:runtime.projectId,sourceRoot:runtime.sourceRoot,taskId:String(taskId),runId});
      const pending=executionAdmissionBroker.snapshot().requests.filter(item=>item.projectId===runtime.projectId&&item.ownerType==='smart-memory'&&item.ownerId===String(taskId)&&(['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(item.status)||item.lease));
      require('./multi-project/errors').invariant(pending.length<=1&&pending.every(item=>item.commandFingerprint===fingerprint&&item.requiresModel===false),'NATIVE_STOP_UNCONFIRMED','A different or legacy Managed full owner still holds this task.');
      let lease;
      if(pending.length){
        const owner=pending[0];require('./multi-project/errors').invariant(owner.lease?.leaseId,'NATIVE_STOP_UNCONFIRMED','Managed parent admission is still pending.');
        const resource=resourceCoordinator.snapshot().leases.find(item=>item.leaseId===owner.lease.resourceLease?.leaseId);
        if(owner.status==='running'&&owner.accountGeneration===Number(accountGenerationBarrier?.generation?.()??0)&&resource&&!resource.requiresReconciliation&&resource.expiresAt>Date.now())lease=executionAdmissionBroker.validateLease(owner.lease.leaseId,{projectId:runtime.projectId,ownerType:'smart-memory',ownerId:String(taskId)});
        else{
          const captured=executionAdmissionBroker.scopeStopTargetsReadonly({projectIds:[runtime.projectId],ownerTypes:['smart-memory']}),target=captured.targets.find(item=>item.reference.requestId===owner.requestId);
          require('./multi-project/errors').invariant(captured.coverage?.complete&&target,'NATIVE_STOP_UNCONFIRMED','Managed parent recovery target is unavailable.');
          ({lease}=await executionAdmissionBroker.recoverManagedResourceParentExact(target,{confirmOwner:async selected=>{
            const latest=await workflowStore.getTaskReadonly(runtime.sourceRoot,String(taskId)),context=projectRuntimeRegistry.get(runtime.projectId,{epoch:runtime.contextEpoch});
            require('./multi-project/errors').invariant(latest?.state&&latest.task.projectId===runtime.projectId&&latest.task.selectedRunId===runId&&latest.state.runId===runId&&!latest.state.activeTurnId&&!workflowOrchestrator.running.has(key)&&require('./multi-project/model-source-permissions').physicalPath(context.sourceRoot)===root,'NATIVE_STOP_UNCONFIRMED','Managed run is not quiescent for resource recovery.');
            return {targetId:selected.id,ownerQuiescent:true,effectActive:false,unknown:false,evidenceHash:'sha256:'+require('node:crypto').createHash('sha256').update(JSON.stringify([fingerprint,latest.state.revision,latest.state.dispatchGeneration,selected.id])).digest('hex')};
          }}));
        }
      }else{
        const claims=current.task.accessMode==='fullAccess'?[{namespace:'system-wide',domain:'source',mode:'write',confidence:'exact'}]:[{resourceRoot:root,namespace:'project-baseline',domain:'source',mode:'write',confidence:'exact'}];
        lease=await executionAdmissionBroker.acquire({projectId:runtime.projectId,ownerType:'smart-memory',ownerId:String(taskId),class:'background',requiresModel:false,idempotencyKey:`smart-memory-dispatch:${taskId}:${runId}:${randomUUID()}`,commandFingerprint:fingerprint,accountGeneration:Number(accountGenerationBarrier?.generation?.()??0),resourceClaims:claims});
      }
      executionAdmissionBroker.validateLease(lease.leaseId,{projectId:runtime.projectId,ownerType:'smart-memory',ownerId:String(taskId)});
      runtime.activeExecutions.set(String(taskId),Object.freeze({ownerType:'smart-memory',ownerId:String(taskId),taskId:String(taskId),runId,admissionLeaseId:lease.leaseId}));
      let heartbeat=workflowDispatchParentHeartbeats.get(key);
      if(heartbeat?.leaseId!==lease.leaseId){
        if(heartbeat)clearInterval(heartbeat.timer);
        heartbeat={leaseId:lease.leaseId,timer:setInterval(()=>executionAdmissionBroker.heartbeat(lease.leaseId).catch(error=>{if(['ADMISSION_NOT_RUNNING','RESOURCE_RECONCILIATION_REQUIRED'].includes(error.code)){const current=workflowDispatchParentHeartbeats.get(key);if(current?.leaseId===lease.leaseId){clearInterval(current.timer);workflowDispatchParentHeartbeats.delete(key);}}}),10000)};heartbeat.timer.unref?.();workflowDispatchParentHeartbeats.set(key,heartbeat);
      }
      try{return await projectCommandContext.run(runtime,()=>nativeWorkflowDispatch(projectRoot,taskId,options));}
      finally{
        const latest=await workflowStore.getTaskReadonly(runtime.sourceRoot,String(taskId)),children=executionAdmissionBroker.snapshot().requests.filter(item=>item.resourceParent?.leaseId===lease.resourceLease?.leaseId&&(['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(item.status)||item.lease));
        if(latest?.state&&latest.state.runId===runId&&['completed','closed'].includes(latest.state.phase)&&children.length===0){
          const result=await executionAdmissionBroker.release(lease.leaseId,{outcome:latest.state.phase==='closed'?'stopped':'completed'});
          if(result.released){const current=workflowDispatchParentHeartbeats.get(key);if(current?.leaseId===lease.leaseId){clearInterval(current.timer);workflowDispatchParentHeartbeats.delete(key);}if(runtime.activeExecutions.get(String(taskId))?.admissionLeaseId===lease.leaseId)runtime.activeExecutions.delete(String(taskId));}
        }
      }
    })().finally(()=>{if(workflowDispatchAdmissions.get(key)===operation)workflowDispatchAdmissions.delete(key);});
    workflowDispatchAdmissions.set(key,operation);return operation;
  };
  const observeWorkflowTurns=()=>{const root=projectContextService?.getContext().currentProjectDirectory;if(root)workflowOrchestrator?.observeActiveTurns(root).catch(error=>journal({level:"warn",category:"workflow",action:"turn-observation-failed",message:"Не удалось сверить статус рабочего хода.",data:{error:String(error?.message||error)}}));};
  setImmediate(observeWorkflowTurns);
  const workflowObservationTimer=setInterval(observeWorkflowTurns,60000);workflowObservationTimer.unref?.();
  controlCenterService = new ControlCenterControlPlane({
    store: workflowStore,
    projection: workflowProjection,
    projectIdForRoot: root => workflowStore.paths(root).projectId,
    commandGateway: async (root, request={}) => {
      const taskId=String(request.taskId||"");
      const type=String(request.type||request.action||"");
      switch(type){
        case "select-current": return workflowOrchestrator.selectCurrent(root,taskId);
        case "open-task-chat": return openManagedTaskConversation(root,taskId);
        case "start": return workflowOrchestrator.startLifecycle(root,taskId);
        case "continue": return workflowOrchestrator.continue(root,taskId);
        case "pause-after-turn": return workflowOrchestrator.setPauseAfterCurrentTurn(root,taskId,request.enabled!==false);
        case "interrupt": return workflowOrchestrator.interrupt(root,taskId);
        case "restart": return taskConversationService.requestRestart(root,taskId,{expectedRunRevision:request.expectedRunRevision,source:"control-center"});
        case "resolve-restart": return taskConversationService.resolveRestart(root,taskId,String(request.intentId||""),Boolean(request.confirmed));
        case "close": return closeManagedTaskFromMain(root,taskId);
        case "human-check": return workflowOrchestrator.resolveHumanCheck(root,taskId,request.action);
        case "human-comment": return workflowOrchestrator.commentOnHumanCheck(root,taskId,String(request.comment||""));
        case "update-step": return workflowOrchestrator.updateFutureStep(root,taskId,request.stepNumber,request.text);
        case "update-route": return workflowOrchestrator.updateFutureRoute(root,taskId,request.routeId,request.route||{});
        case "select-step": return workflowOrchestrator.selectStep(root,taskId,request.stepId);
        case "verify-scope": return workflowOrchestrator.verifyScope(root,taskId,request.payload||{});
        case "reanalyze": return taskConversationService.executeIntent(root,taskId,{action:"reanalyze",payload:{}});
        default: throw Object.assign(new Error(`Unknown Control Center command: ${type}`),{code:"UNKNOWN_CENTER_COMMAND"});
      }
    }
  });
  controlCenterService.on("changed", change => {
    for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send("control-center:changed",change);
  });
  const openRuntimeRoots=()=>projectRuntimeRegistry.snapshot().map(item=>item.sourceRoot);
  accountSwitchService=new AccountSwitchService({
    connectionService:codexConnectionService,processManager:codexProcessManager,usageStatisticsService,chatService:codexChatService,
    enabled:false,forceDisabled:process.env.VSC_DISABLE_ACCOUNT_SWITCH==="1",settingsPath:path.join(app.getPath("userData"),"account-switch-settings.json"),launcherPath:findCanvasLauncher(canvasStorage.canvasRoot),
    appData:automationMode?app.getPath("userData"):process.env.APPDATA,
    processInspector:automationMode?async()=>[]:null,
    workExpected:async()=>executionAdmissionBroker.snapshot().requests.some(item=>item.status==="running")
  });
  accountSwitchService.on("changed",state=>{for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send("account-switch:changed",state);});
  accountSwitchService.on("rotation-event",event=>journal({level:event.event==="attempt-failed"?"warn":"important",category:"codex",action:`app-server-rotation-${String(event.event||event.phase||"event").toLowerCase()}`,message:event.event==="attempt-failed"?"Попытка запуска Codex App Server не удалась.":`Ротация Codex App Server: ${event.phase}.`,data:{txId:event.txId||null,phase:event.phase||null,generation:event.targetGeneration||null,oldPid:event.oldPid||null,newPid:event.newPid||null,attempt:event.attempt||null,error:event.error||null}}));
  accountSwitchService.on("rotation-error",event=>journal({level:"error",category:"codex",action:"app-server-rotation-failed",message:"Не удалось завершить ротацию Codex App Server.",data:{txId:event.txId||null,phase:event.phase||null,generation:event.targetGeneration||null,oldPid:event.oldPid||null,newPid:event.newPid||null,error:event.error||null}}));
  accountSwitchService.on("account-switched",event=>{managedSessions.clear();journal({level:"important",category:"codex",action:"account-switched",message:`Codex переключён на ${event.account?.label||event.account?.email||"другой аккаунт"}.`,data:{txId:event.txId||null,generation:event.generation,oldPid:event.oldPid||null,newPid:event.newPid||null}});});
  const runtimeForAccountContinuation=projectId=>projectRuntimeRegistry.get(projectId,{allowClosing:true});
  const accountContinuationCoordinator=new AccountContinuationCoordinator({admission:executionAdmissionBroker,handlers:{
    "project-check":{
      checkpoint:async request=>{const runtime=runtimeForAccountContinuation(request.projectId);return projectCheckSessionService.checkpointForAccountSwitch(runtime.sourceRoot,request.ownerId,{transactionId:request.transactionId}).catch(error=>error?.code==="PROJECT_CHECK_SESSION_NOT_FOUND"?{resumable:false}:Promise.reject(error));},
      resume:async({continuation,transactionId})=>projectCheckSessionService.resumeAfterAccountSwitch(continuation.root,continuation.sessionId,{transactionId})
    },
    "experimental-testing":{
      checkpoint:async request=>{const runtime=runtimeForAccountContinuation(request.projectId),taskId=String(request.ownerId).startsWith("preparation:")?null:request.ownerId,primary=await experimentalTestingService.checkpointForAccountSwitch({projectId:request.projectId,sourceRoot:runtime.sourceRoot,taskId});return primary;},
      resume:async({continuation})=>experimentalTestingService.resumeAfterAccountSwitch(continuation)
    },
    "project-cleanup":{
      checkpoint:request=>projectCleanupService.checkpointForAccountSwitch({projectId:request.projectId,sessionId:request.ownerId}).catch(error=>error?.code==="CLEANUP_SESSION_NOT_FOUND"?{resumable:false}:Promise.reject(error)),
      resume:async({continuation})=>projectCleanupService.resumeAfterAccountSwitch(continuation)
    },
    "project-logging":{
      checkpoint:request=>projectLoggingService.checkpointForAccountSwitch({projectId:request.projectId,operationId:request.ownerId}).catch(error=>error?.code==="LOGGING_OPERATION_NOT_FOUND"?{resumable:false}:Promise.reject(error)),
      resume:async({continuation})=>projectLoggingService.resumeAfterAccountSwitch(continuation)
    },
    "project-autotests":{
      checkpoint:async request=>{const runtime=runtimeForAccountContinuation(request.projectId),context={projectId:String(request.projectId),sourceRoot:runtime.sourceRoot,codeRoot:runtime.workingRoot||runtime.sourceRoot,canvasStoreRoot:runtime.canvasStoreRoot,contextEpoch:runtime.contextEpoch};return projectAutotestsService.checkpointForAccountSwitch(context,{runId:request.ownerId}).catch(error=>error?.code==="AUTOTEST_RUN_NOT_FOUND"?{resumable:false}:Promise.reject(error));},
      resume:async({continuation})=>{const runtime=runtimeForAccountContinuation(continuation.projectId),context={projectId:String(continuation.projectId),sourceRoot:runtime.sourceRoot,codeRoot:runtime.workingRoot||runtime.sourceRoot,canvasStoreRoot:runtime.canvasStoreRoot,contextEpoch:runtime.contextEpoch};return projectAutotestsService.resumeAfterAccountSwitch(context,{runId:continuation.runId});}
    }
  }});
  const accountContinuationTypes=["project-check","experimental-testing","project-cleanup","project-logging","project-autotests"];
  let accountInterruptedProjectWork=[];
  const accountContinuationAdapters={"project-dispatch-fence":{
    prepareForAccountSwitch:async()=>{
      accountInterruptedProjectWork=projectSchedulerService.pauseForAccountSwitch().running;
      return {status:"checkpointed",safeContinuation:false};
    }
  },...Object.fromEntries(accountContinuationTypes.map(type=>[type,accountContinuationCoordinator.adapter(type)]))};
  // Feature owners save their pending operation BEFORE interrupting it.
  // Only then interrupt remaining dialogue/project turns on the shared server.
  accountContinuationAdapters["ui-design"]={prepareForAccountSwitch:()=>uiDesignService.suspendForAccountSwitch(),resumeAfterAccountSwitch:()=>uiDesignService.resumeAfterAccountSwitch()};
  // Restore UI-design owners for every open project, including unselected tabs.
  // Registration admits saved work asynchronously and preserves explicit task holds.
  for(const runtime of projectRuntimeRegistry.snapshot())uiDesignService.registerProject(runtime);
  projectRuntimeRegistry.on("opened",runtime=>uiDesignService.registerProject(runtime));
  accountContinuationAdapters["active-turn-interruption"]={
    prepareForAccountSwitch:async()=>{
      const result=await codexChatService.interruptForAccountSwitch();
      await reconcileUnknownModelTurns();
      return {status:"checkpointed",safeContinuation:false,...result};
    }
  };
  async function reconcileStoppedModelTurn(request,{assertCurrent=null,resolveContextReadonly=null}={}){
    if(assertCurrent)await assertCurrent();
    const identity=value=>JSON.stringify([value.requestId,value.projectId,value.ownerType,value.ownerId,value.idempotencyKey,value.accountGeneration,value.commandFingerprint,value.lease?.leaseId,value.resourceParent,value.resourceClaims,value.nativeEffect?.threadId,value.nativeEffect?.turnId]);
    const current=executionAdmissionBroker.snapshot().requests.find(value=>value.requestId===request.requestId);
    if(!current||current.status!=='unconfirmed')return [];
    require('./multi-project/errors').invariant(identity(current)===identity(request)&&current.nativeEffect?.threadId&&current.nativeEffect?.turnId,'NATIVE_STOP_UNCONFIRMED','Saved model admission changed before process proof.');
    const resolveContext=()=>resolveContextReadonly?resolveContextReadonly(current):projectCatalogService.resolveReadonly(current.projectId);
    const context=await resolveContext(),contextIdentity=value=>JSON.stringify([value.projectId,value.projectUuid,value.sourceRoot,value.workingRoot,value.canvasStoreRoot,value.canonicalStoreRoot,value.namespace]),captured=contextIdentity(context);
    const validateReceipt=async()=>{
      if(assertCurrent)await assertCurrent();
      const project=await resolveContext(),next=executionAdmissionBroker.snapshot().requests.find(value=>value.requestId===request.requestId);
      require('./multi-project/errors').invariant(next?.status==='unconfirmed'&&identity(next)===identity(current)&&contextIdentity(project)===captured,'NATIVE_STOP_UNCONFIRMED','Native model admission or project root changed during process proof.');
    };
    await validateReceipt();
    const proof=await codexChatService.inspectAdmittedTurnProcesses({projectRoot:context.sourceRoot,request:current,checkpoint:current.nativeEffect,stop:true,terminalOnly:true,validateReceipt});
    if(!['completed','interrupted','failed'].includes(proof.nativeStatus))return [];
    require('./multi-project/errors').invariant(proof.effectStopped&&!proof.effectActive&&!proof.unknown,'NATIVE_STOP_UNCONFIRMED','Server terminal cannot release an admitted owner with unknown processes.');
    await validateReceipt();
    return executionAdmissionBroker.reconcileNativeTurn({projectId:current.projectId,ownerType:current.ownerType,ownerId:current.ownerId,commandId:current.idempotencyKey,threadId:current.nativeEffect.threadId,turnId:current.nativeEffect.turnId,status:proof.nativeStatus});
  }
  let unknownTurnReconciliation=null;
  async function reconcileUnknownModelTurns(){
    if(unknownTurnReconciliation)return unknownTurnReconciliation;
    unknownTurnReconciliation=(async()=>{
      const unknown=executionAdmissionBroker.snapshot().requests.filter(item=>item.status==="unconfirmed"&&item.nativeEffect?.threadId&&item.nativeEffect?.turnId).slice(0,8);
      for(const request of unknown){
        try{
          await reconcileStoppedModelTurn(request);
        }catch(error){journal({level:"warn",category:"codex",action:"admission-terminal-unconfirmed",message:"Результат старого модельного хода пока не подтверждён; его допуск сохранён.",data:{requestId:request.requestId,error:String(error?.message||error)}});}
      }
    })().finally(()=>{unknownTurnReconciliation=null;});
    return unknownTurnReconciliation;
  }
  // Smart Memory is a retired/hidden workflow, not the current implementation
  // pipeline. Never wake it after an account rotation. If a stale legacy route
  // somehow still owns live work, fail the switch closed instead of losing or
  // duplicating that execution.
  accountContinuationAdapters["retired-smart-memory-guard"]={
    prepareForAccountSwitch:input=>accountContinuationCoordinator.prepare("smart-memory",input),
    resumeAfterAccountSwitch:async()=>[]
  };
  // Interruption above ends active turns without waiting for their whole task.
  // Let their local callbacks finish before changing the shared connection.
  accountContinuationAdapters["non-replayable-request-drain"]=new AccountDrainAdapter({
    admission:executionAdmissionBroker,
    ownerTypes:["ordinary-chat","ordinary-chat-turn","idea-architect","idea-architect-turn","project-workflow","project-workflow-turn","project-check-turn","experimental-testing-turn","project-content-turn","project-content-command","project-cleanup-turn","project-logging-turn","project-autotests-turn","implementation-map-turn","code-map-turn","auxiliary","auxiliary-turn"]
  });
  accountContinuationAdapters["project-workflow"]={
    prepareForAccountSwitch:async({transactionId})=>{
      const paused=projectSchedulerService.pauseForAccountSwitch(),boundary=await projectSchedulerService.waitForSafeBoundary(4000);
      if(!boundary.settled){await projectSchedulerService.resumeAfterAccountSwitch();const error=Object.assign(new Error("Проектное внедрение не достигло безопасной границы перед сменой аккаунта."),{code:"ACCOUNT_SWITCH_CHECKPOINT_FAILED",transactionId,running:boundary.recoverableIntents});throw error;}
      return {status:"checkpointed",safeContinuation:true,schedulerPaused:true,runningAtFence:paused.running};
    },
    resumeAfterAccountSwitch:()=>projectSchedulerService.resumeAfterAccountSwitch(),
    accountSwitchFailed:async({error})=>{
      const owners=[...new Map(accountInterruptedProjectWork.map(item=>[`${item.projectId}/${item.runId}`,item])).values()];
      for(const owner of owners){
        if(!openWorkflowProjectIds().includes(owner.projectId))continue;
        const runtime=await projectRuntimeProvider(owner.projectId);
        for(let attempt=0;attempt<3;attempt++){
          try{
            let state=await runtime.readRunState(owner.runId);
            if(state.controlIntent||["COMPLETED","STOPPED"].includes(state.status))break;
            if(["RUNNING","WAITING"].includes(state.status))state=(await runtime.applyCommand({runId:owner.runId,expectedStateRevision:state.stateRevision,command:{type:"PAUSE"}})).state;
            await runtime.applyCommand({runId:owner.runId,expectedStateRevision:state.stateRevision,command:{type:"CONTROL_FAILED",reason:`Не удалось переключить аккаунт: ${String(error?.message||error)}`}});
            break;
          }catch(failure){if(failure.code!=="PROJECT_STORE_REVISION_CONFLICT"||attempt===2)throw failure;}
        }
      }
      await projectSchedulerService.resumeAfterAccountSwitch();
    }
  };
  accountGenerationBarrier=new AccountGenerationBarrier({
    filePath:path.join(canvasStorage.dataRoot,"workspace","account-generation.v1.json"),admission:executionAdmissionBroker,
    adapters:accountContinuationAdapters,
    switchCredentials:input=>typeof input.executeCredentialSwitch==="function"?input.executeCredentialSwitch():input.accountId?accountSwitchService.switchToAccount(input.accountId,{deferRecovery:input.deferRecovery===true}):accountSwitchService.switchNow({deferRecovery:input.deferRecovery===true}),
    afterAdmissionReopen:()=>accountSwitchService.resumePendingRecovery(),
    observeOldGeneration:async({oldGeneration})=>executionAdmissionBroker.snapshot().requests.filter(item=>item.accountGeneration===oldGeneration&&["running","pausing"].includes(item.status)),
    onCompleted:async snapshot=>{
      const generation=Number(snapshot.generation)||0,payload={generation,accountGeneration:generation,phase:"COMPLETED",transactionId:snapshot.transaction?.transactionId||null};
      for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())try{window.webContents.send("account-generation:changed",payload);}catch(error){journal({level:"warn",category:"codex",action:"account-generation-notify-failed",message:"Окно не получило обновление поколения аккаунта.",data:{generation,error:String(error?.message||error)}});}
      // A completed credential switch invalidates the prior-generation proof.
      // Only a fresh rate-limit read from the current RPC may wake model work.
      await usageStatisticsService.readRateLimits({reason:"account-generation-completed",force:true}).catch(error=>journal({level:"warn",category:"codex",action:"provider-readiness-unconfirmed",message:"Смена аккаунта завершена, но доступ модели ещё не подтверждён; модельная очередь остаётся закрытой.",data:{generation,error:String(error?.message||error)}}));
      toolQueueCoordinator?.wake?.();
    }
  });
  // On first migration, seed the canonical barrier from the already durable
  // broker/rotation generation. Otherwise an existing account generation can
  // silently be rewritten to zero before AccountSwitchService initializes.
  const [accountBrokerSeed,accountRotationSeed]=await Promise.all([
    accountSwitchService.readState().catch(()=>null),
    accountSwitchService.readRotationState().catch(()=>null)
  ]);
  const initialAccountGeneration=Math.max(0,Number(accountBrokerSeed?.generation)||0,Number(accountRotationSeed?.lastCompletedGeneration)||0);
  await accountGenerationBarrier.initialize({generation:initialAccountGeneration});
  accountSwitchService.setGenerationCoordinator(input=>accountGenerationBarrier.switch(input));
  const accountSwitchInitial=await accountSwitchService.initialize().catch(error=>{journal({level:"warn",category:"codex",action:"account-switch-unavailable",message:"Фоновое переключение аккаунтов недоступно.",data:{error:String(error?.message||error)}});return null;});
  const pendingAccountTransaction=accountGenerationBarrier.snapshot().transaction;
  if(pendingAccountTransaction&&!['COMPLETED','FAILED'].includes(pendingAccountTransaction.phase)){
    await accountGenerationBarrier.switch({trigger:{source:"startup-recovery"},confirmedGeneration:Number(accountSwitchInitial?.generation||0),executeCredentialSwitch:()=>accountSwitchService.switchNow({deferRecovery:true})}).catch(error=>journal({level:"error",category:"codex",action:"account-switch-recovery-failed",message:"Не удалось продолжить незавершённую смену аккаунта.",data:{transactionId:pendingAccountTransaction.transactionId,error:String(error?.message||error)}}));
  }
  const advisorAnalysisQueueBoundary=new (require("./multi-project/advisor-analysis-queue-boundary").AdvisorAnalysisQueueBoundary)({queue:toolQueueStore,coordinator:toolQueueCoordinator,admission:executionAdmissionBroker,runtimeFor:()=>advisorRuntime});
  toolAdapterRegistry.register("advisor-analysis",advisorAnalysisQueueBoundary.adapter());
  const authoredMapQueueBoundary=new (require("./multi-project/authored-map-queue-boundary").AuthoredMapQueueBoundary)({queue:toolQueueStore,coordinator:toolQueueCoordinator,admission:executionAdmissionBroker,resolveJob:async projectId=>authoredMapRuntime.get(projectRuntimeRegistry.get(projectId,{allowClosing:true}))});
  toolAdapterRegistry.register("implementation-map",authoredMapQueueBoundary.adapter());
  authoredMapRuntime = new (require("./implementation-map/authored-runtime").AuthoredMapRuntime)({
    runtimes:projectRuntimeRegistry,context:projectCommandContext,executionContext:modelAdmissionContext,admission:executionAdmissionBroker,
    accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0),queueBoundary:authoredMapQueueBoundary,
    keyFor:runtime=>`${runtime.projectId}\0${workflowStore.storage.pathsFor(runtime.sourceRoot).store}`,
    prepareResume:async()=>{if(modelCatalogService.status==="idle")await modelCatalogService.refresh();},
    onError:(projectId,error)=>journal({level:"error",category:"implementation-map",action:"restore-failed",
      message:"Не удалось восстановить создание капсул по коду.",data:{projectId,code:error?.code||"INTERNAL"}}),
    makeJob:(runtime,lifecycle)=>{
      const storeRoot=workflowStore.storage.pathsFor(runtime.sourceRoot).store;
      return new AuthoredMapJob({projectId:runtime.projectId,projectRoot:runtime.sourceRoot,
        instructionLocale:()=>localeService.snapshot().locale,
        storeRoot,repository:workflowStore.storage.repositoryFor(runtime.sourceRoot),...lifecycle,
        snapshotService:new InputSnapshotService({codeMapService,
          ownedRoots:[storeRoot,canvasStorage.dataRoot,canvasStorage.userDataRoot].filter(Boolean),sourceProfile:"authored"}),
        chatService:codexChatService,catalogProvider:()=>modelCatalogService.getState(),
        refreshCatalog:({force=false}={})=>force||modelCatalogService.status==="idle"?modelCatalogService.refresh():Promise.resolve(),
        onEvent:session=>{
          for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())
            window.webContents.send("implementation-map:v2:event",{projectId:runtime.projectId,session});
        }});
    }
  });
  const authoredMapJobs = authoredMapRuntime.jobs;
  // Recover native truth before either scheduler or queue can dispatch. Native
  // stores remain authoritative; the shared queue receives only stable refs.
  // A failed native proof closes dispatch, not the application window. Keep the
  // original queue/receipts/resources and manual pauses for factual inspection;
  // no guessed claims or alternate parent may authorize work after this fault.
  const startupOwnerFailures=[];
  const adoptNativeAtStartup=async(identity,operation)=>{
    try{return await operation();}
    catch(error){const failure={...identity,code:String(error?.code||"NATIVE_STARTUP_UNCONFIRMED").slice(0,120)};startupOwnerFailures.push(failure);
      journal({level:"error",category:"workspace",action:"native-startup-unconfirmed",message:"Не удалось подтвердить сохранённую работу. Центр доступен; запуск работ закрыт до восстановления native-привязки.",data:failure});}
  };
  const adoptWorkflowAtStartup=projectId=>adoptNativeAtStartup({projectId,ownerType:"project-workflow"},async()=>{
    for(const run of await projectCenterStore.listRuns(projectId))if(!["COMPLETED","STOPPED"].includes(run.status))await adoptNativeAtStartup({projectId,ownerType:"project-workflow",runId:run.runId},()=>workflowQueueBoundary.adopt(run));
  });
  for(const runtime of projectRuntimeRegistry.list({includeClosing:true}))await adoptNativeAtStartup({projectId:runtime.projectId,ownerType:"project-content"},()=>projectContentRuntime.adoptProject(runtime.projectId));
  for(const projectId of liveWorkflowProjectIds())await adoptWorkflowAtStartup(projectId);
  projectWorkflowReady=startupOwnerFailures.length?Promise.resolve():startProjectWorkflowRecovery();await projectWorkflowReady;
  for(const projectId of recoveredWorkflowProjectIds){
    await adoptWorkflowAtStartup(projectId);
    await projectAutotestsService.recoverProject(projectId);
    for(const run of await projectAutotestsService.store.runs(projectId,Number.MAX_SAFE_INTEGER))if(run.queueManaged===true)await toolQueueCoordinator.accept(require("./multi-project/autotests-tool-adapter").autotestsReference(run));
  }
  for(const runtime of projectRuntimeRegistry.list({includeClosing:true})){
    await projectCheckSourceReviewGuard.reconcileProject(runtime.projectId);
    await checksQueueBoundary.adopt(runtime.projectId);
  }
  for(const runtime of projectRuntimeRegistry.list({includeClosing:true}))await adoptNativeAtStartup({projectId:runtime.projectId,ownerType:"experimental-testing"},()=>experimentalQueueBoundary.adopt(runtime.projectId));
  for(const runtime of projectRuntimeRegistry.list({includeClosing:true}))await cleanupQueueBoundary.adopt(runtime.projectId);
  for(const runtime of projectRuntimeRegistry.list({includeClosing:true}))await loggingQueueBoundary.adopt(runtime.projectId);
  for(const runtime of projectRuntimeRegistry.list({includeClosing:true}))await authoredMapQueueBoundary.adopt(runtime.projectId);
  for(const runtime of projectRuntimeRegistry.list({includeClosing:true}))await planQueueBoundary.adopt(runtime);
  for(const runtime of projectRuntimeRegistry.list({includeClosing:true}))await adoptNativeAtStartup({projectId:runtime.projectId,ownerType:"ui-design"},()=>uiDesignQueueBoundary.adopt(runtime));
  // Recovery is performed only from the checkpoint bound to the managed turn
  // that caused the rotation. Do not scan and resume unrelated or user-paused
  // work during startup.
  ipcMain.handle("account-switch:open-window",()=>{createAccountSwitchWindow();return {opened:true};});
  ipcMain.handle("account-switch:state",()=>accountSwitchService.status());
  ipcMain.handle("account-switch:set-enabled",(_event,value)=>accountSwitchService.setEnabled(value));
  ipcMain.handle("account-switch:stop-background",async()=>{const state=await accountSwitchService.stopBackgroundProcesses();journal({level:"important",category:"codex",action:"account-switch-background-stopped",message:"Фоновые процессы переключения аккаунтов остановлены.",data:{stopped:state.stoppedBackgroundProcesses||0}});return state;});
  ipcMain.handle("account-switch:sync-accounts",()=>accountSwitchService.syncAccounts());
  ipcMain.handle("account-switch:refresh",()=>accountSwitchService.refresh());
  ipcMain.handle("account-switch:switch-now",()=>accountGenerationBarrier.switch({trigger:{source:"user"}}));
  ipcMain.handle("account-switch:switch-to",(_event,accountId)=>accountGenerationBarrier.switch({accountId:String(accountId||""),trigger:{source:"user",accountId:String(accountId||"")}}));
  ipcMain.handle("account-switch:open-manager",()=>accountSwitchService.openManager());
  taskConversationService = new TaskConversationService({
    store: workflowStore,
    orchestrator: workflowOrchestrator,
    chatService: codexChatService,
    modelCatalogService,
    onChanged: notifyTasksChanged
  });
  const currentAccountGeneration=()=>Number(accountGenerationBarrier?.generation?.()??0);
  const issueManagedSession=(root,taskId=null,runId=null,threadId=null)=>managedSessions.issue({projectRoot:root,taskId,runId,threadId,accountGeneration:currentAccountGeneration()});
  const validateManagedSession=(token,root,taskId=null,runId=null,threadId=null)=>managedSessions.validate(token,{projectRoot:root,taskId,runId,threadId,accountGeneration:currentAccountGeneration()});
  const workflowDetailWithCapabilities=async(root,taskId)=>{const detail=taskId?await workflowProjection.detail(root,taskId):null;return detail?{...detail,allowedCommands:buildCapabilities(detail)}:null;};
  const managedModeSnapshot=async(root,{settings=null,promotion=null}={})=>{
    const mode=settings||await workflowStore.getSettings(root),currentTask=await workflowStore.getCurrentTask(root);
    const activeTask=currentTask?await workflowDetailWithCapabilities(root,currentTask.task.id):null;
    const sessionTask=activeTask?.id||currentTask?.task?.taskId||null,sessionRun=activeTask?.runId||currentTask?.task?.selectedRunId||null;
    const sessionThread=activeTask?.dialogContextId||currentTask?.task?.dialogContextId||null;
    const session=(!sessionTask&&!sessionRun&&!sessionThread)||(sessionTask&&sessionRun)?issueManagedSession(root,sessionTask,sessionRun,sessionThread):null;
    return {...mode,projectRoot:root,activeTask,managedSession:session?.token||null,managedSessionExpiresAt:session?.expiresAt||null,accountGeneration:currentAccountGeneration(),promotion,settingsApplyTo:"next_task"};
  };
  const openManagedTaskConversation=async(root,taskId)=>serializeManagedModeTransition(root,async()=>{
    const current=await workflowStore.getTask(root,taskId);
    if(!current)throw Object.assign(new Error("Задача больше не доступна."),{code:"MANAGED_TASK_NOT_FOUND"});
    await taskConversationService.ensureTaskDialogueContext(root,{task:current});
    await workflowOrchestrator.selectCurrent(root,taskId);
    const settings=await workflowStore.setSettings(root,{enabled:true});
    notifyTasksChanged({projectRoot:root,taskId,reason:"task-chat-opened"});
    if(!automationHeadless&&mainWindow&&!mainWindow.isDestroyed()){
      if(mainWindow.isMinimized())mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    return managedModeSnapshot(root,{settings});
  });
  llmActivityService = new LlmActivityService({onChanged:notifyTasksChanged,operationService:operationStateService});
  const taskTimelineChatState=async(root,taskId=null)=>{
    const records=await workflowStore.timeline(root).projection(taskId?{taskId}:{}).catch(()=>[]);
    const base=codexChatService.getState();
    const currentTask=taskId?await workflowStore.getTask(root,taskId).catch(()=>null):await workflowStore.getCurrentTask(root).catch(()=>null),managedOperation=currentTask?operationStateService.cachedTask(root,currentTask.task.taskId):null;
    const messages=records.map(record=>record.kind==="status"
      ?{id:`${record.capsuleId}:${record.revision}`,role:"assistant",text:String(record.presentation?.detail||record.presentation?.title||"Статус задачи"),createdAt:record.createdAt,taskId:record.taskId,taskLabel:record.taskLabel,taskStatus:true,statusPresentation:record.presentation}
      :{id:record.messageId,role:record.kind,text:record.body,createdAt:record.createdAt,taskId:record.taskId,taskLabel:record.taskLabel,taskTimeline:true});
    const statisticsThreadId=currentTask?.task?.dialogContextId||null;
    const conversationTarget={kind:"managed-task",taskId:currentTask?.task?.taskId||null,runId:currentTask?.task?.selectedRunId||null,dialogContextId:currentTask?.task?.dialogContextId||null};
    return {...base,phase:"ready",messages,currentThreadTitle:"Умная память",taskTimelineMode:true,conversationTarget,taskTimelineRecords:records,taskOrigin:currentTask?.task?.origin||null,error:null,restoreNotice:null,localRecovery:{enabled:false,dirty:false,pendingTurnIds:[]},turnReconciliation:null,threadRuntimeStatus:null,hasActiveTurn:false,activeTurnId:null,stopRequested:false,waitingOnApproval:false,pendingMessages:[],queuePaused:false,queuePauseReason:null,queueDraining:false,editingQueuedMessage:false,canQueueOrdinary:false,canEnqueueOrdinary:false,canQueueIdeaArchitect:false,canEnqueueIdeaArchitect:false,operationProjection:{operation:managedOperation,queueCount:0},statistics:usageStatisticsService?.getState(root,statisticsThreadId)||base.statistics};
  };
  const runOrdinaryChatMessage=async payload=>{
    const admitted=modelAdmissionContext.getStore(),bound=projectCommandContext.getStore(),active=codexChatService.active();
    if(bound){
      const actualRoot=active?.projectPath||projectContextService.getContext().currentProjectDirectory,physical=require("./multi-project/model-source-permissions").physicalPath;
      if(!actualRoot||physical(actualRoot)!==physical(bound.sourceRoot)||admitted?.nativeTarget?.threadId&&active?.threadId!==admitted.nativeTarget.threadId)throw Object.assign(new Error("Открытый чат изменился во время ожидания. Команда не отправлена в другой проект."),{code:"TARGET_MISMATCH"});
    }
    const value=(payload&&typeof payload==="object")?payload:{text:payload},messageId=value.messageId||`message-${randomUUID()}`;
    const provenance=messageProvenance({...((value.provenance&&typeof value.provenance==="object")?value.provenance:value),source:"ordinary-composer"},{source:"ordinary-composer",mode:"ordinary",threadId:value.threadId||codexChatService.getState()?.activeThreadId||null,accountGeneration:currentAccountGeneration(),messageId});
    return codexChatService.submitOrdinaryMessage({...value,source:"ordinary-composer",messageId,clientRequestId:value.clientRequestId||messageId,provenance});
  };
  const runManagedChatMessage=async payload=>{
    const value=(payload&&typeof payload==="object")?payload:{text:payload},root=currentProjectRoot(),settings=await workflowStore.getSettings(root);
    if(!settings.enabled)throw Object.assign(new Error("Управляемое внедрение выключено."),{code:"MANAGED_MODE_DISABLED"});
    const currentTask=value.taskId?await workflowStore.getTask(root,value.taskId).catch(()=>null):await workflowStore.getCurrentTask(root).catch(()=>null);
    const implementationContext=await codexChatService.implementationContextForManagedMessage();
    const targetTaskId=value.taskId||currentTask?.task?.taskId||null,targetRunId=value.runId||currentTask?.task?.selectedRunId||null,targetThreadId=value.threadId||currentTask?.task?.dialogContextId||null;
    const source=value.source||value.provenance?.source||"managed-composer";
    if(source==="managed-composer"){
      const target=value.conversationTarget&&typeof value.conversationTarget==="object"?value.conversationTarget:null;
      const matches=target?.kind==="managed-task"
        &&String(target.taskId||"")===String(targetTaskId||"")
        &&String(target.runId||"")===String(targetRunId||"")
        &&String(target.dialogContextId||"")===String(targetThreadId||"");
      if(!matches)throw Object.assign(new Error("Открыт другой разговор. Сообщение не было передано задаче."),{code:"MANAGED_CONVERSATION_TARGET_CHANGED"});
    }
    const session=source==="managed-composer"?validateManagedSession(value.managedSession,root,targetTaskId,targetRunId,targetThreadId):null;
    const messageId=value.messageId||`message-${randomUUID()}`;
    const provenance=messageProvenance({...((value.provenance&&typeof value.provenance==="object")?value.provenance:value),source},{source,mode:value.mode||"managed-dialogue",taskId:targetTaskId,runId:targetRunId,threadId:targetThreadId,accountGeneration:session?.accountGeneration??currentAccountGeneration(),messageId});
    provenance.projectRoot=root;
    const result=await taskConversationService.send(root,{...value,source:provenance.source,mode:provenance.mode,messageId:provenance.messageId,accountGeneration:provenance.accountGeneration,provenance,taskId:provenance.taskId,runId:provenance.runId,threadId:provenance.threadId,attachments:attachmentService.records(),canvasContext:value.canvasContext||null,implementationContext});
    if(implementationContext){
      await ideaArchitectService.linkImplementationTask(implementationContext,result.taskId).catch(error=>journal({level:"warn",category:"idea-architect",action:"implementation-task-link-failed",message:"Managed-задача создана, но её ссылка в проработке идеи не обновилась.",data:{error:String(error?.message||error),packageId:implementationContext.packageId,implementationSessionId:implementationContext.implementationSessionId,taskId:result.taskId}}));
      await codexChatService.completeManagedImplementationHandoff(implementationContext);
    }
    attachmentService.clear();notifyTasksChanged();
    return {...await taskTimelineChatState(root,result.taskId),smartMemoryTaskConversation:result,implementationMemoryTaskId:implementationContext?result.taskId:null};
  };
  const stopTrackedChat=async conversationTarget=>codexChatService.stopActiveTurn(conversationTarget||null);
  const queueTrackedChatMessage=async payload=>{
    return codexChatService.enqueueOrdinaryMessage(payload);
  };
  const steerTrackedChat=async payload=>{
    const root=currentProjectRoot(),threadId=codexChatService.getState()?.activeThreadId||null;
    const state=await codexChatService.steerActiveTurn(payload||{});
    const activeTask=threadId&&state.followUpDelivery?await workflowProjection.activeForThread(root,threadId):null;
    if(activeTask&&state.followUpDelivery){await workflowStore.appendEvent(root,{type:"workflow.user.follow-up",taskId:activeTask.id,threadId,turnId:state.followUpDelivery.turnId||null,delivery:state.followUpDelivery.mode,characters:state.followUpDelivery.characters});notifyTasksChanged();}
    return state;
  };
  require('./codex/server-request-binding').bindServerRequests(codexConnectionService,request => {
    if(approvalService.handleRequest(request))return;
    if(advisorRuntime?.handleServerRequest(request))return;
    codexChatService.handleServerRequest(request);
  });
  const observedAdmissionRpcs=new WeakSet();
  const observeAdmissionTerminals=rpc=>{
    if(observedAdmissionRpcs.has(rpc))return;observedAdmissionRpcs.add(rpc);
    rpc.on("notification",notification=>{
      if(notification?.method!=="turn/completed")return;
      const params=notification.params||{},turn=params.turn||{};
      const matches=executionAdmissionBroker.snapshot().requests.filter(request=>request.status==="unconfirmed"&&request.nativeEffect?.threadId===params.threadId&&request.nativeEffect?.turnId===turn.id);
      Promise.all(matches.map(request=>reconcileStoppedModelTurn(request))).catch(error=>journal({level:"warn",category:"codex",action:"admission-terminal-save-failed",message:"Подтверждённый итог пока не записан в допуск; владение сохранено.",data:{error:String(error?.message||error)}}));
    });
    void reconcileUnknownModelTurns();
  };
  codexConnectionService.on("rpc-ready",observeAdmissionTerminals);
  try{observeAdmissionTerminals(codexConnectionService.getRpc());}catch(_){}
  const unknownTurnTimer=setInterval(()=>reconcileUnknownModelTurns().catch(()=>{}),30000);unknownTurnTimer.unref?.();
  codexConnectionService.on("log", () => {});
  const ordinaryLibraryCleanup=require('./codex/ordinary-library').installOrdinaryLibrary(codexChatService,{
    queue:toolQueueStore,coordinator:toolQueueCoordinator,
    resolveProject:async projectId=>{const context=await projectCatalogService.resolveReadonly(projectId);require('./multi-project/errors').invariant(codexChatService.projectIdForSourceReadonly(context.sourceRoot)===projectId,'TARGET_MISMATCH','Native проект библиотеки изменился.');return {projectId,projectUuid:context.projectUuid,sourceRoot:path.resolve(context.sourceRoot),canvasStoreRoot:path.resolve(context.canvasStoreRoot),materialRoot:path.resolve(codexChatService.materialRootProvider(context.sourceRoot)),attachmentBaseRoot:path.dirname(attachmentService.root)};},
    verifyRecipientReadonly:async recipient=>recipient.kind==='advisor'?(advisorChatTransfer?advisorChatTransfer.receiptReadonly(await projectCatalogService.resolveReadonly(recipient.projectId),recipient.request):null):projectCenterService.chatTransferReceiptForProjectReadonly(recipient.projectId,recipient.taskId,recipient.request),
    onChange:(projectId,workspaceId)=>{for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send('codex:library-changed',{projectId,workspaceId});globalControlCenter?.notifyChange({kind:'native',projectId,ownerType:'auxiliary'});}
  });
  toolAdapterRegistry.register('auxiliary',ordinaryLibraryCleanup.adapter());
  const ordinaryLibraryRetention=new(require('./codex/ordinary-library-retention').OrdinaryLibraryRetention)({chat:codexChatService,cleanup:ordinaryLibraryCleanup,listProjectsReadonly:()=>projectCatalogService.listReadonly(),admissionOpenReadonly:()=>toolQueueCoordinator.ready&&!toolQueueCoordinator.closed&&executionAdmissionBroker.snapshot().admissionOpen===true,onDiagnostic:value=>journal({level:'warn',category:'codex-library',action:'retention-deferred',message:'Автоочистка библиотеки отложена до подтверждения native состояния.',data:value})});
  const ordinaryLibraryRetentionTimer=setInterval(()=>void ordinaryLibraryRetention.tick(),60000);ordinaryLibraryRetentionTimer.unref?.();
  app.once('will-quit',()=>{clearInterval(ordinaryLibraryRetentionTimer);void ordinaryLibraryRetention.dispose();});
  for(const job of toolQueueStore.snapshot({includeControlReceipts:false}).jobs.filter(job=>job.ownerType==='auxiliary'&&job.ownerId.startsWith('library:')))await adoptNativeAtStartup({projectId:job.projectId,ownerType:'auxiliary',operationId:job.nativeRef.operationId},()=>toolQueueCoordinator.accept(job));
  registerCodexIpc({
    ipcMain,
    getWindows: () => BrowserWindow.getAllWindows(),
    connectionService: codexConnectionService,
    chatService: codexChatService,
    usageStatisticsService,
    sendChatMessage:runOrdinaryChatMessage,
    sendManagedMessage:runManagedChatMessage,
    queueChatMessage:queueTrackedChatMessage,
    steerChatMessage:steerTrackedChat,
    stopChatTurn:stopTrackedChat,
    operationService:operationStateService,
    implementationDocumentService,
    getProjectRoot:()=>currentProjectRoot(),
    getAdvisorTransfer:()=>advisorChatTransfer,
    getAdvisorTransferContext:async projectId=>{const context=await projectCatalogService.resolveReadonly(projectId);return Object.fromEntries(['projectId','projectUuid','sourceRoot','canvasStoreRoot'].map(key=>[key,context[key]]));},
    openOutgoingFolder:async folder=>{const error=await shell.openPath(folder);if(error)throw Error(error);return {opened:true};},
    isCurrentOperation:async operationId=>{const root=currentProjectRoot(),currentTask=await workflowStore.getCurrentTask(root).catch(()=>null),operation=currentTask?operationStateService.cachedTask(root,currentTask.task.taskId):null;return operation?.operationId===operationId;},
    dialog,
    getMainWindow: () => mainWindow
  });
  ipcMain.handle("codex:get-managed-mode",async()=>{
    const root=projectContextService?.getContext().currentProjectDirectory;
    if(!root)return {enabled:false,preset:"balanced",projectRoot:null,activeTask:null,managedSession:null,managedSessionExpiresAt:null,accountGeneration:currentAccountGeneration(),settingsApplyTo:"next_task"};
    return serializeManagedModeTransition(root,async()=>{
      const settings=await workflowStore.getSettings(root);
      if(settings.enabled){
        const recoverable=await taskConversationService.recoverableOrdinaryHandoff(root);
        if(recoverable){
          await taskConversationService.ensureTaskDialogueContext(root,recoverable);
          await codexChatService.commitOrdinaryHandoff(recoverable.cleanup);
          await taskConversationService.markOrdinaryHandoff(root,recoverable,"committed");
        }
      }
      return managedModeSnapshot(root,{settings});
    });
  });
  ipcMain.handle("codex:set-managed-mode",async(_event,patch)=>{
    const root=currentProjectRoot(),requested=patch||{};
    return serializeManagedModeTransition(root,async()=>{
      const before=await workflowStore.getSettings(root);
      const enabling=Object.prototype.hasOwnProperty.call(requested,"enabled")&&Boolean(requested.enabled)&&!Boolean(before.enabled);
      let promotion=null,handoffSnapshot=null;
      if(enabling){
        handoffSnapshot=await codexChatService.ordinaryHandoffSnapshot();
        promotion=await taskConversationService.promoteOrdinaryChat(root,{...handoffSnapshot,settings:{...before,...requested,enabled:true}});
        const promotedTaskId=taskConversationService.promotionTaskId(promotion);
        if(promotedTaskId){
          try{await taskConversationService.ensureTaskDialogueContext(root,promotion);}
          catch(error){await taskConversationService.markOrdinaryHandoff(root,promotion,"failed",error).catch(()=>{});throw error;}
        }
        if(handoffSnapshot.implementationContext&&promotedTaskId)await ideaArchitectService.linkImplementationTask(handoffSnapshot.implementationContext,promotedTaskId).catch(error=>journal({level:"warn",category:"idea-architect",action:"implementation-task-link-failed",message:"Managed-задача создана, но её ссылка в проработке идеи не обновилась.",data:{error:String(error?.message||error),packageId:handoffSnapshot.implementationContext.packageId,implementationSessionId:handoffSnapshot.implementationContext.implementationSessionId,taskId:promotedTaskId}}));
      }
      const mode=await workflowStore.setSettings(root,requested);
      if(enabling&&promotion?.task){
        try{await codexChatService.commitOrdinaryHandoff(handoffSnapshot);}
        catch(error){await taskConversationService.markOrdinaryHandoff(root,promotion,"failed",error).catch(()=>{});await workflowStore.setSettings(root,{enabled:false}).catch(()=>{});throw error;}
        await taskConversationService.markOrdinaryHandoff(root,promotion,"committed").catch(error=>console.error("[Smart Memory] Handoff commit marker failed",error));
      }
      const appliesToFutureChecks=["preset","usePlan","planSource","planChoicePackageId","planDecompositionMode","implementationMode","verificationLevel","stepVerificationLevel","stepCheckEnabled","stepCheckProfile","finalChecks","plannerChecksEnabled","useVerificationPlan","finalVerificationMode","maxCorrectionCycles","visualVerificationMode","analysisInstructions","implementationInstructions","verificationInstructions","verificationParticipation","agentMode","independentStepReview","accessMode","routes"].some(key=>Object.prototype.hasOwnProperty.call(requested,key));
      const selected=appliesToFutureChecks?await workflowStore.getCurrentTask(root):null;
      if(selected)await workflowOrchestrator.updateFutureSettings(root,selected.task.taskId,mode);
      notifyTasksChanged();
      return managedModeSnapshot(root,{settings:mode,promotion});
    });
  });
  const {localizableRuleErrors}=require("./ipc/user-rules-errors");
  ipcMain.handle("user-rules:overview",localizableRuleErrors(()=>userRulesService.overview()));
  ipcMain.handle("user-rules:view",localizableRuleErrors((_event,request)=>userRulesService.updateView(request)));
  ipcMain.handle("user-rules:mutate",localizableRuleErrors((_event,request)=>userRulesService.mutate(request||{})));
  ipcMain.handle("user-rules:undo",localizableRuleErrors((_event,request)=>userRulesService.undo(request||{})));
  ipcMain.handle("user-rules:resolve",localizableRuleErrors(async(_event,request)=>{await userRulesService.enqueue(()=>userRulesService.ensureProject(request?.target?.projectId??null));return userRulesService.resolve(request?.target||{},{legacyEnabled:request?.legacyEnabled===true,nativeDocuments:await userRulesService.nativeProvider?.(),workItemId:request?.workItemId||null});}));
  ipcMain.handle("user-rules:copy",localizableRuleErrors(async(_event,id)=>{const e=await userRulesService.findEntry(id),value={schemaVersion:1,text:e.text,enabled:e.enabled};const clipboard=require("electron").clipboard,encoded=Buffer.from(JSON.stringify(value),"utf8").toString("base64"),escaped=e.text.replace(/[&<>]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]));clipboard.write({text:e.text,html:`<span data-canvas-user-rule="${encoded}">${escaped}</span>`});return {copied:true};}));
  ipcMain.handle("user-rules:clipboard",()=>{const clipboard=require("electron").clipboard,text=clipboard.readText();try{const html=clipboard.readHTML(),m=html.length<=600000?html.match(/data-canvas-user-rule="([A-Za-z0-9+/=]+)"/):null;if(m){const v=JSON.parse(Buffer.from(m[1],"base64").toString("utf8"));if(v.schemaVersion===1&&v.text===text)return {text,enabled:v.enabled!==false};}}catch(_){}return {text,enabled:true};});
  ipcMain.handle("user-rules:legacy-text",localizableRuleErrors(async(_event,projectId)=>{const o=userRulesService.owner(projectId),text=await fs.readFile(path.join(path.dirname(o.file),"rules.md"),"utf8");return {text,hash:require("./context-delivery/user-rules/service").digest(text),projectId};}));
  ipcMain.handle("user-rules:storage",localizableRuleErrors((_event,target)=>shell.openPath(path.dirname(userRulesService.owner(target?.projectId??null).file))));
  ipcMain.handle("codex:get-project-rules",async()=>workflowStore.getProjectRules(currentProjectRoot()));
  ipcMain.handle("codex:set-project-rules",async()=>{throw new Error("Используйте адресный менеджер правил: прежний общий редактор заменён.");});
  ipcMain.handle("codex:send-managed-message", async (_event, payload) => {
    const settings=await workflowStore.getSettings(currentProjectRoot());
    if(!settings.enabled)throw new Error("Управляемое внедрение выключено.");
    return runManagedChatMessage({...payload,source:"managed-composer"});
  });
  const implementationSourceDriftStores = new Map();
  const implementationStatusStores = new Map();
  const implementationMapEventStreams = new Map();
  const statusInvalidationStoreFor = root => {
    const projectId=projectCommandContext.getStore()?.projectId;
    if(!projectId)throw new Error("Исходный проект не выбран.");
    const storeRoot=workflowStore.storage.pathsFor(root).store;
    const key=`${projectId}\0${storeRoot}`;
    if(!implementationStatusStores.has(key))
      implementationStatusStores.set(key,new StatusInvalidationStore({
        storeRoot:path.join(storeRoot,"implementation-map","status"),projectId}));
    return implementationStatusStores.get(key);
  };
  const sourceDriftStoreFor = root => {
    const projectId=projectCommandContext.getStore()?.projectId;
    if(!projectId)throw new Error("Исходный проект не выбран.");
    const storeRoot=workflowStore.storage.pathsFor(root).store;
    const key=`${projectId}\0${storeRoot}`;
    if(!implementationSourceDriftStores.has(key))
      implementationSourceDriftStores.set(key,new SourceDriftStore({
        storeRoot:path.join(storeRoot,"implementation-map","source-drift"),projectId}));
    return implementationSourceDriftStores.get(key);
  };
  const noteKnownSourceChange=async root=>{
    const store=sourceDriftStoreFor(root);
    await store.markChanged();
    try {
      const resolved=await resolveImplementationMapProject();
      const service=resolved?.service;
      const index=await service?.repository.loadIndex().catch(()=>null);
      const certificate=index?.spaces?.implementation?.certificate;
      if(certificate && index.spaces.implementation.lifecycle==="ready"){
        const retained=await service.resultStore.getState();
        const invalidation=await statusInvalidationStoreFor(root).write("CODE_DRIFT",{
          implementationSemanticRevision:certificate.implementationSemanticRevision,
          implementationDigest:certificate.implementationDigest,
          lastVerifiedSessionId:retained.lastSuccessfulResult?.sessionId||null
        });
        const storeRoot=workflowStore.storage.pathsFor(root).store;
        implementationMapEventStreams.get(`${store.projectId}\0${storeRoot}`)?.publishStatus({
          status:"NOT_CONFIRMED",invalidation});
      }
    } catch(error) { console.warn("Implementation status invalidation could not be recorded.",error?.code||"INTERNAL"); }
    for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())
      window.webContents.send("code-map:source-changed",{projectId:store.projectId});
  };
  registerCodeMapIpc({
    ipcMain,
    service:codeMapService,
    getProjectRoot:currentProjectRoot,
    requestTrashConfirmation:openDeleteConfirmation,
    onSourceChanged:noteKnownSourceChange
  });
  const implementationMapReadFacades = new Map();
  const implementationCandidates = runtime => {
    const production = productionImplementationAdapterFor.list(runtime.projectId,runtime.sourceRoot);
    const seen = new Set(production.map(item => `${item.capability.providerId}\0${item.capability.modelId}`));
    const registered = approvedAdaptersFor(runtime.projectId,runtime.sourceRoot).filter(item =>
      item.capability.providerId!=="openai" &&
      !seen.has(`${item.capability.providerId}\0${item.capability.modelId}`))
      .map(item => ({...item,projectApproved:true}));
    return [...production,...registered];
  };
  const resolveImplementationMapProject = async (_event,{refreshModels=false}={}) => {
    const runtime = projectCommandContext.getStore();
    if (!runtime?.projectId || !runtime.sourceRoot) return null;
    if(refreshModels && !approvedAdaptersFor(runtime.projectId,runtime.sourceRoot).length)
      await modelCatalogService.refresh();
    const storeRoot = workflowStore.storage.pathsFor(runtime.sourceRoot).store;
    const key = `${runtime.projectId}\0${storeRoot}`;
    const candidates = implementationCandidates(runtime);
    const approved = candidates.find(item=>item.projectApproved);
    let service = implementationMapReadFacades.get(key);
    if (service && !service.jobService && approved) {
      implementationMapReadFacades.delete(key);
      service = null;
    }
    if (!service) {
      const repository = workflowStore.storage.repositoryFor(runtime.sourceRoot);
      const resultStore = new ResultStore({storeRoot:path.join(storeRoot,"implementation-map","results"),projectId:runtime.projectId});
      const startLedger = new StartLedger({storeRoot:path.join(storeRoot,"implementation-map","starts"),projectId:runtime.projectId});
      const recoveryStore = new RecoveryStore({storeRoot:path.join(storeRoot,"implementation-map","recovery"),projectId:runtime.projectId,keyProtection:safeStorage});
      const statusInvalidationStore=statusInvalidationStoreFor(runtime.sourceRoot);
      let jobService = null;
      if (approved) {
        const eventStream = new ImplementationMapEventStream({projectId:runtime.projectId,
          send:(channel,payload)=>{
            for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())
              window.webContents.send(channel,payload);
          }});
        implementationMapEventStreams.set(key,eventStream);
        jobService = new ImplementationMapService({projectId:runtime.projectId,projectRoot:runtime.sourceRoot,
          repository,snapshotService:new InputSnapshotService({codeMapService,
            ownedRoots:[storeRoot,canvasStorage.dataRoot,canvasStorage.userDataRoot].filter(Boolean)}),
          resultStore,recoveryStore,startLedger,statusInvalidationStore,
          historyStore:new HistoryStore({storeRoot:path.join(storeRoot,"implementation-map","history"),projectId:runtime.projectId}),
          adapter:approved.adapter,capability:approved.capability,projectApproved:true,
          modelCandidates:()=>implementationCandidates(runtime),
          authorizeProject:(_projectId,_projectRoot,modelId,providerId,capabilityDigest)=>
            implementationCandidates(runtime).some(item=>item.projectApproved &&
              item.capability.modelId===modelId && item.capability.providerId===providerId &&
              (!capabilityDigest || implementationMapDigest(item.capability)===capabilityDigest)),
          onEvent:session=>{
            eventStream.publishSession(session);
            if(["SUCCEEDED","FAILED","EXPIRED","RECOVERY_REQUIRED"].includes(session.runStatus))
              Promise.resolve().then(()=>service.getState()).then(state=>
                eventStream.publishStatus(state.effectiveMapStatus)).catch(()=>{});
          }});
      }
      service = new ImplementationMapReadFacade({
        projectId:runtime.projectId,
        repository,resultStore,startLedger,recoveryStore,jobService,
        canStart:async (forStart)=>{
          const current=implementationCandidates(runtime).filter(item=>item.projectApproved);
          if(!current.length || !jobService)return false;
          if(current.some(item=>item.capability.providerId!=="openai"))return true;
          if(forStart){try{await credentialsService.key("openai");return true;}catch{return false;}}
          const state=await credentialsService.publicState().catch(()=>null);
          return state?.providers?.openai?.configured===true;
        },
        sourceDriftStore:sourceDriftStoreFor(runtime.sourceRoot),statusInvalidationStore,
        viewPreferencesStore:new ViewPreferencesStore({storeRoot:path.join(storeRoot,"implementation-map","view"),projectId:runtime.projectId,
          repository}),
        readLegacyCanvas:async()=>JSON.parse(await fs.readFile(workflowStore.storage.pathsFor(runtime.sourceRoot).projectJson,"utf8"))
      });
      implementationMapReadFacades.set(key,service);
    }
    return {projectId:runtime.projectId,service};
  };
  ipcMain.handle("implementation-map:v1:availability", async (_event, request) => {
    const runtime = projectCommandContext.getStore();
    if (!request || Object.getPrototypeOf(request) !== Object.prototype ||
      Object.keys(request).length !== 1 || typeof request.projectId !== "string")
      return {ok:false,error:{code:"INVALID_REQUEST",message:"INVALID_REQUEST",retryable:false}};
    if (!runtime?.projectId || request?.projectId !== runtime.projectId || !runtime.sourceRoot)
      return {ok:false,error:{code:"PROJECT_MISMATCH",message:"PROJECT_MISMATCH",retryable:false}};
    if(modelCatalogService.status==="idle" &&
      !approvedAdaptersFor(runtime.projectId,runtime.sourceRoot).length)
      await modelCatalogService.refresh();
    const candidates=implementationCandidates(runtime);
    const approved=candidates.filter(item=>item.projectApproved);
    const credentials=approved.some(item=>item.capability.providerId==="openai")
      ? await credentialsService.publicState().catch(()=>null) : null;
    const available=approved.some(item=>item.capability.providerId!=="openai" ||
      credentials?.providers?.openai?.configured===true);
    return {ok:true,value:{projectId:runtime.projectId,
      available,modelIds:available?approved.map(item=>item.capability.modelId):[]}};
  });
  registerImplementationModelApprovalIpc({ipcMain,getMainWindow:()=>mainWindow,
    getProjectContext:()=>projectCommandContext.getStore(),approvalStore:implementationModelApprovalStore,
    getCatalog:implementationCandidates,refreshCatalog:()=>modelCatalogService.refresh()});
  registerImplementationMapIpc({ipcMain,resolveProject:resolveImplementationMapProject});
  registerAuthoredMapIpc({ipcMain,resolveJob:async ()=>{
    const runtime=projectCommandContext.getStore();
    if(!runtime?.projectId||!runtime.sourceRoot)return null;
    return {projectId:runtime.projectId,job:authoredMapRuntime.get(runtime)};
  }});
  registerImplementationMapMoveIpc({ipcMain,resolveProject:resolveImplementationMapProject});
  registerImplementationProjectionIpc({ipcMain,resolveProject:resolveImplementationMapProject});
  registerVoiceIpc({ipcMain,getMainWindow:()=>mainWindow,isAudioHost:sender=>advisorVoiceController?.isHost(sender),settingsService:voiceSettingsService,modelManager:voiceModelManager,transcriptionService:voiceTranscriptionService,openaiTranscriber,openrouterTranscriber,ttsService:voiceTtsService,authorizeNotification:async sourceId=>{
    if(!advisorRuntime||advisorRuntime.availability==="off")return false;
    const item=await advisorRuntime.activityQueue.find(sourceId),settings=await advisorRuntime.settingsStore.get();
    return Boolean(item&&item.delivery!=="resolved"&&require("./ui/advisor-notifications").audible(item,settings));
  },chooseTtsBundle:async()=>{
    const selection=await dialog.showOpenDialog(mainWindow,{title:readNativeDialog()('voicePackFolder'),properties:["openDirectory"]});
    return selection.canceled?null:selection.filePaths[0];
  }});
  const advisorOverview=new GlobalOverviewService({
    projectCatalog:projectCatalogService,
    taskProvider:entry=>workflowStore.listTasks(entry.sourceRoot),
    operationProvider:entry=>operationStateStore.list(entry.sourceRoot,{includeTerminal:false})
  });
  const readAdvisorImplementationMap=async(projectId,action,args={})=>{
    const runtime=projectRuntimeRegistry.get(projectId);
    return projectCommandContext.run(runtime,async()=>{
      const resolved=await resolveImplementationMapProject();
      if(!resolved||resolved.projectId!==projectId)throw Object.assign(new Error("Проект карты реализации недоступен."),{code:"PROJECT_MISMATCH"});
      const service=resolved.service;
      if(action==="document"){
        const capsuleId=String(args.capsuleId||""),index=await service.repository.loadIndex();
        if(!index.spaces?.implementation?.capsuleIds?.includes(capsuleId))throw Object.assign(new Error("Техническая капсула не найдена."),{code:"TECHNICAL_CAPSULE_NOT_FOUND"});
        const document=await service.repository.readCapsuleDocument(capsuleId,"technical");
        const offset=Number.isSafeInteger(args.offset)&&args.offset>=0?args.offset:0;
        const text=document.content.slice(offset,offset+1800);
        return {projectId,capsuleId,name:document.name,offset,nextOffset:offset+text.length<document.content.length?offset+text.length:null,text};
      }
      if(action!=="status")throw Object.assign(new Error("Недоступное чтение карты реализации."),{code:"UNKNOWN_LIVE_TOOL"});
      const offset=Number.isSafeInteger(args.offset)&&args.offset>=0?args.offset:0;
      const page=await service.getProjectionPage({kind:"capsules",offset,limit:12,
        expectedSemanticRevision:offset?args.semanticRevision:null,
        expectedLayoutRevision:offset?args.layoutRevision:null});
      const state=await service.getState();
      const storeRoot=workflowStore.storage.pathsFor(runtime.sourceRoot).store;
      const key=`${projectId}\0${storeRoot}`;
      let authored=await authoredMapJobs.get(key)?.read()||null;
      if(!authored){
        try{const saved=JSON.parse(await fs.readFile(path.join(storeRoot,"implementation-map","authored-run.json"),"utf8"));
          if(saved?.format==="vsc.implementation.authored-run"&&saved.projectId===projectId)authored=saved.session||null;
        }catch(error){if(error.code!=="ENOENT")throw error;}
      }
      if(authored?.status==="RUNNING"&&!authoredMapJobs.get(key)?.active)authored={...authored,status:"WAITING",error:"PROCESS_RESTARTED"};
      const conciseSession=session=>session?{
        sessionId:session.sessionId||null,status:session.status||session.runStatus||null,
        phase:session.phase||session.stage||null,command:session.command||null,
        startedAt:session.startedAt||null,updatedAt:session.updatedAt||null,
        error:typeof session.error==="string"?session.error:session.error?.code||null}:null;
      return {projectId,lifecycle:state.lifecycle,mapStatus:state.effectiveMapStatus?.status||null,
        updateAvailable:state.updateAvailable,knownSourceChangedAt:state.knownSourceChangedAt||null,
        activeSession:conciseSession(state.activeSession),lastAttempt:conciseSession(state.lastAttempt),
        authoredSession:conciseSession(authored),capsuleCount:page.total,offset,
        nextOffset:page.nextOffset,semanticRevision:page.semanticRevision,layoutRevision:page.layoutRevision,
        capsules:page.items.map(item=>({id:item.id,title:item.title,mechanismId:item.mechanismId}))};
    });
  };
  advisorRuntime=new AdvisorRuntime({
    getInstructionLocale:()=>localeService.snapshot().locale,
    confirmProjectAction:async target=>{
      if(!mainWindow||mainWindow.isDestroyed())return false;
      const controller=new AbortController();
      const generation=advisorRuntime?.stopGeneration,identity=advisorRuntime?.captureLiveFrame();
      const deadline=setTimeout(()=>controller.abort(),60000);
      const monitor=setInterval(()=>{
        const current=advisorRuntime?.captureLiveFrame();
        if(advisorRuntime?.stopGeneration!==generation||["account","epoch","profile","workspace"].some(key=>current?.[key]!==identity?.[key]))controller.abort();
      },200);
      try{
        const result=await dialog.showMessageBox(mainWindow,{type:"question",title:"Действие ассистента",message:target.action,
          detail:[target.project||target.projects?.join(", "),target.title||target.targetId,target.details,target.input].filter(Boolean).join("\n\n"),
          buttons:["Отмена","Разрешить действие"],defaultId:0,cancelId:0,noLink:true,signal:controller.signal});
        return !controller.signal.aborted&&result.response===1;
      }finally{clearTimeout(deadline);clearInterval(monitor);}
    },
    controlCenter:()=>globalControlCenter,
    accountGeneration:()=>Number(accountGenerationBarrier?.generation?.()??0),
    dataRoot:path.join(canvasStorage.dataRoot,"advisor","v1"),
    appRoot:__dirname,
    connectionService:codexConnectionService,
    threadRegistry,
    permissionPolicyService,
    projectOverview:advisorOverview,
    projectCatalog:projectCatalogService,
    workspaceSnapshot:()=>workspaceService.snapshot(),
    readImplementationMap:readAdvisorImplementationMap,
    credentialsService,
    usageStatisticsService,
    actionAdmission:async({actionRunId,project,action},operation)=>{
      const sourceRoot=await fs.realpath(project.sourceRoot),ownerId=`advisor-action:${actionRunId}`,lease=await executionAdmissionBroker.acquire({projectId:String(project.projectId),ownerType:"auxiliary",ownerId,class:"background",requiresModel:false,idempotencyKey:ownerId,accountGeneration:Number(accountGenerationBarrier?.generation?.()??0),resourceClaims:[{resourceRoot:sourceRoot,namespace:"project-baseline",domain:"source",mode:action.readOnly?"read":"write",confidence:"exact"}]});let outcome="completed",failure=null;
      try{return await operation();}catch(error){failure=error;outcome="error";throw error;}finally{await executionAdmissionBroker.release(lease.leaseId,{outcome,error:failure}).catch(()=>{});}
    },
    pendingModelTurns:()=>executionAdmissionBroker.snapshot().requests.filter(row=>row.status==='unconfirmed'&&row.ownerType==='auxiliary'&&row.projectId==='global-advisor').map(row=>row.idempotencyKey),
    inputWasNotDispatched:({inputId,accountGeneration})=>accountGeneration===Number(accountGenerationBarrier?.generation?.()??0)&&executionAdmissionBroker.inputNeverGrantedReadonly({projectId:'global-advisor',ownerType:'auxiliary',ownerId:'advisor:'+inputId,accountGeneration}),
    reconcileModelTurn:async evidence=>evidence?.commandId?executionAdmissionBroker.reconcileNativeTurn(evidence):[],
    acquireModelTurn:async({ownerId,projectId=null,resourceMode="read",resourceRoots=[],systemWide=false,coordinator=false,documentNamespace="advisor-documents",parentLease=null,signal=null})=>{
      if(coordinator&&(!String(ownerId).startsWith("advisor:")||resourceMode!=="read"||resourceRoots.length||systemWide||parentLease))throw Object.assign(Error("Invalid coordinator admission"),{code:"INVALID_COORDINATOR_ADMISSION"});
      const advisorRoot=path.join(canvasStorage.dataRoot,"advisor","v1"),roots=[...new Set((resourceRoots||[]).filter(Boolean).map(value=>path.resolve(value)))],claims=coordinator?[]:[{resourceRoot:advisorRoot,namespace:documentNamespace,domain:"documents",mode:"write",confidence:"exact"}];
      if(systemWide)claims.push({namespace:"system-wide",domain:"source",mode:"write",confidence:"exact"});
      else for(const root of roots)if(path.resolve(root)!==path.resolve(advisorRoot))claims.push({resourceRoot:root,namespace:"project-baseline",domain:"source",mode:resourceMode==="write"?"write":"read",confidence:"exact"});
      return acquireModelTurnAdmission({admission:executionAdmissionBroker,executionContext:modelAdmissionContext,projectId:coordinator?"global-advisor":String(projectId||"global-advisor"),ownerType:"auxiliary",ownerId:String(ownerId),parentLease,claims,interactive:coordinator,accountGeneration:Number(accountGenerationBarrier?.generation?.()??0),signal});
    },
    backgroundCapacity:()=>{const capacity=executionAdmissionBroker.snapshot();return capacity.admissionOpen&&!capacity.providerBlocked&&capacity.effectiveCapacity>=2&&capacity.available>(advisorRuntime?.busy?0:1);},
    turnTimeoutMs:CODEX_CONFIG.taskTurnTimeoutMs
  });
  advisorRuntime.projectLauncher=new AdvisorProjectLaunchService({runtime:advisorRuntime,transferMaterials:async(input,operation)=>{
    await input.assertCurrent?.();const grant=await resourceCoordinator.acquire({projectId:input.projectId,ownerType:"auxiliary",ownerId:`advisor-material:${input.commandId}`,claims:[{resourceRoot:input.sourceRoot,namespace:"project-baseline",domain:"source",mode:"write",confidence:"exact"}],generation:Number(accountGenerationBarrier.generation())});
    if(!grant.granted)throw Object.assign(Error("Материалы сохранены; проект занят другой работой. Передача ещё не началась."),{code:"ADVISOR_MATERIAL_RESOURCE_BUSY",nativeNotDispatched:true});
    try{await input.assertCurrent?.();return await operation();}finally{await resourceCoordinator.release(grant.lease.leaseId,grant.lease.generation);}
  },projectStore:projectCenterStore,projectCenter:projectCenterService,documentStoreFactory:async(projectId,project)=>new IaImmutableDocumentRevisionStore({documentRoot:await projectDocumentRootProvider(projectId),workspaceId:project.thinkerWorkspaceId}),ensureProject:async projectId=>ensureProjectRecordV2(await ensureProjectBootstrap(projectId)),ensureReady:async()=>{await projectWorkflowReady;if(!projectWorkflowStartupComplete)throw Object.assign(new Error("Проектное внедрение ещё восстанавливается."),{code:"PROJECT_WORKFLOW_NOT_READY"});}});
  advisorRuntime.activity=new AdvisorActivityService({runtime:advisorRuntime,projectCenter:projectCenterService,continuationStore:projectTurnReceipts});
  advisorRuntime.analysis.queueAdapter=advisorAnalysisQueueBoundary;
  advisorRuntime.canvasBridge.launchAdapters['project-workflow']=Object.assign(new(require('./advisor/workflow-steps').AdvisorWorkflowSteps)({store:projectCenterStore,center:projectCenterService}),advisorRuntime.canvasBridge.launchAdapters['project-workflow']);
  advisorRuntime.canvasBridge.launchAdapters["idea-architect"]=new(require("./advisor/idea-launch-adapter").AdvisorIdeaLaunchAdapter)({
    service:ideaArchitectService,
    resolveProject:async id=>{
      const saved=await projectCatalogService.resolveReadonly(id),runtime=projectRuntimeRegistry.get(String(id)),{physicalPath}=require("./multi-project/model-source-permissions");
      if(physicalPath(saved.sourceRoot)!==physicalPath(runtime.sourceRoot)||physicalPath(saved.canvasStoreRoot)!==physicalPath(runtime.canvasStoreRoot))throw Object.assign(Error("Корни проработки изменились."),{code:"STALE_PROJECT_CONTEXT"});return runtime;
    },
    runInProject:(context,operation)=>projectCommandContext.run(context,operation),
    withPreparation:require("./idea-architect/assistant-work").withPreparation(resourceCoordinator,()=>accountGenerationBarrier.generation())
  });
  advisorRuntime.canvasBridge.launchAdapters["ui-design"]=new(require("./advisor/ui-launch-adapter").AdvisorUiLaunchAdapter)({service:uiDesignService,resolveProject:id=>projectCatalogService.resolveReadonly(id),materials:advisorRuntime.materials,requests:advisorRuntime.conditionalRequests});
  advisorRuntime.canvasBridge.launchAdapters["project-logging"]=new(require("./advisor/logging-launch-adapter").AdvisorLoggingLaunchAdapter)({service:projectLoggingService,resolveProject:async id=>{
    const saved=await projectCatalogService.resolveReadonly(id),runtime=projectRuntimeRegistry.get(String(id)),{physicalPath}=require("./multi-project/model-source-permissions");
    if(physicalPath(saved.sourceRoot)!==physicalPath(runtime.sourceRoot)||physicalPath(saved.canvasStoreRoot)!==physicalPath(runtime.canvasStoreRoot))throw Object.assign(Error("Корни логирования изменились."),{code:"STALE_PROJECT_CONTEXT"});return runtime;
  }});
  advisorRuntime.canvasBridge.launchAdapters["project-autotests"]=new(require("./advisor/autotests-launch-adapter").AdvisorAutotestsLaunchAdapter)({service:projectAutotestsService,resolveProject:id=>projectCatalogService.resolveReadonly(id)});
  advisorRuntime.canvasBridge.launchAdapters['experimental-testing']=new(require('./advisor/experimental-launch-adapter').AdvisorExperimentalLaunchAdapter)({
    service:experimentalTestingService,
    resolveProject:async id=>{
      const saved=await projectCatalogService.resolveReadonly(id),runtime=projectRuntimeRegistry.get(String(id)),{physicalPath}=require('./multi-project/model-source-permissions');
      if(physicalPath(saved.sourceRoot)!==physicalPath(runtime.sourceRoot)||physicalPath(saved.canvasStoreRoot)!==physicalPath(runtime.canvasStoreRoot))throw Object.assign(Error('Корни Тестирования изменились.'),{code:'STALE_PROJECT_CONTEXT'});return runtime;
    },
    withPreparation:require('./advisor/experimental-launch-adapter').withPreparation(resourceCoordinator,()=>accountGenerationBarrier.generation())
  });
  advisorRuntime.canvasBridge.launchAdapters["project-cleanup"]=new(require("./advisor/cleanup-launch-adapter").AdvisorCleanupLaunchAdapter)({service:projectCleanupService,resolveProject:async id=>{
    const saved=await projectCatalogService.resolveReadonly(id),runtime=projectRuntimeRegistry.get(String(id)),{physicalPath}=require("./multi-project/model-source-permissions");
    if(physicalPath(saved.sourceRoot)!==physicalPath(runtime.sourceRoot)||physicalPath(saved.canvasStoreRoot)!==physicalPath(runtime.canvasStoreRoot))throw Object.assign(Error("Корни очистки изменились."),{code:"STALE_PROJECT_CONTEXT"});return runtime;
  }});
  advisorRuntime.canvasBridge.launchAdapters["project-content"]=new(require("./advisor/content-launch-adapter").AdvisorContentLaunchAdapter)({runtime:projectContentRuntime,resolveProject:async id=>{
    const saved=await projectCatalogService.resolveReadonly(id),runtime=projectRuntimeRegistry.get(String(id)),{physicalPath}=require("./multi-project/model-source-permissions");
    if(physicalPath(saved.sourceRoot)!==physicalPath(runtime.sourceRoot)||physicalPath(saved.canvasStoreRoot)!==physicalPath(runtime.canvasStoreRoot))throw Object.assign(Error("Корни Наполнения изменились."),{code:"STALE_PROJECT_CONTEXT"});return runtime;
  },selectedProfile:async id=>{const project=await projectCenterStore.readProjectReadonly(id),selected=modelCatalogService.getState();return {modelId:selected.selectedModelId,reasoningEffort:selected.selectedReasoningEffort,promptRevision:project?.projectCheckPolicy?.promptSelectionRevision||1};}});
  advisorRuntime.canvasBridge.launchAdapters["project-check"]=new(require("./advisor/checks-launch-adapter").AdvisorChecksLaunchAdapter)({
    service:projectCheckSessionService,
    resolveProject:async id=>{
      const saved=await projectCatalogService.resolveReadonly(id),runtime=projectRuntimeRegistry.get(String(id));
      const {physicalPath}=require("./multi-project/model-source-permissions");
      if(physicalPath(saved.sourceRoot)!==physicalPath(runtime.sourceRoot)||physicalPath(saved.canvasStoreRoot)!==physicalPath(runtime.canvasStoreRoot))throw Object.assign(Error("Корни проверки изменились."),{code:"STALE_PROJECT_CONTEXT"});
      return runtime;
    },
    runInProject:(runtime,operation)=>projectCommandContext.run(runtime,operation),
    selectedProfile:async()=>{
      if(modelCatalogService.getState().status!=="ready")await codexChatService.loadModels();
      const selected=modelCatalogService.getState(),model=selected.selectedModelId?modelCatalogService.exactModel(selected.selectedModelId):modelCatalogService.resolveModel(null);
      return {modelId:String(model?.id||""),reasoningEffort:String(modelCatalogService.resolveEffort(model,selected.selectedReasoningEffort)||"")};
    }
  });
  advisorRuntime.userRulesService=userRulesService;
  userRulesService.nativeProvider=()=>advisorRuntime.documents.list();
  userRulesService.nativeMutate=async(action,entry,request)=>{
    const n=entry.native;
    if(action==="archive")return advisorRuntime.workingDocuments.archive({document:n.document,entryId:n.entryId,expectedRevision:request.entryRevision??n.expectedRevision},{role:"user"});
    return advisorRuntime.workingDocuments.save({document:n.document,entryId:n.entryId,expectedRevision:request.entryRevision??n.expectedRevision,scope:n.scope,title:entry.title||"Правило",text:request.text},{role:"user"});
  };
  advisorRuntime.on("delivery-error",error=>journal({level:"warn",category:"advisor",action:"delivery-wait",message:"Доставка ожидает восстановления.",data:{code:error.code,reason:error.message}}));
  await advisorRuntime.initialize();
  advisorRuntime.conditionalRequests.start();
  advisorChatTransfer=new(require('./advisor/chat-transfer').AdvisorChatTransfer)({runtime:advisorRuntime,sourceReadonly:(request,context)=>codexChatService.readCapturedOrdinaryTransferReadonly(request,context),bindDelivery:({source,context,recipient,assertCurrent})=>codexChatService.bindCapturedOrdinaryDelivery(source,context,recipient,{assertCurrent}),resolveProjectReadonly:projectId=>projectCatalogService.resolveReadonly(projectId)});
  await advisorAnalysisQueueBoundary.adopt();
  if(!startupOwnerFailures.length)await adoptNativeAtStartup({ownerType:"native-queue"},()=>toolQueueCoordinator.recover());
  if(!startupOwnerFailures.length&&projectWorkflowStartupComplete){
    await usageStatisticsService.readRateLimits({reason:"tool-queue-startup",force:true}).catch(error=>journal({level:"warn",category:"codex",action:"provider-readiness-unconfirmed",message:"Доступ модели пока не подтверждён; модельная очередь остаётся закрытой.",data:{error:String(error?.message||error)}}));
    // Reconcile only addressed nonmodel Content metadata through the existing
    // broker before reopening any model dispatch. Native pauses/resources still
    // fence this short phase; an unavailable capture remains pending.
    contentStartupMetadataReady=true;
    try{await adoptNativeAtStartup({ownerType:"project-content-metadata"},()=>projectContentRuntime.retryPendingRecovery());}
    finally{contentStartupMetadataReady=false;}
    if(!startupOwnerFailures.length&&!projectWorkflowClosing){backendDispatchReady=true;await toolQueueCoordinator.setReady(true);await executionAdmissionBroker.refreshAdmission();await openProjectWorkflowAfterQueue();}
  }else journal({level:"error",category:"workspace",action:"native-startup-admission-closed",message:"Центр доступен для проверки. Запуск работ закрыт: восстановление native-владельцев не подтверждено.",data:{failedOwners:startupOwnerFailures.length,workflowReady:projectWorkflowStartupComplete}});
  advisorRuntime.on("analysis-result",event=>{void advisorRuntime.activityQueue.analysisResult(event).then(()=>advisorRuntime.publish()).catch(error=>journal({level:"warn",category:"advisor",action:"analysis-activity-failed",message:String(error?.message||error)}));});
  void advisorRuntime.reconcileActivity(projectCenterStore).catch(error=>journal({level:"warn",category:"advisor",action:"activity-reconcile-failed",message:String(error?.message||error)}));
  advisorVoiceController=new (require('./advisor/voice-controller').AdvisorVoiceController)({voiceSettings:voiceSettingsService,runtime:advisorRuntime,localeService,openWakeRoot:path.join(canvasStorage.dataRoot,'voice','openwakeword'),createHost:()=>{
    const host=new BrowserWindow({show:false,width:32,height:32,skipTaskbar:true,webPreferences:{preload:path.join(__dirname,'advisor-audio-host-preload.js'),contextIsolation:true,nodeIntegration:false,sandbox:true,webSecurity:true,backgroundThrottling:false,autoplayPolicy:'no-user-gesture-required'}});
    configureMainWindowMicrophone(host,path.join(__dirname,'advisor-audio-host.html'));secureWindow(host);host.ready=host.loadFile(path.join(__dirname,'advisor-audio-host.html'));return host;
  }});
  advisorVoiceController.uiPreferences=new (require('./advisor/ui-preferences').AdvisorUiPreferences)({dataRoot:path.join(canvasStorage.dataRoot,'advisor','v1'),accountGeneration:()=>advisorRuntime.accountGeneration(),accountKey:()=>{const account=codexConnectionService.authenticatedAccount,id=account?.accountId||account?.account_id||account?.email;return id?createHash('sha256').update(String(account.type||'chatgpt')+':'+String(id).toLowerCase()).digest('hex'):null;}});
  advisorVoiceController.overlay=new (require('./advisor/overlay').AdvisorOverlay)({controller:advisorVoiceController,BrowserWindow,screen:require('electron').screen,appRoot:__dirname,getMainWindow:()=>mainWindow,secureWindow});
  advisorIpcDisposer=registerAdvisorIpc({voiceSettingsService,voiceController:advisorVoiceController,ipcMain,getMainWindow:()=>mainWindow,runtime:advisorRuntime,dialog,readDialogText:readNativeDialog,projectCatalog:projectCatalogService,openWakeRoot:path.join(canvasStorage.dataRoot,"voice","openwakeword")});
  void advisorVoiceController.overlay.start().catch(error=>journal({level:"error",category:"advisor",action:"overlay-restore-failed",message:String(error.message)}));
  registerConnectionsIpc({ipcMain,getMainWindow:()=>mainWindow,credentialsService});
  ipcMain.handle("delete-confirmation:intent",event=>{
    const intent=activeDeleteIntent(event);
    return {path:intent.relativePath,kind:intent.kind==="directory"?"folder":"file",expiresAt:intent.expiresAt};
  });
  ipcMain.handle("delete-confirmation:cancel",event=>{
    activeDeleteIntent(event);
    deleteConfirmationIntents.delete(event.sender.id);
    if(deleteConfirmationWindow&&!deleteConfirmationWindow.isDestroyed())deleteConfirmationWindow.close();
    return {cancelled:true};
  });
  ipcMain.handle("delete-confirmation:confirm",async event=>{
    const intent=activeDeleteIntent(event);
    if(path.resolve(currentProjectRoot())!==intent.projectRoot)throw new Error("За время подтверждения был выбран другой проект.");
    const current=await codeMapService.projectTree(intent.projectRoot);
    const entry=(current.entries||[]).find(item=>item.path===intent.relativePath&&item.type===intent.kind);
    if(!entry)throw new Error("Объект уже отсутствует в проекте.");
    await shell.trashItem(intent.target);
    if(intent.kind==="directory"||["source","config","unsupported-executable"].includes(classifySourcePath(intent.relativePath).kind))
      await noteKnownSourceChange(intent.projectRoot);
    await codeMapService.reconcileDescriptions(intent.projectRoot);
    const result={trashed:true,path:intent.relativePath,kind:intent.kind};
    journal({level:"important",category:"code-map",action:"project-item-trashed",message:"Объект проекта отправлен в корзину после отдельного подтверждения.",projectRoot:intent.projectRoot,data:{path:intent.relativePath,kind:intent.kind}});
    deleteConfirmationIntents.delete(event.sender.id);
    if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send("code-map:item-trashed",result);
    if(deleteConfirmationWindow&&!deleteConfirmationWindow.isDestroyed())deleteConfirmationWindow.close();
    return result;
  });
  // Code-map explanations are deliberately a separate, cancellable read-only
  // activity. They do not share the ordinary chat thread and cannot modify
  // source files. The latest state is persisted with descriptions, so a
  // restart never leaves cards claiming that an interrupted run completed.
  const descriptionInstructions=require('./code-map-description-instructions');
  const descriptionJobKey = (scope,mode="project") => `${mode}:${scope?.kind || "project"}:${String(scope?.path || "")}`;
  const descriptionJobSnapshot = job => ({id:job.id,...(job.instructionSet?{instructionSet:job.instructionSet}:{}),...(job.activityOperationId&&job.activityAttemptId?{operationId:job.activityOperationId,attemptId:job.activityAttemptId}:{}),status:job.status,phase:job.phase || "queued",mode:job.mode==="code"?"code":"project",scope:job.scope,includeChanged:job.includeChanged!==false,modelId:job.modelId,reasoningEffort:job.reasoningEffort,startedAt:job.startedAt,updatedAt:job.updatedAt,metrics:job.metrics || {},activeThreadId:job.activeThreadId||null,activeItemPath:job.activeItemPath||null,error:job.error || null});
  const persistDescriptionJob = async (root, job) => {
    const store = await codeMapService.loadDescriptions(root);
    const key = descriptionJobKey(job.scope,job.mode);
    const saved=descriptionJobSnapshot(job),result=await codeMapService.saveDescriptions(root, {...store, jobs:{...(store.jobs || {}),[key]:saved}});
    notifyCodeMapCenterChange(root,{jobId:saved.id,operationId:saved.operationId,attemptId:saved.attemptId});return result;
  };
  const validDescriptionScope = (tree, requested = {}) => {
    const pathValue=String(requested.path || "").replace(/\\/g,"/").replace(/^\/+|\/+$/g,"");
    const kind=["project","folder","file"].includes(requested.kind)?requested.kind:(pathValue?"folder":"project");
    if(kind === "project") return {kind:"project",path:""};
    const entry=(tree.entries || []).find(item => item.path === pathValue);
    if(!entry || (kind === "file" && entry.type !== "file") || (kind === "folder" && entry.type !== "directory")) throw new Error("Выбранный объект больше не существует в проекте.");
    return {kind,path:pathValue};
  };
  const DESCRIPTION_FILE_CONTENT_LIMIT = 12_000;
  const DESCRIPTION_FILE_OUTLINE_LIMIT = 80;
  const DESCRIPTION_RELATED_FILE_LIMIT = 4;
  const DESCRIPTION_FOLDER_CONTEXT_LIMIT = 20_000;
  const descriptionRelatedPaths = (index,scope) => {
    if(!index?.files?.length || scope.kind === "project")return [];
    const pathById=new Map((index.files || []).map(item=>[item.id,item.path]));
    const scopedIds=new Set((index.files || []).filter(item=>descriptionScopeIncludes(scope,item.path)).map(item=>item.id));
    const related=new Set();
    for(const edge of index.edges || []){
      if(!["imports","re-exports","calls"].includes(edge.type))continue;
      const from=pathById.get(edge.from),to=pathById.get(edge.to);
      if(!from||!to)continue;
      if(scopedIds.has(edge.from) && !descriptionScopeIncludes(scope,to))related.add(to);
      if(scopedIds.has(edge.to) && !descriptionScopeIncludes(scope,from))related.add(from);
    }
    return [...related].sort((left,right)=>left.localeCompare(right,undefined,{numeric:true,sensitivity:"base"})).slice(0,DESCRIPTION_RELATED_FILE_LIMIT);
  };
  const descriptionParentPath = pathValue => {
    const normalized=String(pathValue || "").replace(/\\/g,"/").replace(/^\/+|\/+$/g,"");
    const separator=normalized.lastIndexOf("/");
    return separator<0?"":normalized.slice(0,separator);
  };
  const descriptionFileExcerpt = preview => {
    const source=String(preview?.content || "");
    if(source.length<=DESCRIPTION_FILE_CONTENT_LIMIT)return {content:source,truncated:false};
    const head=Math.floor(DESCRIPTION_FILE_CONTENT_LIMIT*.68),tail=DESCRIPTION_FILE_CONTENT_LIMIT-head;
    return {content:`${source.slice(0,head)}\n\n/* … middle of the file omitted … */\n\n${source.slice(-tail)}`,truncated:true};
  };
  const descriptionFileOutline = (index,filePath) => (index?.symbols || [])
    .filter(item=>item.filePath===filePath)
    .slice(0,DESCRIPTION_FILE_OUTLINE_LIMIT)
    .map(item=>`${item.kind} ${item.qualifiedName || item.name}${item.signature?` — ${item.signature}`:""}`)
    .join("\n");
  const descriptionRelatedSummary = (index,filePath,descriptions) => descriptionRelatedPaths(index,{kind:"file",path:filePath})
    .map(relatedPath=>{
      const item=descriptions?.files?.[relatedPath];
      return item?`${relatedPath}: ${item.description}`:relatedPath;
    })
    .join("\n");
  const descriptionFilePrompt = ({root,file,preview,index,descriptions,instructionSet}) => {
    const excerpt=descriptionFileExcerpt(preview);
    const outline=descriptionFileOutline(index,file.path);
    const related=descriptionRelatedSummary(index,file.path,descriptions);
    return {
      characters:excerpt.content.length+(outline?.length || 0)+(related?.length || 0),
      text:descriptionInstructions.render(instructionSet,'file',{
        root,path:file.path,language:preview.language||file.language||'plaintext',size:preview.size||file.size||0,
        outline:outline||'(not available)',related:related||'(not available)',
        truncation:excerpt.truncated?' (the middle was omitted)':'',content:excerpt.content||'(empty text file)'
      })
    };
  };
  const descriptionChildContext = (tree,folderPath,descriptions) => {
    const lines=[];
    for(const entry of tree.entries || []){
      if(descriptionParentPath(entry.path)!==folderPath)continue;
      const value=entry.type==="file"?descriptions?.files?.[entry.path]:descriptions?.folders?.[entry.path];
      lines.push(`[${entry.type==="file"?"file":"folder"}] ${entry.path}${value?` | ${value.russianName || value.officialName || ""} | ${value.role || ""} | ${value.description || ""}`:" | description unavailable"}`);
    }
    const joined=lines.join("\n");
    return {count:lines.length,text:joined.slice(0,DESCRIPTION_FOLDER_CONTEXT_LIMIT),truncated:joined.length>DESCRIPTION_FOLDER_CONTEXT_LIMIT};
  };
  const descriptionFolderPrompt = ({root,tree,folder,descriptions,instructionSet}) => {
    const context=descriptionChildContext(tree,folder.path,descriptions);
    return {
      characters:context.text.length,
      text:descriptionInstructions.render(instructionSet,'folder',{
        root,path:folder.path||'(project root)',name:folder.entry?.name||tree.rootName||'project',exactPath:JSON.stringify(folder.path),
        count:context.count,truncation:context.truncated?', context truncated':'',children:context.text||'(empty folder)'
      })
    };
  };
  const descriptionModelEntry = (state,kind,pathValue) => {
    const last=[...(state?.messages || [])].reverse().find(item=>item.role === "assistant" && !item.streaming);
    const parsed=parseJsonFromModel(last?.text || "");
    const entries=normalizeDescriptionItems(kind==="file"?parsed.files:parsed.folders,{allowRoot:pathValue===""});
    const exact=entries.find(item=>item.path===pathValue||(pathValue===""&&item.path==="."));
    const selected=exact||(pathValue===""?entries[0]:null);
    if(!selected)throw new Error(`Модель не вернула описание выбранного ${kind==="file"?"файла":"каталога"} ${pathValue || "проекта"}.`);
    return {...selected,path:pathValue};
  };
  const localFileDescription = (file,preview) => {
    const kind=preview?.kind || "binary";
    const labels={
      image:["Изображение","image asset"],
      pdf:["PDF-документ","document"],
      media:["Медиафайл","media asset"],
      binary:["Бинарный файл","binary asset"]
    };
    const [russianName,role]=labels[kind] || labels.binary;
    return {
      path:file.path,
      officialName:file.name || path.basename(file.path),
      englishName:file.name || path.basename(file.path),
      russianName,
      description:`Файл «${file.name || path.basename(file.path)}» хранит ${kind==="image"?"изображение":kind==="pdf"?"документ PDF":kind==="media"?"медиаданные":"данные в бинарном формате"}. Его содержимое не отправляется текстовой модели и учитывается в структуре проекта по типу, имени и размеру.`,
      responsibilities:["Хранит проектный ресурс","Учитывается в структуре проекта"],
      role
    };
  };
  const updateDescriptionJob = async (root,job,phase,metrics={}) => {
    job.phase=phase;job.metrics={...(job.metrics || {}),...metrics};job.updatedAt=new Date().toISOString();
    await persistDescriptionJob(root,job);
    if(job.taskId)await llmActivityService.progress(root,job.taskId,{...job.metrics,current:job.metrics.current,usage:job.metrics.usage}).catch(()=>{});
  };
  const ensureDescriptionActivity=async(root,job)=>{
    if(job.taskId)return job.taskId;
    const scopeName=job.scope?.path||job.scope?.id||"весь проект",operationLabel=job.mode==="code"?"Расшифровка кода":"Расшифровка файлов и папок";
    const activity=await llmActivityService.start(root,{title:`${operationLabel}: ${scopeName}`,description:job.mode==="code"?"Определить назначение файлов и функций выбранной области карты кода.":"Создать понятные названия и описания файлов и папок выбранной области.",operationType:job.mode==="code"?"code-map-code-description":"code-map-description",operationLabel,source:"code-map",modelId:job.modelId,reasoningEffort:job.reasoningEffort,accessMode:"readOnly",total:job.metrics?.total||0,current:job.metrics?.current?.path||null,payload:{descriptionJobId:job.id,scope:job.scope,includeChanged:job.includeChanged}});
    job.taskId=activity.id;job.activityOperationId=activity.operationId||null;job.activityAttemptId=activity.attemptId||null;await persistDescriptionJob(root,job);return job.taskId;
  };
  const runDescriptionTurn=async(root,job,itemPath,prompt,role,catalog)=>{
    const threadId=job.activeItemPath===itemPath?job.activeThreadId:null;
    const projectId=workflowStore.paths(root).projectId,sourceRoot=await fs.realpath(root);
    let accepted;job.modelPending=true;try{accepted=await runToolModelTurn({projectId,ownerType:"auxiliary",ownerId:job.id,turnOwnerId:`code-map:${job.id}:${role}:${randomUUID()}`,confirmNativeEffect:confirmNativeModelCompletion,commandFingerprint:job.activityOperationId&&job.activityAttemptId?require('./code-map-description-queue').descriptionInvocationFingerprint(root,{operationId:job.activityOperationId,attemptId:job.activityAttemptId,jobId:job.id,jobType:job.mode==='code'?'code-map-code-description':'code-map-description'}):null,signal:job.controller.signal,fallbackClaims:[{resourceRoot:sourceRoot,namespace:"project-baseline",domain:"source",mode:"read",confidence:"exact"}]},()=>codexChatService.sendTaskMessage({text:prompt},{instructionScope:"role-isolated",ownerKind:"code-map",userRulesLocale:job.instructionSet?.locale,role,
      modelId:job.modelId||catalog.selectedModelId,reasoningEffort:job.reasoningEffort||catalog.selectedReasoningEffort,
      accessMode:"readOnly",projectRoot:root,workingDirectory:root,turnTimeoutMs:CODEX_CONFIG.taskTurnTimeoutMs,
      signal:job.controller.signal,threadId:threadId||undefined,requireExistingThread:Boolean(threadId),
      onThreadSelected:async selected=>{job.activeThreadId=selected;job.activeItemPath=itemPath;await persistDescriptionJob(root,job);}
    }));}finally{job.modelPending=false;}
    // Retain only an optional native observation after the real turn completed.
    // A journal fault must never retry the model or change its native outcome.
    try{await codeMapService.saveDescriptionTurn(root,{projectId,jobId:job.id,operationId:job.activityOperationId,attemptId:job.activityAttemptId},{...accepted,requestText:prompt,role,itemPath});}
    catch(error){try{journal({level:"warn",category:"code-map",action:"description-turn-history-unavailable",message:"Не удалось сохранить дополнительную запись хода Карты кода.",projectRoot:root,data:{jobId:job.id,code:error.code||"CODE_MAP_TURN_HISTORY_UNAVAILABLE"}});}catch{}}
    return accepted;
  };
  const saveDescriptionValue = async (root,job,item,value) => {
    const collection=item.kind==="file"?"files":"folders";
    const latest=await codeMapService.loadDescriptions(root);
    return codeMapService.saveDescriptions(root,{
      ...latest,
      generatedAt:new Date().toISOString(),
      modelId:job.modelId,
      reasoningEffort:job.reasoningEffort,
      [collection]:{...(latest[collection] || {}),[item.path]:value}
    });
  };
  const CODE_INSIGHT_SYMBOL_LIMIT=160;
  const codeInsightSymbolsForFile=(index,filePath)=>(index?.symbols||[])
    .filter(item=>item.filePath===filePath&&!(["project","folder","file"].includes(item.kind)))
    .sort((left,right)=>(left.classification?.significance==="trivial")-(right.classification?.significance==="trivial")||(left.startLine||0)-(right.startLine||0)||(left.name||"").localeCompare(right.name||""))
    .slice(0,CODE_INSIGHT_SYMBOL_LIMIT);
  const codeInsightPrompt=({root,file,preview,index,instructionSet})=>{
    const excerpt=descriptionFileExcerpt(preview),symbols=codeInsightSymbolsForFile(index,file.path),outline=symbols.map(item=>`${item.id}\t${item.kind}\t${item.qualifiedName||item.name}\t${item.signature||""}`).join("\n");
    return {
      characters:excerpt.content.length+outline.length,
      symbols,
      text:descriptionInstructions.render(instructionSet,'code',{
        root,path:file.path,language:preview.language||file.language||'plaintext',size:preview.size||file.size||0,
        count:symbols.length,symbols:outline||'(no meaningful symbols; return an empty symbols array)',
        truncation:excerpt.truncated?' (the middle was omitted)':'',content:excerpt.content||'(empty text file)'
      })
    };
  };
  const saveCodeInsightValue=async(root,job,file,value)=>{
    const latest=await codeMapService.loadDescriptions(root),previousSymbols=latest.code?.symbols||{},symbols=Object.fromEntries(Object.entries(previousSymbols).filter(([,entry])=>entry?.filePath!==file.path));
    for(const entry of value.symbols||[])symbols[entry.id]=entry;
    return codeMapService.saveDescriptions(root,{
      ...latest,
      code:{...(latest.code||{}),generatedAt:new Date().toISOString(),modelId:job.modelId,reasoningEffort:job.reasoningEffort,files:{...(latest.code?.files||{}),[file.path]:value.file},symbols}
    });
  };
  const runCodeMapInsightJob=async(root,job)=>{
    const catalog=modelCatalogService.getState(),tree=await codeMapService.projectTree(root),scope=validDescriptionScope(tree,job.scope),mapDocument=await codeMapService.load(root),index=mapDocument?.index;
    if(!index?.files)throw new Error("Сначала просканируйте карту кода.");
    const treeFiles=new Map((tree.entries||[]).filter(item=>item.type==="file").map(item=>[item.path,item]));
    const queue=(index.files||[]).filter(file=>descriptionScopeIncludes(scope,file.path)&&codeInsightSymbolsForFile(index,file.path).length>0).sort((left,right)=>left.path.localeCompare(right.path,undefined,{numeric:true,sensitivity:"base"}));
    let descriptions=await codeMapService.loadDescriptions(root),usage={inputTokens:0,outputTokens:0,totalTokens:0},processed=0,skipped=0,skippedChanged=0,failed=0;
    const errors=[];
    await updateDescriptionJob(root,job,"preparing",{total:queue.length,completed:0,processed,skipped,skippedChanged,failed,usage,current:null});
    for(let indexInQueue=0;indexInQueue<queue.length;indexInQueue++){
      if(job.requestedAction==="pause")throw new Error("Description job paused after its current item.");
      if(job.controller.signal.aborted)throw new Error(`Description job ${String(job.controller.signal.reason||"interrupted")}.`);
      const file=queue[indexInQueue],position=indexInQueue+1,treeEntry=treeFiles.get(file.path)||file,previous=descriptions.code?.files?.[file.path];
      await updateDescriptionJob(root,job,"preparing",{position,total:queue.length,current:{kind:"code",path:file.path}});
      try{
        const fingerprint=descriptionFileFingerprint(treeEntry);let value=null,itemUsage=null,wasSkipped=false,skipReason="";
        if(previous&&job.includeChanged===false){wasSkipped=true;skipReason=previous.fingerprint===fingerprint?"unchanged":"changed-policy";}
        else if(previous?.fingerprint===fingerprint){wasSkipped=true;skipReason="unchanged";}
        else{
          const preview=await codeMapService.readProjectFile(root,file.path),contentHash=String(preview.hash||"");
          if(preview.kind!=="text"){wasSkipped=true;skipReason="unsupported";}
          else if(previous?.contentHash&&contentHash&&previous.contentHash===contentHash){value={file:{...previous,fingerprint,contentHash},symbols:Object.values(descriptions.code?.symbols||{}).filter(item=>item.filePath===file.path)};wasSkipped=true;skipReason="unchanged";}
          else{
            const prompt=codeInsightPrompt({root,file,preview,index,instructionSet:job.instructionSet});
            await updateDescriptionJob(root,job,"model",{position,total:queue.length,current:{kind:"code",path:file.path},characters:prompt.characters,symbols:prompt.symbols.length});
            await ensureDescriptionActivity(root,job);const state=await runDescriptionTurn(root,job,file.path,prompt.text,"code-insight",catalog);
            if(job.controller.signal.aborted)throw new Error(`Description job ${String(job.controller.signal.reason||"interrupted")}.`);
            itemUsage=state?.usage||null;const parsed=codeInsightModelResult(state,file,prompt.symbols);value={file:{...parsed.file,fingerprint,contentHash,symbolIds:parsed.symbols.map(item=>item.id)},symbols:parsed.symbols};
          }
        }
        if(value){await updateDescriptionJob(root,job,"saving",{position,total:queue.length,current:{kind:"code",path:file.path}});descriptions=await saveCodeInsightValue(root,job,file,value);}
        if(wasSkipped){skipped++;if(skipReason==="changed-policy")skippedChanged++;}else processed++;
        usage=addUsage(usage,itemUsage||{});
      }catch(error){
        if(job.controller.signal.aborted)throw error;
        failed++;errors.push({kind:"code",path:file.path,message:String(error?.message||error).slice(0,500)});if(errors.length>20)errors.shift();
      }
      await updateDescriptionJob(root,job,"preparing",{position,total:queue.length,completed:position,processed,skipped,skippedChanged,failed,usage,errors:[...errors],current:position<queue.length?{kind:"code",path:queue[position].path}:null});
      if(job.activeItemPath===file.path){job.activeItemPath=null;job.activeThreadId=null;await persistDescriptionJob(root,job);}
    }
    const completedAt=new Date().toISOString(),totalMs=Date.now()-Date.parse(job.startedAt);
    job.status="completed";job.phase="completed";job.updatedAt=completedAt;job.metrics={...(job.metrics||{}),completed:queue.length,processed,skipped,skippedChanged,failed,usage,errors,current:null,totalMs};
    descriptions=await codeMapService.reconcileDescriptions(root);
    descriptions=await codeMapService.saveDescriptions(root,{...descriptions,code:{...(descriptions.code||{}),generatedAt:completedAt,modelId:job.modelId,reasoningEffort:job.reasoningEffort},jobs:{...(descriptions.jobs||{}),[descriptionJobKey(scope,"code")]:{...descriptionJobSnapshot({...job,scope}),completedAt}}});
    journal({level:failed?"error":"important",category:"code-map",action:"code-insight-job-completed",message:failed?"Расшифровка кода завершена с отдельными ошибками.":"Расшифровка назначения кода завершена.",projectRoot:root,data:{scope,modelId:job.modelId,reasoningEffort:job.reasoningEffort,metrics:job.metrics}});
    return descriptions;
  };
  const runCodeMapDescriptionJob = async (root, job) => {
    if(job.mode==="code")return runCodeMapInsightJob(root,job);
    const catalog=modelCatalogService.getState();
    const tree=await codeMapService.projectTree(root);
    const scope=validDescriptionScope(tree,job.scope);
    const mapDocument=await codeMapService.load(root).catch(()=>null);
    const index=mapDocument?.index || null;
    const queue=descriptionQueue(tree,scope);
    const fileEntries=(tree.entries || []).filter(item=>item.type==="file");
    const changedPaths=new Set();
    let descriptions=await codeMapService.loadDescriptions(root);
    let usage={inputTokens:0,outputTokens:0,totalTokens:0};
    let processed=0,skipped=0,skippedChanged=0,failed=0,local=0;
    const errors=[];
    await updateDescriptionJob(root,job,"preparing",{total:queue.length,completed:0,processed,skipped,skippedChanged,failed,local,usage,current:null});
    for(let indexInQueue=0;indexInQueue<queue.length;indexInQueue++){
      if(job.requestedAction==="pause")throw new Error("Description job paused after its current item.");
      if(job.controller.signal.aborted)throw new Error(`Description job ${String(job.controller.signal.reason || "interrupted")}.`);
      const item=queue[indexInQueue],position=indexInQueue+1;
      await updateDescriptionJob(root,job,"preparing",{position,total:queue.length,current:{kind:item.kind,path:item.path}});
      try{
        const previous=item.kind==="file"?descriptions.files?.[item.path]:descriptions.folders?.[item.path];
        let fingerprint="",currentContentHash="",value=null,itemUsage=null,wasSkipped=false,skipReason="",wasLocal=false;
        if(item.kind==="file"){
          fingerprint=descriptionFileFingerprint(item.entry);
          if(previous&&job.includeChanged===false){
            wasSkipped=true;skipReason=previous.fingerprint===fingerprint?"unchanged":"changed-policy";
          }else if(previous?.fingerprint===fingerprint){
            wasSkipped=true;skipReason="unchanged";
          }else{
            let preview=null;
            try{preview=await codeMapService.readProjectFile(root,item.path);}
            catch(error){
              if(Number(item.entry.size)>25*1024*1024)preview={kind:"binary",hash:"",size:item.entry.size || 0};
              else throw error;
            }
            currentContentHash=String(preview.hash || "");
            if(previous?.contentHash&&currentContentHash&&previous.contentHash===currentContentHash){
              value={...previous,fingerprint,contentHash:currentContentHash};
              wasSkipped=true;skipReason="unchanged";
            }else if(preview.kind!=="text"){
              value={...localFileDescription(item.entry,preview),fingerprint,contentHash:currentContentHash};
              wasLocal=true;
            }else{
              const prompt=descriptionFilePrompt({root,file:item.entry,preview,index,descriptions,instructionSet:job.instructionSet});
              await updateDescriptionJob(root,job,"model",{position,total:queue.length,current:{kind:item.kind,path:item.path},characters:prompt.characters});
              await ensureDescriptionActivity(root,job);const state=await runDescriptionTurn(root,job,item.path,prompt.text,item.kind==="file"?"file-description":"folder-description",catalog);
              if(job.controller.signal.aborted)throw new Error(`Description job ${String(job.controller.signal.reason || "interrupted")}.`);
              itemUsage=state?.usage || null;
              value={...descriptionModelEntry(state,"file",item.path),fingerprint,contentHash:currentContentHash};
            }
          }
        }else{
          fingerprint=descriptionFolderFingerprint(item.path,fileEntries);
          currentContentHash=folderContentHash(item.path,fileEntries,descriptions);
          const childChanged=[...changedPaths].some(changed=>item.path?changed.startsWith(`${item.path}/`):true);
          if(previous&&job.includeChanged===false){
            wasSkipped=true;skipReason=previous.fingerprint===fingerprint?"unchanged":"changed-policy";
          }else if(!childChanged&&previous?.fingerprint===fingerprint){
            wasSkipped=true;skipReason="unchanged";
          }else if(!childChanged&&previous?.contentHash&&previous.contentHash===currentContentHash){
            value={...previous,fingerprint,contentHash:currentContentHash};
            wasSkipped=true;skipReason="unchanged";
          }else{
            const prompt=descriptionFolderPrompt({root,tree,folder:item,descriptions,instructionSet:job.instructionSet});
            await updateDescriptionJob(root,job,"model",{position,total:queue.length,current:{kind:item.kind,path:item.path},characters:prompt.characters});
            await ensureDescriptionActivity(root,job);const state=await runDescriptionTurn(root,job,item.path,prompt.text,item.kind==="file"?"file-description":"folder-description",catalog);
            if(job.controller.signal.aborted)throw new Error(`Description job ${String(job.controller.signal.reason || "interrupted")}.`);
            itemUsage=state?.usage || null;
            value={...descriptionModelEntry(state,"folder",item.path),fingerprint,contentHash:currentContentHash};
          }
        }
        if(value){
          await updateDescriptionJob(root,job,"saving",{position,total:queue.length,current:{kind:item.kind,path:item.path}});
          descriptions=await saveDescriptionValue(root,job,item,value);
        }
        if(wasSkipped){skipped++;if(skipReason==="changed-policy")skippedChanged++;}
        else{
          processed++;
          changedPaths.add(item.path);
          if(wasLocal)local++;
        }
        usage=addUsage(usage,itemUsage || {});
      }catch(error){
        if(job.controller.signal.aborted)throw error;
        failed++;
        errors.push({kind:item.kind,path:item.path,message:String(error?.message || error).slice(0,500)});
        if(errors.length>20)errors.shift();
      }
      await updateDescriptionJob(root,job,"preparing",{position,total:queue.length,completed:position,processed,skipped,skippedChanged,failed,local,usage,errors:[...errors],current:position<queue.length?{kind:queue[position].kind,path:queue[position].path}:null});
      if(job.activeItemPath===item.path){job.activeItemPath=null;job.activeThreadId=null;await persistDescriptionJob(root,job);}
    }
    const completedAt=new Date().toISOString(),totalMs=Date.now()-Date.parse(job.startedAt);
    job.status="completed";job.phase="completed";job.updatedAt=completedAt;job.metrics={...(job.metrics || {}),completed:queue.length,processed,skipped,skippedChanged,failed,local,usage,errors,current:null,totalMs};
    await aiSafetyService.recordUsage(root,usage,{modelId:job.modelId,operation:job.mode==="code"?"code-description":"project-description"});
    descriptions=await codeMapService.reconcileDescriptions(root);
    descriptions=await codeMapService.saveDescriptions(root,{...descriptions,generatedAt:completedAt,modelId:job.modelId,reasoningEffort:job.reasoningEffort,jobs:{...(descriptions.jobs || {}),[descriptionJobKey(scope,"project")]:{...descriptionJobSnapshot({...job,scope}),completedAt}}});
    journal({level:failed?"error":"important",category:"code-map",action:"description-job-completed",message:failed?"Расшифровка завершена с отдельными ошибками.":"Расшифровка карты кода завершена.",projectRoot:root,data:{scope,modelId:job.modelId,reasoningEffort:job.reasoningEffort,metrics:job.metrics}});
    return descriptions;
  };
  ipcMain.handle("code-map:description-job-status",async()=>{
    const root=currentProjectRoot(),store=await codeMapService.loadDescriptions(root),active=codeMapDescriptionJobs.get(root);
    // Return the persisted store together with the live job.  A completed
    // job is removed from memory immediately, so this gives the renderer the
    // saved descriptions in the same refresh that reports completion.
    return {jobs:store.jobs || {},descriptions:store,active:active ? descriptionJobSnapshot(active) : null};
  });
  async function startCodeMapDescriptionJob(root,options,acceptedResume=null){
    if(projectWorkflowClosing)throw Object.assign(new Error("Canvas закрывается."),{code:"ADMISSION_CLOSED"});
    if(codeMapDescriptionJobs.has(root)) return {started:false,active:descriptionJobSnapshot(codeMapDescriptionJobs.get(root))};
    if(!acceptedResume)aiSafetyService.approve(root,{approvalId:options.approvalId,confirmed:Boolean(options.confirmed)});
    const tree=await codeMapService.projectTree(root),scope=validDescriptionScope(tree,options.scope || {}),catalog=modelCatalogService.getState(),mode=options.mode==="code"?"code":"project";
    const previous=(await codeMapService.loadDescriptions(root)).jobs?.[descriptionJobKey(scope,mode)],resume=previous&&["paused","stopped"].includes(previous.status)?previous:null;
    if(projectWorkflowClosing||acceptedResume&&resume?.id!==acceptedResume.id||resume&&appShutdownCoordinator.holdsCodeMap(resume.id))return {started:false};
    if(codeMapDescriptionJobs.has(root)) return {started:false,active:descriptionJobSnapshot(codeMapDescriptionJobs.get(root))};
    const instructionSet=resume?resume.instructionSet??null:descriptionInstructions.capture(localeService.snapshot().locale);
    descriptionInstructions.resolve(instructionSet);
    const job={instructionSet,id:resume?.id||`code-map-description-${Date.now()}`,mode,scope,includeChanged:options.includeChanged!==false,status:"running",phase:"preparing",modelId:String(options.modelId || catalog.selectedModelId || ""),reasoningEffort:String(options.reasoningEffort || catalog.selectedReasoningEffort || ""),startedAt:resume?.startedAt||new Date().toISOString(),updatedAt:new Date().toISOString(),metrics:resume?.metrics||{},activeThreadId:resume?.activeThreadId||null,activeItemPath:resume?.activeItemPath||null,controller:new AbortController(),requestedAction:null,error:null,taskId:null};
    Object.defineProperty(job,'executionProjectId',{value:workflowStore.paths(root).projectId});
    codeMapDescriptionJobs.set(root,job);
    try{await persistDescriptionJob(root,job);}catch(error){if(codeMapDescriptionJobs.get(root)===job)codeMapDescriptionJobs.delete(root);throw error;}
    journal({level:"work",category:"code-map",action:"description-job-started",message:mode==="code"?"Запущена отдельная расшифровка назначения кода.":"Запущена расшифровка файлов и папок карты кода.",projectRoot:root,data:{mode,scope,includeChanged:job.includeChanged,modelId:job.modelId,reasoningEffort:job.reasoningEffort}});
    job.localCallbackActive=true;
    job.promise=runCodeMapDescriptionJob(root,job).then(async result=>{if(job.taskId)await llmActivityService.finish(root,job.taskId,{status:"completed",total:job.metrics.total,completed:job.metrics.completed,usage:job.metrics.usage,modelId:job.modelId,reasoningEffort:job.reasoningEffort,summary:job.metrics.failed?`Расшифровка завершена: ${job.metrics.completed||0} объектов, ошибок ${job.metrics.failed}.`:`Расшифровка завершена: ${job.metrics.completed||0} объектов.`});return result;}).catch(async error=>{
      const status=job.requestedAction === "pause" ? "paused" : job.requestedAction === "stop" ? "stopped" : "failed";
      job.status=status;job.error=status === "failed" ? String(error?.message || error) : null;job.updatedAt=new Date().toISOString();
      await persistDescriptionJob(root,job);
      if(job.taskId){if(status==="paused")llmActivityService.requestAction(job.taskId,"pause");else if(status==="stopped")llmActivityService.requestAction(job.taskId,"stop");
      await llmActivityService.finish(root,job.taskId,{status:status==="failed"?"failed":"interrupted",error:job.error,total:job.metrics.total,completed:job.metrics.completed,usage:job.metrics.usage,modelId:job.modelId,reasoningEffort:job.reasoningEffort}).catch(()=>{});}
      journal({level:status === "failed" ? "error" : "important",category:"code-map",action:`description-job-${status}`,message:status === "failed" ? "Расшифровка карты кода завершилась ошибкой." : "Расшифровка карты кода остановлена.",projectRoot:root,data:{scope:job.scope,error:job.error}});
    }).finally(()=>{job.localCallbackActive=false;if(codeMapDescriptionJobs.get(root)===job)codeMapDescriptionJobs.delete(root);});
    return {started:true,active:descriptionJobSnapshot(job)};
  }
  ipcMain.handle("code-map:description-job-start",(_event,options={})=>startCodeMapDescriptionJob(currentProjectRoot(),options));
  ipcMain.handle("code-map:description-job-pause",async()=>{
    const root=currentProjectRoot(),job=codeMapDescriptionJobs.get(root);if(!job)return {changed:false};
    job.requestedAction="pause";job.status="pausing";job.updatedAt=new Date().toISOString();if(job.taskId)llmActivityService.requestAction(job.taskId,"pause");await persistDescriptionJob(root,job);return {changed:true,active:descriptionJobSnapshot(job)};
  });
  ipcMain.handle("code-map:description-job-stop",async()=>{
    const root=currentProjectRoot(),job=codeMapDescriptionJobs.get(root);if(!job)return {changed:false};
    job.requestedAction="stop";job.status="stopping";job.updatedAt=new Date().toISOString();llmActivityService.requestAction(job.taskId,"stop");await persistDescriptionJob(root,job);job.controller.abort("stop");return {changed:true,active:descriptionJobSnapshot(job)};
  });
  ipcMain.handle("ui:set-zoom-factor",(event,value)=>{
    const factor=Math.max(.8,Math.min(1.3,Number(value)||1));
    event.sender.setZoomFactor(factor);
    if(BrowserWindow.fromWebContents(event.sender)===mainWindow)applyMainTitleBarTheme();
    return {factor};
  });
  ipcMain.handle("ui:set-titlebar-theme",(event,value={})=>{
    const window=BrowserWindow.fromWebContents(event.sender);
    if(!window||window!==mainWindow||window.isDestroyed())return {applied:false};
    const color=/^#[0-9a-f]{6}$/i.test(String(value.color||""))?String(value.color):"#151c2e";
    const symbolColor=/^#[0-9a-f]{6}$/i.test(String(value.symbolColor||""))?String(value.symbolColor):"#eef3ff";
    mainTitleBarTheme={color,symbolColor};
    return applyMainTitleBarTheme();
  });
  ipcMain.handle("ui:window-state",event=>{
    const window=BrowserWindow.fromWebContents(event.sender);
    if(!window||window!==mainWindow||window.isDestroyed())return {maximized:false,fullScreen:false};
    return {maximized:window.isMaximized(),fullScreen:window.isFullScreen()};
  });
  ipcMain.on("ui:window-control",(event,action)=>{
    const window=BrowserWindow.fromWebContents(event.sender);
    if(!window||window!==mainWindow||window.isDestroyed())return;
    if(action==="minimize")window.minimize();
    else if(action==="toggle-maximize")window.isMaximized()?window.unmaximize():window.maximize();
    else if(action==="close")window.close();
  });
  ipcMain.handle("app:close-action",async(event,action)=>{
    if(event.sender!==mainWindow?.webContents||!appShutdownCoordinator)return {accepted:false};
    if(action==="retry")void appShutdownCoordinator.retry();
    else if(action==="force")void appShutdownCoordinator.force();
    else return {accepted:false};
    return {accepted:true,state:appShutdownCoordinator.snapshot()};
  });
  ipcMain.handle("app:renderer-recovery-action",async(event,action)=>{
    if(event.sender!==mainWindow?.webContents||!mainWindow.webContents.getURL().includes("crash-recovery.html"))return {accepted:false};
    if(!["reopen","safe-mode"].includes(action))return {accepted:false};
    rendererRecoveryShowing=false;
    await mainWindow.loadFile(path.join(__dirname,"index.html"),action==="safe-mode"?{query:{safeMode:"1"}}:undefined);
    return {accepted:true,mode:action};
  });
  ipcMain.handle("recovery:save-snapshot",async(_event,payload={})=>recoveryService.saveSnapshot(currentProjectRoot(),payload.projectJson,{reason:payload.reason||"idle"}));
  ipcMain.handle("recovery:inspect",async(_event,payload={})=>recoveryService.inspect(currentProjectRoot(),payload.durableProjectJson||""));
  ipcMain.handle("recovery:read",async(_event,id)=>recoveryService.readSnapshot(currentProjectRoot(),id||null));
  ipcMain.handle("recovery:discard",async()=>recoveryService.discard(currentProjectRoot()));
  ipcMain.handle("recovery:mark-durable",async(_event,projectJson,options={})=>recoveryService.markDurable(currentProjectRoot(),projectJson,options||{}));
  ipcMain.handle("app:complete-close-save",async(event,payload={})=>{
    if(event.sender!==mainWindow?.webContents)return {accepted:false};
    const requestId=String(payload.requestId||""),pending=pendingCloseSaveRequests.get(requestId);
    if(!pending)return {accepted:false};
    setImmediate(()=>pending.complete({saved:Boolean(payload.saved),message:String(payload.message||"")}));
    return {accepted:true};
  });
  ipcMain.handle("app:save-detached-draft",async(event,payload={})=>{
    if(event.sender!==mainWindow?.webContents||!pendingCloseSaveRequests.has(String(payload.requestId||"")))return {saved:false};
    const {projectJson}=payload;
    if(typeof projectJson!=="string"||Buffer.byteLength(projectJson)>32*1024*1024)throw Error("Черновик полотна слишком велик.");
    const draft=JSON.parse(projectJson);
    if(!Array.isArray(draft.nodes)||!draft.canvas)throw Error("Не удалось прочитать черновик полотна.");
    await detachedDraftStore.write({projectJson});
    return {saved:true};
  });
  ipcMain.handle("app:save-project-close-draft",async(event,payload={})=>{
    if(event.sender!==mainWindow?.webContents||!pendingCloseSaveRequests.has(String(payload.requestId||"")))return {saved:false};
    const runtime=projectRuntimeRegistry.get(String(payload.binding?.projectId||""),{epoch:payload.binding?.contextEpoch,allowClosing:true});
    const {physicalPath}=require("./multi-project/model-source-permissions");
    if(!Number.isInteger(payload.binding?.contextEpoch)||physicalPath(payload.projectRoot)!==physicalPath(runtime.sourceRoot))throw Error("Вкладка проекта ещё переключается. Повторите сохранение.");
    const {sourceDraft,projectJson}=payload;
    await Promise.all([
      projectJson===null?recoveryService.markDurable(runtime.sourceRoot,payload.durableProjectJson||""):recoveryService.saveSnapshot(runtime.sourceRoot,projectJson,{reason:"before-close"}),
      sourceDraft?recoveryService.saveSourceDraft(runtime.sourceRoot,sourceDraft.relativePath,sourceDraft.content):null
    ]);
    return {saved:true};
  });
  ipcMain.handle("app:read-detached-draft",async event=>{
    if(event.sender!==mainWindow?.webContents)return null;
    return (await detachedDraftStore.read(null))?.projectJson||null;
  });
  ipcMain.handle("recovery:save-source-draft",async(_event,payload={})=>recoveryService.saveSourceDraft(currentProjectRoot(),payload.relativePath,payload.content));
  ipcMain.handle("recovery:read-source-draft",async(_event,payload={})=>recoveryService.readSourceDraft(currentProjectRoot(),payload.relativePath,payload.currentHash));
  ipcMain.handle("recovery:discard-source-draft",async(_event,relativePath)=>recoveryService.discardSourceDraft(currentProjectRoot(),relativePath));
  ipcMain.handle("git:status",async()=>gitChangeService.status(currentProjectRoot()));
  ipcMain.handle("git:summary-readonly",async()=>gitChangeService.summaryReadonly(currentProjectRoot()));
  ipcMain.handle("codex:account-limits-readonly",()=>({limits:usageStatisticsService.accountSnapshotReadonly(),access:{confirmedReady:providerAccessBinding?.isReady()===true,accountGeneration:Number(accountGenerationBarrier?.generation?.()??0)}}));
  usageStatisticsService.on('changed',()=>{if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('codex:account-limits-changed',{accountGeneration:Number(accountGenerationBarrier?.generation?.()??0)});});
  ipcMain.handle("git:refs",async()=>gitChangeService.refs(currentProjectRoot()));
  ipcMain.handle("git:summary",async(_event,options={})=>gitChangeService.summary(currentProjectRoot(),options));
  ipcMain.handle("git:diff",async(_event,options={})=>gitChangeService.diff(currentProjectRoot(),options));
  ipcMain.handle("ai-safety:settings",async()=>aiSafetyService.settings());
  ipcMain.handle("ai-safety:update-settings",async(_event,patch={})=>aiSafetyService.updateSettings(patch));
  ipcMain.handle("ai-safety:preflight",async(_event,options={})=>aiSafetyService.preflight(currentProjectRoot(),options));
  ipcMain.handle("ai-safety:message-preflight",async(_event,options={})=>aiSafetyService.messagePreflight(projectContextService?.getContext().currentProjectDirectory||app.getPath("userData"),options));
  ipcMain.handle("ai-safety:approve",async(_event,options={})=>({approved:aiSafetyService.approve(projectContextService?.getContext().currentProjectDirectory||app.getPath("userData"),options)}));
  ipcMain.handle("release:info",async()=>releaseService.info());
  ipcMain.handle("release:check-update",async()=>{
    const feed=String(process.env.VSC_UPDATE_FEED_URL||"").trim();
    if(!app.isPackaged||!feed)return {configured:false,message:"Канал обновлений не настроен для этой сборки."};
    autoUpdater.setFeedURL({url:feed});
    const result=await runUpdateCheck();
    return {configured:true,checking:true,updateInfo:result?.updateInfo||null};
  });
  ipcMain.handle("release:export-support",async()=>{
    const selected=await dialog.showSaveDialog(mainWindow,{title:readNativeDialog()('supportSave'),defaultPath:`visual-structure-support-${new Date().toISOString().slice(0,10)}.json`,filters:[{name:"JSON",extensions:["json"]}]});
    if(selected.canceled||!selected.filePath)return {canceled:true};
    const data=await releaseService.supportData();await fs.writeFile(selected.filePath,JSON.stringify(data,null,2),"utf8");
    return {canceled:false,filePath:selected.filePath};
  });
  ipcMain.handle("journal:get", async () => ({...applicationLogService.summary(), projectRoot: projectContextService?.getContext().currentProjectDirectory || null}));
  ipcMain.handle("journal:open-window", async (_event,request={}) => {const window=createJournalWindow(),context=request?.source==="product"?{source:"product",pointId:/^[a-f0-9-]{36}$/i.test(String(request.pointId||""))?String(request.pointId):null}:{source:"canvas"};const send=()=>{if(!window.isDestroyed())window.webContents.send("journal:open-context",context);};if(window.webContents.isLoadingMainFrame())window.webContents.once("did-finish-load",send);else send();journal({level:"work",category:"ui",action:"journal-opened",message:"Открыто отдельное окно журнала."});return {opened:true};});
  ipcMain.handle("journal:list", async (_event, filters) => applicationLogService.listWithHistory(filters || {}));
  ipcMain.handle("journal:update-settings", async (_event, patch) => applicationLogService.updateSettings(patch || {}));
  ipcMain.handle("journal:record", async (_event, entry) => applicationLogService.record(entry || {}));
  ipcMain.handle("journal:clear-memory", async () => { applicationLogService.clearMemory(); return applicationLogService.summary(); });
  ipcMain.handle("journal:run-code-map-diagnostics", async (event, payload) => {
    if(!mainWindow||mainWindow.isDestroyed())throw new Error("Главное окно карты недоступно.");
    const allowed=new Set(["storage","tree","index","read","interface"]);
    const checks=[...new Set((Array.isArray(payload?.checks)?payload.checks:[]).map(String).filter(check=>allowed.has(check)))];
    if(!checks.length)throw new Error("Выберите хотя бы одну проверку.");
    const requestId=randomUUID();
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        pendingJournalDiagnostics.delete(requestId);
        reject(new Error("Диагностика не ответила за две минуты."));
      },120000);
      pendingJournalDiagnostics.set(requestId,{resolve,reject,timer,sender:event.sender});
      mainWindow.webContents.send("code-map:diagnostics-request",{requestId,checks});
    });
  });
  ipcMain.on("code-map:diagnostics-progress",(event,payload)=>{
    if(!mainWindow||event.sender!==mainWindow.webContents)return;
    const pending=pendingJournalDiagnostics.get(String(payload?.requestId||""));
    if(!pending||pending.sender.isDestroyed())return;
    pending.sender.send("journal:code-map-diagnostics-progress",payload);
  });
  ipcMain.on("code-map:diagnostics-response",(event,payload)=>{
    if(!mainWindow||event.sender!==mainWindow.webContents)return;
    const requestId=String(payload?.requestId||""),pending=pendingJournalDiagnostics.get(requestId);
    if(!pending)return;
    pendingJournalDiagnostics.delete(requestId);
    clearTimeout(pending.timer);
    if(payload?.error)pending.reject(new Error(String(payload.error)));
    else pending.resolve(payload?.result||{results:[],passed:0,failed:0});
  });
  ipcMain.handle("journal:export", async () => {
    const owner=journalWindow&&!journalWindow.isDestroyed()?journalWindow:mainWindow;
    const selected = await dialog.showSaveDialog(owner, {title:readNativeDialog()('journalExport'), defaultPath:`visual-structure-journal-${new Date().toISOString().slice(0,10)}.json`, filters:[{name:"JSON",extensions:["json"]}]});
    if (selected.canceled || !selected.filePath) return {canceled:true};
    const entries=await applicationLogService.listWithHistory({limit:2000});
    return {canceled:false, ...await applicationLogService.exportJson(selected.filePath,entries)};
  });
  let workspaceActivationSerial=Promise.resolve();
  const serializeWorkspaceActivation=operation=>{
    const result=workspaceActivationSerial.catch(()=>{}).then(operation);
    workspaceActivationSerial=result.catch(()=>{});
    return result;
  };
  ipcMain.handle("project:open", (_event,requestedProjectRoot) => serializeWorkspaceActivation(async()=>{
    let selected=null;
    try{
    const hasRequestedPath=typeof requestedProjectRoot==="string"&&path.isAbsolute(requestedProjectRoot);
    if(hasRequestedPath){
      try{
        const stat=await fs.stat(requestedProjectRoot);
        if(stat.isDirectory())selected=path.resolve(requestedProjectRoot);
      }catch(error){selected=null;}
    }
    if(!selected&&hasRequestedPath){
      const error=new Error("Указанная папка проекта не существует или недоступна.");
      await journalProjectConnectionFailure("open-missing",requestedProjectRoot,error);
      return {canceled:true,missing:true};
    }
    if(!selected)selected=await chooseProjectFolder("Открыть папку проекта");
    if(!selected)return {canceled:true};
    const loaded=await loadCanvasProject(selected);
    const projectRoot=selected,projectJson=loaded.projectJson;
    const state=projectJson?JSON.parse(projectJson):{nodes:[]};
    if(projectJson&&(!state.nodes||!state.canvas))throw new Error("Invalid project structure");
    const multiProject=await ensureMultiProjectOpen(projectRoot);
    const projectContext=await activateProjectContext(projectRoot);
    const workflow=await prepareProjectWorkflow(projectRoot);
    watchCanvasProject(projectRoot,projectJson||"",loaded.paths,loaded.watchPath);
    journal({level:"important",category:"project",action:"opened",message:loaded.repaired?"Папка подключена, профиль Canvas восстановлен.":"Проект открыт.",projectRoot,data:{copiedSystemFiles:loaded.copiedSystemFiles,repaired:loaded.repaired||null}});
    const sourcePaths=await projectAttachmentSourcePaths(projectRoot,state);
    const result={canceled:false,projectRoot,projectId:multiProject.projectId,contextEpoch:multiProject.contextEpoch,accountGeneration:multiProject.accountGeneration,workspace:multiProject.workspace,workingRoot:projectContext.workingRoot,projectJson,sourcePaths,initialized:true,repaired:loaded.repaired||null,migratedLegacy:loaded.migratedLegacy,portableImported:Boolean(loaded.portableImported),systemFilesAdded:loaded.copiedSystemFiles,workflow};
    notifyProjectActivated(result);
    notifyTasksChanged();
    return result;
    }catch(error){
      await journalProjectConnectionFailure("open-failed",selected||requestedProjectRoot||null,error);
      throw error;
    }
  }));
  ipcMain.handle("project:current",async()=>{
    const selectedId=workspaceService.snapshot().selectedProjectId;
    if(!selectedId||workspaceService.snapshot().slots[selectedId]?.state!=="open")return {canceled:true,missing:true};
    try{
      const resolved=await projectCatalogService.resolve(selectedId);
      const projectRoot=resolved.sourceRoot;
      let projectContext=projectContextService?.getContext()||{};
      if(path.resolve(projectContext.currentProjectDirectory||"")!==path.resolve(projectRoot))projectContext=await activateProjectContext(projectRoot);
      const loaded=await loadCanvasProject(projectRoot);
      const runtime=projectRuntimeRegistry.get(selectedId);
      const state=loaded.projectJson?JSON.parse(loaded.projectJson):{nodes:[]};
      const sourcePaths=await projectAttachmentSourcePaths(projectRoot,state);
      const workflow=await prepareProjectWorkflow(projectRoot);
      return {canceled:false,projectRoot,projectId:selectedId,contextEpoch:runtime.contextEpoch,accountGeneration:Number(accountGenerationBarrier?.generation?.()??0),workspace:workspaceService.snapshot(),workingRoot:projectContext.workingRoot||projectRoot,projectJson:loaded.projectJson,sourcePaths,initialized:true,migratedLegacy:false,systemFilesAdded:0,workflow};
    }catch(error){
      await journalProjectConnectionFailure("restore-failed",selectedId,error);
      throw error;
    }
  });
  const saveProjectHandler=async (_event,payload) => {
    const projectRoot=payload.projectRoot||await chooseProjectFolder("Где сохранить проект");
    if(!projectRoot)return {canceled:true};
    await workflowStore.storage.connect(projectRoot);
    const paths=workflowStore.paths(projectRoot);
    const inputState=payload.projectJson?JSON.parse(payload.projectJson):{nodes:[]};
    const state=normalizeCanvasState(inputState,{projectRoot,storeRoot:paths.store});
    const projectJson=JSON.stringify(state);
    const savedWorkspace=await saveCanvasProject(projectRoot,projectJson,{baseRevision:payload.baseRevision,commandId:payload.commandId||`ui-save-${randomUUID()}`});
    const durableProjectJson=savedWorkspace.projectJson||projectJson;
    const durableState=JSON.parse(durableProjectJson);
    watchCanvasProject(projectRoot,durableProjectJson,savedWorkspace.paths,savedWorkspace.watchPath);
    const resolved=await resolveCanvasAttachments(durableState,{projectRoot,storeRoot:paths.store});
    const linked=await workflowStore.storage.linkDocumentEntries(projectRoot,resolved.entries,"canvas-link");
    const sourcePaths={...await workflowStore.storage.resolveLinkedDocuments(projectRoot,durableState),...resolved.sourcePaths};
    const files={copied:0,unchanged:linked.unchanged,missing:Object.values(resolved.statuses).filter(status=>status!=="available").length,linked:linked.linked,imported:0};
    const multiProject=await ensureMultiProjectOpen(projectRoot);
    const projectContext=await activateProjectContext(projectRoot);
    const workflow=workflowAvailabilityFor(projectRoot).status==="not-initialized"?await prepareProjectWorkflow(projectRoot):workflowAvailabilityFor(projectRoot);
    journal({level:"important",category:"project",action:"saved",message:"Проект сохранён.",projectRoot,data:files});
    notifyTasksChanged();
    return {canceled:false,projectRoot,projectId:multiProject.projectId,contextEpoch:multiProject.contextEpoch,accountGeneration:multiProject.accountGeneration,workspace:multiProject.workspace,workingRoot:projectContext.workingRoot,projectJson:durableProjectJson,sourcePaths,statuses:resolved.statuses,revision:savedWorkspace.revision,workflow,...files};
  };
  ipcMain.handle("project:save",saveProjectHandler);
  ipcMain.handle("project:create",saveProjectHandler);
  const queueOwnerTypes=["project-content","project-cleanup","project-logging","project-autotests","experimental-testing","project-check","idea-architect","ui-design","project-workflow","advisor-analysis","implementation-map"],queueOwnerTypeSet=new Set(queueOwnerTypes),unfinishedQueueJob=(projectId,ownerTypes,ownerId=null)=>toolQueueStore.snapshot().jobs.find(job=>job.projectId===String(projectId)&&(Array.isArray(ownerTypes)?ownerTypes:[ownerTypes]).includes(job.ownerType)&&(!ownerId||job.ownerId===String(ownerId))&&!['completed','cancelled','error'].includes(job.state));
  const closeAdapterFor=ownerType=>({prepareProjectClose:async projectId=>{
    const runtime=projectRuntimeRegistry.get(projectId,{allowClosing:true});
    const mappedQueueTypes=ownerType==="auxiliary"?["ui-design","advisor-analysis","implementation-map"]:[ownerType];
    const queueManaged=Boolean(unfinishedQueueJob(projectId,mappedQueueTypes));
    if(queueManaged)return {status:"checkpointed",owners:toolQueueStore.snapshot().jobs.filter(job=>job.projectId===String(projectId)&&mappedQueueTypes.includes(job.ownerType)&&!['completed','cancelled','error'].includes(job.state)).map(job=>job.ownerId)};
    if(ownerType==="project-check"){
      const paused=await checksQueueBoundary.pauseForLifecycle(String(projectId));if(paused.status==="unconfirmed")return paused;
    }
    if(ownerType==="idea-architect"){
      const paused=await ideaArchitectService.pausePlanProject(runtime.sourceRoot,{reason:"project-close"});
      if(paused.status==="unconfirmed")return paused;
    }
    if(ownerType==="auxiliary"){await uiDesignService.suspendProject(projectId);await advisorRuntime?.analysis?.pauseForProjectClose(projectId);await advisorRuntime?.actions?.stopProject(projectId);await authoredMapRuntime.pauseProject(projectId);}
    if(ownerType==="project-workflow"){
      const paused=await pauseProjectWorkflowRuns([projectId]);
      if(paused.some(item=>item.action==="PAUSE_FAILED"))return {status:"unconfirmed",reason:"project-workflow-pause-failed"};
      if(!await projectSchedulerService.waitForProjectBoundary(projectId,3500))return {status:"unconfirmed",reason:"project-workflow-turn-still-active"};
      for(const run of await projectCenterStore.listRuns(projectId))if(run.activeWorkItemIds.length||run.mutationLease){
        await projectRecoveryService.recoverRun(projectId,run.runId,{startupPaused:true}).catch(()=>{});
        const latest=await projectCenterStore.readRunState(projectId,run.runId);
        if(latest?.activeWorkItemIds.length||latest?.mutationLease)return {status:"unconfirmed",reason:"project-workflow-turn-still-active"};
      }
    }
    if(ownerType==="project-cleanup"){
      const operations=[...projectCleanupService.active.values()].filter(item=>String(item.projectId)===String(projectId));
      await Promise.allSettled(operations.map(item=>projectCleanupService.stopNow({projectId,sessionId:item.sessionId,reason:"project-close"})));
      await Promise.allSettled(operations.map(item=>item.promise));
      if([...projectCleanupService.active.values()].some(item=>String(item.projectId)===String(projectId)))return {status:"unconfirmed",reason:"project-cleanup-still-active"};
    }
    if(ownerType==="project-logging"){
      const entries=[...projectLoggingService.running.values()].filter(item=>String(item.state?.projectId||"")===String(projectId)),operationIds=[...new Set(entries.map(item=>item.state?.operationId).filter(Boolean))];
      await Promise.allSettled(operationIds.map(operationId=>projectLoggingService.control({projectId,operationId,type:"stop-now"})));
      await Promise.allSettled(entries.map(item=>item.promise));
      if([...projectLoggingService.running.values()].some(item=>String(item.state?.projectId||"")===String(projectId)))return {status:"unconfirmed",reason:"project-logging-still-active"};
    }
    const active=executionAdmissionBroker.projectActivity(projectId).filter(item=>item.ownerType===ownerType);
    if(ownerType==="experimental-testing")await experimentalTestingService.interruptProject(projectId).catch(()=>{});
    if(ownerType==="project-autotests")await projectAutotestsService.interruptProject(projectId).catch(()=>{});
    await Promise.all(active.map(item=>executionAdmissionBroker.interruptOwner(projectId,ownerType,item.ownerId,{outcome:"paused",reasonCode:"PROJECT_CLOSE"})));
    if(ownerType==="smart-memory"){
      try{await workflowOrchestrator.prepareForProviderSwitch(runtime.sourceRoot,{reason:"project-close",projectRoot:runtime.sourceRoot});}
      catch(error){return {status:"unconfirmed",reason:String(error?.message||error)};}
    }
    if(ownerType==="ordinary-chat"&&path.resolve(projectContextService?.getContext().currentProjectDirectory||"")===path.resolve(runtime.sourceRoot)&&codexChatService?.getState?.().hasActiveTurn){
      try{await codexChatService.stopActiveTurn(null);}catch(error){return {status:"unconfirmed",reason:String(error?.message||error)};}
    }
    return {status:"checkpointed",owners:active.map(item=>item.ownerId)};
  }});
  projectCloseCoordinator=new ProjectCloseCoordinator({workspace:workspaceService,runtimes:projectRuntimeRegistry,admission:executionAdmissionBroker,resources:resourceCoordinator,prepareQueueClose:projectId=>toolQueueCoordinator.suspend({scope:"project",projectId,reason:"project-close"}),releaseQueueClose:projectId=>toolQueueCoordinator.releaseSuspension({scope:"project",projectId}),adapters:Object.fromEntries(["ordinary-chat","smart-memory","project-workflow","idea-architect","project-check","experimental-testing","project-content","project-cleanup","project-logging","project-autotests","auxiliary"].map(type=>[type,closeAdapterFor(type)]))});
  await projectCloseCoordinator.recoverPending();
  const {executionRecords,retainUnknownRecords,ownerAdmissions}=require("./multi-project/execution-records");
  const stopAdmissionOwner=async target=>{
    if(target.assertCurrent)await target.assertCurrent();
    const resolveContext=()=>target.resolveContextReadonly?target.resolveContextReadonly():projectCatalogService.resolveReadonly(target.projectId);
    const captured=target.scopeTarget?executionAdmissionBroker.scopeStopTargetReadonly(target.scopeTarget):null;
    if(captured)require('./multi-project/errors').invariant(captured.projectId===target.projectId&&captured.ownerType===target.ownerType&&captured.ownerId===target.ownerId,'TARGET_MISMATCH','Scope stop differs from its captured native admission.');
    const active=captured?(['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(captured.status)||captured.lease?[captured]:[]):ownerAdmissions(executionAdmissionBroker.snapshot().requests,target);
    for(const request of active){
      await executionAdmissionBroker.interruptOwner(request.projectId,request.ownerType,request.ownerId,{outcome:"paused",reasonCode:"OWNER_STOP",requestId:request.requestId,...(captured?{scopeTarget:target.scopeTarget}:{}),...(target.assertCurrent?{beforeCommit:target.assertCurrent}:{})});
      const current=executionAdmissionBroker.snapshot().requests.find(value=>value.requestId===request.requestId);
      if(!current||!['running','pausing','unconfirmed'].includes(current.status)||current.requiresModel===false)continue;
      const checkpoint=current.nativeEffect||current.nativeDispatch;
      if(!checkpoint)continue; // The persisted pre-dispatch fence now prevents start.
      try{
        require('./multi-project/errors').invariant(checkpoint.threadId&&checkpoint.turnId,'NATIVE_STOP_UNCONFIRMED','Native dispatch has no acknowledged turn to stop.');
        const context=await resolveContext(),root=context.sourceRoot,signature=value=>JSON.stringify([value.requestId,value.projectId,value.ownerType,value.ownerId,value.idempotencyKey,value.accountGeneration,value.commandFingerprint,value.lease?.leaseId,value.resourceParent,value.resourceClaims,(value.nativeEffect||value.nativeDispatch)?.threadId,(value.nativeEffect||value.nativeDispatch)?.turnId]);
        const validateReceipt=async()=>{
          if(target.assertCurrent)await target.assertCurrent();
          if(captured)executionAdmissionBroker.scopeStopTargetReadonly(target.scopeTarget);
          const project=await resolveContext();
          if(captured)executionAdmissionBroker.scopeStopTargetReadonly(target.scopeTarget);
          const next=executionAdmissionBroker.snapshot().requests.find(value=>value.requestId===current.requestId);
          require('./multi-project/errors').invariant(next&&['running','pausing','unconfirmed'].includes(next.status)&&signature(next)===signature(current)&&project.projectId===context.projectId&&project.sourceRoot===root&&project.workingRoot===context.workingRoot&&project.canonicalStoreRoot===context.canonicalStoreRoot&&project.projectUuid===context.projectUuid&&project.canvasStoreRoot===context.canvasStoreRoot&&project.namespace===context.namespace,'NATIVE_STOP_UNCONFIRMED','Native admitted owner changed while stopping.');
        };
        await validateReceipt();
        // Signal the exact in-memory lease/thread before optional disk/history
        // and background-terminal proof. A failed proof keeps the hold unknown,
        // but must not prevent interrupting the currently active model stream.
        await codexChatService.signalAdmittedOwnerStop?.(current);
        const stopped=executionAdmissionBroker.snapshot().requests.find(row=>row.requestId===current.requestId);
        if(stopped&&!['running','pausing','unconfirmed'].includes(stopped.status)&&!stopped.lease)continue;
        const proof=await codexChatService.inspectAdmittedTurnProcesses({projectRoot:root,request:current,checkpoint,stop:true,terminalOnly:false,validateReceipt});
        require('./multi-project/errors').invariant(proof.effectStopped&&!proof.effectActive&&!proof.unknown,'NATIVE_STOP_UNCONFIRMED','Native admitted owner processes have not stopped.');
        await validateReceipt();await codexChatService.interruptAdmittedOwner(current);
      }catch(error){
        const latest=executionAdmissionBroker.snapshot().requests.find(value=>value.requestId===current.requestId);
        if(latest?.lease?.leaseId&&['running','pausing','unconfirmed'].includes(latest.status)){
          await executionAdmissionBroker.release(latest.lease.leaseId,{outcome:'unconfirmed',evidence:{threadId:checkpoint.threadId||null,turnId:checkpoint.turnId||null,reasonCode:error.code||'NATIVE_STOP_UNCONFIRMED'}});
          journal({level:'warn',category:'workspace',action:'native-owner-stop-unconfirmed',message:'Остановка владельца пока не подтверждена; допуск сохранён.',data:{requestId:current.requestId,code:error.code||'NATIVE_STOP_UNCONFIRMED'}});
        }
      }
    }
    if(captured){
      const current=executionAdmissionBroker.scopeStopTargetReadonly(target.scopeTarget);
      if(current.status==='unconfirmed'&&current.nativeEffect?.threadId&&current.nativeEffect.turnId){try{await reconcileStoppedModelTurn(current,{assertCurrent:target.assertCurrent,resolveContextReadonly:target.resolveContextReadonly});}catch(error){journal({level:'warn',category:'workspace',action:'scope-native-stop-unconfirmed',message:'Остановка выбранного исполнения пока не подтверждена; удержание сохранено.',data:{requestId:current.requestId,code:error.code||'NATIVE_STOP_UNCONFIRMED'}});} }
      const remaining=executionAdmissionBroker.scopeStopTargetReadonly(target.scopeTarget);
      return ['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(remaining.status)||remaining.lease?[remaining]:[];
    }
    await reconcileUnknownModelTurns();
    return ownerAdmissions(executionAdmissionBroker.snapshot().requests,target);
  };
  async function managedCenterStopView(context,receipt,{quiescent=false,settled=false,retainedParent=null}={}){
    const {invariant}=require('./multi-project/errors'),identity=value=>JSON.stringify([value.projectId,value.projectUuid,value.sourceRoot,value.workingRoot,value.canvasStoreRoot,value.canonicalStoreRoot,value.namespace,value.contextEpoch,value.accessMode,value.accessRevision,value.policyRevision]);
    const currentContext=await projectCatalogService.resolveReadonly(receipt.projectId);
    invariant(identity(currentContext)===identity(context),'TARGET_MISMATCH','Managed stop project binding changed.');
    const current=await workflowStore.getTaskReadonly(context.sourceRoot,receipt.taskId,{runId:receipt.runId}),saved=current?.state?.nativeControls?.receipts.find(value=>value.commandId===receipt.commandId);
    invariant(identity(await projectCatalogService.resolveReadonly(receipt.projectId))===identity(context),'TARGET_MISMATCH','Managed stop root changed during owner read.');
    const terminal=receipt.terminalPhase!==undefined&&current?.state?.phase===receipt.terminalPhase&&['completed','closed'].includes(receipt.terminalPhase)&&current.state.dispatchGeneration===receipt.dispatchGeneration;
    const interrupted=receipt.terminalPhase===undefined&&current?.state?.phase==='paused'&&current.state.lightweightFlow?.taskState==='paused'&&current.state.dispatchGeneration>=receipt.dispatchGeneration+1;
    invariant(current?.state&&current.coverage?.complete===true&&current.task.projectId===context.projectId&&current.task.selectedRunId===receipt.runId&&current.state.runId===receipt.runId&&(terminal||interrupted)&&!current.state.activeTurnId&&saved?.fingerprint===receipt.fingerprint&&saved.action==='interrupt'&&saved.terminalPhase===receipt.terminalPhase,'NATIVE_STOP_UNCONFIRMED','Managed original interrupted run is not durably quiescent.');
    const fingerprint=require('./continuous-workflow/runtime-contract').managedRunAdmissionFingerprint({projectId:context.projectId,sourceRoot:context.sourceRoot,taskId:receipt.taskId,runId:receipt.runId}),key=workflowOrchestrator.runKey(context.sourceRoot,receipt.taskId),requests=executionAdmissionBroker.snapshot().requests.filter(value=>value.projectId===context.projectId&&value.commandFingerprint===fingerprint&&((value.ownerType==='smart-memory'||value.ownerType==='smart-memory-turn')&&value.ownerId===receipt.taskId||value.resourceParent?.parentOwnerType==='smart-memory'&&value.resourceParent.parentOwnerId===receipt.taskId));
    invariant(requests.length<=1000,'CENTER_READ_LIMIT','Managed stop history exceeds native bounded scope.');
    const pending=requests.filter(value=>['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(value.status)||value.lease),children=pending.filter(value=>value.requiresModel!==false||value.resourceParent),localActive=workflowOrchestrator.running.has(key)||workflowDispatchAdmissions.has(key)||workflowDispatchSupersessions.has(key);
    let terminalProof=null,historicalProof=[];
    if(terminal){
      invariant(!localActive&&!current.state.activePart&&!current.state.partSnapshot&&!current.state.pendingTransition&&!current.state.coordination?.claimLeaseId,'NATIVE_STOP_UNCONFIRMED','Terminal Managed run retains local or unknown effects.');
      const parts=current.state.completedParts||[];invariant(parts.length<=1000,'CENTER_READ_LIMIT','Managed original completed turns exceed native proof bound.');
      const turns=[];
      const add=turn=>{invariant(turns.length<1000,'CENTER_READ_LIMIT','Managed original terminal turns exceed native proof bound.');turns.push(turn);};
      for(const part of parts){
        if(part.nativeTurnReceipts?.length)for(const turn of part.nativeTurnReceipts)add({threadId:turn.threadId,turnId:turn.turnId});
        else if(part.turnId)add({threadId:part.threadId??null,turnId:part.turnId});
      }
      if(current.state.acceptedTurnCheckpoint)add({threadId:null,turnId:current.state.acceptedTurnCheckpoint});
      terminalProof=executionAdmissionBroker.managedRunTerminalReadonly({projectId:context.projectId,taskId:receipt.taskId,commandFingerprint:fingerprint,turns,...(!settled&&retainedParent?{retainedParent}:{})});
      invariant(terminalProof.effectStopped===true&&terminalProof.effectActive===false&&terminalProof.unknown===false,'NATIVE_STOP_UNCONFIRMED','Original terminal Managed native proof is incomplete.');
      const subjects=require('./continuous-workflow/historical-file-effect-proof').historicalFileEffectSubjects({state:current.state,requests});
      if(subjects.length){
        const signature=rows=>JSON.stringify(rows.map(value=>[value.requestId,value.projectId,value.ownerType,value.ownerId,value.commandFingerprint,value.accountGeneration,value.status,value.finishedAt,value.lease?.leaseId??null,value.resourceParent,value.resourceClaims,value.nativeDispatch,value.nativeEffect]));
        const validateReceipt=async()=>{
          invariant(identity(await projectCatalogService.resolveReadonly(receipt.projectId))===identity(context),'TARGET_MISMATCH','Historical Managed root changed.');
          const next=await workflowStore.getTaskReadonly(context.sourceRoot,receipt.taskId,{runId:receipt.runId});
          invariant(next?.coverage?.complete===true&&next.task.projectId===context.projectId&&next.task.selectedRunId===receipt.runId&&next.state.runId===receipt.runId&&next.state.revision===current.state.revision&&!workflowOrchestrator.running.has(key)&&!workflowDispatchAdmissions.has(key)&&!workflowDispatchSupersessions.has(key),'NATIVE_STOP_UNCONFIRMED','Historical Managed lifecycle changed during native proof.');
          const selected=executionAdmissionBroker.snapshot().requests.filter(value=>value.projectId===context.projectId&&value.commandFingerprint===fingerprint&&((value.ownerType==='smart-memory'||value.ownerType==='smart-memory-turn')&&value.ownerId===receipt.taskId||value.resourceParent?.parentOwnerType==='smart-memory'&&value.resourceParent.parentOwnerId===receipt.taskId));
          invariant(signature(selected)===signature(requests),'NATIVE_STOP_UNCONFIRMED','Historical Managed native children changed.');
          executionAdmissionBroker.managedRunTerminalReadonly({projectId:context.projectId,taskId:receipt.taskId,commandFingerprint:fingerprint,turns,...(!settled&&retainedParent?{retainedParent}:{})});
        };
        for(const subject of subjects){
          await validateReceipt();
          const proof=await codexChatService.inspectManagedHistoricalEffectProcesses({projectRoot:context.sourceRoot,taskId:receipt.taskId,...subject,validateReceipt});
          invariant(proof.effectStopped===true&&proof.effectActive===false&&proof.unknown===false&&proof.threadId===subject.threadId&&proof.failedTurnId===subject.failedTurnId&&proof.continuedTurnId===subject.continuedTurnId&&proof.stoppedTurnId===subject.expectedTurnId,'NATIVE_STOP_UNCONFIRMED','Historical Managed exact native proof is incomplete.');
          await validateReceipt();historicalProof.push(subject);
        }
      }

    }
    if(quiescent)invariant(!localActive&&children.length===0,'NATIVE_STOP_UNCONFIRMED','Managed dispatcher or original delegated process remains active/unknown.');
    if(settled)invariant(pending.length===0,'NATIVE_STOP_UNCONFIRMED','Managed original full parent stop is not settled.');
    if(receipt.activeTurnId&&!String(receipt.activeTurnId).startsWith('starting-'))invariant(requests.some(value=>{const turn=value.nativeDispatch||value.nativeEffect;return turn?.turnId===receipt.activeTurnId&&(!receipt.contextId||turn.threadId===receipt.contextId)&&!value.lease&&['completed','error','stopped','paused'].includes(value.status)&&Number.isFinite(value.finishedAt);})||!quiescent,'NATIVE_STOP_UNCONFIRMED','Managed acknowledged original turn lacks native terminal evidence.');
    const evidenceHash='sha256:'+createHash('sha256').update(JSON.stringify([identity(currentContext),receipt.fingerprint,current.state.revision,current.state.dispatchGeneration,requests.map(value=>[value.requestId,value.status,value.lease?.leaseId??null,value.nativeDispatch,value.nativeEffect,value.managedResourceStopProof]),terminalProof?.evidenceHash??null,historicalProof])).digest('hex');
    return {fingerprint,key,requests,pending,children,localActive,evidenceHash,terminal};
  }
  async function stopManagedOwnerFromCenter(context,receipt,{assertCurrent,wholeInvocations=false,retainedParent=null}){
    const {invariant}=require('./multi-project/errors');await assertCurrent();const initial=await managedCenterStopView(context,receipt,{retainedParent});
    const clearStoppedRuntime=view=>{
      for(const parent of view.requests.filter(value=>value.ownerType==='smart-memory'&&value.requiresModel===false&&!value.lease&&value.managedResourceStopProof)){
        const heartbeat=workflowDispatchParentHeartbeats.get(view.key);if(heartbeat?.leaseId===parent.leaseId){clearInterval(heartbeat.timer);workflowDispatchParentHeartbeats.delete(view.key);}
        const runtime=projectRuntimeRegistry.snapshot().find(value=>value.projectId===context.projectId&&value.sourceRoot===context.sourceRoot);
        if(runtime){const opened=projectRuntimeRegistry.get(context.projectId,{allowClosing:true});if(opened.activeExecutions.get(receipt.taskId)?.admissionLeaseId===parent.leaseId)opened.activeExecutions.delete(receipt.taskId);}
      }
    };
    if(initial.terminal&&!initial.pending.length){await assertCurrent();const view=await managedCenterStopView(context,receipt,{quiescent:true,settled:true});clearStoppedRuntime(view);return view;}
    const captured=executionAdmissionBroker.scopeStopTargetsReadonly({projectIds:[context.projectId],ownerTypes:['smart-memory','smart-memory-turn'],wholeInvocations});
    invariant(captured.coverage.complete,'NATIVE_STOP_UNCONFIRMED','Managed native admission capture incomplete.');
    const targets=captured.targets.filter(value=>value.reference.commandFingerprint===initial.fingerprint&&(value.ownerId===receipt.taskId||initial.requests.some(request=>request.requestId===value.reference.requestId)));
    invariant(targets.length<=1000,'CENTER_READ_LIMIT','Managed captured stop exceeds native limit.');
    // Fence the full source owner first, then stop exact original child turns.
    // Neither broker nor native project writer is held across physical stop.
    const parents=targets.filter(value=>value.ownerType==='smart-memory');
    invariant(parents.length<=1,'NATIVE_STOP_UNCONFIRMED','Managed original full parent is ambiguous.');
    if(retainedParent)invariant(parents.every(value=>value.id===retainedParent.target.id),'TARGET_MISMATCH','Managed original captured parent changed.');
    for(const target of (initial.terminal?[]:[...parents,...targets.filter(value=>value.ownerType!=='smart-memory')])){await assertCurrent();await stopAdmissionOwner({projectId:target.projectId,ownerType:target.ownerType,ownerId:target.ownerId,scopeTarget:target,assertCurrent});}
    const deadline=Date.now()+10000;let view;
    do{await assertCurrent();view=await managedCenterStopView(context,receipt,{retainedParent});if(!view.localActive&&view.children.length===0)break;invariant(!view.children.some(value=>value.status==='unconfirmed'),'NATIVE_STOP_UNCONFIRMED','Managed native child process remains unknown.');if(Date.now()>=deadline)throw Object.assign(new Error('Managed original dispatcher has not settled.'),{code:'NATIVE_STOP_UNCONFIRMED'});await new Promise(resolve=>setTimeout(resolve,100));}while(true);
    await managedCenterStopView(context,receipt,{quiescent:true,retainedParent});
    for(const target of parents){
      const parent=executionAdmissionBroker.scopeStopTargetReadonly(target);
      if(parent.lease){
        await executionAdmissionBroker.settleManagedResourceParentStopExact(target,{confirmOwner:async selected=>{await assertCurrent();const proof=await managedCenterStopView(context,receipt,{quiescent:true,retainedParent});invariant(proof.pending.every(value=>value.requestId===selected.reference.requestId),'NATIVE_STOP_UNCONFIRMED','Another native full parent appeared.');return {targetId:selected.id,ownerQuiescent:true,effectStopped:true,effectActive:false,unknown:false,evidenceHash:proof.evidenceHash};}});

      }
    }
    clearStoppedRuntime(await managedCenterStopView(context,receipt,{quiescent:true,settled:true}));
  }
  async function confirmManagedOwnerStoppedReadonly(context,receipt){
    const view=await managedCenterStopView(context,receipt,{quiescent:true,settled:true});
    return {commandId:receipt.commandId,fingerprint:receipt.fingerprint,receiptRevision:receipt.revision,effectStopped:true,effectActive:false,unknown:false,evidenceHash:view.evidenceHash};
  }
  // Explicit workflow:close owns the lifecycle transition. Reuse the same
  // native full-parent settlement only AFTER close, outside every project
  // writer/control tail. Unknown effects keep the closed task's original hold.
  async function closeManagedTaskFromMain(projectRoot,taskId){
    const {invariant}=require('./multi-project/errors'),hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const original=await workflowStore.getTaskReadonly(projectRoot,taskId);
    invariant(original?.state&&original.coverage?.complete===true,'CONTROL_SOURCE_UNAVAILABLE','Native close original run is unavailable.');
    const projectId=original.task.projectId,runId=original.state.runId,commandPrefix='native-close-'+hash([projectId,taskId,runId])+'-';
    const known=original.state.nativeControls?.receipts.find(value=>value.commandId.startsWith(commandPrefix));
    const captured=executionAdmissionBroker.scopeStopTargetsReadonly({projectIds:[projectId],ownerTypes:['smart-memory'],wholeInvocations:true});
    invariant(captured.coverage.complete,'NATIVE_STOP_UNCONFIRMED','Native close parent inventory is incomplete.');
    const parents=captured.targets.filter(target=>target.ownerId===taskId);
    if(!parents.length&&!known)return workflowOrchestrator.close(projectRoot,taskId,{projectId,runId,expectedTaskRevision:original.task.revision,expectedRunRevision:original.state.revision});
    const fingerprint=require('./continuous-workflow/runtime-contract').managedRunAdmissionFingerprint({projectId,sourceRoot:projectRoot,taskId,runId});
    invariant(parents.length<=1&&parents.every(target=>target.reference.commandFingerprint===fingerprint),'NATIVE_STOP_UNCONFIRMED','Native close has another or ambiguous original parent.');
    const context=await projectCatalogService.resolveReadonly(projectId),rootBinding=require('./multi-project/native-control-center-reader').nativeScopeRootBinding(context);
    invariant(context.projectId===projectId&&context.sourceRoot===projectRoot,'TARGET_MISMATCH','Native close project root differs.');
    const commandId=commandPrefix+rootBinding,target=parents[0]||null,parent=target?executionAdmissionBroker.scopeStopTargetReadonly(target):null,lease=parent?.lease?.resourceLease;
    let retainedParent=null;
    if(target){
      invariant(parent.requiresModel===false&&!parent.resourceParent&&lease,'NATIVE_STOP_UNCONFIRMED','Native close requires an exact retained resource parent.');
      retainedParent={target,resourceBinding:hash([lease.leaseId,lease.generation,lease.projectId,lease.ownerType,lease.ownerId,lease.accountGeneration,lease.claims])};
    }
    const binding=retainedParent?hash([rootBinding,target.id,retainedParent.resourceBinding]):known?.binding;
    if(known)invariant(known.commandId===commandId&&known.binding===binding&&known.action==='interrupt'&&known.terminalPhase==='closed','TARGET_MISMATCH','Original native close binding changed.');
    const guard=async()=>{
      const next=await projectCatalogService.resolveReadonly(projectId),current=await workflowStore.getTaskReadonly(projectRoot,taskId,{runId});
      invariant(require('./multi-project/native-control-center-reader').nativeScopeRootBinding(next)===rootBinding&&current?.coverage?.complete===true&&current.task.projectId===projectId&&current.task.selectedRunId===runId&&current.task.revision===original.task.revision&&current.state.runId===runId,'TARGET_MISMATCH','Native close original project or run changed.');
      if(target)executionAdmissionBroker.scopeStopTargetReadonly(target);
    };
    await guard();
    if(!known)await workflowOrchestrator.close(projectRoot,taskId,{projectId,runId,expectedTaskRevision:original.task.revision,expectedRunRevision:original.state.revision,assertCurrent:guard});
    const closed=await workflowStore.getTaskReadonly(projectRoot,taskId,{runId});
    invariant(closed?.state?.phase==='closed','NATIVE_STOP_UNCONFIRMED','Original task is not explicitly closed.');
    const input=known?Object.fromEntries(['commandId','action','projectId','taskId','runId','expectedTaskRevision','expectedRunRevision','binding'].map(key=>[key,known[key]])):{commandId,action:'interrupt',projectId,taskId,runId,expectedTaskRevision:closed.task.revision,expectedRunRevision:closed.state.revision,binding};
    let receipt=await workflowStore.controlReceiptReadonly(projectRoot,input);
    if(!receipt)({receipt}=await workflowOrchestrator.interruptRunExact(projectRoot,input,{assertCurrent:guard,assertAccepted:async()=>{await guard();invariant((await workflowStore.getTaskReadonly(projectRoot,taskId,{runId})).state.phase==='closed','TARGET_MISMATCH','Native close authority requires the original closed task.');}}));
    if(!receipt.stopProof){
      await stopManagedOwnerFromCenter(context,receipt,{assertCurrent:guard,wholeInvocations:true,retainedParent});
      await workflowStore.settleControlStopExact(projectRoot,input,{assertCurrent:guard,confirmEffect:value=>confirmManagedOwnerStoppedReadonly(context,value)});
    }
    return closed.task;
  }
  const collectExecutionRecords=async()=>{
    const requests=executionAdmissionBroker.snapshot().requests,records=executionRecords(requests);
    for(const job of toolQueueStore.snapshot().jobs.filter(item=>!["completed","cancelled","error"].includes(item.state))){
      for(let index=records.length-1;index>=0;index--)if(records[index].projectId===job.projectId&&records[index].ownerType===job.ownerType&&records[index].ownerId===job.ownerId)records.splice(index,1);
      records.push(queueRecord(toolQueueStore,job));
    }
    for(const current of await authoredMapRuntime.records()){
      for(let i=records.length-1;i>=0;i--)if(records[i].projectId===current.projectId&&records[i].ownerType===current.ownerType&&records[i].ownerId===current.ownerId)records.splice(i,1);
      records.push(current);
    }
    const keys=new Set(records.map(item=>`${item.projectId}:${item.ownerType}:${item.ownerId}`));
    for(const runtime of projectRuntimeRegistry.list({includeClosing:true})){
      for(const plan of await ideaArchitectService.planExecutionRecords(runtime.sourceRoot,runtime.projectId)){
        const existing=records.find(item=>item.projectId===plan.projectId&&item.ownerType===plan.ownerType&&item.ownerId===plan.ownerId);
        if(plan.status==="queued-capacity"&&existing?.status?.startsWith("queued"))plan.status=existing.status;
        for(let index=records.length-1;index>=0;index--)if(records[index].projectId===plan.projectId&&records[index].ownerType===plan.ownerType&&records[index].ownerId===plan.ownerId)records.splice(index,1);
        records.push(plan);keys.add(`${plan.projectId}:${plan.ownerType}:${plan.ownerId}`);
      }
      const summaries=await workflowStore.listTasks(runtime.sourceRoot).catch(()=>[]);
      for(const summary of summaries){
        const current=await workflowStore.getTask(runtime.sourceRoot,summary.taskId).catch(()=>null),phase=String(current?.state?.phase||"");
        if(!current||!["analysis","implementation","step-verification","named-verification","final-verification","waiting-capacity","needs-attention","provider-switch"].includes(phase))continue;
        const key=`${runtime.projectId}:smart-memory:${summary.taskId}`;
        if(keys.has(key))continue;
        const rawStatus=phase==="needs-attention"?"waiting-user":phase==="waiting-capacity"?"queued-capacity":"running";
        records.push({projectId:runtime.projectId,ownerType:"smart-memory",ownerId:summary.taskId,taskId:summary.taskId,runId:current.task?.selectedRunId||null,status:rawStatus,rawStatus,revision:Number(current.state?.revision||0),durable:true});
        keys.add(key);
      }
    }
    return retainUnknownRecords(records,executionAdmissionBroker.snapshot().requests);
  };
  const executionStatusAdapter=ownerType=>({
    list:async({projectIds})=>(await collectExecutionRecords()).filter(item=>item.ownerType===ownerType&&projectIds.includes(item.projectId)),
    detail:async target=>{
      const item=(await collectExecutionRecords()).find(row=>row.ownerType===ownerType&&row.projectId===String(target.projectId)&&row.ownerId===String(target.ownerId));
      if(!item)throw Object.assign(new Error("Execution owner is unavailable."),{code:"TARGET_MISMATCH"});
      const controllable=["running","queued-capacity","queued-resource","pausing","unconfirmed"].includes(item.status);
      const allowedActions=controllable?(ownerType==="experimental-testing"?["stop"]:["pause","stop"]):[];
      return {...item,revision:Number(item.revision??item.finishedAt??item.startedAt??item.acceptedAt??0),allowedActions};
    },
    command:async request=>{
      if(ownerType==="auxiliary"&&String(request.ownerId).startsWith("implementation-map:"))
        return authoredMapRuntime.control(String(request.projectId),String(request.ownerId),request.action);
      if(ownerType==="idea-architect"&&String(request.ownerId).startsWith("plan:")){
        const runtime=projectRuntimeRegistry.get(String(request.projectId),{allowClosing:true});
        return ideaArchitectService.controlPlanOwner(runtime.sourceRoot,String(request.ownerId),request.action);
      }
      const live=ownerAdmissions(executionAdmissionBroker.snapshot().requests,{...request,ownerType})[0];
      if(live){
        if(live.status==="unconfirmed")return {interrupted:true,nativeConfirmed:(await stopAdmissionOwner({...request,ownerType})).length===0};
        if(ownerType==="auxiliary"&&String(request.ownerId).startsWith("ui-design:"))await uiDesignService.pauseOperation(String(request.projectId), String(request.ownerId).slice("ui-design:".length));
        if(ownerType==="experimental-testing")await experimentalTestingService.interruptProject(request.projectId,{taskId:request.ownerId});
        if(ownerType==="project-check"){
          const runtime=projectRuntimeRegistry.get(String(request.projectId),{allowClosing:true}),session=await projectCheckSessionService.get(runtime.sourceRoot,String(request.ownerId)),command={commandId:request.commandId,expectedRevision:session.revision};
          if(request.action==="stop")await projectCheckSessionService.stop(runtime.sourceRoot,session.sessionId,command);
          else await projectCheckSessionService.pause(runtime.sourceRoot,session.sessionId,command);
        }
        if(ownerType==="project-autotests")await projectAutotestsService.control({projectId:String(request.projectId)},{runId:String(request.ownerId),type:request.action==="stop"?"stop-now":"pause"}).catch(()=>{});
        if(ownerType==="project-cleanup"){
          const active=projectCleanupService.active.get(String(request.projectId));
          if(!active||String(active.sessionId)!==String(request.ownerId))throw Object.assign(new Error("Execution owner is unavailable."),{code:"TARGET_MISMATCH"});
          if(request.action==="stop"){
            const pending=active.promise;
            await projectCleanupService.stopNow({projectId:String(request.projectId),sessionId:String(request.ownerId),reason:"user-stop"});
            await pending?.catch(()=>{});
          }else await projectCleanupService.pause({projectId:String(request.projectId),sessionId:String(request.ownerId)});
        }
        if(ownerType==="project-logging"){
          const entries=[projectLoggingService.running.get(`${request.projectId}:${request.ownerId}`),projectLoggingService.running.get(`${request.projectId}:${request.ownerId}:advisor`)].filter(Boolean);
          if(!entries.length)throw Object.assign(new Error("Execution owner is unavailable."),{code:"TARGET_MISMATCH"});
          await projectLoggingService.control({projectId:String(request.projectId),operationId:String(request.ownerId),type:request.action==="stop"?"stop-now":"pause"});
          if(request.action==="stop")await Promise.allSettled(entries.map(entry=>entry.promise));
        }
        const remaining=await stopAdmissionOwner({...request,ownerType});
        return {interrupted:true,nativeConfirmed:remaining.length===0,pendingOwners:remaining.map(item=>item.requestId)};
      }
      if(ownerType==="smart-memory"){
        const runtime=projectRuntimeRegistry.get(String(request.projectId),{allowClosing:true});
        return workflowOrchestrator.interrupt(runtime.sourceRoot,String(request.ownerId));
      }
      throw Object.assign(new Error("Execution owner is unavailable."),{code:"TARGET_MISMATCH"});
    }
  });
  const executionAdapters=Object.fromEntries(["ordinary-chat","smart-memory","project-workflow","idea-architect","project-check","experimental-testing","project-content","project-cleanup","project-logging","project-autotests","auxiliary"].map(type=>[type,executionStatusAdapter(type)]));
  for(const ownerType of queueOwnerTypes)executionAdapters[ownerType]=createToolQueueControlAdapter({queue:toolQueueStore,coordinator:toolQueueCoordinator,ownerType});
  const nativeAuxiliaryStatus=executionAdapters.auxiliary,libraryQueueStatus=createToolQueueControlAdapter({queue:toolQueueStore,coordinator:toolQueueCoordinator,ownerType:'auxiliary'}),isLibraryQueueTarget=target=>typeof target.ownerId==='string'&&target.ownerId.startsWith('library:');
  executionAdapters.auxiliary={list:async request=>[...await nativeAuxiliaryStatus.list(request),...await libraryQueueStatus.list(request)],detail:target=>isLibraryQueueTarget(target)?libraryQueueStatus.detail(target):nativeAuxiliaryStatus.detail(target),command:request=>isLibraryQueueTarget(request)?libraryQueueStatus.command(request):nativeAuxiliaryStatus.command(request)};
  const nativeCheckStatus=executionAdapters["project-check"],queuedCheckStatus=createToolQueueControlAdapter({queue:toolQueueStore,coordinator:toolQueueCoordinator,ownerType:"project-check"}),hasCheckQueueOwner=target=>toolQueueStore.snapshot().jobs.some(job=>job.projectId===String(target.projectId)&&job.ownerType==="project-check"&&job.ownerId===String(target.ownerId)&&(!["completed","cancelled","error"].includes(job.state)||job.resourceLease));
  executionAdapters["project-check"]={
    list:async request=>{const queued=(await queuedCheckStatus.list(request)).filter(hasCheckQueueOwner),native=await nativeCheckStatus.list(request);return [...queued,...native.filter(record=>!queued.some(job=>job.projectId===record.projectId&&job.ownerId===record.ownerId))];},
    detail:target=>hasCheckQueueOwner(target)?queuedCheckStatus.detail(target):nativeCheckStatus.detail(target),
    command:request=>hasCheckQueueOwner(request)?queuedCheckStatus.command(request):nativeCheckStatus.command(request)
  };
  const centerContentStoreForContext=context=>new (require('./project-content/store').ProjectContentStore)({
      ...require('./project-content/storage-root').createContentStorageProvider({userDataRoot:contentOwnedRoot,contextForProject:async projectId=>{
        if(projectId!==context.projectId)throw Object.assign(new Error('Content read belongs to another project.'),{code:'TARGET_MISMATCH'});return context;
      }})
    });
  codexChatService.managedObservationProject=async sourceRoot=>{
    const {platformPathKey}=require('./multi-project/project-catalog-service');
    const rows=(await projectCatalogService.listReadonly()).filter(row=>typeof row.sourceRoot==='string'&&platformPathKey(row.sourceRoot)===platformPathKey(sourceRoot));
    if(rows.length!==1)return null;
    const context=await projectCatalogService.resolveReadonly(rows[0].projectId);
    return platformPathKey(context.sourceRoot)===platformPathKey(sourceRoot)?context.projectId:null;
  };
  const nativeCenterProviders=require('./multi-project/native-control-center-providers').createNativeControlCenterProviders({
    workflowStore,projectWorkflowStore:projectCenterStore,projectOwnerLayout,projectPromptStore,projectConversationStore,projectTurnReceipts,workJournalStore,threadRegistry,codeMapService,
    testingRootForContext:context=>testingRootForSource(context.projectId,context.sourceRoot),testingExecutionReadonly:context=>experimentalQueueBoundary.executionContextReadonly(context.projectId),loggingExecutionReadonly:(projectId,options)=>loggingQueueBoundary.executionContextReadonly(projectId,options),cleanupExecutionReadonly:(projectId,options)=>cleanupQueueBoundary.executionContextReadonly(projectId,options),contentStoreForContext:centerContentStoreForContext,queueSnapshotReadonly:()=>toolQueueStore.snapshot({includeControlReceipts:false}),managedLiveReadonly:options=>codexChatService.readManagedLocalTurnProjection(options),outboxReadonly:(context,options)=>codexChatService.executionOutboxReadonly(context,options),ordinaryJournalReadonly:(context,threadId,options)=>chatRecoveryJournal.readReadonly(context.sourceRoot,threadId,options),ordinaryFutureSettingsReadonly:(_context,options)=>codexChatService.ordinaryFutureSettingsReadonly(options)
  });
  // Pure host wiring, also exercised without booting Electron by the addressed
  const ordinaryLibraryCenter=require('./codex/ordinary-library-center').createOrdinaryLibraryCenter({cleanup:ordinaryLibraryCleanup,queue:toolQueueStore});
  nativeCenterProviders.auxiliary=ordinaryLibraryCenter;
  // contract tests. This creates callbacks, never a second owner or registry.
  function createMainNativeScopeCallbacks({catalog,layout,broker,resources,chat,managedStore,operations,stopAdmissionOwner,managedOrchestrator=null,stopManaged=null,confirmManaged=null,queue=null,liveOperationOwner=null}){
    const {invariant}=require('./multi-project/errors'),{nativeScopeTarget,scopeProjectBindings}=require('./multi-project/tool-queue-store'),{nativeScopeRootBinding}=require('./multi-project/native-control-center-reader');
    const hash=value=>require('node:crypto').createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const pending=row=>['running','pausing','unconfirmed','queued-capacity','queued-resource'].includes(row.status)||Boolean(row.lease);
    // ContentMetadataAccess's private UUID request contract, not an exemption
    // for arbitrary non-model/document owners (commands can execute work).
    const metadata=row=>row.ownerType==='project-content-metadata'&&row.requiresModel===false&&/^metadata-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/u.test(row.ownerId)&&row.idempotencyKey===row.ownerId&&!row.resourceParent&&!row.nativeDispatch&&!row.nativeEffect&&!row.commandFingerprint&&row.resourceClaims?.length>0&&row.resourceClaims.every(claim=>claim.domain==='documents'&&claim.confidence==='exact'&&typeof claim.resourceRoot==='string'&&require('node:path').isAbsolute(claim.resourceRoot));
    // A queued non-model IPC request has not acquired a grant or invoked its
    // listener. Its exact broker interruption rejects that original waiter;
    // this never treats an admitted/unknown resource owner as stopped.
    const neverStarted=row=>row.requiresModel===false&&!row.resourceParent&&!row.startedAt&&!row.lease&&!row.nativeDispatch&&!row.nativeEffect&&['queued-resource','queued-capacity','paused'].includes(row.status);
    const generic=row=>neverStarted(row)||row.requiresModel===true&&!row.resourceParent&&!['smart-memory','smart-memory-turn','project-workflow','project-workflow-turn','project-content-turn','project-check-turn','experimental-testing-turn','project-cleanup-turn','project-logging-turn','project-autotests-turn','implementation-map-turn'].includes(row.ownerType)&&['ordinary-chat','ordinary-chat-turn','idea-architect','idea-architect-turn','auxiliary','auxiliary-turn','code-map-turn'].includes(row.ownerType);
    const assertBindingsReadonly=async(originalRows,{target=null,scope,projectId,newIntent=false}={})=>{
      const rows=scopeProjectBindings(structuredClone(originalRows),scope,projectId),wanted=target?rows.filter(row=>row.projectId===target.projectId):rows;
      invariant(!target||wanted.length===1,'TARGET_MISMATCH','Native target lacks its original root.');
      const catalogRows=await catalog.listReadonly();
      invariant(Array.isArray(catalogRows)&&catalogRows.length<=1000&&new Set(catalogRows.map(row=>row.projectId)).size===catalogRows.length,'TARGET_MISMATCH','Native catalog is unavailable or ambiguous.');
      const available=new Set(catalogRows.map(row=>row.projectId));
      if(newIntent&&scope==='global')invariant(JSON.stringify([...available].sort())===JSON.stringify(rows.filter(row=>row.projectId===row.catalogProjectId).map(row=>row.projectId).sort()),'TARGET_MISMATCH','Confirmed native catalog composition changed before new intent.');
      // New roots/aliases do not join accepted replay. For a new intent the
      // reader's composition CAS and Global's assertCurrent authorize membership.
      const contexts=new Map();
      for(const row of wanted){
        invariant(available.has(row.catalogProjectId),'TARGET_MISMATCH','Original catalog project is unavailable.');
        let context=contexts.get(row.catalogProjectId);
        if(!context){context=await catalog.resolveReadonly(row.catalogProjectId);contexts.set(row.catalogProjectId,context);}
        invariant(context.projectId===row.catalogProjectId&&nativeScopeRootBinding(context)===row.binding,'TARGET_MISMATCH','Original native project root changed.');
        const aliases=layout.ownedProjectIdsReadonly(row.catalogProjectId,{ownerRoot:context.canvasStoreRoot});
        invariant(Array.isArray(aliases)&&aliases.length<=1000&&aliases.includes(row.projectId)&&layout.catalogProjectIdReadonly(row.projectId)===row.catalogProjectId,'TARGET_MISMATCH','Original native alias changed its canonical owner.');
        if(newIntent)invariant(JSON.stringify([...aliases].sort())===JSON.stringify(rows.filter(value=>value.catalogProjectId===row.catalogProjectId).map(value=>value.projectId).sort()),'TARGET_MISMATCH','Confirmed native aliases changed before new intent.');
      }
      // Recheck earlier roots after asynchronous catalog reads. No mutable
      // epoch/inspector assertion is part of an already accepted effect guard.
      for(const [id,context]of contexts){
        invariant(nativeScopeRootBinding(await catalog.resolveReadonly(id))===nativeScopeRootBinding(context),'TARGET_MISMATCH','Original native root changed during binding lookup.');
        const aliases=layout.ownedProjectIdsReadonly(id,{ownerRoot:context.canvasStoreRoot});
        invariant(wanted.filter(row=>row.catalogProjectId===id).every(row=>aliases.includes(row.projectId)&&layout.catalogProjectIdReadonly(row.projectId)===id),'TARGET_MISMATCH','Original alias changed during binding lookup.');
        if(newIntent)invariant(JSON.stringify([...aliases].sort())===JSON.stringify(rows.filter(row=>row.catalogProjectId===id).map(row=>row.projectId).sort()),'TARGET_MISMATCH','Confirmed alias composition changed during binding lookup.');
      }
      return {newIntent,roots:contexts.size};
    };
    const scopeNativeInventoryReadonly=async(frame,{scope,projectId,queueSnapshot,signal}={})=>{
      frame=structuredClone(frame);queueSnapshot=structuredClone(queueSnapshot);signal?.throwIfAborted();
      const rows=scopeProjectBindings(frame.projectBindings,scope,projectId),bound=new Set(rows.map(row=>row.projectId)),targets=[],issues=[],managedRuns=new Map(),codeMapOperations=new Set(),queueChildren=[];
      const issue=(code,identity)=>{invariant(issues.length<1000,'CENTER_READ_LIMIT','Native scope issues exceed their bound.');issues.push({code,ownerHash:hash(identity)});};
      const add=target=>{invariant(targets.length<1000,'CENTER_READ_LIMIT','Native scope targets exceed their bound.');targets.push(nativeScopeTarget(target));};
      const snapshot=broker.snapshot(),leases=resources.snapshot().leases;
      invariant(Array.isArray(snapshot.requests)&&snapshot.requests.length<=100000&&Array.isArray(leases)&&leases.length<=10000&&Array.isArray(queueSnapshot?.jobs)&&queueSnapshot.jobs.length<=10000,'CENTER_READ_LIMIT','Native scope owner snapshot exceeds its bound.');
      const active=snapshot.requests.filter(pending),jobs=queueSnapshot.jobs.filter(job=>!['completed','cancelled','error'].includes(job.state)||job.resourceLease);
      const leaseIdentity=lease=>lease&&Array.isArray(lease.claims)?[lease.leaseId,lease.generation,lease.projectId,lease.ownerType,lease.ownerId,hash(lease.claims)]:null;
      // Queue persistence deliberately stores only the lease pointer. Resolve
      // ownership and claims from the captured authoritative resource snapshot.
      const queueLeaseMatches=(job,lease)=>Boolean(job.resourceLease&&lease&&Array.isArray(lease.claims)&&job.resourceLease.leaseId===lease.leaseId&&job.resourceLease.generation===lease.generation&&job.projectId===lease.projectId&&job.ownerType===lease.ownerType&&job.ownerId===lease.ownerId);
      const queueParent=request=>{
        const parent=request.resourceParent||request.lease?.resourceLease&&{leaseId:request.lease.resourceLease.leaseId,generation:request.lease.resourceLease.generation,parentOwnerType:request.ownerType,parentOwnerId:request.ownerId};
        if(!parent)return false;
        const candidates=jobs.filter(job=>job.projectId===request.projectId&&job.ownerType===parent.parentOwnerType&&job.ownerId===parent.parentOwnerId&&job.resourceLease?.leaseId===parent.leaseId&&job.resourceLease.generation===parent.generation);
        if(candidates.length!==1)return false;
        const job=candidates[0],live=leases.filter(item=>item.leaseId===parent.leaseId);
        // The captured nativeRef belongs to this exact queue attempt/lease.
        // Same-name admissions, stale generations and orphan grants never map.
        return typeof job.jobId==='string'&&Number.isSafeInteger(job.attempt)&&job.attempt>0&&job.nativeRef&&Object.keys(job.nativeRef).length>0&&live.length===1&&queueLeaseMatches(job,live[0]);
      };
      const selected=active.filter(row=>scope==='global'||bound.has(row.projectId));
      const projectIds=[...new Set(selected.filter(row=>bound.has(row.projectId)).map(row=>row.projectId))].sort(),ownerTypes=[...new Set(selected.map(row=>row.ownerType))].sort();
      invariant(ownerTypes.length<=100,'CENTER_READ_LIMIT','Native scope owner types exceed their bound.');
      const captured=projectIds.length&&ownerTypes.length?broker.scopeStopTargetsReadonly({projectIds,ownerTypes,wholeInvocations:true}):{targets:[],coverage:{complete:true}};
      invariant(captured.coverage?.complete===true,'CENTER_SCOPE_PARTIAL','Native broker capture is incomplete.');
      const byRequest=new Map(captured.targets.map(target=>[target.reference.requestId,target]));
      const independent=[];
      for(const request of selected){
        signal?.throwIfAborted();
        if(metadata(request))continue;
        if(!bound.has(request.projectId)){issue('NATIVE_SCOPE_ORPHAN_ADMISSION',request.requestId);continue;}
        if(queueParent(request)){const target=byRequest.get(request.requestId);invariant(target,'CENTER_READ_CHANGED','Original queue child changed during capture.');queueChildren.push(target.id);continue;}
        const target=byRequest.get(request.requestId);invariant(target,'CENTER_READ_CHANGED','Native admission changed during scope capture.');independent.push({request,target});
      }
      // Resource-only/orphan full parents cannot disappear behind broker/model
      // coverage. A paused status is never evidence to release their grant.
      for(const lease of leases){
        if(scope!=='global'&&!bound.has(lease.projectId))continue;
        const queueMatches=jobs.filter(job=>queueLeaseMatches(job,lease));
        if(queueMatches.length===1)continue;
        const owners=active.filter(row=>row.projectId===lease.projectId&&row.ownerType===lease.ownerType&&row.ownerId===lease.ownerId&&JSON.stringify(leaseIdentity(row.lease?.resourceLease))===JSON.stringify(leaseIdentity(lease)));
        if(owners.length===1)continue; // Already classified above, including metadata.
        issue('NATIVE_SCOPE_ORPHAN_RESOURCE',lease.leaseId);
      }
      // Bounded native pages are read only for explicit scope capture, never an
      // overview. Missing legacy/run/operation ownership is explicit partial.
      for(const context of frame.contexts){
        signal?.throwIfAborted();
        for(const kind of ['managed','operations']){
          let afterId=null,pages=0;
          do{
            signal?.throwIfAborted();
            if(++pages>10){issue('NATIVE_SCOPE_OWNER_PAGE_LIMIT',[context.projectId,kind]);break;}
            try{
              const page=kind==='managed'?await managedStore.listTasksReadonly(context.sourceRoot,{afterId,limit:100,signal}):await operations.store.listReadonly(context.sourceRoot,{afterId,limit:100,signal});
              invariant(Array.isArray(page.records)&&page.records.length<=100&&typeof page.coverage?.complete==='boolean','CENTER_PROVIDER_INVALID','Native owner scope page is invalid.');
              if(!page.coverage.complete)issue('NATIVE_SCOPE_OWNER_PAGE_PARTIAL',[context.projectId,kind,pages]);
              for(const record of page.records){
                if(kind==='managed'){
                  const isActive=require('./continuous-workflow/smart-memory-domain').isActivePhase(record.phase)||['running','waiting-capacity','needs-attention','provider-switch'].includes(record.runStatus);
                  const fingerprint=typeof record.runId==='string'?require('./continuous-workflow/runtime-contract').managedRunAdmissionFingerprint({projectId:context.projectId,sourceRoot:context.sourceRoot,taskId:record.taskId,runId:record.runId}):null;
                  const hasAdmission=independent.some(({request})=>request.projectId===context.projectId&&request.commandFingerprint===fingerprint&&request.ownerId===record.taskId&&['smart-memory','smart-memory-turn'].includes(request.ownerType));
                  if(isActive||hasAdmission){
                    const current=typeof managedStore.getTaskReadonly==='function'?await managedStore.getTaskReadonly(context.sourceRoot,record.taskId,{runId:record.runId,signal}):null;
                    const linked=current?.coverage?.complete===true&&current.task.projectId===context.projectId&&current.task.taskId===record.taskId&&current.task.selectedRunId===record.runId&&current.state.runId===record.runId&&current.task.revision===record.taskRevision&&current.state.revision===record.revision;
                    const bridgeAvailable=linked&&current.state.lightweightFlow?.owner===require('./continuous-workflow/lightweight-execution').FLOW_OWNER&&typeof managedOrchestrator?.interruptRunExact==='function'&&typeof managedStore.interruptRunExact==='function'&&typeof broker.managedRunTerminalReadonly==='function'&&typeof broker.settleManagedResourceParentStopExact==='function'&&typeof managedStore.controlReceiptReadonly==='function'&&typeof managedStore.settleControlStopExact==='function'&&typeof stopManaged==='function'&&typeof confirmManaged==='function';
                    const parents=independent.filter(({request})=>request.projectId===context.projectId&&request.ownerType==='smart-memory'&&request.ownerId===record.taskId&&request.commandFingerprint===fingerprint&&request.requiresModel===false&&!request.resourceParent);
                    invariant(parents.length<=1,'NATIVE_STOP_UNCONFIRMED','Managed original full parent is ambiguous.');
                    const parent=parents[0],terminalParentBound=!['completed','closed'].includes(current?.state?.phase)||Boolean(parent?.request.lease?.resourceLease&&!parent.request.nativeDispatch&&!parent.request.nativeEffect?.threadId&&!parent.request.nativeEffect?.turnId),supported=bridgeAvailable&&terminalParentBound,parentRef=parent?{requestId:parent.target.reference.requestId,idempotencyKey:parent.target.reference.idempotencyKey,accountGeneration:parent.target.reference.accountGeneration,claimsFingerprint:parent.target.reference.claimsFingerprint,parentResourceBinding:managedParentResourceBinding(parent.request)}:{};
                    add({kind:'native-owner',projectId:context.projectId,ownerType:'smart-memory',ownerId:record.taskId,reference:{nativeKind:supported?'managed-run':'managed-run-unavailable',taskId:record.taskId,runId:record.runId,expectedTaskRevision:record.taskRevision,expectedRunRevision:record.revision,commandFingerprint:fingerprint,...parentRef}});
                    if(supported)managedRuns.set(JSON.stringify([context.projectId,record.taskId,fingerprint]),true);
                    else issue('MANAGED_SCOPE_RUN_BRIDGE_UNAVAILABLE',[context.projectId,record.taskId,record.runId]);
                  }
                }else if(record.owner==='auxiliary-llm'&&!require('./operation-state/operation-domain').isTerminal(record)){
                  const ref=record.ownerRef,exact=typeof ref?.jobId==='string'&&['code-map-description','code-map-code-description'].includes(ref.jobType)&&record.correlation?.jobId===ref.jobId&&record.correlation.jobType===ref.jobType;
                  const nativeOwner=exact&&typeof liveOperationOwner==='function'?liveOperationOwner(record.correlation,{projectRoot:context.sourceRoot,operationId:record.operationId,attemptId:record.attemptId,ownerRef:{...ref}}):null;
                  const supported=exact&&nativeOwner&&['running','pausing','stopping','paused'].includes(nativeOwner.status)&&typeof operations.requestStopExact==='function'&&typeof operations.stopReceiptReadonly==='function'&&typeof queue?.nativeScopeIntentReadonly==='function';
                  const fingerprint=exact?require('./code-map-description-queue').descriptionInvocationFingerprint(context.sourceRoot,{operationId:record.operationId,attemptId:record.attemptId,...ref}):null;
                  add({kind:'native-owner',projectId:context.projectId,ownerType:'code-map',ownerId:record.operationId,reference:{nativeKind:supported?'code-map-operation':'code-map-operation-unavailable',operationId:record.operationId,attemptId:record.attemptId,jobId:ref?.jobId??null,jobType:ref?.jobType??null,revision:record.revision,commandFingerprint:fingerprint}});
                  if(supported)codeMapOperations.add(JSON.stringify([context.projectId,ref.jobId,fingerprint]));
                  else issue('CODE_MAP_SCOPE_OPERATION_BRIDGE_UNAVAILABLE',[context.projectId,record.operationId,record.attemptId]);
                }else if(!require('./operation-state/operation-domain').isTerminal(record)){
                  const correlation=record.correlation||{},exactTurn=record.owner==='ordinary-chat'&&typeof correlation.threadId==='string'&&typeof correlation.turnId==='string'&&selected.some(request=>request.projectId===context.projectId&&['ordinary-chat','ordinary-chat-turn'].includes(request.ownerType)&&(request.ownerId===correlation.threadId||request.requiresModel===true&&!request.resourceParent)&&[request.nativeDispatch,request.nativeEffect].some(turn=>turn?.threadId===correlation.threadId&&turn.turnId===correlation.turnId));
                  const exactRun=record.owner==='managed-task'&&typeof correlation.taskId==='string'&&typeof correlation.runId==='string'&&managedRuns.has(JSON.stringify([context.projectId,correlation.taskId,require('./continuous-workflow/runtime-contract').managedRunAdmissionFingerprint({projectId:context.projectId,sourceRoot:context.sourceRoot,taskId:correlation.taskId,runId:correlation.runId})]));
                  const exactQueue=jobs.some(job=>rows.some(row=>row.projectId===job.projectId&&row.catalogProjectId===context.projectId)&&(job.nativeRef?.operationId===record.operationId||job.nativeRef?.stageOperationId===record.operationId));
                  if(!exactTurn&&!exactRun&&!exactQueue){
                    add({kind:'native-owner',projectId:context.projectId,ownerType:record.owner,ownerId:record.operationId,reference:{nativeKind:'native-operation-unavailable',operationId:record.operationId,attemptId:record.attemptId,revision:record.revision}});
                    issue('NATIVE_SCOPE_OPERATION_OWNER_UNBOUND',[context.projectId,record.operationId,record.attemptId]);
                  }
                }
              }
              invariant(page.nextCursor===null||typeof page.nextCursor==='string'&&page.nextCursor!==afterId,'CENTER_PROVIDER_INVALID','Native scope cursor is invalid.');afterId=page.nextCursor;
            }catch(error){if(signal?.aborted)throw error;if(['CENTER_READ_LIMIT','QUEUE_CONTROL_LIMIT'].includes(error.code))throw error;issue('NATIVE_SCOPE_OWNER_READ_UNAVAILABLE',[context.projectId,kind]);break;}
          }while(afterId!==null);
        }
        try{
          const view=await chat.executionOutboxProjectStopReadonly(context,{signal,maxBytes:1024*1024});
          invariant(typeof view.coverage?.complete==='boolean'&&Array.isArray(view.queues)&&view.queues.length<=1000,'CENTER_PROVIDER_INVALID','Native project outbox is invalid.');
          if(!view.coverage.complete)issue('NATIVE_SCOPE_OUTBOX_PARTIAL',context.projectId);
          if(view.queues.some(queue=>queue.items.length)){
            invariant(Number.isSafeInteger(view.basisRevision)&&view.basisRevision>=0&&/^sha256:[a-f0-9]{64}$/u.test(view.projectRevision),'CENTER_PROVIDER_INVALID','Native project outbox basis is unavailable.');
            add({kind:'native-owner',projectId:context.projectId,ownerType:'execution-outbox',ownerId:'project-batch:'+hash(context.projectId),reference:{nativeKind:'execution-outbox-project-batch',basisRevision:view.basisRevision,projectRevision:view.projectRevision},...(view.originalSubject?{originalSubject:view.originalSubject}:{})});
            if(view.queues.some(queue=>queue.items.some(item=>item.recoveryState==='inflight'||item.editing||item.delivering||item.steeredWith||['saving','dispatching'].includes(item.deliveryState))||queue.items.length&&queue.pauseReason==='restored-uncertain'))issue('NATIVE_OUTBOX_DELIVERY_UNCONFIRMED',context.projectId);
          }
        }catch(error){if(signal?.aborted)throw error;if(['CENTER_READ_LIMIT','QUEUE_CONTROL_LIMIT'].includes(error.code))throw error;issue('NATIVE_SCOPE_OUTBOX_READ_UNAVAILABLE',context.projectId);}
      }
      for(const {request,target}of independent){
        if(['smart-memory','smart-memory-turn'].includes(request.ownerType)&&managedRuns.has(JSON.stringify([request.projectId,request.ownerId,request.commandFingerprint])))continue;
        add(target);
        if(!generic(request))issue(request.ownerType==='smart-memory'||request.ownerType==='smart-memory-turn'?'MANAGED_SCOPE_RUN_BRIDGE_UNAVAILABLE':request.resourceParent?'NATIVE_SCOPE_PARENT_UNBOUND':'NATIVE_SCOPE_OWNER_UNSUPPORTED',target.id);
        if(request.requiresModel===true&&['auxiliary','auxiliary-turn','code-map-turn'].includes(request.ownerType)&&!codeMapOperations.has(JSON.stringify([rows.find(row=>row.projectId===request.projectId)?.catalogProjectId,request.ownerId,request.commandFingerprint])))issue('CODE_MAP_OR_AUXILIARY_SCOPE_OWNER_BRIDGE_UNAVAILABLE',target.id);
      }
      signal?.throwIfAborted();targets.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);issues.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
      invariant(new Set(targets.map(target=>target.id)).size===targets.length&&Buffer.byteLength(JSON.stringify(targets))<=2*1024*1024,'CENTER_READ_LIMIT','Native owner scope is duplicated or exceeds its byte budget.');
      // Bind authoritative resource ownership/claims as well as thin queue
      // pointers. Heartbeats only extend time and must not invalidate a view.
      const resourceRows=leases.filter(lease=>scope==='global'||bound.has(lease.projectId)).map(lease=>{
        invariant(Array.isArray(lease.claims),'CENTER_PROVIDER_INVALID','Authoritative resource claims are unavailable.');
        return [lease.leaseId,lease.generation,lease.projectId,lease.ownerType,lease.ownerId,lease.accountGeneration??null,lease.requiresReconciliation===true,lease.outcome??null,hash(lease.claims)];
      }).sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
      invariant(Buffer.byteLength(JSON.stringify(resourceRows))<=2*1024*1024,'CENTER_READ_LIMIT','Native resource composition exceeds its byte budget.');
      return {targets,coverage:{complete:issues.length===0,source:'main-native-scope-owners',resourceRevision:hash(resourceRows),queueChildren:queueChildren.sort(),issues}};
    };
    const originalContext=async(target,scope)=>{
      await assertBindingsReadonly(scope.projectBindings,{target,scope:scope.scope,projectId:scope.projectId});
      const row=scope.projectBindings.find(row=>row.projectId===target.projectId),context=await catalog.resolveReadonly(row.catalogProjectId);
      invariant(context.projectId===row.catalogProjectId&&nativeScopeRootBinding(context)===row.binding,'TARGET_MISMATCH','Original effect root changed.');
      await assertBindingsReadonly(scope.projectBindings,{target,scope:scope.scope,projectId:scope.projectId});return context;
    };
    const admissionContextReadonly=async(target,scope)=>{
      const context=await originalContext(target,scope),row=broker.scopeStopTargetReadonly(target),lease=row.lease?.resourceLease;
      if(lease){
        const resource=resources.snapshot().leases.find(value=>value.leaseId===lease.leaseId);
        invariant(resource&&resource.projectId===row.projectId&&resource.ownerType===row.ownerType&&resource.ownerId===row.ownerId&&resource.generation===lease.generation&&resource.accountGeneration===lease.accountGeneration&&JSON.stringify(resource.claims)===JSON.stringify(row.resourceClaims),'TARGET_MISMATCH','Original admitted resource owner changed.');
      }
      return context;
    };
    const outboxInput=(target,scope)=>({commandId:'scope-child:'+hash([scope.commandId,target.id]),projectId:target.projectId,basisRevision:target.reference.basisRevision,expectedRevision:target.reference.projectRevision,binding:hash([scope.binding,target.id]),...(target.originalSubject?{originalSubject:target.originalSubject}:{})});
    const managedParentResourceBinding=row=>{
      const lease=row.lease?.resourceLease;
      return hash(lease?[lease.leaseId,lease.generation,lease.projectId,lease.ownerType,lease.ownerId,lease.accountGeneration,lease.claims]:null);
    };
    const originalManagedParent=target=>{
      const ref=target.reference;if(!ref.requestId)return null; // Older accepted intents retain their strict terminal proof.
      const parent=nativeScopeTarget({kind:'admission',projectId:target.projectId,ownerType:'smart-memory',ownerId:target.ownerId,reference:{nativeKind:'admission-resource-cycle',requestId:ref.requestId,idempotencyKey:ref.idempotencyKey,accountGeneration:ref.accountGeneration,claimsFingerprint:ref.claimsFingerprint,commandFingerprint:ref.commandFingerprint,resourceParentLeaseId:null,resourceParentGeneration:null}});
      const row=broker.scopeStopTargetReadonly(parent);
      if(row.lease)invariant(managedParentResourceBinding(row)===ref.parentResourceBinding,'TARGET_MISMATCH','Managed captured resource parent changed.');
      return {target:parent,resourceBinding:ref.parentResourceBinding};
    };
    const managedInput=(target,scope)=>({commandId:'scope-child-'+hash([scope.commandId,target.id]),action:'interrupt',projectId:target.projectId,taskId:target.reference.taskId,runId:target.reference.runId,expectedTaskRevision:target.reference.expectedTaskRevision,expectedRunRevision:target.reference.expectedRunRevision,binding:hash([scope.binding,target.id])});
    const operationInput=(target,scope)=>({commandId:'scope-child-'+hash([scope.commandId,target.id]),operationId:target.reference.operationId,attemptId:target.reference.attemptId,ownerRef:{jobId:target.reference.jobId,jobType:target.reference.jobType},expectedRevision:target.reference.revision,binding:hash([scope.binding,target.id])});
    const originalNativeTargets=scope=>{
      const receipt=queue?.nativeScopeIntentReadonly({scope:scope.scope,projectId:scope.projectId,commandId:scope.commandId,binding:scope.binding});
      invariant(Array.isArray(receipt?.nativeTargets),'QUEUE_CONTROL_RECEIPT_UNAVAILABLE','Original native scope composition is unavailable.');return receipt.nativeTargets;
    };
    const assertOriginalAccepted=async(target,scope)=>{
      const receipt=queue?.nativeScopeIntentReadonly({scope:scope.scope,projectId:scope.projectId,commandId:scope.commandId,binding:scope.binding});
      invariant(receipt&&JSON.stringify(receipt.projectBindings)===JSON.stringify(scope.projectBindings)&&receipt.nativeTargets?.some(row=>row.id===target.id&&JSON.stringify(row)===JSON.stringify(target)),'TARGET_MISMATCH','Original native subject or root binding is outside its retained parent receipt.');
      await originalContext(target,scope);
      const retained=queue.nativeScopeIntentReadonly({scope:scope.scope,projectId:scope.projectId,commandId:scope.commandId,binding:scope.binding});
      invariant(retained&&JSON.stringify(retained.projectBindings)===JSON.stringify(receipt.projectBindings)&&retained.nativeTargets?.some(row=>row.id===target.id&&JSON.stringify(row)===JSON.stringify(target)),'TARGET_MISMATCH','Original parent changed during native writer authorization.');
    };
    const sameOriginalRoot=(left,right,scope)=>{
      const a=scope.projectBindings.find(row=>row.projectId===left),b=scope.projectBindings.find(row=>row.projectId===right);
      return Boolean(a&&b&&a.catalogProjectId===b.catalogProjectId&&a.binding===b.binding);
    };
    const operationForAdmission=(target,scope)=>{
      const candidates=originalNativeTargets(scope).filter(row=>row.kind==='native-owner'&&row.reference.nativeKind==='code-map-operation'&&sameOriginalRoot(row.projectId,target.projectId,scope)&&row.reference.jobId===target.ownerId&&row.reference.commandFingerprint===target.reference.commandFingerprint);
      invariant(candidates.length===1,'NATIVE_SCOPE_OWNER_UNSUPPORTED','Original model invocation lacks its exact operation/attempt stop owner.');return candidates[0];
    };
    const cancelOperation=async(target,scope,assertCurrent)=>{
      const context=await originalContext(target,scope),input=operationInput(target,scope),guard=async()=>{await assertCurrent();await originalContext(target,scope);};
      // Native operation receipt lookup precedes mutable revision/owner checks.
      const known=await operations.stopReceiptReadonly(context.sourceRoot,input);
      if(!known)await assertOriginalAccepted(target,scope);
      const ack=await operations.requestStopExact(context.sourceRoot,{...input,replayOnly:Boolean(known)},{beforeCommit:guard,beforeEffect:guard,assertAccepted:async loaded=>{await assertOriginalAccepted(target,scope);invariant(loaded.operationId===target.reference.operationId&&loaded.attemptId===target.reference.attemptId&&loaded.ownerRef?.jobId===target.reference.jobId&&loaded.ownerRef?.jobType===target.reference.jobType&&require('./code-map-description-queue').descriptionInvocationFingerprint(context.sourceRoot,{operationId:loaded.operationId,attemptId:loaded.attemptId,...loaded.ownerRef})===target.reference.commandFingerprint,'TARGET_MISMATCH','Original Code Map attempt changed inside its native writer.');}});
      invariant(!ack.error,'NATIVE_STOP_UNCONFIRMED','Original native operation stop remains unconfirmed.');
      for(const child of originalNativeTargets(scope).filter(row=>row.kind==='admission'&&sameOriginalRoot(row.projectId,target.projectId,scope)&&row.ownerId===target.reference.jobId&&row.reference.commandFingerprint===target.reference.commandFingerprint)){
        const childGuard=async()=>{await guard();await originalContext(child,scope);};
        await childGuard();await stopAdmissionOwner({projectId:child.projectId,ownerType:child.ownerType,ownerId:child.ownerId,scopeTarget:child,resolveContextReadonly:()=>admissionContextReadonly(child,scope),assertCurrent:childGuard});
      }
      return ack;
    };
    const cancelNativeTarget=async(target,scope,{assertCurrent})=>{
      target=structuredClone(target);scope=structuredClone(scope);await assertCurrent();
      invariant(nativeScopeTarget(target).id===target.id,'TARGET_MISMATCH','Original native target changed.');
      if(target.kind==='native-owner'&&target.reference.nativeKind==='code-map-operation')return cancelOperation(target,scope,assertCurrent);
      if(target.kind==='native-owner'&&target.reference.nativeKind==='managed-run'){
        const context=await originalContext(target,scope),input=managedInput(target,scope);
        invariant(typeof stopManaged==='function'&&typeof confirmManaged==='function'&&typeof managedOrchestrator?.interruptRunExact==='function'&&typeof managedStore.interruptRunExact==='function'&&typeof broker.managedRunTerminalReadonly==='function'&&typeof broker.settleManagedResourceParentStopExact==='function','NATIVE_SCOPE_OWNER_UNSUPPORTED','Original Managed whole-run bridge is unavailable.');
        let receipt=await managedStore.controlReceiptReadonly(context.sourceRoot,input);
        const effectGuard=async()=>{await assertCurrent();await originalContext(target,scope);};
        if(!receipt){
          const assertAccepted=async()=>{
            await effectGuard();
            invariant(originalNativeTargets(scope).some(row=>row.id===target.id&&JSON.stringify(row)===JSON.stringify(target)),'TARGET_MISMATCH','Original Managed run is outside its accepted scope receipt.');
          };
          const result=await managedOrchestrator.interruptRunExact(context.sourceRoot,input,{assertCurrent:effectGuard,assertAccepted});receipt=result.receipt;
        }
        invariant(receipt?.action==='interrupt'&&receipt.taskId===input.taskId&&receipt.runId===input.runId,'TARGET_MISMATCH','Original Managed interruption receipt differs.');
        if(!receipt.stopProof){
          await effectGuard();await stopManaged(context,receipt,{assertCurrent:effectGuard,wholeInvocations:true,retainedParent:originalManagedParent(target)});
          return managedStore.settleControlStopExact(context.sourceRoot,input,{assertCurrent:effectGuard,confirmEffect:value=>confirmManaged(context,value)});
        }
        return receipt;
      }
      if(target.kind==='native-owner'&&target.reference.nativeKind==='execution-outbox-project-batch'){
        const context=await originalContext(target,scope),input=outboxInput(target,scope);
        // Lookup the ORIGINAL child receipt before any current outbox read/CAS.
        const receipt=await chat.executionOutboxProjectStopReceiptReadonly(context,input);
        if(receipt){try{await chat.executionOutboxProjectStopProofReadonly(context,input);return receipt;}catch(error){if(error.code!=='NATIVE_STOP_UNCONFIRMED')throw error;}}
        if(target.originalSubject)await assertOriginalAccepted(target,scope);
        return chat.controlExecutionOutboxProjectStop(context,{...input,replayOnly:Boolean(receipt)},{assertCurrent:async()=>{await assertCurrent();await originalContext(target,scope);return input.binding;},...(target.originalSubject?{assertAccepted:async subject=>{invariant(JSON.stringify(subject)===JSON.stringify(target.originalSubject),'TARGET_MISMATCH','Original outbox subject changed.');await assertOriginalAccepted(target,scope);}}:{})});
      }
      invariant(target.kind==='admission'&&['admission-model-cycle','admission-resource-cycle'].includes(target.reference.nativeKind),'NATIVE_SCOPE_OWNER_UNSUPPORTED','This original native owner lacks a whole-owner scope bridge.');
      const row=broker.scopeStopTargetReadonly(target);
      invariant(generic(row),'NATIVE_SCOPE_OWNER_UNSUPPORTED','Native whole-owner intent/proof is required before stopping this admission.');
      if(row.requiresModel===true&&['auxiliary','auxiliary-turn','code-map-turn'].includes(row.ownerType))return cancelOperation(operationForAdmission(target,scope),scope,assertCurrent);
      await originalContext(target,scope);await assertCurrent();
      return stopAdmissionOwner({projectId:target.projectId,ownerType:target.ownerType,ownerId:target.ownerId,scopeTarget:target,resolveContextReadonly:()=>admissionContextReadonly(target,scope),assertCurrent:async()=>{await assertCurrent();await originalContext(target,scope);}});
    };
    const confirmNativeTarget=async(target,scope,{assertCurrent})=>{
      target=structuredClone(target);scope=structuredClone(scope);await assertCurrent();await originalContext(target,scope);
      if(target.kind==='native-owner'&&target.reference.nativeKind==='code-map-operation'){
        const context=await originalContext(target,scope),receipt=await operations.stopReceiptReadonly(context.sourceRoot,operationInput(target,scope)),record=receipt?.record;
        invariant(record&&typeof liveOperationOwner==='function','NATIVE_STOP_UNCONFIRMED','Original native operation intent is unavailable.');
        const owner=liveOperationOwner(record.correlation,{projectRoot:context.sourceRoot,operationId:record.operationId,attemptId:record.attemptId,ownerRef:{...record.ownerRef}});
        invariant(require('./operation-state/operation-domain').isTerminal(record)&&(!owner||['completed','cancelled','stopped','error','failed'].includes(owner.status)),'NATIVE_STOP_UNCONFIRMED','Original operation owner remains active or unknown.');
        const children=originalNativeTargets(scope).filter(row=>row.kind==='admission'&&sameOriginalRoot(row.projectId,target.projectId,scope)&&row.ownerId===target.reference.jobId&&row.reference.commandFingerprint===target.reference.commandFingerprint).map(row=>broker.scopeStopTargetReadonly(row));
        invariant(children.every(row=>!pending(row)&&Number.isFinite(row.finishedAt))&&!broker.snapshot().requests.some(row=>sameOriginalRoot(row.projectId,target.projectId,scope)&&row.commandFingerprint===target.reference.commandFingerprint&&pending(row)),'NATIVE_STOP_UNCONFIRMED','Original operation has active or unknown native effects.');
        await assertCurrent();return {targetId:target.id,effectStopped:true,effectActive:false,unknown:false,evidenceHash:'sha256:'+hash([target.id,receipt.controlReceipt.eventId,record.revision,record.result,children.map(row=>[row.requestId,row.status,row.finishedAt])])};
      }
      if(target.kind==='native-owner'&&target.reference.nativeKind==='managed-run'){
        const context=await originalContext(target,scope),receipt=await managedStore.controlReceiptReadonly(context.sourceRoot,managedInput(target,scope));
        invariant(receipt?.stopProof&&typeof confirmManaged==='function','NATIVE_STOP_UNCONFIRMED','Original Managed full-parent proof is unavailable.');
        const proof=await confirmManaged(context,receipt);await assertCurrent();
        invariant(proof.commandId===receipt.commandId&&proof.fingerprint===receipt.fingerprint&&proof.receiptRevision===receipt.revision,'NATIVE_STOP_UNCONFIRMED','Managed full-parent readback differs from its original receipt.');
        return {...proof,targetId:target.id};
      }
      if(target.kind==='native-owner'&&target.reference.nativeKind==='execution-outbox-project-batch'){
        const context=await originalContext(target,scope),proof=await chat.executionOutboxProjectStopProofReadonly(context,outboxInput(target,scope));
        await assertCurrent();return {...proof,targetId:target.id};
      }
      invariant(target.kind==='admission'&&['admission-model-cycle','admission-resource-cycle'].includes(target.reference.nativeKind),'NATIVE_SCOPE_OWNER_UNSUPPORTED','Native full-parent proof is unavailable.');
      const row=broker.scopeStopTargetReadonly(target);
      invariant(generic(row),'NATIVE_SCOPE_OWNER_UNSUPPORTED','Native whole-owner proof is unavailable.');
      if(row.requiresModel===true&&['auxiliary','auxiliary-turn','code-map-turn'].includes(row.ownerType))operationForAdmission(target,scope);
      const stopped=['completed','stopped','error','paused'].includes(row.status)&&!row.lease&&Number.isFinite(row.finishedAt);
      invariant(stopped,'NATIVE_STOP_UNCONFIRMED','Original native invocation still owns an active or unknown hold.');
      return {targetId:target.id,effectStopped:true,effectActive:false,unknown:false,evidenceHash:'sha256:'+hash([target.id,row.status,row.finishedAt,row.nativeDispatch,row.nativeEffect])};
    };
    return {scopeNativeInventoryReadonly,assertBindingsReadonly,cancelNativeTarget,confirmNativeTarget};
  }
  const nativeScopeCallbacks=createMainNativeScopeCallbacks({catalog:projectCatalogService,layout:projectOwnerLayout,broker:executionAdmissionBroker,resources:resourceCoordinator,chat:codexChatService,managedStore:workflowStore,operations:operationStateService,stopAdmissionOwner,managedOrchestrator:workflowOrchestrator,stopManaged:stopManagedOwnerFromCenter,confirmManaged:confirmManagedOwnerStoppedReadonly,queue:toolQueueStore,liveOperationOwner:codeMapDescriptionOwner});
  const nativeCenterReader=new (require('./multi-project/native-control-center-reader').NativeControlCenterReader)({catalog:projectCatalogService,providers:nativeCenterProviders,queue:toolQueueStore,admission:executionAdmissionBroker,
    scopeNativeInventoryReadonly:nativeScopeCallbacks.scopeNativeInventoryReadonly,
    queueControls:{auxiliary:libraryQueueStatus,'project-check':createToolQueueControlAdapter({queue:toolQueueStore,coordinator:toolQueueCoordinator,ownerType:'project-check'}),'project-autotests':executionAdapters['project-autotests'],'project-logging':executionAdapters['project-logging'],'project-cleanup':executionAdapters['project-cleanup'],'implementation-map':executionAdapters['implementation-map'],'project-workflow':executionAdapters['project-workflow'],'project-content':executionAdapters['project-content'],'idea-architect':executionAdapters['idea-architect'],'experimental-testing':executionAdapters['experimental-testing']},
    scopeOwnedProjectIdsReadonly:context=>projectOwnerLayout.ownedProjectIdsReadonly(context.projectId,{ownerRoot:context.canvasStoreRoot}),
    liveOwnerSources:[
      {ownerTypes:['auxiliary:ordinary-library-cleanup'],read:()=>ordinaryLibraryCenter.activityReadonly()},
      {ownerTypes:["idea-architect"],read:()=>ideaArchitectService.executionActivityReadonly()},
      {ownerTypes:["idea-architect:idea-operation"],read:()=>ideaArchitectService.operationRunner.executionActivityReadonly()},
      {ownerTypes:["ordinary-chat"],read:()=>codexChatService.executionActivityReadonly()},
      {ownerTypes:["project-autotests"],read:()=>projectAutotestsService.executionActivityReadonly()},
      {ownerTypes:["experimental-testing"],read:()=>experimentalQueueBoundary.executionActivityReadonly()},
      {ownerTypes:["smart-memory"],read:()=>workflowOrchestrator.executionActivityReadonly()},
      {ownerTypes:["project-logging"],read:()=>loggingQueueBoundary.executionActivityReadonly()},
      {ownerTypes:["project-cleanup"],read:()=>cleanupQueueBoundary.executionActivityReadonly()},
      {ownerTypes:["project-content"],read:()=>projectContentRuntime.modelBoundary?.runner.executionActivityReadonly()||[]},
      {ownerTypes:["implementation-map"],read:()=>[...authoredMapJobs.values()].flatMap(job=>job.executionActivityReadonly())},
      {ownerTypes:["project-check"],read:()=>checksQueueBoundary.executionActivityReadonly()},
      {ownerTypes:["code-map"],nativeOwnerTypes:["auxiliary"],read:()=>require('./code-map-description-queue').descriptionActivityReadonly(codeMapDescriptionJobs)},
      {ownerTypes:["ui-design"],read:()=>uiDesignQueueBoundary.executionActivityReadonly()},
      {ownerTypes:["idea-architect:plan-chain"],read:()=>planQueueBoundary.executionActivityReadonly()},
      {ownerTypes:["project-workflow"],read:()=>projectSchedulerService.executionActivityReadonly()}
    ],localActivityOwnerTypes:['ordinary-chat','project-autotests','experimental-testing','smart-memory','project-logging','project-cleanup','project-content','implementation-map','project-check','code-map','ui-design','idea-architect','idea-architect:plan-chain','idea-architect:idea-operation','project-workflow'],
    accountSnapshotReadonly:()=>({limits:usageStatisticsService.accountSnapshotReadonly(),access:{confirmedReady:providerAccessBinding?.isReady()===true,accountGeneration:Number(accountGenerationBarrier?.generation?.()??0)}}),
    links:require('./multi-project/native-control-center-links').createNativeControlCenterLinks({store:projectCenterStore,layout:projectOwnerLayout,contentStoreForContext:centerContentStoreForContext})});
  // Keep shutdown's execution adapters intact. Native reads remain passive;
  // only owners with their addressed task/cycle CAS gate receive controls.
  const nativeCenterAdapters=Object.fromEntries([...new Set([...Object.keys(nativeCenterProviders),...Object.keys(executionAdapters)])].map(ownerType=>[ownerType,nativeCenterReader.adapter(ownerType)]));
  nativeCenterAdapters['project-workflow']=projectCenterService.controlCenterAdapter({base:nativeCenterAdapters['project-workflow'],catalog:projectCatalogService,resources:resourceCoordinator,queue:toolQueueStore,admission:executionAdmissionBroker});
  nativeCenterAdapters['ui-design']={...nativeCenterAdapters['ui-design'],
    detail:async request=>uiDesignService.centerDetail(await nativeCenterReader.detail('ui-design',request)),
    findCommand:async request=>uiDesignService.centerControlReceiptReadonly(await projectCatalogService.resolveReadonly(request.projectId),request),
    command:async request=>{
      const context=await projectCatalogService.resolveReadonly(request.projectId),identity=value=>JSON.stringify([value.projectId,value.projectUuid,value.sourceRoot,value.workingRoot,value.canvasStoreRoot,value.namespace,value.contextEpoch,value.accessMode,value.accessRevision,value.policyRevision]),captured=identity(context);
      // Native accepted intent outlives the inspector. After commit keep checking
      // its project binding, without making UI session lifetime a stop veto.
      return uiDesignService.controlFromCenter(context,{...request,effectGuard:async()=>{require('./multi-project/errors').invariant(identity(await projectCatalogService.resolveReadonly(context.projectId))===captured,'TARGET_MISMATCH','Native UI project binding changed after control intent.');}});
    }
  };
  nativeCenterAdapters['experimental-testing']=experimentalQueueBoundary.controlCenterAdapter({base:nativeCenterAdapters['experimental-testing'],catalog:projectCatalogService});
  nativeCenterAdapters['project-logging']=loggingQueueBoundary.controlCenterAdapter({base:nativeCenterAdapters['project-logging'],catalog:projectCatalogService});
  nativeCenterAdapters['project-cleanup']=cleanupQueueBoundary.controlCenterAdapter({base:nativeCenterAdapters['project-cleanup'],catalog:projectCatalogService});
  nativeCenterAdapters['project-autotests']=autotestsQueueBoundary.controlCenterAdapter({base:nativeCenterAdapters['project-autotests'],catalog:projectCatalogService});
  nativeCenterAdapters['project-content']=projectContentRuntime.adapter.controlCenterAdapter({base:nativeCenterAdapters['project-content'],catalog:projectCatalogService});
  nativeCenterAdapters['idea-architect']=require('./idea-architect/center-control').createAdapter({base:nativeCenterAdapters['idea-architect'],catalog:projectCatalogService,storeForContext:context=>ideaArchitectService.controlStoreReadonly(context.sourceRoot),planOwner:planQueueBoundary,phaseOwner:phaseQueueBoundary});
  nativeCenterAdapters['smart-memory']=workflowOrchestrator.controlCenterAdapter({base:nativeCenterAdapters['smart-memory'],catalog:projectCatalogService,stopNative:stopManagedOwnerFromCenter,confirmStopReadonly:confirmManagedOwnerStoppedReadonly});
  nativeCenterAdapters['code-map']=operationStateService.codeMapControlCenterAdapter({base:nativeCenterAdapters['code-map'],catalog:projectCatalogService,liveOwner:codeMapDescriptionOwner,stopAdmissionOwner});
  for(const ownerType of ['ordinary-chat','idea-architect'])nativeCenterAdapters[ownerType]=codexChatService.outboxControlCenterAdapter({base:nativeCenterAdapters[ownerType],catalog:projectCatalogService,ownerType});
  const nativeScopeAdapter=require('./multi-project/tool-queue-control-adapter').createNativeScopeControlAdapter({queue:toolQueueStore,coordinator:toolQueueCoordinator,inventoryReadonly:options=>nativeCenterReader.scopeInventoryReadonly(options),controlBindingsReadonly:({scope,projectId,signal})=>nativeCenterReader.scopeFrameReadonly({projectIds:scope==='global'?null:[projectId],signal}),assertBindingsReadonly:nativeScopeCallbacks.assertBindingsReadonly,cancelNativeTarget:nativeScopeCallbacks.cancelNativeTarget,confirmNativeTarget:nativeScopeCallbacks.confirmNativeTarget});
  globalControlCenter=new GlobalControlCenter({catalog:projectCatalogService,workspace:workspaceService,admission:{snapshot:()=>({...executionAdmissionBroker.snapshot(),startupReady:backendDispatchReady})},adapters:nativeCenterAdapters,scopeAdapter:nativeScopeAdapter,accountGeneration:()=>accountGenerationBarrier.generation(),eventProjectId:id=>projectOwnerLayout.catalogProjectIdReadonly(id)||id});
  globalControlCenter.on('changed',event=>{if(advisorRuntime)advisorRuntime.conditionalRequests.nativeDirty=true;for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send('global-control-center:changed',event);});
  codexChatService.on('managed-observation-changed',event=>globalControlCenter.notifyChange(event));
  codexChatService.on('ordinary-local-activity-changed',event=>globalControlCenter.notifyChange(event));
  codexChatService.on('idea-phase-activity-changed',event=>globalControlCenter.notifyChange(event));
  codexChatService.on('idea-stage-activity-changed',event=>globalControlCenter.notifyChange(event));
  toolQueueStore.on('changed',snapshot=>globalControlCenter.observeQueue(snapshot));
  codexChatService.on('outbox-changed',event=>{
    if(typeof event?.projectPath!=='string'||!path.isAbsolute(event.projectPath))return;
    const projectId=workflowStore.paths(event.projectPath).projectId;
    for(const ownerType of ['ordinary-chat','idea-architect'])globalControlCenter.notifyChange({kind:'native',projectId,ownerType});
  });
  experimentalQueueBoundary.on('activity-changed',event=>globalControlCenter.notifyChange({...event,kind:'native'}));
  projectLoggingService.on('changed',event=>globalControlCenter.notifyChange({kind:'native',projectId:event.projectId,ownerType:'project-logging',ownerId:event.operationId,operationId:event.operationId}));
  for(const [ownerType,service,idKey]of [['project-cleanup',projectCleanupService,'sessionId'],['project-autotests',projectAutotestsService,'runId'],['experimental-testing',experimentalTestingService,'taskId'],['ui-design',uiDesignService,'taskId']])service.on('changed',event=>globalControlCenter.notifyChange({kind:'native',projectId:event.projectId,ownerType,ownerId:event[idKey],taskId:event.taskId,runId:event.runId}));
  function isCodeMapShutdownRequest(request,item){
    return request.projectId===item.projectId&&request.ownerId===item.codeMapId&&
      (["code-map","code-map-turn"].includes(request.ownerType)||
       request.ownerType==="auxiliary-turn"&&request.idempotencyKey?.startsWith("code-map:"+item.codeMapId+":"));
  }

  function captureAppShutdownTargets(){
    if(!toolQueueCoordinator||!executionAdmissionBroker)return [];
    const terminal=new Set(["completed","cancelled","error"]);
    const jobs=toolQueueStore.snapshot({includeControlReceipts:false}).jobs.filter(job=>!terminal.has(job.state));
    const jobsByOwner=new Set(jobs.map(job=>JSON.stringify([job.projectId,job.ownerType,job.ownerId])));
    const targets=[];
    for(const job of jobs){
      const active=toolQueueCoordinator.active.has(job.jobId)||job.state==="active"||job.state==="stopping";
      const manuallyHeld=Boolean(toolQueueStore.blocked(job));
      if(!active&&(manuallyHeld||job.state!=="waiting"||appShutdownCoordinator.holdsJob(job.jobId)))continue;
      const stop=async signal=>{
        if(!active&&!job.resourceLease)return "ready";
        const result=await toolQueueCoordinator.suspend({scope:"task",jobId:job.jobId,reason:"application-shutdown",signal});
        const state=toolQueueStore.job(job.jobId);
        if(terminal.has(state.state)||result.results[0]?.status==="terminal")return "done";
        if(result.status==="checkpointed")return "ready";
        return "pending";
      };
      targets.push({id:"job:"+job.jobId,reference:{jobId:job.jobId},stop});
    }
    const codeMapStops=new Map();
    const codeMapJobsById=new Map([...codeMapDescriptionJobs.values()].map(job=>[job.id,job]));
    const requests=executionAdmissionBroker.snapshot().requests.filter(request=>["running","pausing"].includes(request.status));
    if(requests.length){
      const requestsById=new Map(requests.map(request=>[request.requestId,request]));
      const ids=new Set(requests.filter(request=>{
        const parent=request.resourceParent;
        const ownerType=parent?.parentOwnerType||request.ownerType.replace(/-turn$/u,"");
        const ownerId=parent?.parentOwnerId||request.ownerId;
        return !jobsByOwner.has(JSON.stringify([request.projectId,ownerType,ownerId]));
      }).map(request=>request.requestId));
      const {targets:admitted}=executionAdmissionBroker.scopeStopTargetsReadonly({
        projectIds:[...new Set(requests.map(item=>item.projectId))],ownerTypes:[...new Set(requests.map(item=>item.ownerType))],wholeInvocations:true
      });
      for(const target of admitted){
        const {requestId}=target.reference;
        if(!ids.has(requestId))continue;
        const stop=async signal=>{
          const remaining=await stopAdmissionOwner({projectId:target.projectId,ownerType:target.ownerType,ownerId:target.ownerId,scopeTarget:target,assertCurrent:()=>signal.throwIfAborted()});
          if(remaining.length)return "pending";
          return executionAdmissionBroker.scopeStopTargetReadonly(target).status==="completed"?"done":"interrupted";
        };
        const request=requestsById.get(requestId);
        const codeMapJob=codeMapJobsById.get(request.ownerId);
        if(codeMapJob&&isCodeMapShutdownRequest(request,{projectId:codeMapJob.executionProjectId,codeMapId:codeMapJob.id})){
          const stops=codeMapStops.get(codeMapJob.id)||[];
          stops.push(stop);
          codeMapStops.set(codeMapJob.id,stops);
        }else targets.push({id:"request:"+requestId,reference:{requestId},stop});
      }
    }
    for(const [root,job] of codeMapDescriptionJobs){
      targets.push({id:"code-map:"+job.id,reference:{codeMapId:job.id,projectId:job.executionProjectId},stop:async signal=>{
        job.requestedAction="pause";
        job.status="pausing";
        job.controller.abort("application-shutdown");
        await Promise.all([job.promise,...(codeMapStops.get(job.id)||[]).map(stop=>stop(signal))]);
        if(job.status==="completed")return "done";
        return checkCodeMapShutdown({codeMapId:job.id,projectId:job.executionProjectId},root);
      }});
    }
    const projectsByRoot=new Map(projectRuntimeRegistry.list({includeClosing:true}).map(runtime=>[codexChatService.queueProjectKey(runtime.sourceRoot),runtime.projectId]));
    for(const [targetKey,control] of codexChatService.ordinaryQueues){
      if(control.ownerMode==="idea-architect"||control.paused||!control.items.length)continue;
      const projectId=control.projectPath?projectsByRoot.get(codexChatService.queueProjectKey(control.projectPath)):"global-chat";
      if(projectId)targets.push({id:"outbox:"+targetKey,reference:{outboxKey:targetKey,projectId},stop:()=>codexChatService.pauseOutboxForShutdown(targetKey,control)});
    }
    return targets;
  }

  function describeAppShutdownItem(item){
    if(item.jobId){
      const job=toolQueueStore.snapshot({includeControlReceipts:false}).jobs.find(job=>job.jobId===item.jobId);
      if(!job||["completed","cancelled","error"].includes(job.state))return null;
      return {projectId:job.projectId,ownerType:job.ownerType,ownerId:job.ownerId,blocked:Boolean(toolQueueStore.blocked(job))||!backendDispatchReady||!toolQueueCoordinator.projectReady(job.projectId)};
    }
    if(item.codeMapId)return {projectId:item.projectId,ownerType:"code-map",ownerId:item.codeMapId};
    if(item.outboxKey)return {projectId:item.projectId,ownerType:"ordinary-chat",ownerId:item.outboxKey};
    const request=executionAdmissionBroker.snapshot().requests.find(request=>request.requestId===item.requestId);
    return request?{projectId:request.projectId,ownerType:request.ownerType.replace(/-turn$/u,""),ownerId:request.ownerId,threadId:(request.nativeEffect||request.nativeDispatch)?.threadId}:null;
  }

  async function checkCodeMapShutdown(item,root){
    const store=await codeMapService.loadDescriptions(root);
    const saved=Object.values(store.jobs||{}).find(job=>job.id===item.codeMapId);
    if(saved?.status==="completed")return "done";
    const outstanding=executionAdmissionBroker.snapshot().requests.some(request=>isCodeMapShutdownRequest(request,item)&&(["running","pausing","unconfirmed"].includes(request.status)||request.lease));
    return saved?.status==="paused"&&!outstanding?"ready":"pending";
  }

  async function recheckShutdownModelRequest(request){
    const threadId=request.nativeEffect?.threadId;
    if(request.status!=="unconfirmed"||!threadId||!request.nativeEffect.turnId)return;
    try{await reconcileStoppedModelTurn(request);}
    catch(error){
      const coldThreadMissing=error.code==="rpc_error"&&error.message===`thread/backgroundTerminals/list: thread not found: ${threadId}`;
      if(error.code!=="NATIVE_STOP_UNCONFIRMED"&&!coldThreadMissing)throw error;
    }
  }

  async function checkAppShutdownItem(item){
    if(item.outboxKey){
      const root=item.projectId==="global-chat"?null:projectRuntimeRegistry.get(item.projectId).sourceRoot;
      return codexChatService.shutdownOutboxStatus(await codexChatService.getShutdownOutbox(root,item.outboxKey));
    }
    if(item.codeMapId){
      const root=projectRuntimeRegistry.get(item.projectId,{allowClosing:true}).sourceRoot;
      for(const request of executionAdmissionBroker.snapshot().requests){
        if(isCodeMapShutdownRequest(request,item))await recheckShutdownModelRequest(request);
      }
      return checkCodeMapShutdown(item,root);
    }
    if(item.requestId){
      const request=executionAdmissionBroker.snapshot().requests.find(value=>value.requestId===item.requestId);
      if(!request)return "interrupted";
      await recheckShutdownModelRequest(request);
      const current=executionAdmissionBroker.snapshot().requests.find(value=>value.requestId===item.requestId);
      if(!current||current.lease||["running","pausing","unconfirmed"].includes(current.status))return "pending";
      return current.status==="completed"?"done":"interrupted";
    }
    return toolQueueCoordinator.checkShutdownJob(item.jobId);
  }

  async function resumeAppShutdownItem(item){
    if(item.outboxKey){
      if(!backendDispatchReady||toolQueueStore.snapshot({includeControlReceipts:false}).globalPaused||toolQueueStore.projectPaused(item.projectId))return false;
      const root=item.projectId==="global-chat"?null:projectRuntimeRegistry.get(item.projectId).sourceRoot;
      return codexChatService.resumeShutdownOutbox(root,item.outboxKey);
    }
    if(item.jobId){
      const job=toolQueueStore.job(item.jobId);
      if(["completed","cancelled","error"].includes(job.state))return true;
      if(!backendDispatchReady||toolQueueStore.blocked(job)||!toolQueueCoordinator.projectReady(job.projectId))return false;
      if(["APPLICATION_SHUTDOWN_HOLD","APPLICATION_SHUTDOWN_NOT_STARTED"].includes(job.reason)||job.technicalCheckpoint?.reason==="TECHNICAL_APPLICATION_SHUTDOWN")await toolQueueStore.authorizeShutdownResume(job.jobId);
      return ()=>toolQueueCoordinator.wake();
    }
    if(item.codeMapId){
      if(!backendDispatchReady||toolQueueStore.snapshot({includeControlReceipts:false}).globalPaused||toolQueueStore.projectPaused(item.projectId))return false;
      const root=projectRuntimeRegistry.get(item.projectId).sourceRoot;
      if(await checkCodeMapShutdown(item,root)!=="ready")return false;
      // The cold process may not have connected a provider yet. The native
      // turn still goes through the broker's fresh-access gate.
      await codexChatService.ensureConnected();
      if(!backendDispatchReady||toolQueueStore.snapshot({includeControlReceipts:false}).globalPaused||toolQueueStore.projectPaused(item.projectId))return false;
      const saved=Object.values((await codeMapService.loadDescriptions(root)).jobs||{}).find(job=>job.id===item.codeMapId);
      return (await startCodeMapDescriptionJob(root,saved,saved)).started===true;
    }
    return false;
  }
  codexChatService.shutdownOutboxHeld=key=>appShutdownCoordinator.holdsOutbox(key);

  // Terminal requests restored from previous processes remain available in
  // diagnostics, but must not be replayed as fresh desktop notifications.
  const emittedAdmissionNotifications=new Set((executionAdmissionBroker.snapshot().requests||[])
    .filter(request=>["error","unconfirmed"].includes(request.status))
    .map(request=>`${request.requestId}:${request.status}`));
  executionAdmissionBroker.on("changed",snapshot=>{
    globalControlCenter?.notifyChange({kind:'capacity'});
    for(const request of snapshot.requests||[])if(["error","unconfirmed"].includes(request.status)&&!emittedAdmissionNotifications.has(`${request.requestId}:${request.status}`)){
      emittedAdmissionNotifications.add(`${request.requestId}:${request.status}`);
      notificationAdapter.notify({eventId:`admission:${request.requestId}:${request.status}`,projectId:request.projectId,ownerType:request.ownerType,ownerId:request.ownerId,status:"error",accountGeneration:request.accountGeneration,target:{projectId:request.projectId,ownerType:request.ownerType,ownerId:request.ownerId}}).catch(()=>{});
    }
  });
  ipcMain.handle("workspace:snapshot",async()=>workspaceService.snapshot());
  ipcMain.handle("workspace:catalog",async()=>projectCatalogService.list());
  ipcMain.handle("workspace:relocate",async(_event,payload={})=>{
    const projectId=String(payload.projectId||""),selected=await chooseProjectFolder("Выберите новое расположение проекта");
    if(!selected)return {canceled:true};
    const resolved=await projectCatalogService.relocate(projectId,selected,{allowLegacy:Boolean(payload.allowLegacy),commandId:String(payload.commandId||`relocate-${randomUUID()}`)});
    return {canceled:false,project:resolved,workspace:workspaceService.snapshot()};
  });
  ipcMain.handle("workspace:remove-reference",async(_event,payload={})=>projectCatalogService.removeReference(String(payload.projectId||""),{workspaceService,commandId:String(payload.commandId||`remove-reference-${randomUUID()}`),expectedRevision:payload.expectedRevision}));
  ipcMain.handle("workspace:show-surface",async(_event,payload={})=>workspaceService.showSurface(payload.kind,{commandId:String(payload.commandId||`surface-${randomUUID()}`),expectedRevision:payload.expectedRevision}));
  ipcMain.handle("workspace:select",(_event,payload={})=>serializeWorkspaceActivation(async()=>{
    if(payload.expectedRevision!==undefined&&Number(payload.expectedRevision)!==workspaceService.snapshot().revision){const error=new Error("Workspace revision changed.");error.code="STALE_REVISION";throw error;}
    const resolved=await projectCatalogService.resolve(String(payload.projectId||""));
    const multiProject=await ensureMultiProjectOpen(resolved.sourceRoot,{select:false});
    let prepared;
    try{
      prepared=await selectedProjectAssembler.prepare(multiProject.projectId);
      const preparedContext=await prepareProjectContextActivation(resolved.sourceRoot);
      const selectedProjectSnapshot=selectedProjectAssembler.commit(prepared,{commit:value=>value});
      const beforeCommit=workspaceService.snapshot();
      await workspaceService.selectProject(multiProject.projectId,{commandId:String(payload.commandId||`select-project-${randomUUID()}`),expectedRevision:beforeCommit.revision});
      commitProjectContextActivation(resolved.sourceRoot,preparedContext);
      const result={...selectedProjectSnapshot.slices.project,workspace:workspaceService.snapshot(),selectedProjectSnapshot};
      const loaded=selectedProjectSnapshot.slices.project,source=selectedProjectLoads.get(loaded);
      if(source)watchCanvasProject(resolved.sourceRoot,loaded.projectJson,source.paths,source.watchPath);
      notifyTasksChanged();return result;
    }catch(error){selectedProjectAssembler.cancel();throw error;}
  }));
  ipcMain.handle("workspace:capacity",async()=>executionAdmissionBroker.snapshot());
  ipcMain.handle("workspace:ui-session",async(_event,payload={})=>{const runtime=projectRuntimeRegistry.get(String(payload.projectId||""),{epoch:Number(payload.contextEpoch)});return projectUiSessionStore.read(runtime.projectId,runtime);});
  ipcMain.handle("workspace:save-ui-session",async(_event,payload={})=>{const runtime=projectRuntimeRegistry.get(String(payload.projectId||""),{epoch:Number(payload.contextEpoch)});return projectUiSessionStore.write(runtime.projectId,runtime,payload.session||{},{expectedRevision:payload.expectedRevision});});
  ipcMain.handle("workspace:close",async(_event,payload={})=>projectCloseCoordinator.close(String(payload.projectId||""),{commandId:String(payload.commandId||`close-project-${randomUUID()}`),expectedRevision:payload.expectedRevision}));
  ipcMain.handle("workspace:cancel-close",async(_event,payload={})=>projectCloseCoordinator.cancel(String(payload.projectId||""),String(payload.closeId||""),{commandId:String(payload.commandId||`cancel-close-${randomUUID()}`)}));
  const centerSessionsByContents=new WeakMap();
  const {preserveCenterReadCode}=require("./ipc/center-read-failures");
  ipcMain.handle("global-control-center:open",async(event,payload={})=>{
    const contents=event.sender;let ids=centerSessionsByContents.get(contents);
    if(!ids){ids=new Set();centerSessionsByContents.set(contents,ids);const clear=()=>{for(const id of ids)globalControlCenter.closeSession(id);ids.clear();};contents.once('destroyed',clear);contents.on('render-process-gone',clear);contents.on('did-start-navigation',(_event,_url,inPlace,mainFrame)=>{if(mainFrame&&!inPlace)clear();});}
    const session=globalControlCenter.openSession({scope:payload.scope||'all'});ids.add(session.centerSessionId);return session;
  });
  ipcMain.handle("global-control-center:overview",preserveCenterReadCode(async(_event,sessionId)=>{
    const overview=await globalControlCenter.overview(sessionId);
    return {...overview,shutdown:globalControlCenter.canResumeAfterShutdown(sessionId)?appShutdownCoordinator.overview():[]};
  }));
  ipcMain.handle("global-control-center:shutdown-command",async(event,sessionId,action,id)=>{
    if(![mainWindow?.webContents,globalControlCenterWindow?.webContents].includes(event.sender)||!globalControlCenter.canResumeAfterShutdown(sessionId))return [];
    if(action==="continue")return appShutdownCoordinator.continueReady();
    if(action==="check"&&typeof id==="string")return appShutdownCoordinator.recheck(id);
    return appShutdownCoordinator.overview();
  });
  ipcMain.handle("global-control-center:set-scope",async(_event,sessionId,scope)=>globalControlCenter.setScope(sessionId,scope));
  ipcMain.handle("global-control-center:detail",preserveCenterReadCode((_event,sessionId,target)=>globalControlCenter.detail(sessionId,target||{})));
  ipcMain.handle("global-control-center:page",preserveCenterReadCode((_event,sessionId,target)=>globalControlCenter.page(sessionId,target||{})));
  ipcMain.handle("global-control-center:section",preserveCenterReadCode((_event,sessionId,target)=>globalControlCenter.section(sessionId,target||{})));
  ipcMain.handle("global-control-center:command",async(_event,sessionId,request)=>globalControlCenter.command(sessionId,request||{}));
  const immediateScopeStop=new (require('./multi-project/immediate-scope-stop').ImmediateScopeStop)({
    queue:toolQueueStore,coordinator:toolQueueCoordinator,broker:executionAdmissionBroker,resources:resourceCoordinator,
    projectIdsReadonly:request=>{
      if(request.scope==='global')return [...new Set([...projectRuntimeRegistry.snapshot().map(r=>r.projectId),...executionAdmissionBroker.snapshot().requests.map(r=>r.projectId),...toolQueueStore.snapshot({includeControlReceipts:false}).jobs.map(j=>j.projectId)])];
      const id=request.projectId;
      require('./multi-project/errors').invariant(projectRuntimeRegistry.contexts.has(id)||Boolean(workflowStore.storage.registry?.projects?.[id]),'PROJECT_NOT_OPEN','Project stop identity is not registered.');
      const runtime=projectRuntimeRegistry.contexts.get(id);
      return [...new Set([id,...projectOwnerLayout.ownedProjectIdsReadonly(id,{ownerRoot:runtime?.canvasStoreRoot||null})])];
    },
    signalOwner:request=>codexChatService.signalAdmittedOwnerStop(request),
    stopOwner:async target=>{
      const assertCurrent=async()=>{executionAdmissionBroker.scopeStopTargetReadonly(target);};
      const projectId=projectOwnerLayout.catalogProjectIdReadonly(target.projectId)||target.projectId;
      let context;try{const runtime=projectRuntimeRegistry.get(projectId,{allowClosing:true});context=Object.freeze({...runtime,projectId:target.projectId,canonicalStoreRoot:runtime.canvasStoreRoot});}catch{}
      await stopAdmissionOwner({projectId:target.projectId,ownerType:target.ownerType,ownerId:target.ownerId,scopeTarget:target,assertCurrent,...(context?{resolveContextReadonly:async()=>context}:{})});
    },
    record:entry=>journal({level:'warn',category:'workspace',action:'immediate-stop-unconfirmed',message:'Остановка запрошена; часть подтверждений пока недоступна.',data:entry})
  });
  ipcMain.handle('global-control-center:stop-status',async(event,sessionId,request={})=>{
    require('./multi-project/errors').invariant(centerSessionsByContents.get(event.sender)?.has(sessionId),'TARGET_MISMATCH','Stop status belongs to another Center window.');
    return immediateScopeStop.status(globalControlCenter.authorizeImmediateStop(sessionId,request));
  });
  ipcMain.handle('global-control-center:stop',async(event,sessionId,request={})=>{
    require('./multi-project/errors').invariant(centerSessionsByContents.get(event.sender)?.has(sessionId),'TARGET_MISMATCH','Stop belongs to another Center window.');
    const captured=globalControlCenter.authorizeImmediateStop(sessionId,request);
    return immediateScopeStop.stop(captured);
  });

  const nativeCenterNavigationPending=new Map(),nativeCenterNavigationReceipts=new Map();
  // Electron retains the message of an IPC error, so keep the routing code there as well.
  const nativeNavigationError=(code,message)=>Object.assign(new Error(`[Canvas Navigation:${code}] ${message}`),{code});
  ipcMain.handle("global-control-center:navigate",async(event,sessionId,target,requestId,view='task')=>{
    if(!centerSessionsByContents.get(event.sender)?.has(sessionId))throw nativeNavigationError("TARGET_MISMATCH","Просмотр Центра принадлежит другому окну.");
    if(typeof requestId!=="string"||!/^[a-f0-9-]{36}$/iu.test(requestId))throw nativeNavigationError("TARGET_MISMATCH","Нужен точный идентификатор перехода.");
    const destination=await globalControlCenter.nativeNavigation(sessionId,target||{},view),key=event.sender.id+":"+requestId,signature=JSON.stringify([sessionId,destination]);
    const retained=nativeCenterNavigationReceipts.get(key);if(retained){if(retained.signature!==signature)throw nativeNavigationError("COMMAND_PAYLOAD_MISMATCH","Идентификатор перехода уже использован для другого инструмента.");return retained.result;}
    const pending=nativeCenterNavigationPending.get(key);if(pending){if(pending.signature!==signature)throw nativeNavigationError("COMMAND_PAYLOAD_MISMATCH","Переход уже относится к другому инструменту.");return pending.promise;}
    if(nativeCenterNavigationPending.size>=8)throw nativeNavigationError("NAVIGATION_BUSY","Другой переход ещё не подтверждён.");
    if(!mainWindow||mainWindow.isDestroyed())throw nativeNavigationError("NAVIGATION_UNAVAILABLE","Основное окно Canvas недоступно.");
    const entry={signature,projectId:destination.projectId,area:destination.area,contentsId:mainWindow.webContents.id,resolve:null,reject:null,timer:null,promise:null};
    entry.promise=new Promise((resolve,reject)=>{entry.resolve=resolve;entry.reject=reject;entry.timer=setTimeout(()=>reject(nativeNavigationError("NAVIGATION_TIMEOUT","Родной инструмент ещё не подтвердил открытие. Центр остаётся открыт.")),30000);});nativeCenterNavigationPending.set(key,entry);
    try{
      mainWindow.webContents.send("workspace:navigate",{projectId:destination.projectId,centerNavigation:{requestId,key,destination}});
      const result=await entry.promise;
      nativeCenterNavigationReceipts.set(key,{signature,result});
      while(nativeCenterNavigationReceipts.size>32)nativeCenterNavigationReceipts.delete(nativeCenterNavigationReceipts.keys().next().value);
      if(!automationHeadless&&mainWindow&&!mainWindow.isDestroyed()){
        if(mainWindow.isMinimized())mainWindow.restore();
        mainWindow.show();mainWindow.focus();
      }
      return result;
    }
    finally{clearTimeout(entry.timer);nativeCenterNavigationPending.delete(key);}
  });
  ipcMain.handle("workspace:navigation-complete",async(event,payload={})=>{
    const entry=nativeCenterNavigationPending.get(payload.key);if(!entry||entry.contentsId!==event.sender.id)return {ignored:true};
    if(payload.projectId!==entry.projectId||payload.area!==entry.area||workspaceService.snapshot().selectedProjectId!==entry.projectId){entry.reject(nativeNavigationError("TARGET_MISMATCH","Проект или инструмент изменился во время перехода."));return {accepted:false};}
    if(payload.opened!==true){entry.reject(nativeNavigationError("NAVIGATION_FAILED",String(payload.message||"Родной инструмент не открылся.").slice(0,500)));return {accepted:false};}
    entry.resolve({opened:true,stage:"native-route-committed",projectId:entry.projectId,area:entry.area,historyRemainsInCenter:true});return {accepted:true};
  });

  ipcMain.handle("global-control-center:close",async(event,sessionId)=>{centerSessionsByContents.get(event.sender)?.delete(sessionId);return {closed:globalControlCenter.closeSession(sessionId)};});
  ipcMain.handle("notification:activate",async(_event,notificationId)=>notificationAdapter.activate(notificationId));
  ipcMain.handle("capsule-documents:read",async(_event,payload={})=>{
    const projectRoot=currentProjectRoot(),result=await workflowStore.storage.readCapsuleDocument(projectRoot,String(payload.capsuleId||""),String(payload.documentId||"technical"));
    journal({level:"diagnostic",category:"project",action:"capsule-document-read",message:"Прочитан технический документ капсулы.",projectRoot,data:{capsuleId:result.capsuleId,documentId:result.documentId,bytes:result.bytes,sha256:result.sha256}});
    return result;
  });
  ipcMain.handle("capsule-documents:ensure",async(_event,payload={})=>{
    const projectRoot=currentProjectRoot(),result=await workflowStore.storage.ensureCapsuleDocument(projectRoot,String(payload.capsuleId||""),payload||{});
    journal({level:"important",category:"project",action:"capsule-document-created",message:"Создан технический документ капсулы.",projectRoot,data:{capsuleId:String(payload.capsuleId||""),revision:result.revision,replaceLegacy:Boolean(payload.replaceLegacy)}});
    return {...result,sourcePaths:await projectAttachmentSourcePaths(projectRoot,JSON.parse(result.projectJson))};
  });
  ipcMain.handle("capsule-documents:write",async(_event,payload={})=>{
    const projectRoot=currentProjectRoot(),result=await workflowStore.storage.writeCapsuleDocument(projectRoot,String(payload.capsuleId||""),String(payload.documentId||"technical"),String(payload.content??""),payload||{});
    journal({level:"important",category:"project",action:"capsule-document-written",message:"Обновлён документ капсулы.",projectRoot,data:{capsuleId:String(payload.capsuleId||""),documentId:String(payload.documentId||"technical"),bytes:result.document?.bytes,sha256:result.document?.sha256,revision:result.revision}});
    return {...result,sourcePaths:await projectAttachmentSourcePaths(projectRoot,JSON.parse(result.projectJson))};
  });
  ipcMain.handle("capsule-documents:save",async(_event,payload={})=>{
    const projectRoot=currentProjectRoot(),result=await workflowStore.storage.saveCapsuleDocuments(projectRoot,String(payload.capsuleId||""),payload||{});
    journal({level:"important",category:"project",action:"capsule-documents-saved",message:"Поля капсулы и изменённые Markdown-документы сохранены одной операцией.",projectRoot,data:{capsuleId:String(payload.capsuleId||""),documents:(payload.documents||[]).map(item=>String(item.documentId||"")),revision:result.revision}});
    return {...result,sourcePaths:await projectAttachmentSourcePaths(projectRoot,JSON.parse(result.projectJson))};
  });
  ipcMain.handle("capsule-documents:add",async(_event,payload={})=>{
    const projectRoot=currentProjectRoot(),result=await workflowStore.storage.addCapsuleDocument(projectRoot,String(payload.capsuleId||""),String(payload.documentId||""),String(payload.content??""),payload||{});
    journal({level:"important",category:"project",action:"capsule-document-added",message:"К капсуле добавлен самостоятельный документ.",projectRoot,data:{capsuleId:String(payload.capsuleId||""),documentId:String(payload.documentId||""),bytes:result.document?.bytes,sha256:result.document?.sha256,revision:result.revision}});
    return {...result,sourcePaths:await projectAttachmentSourcePaths(projectRoot,JSON.parse(result.projectJson))};
  });
  ipcMain.handle("capsule-documents:configure",async(_event,payload={})=>{
    const projectRoot=currentProjectRoot(),result=await workflowStore.storage.configureCapsuleDocuments(projectRoot,String(payload.capsuleId||""),payload||{});
    journal({level:"important",category:"project",action:"capsule-documents-configured",message:"Изменены названия, порядок или состав документов капсулы.",projectRoot,data:{capsuleId:String(payload.capsuleId||""),documents:(payload.documents||[]).map(item=>String(item.documentId||"")),removedDocumentIds:result.removedDocumentIds||[],revision:result.revision}});
    return {...result,sourcePaths:await projectAttachmentSourcePaths(projectRoot,JSON.parse(result.projectJson))};
  });
  ipcMain.handle("capsules:copy",async(_event,payload={})=>{
    const projectRoot=currentProjectRoot(),result=await workflowStore.storage.copyCanvasCapsule(projectRoot,String(payload.capsuleId||""),payload||{});
    journal({level:"important",category:"project",action:"capsule-copied",message:"Создана независимая копия капсулы и её документов.",projectRoot,data:{sourceCapsuleId:String(payload.capsuleId||""),capsuleId:String(payload.id||""),revision:result.revision}});
    return {...result,sourcePaths:await projectAttachmentSourcePaths(projectRoot,JSON.parse(result.projectJson))};
  });
  ipcMain.handle("capsules:delete",async(_event,payload={})=>{
    const projectRoot=currentProjectRoot(),ids=Array.isArray(payload.ids)?payload.ids.map(String):[],result=await workflowStore.storage.deleteCanvasCapsules(projectRoot,ids,payload||{});
    journal({level:"important",category:"project",action:"capsules-moved-to-trash",message:"Капсулы и принадлежащие им документы перемещены в корзину.",projectRoot,data:{capsuleIds:ids,entries:result.deleted||[],revision:result.revision}});
    return {...result,sourcePaths:await projectAttachmentSourcePaths(projectRoot,JSON.parse(result.projectJson))};
  });
  ipcMain.handle("canvas-trash:list",async()=>{const projectRoot=currentProjectRoot(),cleanup=await workflowStore.storage.purgeExpiredCanvasTrash(projectRoot),result=await workflowStore.storage.listCanvasTrash(projectRoot);if(cleanup?.projectJson)return {...result,projectJson:cleanup.projectJson,sourcePaths:await projectAttachmentSourcePaths(projectRoot,JSON.parse(cleanup.projectJson))};return result;});
  ipcMain.handle("canvas-trash:restore",async(_event,payload={})=>{const projectRoot=currentProjectRoot(),entryIds=Array.isArray(payload.entryIds)?payload.entryIds.map(String):[],result=await workflowStore.storage.restoreCanvasTrash(projectRoot,entryIds,payload||{});journal({level:"important",category:"project",action:"capsules-restored",message:"Капсулы и документы восстановлены из корзины.",projectRoot,data:{entryIds,restored:result.restored||[],revision:result.revision}});return {...result,sourcePaths:await projectAttachmentSourcePaths(projectRoot,JSON.parse(result.projectJson))};});
  ipcMain.handle("canvas-trash:delete",async(_event,payload={})=>{const projectRoot=currentProjectRoot(),entryIds=Array.isArray(payload.entryIds)?payload.entryIds.map(String):[],result=await workflowStore.storage.purgeCanvasTrash(projectRoot,entryIds,payload||{});journal({level:"important",category:"project",action:"canvas-trash-purged",message:"Элементы корзины окончательно удалены вместе с принадлежащими им документами.",projectRoot,data:{entryIds,revision:result.revision}});return {...result,sourcePaths:await projectAttachmentSourcePaths(projectRoot,JSON.parse(result.projectJson))};});
  ipcMain.handle("documents:inspect-collection",async(_event,payload={})=>{
    const projectRoot=currentProjectRoot();
    if(!projectRoot)throw new Error("Сначала откройте или сохраните проект.");
    return documentCollectionService.inspect(projectRoot,{nodeIds:Array.isArray(payload.nodeIds)?payload.nodeIds:null});
  });
  ipcMain.handle("documents:collect",async(_event,token)=>{
    const projectRoot=currentProjectRoot();
    if(!projectRoot)throw new Error("Сначала откройте или сохраните проект.");
    const result=await documentCollectionService.collect(projectRoot,token);
    const state=JSON.parse(result.projectJson),sourcePaths=await projectAttachmentSourcePaths(projectRoot,state),paths=workflowStore.paths(projectRoot);
    watchCanvasProject(projectRoot,result.projectJson,paths,workflowStore.storage.canvasSourcePath(projectRoot));
    journal({level:"important",category:"project",action:"documents-collected",message:"Документы собраны в защищённое хранилище проекта Canvas.",projectRoot,data:{documents:result.documents,copied:result.copied}});
    return {canceled:false,projectRoot,sourcePaths,...result};
  });
  ipcMain.handle("documents:preview-delete",async(_event,documentId)=>{
    const projectRoot=currentProjectRoot();if(!projectRoot)throw new Error("Сначала откройте или сохраните проект.");
    return workflowStore.storage.previewProjectDocumentDeletion(projectRoot,documentId);
  });
  ipcMain.handle("documents:delete",async(_event,documentId,options={})=>{
    const projectRoot=currentProjectRoot();if(!projectRoot)throw new Error("Сначала откройте или сохраните проект.");
    const result=await workflowStore.storage.deleteProjectDocument(projectRoot,documentId,options||{});notifyTasksChanged();return result;
  });
  ipcMain.handle("documents:place-on-canvas",async(_event,documentId,options={})=>{
    const projectRoot=currentProjectRoot();if(!projectRoot)throw new Error("Сначала откройте или сохраните проект.");
    const result=await workflowStore.storage.placeProjectDocumentOnCanvas(projectRoot,documentId,options||{});notifyTasksChanged();return result;
  });
  ipcMain.handle("files:choose", async (_event,kind) => {
    const folder=kind==="folder";
    const choice=await dialog.showOpenDialog(mainWindow,folder?{
      title:readNativeDialog()('capsuleSelectFolder'),
      properties:["openDirectory"]
    }:{
      title:readNativeDialog()('capsuleSelectFiles'),
      properties:["openFile","multiSelections"]
    });
    if(choice.canceled||!choice.filePaths.length)return [];
    if(folder)return folderEntries(choice.filePaths[0]);
    return Promise.all(choice.filePaths.map(sourcePath=>fileEntry(sourcePath)));
  });
  ipcMain.handle("project:export", async () => {
    const sourceProjectRoot=currentProjectRoot();
    if(!sourceProjectRoot)throw new Error("Сначала откройте или сохраните проект.");
    const choice = await dialog.showOpenDialog(mainWindow,{
      title:readNativeDialog()('portableParent'),
      properties: ["openDirectory", "createDirectory"]
    });
    if(choice.canceled || !choice.filePaths[0])return {canceled:true};
    const plan=await documentExportService.inspect(sourceProjectRoot),missing=plan.missing.length;
    const text=readNativeDialog();
    const confirmation=await dialog.showMessageBox(mainWindow,{
      type:missing?"warning":"question",title:text('portableTitle'),message:text('portableConfirm'),
      detail:text('portableDetail',{capsules:plan.capsules,groups:plan.groups,documents:plan.documents,copies:plan.copies,missing}),
      buttons:missing?[text('cancel'),text('portableExportAvailable')]:[text('export'),text('cancel')],
      defaultId:0,cancelId:missing?0:1,noLink:true
    });
    if((missing&&confirmation.response===0)||(!missing&&confirmation.response===1))return {canceled:true};
    const result=await documentExportService.export(sourceProjectRoot,plan.token,choice.filePaths[0],{allowMissing:missing>0});
    journal({level:"important",category:"project",action:"portable-export",message:"Создана переносимая копия проекта.",projectRoot:sourceProjectRoot,data:result});
    return {canceled:false,...result};
  });
  ipcMain.handle("control-center:open-session",async()=>controlCenterService.openSession(currentProjectRoot()));
  ipcMain.handle("control-center:close-session",async(_event,sessionId)=>({closed:controlCenterService.closeSession(sessionId)}));
  ipcMain.handle("control-center:overview",async(_event,sessionId)=>controlCenterService.overview(sessionId));
  ipcMain.handle("control-center:detail",async(_event,sessionId,taskId)=>controlCenterService.detail(sessionId,taskId));
  ipcMain.handle("control-center:section",async(_event,sessionId,taskId,section,options={})=>controlCenterService.section(sessionId,taskId,section,options));
  ipcMain.handle("control-center:open-material",async(_event,sessionId,taskId,reference={})=>{const material=await controlCenterService.resolveMaterial(sessionId,taskId,reference),result=await shell.openPath(material.path);if(result)throw new Error(result);return {opened:true};});
  ipcMain.handle("control-center:command",async(_event,sessionId,request)=>controlCenterService.command(sessionId,request||{}));
  ipcMain.handle("project-center:catalog",async()=>{await ensureProjectBootstrap();return projectCenterService.catalog();});
  ipcMain.handle("project-center:startup-ready",async()=>{await projectWorkflowReady;return {ready:projectWorkflowStartupComplete};});
  ipcMain.handle("project-center:open-session",async(_event,projectId=null,options={})=>{const id=projectId||workflowStore.paths(currentProjectRoot()).projectId;if(options?.presentationOnly===true){if(!await projectCenterStore.readProjectReadonly(id))return {projectId:id,uninitialized:true};}else await ensureProjectBootstrap(id);const owner=projectOwnerLayout.catalogProjectIdReadonly(id),runtime=projectRuntimeRegistry.list().find(value=>value.projectId===owner&&value.lifecycle==='open'),projectBinding=runtime?{projectId:owner,contextEpoch:runtime.contextEpoch,accountGeneration:Number(accountGenerationBarrier?.generation?.()??0)}:null,session=await projectCenterService.openSession(id,{hostBinding:projectBinding});return {...session,projectBinding};});
  ipcMain.handle("project-center:close-session",async(_event,sessionId)=>({closed:projectCenterService.closeSession(sessionId)}));
  const projectScreenRequests=new WeakMap();
  function screenRequests(sender){
    let entries=projectScreenRequests.get(sender);
    if(entries)return entries;
    entries=new Map();projectScreenRequests.set(sender,entries);
    const abort=()=>{for(const controller of entries.values())controller?.abort();entries.clear();};
    sender.once("destroyed",abort);
    sender.on("did-start-navigation",(_event,_url,inPlace,mainFrame)=>{if(mainFrame&&!inPlace)abort();});
    return entries;
  }
  ipcMain.on("workspace:cancel-project-screen-read",(event,readId)=>{
    if(typeof readId!=="string"||!/^[a-f0-9-]{36}$/u.test(readId))return;
    const entries=screenRequests(event.sender);
    entries.get(readId)?.abort();
    entries.set(readId,null);
    if(entries.size>2048){for(const [id,controller]of entries){if(!controller){entries.delete(id);break;}}}
  });
  ipcMain.handle("project-center:screen-read",async(event,sessionId,{readId,kind,taskId=null}={})=>{
    if(typeof readId!=="string"||!/^[a-f0-9-]{36}$/u.test(readId))throw new Error("Недопустимый адрес чтения.");
    if(event.sender.isDestroyed())throw new Error("Окно уже закрыто.");
    const entries=screenRequests(event.sender);
    if(entries.has(readId))throw new Error("Чтение закрыто или уже выполняется.");
    const controller=new AbortController(),signal=controller.signal;
    entries.set(readId,controller);
    try{
      let result;
      if(kind==="overview")result=await projectCenterService.overview(sessionId,{screen:true,signal});
      else if(kind==="settings")result=await projectCenterService.settings(sessionId,taskId,{signal});
      else if(kind==="documents"||kind==="channels")result=await projectCenterService.section(sessionId,taskId,kind,{screen:true,signal});
      else throw new Error("Неизвестный блок чтения проекта.");
      signal.throwIfAborted();
      return result;
    }finally{if(entries.get(readId)===controller)entries.delete(readId);}
  });
  ipcMain.handle("project-center:overview",async(_event,sessionId,options)=>projectCenterService.overview(sessionId,{screen:options?.screen===true}));
  ipcMain.handle("project-center:execution-context",async(_event,sessionId)=>projectCenterService.executionContext(sessionId));
  const workflowNotReady=diagnostic=>{
    const code="PROJECT_WORKFLOW_NOT_READY";
    return Object.assign(new Error(`[Canvas Workflow:${code}] ${diagnostic}`),{code});
  };
  ipcMain.handle("project-center:execution-control",async(_event,sessionId,request)=>{if(request?.action==='CONTINUE'){await projectWorkflowReady;if(projectWorkflowClosing||!projectWorkflowStartupComplete)throw workflowNotReady("Native Workflow is not ready.");}return projectCenterService.controlExecution(sessionId,request,{beforeCommit:projectSessionSettingsGuard(sessionId)});});
  ipcMain.handle("project-center:trash",async(_event,sessionId)=>projectCenterService.trash(sessionId));
  ipcMain.handle("project-center:detail",async(_event,sessionId,taskId)=>projectCenterService.detail(sessionId,taskId));
  ipcMain.handle("project-center:read-chat-material",async(_event,sessionId,taskId,request)=>{
    const budget=require('./multi-project/bounded-file-read').createNativeReadBudget(40*1024*1024);
    return budget.run(()=>projectCenterService.readChatMaterial(sessionId,taskId,request,{beforeCommit:projectSessionSettingsGuard(sessionId)}));
  });
  ipcMain.handle("project-center:journal-page",async(_event,sessionId,taskId,options={})=>projectCenterService.journalPage(sessionId,taskId,options));
  ipcMain.handle("project-center:journal-file",async(_event,sessionId,taskId,options={})=>projectCenterService.journalFile(sessionId,taskId,options));
  ipcMain.handle("project-center:section",async(_event,sessionId,taskId,section,options={})=>projectCenterService.section(sessionId,taskId,section,options));
  ipcMain.handle("project-center:settings",async(_event,sessionId,taskId)=>projectCenterService.settings(sessionId,taskId));
  ipcMain.handle("project-center:prompts",async(_event,sessionId,taskId)=>projectCenterService.prompts(sessionId,taskId));
  ipcMain.handle("project-center:save-prompt",async(_event,sessionId,request)=>projectCenterService.savePrompt(sessionId,request||{},{beforeCommit:projectSessionSettingsGuard(sessionId)}));
  ipcMain.handle("project-center:preview-prompt-bundle",async(_event,sessionId,request)=>projectCenterService.previewPromptBundle(sessionId,request||{}));
  ipcMain.handle("project-center:save-prompt-bundle",async(_event,sessionId,request)=>projectCenterService.savePromptBundle(sessionId,request||{},{beforeCommit:projectSessionSettingsGuard(sessionId)}));
  ipcMain.handle("project-center:send-message",async(_event,sessionId,taskId,request)=>projectCenterService.sendChannelMessage(sessionId,taskId,request||{},{beforeCommit:projectSessionSettingsGuard(sessionId)}));
  ipcMain.handle("project-center:stop-reply",async(_event,sessionId,taskId,request)=>projectCenterService.stopChannelReply(sessionId,taskId,request||{},{beforeCommit:projectSessionSettingsGuard(sessionId)}));
  const projectSessionSettingsGuard=sessionId=>{
    const runtime=projectCommandContext.getStore(),binding=projectCenterService.sessionHostBindingReadonly(sessionId),generation=Number(accountGenerationBarrier?.generation?.()??0),identity=value=>JSON.stringify([value.projectId,value.projectUuid,value.sourceRoot,value.workingRoot,value.canvasStoreRoot,value.contextEpoch]),captured=identity(runtime),admitted=modelAdmissionContext.getStore();
    return async()=>{
      const nativeProjectId=projectCenterService.sessionProjectIdReadonly(sessionId),latest=projectRuntimeRegistry.get(binding.projectId,{epoch:binding.contextEpoch});
      require('./multi-project/errors').invariant(identity(latest)===captured&&projectOwnerLayout.catalogProjectIdReadonly(nativeProjectId)===binding.projectId&&generation===Number(accountGenerationBarrier?.generation?.()??0),'TARGET_MISMATCH','Native settings context changed before persistence.');
      if(admitted?.lease)executionAdmissionBroker.validateLease(admitted.lease.leaseId,{projectId:binding.projectId,ownerType:admitted.ownerType,ownerId:admitted.ownerId});
    };
  };
  ipcMain.handle("project-center:save-settings",async(_event,sessionId,request)=>projectCenterService.saveSettings(sessionId,request||{},{beforeCommit:projectSessionSettingsGuard(sessionId)}));
  const createProjectTaskDraft=async(_event,sessionId,request)=>projectCenterService.createTaskDraft(sessionId,request||{},{beforeCommit:projectSessionSettingsGuard(sessionId)});
  createProjectTaskDraft.nativeCommandReplay=async({args})=>{await projectSessionSettingsGuard(args[0])();return projectCenterService.taskDraftReceiptReadonly(args[0],args[1]||{});};
  ipcMain.handle("project-center:create-task-draft",createProjectTaskDraft);
  const receiveProjectChatTransfer=(_event,sessionId,taskId,request)=>projectCenterService.receiveChatTransfer(sessionId,taskId,request||{},{beforeCommit:projectSessionSettingsGuard(sessionId)});
  receiveProjectChatTransfer.nativeCommandReplay=async({args})=>{const receipt=await projectCenterService.chatTransferReceiptReadonly(args[0],args[1],args[2]||{},{beforeCommit:projectSessionSettingsGuard(args[0])});if(!receipt)throw Object.assign(new Error('Квитанция приёма материалов не подтверждена.'),{code:'CHAT_TRANSFER_RECEIPT_UNAVAILABLE'});return receipt;};
  ipcMain.handle("project-center:add-chat-transfer",receiveProjectChatTransfer);
  ipcMain.handle("project-center:get-chat-transfer-receipt",(_event,sessionId,taskId,request)=>require('./multi-project/bounded-file-read').createNativeReadBudget(96*1024*1024).run(()=>projectCenterService.chatTransferReceiptReadonly(sessionId,taskId,request||{},{beforeCommit:projectSessionSettingsGuard(sessionId)})));
  ipcMain.handle("project-center:patch-settings",async(_event,sessionId,request)=>{
    try{return await projectCenterService.patchSettings(sessionId,request||{},{beforeCommit:projectSessionSettingsGuard(sessionId)});}
    catch(error){
      if(!["PROJECT_SETTINGS_REVISION_MISMATCH","PROJECT_SETTINGS_REVISION_INVALID"].includes(error?.code))throw error;
      throw Object.assign(new Error(`[Canvas Project Settings:${error.code}] ${error.message}`,{cause:error}),{code:error.code});
    }
  });
  ipcMain.handle("project-center:save-document",async(_event,sessionId,taskId,request)=>projectCenterService.saveDocument(sessionId,taskId,request||{}));
  ipcMain.handle("project-center:open-map",async(_event,sessionId)=>{const projection=await projectCenterService.overview(sessionId);if(mainWindow&&!mainWindow.isDestroyed()){mainWindow.show();mainWindow.focus();mainWindow.webContents.send("project:open-map",{projectId:projection.project.projectId,map:projection.project.map});}return {opened:true,projectId:projection.project.projectId};});
  ipcMain.handle("project-center:open-workspace",async(_event,sessionId,taskId,channel="advisor")=>{const target=await projectCenterService.screenRoute(sessionId,taskId),selectedChannel=channel==="thinker"?"thinker":"advisor";if(mainWindow&&!mainWindow.isDestroyed()){if(!automationHeadless){if(mainWindow.isMinimized())mainWindow.restore();mainWindow.show();mainWindow.focus();}mainWindow.webContents.send("project:open-workspace",{...target,channel:selectedChannel});}return {opened:true,...target,channel:selectedChannel};});
  const projectCenterCommand=async(_event,sessionId,request)=>{
    if(["TRANSFER_TO_WORK","RESUME_RUN"].includes(request?.type)){
      await projectWorkflowReady;
      if(projectWorkflowClosing||!projectWorkflowStartupComplete)throw workflowNotReady("Проектное выполнение пока недоступно. Откройте задачу и проверьте состояние восстановления.");
    }
    const result=await projectCenterService.command(sessionId,request||{},['TRANSFER_TO_WORK','RESUME_RUN','SEND_TO_THINKER'].includes(request?.type)?{beforeCommit:projectSessionSettingsGuard(sessionId)}:{});
    if(["RESUME_RUN","PAUSE_RUN","STOP_RUN"].includes(request?.type)&&request?.projectId)setTimeout(()=>projectSchedulerService.tickProject(request.projectId).catch(()=>{}),0);
    return result;
  };
  projectCenterCommand.nativeCommandReplay=async({args})=>{await projectSessionSettingsGuard(args[0])();return projectCenterService.transferCommandReceiptCachedReadonly(args[0],args[1]||{});};
  ipcMain.handle("project-center:command",projectCenterCommand);
  ipcMain.handle("workflow:overview",async()=>workflowProjection.overview(currentProjectRoot()));
  ipcMain.handle("workflow:detail",async(_event,taskId)=>workflowDetailWithCapabilities(currentProjectRoot(),taskId));
  ipcMain.handle("workflow:active",async()=>{const root=currentProjectRoot(),current=await workflowStore.getCurrentTask(root);return current?workflowDetailWithCapabilities(root,current.task.id):null;});
  ipcMain.handle("workflow:timeline",async()=>workflowStore.timeline(currentProjectRoot()).projection());
  ipcMain.handle("workflow:new-task-slot",async()=>{const result=await workflowStore.selectNewTaskSlot(currentProjectRoot());notifyTasksChanged();return result;});
  ipcMain.handle("workflow:settings",async()=>workflowStore.getSettings(currentProjectRoot()));
  ipcMain.handle("workflow:profiles",async()=>WORKFLOW_PRESETS);
  ipcMain.handle("workflow:update-settings",async(_event,patch)=>{const root=currentProjectRoot(),result=await workflowStore.setSettings(root,patch||{}),selected=await workflowStore.getCurrentTask(root);if(selected)await workflowOrchestrator.updateFutureSettings(root,selected.task.taskId,result);notifyTasksChanged();return result;});
  ipcMain.handle("workflow:open-settings",event=>{createWorkflowSettingsWindow(BrowserWindow.fromWebContents(event.sender));return {opened:true};});
  ipcMain.handle("workflow:start",async(_event,taskId)=>workflowOrchestrator.startLifecycle(currentProjectRoot(),taskId));
  ipcMain.handle("workflow:pause-after-turn",async(_event,taskId,enabled)=>workflowOrchestrator.setPauseAfterCurrentTurn(currentProjectRoot(),taskId,enabled));
  ipcMain.handle("workflow:interrupt",async(_event,taskId)=>workflowOrchestrator.interrupt(currentProjectRoot(),taskId));
  ipcMain.handle("workflow:continue",async(_event,taskId)=>workflowOrchestrator.continue(currentProjectRoot(),taskId));
  ipcMain.handle("workflow:restart",async(_event,taskId,expectedRunRevision)=>taskConversationService.requestRestart(currentProjectRoot(),taskId,{expectedRunRevision,source:"control-center"}));
  ipcMain.handle("workflow:resolve-restart",async(_event,taskId,intentId,confirmed)=>taskConversationService.resolveRestart(currentProjectRoot(),taskId,intentId,Boolean(confirmed)));
  ipcMain.handle("workflow:close",async(_event,taskId)=>closeManagedTaskFromMain(currentProjectRoot(),taskId));
  ipcMain.handle("workflow:select-current",async(_event,taskId)=>workflowOrchestrator.selectCurrent(currentProjectRoot(),taskId));
  ipcMain.handle("workflow:open-task-chat",async(_event,taskId)=>openManagedTaskConversation(currentProjectRoot(),taskId));
  ipcMain.handle("workflow:human-check",async(_event,taskId,action)=>workflowOrchestrator.resolveHumanCheck(currentProjectRoot(),taskId,action));
  ipcMain.handle("workflow:human-comment",async(_event,taskId,comment)=>workflowOrchestrator.commentOnHumanCheck(currentProjectRoot(),taskId,comment));
  ipcMain.handle("workflow:update-step",async(_event,taskId,stepNumber,text)=>workflowOrchestrator.updateFutureStep(currentProjectRoot(),taskId,stepNumber,text));
  ipcMain.handle("workflow:update-route",async(_event,taskId,routeId,route)=>workflowOrchestrator.updateFutureRoute(currentProjectRoot(),taskId,routeId,route||{}));
  ipcMain.handle("workflow:select-step",async(_event,taskId,stepId)=>workflowOrchestrator.selectStep(currentProjectRoot(),taskId,stepId));
  ipcMain.handle("workflow:verify-scope",async(_event,taskId,payload)=>workflowOrchestrator.verifyScope(currentProjectRoot(),taskId,payload||{}));
  ipcMain.handle("workflow:reanalyze",async(_event,taskId)=>taskConversationService.executeIntent(currentProjectRoot(),taskId,{action:"reanalyze",payload:{}}));
  ipcMain.handle("workflow:task-action",async(_event,batch)=>{const root=currentProjectRoot(),result=await workflowStore.applyTaskActionBatch(root,batch||{});let restartConfirmation=null;if(result.lifecycleIntent?.action==="restart")restartConfirmation=await taskConversationService.executeIntent(root,result.task.taskId,result.lifecycleIntent);else if(result.lifecycleIntent)await taskConversationService.executeIntent(root,result.task.taskId,result.lifecycleIntent);notifyTasksChanged();return {...result,restartConfirmation};});
  ipcMain.handle("materials:remove",async(_event,value={})=>{
    const owner=String(value.owner||"");
    if(owner==="draft")return codexChatService.removeAttachment(value.ownerId);
    if(owner==="canvas")return codexChatService.removeActiveCanvasContextItem({kind:value.kind,id:value.ownerId,queueId:value.queueId||null});
    if(owner==="chat")return codexChatService.excludeThreadMaterial(value.ownerId);
    if(owner!=="task")throw new Error("Этот материал нельзя удалить из библиотеки.");
    const root=currentProjectRoot(),current=await workflowStore.getCurrentTask(root);
    if(!current||String(current.task.taskId)!==String(value.taskId||current.task.taskId))throw new Error("Выбранная задача изменилась. Обновите библиотеку.");
    const source=current.task.sourceSet.members.find(item=>item.sourceId===String(value.ownerId)&&!item.removedAt);
    if(!source)throw new Error("Источник задачи не найден или уже удалён.");
    if(source.role==="required"&&!value.confirmed)throw Object.assign(new Error("Обязательный источник требует подтверждения удаления."),{code:"MATERIAL_CONFIRMATION_REQUIRED"});
    const result=await workflowStore.applyTaskActionBatch(root,{taskId:current.task.taskId,expectedTaskRevision:current.task.revision,expectedRunRevision:current.state.revision,messageId:`material-remove-${randomUUID()}`,actions:[{type:"remove-source",sourceId:source.sourceId}]});
    notifyTasksChanged();return result;
  });
  ipcMain.handle("materials:open",async(_event,value={})=>{
    const owner=String(value.owner||"");let candidate=null;
    if(owner==="canvas-document"){
      const root=currentProjectRoot(),bindingId=String(value.ownerId||""),nodeId=bindingId.split(":")[0],contextKind=String(value.contextKind||""),contextId=String(value.contextId||"");let allowed=false;
      const current=await workflowStore.getCurrentTask(root).catch(()=>null);
      if(current&&String(value.taskId||current.task.taskId)===current.task.taskId){const matching=current.task.sourceSet.members.some(source=>!source.removedAt&&source.kind===contextKind&&source.locator?.value===contextId);if(matching&&contextKind!=="group")allowed=contextId===nodeId;else if(matching){const loaded=await workflowStore.storage.loadCanvasProject(root),canvas=JSON.parse(loaded.projectJson),layouts=canvas.layouts||[],byId=new Map(layouts.map(item=>[String(item.id),item])),descendants=new Set([contextId]);let changed=true;while(changed){changed=false;for(const layout of layouts)if(layout.parentGroupId&&descendants.has(String(layout.parentGroupId))&&!descendants.has(String(layout.id))){descendants.add(String(layout.id));changed=true;}}allowed=[...descendants].some(id=>(byId.get(id)?.memberIds||[]).map(String).includes(nodeId));}}
      if(!allowed){const context=codexChatService.activeCanvasContextPackage(),groups=context?.groups||[],capsules=context?.capsules||[];allowed=contextKind==="group"?groups.some(group=>String(group.id)===contextId&&(group.memberCapsuleIds||[]).map(String).includes(nodeId)):capsules.some(capsule=>String(capsule.id)===nodeId&&contextId===nodeId);}
      if(!allowed)throw new Error("Документ не входит в текущий Canvas Context.");
      candidate=(await workflowStore.storage.resolveLinkedDocuments(root))[bindingId]||null;
    }else if(owner==="task"){
      const root=currentProjectRoot(),current=await workflowStore.getCurrentTask(root),source=current?.task?.sourceSet?.members?.find(item=>item.sourceId===String(value.ownerId)&&!item.removedAt);
      if(!source)throw new Error("Источник задачи не найден.");
      if(source.locator?.scheme==="project-path")candidate=path.resolve(root,...String(source.locator.value).split("/"));
      else if(source.locator?.scheme==="external-path")candidate=path.resolve(source.locator.value);
      else if(source.locator?.scheme==="document-id"){
        const index=await workflowStore.storage.readDocumentIndex(root),document=[...(index.standaloneDocuments||[]),...(index.documents||[])].find(item=>item.documentId===source.locator.value||item.id===source.locator.value);
        if(document?.blob)candidate=path.resolve(workflowStore.storage.pathsFor(root).store,...String(document.blob).split("/"));
        else if(document?.location==="project"&&document.relativePath)candidate=path.resolve(root,...String(document.relativePath).split("/"));
        else if(document?.location==="external")candidate=path.resolve(document.absolutePath);
      }
    }else candidate=codexChatService.materialPath(value);
    if(!candidate)throw new Error("Для материала нет доступного файла.");
    const info=await fs.lstat(candidate);if(!info.isFile()||info.isSymbolicLink())throw new Error("Материал больше не является доступным обычным файлом.");
    const result=await shell.openPath(candidate);if(result)throw new Error(result);return {opened:true};
  });
  ipcMain.handle("tasks:open-center",(_event,navigation)=>{createTaskCenterWindow(navigation&&typeof navigation==="object"?navigation:null);return {opened:true};});
  ipcMain.handle("tasks:open-thread",async(_event,threadId)=>{const state=await codexChatService.openThread(String(threadId||""),{resume:false});if(mainWindow&&!mainWindow.isDestroyed()){if(!automationHeadless)mainWindow.show();mainWindow.focus();}return state;});
  ipcMain.handle("tasks:new-chat",async()=>{const state=await codexChatService.createNewChatDraft();if(mainWindow&&!mainWindow.isDestroyed()){if(!automationHeadless)mainWindow.show();mainWindow.focus();}return state;});
  ipcMain.handle("tasks:choose-project",async()=>{
    let selected=null;
    try{
    selected=await chooseProjectFolder("Выберите папку проекта для Центра управления");
    if(!selected)return {canceled:true};
    const loaded=await loadCanvasProject(selected);
    const projectContext=await activateProjectContext(selected);
    const workflow=await prepareProjectWorkflow(selected);
    const state=loaded.projectJson?JSON.parse(loaded.projectJson):{nodes:[]};
    const result={canceled:false,projectRoot:selected,workingRoot:projectContext.workingRoot,...loaded,sourcePaths:await projectAttachmentSourcePaths(selected,state),workflow};
    notifyProjectActivated(result);
    notifyTasksChanged();
    return result;
    }catch(error){
      await journalProjectConnectionFailure("task-center-open-failed",selected,error);
      throw error;
    }
  });
  ipcMain.handle("tasks:connect-project",async(_event,projectRoot)=>{
    try{
    if(typeof projectRoot!=="string"||!path.isAbsolute(projectRoot))throw new Error("Project path must be absolute.");
    const loaded=await loadCanvasProject(projectRoot);
      const projectContext=await activateProjectContext(projectRoot);
      const workflow=await prepareProjectWorkflow(projectRoot);
      journal({level:"important",category:"project",action:"connected",message:"Проект подключён через рабочий интерфейс.",projectRoot,data:{copiedSystemFiles:loaded.copiedSystemFiles}});
      const state=loaded.projectJson?JSON.parse(loaded.projectJson):{nodes:[]};
      const result={canceled:false,projectRoot,workingRoot:projectContext.workingRoot,...loaded,sourcePaths:await projectAttachmentSourcePaths(projectRoot,state),workflow};
      notifyProjectActivated(result);
      notifyTasksChanged();
    return result;
    }catch(error){
      await journalProjectConnectionFailure("direct-connect-failed",projectRoot,error);
      throw error;
    }
  });
  ipcMain.handle("file:open", async (_event, sourcePath) => shell.openPath(sourcePath));
  ipcMain.handle("file:preview", async (_event, sourcePath) => codeMapService.readExternalFile(sourcePath));
  ipcMain.handle("file:reveal", async (_event, sourcePath) => {shell.showItemInFolder(sourcePath);return "";});
  ipcMain.handle("external:open", async (_event, url) => {
    const value=String(url||"").trim();
    if(!/^https?:\/\//i.test(value))throw new Error("Only http(s) links are supported.");
    await shell.openExternal(value);
  });
  ipcMain.handle("project:clear-context", () => {projectJsonWatchService?.stop();return projectContextService.clear();});
  // Restore allowed map work independently of opening its tab. Do not await
  // provider/model loading in window creation; explicit paused work stays paused.
  projectRuntimeRegistry.on("opened",({projectId})=>{
    void authoredMapRuntime.restoreProject(projectRuntimeRegistry.get(projectId,{allowClosing:true}));
  });
  for(const runtime of projectRuntimeRegistry.list())void authoredMapRuntime.restoreProject(projectRuntimeRegistry.get(runtime.projectId));
  createWindow();
  app.on("activate", () => {if(BrowserWindow.getAllWindows().length === 0)createWindow();});
}).catch(error=>{
  recordStartupFailure(error);
  try{dialog.showErrorBox("Ошибка запуска","Приложение не смогло запуститься. Подробности записаны в startup-errors.log.");}catch(dialogError){}
  app.quit();
});
app.on("window-all-closed", () => {if(process.platform !== "darwin")app.quit();});
function beginApplicationShutdown(){
  projectWorkflowClosing=true;
  backendDispatchReady=false;
  if(codexChatService)codexChatService.applicationClosing=true;
  void toolQueueCoordinator?.setReady(false);
  projectSchedulerService?.closeAdmission();
  projectMapCoordinatorService?.closeAdmission();
  projectJsonWatchService?.stop();
  voiceTranscriptionService?.cancelAll();
  void voiceTtsService?.dispose?.().catch(()=>{});
  advisorRuntime?.conditionalRequests.stop();
  void advisorRuntime?.stopRealtime({reason:"application-shutdown"}).catch(()=>{});
  void advisorRuntime?.abandonLive({reason:"application-shutdown"}).catch(()=>{});
  void executionAdmissionBroker?.pauseQueuedSourceWritesForClose().catch(()=>{});
}

async function disposeApplicationServices(){
  if(projectSupervisorTimer){clearInterval(projectSupervisorTimer);projectSupervisorTimer=null;}
  projectRunControlService?.close();
    advisorRuntime?.canvasBridge.dispose();
    await Promise.resolve(advisorIpcDisposer?.dispose?.()).catch(()=>{});
    advisorIpcDisposer=null;
  projectContentRuntime?.dispose();
  await Promise.resolve(voiceTtsService?.dispose?.()).catch(()=>{});
  voiceTtsService=null;
  toolQueueCoordinator?.dispose();
  providerAccessBinding?.dispose();
  await Promise.allSettled([
    recoveryService?.endSession(),
    usageStatisticsService?.dispose(),
    accountSwitchService?.dispose(),
    projectCleanupService?.shutdown(),
    projectLoggingService?.shutdown(),
    projectAutotestsService?.shutdown(),
    codexChatService?.dispose(),
    codexConnectionService?.stop()
  ]);
}

function finishApplicationExit({emergency=false}={}){
  if(appIsQuitting)return;
  appIsQuitting=true;
  if(automationOwnerWatch){clearInterval(automationOwnerWatch);automationOwnerWatch=null;}
  destroyAuxiliaryWindows();
  if(emergency){
    app.exit(0);
    return;
  }
  const forcedExit=setTimeout(()=>app.exit(0),200);
  forcedExit.unref?.();
  app.quit();
}

app.on("before-quit",event=>{
  if(appIsQuitting)return;
  event.preventDefault();
  void requestMainWindowApplicationClose();
});
