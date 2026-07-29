const {app, BrowserWindow, dialog, ipcMain, shell, Menu, autoUpdater, crashReporter} = require("electron");
const fs = require("fs/promises");
const fsSync = require("fs");
const {constants: fsConstants} = require("fs");
const path = require("path");
const {randomUUID} = require("crypto");
const {CodexProcessManager} = require("./codex/process-manager");
const {CodexConnectionService} = require("./codex/connection-service");
const {ProjectContextService} = require("./codex/project-context-service");
const {CodexChatService} = require("./codex/chat-service");
const {CodexSettingsService} = require("./codex/codex-settings-service");
const {ModelCatalogService} = require("./codex/model-catalog-service");
const {PermissionPolicyService} = require("./codex/permission-policy-service");
const {AttachmentService} = require("./codex/attachment-service");
const {DocumentExtractionService} = require("./codex/document-extraction-service");
const {ApprovalService} = require("./codex/approval-service");
const {ThreadRegistry} = require("./codex/thread-registry");
const {ThreadHistoryService} = require("./codex/thread-history-service");
const {ThreadEventRouter} = require("./codex/thread-event-router");
const {CanvasContextService} = require("./codex/canvas-context-service");
const {CODEX_CONFIG} = require("./codex/config");
const {registerCodexIpc} = require("./ipc/codex");
const {registerCodeMapIpc} = require("./ipc/code-map");
const {ProjectWorkspaceService} = require("./project-workspace-service");
const {TaskExecutionService} = require("./task-execution-service");
const {createManagedTaskExecutor} = require("./managed-task-executor");
const {TaskProjectionService} = require("./task-projection-service");
const {LlmActivityService} = require("./llm-activity-service");
const {CodeMapService} = require("./code-map-service");
const {ApplicationLogService} = require("./application-log-service");
const {RecoveryService,GitChangeService,AiSafetyService,ReleaseService}=require("./productivity-service");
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
const automationUserData=process.env.VSC_UI_AUTOMATION==="1"
  ?path.resolve(process.env.VSC_TEST_USER_DATA||path.join(app.getPath("temp"),`visual-structure-canvas-test-${process.pid}`))
  :null;
