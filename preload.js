const electron = require("electron");
const {contextBridge} = electron;
const nativeIpcRenderer = electron.ipcRenderer;
let projectBinding = null;
const nativeProjectSessions = new Map();
const codeMapTreeReads = new Set();
async function projectSessionInvoke(channel,sessionId,...args){
  const binding=nativeProjectSessions.get(sessionId);
  if(!binding){if(!["project-center:read-chat-material","project-center:get-chat-transfer-receipt"].includes(channel)&&!MUTATING_PATTERN.test(channel))return projectInvoke(channel,sessionId,...args);throw Object.assign(new Error("Native project session binding is unavailable."),{code:"PROJECT_BINDING_REQUIRED"});}
  return invokeProjectBound(binding,channel,sessionId,...args);
}
let projectSelectionSequence = 0;
let rendererCommandSequence = 0;

async function contentInvoke(channel, request, binding) {
  if(channel!=="project-content:read"&&(!binding?.projectId||!Number.isInteger(binding.contextEpoch)))throw Object.assign(new Error("Content writes and controls require their captured project binding."),{code:"PROJECT_BINDING_REQUIRED"});
  const value = {...request, commandId: request?.commandId || rendererCommandId()};
  return binding ? invokeProjectBound(binding, channel, value) : projectInvoke(channel, value);
}


const PROJECT_PREFIXES = ["ai-safety:","canvas-trash:","capsule-documents:","capsules:","code-map:","codex:","control-center:","documents:","experimental-testing:","git:","idea-architect:","idea-exchange:","implementation-map:v1:","implementation-map:v2:","implementation-projection:v1:","materials:","project-autotests:","project-center:","project-checks:","project-cleanup:","project-logging:","recovery:","tasks:","workflow:","ui-design:","project:","file:","files:"];
const GLOBAL_CHANNELS = new Set(["codex:get-status","codex:test-connection","codex:start-login","codex:stop","codex:load-models","codex:update-settings","tasks:open-center","tasks:choose-project","tasks:connect-project","project:open","project:current","project:create","ui-design:close-working-preview"]);
const EXECUTION_CHANNELS = new Set(["codex:send-chat-message","codex:queue-chat-message","codex:release-queued-message","codex:send-managed-message","workflow:start","workflow:continue","workflow:reanalyze","workflow:task-action","project-autotests:run","project-autotests:control","project-autotests:advisor-message","project-center:send-message","project-center:command","project-checks:command","project-cleanup:command","project-logging:start","project-logging:control","project-logging:advisor-message","experimental-testing:execute","idea-architect:send","idea-architect:check-stage","idea-architect:create-technical","idea-architect:create-plan","idea-architect:continue-plan","idea-architect:continue-phase-operation","code-map:description-job-start"]);
for(const channel of ["project-cleanup:create","project-logging:remove","project-logging:repair-bindings","project-logging:reconcile","idea-architect:launch-foundation","idea-architect:restart-phase-operation"])EXECUTION_CHANNELS.add(channel);
const MUTATING_PATTERN = /(?:save|set-|update|patch|delete|remove|create|add|write|move|restore|start|continue|send|command|archive|interrupt|reanalyze|collect|configure|approve|resolve)/;
PROJECT_PREFIXES.push("project-content:");
EXECUTION_CHANNELS.add("project-content:command");

function rendererCommandId() {
  rendererCommandSequence += 1;
  const randomPart = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return `renderer-${randomPart}-${rendererCommandSequence.toString(36)}`;
}

function rememberProjectBinding(result) {
  if (result?.projectId && Number.isInteger(result?.contextEpoch)) projectBinding = {projectId:String(result.projectId),contextEpoch:result.contextEpoch,accountGeneration:Number(result.accountGeneration)||0};
  return result;
}
function rememberAccountGeneration(value) {
  const newGeneration = Number(value?.generation ?? value?.accountGeneration);
  if (Number.isInteger(newGeneration) && newGeneration >= 0){if(projectBinding)projectBinding = {...projectBinding, accountGeneration:newGeneration};for(const [id,binding]of nativeProjectSessions)nativeProjectSessions.set(id,{...binding,accountGeneration:newGeneration});}
  return value;
}
nativeIpcRenderer.on("account-generation:changed", (_event,value) => rememberAccountGeneration(value));
function projectChannel(channel) { return !GLOBAL_CHANNELS.has(channel) && PROJECT_PREFIXES.some(prefix => channel.startsWith(prefix)); }
function executionTarget(channel,args,commandId,binding=projectBinding) {
  if(channel.startsWith("project-content:")) {
    const value=args[0]||{};
    return {ownerType:"project-content",ownerId:String(channel==="project-content:command"?commandId:value.operationId||`content-task:${binding.projectId}:${value.taskId||commandId}`),...(value.taskId?{taskId:String(value.taskId)}:{}),operationId:String(value.operationId||commandId)};
  }
  if (!EXECUTION_CHANNELS.has(channel)) return undefined;
  const value=args.find(item=>item&&typeof item==="object"&&!Array.isArray(item))||{};
  if(channel.startsWith("idea-architect:")){const workspaceId=value.workspaceId||value.ideaId||null,operationId=value.operationId||value.phaseOperationId||null;return {ownerType:"idea-architect",ownerId:String(workspaceId||operationId||value.commandId||`ia:${binding.projectId}`),...(workspaceId?{workspaceId:String(workspaceId)}:{}),...(operationId?{operationId:String(operationId)}:{})};}
  if(channel.startsWith("project-checks:")){
    if(channel==="project-checks:command"&&["copy-checker","import-checker"].includes(value.type))return {ownerType:"auxiliary",ownerId:`check-catalog:${binding.projectId}`,operationId:String(value.commandId||commandId)};
    const sessionId=value.sessionId||null,operationId=value.operationId||null;return {ownerType:"project-check",ownerId:String(sessionId||operationId||value.commandId||`check:${binding.projectId}`),...(sessionId?{sessionId:String(sessionId)}:{}),...(operationId?{operationId:String(operationId)}:{})};
  }
  if(channel.startsWith("experimental-testing:")){const taskId=value.taskId||null,operationId=value.operationId||value.commandId||commandId;return {ownerType:"experimental-testing",ownerId:String(taskId||operationId||`testing:${binding.projectId}`),...(taskId?{taskId:String(taskId)}:{}),operationId:String(operationId)};}
  if(channel.startsWith("project-cleanup:")){const sessionId=value.sessionId||null,operationId=value.operationId||value.commandId||commandId;return {ownerType:"project-cleanup",ownerId:String(sessionId||operationId||`cleanup:${binding.projectId}`),...(sessionId?{sessionId:String(sessionId)}:{}),operationId:String(operationId)};}
  if(channel.startsWith("project-logging:")){const operationId=value.operationId||value.setId||value.commandId||commandId;return {ownerType:"project-logging",ownerId:String(operationId),operationId:String(operationId)};}
  if(channel.startsWith("project-autotests:")){const runId=value.runId||null,operationId=value.operationId||value.commandId||commandId;return {ownerType:"project-autotests",ownerId:String(runId||operationId),...(runId?{runId:String(runId)}:{}),operationId:String(operationId)};}
  if(channel==="project-center:send-message"){const id=String(args[1]||`workflow:${binding.projectId}`);return {ownerType:"project-workflow",ownerId:id,workItemId:id};}
  if(channel==="project-center:command"){const id=String(value.projectTaskId||value.taskId||`workflow:${binding.projectId}`);return {ownerType:"project-workflow",ownerId:id,workItemId:id};}
  if(channel.startsWith("workflow:")){const id=String(value.taskId||args[0]||`workflow:${binding.projectId}`);return {ownerType:"project-workflow",ownerId:id,workItemId:id};}
  if(channel==="codex:send-managed-message"){const id=String(value.taskId||value.messageId||`memory:${binding.projectId}`);return {ownerType:"smart-memory",ownerId:id,taskId:id,...(value.runId?{runId:String(value.runId)}:{})};}
  if(channel.startsWith("codex:")){const threadId=value.threadId||value.conversationTarget?.threadId||null;return {ownerType:"ordinary-chat",ownerId:String(threadId||value.messageId||value.clientRequestId||commandId),...(threadId?{threadId:String(threadId)}:{})};}
  const operationId=value.operationId||null,jobId=value.jobId||null;return {ownerType:"auxiliary",ownerId:String(jobId||operationId||value.commandId||`${channel}:${binding.projectId}`),...(jobId?{jobId:String(jobId)}:{}),...(operationId?{operationId:String(operationId)}:{})};
}
function projectCheckClaims(request={}){
  const type=String(request.type||"");
  const write=new Set(["apply-quick-mutations","rollback-quick-pass","run-campaign-step"]);
  if(write.has(type)||(type==="restore-baseline"&&request.confirmed===true)||(type==="cancel-session"&&request.confirmed===true))return [{domain:"source",namespace:"project-baseline",mode:"write",confidence:"exact"}];
  if(type==="prepare-campaign"||type==="restore-baseline"||type==="cancel-session")return [{domain:"source",namespace:"project-baseline",mode:"read",confidence:"exact"}];
  return [];
}
async function projectInvoke(channel,...args) {
  if(!projectChannel(channel))return nativeIpcRenderer.invoke(channel,...args);
  if(!projectBinding)await nativeIpcRenderer.invoke("project:current").then(rememberProjectBinding);
  return invokeProjectBound(projectBinding,channel,...args);
}
async function invokeProjectBound(binding,channel,...args){
  if(!binding?.projectId||!Number.isInteger(binding.contextEpoch)){const error=new Error(`Project binding is required for ${channel}.`);error.code="PROJECT_BINDING_REQUIRED";throw error;}
  binding={...binding};
  const execution=EXECUTION_CHANNELS.has(channel),mutating=MUTATING_PATTERN.test(channel)&&!execution&&channel!=="project-center:startup-ready",first=args.find(item=>item&&typeof item==="object"&&!Array.isArray(item))||{};
  const commandId=String(first.commandId||rendererCommandId());
  const expected={};
  if(first.expectedWorkspaceRevision!==undefined)expected.workspaceRevision=Number(first.expectedWorkspaceRevision);
  if(first.baseRevision!==undefined)expected.canvasRevision=Number(first.baseRevision);
  if(first.expectedTaskRevision!==undefined)expected.taskRevision=Number(first.expectedTaskRevision);
  if(first.expectedRunRevision!==undefined)expected.runRevision=Number(first.expectedRunRevision);
  const claims=channel==="experimental-testing:execute"?(first.type==="prepare"?[{domain:"source",namespace:"project-baseline",mode:"read",confidence:"exact"},{domain:"testing",namespace:"project-baseline",mode:"write",confidence:"exact"}]:first.type==="prepare-promotion"?[{domain:"source",namespace:"project-baseline",mode:"read",confidence:"exact"},{domain:"testing",namespace:"project-baseline",mode:"read",confidence:"exact"}]:["confirm-promotion","revert-promotion","recover-files"].includes(first.type)?[{domain:"source",namespace:"project-baseline",mode:"write",confidence:"exact"},{domain:"testing",namespace:"project-baseline",mode:"read",confidence:"exact"}]:[{domain:"testing",namespace:"project-baseline",mode:["send-message","start-analysis"].includes(first.type)?"read":"write",confidence:"exact"}]):channel==="project-checks:command"?projectCheckClaims(first):channel==="project-cleanup:command"?[]:channel==="project-logging:update-profile"?[{domain:"logging",namespace:"project-baseline",mode:"write",confidence:"exact"}]:channel==="project-logging:remove"?[{domain:"source",namespace:"project-baseline",mode:"write",confidence:"exact"},{domain:"logging",namespace:"project-baseline",mode:"write",confidence:"exact"}]:channel.startsWith("project-logging:")?[]:channel.startsWith("project-autotests:")?[]:mutating?[{namespace:"project-baseline",mode:"write",confidence:"fallback"}]:[];
  const envelope={
    __vscProjectEnvelope:true,schemaVersion:1,commandId,
    projectId:binding.projectId,contextEpoch:binding.contextEpoch,
    ...(executionTarget(channel,args,commandId,binding)?{target:executionTarget(channel,args,commandId,binding)}:{}),
    ...(Object.keys(expected).length?{expected}:{}),accountGeneration:binding.accountGeneration,
    claims,payload:{args}
  };
  let result=await nativeIpcRenderer.invoke(channel,envelope);
  if(result?.__vscProjectRejection===true&&result.code==="ACCOUNT_GENERATION_CHANGED"&&result.projectId===envelope.projectId&&result.commandId===envelope.commandId&&Number.isInteger(result.accountGeneration)){
    envelope.accountGeneration=result.accountGeneration;
    if(projectBinding?.projectId===envelope.projectId&&projectBinding.contextEpoch===envelope.contextEpoch)rememberAccountGeneration(result);
    result=await nativeIpcRenderer.invoke(channel,envelope);
  }
  if(result?.__vscProjectRejection===true)throw Object.assign(new Error("Аккаунт переключается. Повторите действие после подключения."),{code:result.code});
  return result;
}
const ipcRenderer = new Proxy(nativeIpcRenderer,{get(target,property){if(property==="invoke")return projectInvoke;const value=Reflect.get(target,property,target);return typeof value==="function"?value.bind(target):value;}});

