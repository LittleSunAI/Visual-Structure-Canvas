const {EventEmitter} = require("events");
const {outboxQueueRevision}=require("./ordinary-queue-store");
const {notifyObservers}=require("../multi-project/notify-observers");
const ORDINARY_LOCAL_ACTIVITY=Symbol('ordinary-local-activity');
const managedObservation=require('./managed-observation');
const crypto = require("crypto");
const fs = require("fs/promises");
const path = require("path");
const {createChatState, isChatBusy} = require("./chat-state");
const {toCodexError, userError} = require("./errors");
const {CodexThreadService} = require("./thread-service");
const {threadHasDynamicTool} = require("./thread-tool-metadata");
const {MessageStreamService} = require("./message-stream-service");
const {buildTurnRequest,captureOrdinaryIssuedSettings} = require("./turn-request-builder");
const {BROWSER_USAGE_INSTRUCTIONS} = require("./browser-mcp");
const {parseLifecycleMarker, lifecycleVisibleText} = require("./lifecycle-control");
const {activityTexts, activityFromItem} = require("./activity-progress");
const {encodeReplyTurnInput, normalizeReplyTo} = require("./reply-context");
const {TURN_MODES, STEP_CHECK_OUTPUT_SCHEMA, ordinaryRoutingOutputSchema, toolsForTurnMode, commentaryModule} = require("../continuous-workflow/workflow-prompts");
const {WorkflowPlan} = require("../continuous-workflow/workflow-plan");
const {CANVAS_READ_TOOLS,CANVAS_SELECTED_ENTITY_TOOLS,CANVAS_SELECTED_DOCUMENT_TOOLS,CANVAS_DOCUMENT_TOOLS,CANVAS_PROJECT_MAP_TOOLS}=require("./canvas-document-tools");
const {IMPLEMENTATION_CONTEXT_TOOLS}=require("./implementation-context-tools");
const {IDEA_MATERIAL_TOOLS}=require("./idea-material-tools");
const {projectOrdinaryMaterialLibrary}=require("./material-library-projection");
const {INSTRUCTION_SCOPES,requireInstructionScope,instructionDeliveryReceipt}=require("./instruction-scope");
const {
  emptyActiveCanvasContext,
  normalizeActiveCanvasContext,
  applyCanvasContextPackage,
  removeActiveCanvasRef,
  clearActiveCanvasContext,
  consumePendingRemoved,
  commitActiveCanvasContext,
  effectiveSelection,
  toCanvasContextPackage,
  canvasContextDeltaPrompt,
  publicActiveCanvasContext,
  removeRefFromSnapshot
}=require("./active-canvas-context");

function id(role) { return `${role}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`; }
function draft() { return {draftId:id("draft"),threadId: null, title: "Новый чат", messages: [], status: "idle", activeTurnId: null, hasUnreadUpdates: false, stream: null, stopRequested:false, stopRequestedAt:null, stopReconcileTimer:null, stopRequestPromise:null, approvalHint:false, turnReconcileTimer:null, turnReconcilePromise:null, turnReconcileKey:null, turnReconcileAttempt:0, turnReconcileConfig:null, turnReconciliation:null, projectPath: null, activeCanvasContext: emptyActiveCanvasContext(), implementationContext:null, threadMaterials:[], threadMaterialsHydrated:true, codeStats: {files: 0, additions: 0, deletions: 0}}; }
function runtimeHasActiveWork(runtime) { return Boolean(runtime?.status === "running" && runtime?.stream && (!runtime.activeTurnId || runtime.stream.active)); }
function runtimeBlocksDispatch(runtime) { return Boolean(runtime?.status === "running" && runtime?.stream); }
const ORDINARY_QUEUE_DRAIN_LEASE_MS = 15_000;
const OBSERVED_ACTIVITY_THROTTLE_MS = 10_000;
const ISOLATED_PROJECT_CONFIG = Object.freeze({project_doc_max_bytes: 0, project_doc_fallback_filenames: []});
function isolatedWorkflowContext(turnMode){return {enabled:false,turnMode,dynamicTools:[],developerInstructions:"",controlPlaneRoot:null,instructionRoot:null,instructionSource:null,instructionSourcePaths:[],config:{...ISOLATED_PROJECT_CONFIG}};}
function agentFeatureConfig(config, agentMode) {
  const enabled = agentMode === "free";
  // Keep the legacy key for older App Server builds and send the current
  // stable Codex feature flag as well. Without features.multi_agent the
  // thread can report Free while collaboration tools are absent.
  return {...config, "agents.enabled": enabled, "features.multi_agent": enabled};
}
function managedPermissionPolicy(policy, {projectRoot = null, controlPlaneRoot = null, instructionRoot = null, attachments = [], readablePaths = [], profileMode = null} = {}) {
  if (!policy || !["readOnly","workspaceWrite","workflowArtifactWrite"].includes(policy.accessMode)) return policy;
  if(profileMode==="scopedReadOnly"){
    const root=projectRoot&&path.isAbsolute(projectRoot)?path.resolve(projectRoot):null;
    const inside=value=>{if(!root||!value||!path.isAbsolute(value))return false;const relative=path.relative(root,path.resolve(value));return relative===""||!relative.startsWith("..")&&!path.isAbsolute(relative);};
    if(policy.accessMode!=="readOnly"||!inside(policy.cwd)||controlPlaneRoot||instructionRoot||
      attachments.some(item=>!inside(item?.stagedPath||item?.snapshotPath||item?.sourcePath))||readablePaths.some(file=>!inside(file)))
      throw userError("invalid_scoped_read_profile","Не удалось закрепить доступ только к подготовленной копии проекта.","Scoped read-only turn requires one snapshot root and no external readable paths.");
    const id="canvas_map_scoped_read_v1";
    return {...policy,permissionProfileId:id,permissionRuntimeWorkspaceRoots:[root],
      permissionProfileConfig:{default_permissions:id,[`permissions.${id}`]:{extends:":read-only",
        filesystem:{":root":"deny",":minimal":"read",":workspace_roots":"read"},
        network:{enabled:policy.sandboxPolicy?.networkAccess!==false}}}};
  }
  const compatibleWindows=profileMode==="compatibleWindows"||profileMode==="uniformWorkspace";
  // The native Windows elevated runner needs the built-in baseline. Keep the
  // older explicit policy on other platforms until its own contract is changed.
  const filesystem=compatibleWindows?null:{":root":"deny",":minimal":"read"};
  const ranks={read:1,write:2};
  const allow=(value,access)=>{
    if(!filesystem)return;
    if(!value)return;
    const resolved=path.resolve(value),current=filesystem[resolved];
    if(access==="read"&&Object.entries(filesystem).some(([root,granted])=>{
      if(granted!=="write"||root.startsWith(":"))return false;
      const relative=path.relative(root,resolved);
      return relative===""||(!relative.startsWith("..")&&!path.isAbsolute(relative));
    }))return;
    if(!current||ranks[access]>ranks[current])filesystem[resolved]=access;
  };
  allow(instructionRoot,"read");
  allow(projectRoot,policy.accessMode==="workspaceWrite"?"write":"read");
  allow(controlPlaneRoot,["workspaceWrite","workflowArtifactWrite"].includes(policy.accessMode)?"write":"read");
  allow(policy.cwd,policy.accessMode==="workspaceWrite"||policy.accessMode==="workflowArtifactWrite"?"write":"read");
  for(const item of attachments)allow(item?.stagedPath||item?.snapshotPath||item?.sourcePath,"read");
  for(const readablePath of readablePaths)allow(readablePath,"read");
  let permissionProfileId="canvas_managed_turn",permissionProfileConfig=null;
  const networkEnabled=policy.sandboxPolicy?.networkAccess!==false;
  const profile={filesystem,network:{enabled:networkEnabled}};
  let permissionRuntimeWorkspaceRoots=null;
  if(compatibleWindows){
    const writable=policy.accessMode==="workspaceWrite"||policy.accessMode==="workflowArtifactWrite",roots=[];
    const rootCandidates=policy.accessMode==="workflowArtifactWrite"?[controlPlaneRoot,policy.cwd]:[projectRoot,controlPlaneRoot,policy.cwd];
    if(!writable){
      const covered=file=>rootCandidates.some(root=>{if(!root)return false;const relative=path.relative(path.resolve(root),path.resolve(file));return relative===""||!relative.startsWith("..")&&!path.isAbsolute(relative);});
      for(const item of attachments){const file=item?.stagedPath||item?.snapshotPath||item?.sourcePath;if(file&&!covered(file))rootCandidates.push(path.dirname(path.resolve(file)));}
      for(const file of readablePaths)if(file&&!covered(file))rootCandidates.push(path.dirname(path.resolve(file)));
    }
    for(const value of rootCandidates){const resolved=value?path.resolve(value):null;if(resolved&&!roots.some(item=>item.toLowerCase()===resolved.toLowerCase()))roots.push(resolved);}
    // Inherit the built-in filesystem policy and retain the per-turn network
    // choice. A bare built-in ID loses networkAccess:false on this route.
    permissionProfileId=writable?"canvas_managed_write_v2":"canvas_managed_read_v2";
    permissionProfileConfig={default_permissions:permissionProfileId,[`permissions.${permissionProfileId}`]:{extends:writable?":workspace":":read-only",network:{enabled:networkEnabled}}};
    permissionRuntimeWorkspaceRoots=roots;
  }else permissionProfileConfig={default_permissions:permissionProfileId,[`permissions.${permissionProfileId}`]:profile};
  return {...policy,permissionProfileId,...(permissionRuntimeWorkspaceRoots?{permissionRuntimeWorkspaceRoots}:{}),...(permissionProfileConfig?{permissionProfileConfig}:{}),};
}
function managedProjectProfileMode(options,platform=process.platform){
  if(options?.permissionProfileMode==="scopedReadOnly")return "scopedReadOnly";
  return platform==="win32"?"compatibleWindows":options?.permissionProfileMode||null;
}
const ORDINARY_TURN_INSTRUCTIONS = require("./ordinary-turn-instructions");
const {dispatchSnapshot: userRulesSnapshot, append: appendUserRules, receipt: userRulesReceipt}=require("../context-delivery/user-rules/dispatch");
function mergeInstructions(...values) { return values.map(value => String(value || "").trim()).filter(Boolean).join("\n\n"); }
function isUsageLimitError(error) {
  const code = String(error?.code || error?.data?.code || error?.name || "").trim().toLowerCase();
  const text = String(error?.message || error?.userMessage || "").toLowerCase();
  return code === "usage_limit_exceeded" || code === "usagelimitexceeded" || /usage[ _-]?limit(?:[ _-]?exceeded)?|rate[ _-]?limit[ _-]?exceeded|hit your usage limit/.test(text);
}
function isTransportRestoreError(error) {
  const normalized = toCodexError(error);
  const code = String(error?.code || normalized?.code || "").toLowerCase();
  if (["rpc_timeout", "rpc_closed", "app_server_stopped", "process_stopped", "process_start_failed", "process_start_timeout", "rpc_restarting"].includes(code)) return true;
  const technical = String(normalized?.technicalMessage || normalized?.message || "").toLowerCase();
  return /connection reset|connection aborted|broken pipe|socket|websocket|stream disconnected|epipe|econnreset/.test(technical);
}
function isThreadNotLoadedError(error) {
  const normalized = toCodexError(error);
  const technical = String(normalized?.technicalMessage || normalized?.message || "").toLowerCase();
  return /thread\/read:\s*thread not loaded/.test(technical);
}
function isMissingRemoteThreadError(error) {
  const normalized = toCodexError(error);
  const technical = String(normalized?.technicalMessage || normalized?.message || "").toLowerCase();
  return /thread\/resume:\s*no rollout found for thread id/.test(technical);
}
function instructionHash(value) { return `sha256:${crypto.createHash("sha256").update(String(value || ""), "utf8").digest("hex")}`; }
function ordinaryTurnAccessMode(workflowEnabled, configuredAccessMode) {
  const accessMode = String(configuredAccessMode || "none");
  if (!workflowEnabled || accessMode === "none") return accessMode;
  return "readOnly";
}
function routingToolsForState(tools, routes) {
  if (!Array.isArray(routes)) return tools;
  const routeTools = new Map([
    ["start_implementation", "start"],
    ["continue_implementation", "continue"],
    ["restart_implementation", "restart"]
  ]);
  const allowed = new Set(routes);
  return tools.filter(tool => !routeTools.has(tool?.name) || allowed.has(routeTools.get(tool.name)));
}
function instructionSourcePaths(response) {
  const sources = response?.instructionSources || response?.thread?.instructionSources || [];
  return (Array.isArray(sources) ? sources : []).map(source => typeof source === "string" ? source : source?.path).filter(Boolean);
}
function assertInstructionSource(response, expectedPath) {
  if (!expectedPath) return response;
  const expected = path.resolve(expectedPath).toLowerCase();
  const loaded = instructionSourcePaths(response).some(source => path.resolve(source).toLowerCase() === expected);
  if (!loaded) throw userError(
    "ordinary_agent_instructions_missing",
    "Codex не загрузил правила обычного агента. Чат не был запущен с неполными инструкциями.",
    `Required instruction source was not loaded: ${expectedPath}`
  );
  return response;
}
function assertPermissionProfile(response, expectedId, expectedCwd = null, expectedRoots = null) {
  if (!expectedId) return response;
  const actual=String(response?.activePermissionProfile?.id||"");
  if(actual!==expectedId)throw userError("managed_permission_profile_missing","Codex не применил границы доступа этой рабочей роли. Ход остановлен до изменения файлов.",`Expected permission profile ${expectedId}, received ${actual||"none"}.`);
  const normalized=value=>{
    const resolved=path.resolve(String(value));
    return process.platform==="win32"?resolved.toLowerCase():resolved;
  };
  if(expectedCwd&&response?.cwd&&normalized(response.cwd)!==normalized(expectedCwd))throw userError("managed_permission_cwd_mismatch","Codex запустил рабочую роль в другой папке. Ход остановлен до изменения файлов.",`Expected cwd ${expectedCwd}, received ${response.cwd}.`);
  if(Array.isArray(expectedRoots)&&Array.isArray(response?.runtimeWorkspaceRoots)){
    const requested=[...new Set(expectedRoots.map(normalized))].sort(),applied=[...new Set(response.runtimeWorkspaceRoots.map(normalized))].sort();
    if(JSON.stringify(requested)!==JSON.stringify(applied))throw userError("managed_permission_roots_mismatch","Codex применил другие рабочие папки. Ход остановлен до изменения файлов.",`Expected workspace roots ${requested.join(", ")}, received ${applied.join(", ")}.`);
  }
  return response;
}
async function resumeWithInstructionSource(historyService, threadId, options, expectedPath, attempts = 3) {
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const response = await historyService.resume(threadId, options);
    try {
      return assertPermissionProfile(assertInstructionSource(response, expectedPath),options.permissionProfileId,options.cwd,options.runtimeWorkspaceRoots);
    } catch (error) {
      lastError = error;
      if (error?.code !== "ordinary_agent_instructions_missing" || attempt === attempts) throw error;
      await new Promise(resolve => setTimeout(resolve, attempt * 75));
    }
  }
  throw lastError;
}
async function startWithInstructionSource(threadService,policy,modelId,options,expectedPath,attempts=3){
  let lastError=null;
  for(let attempt=1;attempt<=attempts;attempt+=1){
    const response=await threadService.start(policy,modelId,options);
    try{return assertPermissionProfile(assertInstructionSource(response,expectedPath),policy.permissionProfileId,policy.cwd,policy.permissionRuntimeWorkspaceRoots);}catch(error){lastError=error;if(error?.code!=="ordinary_agent_instructions_missing"||attempt===attempts)throw error;await new Promise(resolve=>setTimeout(resolve,attempt*125));}
  }
  throw lastError;
}
function parseStepCheckOutput(value) {
  try {
    const parsed = JSON.parse(String(value || "").trim());
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") return null;
    const keys = Object.keys(parsed);
    if (keys.length !== 1 || keys[0] !== "result") return null;
    const result = String(parsed?.result || "").trim().toLowerCase();
    return ["continue", "repeat", "blocked"].includes(result) ? result : null;
  } catch (_) {
    return null;
  }
}
function parseOrdinaryRoutingOutput(value) {
  try {
    const parsed = JSON.parse(String(value || "").trim());
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") return null;
    const keys = Object.keys(parsed).sort();
    if (keys.length !== 2 || keys[0] !== "response" || keys[1] !== "route") return null;
    const route = String(parsed.route || "").trim().toLowerCase();
    if (!["ordinary", "start", "continue", "restart"].includes(route) || typeof parsed.response !== "string") return null;
    return {route, response: parsed.response};
  } catch (_) {
    return null;
  }
}
function resolveOrdinaryRoutingDecision(messages = [], response = "") {
  const values = (Array.isArray(messages) ? messages : [])
    .map(item => typeof item === "string" ? item : item?.text)
    .concat(response);
  for (const value of values) {
    const decision = parseOrdinaryRoutingOutput(value);
    if (decision) return decision;
  }
  return null;
}
function resolveStructuredOutput(messages = [], response = "") {
  const values = (Array.isArray(messages) ? messages : []).map(item => typeof item === "string" ? item : item?.text).concat(response);
  for (const value of values.reverse()) {
    const text = String(value || "").trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "");
    try { const parsed = JSON.parse(text); if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed; } catch (_) {}
  }
  return null;
}
function resolveStatusOnlyOutput(messages = [], response = "") {
  const values = (Array.isArray(messages) ? messages : []).map(item => typeof item === "string" ? item : item?.text).concat(response);
  for (const value of values.reverse()) {
    const text=String(value||"").trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "");
    try { const parsed=JSON.parse(text); if(["complete","fix","blocked","remap"].includes(parsed?.status))return {status:parsed.status}; } catch (_) {}
    const match=text.match(/(?:^|\n)\s*(complete|fix|blocked|remap)\s*[.!]?\s*$/iu);
    if(match)return {status:match[1].toLowerCase()};
  }
  return null;
}
function usesStructuredStepCheck(model) {
  return /luna/iu.test(`${model?.id || ""} ${model?.displayName || ""}`);
}
function stepCheckVisibleText(result, streaming = false) {
  if (streaming) return "Завершаю проверку шага…";
  if (result === "continue") return "Проверка шага завершена — продолжаю дальше.";
  if (result === "repeat") return "Исправления внесены — шаг будет проверен повторно.";
  return "Проверка остановлена: требуется внешнее решение.";
}
function sanitizeIdeaArchitectText(value) {
  return String(value || "").replace(/\[([^\]\r\n]+)\]\((?:[A-Za-z]:\\|\/)[^)\r\n]*[\\\/]\.tx[\\\/][^)\r\n]*[\\\/]worktree[\\\/][^)\r\n]+\)/giu, (_match, label) => `\`${label}\``);
}
const IDEA_ARCHITECT_CONTROL_OUTCOMES = new Set([
  "READY_TO_TRANSITION", "NEEDS_WORK"
]);
function parseIdeaArchitectControlOutput(value) {
  try {
    const parsed = JSON.parse(String(value || "").trim());
    if (!parsed || Array.isArray(parsed) || typeof parsed !== "object") return null;
    const keys = Object.keys(parsed).sort();
    if (keys.length !== 2 || keys[0] !== "message" || keys[1] !== "outcome") return null;
    if (!IDEA_ARCHITECT_CONTROL_OUTCOMES.has(parsed.outcome) || typeof parsed.message !== "string") return null;
    return {outcome: parsed.outcome, message: parsed.message};
  } catch (_) {
    return null;
  }
}
function presentChatMessage(message, {ideaArchitect = false} = {}) {
  if (!message || message.role !== "assistant") return message;
  const presented = ideaArchitect ? {...message, text:sanitizeIdeaArchitectText(message.text)} : message;
  if (ideaArchitect) {
    const control = parseIdeaArchitectControlOutput(presented.text);
    if (control) return {...presented, text: control.message || "Контрольная проверка завершена.", structuredControl: true, ideaArchitectOutcome: control.outcome};
    if (presented.streaming && /^\s*\{/u.test(String(presented.text || ""))) {
      return {...presented, text: "Завершаю контрольную проверку…", structuredControl: true};
    }
  }
  if (presented.workflowRouting) {
    if (presented.streaming && /^\s*\{/u.test(String(presented.text || ""))) return {...presented, text: "Определяю маршрут запроса…", structuredControl: true};
    const routing = parseOrdinaryRoutingOutput(presented.text);
    if (routing) return {...presented, text: routing.route === "ordinary" ? (routing.response || "Готово.") : lifecycleVisibleText(routing.route), structuredControl: true};
  }
  const result = parseStepCheckOutput(presented.text);
  if (result) return {...presented, text: stepCheckVisibleText(result, Boolean(presented.streaming)), structuredControl: true};
  if (presented.workflowMode === "step-check" && presented.streaming && /^\s*\{/u.test(String(presented.text || ""))) {
    return {...presented, text: stepCheckVisibleText(null, true), structuredControl: true};
  }
  return presented;
}
function presentChatMessages(messages = [], options = {}) {
  const visible = [];
  for (const message of messages) {
    const presented = presentChatMessage(message, options);
    const previous = visible.at(-1);
    if (
      presented?.structuredControl === true &&
      previous?.structuredControl === true &&
      presented.role === "assistant" &&
      previous.role === "assistant" &&
      presented.text === previous.text
    ) continue;
    visible.push(presented);
  }
  return visible;
}
function resolveStepCheckResult({toolResult = null, response = "", messages = []} = {}) {
  if (["continue", "repeat", "blocked"].includes(toolResult)) return toolResult;
  const finalMessage = Array.isArray(messages) ? messages.at(-1)?.text : null;
  return parseStepCheckOutput(finalMessage) || parseStepCheckOutput(response);
}
function canvasSnapshotHasSelection(value){return Boolean((value?.selectedCapsuleIds||value?.selection?.selectedCapsuleIds||[]).length||(value?.selectedGroupIds||value?.selection?.selectedGroupIds||[]).length||(value?.groups||[]).length);}

function mergeDocumentReferences(...groups) {
  const result = [], seen = new Set();
  for (const item of groups.flat()) {
    if (!item?.path) continue;
    const absolute = path.resolve(String(item.path));
    const key = process.platform === "win32" ? absolute.toLowerCase() : absolute;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({id:String(item.id || crypto.randomUUID()),name:String(item.name || path.basename(absolute)),kind:String(item.kind || "document"),size:Math.max(0,Number(item.size)||0),path:absolute,delivery:item.delivery === "project_path" ? "project_path" : "live_reference",origin:String(item.origin || "manual"),relativePath:item.relativePath || null,addedAt:item.addedAt || new Date().toISOString()});
  }
  return result;
}

function normalizeImplementationContext(value) {
  if (!value || typeof value !== "object" || !value.packageId || !value.packageRoot) return null;
  const packageRoot = path.resolve(String(value.packageRoot));
  const documents = (Array.isArray(value.documents) ? value.documents : []).map(item => {
    const relativePath = String(item?.relativePath || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!relativePath || relativePath.split("/").some(part => !part || part === "." || part === "..")) return null;
    const openPath = path.resolve(packageRoot, "documents", ...relativePath.split("/"));
    const relative = path.relative(path.join(packageRoot, "documents"), openPath);
    if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
    return {
      relativePath,
      title:String(item?.title || path.basename(relativePath)),
      purpose:String(item?.purpose || "Дополнительный документ проверенной фазы."),
      size:Math.max(0, Number(item?.size) || 0),
      contentHash:String(item?.contentHash || ""),
      canonical:Boolean(item?.canonical),
      openPath
    };
  }).filter(Boolean);
  const sourceStage = String(value.sourceStage || "TECHNICAL");
  const defaultCanonical = sourceStage === "IDEA" ? "IDEA.md" : sourceStage.startsWith("PLAN_") ? "plan/PLAN.json" : "final/TECHNICAL_DESIGN.md";
  const canonicalDocument = String(value.canonicalDocument || defaultCanonical).replace(/\\/g, "/");
  if (!documents.some(item => item.relativePath === canonicalDocument && item.canonical)) return null;
  return {
    packageId:String(value.packageId),
    implementationSessionId:String(value.implementationSessionId || "").trim() || null,
    packageRoot,
    ideaWorkspaceId:String(value.ideaWorkspaceId || ""),
    technicalWorkspaceId:value.technicalWorkspaceId ? String(value.technicalWorkspaceId) : null,
    planWorkspaceId:value.planWorkspaceId ? String(value.planWorkspaceId) : null,
    planProfile:value.planProfile ? String(value.planProfile) : null,
    preplanned:Boolean(value.preplanned),
    sourceStage,
    sourceRevision:Number(value.sourceRevision ?? value.technicalRevision ?? 0),
    title:String(value.title || "Реализация"),
    workingRoot:value.workingRoot ? path.resolve(String(value.workingRoot)) : null,
    technicalRevision:Number(value.technicalRevision || 0),
    generation:Number(value.generation || 0),
    checkId:String(value.checkId || ""),
    canonicalDocument,
    canonicalHash:String(value.canonicalHash || ""),
    technicalManifestHash:String(value.technicalManifestHash || ""),
    stepIndex:Array.isArray(value.stepIndex)?value.stepIndex.map(item=>({...item})):[],
    documents,
    initialDelivered:Boolean(value.initialDelivered)
  };
}

function ordinaryHandoffAttachment(value, origin = "ordinary-chat") {
  if (!value || typeof value !== "object") return null;
  const delivery=String(value.delivery || "embedded_copy");
  const stableIdentity=[origin,value.name,value.kind,delivery,value.sourcePath,value.stagedPath,value.openPath,value.relativePath,value.projectRelativePath,value.ownerCapsuleId].map(item=>String(item||"")).join("|");
  const common={
    id:String(value.id || `handoff-attachment-${crypto.createHash("sha256").update(stableIdentity,"utf8").digest("hex").slice(0,20)}`),
    name:String(value.name || "attachment"),
    kind:String(value.kind || "file"),
    size:Math.max(0,Number(value.size)||0),
    delivery,
    origin:String(value.origin || origin),
    relativePath:value.relativePath || value.projectRelativePath || null,
    ownerCapsuleId:value.ownerCapsuleId || null,
    ownerCapsuleTitle:value.ownerCapsuleTitle || null
  };
  if (["project_path","live_reference"].includes(delivery)) {
    const sourcePath=value.sourcePath || value.openPath;
    return sourcePath ? {...common,sourcePath:path.resolve(String(sourcePath))} : null;
  }
  const stagedPath=value.stagedPath || value.openPath;
  return stagedPath ? {...common,stagedPath:path.resolve(String(stagedPath))} : null;
}

function ordinaryHandoffFingerprint(value) {
  return crypto.createHash("sha256").update(JSON.stringify(value),"utf8").digest("hex");
}

function publicImplementationContext(value) {
  const context = normalizeImplementationContext(value);
  if (!context) return null;
  const {packageRoot, ...publicValue} = context;
  return {...publicValue, documents:context.documents.map(item => ({...item}))};
}

function implementationPackageForMessage(value) {
  const context = publicImplementationContext(value);
  if (!context?.initialDelivered) return null;
  return {
    packageId:context.packageId,
    sourceStage:context.sourceStage,
    sourceRevision:context.sourceRevision,
    technicalRevision:context.technicalRevision,
    generation:context.generation,
    canonicalDocument:context.canonicalDocument,
    documentCount:context.documents.length,
    verified:true,
    documents:context.documents.map(item=>({...item}))
  };
}

function attachImplementationPackageToFirstUserMessage(messages, value) {
  const implementationPackage=implementationPackageForMessage(value);
  if(!implementationPackage)return messages;
  let attached=false;
  return messages.map(message=>{
    if(attached||message?.role!=="user")return message;
    attached=true;
    return {...message,implementationPackage};
  });
}

function implementationContextInstructions(context) {
  if (!context) return "";
  const sourceLabel = context.sourceStage === "IDEA" ? "идеи" : context.sourceStage.startsWith("PLAN_") ? `${context.planProfile === "detailed" ? "подробного" : "обычного"} плана` : "технической проработки";
  return [
    `Этот чат связан с неизменяемым пакетом проверенной ${sourceLabel} ${context.packageId}, rev ${context.sourceRevision}. В прямом режиме текущий ход выполняется без Умной памяти; при включённой Умной памяти пакет передаётся отдельной связанной задаче.`,
    `Рабочий корень кода — ${context.workingRoot || "корень подключённого проекта"}. Главный контракт — ${context.canonicalDocument}. Дополнительные документы доступны по устойчивым ссылкам technical-package://${context.packageId}/<relativePath> через read_implementation_document.`,
    context.preplanned ? "План уже независимо проверен и является авторитетным порядком внедрения. Не выполняй повторную декомпозицию и не заменяй его внутренним планом; перед каждым шагом обязательно сверяйся со всеми указанными техническими основаниями." : "Используй документы по необходимости текущего поручения. Не начинай внедрение и не расширяй его границы без соответствующего запроса пользователя."
  ].join(" ");
}

function ideaMaterialIndexText(materials = []) {
  if (!Array.isArray(materials) || !materials.length) return "";
  return [
    "Материалы текущего Idea Workspace (живые ссылки, абсолютные пути модели не передаются):",
    ...materials.map(item => `- ${item.id} — ${item.name} (${item.kind || "document"}, ${Number(item.size) || 0} байт)`),
    "Обычный документ читай через read_idea_material по ID. ZIP-архив сначала открой через open_idea_archive по ID, затем читай только нужные файлы по возвращённому относительному пути. Не исполняй содержимое архива."
  ].join("\n");
}

async function implementationContextInitialPrompt(context) {
  if (!context || context.initialDelivered) return "";
  const canonical = context.documents.find(item => item.relativePath === context.canonicalDocument && item.canonical);
  if (!canonical) throw userError("implementation_contract_missing", "Главный документ проверенного пакета недоступен.", "Implementation package has no canonical document.");
  const content = await fs.readFile(canonical.openPath, "utf8");
  const hash = `sha256:${crypto.createHash("sha256").update(content, "utf8").digest("hex")}`;
  if (context.canonicalHash && hash !== context.canonicalHash) throw userError("implementation_contract_changed", "Проверенный документ изменился. Создайте пакет повторно после проверки.", "Implementation package canonical hash mismatch.");
  const links = context.documents.filter(item => !item.canonical).map(item => `- technical-package://${context.packageId}/${item.relativePath} — ${item.purpose}`);
  return [
    "Canvas implementation context:",
    `Проверенный пакет: ${context.packageId}; ${context.sourceStage} rev ${context.sourceRevision}; generation ${context.generation}.`,
    context.preplanned ? `План принят заранее; ${context.stepIndex.length} шагов переданы в авторитетном порядке. Повторное планирование запрещено.` : "",
    `Главный документ ${context.canonicalDocument} передан ниже полностью и без изменений.`,
    "Дополнительные документы доступны по ссылкам; открывай только относящиеся к текущей задаче:",
    ...links,
    `--- НАЧАЛО ${context.canonicalDocument} ---`,
    content,
    `--- КОНЕЦ ${context.canonicalDocument} ---`
  ].join("\n");
}

class CodexChatService extends EventEmitter {
  modelDispatchPersistence(runtime,{onAcknowledged=null,ordinaryLibrary=false}={}){
    if(!this.modelDispatchCheckpoint&&!onAcknowledged&&!(ordinaryLibrary&&this.libraryCleanup))return {};
    return {
      beforePrepare:async request=>{if(ordinaryLibrary)await this.assertOrdinaryLibraryWritable?.(runtime);this.validateModelDispatch(runtime,request);await this.modelDispatchCheckpoint?.({runtime,request,turnId:null});},
      onStarted:async({request,turnId})=>{await this.modelDispatchCheckpoint?.({runtime,request,turnId});await onAcknowledged?.(turnId);},
      onCompleted:async({request,turnId,status})=>{await this.modelDispatchCheckpoint?.({runtime,request,turnId,terminalStatus:status});}
    };
  }
  validateModelDispatch(runtime,request,kind="start"){
    const result=this.modelDispatchGuard?.({runtime,request,kind});
    if(result&&typeof result.then==="function"){Promise.resolve(result).catch(()=>{});throw userError("DISPATCH_GUARD_ASYNC","Проверка допуска не может быть отложенной.");}
    if(result===false)throw userError("ADMISSION_CLOSED","Выполнение сейчас приостановлено.");
    if(runtime&&result?.admissionLeaseId)runtime.modelExecution=result;
    return result;
  }
  constructor({connectionService, projectContextService, config, settingsService, modelCatalogService, permissionPolicyService, attachmentService, canvasContextService, canvasDocumentAccessService = null, approvalService, registry, ordinaryQueueStore = null, ordinaryRecoveryJournal = null, materialRootProvider = null, materialMutationGuard = null, historyService, ordinaryHistoryRootsReadonly = null, eventRouter, workflowContextProvider = null, operationService = null, observationCoordinator = null, usageStatisticsService = null, logEvent = null, workflowPlan = null, projectHtmlCapture = null, modelDispatchGuard = null, modelDispatchCheckpoint = null, queuedDispatchAdmission = null,projectIdForSourceReadonly = null}) {
    super(); Object.assign(this, {connectionService, projectContextService, config, settingsService, modelCatalogService, permissionPolicyService, attachmentService, canvasContextService, canvasDocumentAccessService, approvalService, registry, ordinaryQueueStore, ordinaryRecoveryJournal, historyService, eventRouter, operationService, observationCoordinator, usageStatisticsService});
    if(modelDispatchGuard!==null&&typeof modelDispatchGuard!=="function")throw new TypeError("modelDispatchGuard must be a trusted backend callback.");
    if(queuedDispatchAdmission!==null&&typeof queuedDispatchAdmission!=="function")throw new TypeError("queuedDispatchAdmission must be a trusted backend callback.");
    this.modelDispatchGuard=modelDispatchGuard;
    if(modelDispatchCheckpoint!==null&&typeof modelDispatchCheckpoint!=="function")throw new TypeError("modelDispatchCheckpoint must be a trusted backend callback.");
    this.modelDispatchCheckpoint=modelDispatchCheckpoint;
    this.queuedDispatchAdmission=queuedDispatchAdmission;
    if(projectIdForSourceReadonly!==null&&typeof projectIdForSourceReadonly!=="function")throw new TypeError("projectIdForSourceReadonly must be a trusted backend callback.");
    this.projectIdForSourceReadonly=projectIdForSourceReadonly;
    this.materialRootProvider=typeof materialRootProvider==="function"?materialRootProvider:null;
    if(ordinaryHistoryRootsReadonly!==null&&typeof ordinaryHistoryRootsReadonly!=='function')throw new TypeError('Ordinary history roots must be a trusted readonly callback.');
    this.ordinaryHistoryRootsReadonly=ordinaryHistoryRootsReadonly;
    this.materialMutationGuard=typeof materialMutationGuard==="function"?materialMutationGuard:null;
    this.workflowContextProvider = typeof workflowContextProvider === "function" ? workflowContextProvider : async () => null;
    this.logEvent = typeof logEvent === "function" ? logEvent : () => {};
    this.workflowPlan = workflowPlan || new WorkflowPlan();
    this.projectHtmlCapture = typeof projectHtmlCapture === "function" ? projectHtmlCapture : null;
    this.lifecycleSignals = new Map();
    this.registeredOutputDocuments = new Map();
    this.stepCheckResults = new Map();
    this.turnCapabilities = new Map();
    this.pendingTurnCapabilities = new Map();
    this.managedThreads = new Set();
    this.validatedInstructionThreads = new Set();
    this.followUpOperations = new Map();
    this.implementationThreadCreatedHandler = null;
    this.ideaArchitectMessageHandler = null;
    this.ideaArchitectGenerationChangeHandler = null;
    this.ideaMaterialReaders = new Map();
    this.ideaArchiveOpeners = new Map();
    this.ordinaryQueues = new Map();
    this.loadedQueueProjects = new Set();
    this.queueDrainTimers = new Map();
    this.ordinaryQueuePersistence = new Map();
    this.ordinaryQueueRevisions = new Map();
    this.ordinaryQueueEnqueueOperations = new Map();
    this.ordinarySubmissionGates = new Map();
    this.ideaArchitectSubmissionGates = new Map();
    this.runtimes = new Map(); this.activeThreadId = null; this.retainedActiveRuntime = null; this.activeRuntimeGapThreadId = null; this.draft = draft(); this.history = {threads: [], nextCursor: null, archived: false, searchTerm: ""}; this.view = "conversation"; this.sessionAccessMode = null; this.sessionAccessGeneration = null; this.projectRestorePromise = Promise.resolve(); this.pendingProjectRestoreAfterAuthentication = false; this.authenticationRestoreScheduled = false; this.pendingProjectRestoreAfterConnection = false; this.pendingIdeaArchitectRestoreAfterConnection = false; this.connectionRestoreScheduled = false; this.connectionRestoreRetryAttempt = 0; this.connectionFailureRecoveryPromise = null; this.restoreConnectionRestartPromise = null; this.restoreNotice = null; this.snapshotTimers = new Map(); this.ideaArchitectScope = null; this.ideaArchitectOperations = new Map(); this.detachedIdeaArchitectScopes = new Map(); this.ideaArchitectTurns = new Map();
    // Compatibility for older callers and focused tests. Runtime logic uses
    // the scoped registry below; this property projects the operation for the
    // visible Idea Architect workspace (or the only operation when detached).
    Object.defineProperty(this,"ideaArchitectOperation",{
      configurable:true,
      get:()=>this.ideaArchitectOperationForScope(this.ideaArchitectScope)||this.ideaArchitectOperations.values().next().value||null,
      set:value=>{if(value==null){this.ideaArchitectOperations.clear();return;}const scope=value.scope||this.ideaArchitectOperationScope(value);this.ideaArchitectOperations.set(this.ideaArchitectOperationKey(scope),{...value,scope});}
    });
    this.state = createChatState("disconnected", projectContextService.getContext());
    projectContextService.on("changed", () => { this.restoreProject().catch(() => {}); });
    connectionService.on("rpc-ready", rpc => rpc.on("notification", notification => this.eventRouter.route(notification)));
    connectionService.on("status", status => {
      if (status.phase === "authenticated") {
        this.handleAuthenticatedConnection();
      }
      if (["running", "authenticated", "connected"].includes(status.phase)) this.handleAvailableConnection();
      if (status.phase !== "error") return;
      this.runtimes.forEach(runtime => {
        if (runtime.status === "running" || runtime.stream?.active) {
          this.failRuntime(runtime, userError("app_server_stopped", "Codex App Server остановлен.", status.error?.technicalMessage || "Connection failed."));
        }
      });
      this.recoverActiveThreadAfterConnectionFailure(status);
    });
    eventRouter.on("event", (runtime, notification) => this.handleThreadEvent(runtime, notification));
    approvalService.on("changed", () => this.handleApprovalChanges());
    usageStatisticsService?.on("changed", () => this.publish());
    usageStatisticsService?.on("transient", ({threadId}={}) => {
      const runtime=this.runtimes.get(String(threadId||""));
      if(runtime)this.queueTransientPatch(runtime,{statistics:true});
    });
  }
  handleThreadEvent(runtime, notification = {}) {
    if (!runtime) return;
    if (notification.method !== "thread/status/changed") {
      runtime.stream?.handleNotification(notification);
      // An asynchronous user question is displayed as a final-answer item while
      // the same turn continues. Only a regular final answer hints at completion.
      if(notification.method==="item/completed"&&notification.params?.item?.type==="agentMessage"&&notification.params.item.phase==="final_answer"&&notification.params.item.delivery!=="async"&&!notification.params.item.questions?.length&&runtime.stream?.active){
        this.scheduleTurnReconciliation(runtime,runtime.stream.active.turnId,{reason:"final-answer",delays:[350,1_500,5_000]});
      }
      return;
    }
    const status = notification.params?.status && typeof notification.params.status === "object"
      ? {...notification.params.status, activeFlags:Array.isArray(notification.params.status.activeFlags) ? [...notification.params.status.activeFlags] : []}
      : null;
    runtime.serverThreadStatus = status;
    runtime.approvalHint = Boolean(status?.type === "active" && status.activeFlags.includes("waitingOnApproval"));
    if (status?.type === "idle" && runtime.stream?.active) {
      const expectedTurnId = runtime.stream.active.turnId;
      this.scheduleTurnReconciliation(runtime, expectedTurnId, {reason:"idle-status", delays:[0,350]});
    } else if (runtime.approvalHint && runtime.stream?.active && !this.approvalsForRuntime(runtime).length) {
      this.scheduleTurnReconciliation(runtime, runtime.stream.active.turnId, {reason:"approval-hint", delays:[250,1_500,5_000]});
    }
    if (runtime.threadId === this.activeThreadId) this.publish();
  }
  approvalsForRuntime(runtime) {
    if (!runtime) return [];
    const activeTurnIds=new Set([runtime.activeTurnId,runtime.stream?.active?.turnId].filter(Boolean).map(String));
    return (this.approvalService?.list?.()||[]).filter(approval=>(!approval.threadId||String(approval.threadId)===String(runtime.threadId||""))&&(!approval.turnId||!activeTurnIds.size||activeTurnIds.has(String(approval.turnId))));
  }
  handleApprovalChanges() {
    for (const runtime of this.runtimes.values()) {
      const approvals=this.approvalsForRuntime(runtime);
      if (approvals.length) {
        if (runtime.turnReconcileConfig?.reason === "approval-hint") this.clearTurnReconciliation(runtime);
      } else if (runtime.approvalHint && runtime.stream?.active) {
        this.scheduleTurnReconciliation(runtime,runtime.stream.active.turnId,{reason:"approval-hint",delays:[250,1_500,5_000]});
      }
    }
    this.publish();
  }
  turnMatches(runtime, expectedTurnId) {
    return Boolean(runtime?.stream?.active&&String(runtime.stream.active.turnId||"")===String(expectedTurnId||""));
  }
  clearTurnReconciliation(runtime) {
    if (!runtime) return;
    if (runtime.turnReconcileTimer) clearTimeout(runtime.turnReconcileTimer);
    runtime.turnReconcileTimer=null;
    runtime.turnReconcilePromise=null;
    runtime.turnReconcileKey=null;
    runtime.turnReconcileAttempt=0;
    runtime.turnReconcileConfig=null;
    runtime.turnReconciliation=null;
  }
  async reconcileTurnTerminal(runtime, expectedTurnId) {
    if (!runtime?.threadId || !this.turnMatches(runtime,expectedTurnId)) return false;
    if (runtime.turnReconcilePromise) return runtime.turnReconcilePromise;
    const operation=(async()=>{
      const response=await this.connectionService.getRpc().request("thread/read",{threadId:runtime.threadId,includeTurns:true});
      if (!this.turnMatches(runtime,expectedTurnId)) return false;
      const turns=Array.isArray(response?.thread?.turns)?response.thread.turns:[];
      const turn=turns.find(candidate=>String(candidate?.id||"")===String(expectedTurnId||""));
      if (!turn||!["completed","interrupted","failed"].includes(turn.status)) return false;
      runtime.stream.handleNotification({method:"turn/completed",params:{threadId:runtime.threadId,turn}});
      return true;
    })();
    runtime.turnReconcilePromise=operation;
    try{return await operation;}
    finally{if(runtime.turnReconcilePromise===operation)runtime.turnReconcilePromise=null;}
  }
  scheduleTurnReconciliation(runtime, expectedTurnId, options={}) {
    if (!this.turnMatches(runtime,expectedTurnId)) return;
    const reason=String(options.reason||"status"),delays=(Array.isArray(options.delays)&&options.delays.length?options.delays:[0]).map(value=>Math.max(0,Number(value)||0));
    const key=`${runtime.threadId}:${expectedTurnId}`;
    if (runtime.turnReconcileKey===key) {
      if (options.failOnExhausted&&runtime.turnReconcileConfig)runtime.turnReconcileConfig.failOnExhausted=true;
      if (reason==="stop"&&runtime.turnReconcileConfig)runtime.turnReconcileConfig.reason="stop";
      return;
    }
    this.clearTurnReconciliation(runtime);
    runtime.turnReconcileKey=key;
    runtime.turnReconcileConfig={reason,delays,failOnExhausted:Boolean(options.failOnExhausted)};
    runtime.turnReconcileAttempt=0;
    const run=async()=>{
      runtime.turnReconcileTimer=null;
      if (!this.turnMatches(runtime,expectedTurnId)) {this.clearTurnReconciliation(runtime);return;}
      if (runtime.turnReconcileConfig?.reason==="approval-hint"&&this.approvalsForRuntime(runtime).length) {this.clearTurnReconciliation(runtime);this.publish();return;}
      const config=runtime.turnReconcileConfig;
      const attempt=runtime.turnReconcileAttempt++;
      runtime.turnReconciliation={status:"checking",reason:config.reason,attempt:attempt+1,turnId:expectedTurnId};
      if(runtime.threadId===this.activeThreadId)this.publish();
      let terminal=false;
      try{terminal=await this.reconcileTurnTerminal(runtime,expectedTurnId);}
      catch(error){this.logEvent("codex.turn.reconcile_failed",{threadId:runtime.threadId,turnId:expectedTurnId,reason:config.reason,attempt:attempt+1,error:String(error?.message||error)});}
      if(terminal||!this.turnMatches(runtime,expectedTurnId)){this.clearTurnReconciliation(runtime);if(runtime.threadId===this.activeThreadId)this.publish();return;}
      if(runtime.turnReconcileAttempt<config.delays.length){
        runtime.turnReconcileTimer=setTimeout(run,config.delays[runtime.turnReconcileAttempt]);
        runtime.turnReconcileTimer.unref?.();
        return;
      }
      runtime.turnReconciliation={status:"unconfirmed",reason:config.reason,attempt:runtime.turnReconcileAttempt,turnId:expectedTurnId};
      runtime.turnReconcileTimer=null;
      runtime.turnReconcileKey=null;
      runtime.turnReconcileConfig=null;
      runtime.turnReconcileAttempt=0;
      if(runtime.threadId===this.activeThreadId)this.publish();
      if(config.failOnExhausted&&this.turnMatches(runtime,expectedTurnId))this.failRuntime(runtime,userError("turn_stop_unconfirmed","Остановка ответа не подтверждена сервером. Очередь сохранена на паузе; подключение можно повторить.","The App Server did not confirm turn interruption within the bounded stop timeout."));
    };
    runtime.turnReconcileTimer=setTimeout(run,delays[0]);
    runtime.turnReconcileTimer.unref?.();
  }
  async reconcileIdleThread(runtime, expectedTurnId) {
    if (runtime?.serverThreadStatus?.type !== "idle") return false;
    return this.reconcileTurnTerminal(runtime,expectedTurnId);
  }
  clearStopRequest(runtime) {
    if (!runtime) return;
    runtime.stopRequested = false;
    runtime.stopRequestedAt = null;
    if (runtime.stopReconcileTimer) clearTimeout(runtime.stopReconcileTimer);
    runtime.stopReconcileTimer = null;
  }
  scheduleStopReconciliation(runtime, stream, turnId) {
    if (!runtime?.stopRequested || runtime.stream !== stream || String(stream?.active?.turnId || "") !== String(turnId || "")) return;
    this.scheduleTurnReconciliation(runtime,turnId,{reason:"stop",delays:[0,1_000,4_000],failOnExhausted:true});
  }
  handleAuthenticatedConnection() {
    const cleared = this.clearAuthenticationErrors();
    if (cleared) this.publish();
    if (!this.pendingProjectRestoreAfterAuthentication || this.authenticationRestoreScheduled) return;
    this.authenticationRestoreScheduled = true;
    Promise.resolve()
      .then(() => this.restoreProject())
      .catch(error => this.logEvent({level:"warn",category:"codex",action:"chat-restore-auth-retry-failed",message:"Не удалось повторить восстановление чата после авторизации.",projectRoot:this.projectContextService.getContext().currentProjectDirectory || null,data:{code:error?.code || "unexpected_error"}}))
      .finally(() => { this.authenticationRestoreScheduled = false; });
  }
  handleAvailableConnection() {
    for(const runtime of this.runtimes.values())if(runtime.stream?.active)this.scheduleTurnReconciliation(runtime,runtime.stream.active.turnId,{reason:"reconnect",delays:[0,1_000]});
    setImmediate(() => this.scheduleLoadedOrdinaryQueues());
    if (this.pendingProjectRestoreAfterConnection || this.pendingIdeaArchitectRestoreAfterConnection) this.scheduleConnectionRestore(0);
  }
  async recoverActiveThreadAfterConnectionFailure(status = {}) {
    const threadId = this.activeThreadId;
    const runtime = threadId ? this.runtimes.get(threadId) : null;
    if (!threadId || !runtime || this.connectionFailureRecoveryPromise) return this.connectionFailureRecoveryPromise;
    const projectPath = runtime.projectPath || this.projectContextService.getContext().currentProjectDirectory || null;
    const technicalMessage = status.error?.technicalMessage || "Codex App Server connection failed unexpectedly.";
    const recoveryError = userError("app_server_stopped", "Связь с Codex прервалась. Canvas восстановит этот чат автоматически.", technicalMessage);
    const recovery = (async () => {
      // Write the in-memory transcript before replacing the failed App Server.
      // This makes a reconnect safe even when the remote thread history is late.
      await this.persistThreadSnapshot(runtime).catch(error => this.logEvent({level:"warn",category:"codex",action:"chat-snapshot-write-failed",message:"Не удалось обновить локальную копию чата перед переподключением.",projectRoot:projectPath,data:{threadId,technicalMessage:String(error?.message || error)}}));
      if ((this.pendingProjectRestoreAfterConnection || this.pendingIdeaArchitectRestoreAfterConnection) && this.restoreNotice?.threadId === threadId) {
        this.scheduleConnectionRestore(0);
        return this.getState();
      }
      if (this.ideaArchitectScope) {
        runtime.status = "idle";
        runtime.error = null;
        runtime.stream = null;
        runtime.activeTurnId = null;
        this.pendingIdeaArchitectRestoreAfterConnection = true;
        this.restoreNotice = {threadId,code:"app_server_stopped",userMessage:"Связь с Codex прервалась. История проработки сохранена; подключение восстанавливается автоматически.",technicalMessage,recoverable:true};
        this.logEvent({level:"warn",category:"codex",action:"idea-architect-restore-deferred",message:this.restoreNotice.userMessage,projectRoot:projectPath,data:{threadId,technicalMessage}});
        const state=this.publish();
        this.scheduleConnectionRestore(0);
        return state;
      }
      return this.deferThreadRestore(recoveryError, {threadId, projectPath, runtime});
    })();
    this.connectionFailureRecoveryPromise = recovery;
    try { return await recovery; }
    finally { if (this.connectionFailureRecoveryPromise === recovery) this.connectionFailureRecoveryPromise = null; }
  }
  restartConnectionAfterRestoreFailure(error) {
    if (!isTransportRestoreError(error) || typeof this.connectionService?.reconnect !== "function") return null;
    if (this.restoreConnectionRestartPromise) return this.restoreConnectionRestartPromise;
    const projectPath = this.projectContextService.getContext().currentProjectDirectory || null;
    const operation = Promise.resolve()
      .then(() => this.connectionService.reconnect())
      .then(() => this.scheduleConnectionRestore(0))
      .catch(restartError => this.logEvent({level:"warn",category:"codex",action:"chat-restore-rpc-restart-failed",message:"Не удалось перезапустить служебное соединение Codex для восстановления чата.",projectRoot:projectPath,data:{code:restartError?.code || "unexpected_error",technicalMessage:String(restartError?.technicalMessage || restartError?.message || restartError)}}))
      .finally(() => { if (this.restoreConnectionRestartPromise === operation) this.restoreConnectionRestartPromise = null; });
    this.restoreConnectionRestartPromise = operation;
    return operation;
  }
  scheduleConnectionRestore(delayMs = null) {
    if ((!this.pendingProjectRestoreAfterConnection && !this.pendingIdeaArchitectRestoreAfterConnection) || this.connectionRestoreScheduled) return;
    const delays = [500, 1_500, 5_000, 15_000, 30_000];
    const delay = delayMs === null ? delays[Math.min(this.connectionRestoreRetryAttempt, delays.length - 1)] : Math.max(0, delayMs);
    this.connectionRestoreScheduled = true;
    const timer = setTimeout(() => {
      this.connectionRestoreScheduled = false;
      if (!this.pendingProjectRestoreAfterConnection && !this.pendingIdeaArchitectRestoreAfterConnection) return;
      this.connectionRestoreRetryAttempt += 1;
      const restore=this.pendingIdeaArchitectRestoreAfterConnection?this.restoreIdeaArchitectConnection():this.restoreProject();
      restore
        .then(state => {
          // A restore may resolve with a recoverable notice rather than reject.
          // Keep retrying in that case instead of leaving the Canvas on the banner.
          if (this.pendingProjectRestoreAfterConnection || this.pendingIdeaArchitectRestoreAfterConnection || state?.restoreNotice?.recoverable) this.scheduleConnectionRestore();
        })
        .catch(error => {
          this.logEvent({level:"warn",category:"codex",action:"chat-restore-retry-failed",message:"Повторное подключение сохранённого чата пока не удалось.",projectRoot:this.projectContextService.getContext().currentProjectDirectory || null,data:{code:error?.code || "unexpected_error",technicalMessage:String(error?.technicalMessage || error?.message || error)}});
          this.scheduleConnectionRestore();
        });
    }, delay);
    timer.unref?.();
  }
  async restoreIdeaArchitectConnection() {
    const threadId=String(this.ideaArchitectScope?.threadId||this.activeThreadId||"");
    const runtime=threadId?this.runtimes.get(threadId):null;
    if(!this.ideaArchitectScope||!threadId||!runtime){this.pendingIdeaArchitectRestoreAfterConnection=false;return this.publish();}
    await this.ensureConnected();
    if(!this.ideaArchitectScope||String(this.ideaArchitectScope.threadId||this.activeThreadId||"")!==threadId){this.pendingIdeaArchitectRestoreAfterConnection=false;return this.publish();}
    this.activeThreadId=threadId;
    runtime.status="idle";
    runtime.error=null;
    runtime.stream=null;
    runtime.activeTurnId=null;
    this.restoreNotice=null;
    this.pendingIdeaArchitectRestoreAfterConnection=false;
    this.connectionRestoreRetryAttempt=0;
    const state=this.publish();
    this.resumeIdeaArchitectQueue(this.ideaArchitectScope,{automatic:true}).catch(error=>this.logEvent({level:"warn",category:"codex",action:"idea-architect-queue-resume-failed",message:"Связь восстановлена, но очередь Idea Architect пока не продолжилась.",projectRoot:runtime.projectPath||null,data:{threadId,technicalMessage:String(error?.message||error)}}));
    return state;
  }
  async ensureUserRulesDelivery(threadId,snapshot,{started=false}={}) {
    if(!snapshot||!this.userRulesService)return;
    const rpc=this.connectionService.getRpc();
    if(!this.userRulesApplied)this.userRulesApplied=new Map();
    if(!this.userRulesRpcHooks)this.userRulesRpcHooks=new WeakSet();
    if(rpc&&typeof rpc.on==="function"&&!this.userRulesRpcHooks.has(rpc)){
      this.userRulesRpcHooks.add(rpc);
      rpc.on("notification",event=>{if(event?.method==="thread/compacted"||event?.method==="item/completed"&&event.params?.item?.type==="contextCompaction"){const id=event.params?.threadId||event.params?.item?.threadId;if(id)this.userRulesApplied.delete(String(id));}});
    }
    const prior=this.userRulesApplied.get(threadId);
    if(started){this.userRulesApplied.set(threadId,{rpc,hash:snapshot.hash});snapshot.delivery={kind:"thread-start",hash:snapshot.hash};return;}
    if(prior?.rpc===rpc&&prior.hash===snapshot.hash){snapshot.delivery={kind:"retained",hash:snapshot.hash};return;}
    // Current native turn settings are not by themselves a model-context
    // update. Reuse Canvas's established versioned developer injection only
    // when the effective rules changed or the prior delivery is unknown.
    await rpc.request("thread/inject_items",{threadId,items:[{type:"message",role:"developer",content:[{type:"input_text",text:snapshot.text}]}]});
    this.userRulesApplied.set(threadId,{rpc,hash:snapshot.hash});snapshot.delivery={kind:"thread/inject_items",hash:snapshot.hash};
  }
  async ordinaryInstructionsFor(runtime,{captureNew=false}={}) {
    if(runtime?.threadId)return await this.registry?.ordinaryInstructionSet?.(runtime.projectPath,runtime.threadId)??null;
    if(!captureNew||this.ideaArchitectScope)return null;
    return require('./ordinary-instruction-parts').capture(this.getInstructionLocale?.()||'ru');
  }
  ordinaryCommentary(selection){
    const mode=this.settingsService?.getSettings?.().commentaryMode||'concise';
    if(!selection)return commentaryModule(mode);
    return mode==='none'?'':require('./ordinary-instruction-parts').resolve(selection)(mode==='detailed'?'commentaryDetailed':'commentaryConcise');
  }
  ordinaryImplementationWorkflow(workflow,selection){
    const part=require('./ordinary-instruction-parts').resolve(selection);
    return {
      ...workflow,enabled:false,routingRoutes:null,dynamicTools:[],
      developerInstructions:mergeInstructions(selection?part('common'):'',part('direct'),this.ordinaryCommentary(selection)),
      controlPlaneRoot:null,instructionRoot:null,instructionSource:null,instructionSourcePaths:[],
      config:{...ISOLATED_PROJECT_CONFIG}
    };
  }
  async workflowContext(turnMode = "ordinary", projectRootOverride = null, ordinaryInstructionSet = null,managedInstructionSet=null) {
    const mode = String(turnMode || "ordinary").trim().toLowerCase();
    if (!TURN_MODES.includes(mode)) throw new Error(`Неизвестный режим хода Canvas: ${turnMode}`);
    const dialogue=mode==='task-dialogue'?require('../continuous-workflow/localized-task-dialogue').taskDialogue(managedInstructionSet):null;
    const commentaryMode=this.settingsService?.getSettings?.().commentaryMode||'concise';
    const commentaryInstructions = dialogue
      ?commentaryMode==='none'?'':dialogue.part(commentaryMode==='detailed'?'dialogueCommentaryDetailed':'dialogueCommentaryConcise')
      :this.ordinaryCommentary(ordinaryInstructionSet);
    const projectRoot = projectRootOverride || this.projectContextService.getContext().currentProjectDirectory || null;
    if (!projectRoot) return {enabled: false, instructionScope:mode === "ordinary" ? INSTRUCTION_SCOPES.ORDINARY_PROJECT : INSTRUCTION_SCOPES.CONTINUOUS_MANAGED, turnMode: mode, dynamicTools: [], developerInstructions: mergeInstructions(ordinaryInstructionSet?require('./ordinary-instruction-parts').resolve(ordinaryInstructionSet)('common'):'',ordinaryInstructionSet?require('./ordinary-instruction-parts').resolve(ordinaryInstructionSet)('direct'):'',commentaryInstructions, mode === "ordinary" ? BROWSER_USAGE_INSTRUCTIONS : "") || null, controlPlaneRoot: null, instructionRoot: null, instructionSource: null, instructionSourcePaths:[], config: {...ISOLATED_PROJECT_CONFIG},...(ordinaryInstructionSet?{ordinaryInstructionSet}:{})};
    const value = await this.workflowContextProvider(projectRoot, mode, ordinaryInstructionSet,managedInstructionSet) || {};
    const managedMode = mode !== "ordinary";
    const routingEnabled = mode === "ordinary" && Boolean(value.enabled);
    const modeInstructions = managedMode || routingEnabled ? value.developerInstructions : ordinaryInstructionSet?mergeInstructions(value.developerInstructions,require('./ordinary-instruction-parts').resolve(ordinaryInstructionSet)('direct')):ORDINARY_TURN_INSTRUCTIONS;
    return {
      enabled: Boolean(value.enabled),
      instructionScope: mode === "ordinary" ? INSTRUCTION_SCOPES.ORDINARY_PROJECT : INSTRUCTION_SCOPES.CONTINUOUS_MANAGED,
      turnMode: mode,
      applyProjectRulesToSmartMemory: value.applyProjectRulesToSmartMemory === true,
      routingRoutes: Array.isArray(value.routingRoutes) ? value.routingRoutes : null,
      // App Server restores previous dynamic tools when this field is omitted.
      // Always provide the exact set for the current turn, including [].
      dynamicTools: managedMode || routingEnabled
        ? routingToolsForState(toolsForTurnMode(mode), routingEnabled ? value.routingRoutes : null)
        : [],
      developerInstructions: mergeInstructions(modeInstructions, commentaryInstructions, mode === "ordinary" && !routingEnabled ? BROWSER_USAGE_INSTRUCTIONS : "") || null,
      ...(ordinaryInstructionSet?{ordinaryInstructionSet}:{}),
      controlPlaneRoot: value.controlPlaneRoot || null,
      instructionRoot: value.instructionRoot || value.controlPlaneRoot || null,
      instructionSource: value.instructionSource || null,
      instructionSourcePaths: Array.isArray(value.instructionSourcePaths)?value.instructionSourcePaths.filter(Boolean):value.instructionSource?[value.instructionSource]:[],
      config: {...ISOLATED_PROJECT_CONFIG, ...(value.config || {})}
    };
  }
  emitInstructionDelivery(receipt, projectRoot = null) {
    if (process.env.VSC_INSTRUCTION_DIAGNOSTICS !== "1" || !receipt) return;
    this.logEvent({
      level:"diagnostic",
      category:"instruction-delivery",
      action:"model-package-delivered",
      message:"Зафиксирован фактически переданный модели пакет инструкций.",
      projectRoot:projectRoot || null,
      data:receipt
    });
  }
  registerTurnCapability({turnId, threadId, mode, taskId = null, runId = null, dynamicTools = [], workflowPlanPath = null, projectRoot = null, screenshotEvidenceRoot = null}) {
    if (!turnId || !threadId) return null;
    if (!this.turnCapabilities) this.turnCapabilities = new Map();
    const capability = {
      turnId,
      threadId,
      mode,
      taskId,
      runId,
      workflowPlanPath: workflowPlanPath ? path.resolve(workflowPlanPath) : null,
      projectRoot: projectRoot ? path.resolve(projectRoot) : null,
      ...(screenshotEvidenceRoot ? {screenshotEvidenceRoot: path.resolve(screenshotEvidenceRoot)} : {}),
      allowedTools: new Set((dynamicTools || []).map(tool => tool?.name).filter(Boolean))
    };
    this.turnCapabilities.set(turnId, capability);
    return capability;
  }
  registerPendingTurnCapability({threadId, mode, taskId = null, runId = null, dynamicTools = [], workflowPlanPath = null, projectRoot = null, screenshotEvidenceRoot = null}) {
    if (!threadId) return null;
    if (!this.pendingTurnCapabilities) this.pendingTurnCapabilities = new Map();
    const capability = {
      turnId: null,
      threadId,
      mode,
      taskId,
      runId,
      workflowPlanPath: workflowPlanPath ? path.resolve(workflowPlanPath) : null,
      projectRoot: projectRoot ? path.resolve(projectRoot) : null,
      ...(screenshotEvidenceRoot ? {screenshotEvidenceRoot: path.resolve(screenshotEvidenceRoot)} : {}),
      allowedTools: new Set((dynamicTools || []).map(tool => tool?.name).filter(Boolean))
    };
    this.pendingTurnCapabilities.set(threadId, capability);
    return capability;
  }
  releaseTurnCapability(turnId) {
    if (turnId) this.turnCapabilities?.delete(turnId);
  }
  releasePendingTurnCapability(threadId, capability = null) {
    if (!threadId) return;
    const current = this.pendingTurnCapabilities?.get(threadId);
    if (!capability || current === capability) this.pendingTurnCapabilities?.delete(threadId);
  }
  canUseTurnTool(params, tool, expectedMode) {
    let capability = params?.turnId ? this.turnCapabilities?.get(params.turnId) : null;
    if (!capability && params?.threadId) {
      const pending = this.pendingTurnCapabilities?.get(params.threadId);
      if (pending && pending.mode === expectedMode && pending.allowedTools.has(tool)) {
        capability = pending;
        if (params.turnId) {
          this.turnCapabilities.set(params.turnId, {...pending, turnId: params.turnId});
          this.releasePendingTurnCapability(params.threadId, pending);
          capability = this.turnCapabilities.get(params.turnId);
        }
      }
    }
    return Boolean(
      capability &&
      capability.threadId === params.threadId &&
      capability.mode === expectedMode &&
      capability.allowedTools.has(tool)
    );
  }
  canUseCanvasTool(params,tool){
    let capability=params?.turnId?this.turnCapabilities?.get(params.turnId):null;
    if(!capability&&params?.threadId){
      const pending=this.pendingTurnCapabilities?.get(params.threadId);
      if(pending?.allowedTools?.has(tool)){capability=pending;if(params.turnId){this.turnCapabilities.set(params.turnId,{...pending,turnId:params.turnId});this.releasePendingTurnCapability(params.threadId,pending);capability=this.turnCapabilities.get(params.turnId);}}
    }
    return Boolean(capability&&capability.threadId===params.threadId&&capability.allowedTools.has(tool));
  }
  handleServerRequest(request) {
    if (request?.method !== "item/tool/call") return false;
    const params = request.params || {};
    let args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
    if (typeof params.arguments === "string") {
      try { args = JSON.parse(params.arguments); } catch (_) { args = {}; }
    }
    const respond = (success, text) => {
      this.connectionService.getRpc().respond(request.id, {contentItems: [{type: "inputText", text}], success});
      return true;
    };
    if (String(params.tool || "").startsWith("map_snapshot_")) {
      const context = this.snapshotReadContexts?.get(params.threadId);
      if(context && typeof context.reader.validateCall==="function"){
        const rpc=this.connectionService.getRpc();
        const reply=(success,text)=>{rpc.respond(request.id,{contentItems:[{type:"inputText",text}],success});return true;};
        // Optional native reader guard before promoting a pending capability:
        // an old turn cannot attach itself to a new Content read context.
        Promise.resolve().then(async()=>{
          await context.reader.validateCall(params);
          if(this.snapshotReadContexts?.get(params.threadId)!==context || !this.canUseTurnTool(params,params.tool,"project"))throw userError("snapshot_turn_unavailable","Чтение недоступно для этого хода.","Snapshot read is unavailable for this turn.");
          const capability=params.turnId?this.turnCapabilities?.get(params.turnId):this.pendingTurnCapabilities?.get(params.threadId);
          if(capability?.taskId!==context.taskId)throw userError("snapshot_task_mismatch","Источник принадлежит другой задаче.","Snapshot belongs to another task.");
          const result=await context.reader.handleTool(params.tool,args);
          await context.reader.validateCall(params);
          if(this.snapshotReadContexts?.get(params.threadId)!==context || !this.canUseTurnTool(params,params.tool,"project"))throw userError("snapshot_turn_unavailable","Чтение недоступно для этого хода.","Snapshot read is unavailable for this turn.");
          return result;
        }).then(result=>reply(true,JSON.stringify(result))).catch(error=>reply(false,String(error?.code||error?.message||error))).catch(()=>{});
        return true;
      }
      if (!context || !this.canUseTurnTool(params, params.tool, "project")) return respond(false, "Snapshot read is unavailable for this turn.");
      const capability = params.turnId ? this.turnCapabilities?.get(params.turnId) : this.pendingTurnCapabilities?.get(params.threadId);
      if (capability?.taskId !== context.taskId) return respond(false, "Snapshot belongs to another task.");
      Promise.resolve().then(() => context.reader.handleTool(params.tool, args)).then(result => respond(true, JSON.stringify(result))).catch(error => respond(false, String(error?.code || error?.message || error)));
      return true;
    }
    if (String(params.tool || "").startsWith("content_")) {
      const context=this.contentDiscoveryContexts?.get(params.threadId);
      if(!context)return respond(false,"Content discovery is unavailable for this turn.");
      const rpc=this.connectionService.getRpc();
      const reply=(success,text)=>{rpc.respond(request.id,{contentItems:[{type:"inputText",text}],success});return true;};
      Promise.resolve().then(async()=>{
        // Exact native guard precedes pending-capability promotion. A stale
        // Content call cannot adopt the capability of the next invocation.
        await context.tools.validateCall(params);
        if(this.contentDiscoveryContexts?.get(params.threadId)!==context||!this.canUseTurnTool(params,params.tool,"project"))throw userError("content_turn_unavailable","Обнаружение недоступно для этого хода.","Content discovery is unavailable for this turn.");
        const capability=this.turnCapabilities?.get(params.turnId);
        if(capability?.taskId!==context.taskId)throw userError("content_task_mismatch","Материал принадлежит другой задаче.","Content finding belongs to another task.");
        const result=await context.tools.handleTool(params.tool,args,params);
        await context.tools.validateCall(params);
        if(this.contentDiscoveryContexts?.get(params.threadId)!==context||!this.canUseTurnTool(params,params.tool,"project"))throw userError("content_turn_unavailable","Обнаружение недоступно для этого хода.","Content discovery is unavailable for this turn.");
        return result;
      }).then(result=>reply(true,JSON.stringify(result))).catch(error=>reply(false,String(error?.code||error?.message||error))).catch(()=>{});
      return true;
    }
    if (String(params.tool || "").startsWith("ui_design_")) {
      const context = this.uiDesignContexts?.get(params.threadId);
      if (!context || !this.canUseTurnTool(params, params.tool, "project")) return respond(false, "UI-дизайн недоступен для этого хода.");
      const capability = params.turnId ? this.turnCapabilities?.get(params.turnId) : this.pendingTurnCapabilities?.get(params.threadId);
      if (capability?.taskId !== context.taskId) return respond(false, "UI-дизайн принадлежит другой задаче.");
      Promise.resolve().then(() => context.handleTool(params.tool, args)).then(result => respond(true, JSON.stringify(result))).catch(error => respond(false, String(error?.message || error)));
      return true;
    }
    const lifecycleKinds = {
      start_implementation: "start",
      continue_implementation: "continue",
      restart_implementation: "restart"
    };
    if (lifecycleKinds[params.tool]) {
      const valid = Object.keys(args).length === 0 && this.canUseTurnTool(params, params.tool, "ordinary");
      if (valid) {
        if (!this.lifecycleSignals) this.lifecycleSignals = this.implementationStarts || new Map();
        this.lifecycleSignals.set(params.threadId, {kind: lifecycleKinds[params.tool], threadId: params.threadId, turnId: params.turnId || null, callId: params.callId || null, at: new Date().toISOString()});
      }
      const accepted = {
        start: "Запуск новой задачи принят. Заверши текущий ответ; Canvas начнёт управляемый рабочий поток.",
        continue: "Продолжение текущей задачи принято. Заверши текущий ответ; Canvas продолжит её с сохранённого места.",
        restart: "Перезапуск текущей задачи принят. Заверши текущий ответ; Canvas начнёт новый проход этой задачи."
      };
      return respond(valid, valid ? accepted[lifecycleKinds[params.tool]] : "Tool unavailable for this turn.");
    }
    if (params.tool === "register_output_document") {
      const documentPath = String(args.path || "").trim();
      const valid = Boolean(this.canUseTurnTool(params, params.tool, "ordinary") && path.isAbsolute(documentPath));
      if (valid) {
        const documents = this.registeredOutputDocuments.get(params.threadId) || [];
        const resolved = path.resolve(documentPath);
        if (!documents.some(item => item.path.toLowerCase() === resolved.toLowerCase())) documents.push({path: resolved});
        this.registeredOutputDocuments.set(params.threadId, documents);
      }
      return respond(valid, valid ? "Документ зарегистрирован как явно указанный результат текущей задачи." : "Tool unavailable for this turn.");
    }
    if (params.tool === "publish_workflow_plan") {
      const markdown=String(args.markdown||"").trim(),planJson=String(args.planJson||"").trim();
      let structuredPlan=args.plan&&typeof args.plan==="object"&&!Array.isArray(args.plan)?args.plan:null;
      if(planJson){
        try{const parsed=JSON.parse(planJson);structuredPlan=parsed&&typeof parsed==="object"&&!Array.isArray(parsed)?parsed:null;}
        catch(error){return respond(false,`Structured plan JSON is invalid: ${String(error?.message||error)}`);}
      }
      const permitted=this.canUseTurnTool(params,params.tool,"analysis");
      const capability=params.turnId?this.turnCapabilities?.get(params.turnId):this.pendingTurnCapabilities?.get(params.threadId);
      const target=capability?.workflowPlanPath||null;
      const hasMarkdown=markdown.length>=32&&markdown.length<=1000000,hasStructured=Boolean(structuredPlan);
      const valid=Boolean(permitted&&target&&hasMarkdown!==hasStructured&&!(planJson&&args.plan));
      if(!valid)return respond(false,"Workflow plan publication is unavailable for this turn.");
      (this.workflowPlan||(this.workflowPlan=new WorkflowPlan())).publish(target,{structuredPlan,markdown})
        .then(()=>respond(true,"План структурно проверен и атомарно опубликован Canvas. Перечитай его и заверши ход одним статусом."))
        .catch(error=>respond(false,String(error?.message||error)));
      return true;
    }
    if (params.tool === "complete_step_check") {
      const result = String(args.result || "").trim().toLowerCase();
      const runtime = params.threadId ? this.runtimes.get(params.threadId) : null;
      const alreadyAccepted = Boolean(params.turnId && this.stepCheckResults.has(params.turnId));
      const valid = Boolean(
        !alreadyAccepted &&
        this.canUseTurnTool(params, params.tool, "step-check") &&
        runtime?.activeTurnId === params.turnId &&
        ["continue", "repeat", "blocked"].includes(result)
      );
      if (valid) this.stepCheckResults.set(params.turnId, result);
      return respond(valid, valid
        ? `Результат проверки шага принят: ${result}. Заверши ход без повторного вызова.`
        : alreadyAccepted ? "Результат этого проверяющего хода уже принят; повторный вызов отклонён." : "Tool unavailable for this turn.");
    }
    if (params.tool === "capture_project_screenshot") {
      const authorized = Boolean(this.projectHtmlCapture && this.canUseCanvasTool(params, params.tool));
      const capability = params.turnId ? this.turnCapabilities?.get(params.turnId) : this.pendingTurnCapabilities?.get(params.threadId);
      const valid = Boolean(authorized && capability?.projectRoot);
      if (!valid) return respond(false, "Project screenshot is unavailable for this turn.");
      Promise.resolve(this.projectHtmlCapture({
        projectRoot: capability.projectRoot,
        ...(capability.screenshotEvidenceRoot ? {evidenceRoot: capability.screenshotEvidenceRoot} : {}),
        htmlPath: args.htmlPath,
        outputPath: args.outputPath,
        width: args.width,
        height: args.height,
        ...(args.inspectionScript!==undefined?{inspectionScript:args.inspectionScript}: {})
      })).then(value => {
        this.logEvent({level:"work",category:"smart-memory",action:"project-screenshot-created",message:"Умная память создала снимок HTML внутри прикреплённого проекта.",projectRoot:capability.projectRoot,data:{taskId:capability.taskId,runId:capability.runId,turnId:params.turnId||null,...value}});
        respond(true, JSON.stringify(value, null, 2));
      }).catch(error => {
        this.logEvent({level:"warn",category:"smart-memory",action:"project-screenshot-rejected",message:"Умная память не создала снимок проекта.",projectRoot:capability.projectRoot,data:{taskId:capability.taskId,runId:capability.runId,turnId:params.turnId||null,error:String(error?.message||error)}});
        respond(false, String(error?.message || error));
      });
      return true;
    }
    if (params.tool === "read_implementation_document") {
      const runtime = params.threadId ? this.runtimes.get(params.threadId) : null;
      const context = normalizeImplementationContext(runtime?.implementationContext);
      const document = context?.documents.find(item => item.relativePath === String(args.relativePath || "").replace(/\\/g, "/"));
      const valid = Boolean(context && document && this.canUseCanvasTool(params, params.tool));
      if (!valid) return respond(false, "Implementation document is unavailable for this turn.");
      const offset = Math.max(0, Number(args.offset) || 0);
      const maxBytes = Math.max(1, Math.min(65536, Number(args.maxBytes) || 65536));
      fs.readFile(document.openPath).then(buffer => {
        const hash = `sha256:${crypto.createHash("sha256").update(buffer).digest("hex")}`;
        if (document.contentHash && hash !== document.contentHash) throw new Error("Implementation document hash mismatch.");
        const start = Math.min(offset, buffer.length), end = Math.min(buffer.length, start + maxBytes);
        return respond(true, JSON.stringify({packageId:context.packageId,relativePath:document.relativePath,offset:start,nextOffset:end,eof:end>=buffer.length,content:buffer.subarray(start,end).toString("utf8")}, null, 2));
      }).catch(error => respond(false, String(error?.message || error)));
      return true;
    }
    if (params.tool === "read_idea_material") {
      const reader = this.ideaMaterialReaders?.get(params.threadId);
      const valid = Boolean(typeof reader === "function" && this.canUseTurnTool(params, params.tool, "idea-architect"));
      if (!valid) return respond(false, "Idea material is unavailable for this turn.");
      Promise.resolve(reader(args)).then(value => respond(true, JSON.stringify(value, null, 2))).catch(error => respond(false, String(error?.message || error)));
      return true;
    }
    if (params.tool === "open_idea_archive") {
      const opener = this.ideaArchiveOpeners?.get(params.threadId);
      const valid = Boolean(typeof opener === "function" && Object.keys(args).length === 1 && typeof args.materialId === "string" && this.canUseTurnTool(params, params.tool, "idea-architect"));
      if (!valid) return respond(false, "Idea archive is unavailable for this turn.");
      Promise.resolve(opener(args)).then(value => respond(true, JSON.stringify(value, null, 2))).catch(error => respond(false, String(error?.message || error)));
      return true;
    }
    const canvasOperations={
      list_canvas_entities:"listEntities",
      read_canvas_entity:"readEntity",
      read_canvas_document:"readDocument",
      write_canvas_document:"writeDocument",
      create_canvas_entity:"createEntity",
      update_canvas_entity:"updateEntity",
      delete_canvas_entity:"deleteEntity",
      set_canvas_membership:"setMembership",
      put_canvas_connection:"putConnection"
    };
    if(canvasOperations[params.tool]){
      const valid=Boolean(this.canvasDocumentAccessService&&this.canUseCanvasTool(params,params.tool)&&this.canvasDocumentAccessService.hasGrant(params.threadId));
      if(!valid)return respond(false,"Canvas tool is unavailable for this turn.");
      const operation=this.canvasDocumentAccessService[canvasOperations[params.tool]](params.threadId,args);
      operation.then(value=>respond(true,JSON.stringify(value,null,2))).catch(error=>respond(false,error?.toEnvelope?JSON.stringify(error.toEnvelope()):String(error?.message||error)));
      return true;
    }
    return false;
  }
  peekLifecycleSignal(threadId) {
    const value = (this.lifecycleSignals || this.implementationStarts || new Map()).get(threadId) || null;
    return value ? {...value} : null;
  }
  acknowledgeLifecycleSignal(threadId, callId = null) {
    const signals = this.lifecycleSignals || this.implementationStarts || new Map();
    const value = signals.get(threadId) || null;
    if (!value || (callId && value.callId && callId !== value.callId)) return false;
    signals.delete(threadId);
    return true;
  }
  consumeImplementationStart(threadId) {
    const value = this.peekLifecycleSignal(threadId);
    if (value) this.acknowledgeLifecycleSignal(threadId, value.callId);
    return value;
  }
  consumeOutputDocuments(threadId) {
    const value = this.registeredOutputDocuments.get(threadId) || [];
    this.registeredOutputDocuments.delete(threadId);
    return value.map(item => ({...item}));
  }
  peekOutputDocuments(threadId) {
    return (this.registeredOutputDocuments.get(threadId) || []).map(item => ({...item}));
  }
  acknowledgeOutputDocuments(threadId) {
    this.registeredOutputDocuments.delete(threadId);
  }
  consumeStepCheckResult(turnId) {
    const value = this.stepCheckResults.get(turnId) || null;
    if (value) this.stepCheckResults.delete(turnId);
    return value;
  }
  resolveWorkflowModel(modelId, catalog) {
    const requested=String(modelId||"");
    if(!requested.startsWith("tier:"))return requested?this.exactConfiguredModel(requested):catalog.selectedModelId?this.exactConfiguredModel(catalog.selectedModelId):this.modelCatalogService.resolveModel(null);
    const tier=requested.slice(5),models=catalog.models||[];
    const match=pattern=>models.find(model=>pattern.test(`${model.id} ${model.displayName||""}`));
    if(tier==="low")return match(/luna/i)||match(/mini|nano|spark|fast/i)||this.modelCatalogService.resolveModel(catalog.selectedModelId);
    if(tier==="high")return match(/sol/i)||match(/max|pro|advanced/i)||[...models].reverse().find(model=>!/(mini|nano|spark)/i.test(model.id))||this.modelCatalogService.resolveModel(catalog.selectedModelId);
    return match(/terra/i)||models.find(model=>model.isDefault)||match(/standard/i)||this.modelCatalogService.resolveModel(catalog.selectedModelId);
  }
  exactConfiguredModel(modelId){
    if(typeof this.modelCatalogService.exactModel==="function")return this.modelCatalogService.exactModel(modelId);
    const models=this.modelCatalogService.getState?.().models;
    return Array.isArray(models)?models.find(model=>model.id===modelId)||null:this.modelCatalogService.resolveModel?.(modelId)||null;
  }
  selectedCatalogModel(catalog){
    const model=catalog.models?.find(item=>item.id===catalog.selectedModelId)||null;
    if(catalog.selectedModelId&&!model)throw userError("configured_model_unavailable","Выбранная модель сейчас недоступна.",`Selected model ${catalog.selectedModelId} is missing from the model catalog.`);
    return model;
  }
  getAccessMode() { return this.sessionAccessMode || this.settingsService.getSettings().accessMode; }
  getSessionAccessGrant(projectRoot=null){if(this.sessionAccessMode!=="fullAccess"||!this.sessionAccessGeneration)return null;const root=path.resolve(projectRoot||this.projectContextService.getContext().currentProjectDirectory||"");return {kind:"session",providerSessionGeneration:this.sessionAccessGeneration,scopeHash:crypto.createHash("sha256").update(`${root}\0fullAccess`).digest("hex"),accessMode:"fullAccess"};}
  canvasToolHints(value){
    const active=normalizeActiveCanvasContext(value),selection=effectiveSelection(active);
    return {hasSelection:Boolean(selection.selectedCapsuleIds.length||selection.selectedGroupIds.length),hasDocuments:Boolean(active.capsules.some(item=>item.documentCount>0)||active.refs.some(item=>item.documentCount>0))};
  }
  canvasToolsForAccess(accessMode=this.getAccessMode(),{hasSelection=false,hasDocuments=false}={},projectRootOverride=null){
    const projectRoot=projectRootOverride||this.projectContextService?.getContext?.().currentProjectDirectory||null;
    if(!projectRoot)return [];
    if(accessMode==="none")return hasSelection?(hasDocuments?CANVAS_SELECTED_DOCUMENT_TOOLS:CANVAS_SELECTED_ENTITY_TOOLS):[];
    return accessMode==="readOnly"||accessMode==="workflowArtifactWrite"?CANVAS_READ_TOOLS:CANVAS_DOCUMENT_TOOLS;
  }
  ordinaryCanvasTools(projectRootOverride=null){return (projectRootOverride||this.projectContextService?.getContext?.().currentProjectDirectory)?CANVAS_DOCUMENT_TOOLS:[];}
  getDirectSettingsSnapshot() { return {settings: this.settingsService.getSettings(), sessionAccessMode: this.sessionAccessMode,sessionAccessGeneration:this.sessionAccessGeneration}; }
  ordinaryFutureSettingsReadonly(options = {}) {
    const value=this.settingsService.readReadonly(options);
    return {...value, selectedAccessMode:value.settings ? this.sessionAccessMode || value.settings.accessMode : null, sessionAccessSelected:this.sessionAccessMode==='fullAccess', effect:'future-ordinary-turn-preference-not-delivered-permission'};
  }
  async restoreDirectSettingsSnapshot(snapshot) {
    if (!snapshot?.settings) return this.publish();
    await this.settingsService.update(snapshot.settings);
    this.sessionAccessMode = snapshot.sessionAccessMode || null;this.sessionAccessGeneration=snapshot.sessionAccessGeneration||null;
    return this.publish();
  }
  async waitForProjectContext() {
    // Project activation can emit more than one change while the renderer is
    // still starting. Drain the latest restore too, not only the promise that
    // happened to be current when this method was entered.
    while (true) {
      const pending = this.projectRestorePromise;
      await pending;
      if (pending === this.projectRestorePromise) return;
    }
  }
  setConversationOwnerProvider(provider){this.conversationOwnerProvider=typeof provider==="function"?provider:null;}
  async reconcileConversationOwners(projectPath){
    if(!projectPath||!this.conversationOwnerProvider||typeof this.registry?.claimThreadOwner!=="function")return [];
    const records=await this.conversationOwnerProvider(projectPath);
    for(const record of records||[]){
      const threadId=String(record?.threadId||"").trim();if(!threadId)continue;
      await this.registry.claimThreadOwner(projectPath,threadId,record.owner,{allowReassign:Boolean(record.authoritative)});
    }
    return records||[];
  }
  managedConversationOwner(options={}){
    const kind=String(options.ownerKind||"smart-memory").trim();
    const owner={kind};
    // A run is an execution attempt, not the durable identity of its chat.
    // Keeping it out of the ownership key lets a task resume the same dialogue
    // after a restart without weakening isolation between different tasks.
    for(const key of ["ownerId","workspaceId","stage","technicalWorkspaceId","planId","taskId","sessionId","channel","operationId","role"]){const value=String(options[key]||"").trim();if(value)owner[key]=value;}
    if(!owner.ownerId)owner.ownerId=owner.taskId||owner.sessionId||owner.workspaceId||owner.operationId||null;
    return owner;
  }
  active() {
    if(!this.activeThreadId){this.retainedActiveRuntime=null;this.activeRuntimeGapThreadId=null;return this.draft;}
    const runtime=this.runtimes.get(this.activeThreadId);
    if(runtime){this.retainedActiveRuntime=runtime;this.activeRuntimeGapThreadId=null;return runtime;}
    if(this.retainedActiveRuntime?.threadId===this.activeThreadId){
      if(this.activeRuntimeGapThreadId!==this.activeThreadId){this.activeRuntimeGapThreadId=this.activeThreadId;this.logEvent?.({level:"warn",category:"codex",action:"active-chat-runtime-gap",message:"Сохранён последний подтверждённый runtime активного чата вместо пустого черновика.",projectRoot:this.retainedActiveRuntime.projectPath||null,data:{threadId:this.activeThreadId}});}
      return this.retainedActiveRuntime;
    }
    return this.draft;
  }
  registerIdeaArchitectOperationRuntime(runtime){
    const threadId=String(runtime?.threadId||"");
    if(!threadId)throw userError("idea_architect_operation_thread_missing","Служебный поток Idea Architect не создан.","Idea Architect operation runtime has no thread id.");
    if(threadId===this.activeThreadId||this.runtimes.has(threadId))throw userError("idea_architect_operation_thread_collision","Служебная операция не может использовать текущий чат. Повторите операцию — будет создан отдельный поток.",`Idea Architect operation thread collides with a visible chat: ${threadId}`);
    this.eventRouter.register(runtime);
    return runtime;
  }
  async hydrateImplementationContext(runtime) {
    if (!runtime?.threadId || runtime.implementationContext) return runtime?.implementationContext || null;
    runtime.implementationContext = normalizeImplementationContext(await this.registry?.implementationContext?.(runtime.projectPath, runtime.threadId));
    return runtime.implementationContext;
  }
  async hydrateObservedOperation(runtime){if(!runtime?.threadId||!runtime.projectPath||!this.operationService)return runtime?.operationId||null;const record=runtime.operationId?await this.operationService.store.get(runtime.projectPath,runtime.operationId).catch(()=>null):await this.operationService.latestConversationRecord(runtime.projectPath,runtime.threadId).catch(()=>null);runtime.operationId=record?.operationId||null;if(record?.unread)await this.operationService.event(runtime.projectPath,record.operationId,{type:"unread-changed",sourceEventId:`unread-clear:${record.attemptId}:${Date.now()}`,unread:false}).catch(()=>null);return runtime.operationId;}
  async persistImplementationContext(runtime) {
    if (!runtime?.threadId) return null;
    const context = normalizeImplementationContext(runtime.implementationContext);
    await this.registry?.setImplementationContext?.(runtime.projectPath, runtime.threadId, context);
    return context;
  }
  async resolvePendingImplementationContext(activeRuntime) {
    const direct=normalizeImplementationContext(activeRuntime?.implementationContext);
    if(direct||this.activeThreadId)return direct;
    const projectPath=this.projectContextService.getContext().currentProjectDirectory||null;
    const stored=normalizeImplementationContext(await this.registry?.pendingImplementationContext?.(projectPath));
    if(!stored||this.activeThreadId)return null;
    this.draft.implementationContext=stored;
    return stored;
  }
  async implementationContextForManagedMessage() {
    const active=this.active();
    if(active?.threadId)await this.hydrateImplementationContext(active);
    const direct=normalizeImplementationContext(active?.implementationContext);
    if(direct)return direct;
    const projectPath=this.projectContextService.getContext().currentProjectDirectory||null;
    return normalizeImplementationContext(await this.registry?.pendingImplementationContext?.(projectPath));
  }
  async completeManagedImplementationHandoff(value = null,{publish=true}={}) {
    const expectedPackageId=String(value?.packageId||"").trim();
    const projectPath=this.projectContextService.getContext().currentProjectDirectory||null;
    const pending=normalizeImplementationContext(await this.registry?.pendingImplementationContext?.(projectPath));
    if(expectedPackageId&&pending?.packageId&&pending.packageId!==expectedPackageId)return false;
    await this.registry?.setPendingImplementationContext?.(projectPath,null);
    const active=this.active?.()||null;
    if(active&&(!expectedPackageId||active.implementationContext?.packageId===expectedPackageId)){
      active.implementationContext=null;
      if(active.threadId)await this.registry?.setImplementationContext?.(active.projectPath||projectPath,active.threadId,null);
    }
    if(!expectedPackageId||this.draft?.implementationContext?.packageId===expectedPackageId)this.draft.implementationContext=null;
    if(publish)this.publish();
    return true;
  }
  isActiveBusy() { return runtimeHasActiveWork(this.active()); }
  phaseFor(runtime) { return runtimeHasActiveWork(runtime) ? "generating" : runtime.status === "error" ? "error" : "ready"; }
  queueControl(threadId, create = false, descriptor = null) {
    if (!threadId) return null;
    if (!this.ordinaryQueues) this.ordinaryQueues = new Map();
    if (!this.ordinaryQueues.has(threadId) && create) this.ordinaryQueues.set(threadId, {items:[], paused:false, pauseReason:null, draining:false, projectPath:this.projectContextService?.getContext?.().currentProjectDirectory || this.runtimes?.get(threadId)?.projectPath || null, ownerMode:descriptor?.ownerMode || "ordinary", target:descriptor?.target ? {...descriptor.target} : null});
    const control=this.ordinaryQueues.get(threadId) || null;
    if(control&&descriptor){
      control.ownerMode=descriptor.ownerMode || control.ownerMode || "ordinary";
      if(descriptor.target)control.target={...descriptor.target};
    }
    return control;
  }
  ideaArchitectQueueDescriptor(scope = this.ideaArchitectScope) {
    if (!scope?.workspaceId || !scope?.stage || scope.stage === "FOUNDATION") return null;
    const projectPath=this.projectContextService?.getContext?.().currentProjectDirectory || null;
    const target={workspaceId:String(scope.workspaceId),stage:String(scope.stage),technicalWorkspaceId:scope.technicalWorkspaceId ? String(scope.technicalWorkspaceId) : null,sessionKey:scope.sessionKey || null};
    const targetKey=`idea-architect:${this.queueProjectKey(projectPath)}:${target.workspaceId}:${target.stage}:${target.technicalWorkspaceId || "-"}`;
    return {targetKey,ownerMode:"idea-architect",target,projectPath};
  }
  ideaArchitectQueueMatches(control, scope = this.ideaArchitectScope) {
    const descriptor=this.ideaArchitectQueueDescriptor(scope);
    return Boolean(descriptor&&control?.ownerMode==="idea-architect"&&control?.target?.workspaceId===descriptor.target.workspaceId&&control?.target?.stage===descriptor.target.stage&&(control?.target?.technicalWorkspaceId || null)===(descriptor.target.technicalWorkspaceId || null));
  }
  ideaArchitectScopeIdentity(scope){return String(scope?.scopeSessionId||"");}
  ideaArchitectScopeTargetKey(scope){return [this.queueProjectKey(scope?.projectPath||null),String(scope?.workspaceId||""),String(scope?.stage||""),String(scope?.technicalWorkspaceId||"")].join("::");}
  ideaArchitectOperationScope(value={}){
    const source=value?.scope&&typeof value.scope==="object"?value.scope:value;
    const projectPath=source.projectPath||this.projectContextService?.getContext?.().currentProjectDirectory||null;
    return {projectPath,workspaceId:String(source.workspaceId||this.ideaArchitectScope?.workspaceId||""),stage:String(source.stage||this.ideaArchitectScope?.stage||""),technicalWorkspaceId:Object.prototype.hasOwnProperty.call(source,'technicalWorkspaceId')?source.technicalWorkspaceId||null:this.ideaArchitectScope?.technicalWorkspaceId||null,operationId:String(source.operationId||"")||null};
  }
  ideaArchitectOperationKey(value={}){
    const scope=this.ideaArchitectOperationScope(value);
    // One document-writing system operation per idea workspace. Different
    // workspaces and projects remain independent.
    return [this.queueProjectKey(scope.projectPath),scope.workspaceId||`operation:${scope.operationId||scope.stage||"legacy"}`].join("::");
  }
  ideaArchitectOperationRegistry(){
    if(this.ideaArchitectOperations instanceof Map)return this.ideaArchitectOperations;
    const registry=new Map(),legacy=Object.getOwnPropertyDescriptor(this,"ideaArchitectOperation")?.value||null;
    this.ideaArchitectOperations=registry;
    if(legacy){const scope=legacy.scope||this.ideaArchitectOperationScope(legacy);legacy.scope=scope;registry.set(this.ideaArchitectOperationKey(scope),legacy);}
    return registry;
  }
  ideaArchitectOperationForScope(scope=this.ideaArchitectScope){
    if(!scope?.workspaceId)return null;
    const active=this.ideaArchitectOperationRegistry().get(this.ideaArchitectOperationKey(scope));if(active)return active;
    const chain=this.ideaArchitectChainOwnerProvider?.(scope);if(!chain)return null;
    return {kind:"PLAN_CHAIN",stage:"PLAN",title:"Подготовка плана",scope,runtime:{threadId:chain.record?.checkpoint?.threadId||null,status:"running"},stream:null,latestActivity:null};
  }
  setIdeaArchitectChainOwnerProvider(provider){this.ideaArchitectChainOwnerProvider=typeof provider==="function"?provider:null;}
  ideaArchitectOperationByTarget(target={}){
    const requestedProject=target.projectPath?this.queueProjectKey(target.projectPath):null,workspaceId=String(target.workspaceId||""),operationId=String(target.operationId||"");
    for(const operation of this.ideaArchitectOperationRegistry().values()){
      const scope=operation.scope||{};
      if(requestedProject&&this.queueProjectKey(scope.projectPath)!==requestedProject)continue;
      if(workspaceId&&String(scope.workspaceId||"")!==workspaceId)continue;
      if(operationId&&String(scope.operationId||"")!==operationId)continue;
      return operation;
    }
    return null;
  }
  registerIdeaArchitectOperation(operation){const scope=this.ideaArchitectOperationScope(operation.scope||operation);operation.scope=scope;this.ideaArchitectOperationRegistry().set(this.ideaArchitectOperationKey(scope),operation);const legacy=Object.getOwnPropertyDescriptor(this,"ideaArchitectOperation");if(legacy&&Object.prototype.hasOwnProperty.call(legacy,"value"))this.ideaArchitectOperation=operation;return operation;}
  unregisterIdeaArchitectOperation(operation){if(!operation)return false;const registry=this.ideaArchitectOperationRegistry(),key=this.ideaArchitectOperationKey(operation.scope||operation);if(registry.get(key)!==operation)return false;registry.delete(key);const legacy=Object.getOwnPropertyDescriptor(this,"ideaArchitectOperation");if(legacy&&Object.prototype.hasOwnProperty.call(legacy,"value")&&legacy.value===operation)this.ideaArchitectOperation=null;return true;}
  isVisibleIdeaArchitectScope(scope){const identity=this.ideaArchitectScopeIdentity(scope);return Boolean(identity&&identity===this.ideaArchitectScopeIdentity(this.ideaArchitectScope));}
  rememberDetachedIdeaArchitectScope(scope,patch={}){
    const identity=this.ideaArchitectScopeIdentity(scope);
    if(!identity)return null;
    if(!this.detachedIdeaArchitectScopes)this.detachedIdeaArchitectScopes=new Map();
    const next={...scope,...patch,detachedAt:scope.detachedAt||new Date().toISOString()};
    this.detachedIdeaArchitectScopes.set(identity,next);
    return next;
  }
  updateIdeaArchitectScopeRecord(scope,patch={}){
    const identity=this.ideaArchitectScopeIdentity(scope);
    if(!identity)return null;
    if(this.isVisibleIdeaArchitectScope(scope)){
      this.ideaArchitectScope={...this.ideaArchitectScope,...patch};
      return this.ideaArchitectScope;
    }
    const detached=this.detachedIdeaArchitectScopes.get(identity)||scope;
    return this.rememberDetachedIdeaArchitectScope(detached,patch);
  }
  restoreIdeaArchitectReturnTarget(returning){
    const context=this.projectContextService.getContext(),currentProject=context.currentProjectDirectory||null,returnRuntime=returning.returnThreadId?this.runtimes.get(returning.returnThreadId):null,sameProject=Boolean(returnRuntime&&(!currentProject||!returnRuntime.projectPath||path.resolve(returnRuntime.projectPath)===path.resolve(currentProject)));
    if(sameProject)this.activeThreadId=returning.returnThreadId;
    else{
      this.activeThreadId=null;
      const returnDraftMatches=Boolean(returning.returnDraft&&(!currentProject||!returning.returnDraft.projectPath||path.resolve(returning.returnDraft.projectPath)===path.resolve(currentProject)));
      this.draft=returnDraftMatches?returning.returnDraft:draft();
      this.draft.projectPath=this.draft.projectPath||context.currentProjectDirectory||returning.projectPath||null;
      this.draft.workingRoot=this.draft.workingRoot||context.workingRoot||this.draft.projectPath;
    }
  }
  detachIdeaArchitectForProjectSwitch(projectPath){
    const scope=this.ideaArchitectScope;
    if(!scope?.projectPath||!projectPath||path.resolve(scope.projectPath)===path.resolve(projectPath))return false;
    this.rememberDetachedIdeaArchitectScope(scope,{threadId:scope.threadId||this.active()?.threadId||null,detachedReason:"project-switch"});
    this.ideaArchitectScope=null;
    this.pendingIdeaArchitectRestoreAfterConnection=false;
    this.activeThreadId=null;
    this.draft=draft();
    this.draft.projectPath=projectPath;
    const context=this.projectContextService.getContext();
    this.draft.workingRoot=context.workingRoot||projectPath;
    return true;
  }
  normalizeConversationTarget(value = null) {
    if(!value||typeof value!=="object")return null;
    const kind=String(value.kind||"").trim();
    if(kind==="idea-architect")return {kind,workspaceId:String(value.workspaceId||""),stage:String(value.stage||""),technicalWorkspaceId:value.technicalWorkspaceId?String(value.technicalWorkspaceId):null,threadId:value.threadId?String(value.threadId):null};
    if(kind==="ordinary")return {kind,threadId:value.threadId?String(value.threadId):null};
    if(kind==="managed-task")return {kind,taskId:value.taskId?String(value.taskId):null,runId:value.runId?String(value.runId):null,dialogContextId:value.dialogContextId?String(value.dialogContextId):null};
    return null;
  }
  assertConversationTarget(value, {queueId = null} = {}) {
    const target=this.normalizeConversationTarget(value);
    if(!target)throw userError("conversation_target_missing","Открытый разговор изменился. Повторите действие в нужном чате.","A valid conversation target is required.");
    if(target.kind==="managed-task")throw userError("conversation_target_mismatch","Это действие относится к чату, а не к управляемой задаче.","A managed task target cannot mutate the active chat runtime.");
    const active=this.active();
    if(target.kind==="idea-architect"){
      const descriptor=this.ideaArchitectQueueDescriptor();
      const matches=Boolean(descriptor&&target.workspaceId===descriptor.target.workspaceId&&target.stage===descriptor.target.stage&&(target.technicalWorkspaceId||null)===(descriptor.target.technicalWorkspaceId||null));
      if(!matches||(target.threadId&&target.threadId!==String(active?.threadId||"")))throw userError("conversation_target_changed","Проработка или её этап изменились. Повторите действие в открытой проработке.","The Idea Architect target is no longer active.");
      if(queueId){const found=this.findQueuedMessage(queueId);if(!found||!this.ideaArchitectQueueMatches(found.control))throw userError("conversation_target_changed","Сообщение принадлежит другой проработке или этапу.","The queued message belongs to another Idea Architect target.");}
      return target;
    }
    if(this.ideaArchitectScope)throw userError("conversation_target_changed","Сейчас открыта проработка идеи. Обычный чат не изменён.","The ordinary chat is not the visible conversation.");
    if(target.threadId&&target.threadId!==String(active?.threadId||""))throw userError("conversation_target_changed","Открыт другой чат. Повторите действие в нужном разговоре.","The ordinary chat target is no longer active.");
    if(queueId){const found=this.findQueuedMessage(queueId);if(!found||found.control?.ownerMode==="idea-architect"||(target.threadId&&String(found.threadId)!==target.threadId))throw userError("conversation_target_changed","Сообщение принадлежит другому чату.","The queued message belongs to another ordinary chat.");}
    return target;
  }
  activeQueueTarget() {
    const ideaTarget=this.ideaArchitectQueueDescriptor()?.targetKey || null;
    if(ideaTarget)return ideaTarget;
    if (this.activeThreadId) return this.activeThreadId;
    const draftKey = this.ordinarySubmissionKey(this.draft);
    return this.ordinarySubmissionGates?.has?.(draftKey) || this.ordinaryQueues?.has?.(draftKey) ? draftKey : null;
  }
  recoverOrphanedQueueDeliveries() {
    if (!this.ordinaryQueues) return;
    const repairs=[];
    for (const [threadId, control] of this.ordinaryQueues) {
      if (!control) continue;
      const runtime=control.ownerMode === "idea-architect"&&this.ideaArchitectQueueMatches(control) ? this.active() : this.runtimes.get(threadId);
      const staleDrain = Boolean(control.draining && control.drainingAt && Date.now() - control.drainingAt >= ORDINARY_QUEUE_DRAIN_LEASE_MS);
      if (control.draining && !staleDrain) continue;
      // The stream can become terminal a few microtasks before sendMessage()
      // resolves back to the queue drain. That is still an owned delivery, not
      // an orphan. Reclaiming it here would dispatch the same messageId twice
      // after its attachment owner has already been cleared.
      if (control.inFlight) continue;
      // A completed response may briefly leave a stream object while its
      // durable bookkeeping is flushed. Never take ownership away from that
      // phase; only recover when there is no live stream at all.
      if (runtimeHasActiveWork(runtime) || runtime?.stream) continue;
      const item=control.items.find(candidate=>candidate?.delivering);
      if (!item) continue;
      control.drainToken=null;
      control.draining=false;
      control.drainingAt=null;
      if (control.drainWatchdog) { clearTimeout(control.drainWatchdog); control.drainWatchdog=null; }
      item.delivering=false;
      item.deliveryState="queued";
      item.deliveryError="Предыдущая попытка доставки была прервана. Сообщение возвращено в очередь.";
      if (control.inFlight && !runtime?.stream) this.connectionService?.stop?.().catch?.(()=>{});
      repairs.push({threadId,projectPath:control.projectPath,pendingDispatch:control.inFlight});
    }
    for (const repair of repairs) {
      this.persistOrdinaryQueues(repair.projectPath).catch(()=>{});
      const resume=()=>setImmediate(()=>this.scheduleQueueTarget(repair.threadId));
      if (repair.pendingDispatch?.finally) repair.pendingDispatch.finally(resume).catch(()=>{});
      else resume();
    }
  }
  publicQueuedMessage(item) {
    const canvasContext = item?.payload?.canvasContext || null;
    const capsuleCount = Array.isArray(canvasContext?.selectedCapsuleIds) ? canvasContext.selectedCapsuleIds.length : 0;
    const groupCount = Array.isArray(canvasContext?.groups) ? canvasContext.groups.length : 0;
    const liveAttachments = item?.id ? this.attachmentService?.list?.(item.id) : null;
    const attachments = Array.isArray(liveAttachments) ? liveAttachments : (Array.isArray(item?.attachments) ? item.attachments.map(file => ({...file})) : []);
    const images = attachments.filter(file => file?.kind === "image");
    const imageOnly = images.length === attachments.length;
    const catalog = this.modelCatalogService?.getState?.() || {models:[],selectedModelId:null};
    const runtime = this.runtimes?.get?.(this.activeThreadId) || null;
    const modelId = runtime?.activeModelId || catalog.selectedModelId;
    const model = (catalog.models || []).find(candidate => candidate.id === modelId) || null;
    const imageInputAllowed = !images.length || !model || model.inputModalities?.includes("image");
    return {
      id:item.id,
      ownerMode:item.ownerMode || "ordinary",
      messageId:item.messageId || `outbox_${item.id}`,
      clientRequestId:item.clientRequestId || null,
      text:item.payload.text || "",
      createdAt:item.createdAt,
      attachments,
      capsuleCount,
      groupCount,
      hasReply:Boolean(item.payload.replyTo),
      editing:Boolean(item.editing),
      delivering:Boolean(item.delivering),
      deliveryState:item.deliveryState || (item.delivering ? "dispatching" : "queued"),
      deliveryError:item.deliveryError || null,
      submittedAtRevision:item.payload?.submittedAtRevision ?? null,
      dispatchHeld:Boolean(item.dispatchHold),
      canSteer:Boolean(!item.dispatchHold&&!item.delivering&&(String(item.payload.text || "").trim()||images.length)&&imageOnly&&imageInputAllowed&&!capsuleCount&&!groupCount)
    };
  }
  projectOrdinaryOutboxMessages(messages, threadId = this.activeThreadId) {
    const projected = [], messagePositions = new Map();
    for (const source of messages) {
      const message={...source,attachments:source.attachments?.map(item=>({...item}))},messageId=String(message?.id||"");
      if(messageId&&messagePositions.has(messageId)){const position=messagePositions.get(messageId);projected[position]={...projected[position],...message};continue;}
      if(messageId)messagePositions.set(messageId,projected.length);
      projected.push(message);
    }
    const knownIds = new Set(projected.map(message => String(message?.id || "")));
    const control = this.queueControl(threadId);
    for (const item of control?.items || []) {
      const queued = this.publicQueuedMessage(item);
      if (!knownIds.has(String(queued.messageId))) continue;
      const existingIndex = projected.findIndex(message => String(message?.id || "") === String(queued.messageId));
      if (existingIndex >= 0) projected[existingIndex] = {...projected[existingIndex], outboxQueueId:queued.id, outboxState:queued.deliveryState, outboxError:queued.deliveryError, failed:queued.deliveryState === "failed"};
    }
    return projected;
  }
  async executionOutboxReadonly(context,{signal,maxBytes=4*1024*1024,maxQueues=1000,maxItems=10000,includeOriginalHashes=false,messageIds=null,messageScope=null,maxMessageBytes=64*1024,messagePreviewBytes=8192,messageTextPage=null}={}){
    const fail=(message,code)=>{throw Object.assign(new Error(message),{code});};signal?.throwIfAborted();
    if(typeof context?.sourceRoot!=='string'||!path.isAbsolute(context.sourceRoot))fail('Native outbox requires its captured project root.','TARGET_MISMATCH');
    if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>4*1024*1024||!Number.isSafeInteger(maxQueues)||maxQueues<1||maxQueues>1000||!Number.isSafeInteger(maxItems)||maxItems<1||maxItems>10000)fail('Invalid native outbox observation budget.','CENTER_READ_LIMIT');
    const validMessageId=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=4096&&!/[\r\n\0]/u.test(value),withMessages=messageIds!==null;
    if(withMessages&&(!Array.isArray(messageIds)||messageIds.length>100||messageIds.some(id=>!validMessageId(id))||new Set(messageIds).size!==messageIds.length||!messageScope||Object.keys(messageScope).length!==2||!['ordinary','idea-architect'].includes(messageScope.ownerMode)||!validMessageId(messageScope.ownerId)||!Number.isSafeInteger(maxMessageBytes)||maxMessageBytes<1||maxMessageBytes>256*1024||!Number.isSafeInteger(messagePreviewBytes)||messagePreviewBytes<1||messagePreviewBytes>8192))fail('Exact bounded message preview selection is required.','CENTER_READ_LIMIT');
    // Freeze the selected native owner and IDs before any cold-store await.
    // Default inventory/control callers retain their metadata-only projection.
    if(messageTextPage!==null&&(!withMessages||messageIds.length!==1||!messageTextPage||Object.keys(messageTextPage).length!==2||messageTextPage.messageId!==messageIds[0]||!Number.isSafeInteger(messageTextPage.offset)||messageTextPage.offset<0))fail('Exact single native message text page is required.','CENTER_READ_LIMIT');
    const textPage=messageTextPage===null?null:{messageId:messageTextPage.messageId,offset:messageTextPage.offset},wanted=new Set(withMessages?messageIds:[]),messageOwner=withMessages?{ownerMode:messageScope.ownerMode,ownerId:messageScope.ownerId}:null,previewItems=new Map();
    const sourceRoot=path.resolve(context.sourceRoot),projectKey=this.queueProjectKey(sourceRoot),live=this.loadedQueueProjects?.has(projectKey)===true,queues=[];let bytes=0,count=0;
    const targetIds=new Set(),itemIds=new Set(),validId=value=>typeof value==='string'&&value.trim()===value&&value.length>0&&value.length<=4096&&!/[\r\n\0]/u.test(value);
    const append=(key,control)=>{
      if(includeOriginalHashes&&control?.ownerMode!=='idea-architect'&&control?.threadId!==undefined&&control.threadId!==null&&control.threadId!==key)fail('Original native outbox owner changed.','TARGET_MISMATCH');
      if(!validId(key)||targetIds.has(key)||!control||!Array.isArray(control.items)||control.ownerMode!==undefined&&!['ordinary','idea-architect'].includes(control.ownerMode))fail('Native outbox ownership is ambiguous.','RECONCILE_REQUIRED');targetIds.add(key);
      if(queues.length>=maxQueues)fail('Native outbox queue limit exceeded.','CENTER_READ_LIMIT');
      const items=[];
      for(const item of control.items){if(!item||!validId(item.id)||itemIds.has(item.id)||item.dispatchAttempt!==undefined&&(!Number.isSafeInteger(item.dispatchAttempt)||item.dispatchAttempt<0))fail('Native outbox message identity or attempt is ambiguous.','RECONCILE_REQUIRED');itemIds.add(item.id);if(++count>maxItems)fail('Native outbox item limit exceeded.','CENTER_READ_LIMIT');const entry={...(includeOriginalHashes?{contentHash:require('./ordinary-queue-store').outboxItemHash(item)}:{}),id:item.id,messageId:item.messageId??null,createdAt:item.createdAt??null,dispatchAttempt:item.dispatchAttempt??null,deliveryState:item.deliveryState??null,recoveryState:item.recoveryState??null,dispatchHold:item.dispatchHold??null,editing:live&&item.editing===true,delivering:live&&item.delivering===true,steeredWith:Boolean(item.steeredWith)};items.push(entry);
        if(wanted.has(item.id)){const mode=control.ownerMode==='idea-architect'?'idea-architect':'ordinary',owns=messageOwner.ownerMode===mode&&(mode==='ordinary'?key===messageOwner.ownerId&&!control.target:control.target?.workspaceId===messageOwner.ownerId);if(!owns)fail('Native message preview belongs to another conversation or workspace.','TARGET_MISMATCH');previewItems.set(item.id,{item,entry});}
      }
      const value={queueRevision:outboxQueueRevision(control,key),targetKey:key,ownerMode:control.ownerMode==='idea-architect'?'idea-architect':'ordinary',target:control.target?structuredClone(control.target):null,paused:control.paused===true,pauseReason:control.pauseReason??null,draining:live&&control.draining===true,items};bytes+=Buffer.byteLength(JSON.stringify(value));if(bytes>maxBytes)fail('Native outbox observation byte limit exceeded.','CENTER_READ_LIMIT');queues.push(value);
    };
    let sourceRevision=null,coverage,basisRevision=this.ordinaryQueueRevisions?.get(projectKey)??null;
    if(live){let scanned=0;for(const [key,control]of this.ordinaryQueues||[]){signal?.throwIfAborted();if(++scanned>10000)fail('Native live outbox scan limit exceeded.','CENTER_READ_LIMIT');if(this.queueProjectKey(control.projectPath)===projectKey)append(key,control);}sourceRevision='sha256:'+crypto.createHash('sha256').update(JSON.stringify(queues)).digest('hex');coverage={complete:true,live:true,savedOnly:false};}
    else{
      if(typeof this.ordinaryQueueStore?.readReadonly!=='function')fail('Native saved outbox observation is unavailable.','CENTER_DETAIL_UNAVAILABLE');
      const saved=await this.ordinaryQueueStore.readReadonly(sourceRoot,{signal,maxBytes,maxQueues,maxItems});signal?.throwIfAborted();if(this.loadedQueueProjects?.has(projectKey))fail('Native outbox became live during saved observation.','CENTER_READ_CHANGED');for(const control of saved.queues)append(control.targetKey??control.threadId,control);sourceRevision=saved.sourceRevision;basisRevision=saved.revision??null;coverage={...saved.coverage,live:false,savedOnly:true};
    }
    let messageCoverage;
    if(withMessages){
      let previewBytes=0,complete=previewItems.size===wanted.size;
      for(const {item,entry}of previewItems.values()){
        signal?.throwIfAborted();const text=item.payload?.text,attachmentCount=Array.isArray(item.attachmentRecords)?item.attachmentRecords.length:Array.isArray(item.attachments)?item.attachments.length:null,extra={source:'native-queued-message',attachmentCount,hasCanvasContext:Boolean(item.payload?.canvasContext)};
        if(typeof text!=='string'||text.length&&previewBytes>=maxMessageBytes){entry.messagePreview={...extra,available:false,text:null,truncated:typeof text==='string',byteLength:0,fullByteLength:null,reason:typeof text==='string'?'MESSAGE_PREVIEW_BUDGET':'MESSAGE_TEXT_NOT_RECORDED'};complete=false;continue;}
        const offset=textPage?.offset??0;if(textPage&&(offset>text.length||offset===text.length&&text.length>0||offset>0&&/[\uD800-\uDBFF]/u.test(text[offset-1])&&/[\uDC00-\uDFFF]/u.test(text[offset])))fail('Native text cursor is outside a character boundary.','CENTER_READ_CHANGED');
        const bound=Math.min(messagePreviewBytes,maxMessageBytes-previewBytes);let prefix=text.slice(offset,offset+bound);if(offset+prefix.length<text.length&&/[\uD800-\uDBFF]$/u.test(prefix))prefix=prefix.slice(0,-1);
        const encoded=Buffer.from(prefix,'utf8');if(encoded.toString('utf8')!==prefix){entry.messagePreview={...extra,available:false,text:null,truncated:false,byteLength:0,fullByteLength:null,reason:'MESSAGE_ENCODING_INVALID'};complete=false;continue;}let end=Math.min(encoded.length,bound);while(end<encoded.length&&end>0&&(encoded[end]&0xc0)===0x80)end--;const value=encoded.subarray(0,end).toString('utf8'),truncated=offset>0||offset+value.length<text.length;
        entry.messagePreview={...extra,available:!text.length||end>0,text:value,truncated,byteLength:end,fullByteLength:truncated?null:end,...(textPage?{offset,nextOffset:offset+value.length<text.length?offset+value.length:null}:{}),...(text.length&&!end?{reason:'MESSAGE_PREVIEW_BUDGET'}:{})};previewBytes+=end;if(truncated)complete=false;
      }
      bytes=Buffer.byteLength(JSON.stringify(queues));if(bytes>maxBytes)fail('Native selected message projection exceeds its byte budget.','CENTER_READ_LIMIT');messageCoverage={complete,requested:wanted.size,returned:previewItems.size,bytes:previewBytes,maximumBytes:maxMessageBytes,maximumItemBytes:messagePreviewBytes};
    }
    return {queues,sourceRevision,basisRevision,...(messageCoverage?{messageCoverage}:{}),coverage:{...coverage,queues:queues.length,items:count,projectionBytes:bytes}};
  }
  queueState(threadId = undefined) {
    const target = threadId === undefined ? this.activeQueueTarget() : threadId;
    const control = this.queueControl(target);
    const editing = control?.items.find(item => item.editing) || null;
    const runtime = control?.ownerMode === "idea-architect" ? this.active() : (target ? this.runtimes?.get?.(target) : null);
    const canonicalMessageIds = new Set((runtime?.messages || []).map(message => String(message?.id || "")).filter(Boolean));
    return {
      pendingMessages:(control?.items || [])
        .filter(item => !((item.delivering || item.steeredWith) && canonicalMessageIds.has(String(item.messageId || ""))))
        .map(item => this.publicQueuedMessage(item)),
      queuePaused:Boolean(control?.paused),
      queuePauseReason:control?.pauseReason || null,
      queueDraining:Boolean(control?.draining),
      queueOwnerMode:control?.ownerMode || null,
      editingQueuedMessage:editing ? {...this.publicQueuedMessage(editing), payload:{...editing.payload}} : null
    };
  }
  composerAttachmentOwner() {
    return this.queueControl(this.activeQueueTarget())?.items.find(item => item.editing)?.id || null;
  }
  composerMaterialTargetReadonly(){
    const runtime=this.active(),binding=this.attachmentService?.binding?.()||{},scope=this.ideaArchitectScope;
    return {projectId:binding.projectId||null,contextEpoch:binding.contextEpoch||null,projectRoot:runtime?.projectPath||binding.projectRoot||null,threadId:runtime?.threadId||null,draftId:runtime?.draftId||null,queueTarget:this.activeQueueTarget(),queueOwner:this.composerAttachmentOwner(),ideaScope:scope?Object.fromEntries(['projectPath','workspaceId','stage','technicalWorkspaceId','planId','scopeSessionId','locked'].map(key=>[key,scope[key]??null])):null};
  }
  captureComposerMaterialOwner(expected){
    const target=this.composerMaterialTargetReadonly();
    if(expected!==undefined&&!require('node:util').isDeepStrictEqual(expected,target))throw userError('COMPOSER_OWNER_CHANGED','Разговор изменился. Прикрепите материал заново в нужном чате.','Разговор изменился. Материал не прикреплён к другому чату.');
    return target;
  }
  ordinaryTransferOwner(request={}, {requireIdle=true}={}) {
    const {invariant}=require('../multi-project/errors'),target=request.conversationTarget,runtime=this.active(),context=this.projectContextService.getContext(),root=context.currentProjectDirectory,projectId=root&&this.projectIdForSourceReadonly?.(root);
    invariant(target&&target.kind==='ordinary'&&Object.keys(target).every(key=>['kind','threadId'].includes(key))&&(target.threadId||null)===(runtime?.threadId||null)&&!this.ideaArchitectScope&&!this.managedThreads?.has(runtime?.threadId),'TARGET_MISMATCH','Передача относится к другому разговору.');
    invariant(root&&path.isAbsolute(root)&&runtime?.projectPath&&path.resolve(runtime.projectPath)===path.resolve(root)&&typeof projectId==='string'&&projectId,'TARGET_MISMATCH','Проект исходного разговора изменился.');
    invariant(runtime.threadId||typeof request.draftId==='string'&&request.draftId===runtime.draftId,'TARGET_MISMATCH','Черновик исходного разговора изменился.');
    invariant(!requireIdle||runtime.status!=='running'&&!runtimeHasActiveWork(runtime)&&!runtime.stream?.active&&!runtime.turnReconciliation&&!runtime.stopRequestPromise&&!this.composerAttachmentOwner(),'CHAT_TRANSFER_BUSY','Завершите ответ или редактирование очереди перед передачей.');
    return {runtime,root,projectId,conversationId:runtime.threadId||'draft:'+runtime.draftId};
  }
  async ordinaryWorkspaceForRuntimeReadonly(runtime,{saved=undefined}={}){
    const {invariant}=require('../multi-project/errors'),root=runtime?.projectPath,projectId=root&&this.projectIdForSourceReadonly?.(root);invariant(root&&path.isAbsolute(root)&&projectId&&this.materialRootProvider,'CHAT_WORKSPACE_UNAVAILABLE','Папка доступна в подключённом проекте.');
    if(saved===undefined)saved=runtime.threadId?await this.registry.readThreadReadonly(root,runtime.threadId,{withSnapshot:false,maxBytes:8*1024*1024}):null;
    invariant(!runtime.threadId||saved?.owner?.kind==='ordinary'&&saved.coverage?.complete,'TARGET_MISMATCH','Папка принадлежит другому владельцу разговора.');
    const workspaceId=runtime.threadId?saved.ordinaryWorkspaceId||'thread:'+runtime.threadId:'draft:'+runtime.draftId;
    invariant(runtime.threadId||typeof runtime.draftId==='string'&&runtime.draftId,'TARGET_MISMATCH','Черновик разговора изменился.');
    const store=new(require('./ordinary-chat-workspace').OrdinaryChatWorkspaceStore)({root:this.materialRootProvider(root),sourceRoot:root,projectId,workspaceId});return {runtime,root,projectId,workspaceId,store};
  }
  async ensureOrdinaryWorkspaceForRuntime(runtime){
    await this.assertOrdinaryLibraryWritable?.(runtime);
    const {invariant}=require('../multi-project/errors'),scope=await this.ordinaryWorkspaceForRuntimeReadonly(runtime),threadId=runtime.threadId||null,draftId=runtime.draftId;
    const value=await scope.store.ensure({assertCurrent:()=>invariant(runtime.projectPath===scope.root&&(runtime.threadId||null)===threadId&&runtime.draftId===draftId&&this.projectIdForSourceReadonly?.(scope.root)===scope.projectId,'TARGET_MISMATCH','Привязка папки изменилась.')});
    runtime.ordinaryWorkspaceId=scope.workspaceId;runtime.outgoingWorkspacePath=value.folder;if(runtime.threadId)runtime.ordinaryWorkspaceRegistered=true;return value;
  }
  async outgoingWorkspaceFolderReadonly(request={}){return this.outgoingWorkspaceReadonly(request,{folderOnly:true});}
  async outgoingWorkspaceReadonly(request={}, {folderOnly=false}={}){
    const {invariant}=require('../multi-project/errors');invariant(request&&Object.keys(request).every(key=>['conversationTarget','draftId','commandId'].includes(key)),'CHAT_TRANSFER_INVALID','Нужен адрес обычного разговора.');
    const owner=this.ordinaryTransferOwner(request,{requireIdle:false}),scope=await this.ordinaryWorkspaceForRuntimeReadonly(owner.runtime),value=await scope.store[folderOnly?'folderReadonly':'listReadonly']({assertCurrent:()=>{const current=this.ordinaryTransferOwner(request,{requireIdle:false});invariant(current.runtime===owner.runtime&&current.projectId===owner.projectId&&current.root===owner.root,'TARGET_MISMATCH','Открыт другой разговор или проект.');}});
    return value.items?{...value,items:value.items.map(({sourcePath,...item})=>item)}:value;
  }
  async ensureOutgoingWorkspace(request={}){
    const {invariant}=require('../multi-project/errors');invariant(request&&Object.keys(request).every(key=>['conversationTarget','draftId','commandId'].includes(key))&&typeof request.commandId==='string'&&request.commandId.length>0&&request.commandId.length<=250,'CHAT_TRANSFER_INVALID','Нужны адрес обычного разговора и идентификатор команды.');const owner=this.ordinaryTransferOwner(request);await this.ensureOrdinaryWorkspaceForRuntime(owner.runtime);return this.outgoingWorkspaceReadonly(request);
  }
  async readOutgoingWorkspaceReceiptReadonly(request={}){
    const {invariant}=require('../multi-project/errors'),value=await this.outgoingWorkspaceReadonly(request);invariant(value.exists&&value.coverage?.complete,'CHAT_WORKSPACE_UNCONFIRMED','Папка прежней команды не подтверждена.');return {...value,replayed:true};
  }
  async ordinaryTransferCaptureReadonly(request={}, {nativeHistory=false}={}) {
    const {invariant}=require('../multi-project/errors'),owner=this.ordinaryTransferOwner(request),{runtime,root,projectId,conversationId}=owner;
    await this.assertOrdinaryLibraryWritable?.(runtime);
    const saved=runtime.threadId?await this.registry.readThreadReadonly(root,runtime.threadId,{withSnapshot:false,maxBytes:8*1024*1024}):null;
    invariant(!saved||saved.owner?.kind==='ordinary'&&saved.coverage?.complete===true,'CHAT_TRANSFER_UNAVAILABLE','Не подтверждён владелец материалов разговора.');
    invariant(this.ordinaryTransferOwner(request).runtime===runtime,'TARGET_MISMATCH','Открытый разговор изменился во время чтения.');
    const queued=new Set((this.queueControl(runtime.threadId)?.items||[]).map(item=>String(item.messageId||'outbox_'+item.id))),messages=(runtime.messages||[]).filter(item=>['user','assistant'].includes(item?.role)&&!item.activityProgress&&!item.structuredControl&&!item.deferred&&String(item.text||'').trim()&&!queued.has(String(item.id||''))).map(item=>({id:item.id,role:item.role,text:item.text||'',createdAt:item.createdAt||null}));
    const {historyDocument}=require('./ordinary-transfer-bundle');historyDocument({title:runtime.title,messages,coverage:{fullThreadHistoryKnown:false}});
    const records=[...(saved?.threadMaterials||runtime.threadMaterials||[]).filter(item=>!item.excludedAt).map(item=>({name:item.name,sourcePath:item.sourcePath||item.stagedPath})),...(saved?.documentReferences||runtime.documentReferences||[]).map(item=>({name:item.name,sourcePath:item.path||item.sourcePath})),...this.attachmentService.records(null).map(item=>({name:item.name,sourcePath:item.delivery==='embedded_copy'?item.stagedPath||item.sourcePath:item.sourcePath||item.stagedPath}))],unique=new Map();
    for(const item of records){invariant(typeof item.sourcePath==='string'&&path.isAbsolute(item.sourcePath),'CHAT_TRANSFER_UNAVAILABLE','Один из материалов недоступен; комплект не был сокращён.');unique.set(path.resolve(item.sourcePath),{name:item.name||path.basename(item.sourcePath),sourcePath:path.resolve(item.sourcePath)});}
    const outgoing=this.materialRootProvider?await (await this.ordinaryWorkspaceForRuntimeReadonly(runtime,{saved})).store.listReadonly({assertCurrent:()=>invariant(this.ordinaryTransferOwner(request).runtime===runtime,'TARGET_MISMATCH','Открыт другой разговор.')}):null;
    if(outgoing?.exists)for(const item of outgoing.items)unique.set(item.sourcePath,{name:item.name,sourcePath:item.sourcePath});
    const attachments=[...unique.values()],fileStates=await require('./ordinary-transfer-bundle').sourceFileStatesReadonly(attachments),content={...(fileStates.length?{fileStates}:{}),projectId,sourceRoot:path.resolve(root),conversationId,title:runtime.title||'Чат',messages,attachments,materialRevision:saved?.sourceRevision||null,...(outgoing?.exists?{outgoingRevision:outgoing.sourceRevision}:{})},revision='sha256:'+ordinaryHandoffFingerprint(content);
    const captured={...owner,source:{projectId,sourceRoot:path.resolve(root),conversationId,revision},title:content.title,messages,attachments,coverage:{fullThreadHistoryKnown:false},queuedMessagesExcluded:queued.size};
    if(!nativeHistory)return captured;
    let history;
    if(runtime.threadId){
      invariant(typeof this.historyService?.readDiscussionReadonly==='function','CHAT_TRANSFER_HISTORY_UNAVAILABLE','Полная native история пока недоступна. Передача не была сокращена до кэша.');
      const context=this.projectContextService.getContext(),nativeRoots=this.ordinaryHistoryRootsReadonly?.(root)||[];
      invariant(Array.isArray(nativeRoots)&&nativeRoots.every(value=>typeof value==='string'&&path.isAbsolute(value)),'CHAT_TRANSFER_HISTORY_UNAVAILABLE','Не подтверждены каталоги обычного разговора.');
      const allowedCwds=[...new Set([root,context.codexWorkingDirectory,runtime.workingRoot,...nativeRoots].filter(value=>typeof value==='string'&&path.isAbsolute(value)))];
      history=await this.historyService.readDiscussionReadonly(runtime.threadId,{allowedCwds,assertCurrent:()=>invariant(this.ordinaryTransferOwner(request).runtime===runtime,'TARGET_MISMATCH','Открытый разговор изменился во время чтения истории.')});
    }else history={messages,sourceRevision:'unsent-native-draft',coverage:{fullThreadHistoryKnown:messages.length===0,source:'native-unsent-draft',messageCount:messages.length},verifyReadonly:async()=>{}};
    const after=await this.ordinaryTransferCaptureReadonly(request);invariant(after.runtime===runtime&&after.source.revision===revision,'CHAT_TRANSFER_CHANGED','Разговор изменился во время чтения полной истории.');
    historyDocument({title:content.title,messages:history.messages,coverage:history.coverage});
    return {...captured,baseRevision:revision,source:{...captured.source,revision:'sha256:'+ordinaryHandoffFingerprint([revision,history.sourceRevision,history.coverage])},messages:history.messages,coverage:history.coverage,verifyHistoryReadonly:history.verifyReadonly};
  }
  async previewOrdinaryTransferReadonly(request={}) {
    const value=await this.ordinaryTransferCaptureReadonly(request,{nativeHistory:true});return {projectId:value.projectId,conversationId:value.conversationId,sourceRevision:value.source.revision,title:value.title,messageCount:value.messages.length,fileCount:value.attachments.length,coverage:value.coverage,queuedMessagesExcluded:value.queuedMessagesExcluded};
  }
  async readOrdinaryTransferReceiptReadonly(request={}) {
    const {invariant}=require('../multi-project/errors'),{OrdinaryTransferBundleStore}=require('./ordinary-transfer-bundle');
    invariant(request&&Object.keys(request).every(key=>['commandId','expectedRevision','conversationTarget','draftId'].includes(key))&&typeof request.commandId==='string'&&/^sha256:[a-f0-9]{64}$/.test(request.expectedRevision||''),'CHAT_TRANSFER_INVALID','Нужна исходная команда передачи.');
    const owner=this.ordinaryTransferOwner(request);invariant(this.materialRootProvider,'CHAT_TRANSFER_UNAVAILABLE','Хранилище материалов разговора недоступно.');const value=await new OrdinaryTransferBundleStore({root:this.materialRootProvider(owner.root)}).readReadonly(owner.conversationId,request.commandId);
    invariant(value&&value.source.projectId===owner.projectId&&value.source.sourceRoot===path.resolve(owner.root)&&value.source.revision===request.expectedRevision,'CHAT_TRANSFER_RECEIPT_UNAVAILABLE','Исходный комплект передачи не подтверждён.');invariant(this.ordinaryTransferOwner(request).runtime===owner.runtime,'TARGET_MISMATCH','Открыт другой разговор.');return {...value,replayed:true};
  }
  async readCapturedOrdinaryTransferReadonly(request={},context={}) {
    const {invariant}=require('../multi-project/errors'),{OrdinaryTransferBundleStore}=require('./ordinary-transfer-bundle'),root=context.sourceRoot;
    invariant(root&&path.isAbsolute(root)&&context.projectId===this.projectIdForSourceReadonly?.(root)&&this.materialRootProvider&&request&&Object.keys(request).every(key=>['commandId','expectedRevision','conversationTarget','draftId'].includes(key))&&request.conversationTarget?.kind==='ordinary'&&Object.keys(request.conversationTarget).every(key=>['kind','threadId'].includes(key)),'TARGET_MISMATCH','Не подтверждён native источник сохранённой передачи.');
    const conversationId=request.conversationTarget.threadId||request.draftId&&'draft:'+request.draftId;invariant(typeof conversationId==='string','TARGET_MISMATCH','Не указан исходный разговор.');
    const value=await new OrdinaryTransferBundleStore({root:this.materialRootProvider(root)}).readReadonly(conversationId,request.commandId);
    if(value===null&&context.allowAbsent===true)return null;
    invariant(value&&value.source.projectId===context.projectId&&value.source.sourceRoot===path.resolve(root)&&value.source.revision===request.expectedRevision,'CHAT_TRANSFER_RECEIPT_UNAVAILABLE','Сохранённый комплект передачи не подтверждён.');return value;
  }
  async prepareOrdinaryTransfer(request={}) {
    const {invariant}=require('../multi-project/errors'),{OrdinaryTransferBundleStore}=require('./ordinary-transfer-bundle');
    invariant(request&&Object.keys(request).every(key=>['commandId','expectedRevision','conversationTarget','draftId'].includes(key))&&typeof request.commandId==='string'&&/^sha256:[a-f0-9]{64}$/.test(request.expectedRevision||''),'CHAT_TRANSFER_INVALID','Нужна точная команда передачи разговора.');
    const owner=this.ordinaryTransferOwner(request);invariant(this.materialRootProvider,'CHAT_TRANSFER_UNAVAILABLE','Хранилище материалов разговора недоступно.');const store=new OrdinaryTransferBundleStore({root:this.materialRootProvider(owner.root)}),prior=await store.manifestReadonly(owner.conversationId,request.commandId);
    if(prior){invariant(prior.source.projectId===owner.projectId&&prior.source.sourceRoot===path.resolve(owner.root)&&prior.source.revision===request.expectedRevision,'CHAT_TRANSFER_COMMAND_CONFLICT','Команда уже закрепила другой комплект.');if(prior.status==='READY'){const result=await store.readReadonly(owner.conversationId,request.commandId);invariant(this.ordinaryTransferOwner(request).runtime===owner.runtime,'TARGET_MISMATCH','Открыт другой разговор.');return {...result,replayed:true};}}
    const captured=await this.ordinaryTransferCaptureReadonly(request,{nativeHistory:true});invariant(captured.source.revision===request.expectedRevision,'CHAT_TRANSFER_CHANGED','Разговор или материалы изменились перед передачей.');
    return store.capture({commandId:request.commandId,source:captured.source,title:captured.title,messages:captured.messages,attachments:captured.attachments,coverage:captured.coverage,assertCurrent:async()=>{const current=await this.ordinaryTransferCaptureReadonly(request);invariant(current.runtime===captured.runtime&&current.source.revision===captured.baseRevision,'CHAT_TRANSFER_CHANGED','Исходный разговор изменился во время передачи.');await captured.verifyHistoryReadonly();}});
  }
  async bindCapturedOrdinaryDelivery(request,context,recipient,{assertCurrent=()=>{}}={}){
    const {invariant}=require('../multi-project/errors'),root=context?.sourceRoot;
    invariant(root&&path.isAbsolute(root)&&context.projectId===this.projectIdForSourceReadonly?.(root)&&this.materialRootProvider&&request&&Object.keys(request).every(key=>['commandId','expectedRevision','conversationTarget','draftId'].includes(key))&&request.conversationTarget?.kind==='ordinary'&&Object.keys(request.conversationTarget).every(key=>['kind','threadId'].includes(key)),'TARGET_MISMATCH','Не подтверждён native источник получателя.');
    const source={projectId:context.projectId,sourceRoot:path.resolve(root),conversationId:request.conversationTarget.threadId||request.draftId&&'draft:'+request.draftId,revision:request.expectedRevision};
    return new(require('./ordinary-transfer-bundle').OrdinaryTransferBundleStore)({root:this.materialRootProvider(root)}).bindDelivery({source,commandId:request.commandId,recipient,assertCurrent:async()=>{invariant(context.projectId===this.projectIdForSourceReadonly?.(root),'TARGET_MISMATCH','Проект исходного комплекта изменился.');await assertCurrent();}});
  }
  async ordinaryHandoffSnapshot() {
    const runtime=this.active();
    if(runtime?.status==="running"||runtime?.stream?.active)throw userError("chat_busy","Дождитесь завершения ответа или остановите его перед включением Умной памяти.","Cannot snapshot an ordinary chat while its turn is running.");
    if(runtime?.threadId){
      await this.hydrateActiveCanvasContext(runtime);
      await this.hydrateImplementationContext(runtime);
      await this.hydrateDocumentReferences(runtime);
      await this.hydrateThreadMaterials(runtime);
    }
    const excludedMaterialIds=new Set((runtime?.threadMaterials||[]).filter(item=>item.excludedAt).map(item=>String(item.materialId)));
    const control=this.queueControl(runtime?.threadId);
    const pendingMessageIds=new Set((control?.items||[]).map(item=>String(item.messageId||`outbox_${item.id}`)));
    const messages=(runtime?.messages||[])
      .filter(item=>!item?.deferred&&!pendingMessageIds.has(String(item?.id||""))&&["user","assistant"].includes(item?.role)&&String(item?.text||"").trim())
      .map(item=>({id:String(item.id||id("origin-message")),role:item.role,text:String(item.text||""),createdAt:item.createdAt||null,attachments:(item.attachments||[]).filter(value=>!excludedMaterialIds.has(String(value?.id))).map(value=>ordinaryHandoffAttachment(value,"ordinary-message")).filter(Boolean)}));
    const pendingQueue=(control?.items||[]).map(item=>({
      id:String(item.id),
      createdAt:item.createdAt||null,
      text:String(item.payload?.text||""),
      canvasContext:item.payload?.canvasContext||null,
      attachments:this.attachmentService.records(item.id).map(value=>ordinaryHandoffAttachment(value,"ordinary-queue")).filter(Boolean)
    }));
    let combinedCanvas=normalizeActiveCanvasContext(runtime?.activeCanvasContext);
    for(const item of pendingQueue)combinedCanvas=applyCanvasContextPackage(combinedCanvas,item.canvasContext).context;
    const canvasContext=combinedCanvas.refs.length?toCanvasContextPackage(combinedCanvas):null;
    const draftRecords=this.attachmentService.records(null);
    const attachmentCandidates=[
      ...messages.flatMap(item=>item.attachments),
      ...(runtime?.documentReferences||[]).map(value=>ordinaryHandoffAttachment({...value,sourcePath:value.path,delivery:value.delivery||"live_reference"},"ordinary-document-reference")).filter(Boolean),
      ...(runtime?.threadMaterials||[]).filter(value=>!value.excludedAt).map(value=>ordinaryHandoffAttachment({...value,id:value.materialId,...(value.delivery==="embedded_copy"?{stagedPath:value.sourcePath}:null)},"ordinary-chat-material")).filter(Boolean),
      ...draftRecords.map(value=>ordinaryHandoffAttachment(value,"ordinary-draft")).filter(Boolean),
      ...pendingQueue.flatMap(item=>item.attachments)
    ];
    const attachmentMap=new Map();for(const attachment of attachmentCandidates){const locator=attachment.sourcePath||attachment.stagedPath||"",key=attachment.id?`id:${attachment.id}`:`${attachment.delivery}:${String(locator).toLowerCase()}`;attachmentMap.set(key,attachment);}const attachments=[...attachmentMap.values()];
    const content={
      schemaVersion:1,
      draftId:runtime?.threadId?null:(runtime?.draftId||this.draft?.draftId||null),
      threadId:runtime?.threadId||null,
      title:String(runtime?.title||"Новый чат"),
      messages,
      pendingQueue,
      attachments,
      canvasContext,
      implementationContext:normalizeImplementationContext(runtime?.implementationContext)
    };
    const sourceRevision=`sha256:${ordinaryHandoffFingerprint(content)}`;
    return {...content,sourceRevision,handoffId:`handoff-${sourceRevision.slice(7,23)}`,snapshotCreatedAt:new Date().toISOString(),draftAttachmentIds:draftRecords.map(item=>item.id)};
  }
  async commitOrdinaryHandoff(snapshot={}) {
    if(snapshot.implementationContext)await this.completeManagedImplementationHandoff(snapshot.implementationContext,{publish:false});
    for(const attachmentId of snapshot.draftAttachmentIds||[])this.attachmentService.remove(attachmentId);
    return this.publish();
  }
  getState() {
    this.recoverOrphanedQueueDeliveries();
    const active = this.active();
    const phase = this.phaseFor(active);
    const activeCanvasContext = publicActiveCanvasContext(active.activeCanvasContext, this.queueControl(active.threadId)?.items || []);
    const projectOperation=operation=>({
      kind:operation.kind||null,stage:operation.stage||operation.scope?.stage||null,title:operation.title||null,
      status:operation.runtime?.status||"running",latestActivity:operation.latestActivity?{...operation.latestActivity}:null,
      projectPath:operation.scope?.projectPath||null,workspaceId:operation.scope?.workspaceId||null,
      technicalWorkspaceId:operation.scope?.technicalWorkspaceId||null,operationId:operation.scope?.operationId||null
    });
    const matchingPhaseOperation=this.ideaArchitectOperationForScope(this.ideaArchitectScope);
    const phaseOperation=matchingPhaseOperation?projectOperation(matchingPhaseOperation):null;
    const phaseOperations=[...this.ideaArchitectOperationRegistry().values()].map(projectOperation);
    const projectRoot=active.projectPath||this.projectContextService.getContext().currentProjectDirectory||null;
    const operationProjection=projectRoot&&active.threadId&&this.operationService
      ?this.operationService.cachedConversation(projectRoot,active.threadId,this.queueState(active.threadId).pendingMessages.length)
      :{operation:null,queueCount:this.queueState(active.threadId).pendingMessages.length};
    const messageCopies=this.projectOrdinaryOutboxMessages(active.messages.filter(message => !message.deferred),this.activeQueueTarget());
    const projectedMessages=attachImplementationPackageToFirstUserMessage(messageCopies,active.implementationContext);
    const queueState=this.queueState();
    const materialLibrary=projectOrdinaryMaterialLibrary({threadId:active.threadId,attachments:this.attachmentService.list(this.composerAttachmentOwner()),threadMaterials:active.threadMaterials||[],activeCanvasContext,implementationContext:publicImplementationContext(active.implementationContext),pendingMessages:queueState.pendingMessages,busy:Boolean(active.status==="running"||active.stream?.active)});
    const dispatchBusy=runtimeBlocksDispatch(active),draftSubmissionKey=this.ordinarySubmissionKey(active),draftSubmissionStarting=Boolean(!active.threadId&&this.ordinarySubmissionGates?.has?.(draftSubmissionKey));
    const pendingApprovals=this.approvalService?.list?.()||[];
    const approvals=this.approvalsForRuntime(active);
    const managedApprovals=pendingApprovals.filter(approval=>{
      if(approval.threadId&&this.managedThreads.has(String(approval.threadId)))return true;
      if(!approval.turnId)return false;
      const turnId=String(approval.turnId);
      return [...this.managedThreads].some(threadId=>{const runtime=this.runtimes.get(threadId);return turnId===String(runtime?.activeTurnId||runtime?.stream?.active?.turnId||"");});
    });
    const ideaDescriptor=this.ideaArchitectQueueDescriptor();
    const ideaQueueAvailable=Boolean(ideaDescriptor&&!this.ideaArchitectScope?.locked&&!phaseOperation);
    const ideaSubmissionStarting=Boolean(ideaDescriptor&&this.ideaArchitectSubmissionGates?.has?.(`idea-submit:${ideaDescriptor.targetKey}`));
    const ordinaryThreadId=this.ideaArchitectScope?.returnThreadId||(!this.ideaArchitectScope&&!this.managedThreads?.has?.(this.activeThreadId)?this.activeThreadId:null)||null;
    return {...this.state, phase, view: this.view, composerMaterialTarget:this.composerMaterialTargetReadonly(), activeThreadId: this.activeThreadId,ordinaryThreadId,ordinaryDraftId:!this.ideaArchitectScope&&!active.threadId?active.draftId||null:null, transientRevision:Number(active.transientRevision)||0, currentThreadTitle: active.title, messages: presentChatMessages(projectedMessages, {ideaArchitect:Boolean(this.ideaArchitectScope)}), error: active.error ? {...active.error} : null, restoreNotice:this.restoreNotice ? {...this.restoreNotice} : null, ideaArchitectScope: this.ideaArchitectScope ? {...this.ideaArchitectScope} : null, implementationContext:publicImplementationContext(active.implementationContext), documentReferences:(active.documentReferences||[]).map(({path:openPath,...item})=>({...item,openPath})), materialLibrary, operationProjection, statistics:this.usageStatisticsService?.getState(projectRoot,active.threadId) || null,
      ideaArchitectOperation:phaseOperation,ideaArchitectOperations:phaseOperations, hasActiveTurn: Boolean(active.stream?.active), stopRequested:Boolean(active.stopRequested), localRecovery:{enabled:Boolean(active.ordinaryRecoveryEnabled),dirty:Boolean(active.localRecoveryDirty),pendingTurnIds:[...(active.recoveryPendingTurnIds||[])]}, waitingOnApproval:Boolean(approvals.length), turnReconciliation:active.turnReconciliation?{...active.turnReconciliation}:null, threadRuntimeStatus:active.serverThreadStatus ? {...active.serverThreadStatus,activeFlags:[...(active.serverThreadStatus.activeFlags||[])]} : null, canQueueOrdinary:Boolean((active.threadId&&dispatchBusy||draftSubmissionStarting)&&!this.ideaArchitectScope&&!this.managedThreads?.has?.(active.threadId)), canEnqueueOrdinary:Boolean((active.threadId||draftSubmissionStarting)&&!this.ideaArchitectScope&&!this.managedThreads?.has?.(active.threadId)),canQueueIdeaArchitect:Boolean(ideaQueueAvailable&&(dispatchBusy||ideaSubmissionStarting||queueState.queueDraining||queueState.pendingMessages.length)),canEnqueueIdeaArchitect:ideaQueueAvailable, ...queueState, activeCanvasContext, modelCatalog: this.modelCatalogService.getState(), accessMode: this.getAccessMode(), commentaryMode: this.settingsService?.getSettings?.().commentaryMode || "concise", codeStats: {...(active.codeStats || {files: 0, additions: 0, deletions: 0})}, attachments: this.attachmentService.list(this.composerAttachmentOwner()), approvals, managedApprovals, history: {...this.history, threads: this.history.threads.map(thread => ({...thread})), runningThreadIds: [...this.runtimes.values()].filter(runtimeBlocksDispatch).map(item => item.threadId)}};
  }
  cancelTransientPatch(runtime) {
    if(!runtime?.transientPatch)return;
    clearTimeout(runtime.transientPatch.timer);
    runtime.transientPatch=null;
  }
  queueTransientPatch(runtime,{messageId=null,codeStats=false,statistics=false,observedAddress=null,observationalOnly=false}={}) {
    if(!runtime)return;
    const pending=runtime.transientPatch||{messageIds:new Set(),codeStats:false,statistics:false,timer:null,managedObservation:null};
    if(observedAddress&&managedObservation.current(runtime,observedAddress))pending.managedObservation=observedAddress;
    pending.uiRequested=Boolean(pending.uiRequested||!observationalOnly);
    if(messageId)pending.messageIds.add(String(messageId));
    pending.codeStats=Boolean(pending.codeStats||codeStats);
    pending.statistics=Boolean(pending.statistics||statistics);
    runtime.transientPatch=pending;
    if(pending.timer)return;
    pending.timer=setTimeout(()=>{
      if(runtime.transientPatch!==pending)return;
      runtime.transientPatch=null;
      runtime.transientRevision=(Number(runtime.transientRevision)||0)+1;
      const messages=[];
      for(const id of pending.messageIds){const index=runtime.messages.findIndex(message=>String(message.id)===id);if(index>=0)messages.push({index,message:presentChatMessage({...runtime.messages[index]},{ideaArchitect:Boolean(this.ideaArchitectScope)})});}
      const patch={threadId:runtime.threadId||null,revision:runtime.transientRevision,messages};
      if(pending.codeStats)patch.codeStats={...(runtime.codeStats||{files:0,additions:0,deletions:0})};
      if(pending.statistics)patch.statistics=this.usageStatisticsService?.getState(runtime.projectPath||null,runtime.threadId)||null;
      if(pending.managedObservation)managedObservation.notify(this,runtime,pending.managedObservation);
      const ordinary=runtime[ORDINARY_LOCAL_ACTIVITY];if(pending.messageIds.size&&ordinary?.callbacks>0&&ordinary.currentTurn&&ordinary.projectId)notifyObservers(this,'ordinary-local-activity-changed',{kind:'public-display',projectId:ordinary.projectId,ownerType:'ordinary-chat',ownerId:runtime.threadId});
      if(pending.uiRequested)this.emit("patch",patch);
    },50);
    pending.timer.unref?.();
  }
  publish() { const active=this.active();this.cancelTransientPatch(active);const projectContext=this.projectContextService.getContext();this.state = createChatState(this.phaseFor(active), {...this.state, currentProjectPath:projectContext.currentProjectPath,currentProjectDirectory:projectContext.currentProjectDirectory,workingRoot:projectContext.workingRoot,codexWorkingDirectory:projectContext.codexWorkingDirectory,stateRevision:(Number(this.state?.stateRevision)||0)+1,updatedAt: new Date().toISOString()}); const snapshot = this.getState(); this.scheduleThreadSnapshot(active); this.emit("state", snapshot); return snapshot; }
  scheduleThreadSnapshot(runtime) {
    if(runtime?.managedDisplayOwned)return managedObservation.safe(this,()=>this.scheduleManagedDisplaySnapshot(runtime));
    const journalOwnsOrdinary=Boolean(runtime?.ordinaryRecoveryEnabled&&!this.managedThreads?.has?.(runtime.threadId)&&!runtime.implementationContext);
    if (!runtime?.threadId || journalOwnsOrdinary || runtime.status === "running" || runtime.stream?.active || typeof this.registry?.setThreadSnapshot !== "function") return;
    if (!this.snapshotTimers) this.snapshotTimers = new Map();
    clearTimeout(this.snapshotTimers.get(runtime.threadId));
    const timer = setTimeout(() => {
      this.snapshotTimers.delete(runtime.threadId);
      this.persistThreadSnapshot(runtime).catch(error => this.logEvent({level:"warn",category:"codex",action:"chat-snapshot-write-failed",message:"Не удалось обновить локальную копию чата.",projectRoot:runtime.projectPath || null,data:{threadId:runtime.threadId,technicalMessage:String(error?.message || error)}}));
    }, 75);
    timer.unref?.();
    this.snapshotTimers.set(runtime.threadId, timer);
  }
  async persistThreadSnapshot(runtime) {
    if(runtime?.managedDisplayOwned)return this.persistManagedDisplaySnapshot(runtime);
    if (!runtime?.threadId || typeof this.registry?.setThreadSnapshot !== "function") return null;
    if(runtime.ordinaryRecoveryEnabled&&!this.managedThreads?.has?.(runtime.threadId)&&!runtime.implementationContext)return {writeChanged:false,reason:"ordinary-recovery-journal"};
    return this.registry.setThreadSnapshot(runtime.projectPath, runtime.threadId, {threadId:runtime.threadId,title:runtime.title,messages:runtime.messages || [],updatedAt:new Date().toISOString()});
  }
  managedDisplayPayload(runtime) {
    const observation=runtime.managedObservation;
    if(!managedObservation.current(runtime,observation)||!observation.terminal||runtime.stream||runtime.status==='running')return null;
    const prior=runtime.managedDisplaySnapshot,priorIds=new Set((prior?.retainedTurnBindings||[]).flatMap(binding=>binding.messageIds)),priorMessages=new Map((prior?.messages||[]).filter(message=>priorIds.has(message.id)).map(message=>[message.id,message]));
    const all=runtime.messages||[],messages=all.slice(-1000).map(message=>JSON.parse(JSON.stringify(observation.bindings.get(message.id)?.message?{...message,...observation.bindings.get(message.id).message}:priorMessages.get(message.id)||message)));
    const snapshot=require('./managed-display-snapshot').bounded({schemaVersion:1,threadId:observation.address.threadId,title:String(runtime.title||'Новый чат').slice(0,500),messages,updatedAt:new Date().toISOString(),retainedTurnBindings:runtime.managedRetainedTurnBindings||[],publicActivities:observation.publicActivities,publicActivityRetention:observation.publicActivityRetention,retention:{droppedMessageCount:Math.max(0,all.length-1000)}},prior);
    runtime.managedRetainedTurnBindings=snapshot.retainedTurnBindings;
    runtime.managedDisplaySnapshot=snapshot;
    observation.publicActivities=snapshot.publicActivities;
    observation.publicActivityRetention=snapshot.publicActivityRetention;
    return {observation,snapshot};
  }
  scheduleManagedDisplaySnapshot(runtime) {
    const payload=this.managedDisplayPayload(runtime);
    if(!payload||typeof this.registry?.setThreadSnapshot!=='function')return;
    this.snapshotTimers ||= new Map();
    clearTimeout(this.snapshotTimers.get(runtime.threadId));
    const timer=setTimeout(()=>{
      this.snapshotTimers.delete(runtime.threadId);
      managedObservation.safe(this,()=>{void this.persistManagedDisplaySnapshot(runtime,payload).catch(error=>managedObservation.diagnostic(this,error));});
    },75);
    timer.unref?.();this.snapshotTimers.set(runtime.threadId,timer);
  }
  async persistManagedDisplaySnapshot(runtime,payload=this.managedDisplayPayload(runtime)) {
    if(!payload)return null;
    const {observation,snapshot}=payload,a=observation.address;
    const isCurrent=()=>managedObservation.current(runtime,observation)&&observation.terminal&&!runtime.stream;
    if(!isCurrent())return null;
    const result=await this.registry.setThreadSnapshot(a.sourceRoot,a.threadId,snapshot,{expectedOwner:a.owner,isCurrent,managed:true});
    if(isCurrent())managedObservation.notify(this,runtime,observation);
    return result;
  }
  readManagedLocalTurnProjection(options) { return managedObservation.read(this,options); }
  captureOrdinaryLiveTurn(runtime,frame,{turnId,userMessageId,request}={}) {
    // Optional public display binding, captured only after the native start ACK.
    // It is never an execution receipt, liveness authority or scheduling input.
    try{const identity=require('./native-message-binding'),activity=frame?.activity,started=runtime?.stream?.nativeStartIdentity;
      if(!activity||activity!==runtime[ORDINARY_LOCAL_ACTIVITY]||!activity.callbacks||this.runtimes.get(runtime.threadId)!==runtime||started?.threadId!==runtime.threadId||started.turnId!==turnId||![turnId,userMessageId].every(identity.validId))return false;
      activity.currentTurn={turnId,userMessageId,bindingToken:runtime.nativeMessageBindingToken,modelId:typeof request?.model==='string'?request.model:null,reasoningEffort:typeof request?.effort==='string'?request.effort:null,observedAt:new Date().toISOString()};activity.displayRevision=0;
      if(activity.projectId)notifyObservers(this,'ordinary-local-activity-changed',{kind:'public-display',projectId:activity.projectId,ownerType:'ordinary-chat',ownerId:runtime.threadId});return true;
    }catch{return false;}
  }
  touchOrdinaryLiveDisplay(runtime){
    try{const activity=runtime?.[ORDINARY_LOCAL_ACTIVITY];if(activity?.callbacks>0&&activity.currentTurn)activity.displayRevision=Number.isSafeInteger(activity.displayRevision)&&activity.displayRevision<Number.MAX_SAFE_INTEGER?activity.displayRevision+1:null;}catch{}
  }
  async readOrdinaryLiveTurnReadonly(context,target={}){
    const {invariant}=require('../multi-project/errors'),identity=require('./native-message-binding'),signal=target.signal,threadId=target.threadId??target.ownerId,sourceRoot=typeof context?.sourceRoot==='string'?path.resolve(context.sourceRoot):null,projectId=context?.projectId;
    signal?.throwIfAborted();invariant(sourceRoot&&path.isAbsolute(context.sourceRoot)&&identity.validId(projectId)&&target.ownerType==='ordinary-chat'&&target.nativeKind==='ordinary-thread'&&target.ownerId===threadId&&identity.validId(threadId)&&target.projectId===projectId&&target.section==='work'&&target.list==='live'&&['taskId','runId','jobId','attempt','attemptId','operationId','sessionId','handoffId','workItemId','workspaceId','planId','planWorkspaceId','reference'].every(k=>target[k]===undefined),'TARGET_MISMATCH','Exact ordinary current-turn scope is required.');
    const selectedTurnId=target.turnId,projectUuid=context.projectUuid??null,limit=target.limit??30,cursor=target.cursor===undefined?null:structuredClone(target.cursor),runtime=this.runtimes?.get(threadId),activity=runtime?.[ORDINARY_LOCAL_ACTIVITY],turn=activity?.currentTurn,rows=runtime?.messages,displayRevision=activity?.displayRevision;
    invariant(Number.isSafeInteger(limit)&&limit>0&&limit<=30,'CENTER_READ_LIMIT','Invalid current-turn message page size.');
    invariant(!this.managedThreads?.has(threadId)&&(!runtime||this.queueProjectKey(runtime.projectPath)===this.queueProjectKey(sourceRoot))&&this.projectIdForSourceReadonly?.(sourceRoot)===projectId&&(!activity||activity.projectId===projectId&&activity.ownerId===threadId&&activity.sourceRoot===path.resolve(sourceRoot).replace(/\\\\/g,'/').toLowerCase()),'TARGET_MISMATCH','Current native conversation belongs to another owner or project.');
    const base={projectId,nativeProjectId:projectId,ownerType:'ordinary-chat',nativeKind:'ordinary-thread',ownerId:threadId,threadId,section:'work',list:'live',...(selectedTurnId!==undefined?{turnId:selectedTurnId}:{})},revision=value=>'sha256:'+crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
    const source=await this.registry.readThreadReadonly(sourceRoot,threadId,{withSnapshot:false,maxBytes:2*1024*1024,signal});signal?.throwIfAborted();invariant(source.coverage.complete,'CENTER_DETAIL_UNAVAILABLE','Current ordinary thread ownership is incomplete.');
    const unavailable=reason=>({...base,data:{live:{available:false,reason,messages:null}},sourceRevision:revision([projectId,sourceRoot,threadId,source.sourceRevision,reason]),coverage:{complete:false,issues:[{code:reason}],source:'native-live-ordinary-turn'}});
    if(!runtime||!activity||!turn||activity.callbacks<1||!Array.isArray(rows))return unavailable('LIVE_ORDINARY_TURN_NOT_BOUND');
    const current=()=>this.runtimes.get(threadId)===runtime&&runtime[ORDINARY_LOCAL_ACTIVITY]===activity&&activity.projectId===projectId&&activity.ownerId===threadId&&activity.sourceRoot===path.resolve(sourceRoot).replace(/\\\\/g,'/').toLowerCase()&&activity.currentTurn===turn&&activity.callbacks>0&&activity.displayRevision===displayRevision&&runtime.messages===rows&&runtime.nativeMessageBindingToken===turn.bindingToken&&runtime.stream?.nativeStartIdentity?.threadId===threadId&&runtime.stream.nativeStartIdentity.turnId===turn.turnId&&this.queueProjectKey(runtime.projectPath)===this.queueProjectKey(sourceRoot)&&this.projectIdForSourceReadonly(sourceRoot)===projectId;
    invariant(current(),'CENTER_READ_CHANGED','Current ordinary turn changed during observation.');
    if(selectedTurnId!==undefined&&selectedTurnId!==turn.turnId)return unavailable('LIVE_ORDINARY_TURN_TARGET_UNAVAILABLE');
    if(!Number.isSafeInteger(displayRevision)||displayRevision<0)return unavailable('LIVE_ORDINARY_DISPLAY_REVISION_UNAVAILABLE');
    const sourceRevision=revision([projectId,projectUuid,sourceRoot,threadId,turn.turnId,source.sourceRevision,displayRevision,rows.length]);
    invariant(cursor===null||cursor&&Object.keys(cursor).length===2&&cursor.sourceRevision===sourceRevision&&Number.isSafeInteger(cursor.offset)&&cursor.offset>0&&cursor.offset<=rows.length,'CENTER_READ_CHANGED','Current-turn message cursor changed.');
    let offset=cursor?.offset??rows.length,bytes=0,scanned=0;const items=[];
    while(offset>0&&items.length<limit&&bytes<64*1024&&scanned<2000){const message=rows[--offset];scanned++;if(!message||!['user','assistant'].includes(message.role))continue;const native=message.id===turn.userMessageId?identity.make({threadId,turnId:turn.turnId,source:'native-invocation-start',provenance:'captured-start',reason:'native-item-not-recorded'}):identity.normalize(message,{threadId,projectId});if(native.turnId!==turn.turnId||native.threadId!==threadId||native.taskId||native.runId||native.nativeRole||native.nativeBinding?.taskId||native.nativeBinding?.runId||native.nativeBinding?.nativeRole)continue;
      const row={...native,id:message.id,role:message.role,...Object.fromEntries(['createdAt','streaming','stopped','commentary','progressMessage','activityProgress','activityType','activityCommandKind'].filter(k=>message[k]===null||['string','boolean'].includes(typeof message[k])).map(k=>[k,message[k]])),attachmentCount:Array.isArray(message.attachments)?message.attachments.length:null};
      if(typeof message.text!=='string'){row.text=null;row.textUnavailable=true;}else{const bound=Math.min(8192,64*1024-bytes);let prefix=message.text.slice(0,bound);if(prefix.length<message.text.length&&/[\uD800-\uDBFF]$/u.test(prefix))prefix=prefix.slice(0,-1);const encoded=Buffer.from(prefix);if(encoded.toString('utf8')!==prefix){row.text=null;row.textUnavailable=true;}else{let end=Math.min(bound,encoded.length);while(end<encoded.length&&end>0&&(encoded[end]&0xc0)===0x80)end--;row.text=encoded.subarray(0,end).toString('utf8');row.textTruncated=row.text.length<message.text.length;row.textBytes=end;bytes+=end;}}
      if(message.activityProgress===true&&typeof message.conciseText==='string'&&message.conciseText.trim()){
        const bound=Math.min(2048,64*1024-bytes);let prefix=message.conciseText.slice(0,bound);if(prefix.length<message.conciseText.length&&/[\uD800-\uDBFF]$/u.test(prefix))prefix=prefix.slice(0,-1);const encoded=Buffer.from(prefix);if(encoded.toString('utf8')===prefix){let end=Math.min(bound,encoded.length);while(end<encoded.length&&end>0&&(encoded[end]&0xc0)===0x80)end--;row.activitySummary=encoded.subarray(0,end).toString('utf8');row.activitySummaryTruncated=row.activitySummary.length<message.conciseText.length;bytes+=end;}else row.activitySummaryTruncated=true;
      }
      items.push(row);if(message.id===turn.userMessageId){offset=0;break;}
    }
    const after=await this.registry.readThreadReadonly(sourceRoot,threadId,{withSnapshot:false,maxBytes:2*1024*1024,signal});signal?.throwIfAborted();invariant(current()&&after.sourceRevision===source.sourceRevision&&after.coverage.complete,'CENTER_READ_CHANGED','Current ordinary source changed during observation.');
    items.reverse();return {...base,data:{live:{available:true,threadId,turnId:turn.turnId,observedAt:turn.observedAt,modelId:turn.modelId,reasoningEffort:turn.reasoningEffort,modelSource:'accepted-native-turn-start-request',providerModelConfirmed:false,terminalConfirmed:false,messages:{items,cursor:offset>0?{sourceRevision,offset}:null,hasMore:offset>0},publicTextBytes:bytes,scannedMessages:scanned}},sourceRevision,coverage:{complete:!items.some(i=>i.textUnavailable||i.textTruncated||i.activitySummaryTruncated)&&scanned<2000,issues:items.some(i=>i.textUnavailable||i.textTruncated||i.activitySummaryTruncated)?[{code:'LIVE_PUBLIC_TEXT_PARTIAL'}]:scanned>=2000?[{code:'LIVE_PUBLIC_SCAN_LIMIT'}]:[],source:'native-live-ordinary-turn'}};
  }
  recoveryEligible(runtime, workflow) {
    return Boolean(this.ordinaryRecoveryJournal && runtime?.threadId && !workflow?.enabled && !runtime.implementationContext && !this.managedThreads?.has?.(runtime.threadId));
  }
  async writeRecoveryBoundary(operation) {
    try{return await operation();}
    catch(firstError){await new Promise(resolve=>setTimeout(resolve,75));try{return await operation();}catch(_){throw firstError;}}
  }
  async appendRecoveryStart(runtime, workflow, turnId, userMessage) {
    if (!this.recoveryEligible(runtime, workflow)) return false;
    try {
      await this.writeRecoveryBoundary(()=>this.ordinaryRecoveryJournal.appendStarted(runtime.projectPath,{threadId:runtime.threadId,turnId,title:runtime.title,userMessage}));
      runtime.ordinaryRecoveryEnabled=true;runtime.localRecoveryDirty=false;
      return true;
    } catch (error) {
      runtime.localRecoveryDirty=true;
      this.logEvent({level:"error",category:"codex",action:"chat-recovery-start-write-failed",message:"Ход принят Codex, но его аварийная локальная отметка не записалась. Ход не будет отправлен повторно.",projectRoot:runtime.projectPath||null,data:{threadId:runtime.threadId,turnId,technicalMessage:String(error?.message||error)}});
      return false;
    }
  }
  async appendRecoveryTerminal(runtime, turnId, status, messages, error=null) {
    if (!runtime?.ordinaryRecoveryEnabled || !this.ordinaryRecoveryJournal || !turnId) return false;
    try {
      await this.writeRecoveryBoundary(()=>this.ordinaryRecoveryJournal.appendTerminal(runtime.projectPath,{threadId:runtime.threadId,turnId,status,assistantMessages:(messages||[]).filter(message=>message?.role==="assistant"),error}));
      runtime.localRecoveryDirty=false;
      return true;
    } catch (writeError) {
      runtime.localRecoveryDirty=true;
      this.logEvent({level:"error",category:"codex",action:"chat-recovery-terminal-write-failed",message:"Подтверждённый итог хода не записался в аварийную локальную копию.",projectRoot:runtime.projectPath||null,data:{threadId:runtime.threadId,turnId,status,technicalMessage:String(writeError?.message||writeError)}});
      return false;
    }
  }
  async reconcileRecoveryFromRemote(runtime, thread) {
    if(!this.ordinaryRecoveryJournal||!runtime?.threadId)return runtime;
    let recovered;
    try{recovered=await this.ordinaryRecoveryJournal.recover(runtime.projectPath,runtime.threadId);}
    catch(error){this.logEvent({level:"warn",category:"codex",action:"chat-recovery-read-failed",message:"Не удалось сверить аварийный журнал с историей Codex.",projectRoot:runtime.projectPath||null,data:{threadId:runtime.threadId,technicalMessage:String(error?.message||error)}});return runtime;}
    if(!recovered.hasJournal)return runtime;
    runtime.ordinaryRecoveryEnabled=true;runtime.recoveryPendingTurnIds=[...recovered.pendingTurnIds];
    for(const turnId of recovered.pendingTurnIds){
      const turn=(thread?.turns||[]).find(item=>String(item?.id||"")===String(turnId));
      const status=turn?.status==="completed"?"completed":turn?.status==="interrupted"?"stopped":turn?.status==="failed"?"failed":null;
      if(!status)continue;
      const itemIds=new Set((turn.items||[]).flatMap(item=>[String(item?.id||""),`activity-${String(item?.id||"")}`]));
      const messages=(runtime.messages||[]).filter(message=>message.role==="assistant"&&itemIds.has(String(message.id||"")));
      if(await this.appendRecoveryTerminal(runtime,turnId,status,messages,turn?.error||null))runtime.recoveryPendingTurnIds=runtime.recoveryPendingTurnIds.filter(id=>id!==turnId);
    }
    return runtime;
  }
  addMessage(runtime, role, text, details = {}) { const message = {id: id(role), role, text, createdAt: new Date().toISOString(), ...details}; runtime.messages.push(message); this.touchOrdinaryLiveDisplay(runtime); return message; }
  replaceMessage(runtime, messageId, patch) { runtime.messages = runtime.messages.map(message => message.id === messageId ? {...message, ...patch} : message); this.touchOrdinaryLiveDisplay(runtime); }
  bindWorkJournal(stream, owner, threadId) {
    if(!owner?.projectId||!owner?.ownerType||!owner?.ownerId)return;
    const identity={projectId:owner.projectId,ownerType:owner.ownerType,ownerId:owner.ownerId,role:owner.role||null,stage:owner.stage||null,threadId};
    stream.on("message",({turnId,itemId,text,phase,completed})=>{
      if(!completed||!String(text||"").trim()||phase==="analysis")return;
      let readable=String(text).trim();
      if(/^\s*[\[{]/u.test(readable)){
        try{const structured=JSON.parse(readable);readable=String(structured?.summary||structured?.evidence||structured?.reason||"").trim();}
        catch(_){if(readable.length>2000)return;}
      }
      if(!readable)return;
      this.emit("work-journal-event",{...identity,sourceId:`message:${turnId}:${itemId}`,type:"message",importance:phase==="final_answer"?"key":"detail",turnId,text:readable});
    });
    stream.on("activity",({turnId,itemId,stage,activity})=>{
      if(stage!=="completed"||activity?.activityType!=="command"||!["test","build","verification"].includes(activity.commandKind))return;
      const description=activityTexts(activity,stage).conciseText;
      this.emit("work-journal-event",{...identity,sourceId:`check:${turnId}:${itemId}`,type:activity.outcome==="success"?"check":"error",importance:"key",turnId,text:description});
    });
  }
  bindStreamMessages(runtime, stream, firstAssistant, details = {}) {
    const observation=runtime.managedObservation?.address.stream===stream?runtime.managedObservation:null;
    if(observation)stream.on('publicActivity',event=>managedObservation.captureActivity(this,runtime,observation,event));
    const identity=require('./native-message-binding'),threadId=runtime.threadId,token=Symbol('message-binding');
    runtime.nativeMessageBindingToken=token;
    const currentBinding=()=>runtime.threadId===threadId&&runtime.nativeMessageBindingToken===token&&(!runtime.stream||runtime.stream===stream)&&(!observation||managedObservation.current(runtime,observation));
    const attach=(messageId,value)=>managedObservation.safe(this,()=>{
      if(!currentBinding()||!value)return;
      const message=runtime.messages.find(row=>row.id===messageId);if(!message)return;
      const a=observation?.address,expected={threadId,...(a?{projectId:a.projectId,taskId:a.taskId,runId:a.runId,nativeRole:a.role}:{})};
      const clean=identity.normalize(value,expected);
      if(clean.turnId&&clean.turnId!==(stream.active?.turnId||stream.nativeStartIdentity?.turnId))return;
      if(a&&clean.nativeBinding)Object.assign(clean.nativeBinding,{projectId:a.projectId,taskId:a.taskId,runId:a.runId,nativeRole:a.role});
      const merged=identity.merge(message,clean,expected);
      Object.assign(message,merged);
      return merged;
    });
    const localIdentity=()=>{
      const started=stream.nativeStartIdentity;
      return started?.threadId===threadId?identity.make({...started,source:'native-invocation-start',provenance:'captured-start',reason:'native-item-not-recorded'}):null;
    };
    const observe=(messageId,itemId=null,turnId=null,local=false)=>managedObservation.bind(this,runtime,observation,{messageId,itemId,turnId,local});
    const commentaryMode = this.settingsService?.getSettings?.().commentaryMode || "concise";
    const messageIds = new Map();
    const activityMessageIds = new Map();
    const verifiedContent = new Set();
    const order = [];
    let firstClaimed = false;
    const create = extra => {
      if (!firstClaimed) {
        firstClaimed = true;
        // The empty local placeholder is not proof for a later thread-only item.
        managedObservation.safe(this,()=>{
          const message=runtime.messages.find(row=>row.id===firstAssistant.id);
          if(currentBinding()&&message?.nativeBinding?.source==='native-invocation-start'){
            for(const key of ['threadId','turnId','itemId','nativeBinding'])delete message[key];
            if(observation?.bindings.get(message.id)?.itemId===null)observation.bindings.delete(message.id);
          }
        });
        this.replaceMessage(runtime, firstAssistant.id, {...details, ...extra, streaming: true});
        return firstAssistant;
      }
      return this.addMessage(runtime, "assistant", "", {...details, ...extra, streaming: true});
    };
    const ensure = (itemId, index) => {
      if (messageIds.has(itemId)) return messageIds.get(itemId);
      const message = create({progressMessage: true});
      messageIds.set(itemId, message.id);
      order.splice(Math.max(0, Number(index) || 0), 0, itemId);
      return message.id;
    };
    stream.on("message", ({itemId, text, index, phase, turnId, nativeIdentity}) => {
      const commentary = phase === "commentary";
      if (commentary && commentaryMode === "none") return;
      const messageId = ensure(itemId, index);
      const current = runtime.messages.find(message => message.id === messageId);
      this.replaceMessage(runtime, messageId, {text, streaming: true, commentary, progressMessage: commentary, ...(current?.responseStartedAt ? {} : {createdAt: new Date().toISOString(), responseStartedAt: true})});
      const refs=attach(messageId,nativeIdentity||identity.make({source:'stream-notification',provenance:'unconfirmed-event',reason:'event-turn-not-recorded'}));
      if(currentBinding()&&nativeIdentity?.turnId&&refs?.turnId===nativeIdentity.turnId&&refs?.itemId===nativeIdentity.itemId){
        verifiedContent.add(messageId);observe(messageId,refs.itemId??null,refs.turnId);
      }else verifiedContent.delete(messageId);
      if (runtime.threadId !== this.activeThreadId) runtime.hasUnreadUpdates = true;
      this.queueTransientPatch(runtime,{messageId,observedAddress:observation});
    });
    stream.on("activity", ({itemId, stage, activity, turnId, nativeIdentity}) => {
      if (commentaryMode === "none") return;
      const texts = activityTexts(activity, stage);
      const text = commentaryMode === "detailed" ? texts.detailedText : texts.conciseText;
      if (!text) return;
      let messageId = activityMessageIds.get(itemId);
      if (!messageId) {
        const message = create({progressMessage: true, activityProgress: true, streaming: stage !== "completed"});
        messageId = message.id;
        activityMessageIds.set(itemId, messageId);
      }
      this.replaceMessage(runtime, messageId, {text, conciseText: texts.conciseText, detailedText: texts.detailedText, streaming: stage !== "completed", progressMessage: true, activityProgress: true, activityType: activity.activityType, activityCommandKind: activity.commandKind || null});
      const refs=attach(messageId,nativeIdentity||identity.make({source:'stream-notification',provenance:'unconfirmed-event',reason:'event-turn-not-recorded'}));
      if(currentBinding()&&nativeIdentity?.turnId&&refs?.turnId===nativeIdentity.turnId&&refs?.itemId===nativeIdentity.itemId){
        verifiedContent.add(messageId);observe(messageId,refs.itemId??null,refs.turnId);
      }else verifiedContent.delete(messageId);
      if (runtime.threadId !== this.activeThreadId) runtime.hasUnreadUpdates = true;
      this.queueTransientPatch(runtime,{messageId,observedAddress:observation});
    });
    stream.on('nativeIdentity',({itemId,nativeIdentity})=>managedObservation.safe(this,()=>{
      const messageId=activityMessageIds.get(itemId);
      if(!messageId||!currentBinding())return;
      const refs=attach(messageId,nativeIdentity);
      if(refs?.turnId===nativeIdentity.turnId&&refs?.itemId===nativeIdentity.itemId)observe(messageId,refs.itemId??null,refs.turnId);
    }));
    stream.on("codeStats", stats => {
      runtime.codeStats = {...stats};
      this.queueTransientPatch(runtime,{codeStats:true,observedAddress:observation});
    });
    stream.on("evidence", ({turnId}={}) => { void this.confirmObservedActivity(runtime,turnId); });
    return {
      finalize: response => {
        if (!order.length) {
          const finalMessage = create({progressMessage: false});
          order.push("final");
          messageIds.set("final", finalMessage.id);
        }
        const last = order.at(-1);
        for (const itemId of order) {
          const messageId = messageIds.get(itemId);
          const streamed = stream.messages.find(item => item.id === itemId);
          const commentary = streamed?.phase === "commentary";
          const current = runtime.messages.find(message => message.id === messageId);
          this.replaceMessage(runtime, messageId, {
            text: streamed?.text || (itemId === last ? response : "") || "(Codex не вернул текстовый ответ.)",
            streaming: false,
            commentary,
            progressMessage: commentary || itemId !== last,
            ...(current?.responseStartedAt ? {} : {createdAt: new Date().toISOString(), responseStartedAt: true})
          });
          if(itemId==='final'){attach(messageId,localIdentity());observe(messageId,null,null,true);}
          else if(verifiedContent.has(messageId)&&observation?.bindings.get(messageId)?.itemId===itemId)managedObservation.present(this,runtime,observation,messageId,runtime.messages.find(message=>message.id===messageId));
        }
        managedObservation.settleMessages(this,runtime,observation);
      },
      stop: () => {
        for (const messageId of messageIds.values()) this.replaceMessage(runtime, messageId, {streaming: false, stopped: true});
        for (const messageId of activityMessageIds.values()) this.replaceMessage(runtime, messageId, {streaming: false, stopped: true});
        if (!messageIds.size) {this.replaceMessage(runtime, firstAssistant.id, {streaming: false, stopped: true});if(!firstClaimed){attach(firstAssistant.id,localIdentity());observe(firstAssistant.id,null,null,true);}}
        managedObservation.settleMessages(this,runtime,observation,{stopped:true});
      }
    };
  }
  finalizeOrdinaryRouting(runtime, {messageStart, messages, response, turnId}) {
    const decision = resolveOrdinaryRoutingDecision(messages, response);
    if (!decision) return;
    // Routing is control metadata. Only its own packet may be presented as a
    // control label; other public items keep their content and native identity.
    for (const message of runtime.messages.slice(messageStart)) {
      if (message.role !== "assistant") continue;
      const packet = parseOrdinaryRoutingOutput(message.text);
      if (!packet) continue;
      this.replaceMessage(runtime, message.id, {
        text: packet.route === "ordinary" ? (packet.response || "Готово.") : lifecycleVisibleText(packet.route),
        streaming: false,
        structuredControl: true
      });
    }
    if (decision.route !== "ordinary" && !this.peekLifecycleSignal(runtime.threadId)) {
      this.lifecycleSignals.set(runtime.threadId, {kind: decision.route, threadId: runtime.threadId, turnId, callId: `structured-${turnId}`, at: new Date().toISOString()});
    }
  }
  async beginObservedOperation(runtime,{owner="ordinary-chat",taskId=null,runId=null,sessionId=null,jobId=null,jobType=null}={}){
    if(!this.operationService||!runtime?.projectPath||!runtime?.threadId)return null;
    try{
      const record=await this.operationService.accepted(runtime.projectPath,{owner,ownerRef:owner==="managed-task"?{taskId,conversationId:runtime.threadId,threadId:runtime.threadId}:owner==="project-check"?{sessionId,conversationId:runtime.threadId,threadId:runtime.threadId}:owner==="auxiliary-llm"?{jobId,jobType}:{conversationId:runtime.threadId,threadId:runtime.threadId},correlation:{threadId:runtime.threadId,taskId,runId,sessionId,jobId,jobType}});
      runtime.operationId=record.operationId;runtime.operationActivityAt=0;return record;
    }catch(error){this.logEvent("operation.accept.persist_failed",{threadId:runtime.threadId,error:String(error?.message||error)});return null;}
  }
  async confirmObservedExecutor(runtime,turnId,details={}){
    if(!runtime?.operationId||!this.operationService||!runtime.projectPath)return null;
    return this.operationService.confirmExecutor(runtime.projectPath,runtime.operationId,{threadId:runtime.threadId,turnId,taskId:details.taskId,runId:details.runId},{sourceEventId:`turn-started:${turnId}`,action:"Codex подтвердил запуск хода"}).catch(error=>{this.logEvent("operation.executor.persist_failed",{threadId:runtime.threadId,turnId,error:String(error?.message||error)});return null;});
  }
  async confirmObservedActivity(runtime,turnId){
    if(!runtime?.operationId||!this.operationService||!runtime.projectPath||!turnId||String(runtime.activeTurnId||"")!==String(turnId))return null;
    const observedAt=Date.now();
    if(observedAt-Number(runtime.operationActivityAt||0)<OBSERVED_ACTIVITY_THROTTLE_MS)return null;
    runtime.operationActivityAt=observedAt;
    return this.operationService.activity(runtime.projectPath,runtime.operationId,{stage:"executing",action:"Codex выполняет ход"}).catch(error=>{this.logEvent("operation.activity.persist_failed",{threadId:runtime.threadId,turnId,error:String(error?.message||error)});return null;});
  }
  async finishObservedOperation(runtime,result,details={}){
    if(!runtime?.operationId||!this.operationService||!runtime.projectPath)return null;
    const record=await this.operationService.terminal(runtime.projectPath,runtime.operationId,result,{sourceEventId:details.sourceEventId||`turn-terminal:${details.turnId||runtime.activeTurnId||runtime.operationId}:${result}`,turnId:details.turnId,action:details.action}).catch(error=>{this.logEvent("operation.terminal.persist_failed",{threadId:runtime.threadId,error:String(error?.message||error)});return null;});
    if(record&&runtime.threadId!==this.activeThreadId)await this.operationService.event(runtime.projectPath,record.operationId,{type:"unread-changed",sourceEventId:`unread:${record.attemptId}`,unread:true}).catch(()=>null);
    return record;
  }
  async loseObservedConfirmation(runtime,error){
    if(!runtime?.operationId||!this.operationService||!runtime.projectPath)return null;
    return this.operationService.indeterminate(runtime.projectPath,runtime.operationId,error?.code==="turn_timeout"?"Локальный таймаут: подтверждение выполнения утрачено":"Соединение прервано: ожидаем подтверждение выполнения",`transport:${runtime.operationId}:${Date.now()}`).catch(()=>null);
  }
  async requestThreadDeletionStop(runtime){
    if(!runtime?.operationId||!this.operationService||!runtime.projectPath)return false;
    const record=await this.operationService.store.get(runtime.projectPath,runtime.operationId).catch(()=>null);
    if(!record||record.result!=="none")return false;
    await this.operationService.requestStop(runtime.projectPath,runtime.operationId,{deleting:true});
    return true;
  }
  async finalizeThreadDeletion(threadId,projectRootHint=null){
    const runtime=this.runtimes.get(threadId),projectRoot=runtime?.projectPath||projectRootHint||this.projectContextService.getContext().currentProjectDirectory||null;
    await this.historyService.delete(threadId);await this.registry.remove(projectRoot,threadId);this.clearOrdinaryQueue(threadId);this.runtimes.delete(threadId);this.eventRouter.remove(threadId);this.history.threads=this.history.threads.filter(thread=>thread.id!==threadId);
    await this.usageStatisticsService?.deleteThread(projectRoot,threadId).catch(()=>{});
    await this.ordinaryRecoveryJournal?.removeThread?.(projectRoot,threadId).catch(()=>{});
    if(projectRoot)await this.operationService?.deleteOwnerHistory(projectRoot,record=>record.ownerRef?.threadId===threadId||record.correlation?.threadId===threadId).catch(()=>0);
    if(this.activeThreadId===threadId)return this.createNewChatDraft("Чат удалён после подтверждённой остановки.");
    return this.publish();
  }
  async addBridgeMessage(runtime, role, text, details = {}) {
    const message = this.addMessage(runtime, role, text, {...details, managedTaskBridge: true});
    await this.registry.addBridgeMessage(runtime.projectPath, runtime.threadId, message);
    return message;
  }
  async prepareManagedTaskRequest(value) {
    const payload = typeof value === "object" && value ? value : {text: value};
    const text = String(payload.text || "").trim();
    if (!text && !this.attachmentService.list().length && !canvasSnapshotHasSelection(payload.canvasContext)) {
      throw userError("empty_message", "Введите сообщение, выберите капсулу или добавьте вложение.", "Managed task message is empty.");
    }
    await this.ensureConnected();
    const context = await this.prepareCanvasContext(payload.canvasContext);
    const ordinaryInstructionSet=await this.ordinaryInstructionsFor(this.active(),{captureNew:true});
    const workflow = await this.workflowContext("ordinary",null,ordinaryInstructionSet);
    const accessMode = this.getAccessMode();
    const dynamicTools = this.ordinaryCanvasTools();
    const policy = this.permissionPolicyService.build(accessMode, {
      cwd: workflow.instructionRoot || workflow.controlPlaneRoot || null,
      controlPlaneRoot: workflow.controlPlaneRoot || null
    });
    const catalog = this.modelCatalogService.getState();
    const model = this.selectedCatalogModel(catalog);
    const resumingExistingThread = Boolean(this.activeThreadId);
    const runtime = await this.ensureRuntimeForFirstMessage(policy, model?.id, {
      ...workflow,
      dynamicTools,
      ordinaryWorkspace:false,
      developerInstructions: ordinaryInstructionSet?mergeInstructions(workflow.developerInstructions,policy.developerInstructions):policy.developerInstructions || ""
    });
    if (resumingExistingThread) {
      await resumeWithInstructionSource(this.historyService, runtime.threadId, {
        dynamicTools,
        developerInstructions: ordinaryInstructionSet?mergeInstructions(workflow.developerInstructions,policy.developerInstructions):policy.developerInstructions || "",
        cwd: workflow.instructionRoot || policy.cwd,
        config: workflow.config
      }, this.validatedInstructionThreads?.has(runtime.threadId) ? null : workflow.instructionSource);
    }
    if (workflow.instructionSource) this.validatedInstructionThreads.add(runtime.threadId);
    if (runtime.projectPath && this.canvasDocumentAccessService) {
      this.canvasDocumentAccessService.grant(runtime.threadId, {
        projectRoot: runtime.projectPath,
        selectedCapsuleIds: context.package?.selection?.selectedCapsuleIds || [],
        selectedGroupIds: context.package?.selection?.selectedGroupIds || [],
        revision: context.package?.source?.revision || null,
        accessMode
      });
    }
    const priorUserMessages = runtime.messages
      .filter(message => message.role === "user" && !message.workflowTurn && !message.managedTaskBridge)
      .map(message => String(message.text || "").trim())
      .filter(Boolean);
    const priorAttachments = runtime.messages
      .filter(message => message.role === "user" && !message.workflowTurn && !message.managedTaskBridge)
      .flatMap(message => message.attachments || []);
    const priorCanvasContext = [...runtime.messages].reverse()
      .find(message => message.role === "user" && !message.workflowTurn && !message.managedTaskBridge && message.canvasContext)
      ?.canvasContext || null;
    return {
      threadId: runtime.threadId,
      text: text || "Контекст Canvas",
      userMessages: [...priorUserMessages, text || "Контекст Canvas"],
      replyTo: text ? normalizeReplyTo(payload.replyTo) : null,
      canvasContext: context.package || priorCanvasContext,
      warnings: context.warnings,
      attachments: [...priorAttachments, ...this.attachmentService.takeForTask()],
      state: this.publish()
    };
  }
  async managedTaskTranscript({task, action = "start", threadId = null, text, canvasContext = null, warnings = [], attachments = [], replyTo = null}) {
    await this.ensureConnected();
    let runtime = threadId ? this.runtimes.get(threadId) : null;
    if (!runtime && threadId) {
      const read = await this.historyService.read(threadId);
      const bridge = await this.registry.bridgeMessages(this.projectContextService.getContext().currentProjectDirectory || null, threadId);
      runtime = this.runtimeFromThread(read.thread, [...read.messages, ...bridge]);
      this.runtimes.set(threadId, runtime);
      this.eventRouter.register(runtime);
    }
    if (!runtime) {
      const catalog = this.modelCatalogService.getState(), model = this.selectedCatalogModel(catalog);
      runtime = await this.ensureRuntimeForFirstMessage(this.permissionPolicyService.build(this.getAccessMode()), model?.id,{ordinaryWorkspace:false});
    }
    const requestText = String(text || "Контекст Canvas").trim() || "Контекст Canvas";
    await this.addBridgeMessage(runtime, "user", requestText, {attachments, canvasContext, warnings, ...(replyTo ? {replyTo} : {}), managedTask: {id: task.id, status: task.status}});
    if (runtime.title === "Новый чат") { runtime.title = require("./thread-title-service").makeThreadTitle(requestText); this.historyService.setInitialName(runtime.threadId, requestText).catch(() => {}); }
    const notices = {
      start: `Умная память: создана задача ${task.id}. Ход работы и итог появятся здесь.`,
      continue: `Умная память: задача ${task.id} продолжена с сохранённого места.`,
      restart: `Умная память: для задачи ${task.id} начат новый проход.`
    };
    await this.addBridgeMessage(runtime, "system", notices[action] || notices.start, {managedTask: {id: task.id, status: task.status}});
    return {threadId: runtime.threadId, state: this.publish()};
  }
  async managedTaskEvent({threadId, taskId, taskThreadId = null, role = "system", text, status = null}) {
    if (!threadId) return this.getState();
    let runtime = this.runtimes.get(threadId);
    if (!runtime) {
      const read = await this.historyService.read(threadId);
      const bridge = await this.registry.bridgeMessages(this.projectContextService.getContext().currentProjectDirectory || null, threadId);
      runtime = this.runtimeFromThread(read.thread, [...read.messages, ...bridge]);
      this.runtimes.set(threadId, runtime); this.eventRouter.register(runtime);
    }
    await this.addBridgeMessage(runtime, role, String(text || ""), {managedTask: {id: taskId, status, threadId: taskThreadId || null}});
    if (threadId !== this.activeThreadId) runtime.hasUnreadUpdates = true;
    return this.publish();
  }
  runtimeFromThread(thread, messages = []) { return {threadId: thread.id, title: thread.name || thread.preview || "Новый чат", messages, status: "idle", activeTurnId: null, hasUnreadUpdates: false, stream: null, stopRequested:false, stopRequestedAt:null, stopReconcileTimer:null, stopRequestPromise:null, approvalHint:false, turnReconcileTimer:null, turnReconcilePromise:null, turnReconcileKey:null, turnReconcileAttempt:0, turnReconcileConfig:null, turnReconciliation:null, projectPath: this.projectContextService.getContext().currentProjectDirectory || null, activeCanvasContext: emptyActiveCanvasContext(), activeCanvasContextHydrated: false, documentReferences:[], documentReferencesHydrated:false, threadMaterials:[], threadMaterialsHydrated:false, error: null, codeStats: {files: 0, additions: 0, deletions: 0}}; }
  async ensureConnected() { await this.connectionService.ensureReady(); await this.settingsService.load(); if (["idle","loading"].includes(this.modelCatalogService.status)) await this.modelCatalogService.refresh(); }
  async loadModels() { await this.settingsService.load(); const load = this.modelCatalogService.refresh(); this.publish(); await load; return this.publish(); }
  async updateSettings(patch) {
    await this.settingsService.load();
    const candidate={...patch};delete candidate.confirmFullAccess;
    if(patch.accessMode==="fullAccess"){
      if(!patch.confirmFullAccess)return this.reportError(userError("full_access_confirmation", "Полный доступ требует отдельного подтверждения.", "Full access confirmation missing."));
      delete candidate.accessMode;
    }
    if(patch.modelId!==undefined||patch.reasoningEffort!==undefined){
      const saved=this.settingsService.getSettings(),model=this.exactConfiguredModel(candidate.modelId===undefined?saved.modelId:candidate.modelId);
      if(model){const effort=this.modelCatalogService.resolveEffort(model,candidate.reasoningEffort===undefined?saved.reasoningEffort:candidate.reasoningEffort);candidate.reasoningEffort=effort;}
    }
    if(Object.keys(candidate).length)await this.settingsService.update(candidate);
    if(patch.accessMode==="fullAccess"){this.sessionAccessMode="fullAccess";this.sessionAccessGeneration=crypto.randomUUID();}
    else if(patch.accessMode!==undefined){this.sessionAccessMode=null;this.sessionAccessGeneration=null;}
    if (!this.isActiveBusy()) this.clearRuntimeError(this.active());
    return this.publish();
  }
  setImplementationThreadCreatedHandler(handler) { this.implementationThreadCreatedHandler = typeof handler === "function" ? handler : null; }
  setIdeaArchitectMessageHandler(handler) { this.ideaArchitectMessageHandler = typeof handler === "function" ? handler : null; }
  setIdeaArchitectGenerationChangeHandler(handler) { this.ideaArchitectGenerationChangeHandler = typeof handler === "function" ? handler : null; }
  async createNewChatDraft(note = null,{preserveAttachments=false}={}) {
    const context=this.projectContextService.getContext(),previousIdeaScope=this.ideaArchitectScope?{...this.ideaArchitectScope}:null,previousRuntime=previousIdeaScope?.threadId?this.runtimes.get(previousIdeaScope.threadId):this.active();
    if(previousIdeaScope){if(runtimeHasActiveWork(previousRuntime)||this.ideaArchitectTurns?.has?.(this.ideaArchitectScopeIdentity(previousIdeaScope)))this.rememberDetachedIdeaArchitectScope(previousIdeaScope);else{this.ideaMaterialReaders?.delete?.(previousIdeaScope.threadId);this.ideaArchiveOpeners?.delete?.(previousIdeaScope.threadId);}this.ideaArchitectScope={...previousIdeaScope,scopeSessionId:id('idea-scope'),threadId:null};}
    this.activeThreadId=null;this.restoreNotice=null;this.pendingProjectRestoreAfterConnection=false;this.connectionRestoreRetryAttempt=0;
    const created=draft();created.projectPath=context.currentProjectDirectory||null;created.workingRoot=context.workingRoot||created.projectPath;this.draft=created;
    if(!preserveAttachments)this.attachmentService.clear();
    const current=()=>this.active()===created;
    if(current())await this.registry.setPendingImplementationContext?.(created.projectPath,null,{ifCurrent:current});
    await this.registry.setActive(created.projectPath,null,{ifCurrent:current});
    if(!previousIdeaScope&&created.projectPath&&this.materialRootProvider&&this.projectIdForSourceReadonly?.(created.projectPath))await this.ensureOrdinaryWorkspaceForRuntime(created);
    if(note)this.addMessage(created,'system',note);if(current())this.view='conversation';return this.publish();
  }
  async createImplementationChatDraft(value, {onThreadCreated = null} = {}) {
    const context = normalizeImplementationContext(value);
    if (!context) throw userError("implementation_context_invalid", "Canvas не смог подготовить контекст реализации.", "Invalid implementation context.");
    this.activeThreadId = null;
    this.draft = draft();
    const projectContext=this.projectContextService.getContext();
    this.draft.projectPath = projectContext.currentProjectDirectory || null;
    this.draft.workingRoot=projectContext.workingRoot||this.draft.projectPath;
    this.draft.title = context.title || "Реализация";
    this.draft.implementationContext = context;
    this.draft.onImplementationThreadCreated = typeof onThreadCreated === "function" ? onThreadCreated : null;
    this.attachmentService.clear();
    await this.registry.setPendingImplementationContext?.(this.draft.projectPath,context);
    await this.registry.setActive?.(this.draft.projectPath,null);
    this.addMessage(this.draft, "system", `Подготовлен контекст проверенной фазы ${context.sourceStage}, rev ${context.sourceRevision}: ${context.documents.length} документов. Codex ещё не запущен — напишите первое сообщение.`);
    this.view = "conversation";
    return this.publish();
  }
  async loadHistory({archived = this.history.archived, cursor = null, searchTerm = this.history.searchTerm} = {}) { try { await this.ensureConnected(); const page = await this.historyService.list({archived, cursor, searchTerm}); const combined = cursor ? [...this.history.threads, ...page.threads] : page.threads; const seen = new Set(); const threads = combined.filter(thread => { const key = thread.taskGroup ? `task:${thread.taskId}` : `thread:${thread.id}`; if (seen.has(key)) return false; seen.add(key); return true; }); this.history = {threads, nextCursor: page.nextCursor, archived, searchTerm: searchTerm || ""}; return this.publish(); } catch (error) { return this.reportError(error); } }
  async hydrateRestoredRuntime(runtime) {
    await this.hydrateActiveCanvasContext(runtime);
    await this.hydrateImplementationContext(runtime);
    await this.hydrateDocumentReferences(runtime);
    await this.hydrateThreadMaterials(runtime);
    this.restoreCanvasGrant(runtime);
    return runtime;
  }
  async cachedRuntime(threadId, projectPath) {
    const snapshot = typeof this.registry?.threadSnapshot === "function" ? await this.registry.threadSnapshot(projectPath, threadId) : null;
    const recovered = this.ordinaryRecoveryJournal ? await this.ordinaryRecoveryJournal.recover(projectPath,threadId,snapshot).catch(error=>{this.logEvent({level:"warn",category:"codex",action:"chat-recovery-read-failed",message:"Не удалось прочитать аварийный журнал обычного чата.",projectRoot:projectPath,data:{threadId,technicalMessage:String(error?.message||error)}});return null;}) : null;
    const local = recovered?.hasJournal ? recovered : snapshot;
    if (!local) return null;
    const bridge = await this.registry.bridgeMessages(projectPath, threadId);
    const seen = new Set((local.messages || []).map(message => message?.id).filter(Boolean));
    const messages = [...(local.messages || []), ...bridge.filter(message => !message?.id || !seen.has(message.id))];
    const runtime = this.runtimeFromThread({id:threadId,name:local.title}, messages);
    runtime.projectPath = projectPath;
    runtime.workingRoot=projectPath;
    runtime.restoredFromCache = true;
    runtime.ordinaryRecoveryEnabled=Boolean(recovered?.hasJournal);
    runtime.recoveryPendingTurnIds=recovered?.pendingTurnIds||[];
    if(recovered?.corrupt)this.logEvent({level:"warn",category:"codex",action:"chat-recovery-tail-incomplete",message:"Аварийный журнал чата содержит незавершённый хвост; восстановлены только подтверждённые целые записи.",projectRoot:projectPath,data:{threadId}});
    this.runtimes.set(threadId, runtime);
    this.eventRouter.register(runtime);
    await this.hydrateRestoredRuntime(runtime);
    return runtime;
  }
  async deferThreadRestore(error, {threadId, projectPath, runtime = null} = {}) {
    const normalized = toCodexError(error);
    const previousNoticeKey = this.restoreNotice ? `${this.restoreNotice.threadId || ""}:${this.restoreNotice.code || ""}:${this.restoreNotice.technicalMessage || ""}` : null;
    runtime = runtime || this.runtimes.get(threadId) || await this.cachedRuntime(threadId, projectPath).catch(() => null);
    if (!runtime) {
      runtime = this.runtimeFromThread({id:threadId,name:"Сохранённый чат"}, []);
      runtime.projectPath = projectPath;
      runtime.restoredFromCache = true;
      this.runtimes.set(threadId, runtime);
      this.eventRouter.register(runtime);
      await this.hydrateRestoredRuntime(runtime).catch(() => {});
    }
    await this.persistThreadSnapshot(runtime).catch(snapshotError => this.logEvent({level:"warn",category:"codex",action:"chat-snapshot-write-failed",message:"Не удалось обновить локальную копию чата перед отложенным восстановлением.",projectRoot:projectPath,data:{threadId,technicalMessage:String(snapshotError?.message || snapshotError)}}));
    runtime.status = "idle";
    runtime.error = null;
    runtime.stream = null;
    runtime.activeTurnId = null;
    runtime.hasUnreadUpdates = false;
    this.activeThreadId = threadId;
    this.view = "conversation";
    await this.registry.setActive(projectPath, threadId).catch(() => {});
    this.restoreNotice = {
      threadId,
      code: normalized.code,
      userMessage: runtime.messages?.length
        ? "Чат загружен из локальной копии. Подключение Codex будет повторено автоматически."
        : "Пространство открыто, но Codex пока не вернул историю чата. Подключение будет повторено автоматически.",
      technicalMessage: normalized.technicalMessage,
      recoverable: true
    };
    this.pendingProjectRestoreAfterAuthentication = normalized.code === "authentication_required";
    this.pendingProjectRestoreAfterConnection = normalized.code !== "authentication_required";
    const noticeKey = `${threadId || ""}:${normalized.code || ""}:${normalized.technicalMessage || ""}`;
    if (noticeKey !== previousNoticeKey) this.logEvent({level:"warn",category:"codex",action:"chat-restore-deferred",message:this.restoreNotice.userMessage,projectRoot:projectPath,data:{threadId,code:normalized.code,technicalMessage:normalized.technicalMessage,recoverable:normalized.recoverable}});
    if (this.pendingProjectRestoreAfterConnection) this.scheduleConnectionRestore();
    const state = this.publish();
    this.scheduleOrdinaryQueue(threadId);
    return state;
  }
  async readThreadForRestore(threadId) {
    try {
      return await this.historyService.read(threadId);
    } catch (error) {
      // Recent Codex Desktop App Servers keep remote threads out of their
      // in-memory session until thread/resume is called.  Reading first then
      // produces "thread not loaded" forever, even though the chat itself is
      // healthy and available.  Load it once, then read its complete history.
      if (!isThreadNotLoadedError(error)) throw error;
      const context = this.projectContextService.getContext();
      await this.historyService.resume(threadId, {cwd: context.codexWorkingDirectory || context.workingRoot || undefined});
      return this.historyService.read(threadId);
    }
  }
  async recoverMissingRemoteThread(error, {threadId, projectPath, runtime = null} = {}) {
    runtime = runtime || this.runtimes.get(threadId) || await this.cachedRuntime(threadId, projectPath).catch(() => null);
    const hasLocalCopy = Boolean(runtime?.messages?.length);
    if (runtime) await this.persistThreadSnapshot(runtime).catch(() => {});
    let available = {threads: [], nextCursor: null};
    try {
      available = await this.historyService.list({archived:false, includeAvailable:true});
    } catch (listError) {
      this.logEvent({level:"warn",category:"codex",action:"chat-recovery-list-failed",message:"Не удалось получить список доступных чатов Codex Desktop для восстановления.",projectRoot:projectPath,data:{threadId,technicalMessage:String(listError?.technicalMessage || listError?.message || listError)}});
    }
    // Do not clear or replace the remembered id. A missing id must never
    // silently become a new server chat: the user chooses a real Desktop chat.
    if (!runtime) {
      this.activeThreadId = null;
      this.draft = draft();
      this.draft.projectPath = projectPath || null;
      this.addMessage(this.draft, "system", "Сохранённый чат сейчас не найден в Codex Desktop. Выберите один из доступных чатов.");
    } else {
      this.activeThreadId = threadId;
      this.runtimes.set(threadId, runtime);
    }
    this.history = {threads: available.threads || [], nextCursor: available.nextCursor || null, archived:false, searchTerm:""};
    this.pendingProjectRestoreAfterAuthentication = false;
    this.pendingProjectRestoreAfterConnection = false;
    this.connectionRestoreRetryAttempt = 0;
    this.view = "conversation";
    this.restoreNotice = {
      threadId,
      code:"remote_thread_missing",
      userMessage:hasLocalCopy
        ? "Сохранённый чат не найден в Codex Desktop. Его локальная копия показана; выберите реальный чат Desktop для продолжения."
        : "Сохранённый чат не найден в Codex Desktop. Выберите реальный чат Desktop для продолжения.",
      technicalMessage:toCodexError(error).technicalMessage,
      recoverable:false,
      requiresSelection:true,
      availableCount:(available.threads || []).length,
      hasLocalCopy
    };
    this.logEvent({level:"warn",category:"codex",action:"chat-restore-remote-thread-missing",message:"Сохранённый id не найден в Codex Desktop; открыт выбор доступных чатов без создания нового чата.",projectRoot:projectPath,data:{threadId,technicalMessage:toCodexError(error).technicalMessage,hasLocalCopy,availableCount:(available.threads || []).length}});
    return this.publish();
  }
  async openThread(threadId, options = {}) {
    const projectPath = this.projectContextService.getContext().currentProjectDirectory || null;
    let runtime = this.runtimes.get(threadId) || null;
    try {
      if(!options.skipOwnerCheck&&typeof this.registry?.assertThreadOwner==="function")await this.registry.assertThreadOwner(projectPath,threadId,"ordinary");
      if (this.activeThreadId === threadId && !options.forceRemote) {
        this.view = "conversation";
        const state = this.publish();
        this.scheduleOrdinaryQueue(threadId);
        return state;
      }
      if (!runtime && options.cacheFirst) {
        runtime = await this.cachedRuntime(threadId, projectPath);
        if (runtime) {
          this.activeThreadId = threadId;
          this.view = "conversation";
          this.publish();
        }
      }
      await this.ensureConnected();
      if (!runtime || options.forceRemote || runtime.restoredFromCache) {
        const read = await this.readThreadForRestore(threadId);
        const bridge = await this.registry.bridgeMessages(projectPath, threadId);
        runtime = this.runtimeFromThread(read.thread, [...read.messages, ...bridge]);
        runtime.projectPath = projectPath;
        this.runtimes.set(threadId, runtime);
        this.eventRouter.register(runtime);
        await this.reconcileRecoveryFromRemote(runtime,read.thread);
      }
      await this.hydrateRestoredRuntime(runtime);
      const selectedContext=this.projectContextService.getContext();
      if(selectedContext.currentProjectDirectory===runtime.projectPath)runtime.workingRoot=selectedContext.workingRoot||runtime.workingRoot||runtime.projectPath;
      if(options.resume!==false){
        const selection=await this.ordinaryInstructionsFor(runtime);
        let workflow=await this.workflowContext('ordinary',runtime.projectPath,selection);
        const implementation=runtime.implementationContext;
        if(implementation)workflow=this.ordinaryImplementationWorkflow(workflow,selection);
        const accessMode=ordinaryTurnAccessMode(workflow.enabled,this.getAccessMode());
        const toolHints=this.canvasToolHints(runtime.activeCanvasContext);
        const dynamicTools=[...workflow.dynamicTools,...this.canvasToolsForAccess(accessMode,toolHints,runtime.projectPath),...(implementation?IMPLEMENTATION_CONTEXT_TOOLS:[])];
        const workingRoot=implementation?.workingRoot||runtime.workingRoot||runtime.projectPath||undefined;
        const developerInstructions=mergeInstructions(selection?workflow.developerInstructions:'',implementationContextInstructions(implementation));
        await resumeWithInstructionSource(this.historyService,threadId,{
          cwd:workflow.instructionRoot||workingRoot,dynamicTools,developerInstructions,config:workflow.config
        },workflow.instructionSource);
        if(workflow.instructionSource)this.validatedInstructionThreads.add(threadId);
      }
      this.activeThreadId = threadId;
      runtime.hasUnreadUpdates = false;
      runtime.restoredFromCache = false;
      runtime.error = null;
      await this.registry.setActive(runtime.projectPath, threadId);
      await this.persistThreadSnapshot(runtime).catch(() => {});
      this.restoreNotice = null;
      this.pendingProjectRestoreAfterConnection = false;
      this.connectionRestoreRetryAttempt = 0;
      this.view = "conversation";
      const state=this.publish();
      this.scheduleOrdinaryQueue(threadId);
      return state;
    } catch (error) {
      if (options.deferOnFailure && isMissingRemoteThreadError(error)) {
        return this.recoverMissingRemoteThread(error, {threadId, projectPath, runtime});
      }
      if (options.deferOnFailure) {
        const state = await this.deferThreadRestore(error, {threadId, projectPath, runtime});
        this.restartConnectionAfterRestoreFailure(error);
        return state;
      }
      return this.reportError(error);
    }
  }
  restoreProject() {
    // Renderer startup and project activation may both request a restore. Keep
    // them ordered so an older read cannot commit after a newer chat handoff.
    const previous = this.projectRestorePromise || Promise.resolve();
    const queued = previous.catch(() => {}).then(() => this.performProjectRestore()).catch(error => this.deferProjectRestoreFailure(error));
    this.projectRestorePromise = queued;
    return queued;
  }
  async deferProjectRestoreFailure(error) {
    const projectPath = this.projectContextService.getContext().currentProjectDirectory || null;
    let record = null;
    try { record = await this.registry.get(projectPath); } catch (_) {}
    if (record?.activeThreadId) return this.deferThreadRestore(error, {threadId:record.activeThreadId,projectPath});
    const normalized = toCodexError(error);
    this.restoreNotice = {code:normalized.code,userMessage:"Пространство открыто, но восстановление чата временно недоступно.",technicalMessage:normalized.technicalMessage,recoverable:true};
    this.logEvent({level:"warn",category:"codex",action:"chat-restore-failed",message:this.restoreNotice.userMessage,projectRoot:projectPath,data:{code:normalized.code,technicalMessage:normalized.technicalMessage}});
    return this.publish();
  }
  async performProjectRestore() {
    const projectPath = this.projectContextService.getContext().currentProjectDirectory || null;
    if(this.ideaArchitectScope&&!this.detachIdeaArchitectForProjectSwitch(projectPath))return this.publish();
    await this.reconcileConversationOwners(projectPath);
    await this.restoreOrdinaryQueues(projectPath);
    const record = await this.registry.get(projectPath);
    if (!record.activeThreadId) {
      const pending=normalizeImplementationContext(record.pendingImplementationContext||await this.registry.pendingImplementationContext?.(projectPath));
      if(pending)return this.createImplementationChatDraft(pending);
      return this.createNewChatDraft(null,{preserveAttachments:true});
    }
    try {
      const wasDeferredForAuthentication = this.pendingProjectRestoreAfterAuthentication;
      const wasDeferredForConnection = this.pendingProjectRestoreAfterConnection;
      const state = await this.openThread(record.activeThreadId, {cacheFirst:true,forceRemote:true,deferOnFailure:true});
      if ((state?.restoreNotice?.code || state?.error?.code) === "authentication_required") {
        this.pendingProjectRestoreAfterAuthentication = true;
        this.logEvent({level:"info",category:"codex",action:"chat-restore-deferred-auth",message:"Восстановление чата отложено до подтверждения авторизации.",projectRoot:projectPath,data:{threadId:record.activeThreadId}});
        return state;
      }
      if (state?.restoreNotice) return state;
      this.pendingProjectRestoreAfterAuthentication = false;
      this.pendingProjectRestoreAfterConnection = false;
      if (wasDeferredForAuthentication) this.logEvent({level:"info",category:"codex",action:"chat-restore-auth-recovered",message:"Чат восстановлен после подтверждения авторизации.",projectRoot:projectPath,data:{threadId:record.activeThreadId}});
      else if (wasDeferredForConnection) this.logEvent({level:"info",category:"codex",action:"chat-restore-connection-recovered",message:"Связь с Codex восстановлена, история чата обновлена.",projectRoot:projectPath,data:{threadId:record.activeThreadId}});
      return state;
    }
    catch (error) {
      if (error?.code === "authentication_required") {
        this.pendingProjectRestoreAfterAuthentication = true;
        this.logEvent({level:"info",category:"codex",action:"chat-restore-deferred-auth",message:"Восстановление чата отложено до подтверждения авторизации.",projectRoot:projectPath,data:{threadId:record.activeThreadId}});
        return this.reportError(error);
      }
      return this.deferThreadRestore(error, {threadId:record.activeThreadId,projectPath});
    }
  }
  async restoreOrdinaryProject() {
    const projectPath=this.projectContextService.getContext().currentProjectDirectory||null;
    if(this.ideaArchitectScope&&!this.detachIdeaArchitectForProjectSwitch(projectPath))return this.publish();
    await this.reconcileConversationOwners(projectPath);
    await this.restoreOrdinaryQueues(projectPath);
    const record=await this.registry.get(projectPath);
    if(record.activeThreadId)return this.openThread(record.activeThreadId);
    if(this.isActiveBusy())return this.publish();
    this.activeThreadId=null;
    this.draft=draft();
    this.draft.projectPath=projectPath;
    this.view="conversation";
    return this.publish();
  }
  async ensureRuntimeForFirstMessage(policy, modelId, options = {}, target = null) {
    const sourceRuntime=target?.runtime||this.active();
    const withWorkspace=Boolean(options.ordinaryWorkspace!==false&&!this.ideaArchitectScope&&!this.managedThreads?.has(sourceRuntime?.threadId)&&sourceRuntime?.projectPath&&this.materialRootProvider&&this.projectIdForSourceReadonly?.(sourceRuntime.projectPath));
    const carryOrdinaryWorkspace=withWorkspace||Boolean(!sourceRuntime?.threadId&&!this.ideaArchitectScope&&sourceRuntime?.ordinaryWorkspaceId&&sourceRuntime?.outgoingWorkspacePath);
    if (sourceRuntime?.threadId) {
      if(withWorkspace&&sourceRuntime.ordinaryWorkspaceId&&!sourceRuntime.ordinaryWorkspaceRegistered){await this.registry.add(sourceRuntime.projectPath,sourceRuntime.threadId,{ordinaryWorkspaceId:sourceRuntime.ordinaryWorkspaceId,makeActive:()=>this.active()===sourceRuntime});sourceRuntime.ordinaryWorkspaceRegistered=true;}
      if(withWorkspace)await this.ensureOrdinaryWorkspaceForRuntime(sourceRuntime);return sourceRuntime;
    }
    if(withWorkspace)await this.ensureOrdinaryWorkspaceForRuntime(sourceRuntime);
    const selectedAtStart=sourceRuntime;
    const projectContext=target?.context||this.projectContextService.getContext();
    const carriedMessages = [...(sourceRuntime?.messages || [])];
    const threadService = new CodexThreadService({rpc: this.connectionService.getRpc(), config: this.config});
    // A fresh thread has no rollout yet and therefore cannot be resumed before
    // its first turn. The App Server receives cwd/developerInstructions in
    // thread/start and performs native instruction discovery when the first
    // turn is started. The instructionSources field is advisory here and must
    // not block a valid new chat.
    const result = await threadService.start(policy, modelId, options);
    const threadId = result?.thread?.id;
    if (!threadId) throw userError("thread_start_invalid", "Не удалось создать новый чат.", "thread/start returned no thread id.");
    const runtime = this.runtimeFromThread(result.thread);
    if (carriedMessages.length) runtime.messages = carriedMessages;
    runtime.projectPath = sourceRuntime?.projectPath || projectContext.currentProjectDirectory || null;
    runtime.workingRoot=sourceRuntime?.workingRoot||projectContext.workingRoot||runtime.projectPath;
    if(carryOrdinaryWorkspace){runtime.ordinaryWorkspaceId=sourceRuntime.ordinaryWorkspaceId;runtime.outgoingWorkspacePath=sourceRuntime.outgoingWorkspacePath;}
    this.runtimes.set(runtime.threadId, runtime);
    this.eventRouter.register(runtime);
    if (options.instructionSource) {
      if (!this.validatedInstructionThreads) this.validatedInstructionThreads = new Set();
      this.validatedInstructionThreads.add(runtime.threadId);
    }
    // Saving a background result must not replace a subsequently selected tab.
    if(this.active()===selectedAtStart)this.activeThreadId = runtime.threadId;
    await this.registry.add(runtime.projectPath, runtime.threadId,{...(carryOrdinaryWorkspace?{ordinaryWorkspaceId:runtime.ordinaryWorkspaceId}:{}),...(options.ordinaryInstructionSet?{ordinaryInstructionSet:options.ordinaryInstructionSet}:{}),makeActive:()=>this.active()===runtime});
    if(carryOrdinaryWorkspace)runtime.ordinaryWorkspaceRegistered=true;
    return runtime;
  }
  async hydrateActiveCanvasContext(runtime){
    if(!runtime?.threadId||runtime.activeCanvasContextHydrated)return runtime?.activeCanvasContext||emptyActiveCanvasContext();
    const stored=await this.registry?.activeCanvasContext?.(runtime.projectPath,runtime.threadId);
    let active=stored?normalizeActiveCanvasContext(stored):emptyActiveCanvasContext();
    if(!stored){
      for(const message of runtime.messages||[]){
        if(!message?.canvasContext||message.canvasContextCommitted===false)continue;
        active=applyCanvasContextPackage(active,message.canvasContext,{sourceMessageId:message.id,now:message.createdAt||new Date().toISOString()}).context;
      }
      if(active.refs.length)await this.registry?.setActiveCanvasContext?.(runtime.projectPath,runtime.threadId,active);
    }
    runtime.activeCanvasContext=active;
    runtime.activeCanvasContextHydrated=true;
    return active;
  }
  async hydrateDocumentReferences(runtime){
    await this.hydrateObservedOperation(runtime);
    if(!runtime?.threadId||runtime.documentReferencesHydrated)return runtime?.documentReferences||[];
    runtime.documentReferences=mergeDocumentReferences(await this.registry?.documentReferences?.(runtime.projectPath,runtime.threadId)||[]);
    runtime.documentReferencesHydrated=true;
    return runtime.documentReferences;
  }
  async hydrateThreadMaterials(runtime){
    if(!runtime?.threadId||runtime.threadMaterialsHydrated)return runtime?.threadMaterials||[];
    const stored=await this.registry?.threadMaterials?.(runtime.projectPath,runtime.threadId)||[];
    runtime.threadMaterials=await Promise.all(stored.map(async item=>{
      if(!item?.sourcePath)return {...item,available:Boolean(item?.documentId),unavailableReason:item?.documentId?null:"У материала нет доступного файла."};
      try{const info=await fs.lstat(item.sourcePath);const available=info.isFile()&&!info.isSymbolicLink();return {...item,available,unavailableReason:available?null:"Путь больше не указывает на обычный файл."};}
      catch(error){return {...item,available:false,unavailableReason:error?.code==="ENOENT"?"Файл больше не доступен по сохранённой ссылке.":"Не удалось проверить доступность файла."};}
    }));
    runtime.threadMaterialsHydrated=true;
    return runtime.threadMaterials;
  }
  async persistSentMaterials(runtime,messageId,prepared=[]){
    if(!runtime?.threadId||!prepared.length)return [];
    const records=[];
    for(const item of prepared){
      let sourcePath=item.sourcePath||null;
      if(!sourcePath&&item.delivery==="embedded_copy"&&item.stagedPath&&this.materialRootProvider){
        const root=this.materialRootProvider(runtime.projectPath),directory=path.join(root,"sent",String(runtime.threadId).replace(/[^\p{L}\p{N}._-]/gu,"_"),String(messageId).replace(/[^\p{L}\p{N}._-]/gu,"_"));
        await fs.mkdir(directory,{recursive:true});
        sourcePath=path.join(directory,`${String(item.id).replace(/[^\p{L}\p{N}._-]/gu,"_")}_${path.basename(item.name||"material")}`);
        await fs.copyFile(item.stagedPath,sourcePath);
      }
      if(!sourcePath&&!item.documentId)continue;
      records.push({materialId:String(item.id),messageId,name:item.name||path.basename(sourcePath||"")||"Материал",kind:item.kind||"file",size:Number(item.size)||0,sourcePath,documentId:item.documentId||null,delivery:item.delivery||"live_reference",origin:item.origin||"manual",createdAt:new Date().toISOString(),excludedAt:null});
    }
    runtime.threadMaterials=await this.registry?.appendThreadMaterials?.(runtime.projectPath,runtime.threadId,messageId,records)||records;
    runtime.threadMaterialsHydrated=true;
    return records;
  }
  async assertMaterialMutationAllowed(){
    const runtime=this.active();
    await this.assertOrdinaryLibraryWritable?.(runtime);
    if(runtime?.status==="running"||runtime?.stream?.active)throw userError("material_mutation_locked","Дождитесь завершения ответа: во время генерации материалы доступны только для просмотра.","Material mutation is locked while the ordinary turn is active.");
    const guarded=await this.materialMutationGuard?.();
    if(guarded?.blocked)throw userError("material_mutation_locked",guarded.userMessage||"Дождитесь завершения активного исполнения Умной памяти.",guarded.technicalMessage||"Material mutation is locked by active managed work.");
  }
  async excludeThreadMaterial(materialId){
    await this.assertMaterialMutationAllowed();
    const runtime=this.active();if(!runtime?.threadId)throw userError("material_missing","Материал чата не найден.","No active chat thread.");
    await this.hydrateThreadMaterials(runtime);
    if(!runtime.threadMaterials.some(item=>String(item.materialId)===String(materialId)&&!item.excludedAt))throw userError("material_missing","Материал чата не найден или уже исключён.","Thread material is absent or excluded.");
    const removed=runtime.threadMaterials.find(item=>String(item.materialId)===String(materialId));
    runtime.threadMaterials=await this.registry.excludeThreadMaterial(runtime.projectPath,runtime.threadId,materialId);
    if(removed?.sourcePath){runtime.documentReferences=(runtime.documentReferences||[]).filter(item=>path.resolve(String(item.path||""))!==path.resolve(String(removed.sourcePath)));await this.registry?.setDocumentReferences?.(runtime.projectPath,runtime.threadId,runtime.documentReferences);}
    return this.publish();
  }
  materialPath(value={}){
    const runtime=this.active(),owner=String(value.owner||""),ownerId=String(value.ownerId||"");
    if(owner==="draft")return this.attachmentService.records(this.composerAttachmentOwner()).find(item=>String(item.id)===ownerId)?.sourcePath||this.attachmentService.records(this.composerAttachmentOwner()).find(item=>String(item.id)===ownerId)?.stagedPath||null;
    if(owner==="queue")return this.attachmentService.records(value.queueId||null).find(item=>String(item.id)===ownerId)?.sourcePath||this.attachmentService.records(value.queueId||null).find(item=>String(item.id)===ownerId)?.stagedPath||null;
    if(owner==="chat")return (runtime.threadMaterials||[]).find(item=>String(item.materialId)===ownerId&&!item.excludedAt)?.sourcePath||null;
    if(owner==="implementation")return runtime.implementationContext?.documents?.find(item=>String(item.relativePath)===ownerId)?.openPath||null;
    return null;
  }
  async persistActiveCanvasContext(runtime){
    if(!runtime?.threadId)return;
    runtime.activeCanvasContext=normalizeActiveCanvasContext(runtime.activeCanvasContext);
    runtime.activeCanvasContextHydrated=true;
    await this.registry?.setActiveCanvasContext?.(runtime.projectPath,runtime.threadId,runtime.activeCanvasContext);
  }
  restoreCanvasGrant(runtime,accessMode=this.getAccessMode()){
    if(!runtime?.threadId||!runtime.projectPath||!this.canvasDocumentAccessService)return;
    const selection=effectiveSelection(runtime.activeCanvasContext);
    this.canvasDocumentAccessService.grant(runtime.threadId,{projectRoot:runtime.projectPath,selectedCapsuleIds:selection.selectedCapsuleIds,selectedGroupIds:selection.selectedGroupIds,revision:runtime.activeCanvasContext?.source?.revision||null,accessMode});
  }
  activeCanvasContextPackage(threadId=this.activeThreadId){
    const runtime=threadId?this.runtimes.get(threadId):this.active();
    const active=normalizeActiveCanvasContext(runtime?.activeCanvasContext);
    return active.refs.length?toCanvasContextPackage(active):null;
  }
  async prepareCanvasContext(snapshot) {
    if (!snapshot || !this.canvasContextService) return {package: null, prompt: "", warnings: []};
    const built = this.canvasContextService.build(snapshot);
    return {package: built.package, prompt: "", warnings: built.warnings};
  }
  async resolveCanvasMaterialPath(material) {
    const projectRoot = this.projectContextService.getContext().currentProjectDirectory;
    const relativePath = String(material.relativePath || "").replace(/\\/g, "/");
    let candidate = material.sourcePath || "";
    if (!candidate && projectRoot && relativePath && !/^(?:capsules\/documents)(?:\/|$)/i.test(relativePath) && !relativePath.split("/").includes("..")) {
      candidate = path.resolve(projectRoot, ...relativePath.split("/"));
    }
    if (!candidate) return null;
    try {
      const info = await fs.lstat(candidate);
      if (!info.isFile() || info.isSymbolicLink()) return null;
      if (projectRoot && !material.sourcePath) {
        const root = path.resolve(projectRoot).toLowerCase(), resolved = path.resolve(candidate).toLowerCase();
        if (!resolved.startsWith(root + path.sep.toLowerCase())) return null;
      }
      return candidate;
    } catch (_) { return null; }
  }
  queueProjectKey(projectPath) { return projectPath ? path.resolve(projectPath) : "__global__"; }
  async pauseOutboxForShutdown(targetKey,control) {
    if(this.ordinaryQueues.get(targetKey)!==control||!control.items.length)return "done";
    if(control.paused)return "done";
    control.paused=true;
    control.pauseReason="application-shutdown";
    await this.persistOrdinaryQueues(control.projectPath);
    return this.shutdownOutboxStatus(control);
  }
  shutdownOutboxStatus(control) {
    if(!control?.items.length)return "done";
    return control.items.some(item=>item.delivering||item.deliveryState==="dispatching"||item.recoveryState==="inflight")
      ?"pending":"ready";
  }
  async getShutdownOutbox(projectPath,targetKey) {
    await this.restoreOrdinaryQueues(projectPath);
    const control=this.ordinaryQueues.get(targetKey);
    if(control&&this.queueProjectKey(control.projectPath)===this.queueProjectKey(projectPath))return control;
    return null;
  }
  async resumeShutdownOutbox(projectPath,targetKey) {
    const control=await this.getShutdownOutbox(projectPath,targetKey);
    if(!control?.items.length)return true;
    if(control.pauseReason!=="application-shutdown")return control.paused?false:()=>this.scheduleQueueTarget(targetKey);
    if(control.nativeProjectStopHold||control.pendingNativeControls||this.shutdownOutboxStatus(control)!=="ready")return false;
    control.paused=false;
    control.pauseReason=null;
    try { await this.persistOrdinaryQueues(projectPath); }
    catch(error) { control.paused=true; control.pauseReason="application-shutdown"; throw error; }
    return ()=>{this.publish();this.scheduleQueueTarget(targetKey);};
  }
  async restoreOrdinaryQueues(projectPath) {
    if(!this.ordinaryQueueStore)return;
    return this.serializeOrdinaryQueueOperation(projectPath,()=>this.restoreOrdinaryQueuesSerialized(projectPath));
  }
  async restoreOrdinaryQueuesSerialized(projectPath) {
    if (!this.ordinaryQueueStore) return;
    const key = this.queueProjectKey(projectPath);
    if (this.loadedQueueProjects.has(key)) return;
    const document = await this.ordinaryQueueStore.load(projectPath);
    for (const saved of document.queues || []) {
      const targetKey=String(saved?.targetKey || saved?.threadId || "").trim();
      if (!targetKey || !Array.isArray(saved.items)) continue;
      const uncertainDelivery = saved.items.some(item => item?.recoveryState === "inflight" || item?.deliveryState === "dispatching");
      const failedDelivery = saved.items.some(item => item?.deliveryState === "failed");
      // A known queued item is safe to resume. Only an interrupted/failed
      // delivery remains paused because the server may already have accepted it.
      const restoredPaused = Boolean(saved.paused) || uncertainDelivery || failedDelivery;
      const restoredReason = saved.paused ? (saved.pauseReason || "paused") : uncertainDelivery ? "restored-uncertain" : failedDelivery ? "error" : null;
      const control = {items:[], paused:restoredPaused, pauseReason:restoredReason, draining:false, projectPath:projectPath || null,ownerMode:saved.ownerMode === "idea-architect" ? "idea-architect" : "ordinary",target:saved.target && typeof saved.target === "object" ? {...saved.target} : null};
      for (const savedItem of saved.items) {
        const item = {...savedItem, messageId:savedItem.messageId || `outbox_${savedItem.id}`, editing:false, delivering:false, deliveryState:savedItem.dispatchHold ? "held" : savedItem.deliveryState === "failed" ? "failed" : "queued", attachmentRecords:Array.isArray(savedItem.attachmentRecords) ? savedItem.attachmentRecords : []};
        await this.attachmentService.restoreOwner(item.id, item.attachmentRecords);
        item.attachments = this.attachmentService.list(item.id);
        control.items.push(item);
      }
      this.ordinaryQueues.set(targetKey, control);
    }
    if(!this.ordinaryQueueRevisions)this.ordinaryQueueRevisions=new Map();
    this.ordinaryQueueRevisions.set(key,Number.isSafeInteger(document.revision)&&document.revision>=0?document.revision:document.revision===undefined?0:null);
    this.loadedQueueProjects.add(key);
  }
  async serializeOrdinaryQueueOperation(projectPath,callback) {
    if (!this.ordinaryQueuePersistence) this.ordinaryQueuePersistence = new Map();
    const key = this.queueProjectKey(projectPath), previous = this.ordinaryQueuePersistence.get(key) || Promise.resolve();
    const operation = previous.catch(() => {}).then(callback);
    this.ordinaryQueuePersistence.set(key, operation);
    try { return await operation; }
    finally { if (this.ordinaryQueuePersistence.get(key) === operation) this.ordinaryQueuePersistence.delete(key); }
  }
  async persistOrdinaryQueues(projectPath = this.projectContextService.getContext().currentProjectDirectory || null) {
    if (!this.ordinaryQueueStore) return;
    return this.serializeOrdinaryQueueOperation(projectPath,()=>this.writeOrdinaryQueues(projectPath));
  }
  assertNativeOutboxIdle(control){
    if(control?.pendingNativeControls)throw userError('outbox_control_pending','Дождитесь подтверждения управления этой очередью.','An addressed native outbox control is committing.');
  }
  outboxControlCenterAdapter({base,catalog,ownerType}={}){
    const {invariant}=require('../multi-project/errors'),hash=value=>'sha256:'+crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
    invariant(['ordinary-chat','idea-architect'].includes(ownerType)&&typeof base?.detail==='function'&&typeof catalog?.resolveReadonly==='function','INVALID_OUTBOX_CONTROL','Native outbox Center needs its owner and catalog.');
    const contextIdentity=value=>JSON.stringify([value.projectId,value.projectUuid,value.sourceRoot,value.workingRoot,value.canvasStoreRoot,value.namespace,value.contextEpoch,value.accessMode,value.accessRevision,value.policyRevision]);
    const targetIdentity=t=>[t.targetKey,t.ownerMode,t.target?[t.target.workspaceId,t.target.stage,t.target.technicalWorkspaceId??null,t.target.sessionKey??null]:null,t.queueId,t.expectedAttempt,t.queueRevision];
    const nativeRef=t=>({outboxTargetKey:t.targetKey,outboxQueueId:t.queueId,outboxAttempt:t.expectedAttempt});
    const validateOwner=request=>invariant(request.ownerType===ownerType&&request.nativeKind===(ownerType==='ordinary-chat'?'ordinary-thread':'idea-workspace')&&typeof request.ownerId==='string'&&request.ownerId&&(request[ownerType==='ordinary-chat'?'threadId':'workspaceId']===undefined||request[ownerType==='ordinary-chat'?'threadId':'workspaceId']===request.ownerId),'TARGET_MISMATCH','Exact native conversation or Idea workspace is required.');
    const owns=(request,t)=>t&&t.ownerMode===(ownerType==='ordinary-chat'?'ordinary':'idea-architect')&&(ownerType==='ordinary-chat'?t.targetKey===request.ownerId&&t.target===null:t.target?.workspaceId===request.ownerId);
    const readNative=async request=>{
      const value=await base.detail(request);validateOwner(value);
      if(ownerType==='ordinary-chat'){
        const context=await catalog.resolveReadonly(value.projectId),source=await this.registry.readThreadReadonly(context.sourceRoot,value.ownerId,{signal:request.signal,withSnapshot:false,maxBytes:2*1024*1024});
        invariant(source.coverage.complete,'CENTER_DETAIL_UNAVAILABLE','Native conversation ownership is incomplete.');return {...value,revision:source.sourceRevision};
      }
      return value;
    };
    const prepare=async request=>{
      validateOwner(request);invariant(request[ownerType==='ordinary-chat'?'threadId':'workspaceId']===request.ownerId&&['taskId','runId','jobId','attempt','attemptId','operationId','sessionId','turnId','handoffId','workItemId','planId','planWorkspaceId',ownerType==='ordinary-chat'?'workspaceId':'threadId'].every(key=>request[key]===undefined),'TARGET_MISMATCH','Native outbox commands cannot inherit another task, stage operation or turn target.');const t=request.outboxTarget;
      invariant(request.controlScope==='outbox'&&t&&Object.keys(t).length===8&&['targetKey','ownerMode','target','queueId','expectedAttempt','basisRevision','queueRevision','controlScope'].every(k=>Object.hasOwn(t,k))&&t.controlScope==='outbox'&&owns(request,t),'TARGET_MISMATCH','Captured native outbox target is required.');
      invariant(['pause','resume','cancel-message'].includes(request.action)&&typeof request.assertCurrent==='function','ACTION_NOT_ALLOWED','Native outbox action is unavailable.');
      invariant(request.action==='cancel-message'?typeof t.queueId==='string'&&t.queueId:t.queueId===null&&t.expectedAttempt===null,'TARGET_MISMATCH','Queue and individual message controls must keep their exact scope.');
      invariant(request.expectedRevision===hash([request.expectedNativeRevision,targetIdentity(t)]),'STALE_REVISION','Native outbox control revision changed.');
      invariant(request.nativeRef&&Object.keys(request.nativeRef).length===3&&Object.entries(nativeRef(t)).every(([key,value])=>request.nativeRef[key]===value),'TARGET_MISMATCH','Native outbox reference changed.');
      const host=await request.assertCurrent(),context=await catalog.resolveReadonly(request.projectId),captured=contextIdentity(context),binding=crypto.createHash('sha256').update(JSON.stringify([host,captured,ownerType,request.nativeKind,request.ownerId,request.expectedNativeRevision,targetIdentity(t),t.basisRevision])).digest('hex');
      invariant(context.projectId===request.projectId&&(request.nativeProjectId===undefined||request.nativeProjectId===context.projectId),'TARGET_MISMATCH','Native outbox project changed.');
      const input={commandId:request.commandId,action:request.action,targetKey:t.targetKey,ownerMode:t.ownerMode,target:t.target,basisRevision:t.basisRevision,expectedRevision:t.queueRevision,binding,replayOnly:request.replayOnly===true,...(request.action==='cancel-message'?{queueId:t.queueId,expectedAttempt:t.expectedAttempt}:{})};
      return {context,input,host,captured};
    };
    return {...base,
      section:async request=>{
        if(ownerType==='ordinary-chat'&&request.section==='work'&&request.list==='live'){validateOwner(request);const context=await catalog.resolveReadonly(request.projectId);return this.readOrdinaryLiveTurnReadonly(context,request);}
        invariant(typeof base.section==='function','CENTER_SECTION_UNAVAILABLE','Native owner section is unavailable.');return base.section(request);
      },
      detail:async request=>{
        if(request.controlScope!=='outbox')return base.detail(request);validateOwner(request);
        const value=await readNative(request),context=await catalog.resolveReadonly(value.projectId),saved=await this.executionOutboxReadonly(context,{signal:request.signal,maxBytes:512*1024}),selected=request.outboxTarget,queue=saved.queues.find(q=>q.targetKey===selected?.targetKey);
        invariant(queue&&owns(request,queue),'TARGET_MISMATCH','Native queue is outside the selected conversation or workspace.');
        const queueId=selected.queueId??null,item=queueId===null?null:queue.items.find(item=>item.id===queueId);invariant(queueId===null||item,'TARGET_MISMATCH','Selected native queued message is unavailable.');
        const t={controlScope:'outbox',targetKey:queue.targetKey,ownerMode:queue.ownerMode,target:queue.target,queueId,expectedAttempt:item?.dispatchAttempt??null,basisRevision:saved.basisRevision,queueRevision:queue.queueRevision},uncertain=queue.pauseReason==='restored-uncertain'||queue.items.some(item=>item.recoveryState==='inflight'||item.deliveryState==='dispatching'||item.delivering),known=Number.isSafeInteger(t.basisRevision)&&t.basisRevision>=0&&value.revision!==null&&value.revision!==undefined;
        const allowedActions=known?(queueId===null?(queue.paused?(uncertain?[]:['resume']):['pause']):!uncertain&&!item.editing&&item.deliveryState!=='saving'?['cancel-message']:[]):[];
        const {controlUnavailable:baseTaskUnavailable,...nativeOwner}=value;
        return {...nativeOwner,controlScope:'outbox',outboxTarget:t,nativeRef:nativeRef(t),controlRevision:hash([value.revision,targetIdentity(t)]),allowedActions,queuePaused:queue.paused,...(!known?{controlUnavailable:'NATIVE_OUTBOX_CONTROL_BASIS_UNAVAILABLE'}:uncertain?{controlUnavailable:'NATIVE_OUTBOX_DELIVERY_UNCONFIRMED'}:{})};
      },
      findCommand:async request=>{
        if(request.controlScope!=='outbox')return base.findCommand?base.findCommand(request):null;
        const {context,input}=await prepare(request),receipt=await this.executionOutboxControlReceiptReadonly(context,input,{signal:request.signal});return receipt?{commandId:receipt.commandId}:null;
      },
      command:async request=>{
        if(request.controlScope!=='outbox'){invariant(typeof base.command==='function','ACTION_NOT_ALLOWED','Native conversation action is not connected.');return base.command(request);}
        const {context,input,host,captured}=await prepare(request),authority=async()=>{invariant(await request.assertCurrent()===host&&contextIdentity(await catalog.resolveReadonly(context.projectId))===captured,'TARGET_MISMATCH','Native outbox host context changed.');};
        return this.controlExecutionOutbox(context,input,{assertCurrent:async()=>{await authority();const latest=await readNative(request);invariant(latest.revision===request.expectedNativeRevision,'STALE_REVISION','Native conversation or workspace source changed.');await authority();return input.binding;}});
      }
    };
  }
  async executionOutboxProjectStopReadonly(context,options={}){
    const view=await this.executionOutboxReadonly(context,{...options,includeOriginalHashes:true});
    return {...view,...(view.queues.some(queue=>queue.items.length)?{originalSubject:require('./ordinary-queue-store').captureOutboxOriginalSubject(view.queues,{projected:true})}:{}),projectRevision:require('./ordinary-queue-store').outboxProjectRevisionFromRefs(view.queues)};
  }
  async executionOutboxProjectStopReceiptReadonly(context,input,options={}){
    if(typeof context?.sourceRoot!=='string'||!path.isAbsolute(context.sourceRoot)||context.projectId!==input?.projectId||typeof this.ordinaryQueueStore?.projectOutboxesStopReceiptReadonly!=='function')throw Object.assign(Error('Captured project outbox owner is unavailable.'),{code:'TARGET_MISMATCH'});
    return this.ordinaryQueueStore.projectOutboxesStopReceiptReadonly(path.resolve(context.sourceRoot),input,options);
  }
  async executionOutboxProjectStopProofReadonly(context,input,{signal}={}){
    const fail=()=>{throw Object.assign(Error('Original project outbox stop is not independently confirmed.'),{code:'NATIVE_STOP_UNCONFIRMED'});};
    context={projectId:context?.projectId,sourceRoot:context?.sourceRoot};input=JSON.parse(JSON.stringify(input));
    const receipt=await this.executionOutboxProjectStopReceiptReadonly(context,input,{signal});if(!receipt)fail();
    const saved=await this.ordinaryQueueStore.readReadonly(path.resolve(context.sourceRoot),{signal,includeControlState:true}),known=saved.controlReceipts.find(value=>value.commandId===receipt.commandId);
    if(!known||known.fingerprint!==receipt.fingerprint||known.action!=='cancel-outboxes')fail();
    // Proof checks the retained cancelled identities, not a new stop composition.
    // Later work keeps the readonly owner's budgets, not the capture limit.
    const current=await this.executionOutboxReadonly(context,{signal,includeOriginalHashes:true});signal?.throwIfAborted();
    for(const control of this.ordinaryQueues?.values()||[])if(this.queueProjectKey(control.projectPath)===this.queueProjectKey(context.sourceRoot)&&control.nativeProjectStopHold===input.commandId)fail();
    if(!current.coverage.complete||current.coverage.savedOnly&&current.sourceRevision!==saved.sourceRevision)fail();
    if(input.originalSubject&&JSON.stringify(receipt.originalSubject)!==JSON.stringify(require('./ordinary-queue-store').outboxOriginalSubject(input.originalSubject)))fail();
    const ids=new Set(receipt.cancelledQueues.flatMap(queue=>queue.items.map(item=>item.queueId))),messages=new Set(receipt.cancelledQueues.flatMap(queue=>queue.items.map(item=>item.messageId)));
    for(const rows of [saved.queues,current.queues])if(rows.some(queue=>queue.items.some(item=>ids.has(item.id)||messages.has(item.messageId??`outbox_${item.id}`))))fail();
    const evidenceHash='sha256:'+crypto.createHash('sha256').update(JSON.stringify([input.projectId,receipt.fingerprint,receipt.revision,saved.sourceRevision,current.sourceRevision,require('./ordinary-queue-store').outboxProjectRevisionFromRefs(current.queues)])).digest('hex');
    return {commandId:receipt.commandId,projectId:receipt.projectId,effectStopped:true,effectActive:false,unknown:false,evidenceHash,coverage:{complete:true,source:'native-project-outbox-owner',queues:receipt.cancelledQueues.length,messages:receipt.cancelledQueues.reduce((count,queue)=>count+queue.items.length,0)}};
  }
  async controlExecutionOutboxProjectStop(context,input,{assertCurrent,assertAccepted}={}){
    const fail=(message,code)=>{throw Object.assign(Error(message),{code});};
    if(typeof context?.sourceRoot!=='string'||!path.isAbsolute(context.sourceRoot)||context.projectId!==input?.projectId||typeof assertCurrent!=='function'||typeof this.ordinaryQueueStore?.cancelProjectOutboxesExact!=='function')fail('Captured project outbox stop is unavailable.','TARGET_MISMATCH');
    const sourceRoot=path.resolve(context.sourceRoot),projectKey=this.queueProjectKey(sourceRoot),command=JSON.parse(JSON.stringify(input)),live=this.loadedQueueProjects?.has(projectKey)===true,controls=new Map(),native=require('./ordinary-queue-store');
    if(command.originalSubject){command.originalSubject=native.outboxOriginalSubject(command.originalSubject);if(typeof assertAccepted!=='function')fail('Original subject requires retained parent authority.','INVALID_OUTBOX_CONTROL');}
    const currentControls=()=>{
      const rows=[];let scanned=0;
      for(const [key,control]of this.ordinaryQueues||[]){if(++scanned>10000)fail('Live outbox scan exceeds its bound.','CENTER_READ_LIMIT');if(this.queueProjectKey(control.projectPath)!==projectKey)continue;if(rows.length>=1000)fail('Project outbox exceeds its queue bound.','CENTER_READ_LIMIT');rows.push([key,control]);}return rows;
    };
    if(live)for(const [key,control]of currentControls())if(!command.originalSubject||command.originalSubject.items.some(item=>item.targetKey===key))controls.set(key,control);
    for(const control of controls.values())if(control.nativeProjectStopHold&&control.nativeProjectStopHold!==command.commandId)fail('Another original native stop remains unconfirmed.','NATIVE_OUTBOX_RECONCILIATION_UNCONFIRMED');
    const locked=new Map([...controls].map(([key,control])=>[control,key]));
    for(const control of locked.keys())control.pendingNativeControls=(control.pendingNativeControls||0)+1;
    let retainHold=false;
    try{return await this.serializeOrdinaryQueueOperation(sourceRoot,async()=>{
      const check=({allowMissing=false}={})=>{
        if((this.loadedQueueProjects?.has(projectKey)===true)!==live)fail('Native project outbox changed live/cold ownership.','TARGET_MISMATCH');
        if(!live)return [];
        const rows=currentControls();
        if(command.originalSubject){
          if([...controls].some(([key,control])=>this.ordinaryQueues.get(key)!==control))fail('Original live outbox control owner changed.','TARGET_MISMATCH');
          return native.matchOutboxOriginalSubject(rows.map(([key,control])=>({...control,targetKey:key})),command.originalSubject,{allowMissing});
        }
        if(rows.length!==controls.size||rows.some(([key,control])=>controls.get(key)!==control))fail('Native project outbox membership changed.','TARGET_MISMATCH');
        if(this.ordinaryQueueRevisions?.get(projectKey)!==command.basisRevision||native.outboxProjectRevision(rows.map(([key,control])=>({...control,targetKey:key})))!==command.expectedRevision)fail('Live project outbox composition changed.','STALE_REVISION');
        if(rows.some(([,control])=>control.items.length&&(control.pauseReason==='restored-uncertain'||control.items.some(item=>item.recoveryState==='inflight'||item.editing||item.delivering||item.steeredWith||['saving','dispatching'].includes(item.deliveryState)))))fail('Native project outbox delivery or edit remains uncertain.','NATIVE_OUTBOX_DELIVERY_UNCONFIRMED');
        return [];
      };
      let receipt,recoveredCommit=false;
      try{receipt=await this.ordinaryQueueStore.cancelProjectOutboxesExact(sourceRoot,command,{assertAccepted,beforeCommit:async()=>{if(await assertCurrent()!==command.binding)fail('Native project outbox authority changed.','TARGET_MISMATCH');check();}});}
      catch(error){receipt=await this.ordinaryQueueStore.projectOutboxesStopReceiptReadonly(sourceRoot,command).catch(()=>null);if(!receipt)throw error;recoveredCommit=true;}
      const ownHold=[...controls.values()].some(control=>control.nativeProjectStopHold===command.commandId);
      if(receipt.replayed&&!recoveredCommit&&!ownHold)return {...receipt,nativeIntentConfirmed:true,liveSynchronized:live?null:true};
      let synchronized=!live;
      if(live){
        try{
          if(command.originalSubject){
            if(await assertCurrent()!==command.binding)fail('Original native outbox root changed.','TARGET_MISMATCH');
            await assertAccepted(structuredClone(command.originalSubject));
          }
          check({allowMissing:Boolean(ownHold)});
          // No await between the last exact validation and removal. Later items,
          // new queues, attachments and every local pause reason remain owned.
          for(const queue of receipt.cancelledQueues){const control=this.ordinaryQueues.get(queue.targetKey);if(!control)continue;const ids=new Set(queue.items.map(item=>item.queueId));control.items=control.items.filter(item=>!ids.has(item.id));}
          synchronized=true;
          for(const control of controls.values())if(control.nativeProjectStopHold===command.commandId){delete control.nativeProjectStopHold;control.pendingNativeControls=Math.max(0,control.pendingNativeControls-1);}
        }catch(error){
          // The disk receipt is authoritative. Never save stale live originals
          // over that commit, or permit their dispatch while repair is pending.
          retainHold=true;
          for(const [key,control]of currentControls())if(receipt.cancelledQueues.some(queue=>queue.targetKey===key)&&!locked.has(control)){locked.set(control,key);control.pendingNativeControls=(control.pendingNativeControls||0)+1;}
          return {...receipt,nativeIntentConfirmed:true,liveSynchronized:false,code:error.code||'NATIVE_OUTBOX_CHANGED_AFTER_COMMIT'};
        }
      }
      if(!this.ordinaryQueueRevisions)this.ordinaryQueueRevisions=new Map();
      this.ordinaryQueueRevisions.set(projectKey,receipt.revision);notifyObservers(this,'outbox-changed',{projectPath:sourceRoot});
      return {...receipt,nativeIntentConfirmed:true,liveSynchronized:synchronized};
    });}finally{
      for(const [control,key]of locked){
        if(retainHold&&control.nativeProjectStopHold!==command.commandId){control.nativeProjectStopHold=command.commandId;control.pendingNativeControls=(control.pendingNativeControls||0)+1;}
        control.pendingNativeControls=Math.max(0,(control.pendingNativeControls||1)-1);
        if(!control.pendingNativeControls&&(control.nativeResumePending||control.nativeDispatchDeferred)){delete control.nativeResumePending;delete control.nativeDispatchDeferred;if(this.ordinaryQueues?.get(key)===control&&!control.paused){try{this.scheduleQueueTarget(key);}catch(error){this.observerErrors||=[];this.observerErrors.push({event:'outbox-dispatch-schedule',message:String(error?.message||error)});if(this.observerErrors.length>20)this.observerErrors.shift();}}}
      }
    }
  }
  async executionOutboxControlReceiptReadonly(context,input,options={}){
    if(typeof context?.sourceRoot!=='string'||!path.isAbsolute(context.sourceRoot)||typeof this.ordinaryQueueStore?.controlReceiptReadonly!=='function')throw Object.assign(Error('Captured native outbox owner is unavailable.'),{code:'TARGET_MISMATCH'});
    return this.ordinaryQueueStore.controlReceiptReadonly(path.resolve(context.sourceRoot),input,options);
  }
  async controlExecutionOutbox(context,input,{assertCurrent}={}){
    const fail=(message,code)=>{throw Object.assign(Error(message),{code});};
    if(typeof context?.sourceRoot!=='string'||!path.isAbsolute(context.sourceRoot)||typeof assertCurrent!=='function'||typeof this.ordinaryQueueStore?.controlExact!=='function')fail('Captured native outbox control is unavailable.','TARGET_MISMATCH');
    const sourceRoot=path.resolve(context.sourceRoot),projectKey=this.queueProjectKey(sourceRoot),command=JSON.parse(JSON.stringify(input)),live=this.loadedQueueProjects?.has(projectKey)===true,control=live?this.ordinaryQueues?.get(command.targetKey):null;
    if(control)control.pendingNativeControls=(control.pendingNativeControls||0)+1;
    try{return await this.serializeOrdinaryQueueOperation(sourceRoot,async()=>{
      const check=()=>{
        if((this.loadedQueueProjects?.has(projectKey)===true)!==live)fail('Native outbox live/cold ownership changed.','TARGET_MISMATCH');
        if(live){if(!control||this.ordinaryQueues.get(command.targetKey)!==control||this.queueProjectKey(control.projectPath)!==projectKey)fail('Native outbox target changed.','TARGET_MISMATCH');
          if(outboxQueueRevision(control,command.targetKey)!==command.expectedRevision)fail('Native live outbox changed.','STALE_REVISION');
          if(command.action!=='pause'&&(control.pauseReason==='restored-uncertain'||control.items.some(item=>item.recoveryState==='inflight')))fail('Native live delivery remains uncertain.','NATIVE_OUTBOX_DELIVERY_UNCONFIRMED');
          if(['cancel-message','cancel-queue'].includes(command.action)&&control.items.some(item=>(command.action==='cancel-queue'||item.id===command.queueId)&&(item.editing||item.delivering||item.steeredWith||item.deliveryState==='saving'||item.deliveryState==='dispatching')))fail('Queued message is being edited or delivered.','NATIVE_OUTBOX_DELIVERY_UNCONFIRMED');}
      };
      let receipt,recoveredCommit=false;
      try{receipt=await this.ordinaryQueueStore.controlExact(sourceRoot,command,{beforeCommit:async()=>{const binding=await assertCurrent();if(binding!==command.binding)fail('Native outbox project authority changed.','TARGET_MISMATCH');check();}});}
      catch(error){receipt=await this.ordinaryQueueStore.controlReceiptReadonly(sourceRoot,command).catch(()=>null);if(!receipt)throw error;recoveredCommit=true;}
      let synchronized=!live;
      if(live&&(!receipt.replayed||recoveredCommit)){
        try{check();if(command.action==='cancel-queue')control.items=[];else if(command.action==='cancel-message')control.items=control.items.filter(item=>item.id!==command.queueId);else{control.paused=command.action==='pause';control.pauseReason=control.paused?'user':null;}synchronized=true;}
        catch(error){
          // A newer native pause/edit wins over a command that committed while
          // its atomic write awaited I/O. Retain the receipt and this live state.
          let reconciliationCode=null;try{await this.writeOrdinaryQueues(sourceRoot);}catch(writeError){reconciliationCode=writeError.code||'NATIVE_OUTBOX_RECONCILIATION_UNCONFIRMED';}
          return {...receipt,nativeIntentConfirmed:true,liveSynchronized:false,code:error.code||'NATIVE_OUTBOX_CHANGED_AFTER_COMMIT',...(reconciliationCode?{reconciliationCode}:{})};
        }
      }
      if(!this.ordinaryQueueRevisions)this.ordinaryQueueRevisions=new Map();
      if(!receipt.replayed||recoveredCommit)this.ordinaryQueueRevisions.set(projectKey,receipt.revision);
      if(live&&synchronized&&command.action==='resume'&&(!receipt.replayed||recoveredCommit))control.nativeResumePending=true;
      if(!receipt.replayed||recoveredCommit)notifyObservers(this,'outbox-changed',{projectPath:sourceRoot});
      return {...receipt,nativeIntentConfirmed:true,liveSynchronized:receipt.replayed&&!recoveredCommit&&live?null:synchronized};
    });}finally{if(control){control.pendingNativeControls=Math.max(0,(control.pendingNativeControls||1)-1);if(!control.pendingNativeControls&&(control.nativeResumePending||control.nativeDispatchDeferred)){delete control.nativeResumePending;delete control.nativeDispatchDeferred;if(this.ordinaryQueues?.get(command.targetKey)===control&&!control.paused){try{this.scheduleQueueTarget(command.targetKey);}catch(error){this.observerErrors||=[];this.observerErrors.push({event:'outbox-dispatch-schedule',message:String(error?.message||error)});if(this.observerErrors.length>20)this.observerErrors.shift();}}}}}
  }
  async writeOrdinaryQueues(projectPath = this.projectContextService.getContext().currentProjectDirectory || null) {
    if([...this.ordinaryQueues.values()].some(control=>this.queueProjectKey(control.projectPath)===this.queueProjectKey(projectPath)&&control.nativeProjectStopHold))throw Object.assign(Error('Original native stop live synchronization remains unconfirmed.'),{code:'NATIVE_OUTBOX_RECONCILIATION_UNCONFIRMED'});
    const queues = [];
    for (const [threadId, control] of this.ordinaryQueues) {
      if (this.queueProjectKey(control.projectPath) !== this.queueProjectKey(projectPath) || (!control.items.length&&!control.paused)) continue;
      const items = [];
      for (const item of control.items) {
        const directory = this.ordinaryQueueStore.attachmentDirectory(projectPath, item.id);
        item.attachmentRecords = await this.attachmentService.persistOwner(item.id, directory, {snapshotProjectReferences:true,snapshotLiveReferences:true});
        item.attachments = this.attachmentService.list(item.id);
        const {editSnapshot, delivering, ...savedItem} = item;
        items.push({...savedItem, recoveryState:delivering || item.deliveryState === "dispatching" ? "inflight" : "queued", deliveryState:item.dispatchHold ? "held" : item.deliveryState === "failed" ? "failed" : "queued", editing:false});
      }
      queues.push({threadId:control.ownerMode === "ordinary" ? threadId : null,targetKey:threadId,ownerMode:control.ownerMode || "ordinary",target:control.target ? {...control.target} : null, paused:Boolean(control.paused), pauseReason:control.pauseReason || null, items});
    }
    const saved=await this.ordinaryQueueStore.save(projectPath, queues);
    if(!this.ordinaryQueueRevisions)this.ordinaryQueueRevisions=new Map();
    this.ordinaryQueueRevisions.set(this.queueProjectKey(projectPath),Number.isSafeInteger(saved?.revision)&&saved.revision>=0?saved.revision:null);
    // A committed native outbox change invalidates only this project. The
    // observer cannot turn its persistence ACK into a failed mutation.
    if(projectPath)notifyObservers(this,"outbox-changed",{projectPath:path.resolve(projectPath)});
  }
  scheduleOrdinaryQueue(threadId) {
    if(this.applicationClosing||this.shutdownOutboxHeld?.(threadId))return;
    const control = this.queueControl(threadId);
    if(control?.pendingNativeControls&&!control.paused&&control.items.length)control.nativeDispatchDeferred=true;
    const runtime = threadId ? this.runtimes.get(threadId) : null;
    if (!runtime || !control?.items.length || control.paused || control.pendingNativeControls || control.draining || control.items[0]?.editing || control.items[0]?.dispatchHold || runtimeBlocksDispatch(runtime) || this.ordinarySubmissionGates?.has?.(`thread:${threadId}`)) return;
    if (!this.queueDrainTimers) this.queueDrainTimers = new Map();
    if (this.queueDrainTimers.has(threadId)) return;
    const timer = setImmediate(() => {
      this.queueDrainTimers.delete(threadId);
      this.drainOrdinaryQueue(threadId).catch(error => this.failRuntime(this.runtimes.get(threadId) || this.active(), error));
    });
    this.queueDrainTimers.set(threadId, timer);
  }
  scheduleQueueTarget(targetKey) {
    const control=this.queueControl(targetKey);
    if(control?.ownerMode === "idea-architect")this.scheduleIdeaArchitectQueue(targetKey);
    else this.scheduleOrdinaryQueue(targetKey);
  }
  scheduleLoadedOrdinaryQueues() {
    for (const threadId of this.ordinaryQueues?.keys?.() || []) {
      const control=this.queueControl(threadId);
      if(control?.ownerMode === "idea-architect"){
        if(this.ideaArchitectQueueMatches(control))this.scheduleIdeaArchitectQueue(threadId);
      } else if (this.runtimes?.has?.(threadId)) this.scheduleOrdinaryQueue(threadId);
    }
  }
  ordinarySubmissionKey(runtime = this.active()) {
    if (runtime?.threadId) return `thread:${runtime.threadId}`;
    const projectPath = runtime?.projectPath || this.projectContextService?.getContext?.().currentProjectDirectory || null;
    const draftId = String(runtime?.draftId || "").trim();
    return `draft:${this.queueProjectKey(projectPath)}${draftId ? `:${draftId}` : ""}`;
  }
  migrateDraftOrdinaryQueue(draftKey, threadId) {
    if (!draftKey || !threadId || draftKey === threadId) return;
    const source = this.queueControl(draftKey);
    if (!source) return;
    const target = this.queueControl(threadId, true);
    target.items = [...target.items, ...source.items].sort((left,right) => String(left.createdAt || "").localeCompare(String(right.createdAt || "")));
    target.paused = Boolean(target.paused || source.paused);
    target.pauseReason = target.pauseReason || source.pauseReason || null;
    target.projectPath = source.projectPath || target.projectPath;
    this.ordinaryQueues.delete(draftKey);
    this.persistOrdinaryQueues(target.projectPath).catch(() => {});
    this.publish();
  }
  assertIdeaArchitectQueueIdle(scope = this.ideaArchitectScope) {
    if(this.ideaArchitectChainOwnerProvider?.(scope))throw userError("idea_architect_operation_busy","Для этой идеи выполняется подготовка плана.","A PLAN document writer is active for this workspace.");
    const descriptor=this.ideaArchitectQueueDescriptor(scope);
    const control=descriptor ? this.queueControl(descriptor.targetKey) : null;
    const runtime=this.active();
    const submissionKey=descriptor ? `idea-submit:${descriptor.targetKey}` : null;
    if(runtimeBlocksDispatch(runtime)||control?.draining||control?.items?.length||(submissionKey&&this.ideaArchitectSubmissionGates?.has?.(submissionKey))){
      throw userError("idea_architect_outbox_busy","Сначала дождитесь завершения рабочих сообщений этой фазы или остановите и разберите её очередь.","Idea Architect phase operation requires an idle work turn and an empty outbox.");
    }
    return true;
  }
  async submitIdeaArchitectMessage(value = {}) {
    const descriptor=this.ideaArchitectQueueDescriptor();
    if(!descriptor||this.ideaArchitectScope?.locked)throw userError("idea_architect_not_open","Сначала откройте рабочую фазу Idea Architect.","Idea Architect work scope is not active.");
    if(this.ideaArchitectOperationForScope(this.ideaArchitectScope))throw userError("idea_architect_operation_busy","Дождитесь завершения проверки или перехода этой идеи.","An operation for this Idea Architect workspace is active.");
    if(!this.ideaArchitectSubmissionGates)this.ideaArchitectSubmissionGates=new Map();
    const payload=typeof value === "object"&&value ? {...value} : {text:value};
    if(payload.conversationTarget)this.assertConversationTarget(payload.conversationTarget);
    const requestedTarget={workspaceId:String(payload.workspaceId || ""),stage:String(payload.stage || ""),technicalWorkspaceId:payload.technicalWorkspaceId ? String(payload.technicalWorkspaceId) : null};
    if(requestedTarget.workspaceId!==descriptor.target.workspaceId||requestedTarget.stage!==descriptor.target.stage||(requestedTarget.technicalWorkspaceId||null)!==(descriptor.target.technicalWorkspaceId||null))throw userError("idea_architect_queue_target_changed","Открытая фаза изменилась. Повторите сообщение в нужной фазе.","Idea Architect message target does not match the active scope.");
    const control=this.queueControl(descriptor.targetKey),runtime=this.active(),submissionKey=`idea-submit:${descriptor.targetKey}`;
    if(runtimeBlocksDispatch(runtime)||control?.draining||control?.paused||control?.pendingNativeControls||control?.items?.length||this.ideaArchitectSubmissionGates?.has?.(submissionKey))return this.enqueueIdeaArchitectMessage(payload);
    if(typeof this.ideaArchitectMessageHandler !== "function")throw userError("idea_architect_dispatch_unavailable","Канал отправки Idea Architect недоступен.","Idea Architect message handler is not registered.");
    const gate={targetKey:descriptor.targetKey};
    this.ideaArchitectSubmissionGates.set(submissionKey,gate);
    const directOwner=payload.attachmentOwner || (this.attachmentService.list().length ? id("direct") : null);
    if(directOwner&&!payload.attachmentOwner)this.attachmentService.claimDraftForQueue(directOwner);
    const submittedAtRevision=payload.expectedRevision ?? null;
    delete payload.expectedRevision;
    const messageId=String(payload.messageId || "").trim() || id("user");
    const directDeliveryId=`direct:${messageId}`;
    const directControl=this.queueControl(descriptor.targetKey,true,descriptor);
    directControl.activeDeliveryId=directDeliveryId;
    const settleSteered=async committed=>{
      const dependents=directControl.items.filter(candidate=>candidate.steeredWith===directDeliveryId);
      if(!dependents.length)return;
      if(committed){
        directControl.items=directControl.items.filter(candidate=>!dependents.includes(candidate));
        for(const item of dependents)await this.attachmentService.discardQueue(item.id);
      }else{
        for(const item of dependents){item.steeredWith=null;item.delivering=false;item.deliveryState="queued";item.deliveryError=null;}
      }
      await this.persistOrdinaryQueues(directControl.projectPath);
    };
    let committedResult=null;
    try{
      const result=await this.ideaArchitectMessageHandler({...payload,expectedRevision:null,submittedAtRevision,attachmentOwner:directOwner,messageId});
      const committed=result?.phase!=="error"&&result?.ideaArchitect?.committed!==false;
      if(committed)committedResult=result;
      await settleSteered(committed);
      if(!committed&&directControl.items.length&&!directControl.paused)await this.pauseIdeaArchitectQueue(this.ideaArchitectScope,"error");
      return result;
    }catch(error){
      if(committedResult){
        try{this.logEvent({level:"warn",category:"idea-architect",action:"post-commit-queue-settle-failed",message:"Ход проработки сохранён, но обновление очереди не завершилось.",projectRoot:directControl.projectPath,data:{workspaceId:descriptor.target.workspaceId,technicalMessage:String(error?.message||error)}});}catch(_){}
        return {...committedResult,ideaArchitect:{...(committedResult.ideaArchitect||{}),refreshWarning:"Ответ сохранён, но очередь сообщений не обновилась. Проверьте её перед следующей отправкой."}};
      }
      await settleSteered(false);
      if(error?.code!=="chat_busy")throw error;
      if(directOwner&&this.attachmentService.list(directOwner).length)this.attachmentService.reassignOwner?.(directOwner,null);
      return this.enqueueIdeaArchitectMessage({...payload,expectedRevision:submittedAtRevision});
    }finally{
      if(directOwner&&this.attachmentService.list(directOwner).length)this.attachmentService.reassignOwner?.(directOwner,null);
      if(directControl.activeDeliveryId===directDeliveryId)directControl.activeDeliveryId=null;
      if(this.ideaArchitectSubmissionGates.get(submissionKey)===gate)this.ideaArchitectSubmissionGates.delete(submissionKey);
      this.scheduleIdeaArchitectQueue(descriptor.targetKey);
      this.publish();
    }
  }
  async enqueueIdeaArchitectMessage(value = {}, {schedule = true} = {}) {
    const descriptor=this.ideaArchitectQueueDescriptor();
    if(!descriptor||this.ideaArchitectScope?.locked)throw userError("idea_architect_not_open","Сначала откройте рабочую фазу Idea Architect.","Idea Architect work scope is not active.");
    const payload=typeof value === "object"&&value ? {...value} : {text:value};
    const requestedTarget={workspaceId:String(payload.workspaceId || ""),stage:String(payload.stage || ""),technicalWorkspaceId:payload.technicalWorkspaceId ? String(payload.technicalWorkspaceId) : null};
    if(requestedTarget.workspaceId!==descriptor.target.workspaceId||requestedTarget.stage!==descriptor.target.stage||(requestedTarget.technicalWorkspaceId||null)!==(descriptor.target.technicalWorkspaceId||null))throw userError("idea_architect_queue_target_changed","Открытая фаза изменилась. Повторите сообщение в нужной фазе.","Idea Architect queued message target does not match the active scope.");
    const dispatchHold=payload.dispatchHold === "preflight" ? "preflight" : null;
    delete payload.dispatchHold;
    const clientRequestId=String(payload.clientRequestId || "").trim().slice(0,160) || null;
    const operationKey=clientRequestId ? `${descriptor.targetKey}:${clientRequestId}` : null;
    if(!this.ordinaryQueueEnqueueOperations)this.ordinaryQueueEnqueueOperations=new Map();
    const activeOperation=operationKey ? this.ordinaryQueueEnqueueOperations.get(operationKey) : null;
    if(activeOperation)return activeOperation;
    const control=this.queueControl(descriptor.targetKey,true,descriptor);
    const existing=clientRequestId ? control.items.find(candidate=>candidate.clientRequestId===clientRequestId) : null;
    if(existing)return {...this.getState(),ideaArchitectQueuedMessageId:existing.id};
    if(this.composerAttachmentOwner())throw userError("queue_edit_active","Сначала сохраните или отмените редактирование сообщения очереди.","A queued message is being edited.");
    const text=String(payload.text || "").trim();
    const draftAttachments=this.attachmentService.list();
    if(!text&&!draftAttachments.length)throw userError("empty_idea_architect_message","Введите сообщение или добавьте вложение.","Idea Architect queued message is empty.");
    const queueId=id("queued");
    const attachments=this.attachmentService.claimDraftForQueue(queueId);
    const submittedAtRevision=payload.expectedRevision ?? null;
    delete payload.expectedRevision;
    const item={id:queueId,messageId:String(payload.messageId || "").trim() || id("user"),clientRequestId,createdAt:new Date().toISOString(),attachments,deliveryState:"saving",deliveryError:null,dispatchHold,ownerMode:"idea-architect",payload:{...payload,text,replyTo:text ? normalizeReplyTo(payload.replyTo) : null,workspaceId:descriptor.target.workspaceId,stage:descriptor.target.stage,technicalWorkspaceId:descriptor.target.technicalWorkspaceId,submittedAtRevision}};
    control.items.push(item);
    this.publish();
    let resolveOperation,rejectOperation;
    const operation=operationKey ? new Promise((resolve,reject)=>{resolveOperation=resolve;rejectOperation=reject;}) : null;
    if(operation){operation.catch(()=>{});this.ordinaryQueueEnqueueOperations.set(operationKey,operation);}
    try{
      await this.persistOrdinaryQueues(control.projectPath);
      if(item.deliveryState === "saving")item.deliveryState=dispatchHold ? "held" : "queued";
      await this.persistOrdinaryQueues(control.projectPath);
      this.publish();
    }catch(error){
      item.deliveryState="failed";item.deliveryError=error?.userMessage || error?.message || "Не удалось сохранить очередь.";this.publish();rejectOperation?.(error);
      if(operationKey&&this.ordinaryQueueEnqueueOperations.get(operationKey)===operation)this.ordinaryQueueEnqueueOperations.delete(operationKey);
      throw error;
    }
    if(schedule)this.scheduleIdeaArchitectQueue(descriptor.targetKey);
    const state={...this.getState(),ideaArchitectQueuedMessageId:item.id};
    resolveOperation?.(state);
    if(operationKey&&this.ordinaryQueueEnqueueOperations.get(operationKey)===operation)this.ordinaryQueueEnqueueOperations.delete(operationKey);
    return state;
  }
  scheduleIdeaArchitectQueue(targetKey = this.ideaArchitectQueueDescriptor()?.targetKey || null) {
    const control=this.queueControl(targetKey);
    if(control?.pendingNativeControls&&!control.paused&&control.items.length)control.nativeDispatchDeferred=true;
    if(!targetKey||this.ideaArchitectSubmissionGates?.has?.(`idea-submit:${targetKey}`)||!this.ideaArchitectQueueMatches(control)||!control?.items.length||control.paused||control.pendingNativeControls||control.draining||control.items[0]?.editing||control.items[0]?.dispatchHold||runtimeBlocksDispatch(this.active())||this.ideaArchitectOperationForScope(this.ideaArchitectScope))return;
    if(!this.queueDrainTimers)this.queueDrainTimers=new Map();
    if(this.queueDrainTimers.has(targetKey))return;
    const timer=setImmediate(()=>{this.queueDrainTimers.delete(targetKey);this.drainIdeaArchitectQueue(targetKey).catch(error=>this.failRuntime(this.active(),error));});
    this.queueDrainTimers.set(targetKey,timer);
  }
  nextQueuedInvocation(item){
    const previous=item.dispatchAttempt??0;
    if(!Number.isSafeInteger(previous)||previous<0||previous>=Number.MAX_SAFE_INTEGER)throw userError('outbox_attempt_invalid','Не удалось подтвердить номер попытки отправки.','Native outbox attempt is invalid.');
    item.dispatchAttempt=previous+1;item.messageId=item.messageId||`outbox_${item.id}`;
    return {queueId:item.id,messageId:item.messageId,attempt:item.dispatchAttempt};
  }
  async drainIdeaArchitectQueue(targetKey,{waitForQueueId=null}={}) {
    const control=this.queueControl(targetKey);
    if(control?.pendingNativeControls&&!control.paused&&control.items.length)control.nativeDispatchDeferred=true;
    const submissionKey=`idea-submit:${targetKey}`;
    if(this.ideaArchitectSubmissionGates?.has?.(submissionKey)||!control?.items.length||control.paused||control.pendingNativeControls||control.draining||control.items[0]?.editing||control.items[0]?.dispatchHold||!this.ideaArchitectQueueMatches(control)||runtimeBlocksDispatch(this.active())||this.ideaArchitectOperationForScope(this.ideaArchitectScope))return this.getState();
    if(typeof this.ideaArchitectMessageHandler !== "function")throw userError("idea_architect_dispatch_unavailable","Канал отправки Idea Architect недоступен.","Idea Architect message handler is not registered.");
    const drainToken=Symbol("idea-architect-queue-drain");
    control.drainToken=drainToken;control.draining=true;control.drainingAt=Date.now();
    let awaitedResult=null;
    try{
      while(control.items.length&&!control.paused&&!control.pendingNativeControls&&this.ideaArchitectQueueMatches(control)&&!this.ideaArchitectOperationForScope(this.ideaArchitectScope)){
        if(this.ideaArchitectSubmissionGates?.has?.(submissionKey)||runtimeBlocksDispatch(this.active())||control.items[0]?.editing||control.items[0]?.dispatchHold)break;
        const item=control.items[0];
        try{
          const invocation=this.nextQueuedInvocation(item);
          item.delivering=true;item.deliveryState="dispatching";item.deliveryError=null;control.activeDeliveryId=item.id;this.publish();
          await this.persistOrdinaryQueues(control.projectPath);
          if(control.paused||control.pendingNativeControls){if(control.pendingNativeControls&&!control.paused)control.nativeDispatchDeferred=true;item.delivering=false;item.deliveryState=item.dispatchHold?"held":"queued";break;}
          const deliver=()=>this.ideaArchitectMessageHandler({...item.payload,expectedRevision:null,attachmentOwner:item.id,attachmentRecovery:item.attachmentRecords,messageId:item.messageId,clientRequestId:item.clientRequestId});
          const deliveryPromise=this.queuedDispatchAdmission?this.queuedDispatchAdmission({ownerKind:"idea-architect",projectPath:control.projectPath,ownerId:control.target?.workspaceId||targetKey,targetKey,target:control.target?{...control.target}:null,...invocation},deliver):deliver();
          control.inFlight=deliveryPromise;
          const result=await deliveryPromise;
          if(control.drainToken!==drainToken)break;
          if(result?.phase==="error"||result?.ideaArchitect?.committed===false)throw result?.error || userError("queue_delivery_failed","Не удалось отправить сообщение из очереди Idea Architect.","Idea Architect queued delivery returned an error state.");
          const delivered=[item,...control.items.filter(candidate=>candidate.steeredWith===item.id)];
          control.items=control.items.filter(candidate=>!delivered.includes(candidate));
          item.delivering=false;
          for(const deliveredItem of delivered)await this.attachmentService.discardQueue(deliveredItem.id);
          await this.persistOrdinaryQueues(control.projectPath);
          if(waitForQueueId&&delivered.some(candidate=>candidate.id===waitForQueueId)){awaitedResult=result;break;}
        }catch(error){
          if(control.drainToken===drainToken&&control.items.includes(item)){
            item.delivering=false;item.deliveryState=["chat_busy","no_active_turn"].includes(error?.code)?"queued":"failed";item.deliveryError=error?.userMessage || error?.message || "Не удалось отправить сообщение из очереди.";
            for(const candidate of control.items.filter(value=>value.steeredWith===item.id)){candidate.steeredWith=null;candidate.deliveryState="queued";candidate.deliveryError=null;candidate.delivering=false;}
            control.paused=item.deliveryState==="failed";control.pauseReason=control.paused?"error":null;
            await this.persistOrdinaryQueues(control.projectPath).catch(()=>{});
          }
          break;
        }finally{control.activeDeliveryId=null;control.inFlight=null;}
      }
    }finally{
      if(control.drainToken===drainToken){control.drainToken=null;control.draining=false;control.drainingAt=null;if(!control.items.length&&control.pauseReason==="mode"){control.paused=false;control.pauseReason=null;}await this.persistOrdinaryQueues(control.projectPath);this.publish();}
    }
    if(control.items.length&&!control.paused)this.scheduleIdeaArchitectQueue(targetKey);
    return awaitedResult || this.getState();
  }
  async submitOrdinaryMessage(value) {
    if(this.applicationClosing)throw userError("application_closing","Canvas закрывается.","New chat work is held during application shutdown.");
    const payload = typeof value === "object" && value ? {...value} : {text:value};
    if(payload.conversationTarget)this.assertConversationTarget(payload.conversationTarget);
    const initialRuntime = this.active();
    const initialControl = initialRuntime?.threadId ? this.queueControl(initialRuntime.threadId) : null;
    if (runtimeBlocksDispatch(initialRuntime) || initialControl?.draining || initialControl?.paused || initialControl?.pendingNativeControls || initialControl?.items.length) return this.enqueueOrdinaryMessage(payload);
    if (!this.ordinarySubmissionGates) this.ordinarySubmissionGates = new Map();
    const key = this.ordinarySubmissionKey(initialRuntime);
    const activeGate = this.ordinarySubmissionGates.get(key);
    if (activeGate) {
      const threadId = initialRuntime?.threadId || await activeGate.threadReady;
      if (!threadId || this.activeThreadId !== threadId) throw userError("ordinary_submission_context_changed", "Чат изменился во время отправки. Повторите сообщение в нужном чате.", "Ordinary submission target changed before it could be queued.");
      return this.enqueueOrdinaryMessage(payload);
    }
    let resolveThread, rejectThread;
    const gate = {threadId:initialRuntime?.threadId || null, aliases:new Set([key]), threadReady:new Promise((resolve,reject)=>{resolveThread=resolve;rejectThread=reject;})};
    gate.threadReady.catch(()=>{});
    if (gate.threadId) resolveThread(gate.threadId);
    this.ordinarySubmissionGates.set(key,gate);
    this.publish();
    const onRuntimeReady = runtime => {
      const threadId = runtime?.threadId || null;
      if (!threadId || gate.threadId) return;
      gate.threadId = threadId;
      const alias = `thread:${threadId}`;
      gate.aliases.add(alias);
      this.ordinarySubmissionGates.set(alias,gate);
      this.migrateDraftOrdinaryQueue(key,threadId);
      resolveThread(threadId);
    };
    const directOwner = payload.attachmentOwner || (this.attachmentService.list().length ? id("direct") : null);
    if (directOwner && !payload.attachmentOwner) this.attachmentService.claimDraftForQueue(directOwner);
    try {
      try {
        const result = await this.sendMessage({...payload,attachmentOwner:directOwner,onRuntimeReady});
        if (!gate.threadId) rejectThread(result?.error || userError("ordinary_submission_not_started", "Сообщение не было запущено. Повторите отправку.", "Ordinary submission ended before a thread was created."));
        return result;
      } catch (error) {
        if (error?.code !== "chat_busy") throw error;
        const threadId = this.active()?.threadId || await gate.threadReady;
        if (!threadId || this.activeThreadId !== threadId) throw error;
        return await this.enqueueOrdinaryMessage(payload);
      }
    } catch (error) {
      if (!gate.threadId) rejectThread(error);
      throw error;
    } finally {
      if (directOwner && this.attachmentService.list(directOwner).length) this.attachmentService.reassignOwner?.(directOwner,null);
      for (const alias of gate.aliases) if (this.ordinarySubmissionGates.get(alias) === gate) this.ordinarySubmissionGates.delete(alias);
      const threadId = gate.threadId || initialRuntime?.threadId || null;
      if (threadId) this.scheduleOrdinaryQueue(threadId);
      else {
        const draftControl=this.queueControl(key);
        if(draftControl?.items.length){draftControl.paused=true;draftControl.pauseReason="error";this.persistOrdinaryQueues(draftControl.projectPath).catch(()=>{});this.publish();}
      }
    }
  }
  async enqueueOrdinaryMessage(value) {
    const payload = typeof value === "object" && value ? {...value} : {text:value};
    const dispatchHold = payload.dispatchHold === "preflight" ? "preflight" : null;
    delete payload.dispatchHold;
    const clientRequestId = String(payload.clientRequestId || "").trim().slice(0, 160) || null;
    const runtime = this.active();
    const draftKey = this.ordinarySubmissionKey(runtime);
    const draftSubmissionStarting = Boolean(!runtime?.threadId && this.ordinarySubmissionGates?.has?.(draftKey));
    const queueTarget = runtime?.threadId || (draftSubmissionStarting ? draftKey : null);
    if (!this.ordinaryQueueEnqueueOperations) this.ordinaryQueueEnqueueOperations = new Map();
    const operationKey = clientRequestId && queueTarget ? `${queueTarget}:${clientRequestId}` : null;
    const activeOperation = operationKey ? this.ordinaryQueueEnqueueOperations.get(operationKey) : null;
    if (activeOperation) return await activeOperation;
    const existingControl = this.queueControl(queueTarget);
    const existing = clientRequestId ? existingControl?.items.find(candidate => candidate.clientRequestId === clientRequestId) : null;
    if (existing) return this.getState();
    const text = String(payload.text || "").trim();
    const canvasContext = payload.canvasContext || null;
    const hasCanvas = canvasSnapshotHasSelection(canvasContext);
    const draftAttachments = this.attachmentService.list();
    if (!text && !draftAttachments.length && !hasCanvas) throw userError("empty_message", "Введите сообщение, выберите капсулу или добавьте вложение.", "Queued chat message is empty.");
    if (this.ideaArchitectScope) throw userError("ordinary_queue_unavailable", "Очередь доступна только в обычном чате.", "Idea Architect does not use the ordinary queue.");
    if (!queueTarget) throw userError("queue_thread_missing", "Дождитесь запуска первого ответа.", "The active thread has not been created yet.");
    if (runtime?.threadId&&this.managedThreads?.has?.(runtime.threadId)) throw userError("ordinary_queue_unavailable", "Этот рабочий чат сейчас принадлежит управляемому ходу.", "The target thread is currently owned by a managed turn.");
    if (this.composerAttachmentOwner()) throw userError("queue_edit_active", "Сначала сохраните или отмените редактирование сообщения очереди.", "A queued message is being edited.");
    const control = this.queueControl(queueTarget, true);
    const queueId = id("queued");
    const attachments = this.attachmentService.claimDraftForQueue(queueId);
    const item = {id:queueId, messageId:id("user"), clientRequestId, createdAt:new Date().toISOString(), attachments, deliveryState:"saving", deliveryError:null, dispatchHold, payload:{...payload, text, canvasContext, replyTo:text ? normalizeReplyTo(payload.replyTo) : null}};
    control.items.push(item);
    this.publish();
    let resolveOperation, rejectOperation;
    const operation = operationKey ? new Promise((resolve,reject)=>{resolveOperation=resolve;rejectOperation=reject;}) : null;
    if (operation) {
      operation.catch(()=>{});
      this.ordinaryQueueEnqueueOperations.set(operationKey,operation);
    }
    try {
      await this.persistOrdinaryQueues(control.projectPath);
      if (item.deliveryState === "saving") item.deliveryState = dispatchHold ? "held" : "queued";
      await this.persistOrdinaryQueues(control.projectPath);
      this.publish();
    } catch (error) {
      item.deliveryState = "failed";
      item.deliveryError = error?.userMessage || error?.message || "Не удалось сохранить очередь.";
      this.publish();
      rejectOperation?.(error);
      if (operationKey && this.ordinaryQueueEnqueueOperations.get(operationKey) === operation) this.ordinaryQueueEnqueueOperations.delete(operationKey);
      throw error;
    }
    if (runtime.threadId) this.scheduleOrdinaryQueue(runtime.threadId);
    const state = this.getState();
    resolveOperation?.(state);
    if (operationKey && this.ordinaryQueueEnqueueOperations.get(operationKey) === operation) this.ordinaryQueueEnqueueOperations.delete(operationKey);
    return state;
  }
  async releaseQueuedMessage(queueId, conversationTarget = null) {
    if(conversationTarget)this.assertConversationTarget(conversationTarget,{queueId});
    const found=this.findQueuedMessage(queueId),item=found?.item;
    this.assertNativeOutboxIdle(found?.control);
    if(!item)return this.publish();
    item.dispatchHold=null;
    if(item.deliveryState==="held"||item.deliveryState==="saving")item.deliveryState="queued";
    item.deliveryError=null;
    await this.persistOrdinaryQueues(found.control.projectPath);
    const state=this.publish();
    this.scheduleQueueTarget(found.threadId||this.activeQueueTarget());
    return state;
  }
  async cancelQueuedSubmission(queueId, conversationTarget = null) {
    if(conversationTarget)this.assertConversationTarget(conversationTarget,{queueId});
    const found=this.findQueuedMessage(queueId),control=found?.control,item=found?.item;
    this.assertNativeOutboxIdle(found?.control);
    if(!item||!control)return this.publish();
    if(item.delivering)throw userError("queued_message_delivering","Сообщение уже отправляется.","Queued message is already being delivered.");
    control.items=control.items.filter(candidate=>candidate!==item);
    this.attachmentService.reassignOwner?.(item.id,null);
    if(!control.items.length){control.paused=false;control.pauseReason=null;}
    await this.persistOrdinaryQueues(control.projectPath);
    return this.publish();
  }
  async removeQueuedMessage(queueId, conversationTarget = null) {
    if(conversationTarget)this.assertConversationTarget(conversationTarget,{queueId});
    const found = this.findQueuedMessage(queueId);
    this.assertNativeOutboxIdle(found?.control);
    const control = found?.control || null;
    const index = control?.items.findIndex(item => item.id === queueId) ?? -1;
    if (index < 0) return this.publish();
    if(control.items[index].delivering)throw userError("queued_message_delivering","Сообщение уже отправляется. Дождитесь результата или остановите ответ.","Queued message is already being delivered.");
    const [removed] = control.items.splice(index, 1);
    await this.attachmentService.discardQueue(removed.id);
    if (!control.items.length) { control.paused = false; control.pauseReason = null; }
    await this.persistOrdinaryQueues(control.projectPath);
    return this.publish();
  }
  async removeActiveCanvasContextItem(value={}) {
    await this.assertMaterialMutationAllowed();
    const kind=value?.kind==="group"?"group":"capsule", contextId=String(value?.id||"").trim(), queueId=String(value?.queueId||"").trim();
    if(!contextId)throw userError("canvas_context_ref_missing","Не удалось определить ссылку контекста.","Active Canvas context reference is missing.");
    const runtime=this.active();
    if(!runtime?.threadId)return this.publish();
    await this.hydrateActiveCanvasContext(runtime);
    const queuedTarget=queueId?this.findQueuedMessage(queueId):null;
    if(queuedTarget?.item?.delivering)throw userError("queued_message_delivering","Контекст сообщения уже отправляется. Дождитесь результата или остановите ответ.","Queued Canvas context is already being delivered.");
    const relevantControls=queueId?[queuedTarget?.control].filter(Boolean):[this.queueControl(runtime.threadId)].filter(Boolean);
    const controls=relevantControls;
    const discarded=[];
    for(const control of controls){
      for(let index=control.items.length-1;index>=0;index-=1){
        const item=control.items[index];
        if(queueId&&item.id!==queueId)continue;
        if(item.delivering)continue;
        const nextSnapshot=removeRefFromSnapshot(item.payload.canvasContext,kind,contextId);
        if(nextSnapshot===item.payload.canvasContext)continue;
        item.payload={...item.payload,canvasContext:nextSnapshot};
        if(item.editSnapshot?.payload)item.editSnapshot.payload={...item.editSnapshot.payload,canvasContext:removeRefFromSnapshot(item.editSnapshot.payload.canvasContext,kind,contextId)};
        const attachments=this.attachmentService.list(item.id);
        if(!String(item.payload.text||"").trim()&&!attachments.length&&!nextSnapshot){discarded.push(item.id);control.items.splice(index,1);}
      }
      if(!control.items.length){control.paused=false;control.pauseReason=null;}
      await this.persistOrdinaryQueues(control.projectPath);
    }
    await Promise.all(discarded.map(itemId=>this.attachmentService.discardQueue(itemId)));
    if(!queueId){
      runtime.activeCanvasContext=removeActiveCanvasRef(runtime.activeCanvasContext,kind,contextId).context;
      await this.persistActiveCanvasContext(runtime);
      if(runtime.status!=="running")this.restoreCanvasGrant(runtime);
    }
    const state=this.publish();
    this.scheduleOrdinaryQueue(runtime.threadId);
    return state;
  }
  async clearActiveCanvasContextItems(){
    await this.assertMaterialMutationAllowed();
    const runtime=this.active();
    if(!runtime?.threadId)return this.publish();
    await this.hydrateActiveCanvasContext(runtime);
    const control=this.queueControl(runtime.threadId);
    runtime.activeCanvasContext=clearActiveCanvasContext(runtime.activeCanvasContext);
    await this.persistActiveCanvasContext(runtime);
    const discarded=[];
    if(control){
      for(let index=control.items.length-1;index>=0;index-=1){
        const item=control.items[index];
        if(item.delivering)continue;
        item.payload={...item.payload,canvasContext:null};
        if(item.editSnapshot?.payload)item.editSnapshot.payload={...item.editSnapshot.payload,canvasContext:null};
        if(!String(item.payload.text||"").trim()&&!this.attachmentService.list(item.id).length){discarded.push(item.id);control.items.splice(index,1);}
      }
      if(!control.items.length){control.paused=false;control.pauseReason=null;}
      await this.persistOrdinaryQueues(control.projectPath);
    }
    await Promise.all(discarded.map(itemId=>this.attachmentService.discardQueue(itemId)));
    if(runtime.status!=="running")this.restoreCanvasGrant(runtime);
    return this.publish();
  }
  async clearAddedContextItems({expectedComposer}={}){
    const target=this.captureComposerMaterialOwner(expectedComposer);
    await this.assertMaterialMutationAllowed();
    this.captureComposerMaterialOwner(target);
    const runtime=this.active();
    if(this.composerAttachmentOwner())throw userError("queue_edit_active","Сначала сохраните или отмените редактирование сообщения очереди.","Cannot clear the draft while a queued message is being edited.");
    this.attachmentService.clear(null);
    runtime.activeCanvasContext=clearActiveCanvasContext(runtime.activeCanvasContext);
    if(runtime.threadId){
      await this.persistActiveCanvasContext(runtime);
      if(runtime.status!=="running")this.restoreCanvasGrant(runtime);
    }
    return this.publish();
  }
  async dispatcherOrdinaryOverview() {
    const projectPath = this.projectContextService.getContext().currentProjectDirectory || null;
    await this.restoreOrdinaryQueues(projectPath);
    let threads = [];
    try {
      const page = await this.historyService.list({archived:false, cursor:null, searchTerm:""});
      threads = (page.threads || []).filter(thread => !thread.taskGroup);
    } catch (_) {
      const record = await this.registry.get(projectPath);
      threads = (record.threadIds || []).map(threadId => ({id:threadId, name:threadId, preview:""}));
    }
    const queues = [];
    for (const [threadId, control] of this.ordinaryQueues) {
      if (this.queueProjectKey(control.projectPath) !== this.queueProjectKey(projectPath)) continue;
      if(control.ownerMode === "idea-architect")continue;
      for (const item of control.items) queues.push({...this.publicQueuedMessage(item), threadId, paused:Boolean(control.paused), pauseReason:control.pauseReason || null});
    }
    return {projectPath, activeThreadId:this.activeThreadId, threads, queues};
  }
  async beginQueuedMessageEdit(queueId, conversationTarget = null) {
    if(conversationTarget)this.assertConversationTarget(conversationTarget,{queueId});
    const control = this.queueControl(this.activeQueueTarget());
    this.assertNativeOutboxIdle(control);
    const item = control?.items.find(candidate => candidate.id === queueId);
    if (!item) return this.publish();
    if(item.delivering)throw userError("queued_message_delivering","Сообщение уже отправляется и больше не редактируется.","Queued message is already being delivered.");
    if (this.attachmentService.list().length) throw userError("composer_not_empty", "Сначала отправьте или уберите текущие вложения редактора.", "Composer attachments are not empty.");
    for (const candidate of control.items) candidate.editing = candidate === item;
    item.editSnapshot = {payload:{...item.payload}, attachmentRecords:(item.attachmentRecords || []).map(record => ({...record}))};
    await this.persistOrdinaryQueues(control.projectPath);
    return this.publish();
  }
  async saveQueuedMessageEdit(queueId, value = {}, conversationTarget = null) {
    if(conversationTarget)this.assertConversationTarget(conversationTarget,{queueId});
    const control = this.queueControl(this.activeQueueTarget());
    this.assertNativeOutboxIdle(control);
    const item = control?.items.find(candidate => candidate.id === queueId);
    if(item?.delivering)throw userError("queued_message_delivering","Сообщение уже отправляется и больше не редактируется.","Queued message is already being delivered.");
    if (!item) throw userError("queued_message_missing", "Сообщение уже отсутствует в очереди.", "Queued message was not found.");
    const text = String(value.text || "").trim();
    const canvasContext = Object.prototype.hasOwnProperty.call(value,"canvasContext") ? value.canvasContext : item.payload.canvasContext || null;
    const hasCanvas = canvasSnapshotHasSelection(canvasContext);
    if (!text && !this.attachmentService.list(item.id).length && !hasCanvas) throw userError("empty_message", "Сообщение очереди не может быть пустым.", "Queued message is empty.");
    item.payload = {...item.payload, ...value, text, canvasContext, replyTo:text ? normalizeReplyTo(value.replyTo) : null};
    item.attachments = this.attachmentService.list(item.id);
    item.editing = false;
    item.editSnapshot = null;
    item.deliveryState = "saving";
    item.deliveryError = null;
    this.publish();
    await this.persistOrdinaryQueues(control.projectPath);
    if (item.deliveryState === "saving") item.deliveryState = "queued";
    await this.persistOrdinaryQueues(control.projectPath);
    const state = this.publish();
    this.scheduleQueueTarget(this.activeQueueTarget());
    return state;
  }
  async cancelQueuedMessageEdit(queueId, conversationTarget = null) {
    if(conversationTarget)this.assertConversationTarget(conversationTarget,{queueId});
    const control = this.queueControl(this.activeQueueTarget());
    this.assertNativeOutboxIdle(control);
    const item = control?.items.find(candidate => candidate.id === queueId);
    if (item) {
      if (item.editSnapshot) {
        item.payload = {...item.editSnapshot.payload};
        this.attachmentService.clear(item.id);
        await this.attachmentService.restoreOwner(item.id, item.editSnapshot.attachmentRecords);
        item.attachments = this.attachmentService.list(item.id);
      }
      item.editing = false;
      item.editSnapshot = null;
    }
    await this.persistOrdinaryQueues(control?.projectPath);
    const state = this.publish();
    this.scheduleQueueTarget(this.activeQueueTarget());
    return state;
  }
  findQueuedMessage(queueId) {
    for (const [threadId, control] of this.ordinaryQueues) {
      const item = control.items.find(candidate => candidate.id === queueId);
      if (item) return {threadId, control, item};
    }
    return null;
  }
  async updateQueuedMessage(queueId, value = {}) {
    const found = this.findQueuedMessage(queueId);
    this.assertNativeOutboxIdle(found?.control);
    if(found?.item?.delivering)throw userError("queued_message_delivering","Сообщение уже отправляется и больше не редактируется.","Queued message is already being delivered.");
    if (!found) throw userError("queued_message_missing", "Сообщение уже отсутствует в очереди.", "Queued message was not found.");
    const text = String(value.text ?? found.item.payload.text ?? "").trim();
    if (!text && !this.attachmentService.list(queueId).length && !canvasSnapshotHasSelection(found.item.payload.canvasContext)) throw userError("empty_message", "Сообщение очереди не может быть пустым.", "Queued message is empty.");
    found.item.payload = {...found.item.payload, text};
    found.item.attachments = this.attachmentService.list(queueId);
    await this.persistOrdinaryQueues(found.control.projectPath);
    return this.dispatcherOrdinaryOverview();
  }
  async addAttachmentsToQueue(queueId, paths) {
    const found = this.findQueuedMessage(queueId);
    this.assertNativeOutboxIdle(found?.control);
    if(found?.item?.delivering)throw userError("queued_message_delivering","Сообщение уже отправляется: вложения изменить нельзя.","Queued message is already being delivered.");
    if (!found) throw userError("queued_message_missing", "Сообщение уже отсутствует в очереди.", "Queued message was not found.");
    await this.attachmentService.stageFiles(paths, {queueOwner:queueId,...(found.control.ownerMode === "idea-architect" ? {deliveryMode:"live_reference"} : {})});
    found.item.attachments = this.attachmentService.list(queueId);
    found.item.deliveryState = "saving";
    found.item.deliveryError = null;
    this.publish();
    await this.persistOrdinaryQueues(found.control.projectPath);
    if(found.item.deliveryState === "saving")found.item.deliveryState="queued";
    await this.persistOrdinaryQueues(found.control.projectPath);
    this.publish();
    return this.dispatcherOrdinaryOverview();
  }
  async removeQueuedAttachment(queueId, attachmentId) {
    const found = this.findQueuedMessage(queueId);
    this.assertNativeOutboxIdle(found?.control);
    if(found?.item?.delivering)throw userError("queued_message_delivering","Сообщение уже отправляется: вложения изменить нельзя.","Queued message is already being delivered.");
    if (!found) return this.dispatcherOrdinaryOverview();
    this.attachmentService.remove(attachmentId);
    found.item.attachments = this.attachmentService.list(queueId);
    found.item.deliveryState = "saving";
    found.item.deliveryError = null;
    this.publish();
    await this.persistOrdinaryQueues(found.control.projectPath);
    if(found.item.deliveryState === "saving")found.item.deliveryState="queued";
    await this.persistOrdinaryQueues(found.control.projectPath);
    this.publish();
    return this.dispatcherOrdinaryOverview();
  }
  async steerQueuedMessage(queueId, conversationTarget = null) {
    if(conversationTarget)this.assertConversationTarget(conversationTarget,{queueId});
    const runtime = this.active();
    const targetKey=this.activeQueueTarget();
    const control = this.queueControl(targetKey);
    this.assertNativeOutboxIdle(control);
    const index = control?.items.findIndex(item => item.id === queueId) ?? -1;
    if (index < 0) return this.publish();
    const item = control.items[index];
    if (item.delivering) throw userError("queued_message_delivering", "Сообщение уже досылается.", "Queued message is already being delivered.");
    if(control.ownerMode === "idea-architect"&&!control.activeDeliveryId)throw userError("no_active_turn","Активный фазовый ход уже завершился. Сообщение останется следующим в очереди.","Idea Architect steer has no owning queued delivery.");
    const publicItem=this.publicQueuedMessage(item);
    if (!publicItem.canSteer) throw userError("queued_context_cannot_steer", "Дослать в текущий ответ можно текст или изображение. Документы и контекст Canvas отправляются отдельным следующим ходом.", "turn/steer accepts text and image inputs, but not document or Canvas context inputs.");
    item.delivering = true;
    item.deliveryState = "dispatching";
    item.deliveryError = null;
    this.publish();
    let operation = null;
    if (!this.followUpOperations) this.followUpOperations = new Map();
    try {
      await this.persistOrdinaryQueues(control.projectPath);
      if (control.paused || control.pendingNativeControls || runtime.status !== "running" || !await this.waitForSteerableTurn(runtime) || control.paused || control.pendingNativeControls) {
        item.delivering = false;
        item.deliveryState = "queued";
        await this.persistOrdinaryQueues(control.projectPath);
        this.scheduleQueueTarget(targetKey);
        return this.publish();
      }
      operation = this.performFollowUp(runtime, item.payload.text, {replyTo:item.payload.replyTo || null, allowNextTurn:false, messageId:item.messageId,...(publicItem.attachments.length?{attachmentOwner:item.id}:{})});
      this.followUpOperations.set(runtime.threadId, operation);
      const result = await operation;
      if(control.ownerMode === "idea-architect"){
        item.delivering=false;item.deliveryState="dispatching";item.steeredWith=control.activeDeliveryId;
      }else{
        const currentIndex = control.items.indexOf(item);
        if (currentIndex >= 0) control.items.splice(currentIndex, 1);
        item.delivering = false;
        await this.attachmentService.discardQueue(item.id);
      }
      await this.persistOrdinaryQueues(control.projectPath);
      return {...this.publish(), ...(result?.followUpDelivery ? {followUpDelivery:result.followUpDelivery} : {})};
    } catch (error) {
      item.delivering = false;
      item.deliveryState = error?.code === "no_active_turn" ? "queued" : "failed";
      item.deliveryError = error?.code === "no_active_turn" ? null : (error?.userMessage || error?.message || "Не удалось дослать сообщение.");
      if(item.deliveryState === "failed"&&control.ownerMode === "idea-architect"){control.paused=true;control.pauseReason="error";}
      await this.persistOrdinaryQueues(control.projectPath).catch(() => {});
      this.publish();
      if (error?.code === "no_active_turn") { this.scheduleQueueTarget(targetKey); return this.getState(); }
      throw error;
    } finally {
      if (operation && this.followUpOperations.get(runtime.threadId) === operation) this.followUpOperations.delete(runtime.threadId);
    }
  }
  pauseOrdinaryQueue(threadId, reason) {
    const control = this.queueControl(threadId);
    if (!control?.items.length) return null;
    // The interrupted turn settles after shutdown has already held its outbox.
    if (this.applicationClosing && control.pauseReason === "application-shutdown") return null;
    control.paused = true;
    control.pauseReason = reason || "paused";
    return this.persistOrdinaryQueues(control.projectPath).catch(() => {});
  }
  pauseIdeaArchitectQueue(scope = this.ideaArchitectScope, reason = "mode") {
    const descriptor=this.ideaArchitectQueueDescriptor(scope),control=descriptor ? this.queueControl(descriptor.targetKey) : null;
    if(!control?.items.length)return null;
    if(reason==="mode"&&control.paused&&control.pauseReason&&control.pauseReason!=="mode")return this.persistOrdinaryQueues(control.projectPath).catch(()=>{});
    control.paused=true;control.pauseReason=reason || "mode";
    return this.persistOrdinaryQueues(control.projectPath).catch(()=>{});
  }
  async resumeIdeaArchitectQueue(scope = this.ideaArchitectScope,{automatic=false}={}) {
    const descriptor=this.ideaArchitectQueueDescriptor(scope),control=descriptor ? this.queueControl(descriptor.targetKey) : null;
    this.assertNativeOutboxIdle(control);
    if(!control?.items.length)return this.publish();
    if(!this.ideaArchitectQueueMatches(control,scope))throw userError("idea_architect_queue_target_changed","Очередь принадлежит другой фазе Idea Architect.","Cannot resume an Idea Architect queue in another phase.");
    if(automatic&&control.paused&&control.pauseReason!=="mode")return this.publish();
    control.paused=false;control.pauseReason=null;
    this.clearRuntimeError(this.active());
    await this.persistOrdinaryQueues(control.projectPath);
    const state=this.publish();this.scheduleIdeaArchitectQueue(descriptor.targetKey);return state;
  }
  async resumeOrdinaryQueue(conversationTarget = null) {
    if(conversationTarget)this.assertConversationTarget(conversationTarget);
    if(this.ideaArchitectScope)return this.resumeIdeaArchitectQueue(this.ideaArchitectScope);
    const control = this.queueControl(this.activeThreadId);
    this.assertNativeOutboxIdle(control);
    if (!control?.items.length) return this.publish();
    const workflow = await this.workflowContext("ordinary");
    if (this.ideaArchitectScope || (workflow.enabled && this.managedThreads?.has?.(this.activeThreadId))) throw userError("ordinary_queue_unavailable", "Очередь обычного чата останется на паузе, пока текущая managed-задача не завершится.", "Ordinary queue cannot resume while its target managed turn is active.");
    control.paused = false;
    control.pauseReason = null;
    await this.persistOrdinaryQueues(control.projectPath);
    const state = this.publish();
    this.scheduleOrdinaryQueue(this.activeThreadId);
    return state;
  }
  clearOrdinaryQueue(threadId) {
    const control = this.queueControl(threadId);
    if (!control) return;
    for (const item of control.items) this.attachmentService.discardQueue(item.id).catch(() => {});
    const timer = this.queueDrainTimers?.get(threadId);
    if (timer) clearImmediate(timer);
    this.queueDrainTimers?.delete(threadId);
    const projectPath = control.projectPath;
    this.ordinaryQueues.delete(threadId);
    this.persistOrdinaryQueues(projectPath).catch(() => {});
  }
  async drainOrdinaryQueue(threadId) {
    if(this.applicationClosing||this.shutdownOutboxHeld?.(threadId))return this.getState();
    const control = this.queueControl(threadId);
    if(control?.pendingNativeControls&&!control.paused&&control.items.length)control.nativeDispatchDeferred=true;
    if (!this.runtimes.get(threadId) || !control?.items.length || control.paused || control.pendingNativeControls || control.draining || control.items[0]?.editing || control.items[0]?.dispatchHold || this.ordinarySubmissionGates?.has?.(`thread:${threadId}`)) return this.getState();
    const drainToken = Symbol("ordinary-queue-drain");
    control.drainToken = drainToken;
    control.draining = true;
    control.drainingAt = Date.now();
    control.drainWatchdog = setTimeout(() => {
      control.drainWatchdog = null;
      this.recoverOrphanedQueueDeliveries();
      this.publish();
    }, ORDINARY_QUEUE_DRAIN_LEASE_MS);
    control.drainWatchdog.unref?.();
    try {
      while (control.items.length && !control.paused && !control.pendingNativeControls) {
        const runtime = this.runtimes.get(threadId);
        if (!runtime || runtimeBlocksDispatch(runtime) || this.ordinarySubmissionGates?.has?.(`thread:${threadId}`)) break;
        const workflow = await this.workflowContext("ordinary",runtime.projectPath||control.projectPath||null);
        if (workflow.enabled && this.managedThreads?.has?.(threadId)) { control.paused = true; control.pauseReason = "mode"; break; }
        if(control.paused||control.pendingNativeControls||runtimeBlocksDispatch(runtime)||this.ordinarySubmissionGates?.has?.(`thread:${threadId}`)||control.items[0]?.dispatchHold){if(control.pendingNativeControls&&!control.paused)control.nativeDispatchDeferred=true;break;}
        if (control.items[0]?.editing) break;
        const item = control.items[0];
        try {
        const invocation=this.nextQueuedInvocation(item);
        item.delivering=true;
        item.deliveryState="dispatching";
        item.deliveryError=null;
        this.publish();
        await this.persistOrdinaryQueues(control.projectPath);
        if(control.paused||control.pendingNativeControls){if(control.pendingNativeControls&&!control.paused)control.nativeDispatchDeferred=true;item.delivering=false;item.deliveryState=item.dispatchHold?"held":"queued";break;}
        const deliver=()=>this.sendMessage({...item.payload, messageId:item.messageId, attachmentOwner:item.id, attachmentRecovery:item.attachmentRecords, queuedThreadId:threadId});
        const deliveryPromise = this.queuedDispatchAdmission?this.queuedDispatchAdmission({ownerKind:"ordinary-chat",projectPath:control.projectPath||runtime.projectPath,ownerId:threadId,threadId,targetKey:threadId,...invocation},deliver):deliver();
        control.inFlight = deliveryPromise;
        const result = await deliveryPromise;
        if (control.drainToken !== drainToken) break;
        if (result?.phase === "error") throw result.error || userError("queue_delivery_failed", "Не удалось отправить сообщение из очереди.", "Queued delivery returned an error state.");
        if(control.items[0]===item)control.items.shift();
        item.delivering=false;
        await this.attachmentService.discardQueue(item.id);
        await this.persistOrdinaryQueues(control.projectPath);
        } catch (error) {
          if (control.drainToken === drainToken && control.items.includes(item)) {
            item.delivering=false;
            item.deliveryState=error?.code === "chat_busy" || error?.code === "no_active_turn" ? "queued" : "failed";
            item.deliveryError=error?.userMessage || error?.message || "Не удалось отправить сообщение из очереди.";
            control.paused=item.deliveryState === "failed";
            control.pauseReason=control.paused ? "error" : null;
            await this.persistOrdinaryQueues(control.projectPath).catch(()=>{});
          }
          break;
        }
      }
    } finally {
      if (control.drainToken === drainToken) {
        control.drainToken = null;
        control.draining = false;
        control.drainingAt = null;
        if (control.drainWatchdog) { clearTimeout(control.drainWatchdog); control.drainWatchdog=null; }
        if(!control.items.length&&control.pauseReason==="mode"){control.paused=false;control.pauseReason=null;}
        await this.persistOrdinaryQueues(control.projectPath);
        this.publish();
      }
      if (control.inFlight) control.inFlight = null;
    }
    return this.getState();
  }
  beginOrdinaryActivity(runtime){
    if(typeof this.projectIdForSourceReadonly!=='function'||!runtime?.threadId||!runtime.projectPath||this.runtimes.get(runtime.threadId)!==runtime||this.managedThreads?.has(runtime.threadId))return null;
    const sourceRoot=path.resolve(runtime.projectPath).replace(/\\\\/g,'/').toLowerCase();let projectId=null,captureError=null;try{projectId=this.projectIdForSourceReadonly(runtime.projectPath);if(typeof projectId!=='string'||!projectId)captureError='Native ordinary project binding is unavailable.';}catch(error){captureError=String(error?.message||error);}
    let activity=runtime[ORDINARY_LOCAL_ACTIVITY];if(!activity||activity.callbacks===0){activity={projectId,sourceRoot,captureError,ownerId:runtime.threadId,callbacks:0,modelWaits:0};Object.defineProperty(runtime,ORDINARY_LOCAL_ACTIVITY,{configurable:true,value:activity});}
    if(activity.projectId!==projectId||activity.sourceRoot!==sourceRoot||activity.ownerId!==runtime.threadId)return null;
    activity.callbacks++;notifyObservers(this,'ordinary-local-activity-changed',{kind:'native',projectId,ownerType:'ordinary-chat',ownerId:runtime.threadId});return {activity,ended:false};
  }
  endOrdinaryActivity(frame){
    if(!frame||frame.ended)return;frame.ended=true;frame.activity.callbacks=Math.max(0,frame.activity.callbacks-1);notifyObservers(this,'ordinary-local-activity-changed',{kind:'native',projectId:frame.activity.projectId,ownerType:'ordinary-chat',ownerId:frame.activity.ownerId});
  }
  async ordinaryModelWait(frame,operation){
    if(!frame)return operation();frame.activity.modelWaits++;notifyObservers(this,'ordinary-local-activity-changed',{kind:'native',projectId:frame.activity.projectId,ownerType:'ordinary-chat',ownerId:frame.activity.ownerId});
    try{return await operation();}finally{frame.activity.modelWaits=Math.max(0,frame.activity.modelWaits-1);notifyObservers(this,'ordinary-local-activity-changed',{kind:'native',projectId:frame.activity.projectId,ownerType:'ordinary-chat',ownerId:frame.activity.ownerId});}
  }
  executionActivityReadonly(){
    const rows=[];let count=0;for(const runtime of this.runtimes.values()){
      if(++count>4096)throw Object.assign(Error('Ordinary loaded-runtime observation exceeds its bound.'),{code:'CENTER_READ_LIMIT'});
      const activity=runtime[ORDINARY_LOCAL_ACTIVITY];if(!activity||activity.callbacks<=activity.modelWaits||activity.ownerId!==runtime.threadId||this.managedThreads?.has(runtime.threadId)||typeof runtime.projectPath!=='string'||!runtime.projectPath||activity.sourceRoot!==path.resolve(runtime.projectPath).replace(/\\\\/g,'/').toLowerCase())continue;
      if(activity.captureError)throw Object.assign(Error('Native ordinary local binding is unavailable: '+activity.captureError),{code:'CENTER_LOCAL_ACTIVITY_UNAVAILABLE'});
      rows.push({projectId:activity.projectId,ownerType:'ordinary-chat',ownerId:activity.ownerId,status:runtime.stopRequested?'pausing':'running'});
    }return rows;
  }
  async sendMessage(value) {
    const payload = typeof value === "object" && value ? value : {text: value};
    const attachmentOwner = payload.attachmentOwner || null;
    const text = String(payload.text || "").trim(); if (!text && !this.attachmentService.list(attachmentOwner).length && !canvasSnapshotHasSelection(payload.canvasContext)) return this.reportError(userError("empty_message", "Введите сообщение, выберите капсулу или добавьте вложение.", "Chat message is empty."));
    const replyTo = text ? normalizeReplyTo(payload.replyTo) : null;
    const queuedThreadId = String(payload.queuedThreadId || "").trim() || null;
    const activeBefore = queuedThreadId ? this.runtimes.get(queuedThreadId) : this.active();
    if (!activeBefore) throw userError("queued_thread_missing", "Чат очереди больше не доступен.", "Queued message target runtime is missing.");
    await this.assertOrdinaryLibraryWritable?.(activeBefore);
    if (runtimeBlocksDispatch(activeBefore)) throw userError("chat_busy", "Ответ ещё выполняется. Сообщение будет принято через очередь.", "A direct ordinary-chat dispatch was attempted while the runtime was busy.");
    const selectedContext=this.projectContextService.getContext();
    const projectRoot=activeBefore.projectPath||selectedContext.currentProjectDirectory||null;
    const runtimeWorkingRoot=activeBefore.workingRoot||(projectRoot===selectedContext.currentProjectDirectory?selectedContext.workingRoot:null)||projectRoot;
    const pendingImplementationContext = await this.resolvePendingImplementationContext(activeBefore);
    const implementationThreadCreated = activeBefore.onImplementationThreadCreated || null;
    let capabilityTurnId = null;
    let pendingCapability = null;
    let runtime = null;
    let attachmentRecovery = null;
    let attachmentsCleared = false;
    let activeContextCommitted = false;
    let previousActiveContext = null;
    let statisticsHandle = null;
    let recoveryContext = null;
    let localActivity = null;
    try {
      await this.ensureConnected();
      const context = await this.prepareCanvasContext(payload.canvasContext);
      if(activeBefore?.threadId)await this.hydrateActiveCanvasContext(activeBefore);
      const previewActive=applyCanvasContextPackage(activeBefore?.activeCanvasContext,context.package).context;
      const ordinaryInstructionSet=await this.ordinaryInstructionsFor(activeBefore,{captureNew:true});
      let workflow = await this.workflowContext("ordinary",projectRoot,ordinaryInstructionSet);
      if(pendingImplementationContext)workflow=this.ordinaryImplementationWorkflow(workflow,ordinaryInstructionSet);
      const configuredAccessMode=this.getAccessMode();
      const accessMode=ordinaryTurnAccessMode(workflow.enabled,configuredAccessMode);
      const dynamicTools=[...workflow.dynamicTools,...this.canvasToolsForAccess(accessMode,this.canvasToolHints(previewActive),projectRoot),...(pendingImplementationContext?IMPLEMENTATION_CONTEXT_TOOLS:[])];
      const workingRoot=pendingImplementationContext?.workingRoot||runtimeWorkingRoot||null;
      const policy = this.permissionPolicyService.build(accessMode, {projectRoot,workingRoot,cwd: pendingImplementationContext ? workingRoot : (workflow.instructionRoot || workflow.controlPlaneRoot || workingRoot), controlPlaneRoot: workflow.controlPlaneRoot || null});
      const catalog = this.modelCatalogService.getState();
      const model = this.selectedCatalogModel(catalog);
      const ordinaryRules=await userRulesSnapshot(this.userRulesService,{ownerKind:"ordinary-chat",projectRoot,userRulesLocale:ordinaryInstructionSet?.locale??'ru'});
      const turnDeveloperInstructions = mergeInstructions(workflow.enabled
        ? workflow.developerInstructions
        : mergeInstructions(workflow.developerInstructions, policy.developerInstructions), implementationContextInstructions(pendingImplementationContext),ordinaryRules?.text);
      const threadDeveloperInstructions=workflow.enabled?workflow.developerInstructions:
        mergeInstructions(ordinaryInstructionSet?workflow.developerInstructions:'',policy.developerInstructions);
      const threadOptions = {...workflow,dynamicTools,developerInstructions:appendUserRules(threadDeveloperInstructions,ordinaryRules)};
      const resumingExistingThread = Boolean(activeBefore?.threadId);
      runtime = queuedThreadId ? activeBefore : await this.ensureRuntimeForFirstMessage(policy, model?.id, threadOptions,{runtime:activeBefore,context:selectedContext});
      runtime.projectPath=runtime.projectPath||projectRoot;
      runtime.workingRoot=runtime.workingRoot||workingRoot||projectRoot;
      localActivity=this.beginOrdinaryActivity(runtime);
      try { payload.onRuntimeReady?.(runtime); } catch (_) {}
      if (pendingImplementationContext && !runtime.implementationContext) {
        runtime.implementationContext = pendingImplementationContext;
        await this.persistImplementationContext(runtime);
        try {
          if (typeof implementationThreadCreated === "function") await implementationThreadCreated(runtime.threadId);
          else if (this.implementationThreadCreatedHandler) await this.implementationThreadCreatedHandler(pendingImplementationContext,runtime.threadId);
        } catch (error) { this.logEvent("codex.implementation_context.link_failed",{threadId:runtime.threadId,error:String(error?.message||error)}); }
        await this.registry.setPendingImplementationContext?.(runtime.projectPath,null);
      }
      await this.hydrateActiveCanvasContext(runtime);
      await this.hydrateDocumentReferences(runtime);
      previousActiveContext=normalizeActiveCanvasContext(runtime.activeCanvasContext);
      const activeUpdate=applyCanvasContextPackage(previousActiveContext,context.package);
      const nextActiveContext=activeUpdate.context;
      const contextDeltaPrompt=canvasContextDeltaPrompt(activeUpdate.added,previousActiveContext.pendingRemoved);
      if (payload.queuedThreadId && runtime.threadId !== payload.queuedThreadId) throw userError("queued_thread_changed", "Чат изменился до отправки сообщения из очереди.", "Queued message target thread changed.");
      if (resumingExistingThread) await this.ordinaryModelWait(localActivity,()=>resumeWithInstructionSource(this.historyService, runtime.threadId, {
        dynamicTools,
        developerInstructions: appendUserRules(threadDeveloperInstructions,ordinaryRules),
        cwd: workflow.instructionRoot || policy.cwd,
        config: workflow.config
      }, this.validatedInstructionThreads?.has(runtime.threadId) ? null : workflow.instructionSource));
      await this.ensureUserRulesDelivery(runtime.threadId,ordinaryRules,{started:!resumingExistingThread});
      if (workflow.instructionSource) {
        if (!this.validatedInstructionThreads) this.validatedInstructionThreads = new Set();
        this.validatedInstructionThreads.add(runtime.threadId);
      }
      runtime.activeCanvasContext=nextActiveContext;
      this.restoreCanvasGrant(runtime,accessMode);
      const prepared = await this.attachmentService.prepareForTurn({threadId: runtime.threadId, owner:attachmentOwner});
      attachmentRecovery = Array.isArray(payload.attachmentRecovery) ? payload.attachmentRecovery : prepared;
      const inputPolicy = this.attachmentService.intentInputs(projectRoot, attachmentOwner);
      runtime.documentReferences=mergeDocumentReferences(runtime.documentReferences,inputPolicy.references);
      runtime.documentReferencesHydrated=true;
      await this.registry?.setDocumentReferences?.(runtime.projectPath,runtime.threadId,runtime.documentReferences);
      const embedded = prepared;
      const referenceText = runtime.documentReferences.length ? `Durable document references for this chat (live links; read by path only when relevant):\n${JSON.stringify(runtime.documentReferences, null, 2)}` : "";
      const implementationPrompt = await implementationContextInitialPrompt(runtime.implementationContext);
      const requestText = [implementationPrompt, encodeReplyTurnInput(text, replyTo)].filter(Boolean).join("\n\n");
      const outgoingInstructions=runtime.outgoingWorkspacePath?require('./ordinary-instruction-parts').render(ordinaryInstructionSet,'outgoing',{path:JSON.stringify(runtime.outgoingWorkspacePath)}):"";
      const request = buildTurnRequest({threadId: runtime.threadId, text: [requestText, referenceText].filter(Boolean).join("\n\n"), model, effort: catalog.selectedReasoningEffort, summary: "none", policy, attachments: embedded, canvasContextText: contextDeltaPrompt, developerInstructions: mergeInstructions(turnDeveloperInstructions,outgoingInstructions), outputSchema: workflow.enabled ? ordinaryRoutingOutputSchema(workflow.routingRoutes || undefined,ordinaryInstructionSet?.locale) : null});
      if (process.env.VSC_IA_DIAGNOSTICS === "1" && runtime.implementationContext) console.log(`[Implementation] prompt-dispatch ${JSON.stringify({thread_id:runtime.threadId,package_id:runtime.implementationContext.packageId,initial_context_applied:Boolean(implementationPrompt),initial_context_chars:implementationPrompt.length,linked_document_count:Math.max(0,runtime.implementationContext.documents.length-1),smart_memory:false})}`);
      const turnMessageStart = runtime.messages.length;
      const attachments = this.attachmentService.list(attachmentOwner),userMessageId=String(payload.messageId || "").trim() || id("user");
      const userMessage=this.addMessage(runtime, "user", text || "Контекст Canvas", {id:userMessageId,attachments, canvasContext: context.package, canvasContextCommitted:false, warnings: context.warnings, ...(replyTo ? {replyTo} : {})}); this.attachmentService.clear(attachmentOwner);
      attachmentsCleared = true;
      if (runtime.title === "Новый чат") { runtime.title = require("./thread-title-service").makeThreadTitle(text); this.historyService.setInitialName(runtime.threadId, text).catch(() => {}); }
      const requestedTimeout = Number(payload.turnTimeoutMs);
      const timeoutMs = Number.isFinite(requestedTimeout) && requestedTimeout > 0
        ? Math.min(requestedTimeout, this.config.taskTurnTimeoutMs || requestedTimeout)
        : (this.config.turnTimeoutMs || this.config.rpcTimeoutMs);
      runtime.codeStats = {files: 0, additions: 0, deletions: 0};
      this.clearRuntimeError(runtime);
      const assistant = this.addMessage(runtime, "assistant", "", {streaming: true, workflowRouting: workflow.enabled}); const stream = new MessageStreamService({...this.modelDispatchPersistence(runtime,{ordinaryLibrary:true}),beforeStart:request=>this.validateModelDispatch(runtime,request),rpc: this.connectionService.getRpc(), timeoutMs}); const streamMessages=this.bindStreamMessages(runtime,stream,assistant,{workflowRouting:workflow.enabled}); this.clearTurnReconciliation(runtime);runtime.approvalHint=false;runtime.stream = stream; runtime.status = "running"; runtime.activeModelId = model?.id || null; runtime.activeReasoningEffort = catalog.selectedReasoningEffort || null;
      statisticsHandle = await this.usageStatisticsService?.beginTurn({projectRoot:runtime.projectPath,threadId:runtime.threadId,text:text || "Контекст Canvas",canvasContext:context.package,attachments,modelId:model?.id || null,reasoningEffort:catalog.selectedReasoningEffort || null,issuedSettings:captureOrdinaryIssuedSettings(request,{accessMode})}).catch(()=>null);
      await this.beginObservedOperation(runtime,{owner:"ordinary-chat"});
      this.publish();
      pendingCapability = this.registerPendingTurnCapability({threadId: runtime.threadId, mode: "ordinary", dynamicTools,projectRoot});
      const started = await this.ordinaryModelWait(localActivity,()=>stream.start(request));
      this.captureOrdinaryLiveTurn(runtime,localActivity,{turnId:started.turnId,userMessageId,request});
      if(await this.appendRecoveryStart(runtime,workflow,started.turnId,userMessage))recoveryContext={turnId:started.turnId,messageStart:turnMessageStart};
      await this.persistSentMaterials(runtime,userMessageId,prepared);
      this.publish();
      await this.usageStatisticsService?.bindTurn(statisticsHandle,started.turnId).catch(()=>{});
      if (runtime.implementationContext && implementationPrompt) {
        runtime.implementationContext = {...runtime.implementationContext, initialDelivered:true};
        await this.persistImplementationContext(runtime);
      }
      runtime.activeCanvasContext=commitActiveCanvasContext(nextActiveContext,runtime.activeCanvasContext);
      runtime.activeCanvasContextHydrated=true;
      activeContextCommitted=true;
      this.replaceMessage(runtime,userMessage.id,{canvasContextCommitted:true});
      await this.persistActiveCanvasContext(runtime).catch(error=>this.logEvent("codex.active_canvas_context.persist_failed",{threadId:runtime.threadId,error:String(error?.message||error)}));
      capabilityTurnId = started.turnId;
      runtime.activeTurnId = started.turnId;
      await this.confirmObservedExecutor(runtime,started.turnId);
      this.registerTurnCapability({turnId: started.turnId, threadId: runtime.threadId, mode: "ordinary", dynamicTools,projectRoot});
      this.releasePendingTurnCapability(runtime.threadId, pendingCapability);
      this.eventRouter.bindTurn(runtime.threadId, started.turnId);
      const response = await this.ordinaryModelWait(localActivity,()=>started.completion);
      streamMessages.finalize(response);
      if (workflow.enabled) this.finalizeOrdinaryRouting(runtime, {messageStart: turnMessageStart, messages: stream.messages, response, turnId: started.turnId});
      if (workflow.enabled && !this.peekLifecycleSignal(runtime.threadId)) {
        const kind = parseLifecycleMarker(response) || parseLifecycleMarker(stream.messages.at(-1)?.text);
        if (kind) {
          const lastAssistant = runtime.messages.filter(message => message.role === "assistant").at(-1);
          if (lastAssistant && parseLifecycleMarker(lastAssistant.text)) this.replaceMessage(runtime, lastAssistant.id, {text: lifecycleVisibleText(kind), structuredControl: true});
          this.lifecycleSignals.set(runtime.threadId, {kind, threadId: runtime.threadId, turnId: started.turnId, callId: `marker-${started.turnId}`, at: new Date().toISOString()});
        }
      }
      if(recoveryContext)await this.appendRecoveryTerminal(runtime,started.turnId,"completed",runtime.messages.slice(recoveryContext.messageStart));
      this.approvalService?.discardTurn?.(runtime.threadId,started.turnId);
      runtime.status = "idle";
      runtime.activeTurnId = null;
      runtime.stream = null;
      runtime.serverThreadStatus = {type:"idle", activeFlags:[]};
      runtime.approvalHint = false;
      runtime.activeModelId = null;
      runtime.activeReasoningEffort = null;
      runtime.error = null;
      this.clearTurnReconciliation(runtime);
      this.clearStopRequest(runtime);
      this.restoreCanvasGrant(runtime,accessMode);
      if (runtime.threadId !== this.activeThreadId) runtime.hasUnreadUpdates = true;
      const instructionDelivery=await instructionDeliveryReceipt({userRules:userRulesReceipt(ordinaryRules),scope:INSTRUCTION_SCOPES.ORDINARY_PROJECT,ownerKind:"ordinary-chat",ownerId:runtime.threadId,role:"ordinary-chat",mode:"ordinary",instructionSourcePaths:workflow.instructionSourcePaths,developerInstructions:turnDeveloperInstructions,requestedModelId:catalog.selectedModelId,resolvedModelId:model?.id||null,requestedReasoningEffort:catalog.selectedReasoningEffort,resolvedReasoningEffort:catalog.selectedReasoningEffort||null,accessMode,workingRoot:policy.cwd,controlPlaneRoot:workflow.controlPlaneRoot,policy,attachments:embedded,outputSchema:workflow.enabled?ordinaryRoutingOutputSchema(workflow.routingRoutes||undefined,ordinaryInstructionSet?.locale):null});
      this.emitInstructionDelivery(instructionDelivery,runtime.projectPath);
      const completed = {...this.publish(), lastTurn: {threadId: runtime.threadId, turnId: started.turnId, modelId: model?.id || null, reasoningEffort: catalog.selectedReasoningEffort || null, usage: stream.lastUsage || null,instructionDelivery}, lifecycleSignal: this.peekLifecycleSignal(runtime.threadId)};
      this.scheduleOrdinaryQueue(runtime.threadId);
      Promise.allSettled([
        this.finishObservedOperation(runtime,"success",{turnId:started.turnId,action:"Codex подтвердил успешное завершение"}),
        this.usageStatisticsService?.completeTurn(statisticsHandle,{status:"completed",response,activities:stream.activities,codeStats:stream.codeStats,usage:stream.lastUsage})
      ]).then(() => this.publish()).catch(() => {});
      return completed;
    } catch (error) {
      const terminalStream=runtime?.stream||null,terminalTurnId=runtime?.activeTurnId||terminalStream?.active?.turnId||null,interrupted=error?.code==="turn_interrupted";
      if(runtime&&!activeContextCommitted&&previousActiveContext){runtime.activeCanvasContext=previousActiveContext;this.restoreCanvasGrant(runtime);}
      let terminalState;
      if(interrupted&&runtime){
        runtime.status="idle";runtime.activeTurnId=null;runtime.stream=null;runtime.serverThreadStatus={type:"idle",activeFlags:[]};runtime.approvalHint=false;runtime.activeModelId=null;runtime.activeReasoningEffort=null;runtime.error=null;this.clearTurnReconciliation(runtime);this.clearStopRequest(runtime);
        this.approvalService?.discardTurn?.(runtime.threadId,terminalTurnId);
        for(const message of runtime.messages.filter(item=>item.streaming))this.replaceMessage(runtime,message.id,{streaming:false,stopped:true});
        this.pauseOrdinaryQueue(runtime.threadId,"stopped");
        terminalState=this.publish();
      }else terminalState=this.failRuntime(runtime || this.active(), error);
      const confirmedTerminal=interrupted||["turn_failed","server_overloaded"].includes(error?.code)||isUsageLimitError(error);
      if(recoveryContext&&confirmedTerminal)await this.appendRecoveryTerminal(runtime,terminalTurnId,interrupted?"stopped":"failed",runtime.messages.slice(recoveryContext.messageStart),error);
      const statisticsCompletion=this.usageStatisticsService?.completeTurn(statisticsHandle,{status:interrupted?"stopped":"error",error:error?.userMessage || error?.message || "Ответ завершился ошибкой",errorCode:error?.code||null,activities:terminalStream?.activities || [],codeStats:terminalStream?.codeStats || runtime?.codeStats || {},usage:terminalStream?.lastUsage || null});
      const operationCompletion=runtime?.operationId
        ? interrupted
          ? this.finishObservedOperation(runtime,"stopped",{turnId:terminalTurnId,action:"Codex подтвердил остановку"})
          : ["turn_failed","server_overloaded"].includes(error?.code)
            ? this.finishObservedOperation(runtime,"error",{turnId:terminalTurnId,action:"Codex подтвердил завершение с ошибкой"})
            : this.loseObservedConfirmation(runtime,error)
        : null;
      Promise.allSettled([statisticsCompletion,operationCompletion]).then(()=>this.publish()).catch(()=>{});
      if (attachmentsCleared && attachmentRecovery?.length) await this.attachmentService.restoreOwner(attachmentOwner, attachmentRecovery).catch(() => {});
      return terminalState;
    } finally {
      this.endOrdinaryActivity(localActivity);
      this.releaseTurnCapability(capabilityTurnId);
      this.releasePendingTurnCapability(pendingCapability?.threadId, pendingCapability);
    }
  }
  async waitForFollowUp(threadId) {
    const operation=this.followUpOperations?.get(threadId);
    if(operation)await operation;
  }
  async waitForSteerableTurn(runtime, timeoutMs=5000) {
    const deadline=Date.now()+timeoutMs;
    while(runtime?.status==="running"&&Date.now()<deadline){
      if(runtime.activeTurnId||runtime.stream?.active?.turnId)return true;
      await new Promise(resolve=>setTimeout(resolve,25));
    }
    return Boolean(runtime?.stream?.active&&(runtime.activeTurnId||runtime.stream.active.turnId));
  }
  async steerActiveTurn(value) {
    const payload=typeof value==="object"&&value?value:{text:value};
    const text=String(payload.text||"").trim(),replyTo=normalizeReplyTo(payload.replyTo);
    const attachments=this.attachmentService.list();
    const images=attachments.filter(item=>item?.kind==="image");
    if(!text&&!images.length)throw userError("empty_follow_up","Введите текст или добавьте изображение, которое нужно дослать Codex.","Follow-up message is empty.");
    if(images.length!==attachments.length)throw userError("follow_up_attachments","В текущий ответ можно дослать текст или изображение. Документы останутся для следующего хода.","Only image attachments are supported by turn/steer.");
    const runtime=this.active();
    if(!runtime?.threadId||runtime.status!=="running"||!await this.waitForSteerableTurn(runtime))throw userError("no_active_turn","Активный ответ уже завершился. Отправьте сообщение обычным способом.","There is no active turn to steer.");
    const threadId=runtime.threadId,wasManaged=this.managedThreads.has(threadId);
    const operation=this.performFollowUp(runtime,text,{wasManaged,replyTo,...(images.length?{attachmentOwner:null}:{})});
    if(!this.followUpOperations)this.followUpOperations=new Map();
    this.followUpOperations.set(threadId,operation);
    try{const result=await operation;if(images.length)this.attachmentService.clear();return result;}
    finally{if(this.followUpOperations.get(threadId)===operation)this.followUpOperations.delete(threadId);}
  }
  async performFollowUp(runtime,text,{wasManaged=false,replyTo=null,allowNextTurn=true,attachmentOwner=undefined,messageId=null}={}) {
    const requestText=encodeReplyTurnInput(text,replyTo);
    const preparedAttachments=attachmentOwner===undefined?[]:await this.attachmentService.prepareForTurn({threadId:runtime.threadId,owner:attachmentOwner});
    const images=preparedAttachments.filter(item=>item?.kind==="image");
    if(images.length!==preparedAttachments.length)throw userError("follow_up_attachments","Документы нельзя частично дослать в активный ход.","Only image attachments are supported by turn/steer.");
    const catalog=this.modelCatalogService?.getState?.()||{models:[],selectedModelId:null};
    const modelId=runtime.activeModelId||catalog.selectedModelId;
    const model=(catalog.models||[]).find(candidate=>candidate.id===modelId)||null;
    if(images.length&&model&&!model.inputModalities?.includes("image"))throw userError("image_not_supported","Выбранная модель не поддерживает изображения.",`Model ${model.id} lacks image input.`);
    const input=[];
    if(requestText)input.push({type:"text",text:requestText});
    for(const image of images)input.push({type:"localImage",path:image.stagedPath});
    if(!input.length)throw userError("empty_follow_up","Досылаемое сообщение пусто.","Follow-up input is empty.");
    const publicAttachments=attachmentOwner===undefined?[]:this.attachmentService.list(attachmentOwner);
    const rpc=this.connectionService.getRpc();
    let previousTurnId=null,lastError=null;
    for(let attempt=0;attempt<2;attempt++){
      const turnId=runtime.activeTurnId||runtime.stream?.active?.turnId||null;
      if(!turnId||!runtime.stream?.active)break;
      if(attempt&&turnId===previousTurnId)break;
      previousTurnId=turnId;
      try{
        this.validateModelDispatch(runtime,{threadId:runtime.threadId,expectedTurnId:turnId},"steer");
        const result=await rpc.request("turn/steer",{threadId:runtime.threadId,input,expectedTurnId:turnId});
        this.addMessage(runtime,"user",text||"Изображение",{...(messageId?{id:messageId}:{}),steered:true,steeredTurnId:result?.turnId||turnId,...(publicAttachments.length?{attachments:publicAttachments}:{}),...(replyTo?{replyTo}: {})});
        return {...this.publish(),followUpDelivery:{mode:"steer",threadId:runtime.threadId,turnId:result?.turnId||turnId,characters:text.length}};
      }catch(error){
        lastError=error;
        const currentTurnId=runtime.activeTurnId||runtime.stream?.active?.turnId||null;
        if(runtime.stream?.active&&currentTurnId&&currentTurnId!==turnId)continue;
        if(runtime.stream?.active)throw error;
      }
    }
    if(wasManaged&&!images.length){
      await rpc.request("thread/inject_items",{threadId:runtime.threadId,items:[{type:"message",role:"user",content:[{type:"input_text",text:requestText}]}]});
      this.addMessage(runtime,"user",text,{...(messageId?{id:messageId}:{}),steered:true,queuedBetweenTurns:true,...(replyTo?{replyTo}: {})});
      return {...this.publish(),followUpDelivery:{mode:"inject",threadId:runtime.threadId,turnId:null,characters:text.length}};
    }
    if(runtime.status!=="running"){
      if(!allowNextTurn)throw userError("no_active_turn","Активный ответ уже завершился. Сообщение останется следующим в очереди.","There is no active turn to steer.");
      const state=await this.sendMessage({text,...(messageId?{messageId}:{}),...(attachmentOwner!==undefined?{attachmentOwner}:{})});
      return {...state,followUpDelivery:{mode:"next-turn",threadId:runtime.threadId,turnId:state.lastTurn?.turnId||null,characters:text.length}};
    }
    throw lastError||userError("follow_up_failed","Не удалось дослать сообщение в активный ответ.","turn/steer failed.");
  }
  taskAttachmentsForTurn(attachments = []) {
    return attachments.map(item => {
      const stagedPath = item?.snapshotPath || item?.sourcePath;
      const name = String(item?.name || path.basename(stagedPath || "attachment"));
      const extension = path.extname(name).toLowerCase();
      return {
        name,
        extension,
        kind: [".png", ".jpg", ".jpeg", ".webp"].includes(extension) ? "image" : "document",
        size: Number(item?.size || 0),
        stagedPath,
        extractedPath: null,
        origin: "task-snapshot"
      };
    }).filter(item => item.stagedPath && path.isAbsolute(item.stagedPath));
  }
  async createManagedTaskChat(options = {}) {
    const mode = String(options.mode || "task-dialogue").trim().toLowerCase();
    if (!TURN_MODES.includes(mode) || mode === "ordinary") throw userError("invalid_workflow_mode", "У рабочего чата не задан корректный режим.", `Invalid managed chat mode: ${options.mode}`);
    const instructionScope=requireInstructionScope(options.instructionScope,new Set([INSTRUCTION_SCOPES.CONTINUOUS_MANAGED]));
    if(!options.projectRoot)throw userError("instruction_project_root_required","Управляемый чат не получил явный корень своего проекта.","Managed chat dispatch requires an explicit projectRoot.");
    await this.ensureConnected();
    const workflow = await this.workflowContext(mode,options.conversationProjectRoot||options.projectRoot);
    const instructionRoot=options.managedInstructionRoot===null?null:(options.managedInstructionRoot||workflow.instructionRoot);
    const managedAttachments=this.taskAttachmentsForTurn(options.attachments||[]);
    const basePolicy = this.permissionPolicyService.build(options.accessMode || "workspaceWrite", {
      projectRoot: options.projectRoot,
      cwd: options.workingDirectory || null,
      managed: true,
      networkAccess: options.networkAccess,
      includeProjectRules: options.applyProjectRulesToSmartMemory === undefined ? workflow.applyProjectRulesToSmartMemory === true : options.applyProjectRulesToSmartMemory === true,
      controlPlaneRoot: options.controlPlaneRoot || null,
      scopedReadRoot: options.scopedReadRoot || null
    });
    const projectRoot=options.projectRoot;
    const conversationProjectRoot=options.conversationProjectRoot||projectRoot;
    const policy=managedPermissionPolicy(basePolicy,{projectRoot,controlPlaneRoot:options.controlPlaneRoot||null,instructionRoot,attachments:managedAttachments,profileMode:managedProjectProfileMode(options)});
    const catalog = this.modelCatalogService.getState();
    const model = this.resolveWorkflowModel(options.modelId, catalog);
    if(!model)throw userError("configured_model_unavailable","Выбранная модель сейчас недоступна.",`Configured model ${options.modelId||catalog.selectedModelId||"<none>"} is unavailable.`);
    const effort = this.modelCatalogService.resolveEffort(model, options.reasoningEffort || catalog.selectedReasoningEffort);
    if(options.replaceWorkflowInstructions===true)throw userError("instruction_scope_conflict","Профиль инструкций рабочего чата противоречит устаревшему флагу замены.","continuous-managed cannot replace workflow instructions.");
    const rulesSnapshot=await userRulesSnapshot(this.userRulesService,options);
    const developerInstructions=mergeInstructions(workflow.developerInstructions,options.developerInstructions,policy.developerInstructions,rulesSnapshot?.text);
    const disabledToolNames=new Set((options.disabledToolNames||[]).map(value=>String(value||"").trim()).filter(Boolean));
    const phaseWorkflowTools=workflow.dynamicTools.filter(tool=>(tool.name!=="publish_workflow_plan"||Boolean(options.workflowPlanPath))&&!disabledToolNames.has(tool.name));
    const initialCanvasTools=options.disableDynamicTools?[]:this.canvasToolsForAccess(options.accessMode||"workspaceWrite",this.canvasToolHints(options.canvasContext));
    // The managed instruction directory is a readable source of app-owned
    // guidance, never the worker's project workspace. Keeping the project
    // working directory here is essential for both file tools and the native
    // Windows sandbox runtime roots.
    const threadPolicy={...policy,cwd:policy.cwd};
    const startedThread=await startWithInstructionSource(new CodexThreadService({rpc:this.connectionService.getRpc(),config:this.config}),threadPolicy,model?.id,{
      dynamicTools:[...(options.disableDynamicTools?[]:phaseWorkflowTools),...initialCanvasTools],
      developerInstructions,
      config:{...agentFeatureConfig(workflow.config,options.agentMode),...(policy.permissionProfileConfig||{})}
    },options.replaceWorkflowInstructions?null:workflow.instructionSource);
    const runtime=this.runtimeFromThread(startedThread.thread);
    await this.ensureUserRulesDelivery(runtime.threadId,rulesSnapshot,{started:true});
    runtime.title=String(options.taskTitle||runtime.title||"Управляемая задача").trim();
    runtime.projectPath=conversationProjectRoot;
    this.runtimes.set(runtime.threadId,runtime);
    this.eventRouter.register(runtime);
    if(typeof this.registry?.claimThreadOwner==="function")await this.registry.claimThreadOwner(runtime.projectPath,runtime.threadId,this.managedConversationOwner(options));
    if(workflow.instructionSource){
      if(!this.validatedInstructionThreads)this.validatedInstructionThreads=new Set();
      this.validatedInstructionThreads.add(runtime.threadId);
    }
    if(options.hiddenContext!==true)await this.registry.register(runtime.projectPath,runtime.threadId,{makeActive:false,owner:this.managedConversationOwner(options)});
    if(typeof options.onThreadSelected==="function")await options.onThreadSelected(runtime.threadId);
    const delivery=await instructionDeliveryReceipt({userRules:userRulesReceipt(rulesSnapshot),scope:instructionScope,ownerKind:options.ownerKind||"managed-task",ownerId:options.ownerId||options.taskId||null,role:options.role||null,mode,instructionSourcePaths:workflow.instructionSourcePaths,developerInstructions,requestedModelId:options.modelId||catalog.selectedModelId,resolvedModelId:model?.id||null,requestedReasoningEffort:options.reasoningEffort||catalog.selectedReasoningEffort,resolvedReasoningEffort:effort||null,accessMode:options.accessMode||"workspaceWrite",workingRoot:policy.cwd,controlPlaneRoot:options.controlPlaneRoot||workflow.controlPlaneRoot,policy,permissionConfirmation:startedThread,attachments:managedAttachments,outputSchema:options.outputSchema||null});
    this.emitInstructionDelivery(delivery,conversationProjectRoot);
    return {threadId:runtime.threadId,modelId:model?.id||null,reasoningEffort:effort||null,staticInstructionHash:instructionHash(developerInstructions),instructionDelivery:delivery};
  }
  async sendManagedTurn(options = {}) {
    // Legacy continuous workflow may explicitly isolate a NEW phase from its
    // routing chat. Durable role-isolated work always resumes its own ID.
    if(options.threadId&&(options.requireExistingThread===true||options.instructionScope==="role-isolated"))options={...options,isolateThread:false,requireExistingThread:true};
    const text = String(options.text || "").trim();
    if (!text || (!options.threadId && options.isolateThread !== true)) throw userError("invalid_workflow_turn", "У рабочего хода нет текста или контекста.", "Managed workflow turn requires text and a context or isolateThread=true.");
    const mode = String(options.mode || "").trim().toLowerCase();
    if (!TURN_MODES.includes(mode) || mode === "ordinary") throw userError("invalid_workflow_mode", "У рабочего хода не задан корректный режим.", `Invalid managed turn mode: ${options.mode}`);
    const instructionScope=requireInstructionScope(options.instructionScope,new Set([INSTRUCTION_SCOPES.CONTINUOUS_MANAGED,INSTRUCTION_SCOPES.ROLE_ISOLATED]));
    if(!options.projectRoot)throw userError("instruction_project_root_required","Внутренний исполнитель не получил явный корень своего проекта.","Managed model dispatch requires an explicit projectRoot.");
    if(instructionScope===INSTRUCTION_SCOPES.CONTINUOUS_MANAGED&&options.replaceWorkflowInstructions===true)throw userError("instruction_scope_conflict","Профиль инструкций рабочего хода противоречит устаревшему флагу замены.","continuous-managed cannot replace workflow instructions.");
    if (options.threadId) await this.waitForFollowUp(options.threadId);
    await this.ensureConnected();
    const workflow = instructionScope===INSTRUCTION_SCOPES.ROLE_ISOLATED?isolatedWorkflowContext(mode):await this.workflowContext(mode,options.conversationProjectRoot||options.projectRoot,null,options.instructionSet);
    const instructionRoot=options.managedInstructionRoot===null?null:(options.managedInstructionRoot||workflow.instructionRoot);
    const managedAttachments = this.taskAttachmentsForTurn(options.attachments);
    // Delivery is deduplicated independently of the frozen role's readable
    // originals. Never infer retained authority from the loaded SDK session.
    const readablePaths=this.taskAttachmentsForTurn(options.readableAttachments||[]).map(item=>item.stagedPath);
    const basePolicy = this.permissionPolicyService.build(options.accessMode || "workspaceWrite", {
      projectRoot: options.projectRoot,
      cwd: options.workingDirectory || null,
      managed: true,
      networkAccess: options.networkAccess,
      includeProjectRules: options.applyProjectRulesToSmartMemory === undefined ? workflow.applyProjectRulesToSmartMemory === true : options.applyProjectRulesToSmartMemory === true,
      controlPlaneRoot: options.controlPlaneRoot || null,
      scopedReadRoot: options.scopedReadRoot || null
    });
    const projectRoot=options.projectRoot;
    const conversationProjectRoot=options.conversationProjectRoot||projectRoot;
    const policy=managedPermissionPolicy(basePolicy,{projectRoot,controlPlaneRoot:options.controlPlaneRoot||null,instructionRoot,attachments:managedAttachments,readablePaths,profileMode:managedProjectProfileMode(options)});
    const catalog = this.modelCatalogService.getState();
    const model = this.resolveWorkflowModel(options.modelId, catalog);
    if(!model)throw userError("configured_model_unavailable","Выбранная модель сейчас недоступна.",`Configured model ${options.modelId||catalog.selectedModelId||"<none>"} is unavailable.`);
    const effort = this.modelCatalogService.resolveEffort(model, options.reasoningEffort || catalog.selectedReasoningEffort);
    const rulesSnapshot=await userRulesSnapshot(this.userRulesService,{...options,userRulesLegacyEnabled:options.userRulesLegacyEnabled??workflow.applyProjectRulesToSmartMemory});
    const developerInstructions=mergeInstructions(instructionScope===INSTRUCTION_SCOPES.ROLE_ISOLATED?"":workflow.developerInstructions,options.developerInstructions,policy.developerInstructions,rulesSnapshot?.text);
    const staticInstructionHash=instructionHash(developerInstructions);
    let instructionBootstrapApplied=options.isolateThread===true;
    const disabledToolNames=new Set((options.disabledToolNames||[]).map(value=>String(value||"").trim()).filter(Boolean));
    const phaseWorkflowTools=workflow.dynamicTools.filter(tool=>(tool.name!=="publish_workflow_plan"||Boolean(options.workflowPlanPath))&&!disabledToolNames.has(tool.name));
    const initialCanvasTools = options.disableDynamicTools ? [] : this.canvasToolsForAccess(options.accessMode || "workspaceWrite", this.canvasToolHints(options.canvasContext));
    let runtime = null,permissionConfirmation=null;
    if (options.isolateThread === true) {
      const threadPolicy = {...policy, cwd: policy.cwd};
      const threadStartOptions={
        dynamicTools: [...(options.disableDynamicTools?[]:phaseWorkflowTools), ...initialCanvasTools],
        developerInstructions,
        config: {...agentFeatureConfig(workflow.config, options.agentMode),...(policy.permissionProfileConfig||{})}
      };
      const startedThread = await startWithInstructionSource(new CodexThreadService({rpc: this.connectionService.getRpc(), config: this.config}),threadPolicy,model?.id,threadStartOptions,instructionScope===INSTRUCTION_SCOPES.ROLE_ISOLATED?null:workflow.instructionSource);
      permissionConfirmation=startedThread;
      runtime = this.runtimeFromThread(startedThread.thread);
      runtime.title = String(options.taskTitle || runtime.title || "Управляемая задача").trim();
      runtime.projectPath = conversationProjectRoot;
      runtime.firstTurnPendingRpc=this.connectionService.getRpc();
      runtime.initialInstructionHash=staticInstructionHash;
      this.runtimes.set(runtime.threadId, runtime);
      this.eventRouter.register(runtime);
      if(typeof this.registry?.claimThreadOwner==="function")await this.registry.claimThreadOwner(runtime.projectPath,runtime.threadId,this.managedConversationOwner(options));
      if (workflow.instructionSource) this.validatedInstructionThreads.add(runtime.threadId);
      if (options.hiddenContext !== true) await this.registry.register(runtime.projectPath, runtime.threadId, {makeActive: false,owner:this.managedConversationOwner(options)});
      if (typeof options.onThreadSelected === "function") await options.onThreadSelected(runtime.threadId);
    } else {
      if(typeof this.registry?.assertThreadOwner==="function")await this.registry.assertThreadOwner(conversationProjectRoot,options.threadId,this.managedConversationOwner(options));
      runtime = this.runtimes.get(options.threadId);
      if (!runtime) {
        const read = await this.historyService.read(options.threadId);
        const bridge = await this.registry.bridgeMessages(conversationProjectRoot || this.projectContextService.getContext().currentProjectDirectory || null, options.threadId);
        runtime = this.runtimeFromThread(read.thread, [...read.messages, ...bridge]);
        runtime.projectPath = conversationProjectRoot;
        this.runtimes.set(runtime.threadId, runtime);
        this.eventRouter.register(runtime);
      }
    }
    await this.hydrateActiveCanvasContext(runtime);
    const managedActiveUpdate=applyCanvasContextPackage(runtime.activeCanvasContext,options.canvasContext);
    const managedContextPrompt=canvasContextDeltaPrompt(managedActiveUpdate.added,runtime.activeCanvasContext.pendingRemoved);
    runtime.activeCanvasContext=managedActiveUpdate.context;
    await this.persistActiveCanvasContext(runtime);
    this.restoreCanvasGrant(runtime,options.accessMode||"workspaceWrite");
    if (runtime.status === "running") throw userError("workflow_thread_busy", "Рабочий чат уже выполняет другой ход.", `Thread ${runtime.threadId} is busy.`);
    const structuredStepCheck = mode === "step-check" && (options.stepCheckControlMode === "structured" || usesStructuredStepCheck(model));
    const workflowTools = options.disableDynamicTools ? [] : (structuredStepCheck ? phaseWorkflowTools.filter(tool => tool.name !== "complete_step_check") : phaseWorkflowTools);
    const dynamicTools=[...workflowTools,...(options.disableDynamicTools?[]:this.canvasToolsForAccess(options.accessMode||"workspaceWrite",this.canvasToolHints(runtime.activeCanvasContext)))];
    if(options.isolateThread!==true&&(runtime.firstTurnPendingRpc!==this.connectionService.getRpc()||runtime.initialInstructionHash&&runtime.initialInstructionHash!==staticInstructionHash)){
      instructionBootstrapApplied=options.appliedInstructionHash!==staticInstructionHash;
      const resumeOptions={dynamicTools,cwd:policy.cwd,config:{...agentFeatureConfig(workflow.config,options.agentMode),...(policy.permissionProfileConfig||{})},permissionProfileId:policy.permissionProfileId||null,runtimeWorkspaceRoots:policy.permissionRuntimeWorkspaceRoots||null};
      if(instructionBootstrapApplied)resumeOptions.developerInstructions=developerInstructions;
      const continuous=instructionScope===INSTRUCTION_SCOPES.CONTINUOUS_MANAGED;
      const expectedSource=continuous?workflow.instructionSource:null;
      if(continuous&&options.taskId&&options.role&&(!options.ownerKind||options.ownerKind==="smart-memory")&&typeof this.registry?.assertThreadOwner==="function"){
        resumeOptions.nativeRecovery={projectRoot:conversationProjectRoot,owner:this.managedConversationOwner(options)};
        permissionConfirmation=(await this.restoreWorkThread(runtime.threadId,resumeOptions,{expectedSource,allowTransportReconnect:false,requireCompletePermissionConfirmation:true})).permissionConfirmation;
      }else permissionConfirmation=await resumeWithInstructionSource(this.historyService,runtime.threadId,resumeOptions,expectedSource);
    }
    if (workflow.instructionSource) {
      if (!this.validatedInstructionThreads) this.validatedInstructionThreads = new Set();
      this.validatedInstructionThreads.add(runtime.threadId);
    }
    if(instructionBootstrapApplied&&typeof options.onInstructionApplied==="function")await options.onInstructionApplied({hash:staticInstructionHash});
    await this.ensureUserRulesDelivery(runtime.threadId,rulesSnapshot,{started:options.isolateThread===true});
    const request = buildTurnRequest({
      threadId: runtime.threadId,
      text,
      model,
      effort,
      summary: "none",
      policy,
      attachments: managedAttachments,
      canvasContextText: managedContextPrompt,
      outputSchema: options.outputSchema || (structuredStepCheck ? STEP_CHECK_OUTPUT_SCHEMA : null),
      developerInstructions: null
    });
    const issuedInput=options.captureIssuedInput===true?require('./issued-input-receipt').captureIssuedInput({ownerKind:options.ownerKind||'managed-task',ownerId:options.ownerId||options.taskId||null,role:options.role||null,workingRoot:policy.cwd,developerInstructions,input:request.input}):null;
    if(process.env.VSC_IA_DIAGNOSTICS==="1")console.log(`[SmartMemory] prompt-dispatch ${JSON.stringify({thread_id:runtime.threadId,mode,instruction_bootstrap_applied:instructionBootstrapApplied,static_instruction_hash:staticInstructionHash,material_attachment_count:managedAttachments.length,turn_start_contains_static_instructions:Boolean(request.collaborationMode?.settings?.developer_instructions)})}`);
    const displayText = String(options.displayText || "").trim() || text;
    const turnMessageStart = runtime.messages.length;
    const managedUserMessage=this.addMessage(runtime, "user", displayText, {...(options.messageDetails || {}), attachments:managedAttachments, workflowTurn: true});
    runtime.codeStats = {files: 0, additions: 0, deletions: 0};
    const assistant = this.addMessage(runtime, "assistant", "", {streaming: true, workflowTurn: true, workflowMode: mode});
    const requestedTimeout=Number(options.turnTimeoutMs);
    const stream = new MessageStreamService({...this.modelDispatchPersistence(runtime,{onAcknowledged:options.onDispatchAcknowledged}),beforeInterrupt:options.beforeInterrupt??null,beforeStart:request=>this.validateModelDispatch(runtime,request),rpc: this.connectionService.getRpc(), timeoutMs:Number.isFinite(requestedTimeout)&&requestedTimeout>0?Math.min(requestedTimeout,this.config.taskTurnTimeoutMs||requestedTimeout):(this.config.taskTurnTimeoutMs||this.config.turnTimeoutMs)});
    const observation=await managedObservation.prepare(this,runtime,stream,options);
    if(observation){
      const onNativeStarted=stream.onStarted;
      stream.onStarted=async native=>{
        managedObservation.safe(this,()=>{
          if(managedObservation.confirm(runtime,observation,native.turnId))for(const message of [managedUserMessage,assistant])managedObservation.bind(this,runtime,observation,{messageId:message.id,local:true});
        });
        await onNativeStarted?.(native);
      };
    }
    const streamMessages = this.bindStreamMessages(runtime, stream, assistant, {workflowTurn: true, workflowMode: mode});
    this.bindWorkJournal(stream,options.workJournalOwner,runtime.threadId);
    this.clearTurnReconciliation(runtime);
    runtime.approvalHint=false;
    runtime.stream = stream;
    runtime.status = "running";
    const operationOwner=options.ownerKind==="project-check"?"project-check":"managed-task";
    await this.beginObservedOperation(runtime,{owner:operationOwner,taskId:options.taskId||null,runId:options.runId||null,sessionId:options.sessionId||options.ownerId||null});
    this.publish();
    this.managedThreads.add(runtime.threadId);
    let capabilityTurnId = null;
    let pendingCapability = null;
    let statisticsHandle = null;
    let abortManagedTurn = null;
    try {
      if (options.statistics) {
        statisticsHandle = await this.usageStatisticsService?.beginTurn({
          projectRoot: options.statistics.projectRoot || runtime.projectPath,
          threadId: runtime.threadId,
          text: options.statistics.text || displayText,
          canvasContext: options.statistics.canvasContext || null,
          attachments: options.statistics.attachments || [],
          taskId: options.taskId || null,
          runId: options.runId || null,
          modelId: model?.id || null,
          reasoningEffort: effort || null
        }).catch(() => null);
      }
      pendingCapability = this.registerPendingTurnCapability({
        threadId: runtime.threadId,
        mode,
        taskId: options.taskId || null,
        runId: options.runId || null,
        workflowPlanPath: options.workflowPlanPath || null,
        dynamicTools,
        projectRoot: options.projectRoot || runtime.projectPath || policy.cwd
      });
      await options.onStarting?.();
      delete runtime.firstTurnPendingRpc;
      const started = await stream.start(request);
      managedObservation.safe(this,()=>{
        if(managedObservation.confirm(runtime,observation,started.turnId,started)){
          for(const message of [managedUserMessage,assistant])managedObservation.bind(this,runtime,observation,{messageId:message.id,local:true});
        }
      });
      await this.usageStatisticsService?.bindTurn(statisticsHandle, started.turnId).catch(() => {});
      runtime.activeCanvasContext=commitActiveCanvasContext(runtime.activeCanvasContext,runtime.activeCanvasContext);
      await this.persistActiveCanvasContext(runtime).catch(error=>this.logEvent("codex.active_canvas_context.persist_failed",{threadId:runtime.threadId,error:String(error?.message||error)}));
      capabilityTurnId = started.turnId;
      runtime.activeTurnId = started.turnId;
      await this.confirmObservedExecutor(runtime,started.turnId,{taskId:options.taskId||null,runId:options.runId||null});
      this.registerTurnCapability({
        turnId: started.turnId,
        threadId: runtime.threadId,
        mode,
        taskId: options.taskId || null,
        runId: options.runId || null,
        workflowPlanPath: options.workflowPlanPath || null,
        dynamicTools,
        projectRoot: options.projectRoot || runtime.projectPath || policy.cwd
      });
      this.releasePendingTurnCapability(runtime.threadId, pendingCapability);
      this.eventRouter.bindTurn(runtime.threadId, started.turnId);
      if (typeof options.onStarted === "function") {
        const accepted = await options.onStarted(started.turnId);
        if (accepted === false) {
          started.completion.catch(() => {});
          await stream.interrupt().catch(() => false);
          throw userError("turn_interrupted", "Рабочий ход был прерван до подтверждения запуска.", `Managed turn ${started.turnId} was superseded before start confirmation.`);
        }
      }
      abortManagedTurn=()=>stream.interrupt().catch(()=>false);
      if(options.signal?.aborted)abortManagedTurn();
      else options.signal?.addEventListener("abort",abortManagedTurn,{once:true});
      const response = await started.completion;
      options.signal?.removeEventListener("abort",abortManagedTurn);
      streamMessages.finalize(response);
      const stepCheckResult = mode === "step-check"
        ? resolveStepCheckResult({
          toolResult: this.consumeStepCheckResult(started.turnId),
          response,
          messages: stream.messages
        })
        : null;
      if (mode === "step-check" && stepCheckResult) {
        const lastAssistant = runtime.messages.slice(turnMessageStart).filter(message => message.role === "assistant").at(-1);
        if (lastAssistant) {
          this.replaceMessage(runtime, lastAssistant.id, {text: stepCheckVisibleText(stepCheckResult), structuredControl: true});
          managedObservation.present(this,runtime,observation,lastAssistant.id,{text:stepCheckVisibleText(stepCheckResult)});
        }
      }
      await this.usageStatisticsService?.completeTurn(statisticsHandle, {status:"completed", response, activities:stream.activities, codeStats:stream.codeStats, usage:stream.lastUsage, managed:true, taskId:options.taskId||null, runId:options.runId||null}).catch(() => {});
      await this.finishObservedOperation(runtime,"success",{turnId:started.turnId,action:"Управляемый ход завершён"});
      runtime.status = "idle";
      runtime.activeTurnId = null;
      runtime.stream = null;
      runtime.approvalHint=false;
      this.clearTurnReconciliation(runtime);
      this.managedThreads.delete(runtime.threadId);
      managedObservation.terminal(this,runtime,observation,"completed",true);
      if (runtime.threadId !== this.activeThreadId) runtime.hasUnreadUpdates = true;
      this.publish();
      this.scheduleOrdinaryQueue(runtime.threadId);
      const instructionDelivery=await instructionDeliveryReceipt({userRules:userRulesReceipt(rulesSnapshot),scope:instructionScope,ownerKind:options.ownerKind||"managed-task",ownerId:options.ownerId||options.taskId||null,role:options.role||null,mode,instructionSourcePaths:workflow.instructionSourcePaths,developerInstructions,requestedModelId:options.modelId||catalog.selectedModelId,resolvedModelId:model?.id||null,requestedReasoningEffort:options.reasoningEffort||catalog.selectedReasoningEffort,resolvedReasoningEffort:effort||null,accessMode:options.accessMode||"workspaceWrite",workingRoot:policy.cwd,controlPlaneRoot:options.controlPlaneRoot||workflow.controlPlaneRoot,policy,permissionConfirmation,attachments:managedAttachments,outputSchema:options.outputSchema||null});
      this.emitInstructionDelivery(instructionDelivery,runtime.projectPath);
      return {threadId: runtime.threadId, turnId: started.turnId, response, messages: stream.messages.map(item => ({...item})), activities: stream.activities.map(item => ({...item})), codeStats: {...stream.codeStats}, stepCheckResult, structuredOutput: options.outputSchema ? resolveStructuredOutput(stream.messages, response) : options.statusOnly ? resolveStatusOnlyOutput(stream.messages,response) : null, modelId: model?.id || null, reasoningEffort: effort || null, usage: stream.lastUsage || null,contextCompacted:stream.contextCompacted===true,instructionBootstrapApplied,staticInstructionHash,materialAttachmentCount:managedAttachments.length,instructionDelivery,...(issuedInput?{issuedInput:{...issuedInput,threadId:runtime.threadId,turnId:started.turnId}}:{})};
    } catch (error) {
      await this.usageStatisticsService?.completeTurn(statisticsHandle, {status:error?.code==="turn_interrupted"?"stopped":"error", error:error?.userMessage || error?.message || "Ответ завершился ошибкой", errorCode:error?.code||null, activities:runtime?.stream?.activities || [], codeStats:runtime?.stream?.codeStats || runtime?.codeStats || {}, usage:runtime?.stream?.lastUsage || null, managed:true, taskId:options.taskId||null, runId:options.runId||null}).catch(() => {});
      if (isUsageLimitError(error)) this.emit("managed-provider-interruption", {status:"error", errorCode:"usage_limit_exceeded", error:String(error?.message || error?.userMessage || "usage_limit_exceeded"), projectRoot:runtime?.projectPath || this.projectContextService.getContext().currentProjectDirectory || null, threadId:runtime?.threadId || options.threadId || null, turnId:runtime?.activeTurnId || null, taskId:options.taskId || null, runId:options.runId || null});
      stream.cancel(error);
      if(error?.code==="turn_interrupted")await this.finishObservedOperation(runtime,"stopped",{turnId:runtime.activeTurnId,action:"Остановка управляемого хода подтверждена"});
      else if(["turn_failed","server_overloaded"].includes(error?.code))await this.finishObservedOperation(runtime,"error",{turnId:runtime.activeTurnId,action:"Управляемый ход завершился ошибкой"});
      else await this.loseObservedConfirmation(runtime,error);
      runtime.status = "idle";
      runtime.activeTurnId = null;
      runtime.stream = null;
      runtime.approvalHint=false;
      this.clearTurnReconciliation(runtime);
      this.managedThreads.delete(runtime.threadId);
      this.pauseOrdinaryQueue(runtime.threadId,error?.code==="turn_interrupted"?"stopped":"error");
      streamMessages.stop();
      managedObservation.terminal(this,runtime,observation,error?.nativeTerminalConfirmed===true?(error?.code==="turn_interrupted"?"interrupted":"failed"):"error-unconfirmed",error?.nativeTerminalConfirmed===true);
      this.publish();
      throw error;
    } finally {
      if(abortManagedTurn)options.signal?.removeEventListener("abort",abortManagedTurn);
      this.releaseTurnCapability(capabilityTurnId);
      this.releasePendingTurnCapability(runtime.threadId, pendingCapability);
    }
  }
  async readManagedTurnCheckpoint(threadId,turnId) {
    if(!threadId||!turnId)return {terminal:false,status:"unknown",threadId:threadId||null,turnId:turnId||null};
    await this.ensureConnected();
    const read=await this.historyService.read(String(threadId));
    if(String(read?.thread?.id||"")!==String(threadId))return {terminal:false,status:"unknown",threadId:String(threadId),turnId:String(turnId)};
    const turn=(read.thread.turns||[]).find(item=>String(item.id)===String(turnId));
    const receipt={threadId:String(threadId),turnId:String(turnId),terminal:Boolean(turn&&["completed","interrupted","failed"].includes(turn.status)),status:turn?.status||"unknown",completedAt:turn?.completedAt||null};
    if(turn?.status!=="completed")return receipt;
    const messages=(turn.items||[]).filter(item=>["agentMessage","assistantMessage"].includes(item.type)).map(item=>({id:item.id,role:"assistant",text:String(item.text||item.content?.map?.(part=>part.text||"").join("\n")||""),...(item.phase==="commentary"?{commentary:true}:{} )}));
    const response=messages.filter(message=>!message.commentary).map(message=>message.text).join("\n");
    const activities=(turn.items||[]).map(activityFromItem).filter(Boolean);
    const turnCommentary=messages.filter(message=>message.commentary).map(message=>message.text).join("\n");
    // Recover only observations from this exact completed turn. Tool failures
    // and unavailable instruction-delivery metadata remain as recorded.
    return {...receipt,result:{threadId:String(threadId),turnId:turn.id,response,messages,activities,turnCommentary,structuredOutput:resolveStructuredOutput(messages,response),modelId:turn.modelId||turn.model||null,reasoningEffort:turn.reasoningEffort||null,recovered:true}};
  }
  async readContentSearchTurn({threadId,turnId,projectRoot,ownerOptions}) {
    if(ownerOptions?.ownerKind!=="project-content" || ownerOptions.role!=="analyst" || typeof ownerOptions.ownerId!=="string" || !ownerOptions.ownerId.trim() || typeof ownerOptions.taskId!=="string" || !ownerOptions.taskId.trim() || !threadId || !turnId || !projectRoot || typeof this.registry?.assertThreadOwner!=="function")throw userError("managed_recovery_identity_required","Поиск требует точного владельца, чата и хода аналитика.");
    const owner=this.managedConversationOwner(ownerOptions);
    await this.registry.assertThreadOwner(projectRoot,threadId,owner);
    await this.ensureConnected();
    const read=await this.historyService.read(String(threadId));
    // Native history can arrive after navigation or ownership reconciliation.
    // Check the same owner again; never substitute the latest turn/thread.
    await this.registry.assertThreadOwner(projectRoot,threadId,owner);
    const unknown={threadId:String(threadId),id:String(turnId),status:"unknown",items:[]};
    if(String(read?.thread?.id||"")!==String(threadId))return unknown;
    const turn=(read.thread.turns||[]).find(item=>String(item.id)===String(turnId));
    if(!turn)return unknown;
    return {threadId:String(threadId),id:String(turnId),status:turn.status||"unknown",items:turn.status==="completed"?JSON.parse(JSON.stringify((turn.items||[]).filter(item=>item.type==="webSearch"))):[]};
  }
  async readContentLinkedWorkflowLive({projectRoot,runId,taskId}) {
    if(!projectRoot||!runId||!taskId||typeof this.registry?.assertThreadOwner!=='function')throw userError('managed_recovery_identity_required','Для просмотра Внедрения требуется точный native владелец.');
    const messages=[],turns=[];let partial=false;
    for(const runtime of this.runtimes.values()){
      const address=runtime.workflowTurnProjection,native=runtime.stream?.active;
      if(!address||address.runId!==runId||address.taskId!==taskId||address.owner?.kind!=='project-workflow'||address.owner.taskId!==taskId||address.owner.role!==address.role||!Number.isSafeInteger(address.offset)||address.offset<0||typeof runtime.projectPath!=='string'||path.resolve(runtime.projectPath)!==path.resolve(projectRoot)||!native||native.settled===true||native.threadId!==runtime.threadId||!native.turnId)continue;
      await this.registry.assertThreadOwner(projectRoot,runtime.threadId,address.owner);
      if(runtime.stream?.active!==native||native.settled===true||runtime.workflowTurnProjection!==address)continue;
      const current=runtime.messages.slice(address.offset).filter(m=>m.role==='assistant'&&typeof m.text==='string'&&m.text.trim());
      partial=partial||current.length>60||current.some(m=>m.text.length>2000);
      messages.push(...current.slice(-60).map(m=>({id:`${runtime.threadId}:${native.turnId}:${m.id}`,speaker:'assistant',text:m.text.slice(0,2000),kind:m.activityProgress?'activity':m.commentary?'commentary':'answer',streaming:m.streaming===true,nativeRole:address.role,threadId:runtime.threadId,turnId:native.turnId,runId})));
      turns.push({threadId:runtime.threadId,turnId:native.turnId,role:address.role});
    }
    return {available:turns.length>0,terminalProof:false,partial:partial||messages.length>60,messages:messages.slice(-60),turns};
  }
  async readContentLocalTurnProjection({threadId,turnId,projectRoot,ownerOptions}) {
    if(ownerOptions?.ownerKind!=="project-content" || !threadId || !turnId || !projectRoot)throw userError("managed_recovery_identity_required","Текущий ход требует точного владельца.");
    if(typeof this.registry?.assertThreadOwner!=="function")throw userError("managed_recovery_identity_required","Принадлежность текущего чата недоступна.");
    await this.registry.assertThreadOwner(projectRoot,threadId,this.managedConversationOwner(ownerOptions));
    const runtime=this.runtimes.get(threadId),native=runtime?.stream?.active,offset=runtime?.contentTurnMessageOffset;
    if(native?.threadId!==threadId || native.turnId!==turnId || native.settled===true || !Number.isSafeInteger(offset))return {available:false,threadId,turnId,terminalProof:false};
    const messages=runtime.messages.slice(offset).filter(m=>m.role==="assistant" && typeof m.text==="string" && m.text.trim());
    return {available:true,threadId,turnId,terminalProof:false,partial:messages.length>60||messages.some(m=>m.text.length>2000),messages:messages.slice(-60).map(m=>({id:m.id,text:m.text.slice(0,2000),kind:m.activityProgress?"activity":m.commentary?"commentary":"answer",streaming:m.streaming===true}))};
  }
  async readManagedTurnByTag({threadId,tag,projectRoot,ownerOptions}) {
    if(!threadId || !projectRoot || typeof tag!=="string" || !tag.trim() || tag.length>250 || /[\r\n]/u.test(tag) || typeof this.registry?.assertThreadOwner!=="function")throw userError("managed_recovery_identity_required","Для восстановления требуется точная принадлежность чата.","Tagged turn recovery requires its native thread owner and single-line invocation tag.");
    await this.ensureConnected();
    await this.registry.assertThreadOwner(projectRoot,threadId,this.managedConversationOwner(ownerOptions));
    const read=await this.historyService.read(String(threadId)),unknown={terminal:false,status:"unknown",threadId:String(threadId),turnId:null};
    if(String(read?.thread?.id||"")!==String(threadId))return unknown;
    const matching=(read.thread.turns||[]).filter(turn=>(turn.items||[]).some(item=>{
      if(item.type!=="userMessage")return false;
      const text=typeof item.text==="string"?item.text:[...(Array.isArray(item.content)?item.content:[]),...(Array.isArray(item.input)?item.input:[])].filter(part=>typeof part?.text==="string").map(part=>part.text).join("\n");
      return text.split(/\r?\n/u).some(line=>line===tag);
    }));
    // No match and multiple matches are both unknown. Never take the latest
    // turn or a marker quoted only in an assistant/tool response.
    if(matching.length!==1 || !matching[0].id)return unknown;
    return this.readManagedTurnCheckpoint(String(threadId),String(matching[0].id));
  }
  async observeManagedTurn(threadId, turnId) {
    const thread=String(threadId||""),turn=String(turnId||"");
    if(!thread)return {outcome:"indeterminate",observedAt:new Date().toISOString()};
    const read=()=>{const rpc=this.connectionService.getRpc();return this.observationCoordinator
      ?this.observationCoordinator.readThread(rpc,thread,{includeTurns:true})
      :rpc.request("thread/read",{threadId:thread,includeTurns:true});};
    let response;
    try{response=await read();}
    catch(error){if(!isThreadNotLoadedError(error))throw error;await this.connectionService.getRpc().request("thread/resume",{threadId:thread});response=await read();}
    const turns=response?.thread?.turns||[],observed=turn?turns.find(item=>String(item?.id||"")===turn):turns.at(-1),observedAt=new Date().toISOString();
    if(!turn&&!observed)return {outcome:"terminal",result:"stopped",observedAt};
    if(!observed)return {outcome:"indeterminate",observedAt};
    if(observed.status==="inProgress")return {outcome:"active",turnId:observed.id,observedAt};
    if(observed.status==="completed")return {outcome:"terminal",result:"success",turnId:observed.id,observedAt};
    if(observed.status==="interrupted")return {outcome:"terminal",result:"stopped",turnId:observed.id,observedAt};
    if(observed.status==="failed")return {outcome:"terminal",result:"error",turnId:observed.id,observedAt};
    return {outcome:"indeterminate",observedAt};
  }
  async interruptManagedTurn(threadId) {
    const runtime = this.runtimes.get(threadId);
    if (!runtime?.stream?.active) return false;
    await runtime.stream.interrupt();
    return true;
  }
  async assertOwnedManagedTerminalThread({projectRoot,threadId,owner,expectedTurnId=null}){
    const fail=()=>userError("managed_context_not_terminal","Не подтверждено безопасное завершение предыдущего контекста.","Owned terminal thread and independent process-free proof are required.");
    await this.registry.assertThreadOwner(projectRoot,threadId,owner);
    const rpc=this.connectionService.getRpc(),{thread}=await rpc.request("thread/read",{threadId,includeTurns:true}),turnId=thread?.turns?.at(-1)?.id;
    const terminal=value=>value?.id===threadId&&value.turns?.at(-1)?.id===turnId&&["completed","failed","interrupted"].includes(value.turns?.at(-1)?.status)&&!value.turns.some(turn=>turn.status==="inProgress");
    if(!turnId||!terminal(thread)||expectedTurnId&&turnId!==expectedTurnId)throw fail();
    const proof=await this.inspectManagedTerminalProcesses({projectRoot,threadId,owner,expectedTurnId:turnId,recordCheckpoint:true});
    if(!proof.effectStopped||proof.effectActive||proof.unknown===true)throw fail();
    await this.registry.assertThreadOwner(projectRoot,threadId,owner);
    if(!terminal((await rpc.request("thread/read",{threadId,includeTurns:true})).thread))throw fail();
    return turnId;
  }
  async assertManagedContextReplaceable({projectRoot,threadId,taskId,role,expectedTurnId}){
    if(!taskId||!role||!expectedTurnId||typeof this.registry?.assertThreadOwner!=="function")throw userError("managed_recovery_identity_required","Не задан точный владелец предыдущего контекста.");
    await this.ensureConnected();
    return this.assertOwnedManagedTerminalThread({projectRoot,threadId,owner:this.managedConversationOwner({taskId,role}),expectedTurnId});
  }
  async restoreWorkThread(threadId,resumeOptions,{expectedSource=null,allowTransportReconnect=true,requireCompletePermissionConfirmation=false}={}){
    const resume=async()=>{
      const confirmation=await resumeWithInstructionSource(this.historyService,threadId,resumeOptions,expectedSource);
      if(requireCompletePermissionConfirmation){
        if(resumeOptions.cwd&&!confirmation?.cwd)throw userError("managed_permission_cwd_mismatch","Codex не подтвердил рабочую папку роли.");
        if(Array.isArray(resumeOptions.runtimeWorkspaceRoots)&&!Array.isArray(confirmation?.runtimeWorkspaceRoots))throw userError("managed_permission_roots_mismatch","Codex не подтвердил рабочие папки роли.");
      }
      return confirmation;
    };
    const restore=async()=>{
      let read,resumed=false,permissionConfirmation=null;
      try{read=await this.historyService.read(threadId);}
      catch(error){if(!isThreadNotLoadedError(error))throw error;permissionConfirmation=await resume();resumed=true;read=await this.historyService.read(threadId);}
      if(!resumed)permissionConfirmation=await resume();
      return {read,permissionConfirmation};
    };
    try{return await restore();}
    catch(error){
      if(["managed_permission_profile_missing","managed_permission_cwd_mismatch","managed_permission_roots_mismatch"].includes(error.code)&&resumeOptions.nativeRecovery){
        // Resuming an already loaded SDK thread rejoins its old session. It
        // does not necessarily apply a new named profile. Reload only this
        // owned, terminal and process-free session, then verify the original
        // requested policy again. This neither creates a thread nor a turn.
        const {projectRoot,owner}=resumeOptions.nativeRecovery,rpc=this.connectionService.getRpc();
        try{await this.assertOwnedManagedTerminalThread({projectRoot,threadId,owner});}
        catch(proofError){if(proofError.code==="managed_context_not_terminal")throw error;throw proofError;}
        const unloaded=await rpc.request("thread/unsubscribe",{threadId});
        if(!["unsubscribed","notLoaded"].includes(unloaded?.status))throw error;
        return restore();
      }
      if(!allowTransportReconnect||!isTransportRestoreError(error)||typeof this.connectionService?.reconnect!=="function")throw error;
      if(!this.workThreadReconnect){
        const reconnect=Promise.resolve().then(()=>this.connectionService.reconnect()).finally(()=>{if(this.workThreadReconnect===reconnect)this.workThreadReconnect=null;});
        this.workThreadReconnect=reconnect;
      }
      await this.workThreadReconnect;
      return restore();
    }
  }
  async interruptForAccountSwitch(){
    const runtimes=[...this.runtimes.values(),...[...(this.ideaArchitectOperations?.values()||[])].map(item=>item.runtime).filter(Boolean)];
    const active=[...new Map(runtimes.filter(item=>item.stream?.active).map(item=>[item.threadId,item])).values()];
    const streams=active.map(runtime=>{runtime.accountSwitchInterrupted=true;return runtime.stream;});
    // The interruption is addressed to the current turns, never to the UI's
    // selected chat. Its acknowledgement does not require more model tokens.
    await Promise.all(streams.map(stream=>stream.interrupt()));
    const deadline=Date.now()+4000;
    while(streams.some(stream=>stream.active)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
    if(streams.some(stream=>stream.active))throw Object.assign(new Error("Codex не завершил прерывание текущего хода при смене аккаунта."),{code:"ACCOUNT_SWITCH_CHECKPOINT_FAILED"});
    return {interrupted:active.map(item=>item.threadId)};
  }
  admittedOwnerStreams(target={}){
    const {projectId,ownerType,ownerId}=target,exact=['requestId','lease','leaseId','nativeEffect','nativeDispatch'].some(key=>Object.hasOwn(target,key)),checkpoint=target.nativeEffect||target.nativeDispatch,leaseId=target.lease?.leaseId||target.leaseId;
    if(exact)require('../multi-project/errors').invariant(typeof target.requestId==='string'&&target.requestId&&typeof leaseId==='string'&&leaseId&&checkpoint?.threadId&&checkpoint.turnId,'NATIVE_STOP_UNCONFIRMED','Captured stream stop requires its exact admitted lease and acknowledged thread/turn.');
    const runtimes=[...this.runtimes.values(),...[...(this.ideaArchitectOperations?.values()||[])].map(item=>item.runtime).filter(Boolean)];
    const streams=[...new Set(runtimes.filter(runtime=>runtime.modelExecution?.projectId===String(projectId)&&runtime.modelExecution.ownerType===String(ownerType)&&runtime.modelExecution.ownerId===String(ownerId)&&runtime.stream?.active&&(!exact||runtime.modelExecution.admissionLeaseId===leaseId&&runtime.threadId===checkpoint.threadId&&runtime.stream.active.turnId===checkpoint.turnId)).map(runtime=>runtime.stream))];
    return streams;
  }
  async signalAdmittedOwnerStop(target={}){
    const streams=this.admittedOwnerStreams(target);
    const outcomes=await Promise.allSettled(streams.map(stream=>stream.interrupt()));
    return {requested:streams.length,unconfirmed:outcomes.filter(r=>r.status==="rejected").length};
  }
  async interruptAdmittedOwner(target={}){
    const streams=this.admittedOwnerStreams(target);
    await Promise.all(streams.map(stream=>stream.interrupt()));
    const deadline=Date.now()+1500;
    while(streams.some(stream=>stream.active)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
    return {requested:streams.length,pending:streams.some(stream=>stream.active)};
  }
  async interruptRecordedTurn(threadId,turnId){
    if(!threadId||!turnId)return false;
    await this.connectionService.getRpc().request("turn/interrupt",{threadId:String(threadId),turnId:String(turnId)});
    return true;
  }
  async inspectManagedTerminalProcesses(request){
    if(!this.managedTerminalProcesses)this.managedTerminalProcesses=new (require('./managed-terminal-processes').ManagedTerminalProcesses)({registry:this.registry,getRpc:()=>this.connectionService.getRpc()});
    return this.managedTerminalProcesses.inspect(request);
  }
  async inspectManagedHistoricalEffectProcesses({projectRoot,taskId,role,threadId,failedTurnId,continuedTurnId,expectedTurnId,validateReceipt}){
    const {invariant}=require('../multi-project/errors'),owner=this.managedConversationOwner({taskId,role});
    invariant(taskId&&role&&threadId&&failedTurnId&&expectedTurnId&&(continuedTurnId||continuedTurnId===null&&expectedTurnId===failedTurnId)&&typeof validateReceipt==='function','NATIVE_STOP_UNCONFIRMED','Exact historical Managed turn references are required.');
    await this.ensureConnected();
    const check=async()=>{
      await validateReceipt();await this.registry.assertThreadOwner(projectRoot,threadId,owner);
      const read=await this.historyService.read(threadId),thread=read.thread,turns=thread?.turns;
      invariant(thread?.id===threadId&&Array.isArray(turns)&&turns.length<=1000&&new Set(turns.map(turn=>turn.id)).size===turns.length&&turns.every(turn=>['completed','failed','interrupted'].includes(turn.status))&&turns.at(-1)?.id===expectedTurnId,'NATIVE_STOP_UNCONFIRMED','Historical Managed thread remains active, unknown or changed.');
      const failed=turns.findIndex(turn=>turn.id===failedTurnId),continued=turns.findIndex(turn=>turn.id===continuedTurnId);
      invariant(failed>=0&&['failed','interrupted'].includes(turns[failed].status)&&(continuedTurnId===null?failed===turns.length-1:continued>failed&&turns[continued].status==='completed'),'NATIVE_STOP_UNCONFIRMED','Native historical failure and required continuation are not confirmed.');
      await validateReceipt();
    };
    await check();
    // Reuse native Windows descendants/pending-stop/cold checkpoint proof.
    // A terminal SDK turn alone never proves that its processes have exited.
    const proof=await this.inspectManagedTerminalProcesses({projectRoot,threadId,owner,expectedTurnId,recordCheckpoint:true,stop:false,validateReceipt:check});
    invariant(proof.effectStopped===true&&proof.effectActive===false&&proof.unknown===false,'NATIVE_STOP_UNCONFIRMED','Historical Managed native processes are not confirmed stopped.');
    await check();return {...proof,threadId,failedTurnId,continuedTurnId,stoppedTurnId:expectedTurnId};
  }
  async inspectAdmittedTurnProcesses({projectRoot,request,checkpoint,stop=true,terminalOnly=false,validateReceipt}){
    const {invariant}=require('../multi-project/errors'),threadId=checkpoint?.threadId,turnId=checkpoint?.turnId;
    invariant(request?.requestId&&request.projectId&&request.ownerType&&request.ownerId&&request.requiresModel!==false&&threadId&&turnId&&typeof validateReceipt==='function','NATIVE_STOP_UNCONFIRMED','Exact admitted model turn is required.');
    const assigned=request.nativeEffect||request.nativeDispatch;
    invariant(assigned?.threadId===threadId&&assigned.turnId===turnId&&(!request.nativeDispatch||request.nativeDispatch.threadId===threadId&&(!request.nativeDispatch.turnId||request.nativeDispatch.turnId===turnId)),'NATIVE_STOP_UNCONFIRMED','Admitted dispatch differs from its process checkpoint.');
    await this.ensureConnected();const owner=await this.registry.threadOwner(projectRoot,threadId),type=String(request.ownerType).replace(/-turn$/u,''),kinds=type==='ordinary-chat'?['ordinary']:type==='managed-task'?['smart-memory']:type==='auxiliary'?['auxiliary','code-map','implementation-map','ui-design']:[type];
    invariant(owner&&kinds.includes(owner.kind),'NATIVE_STOP_UNCONFIRMED','Admitted native thread has a different typed owner.');
    if(type==='smart-memory')invariant(owner.taskId===request.ownerId,'NATIVE_STOP_UNCONFIRMED','Managed admitted task differs from its exact thread owner.');
    const {readNativeTurnHistory}=require("./managed-terminal-processes");
    const validate=async()=>{await validateReceipt();await this.registry.assertThreadOwner(projectRoot,threadId,owner);};
    const check=async()=>{
      const read=await readNativeTurnHistory(()=>this.historyService.read(threadId),validate,{liveStop:stop&&!terminalOnly}),turn=read.thread?.turns?.at(-1);
      invariant(read.thread?.id===threadId&&turn?.id===turnId&&['inProgress','in_progress','completed','interrupted','failed'].includes(turn.status),'NATIVE_STOP_UNCONFIRMED','Admitted latest turn changed.');return turn;
    };
    const turn=await check(),terminal=['completed','interrupted','failed'].includes(turn.status);
    if(!terminal&&(terminalOnly||!stop))return {effectStopped:false,effectActive:true,unknown:false,nativeStatus:turn.status};
    const processRequest={projectRoot,threadId,owner,expectedTurnId:turnId,recordCheckpoint:true,validateReceipt:check};
    if(terminal){const proof=await this.inspectManagedTerminalProcesses({...processRequest,stop:false});if(proof.effectStopped&&!proof.effectActive&&!proof.unknown)return {...proof,nativeStatus:(await check()).status};}
    const proof=await this.inspectManagedTerminalProcesses({...processRequest,stop,interrupt:stop?async()=>{const current=await check();if(['inProgress','in_progress'].includes(current.status))await this.interruptRecordedTurn(threadId,turnId);}:null});
    return {...proof,nativeStatus:(await check()).status};
  }
  async inspectExperimentalTurnProcesses({sourceRoot,taskId,kind,checkpoint,stop=true,validateReceipt}){
    const {invariant}=require('../multi-project/errors'),role={advisor:'advisor',probe:'collector',analysis:'analyst',changes:'executor'}[kind],threadId=checkpoint?.threadId,turnId=checkpoint?.turnId;
    invariant(role&&taskId&&threadId&&turnId&&typeof validateReceipt==='function','NATIVE_STOP_UNCONFIRMED','Exact native testing process identity is required.');
    const owner={kind:'experimental-testing',ownerId:taskId,taskId,role};await this.ensureConnected();
    const check=async()=>{
      await validateReceipt();await this.registry.assertThreadOwner(sourceRoot,threadId,owner);
      const read=await this.historyService.read(threadId),turn=read.thread?.turns?.at(-1);
      invariant(read.thread?.id===threadId&&turn?.id===turnId&&['inProgress','in_progress','completed','interrupted','failed'].includes(turn.status),'NATIVE_STOP_UNCONFIRMED','Native testing latest turn changed.');return turn;
    };
    const turn=await check(),request={projectRoot:sourceRoot,threadId,owner,expectedTurnId:turnId,recordCheckpoint:true,validateReceipt:check};
    if(!stop&&['inProgress','in_progress'].includes(turn.status))return {effectActive:true,effectStopped:false,unknown:false};
    if(stop&&['completed','interrupted','failed'].includes(turn.status)){
      const proof=await this.inspectManagedTerminalProcesses({...request,stop:false});if(proof?.effectStopped&&!proof.effectActive&&!proof.unknown)return proof;
    }
    return this.inspectManagedTerminalProcesses({...request,stop,interrupt:stop?async()=>{const current=await check();if(['inProgress','in_progress'].includes(current.status))await this.interruptRecordedTurn(threadId,turnId);}:null});
  }
  managedMailbox(){
    if(!this.managedThreadMailbox)this.managedThreadMailbox=new (require('./managed-thread-mailbox').ManagedThreadMailbox)({registry:this.registry,getRpc:()=>this.connectionService.getRpc()});
    return this.managedThreadMailbox;
  }
  async enqueueManagedThreadMessage(request){
    // Intake is durable metadata, not a provider call or permission to resume.
    // The Content host supplies the exact owner and its addressed IO guard.
    return this.managedMailbox().enqueue(request);
  }
  async pendingManagedThreadMessages(request){return this.managedMailbox().pending(request);}
  async confirmedManagedThreadMessage(request){return this.managedMailbox().confirmed(request);}
  async inspectManagedThreadMessage(request){return this.managedMailbox().inspect(request);}
  async reconcileManagedThreadMessage(request){return this.managedMailbox().reconcile(request);}
  async managedThreadMessageBoundary(request){
    if(typeof request?.validate!=='function')throw userError('NATIVE_MAILBOX_UNCONFIRMED','Сообщению требуется точный native владелец.');
    await request.validate();await this.registry.assertThreadOwner(request.projectRoot,request.threadId,request.owner);
    const runtime=this.runtimes.get(request.threadId),rpc=this.connectionService.getRpc();
    if(!runtime||typeof runtime.projectPath!=='string'||path.resolve(runtime.projectPath).toLowerCase()!==path.resolve(request.projectRoot).toLowerCase()||runtime.stopRequested||runtime.turnReconciliation)throw userError('NATIVE_MAILBOX_UNCONFIRMED','Рабочий чат ещё не подтвердил native границу.');
    const native=runtime.stream?.active;
    let boundary=null;
    if(runtime.status==='running'&&native?.settled!==true&&native?.threadId===request.threadId&&native.turnId&&runtime.activeTurnId===native.turnId)boundary={mode:'steer',expectedTurnId:native.turnId};
    else if(runtime.status==='idle'&&!runtime.activeTurnId&&(!native||native.settled===true))boundary={mode:'inject',expectedTurnId:null};
    if(!boundary)throw userError('NATIVE_MAILBOX_UNCONFIRMED','Сообщение ожидает границу своего рабочего хода.');
    await request.validate();await this.registry.assertThreadOwner(request.projectRoot,request.threadId,request.owner);
    if(this.runtimes.get(request.threadId)!==runtime||this.connectionService.getRpc()!==rpc)throw userError('NATIVE_MAILBOX_UNCONFIRMED','Native чат изменился во время чтения границы.');
    // Delivery repeats all stream/owner/model-grant checks. This observation
    // never connects, resumes, selects a thread or starts another model.
    return boundary;
  }
  async deliverManagedThreadMessage(request){
    if(typeof request?.validate!=='function')throw userError('NATIVE_MAILBOX_UNCONFIRMED','Сообщению требуется точный native владелец.');
    const runtime=this.runtimes.get(request.threadId),rpc=this.connectionService.getRpc();
    const validate=async()=>{
      await request.validate();
      if(!runtime||this.runtimes.get(request.threadId)!==runtime||this.connectionService.getRpc()!==rpc||typeof runtime.projectPath!=='string'||path.resolve(runtime.projectPath).toLowerCase()!==path.resolve(request.projectRoot).toLowerCase()||runtime.stopRequested||runtime.turnReconciliation||runtime.status==='pausing'||runtime.status==='stopping')throw userError('NATIVE_MAILBOX_UNCONFIRMED','Рабочий чат изменился или ожидает подтверждения остановки.');
      const native=runtime.stream?.active;
      if(request.mode==='steer'){
        if(runtime.status!=='running'||!native||native.settled===true||native.threadId!==request.threadId||native.turnId!==request.expectedTurnId||runtime.activeTurnId!==request.expectedTurnId)throw userError('NATIVE_MAILBOX_UNCONFIRMED','Сообщение ожидает границу своего рабочего хода.');
        this.validateModelDispatch(runtime,{threadId:request.threadId,expectedTurnId:request.expectedTurnId},'steer');
      }else if(request.mode!=='inject'||request.expectedTurnId!==null||runtime.status!=='idle'||runtime.activeTurnId||native&&native.settled!==true)throw userError('NATIVE_MAILBOX_UNCONFIRMED','Чат ещё не подтвердил свободную native границу.');
      await request.validate();
    };
    const result=await this.managedMailbox().deliver({...request,validate});
    // Projection only; the receipt/native history remains authoritative. Do
    // not publish/select another project's visible chat or start a model.
    if(this.runtimes.get(request.threadId)===runtime&&!runtime.messages.some(message=>message.id===request.messageId)&&typeof request.text==='string')this.addMessage(runtime,'user',request.text,{id:request.messageId,nativeMailbox:true});
    return result;
  }
  async steerManagedTurn({threadId, expectedTurnId, text}) {
    const runtime = this.runtimes.get(threadId);
    if (!runtime || runtime.status !== "running" || runtime.activeTurnId !== expectedTurnId || !runtime.stream?.active) return false;
    this.validateModelDispatch(runtime,{threadId,expectedTurnId},"steer");
    const result = await this.connectionService.getRpc().request("turn/steer", {threadId, expectedTurnId, input: [{type: "text", text: String(text)}]});
    return !result?.turnId || result.turnId === expectedTurnId;
  }
  async compactManagedThread(threadId, {timeoutMs = 180_000} = {}) {
    const runtime = this.runtimes.get(threadId);
    if (!runtime || runtime.status === "running" || runtime.activeTurnId) {
      throw userError("workflow_thread_busy", "Рабочий чат ещё выполняет ход.", `Thread ${threadId} cannot be compacted while a turn is active.`);
    }
    const rpc = this.connectionService.getRpc();
    return new Promise((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timer);
        rpc.off("notification", onNotification);
      };
      const finish = (error = null) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else resolve(true);
      };
      const onNotification = notification => {
        const legacy=notification?.method==="thread/compacted"&&notification?.params?.threadId===threadId;
        const item=notification?.params?.item;
        const eventThreadId=notification?.params?.threadId||item?.threadId||null;
        const current=notification?.method==="item/completed"&&item?.type==="contextCompaction"&&eventThreadId===threadId;
        if(!legacy&&!current)return;
        finish();
      };
      const timer = setTimeout(() => finish(userError(
        "context_compaction_timeout",
        "Не удалось вовремя освободить контекст рабочего чата.",
        `Timed out waiting for a context compaction completion event for ${threadId}.`
      )), timeoutMs);
      rpc.on("notification", onNotification);
      Promise.resolve(rpc.request("thread/compact/start", {threadId}, timeoutMs)).catch(finish);
    });
  }
  async compactIdeaArchitectThread(threadId, options = {}) {
    if (this.ideaArchitectScope?.threadId && this.ideaArchitectScope.threadId !== threadId) {
      throw userError("idea_architect_thread_mismatch", "Нельзя сжать контекст другой стадии Idea Architect.", `Idea Architect scope is ${this.ideaArchitectScope.threadId}, not ${threadId}.`);
    }
    return this.compactManagedThread(threadId, options);
  }
  async sendTaskMessage(value, options = {}) {
    const payload = typeof value === "object" && value ? value : {text: value};
    const text = String(payload.text || "").trim();
    if (!text) throw userError("empty_task", "У задачи нет текста для Codex.", "Task message is empty.");
    const instructionScope=requireInstructionScope(options.instructionScope,new Set([INSTRUCTION_SCOPES.ROLE_ISOLATED]));
    if(!options.projectRoot)throw userError("instruction_project_root_required","Служебная роль не получила явный корень своего проекта.","Role-isolated model dispatch requires an explicit projectRoot.");
    let runtime = null,pendingCapability=null,capabilityTurnId=null,abortTaskTurn=null,contentIO=null;
    const interrupted=()=>Object.assign(new Error("Task turn was stopped before start."),{code:"turn_interrupted",nativeNotDispatched:true,nativeEffectUnknown:false});
    const awaitPreparation=async pending=>{
      if(!options.signal)return pending;
      if(options.signal.aborted)throw interrupted();
      let onAbort;
      const cancellation=new Promise((_,reject)=>{onAbort=()=>reject(interrupted());options.signal.addEventListener("abort",onAbort,{once:true});});
      try{return await Promise.race([pending,cancellation]);}
      finally{options.signal.removeEventListener("abort",onAbort);}
    };
    try {
      if(options.signal?.aborted)throw Object.assign(new Error("Task turn was stopped before preparation."),{code:"turn_interrupted"});
      await awaitPreparation(this.ensureConnected());
      const workflow = isolatedWorkflowContext("role-isolated");
      const projectRoot=options.projectRoot;
      const conversationProjectRoot=options.conversationProjectRoot||projectRoot;
      const controlPlaneRoot=options.controlPlaneRoot||workflow.controlPlaneRoot||null;
      const attachments = this.taskAttachmentsForTurn(options.attachments);
      const basePolicy = options.permissionScope === "projectSnapshot"
        ? this.permissionPolicyService.buildProjectSnapshot({projectRoot,stagingRoot:options.workingDirectory})
        : options.ownerKind === "ui-design" && options.accessMode === "workflowArtifactWrite"
          ? this.permissionPolicyService.build("workflowArtifactWrite", {projectRoot, cwd: options.workingDirectory, controlPlaneRoot, managed: true, networkAccess: options.networkAccess})
        : options.accessMode === "workflowArtifactWrite"
          ? this.permissionPolicyService.buildIdeaArchitect({projectRoot,transactionRoot:controlPlaneRoot,instructionRoot:workflow.instructionRoot||null,stage:String(options.role||"PROJECT").toUpperCase(),accessMode:"partial"})
        : this.permissionPolicyService.build(options.accessMode || "readOnly", {projectRoot,cwd:options.workingDirectory||controlPlaneRoot||null,controlPlaneRoot,scopedReadRoot:options.scopedReadRoot||null,managed:true,networkAccess:options.networkAccess,includeProjectRules:options.applyProjectRulesToSmartMemory===true});
      const policy=options.permissionScope === "projectSnapshot"?basePolicy:managedPermissionPolicy(basePolicy,{projectRoot,controlPlaneRoot,instructionRoot:workflow.instructionRoot,attachments,readablePaths:options.readablePaths||[],profileMode:managedProjectProfileMode(options)});
      let catalog = this.modelCatalogService.getState();
      let model = this.modelCatalogService.resolveModel(options.modelId || catalog.selectedModelId);
      const explicitModel=options.modelId||catalog.selectedModelId;
      if(explicitModel&&!String(explicitModel).startsWith("tier:")&&model?.id!==explicitModel){
        if(typeof this.modelCatalogService.refresh==="function")catalog=await awaitPreparation(this.modelCatalogService.refresh());
        model=this.exactConfiguredModel(explicitModel);
        if(!model)throw userError("configured_model_unavailable","Выбранная модель сейчас недоступна.",`Configured model ${explicitModel} is not available in the model catalog.`);
      }
      const effort = this.modelCatalogService.resolveEffort(model, options.reasoningEffort || catalog.selectedReasoningEffort);
      if(options.reasoningEffort&&effort!==options.reasoningEffort)throw userError("configured_reasoning_unavailable","Выбранная глубина рассуждения сейчас недоступна для модели.",`Requested ${options.reasoningEffort} for ${options.modelId||model?.id||"<none>"}, but the model catalog resolved ${effort||"<none>"}.`);
      const canvasAccessMode=options.canvasAccessMode||options.accessMode||"readOnly";
      const snapshotReader = options.snapshotReader;
      if (snapshotReader && (options.permissionProfileMode !== "scopedReadOnly" ||
          snapshotReader.root !== path.resolve(projectRoot) || typeof snapshotReader.handleTool !== "function"))
        throw userError("invalid_scoped_read_profile", "Не удалось закрепить источник чтения.", "Snapshot reader must belong to the scoped read-only root.");
      const contentDiscovery=options.projectContent;
      const contentPreparation=contentDiscovery?.schemaVersion==="ContentPreparationTools.v1";
      const contentAdvisor=contentDiscovery?.schemaVersion==='ContentAdvisorTools.v1';
      const contentInspection=contentDiscovery?.schemaVersion==='ContentApplicationInspectionTools.v1';
      const contentSearch=contentDiscovery?.schemaVersion==='ContentSearchTools.v1';
      if(contentDiscovery&&(options.ownerKind!=="project-content"||options.role!==(contentPreparation?"editor":contentAdvisor?'advisor':contentInspection?'implementation-reviewer':"analyst")||options.permissionProfileMode!=="scopedReadOnly"||!["ContentDiscoveryTools.v1","ContentPreparationTools.v1","ContentAdvisorTools.v1","ContentSearchTools.v1","ContentApplicationInspectionTools.v1"].includes(contentDiscovery.schemaVersion)||contentDiscovery.root!==path.resolve(projectRoot)||contentDiscovery.taskId!==options.taskId||typeof contentDiscovery.validateCall!=="function"||typeof contentDiscovery.handleTool!=="function"||typeof contentDiscovery.waitForIdle!=="function"))
        throw userError("invalid_content_discovery_profile","Не удалось закрепить анализ содержимого.","Content discovery tools need their exact native analyst task/root and readonly profile.");
      contentIO=contentDiscovery||null;
      const taskCanvasTools=[
        ...(snapshotReader ? require("../implementation-map/snapshot-read-tools").SNAPSHOT_READ_TOOLS : []),
        ...(contentDiscovery ? contentInspection?require('../project-content/application-inspection').toolsForApplicationInspection(contentDiscovery):contentPreparation?require("../project-content/preparation-tools").toolsForPreparation(contentDiscovery):contentAdvisor?require('../project-content/advisor-tools').toolsForAdvisor(contentDiscovery):contentSearch?require('../project-content/search-tools').toolsForSearch(contentDiscovery):require("../project-content/discovery-tools").toolsForDiscovery(contentDiscovery) : []),
        ...(options.ownerKind === "ui-design" && options.uiDesign && typeof options.uiDesign.handleTool === "function" ? require("../ui-design/tools").toolsForRole(options.role) : []),
        ...(options.enableCanvasTools===true
          ?(canvasAccessMode==="projectMapWrite"?CANVAS_PROJECT_MAP_TOOLS:canvasAccessMode==="readOnly"?CANVAS_READ_TOOLS:CANVAS_DOCUMENT_TOOLS)
          :[]),
        ...((options.screenshotPolicy?.mode||options.enableHtmlInspection===true)&&options.screenshotProjectRoot
          ?toolsForTurnMode("verification").filter(tool=>tool.name==="capture_project_screenshot").map(tool=>options.screenshotEvidenceRoot?{...tool,description:tool.description+" Canvas saves the PNG in this role's own results directory; the inspected project remains read-only. Call this provided tool directly, with project-relative htmlPath and relative outputPath. The returned sourcePath is the actual PNG file."}:tool)
          :[])
      ];
      const owner=this.managedConversationOwner({...options,ownerKind:options.ownerKind||"auxiliary"});
      const permissionConfig=require('./process-manager').windowsSandboxThreadConfig({...agentFeatureConfig(workflow.config,options.agentMode),...(policy.permissionProfileConfig||{})},this.config.commandArgs||[]);
      const rulesSnapshot=await userRulesSnapshot(this.userRulesService,options);
      let developerInstructions=mergeInstructions(workflow.developerInstructions,options.developerInstructions,policy.developerInstructions,rulesSnapshot?.text),staticInstructionHash=instructionHash(developerInstructions),instructionBootstrapApplied=true;
      let resumedExisting=false,replacedExisting=false,turnText=text,turnAttachments=attachments,contextDelivery=options.contextDelivery||null,permissionConfirmation=null,observedLastTurnId=null;
      if(options.threadId){
        if(typeof this.registry?.assertThreadOwner==="function")await awaitPreparation(this.registry.assertThreadOwner(conversationProjectRoot,options.threadId,owner));
        const fresh=this.unstartedWorkThreads?.get(options.threadId);
        if(fresh?.rpc===this.connectionService.getRpc()){
          runtime=fresh.runtime;resumedExisting=true;
          if(fresh.instructionHash&&fresh.instructionHash!==staticInstructionHash)permissionConfirmation=await awaitPreparation(this.historyService.resume(options.threadId,{cwd:policy.cwd,dynamicTools:taskCanvasTools,model:model?.id,config:permissionConfig,permissionProfileId:policy.permissionProfileId||null,runtimeWorkspaceRoots:policy.permissionRuntimeWorkspaceRoots||null,developerInstructions}));
        }else{
        try{
          instructionBootstrapApplied=options.appliedInstructionHash!==staticInstructionHash;
          const resumeOptions={cwd:policy.cwd,dynamicTools:taskCanvasTools,model:model?.id,config:permissionConfig,permissionProfileId:policy.permissionProfileId||null,runtimeWorkspaceRoots:policy.permissionRuntimeWorkspaceRoots||null,nativeRecovery:{projectRoot:conversationProjectRoot,owner}};if(instructionBootstrapApplied)resumeOptions.developerInstructions=developerInstructions;
          const restored=await awaitPreparation(this.restoreWorkThread(options.threadId,resumeOptions)),read=restored.read;
          permissionConfirmation=restored.permissionConfirmation;
          observedLastTurnId=read.thread?.turns?.at(-1)?.id||null;
          const uncertain=options.resumeIfTurnAfter;
          if(uncertain&&observedLastTurnId&&observedLastTurnId!==uncertain.turnId){
            turnText=uncertain.text;
            turnAttachments=this.taskAttachmentsForTurn(uncertain.attachments);
            contextDelivery=uncertain.delivery;
            await awaitPreparation(options.onFirstTurnRecovered?.());
          }else if(uncertain&&Number.isFinite(Date.parse(uncertain.requestedAt))&&Date.now()-Date.parse(uncertain.requestedAt)<10000){
            throw Object.assign(new Error("Ожидается подтверждение прежнего запуска хода в этом чате."),{code:"connection_closed"});
          }
          const activeTurn=read.thread?.turns?.find(turn=>turn.status==="inProgress");
          if(activeTurn){
            await awaitPreparation(this.interruptRecordedTurn(options.threadId,activeTurn.id));
            throw Object.assign(new Error("Завершается прежний ход; продолжение сохранено в том же чате."),{code:"connection_closed"});
          }
          if(options.initialContextIfEmpty&&Array.isArray(read.thread?.turns)&&read.thread.turns.length===0&&read.messages?.length===0){
            turnText=options.initialContextIfEmpty.text;
            turnAttachments=this.taskAttachmentsForTurn(options.initialContextIfEmpty.attachments);
            contextDelivery=options.initialContextIfEmpty.delivery;
          }
          const missingUiDesignInspection=options.ownerKind==="ui-design"&&options.role==="reviewer"&&options.enableHtmlInspection===true
            && await threadHasDynamicTool(read.thread,"capture_project_screenshot")===false;
          if(!missingUiDesignInspection){
            runtime=this.runtimeFromThread(read.thread,read.messages);
            resumedExisting=true;
          }
        }catch(error){
          // Only a trusted native pre-start checkpoint can authorize replacing
          // a thread whose creation was ACKed but never had turn/start. A
          // missing rollout on an uncertain/started thread remains an error;
          // ordinary tools receive no fallback or weaker recovery semantics.
          if(options.confirmedUnstartedThreadId!==options.threadId||options.resumeIfTurnAfter||!isMissingRemoteThreadError(error))throw error;
        }
        }
      }
      if(!runtime){
        replacedExisting=Boolean(options.threadId);
        if(options.replacementDeveloperInstructions)developerInstructions=mergeInstructions(workflow.developerInstructions,options.replacementDeveloperInstructions,policy.developerInstructions,rulesSnapshot?.text);
        if(replacedExisting){turnText=String(options.replacementText||text).trim();turnAttachments=this.taskAttachmentsForTurn(options.replacementAttachments??options.attachments);contextDelivery=options.replacementContextDelivery||contextDelivery;}
        staticInstructionHash=instructionHash(developerInstructions);instructionBootstrapApplied=true;
        const startThread=()=>startWithInstructionSource(new CodexThreadService({rpc:this.connectionService.getRpc(),config:this.config}),policy,model?.id,{dynamicTools:taskCanvasTools,developerInstructions,config:permissionConfig},null);
        let startedThread;
        // A lost response may already have created the remote thread.
        // Reconnecting is safe; blindly repeating thread/start is not.
        await options.onThreadCreating?.();
        const creatingRpc=this.connectionService.getRpc();
        try{startedThread=await awaitPreparation(startThread().then(async value=>{
          const selected=this.runtimeFromThread(value.thread);selected.projectPath=conversationProjectRoot;
          this.unstartedWorkThreads||=new Map();this.unstartedWorkThreads.set(selected.threadId,{runtime:selected,rpc:creatingRpc,instructionHash:staticInstructionHash});
          try{
            // Save the causal thread/start ACK before local ownership IO. No
            // turn/start has been called in this preparation branch.
            await options.onThreadCreated?.(selected.threadId);
            if(typeof this.registry?.claimThreadOwner==="function")await this.registry.claimThreadOwner(conversationProjectRoot,selected.threadId,owner);
            await options.onThreadSelected?.(selected.threadId);return value;
          }catch(error){
            if(options.ownerKind==="project-content")Object.assign(error,{nativeThreadId:selected.threadId,nativeThreadCreationAcknowledged:true,nativeNotDispatched:true,nativeEffectUnknown:false});
            throw error;
          }
        }));}
        catch(error){if(isTransportRestoreError(error)&&error.nativeThreadCreationAcknowledged!==true)throw Object.assign(new Error("Не получен ответ создания чата. Повторное создание не запускалось."),{code:"thread_start_unconfirmed",cause:error});throw error;}
        permissionConfirmation=startedThread;
        runtime=this.runtimeFromThread(startedThread.thread);
      }
      runtime.projectPath = conversationProjectRoot;
      this.runtimes.set(runtime.threadId, runtime);
      this.eventRouter.register(runtime);
      if(resumedExisting&&typeof options.onThreadSelected==="function")await awaitPreparation(options.onThreadSelected(runtime.threadId,{lastTurnId:observedLastTurnId}));
      if(options.signal?.aborted)throw Object.assign(new Error("Task turn was stopped before start."),{code:"turn_interrupted"});
      if(options.enableCanvasTools===true&&options.projectRoot)this.canvasDocumentAccessService?.grant(runtime.threadId,{projectRoot:options.projectRoot,accessMode:canvasAccessMode});
      await awaitPreparation(this.ensureUserRulesDelivery(runtime.threadId,rulesSnapshot,{started:!resumedExisting}));
      const request = buildTurnRequest({threadId: runtime.threadId, text:turnText, model, effort, summary: "none", policy, attachments:turnAttachments, developerInstructions:instructionBootstrapApplied?developerInstructions:null,outputSchema:options.outputSchema||null,maxRequestBytes:options.maxRequestBytes??null});
      if(options.ownerKind==="project-content")runtime.contentTurnMessageOffset=runtime.messages.length;
      if(options.ownerKind==='project-workflow'&&options.runId&&options.taskId)runtime.workflowTurnProjection={runId:options.runId,taskId:options.taskId,role:options.role,owner:this.managedConversationOwner(options),offset:runtime.messages.length};
      this.addMessage(runtime, "user", "Служебная задача Центра управления", {attachments:turnAttachments});
      runtime.codeStats = {files: 0, additions: 0, deletions: 0};
      const assistant = this.addMessage(runtime, "assistant", "", {streaming: true});
      const timeout = Number(options.turnTimeoutMs);
      const stream = new MessageStreamService({...this.modelDispatchPersistence(runtime),beforeStart:request=>this.validateModelDispatch(runtime,request),rpc: this.connectionService.getRpc(), timeoutMs: Number.isFinite(timeout) && timeout > 0 ? Math.min(timeout, this.config.taskTurnTimeoutMs || timeout) : (this.config.taskTurnTimeoutMs || this.config.turnTimeoutMs)});
      const streamMessages = this.bindStreamMessages(runtime, stream, assistant);
      this.bindWorkJournal(stream,options.workJournalOwner,runtime.threadId);
      runtime.stream = stream;
      runtime.status = "running";
      pendingCapability=this.registerPendingTurnCapability({threadId:runtime.threadId,mode:"project",taskId:options.taskId||null,runId:options.runId||null,dynamicTools:taskCanvasTools,screenshotEvidenceRoot:options.screenshotEvidenceRoot||null,projectRoot:options.screenshotProjectRoot||options.projectRoot||runtime.projectPath||policy.cwd});
      if (snapshotReader) {
        if (!this.snapshotReadContexts) this.snapshotReadContexts = new Map();
        this.snapshotReadContexts.set(runtime.threadId, {taskId:options.taskId, reader:snapshotReader});
      }
      if(contentDiscovery){
        if(!this.contentDiscoveryContexts)this.contentDiscoveryContexts=new Map();
        this.contentDiscoveryContexts.set(runtime.threadId,{taskId:options.taskId,tools:contentDiscovery});
      }
      if (options.ownerKind === "ui-design" && options.uiDesign) {
        if (!this.uiDesignContexts) this.uiDesignContexts = new Map();
        this.uiDesignContexts.set(runtime.threadId, {taskId: options.taskId, handleTool: options.uiDesign.handleTool});
      }
      if(typeof options.onStarting==="function")await options.onStarting();
      if(options.signal?.aborted)throw interrupted();
      this.unstartedWorkThreads?.delete(runtime.threadId);
      const started = await stream.start(request);
      capabilityTurnId=started.turnId;
      this.registerTurnCapability({turnId:started.turnId,threadId:runtime.threadId,mode:"project",taskId:options.taskId||null,runId:options.runId||null,dynamicTools:taskCanvasTools,screenshotEvidenceRoot:options.screenshotEvidenceRoot||null,projectRoot:options.screenshotProjectRoot||options.projectRoot||runtime.projectPath||policy.cwd});
      this.releasePendingTurnCapability(runtime.threadId,pendingCapability);
      runtime.activeTurnId = started.turnId;
      this.eventRouter.bindTurn(runtime.threadId, started.turnId);
      if(typeof options.onStarted==="function")await options.onStarted({threadId:runtime.threadId,turnId:started.turnId});
      abortTaskTurn = () => stream.interrupt().catch(() => {});
      if (options.signal?.aborted) abortTaskTurn();
      else options.signal?.addEventListener("abort", abortTaskTurn, {once: true});
      const response = await started.completion;
      streamMessages.finalize(response);
      runtime.status = "idle";
      runtime.activeTurnId = null;
      runtime.stream = null;
      if (snapshotReader && !options.threadId && options.role === "outline-author" && snapshotReader.sourceReadCount === 0)
        throw userError("snapshot_not_read", "Автор не прочитал исходники подготовленной копии.", "An initial outline cannot be accepted without an actual snapshot source read.");
      const instructionDelivery=await instructionDeliveryReceipt({userRules:userRulesReceipt(rulesSnapshot),scope:instructionScope,ownerKind:options.ownerKind||"auxiliary",ownerId:options.ownerId||options.taskId||null,role:options.role||options.channel||null,mode:"role-isolated",instructionSourcePaths:[],developerInstructions,requestedModelId:options.modelId||catalog.selectedModelId,resolvedModelId:model?.id||null,requestedReasoningEffort:options.reasoningEffort||catalog.selectedReasoningEffort,resolvedReasoningEffort:effort||null,accessMode:options.accessMode||"readOnly",workingRoot:policy.cwd,controlPlaneRoot,policy,permissionConfirmation,attachments:turnAttachments,outputSchema:options.outputSchema||null});
      this.emitInstructionDelivery(instructionDelivery,runtime.projectPath);
      return {
        threadId: runtime.threadId,
        turnId: started.turnId,
        response,
        messages: runtime.messages.map(message => ({...message})),
        phase: "ready",
        ...(options.includeTurnCommentary === true ? {turnCommentary: stream.messages
          .filter(message => message.phase === "commentary" && typeof message.text === "string")
          .map(message => message.text).join("\n").slice(0, 8000)} : {}),
        structuredOutput: options.outputSchema ? resolveStructuredOutput(stream.messages, response) : null,
        modelId: model?.id || null,
        reasoningEffort: effort || null,
        usage: stream.lastUsage || null,
        activities: stream.activities.map(item => ({...item})),
        codeStats: {...stream.codeStats},
        staticInstructionHash,
        instructionBootstrapApplied,
        instructionDelivery,
        ...(contextDelivery?{contextDelivery:{...contextDelivery,deliveryChannel:resumedExisting?"continued-thread":replacedExisting?"replacement-thread":"new-thread",bootstrapIncluded:!resumedExisting}}:{})
      };
    } catch (error) {
      if (runtime?.stream) runtime.stream.cancel(error);
      if(runtime?.accountSwitchInterrupted&&error?.code==="turn_interrupted")error=Object.assign(new Error("Ход прерван для переключения аккаунта."),{code:"account_switch_interrupted",cause:error});
      throw error;
    } finally {
      if(abortTaskTurn)options.signal?.removeEventListener("abort",abortTaskTurn);
      if (runtime?.threadId) {
        this.releasePendingTurnCapability(runtime.threadId,pendingCapability);
        this.releaseTurnCapability(capabilityTurnId);
        this.uiDesignContexts?.delete(runtime.threadId);
        this.snapshotReadContexts?.delete(runtime.threadId);
        this.contentDiscoveryContexts?.delete(runtime.threadId);
        this.canvasDocumentAccessService?.revoke(runtime.threadId);
        this.eventRouter.remove(runtime.threadId);
        this.runtimes.delete(runtime.threadId);
      }
      // Remove native capabilities first so no late call can enter, then join
      // already admitted host metadata IO before returning to its model owner.
      // Remote completion/interrupt does not prove this local quiescence.
      if(contentIO)await contentIO.waitForIdle();
    }
  }
  async runIdeaArchitectOperation(options = {}) {
    if(this.ideaArchitectChainOwnerProvider?.(this.ideaArchitectOperationScope(options)))throw userError("idea_architect_operation_busy","Для этой идеи выполняется подготовка плана.","A PLAN document writer is active for this workspace.");
    const text = String(options.text || "Выполни операцию Idea Architect по системной инструкции.").trim();
    const operationScope=this.ideaArchitectOperationScope(options);
    if(options.operationId&&(!options.nativePhaseOwner||typeof options.validateNativePhaseBinding!=='function'))throw userError('NATIVE_STOP_UNCONFIRMED','Не подтверждён native владелец операции.');
    if(options.nativePhaseOwner)require('../multi-project/errors').invariant(options.nativePhaseOwner.conversation===false&&options.nativePhaseOwner.workspaceId===operationScope.workspaceId&&options.nativePhaseOwner.operationId===operationScope.operationId&&options.nativePhaseOwner.stage===operationScope.stage&&(options.nativePhaseOwner.technicalWorkspaceId||null)===(operationScope.technicalWorkspaceId||null),'NATIVE_STOP_UNCONFIRMED','Native phase scope differs from its captured operation.');
    if (this.ideaArchitectOperationByTarget(operationScope)) throw userError("idea_architect_operation_busy", "Для этой идеи уже выполняется системная операция.", "Another operation for this Idea Architect workspace is already running.");
    let runtime = null, operationRuntimeRegistered = false,abortPhaseStream=null;
    try {
      if(options.signal?.aborted)throw Object.assign(Error('Native phase paused before preparation.'),{code:'PHASE_PAUSED'});
      await this.ensureConnected();
      const projectRoot = operationScope.projectPath;
      const policy = this.permissionPolicyService.buildIdeaArchitect({
        projectRoot,
        transactionRoot: options.transactionRoot,
        instructionRoot: options.instructionRoot,
        stage: options.stage,
        accessMode: options.accessMode || "partial"
      });
      const {model, effort} = options.selectedProfile
        ? {model:this.exactConfiguredModel(options.selectedProfile.modelId),effort:options.selectedProfile.reasoningEffort}
        : this.resolveIdeaArchitectModel();
      if(options.selectedProfile&&(!options.nativePhaseOwner||!model||this.modelCatalogService.resolveEffort(model,effort)!==effort))throw userError('idea_architect_model_unavailable','Сохранённая модель или усилие native операции недоступны.');
      const rulesSnapshot=await userRulesSnapshot(this.userRulesService,{...options,ownerKind:"idea-architect",projectRoot});
      const developerInstructions = mergeInstructions(options.developerInstructions, policy.developerInstructions,rulesSnapshot?.text);
      if (options.threadId) {
        try {
          if(options.nativePhaseOwner)await this.claimIdeaArchitectPhaseThread({projectRoot,threadId:options.threadId,nativePhaseOwner:options.nativePhaseOwner,validateBinding:options.validateNativePhaseBinding});
          const read = await this.historyService.read(options.threadId);
          if(options.nativePhaseOwner){
            if(options.previousPhaseCheckpoint)await this.confirmIdeaArchitectPhaseStopped({projectRoot,nativePhaseOwner:options.nativePhaseOwner,checkpoint:options.previousPhaseCheckpoint,validateReceipt:options.validateNativePhaseBinding,stop:false});
            else if(read.thread?.turns?.length)throw Object.assign(userError('NATIVE_STOP_UNCONFIRMED','Предыдущий ход операции не подтверждён.'),{nativeEffectUnknown:true,nativeThreadId:options.threadId,nativeTurnId:read.thread.turns.at(-1)?.id||null});
          }
          runtime = this.runtimeFromThread(read.thread,read.messages);
          await this.historyService.resume(options.threadId, {
            cwd:policy.cwd,
            dynamicTools:[],
            developerInstructions,
            model:model.id,
            config:{...ISOLATED_PROJECT_CONFIG,"agents.enabled":false}
          });
        } catch (error) {
          runtime = null;
          throw error;
        }
      }
      let freshThread=false;
      if (!runtime) {
        const startedThread = await new CodexThreadService({rpc: this.connectionService.getRpc(), config: this.config}).start(policy, model.id, {
          dynamicTools: [], developerInstructions, config: {...ISOLATED_PROJECT_CONFIG, "agents.enabled": false}
        });
        runtime = this.runtimeFromThread(startedThread.thread);
        await options.onThreadCreated?.(runtime.threadId);
        freshThread=true;
      }
      if(options.nativePhaseOwner)await this.claimIdeaArchitectPhaseThread({projectRoot,threadId:runtime.threadId,nativePhaseOwner:options.nativePhaseOwner,validateBinding:options.validateNativePhaseBinding,fresh:freshThread});
      runtime.projectPath = projectRoot;
      runtime.title = String(options.title || "Idea Architect operation");
      this.registerIdeaArchitectOperationRuntime(runtime);
      operationRuntimeRegistered = true;
      const operation = this.registerIdeaArchitectOperation({runtime, stream:null, kind:options.kind || null, stage:options.stage || null, title:String(options.title || "Idea Architect operation"), latestActivity:null,scope:operationScope});
      const runTurn = async ({turnText, outputSchema = null, turnDeveloperInstructions = options.nativePhaseOwner?developerInstructions:null, turnRulesSnapshot=rulesSnapshot, kind = null, title = null} = {}) => {
        const stream = new MessageStreamService({...this.modelDispatchPersistence(runtime),beforeStart:request=>this.validateModelDispatch(runtime,request),rpc: this.connectionService.getRpc(), timeoutMs: this.config.taskTurnTimeoutMs || this.config.turnTimeoutMs,
          beforeInterrupt:options.nativePhaseOwner?checkpoint=>this.confirmIdeaArchitectPhaseStopped({projectRoot,nativePhaseOwner:options.nativePhaseOwner,checkpoint,validateReceipt:options.validateNativePhaseBinding}):null});
        runtime.stream = stream;
        runtime.status = "running";
        operation.stream = stream;
        operation.latestActivity = null;
        if (kind) operation.kind = kind;
        if (title) operation.title = title;
        stream.on("activity", ({stage, activity}) => {
          const texts = activityTexts(activity, stage);
          operation.latestActivity = {stage, activityType:activity.activityType || null, conciseText:texts.conciseText || "", detailedText:texts.detailedText || texts.conciseText || ""};
          this.publish();
        });
        this.publish();
        await this.ensureUserRulesDelivery(runtime.threadId,turnRulesSnapshot,{started:!runtime.userRulesDispatchSeen&&!options.threadId});
        runtime.userRulesDispatchSeen=true;
        const request = buildTurnRequest({
          threadId:runtime.threadId,
          text:turnText,
          model,
          effort,
          summary:"none",
          policy,
          attachments:[],
          outputSchema,
          developerInstructions:turnDeveloperInstructions
        });
        if(options.signal?.aborted)throw Object.assign(Error('Native phase paused before dispatch.'),{code:'PHASE_PAUSED'});
        const started = await stream.start(request);
        started.completion.catch(()=>{});
        runtime.activeTurnId = started.turnId;
        this.eventRouter.bindTurn(runtime.threadId, started.turnId);
        if(typeof options.onStarted === "function")await options.onStarted(started.turnId);
        if(abortPhaseStream)options.signal?.removeEventListener('abort',abortPhaseStream);
        abortPhaseStream=()=>stream.interrupt().catch(error=>stream.cancel(error));
        if(options.signal?.aborted)abortPhaseStream();else options.signal?.addEventListener('abort',abortPhaseStream,{once:true});
        const response = await started.completion;
        if(options.nativePhaseOwner)await this.confirmIdeaArchitectPhaseStopped({projectRoot,nativePhaseOwner:options.nativePhaseOwner,checkpoint:{threadId:runtime.threadId,turnId:started.turnId},validateReceipt:options.validateNativePhaseBinding,expectedStatus:'completed'});
        runtime.status = "idle";
        runtime.activeTurnId = null;
        runtime.stream = null;
        operation.stream = null;
        return {
          threadId:runtime.threadId,
          turnId:started.turnId,
          response,
          structuredOutput:outputSchema ? resolveStructuredOutput(stream.messages,response) : null,
          activities:stream.activities.map(item => ({...item})),
          modelId:model.id,
          reasoningEffort:effort,
          usage:stream.lastUsage ? {...stream.lastUsage} : null
        };
      };
      const result = await runTurn({turnText:text,outputSchema:options.outputSchema || null});
      if (options.followUp) {
        if (typeof options.beforeFollowUp === "function") await options.beforeFollowUp(result);
        const followUpRules=await userRulesSnapshot(this.userRulesService,{...options,kind:options.followUp.kind||"CHECK",ownerKind:"idea-architect",projectRoot});
        result.followUp = await runTurn({
          turnText:String(options.followUp.text || "Проверь результат предыдущего хода.").trim(),
          outputSchema:options.followUp.outputSchema || null,
          turnDeveloperInstructions:mergeInstructions(options.developerInstructions, options.followUp.developerInstructions, policy.developerInstructions,followUpRules?.text),
          turnRulesSnapshot:followUpRules,
          kind:options.followUp.kind || null,
          title:options.followUp.title || null
        });
      }
      return result;
    } catch (error) {
      if(options.nativePhaseOwner&&runtime?.activeTurnId)try{await this.confirmIdeaArchitectPhaseStopped({projectRoot:operationScope.projectPath,nativePhaseOwner:options.nativePhaseOwner,checkpoint:{threadId:runtime.threadId,turnId:runtime.activeTurnId},validateReceipt:options.validateNativePhaseBinding});}catch(proofError){Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:runtime.threadId,nativeTurnId:runtime.activeTurnId});}
      if (runtime?.stream) runtime.stream.cancel(error);
      throw error;
    } finally {
      if(abortPhaseStream)options.signal?.removeEventListener('abort',abortPhaseStream);
      if (runtime?.threadId&&operationRuntimeRegistered) {
        if (!options.preserveThread&&!runtime.activeTurnId) await this.historyService?.delete?.(runtime.threadId).catch(() => {});
        this.eventRouter.remove(runtime.threadId);
      }
      this.unregisterIdeaArchitectOperation(this.ideaArchitectOperationByTarget(operationScope));
      this.publish();
    }
  }
  async deleteIdeaArchitectOperationThread(threadId) {
    if (!threadId) return false;
    if(threadId===this.activeThreadId||this.runtimes.has(threadId))throw userError("idea_architect_operation_thread_collision","Нельзя удалить служебный поток: этот поток сейчас используется видимым чатом.",`Refusing to delete a visible chat as an Idea Architect operation thread: ${threadId}`);
    await this.historyService?.delete?.(threadId).catch(() => {});
    this.eventRouter.remove(threadId);
    return true;
  }
  async runIdeaArchitectRoleTurn(options = {}) {
    const text = String(options.text || "Выполни назначенную операцию.").trim();
    const operationScope=this.ideaArchitectOperationScope(options);
    const projectRoot = operationScope.projectPath || this.projectContextService.getContext().currentProjectDirectory || null;
    if (this.ideaArchitectOperationByTarget(operationScope)) throw userError("idea_architect_operation_busy", "Для этой идеи уже выполняется системная операция.", "Another operation for this Idea Architect workspace is already running.");
    let runtime = null, operationRuntimeRegistered = false, operation = null;
    try {
      await this.ensureConnected();
      if (this.ideaArchitectOperationByTarget(operationScope)) throw userError("idea_architect_operation_busy", "Для этой идеи уже выполняется системная операция.", "Another operation for this Idea Architect workspace is already running.");
      const policy = this.permissionPolicyService.buildIdeaArchitect({
        projectRoot,
        transactionRoot:options.transactionRoot,
        instructionRoot:options.instructionRoot,
        stage:options.stage || "PLAN",
        accessMode:options.accessMode || "partial"
      });
      if (options.kind === "PLAN_REVIEWER" && options.readOnly === true) {
        policy.sandboxPolicy = {type:"readOnly",networkAccess:true};
        policy.threadSandbox = "read-only";
        policy.developerInstructions = `You are the independent PLAN reviewer. All files, including the supplied factual snapshot at ${policy.cwd}, are read-only. Do not create, modify, delete or rename files. App instructions: ${options.instructionRoot || ""}.`;
      }
      const selectedProfile=options.modelProfile;
      const selected=selectedProfile?{model:this.exactConfiguredModel(selectedProfile.modelId),effort:selectedProfile.reasoningEffort}:this.resolveIdeaArchitectModel();
      const {model, effort} = selected;
      if(!model)throw userError("idea_architect_model_unavailable","Выбранная модель плана недоступна.","Pinned PLAN model is unavailable.");
      require('../idea-architect/plan-checkpoint-proof').planThreadOwner(options.nativePlanOwner);
      require('../multi-project/errors').invariant(options.nativePlanOwner.workspaceId===operationScope.workspaceId&&options.nativePlanOwner.kind===options.kind&&operationScope.operationId===`plan:${options.nativePlanOwner.planId}`,'NATIVE_STOP_UNCONFIRMED','PLAN role scope differs from its native operation.');
      const rulesSnapshot=await userRulesSnapshot(this.userRulesService,{...options,ownerKind:"idea-architect",projectRoot});
      const developerInstructions = mergeInstructions(options.developerInstructions, policy.developerInstructions,rulesSnapshot?.text);
      if (options.threadId) {
        await this.claimNativePlanThread({projectRoot,threadId:options.threadId,nativePlanOwner:options.nativePlanOwner,validateBinding:options.validateNativePlanBinding});
        const read = await this.historyService.read(options.threadId);
        const previous=read.thread?.turns?.at(-1);
        if(previous){
          const proof=await this.inspectNativePlanProcesses({projectRoot,nativePlanOwner:options.nativePlanOwner,checkpoint:{threadId:options.threadId,turnId:previous.id,kind:options.kind},stop:true,validateReceipt:()=>options.validateNativePlanBinding({threadId:options.threadId,legacyTurnId:previous.id})});
          require('../multi-project/errors').invariant(proof.effectStopped&&!proof.effectActive&&!proof.unknown,'NATIVE_STOP_UNCONFIRMED','Previous PLAN role processes are not stopped.');
        }
        runtime = this.runtimeFromThread(read.thread, read.messages);
        await this.historyService.resume(options.threadId,{cwd:policy.cwd,dynamicTools:[],developerInstructions,model:model.id,config:{...ISOLATED_PROJECT_CONFIG,"agents.enabled":false}});
      } else {
        const startedThread = await new CodexThreadService({rpc:this.connectionService.getRpc(),config:this.config}).start(policy,model.id,{
          dynamicTools:[],developerInstructions,config:{...ISOLATED_PROJECT_CONFIG,"agents.enabled":false}
        });
        runtime = this.runtimeFromThread(startedThread.thread);
      }
      if(typeof options.onThreadCreated === "function")await options.onThreadCreated(runtime.threadId);
      await this.claimNativePlanThread({projectRoot,threadId:runtime.threadId,nativePlanOwner:options.nativePlanOwner,validateBinding:options.validateNativePlanBinding,fresh:!options.threadId});
      runtime.projectPath = projectRoot;
      runtime.title = String(options.title || "Idea Architect role");
      this.registerIdeaArchitectOperationRuntime(runtime);
      operationRuntimeRegistered = true;
      operation = this.registerIdeaArchitectOperation({runtime,stream:null,kind:options.kind || "PLAN_ROLE",stage:options.stage || "PLAN",title:runtime.title,latestActivity:null,scope:operationScope});
      const stream = new MessageStreamService({...this.modelDispatchPersistence(runtime),beforeStart:request=>this.validateModelDispatch(runtime,request),rpc:this.connectionService.getRpc(),timeoutMs:this.config.taskTurnTimeoutMs || this.config.turnTimeoutMs,
        beforeInterrupt:async checkpoint=>{
          const proof=await this.inspectNativePlanProcesses({projectRoot,nativePlanOwner:options.nativePlanOwner,checkpoint:{...checkpoint,kind:options.kind},stop:true,validateReceipt:()=>options.validateNativePlanBinding(checkpoint)});
          require('../multi-project/errors').invariant(proof.effectStopped&&!proof.effectActive&&!proof.unknown,'NATIVE_STOP_UNCONFIRMED','PLAN processes are not stopped.');
        }});
      runtime.stream = stream;
      runtime.status = "running";
      operation.stream = stream;
      stream.on("activity",({stage,activity}) => {
        const texts = activityTexts(activity,stage);
        operation.latestActivity = {stage,activityType:activity.activityType || null,conciseText:texts.conciseText || "",detailedText:texts.detailedText || texts.conciseText || ""};
        this.publish();
      });
      this.publish();
      await this.ensureUserRulesDelivery(runtime.threadId,rulesSnapshot,{started:!options.threadId});
      const request = buildTurnRequest({
        threadId:runtime.threadId,
        text,
        model,
        effort,
        summary:"none",
        policy,
        attachments:[],
        outputSchema:options.outputSchema || null,
        developerInstructions
      });
      if(typeof options.onDispatching === "function")await options.onDispatching();
      if(options.signal?.aborted){await options.onDispatchCanceled?.();throw Object.assign(new Error("PLAN dispatch paused."),{code:"PLAN_PAUSED"});}
      const started = await stream.start(request);
      runtime.activeTurnId = started.turnId;
      this.eventRouter.bindTurn(runtime.threadId,started.turnId);
      if(typeof options.onStarted === "function")await options.onStarted({threadId:runtime.threadId,turnId:started.turnId});
      const response = await started.completion;
      let processCheckpointError=null;
      try{
        const proof=await this.inspectNativePlanProcesses({projectRoot,nativePlanOwner:options.nativePlanOwner,checkpoint:{threadId:runtime.threadId,turnId:started.turnId,kind:options.kind},stop:true,validateReceipt:()=>options.validateNativePlanBinding({threadId:runtime.threadId,turnId:started.turnId})});
        if(!proof.effectStopped||proof.effectActive||proof.unknown)processCheckpointError={code:'NATIVE_STOP_UNCONFIRMED'};
      }catch(error){processCheckpointError={code:error.code||'NATIVE_STOP_UNCONFIRMED'};}
      runtime.status = "idle";
      runtime.activeTurnId = null;
      runtime.stream = null;
      operation.stream = null;
      return {
        threadId:runtime.threadId,
        turnId:started.turnId,
        response,
        structuredOutput:options.outputSchema ? resolveStructuredOutput(stream.messages,response) : null,
        activities:stream.activities.map(item => ({...item})),
        modelId:model.id,
        reasoningEffort:effort,
        usage:stream.lastUsage ? {...stream.lastUsage} : null,
        ...(processCheckpointError?{processCheckpointError}:{})
      };
    } catch (error) {
      if(runtime?.threadId&&runtime.activeTurnId){
        try{await this.inspectNativePlanProcesses({projectRoot,nativePlanOwner:options.nativePlanOwner,checkpoint:{threadId:runtime.threadId,turnId:runtime.activeTurnId,kind:options.kind},stop:true,validateReceipt:()=>options.validateNativePlanBinding({threadId:runtime.threadId,turnId:runtime.activeTurnId})});}catch{}
      }
      if (runtime?.stream) runtime.stream.cancel(error);
      throw error;
    } finally {
      if (runtime?.threadId&&operationRuntimeRegistered) {
        this.eventRouter.remove(runtime.threadId);
      }
      if (operation && this.ideaArchitectOperationByTarget(operationScope) === operation) this.unregisterIdeaArchitectOperation(operation);
      this.publish();
    }
  }
  async claimNativePlanThread({projectRoot,threadId,nativePlanOwner,validateBinding,fresh=false,expectedTag=null,expectedTurnId=null}){
    const {invariant}=require('../multi-project/errors'),owner=require('../idea-architect/plan-checkpoint-proof').planThreadOwner(nativePlanOwner);
    invariant(typeof validateBinding==='function'&&this.registry?.threadOwner&&this.registry?.register&&threadId,'NATIVE_STOP_UNCONFIRMED','PLAN thread ownership needs its native checkpoint guard.');
    await validateBinding({threadId,nativePlanOwner});const existing=await this.registry.threadOwner(projectRoot,threadId);
    if(existing){await this.registry.assertThreadOwner(projectRoot,threadId,owner);return owner;}
    if(!fresh){
      const read=await this.historyService.read(threadId),turn=read.thread?.turns?.at(-1);
      invariant(read.thread?.id===threadId,'NATIVE_STOP_UNCONFIRMED','Legacy PLAN thread identity is unavailable.');
      if(!turn&&!expectedTag&&!expectedTurnId)await validateBinding({threadId,nativePlanOwner,unstarted:true});
      else{
        invariant(turn&&(!expectedTurnId||turn.id===expectedTurnId)&&(turn.items||[]).some(item=>item.type==='userMessage'&&JSON.stringify(item).includes(expectedTag||`PLAN assignment ${nativePlanOwner.operationId}/`)),'NATIVE_STOP_UNCONFIRMED','Unowned legacy thread has no matching native PLAN assignment.');
        await validateBinding({threadId,nativePlanOwner,legacyTurnId:turn.id});
      }
    }
    await this.registry.register(projectRoot,threadId,{owner,makeActive:false});await validateBinding({threadId,nativePlanOwner});await this.registry.assertThreadOwner(projectRoot,threadId,owner);return owner;
  }
  async claimIdeaArchitectPhaseThread({projectRoot,threadId,nativePhaseOwner,validateBinding,fresh=false}){
    const {invariant}=require('../multi-project/errors'),owner=require('../idea-architect/phase-turn-proof').phaseThreadOwner(nativePhaseOwner);
    invariant(projectRoot&&threadId&&typeof validateBinding==='function','NATIVE_STOP_UNCONFIRMED','Native phase registration requires its captured project and binding.');
    invariant(nativePhaseOwner.projectId&&nativePhaseOwner.projectPath&&this.queueProjectKey(nativePhaseOwner.projectPath)===this.queueProjectKey(projectRoot),'NATIVE_STOP_UNCONFIRMED','Native phase registration changed its captured project.');
    await validateBinding({threadId});
    const known=await this.registry.threadOwner(projectRoot,threadId);
    if(known)await this.registry.assertThreadOwner(projectRoot,threadId,owner);
    else {
      invariant(fresh,'NATIVE_STOP_UNCONFIRMED','An unowned saved phase thread cannot be claimed from a read.');
      await validateBinding({threadId});await this.registry.register(projectRoot,threadId,{makeActive:false,owner});
    }
    await validateBinding({threadId});return owner;
  }
  async inspectIdeaArchitectPhaseProcesses({projectRoot,nativePhaseOwner,checkpoint,stop=false,validateReceipt}){
    const {invariant}=require('../multi-project/errors'),owner=require('../idea-architect/phase-turn-proof').phaseThreadOwner(nativePhaseOwner),threadId=checkpoint?.threadId,turnId=checkpoint?.turnId;
    invariant(projectRoot&&threadId&&turnId&&typeof validateReceipt==='function','NATIVE_STOP_UNCONFIRMED','Exact native phase process checkpoint is required.');
    invariant(nativePhaseOwner.projectId&&nativePhaseOwner.projectPath&&this.queueProjectKey(nativePhaseOwner.projectPath)===this.queueProjectKey(projectRoot),'NATIVE_STOP_UNCONFIRMED','Native phase process checkpoint changed its captured project.');
    await this.ensureConnected();
    const check=async()=>{
      await validateReceipt({threadId,turnId});await this.registry.assertThreadOwner(projectRoot,threadId,owner);
      const read=await this.historyService.read(threadId),turn=read.thread?.turns?.at(-1);
      invariant(read.thread?.id===threadId&&turn?.id===turnId&&['inProgress','in_progress','completed','interrupted','failed'].includes(turn.status),'NATIVE_STOP_UNCONFIRMED','Native phase latest turn changed.');
      await validateReceipt({threadId,turnId});return turn;
    };
    const turn=await check(),request={projectRoot,threadId,owner,expectedTurnId:turnId,recordCheckpoint:true,validateReceipt:check};
    if(!stop&&['inProgress','in_progress'].includes(turn.status))return {effectStopped:false,effectActive:true,unknown:false,nativeStatus:turn.status};
    if(stop&&['completed','interrupted','failed'].includes(turn.status)){
      const proof=await this.inspectManagedTerminalProcesses({...request,stop:false});
      if(proof.effectStopped&&!proof.effectActive&&!proof.unknown)return {...proof,nativeStatus:(await check()).status};
    }
    const proof=await this.inspectManagedTerminalProcesses({...request,stop,interrupt:stop?async()=>{const current=await check();if(['inProgress','in_progress'].includes(current.status))await this.interruptRecordedTurn(threadId,turnId);}:null});
    return {...proof,nativeStatus:(await check()).status};
  }
  async confirmIdeaArchitectPhaseStopped(request){
    try{
      const proof=await this.inspectIdeaArchitectPhaseProcesses({...request,stop:request.stop??true});
      require('../multi-project/errors').invariant(proof.effectStopped===true&&proof.effectActive===false&&proof.unknown===false,'NATIVE_STOP_UNCONFIRMED','Native phase processes are not confirmed stopped.');
      require('../multi-project/errors').invariant(!request.expectedStatus||proof.nativeStatus===request.expectedStatus,'NATIVE_STOP_UNCONFIRMED','Native phase terminal status differs from its response.');
      return proof;
    }catch(error){throw Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:request.checkpoint?.threadId||null,nativeTurnId:request.checkpoint?.turnId||null});}
  }
  async inspectNativePlanProcesses({projectRoot,nativePlanOwner,checkpoint,stop=false,validateReceipt}){
    const {invariant}=require('../multi-project/errors');
    invariant(checkpoint?.threadId&&checkpoint.turnId&&typeof validateReceipt==='function','NATIVE_STOP_UNCONFIRMED','PLAN process inspection requires its exact native turn.');
    await this.ensureConnected();
    const threadId=checkpoint.threadId,turnId=checkpoint.turnId,owner=await this.claimNativePlanThread({projectRoot,threadId,nativePlanOwner,validateBinding:validateReceipt,expectedTag:checkpoint.tag,expectedTurnId:turnId});
    const read=await this.historyService.read(threadId),turn=read.thread?.turns?.at(-1);
    invariant(read.thread?.id===threadId&&turn?.id===turnId&&['inProgress','in_progress','completed','interrupted','failed'].includes(turn.status),'NATIVE_STOP_UNCONFIRMED','PLAN checkpoint is not the latest observable native turn.');
    if(!stop&&['inProgress','in_progress'].includes(turn.status))return {effectActive:true,effectStopped:false,unknown:false};
    const request={projectRoot,threadId,owner,expectedTurnId:turnId,recordCheckpoint:true,validateReceipt};
    if(stop&&['completed','interrupted','failed'].includes(turn.status)){
      const proof=await this.inspectManagedTerminalProcesses({...request,stop:false});if(proof.effectStopped&&!proof.effectActive&&!proof.unknown)return proof;
    }
    return this.inspectManagedTerminalProcesses({...request,stop,interrupt:stop?async()=>{
      await validateReceipt();const latest=await this.historyService.read(threadId),current=latest.thread?.turns?.at(-1);
      invariant(latest.thread?.id===threadId&&current?.id===turnId,'NATIVE_STOP_UNCONFIRMED','PLAN latest turn changed before interruption.');
      if(['inProgress','in_progress'].includes(current.status))await this.interruptRecordedTurn(threadId,turnId);
      else invariant(['completed','interrupted','failed'].includes(current.status),'NATIVE_STOP_UNCONFIRMED','PLAN native turn has no confirmed stop state.');
    }:null});
  }
  async interruptIdeaArchitectRoleCheckpoint(checkpoint={}){
    if(!checkpoint.threadId)return {stopped:false};
    let turnId=checkpoint.turnId;
    if(!turnId){const current=await this.reconcileIdeaArchitectRoleCheckpoint(checkpoint);if(current.terminal)return {stopped:true,confirmedTerminal:true};turnId=current.turnId;if(!turnId)return {stopped:false};}
    await this.ensureConnected();await this.connectionService.getRpc().request("turn/interrupt",{threadId:checkpoint.threadId,turnId});
    return {stopped:true,confirmedTerminal:false,turnId};
  }
  async reconcileIdeaArchitectRoleCheckpoint(checkpoint={}){
    if(!checkpoint.threadId)return {terminal:false,status:"unknown"};
    await this.ensureConnected();
    const response=await this.historyService.read(checkpoint.threadId),turns=response.thread?.turns||[];
    const turn=checkpoint.turnId?turns.find(item=>String(item.id)===String(checkpoint.turnId))
      :turns.find(item=>(item.items||[]).some(message=>message.type==="userMessage"&&JSON.stringify(message).includes(checkpoint.tag)));
    if(!turn||!["completed","interrupted","failed"].includes(turn.status))return {terminal:false,status:turn?.status||"unknown",turnId:turn?.id||null};
    if(turn.status!=="completed")return {terminal:true,status:turn.status,threadId:checkpoint.threadId,turnId:turn.id,result:null};
    const texts=(turn.items||[]).filter(item=>["agentMessage","assistantMessage"].includes(item.type)).map(item=>String(item.text||item.content?.map?.(part=>part.text||"").join("\n")||""));
    const text=texts.join("\n");
    return {terminal:true,status:turn.status,threadId:checkpoint.threadId,turnId:turn.id,result:{threadId:checkpoint.threadId,turnId:turn.id,response:text,structuredOutput:resolveStructuredOutput(texts,text),recovered:true}};
  }
  async stopIdeaArchitectOperation(target={}) {
    const operation = this.ideaArchitectOperationByTarget(target)||(!target?.workspaceId&&!target?.operationId?this.ideaArchitectOperationForScope(this.ideaArchitectScope):null);
    if (!operation?.stream?.active) return {stopped:false};
    await operation.stream.interrupt();
    return {stopped:true,workspaceId:operation.scope?.workspaceId||null,operationId:operation.scope?.operationId||null};
  }
  async stopIdeaArchitectTurn(target={}) {
    const workspaceId=String(target.workspaceId||""),threadId=String(target.threadId||""),operationId=String(target.operationId||""),projectPath=typeof target.projectPath==='string'&&target.projectPath?this.queueProjectKey(target.projectPath):null;
    if(!projectPath||!workspaceId||!operationId)return {stopped:false,unconfirmed:true};
    for(const record of this.ideaArchitectTurns?.values?.()||[]){
      if(this.queueProjectKey(record.scope?.projectPath)!==projectPath||String(record.scope?.workspaceId||"")!==workspaceId||record.operationId!==operationId)continue;
      const runtime=record.runtime;
      if(threadId&&String(runtime?.threadId||record.scope?.threadId||"")!==threadId)continue;
      const stream=runtime?.stream,turnId=runtime?.activeTurnId||stream?.active?.turnId;
      if(!stream?.active||!turnId||target.turnId&&target.turnId!==turnId)continue;
      await stream.interrupt();
      return {stopped:true,workspaceId,operationId,projectPath:record.scope.projectPath,threadId:runtime.threadId,turnId};
    }
    return {stopped:false};
  }
  resolveIdeaArchitectModel() {
    const catalog = this.modelCatalogService.getState();
    const model = catalog.selectedModelId?this.exactConfiguredModel(catalog.selectedModelId):this.modelCatalogService.resolveModel(null);
    if (!model) throw userError("idea_architect_model_unavailable", "Для Idea Architect нет доступной модели.", "No model is available for Idea Architect.");
    return {catalog, model, effort: this.modelCatalogService.resolveEffort(model, catalog.selectedReasoningEffort)};
  }
  async ideaArchitectLocalHistory(projectPath, threadIds = []) {
    if(typeof this.registry?.threadSnapshot!=="function")return [];
    const messages=[],seen=new Set();
    for(const threadId of [...new Set((threadIds||[]).map(String).filter(Boolean))]){
      const snapshot=await this.registry.threadSnapshot(projectPath,threadId).catch(()=>null);
      for(const message of snapshot?.messages||[]){
        const key=String(message?.id||`${message?.role||""}:${message?.createdAt||""}:${message?.text||""}`);
        if(seen.has(key))continue;seen.add(key);messages.push({...message});
      }
    }
    return messages;
  }
  mergeIdeaArchitectMessages(...groups){
    const messages=[],seen=new Set();
    for(const group of groups)for(const message of group||[]){const key=String(message?.id||`${message?.role||""}:${message?.createdAt||""}:${message?.text||""}`);if(seen.has(key))continue;seen.add(key);messages.push({...message});}
    return messages;
  }
  async openIdeaArchitectThread({threadId = null, title = "Idea Architect", scope = null, previousThreadIds = [], foundationCompleted = false, signal} = {}) {
    signal?.throwIfAborted();
    const context=this.projectContextService.getContext(),projectPath=context.currentProjectDirectory||null;
    if(!this.detachedIdeaArchitectScopes)this.detachedIdeaArchitectScopes=new Map();
    if(!this.ideaArchitectTurns)this.ideaArchitectTurns=new Map();
    const requested={...(scope||{}),projectPath,threadId:threadId||null,previousThreadIds:[...new Set([...(scope?.previousThreadIds||[]),...(previousThreadIds||[])].map(String).filter(Boolean))]};
    const previousScope=this.ideaArchitectScope;
    const sameTarget=Boolean(previousScope&&this.ideaArchitectScopeTargetKey(previousScope)===this.ideaArchitectScopeTargetKey(requested));
    if (!sameTarget) {
      if(previousScope&&(this.ideaArchitectTurns.has(this.ideaArchitectScopeIdentity(previousScope))||runtimeHasActiveWork(previousScope.threadId?this.runtimes?.get(previousScope.threadId):null)))this.rememberDetachedIdeaArchitectScope(previousScope);
      const detached=[...this.detachedIdeaArchitectScopes.values()].find(item=>this.ideaArchitectScopeTargetKey(item)===this.ideaArchitectScopeTargetKey(requested));
      if(detached)this.detachedIdeaArchitectScopes.delete(this.ideaArchitectScopeIdentity(detached));
      this.ideaArchitectScope = {...(detached||{}),returnThreadId:previousScope?previousScope.returnThreadId:this.activeThreadId,returnDraft:previousScope?previousScope.returnDraft:(this.activeThreadId?null:this.draft),...requested,scopeSessionId:id("idea-scope")};
    } else {
      this.ideaArchitectScope = {...previousScope,...requested,previousThreadIds:[...new Set([...(previousScope.previousThreadIds||[]),...requested.previousThreadIds]) ]};
    }
    const historicalMessages=await this.ideaArchitectLocalHistory(projectPath,this.ideaArchitectScope.previousThreadIds);
    signal?.throwIfAborted();
    this.ideaArchitectScope={...this.ideaArchitectScope,historyMessages:historicalMessages};
    if (!threadId) {
      this.activeThreadId = null;
      this.draft = draft();
      this.draft.title = title;
      this.draft.projectPath = projectPath;
      this.draft.workingRoot=context.workingRoot||projectPath;
      this.draft.messages=historicalMessages;
      this.publish();
      return this.resumeIdeaArchitectQueue(this.ideaArchitectScope,{automatic:true});
    }
    if(typeof this.registry?.claimThreadOwner==="function"){
      const expectedOwner={kind:"idea-architect",ownerId:String(scope?.workspaceId||this.ideaArchitectScope?.workspaceId||""),workspaceId:String(scope?.workspaceId||this.ideaArchitectScope?.workspaceId||""),stage:String(scope?.stage||this.ideaArchitectScope?.stage||""),technicalWorkspaceId:scope?.technicalWorkspaceId||this.ideaArchitectScope?.technicalWorkspaceId||undefined};
      const currentOwner=await this.registry.threadOwner?.(projectPath,threadId);
      signal?.throwIfAborted();
      if(currentOwner&&currentOwner.kind!=="ordinary"&&currentOwner.kind!=="idea-architect")await this.registry.assertThreadOwner(projectPath,threadId,expectedOwner);
      signal?.throwIfAborted();
      await this.registry.claimThreadOwner(projectPath,threadId,expectedOwner,{allowReassign:currentOwner?.kind==="ordinary",allowFoundationTransition:foundationCompleted===true&&scope?.stage==="IDEA"});
      signal?.throwIfAborted();
      await this.registry.setActiveFor?.(projectPath,"idea-architect",threadId);
    }
    signal?.throwIfAborted();
    await this.ensureConnected();
    signal?.throwIfAborted();
    let runtime = this.runtimes.get(threadId);
    if (!runtime) {
      const read = await this.historyService.read(threadId);
      signal?.throwIfAborted();
      runtime = this.runtimeFromThread(read.thread, this.mergeIdeaArchitectMessages(historicalMessages,read.messages));
      runtime.projectPath=projectPath;
      runtime.workingRoot=context.workingRoot||projectPath;
      this.runtimes.set(threadId, runtime);
      this.eventRouter.register(runtime);
    } else runtime.messages=this.mergeIdeaArchitectMessages(historicalMessages,runtime.messages);
    if(runtime.projectPath&&projectPath&&path.resolve(runtime.projectPath)!==path.resolve(projectPath))throw userError("idea_architect_project_mismatch","Эта проработка принадлежит другому проекту.","Idea Architect thread belongs to another project.");
    runtime.projectPath=runtime.projectPath||projectPath;
    runtime.workingRoot=runtime.workingRoot||context.workingRoot||projectPath;
    runtime.title = title || runtime.title;
    runtime.hasUnreadUpdates = false;
    this.activeThreadId = runtime.threadId;
    this.publish();
    return this.resumeIdeaArchitectQueue(this.ideaArchitectScope,{automatic:true});
  }
  async openIdeaArchitectFoundationScope({title = "Новая идея · Основание", scope = null, signal} = {}) {
    return this.openIdeaArchitectThread({threadId:null,title,signal,scope:{...(scope || {}),stage:"FOUNDATION",locked:true,foundation:true}});
  }
  async closeIdeaArchitectThread({workspaceId=null,navigationOnly=false}={}) {
    if (!this.ideaArchitectScope) return this.publish();
    if(workspaceId&&String(this.ideaArchitectScope.workspaceId)!==String(workspaceId))return this.publish();
    const returning = this.ideaArchitectScope;
    const identity=this.ideaArchitectScopeIdentity(returning),turn=this.ideaArchitectTurns?.get?.(identity),runtime=(returning.threadId&&this.runtimes.get(returning.threadId))||turn?.runtime||this.active();
    const detach=Boolean(navigationOnly||turn||runtimeHasActiveWork(runtime)||this.ideaArchitectOperationForScope(returning)?.stream?.active);
    this.pendingIdeaArchitectRestoreAfterConnection = false;
    if(this.restoreNotice?.threadId===returning.threadId)this.restoreNotice=null;
    if(detach){
      this.rememberDetachedIdeaArchitectScope(returning,{threadId:returning.threadId||runtime?.threadId||null});
      this.ideaArchitectScope=null;
      this.restoreIdeaArchitectReturnTarget(returning);
      return this.publish();
    }
    await this.pauseIdeaArchitectQueue(returning,"mode");
    if (returning.threadId) this.ideaMaterialReaders?.delete(returning.threadId);
    if (returning.threadId) this.ideaArchiveOpeners?.delete(returning.threadId);
    this.detachedIdeaArchitectScopes?.delete?.(identity);
    this.ideaArchitectScope = null;
    this.restoreIdeaArchitectReturnTarget(returning);
    return this.publish();
  }
  updateIdeaArchitectScope(scope = {}) {
    if (this.ideaArchitectScope) this.ideaArchitectScope = {...this.ideaArchitectScope, ...scope};
    else if(scope.workspaceId){
      const detached=[...this.detachedIdeaArchitectScopes.values()].find(item=>item.workspaceId===scope.workspaceId&&(!scope.stage||item.stage===scope.stage)&&(!scope.technicalWorkspaceId||item.technicalWorkspaceId===scope.technicalWorkspaceId));
      if(detached)this.updateIdeaArchitectScopeRecord(detached,scope);
    }
    return this.publish();
  }
  updateIdeaArchitectScopeForTarget(target,patch={}){
    const key=this.ideaArchitectScopeTargetKey(target),matches=value=>value&&this.ideaArchitectScopeTargetKey(value)===key&&(value.threadId||null)===(target.threadId||null);
    if(matches(this.ideaArchitectScope))return this.updateIdeaArchitectScopeRecord(this.ideaArchitectScope,patch);
    const scope=[...(this.detachedIdeaArchitectScopes?.values()||[])].find(matches);
    return scope?this.updateIdeaArchitectScopeRecord(scope,patch):null;
  }
  prepareIdeaArchitectPhaseScope({projectPath,workspaceId,stage,technicalWorkspaceId=null,threadId=null,title='Idea Architect',expectedVisibleScopeId=null,contextRecoveryRequired=false,accessMode='partial'}={}){
    const {invariant}=require('../multi-project/errors');
    invariant(projectPath&&workspaceId&&['IDEA','TECHNICAL'].includes(stage)&&(stage==='IDEA'?!technicalWorkspaceId:technicalWorkspaceId),'NATIVE_STOP_UNCONFIRMED','Native phase conversation needs its captured source and stage.');
    const target={projectPath,workspaceId,stage,technicalWorkspaceId,threadId,contextRecoveryRequired,accessMode,sessionKey:`${stage}:${technicalWorkspaceId||'idea'}`},key=this.ideaArchitectScopeTargetKey(target),visible=this.ideaArchitectScope;
    if(visible&&this.ideaArchitectScopeTargetKey(visible)===key){
      invariant((visible.threadId||null)===(threadId||null),'NATIVE_STOP_UNCONFIRMED','Native stage conversation changed during phase preparation.');
      return {...visible};
    }
    this.detachedIdeaArchitectScopes ||= new Map();
    const previous=[...this.detachedIdeaArchitectScopes.values()].find(value=>this.ideaArchitectScopeTargetKey(value)===key&&(value.threadId||null)===(threadId||null));
    const scope={...(previous||{}),...target,scopeSessionId:previous?.scopeSessionId||id('idea-scope'),locked:false,foundation:false};
    if(expectedVisibleScopeId&&visible?.scopeSessionId===expectedVisibleScopeId&&this.queueProjectKey(visible.projectPath)===this.queueProjectKey(projectPath)&&visible.workspaceId===workspaceId){
      this.ideaArchitectScope={...scope,returnThreadId:visible.returnThreadId,returnDraft:visible.returnDraft};
      this.detachedIdeaArchitectScopes.delete(scope.scopeSessionId);
      const runtime=threadId?this.runtimes.get(threadId):null;
      this.activeThreadId=runtime?.threadId||null;
      if(!runtime){this.draft=draft();this.draft.title=title;this.draft.projectPath=projectPath;this.draft.workingRoot=projectPath;}
      this.publish();return {...this.ideaArchitectScope};
    }
    return this.rememberDetachedIdeaArchitectScope(scope);
  }
  async sendIdeaArchitectMessage(options = {}) {
    const observeModel=operation=>typeof options.observeModelWait==="function"?options.observeModelWait(operation):operation();
    const text = String(options.text || "").trim();
    if (!text) throw userError("empty_idea_architect_message", "Введите сообщение для разработки идеи.", "Idea Architect message is empty.");
    const phaseScope=options.nativePhaseScope||null;
    if(phaseScope&&(!options.nativePhaseOwner||typeof options.validateNativePhaseBinding!=='function'))throw userError('NATIVE_STOP_UNCONFIRMED','Не подтверждён адрес фонового диалога.');
    if (!phaseScope&&!this.ideaArchitectScope) throw userError("idea_architect_not_open", "Сначала откройте рабочее пространство Idea Architect.", "Idea Architect scope is not active.");
    if(!phaseScope&&!this.ideaArchitectScope.scopeSessionId)this.ideaArchitectScope={...this.ideaArchitectScope,scopeSessionId:id("idea-scope"),projectPath:this.ideaArchitectScope.projectPath||this.projectContextService.getContext().currentProjectDirectory||null};
    const turnScope={...(phaseScope||this.ideaArchitectScope)},scopeIdentity=this.ideaArchitectScopeIdentity(turnScope);
    if(phaseScope){const registered=this.isVisibleIdeaArchitectScope(turnScope)?this.ideaArchitectScope:this.detachedIdeaArchitectScopes?.get(scopeIdentity);require('../multi-project/errors').invariant(scopeIdentity&&registered&&this.ideaArchitectScopeTargetKey(registered)===this.ideaArchitectScopeTargetKey(turnScope)&&(registered.threadId||null)===(turnScope.threadId||null),'NATIVE_STOP_UNCONFIRMED','Native phase conversation scope is stale or unregistered.');}
    if(options.projectPath&&(this.queueProjectKey(options.projectPath)!==this.queueProjectKey(turnScope.projectPath)||options.workspaceId!==turnScope.workspaceId||options.stage!==turnScope.stage||(options.technicalWorkspaceId||null)!==(turnScope.technicalWorkspaceId||null)))throw Object.assign(userError('NATIVE_STOP_UNCONFIRMED','Контекст проработки изменился до отправки.'),{nativeNotDispatched:true,nativeEffectUnknown:false});
    if(options.operationId&&(!options.nativePhaseOwner||typeof options.validateNativePhaseBinding!=='function'))throw userError('NATIVE_STOP_UNCONFIRMED','Не подтверждён native владелец стадии.');
    if(options.nativePhaseOwner)require('../multi-project/errors').invariant(options.nativePhaseOwner.conversation===true&&options.nativePhaseOwner.workspaceId===turnScope.workspaceId&&options.nativePhaseOwner.operationId===options.operationId&&options.nativePhaseOwner.stage===turnScope.stage&&(options.nativePhaseOwner.technicalWorkspaceId||null)===(turnScope.technicalWorkspaceId||null),'NATIVE_STOP_UNCONFIRMED','Native conversation phase differs from its captured operation.');
    let activeBefore=turnScope.threadId?this.runtimes.get(turnScope.threadId):phaseScope?null:this.active();
    if(phaseScope&&activeBefore)require('../multi-project/errors').invariant(activeBefore.projectPath&&this.queueProjectKey(activeBefore.projectPath)===this.queueProjectKey(turnScope.projectPath),'NATIVE_STOP_UNCONFIRMED','Native phase runtime belongs to another project.');
    if (runtimeBlocksDispatch(activeBefore)) throw userError("chat_busy","Ответ ещё выполняется. Сообщение будет принято через очередь Idea Architect.","A direct Idea Architect dispatch was attempted while the runtime was busy.");
    let runtime = null;
    let capabilityTurnId = null;
    let pendingCapability = null;
    let attachmentRecovery = [];
    let attachmentsCleared = false;
    let materialRecords = [];
    let abortStream = null;
    const turnRecord={scope:turnScope,operationId:options.operationId||null,runtime:activeBefore?.threadId?activeBefore:null,status:"starting"};
    if(!this.ideaArchitectTurns)this.ideaArchitectTurns=new Map();
    if(!this.detachedIdeaArchitectScopes)this.detachedIdeaArchitectScopes=new Map();
    this.ideaArchitectTurns.set(scopeIdentity,turnRecord);
    const throwIfCancelled = () => {
      if (options.signal?.aborted) throw userError("idea_architect_turn_cancelled", "Запуск Idea Architect остановлен.", "Idea Architect turn was cancelled before commit.");
    };
    const preparedAttachments = Array.isArray(options.preparedAttachments) ? options.preparedAttachments.map(item => ({...item})) : null;
    const attachmentOwner=options.attachmentOwner || null;
    try {
      throwIfCancelled();
      if (!preparedAttachments && typeof this.attachmentService.validateOwner === "function") await this.attachmentService.validateOwner(attachmentOwner);
      const pendingRecords = preparedAttachments ? [] : (typeof this.attachmentService.records === "function" ? this.attachmentService.records(attachmentOwner) : []);
      attachmentRecovery = pendingRecords.map(item => ({...item}));
      if (pendingRecords.length) {
        const persisted = options.attachmentDirectory
          ? await this.attachmentService.persistOwner(attachmentOwner, options.attachmentDirectory, {snapshotProjectReferences:false})
          : pendingRecords;
        const recorded = typeof options.onAttachmentsPersisted === "function" ? await options.onAttachmentsPersisted(persisted) : null;
        if (Array.isArray(recorded)) materialRecords = recorded;
      }
      if (Array.isArray(options.materialRecords)) materialRecords = options.materialRecords.map(item => ({...item}));
      if (!materialRecords.length && typeof options.getMaterials === "function") materialRecords = await options.getMaterials();
      throwIfCancelled();
      await observeModel(()=>this.ensureConnected());
      throwIfCancelled();
      const projectRoot = turnScope.projectPath || activeBefore?.projectPath || this.projectContextService.getContext().currentProjectDirectory || null;
      if(phaseScope&&turnScope.threadId&&!activeBefore){
        await this.claimIdeaArchitectPhaseThread({projectRoot,threadId:turnScope.threadId,nativePhaseOwner:options.nativePhaseOwner,validateBinding:options.validateNativePhaseBinding});
        const read=await observeModel(()=>this.historyService.read(turnScope.threadId));
        activeBefore=this.runtimeFromThread(read.thread,read.messages);activeBefore.projectPath=projectRoot;activeBefore.workingRoot=projectRoot;activeBefore.title=String(options.title||'Idea Architect');
        this.runtimes.set(activeBefore.threadId,activeBefore);this.eventRouter.register(activeBefore);turnRecord.runtime=activeBefore;
        if(this.isVisibleIdeaArchitectScope(turnScope))this.activeThreadId=activeBefore.threadId;
      }
      const policy = this.permissionPolicyService.buildIdeaArchitect({
        projectRoot,
        transactionRoot: options.transactionRoot,
        instructionRoot: options.instructionRoot,
        stage: options.stage,
        accessMode: options.accessMode || "partial"
      });
      this.updateIdeaArchitectScopeRecord(turnScope,{accessMode:options.accessMode||"partial"});
      const {model, effort} = options.selectedProfile
        ? {model:this.exactConfiguredModel(options.selectedProfile.modelId),effort:options.selectedProfile.reasoningEffort}
        : this.resolveIdeaArchitectModel();
      if(options.selectedProfile&&(!options.nativePhaseOwner||!model||this.modelCatalogService.resolveEffort(model,effort)!==effort))throw userError('idea_architect_model_unavailable','Сохранённая модель или усилие native проработки недоступны.');
      const rulesSnapshot=await userRulesSnapshot(this.userRulesService,{...options,ownerKind:"idea-architect",projectRoot});
      const developerInstructions = mergeInstructions(options.developerInstructions, policy.developerInstructions,rulesSnapshot?.text);
      const staticInstructionHash = instructionHash(developerInstructions);
      runtime = activeBefore?.threadId ? activeBefore : null;
      const bootstrapRequired = !runtime?.threadId || options.appliedInstructionHash !== staticInstructionHash;
      if (!runtime?.threadId) {
        const startedThread = await observeModel(()=>new CodexThreadService({rpc: this.connectionService.getRpc(), config: this.config}).start(policy, model.id, {
          dynamicTools: IDEA_MATERIAL_TOOLS, developerInstructions, config: {...ISOLATED_PROJECT_CONFIG, "agents.enabled": false}
        }));
        if (process.env.VSC_IA_DIAGNOSTICS === "1") console.log(`[IdeaArchitect] thread-dispatch ${JSON.stringify({requested_cwd: policy.cwd, returned_cwd: startedThread.thread?.cwd || null, sandbox: policy.threadSandbox, writable_roots: policy.sandboxPolicy?.writableRoots || []})}`);
        runtime = this.runtimeFromThread(startedThread.thread,turnScope.historyMessages||[]);
        runtime.title = String(options.title || "Idea Architect").trim();
        runtime.projectPath = projectRoot;
        runtime.workingRoot=projectRoot;
        this.runtimes.set(runtime.threadId, runtime);
        this.eventRouter.register(runtime);
        turnRecord.runtime=runtime;
        if(this.isVisibleIdeaArchitectScope(turnScope))this.activeThreadId = runtime.threadId;
        await this.registry.register(runtime.projectPath, runtime.threadId, {makeActive: this.isVisibleIdeaArchitectScope(turnScope),owner:{kind:"idea-architect",ownerId:String(turnScope.workspaceId||""),workspaceId:String(turnScope.workspaceId||""),stage:String(turnScope.stage||""),technicalWorkspaceId:turnScope.technicalWorkspaceId||undefined}});
        this.updateIdeaArchitectScopeRecord(turnScope,{threadId:runtime.threadId});
        if (typeof options.onThreadCreated === "function") await options.onThreadCreated(runtime.threadId);
      } else {
        if(options.nativePhaseOwner)await this.claimIdeaArchitectPhaseThread({projectRoot,threadId:runtime.threadId,nativePhaseOwner:options.nativePhaseOwner,validateBinding:options.validateNativePhaseBinding});
        if(options.nativePhaseOwner&&options.previousPhaseCheckpoint)await this.confirmIdeaArchitectPhaseStopped({projectRoot,nativePhaseOwner:options.nativePhaseOwner,checkpoint:options.previousPhaseCheckpoint,validateReceipt:options.validateNativePhaseBinding,stop:false});
        const resumeOptions = {cwd: policy.cwd, dynamicTools: IDEA_MATERIAL_TOOLS, config: {...ISOLATED_PROJECT_CONFIG, "agents.enabled": false}};
        if (bootstrapRequired) resumeOptions.developerInstructions = developerInstructions;
        await observeModel(()=>this.historyService.resume(runtime.threadId, resumeOptions));
      }
      throwIfCancelled();
      if (bootstrapRequired && typeof options.onInstructionApplied === "function") await options.onInstructionApplied({hash: staticInstructionHash});
      if(options.nativePhaseOwner)await this.claimIdeaArchitectPhaseThread({projectRoot,threadId:runtime.threadId,nativePhaseOwner:options.nativePhaseOwner,validateBinding:options.validateNativePhaseBinding});
      if (runtime.status === "running") return this.publish();
      if (typeof options.readMaterial === "function") {
        if (!this.ideaMaterialReaders) this.ideaMaterialReaders = new Map();
        this.ideaMaterialReaders.set(runtime.threadId, options.readMaterial);
      }
      if (typeof options.openArchive === "function") {
        if (!this.ideaArchiveOpeners) this.ideaArchiveOpeners = new Map();
        this.ideaArchiveOpeners.set(runtime.threadId, options.openArchive);
      }
      // A previous failed turn must not keep its stale error banner on the next
      // Idea Architect request. The new turn owns the new result.
      this.clearRuntimeError(runtime);
      const turnAttachments = preparedAttachments || await this.attachmentService.prepareForTurn({threadId: runtime.threadId,owner:attachmentOwner});
      const turnContext = String(options.turnContext || "").trim();
      const materialIndex = ideaMaterialIndexText(materialRecords);
      await this.ensureUserRulesDelivery(runtime.threadId,rulesSnapshot,{started:!activeBefore?.threadId});
      const request = buildTurnRequest({
        threadId: runtime.threadId,
        text: [turnContext ? `Canvas Idea Architect turn context:\n${turnContext}` : "", materialIndex, text].filter(Boolean).join("\n\n"),
        model,
        effort,
        summary: "none",
        policy,
        attachments: turnAttachments,
        outputSchema: options.outputSchema || null,
        // Native phase roles can change inside the same retained conversation.
        // Bind this turn to its current owner contract as well as bootstrapping
        // the thread; a prior startup/transform contract must not win on resume.
        developerInstructions:options.nativePhaseOwner?developerInstructions:null
      });
      if (process.env.VSC_IA_DIAGNOSTICS === "1") console.log(`[IdeaArchitect] turn-dispatch ${JSON.stringify({thread_id: runtime.threadId, requested_cwd: request.cwd || null, sandbox: request.sandboxPolicy?.type || null, writable_roots: request.sandboxPolicy?.writableRoots || []})}`);
      if (process.env.VSC_IA_DIAGNOSTICS === "1") console.log(`[IdeaArchitect] prompt-dispatch ${JSON.stringify({thread_id: runtime.threadId, bootstrap_applied: bootstrapRequired, static_instruction_hash: staticInstructionHash, static_instruction_chars: developerInstructions.length, turn_context_chars: turnContext.length, turn_start_contains_static_instructions: Boolean(request.collaborationMode?.settings?.developer_instructions)})}`);
      const messageAttachments = preparedAttachments
        ? preparedAttachments.map(({id,name,kind,size}) => ({id,name,kind,size}))
        : this.attachmentService.list(attachmentOwner);
      if (!options.hideUserMessage) this.addMessage(runtime, "user", String(options.displayText || text), {attachments:messageAttachments, ideaArchitect: true, stage: options.stage || null, ...(options.messageId ? {id:String(options.messageId)} : {}), ...(options.replyTo ? {replyTo:normalizeReplyTo(options.replyTo)} : {})});
      if (!preparedAttachments) { this.attachmentService.clear(attachmentOwner); attachmentsCleared = true; }
      runtime.codeStats = {files: 0, additions: 0, deletions: 0};
      const deferredDetails = options.deferVisibility ? {deferred:true,foundationLaunchId:options.foundationLaunchId || null} : {};
      const assistant = this.addMessage(runtime, "assistant", "", {streaming: true, ideaArchitect: true, stage: options.stage || null, ...deferredDetails});
      const stream = new MessageStreamService({...this.modelDispatchPersistence(runtime),beforeStart:request=>this.validateModelDispatch(runtime,request),rpc: this.connectionService.getRpc(), timeoutMs: this.config.taskTurnTimeoutMs || this.config.turnTimeoutMs,
        beforeInterrupt:options.nativePhaseOwner?checkpoint=>this.confirmIdeaArchitectPhaseStopped({projectRoot,nativePhaseOwner:options.nativePhaseOwner,checkpoint,validateReceipt:options.validateNativePhaseBinding}):null});
      const streamMessages = this.bindStreamMessages(runtime, stream, assistant, {ideaArchitect: true, stage: options.stage || null, ...deferredDetails});
      this.bindWorkJournal(stream,options.workJournalOwner,runtime.threadId);
      this.clearTurnReconciliation(runtime);
      runtime.approvalHint=false;
      runtime.stream = stream;
      runtime.status = "running";
      turnRecord.runtime=runtime;turnRecord.status="running";
      this.publish();
      pendingCapability = this.registerPendingTurnCapability({threadId:runtime.threadId,mode:"idea-architect",dynamicTools:IDEA_MATERIAL_TOOLS,projectRoot});
      throwIfCancelled();
      const started = await observeModel(()=>stream.start(request));
      started.completion.catch(()=>{});
      capabilityTurnId = started.turnId;
      runtime.activeTurnId = started.turnId;
      this.registerTurnCapability({turnId:started.turnId,threadId:runtime.threadId,mode:"idea-architect",dynamicTools:IDEA_MATERIAL_TOOLS,projectRoot});
      this.releasePendingTurnCapability(runtime.threadId,pendingCapability);
      this.eventRouter.bindTurn(runtime.threadId, started.turnId);
      if(typeof options.onStarted==='function')await options.onStarted({threadId:runtime.threadId,turnId:started.turnId});
      abortStream = () => stream.interrupt().catch(error => stream.cancel(error));
      if (options.signal?.aborted) abortStream();
      else options.signal?.addEventListener("abort", abortStream, {once:true});
      const response = await observeModel(()=>started.completion);
      // Preserve this exact completed native response before process proof or
      // broker release can fail. It is unpublished; the owner must still prove
      // quiescence before committing documents or resuming the parent.
      if(options.nativePhaseOwner&&typeof options.onNativeResult==='function'){await options.validateNativePhaseBinding({threadId:runtime.threadId,turnId:started.turnId});await options.onNativeResult({threadId:runtime.threadId,turnId:started.turnId,response,modelId:model.id,reasoningEffort:effort,usage:stream.lastUsage||null,contextCompacted:stream.contextCompacted===true});}
      if(options.nativePhaseOwner)await observeModel(()=>this.confirmIdeaArchitectPhaseStopped({projectRoot,nativePhaseOwner:options.nativePhaseOwner,checkpoint:{threadId:runtime.threadId,turnId:started.turnId},validateReceipt:options.validateNativePhaseBinding,expectedStatus:'completed'}));
      streamMessages.finalize(response);
      runtime.status = "idle";
      runtime.activeTurnId = null;
      runtime.stream = null;
      this.clearTurnReconciliation(runtime);
      turnRecord.status="completed";
      if(runtime.threadId!==this.activeThreadId)runtime.hasUnreadUpdates=true;
      return {...this.publish(), ideaArchitectTurn: {threadId: runtime.threadId, turnId: started.turnId, response, activities: stream.activities.map(item => ({...item})), modelId: model.id, reasoningEffort: effort, usage: stream.lastUsage || null, contextCompacted:stream.contextCompacted===true, instructionBootstrapApplied: bootstrapRequired, staticInstructionChars: developerInstructions.length, turnContextChars: turnContext.length, materialAttachmentCount: preparedAttachments?.length || attachmentRecovery.length}};
    } catch (error) {
      if(options.nativePhaseOwner&&runtime?.activeTurnId)try{await this.confirmIdeaArchitectPhaseStopped({projectRoot:turnScope.projectPath,nativePhaseOwner:options.nativePhaseOwner,checkpoint:{threadId:runtime.threadId,turnId:runtime.activeTurnId},validateReceipt:options.validateNativePhaseBinding});}catch(proofError){Object.assign(error,{nativeEffectUnknown:true,nativeThreadId:runtime.threadId,nativeTurnId:runtime.activeTurnId});}
      if (runtime?.stream) runtime.stream.cancel(error);
      if (attachmentsCleared && attachmentRecovery.length) await this.attachmentService.restoreOwner(attachmentOwner, attachmentRecovery).catch(() => {});
      let failed=runtime||activeBefore;
      if(!failed&&phaseScope){failed=draft();failed.projectPath=turnScope.projectPath;failed.workingRoot=turnScope.projectPath;}
      const result=this.failRuntime(failed||this.draft,error);
      return phaseScope?{...result,phase:'error',error:failed?.error||{code:error.code||'IDEA_PHASE_FAILED',userMessage:error.userMessage||error.message}}:result;
    } finally {
      if (abortStream) options.signal?.removeEventListener("abort", abortStream);
      this.releaseTurnCapability(capabilityTurnId);
      this.releasePendingTurnCapability(pendingCapability?.threadId, pendingCapability);
      if(this.ideaArchitectTurns.get(scopeIdentity)===turnRecord)this.ideaArchitectTurns.delete(scopeIdentity);
    }
  }
  async commitDeferredIdeaArchitectTurn(threadId, foundationLaunchId, scope = {}) {
    const runtime = this.runtimes.get(threadId);
    if (!runtime) throw new Error("Стартовый Idea Architect thread недоступен после commit.");
    if(foundationLaunchId&&scope.stage==="IDEA"&&scope.workspaceId&&typeof this.registry?.claimThreadOwner==="function"){
      await this.registry.claimThreadOwner(runtime.projectPath,threadId,{kind:"idea-architect",ownerId:String(scope.workspaceId),workspaceId:String(scope.workspaceId),stage:"IDEA"},{allowFoundationTransition:true});
    }
    runtime.messages = runtime.messages.map(message => message.deferred && (!foundationLaunchId || message.foundationLaunchId === foundationLaunchId)
      ? {...message,deferred:false}
      : message);
    const matchingVisible=this.ideaArchitectScope&&(!scope.workspaceId||this.ideaArchitectScope.workspaceId===scope.workspaceId);
    const matchingDetached=[...(this.detachedIdeaArchitectScopes?.values?.()||[])].find(item=>(!scope.workspaceId||item.workspaceId===scope.workspaceId)&&(!scope.stage||item.stage===scope.stage));
    if(matchingVisible){this.ideaArchitectScope={...this.ideaArchitectScope,...scope,threadId,locked:false,foundation:false};this.activeThreadId=threadId;}
    else if(matchingDetached){this.updateIdeaArchitectScopeRecord(matchingDetached,{...scope,threadId,locked:false,foundation:false});runtime.hasUnreadUpdates=true;}
    return this.publish();
  }
  async discardIdeaArchitectThread(threadId) {
    const runtime = this.runtimes.get(threadId);
    const projectPath = runtime?.projectPath || this.projectContextService.getContext().currentProjectDirectory || null;
    let deletionError = null;
    try { await this.historyService.delete(threadId); } catch (error) { deletionError = error; }
    await this.registry.remove(projectPath,threadId).catch(() => {});
    this.eventRouter.remove(threadId);
    this.ideaMaterialReaders?.delete(threadId);
    this.ideaArchiveOpeners?.delete(threadId);
    this.runtimes.delete(threadId);
    if (this.activeThreadId === threadId) {
      this.activeThreadId = null;
      this.draft = draft();
      this.draft.projectPath = projectPath;
    }
    if (this.ideaArchitectScope) this.ideaArchitectScope = {...this.ideaArchitectScope,threadId:null,locked:true,foundation:true};
    for(const detached of this.detachedIdeaArchitectScopes?.values?.()||[])if(detached.threadId===threadId)this.updateIdeaArchitectScopeRecord(detached,{threadId:null,locked:true,foundation:true});
    this.publish();
    if (deletionError) throw deletionError;
    return true;
  }
  async stopActiveTurn(conversationTarget = null) {
    if(conversationTarget)this.assertConversationTarget(conversationTarget);
    const runtime = this.active(), stream = runtime?.stream;
    if (!stream?.active) return this.publish();
    if (runtime.stopRequestPromise) return runtime.stopRequestPromise;
    const turnId = runtime.activeTurnId || stream.active.turnId;
    runtime.stopRequested = true;
    runtime.stopRequestedAt = new Date().toISOString();
    const queuePersistence = this.ideaArchitectScope ? this.pauseIdeaArchitectQueue(this.ideaArchitectScope,"stopped") : this.pauseOrdinaryQueue(runtime.threadId, "stopped");
    this.publish();
    if (runtime.operationId && this.operationService && runtime.projectPath) {
      this.operationService.event(runtime.projectPath,runtime.operationId,{type:"stop-requested",sourceEventId:`stop:${runtime.operationId}:${Date.now()}`}).catch(()=>null);
    }
    let operation;
    operation = Promise.resolve().then(async () => {
      try {
        await stream.interrupt();
        await queuePersistence;
        this.scheduleStopReconciliation(runtime, stream, turnId);
        return this.publish();
      } catch (error) {
        this.clearStopRequest(runtime);
        await this.loseObservedConfirmation(runtime,error);
        return this.failRuntime(runtime, error);
      } finally {
        if (runtime.stopRequestPromise === operation) runtime.stopRequestPromise = null;
      }
    });
    runtime.stopRequestPromise = operation;
    return operation;
  }
  async addAttachments(paths,{expectedComposer}={}){
    const target=this.captureComposerMaterialOwner(expectedComposer),binding=this.attachmentService.binding(),beforeCommit=()=>this.captureComposerMaterialOwner(target);
    try{await this.attachmentService.stageFiles(paths,{...binding,queueOwner:target.queueOwner,beforeCommit,...(target.ideaScope?{deliveryMode:'live_reference'}:{})});beforeCommit();return this.publish();}
    catch(error){if(error.code==='COMPOSER_OWNER_CHANGED')throw error;beforeCommit();return this.reportError(error);}
  }
  async addClipboardImage(dataUrl,{expectedComposer}={}){
    const target=this.captureComposerMaterialOwner(expectedComposer),binding=this.attachmentService.binding(),beforeCommit=()=>this.captureComposerMaterialOwner(target);
    try{await this.attachmentService.stageClipboardImage(dataUrl,{...binding,queueOwner:target.queueOwner,beforeCommit});beforeCommit();return this.publish();}
    catch(error){if(error.code==='COMPOSER_OWNER_CHANGED')throw error;beforeCommit();return this.reportError(error);}
  }
  async removeAttachment(id,{expectedComposer}={}) { const target=this.captureComposerMaterialOwner(expectedComposer);await this.assertMaterialMutationAllowed();this.captureComposerMaterialOwner(target);this.attachmentService.remove(id); return this.publish(); }
  async clearAttachments({expectedComposer}={}) { const target=this.captureComposerMaterialOwner(expectedComposer);await this.assertMaterialMutationAllowed();this.captureComposerMaterialOwner(target);this.attachmentService.clear(target.queueOwner); return this.publish(); }
  async clearDraftAttachments() { this.attachmentService.clear(null); return this.publish(); }
  attachmentInputsForIntentClassification(projectRoot) {
    return this.attachmentService.intentInputs(projectRoot);
  }
  takeAttachmentsForManagedTask() {
    const attachments = this.attachmentService.takeForTask();
    this.publish();
    return attachments;
  }
  async renameActive(title) { const runtime = this.active(); if (!runtime.threadId) return this.reportError(userError("draft_chat", "Сначала отправьте первое сообщение в новом чате.", "Draft has no thread id.")); try { runtime.title = await this.historyService.setName(runtime.threadId, title); return this.publish(); } catch (error) { return this.reportError(error); } }
  async archiveActive() { const runtime = this.active(); if (!runtime.threadId) return this.createNewChatDraft(); try { await this.historyService.archive(runtime.threadId); await this.registry.clearActive(runtime.projectPath, runtime.threadId); this.clearOrdinaryQueue(runtime.threadId); this.runtimes.delete(runtime.threadId); this.eventRouter.remove(runtime.threadId); return this.createNewChatDraft("Чат архивирован."); } catch (error) { return this.reportError(error); } }
  async unarchiveThread(id) { try { await this.historyService.unarchive(id); return this.loadHistory({archived: true}); } catch (error) { return this.reportError(error); } }
  async deleteActive() { const runtime = this.active(); if (!runtime.threadId) return this.createNewChatDraft(); try { if(await this.requestThreadDeletionStop(runtime))return this.publish(); return this.finalizeThreadDeletion(runtime.threadId); } catch (error) { return this.reportError(error); } }
  async decideApproval(id, decision) { try { await this.approvalService.decide(id, decision); return this.publish(); } catch (error) { return this.reportError(error); } }
  clearRuntimeError(runtime) { if (!runtime) return; runtime.error = null; if (runtime.status === "error" && !runtime.stream?.active) runtime.status = "idle"; }
  clearRuntimeErrorCode(runtime, code) { if (!runtime || runtime.stream?.active || runtime.error?.code !== code) return false; this.clearRuntimeError(runtime); return true; }
  clearAuthenticationErrors() { let cleared = this.clearRuntimeErrorCode(this.draft, "authentication_required"); this.runtimes.forEach(runtime => { cleared = this.clearRuntimeErrorCode(runtime, "authentication_required") || cleared; }); return cleared; }
  reportError(error) { return this.failRuntime(this.active(), error); }
  failRuntime(runtime, error) {
    const normalized = toCodexError(error);
    const wasActive = Boolean(runtime && (runtime.status === "running" || runtime.stream?.active));
    const failure = runtime ? {threadId:runtime.threadId || null,turnId:runtime.activeTurnId || runtime.stream?.active?.turnId || null,modelId:runtime.activeModelId || null,reasoningEffort:runtime.activeReasoningEffort || null} : null;
    if (runtime?.stream) runtime.stream.cancel(normalized);
    if (runtime) {
      runtime.status = "error";
      runtime.error = {code: normalized.code, userMessage: normalized.userMessage, technicalMessage: normalized.technicalMessage, recoverable: normalized.recoverable,...(normalized.presentation?{presentation:normalized.presentation}:{})};
      runtime.stream = null;
      runtime.activeTurnId = null;
      runtime.serverThreadStatus = {type:"idle", activeFlags:[]};
      runtime.approvalHint = false;
      runtime.activeModelId = null;
      runtime.activeReasoningEffort = null;
      this.clearTurnReconciliation(runtime);
      this.clearStopRequest(runtime);
      for (const streaming of runtime.messages?.filter(item => item.streaming) || []) this.replaceMessage(runtime, streaming.id, {streaming:false, stopped:false, failed:true});
      this.approvalService?.discardTurn?.(runtime.threadId,failure?.turnId);
    }
    if (wasActive) this.logEvent({level:"error",category:"codex",action:"turn-failed",message:normalized.userMessage,projectRoot:runtime?.projectPath || null,data:{...failure,code:normalized.code,technicalMessage:normalized.technicalMessage,recoverable:normalized.recoverable}});
    if(runtime?.threadId)this.pauseOrdinaryQueue(runtime.threadId,"error");
    const result=this.publish();
    return normalized.nativeEffectUnknown===true?{...result,executionConfirmation:{state:"unconfirmed",threadId:normalized.nativeThreadId||failure?.threadId||null,turnId:normalized.nativeTurnId||failure?.turnId||null,reasonCode:normalized.code}}:result;
  }
  async renameThread(threadId, title) {
    if (!threadId) return this.reportError(userError("thread_not_found", "Чат не найден.", "Thread id is missing."));
    try {
      const name = await this.historyService.setName(threadId, title);
      const runtime = this.runtimes.get(threadId);
      if (runtime) runtime.title = name;
      this.history.threads = this.history.threads.map(thread => thread.id === threadId ? {...thread, name} : thread);
      return this.publish();
    } catch (error) { return this.reportError(error); }
  }
  async archiveThread(threadId) {
    if (!threadId) return this.reportError(userError("thread_not_found", "Чат не найден.", "Thread id is missing."));
    if (threadId === this.activeThreadId) {
      const next = await this.archiveActive();
      if (next?.phase === "error") return next;
      this.history.threads = this.history.threads.filter(thread => thread.id !== threadId);
      return this.publish();
    }
    try {
      await this.historyService.archive(threadId);
      this.clearOrdinaryQueue(threadId);
      this.runtimes.delete(threadId);
      this.eventRouter.remove(threadId);
      this.history.threads = this.history.threads.filter(thread => thread.id !== threadId);
      return this.publish();
    } catch (error) { return this.reportError(error); }
  }
  async deleteThread(threadId) {
    if (!threadId) return this.reportError(userError("thread_not_found", "Чат не найден.", "Thread id is missing."));
    if (threadId === this.activeThreadId) {
      const next = await this.deleteActive();
      if (next?.phase === "error") return next;
      this.history.threads = this.history.threads.filter(thread => thread.id !== threadId);
      return this.publish();
    }
    const runtime = this.runtimes.get(threadId);
    if(runtime&&await this.requestThreadDeletionStop(runtime))return this.publish();
    try {
      if(runtime)return this.finalizeThreadDeletion(threadId);
      const projectRoot=this.projectContextService.getContext().currentProjectDirectory||null;
      const operation=projectRoot?await this.operationService?.latestConversationRecord(projectRoot,threadId).catch(()=>null):null;
      if(operation?.result==="none"){
        await this.operationService.requestStop(projectRoot,operation.operationId,{deleting:true});
        return this.publish();
      }
      return this.finalizeThreadDeletion(threadId,projectRoot);
    } catch (error) { return this.reportError(error); }
  }
  async handleAccountGenerationChange(generation) {
    const active=this.active(),projectPath=this.projectContextService.getContext().currentProjectDirectory||null,activeThreadId=active?.threadId||null,visibleIdeaScope=this.ideaArchitectScope?{...this.ideaArchitectScope}:null;
    await this.reconcileConversationOwners(projectPath).catch(()=>{});
    const activeOwner=activeThreadId?await Promise.resolve(this.registry?.threadOwner?.(projectPath,activeThreadId)).catch(()=>null):null;
    const pending=normalizeImplementationContext(await this.registry?.pendingImplementationContext?.(projectPath));
    this.approvalService?.discardAll?.();
    if(visibleIdeaScope&&activeThreadId&&active){
      const notice={id:`account-generation-${generation}`,role:"system",text:"Аккаунт Codex переключён. Продолжение использует тот же чат.",createdAt:new Date().toISOString()};
      active.messages=this.mergeIdeaArchitectMessages(active.messages,[notice]);
      try{await this.persistThreadSnapshot(active);}catch(error){this.logEvent({level:"error",category:"codex",action:"idea-account-generation-snapshot-failed",message:"Не удалось сохранить историю проработки перед сменой аккаунта.",projectRoot:projectPath,data:{threadId:activeThreadId,technicalMessage:String(error?.message||error)}});}
    }
    try{const changed=await this.ideaArchitectGenerationChangeHandler?.({generation,projectPath,threadId:activeThreadId,scope:visibleIdeaScope});if(visibleIdeaScope&&changed?.previousThreadIds)visibleIdeaScope.previousThreadIds=changed.previousThreadIds;}
    catch(error){this.logEvent({level:"error",category:"codex",action:"idea-account-generation-boundary-failed",message:"Не удалось записать границу аккаунта для проработки идеи.",projectRoot:projectPath,data:{threadId:activeThreadId,technicalMessage:String(error?.message||error)}});}
    for(const runtime of this.runtimes.values()){runtime.status="idle";runtime.activeTurnId=null;runtime.stream=null;runtime.error=null;this.eventRouter.remove(runtime.threadId);}
    this.turnCapabilities.clear();this.pendingTurnCapabilities.clear();this.managedThreads.clear();this.validatedInstructionThreads.clear();
    this.runtimes.clear();this.activeThreadId=null;this.draft=draft();this.draft.projectPath=projectPath;this.draft.messages=[...(active?.messages||[])];
    if (pending && activeThreadId && !active?.implementationContext) await this.registry?.setPendingImplementationContext?.(projectPath,null).catch(()=>{});
    if(visibleIdeaScope){
      this.ideaArchitectScope={...visibleIdeaScope,threadId:activeThreadId||visibleIdeaScope.threadId,contextRecoveryRequired:false,accountGeneration:Number(generation)||0,historyMessages:[...(active?.messages||[])]};
      this.draft.threadId=this.ideaArchitectScope.threadId;
      this.activeThreadId=this.ideaArchitectScope.threadId;
      this.draft.title=active?.title||"Проработка идеи";
      this.restoreNotice=null;
      return this.publish();
    }
    if (activeThreadId&&activeOwner?.kind==="ordinary") {
      try { await this.registry?.setActive?.(projectPath,activeThreadId); return await this.openThread(activeThreadId,{resume:false}); }
      catch(error) {this.activeThreadId=activeThreadId;this.retainedActiveRuntime=active;this.restoreNotice={threadId:activeThreadId,code:error.code||"connection_closed",userMessage:"Не удалось подключить прежний чат. Его привязка сохранена.",technicalMessage:String(error.message),recoverable:true};}
    }
    return this.publish();
  }
  async dispose() {
    const closingError = userError("application_closing", "Приложение закрывается.", "Cancelled while shutting down.");
    const activeStreams = [...this.runtimes.values()].map(runtime => runtime?.stream).filter(stream => stream?.active);
    await Promise.allSettled(activeStreams.map(async stream => {
      try { await stream.interrupt(); }
      finally { stream.cancel(closingError); }
    }));
    const queueProjects = new Map();
    for (const control of this.ordinaryQueues?.values?.() || []) queueProjects.set(this.queueProjectKey(control.projectPath), control.projectPath || null);
    await Promise.allSettled([...queueProjects.values()].map(projectPath => this.persistOrdinaryQueues(projectPath)));
    await this.attachmentService.cleanup();
  }
}
module.exports = {CodexChatService, assertInstructionSource, attachImplementationPackageToFirstUserMessage, implementationPackageForMessage, isUsageLimitError, startWithInstructionSource, implementationContextInitialPrompt, implementationContextInstructions, instructionSourcePaths, managedPermissionPolicy, managedProjectProfileMode, mergeDocumentReferences, normalizeImplementationContext, ordinaryHandoffAttachment, ordinaryHandoffFingerprint, ordinaryTurnAccessMode, parseIdeaArchitectControlOutput, parseOrdinaryRoutingOutput, parseStepCheckOutput, presentChatMessage, presentChatMessages, publicImplementationContext, resolveOrdinaryRoutingDecision, resolveStatusOnlyOutput, resolveStepCheckResult, resumeWithInstructionSource, routingToolsForState, runtimeBlocksDispatch, runtimeHasActiveWork, sanitizeIdeaArchitectText, stepCheckVisibleText, usesStructuredStepCheck};
Object.assign(module.exports,{ORDINARY_TURN_INSTRUCTIONS,assertPermissionProfile});
