"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("fs/promises");
const os=require("os");
const path=require("path");
const {CodeMapService}=require("../code-map-service");
const {registerCodeMapIpc}=require("./code-map");
const {ProjectWorkspaceService}=require("../project-workspace-service");
const {ProjectContextService}=require("../codex/project-context-service");
const {constants:fsConstants}=require("fs");

function fakeIpcMain(){const handlers=new Map();return {handlers,handle:(channel,handler)=>handlers.set(channel,handler)};}

test("real application IPC prepares, scans, reads, and runs a new project",async t=>{
  const projectRoot=await fs.mkdtemp(path.join(os.tmpdir(),"vsc-code-map-ipc-"));t.after(()=>fs.rm(projectRoot,{recursive:true,force:true}));
  const workspace=new ProjectWorkspaceService({templatePath:path.join(__dirname,"..","system-template-codex")});
  const loaded=await workspace.loadProject(projectRoot);
  assert.equal(loaded.paths.root,projectRoot);
  assert.ok(await fs.stat(loaded.paths.system));
  await fs.mkdir(path.join(projectRoot,"src"),{recursive:true});
  await fs.writeFile(path.join(projectRoot,"src","calculator.mjs"),`export function sum(a,b){ return a+b; }\nexport function cube(value){ return value*value*value; }\nfunction privateValue(){ return 7; }\n`,"utf8");
  const context=new ProjectContextService({fs,path,fsConstants});
  await context.setProjectPath(projectRoot,{codexWorkingDirectory:workspace.paths(projectRoot).system});
  const ipcMain=fakeIpcMain();
  const confirmationRequests=[];
  registerCodeMapIpc({
    ipcMain,
    service:new CodeMapService(),
    getProjectRoot:()=>context.getContext().currentProjectDirectory,
    requestTrashConfirmation:async intent=>{
      confirmationRequests.push(intent);
      return {pending:true};
    }
  });
  assert.equal((await ipcMain.handlers.get("code-map:status")()).exists,false);
  assert.equal((await ipcMain.handlers.get("code-map:prepare")()).status,"not-scanned");
  await ipcMain.handlers.get("code-map:save-layout")(null,{nodes:{project:{x:20,y:30,pinned:true}},codeMap:{expandedIds:["project"],edgeMode:"all"}});
  assert.equal((await ipcMain.handlers.get("code-map:load")()).layout.codeMap.edgeMode,"all");
  const index=await ipcMain.handlers.get("code-map:scan")();
  assert.equal(index.status,"ready");
  const sum=index.symbols.find(item=>item.name==="sum");
  const privateValue=index.symbols.find(item=>item.name==="privateValue");
  assert.match((await ipcMain.handlers.get("code-map:symbol-source")(null,sum.id)).source,/function sum/);
  const opened=await ipcMain.handlers.get("code-map:read-source-file")(null,"src/calculator.mjs");
  const createdFolder=await ipcMain.handlers.get("code-map:create-project-item")(null,{parentPath:"src",name:"generated",kind:"folder"});
  const createdFile=await ipcMain.handlers.get("code-map:create-project-item")(null,{parentPath:"src/generated",name:"notes.md",kind:"file"});
  assert.equal(createdFolder.relativePath,"src/generated");
  assert.equal(createdFile.relativePath,"src/generated/notes.md");
  assert.equal(await fs.readFile(path.join(projectRoot,"src","generated","notes.md"),"utf8"),"");
  await fs.mkdir(path.join(projectRoot,"archive"),{recursive:true});
  const movedFile=await ipcMain.handlers.get("code-map:move-project-file")(null,{sourcePath:"src/generated/notes.md",destinationDirectory:"archive"});
  assert.equal(movedFile.relativePath,"archive/notes.md");
  assert.equal(await fs.readFile(path.join(projectRoot,"archive","notes.md"),"utf8"),"");
  await assert.rejects(()=>fs.stat(path.join(projectRoot,"src","generated","notes.md")),{code:"ENOENT"});
  const movedFolder=await ipcMain.handlers.get("code-map:move-project-item")(null,{kind:"folder",sourcePath:"src/generated",destinationDirectory:"archive"});
  assert.equal(movedFolder.relativePath,"archive/generated");
  assert.ok(await fs.stat(path.join(projectRoot,"archive","generated")));
  const saved=await ipcMain.handlers.get("code-map:save-source-file")(null,{relativePath:"src/calculator.mjs",content:opened.content.replace("a+b","a + b"),expectedHash:opened.hash});
  assert.equal(saved.ok,true);
  const rescanned=await ipcMain.handlers.get("code-map:rescan-source-file")(null,"src/calculator.mjs");
  assert.equal(rescanned.status,"ready");
  assert.deepEqual(await ipcMain.handlers.get("code-map:run-export")(null,{symbolId:sum.id,args:[12,30]}),{ok:true,value:42});
  await assert.rejects(()=>ipcMain.handlers.get("code-map:run-export")(null,{symbolId:privateValue.id,args:[]}),/только экспортированную функцию/);
  const deleteFixture=path.join(projectRoot,"delete-via-ipc.txt");
  await fs.writeFile(deleteFixture,"temporary\n","utf8");
  const requested=await ipcMain.handlers.get("code-map:request-trash-project-item")(null,{path:"delete-via-ipc.txt",kind:"file"});
  assert.deepEqual(requested,{pending:true});
  assert.deepEqual(confirmationRequests,[{projectRoot,relativePath:"delete-via-ipc.txt",kind:"file",target:deleteFixture}]);
  assert.ok(await fs.stat(deleteFixture),"requesting confirmation must not delete the file");
  await assert.rejects(()=>ipcMain.handlers.get("code-map:request-trash-project-item")(null,{path:"../outside.txt",kind:"file"}),/отсутствует|Недопустимый/);
});
