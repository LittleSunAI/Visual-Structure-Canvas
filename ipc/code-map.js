"use strict";

const path=require("path");
const {classifySourcePath}=require("../implementation-map/source-policy");
const CREATE_ITEM_ERRORS=new Set([
  "ITEM_NAME_REQUIRED","ITEM_NAME_INVALID","ITEM_NAME_TOO_LONG","ITEM_NAME_CHARACTERS",
  "ITEM_NAME_ENDING","ITEM_NAME_RESERVED","PROJECT_ITEM_EXISTS"
]);
const SOURCE_SAVE_ERRORS=new Set(["SOURCE_CONFLICT"]);
const MOVE_ITEM_ERRORS=new Set(["PROJECT_MOVE_DESTINATION_EXISTS"]);

function sourceItem(result){
  if(result?.kind==="folder")return true;
  const kind=classifySourcePath(result.relativePath).kind;
  return kind==="source"||kind==="config"||kind==="unsupported-executable";
}

async function prepareProjectItemForTrash({service,projectRoot,request={}}){
  const relativePath=String(request.path||"").replace(/\\/g,"/").replace(/^\/+|\/+$/g,"");
  const kind=request.kind==="folder"?"directory":"file";
  if(!relativePath)throw new Error("Не указан объект для удаления.");
  if(relativePath==="capsules"||relativePath.startsWith("capsules/"))throw new Error("Служебные данные приложения нельзя удалять из карты проекта.");
  const tree=await service.projectTree(projectRoot);
  const entry=(tree.entries||[]).find(item=>item.path===relativePath&&item.type===kind);
  if(!entry)throw new Error("Выбранный объект уже отсутствует в проекте.");
  const absoluteRoot=path.resolve(projectRoot);
  const target=path.resolve(absoluteRoot,relativePath);
  if(target===absoluteRoot||!target.startsWith(`${absoluteRoot}${path.sep}`))throw new Error("Недопустимый путь удаления.");
  return {projectRoot:absoluteRoot,relativePath,kind,target};
}

