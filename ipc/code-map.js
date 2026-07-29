"use strict";

const path=require("path");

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

function registerCodeMapIpc({ipcMain,service,getProjectRoot,requestTrashConfirmation}){
  if(!ipcMain||!service||typeof getProjectRoot!=="function")throw new Error("Code map IPC requires ipcMain, service, and getProjectRoot.");
  ipcMain.handle("code-map:status",async()=>service.status(getProjectRoot()));
  ipcMain.handle("code-map:prepare",async()=>{
    const root=getProjectRoot();
    await service.ensure(root);
    return service.status(root);
  });
  ipcMain.handle("code-map:load",async()=>service.load(getProjectRoot()));
  ipcMain.handle("code-map:project-tree",async()=>service.projectTree(getProjectRoot()));
  ipcMain.handle("code-map:load-descriptions",async()=>service.loadDescriptions(getProjectRoot()));
  ipcMain.handle("code-map:save-descriptions",async(_event,descriptions)=>service.saveDescriptions(getProjectRoot(),descriptions));
  ipcMain.handle("code-map:reconcile-descriptions",async()=>service.reconcileDescriptions(getProjectRoot()));
  ipcMain.handle("code-map:save-layout",async(_event,layout)=>service.saveLayout(getProjectRoot(),layout));
  ipcMain.handle("code-map:scan",async()=>service.scan(getProjectRoot()));
  ipcMain.handle("code-map:symbol-source",async(_event,symbolId)=>service.symbolSource(getProjectRoot(),symbolId));
  ipcMain.handle("code-map:read-source-file",async(_event,relativePath)=>service.readSourceFile(getProjectRoot(),relativePath));
  ipcMain.handle("code-map:read-project-file",async(_event,relativePath)=>service.readProjectFile(getProjectRoot(),relativePath));
  ipcMain.handle("code-map:create-project-item",async(_event,request)=>service.createProjectItem(getProjectRoot(),request));
  ipcMain.handle("code-map:move-project-item",async(_event,request)=>service.moveProjectItem(getProjectRoot(),request));
  ipcMain.handle("code-map:move-project-file",async(_event,request)=>service.moveProjectFile(getProjectRoot(),request));
  ipcMain.handle("code-map:save-text-file",async(_event,request)=>service.saveTextFile(getProjectRoot(),request));
  ipcMain.handle("code-map:save-text-draft",async(_event,request)=>service.saveTextDraft(getProjectRoot(),request));
  ipcMain.handle("code-map:save-source-file",async(_event,request)=>service.saveSourceFile(getProjectRoot(),request));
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
