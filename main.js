const {app, BrowserWindow, dialog, ipcMain, shell} = require("electron");
const fs = require("fs/promises");
const path = require("path");
app.setName("Visual Structure Canvas");
app.setPath("userData",path.join(app.getPath("appData"),"Visual Structure Canvas"));
let mainWindow = null;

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
  return `documents/${nodeFolder}/${originalPath}`;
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
async function folderEntries(root,current=root,entries=[]){
  const items=await fs.readdir(current,{withFileTypes:true});
  for(const item of items){
    const fullPath=path.join(current,item.name);
    if(item.isDirectory())await folderEntries(root,fullPath,entries);
    else if(item.isFile())entries.push(await fileEntry(fullPath,path.relative(root,fullPath)));
  }
  return entries;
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
    title: "Visual Structure Canvas",
    webPreferences: {contextIsolation:true, sandbox:false, preload:path.join(__dirname, "preload.js")}
  });
  mainWindow.loadFile("index.html");
  mainWindow.on("closed", () => {mainWindow = null;});
}

app.whenReady().then(() => {
  ipcMain.handle("project:open", async () => {
    const selected=await chooseProjectFolder("Открыть папку проекта");
    if(!selected)return {canceled:true};
    const candidates=[selected,path.join(selected,"companion_project")];
    let projectRoot=null, projectJson="";
    for(const candidate of candidates){
      try{projectJson=await fs.readFile(path.join(candidate,"project.json"),"utf8");projectRoot=candidate;break;}
      catch(error){}
    }
    if(!projectRoot)throw new Error("project.json not found");
    const state=JSON.parse(projectJson);
    if(!state.nodes||!state.canvas)throw new Error("Invalid project structure");
    const sourcePaths={};
    for(const node of state.nodes.filter(item=>item.fileCapsule)){
      for(const asset of node.attachments||[]){
        const source=path.resolve(projectRoot,...safeParts(attachmentCopyPath(node,asset)));
        try{await fs.access(source);sourcePaths[`${node.id}:${asset.id}`]=source;}
        catch(error){}
      }
    }
    return {canceled:false,projectRoot,projectJson,sourcePaths};
  });
  ipcMain.handle("project:save", async (_event,payload) => {
    const projectRoot=payload.projectRoot||await chooseProjectFolder("Где сохранить проект");
    if(!projectRoot)return {canceled:true};
    await writeProjectState(projectRoot,payload.projectJson);
    const files=await syncProjectFiles(projectRoot,payload.files,false);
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
    await writeProjectState(projectRoot,payload.projectJson);
    await fs.writeFile(path.join(projectRoot,"project-manifest.json"),JSON.stringify({
      format:"visual-structure-canvas-export",
      exportedAt:new Date().toISOString(),
      documentsFolder:"documents",
      dependencies:(payload.files||[]).map(entry=>({path:entry.relativePath,source:entry.sourcePath||""}))
    },null,2),"utf8");
    const files=await syncProjectFiles(projectRoot,payload.files,true);
    return {canceled:false, projectRoot,...files};
  });
  ipcMain.handle("file:open", async (_event, sourcePath) => shell.openPath(sourcePath));
  ipcMain.handle("file:reveal", async (_event, sourcePath) => {shell.showItemInFolder(sourcePath);return "";});
  createWindow();
  app.on("activate", () => {if(BrowserWindow.getAllWindows().length === 0)createWindow();});
});
app.on("window-all-closed", () => {if(process.platform !== "darwin")app.quit();});