app.setPath("userData",automationUserData||path.join(app.getPath("appData"),app.isPackaged ? "Visual Structure Canvas" : "Visual Structure Canvas-development"));
crashReporter.start({productName:"Visual Structure Canvas",companyName:"Visual Structure Canvas",submitURL:"",uploadToServer:false,compress:true});
let mainWindow = null;
let mainTitleBarTheme = {color:"#151c2e",symbolColor:"#eef3ff"};
let codexConnectionService = null;
let projectContextService = null;
let codexChatService = null;
let appIsQuitting = false;
let taskCenterWindow = null;
let journalWindow = null;
let taskExecutionService = null;
let taskProjectionService = null;
let llmActivityService = null;
let applicationLogService = null;
let recoveryService = null;
let gitChangeService = null;
let aiSafetyService = null;
let releaseService = null;
let updateCheckPromise = null;
let deleteConfirmationWindow = null;
const directChatActivities = new Map();
const codeMapDescriptionJobs = new Map();
const deleteConfirmationIntents = new Map();
const pendingJournalDiagnostics = new Map();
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
function bundledSystemTemplatePath(){
  return app.isPackaged
    ? path.join(process.resourcesPath, "app.asar.unpacked", "system-template-codex")
    : path.join(__dirname, "system-template-codex");
}
const workspaceService = new ProjectWorkspaceService({templatePath: bundledSystemTemplatePath()});
const codeMapService = new CodeMapService();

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
function attachmentCopyPath(node, asset){
  const nodeFolder=safeParts(node.title).join("_") || "file-capsule";
  const originalPath=safeParts(asset.relativePath || asset.name).join("/") || asset.name;
  return `capsules/documents/${nodeFolder}/${originalPath}`;
}
async function writeProjectState(projectRoot, projectJson){
  await fs.mkdir(projectRoot, {recursive:true});
  await fs.writeFile(path.join(projectRoot, "project.json"), projectJson, "utf8");
  await fs.writeFile(path.join(projectRoot, "README.txt"), "Проект Visual Structure Canvas. Откройте папку проекта через кнопку «Открыть проект». Документы находятся в папке documents.\n", "utf8");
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
  return entries.sort((left,right)=>left.relativePath.localeCompare(right.relativePath,undefined,{numeric:true,sensitivity:"base"}));
}
async function chooseProjectFolder(title){
  const choice=await dialog.showOpenDialog(mainWindow,{title,properties:["openDirectory","createDirectory"]});
  return choice.canceled||!choice.filePaths[0]?null:choice.filePaths[0];
}
function createWindow(){
  mainWindow = new BrowserWindow({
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
    app.quit();
  });
  mainWindow.on("closed", () => {mainWindow = null;});
}
function secureWindow(window){
  window.webContents.setWindowOpenHandler(({url})=>{if(/^https?:\/\//i.test(url))void shell.openExternal(url);return {action:"deny"};});
  window.webContents.on("will-navigate",(event,url)=>{if(url!==window.webContents.getURL())event.preventDefault();});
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
function applyMainTitleBarTheme(){
  if(!mainWindow||mainWindow.isDestroyed())return {applied:false};
  const zoomFactor=Math.max(.8,Math.min(1.3,Number(mainWindow.webContents.getZoomFactor())||1));
  return {applied:true,...mainTitleBarTheme,height:Math.round(30*zoomFactor)};
}
function createTaskCenterWindow(navigation=null){
  const navigate=window=>{
    if(!navigation||!Object.keys(navigation).length)return;
    const send=()=>{if(!window.isDestroyed())window.webContents.send("tasks:navigate",navigation);};
    if(window.webContents.isLoadingMainFrame())window.webContents.once("did-finish-load",send);else send();
  };
  if(taskCenterWindow && !taskCenterWindow.isDestroyed()){taskCenterWindow.show();taskCenterWindow.focus();navigate(taskCenterWindow);return taskCenterWindow;}
  taskCenterWindow = new BrowserWindow({width:1120,height:780,minWidth:840,minHeight:580,title:"Центр управления — Visual Structure Canvas",webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,preload:path.join(__dirname,"preload.js")}});
  secureWindow(taskCenterWindow);
  taskCenterWindow.loadFile(path.join(__dirname, "task-center.html"));
  navigate(taskCenterWindow);
  taskCenterWindow.on("closed",()=>{taskCenterWindow=null;});
  return taskCenterWindow;
}
function createJournalWindow(){
  if(journalWindow && !journalWindow.isDestroyed()){journalWindow.show();journalWindow.focus();return journalWindow;}
  journalWindow = new BrowserWindow({width:1080,height:760,minWidth:720,minHeight:500,title:"Журнал — Visual Structure Canvas",webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,preload:path.join(__dirname,"preload.js")}});
  secureWindow(journalWindow);
  journalWindow.loadFile(path.join(__dirname,"journal.html"));
  journalWindow.on("closed",()=>{journalWindow=null;});
  return journalWindow;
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
function notifyTasksChanged(){for(const window of BrowserWindow.getAllWindows())if(!window.isDestroyed())window.webContents.send("tasks:changed");}
function currentProjectRoot(){const root=projectContextService?.getContext().currentProjectDirectory;if(!root)throw new Error("Сначала выберите проект.");return root;}
function journal(input){
  const projectRoot=input?.projectRoot||projectContextService?.getContext().currentProjectDirectory||null;
  applicationLogService?.record({...input,projectRoot}).catch(()=>{});
}
function parseJsonFromModel(text){
  const source=String(text||"").trim();
  const fenced=source.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]?.trim()||source;
  const start=fenced.indexOf("{"),end=fenced.lastIndexOf("}");
  if(start<0||end<=start)throw new Error("Модель не вернула JSON описаний.");
  try{return JSON.parse(fenced.slice(start,end+1));}
  catch(error){throw new Error(`Модель вернула некорректный JSON: ${error.message}`);}
}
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

const hasSingleInstanceLock=app.requestSingleInstanceLock();
app.on("second-instance",()=>{if(mainWindow&&!mainWindow.isDestroyed()){if(mainWindow.isMinimized())mainWindow.restore();mainWindow.show();mainWindow.focus();}});
if(!hasSingleInstanceLock){app.quit();}else app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  const codexRuntimeDirectory = path.join(app.getPath("userData"), "codex-runtime");
  await fs.mkdir(codexRuntimeDirectory, {recursive: true});
  const codexProcessManager = new CodexProcessManager({workingDirectory: codexRuntimeDirectory});
  projectContextService = new ProjectContextService({fs, path, fsConstants});
  applicationLogService = new ApplicationLogService({
    fs,
    userDataPath: app.getPath("userData"),
    getProjectRoot: () => projectContextService?.getContext().currentProjectDirectory || null
  });
  recoveryService=new RecoveryService({userDataPath:app.getPath("userData"),maxHistory:40});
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
  const permissionPolicyService = new PermissionPolicyService({projectContextService});
  const attachmentService = new AttachmentService({userDataPath: app.getPath("userData"), extractor: new DocumentExtractionService()});
  const canvasContextService = new CanvasContextService();
  const approvalService = new ApprovalService({rpcProvider: () => codexConnectionService?.getRpc()});
  const threadRegistry = new ThreadRegistry({userDataPath: app.getPath("userData")});
  await Promise.all([
    applicationLogService.load(),
    settingsService.load(),
    threadRegistry.load(),
    recoveryService.beginSession()
  ]);
  applicationLogService.subscribe(change => {
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.webContents.send("journal:changed", change);
  });
  const threadHistoryService = new ThreadHistoryService({rpcProvider: () => codexConnectionService?.getRpc(), registry: threadRegistry, projectContextService});
  const threadEventRouter = new ThreadEventRouter();
  codexChatService = new CodexChatService({
    connectionService: codexConnectionService,
    projectContextService,
    config: CODEX_CONFIG,
    settingsService,
    modelCatalogService,
    permissionPolicyService,
    attachmentService,
    canvasContextService,
    approvalService,
    registry: threadRegistry,
    historyService: threadHistoryService,
    eventRouter: threadEventRouter
  });
  taskExecutionService = new TaskExecutionService({
    workspaceService,
    execute: createManagedTaskExecutor({workspaceService, projectContextService, codexChatService, config: CODEX_CONFIG})
  });
  taskProjectionService = new TaskProjectionService({workspaceService});
  llmActivityService = new LlmActivityService({workspaceService,onChanged:notifyTasksChanged});
  const runTrackedChatMessage=async payload=>{
    const root=currentProjectRoot(),catalog=modelCatalogService.getState(),text=String(payload?.text||"").trim(),modelId=catalog.selectedModelId||null,reasoningEffort=catalog.selectedReasoningEffort||null;
    const activity=await llmActivityService.start(root,{title:`Диалог: ${(text||"Контекст Canvas").replace(/\s+/g," ").slice(0,110)}`,description:text||"Запрос по выбранному контексту Canvas.",operationType:"codex-chat",operationLabel:"Диалог Codex",source:"codex-chat",modelId,reasoningEffort,accessMode:codexChatService.getAccessMode(),payload:{requestedAt:new Date().toISOString()}});
    directChatActivities.set(activity.id,root);notifyTasksChanged();
    try{
      const state=await codexChatService.sendMessage(payload),last=[...(state?.messages||[])].reverse().find(item=>item.role==="assistant"&&!item.streaming),turn=state?.lastTurn||{};
      const failed=state?.phase==="error";
      await llmActivityService.finish(root,activity.id,{status:failed?"failed":"completed",error:failed?(state?.error?.userMessage||state?.error?.technicalMessage||"Ошибка Codex"):null,summary:failed?"Запрос Codex завершился ошибкой.":String(last?.text||"Ответ получен.").slice(0,1200),threadId:turn.threadId||state?.activeThreadId||null,modelId:turn.modelId||modelId,reasoningEffort:turn.reasoningEffort||reasoningEffort,usage:turn.usage||null,total:1,completed:failed?0:1});
      return state;
    }catch(error){await llmActivityService.finish(root,activity.id,{status:"failed",error:String(error?.message||error),modelId,reasoningEffort,total:1,completed:0}).catch(()=>{});throw error;}
    finally{directChatActivities.delete(activity.id);notifyTasksChanged();}
  };
  const stopTrackedChat=async()=>{for(const taskId of directChatActivities.keys())llmActivityService.requestAction(taskId,"stop");return codexChatService.stopActiveTurn();};
  taskExecutionService.on("changed", state => {
    notifyTasksChanged();
    if (!state.active.length && BrowserWindow.getAllWindows().length === 0 && !appIsQuitting) app.quit();
  });
  codexConnectionService.on("rpc-ready", rpc => rpc.on("server-request", request => approvalService.handleRequest(request)));
  codexConnectionService.on("log", () => {});
  registerCodexIpc({
    ipcMain,
    getWindows: () => BrowserWindow.getAllWindows(),
    connectionService: codexConnectionService,
    chatService: codexChatService,
    sendChatMessage:runTrackedChatMessage,
    stopChatTurn:stopTrackedChat,
    dialog,
    getMainWindow: () => mainWindow
  });
  ipcMain.handle("codex:get-managed-mode", async () => {
    const root = projectContextService?.getContext().currentProjectDirectory;
    return root ? {...await workspaceService.getManagedMode(root), projectRoot: root} : {enabled: false, executionLevel: "work", modelTemplateId: "builtin-ordinary", verification: "standard", manualVerification: false, projectRoot: null};
  });
  ipcMain.handle("codex:set-managed-mode", async (_event, patch) => {
    const root = currentProjectRoot();
    const mode = await workspaceService.setManagedMode(root, patch || {});
    notifyTasksChanged();
    return {...mode, projectRoot: root};
  });
  ipcMain.handle("codex:send-managed-message", async (_event, payload) => {
    const root = currentProjectRoot();
    aiSafetyService.approve(root,{approvalId:payload?.approvalId,confirmed:Boolean(payload?.confirmed)});
    const mode = await workspaceService.getManagedMode(root);
    if (!mode.enabled) throw new Error("Сложный режим выключен.");
    const text = String(payload?.text || "").trim();
    const context = payload?.canvasContext || {};
    const attachments = codexChatService.takeAttachmentsForManagedTask();
    if (!text && !attachments.length && !(context.selectedCapsuleIds || []).length) throw new Error("Введите задачу, выберите капсулу или добавьте вложение.");
    const task = await workspaceService.createTask(root, {
      title: (text || "Задача по выбранным капсулам").replace(/\s+/g, " ").slice(0, 120),
      description: text || "Проанализировать выбранный контекст Canvas.",
      status: "queued",
      executionLevel: mode.executionLevel,
      modelTemplateId: mode.modelTemplateId,
      verification: mode.verification,
      capsuleIds: Array.isArray(context.selectedCapsuleIds) ? context.selectedCapsuleIds : [],
      attachments,
      action: "codex",
      payload: {origin: "codex-chat-managed-mode", canvasContext: context, manualVerification: mode.manualVerification, requestedAt: new Date().toISOString()}
    });
    journal({level:"important",category:"codex",action:"managed-task-created",message:"Создана управляемая задача из чата.",taskId:task.id,data:{executionLevel:task.executionLevel,modelTemplateId:task.modelTemplateId,verification:task.verification,manualVerification:mode.manualVerification}});
    notifyTasksChanged();
    const completed = await taskExecutionService.request(root, task.id);
    return {...codexChatService.getState(), managedTask: {id: completed.id, status: completed.status, executionLevel: completed.executionLevel, modelTemplateId: completed.modelTemplateId, verification: completed.verification}};
  });
  registerCodeMapIpc({
    ipcMain,
    service:codeMapService,
    getProjectRoot:currentProjectRoot,
    requestTrashConfirmation:openDeleteConfirmation
  });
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
  const descriptionJobKey = (scope,mode="project") => `${mode}:${scope?.kind || "project"}:${String(scope?.path || "")}`;
  const descriptionJobSnapshot = job => ({id:job.id,status:job.status,phase:job.phase || "queued",mode:job.mode==="code"?"code":"project",scope:job.scope,includeChanged:job.includeChanged!==false,modelId:job.modelId,reasoningEffort:job.reasoningEffort,startedAt:job.startedAt,updatedAt:job.updatedAt,metrics:job.metrics || {},error:job.error || null});
  const persistDescriptionJob = async (root, job) => {
    const store = await codeMapService.loadDescriptions(root);
    const key = descriptionJobKey(job.scope,job.mode);
    return codeMapService.saveDescriptions(root, {...store, jobs:{...(store.jobs || {}),[key]:descriptionJobSnapshot(job)}});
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
  const descriptionFilePrompt = ({root,file,preview,index,descriptions}) => {
    const excerpt=descriptionFileExcerpt(preview);
    const outline=descriptionFileOutline(index,file.path);
    const related=descriptionRelatedSummary(index,file.path,descriptions);
    return {
      characters:excerpt.content.length+(outline?.length || 0)+(related?.length || 0),
      text:[
        "Analyze exactly one project file for a code-map. This is read-only. Do not use tools, read other files, enumerate directories, or modify anything.",
        `Project root: ${root}`,
        `File: ${file.path}`,
        `Language: ${preview.language || file.language || "plaintext"}; size: ${preview.size || file.size || 0} bytes.`,
        "Return only valid JSON without Markdown in this exact shape:",
        '{"folders":[],"files":[{"path":"exact/project/relative/path","officialName":"exact file name","englishName":"short English name","russianName":"short Russian name","description":"3-4 concise Russian sentences about purpose and behavior","responsibilities":["up to five responsibilities"],"role":"short role"}]}',
        "Return exactly this file and no other objects. Do not list every function; summarize the module as a whole.",
        `STRUCTURAL OUTLINE:\n${outline || "(not available)"}`,
        `RELATED FILE SUMMARIES:\n${related || "(not available)"}`,
        `FILE CONTENT${excerpt.truncated?" (the middle was omitted)":""}:\n${excerpt.content || "(empty text file)"}`
      ].join("\n\n")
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
  const descriptionFolderPrompt = ({root,tree,folder,descriptions}) => {
    const context=descriptionChildContext(tree,folder.path,descriptions);
    return {
      characters:context.text.length,
      text:[
        "Describe exactly one project folder for a code-map. This is read-only. Do not use tools, read files, enumerate directories, or modify anything.",
        `Project root: ${root}`,
        `Folder path: ${folder.path || "(project root)"}`,
        `Exact folder name: ${folder.entry?.name || tree.rootName || "project"}`,
        "The direct children below were already analyzed. Build the folder description only from these compact summaries.",
        "Return only valid JSON without Markdown in this exact shape:",
        '{"folders":[{"path":"exact/project/relative/folder/path or empty string for project root","officialName":"exact folder name","englishName":"short English name","russianName":"short Russian name","description":"3-4 concise Russian sentences about purpose and contents","responsibilities":["up to five responsibilities"],"role":"short role"}],"files":[]}',
        `Return exactly the folder ${JSON.stringify(folder.path)} and no other objects.`,
        `DIRECT CHILDREN (${context.count}${context.truncated?", context truncated":""}):\n${context.text || "(empty folder)"}`
      ].join("\n\n")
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
    job.taskId=activity.id;await persistDescriptionJob(root,job);return job.taskId;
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
  const codeInsightPrompt=({root,file,preview,index})=>{
    const excerpt=descriptionFileExcerpt(preview),symbols=codeInsightSymbolsForFile(index,file.path),outline=symbols.map(item=>`${item.id}\t${item.kind}\t${item.qualifiedName||item.name}\t${item.signature||""}`).join("\n");
    return {
      characters:excerpt.content.length+outline.length,
      symbols,
      text:[
        "Analyze one source file for a visual code map. This is read-only. Do not use tools, read other files, enumerate directories, or modify anything.",
        `Project root: ${root}`,
        `File: ${file.path}`,
        `Language: ${preview.language||file.language||"plaintext"}; size: ${preview.size||file.size||0} bytes.`,
        "Explain the file and every listed symbol in concise, plain Russian. Classify purpose, not syntax.",
        "Allowed roleType values: ui, business, data, network, model, configuration, test, infrastructure, utility, unknown.",
        "Use unknown with low confidence when the purpose is ambiguous. Never invent missing behavior.",
        "Return only valid JSON without Markdown in this exact shape:",
        '{"file":{"path":"exact path","officialName":"exact file name","russianName":"short understandable Russian title","description":"1-3 concise sentences","roleType":"allowed value","confidence":"high|medium|low"},"symbols":[{"id":"exact listed id","officialName":"exact symbol name","russianName":"short understandable Russian title","description":"one concise sentence","roleType":"allowed value","confidence":"high|medium|low"}]}',
        "Return each listed symbol exactly once and keep its id unchanged.",
        `SYMBOLS TO CLASSIFY (${symbols.length}):\n${outline||"(no meaningful symbols; return an empty symbols array)"}`,
        `FILE CONTENT${excerpt.truncated?" (the middle was omitted)":""}:\n${excerpt.content||"(empty text file)"}`
      ].join("\n\n")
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
            const prompt=codeInsightPrompt({root,file,preview,index});
            await updateDescriptionJob(root,job,"model",{position,total:queue.length,current:{kind:"code",path:file.path},characters:prompt.characters,symbols:prompt.symbols.length});
            await ensureDescriptionActivity(root,job);const state=await codexChatService.sendTaskMessage({text:prompt.text},{modelId:job.modelId||catalog.selectedModelId,reasoningEffort:job.reasoningEffort||catalog.selectedReasoningEffort,accessMode:"readOnly",workingDirectory:root,turnTimeoutMs:CODEX_CONFIG.taskTurnTimeoutMs,signal:job.controller.signal});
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
              const prompt=descriptionFilePrompt({root,file:item.entry,preview,index,descriptions});
              await updateDescriptionJob(root,job,"model",{position,total:queue.length,current:{kind:item.kind,path:item.path},characters:prompt.characters});
              await ensureDescriptionActivity(root,job);const state=await codexChatService.sendTaskMessage({text:prompt.text},{modelId:job.modelId || catalog.selectedModelId,reasoningEffort:job.reasoningEffort || catalog.selectedReasoningEffort,accessMode:"readOnly",workingDirectory:root,turnTimeoutMs:CODEX_CONFIG.taskTurnTimeoutMs,signal:job.controller.signal});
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
            const prompt=descriptionFolderPrompt({root,tree,folder:item,descriptions});
            await updateDescriptionJob(root,job,"model",{position,total:queue.length,current:{kind:item.kind,path:item.path},characters:prompt.characters});
            await ensureDescriptionActivity(root,job);const state=await codexChatService.sendTaskMessage({text:prompt.text},{modelId:job.modelId || catalog.selectedModelId,reasoningEffort:job.reasoningEffort || catalog.selectedReasoningEffort,accessMode:"readOnly",workingDirectory:root,turnTimeoutMs:CODEX_CONFIG.taskTurnTimeoutMs,signal:job.controller.signal});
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
    }
    const completedAt=new Date().toISOString(),totalMs=Date.now()-Date.parse(job.startedAt);
    job.status="completed";job.phase="completed";job.updatedAt=completedAt;job.metrics={...(job.metrics || {}),completed:queue.length,processed,skipped,skippedChanged,failed,local,usage,errors,current:null,totalMs};
    await aiSafetyService.recordUsage(root,usage,{modelId:job.modelId,operation:job.mode==="code"?"code-description":"project-description"});
    descriptions=await codeMapService.reconcileDescriptions(root);
    descriptions=await codeMapService.saveDescriptions(root,{...descriptions,generatedAt:completedAt,modelId:job.modelId,reasoningEffort:job.reasoningEffort,jobs:{...(descriptions.jobs || {}),[descriptionJobKey(scope,"project")]:{...descriptionJobSnapshot({...job,scope}),completedAt}}});
    journal({level:failed?"error":"important",category:"code-map",action:"description-job-completed",message:failed?"Р Р°СЃС€РёС„СЂРѕРІРєР° Р·Р°РІРµСЂС€РµРЅР° СЃ РѕС‚РґРµР»СЊРЅС‹РјРё РѕС€РёР±РєР°РјРё.":"Р Р°СЃС€РёС„СЂРѕРІРєР° РєР°СЂС‚С‹ РєРѕРґР° Р·Р°РІРµСЂС€РµРЅР°.",projectRoot:root,data:{scope,modelId:job.modelId,reasoningEffort:job.reasoningEffort,metrics:job.metrics}});
    return descriptions;
  };
  ipcMain.handle("code-map:description-job-status",async()=>{
    const root=currentProjectRoot(),store=await codeMapService.loadDescriptions(root),active=codeMapDescriptionJobs.get(root);
    // Return the persisted store together with the live job.  A completed
    // job is removed from memory immediately, so this gives the renderer the
    // saved descriptions in the same refresh that reports completion.
    return {jobs:store.jobs || {},descriptions:store,active:active ? descriptionJobSnapshot(active) : null};
  });
  ipcMain.handle("code-map:description-job-start",async(_event,options={})=>{
    const root=currentProjectRoot();
    if(codeMapDescriptionJobs.has(root)) return {started:false,active:descriptionJobSnapshot(codeMapDescriptionJobs.get(root))};
    aiSafetyService.approve(root,{approvalId:options.approvalId,confirmed:Boolean(options.confirmed)});
    const tree=await codeMapService.projectTree(root),scope=validDescriptionScope(tree,options.scope || {}),catalog=modelCatalogService.getState(),mode=options.mode==="code"?"code":"project";
    const job={id:`code-map-description-${Date.now()}`,mode,scope,includeChanged:options.includeChanged!==false,status:"running",phase:"preparing",modelId:String(options.modelId || catalog.selectedModelId || ""),reasoningEffort:String(options.reasoningEffort || catalog.selectedReasoningEffort || ""),startedAt:new Date().toISOString(),updatedAt:new Date().toISOString(),metrics:{},controller:new AbortController(),requestedAction:null,error:null,taskId:null};
    codeMapDescriptionJobs.set(root,job);await persistDescriptionJob(root,job);
    journal({level:"work",category:"code-map",action:"description-job-started",message:mode==="code"?"Запущена отдельная расшифровка назначения кода.":"Запущена расшифровка файлов и папок карты кода.",projectRoot:root,data:{mode,scope,includeChanged:job.includeChanged,modelId:job.modelId,reasoningEffort:job.reasoningEffort}});
    job.promise=runCodeMapDescriptionJob(root,job).then(async result=>{if(job.taskId)await llmActivityService.finish(root,job.taskId,{status:"completed",total:job.metrics.total,completed:job.metrics.completed,usage:job.metrics.usage,modelId:job.modelId,reasoningEffort:job.reasoningEffort,summary:job.metrics.failed?`Расшифровка завершена: ${job.metrics.completed||0} объектов, ошибок ${job.metrics.failed}.`:`Расшифровка завершена: ${job.metrics.completed||0} объектов.`});return result;}).catch(async error=>{
      const status=job.requestedAction === "pause" ? "paused" : job.requestedAction === "stop" ? "stopped" : "failed";
      job.status=status;job.error=status === "failed" ? String(error?.message || error) : null;job.updatedAt=new Date().toISOString();
      await persistDescriptionJob(root,job);
      if(job.taskId){if(status==="paused")llmActivityService.requestAction(job.taskId,"pause");else if(status==="stopped")llmActivityService.requestAction(job.taskId,"stop");
      await llmActivityService.finish(root,job.taskId,{status:status==="failed"?"failed":"interrupted",error:job.error,total:job.metrics.total,completed:job.metrics.completed,usage:job.metrics.usage,modelId:job.modelId,reasoningEffort:job.reasoningEffort}).catch(()=>{});}
      journal({level:status === "failed" ? "error" : "important",category:"code-map",action:`description-job-${status}`,message:status === "failed" ? "Расшифровка карты кода завершилась ошибкой." : "Расшифровка карты кода остановлена.",projectRoot:root,data:{scope:job.scope,error:job.error}});
    }).finally(()=>codeMapDescriptionJobs.delete(root));
    return {started:true,active:descriptionJobSnapshot(job)};
  });
  ipcMain.handle("code-map:description-job-pause",async()=>{
    const root=currentProjectRoot(),job=codeMapDescriptionJobs.get(root);if(!job)return {changed:false};
    job.requestedAction="pause";job.status="pausing";job.updatedAt=new Date().toISOString();llmActivityService.requestAction(job.taskId,"pause");await persistDescriptionJob(root,job);job.controller.abort("pause");return {changed:true,active:descriptionJobSnapshot(job)};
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
  ipcMain.handle("recovery:save-snapshot",async(_event,payload={})=>recoveryService.saveSnapshot(currentProjectRoot(),payload.projectJson,{reason:payload.reason||"idle"}));
  ipcMain.handle("recovery:inspect",async(_event,payload={})=>recoveryService.inspect(currentProjectRoot(),payload.durableProjectJson||""));
  ipcMain.handle("recovery:read",async(_event,id)=>recoveryService.readSnapshot(currentProjectRoot(),id||null));
  ipcMain.handle("recovery:discard",async()=>recoveryService.discard(currentProjectRoot()));
  ipcMain.handle("recovery:mark-durable",async(_event,projectJson)=>recoveryService.markDurable(currentProjectRoot(),projectJson));
  ipcMain.handle("recovery:save-source-draft",async(_event,payload={})=>recoveryService.saveSourceDraft(currentProjectRoot(),payload.relativePath,payload.content));
  ipcMain.handle("recovery:read-source-draft",async(_event,payload={})=>recoveryService.readSourceDraft(currentProjectRoot(),payload.relativePath,payload.currentHash));
  ipcMain.handle("recovery:discard-source-draft",async(_event,relativePath)=>recoveryService.discardSourceDraft(currentProjectRoot(),relativePath));
  ipcMain.handle("git:status",async()=>gitChangeService.status(currentProjectRoot()));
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
    const selected=await dialog.showSaveDialog(mainWindow,{title:"Сохранить пакет диагностики",defaultPath:`visual-structure-support-${new Date().toISOString().slice(0,10)}.json`,filters:[{name:"JSON",extensions:["json"]}]});
    if(selected.canceled||!selected.filePath)return {canceled:true};
    const data=await releaseService.supportData();await fs.writeFile(selected.filePath,JSON.stringify(data,null,2),"utf8");
    return {canceled:false,filePath:selected.filePath};
  });
  ipcMain.handle("journal:get", async () => ({...applicationLogService.summary(), projectRoot: projectContextService?.getContext().currentProjectDirectory || null}));
  ipcMain.handle("journal:open-window", async () => {createJournalWindow();journal({level:"work",category:"ui",action:"journal-opened",message:"Открыто отдельное окно журнала."});return {opened:true};});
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
    const selected = await dialog.showSaveDialog(owner, {title:"Экспорт журнала", defaultPath:`visual-structure-journal-${new Date().toISOString().slice(0,10)}.json`, filters:[{name:"JSON",extensions:["json"]}]});
    if (selected.canceled || !selected.filePath) return {canceled:true};
    const entries=await applicationLogService.listWithHistory({limit:2000});
    return {canceled:false, ...await applicationLogService.exportJson(selected.filePath,entries)};
  });
  ipcMain.handle("project:open", async (_event,requestedProjectRoot) => {
    let selected=null;
    const hasRequestedPath=typeof requestedProjectRoot==="string"&&path.isAbsolute(requestedProjectRoot);
    if(hasRequestedPath){
      try{
        const stat=await fs.stat(requestedProjectRoot);
        if(stat.isDirectory())selected=path.resolve(requestedProjectRoot);
      }catch(error){selected=null;}
    }
    if(!selected&&hasRequestedPath)return {canceled:true,missing:true};
    if(!selected)selected=await chooseProjectFolder("Открыть папку проекта");
    if(!selected)return {canceled:true};
    if(taskExecutionService?.hasActiveForOtherProject(selected))throw new Error("Дождитесь завершения выполняемой задачи или поставьте её на паузу перед переключением проекта.");
    const loaded=await workspaceService.loadProject(selected);
    await workspaceService.recoverInterruptedTasks(selected);
    const projectRoot=selected,projectJson=loaded.projectJson;
    const state=projectJson?JSON.parse(projectJson):{nodes:[]};
    if(projectJson&&(!state.nodes||!state.canvas))throw new Error("Invalid project structure");
    await projectContextService.setProjectPath(projectRoot,{codexWorkingDirectory:loaded.paths.system});
    journal({level:"important",category:"project",action:"opened",message:"Проект открыт.",projectRoot,data:{copiedSystemFiles:loaded.copiedSystemFiles}});
    const sourcePaths={};
    for(const node of state.nodes.filter(item=>Array.isArray(item.attachments)&&item.attachments.length)){
      for(const asset of node.attachments||[]){
        const source=path.resolve(projectRoot,...safeParts(attachmentCopyPath(node,asset)));
        try{await fs.access(source);sourcePaths[`${node.id}:${asset.id}`]=source;}
        catch(error){}
      }
    }
    notifyTasksChanged();
    return {canceled:false,projectRoot,projectJson,sourcePaths,initialized:true,migratedLegacy:loaded.migratedLegacy,systemFilesAdded:loaded.copiedSystemFiles};
  });
  ipcMain.handle("project:save", async (_event,payload) => {
    const projectRoot=payload.projectRoot||await chooseProjectFolder("Где сохранить проект");
    if(!projectRoot)return {canceled:true};
    await workspaceService.saveProject(projectRoot,payload.projectJson);
    const files=await syncProjectFiles(projectRoot,payload.files,false);
    await projectContextService.setProjectPath(projectRoot,{codexWorkingDirectory:workspaceService.paths(projectRoot).system});
    journal({level:"important",category:"project",action:"saved",message:"Проект сохранён.",projectRoot,data:files});
    notifyTasksChanged();
    return {canceled:false,projectRoot,...files};
  });
  ipcMain.handle("files:choose", async (_event,kind) => {
    const folder=kind==="folder";
    const choice=await dialog.showOpenDialog(mainWindow,folder?{
      title:"Выберите папку для файл-капсулы",
      properties:["openDirectory"]
    }:{
      title:"Выберите файлы для файл-капсулы",
      properties:["openFile","multiSelections"]
    });
    if(choice.canceled||!choice.filePaths.length)return [];
    if(folder)return folderEntries(choice.filePaths[0]);
    return Promise.all(choice.filePaths.map(sourcePath=>fileEntry(sourcePath)));
  });
  ipcMain.handle("project:export", async (_event, payload) => {
    const choice = await dialog.showOpenDialog(mainWindow,{
      title: "Выберите папку для полной копии проекта",
      properties: ["openDirectory", "createDirectory"]
    });
    if(choice.canceled || !choice.filePaths[0])return {canceled:true};
    // Экспорт всегда остаётся отдельной копией: текущий открытый проект не меняется.
    const projectRoot = choice.filePaths[0];
    await workspaceService.saveProject(projectRoot,payload.projectJson);
    await fs.writeFile(path.join(projectRoot,"project-manifest.json"),JSON.stringify({
      format:"visual-structure-canvas-export",
      exportedAt:new Date().toISOString(),
      documentsFolder:"capsules/documents",
      dependencies:(payload.files||[]).map(entry=>({path:entry.relativePath,source:entry.sourcePath||""}))
    },null,2),"utf8");
    const files=await syncProjectFiles(projectRoot,payload.files,true);
    return {canceled:false, projectRoot,...files};
  });
  ipcMain.handle("tasks:open-center",(_event,navigation)=>{createTaskCenterWindow(navigation&&typeof navigation==="object"?navigation:null);return {opened:true};});
  ipcMain.handle("tasks:choose-project",async()=>{
    const selected=await chooseProjectFolder("Выберите папку проекта для Центра управления");
    if(!selected)return {canceled:true};
    if(taskExecutionService?.hasActiveForOtherProject(selected))throw new Error("Дождитесь завершения выполняемой задачи или поставьте её на паузу перед переключением проекта.");
    const loaded=await workspaceService.loadProject(selected);await workspaceService.recoverInterruptedTasks(selected);
    await workspaceService.reconcileInterruptedManagedTasks(selected);
    await projectContextService.setProjectPath(selected,{codexWorkingDirectory:loaded.paths.system});
    notifyTasksChanged();
    return {canceled:false,projectRoot:selected,...loaded};
  });
  ipcMain.handle("tasks:connect-project",async(_event,projectRoot)=>{
    if(typeof projectRoot!=="string"||!path.isAbsolute(projectRoot))throw new Error("Project path must be absolute.");
    if(taskExecutionService?.hasActiveForOtherProject(projectRoot))throw new Error("Another project has an active task.");
    const loaded=await workspaceService.loadProject(projectRoot);
    await workspaceService.recoverInterruptedTasks(projectRoot);
    await workspaceService.reconcileInterruptedManagedTasks(projectRoot);
      await projectContextService.setProjectPath(projectRoot,{codexWorkingDirectory:loaded.paths.system});
      journal({level:"important",category:"project",action:"connected",message:"Проект подключён через рабочий интерфейс.",projectRoot,data:{copiedSystemFiles:loaded.copiedSystemFiles}});
      notifyTasksChanged();
    return {canceled:false,projectRoot,...loaded};
  });
  ipcMain.handle("tasks:list",async()=>workspaceService.listTasks(currentProjectRoot()));
  ipcMain.handle("tasks:overview",async()=>{
    const root=currentProjectRoot();
    await taskExecutionService.load(root);
    return taskProjectionService.overview(root,taskExecutionService.state(root));
  });
  ipcMain.handle("tasks:detail",async(_event,taskId)=>{
    const root=currentProjectRoot();
    return taskProjectionService.detail(root,taskId,taskExecutionService.state(root));
  });
  ipcMain.handle("tasks:queue-state",async()=>{
    const root=currentProjectRoot();
    return taskExecutionService.load(root);
  });
  ipcMain.handle("tasks:set-queue-paused",async(_event,paused)=>taskExecutionService.setQueuePaused(currentProjectRoot(),Boolean(paused)));
  ipcMain.handle("tasks:defaults",async()=>workspaceService.getDefaults(currentProjectRoot()));
  ipcMain.handle("tasks:update-defaults",async(_event,patch)=>{
    const result=await workspaceService.setDefaults(currentProjectRoot(),patch||{});notifyTasksChanged();return result;
  });
  ipcMain.handle("tasks:model-templates",async()=>workspaceService.getModelTemplates(currentProjectRoot()));
  ipcMain.handle("tasks:save-model-template",async(_event,input)=>{
    const result=await workspaceService.saveCustomModelTemplate(currentProjectRoot(),input||{});notifyTasksChanged();return result;
  });
  ipcMain.handle("tasks:create",async(_event,input)=>{
    const task=await workspaceService.createTask(currentProjectRoot(),input||{});
    journal({level:"important",category:"task",action:"created",message:`Создана задача: ${task.title}`,taskId:task.id,data:{executionLevel:task.executionLevel,verification:task.verification,modelTemplateId:task.modelTemplateId}});
    notifyTasksChanged();return task;
  });
  ipcMain.handle("tasks:update",async(_event,taskId,patch)=>{
    const task=await workspaceService.updateTask(currentProjectRoot(),taskId,patch||{});
    journal({level:"work",category:"task",action:"updated",message:`Обновлена задача: ${task.title}`,taskId,data:{fields:Object.keys(patch||{})}});
    notifyTasksChanged();return task;
  });
  ipcMain.handle("tasks:update-plan",async(_event,taskId,input)=>{
    const plan=await workspaceService.updateTaskPlan(currentProjectRoot(),taskId,input||{});
    journal({level:"important",category:"task",action:"plan-revised",message:`План задачи обновлён: ревизия ${plan.revision}.`,taskId,data:{revision:plan.revision,steps:plan.steps.length}});
    notifyTasksChanged();return plan;
  });
  ipcMain.handle("tasks:update-stage-route",async(_event,taskId,stageId,input)=>{
    const task=await workspaceService.updateTaskStageRoute(currentProjectRoot(),taskId,stageId,input||{});
    journal({level:"important",category:"task",action:"stage-route-updated",message:`Обновлена модель будущего этапа ${stageId}.`,taskId,data:{stageId,modelId:input?.modelId,reasoningEffort:input?.reasoningEffort}});
    notifyTasksChanged();return task;
  });
  ipcMain.handle("tasks:update-stage-routes",async(_event,taskId,input)=>{
    const task=await workspaceService.updateTaskStageRoutes(currentProjectRoot(),taskId,input||{});
    journal({level:"important",category:"task",action:"model-route-applied",message:`Применён маршрут моделей задачи, ревизия ${task.agentPackRevision}.`,taskId,data:{modelTemplateId:task.modelTemplateId,stages:(input?.routes||[]).map(item=>item.stageId),revision:task.agentPackRevision}});
    notifyTasksChanged();return task;
  });
  ipcMain.handle("tasks:run-safe",async(_event,taskId)=>{
    const task=await workspaceService.runSafeTask(currentProjectRoot(),taskId);notifyTasksChanged();return task;
  });
  ipcMain.handle("tasks:reopen-incomplete",async(_event,taskId)=>{
    const task=await workspaceService.reopenIncompleteTask(currentProjectRoot(),taskId);notifyTasksChanged();return task;
  });
  const trackedLlmControl=async(taskId,action)=>{
    const root=currentProjectRoot(),task=await workspaceService.findTask(root,taskId);
    if(!task)throw new Error("Task not found");
    if(task.action!=="llm")return null;
    if(task.status!=="running")return task;
    llmActivityService.requestAction(taskId,action);
    const descriptionJob=[...codeMapDescriptionJobs.values()].find(item=>item.taskId===taskId);
    if(descriptionJob){
      descriptionJob.requestedAction=action;descriptionJob.status=action==="pause"?"pausing":"stopping";descriptionJob.updatedAt=new Date().toISOString();
      await persistDescriptionJob(root,descriptionJob);
      if(!descriptionJob.controller.signal.aborted)descriptionJob.controller.abort(action);
      return workspaceService.findTask(root,taskId);
    }
    if(directChatActivities.has(taskId)){
      await codexChatService.stopActiveTurn();
      return workspaceService.findTask(root,taskId);
    }
    return llmActivityService.finish(root,taskId,{status:action==="pause"?"paused":"interrupted"});
  };
  const rejectTrackedLlmRestart=async taskId=>{
    const task=await workspaceService.findTask(currentProjectRoot(),taskId);
    if(task?.action==="llm")throw new Error("Запись запроса к модели нельзя запускать повторно. Повторите действие в исходном разделе программы.");
    return task;
  };
  ipcMain.handle("tasks:send-to-codex",async(_event,taskId)=>{await rejectTrackedLlmRestart(taskId);journal({level:"important",category:"task",action:"started",message:"Задача отправлена в Codex.",taskId});return taskExecutionService.request(currentProjectRoot(),taskId);});
  ipcMain.handle("tasks:pause",async(_event,taskId)=>{const tracked=await trackedLlmControl(taskId,"pause");journal({level:"important",category:"task",action:"paused",message:"Задача поставлена на паузу.",taskId});return tracked||taskExecutionService.pause(currentProjectRoot(),taskId);});
  ipcMain.handle("tasks:stop",async(_event,taskId)=>{const tracked=await trackedLlmControl(taskId,"stop");journal({level:"important",category:"task",action:"stopped",message:"Задача остановлена.",taskId});return tracked||taskExecutionService.stop(currentProjectRoot(),taskId);});
  ipcMain.handle("tasks:cancel",async(_event,taskId)=>{const tracked=await trackedLlmControl(taskId,"stop");return tracked||taskExecutionService.cancel(currentProjectRoot(),taskId);});
  ipcMain.handle("tasks:retry",async(_event,taskId)=>{await rejectTrackedLlmRestart(taskId);return taskExecutionService.retry(currentProjectRoot(),taskId);});
  ipcMain.handle("tasks:reorder",async(_event,taskId,queuePosition)=>{
    const task=await workspaceService.updateTask(currentProjectRoot(),taskId,{queuePosition:Number(queuePosition)||Date.now()});
    notifyTasksChanged();
    return task;
  });
  ipcMain.handle("tasks:approve-execution",async(_event,taskId)=>{
    const root=currentProjectRoot(), task=await workspaceService.findTask(root,taskId);if(!task)throw new Error("Task not found");
    if(task.action==="llm")throw new Error("Запись запроса к модели не требует подтверждения выполнения.");
    if(task.status!=="waiting")throw new Error("Подтверждать можно только задачу, ожидающую решения.");
    await workspaceService.updateTask(root,taskId,{status:"queued",execution:{...(task.execution||{}),approvedAt:new Date().toISOString(),phase:"queued_for_execution"}});notifyTasksChanged();return taskExecutionService.request(root,taskId);
  });
  ipcMain.handle("file:open", async (_event, sourcePath) => shell.openPath(sourcePath));
  ipcMain.handle("file:preview", async (_event, sourcePath) => codeMapService.readExternalFile(sourcePath));
  ipcMain.handle("file:reveal", async (_event, sourcePath) => {shell.showItemInFolder(sourcePath);return "";});
  ipcMain.handle("external:open", async (_event, url) => {
    const value=String(url||"").trim();
    if(!/^https?:\/\//i.test(value))throw new Error("Only http(s) links are supported.");
    await shell.openExternal(value);
  });
  ipcMain.handle("project:clear-context", () => projectContextService.clear());
  createWindow();
  app.on("activate", () => {if(BrowserWindow.getAllWindows().length === 0)createWindow();});
}).catch(error=>{
  recordStartupFailure(error);
  try{dialog.showErrorBox("Ошибка запуска","Приложение не смогло запуститься. Подробности записаны в startup-errors.log.");}catch(dialogError){}
  app.quit();
});
app.on("window-all-closed", () => {if(process.platform !== "darwin")app.quit();});
async function shutdownTrackedLlmActivities(){
  const pending=[];
  for(const [taskId,projectRoot] of directChatActivities){
    llmActivityService?.requestAction(taskId,"stop");
    if(llmActivityService)pending.push(llmActivityService.finish(projectRoot,taskId,{status:"interrupted",summary:"Запрос остановлен при закрытии программы."}));
  }
  for(const job of codeMapDescriptionJobs.values()){
    job.requestedAction="stop";job.status="stopping";job.updatedAt=new Date().toISOString();
    if(job.taskId)llmActivityService?.requestAction(job.taskId,"stop");
    if(!job.controller?.signal?.aborted)job.controller?.abort("stop");
    if(job.promise)pending.push(job.promise);
  }
  await Promise.allSettled(pending);
}
app.on("before-quit", event => {
  if(appIsQuitting)return;
  event.preventDefault();
  appIsQuitting=true;
  Promise.all([shutdownTrackedLlmActivities(),taskExecutionService?.shutdown(),recoveryService?.endSession(),codexChatService?.dispose(),codexConnectionService?.stop()])
    .catch(error => console.error("[Codex] Shutdown failed", error))
    .finally(() => app.quit());
});