async function invokeUserRules(channel,...args){
  const result=await nativeIpcRenderer.invoke(channel,...args);
  if(result?.ruleError){
    const error=new Error(result.ruleError.message);
    if(result.ruleError.code)error.code=result.ruleError.code;
    throw error;
  }
  return result;
}

contextBridge.exposeInMainWorld("desktopAPI", {
  localization: {
    initialBundle:nativeIpcRenderer.sendSync('localization:bootstrap'),
    getState:()=>nativeIpcRenderer.invoke('localization:get-state'),
    getBundle:()=>nativeIpcRenderer.invoke('localization:get-bundle'),
    previewInstruction:request=>nativeIpcRenderer.invoke('localization:preview-instruction',request),
    savePreference:request=>nativeIpcRenderer.invoke('localization:save-preference',request),
    onChanged:callback=>{const listener=(_event,state)=>callback(state);nativeIpcRenderer.on('localization:changed',listener);return ()=>nativeIpcRenderer.removeListener('localization:changed',listener);}
  },
  contextMenu: {
    onOwnerChanged: callback => {const listener=()=>callback();nativeIpcRenderer.on('account-generation:changed',listener);return ()=>nativeIpcRenderer.removeListener('account-generation:changed',listener);},
    onRequest: callback => {const listener=(_event,value)=>callback(value);nativeIpcRenderer.on("context-menu:request",listener);nativeIpcRenderer.send("context-menu:ready");return ()=>nativeIpcRenderer.removeListener("context-menu:request",listener);},
    reply: request => nativeIpcRenderer.invoke("context-menu:reply",request),
    execute: request => nativeIpcRenderer.invoke("context-menu:execute",request),
    dismiss: requestId => nativeIpcRenderer.send("context-menu:dismiss",requestId)
  },
  userRules: {
    overview:()=>invokeUserRules("user-rules:overview"),
    view:request=>invokeUserRules("user-rules:view",request),
    mutate:request=>invokeUserRules("user-rules:mutate",request),
    undo:request=>invokeUserRules("user-rules:undo",request),
    resolve:request=>invokeUserRules("user-rules:resolve",request),
    copy:id=>invokeUserRules("user-rules:copy",id),
    clipboard:()=>nativeIpcRenderer.invoke("user-rules:clipboard"),
    storage:target=>invokeUserRules("user-rules:storage",target),
    legacyText:projectId=>invokeUserRules("user-rules:legacy-text",projectId),
    onChanged:callback=>{const listener=(_event,value)=>callback(value);nativeIpcRenderer.on("user-rules:changed",listener);return()=>nativeIpcRenderer.removeListener("user-rules:changed",listener);}
  },
  openProject: projectRoot => nativeIpcRenderer.invoke("project:open", projectRoot).then(rememberProjectBinding),
  currentProject: () => nativeIpcRenderer.invoke("project:current").then(rememberProjectBinding),
  saveProject: async payload => {
    const startedBinding=projectBinding?{...projectBinding}:null;
    const result=startedBinding?await invokeProjectBound(startedBinding,"project:save",payload):await nativeIpcRenderer.invoke("project:create",payload);
    // A response from a previous selection must not rebind the renderer after
    // another project (or a new epoch/account) became current while saving.
    if(projectBinding?.projectId===startedBinding?.projectId&&projectBinding?.contextEpoch===startedBinding?.contextEpoch&&projectBinding?.accountGeneration===startedBinding?.accountGeneration)rememberProjectBinding(result);
    return result;
  },
  onProjectActivated: callback => {const listener=(_event,payload)=>callback(rememberProjectBinding(payload));ipcRenderer.on("project:activated",listener);return()=>ipcRenderer.removeListener("project:activated",listener);},
  onProjectMapRequested: callback => {const listener=(_event,payload)=>callback(payload||{});ipcRenderer.on("project:open-map",listener);return()=>ipcRenderer.removeListener("project:open-map",listener);},
  onProjectWorkspaceRequested: callback => {const listener=(_event,payload)=>callback(payload||{});ipcRenderer.on("project:open-workspace",listener);return()=>ipcRenderer.removeListener("project:open-workspace",listener);},
  workspace: {
    snapshot: () => ipcRenderer.invoke("workspace:snapshot"),
    completeNavigation: payload => nativeIpcRenderer.invoke("workspace:navigation-complete",payload||{}),
    catalog: () => ipcRenderer.invoke("workspace:catalog"),
    relocate: payload => nativeIpcRenderer.invoke("workspace:relocate",payload||{}),
    removeReference: payload => nativeIpcRenderer.invoke("workspace:remove-reference",payload||{}),
    select: payload => {const sequence=++projectSelectionSequence;return nativeIpcRenderer.invoke("workspace:select",payload||{}).then(result=>sequence===projectSelectionSequence?rememberProjectBinding(result):result);},
    showSurface: payload => ipcRenderer.invoke("workspace:show-surface",payload||{}),
    capacity: () => ipcRenderer.invoke("workspace:capacity"),
    binding: () => projectBinding ? {...projectBinding} : null,
    close: payload => nativeIpcRenderer.invoke("workspace:close",payload||{}).then(result=>{if(result?.closed&&projectBinding?.projectId===String(payload?.projectId))projectBinding=null;return result;}),
    cancelClose: payload => nativeIpcRenderer.invoke("workspace:cancel-close",payload||{}),
    loadUiSession: projectId => nativeIpcRenderer.invoke("workspace:ui-session",{projectId,contextEpoch:projectBinding?.projectId===String(projectId)?projectBinding.contextEpoch:null}),
    saveUiSession: payload => nativeIpcRenderer.invoke("workspace:save-ui-session",payload||{}),
    globalCenter: {
      subscribe: callback => {const listener=(_event,payload)=>callback(payload);nativeIpcRenderer.on("global-control-center:changed",listener);return()=>nativeIpcRenderer.removeListener("global-control-center:changed",listener);},
      open: scope => nativeIpcRenderer.invoke("global-control-center:open",{scope:scope||"all"}),
      overview: sessionId => nativeIpcRenderer.invoke("global-control-center:overview",sessionId),
      setScope: (sessionId,scope) => nativeIpcRenderer.invoke("global-control-center:set-scope",sessionId,scope),
      detail: (sessionId,target) => nativeIpcRenderer.invoke("global-control-center:detail",sessionId,target||{}),
      page: (sessionId,target) => nativeIpcRenderer.invoke("global-control-center:page",sessionId,target||{}),
      section: (sessionId,target) => nativeIpcRenderer.invoke("global-control-center:section",sessionId,target||{}),
      command: (sessionId,request) => nativeIpcRenderer.invoke("global-control-center:command",sessionId,request||{}),
      shutdownCommand: (sessionId,action,id) => nativeIpcRenderer.invoke("global-control-center:shutdown-command",sessionId,action,id),
      stop: (sessionId,request) => nativeIpcRenderer.invoke("global-control-center:stop",sessionId,request||{}),
      stopStatus: (sessionId,request) => nativeIpcRenderer.invoke("global-control-center:stop-status",sessionId,request||{}),
      navigate: (sessionId,target,requestId,view="task") => nativeIpcRenderer.invoke("global-control-center:navigate",sessionId,target||{},requestId,view),
      close: sessionId => nativeIpcRenderer.invoke("global-control-center:close",sessionId)
    },
    subscribe: callback => {const listener=(_event,payload)=>callback(payload);ipcRenderer.on("workspace:changed",listener);return()=>ipcRenderer.removeListener("workspace:changed",listener);}
  },
  onProjectEvent: callback => {const listener=(_event,payload)=>callback(payload);nativeIpcRenderer.on("project:event",listener);return()=>nativeIpcRenderer.removeListener("project:event",listener);},
  onWorkspaceNavigation: callback => {const listener=(_event,payload)=>callback(payload);nativeIpcRenderer.on("workspace:navigate",listener);return()=>nativeIpcRenderer.removeListener("workspace:navigate",listener);},
  onProjectExternalJsonChanged: callback => {const listener=(_event,payload)=>callback(payload);ipcRenderer.on("project:external-json-changed",listener);return()=>ipcRenderer.removeListener("project:external-json-changed",listener);},
  onSaveBeforeClose: callback => {const listener=(_event,payload)=>callback(payload);ipcRenderer.on("project:save-before-close",listener);return()=>ipcRenderer.removeListener("project:save-before-close",listener);},
  // Application lifecycle acknowledgement: keep it outside project admission
  // so shutdown cannot interrupt and recover its own acknowledgement as work.
  completeSaveBeforeClose: payload => nativeIpcRenderer.invoke("app:complete-close-save",payload||{}),
  saveDetachedDraft: payload => nativeIpcRenderer.invoke("app:save-detached-draft",payload),
  saveProjectCloseDraft: payload => nativeIpcRenderer.invoke("app:save-project-close-draft",payload),
  readDetachedDraft: () => nativeIpcRenderer.invoke("app:read-detached-draft"),
  onCloseStateChanged: callback => {const listener=(_event,payload)=>callback(payload);ipcRenderer.on("app:close-state",listener);return()=>ipcRenderer.removeListener("app:close-state",listener);},
  closeAction: action => ipcRenderer.invoke("app:close-action",action),
  rendererRecoveryAction: action => ipcRenderer.invoke("app:renderer-recovery-action",action),
  chooseFiles: () => ipcRenderer.invoke("files:choose","files"),
  chooseFolder: () => ipcRenderer.invoke("files:choose","folder"),
  exportProject: payload => ipcRenderer.invoke("project:export", payload),
  documents: {
    inspectCollection: payload => ipcRenderer.invoke("documents:inspect-collection",payload||{}),
    collect: token => ipcRenderer.invoke("documents:collect",token),
    previewDelete: documentId => ipcRenderer.invoke("documents:preview-delete",documentId),
    delete: (documentId,options={}) => ipcRenderer.invoke("documents:delete",documentId,options||{}),
    placeOnCanvas: (documentId,options={}) => ipcRenderer.invoke("documents:place-on-canvas",documentId,options||{})
  },
  capsuleDocuments: {
    read: (capsuleId,documentId="technical") => ipcRenderer.invoke("capsule-documents:read",{capsuleId,documentId}),
    ensure: payload => ipcRenderer.invoke("capsule-documents:ensure",payload||{}),
    write: payload => ipcRenderer.invoke("capsule-documents:write",payload||{}),
    save: payload => ipcRenderer.invoke("capsule-documents:save",payload||{}),
    add: payload => ipcRenderer.invoke("capsule-documents:add",payload||{}),
    configure: payload => ipcRenderer.invoke("capsule-documents:configure",payload||{})
  },
  capsules: {
    copy: payload => ipcRenderer.invoke("capsules:copy",payload||{}),
    delete: payload => ipcRenderer.invoke("capsules:delete",payload||{})
  },
  canvasTrash: {
    list: () => ipcRenderer.invoke("canvas-trash:list"),
    restore: payload => ipcRenderer.invoke("canvas-trash:restore",payload||{}),
    delete: payload => ipcRenderer.invoke("canvas-trash:delete",payload||{})
  },
  ui: {
    setZoomFactor: factor => ipcRenderer.invoke("ui:set-zoom-factor", factor),
    setTitleBarTheme: theme => ipcRenderer.invoke("ui:set-titlebar-theme", theme),
    windowState: () => ipcRenderer.invoke("ui:window-state"),
    windowControl: action => ipcRenderer.send("ui:window-control", action),
    onWindowStateChanged: callback => {const listener=(_event,value)=>callback(value);ipcRenderer.on("ui:window-state-changed",listener);return()=>ipcRenderer.removeListener("ui:window-state-changed",listener);}
  },
  recovery: {
    saveSnapshot: payload => ipcRenderer.invoke("recovery:save-snapshot", payload || {}),
    inspect: payload => ipcRenderer.invoke("recovery:inspect", payload || {}),
    read: id => ipcRenderer.invoke("recovery:read", id || null),
    discard: () => ipcRenderer.invoke("recovery:discard"),
    markDurable: (projectJson,options={}) => ipcRenderer.invoke("recovery:mark-durable", projectJson,options||{}),
    saveSourceDraft: payload => ipcRenderer.invoke("recovery:save-source-draft", payload || {}),
    readSourceDraft: payload => ipcRenderer.invoke("recovery:read-source-draft", payload || {}),
    discardSourceDraft: relativePath => ipcRenderer.invoke("recovery:discard-source-draft", relativePath)
  },
  git: {
    status: () => ipcRenderer.invoke("git:status"),
    refs: () => ipcRenderer.invoke("git:refs"),
    summary: options => ipcRenderer.invoke("git:summary", options || {}),
    summaryReadonly: () => ipcRenderer.invoke("git:summary-readonly"),
    diff: options => ipcRenderer.invoke("git:diff", options || {})
  },
  aiSafety: {
    settings: () => ipcRenderer.invoke("ai-safety:settings"),
    updateSettings: patch => ipcRenderer.invoke("ai-safety:update-settings", patch || {}),
    preflight: options => ipcRenderer.invoke("ai-safety:preflight", options || {}),
    messagePreflight: options => ipcRenderer.invoke("ai-safety:message-preflight", options || {}),
    approve: options => ipcRenderer.invoke("ai-safety:approve", options || {})
  },
  release: {
    info: () => ipcRenderer.invoke("release:info"),
    checkUpdate: () => ipcRenderer.invoke("release:check-update"),
    exportSupport: () => ipcRenderer.invoke("release:export-support"),
    onUpdateStatus: callback => {const listener=(_event,value)=>callback(value);ipcRenderer.on("release:update-status",listener);return()=>ipcRenderer.removeListener("release:update-status",listener);}
  },
  accountSwitch: {
    openWindow: () => ipcRenderer.invoke("account-switch:open-window"),
    state: () => ipcRenderer.invoke("account-switch:state"),
    setEnabled: value => ipcRenderer.invoke("account-switch:set-enabled", Boolean(value)),
    stopBackground: () => ipcRenderer.invoke("account-switch:stop-background"),
    syncAccounts: () => ipcRenderer.invoke("account-switch:sync-accounts"),
    refresh: () => ipcRenderer.invoke("account-switch:refresh"),
    switchNow: () => ipcRenderer.invoke("account-switch:switch-now"),
    switchTo: accountId => ipcRenderer.invoke("account-switch:switch-to", String(accountId || "")),
    openManager: () => ipcRenderer.invoke("account-switch:open-manager"),
    subscribe: callback => {const listener=(_event,value)=>callback(value);ipcRenderer.on("account-switch:changed",listener);return()=>ipcRenderer.removeListener("account-switch:changed",listener);}
  },
  journal: {
    openWindow: request => ipcRenderer.invoke("journal:open-window",request||{}),
    onOpenContext: callback => {const listener=(_event,value)=>callback(value||{});ipcRenderer.on("journal:open-context",listener);return()=>ipcRenderer.removeListener("journal:open-context",listener);},
    get: () => ipcRenderer.invoke("journal:get"),
    list: filters => ipcRenderer.invoke("journal:list", filters),
    updateSettings: patch => ipcRenderer.invoke("journal:update-settings", patch),
    record: entry => ipcRenderer.invoke("journal:record", entry),
    clearMemory: () => ipcRenderer.invoke("journal:clear-memory"),
    exportJson: () => ipcRenderer.invoke("journal:export"),
    runCodeMapDiagnostics: checks => ipcRenderer.invoke("journal:run-code-map-diagnostics", {checks}),
    onCodeMapDiagnosticsProgress: callback => { const listener = (_event, progress) => callback(progress); ipcRenderer.on("journal:code-map-diagnostics-progress", listener); return () => ipcRenderer.removeListener("journal:code-map-diagnostics-progress", listener); },
    subscribe: callback => { const listener = (_event, change) => callback(change); ipcRenderer.on("journal:changed", listener); return () => ipcRenderer.removeListener("journal:changed", listener); }
  },
  implementationMap: {
    authoredGetState: projectId => ipcRenderer.invoke("implementation-map:v2:get-state", {projectId}),
    authoredSetSettings: (projectId, settings, expectedSettingsRevision) => ipcRenderer.invoke("implementation-map:v2:set-settings", {projectId, settings, ...(expectedSettingsRevision === undefined ? {} : {expectedSettingsRevision})}),
    authoredStart: request => ipcRenderer.invoke("implementation-map:v2:start", request),
    authoredResume: request => ipcRenderer.invoke("implementation-map:v2:resume", request),
    authoredPause: request => ipcRenderer.invoke("implementation-map:v2:pause", request),
    authoredCancel: request => ipcRenderer.invoke("implementation-map:v2:cancel", request),
    authoredConversation: request => ipcRenderer.invoke("implementation-map:v2:conversation", request),
    onAuthoredEvent: listener => {
      ipcRenderer.on("implementation-map:v2:event", listener);
      return () => ipcRenderer.removeListener("implementation-map:v2:event", listener); },
    isAvailable: projectId => ipcRenderer.invoke("implementation-map:v1:availability", {projectId}),
    listModels: projectId => ipcRenderer.invoke("implementation-map:v1:list-models", {projectId}),
    getProjectApproval: (projectId, modelId) => ipcRenderer.invoke("implementation-map:v1:get-project-approval", {projectId, modelId}),
    setProjectApproval: request => ipcRenderer.invoke("implementation-map:v1:set-project-approval", request),
    getState: projectId => ipcRenderer.invoke("implementation-map:v1:get-state", {projectId}),
    start: request => ipcRenderer.invoke("implementation-map:v1:start", request),
    cancel: request => ipcRenderer.invoke("implementation-map:v1:cancel", request),
    reconcile: request => ipcRenderer.invoke("implementation-map:v1:reconcile", request),
    listOutcomes: request => ipcRenderer.invoke("implementation-map:v1:list-outcomes", request),
    getProjectionPage: request => ipcRenderer.invoke("implementation-projection:v1:get-page", request),
    arrange: request => ipcRenderer.invoke("implementation-map:v1:arrange", request),
    move: request => ipcRenderer.invoke("implementation-map:v2:move", request),
    setViewPreferences: request => ipcRenderer.invoke("implementation-map:v1:set-view-preferences", request),
    subscribe: callback => { const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("implementation-map:v1:event", listener);
      return () => ipcRenderer.removeListener("implementation-map:v1:event", listener); }
  },
  codeMap: {
    onSourceChanged: callback => { const listener = (_event, payload) => callback(payload);
      ipcRenderer.on("code-map:source-changed", listener);
      return () => ipcRenderer.removeListener("code-map:source-changed", listener); },
    status: () => ipcRenderer.invoke("code-map:status"),
    prepare: () => ipcRenderer.invoke("code-map:prepare"),
    load: () => ipcRenderer.invoke("code-map:load"),
    projectTree: ({includeFileMetadata=true}={}) => {
      const requestId=rendererCommandId();codeMapTreeReads.add(requestId);
      return ipcRenderer.invoke("code-map:project-tree",{requestId,includeFileMetadata}).finally(()=>codeMapTreeReads.delete(requestId));
    },
    cancelTreeReads: () => {
      const requestIds=[...codeMapTreeReads];codeMapTreeReads.clear();
      return requestIds.length?ipcRenderer.invoke("code-map:cancel-tree-reads",{requestIds}):Promise.resolve(true);
    },
    loadDescriptions: () => ipcRenderer.invoke("code-map:load-descriptions"),
    saveDescriptions: descriptions => ipcRenderer.invoke("code-map:save-descriptions", descriptions),
    reconcileDescriptions: () => ipcRenderer.invoke("code-map:reconcile-descriptions"),
    descriptionJobStatus: () => ipcRenderer.invoke("code-map:description-job-status"),
    startDescriptionJob: options => ipcRenderer.invoke("code-map:description-job-start", options || {}),
    pauseDescriptionJob: () => ipcRenderer.invoke("code-map:description-job-pause"),
    stopDescriptionJob: () => ipcRenderer.invoke("code-map:description-job-stop"),
    requestTrashProjectItem: request => ipcRenderer.invoke("code-map:request-trash-project-item", request || {}),
    onItemTrashed: callback => { const listener = (_event, payload) => callback(payload); ipcRenderer.on("code-map:item-trashed", listener); return () => ipcRenderer.removeListener("code-map:item-trashed", listener); },
    onDiagnosticsRequest: callback => { const listener = (_event, payload) => callback(payload); ipcRenderer.on("code-map:diagnostics-request", listener); return () => ipcRenderer.removeListener("code-map:diagnostics-request", listener); },
    sendDiagnosticsProgress: payload => ipcRenderer.send("code-map:diagnostics-progress", payload),
    sendDiagnosticsResponse: payload => ipcRenderer.send("code-map:diagnostics-response", payload),
    saveLayout: layout => ipcRenderer.invoke("code-map:save-layout", layout),
    scan: () => ipcRenderer.invoke("code-map:scan"),
    symbolSource: symbolId => ipcRenderer.invoke("code-map:symbol-source", symbolId),
    readSourceFile: relativePath => ipcRenderer.invoke("code-map:read-source-file", relativePath),
    readProjectFile: relativePath => ipcRenderer.invoke("code-map:read-project-file", relativePath),
    createProjectItem: request => ipcRenderer.invoke("code-map:create-project-item", request),
    moveProjectItem: request => ipcRenderer.invoke("code-map:move-project-item", request),
    moveProjectFile: request => ipcRenderer.invoke("code-map:move-project-file", request),
    saveTextFile: request => ipcRenderer.invoke("code-map:save-text-file", request),
    saveTextDraft: request => ipcRenderer.invoke("code-map:save-text-draft", request),
    saveSourceFile: request => ipcRenderer.invoke("code-map:save-source-file", request),
    saveSourceDraft: request => ipcRenderer.invoke("code-map:save-source-draft", request),
    rescanSourceFile: relativePath => ipcRenderer.invoke("code-map:rescan-source-file", relativePath),
    runExport: request => ipcRenderer.invoke("code-map:run-export", request)
  },
  tasks: {
    openCenter: navigation => ipcRenderer.invoke("tasks:open-center", navigation),
    openThread: threadId => ipcRenderer.invoke("tasks:open-thread", threadId),
    chooseProject: () => ipcRenderer.invoke("tasks:choose-project"),
    connectProject: projectRoot => ipcRenderer.invoke("tasks:connect-project", projectRoot),
    newChat: () => ipcRenderer.invoke("tasks:new-chat"),
    subscribe: callback => { const listener = () => callback(); ipcRenderer.on("tasks:changed", listener); return () => ipcRenderer.removeListener("tasks:changed", listener); },
    subscribeNavigation: callback => { const listener = (_event, navigation) => callback(navigation || {}); ipcRenderer.on("tasks:navigate", listener); return () => ipcRenderer.removeListener("tasks:navigate", listener); }
  },
  projectAutotests: {
    executionContext: binding=>binding?invokeProjectBound(binding,'project-autotests:execution-context'):ipcRenderer.invoke('project-autotests:execution-context'),
    controlExecution: (request,binding)=>invokeProjectBound(binding,'project-autotests:execution-command',request),
    overview: () => ipcRenderer.invoke("project-autotests:overview"),
    refresh: () => ipcRenderer.invoke("project-autotests:refresh"),
    run: selection => ipcRenderer.invoke("project-autotests:run", {selection:selection||{}}),
    runState: (runId,options={}) => ipcRenderer.invoke("project-autotests:run-state", {runId,options}),
    conversation: (options={}) => ipcRenderer.invoke("project-autotests:conversation", options),
    control: request => ipcRenderer.invoke("project-autotests:control", request||{}),
    updateSettings: (patch,options={}) => ipcRenderer.invoke("project-autotests:update-settings", {patch:patch||{},...(options.expectedRevision!==undefined?{expectedRevision:options.expectedRevision}:{})}),
    advisorMessage: request => ipcRenderer.invoke("project-autotests:advisor-message", typeof request==="string"?{text:request}:request||{}),
    chooseAttachments: () => ipcRenderer.invoke("project-autotests:choose-attachments"),
    removeAttachment: id => ipcRenderer.invoke("project-autotests:remove-attachment", {id}),
    subscribe: callback => {const listener=(_event,payload)=>callback(payload||{});ipcRenderer.on("project-autotests:changed",listener);return()=>ipcRenderer.removeListener("project-autotests:changed",listener);},
    subscribeProgress: callback => {const listener=(_event,payload)=>callback(payload||{});ipcRenderer.on("project-autotests:progress",listener);return()=>ipcRenderer.removeListener("project-autotests:progress",listener);}
  },
  projectChecks: {
    executionContext: binding=>binding?invokeProjectBound(binding,'project-checks:execution-context'):ipcRenderer.invoke('project-checks:execution-context'),
    controlExecution: (request,binding)=>invokeProjectBound(binding,'project-checks:execution-command',request),
    conversations: (sessionId,binding) => binding?invokeProjectBound(binding,"project-checks:conversations",{sessionId}):ipcRenderer.invoke("project-checks:conversations",{sessionId}),
    conversation: (sessionId,threadId,binding) => binding?invokeProjectBound(binding,"project-checks:conversation",{sessionId,threadId}):ipcRenderer.invoke("project-checks:conversation",{sessionId,threadId}),
    journalPage: (sessionId,options={},binding) => binding?invokeProjectBound(binding,"project-checks:journal-page",{sessionId,...options}):ipcRenderer.invoke("project-checks:journal-page",{sessionId,...options}),
    journalFile: (sessionId,options={},binding) => binding?invokeProjectBound(binding,"project-checks:journal-file",{sessionId,...options}):ipcRenderer.invoke("project-checks:journal-file",{sessionId,...options}),
    overview: () => ipcRenderer.invoke("project-checks:overview"),
    session: (sessionId,binding) => binding?invokeProjectBound(binding,"project-checks:session",{sessionId}):ipcRenderer.invoke("project-checks:session", {sessionId}),
    create: (input,binding) => binding?invokeProjectBound(binding,"project-checks:create",input||{}):ipcRenderer.invoke("project-checks:create", input || {}),
    command: (request,binding) => binding?invokeProjectBound(binding,"project-checks:command",request||{}):ipcRenderer.invoke("project-checks:command", request || {}),
    subscribe: callback => { const listener = (_event, payload) => callback(payload || {}); ipcRenderer.on("project-checks:changed", listener); return () => ipcRenderer.removeListener("project-checks:changed", listener); }
  },
  projectContent: {
    executionContext: binding=>binding?invokeProjectBound(binding,'project-content:execution-context'):ipcRenderer.invoke('project-content:execution-context'),
    controlExecution: (request,binding)=>invokeProjectBound(binding,'project-content:execution-command',request),
    subscribeExecution: callback=>{const listener=(_event,event)=>callback(event||{});ipcRenderer.on('project-content:execution-changed',listener);return()=>ipcRenderer.removeListener('project-content:execution-changed',listener);},
    read: (request,binding) => contentInvoke("project-content:read",request,binding),
    save: (request,binding) => contentInvoke("project-content:save",request,binding),
    command: (request,binding) => contentInvoke("project-content:command",request,binding),
    control: (request,binding) => contentInvoke("project-content:control",request,binding)
  },
  projectCleanup: {
    executionContext: binding=>binding?invokeProjectBound(binding,'project-cleanup:execution-context'):ipcRenderer.invoke('project-cleanup:execution-context'),
    controlExecution: (request,binding)=>invokeProjectBound(binding,'project-cleanup:execution-command',request),
    overview: binding => binding?invokeProjectBound(binding,"project-cleanup:overview"):ipcRenderer.invoke("project-cleanup:overview"),
    preferences: binding => binding?invokeProjectBound(binding,"project-cleanup:preferences"):ipcRenderer.invoke("project-cleanup:preferences"),
    savePreferences: (request,binding) => binding?invokeProjectBound(binding,"project-cleanup:save-preferences",request||{}):ipcRenderer.invoke("project-cleanup:save-preferences",request||{}),
    session: (sessionId,binding) => binding?invokeProjectBound(binding,"project-cleanup:session",{sessionId}):ipcRenderer.invoke("project-cleanup:session",{sessionId}),
    conversations: (sessionId,binding) => binding?invokeProjectBound(binding,"project-cleanup:conversations",{sessionId}):ipcRenderer.invoke("project-cleanup:conversations",{sessionId}),
    conversation: (request,binding) => binding?invokeProjectBound(binding,"project-cleanup:conversation",request):ipcRenderer.invoke("project-cleanup:conversation",request),
    history: (sessionId,binding) => binding?invokeProjectBound(binding,"project-cleanup:history",{sessionId}):ipcRenderer.invoke("project-cleanup:history",{sessionId}),
    create: (request,binding) => binding?invokeProjectBound(binding,"project-cleanup:create",request||{}):ipcRenderer.invoke("project-cleanup:create",request||{}),
    command: (request,binding) => binding?invokeProjectBound(binding,"project-cleanup:command",request||{}):ipcRenderer.invoke("project-cleanup:command",request||{}),
    subscribe: callback => { const listener=(_event,payload)=>callback(payload||{});ipcRenderer.on("project-cleanup:changed",listener);return()=>ipcRenderer.removeListener("project-cleanup:changed",listener); },
    subscribeProgress: callback => { const listener=(_event,payload)=>callback(payload||{});ipcRenderer.on("project-cleanup:progress",listener);return()=>ipcRenderer.removeListener("project-cleanup:progress",listener); }
  },
  projectLogging: {
    executionContext: binding=>binding?invokeProjectBound(binding,'project-logging:execution-context'):ipcRenderer.invoke('project-logging:execution-context'),
    controlExecution: (request,binding)=>invokeProjectBound(binding,'project-logging:execution-command',request),
    conversations: (operationId,binding) => binding?invokeProjectBound(binding,"project-logging:conversations",{operationId}):ipcRenderer.invoke("project-logging:conversations",{operationId}),
    conversation: (request,binding) => binding?invokeProjectBound(binding,"project-logging:conversation",request):ipcRenderer.invoke("project-logging:conversation",request),
    history: (operationId,binding) => binding?invokeProjectBound(binding,"project-logging:history",{operationId}):ipcRenderer.invoke("project-logging:history",{operationId}),
    source: (catalogId,binding) => binding?invokeProjectBound(binding,"project-logging:source",{catalogId}):ipcRenderer.invoke("project-logging:source",{catalogId}),
    catalog: binding => binding?invokeProjectBound(binding,"project-logging:catalog"):ipcRenderer.invoke("project-logging:catalog"),
    repairBindings: (catalogIds,binding) => binding?invokeProjectBound(binding,"project-logging:repair-bindings",{catalogIds}):ipcRenderer.invoke("project-logging:repair-bindings",{catalogIds}),
    reconcile: (request={},binding) => binding?invokeProjectBound(binding,"project-logging:reconcile",request):ipcRenderer.invoke("project-logging:reconcile",request),
    overview: binding => binding?invokeProjectBound(binding,"project-logging:overview"):ipcRenderer.invoke("project-logging:overview"),
    preferences: binding => binding?invokeProjectBound(binding,"project-logging:preferences"):ipcRenderer.invoke("project-logging:preferences"),
    savePreferences: (request,binding) => binding?invokeProjectBound(binding,"project-logging:save-preferences",request||{}):ipcRenderer.invoke("project-logging:save-preferences", request || {}),
    operation: (operationId,binding) => binding?invokeProjectBound(binding,"project-logging:operation",{operationId}):ipcRenderer.invoke("project-logging:operation",{operationId}),
    start: (settings,binding) => binding?invokeProjectBound(binding,"project-logging:start",{settings:settings||{}}):ipcRenderer.invoke("project-logging:start",{settings:settings||{}}),
    control: (request,binding) => binding?invokeProjectBound(binding,"project-logging:control",request||{}):ipcRenderer.invoke("project-logging:control",request||{}),
    updateProfile: (patch,binding,expectedRevision,commandId) => binding?invokeProjectBound(binding,"project-logging:update-profile",{patch:patch||{},expectedRevision,...(commandId?{commandId}:{})}):ipcRenderer.invoke("project-logging:update-profile",{patch:patch||{},expectedRevision,...(commandId?{commandId}:{})}),
    remove: (setId,binding) => binding?invokeProjectBound(binding,"project-logging:remove",{setId}):ipcRenderer.invoke("project-logging:remove",{setId}),
    events: (request,binding) => binding?invokeProjectBound(binding,"project-logging:events",request||{}):ipcRenderer.invoke("project-logging:events",request||{}),
    advisorMessage: (request,binding) => binding?invokeProjectBound(binding,"project-logging:advisor-message",request||{}):ipcRenderer.invoke("project-logging:advisor-message",request||{}),
    subscribe: callback => {const listener=(_event,payload)=>callback(payload||{});ipcRenderer.on("project-logging:changed",listener);return()=>ipcRenderer.removeListener("project-logging:changed",listener);},
    subscribeProgress: callback => {const listener=(_event,payload)=>callback(payload||{});ipcRenderer.on("project-logging:progress",listener);return()=>ipcRenderer.removeListener("project-logging:progress",listener);}
  },
  experimentalTesting: {
    executionContext: binding=>binding?invokeProjectBound(binding,'experimental-testing:execution-context'):ipcRenderer.invoke('experimental-testing:execution-context'),
    controlExecution: (request,binding)=>invokeProjectBound(binding,'experimental-testing:execution-command',request),
    overview: binding => binding?invokeProjectBound(binding,"experimental-testing:overview"):ipcRenderer.invoke("experimental-testing:overview"),
    preferences: binding => binding?invokeProjectBound(binding,"experimental-testing:preferences"):ipcRenderer.invoke("experimental-testing:preferences"),
    savePreferences: (request,binding) => binding?invokeProjectBound(binding,"experimental-testing:save-preferences",request||{}):ipcRenderer.invoke("experimental-testing:save-preferences",request||{}),
    task: (taskId,binding) => binding?invokeProjectBound(binding,"experimental-testing:task",{taskId}):ipcRenderer.invoke("experimental-testing:task",{taskId}),
    run: (request,binding) => binding?invokeProjectBound(binding,"experimental-testing:run",request||{}):ipcRenderer.invoke("experimental-testing:run",request||{}),
    chooseMaterials: (taskId,binding) => binding?invokeProjectBound(binding,"experimental-testing:materials",{taskId}):ipcRenderer.invoke("experimental-testing:materials",{taskId}),
    mutate: (request,binding) => binding?invokeProjectBound(binding,"experimental-testing:mutate",request||{}):ipcRenderer.invoke("experimental-testing:mutate",request||{}),
    execute: (request,binding) => binding?invokeProjectBound(binding,"experimental-testing:execute",request||{}):ipcRenderer.invoke("experimental-testing:execute",request||{}),
    control: (request,binding) => binding?invokeProjectBound(binding,"experimental-testing:control",request||{}):ipcRenderer.invoke("experimental-testing:control",request||{}),
    history: (request,binding) => binding?invokeProjectBound(binding,"experimental-testing:history",request||{}):ipcRenderer.invoke("experimental-testing:history",request||{}),
    conversations: (request,binding) => binding?invokeProjectBound(binding,"experimental-testing:conversations",request||{}):ipcRenderer.invoke("experimental-testing:conversations",request||{}),
    conversation: (request,binding) => binding?invokeProjectBound(binding,"experimental-testing:conversation",request||{}):ipcRenderer.invoke("experimental-testing:conversation",request||{}),
    response: (request,binding) => binding?invokeProjectBound(binding,"experimental-testing:response",request||{}):ipcRenderer.invoke("experimental-testing:response",request||{}),
    candidateFile: (request,binding) => binding?invokeProjectBound(binding,"experimental-testing:candidateFile",request||{}):ipcRenderer.invoke("experimental-testing:candidateFile",request||{}),
    subscribe: callback => { const listener=(_event,payload)=>callback(payload||{});ipcRenderer.on("experimental-testing:changed",listener);return()=>ipcRenderer.removeListener("experimental-testing:changed",listener); },
    subscribeProgress: callback => { const listener=(_event,payload)=>callback(payload||{});ipcRenderer.on("experimental-testing:progress",listener);return()=>ipcRenderer.removeListener("experimental-testing:progress",listener); }
  },
  workflow: {
    overview: () => ipcRenderer.invoke("workflow:overview"),
    detail: id => ipcRenderer.invoke("workflow:detail", id),
    timeline: () => ipcRenderer.invoke("workflow:timeline"),
    newTask: () => ipcRenderer.invoke("workflow:new-task-slot"),
    active: () => ipcRenderer.invoke("workflow:active"),
    settings: () => ipcRenderer.invoke("workflow:settings"),
    profiles: () => ipcRenderer.invoke("workflow:profiles"),
    updateSettings: patch => ipcRenderer.invoke("workflow:update-settings", patch || {}),
    openSettings: () => ipcRenderer.invoke("workflow:open-settings"),
    start: id => ipcRenderer.invoke("workflow:start", id),
    pauseAfterTurn: (id, enabled=true) => ipcRenderer.invoke("workflow:pause-after-turn", id, enabled),
    interrupt: id => ipcRenderer.invoke("workflow:interrupt", id),
    continue: id => ipcRenderer.invoke("workflow:continue", id),
    restart: (id, expectedRunRevision=null) => ipcRenderer.invoke("workflow:restart", id, expectedRunRevision),
    resolveRestart: (id, intentId, confirmed) => ipcRenderer.invoke("workflow:resolve-restart", id, intentId, Boolean(confirmed)),
    close: id => ipcRenderer.invoke("workflow:close", id),
    selectCurrent: id => ipcRenderer.invoke("workflow:select-current", id),
    openTaskChat: id => ipcRenderer.invoke("workflow:open-task-chat", id),
    resolveHumanCheck: (id, action) => ipcRenderer.invoke("workflow:human-check", id, action),
    commentHumanCheck: (id, comment) => ipcRenderer.invoke("workflow:human-comment", id, comment),
    updateStep: (id, stepNumber, text) => ipcRenderer.invoke("workflow:update-step", id, stepNumber, text),
    updateRoute: (id, routeId, route) => ipcRenderer.invoke("workflow:update-route", id, routeId, route || {}),
    selectStep: (id, stepId) => ipcRenderer.invoke("workflow:select-step", id, stepId),
    verifyScope: (id, payload) => ipcRenderer.invoke("workflow:verify-scope", id, payload || {}),
    reanalyze: id => ipcRenderer.invoke("workflow:reanalyze", id),
    applyTaskAction: batch => ipcRenderer.invoke("workflow:task-action", batch || {}),
    subscribe: callback => { const listener = () => callback(); ipcRenderer.on("tasks:changed", listener); return () => ipcRenderer.removeListener("tasks:changed", listener); }
  },
  controlCenter: {
    openSession: () => ipcRenderer.invoke("control-center:open-session"),
    closeSession: sessionId => ipcRenderer.invoke("control-center:close-session", sessionId),
    overview: sessionId => ipcRenderer.invoke("control-center:overview", sessionId),
    detail: (sessionId, taskId) => ipcRenderer.invoke("control-center:detail", sessionId, taskId),
    section: (sessionId, taskId, section, options = {}) => ipcRenderer.invoke("control-center:section", sessionId, taskId, section, options),
    openMaterial: (sessionId, taskId, reference = {}) => ipcRenderer.invoke("control-center:open-material", sessionId, taskId, reference),
    command: (sessionId, request) => ipcRenderer.invoke("control-center:command", sessionId, request || {}),
    subscribe: callback => { const listener = (_event, payload) => callback(payload); ipcRenderer.on("control-center:changed", listener); return () => ipcRenderer.removeListener("control-center:changed", listener); }
  },
  projectCenter: {
    catalog: () => ipcRenderer.invoke("project-center:catalog"),
    startupReady: () => ipcRenderer.invoke("project-center:startup-ready"),
    openSession: async (projectId,options={}) => {const value=await ipcRenderer.invoke("project-center:open-session", projectId || null,{presentationOnly:options.presentationOnly===true}),binding=value?.projectBinding;if(value?.projectCenterSessionId&&binding?.projectId&&Number.isInteger(binding.contextEpoch))nativeProjectSessions.set(value.projectCenterSessionId,{...binding});return value;},
    closeSession: async sessionId => {const result=await projectSessionInvoke("project-center:close-session",sessionId);nativeProjectSessions.delete(sessionId);return result;},
    screenRead: (sessionId, request) => projectSessionInvoke("project-center:screen-read",sessionId,request),
    cancelScreenRead: readId => nativeIpcRenderer.send("workspace:cancel-project-screen-read",readId),
    overview: (sessionId, options) => options ? projectSessionInvoke("project-center:overview", sessionId, options) : projectSessionInvoke("project-center:overview", sessionId),
    executionContext: sessionId => projectSessionInvoke("project-center:execution-context", sessionId),
    controlExecution: (sessionId,request) => projectSessionInvoke("project-center:execution-control",sessionId,request),
    createTaskDraft: (sessionId,request) => projectSessionInvoke("project-center:create-task-draft",sessionId,request||{}),
    receiveChatTransfer: (sessionId,taskId,request) => projectSessionInvoke("project-center:add-chat-transfer",sessionId,taskId,request||{}),
    chatTransferReceiptReadonly: (sessionId,taskId,request) => projectSessionInvoke("project-center:get-chat-transfer-receipt",sessionId,taskId,request||{}),
    readChatMaterial: (sessionId,taskId,request) => projectSessionInvoke("project-center:read-chat-material",sessionId,taskId,request||{}),
    trash: sessionId => projectSessionInvoke("project-center:trash", sessionId),
    detail: (sessionId, taskId) => projectSessionInvoke("project-center:detail", sessionId, taskId),
    journalPage: (sessionId, taskId, options = {}) => projectSessionInvoke("project-center:journal-page", sessionId, taskId, options),
    journalFile: (sessionId, taskId, options = {}) => projectSessionInvoke("project-center:journal-file", sessionId, taskId, options),
    section: (sessionId, taskId, section, options = {}) => projectSessionInvoke("project-center:section", sessionId, taskId, section, options),
    settings: (sessionId, taskId = null) => projectSessionInvoke("project-center:settings", sessionId, taskId),
    prompts: (sessionId, taskId = null) => projectSessionInvoke("project-center:prompts", sessionId, taskId),
    savePrompt: (sessionId, request) => projectSessionInvoke("project-center:save-prompt", sessionId, request || {}),
    previewPromptBundle: (sessionId, request) => projectSessionInvoke("project-center:preview-prompt-bundle", sessionId, request || {}),
    savePromptBundle: (sessionId, request) => projectSessionInvoke("project-center:save-prompt-bundle", sessionId, request || {}),
    sendMessage: (sessionId, taskId, request) => projectSessionInvoke("project-center:send-message", sessionId, taskId, request || {}),
    stopReply: (sessionId, taskId, request) => projectSessionInvoke("project-center:stop-reply", sessionId, taskId, request || {}),
    saveSettings: (sessionId, request) => projectSessionInvoke("project-center:save-settings", sessionId, request || {}),
    patchSettings: (sessionId, request) => projectSessionInvoke("project-center:patch-settings", sessionId, request || {}),
    saveDocument: (sessionId, taskId, request) => projectSessionInvoke("project-center:save-document", sessionId, taskId, request || {}),
    openMap: sessionId => projectSessionInvoke("project-center:open-map", sessionId),
    openWorkspace: (sessionId, taskId, channel = "advisor") => projectSessionInvoke("project-center:open-workspace", sessionId, taskId, channel),
    command: (sessionId, request) => projectSessionInvoke("project-center:command", sessionId, request || {}),
    subscribe: callback => { const listener = (_event, payload) => callback(payload); ipcRenderer.on("project-center:changed", listener); return () => ipcRenderer.removeListener("project-center:changed", listener); },
    subscribeJournal: callback => { const listener = (_event, payload) => callback(payload); ipcRenderer.on("project-center:journal-changed", listener); return () => ipcRenderer.removeListener("project-center:journal-changed", listener); }
  },
  openFile: sourcePath => ipcRenderer.invoke("file:open", sourcePath),
  previewFile: sourcePath => ipcRenderer.invoke("file:preview", sourcePath),
  revealFile: sourcePath => ipcRenderer.invoke("file:reveal", sourcePath),
  openExternal: url => ipcRenderer.invoke("external:open", url),
  materials: {
    open: value => ipcRenderer.invoke("materials:open", value || {}),
    remove: value => ipcRenderer.invoke("materials:remove", value || {})
  },
  uiDesign: {
    executionContext: binding=>binding?invokeProjectBound(binding,'ui-design:execution-context'):ipcRenderer.invoke('ui-design:execution-context'),
    controlExecution: (request,binding)=>invokeProjectBound(binding,'ui-design:execution-command',request),
    overview: () => ipcRenderer.invoke("ui-design:overview"),
    create: request => ipcRenderer.invoke("ui-design:create", request || {}),
    detail: taskId => ipcRenderer.invoke("ui-design:detail", taskId),
    command: request => ipcRenderer.invoke("ui-design:command", request || {}),
    import: request => ipcRenderer.invoke("ui-design:import", request || {}),
    exportTask: taskId => ipcRenderer.invoke("ui-design:export-task", taskId),
    importTask: () => ipcRenderer.invoke("ui-design:import-task"),
    material: request => ipcRenderer.invoke("ui-design:material", request || {}),
    workingPreview: request => ipcRenderer.invoke("ui-design:working-preview", request || {}),
    subscribePreviewClosed: callback => {const listener=()=>callback();ipcRenderer.on("ui-design:preview-closed",listener);return()=>ipcRenderer.removeListener("ui-design:preview-closed",listener);},
    openWorkingPreview: request => ipcRenderer.invoke("ui-design:open-working-preview", request || {}),
    closeWorkingPreview: () => ipcRenderer.invoke("ui-design:close-working-preview"),
    subscribe: callback => {const listener = (_event, value) => callback(value); ipcRenderer.on("ui-design:changed", listener); return () => ipcRenderer.removeListener("ui-design:changed", listener);}
  },
  voice: {
    getState: () => ipcRenderer.invoke("voice:get-state"),
    saveSettings: payload => ipcRenderer.invoke("voice:save-settings", payload || {}),
    testKey: payload => ipcRenderer.invoke("voice:test-key", payload || {}),
    loadOpenRouterModels: payload => ipcRenderer.invoke("voice:openrouter-models", payload || {}),
    downloadModel: id => ipcRenderer.invoke("voice:model-download", id),
    cancelModelDownload: id => ipcRenderer.invoke("voice:model-cancel", id),
    removeModel: id => ipcRenderer.invoke("voice:model-remove", id),
    verifyModel: id => ipcRenderer.invoke("voice:model-verify", id),
    transcribe: payload => ipcRenderer.invoke("voice:transcribe", payload || {}),
    cancelTranscription: requestId => ipcRenderer.invoke("voice:cancel", requestId),
    synthesize: payload => ipcRenderer.invoke("voice:tts-synthesize", payload || {}),
    stopSynthesis: () => ipcRenderer.invoke("voice:tts-stop"),
    installTts: () => ipcRenderer.invoke("voice:tts-install"),
    cancelTtsInstallation: () => ipcRenderer.invoke("voice:tts-cancel-install"),
    onTtsInstallProgress: callback => {const listener=(_event,value)=>callback(value);ipcRenderer.on("voice:tts-install-progress",listener);return()=>ipcRenderer.removeListener("voice:tts-install-progress",listener);},
    onModelProgress: callback => {const listener=(_event,value)=>callback(value);ipcRenderer.on("voice:model-progress",listener);return()=>ipcRenderer.removeListener("voice:model-progress",listener);}
  },
  advisor: {
    readResultImages: payload => nativeIpcRenderer.invoke("advisor:read-result-images",payload||{}),
    getState: () => nativeIpcRenderer.invoke("advisor:get-state"),
    saveRecord: payload => nativeIpcRenderer.invoke("advisor:save-record",payload||{}),
    readQuestions: payload => nativeIpcRenderer.invoke("advisor:read-questions",payload||{}),
    answerInboxQuestion: payload => nativeIpcRenderer.invoke("advisor:answer-inbox-question",payload||{}),
    archiveRecord: payload => nativeIpcRenderer.invoke("advisor:archive-record",payload||{}),
    claimLiveNotification: payload => nativeIpcRenderer.invoke("advisor:claim-live-notification",payload||{}),
    acknowledgeNotification: payload => nativeIpcRenderer.invoke("advisor:ack-notification-presentation",payload||{}),
    finishSpokenNotification: payload => nativeIpcRenderer.invoke("advisor:finish-spoken-notification",payload||{}),
    finishLiveNotification: payload => nativeIpcRenderer.invoke("advisor:finish-live-notification",payload||{}),
    retryLiveNotification: payload => nativeIpcRenderer.invoke("advisor:retry-live-notification",payload||{}),
    markActivityDelivered: payload => nativeIpcRenderer.invoke("advisor:mark-activity-delivered",payload||{}),
    sendText: payload => nativeIpcRenderer.invoke("advisor:send-text", payload || {}),
    enqueueMessage: payload => nativeIpcRenderer.invoke("advisor:enqueue-message",payload||{}),
    controlMessageQueue: payload => nativeIpcRenderer.invoke("advisor:queue-control",payload||{}),
    resumeWakeQueue: () => nativeIpcRenderer.invoke("advisor:resume-wake-queue"),
    setAvailability: payload => nativeIpcRenderer.invoke("advisor:set-availability",payload||{}),
    readRoleChat: payload => nativeIpcRenderer.invoke("advisor:read-role-chat",payload||{}),
    sendRoleMessage: payload => nativeIpcRenderer.invoke("advisor:send-role-message",payload||{}),
    newAnalysis: payload => nativeIpcRenderer.invoke("advisor:new-analysis",payload||{}),
    attachMaterials: payload => nativeIpcRenderer.invoke("advisor:attach-materials",payload||{}),
    listMaterials: () => nativeIpcRenderer.invoke("advisor:list-materials"),
    newConversation: () => nativeIpcRenderer.invoke("advisor:new-conversation"),
    readConversationArchive: payload => nativeIpcRenderer.invoke("advisor:read-conversation-archive",payload||{}),
    startRealtime: payload => nativeIpcRenderer.invoke("advisor:start-realtime", payload || {}),
    appendRealtimeText: payload => nativeIpcRenderer.invoke("advisor:append-realtime-text", payload || {}),
    stopRealtime: payload => nativeIpcRenderer.invoke("advisor:stop-realtime", payload || {}),
    startLive: payload => nativeIpcRenderer.invoke("advisor:start-live", payload || {}),
    liveEvent: payload => nativeIpcRenderer.invoke("advisor:live-event", payload || {}),
    abandonLive: payload => nativeIpcRenderer.invoke("advisor:abandon-live", payload || {}),
    listWakeModels: () => nativeIpcRenderer.invoke("advisor:wake-models"),
    trainWakeModel: payload => nativeIpcRenderer.invoke("advisor:wake-train", payload),
    getWakeTraining: () => nativeIpcRenderer.invoke("advisor:wake-training-state"),
    cancelWakeTraining: () => nativeIpcRenderer.invoke("advisor:wake-training-cancel"),
    subscribeWakeTraining: listener => {const handler=(_event,value)=>listener(value);nativeIpcRenderer.on("advisor:wake-training-progress",handler);return ()=>nativeIpcRenderer.removeListener("advisor:wake-training-progress",handler);},
    overlayCommand:payload=>nativeIpcRenderer.invoke('advisor:overlay-command',payload||{}),
      subscribeOpenChat:callback=>{const handler=()=>callback();nativeIpcRenderer.on('advisor:open-chat',handler);return()=>nativeIpcRenderer.removeListener('advisor:open-chat',handler);},
      getUiPreferences:()=>nativeIpcRenderer.invoke('advisor:ui-preferences'),
      saveUiPreferences:payload=>nativeIpcRenderer.invoke('advisor:save-ui-preferences',payload||{}),
      saveVoiceSettings: payload => nativeIpcRenderer.invoke('advisor:save-voice-settings',payload||{}),
      voiceCommand: payload => nativeIpcRenderer.invoke('advisor:voice-command',payload||{}),
      getVoiceState: () => nativeIpcRenderer.invoke('advisor:voice-state'),
      subscribeVoiceState: callback => {const listener=(_event,value)=>callback(value);nativeIpcRenderer.on('advisor:voice-state',listener);return()=>nativeIpcRenderer.removeListener('advisor:voice-state',listener);},
      wakeStart: payload => nativeIpcRenderer.invoke("advisor:wake-start", payload || {}),
    wakeMode: payload => nativeIpcRenderer.invoke("advisor:wake-mode", payload || {}),
    wakeStop: () => nativeIpcRenderer.invoke("advisor:wake-stop"),
    wakeAudio: data => nativeIpcRenderer.send("advisor:wake-audio", data),
    subscribeWake: callback => {const listener=(_event,value)=>callback(value);nativeIpcRenderer.on("advisor:wake-event",listener);return()=>nativeIpcRenderer.removeListener("advisor:wake-event",listener);},
    stop: payload => nativeIpcRenderer.invoke("advisor:stop", payload || {}),
    setProfile: payload => nativeIpcRenderer.invoke("advisor:set-profile", payload || {}),
    setBehavior: payload => nativeIpcRenderer.invoke("advisor:set-behavior", payload || {}),
    listAnalystModels: () => nativeIpcRenderer.invoke("advisor:list-analyst-models"),
    mutateDocument: payload => nativeIpcRenderer.invoke("advisor:mutate-document", payload || {}),
    listAttachedScopes: () => nativeIpcRenderer.invoke("advisor:list-attached-scopes"),
    attachProject: payload => nativeIpcRenderer.invoke("advisor:attach-project", payload || {}),
    attachFolder: payload => nativeIpcRenderer.invoke("advisor:attach-folder", payload || {}),
    detachScope: payload => nativeIpcRenderer.invoke("advisor:detach-scope", payload || {}),
    overview: () => nativeIpcRenderer.invoke("advisor:overview"),
    runProjectAction: payload => nativeIpcRenderer.invoke("advisor:run-project-action", payload || {}),
    stopAction: payload => nativeIpcRenderer.invoke("advisor:stop-action", payload || {}),
    previewFullReset: () => nativeIpcRenderer.invoke("advisor:preview-full-reset"),
    confirmFullReset: payload => nativeIpcRenderer.invoke("advisor:confirm-full-reset", payload || {}),
    setHistoryRetention: payload => nativeIpcRenderer.invoke("advisor:set-history-retention", payload || {}),
    exportTimeline: () => nativeIpcRenderer.invoke("advisor:export-timeline"),
    subscribe: callback => {const listener=(_event,value)=>callback(value);nativeIpcRenderer.on("advisor:state",listener);return()=>nativeIpcRenderer.removeListener("advisor:state",listener);},
    subscribeMessage: callback => {const listener=(_event,value)=>callback(value);nativeIpcRenderer.on("advisor:message",listener);return()=>nativeIpcRenderer.removeListener("advisor:message",listener);},
    subscribeCompletedReply: callback => {const listener=(_event,value)=>callback(value);nativeIpcRenderer.on("advisor:completed-reply",listener);return()=>nativeIpcRenderer.removeListener("advisor:completed-reply",listener);},
    subscribeStream: callback => {const listener=(_event,value)=>callback(value);nativeIpcRenderer.on("advisor:stream",listener);return()=>nativeIpcRenderer.removeListener("advisor:stream",listener);},
    subscribeLiveTranscript: callback => {const listener=(_event,value)=>callback(value);nativeIpcRenderer.on("advisor:live-transcript",listener);return()=>nativeIpcRenderer.removeListener("advisor:live-transcript",listener);},
    subscribeAnalysisResult: callback => {const listener=(_event,value)=>callback(value);nativeIpcRenderer.on("advisor:analysis-result",listener);return()=>nativeIpcRenderer.removeListener("advisor:analysis-result",listener);}
  },
  connections: {
    getState: () => ipcRenderer.invoke("connections:get-state"),
    save: payload => ipcRenderer.invoke("connections:save", payload || {}),
    remove: payload => ipcRenderer.invoke("connections:remove", payload || {})
  },
  codex: {
    getStatus: () => ipcRenderer.invoke("codex:get-status"),
    testConnection: () => ipcRenderer.invoke("codex:test-connection"),
    startLogin: () => ipcRenderer.invoke("codex:start-login"),
    stop: () => ipcRenderer.invoke("codex:stop"),
    subscribeToStatus: callback => {
      const listener = (_event, status) => callback(status);
      ipcRenderer.on("codex:status", listener);
      return () => ipcRenderer.removeListener("codex:status", listener);
    },
    getChatState: () => ipcRenderer.invoke("codex:get-chat-state"),
    outgoingWorkspaceReadonly: (request,binding) => invokeProjectBound(binding,"codex:get-outgoing-workspace",request || {}),
    libraryStateReadonly: (request,binding) => invokeProjectBound(binding,'codex:get-library-state',request||{}),
    libraryPreviewReadonly: (request,binding) => invokeProjectBound(binding,'codex:get-library-preview',request||{}),
    clearChatLibrary: (request,binding) => invokeProjectBound(binding,'codex:clear-chat-library',request||{}),
    setLibraryRetention: (request,binding) => invokeProjectBound(binding,'codex:set-library-retention',request||{}),
    subscribeLibrary: callback=>{const listener=(_event,value)=>callback(value);nativeIpcRenderer.on('codex:library-changed',listener);return()=>nativeIpcRenderer.removeListener('codex:library-changed',listener);},
    ensureOutgoingWorkspace: (request,binding) => invokeProjectBound(binding,"codex:create-outgoing-workspace",request || {}),
    openOutgoingWorkspace: (request,binding) => invokeProjectBound(binding,"codex:open-outgoing-workspace",request || {}),
    transferPreviewReadonly: (request,binding) => invokeProjectBound(binding,"codex:get-transfer-preview",request || {}),
    capturedTransferReadonly: (request,binding) => invokeProjectBound(binding,"codex:get-captured-transfer",request || {}),
    advisorTransferTargetReadonly: binding=>invokeProjectBound(binding,'codex:get-advisor-transfer-target'),
    advisorTransferReceiptReadonly: (request,binding)=>invokeProjectBound(binding,'codex:get-advisor-transfer-receipt',request||{}),
    receiveAdvisorTransfer: (request,binding)=>invokeProjectBound(binding,'codex:add-advisor-transfer',request||{}),
    createTransferBundle: (request,binding) => invokeProjectBound(binding,"codex:create-transfer-bundle",request || {}),
    accountLimitsReadonly: () => nativeIpcRenderer.invoke("codex:account-limits-readonly"),
    subscribeAccountLimits: callback => {const listener=(_event,value)=>callback(value),generation=(_event,value)=>callback({accountGeneration:value?.generation??value?.accountGeneration,invalidate:true});nativeIpcRenderer.on("codex:account-limits-changed",listener);nativeIpcRenderer.on("account-generation:changed",generation);return ()=>{nativeIpcRenderer.removeListener("codex:account-limits-changed",listener);nativeIpcRenderer.removeListener("account-generation:changed",generation);};},
    resetRateLimit: () => ipcRenderer.invoke("codex:reset-rate-limit"),
    sendChatMessage: payload => ipcRenderer.invoke("codex:send-chat-message", payload),
    queueChatMessage: payload => ipcRenderer.invoke("codex:queue-chat-message", payload),
    releaseQueuedMessage: (queueId, conversationTarget=null) => ipcRenderer.invoke("codex:release-queued-message", queueId, conversationTarget),
    cancelQueuedSubmission: (queueId, conversationTarget=null) => ipcRenderer.invoke("codex:cancel-queued-submission", queueId, conversationTarget),
    steerQueuedMessage: (queueId, conversationTarget=null) => ipcRenderer.invoke("codex:steer-queued-message", queueId, conversationTarget),
    removeQueuedMessage: (queueId, conversationTarget=null) => ipcRenderer.invoke("codex:remove-queued-message", queueId, conversationTarget),
    removeActiveCanvasContext: value => ipcRenderer.invoke("codex:remove-active-canvas-context", value || {}),
    clearActiveCanvasContext: () => ipcRenderer.invoke("codex:clear-active-canvas-context"),
    clearAddedContext: expectedComposer => ipcRenderer.invoke("codex:clear-added-context",expectedComposer),
    beginQueuedMessageEdit: (queueId, conversationTarget=null) => ipcRenderer.invoke("codex:begin-queued-message-edit", queueId, conversationTarget),
    saveQueuedMessageEdit: (queueId, payload, conversationTarget=null) => ipcRenderer.invoke("codex:save-queued-message-edit", queueId, payload || {}, conversationTarget),
    cancelQueuedMessageEdit: (queueId, conversationTarget=null) => ipcRenderer.invoke("codex:cancel-queued-message-edit", queueId, conversationTarget),
    ordinaryDispatcherOverview: () => ipcRenderer.invoke("codex:ordinary-dispatcher-overview"),
    updateQueuedMessage: (queueId, payload) => ipcRenderer.invoke("codex:update-queued-message", queueId, payload || {}),
    chooseQueuedAttachments: queueId => ipcRenderer.invoke("codex:choose-queued-attachments", queueId),
    addQueuedAttachments: (queueId, paths) => ipcRenderer.invoke("codex:stage-queued-attachments", queueId, paths),
    removeQueuedAttachment: (queueId, attachmentId) => ipcRenderer.invoke("codex:remove-queued-attachment", queueId, attachmentId),
    resumeChatQueue: (conversationTarget=null) => ipcRenderer.invoke("codex:resume-chat-queue", conversationTarget),
    steerChatMessage: payload => ipcRenderer.invoke("codex:steer-chat-message", payload),
    getManagedMode: () => ipcRenderer.invoke("codex:get-managed-mode"),
    setManagedMode: patch => ipcRenderer.invoke("codex:set-managed-mode", patch),
    getProjectRules: () => ipcRenderer.invoke("codex:get-project-rules"),
    setProjectRules: value => ipcRenderer.invoke("codex:set-project-rules", value || {}),
    sendManagedMessage: payload => ipcRenderer.invoke("codex:send-managed-message", payload),
    stopChatTurn: (conversationTarget=null) => ipcRenderer.invoke("codex:stop-chat-turn", conversationTarget),
    operationAction: (operationId, action) => ipcRenderer.invoke("codex:operation-action", {operationId, action}),
    loadModels: () => ipcRenderer.invoke("codex:load-models"),
    updateSettings: patch => ipcRenderer.invoke("codex:update-settings", patch),
    chooseAttachments: expectedComposer => ipcRenderer.invoke("codex:choose-attachments",expectedComposer),
    addAttachments: (paths,expectedComposer) => ipcRenderer.invoke("codex:stage-attachments", paths,expectedComposer),
    listImplementationDocuments: () => ipcRenderer.invoke("codex:list-implementation-documents"),
    attachImplementationDocuments: (ids,expectedComposer) => ipcRenderer.invoke("codex:attach-implementation-documents", ids,expectedComposer),
    addClipboardImage: (dataUrl,expectedComposer) => ipcRenderer.invoke("codex:clipboard-image", dataUrl,expectedComposer),
    removeAttachment: (id,expectedComposer) => ipcRenderer.invoke("codex:remove-attachment", id,expectedComposer),
    clearAttachments: expectedComposer => ipcRenderer.invoke("codex:clear-attachments",expectedComposer),
    decideApproval: (id, decision) => ipcRenderer.invoke("codex:decide-approval", id, decision),
    newChat: () => ipcRenderer.invoke("codex:new-chat"),
    listChats: options => ipcRenderer.invoke("codex:list-chats", options),
    openChat: threadId => ipcRenderer.invoke("codex:open-chat", threadId),
    renameChat: title => ipcRenderer.invoke("codex:rename-chat", title),
    archiveChat: () => ipcRenderer.invoke("codex:archive-chat"),
    unarchiveChat: threadId => ipcRenderer.invoke("codex:unarchive-chat", threadId),
    deleteChat: () => ipcRenderer.invoke("codex:delete-chat"),
    renameThread: (threadId, title) => ipcRenderer.invoke("codex:rename-thread", threadId, title),
    archiveThread: threadId => ipcRenderer.invoke("codex:archive-thread", threadId),
    deleteThread: threadId => ipcRenderer.invoke("codex:delete-thread", threadId),
    restoreChat: () => ipcRenderer.invoke("codex:restore-chat"),
    restoreOrdinaryChat: () => ipcRenderer.invoke("codex:restore-ordinary-chat"),
    subscribeToChatState: callback => {
      const listener = (_event, state) => callback(state);
      ipcRenderer.on("codex:chat-state", listener);
      return () => ipcRenderer.removeListener("codex:chat-state", listener);
    },
    subscribeToChatPatch: callback => {
      const listener = (_event, patch) => callback(patch);
      ipcRenderer.on("codex:chat-patch", listener);
      return () => ipcRenderer.removeListener("codex:chat-patch", listener);
    }
  },
  ideaArchitect: {
    executionContext:binding=>binding?invokeProjectBound(binding,'idea-architect:execution-context'):ipcRenderer.invoke('idea-architect:execution-context'),
    controlExecution:(request,binding)=>invokeProjectBound(binding,'idea-architect:execution-command',request),
    subscribeExecution:callback=>{const listener=(_event,event)=>callback(event||{});ipcRenderer.on('idea-architect:execution-changed',listener);return()=>ipcRenderer.removeListener('idea-architect:execution-changed',listener);},
      list: payload => ipcRenderer.invoke("idea-architect:list", payload),
      catalog: payload => ipcRenderer.invoke("idea-architect:catalog", payload || {}),
      relatedGroups: payload => ipcRenderer.invoke("idea-architect:related-groups", payload),
    create: payload => ipcRenderer.invoke("idea-architect:create", payload),
    view: payload => ipcRenderer.invoke("idea-architect:view", payload),
    readScreen: payload => ipcRenderer.invoke("idea-architect:read-screen", payload),
    cancelScreen: epoch => ipcRenderer.invoke("idea-architect:cancel-screen", {epoch}),
    openScreenChat: payload => ipcRenderer.invoke("idea-architect:open-screen-chat", payload),
    openWorkspace: payload => ipcRenderer.invoke("idea-architect:open-workspace", payload),
    openStage: payload => ipcRenderer.invoke("idea-architect:open-stage", payload),
    documentRevision: payload => ipcRenderer.invoke("idea-architect:document-revision", payload),
    close: (target={}) => ipcRenderer.invoke("idea-architect:close",target),
    compactStageContext: payload => ipcRenderer.invoke("idea-architect:compact-stage-context", payload),
    send: payload => ipcRenderer.invoke("idea-architect:send", payload),
    messageStatus: payload => ipcRenderer.invoke("idea-architect:message-status", payload),
    checkStage: payload => ipcRenderer.invoke("idea-architect:check-stage", payload),
    createTechnical: payload => ipcRenderer.invoke("idea-architect:create-technical", payload),
    continuePhaseOperation: payload => ipcRenderer.invoke("idea-architect:continue-phase-operation", payload),
    cancelPhaseOperation: payload => ipcRenderer.invoke("idea-architect:cancel-phase-operation", payload),
    restartPhaseOperation: payload => ipcRenderer.invoke("idea-architect:restart-phase-operation", payload),
    createPlan: payload => ipcRenderer.invoke("idea-architect:create-plan", payload),
    continuePlan: payload => ipcRenderer.invoke("idea-architect:continue-plan", payload),
    planControl: payload => ipcRenderer.invoke("idea-architect:plan-control", payload),
    planView: payload => ipcRenderer.invoke("idea-architect:plan-view", payload),
    planProgress: payload => ipcRenderer.invoke("idea-architect:plan-progress", payload),
    planConversation: payload => ipcRenderer.invoke("idea-architect:plan-conversation", payload),
    openOrdinaryChat: payload => ipcRenderer.invoke("idea-architect:open-ordinary-chat", payload),
    openImplementationChat: payload => ipcRenderer.invoke("idea-architect:open-implementation-chat", payload),
    stopPhaseOperation: payload => ipcRenderer.invoke("idea-architect:stop-phase-operation", payload||{}),
      selectTechnical: payload => ipcRenderer.invoke("idea-architect:select-technical", payload),
      syncSubject: payload => ipcRenderer.invoke("idea-architect:sync-subject", payload),
    updateView: payload => ipcRenderer.invoke("idea-architect:update-view", payload),
    updateSettings: payload => ipcRenderer.invoke("idea-architect:update-settings", payload),
    previewWorkspaceDeletion:payload=>ipcRenderer.invoke('idea-architect:preview-workspace-deletion',payload),
    deleteWorkspace:payload=>ipcRenderer.invoke('idea-architect:delete-workspace',payload),
    archive: payload => ipcRenderer.invoke("idea-architect:archive", payload),
    updateFoundation: payload => ipcRenderer.invoke("idea-architect:update-foundation", payload),
    chooseFoundationMaterials: payload => ipcRenderer.invoke("idea-architect:choose-foundation-materials", payload),
    addFoundationMaterials: payload => ipcRenderer.invoke("idea-architect:add-foundation-materials", payload),
    removeFoundationMaterial: payload => ipcRenderer.invoke("idea-architect:remove-foundation-material", payload),
    foundationThumbnail: payload => ipcRenderer.invoke("idea-architect:foundation-thumbnail", payload),
    launchFoundation: payload => ipcRenderer.invoke("idea-architect:launch-foundation", payload),
    stopFoundationLaunch: payload => ipcRenderer.invoke("idea-architect:stop-foundation-launch", payload)
  },
  ideaExchange: {
    getState: payload => ipcRenderer.invoke("idea-exchange:get-state", payload || {}),
    listSnapshots: payload => ipcRenderer.invoke("idea-exchange:list-snapshots", payload || {}),
    createSnapshot: payload => ipcRenderer.invoke("idea-exchange:create-snapshot", payload || {}),
    prepareSnapshot: payload => ipcRenderer.invoke("idea-exchange:prepare-snapshot", payload || {}),
    commitSnapshot: payload => ipcRenderer.invoke("idea-exchange:commit-snapshot", payload || {}),
    excludeSnapshotFile: payload => ipcRenderer.invoke("idea-exchange:exclude-snapshot-file", payload || {}),
    restoreSnapshotFile: payload => ipcRenderer.invoke("idea-exchange:restore-snapshot-file", payload || {}),
    addSnapshotFiles: payload => ipcRenderer.invoke("idea-exchange:add-snapshot-files", payload || {}),
    snapshotFreshness: payload => ipcRenderer.invoke("idea-exchange:snapshot-freshness", payload || {}),
    snapshotDeleteImpact: payload => ipcRenderer.invoke("idea-exchange:snapshot-delete-impact", payload || {}),
    deleteSnapshot: payload => ipcRenderer.invoke("idea-exchange:delete-snapshot", payload || {}),
    startExportDraft: payload => ipcRenderer.invoke("idea-exchange:start-export-draft", payload),
    prepareExportPreview: payload => ipcRenderer.invoke("idea-exchange:prepare-export-preview", payload),
    writeExport: payload => ipcRenderer.invoke("idea-exchange:write-export", payload),
    copyExportFile: payload => ipcRenderer.invoke("idea-exchange:copy-export-file", payload),
    saveExportCopy: payload => ipcRenderer.invoke("idea-exchange:save-export-copy", payload),
    revealExportFile: payload => ipcRenderer.invoke("idea-exchange:reveal-export-file", payload),
    selectImportArchive: payload => ipcRenderer.invoke("idea-exchange:select-import-archive", payload),
    validateImport: payload => ipcRenderer.invoke("idea-exchange:validate-import", payload),
    resolveContentReview: payload => ipcRenderer.invoke("idea-exchange:resolve-content-review", payload),
    prepareDraftRecovery: payload => ipcRenderer.invoke("idea-exchange:prepare-draft-recovery", payload),
    prepareDraftRecoveryAI: payload => ipcRenderer.invoke("idea-exchange:prepare-draft-recovery-ai", payload),
    commitDraftRecovery: payload => ipcRenderer.invoke("idea-exchange:commit-draft-recovery", payload),
    commitDraftRecoveryAI: payload => ipcRenderer.invoke("idea-exchange:commit-draft-recovery-ai", payload),
    commitNewWorkspace: payload => ipcRenderer.invoke("idea-exchange:commit-new-workspace", payload),
    prepareReplacement: payload => ipcRenderer.invoke("idea-exchange:prepare-replacement", payload),
    prepareMerge: payload => ipcRenderer.invoke("idea-exchange:prepare-merge", payload),
    resolveConflict: payload => ipcRenderer.invoke("idea-exchange:resolve-conflict", payload),
    commitMerge: payload => ipcRenderer.invoke("idea-exchange:commit-merge", payload),
    retryFailed: payload => ipcRenderer.invoke("idea-exchange:retry-failed", payload),
    undoMerge: payload => ipcRenderer.invoke("idea-exchange:undo-merge", payload),
    cancel: payload => ipcRenderer.invoke("idea-exchange:cancel", payload)
  },
  clearProjectContext: () => ipcRenderer.invoke("project:clear-context"),
  getFilePath: file => electron.webUtils?.getPathForFile
    ? electron.webUtils.getPathForFile(file)
    : (file.path || "")
});