function registerCodeMapIpc({ipcMain,service,getProjectRoot,requestTrashConfirmation,onSourceChanged=async()=>{}}){
  if(!ipcMain||!service||typeof getProjectRoot!=="function")throw new Error("Code map IPC requires ipcMain, service, and getProjectRoot.");
  ipcMain.handle("code-map:status",async()=>service.status(getProjectRoot()));
  ipcMain.handle("code-map:prepare",async()=>{
    const root=getProjectRoot();
    await service.ensure(root);
    return service.status(root);
  });
  ipcMain.handle("code-map:load",async()=>service.load(getProjectRoot()));
  const treeReads=new WeakMap();
  const stateFor=sender=>{
    let state=treeReads.get(sender);
    if(!state){state={reads:new Map(),cancelled:new Set()};treeReads.set(sender,state);sender.once("destroyed",()=>{for(const item of state.reads.values())item.abort();state.reads.clear();state.cancelled.clear();});}
    return state;
  };
  ipcMain.handle("code-map:project-tree",async(event,payload={})=>{
    if(!event?.sender)return service.projectTree(getProjectRoot());
    const sender=event.sender,requestId=String(payload.requestId||""),controller=new AbortController();
    const state=stateFor(sender),reads=state.reads;
    if(!requestId||requestId.length>200||reads.has(requestId))throw Error("Invalid project tree read identity.");
    if(state.cancelled.delete(requestId))controller.abort();
    reads.set(requestId,controller);
    try{return await service.projectTree(getProjectRoot(),{signal:controller.signal,includeFileMetadata:payload.includeFileMetadata!==false});}
    finally{reads.delete(requestId);}
  });
  ipcMain.handle("code-map:cancel-tree-reads",(event,payload={})=>{
    if(!event?.sender)return true;
    const state=stateFor(event.sender);
    for(const id of Array.isArray(payload.requestIds)?payload.requestIds.slice(0,1000):[]){const key=String(id);if(!key||key.length>200)continue;state.reads.get(key)?.abort();state.cancelled.add(key);}
    while(state.cancelled.size>1000)state.cancelled.delete(state.cancelled.values().next().value);
    return true;
  });
  ipcMain.handle("code-map:load-descriptions",async()=>service.loadDescriptions(getProjectRoot()));
  ipcMain.handle("code-map:save-descriptions",async(_event,descriptions)=>service.saveDescriptions(getProjectRoot(),descriptions));
  ipcMain.handle("code-map:reconcile-descriptions",async()=>service.reconcileDescriptions(getProjectRoot()));
  ipcMain.handle("code-map:save-layout",async(_event,layout)=>service.saveLayout(getProjectRoot(),layout));
  ipcMain.handle("code-map:scan",async()=>service.scan(getProjectRoot()));
  ipcMain.handle("code-map:symbol-source",async(_event,symbolId)=>service.symbolSource(getProjectRoot(),symbolId));
  ipcMain.handle("code-map:read-source-file",async(_event,relativePath)=>service.readSourceFile(getProjectRoot(),relativePath));
  ipcMain.handle("code-map:read-project-file",async(_event,relativePath)=>service.readProjectFile(getProjectRoot(),relativePath));
  const changed = async(operation,request,isChanged) => {
    const root=getProjectRoot(),result=await operation(root,request);
    if(isChanged(result))await onSourceChanged(root);
    return result;
  };
  const changedWithKnownError = (operation,request,isChanged,knownErrors)=>changed(async(root,payload)=>{
    try{return await operation(root,payload);}
    catch(error){
      if(!knownErrors.has(error?.code))throw error;
      // Electron propagates the diagnostic string without custom Error fields.
      throw Object.assign(new Error(`[Canvas Code Map:${error.code}] ${error.message}`,{cause:error}),{
        code:error.code,currentHash:error.currentHash
      });
    }
  },request,isChanged);
  const savedFile=(operation,request,isChanged)=>changedWithKnownError(operation,request,isChanged,SOURCE_SAVE_ERRORS);
  ipcMain.handle("code-map:create-project-item",async(_event,request)=>changedWithKnownError(service.createProjectItem.bind(service),request,result=>
    result.kind==="file"&&sourceItem(result),CREATE_ITEM_ERRORS));
  const movedSource = result => result.moved &&
    (sourceItem(result) || sourceItem({kind:result.kind,relativePath:result.sourcePath}));
  ipcMain.handle("code-map:move-project-item",async(_event,request)=>changedWithKnownError(service.moveProjectItem.bind(service),request,movedSource,MOVE_ITEM_ERRORS));
  ipcMain.handle("code-map:move-project-file",async(_event,request)=>changedWithKnownError(service.moveProjectFile.bind(service),request,movedSource,MOVE_ITEM_ERRORS));
  ipcMain.handle("code-map:save-text-file",async(_event,request)=>savedFile(service.saveTextFile.bind(service),request,result=>
    result.hash!==result.previousHash&&sourceItem(result)));
  ipcMain.handle("code-map:save-text-draft",async(_event,request)=>service.saveTextDraft(getProjectRoot(),request));
  ipcMain.handle("code-map:save-source-file",async(_event,request)=>savedFile(service.saveSourceFile.bind(service),request,result=>result.hash!==result.previousHash));
  ipcMain.handle("code-map:save-source-draft",async(_event,request)=>service.saveSourceDraft(getProjectRoot(),request));
  ipcMain.handle("code-map:rescan-source-file",async(_event,relativePath)=>service.rescanSourceFile(getProjectRoot(),relativePath));
  ipcMain.handle("code-map:run-export",async(_event,request)=>service.runExport(getProjectRoot(),request));
  ipcMain.handle("code-map:request-trash-project-item",async(_event,request={})=>{
    if(typeof requestTrashConfirmation!=="function")throw new Error("Подтверждение удаления недоступно.");
    const intent=await prepareProjectItemForTrash({service,projectRoot:getProjectRoot(),request});
    return requestTrashConfirmation(intent);
  });
}

module.exports={registerCodeMapIpc,prepareProjectItemForTrash};
