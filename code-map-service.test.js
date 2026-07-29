"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("fs/promises");
const os=require("os");
const path=require("path");
const {CodeMapService,SCHEMA_VERSION}=require("./code-map-service");

async function temporaryProject(){return fs.mkdtemp(path.join(os.tmpdir(),"vsc-code-map-"));}
function removeTemporaryProject(root){return fs.rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100});}

test("creates a rebuildable code-map workspace without touching source files",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const source=path.join(root,"src","keep.js");await fs.mkdir(path.dirname(source),{recursive:true});await fs.writeFile(source,"export const keep = true;","utf8");
  const service=new CodeMapService();
  assert.deepEqual(await fs.readdir(root),["src"]);
  assert.equal((await service.status(root)).exists,false);
  assert.deepEqual(await fs.readdir(root),["src"]);
  const loaded=await service.load(root);
  assert.equal(loaded.index.status,"not-scanned");
  assert.equal(loaded.index.schemaVersion,SCHEMA_VERSION);
  assert.equal(await fs.readFile(source,"utf8"),"export const keep = true;");
  for(const file of [loaded.paths.index,loaded.paths.layout,loaded.paths.links,loaded.paths.config])assert.ok(await fs.stat(file));
});

test("builds a safe navigation tree without turning it into a second semantic index",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  await fs.mkdir(path.join(root,"src","empty"),{recursive:true});
  await fs.mkdir(path.join(root,"docs"),{recursive:true});
  await fs.mkdir(path.join(root,"node_modules","package"),{recursive:true});
  await fs.mkdir(path.join(root,"Система памяти и управления","rules"),{recursive:true});
  await fs.writeFile(path.join(root,"src","app.mjs"),"export const app=true;","utf8");
  await fs.writeFile(path.join(root,"docs","guide.md"),"# guide","utf8");
  await fs.writeFile(path.join(root,"archive.bin"),Buffer.from([0,1,2]));
  await fs.writeFile(path.join(root,"node_modules","package","hidden.js"),"export const hidden=true;","utf8");
  await fs.writeFile(path.join(root,"Система памяти и управления","rules","hidden.js"),"export const hidden=true;","utf8");
  const tree=await new CodeMapService().projectTree(root);
  assert.equal(tree.rootName,path.basename(root));
  assert.deepEqual(tree.entries.map(item=>item.path),["archive.bin","docs","docs/guide.md","src","src/app.mjs","src/empty"]);
  assert.equal(tree.entries.find(item=>item.path==="src/app.mjs").supported,true);
  assert.equal(typeof tree.entries.find(item=>item.path==="src/app.mjs").size,"number");
  assert.ok(tree.entries.find(item=>item.path==="src/app.mjs").mtimeMs>0);
  assert.equal(tree.entries.find(item=>item.path==="docs/guide.md").supported,false);
  assert.equal(tree.entries.find(item=>item.path==="archive.bin").language,null);
  assert.ok(!tree.entries.some(item=>item.path.includes("node_modules")||item.path.includes("Система памяти")));
});

test("safely creates project files and folders without overwriting or escaping the project",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const service=new CodeMapService();
  await fs.mkdir(path.join(root,"docs"),{recursive:true});
  const folder=await service.createProjectItem(root,{parentPath:"docs",name:"drafts",kind:"folder"});
  const file=await service.createProjectItem(root,{parentPath:"docs/drafts",name:"plan.md",kind:"file"});
  assert.deepEqual(folder,{ok:true,kind:"folder",parentPath:"docs",relativePath:"docs/drafts",name:"drafts"});
  assert.deepEqual(file,{ok:true,kind:"file",parentPath:"docs/drafts",relativePath:"docs/drafts/plan.md",name:"plan.md"});
  assert.equal(await fs.readFile(path.join(root,"docs","drafts","plan.md"),"utf8"),"");
  await fs.writeFile(path.join(root,"docs","keep.txt"),"keep","utf8");
  await assert.rejects(()=>service.createProjectItem(root,{parentPath:"docs",name:"keep.txt",kind:"file"}),/уже существует/);
  assert.equal(await fs.readFile(path.join(root,"docs","keep.txt"),"utf8"),"keep");
  await assert.rejects(()=>service.createProjectItem(root,{parentPath:"../outside",name:"escape.txt",kind:"file"}),/Недопустимый путь/);
  await assert.rejects(()=>service.createProjectItem(root,{parentPath:"docs",name:"../escape.txt",kind:"file"}),/запрещённые символы/);
  await assert.rejects(()=>service.createProjectItem(root,{parentPath:"docs",name:"CON.txt",kind:"file"}),/зарезервировано Windows/);
  await assert.rejects(()=>service.createProjectItem(root,{parentPath:"capsules",name:"unsafe.txt",kind:"file"}),/служебной папке/);
  const tree=await service.projectTree(root);
  assert.ok(tree.entries.some(item=>item.path==="docs/drafts"&&item.type==="directory"));
  assert.ok(tree.entries.some(item=>item.path==="docs/drafts/plan.md"&&item.type==="file"));
});

test("safely moves ordinary project files without overwriting or escaping the project",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const service=new CodeMapService();
  await fs.mkdir(path.join(root,"from"),{recursive:true});
  await fs.mkdir(path.join(root,"to"),{recursive:true});
  await fs.mkdir(path.join(root,"capsules"),{recursive:true});
  await fs.writeFile(path.join(root,"from","report.txt"),"report","utf8");
  const moved=await service.moveProjectFile(root,{sourcePath:"from/report.txt",destinationDirectory:"to"});
  assert.deepEqual(moved,{ok:true,moved:true,kind:"file",sourcePath:"from/report.txt",destinationDirectory:"to",relativePath:"to/report.txt",name:"report.txt"});
  assert.equal(await fs.readFile(path.join(root,"to","report.txt"),"utf8"),"report");
  await assert.rejects(()=>fs.stat(path.join(root,"from","report.txt")),{code:"ENOENT"});
  assert.deepEqual(await service.moveProjectFile(root,{sourcePath:"to/report.txt",destinationDirectory:"to"}),{ok:true,moved:false,kind:"file",sourcePath:"to/report.txt",destinationDirectory:"to",relativePath:"to/report.txt",name:"report.txt"});
  await fs.writeFile(path.join(root,"from","keep.txt"),"source","utf8");
  await fs.writeFile(path.join(root,"to","keep.txt"),"target","utf8");
  await assert.rejects(()=>service.moveProjectFile(root,{sourcePath:"from/keep.txt",destinationDirectory:"to"}),/уже существует/);
  assert.equal(await fs.readFile(path.join(root,"from","keep.txt"),"utf8"),"source");
  assert.equal(await fs.readFile(path.join(root,"to","keep.txt"),"utf8"),"target");
  await assert.rejects(()=>service.moveProjectFile(root,{sourcePath:"missing.txt",destinationDirectory:""}),/ENOENT/);
  await assert.rejects(()=>service.moveProjectFile(root,{sourcePath:"../outside.txt",destinationDirectory:"to"}),/Недопустимый путь/);
  await assert.rejects(()=>service.moveProjectFile(root,{sourcePath:"from/keep.txt",destinationDirectory:"../outside"}),/Недопустимый путь/);
  await assert.rejects(()=>service.moveProjectFile(root,{sourcePath:"from/keep.txt",destinationDirectory:"capsules"}),/служебной папке/);
  await fs.writeFile(path.join(root,"capsules","private.txt"),"private","utf8");
  await assert.rejects(()=>service.moveProjectFile(root,{sourcePath:"capsules/private.txt",destinationDirectory:"to"}),/нельзя перемещать/);
  await assert.rejects(()=>service.moveProjectFile(root,{sourcePath:"from",destinationDirectory:"to"}),/Тип перемещаемого объекта/);
});

test("moves project folders while preventing recursive moves and collisions",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const service=new CodeMapService();
  await fs.mkdir(path.join(root,"source","nested"),{recursive:true});
  await fs.mkdir(path.join(root,"target"),{recursive:true});
  await fs.writeFile(path.join(root,"source","nested","note.txt"),"kept","utf8");
  await assert.rejects(()=>service.moveProjectItem(root,{kind:"folder",sourcePath:"source",destinationDirectory:"source/nested"}),/внутрь самой себя/);
  const moved=await service.moveProjectItem(root,{kind:"folder",sourcePath:"source",destinationDirectory:"target"});
  assert.deepEqual(moved,{ok:true,moved:true,kind:"folder",sourcePath:"source",destinationDirectory:"target",relativePath:"target/source",name:"source"});
  assert.equal(await fs.readFile(path.join(root,"target","source","nested","note.txt"),"utf8"),"kept");
  await assert.rejects(()=>fs.stat(path.join(root,"source")),{code:"ENOENT"});
  assert.deepEqual(await service.moveProjectItem(root,{kind:"folder",sourcePath:"target/source",destinationDirectory:"target"}),{ok:true,moved:false,kind:"folder",sourcePath:"target/source",destinationDirectory:"target",relativePath:"target/source",name:"source"});
  await fs.mkdir(path.join(root,"other","source"),{recursive:true});
  await assert.rejects(()=>service.moveProjectItem(root,{kind:"folder",sourcePath:"target/source",destinationDirectory:"other"}),/уже существует/);
  assert.equal(await fs.readFile(path.join(root,"target","source","nested","note.txt"),"utf8"),"kept");
  await assert.rejects(()=>service.moveProjectItem(root,{kind:"file",sourcePath:"target/source",destinationDirectory:"other"}),/Тип перемещаемого объекта/);
});

test("reports an invalid index without overwriting it",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const service=new CodeMapService();const paths=service.paths(root);
  await fs.mkdir(paths.directory,{recursive:true});
  await fs.writeFile(paths.index,"{broken","utf8");
  const status=await service.status(root);
  assert.equal(status.exists,true);
  assert.equal(status.status,"invalid");
  assert.equal(await fs.readFile(paths.index,"utf8"),"{broken");
});

test("preserves existing layout, links, and scan config on repeated ensure",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const service=new CodeMapService();const first=await service.load(root);
  const customLayout={...first.layout,nodes:{symbol:{x:123,y:456,pinned:true}}};
  await fs.writeFile(first.paths.layout,JSON.stringify(customLayout),"utf8");
  const second=await service.load(root);
  assert.deepEqual(second.layout.nodes,customLayout.nodes);
  assert.equal(second.index.projectId,first.index.projectId);
});

test("persists folder descriptions and code insights independently from the index and each other",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const service=new CodeMapService();
  const saved=await service.saveDescriptions(root,{generatedAt:"2026-07-27T12:00:00.000Z",modelId:"gpt-test",reasoningEffort:"high",folders:{src:{path:"src",officialName:"src",russianName:"Исходники",description:"Код приложения.",responsibilities:["Логика"],fingerprint:"src|a"}},files:{"src/app.mjs":{path:"src/app.mjs",officialName:"app.mjs",russianName:"Точка входа",description:"Запуск приложения.",responsibilities:[],fingerprint:"src/app.mjs|12|1"}},code:{generatedAt:"2026-07-27T12:00:30.000Z",modelId:"gpt-code",reasoningEffort:"medium",files:{"src/app.mjs":{path:"src/app.mjs",description:"Оркестрирует запуск.",roleType:"business",confidence:"high"}},symbols:{"method:run":{id:"method:run",filePath:"src/app.mjs",description:"Запускает приложение.",roleType:"business",confidence:"high"}}},jobs:{"project:folder:src":{status:"paused",mode:"project",scope:{kind:"folder",path:"src"},updatedAt:"2026-07-27T12:01:00.000Z"}}});
  assert.equal(saved.folders.src.russianName,"Исходники");
  assert.equal(saved.code.files["src/app.mjs"].roleType,"business");
  assert.equal(saved.jobs["project:folder:src"].status,"paused");
  const loaded=await service.loadDescriptions(root);
  assert.equal(loaded.files["src/app.mjs"].officialName,"app.mjs");
  assert.equal(loaded.code.symbols["method:run"].description,"Запускает приложение.");
  assert.equal(loaded.jobs["project:folder:src"].scope.path,"src");
  await service.saveDescriptions(root,{...loaded,code:undefined,folders:{...loaded.folders,docs:{path:"docs"}}});
  assert.equal((await service.loadDescriptions(root)).code.files["src/app.mjs"].roleType,"business");
  assert.ok(await fs.stat(service.paths(root).descriptions));
});

test("removes descriptions only for files and folders that no longer exist",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const service=new CodeMapService();
  await fs.mkdir(path.join(root,"src"),{recursive:true});
  await fs.writeFile(path.join(root,"src","live.mjs"),"export const live=true;","utf8");
  const index=await service.scan(root),liveSymbol=index.symbols[0];
  await service.saveDescriptions(root,{folders:{"":{path:"",officialName:"project"},src:{path:"src"}},files:{"src/live.mjs":{path:"src/live.mjs"},"src/deleted.mjs":{path:"src/deleted.mjs"}},code:{files:{"src/live.mjs":{path:"src/live.mjs"},"src/deleted.mjs":{path:"src/deleted.mjs"}},symbols:{[liveSymbol.id]:{id:liveSymbol.id,filePath:"src/live.mjs"},"deleted:symbol":{id:"deleted:symbol",filePath:"src/deleted.mjs"}}},jobs:{}});
  const reconciled=await service.reconcileDescriptions(root);
  assert.deepEqual(Object.keys(reconciled.files),["src/live.mjs"]);
  assert.deepEqual(Object.keys(reconciled.folders),["","src"]);
  assert.deepEqual(Object.keys(reconciled.code.files),["src/live.mjs"]);
  assert.deepEqual(Object.keys(reconciled.code.symbols),[liveSymbol.id]);
});

test("persists only safe code-map view state in layout.json",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const service=new CodeMapService();
  const saved=await service.saveLayout(root,{canvas:{zoom:1.25,panX:44,panY:-18},nodes:{"file:src/a.mjs":{x:420.7,y:96.2,pinned:true},broken:{x:"no",y:3}},codeMap:{mode:"files",expandedIds:["project","folder:src/","file:src/a.mjs"],expandedByDepth:{"0":"project","1":"folder:src/"},expansionPolicy:"single-per-level",edgeMode:"selected",projection:"folders",significanceFilter:"supporting",colorMode:"role",selectedId:"file:src/a.mjs"},fileExplorer:{expandedDirectories:["src"],selectedFile:"src/a.mjs",search:"math"},folderProjection:{rootMode:"folder",rootPath:"src/services",selectedPath:"src/services/task.mjs",display:"code",grouping:"auto",columns:"7",expandedGroups:["folder-group:src/services:code"],viewports:{"src/services":{zoom:1.2,panX:11,panY:-8}},nodes:{"folder-root:src/services":{x:200,y:90,pinned:true}},containers:{"src/services":{x:184.5,y:92.2,width:1780.8,height:640.4,columns:"7"},"../unsafe":{x:0,y:0,width:999,height:999,columns:"9"}},areas:[{id:"folder-area-docs",path:"docs",x:120.4,y:220.6,width:810.2,height:530.9,columns:"auto"},{id:"bad id",path:"../outside",x:0,y:0,width:700,height:500}]},rightPanel:{activeTab:"relations"}});
  assert.deepEqual(saved.nodes["file:src/a.mjs"],{x:421,y:96,pinned:true});
  assert.equal(saved.nodes.broken,undefined);
  assert.equal(saved.codeMap.edgeMode,"selected");
  assert.equal(saved.codeMap.projection,"folders");
  assert.equal(saved.codeMap.mode,"files");
  assert.equal(saved.codeMap.expansionPolicy,"single-per-level");
  assert.equal(saved.codeMap.significanceFilter,"supporting");
  assert.deepEqual(saved.fileExplorer.expandedDirectories,["src"]);
  assert.equal(saved.rightPanel.activeTab,"relations");
  assert.equal(saved.folderProjection.rootPath,"src/services");
  assert.equal(saved.folderProjection.rootMode,"folder");
  assert.equal(saved.folderProjection.selectedPath,"src/services/task.mjs");
  assert.equal(saved.folderProjection.display,"code");
  assert.equal(saved.folderProjection.columns,"7");
  assert.deepEqual(saved.folderProjection.expandedGroups,["folder-group:src/services:code"]);
  assert.deepEqual(saved.folderProjection.containers["src/services"],{x:185,y:92,width:1781,height:640,columns:"7"});
  assert.equal(saved.folderProjection.containers["../unsafe"],undefined);
  assert.equal(saved.folderProjection.version,6);
  assert.deepEqual(saved.folderProjection.areas,[{id:"folder-area-docs",path:"docs",x:120,y:221,width:810,height:531,columns:"auto"}]);
  assert.deepEqual((await service.load(root)).layout.folderProjection.containers["src/services"],{x:185,y:92,width:1781,height:640,columns:"7"});
  assert.deepEqual((await service.load(root)).layout.folderProjection.areas,saved.folderProjection.areas);
  assert.deepEqual((await service.load(root)).layout.codeMap.expandedIds,["project","folder:src/","file:src/a.mjs"]);
});

test("persists independent code representation navigation and camera state",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const service=new CodeMapService();
  const saved=await service.saveLayout(root,{codeMap:{
    codeView:"calls",
    focusPath:["project","folder:src","file:src/a.mjs","function:run"],
    focusTailCollapsed:true,
    fileFocusPath:["file:src/a.mjs","class:Runner","method:run"],
    fileFocusTailCollapsed:true,
    callPath:["method:run","function:save"],
    callDirection:"both",
    dependencyScope:"modules",
    dependencyFocus:"module:src",
    dependencyHistory:["module:test"],
    representationViewports:{structure:{zoom:.8,panX:12,panY:-9},calls:{zoom:1.2,panX:-20,panY:33}}
  }});
  assert.equal(saved.codeMap.codeView,"calls");
  assert.equal(saved.codeMap.fileFocusTailCollapsed,true);
  assert.deepEqual(saved.codeMap.callPath,["method:run","function:save"]);
  assert.equal(saved.codeMap.callDirection,"both");
  assert.equal(saved.codeMap.dependencyScope,"modules");
  assert.deepEqual(saved.codeMap.dependencyHistory,["module:test"]);
  assert.deepEqual(saved.codeMap.representationViewports.calls,{zoom:1.2,panX:-20,panY:33});
  assert.deepEqual((await service.load(root)).layout.codeMap.fileFocusPath,["file:src/a.mjs","class:Runner","method:run"]);
});

test("saves the generated index atomically with the current schema",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const service=new CodeMapService();const initial=await service.load(root);
  const saved=await service.saveIndex(root,{...initial.index,status:"ready",generatedAt:"2026-07-26T00:00:00.000Z",symbols:[{id:"javascript:src/a.js#a"}],edges:[]});
  assert.equal(saved.status,"ready");
  assert.equal(saved.schemaVersion,SCHEMA_VERSION);
  assert.equal((await service.load(root)).index.symbols[0].id,"javascript:src/a.js#a");
});

test("indexes real JavaScript modules, resolves local imports, and runs only exported functions",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const sourceDirectory=path.join(root,"src");await fs.mkdir(sourceDirectory,{recursive:true});
  const mathPath=path.join(sourceDirectory,"math.mjs");
  const mainPath=path.join(sourceDirectory,"main.mjs");
  await fs.writeFile(mathPath,`export function add(left,right){ return left + right; }
export const multiply=(left,right)=>left * right;
function hidden(value){ return value - 1; }
export async function delayedDouble(value){ return Promise.resolve(value * 2); }
`,"utf8");
  await fs.writeFile(mainPath,`import {add,multiply} from "./math.mjs";
export function calculate(value){ return multiply(add(value,2),value); }
function twice(value){ return value * 2; }
export function localCall(value){ return twice(value); }
`,"utf8");
  const service=new CodeMapService();
  const before=await fs.readFile(mathPath,"utf8");
  const index=await service.scan(root);
  assert.equal(index.status,"ready");
  assert.equal(index.files.length,2);
  assert.ok(index.symbols.some(item=>item.name==="add"&&item.exported));
  assert.ok(index.symbols.some(item=>item.name==="hidden"&&!item.exported));
  assert.ok(index.edges.some(item=>item.type==="imports"&&item.from==="file:src/main.mjs"&&item.to==="file:src/math.mjs"));
  const localCall=index.symbols.find(item=>item.name==="localCall");
  const twice=index.symbols.find(item=>item.name==="twice");
  assert.ok(index.edges.some(item=>item.type==="calls"&&item.from===localCall.id&&item.to===twice.id));
  const add=index.symbols.find(item=>item.name==="add");
  const multiply=index.symbols.find(item=>item.name==="multiply");
  const calculate=index.symbols.find(item=>item.name==="calculate");
  assert.ok(index.edges.some(item=>item.type==="calls"&&item.from===calculate.id&&item.to===add.id&&item.crossFile));
  assert.ok(index.edges.some(item=>item.type==="calls"&&item.from===calculate.id&&item.to===multiply.id&&item.crossFile));
  assert.deepEqual(add.parameters.map(item=>item.name),["left","right"]);
  const source=await service.symbolSource(root,add.id);
  assert.match(source.source,/function add/);
  const fileSource=await service.symbolSource(root,index.files.find(item=>item.path==="src/math.mjs").id);
  assert.match(fileSource.source,/function add/);
  assert.equal(await fs.readFile(mathPath,"utf8"),before);
  assert.deepEqual(await service.runExport(root,{symbolId:add.id,args:[7,9]}),{ok:true,value:16});
  assert.deepEqual(await service.runExport(root,{symbolId:calculate.id,args:[4]}),{ok:true,value:24});
  const delayed=index.symbols.find(item=>item.name==="delayedDouble");
  assert.deepEqual(await service.runExport(root,{symbolId:delayed.id,args:[11]}),{ok:true,value:22});
  const hidden=index.symbols.find(item=>item.name==="hidden");
  await assert.rejects(()=>service.runExport(root,{symbolId:hidden.id,args:[3]}),/только экспортированную функцию/);
});

test("keeps symbol ids stable across line shifts and classifies boilerplate separately",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const sourceDirectory=path.join(root,"src");await fs.mkdir(sourceDirectory,{recursive:true});
  const file=path.join(sourceDirectory,"service.mjs");
  await fs.writeFile(file,`export function executeTask(value){ if(value < 0) throw new Error("negative"); return formatValue(value); }\nfunction formatValue(value){ return String(value); }\nexport function toString(){ return "service"; }\n`,"utf8");
  const service=new CodeMapService();
  const first=await service.scan(root);
  const firstExecute=first.symbols.find(item=>item.name==="executeTask");
  const boilerplate=first.symbols.find(item=>item.name==="toString");
  assert.equal(firstExecute.classification.significance,"primary");
  assert.equal(boilerplate.classification.significance,"trivial");
  await fs.writeFile(file,`// inserted comment\n\n${await fs.readFile(file,"utf8")}`,"utf8");
  const second=await service.scan(root);
  assert.equal(second.symbols.find(item=>item.name==="executeTask").id,firstExecute.id);
});

test("reads and safely saves source files with a revision and conflict protection",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  await fs.mkdir(path.join(root,"src"),{recursive:true});
  const file=path.join(root,"src","editable.mjs");
  await fs.writeFile(file,"export function value(){ return 1; }\n","utf8");
  const service=new CodeMapService();await service.scan(root);
  const opened=await service.readSourceFile(root,"src/editable.mjs");
  const saved=await service.saveSourceFile(root,{relativePath:"src/editable.mjs",content:"export function value(){ return 2; }\n",expectedHash:opened.hash});
  assert.equal(saved.ok,true);
  assert.match(saved.revisionPath,/capsules\/code-map\/revisions\//);
  assert.match(await fs.readFile(file,"utf8"),/return 2/);
  assert.ok((await service.readSourceFile(root,"src/editable.mjs")).hash===saved.hash);
  await fs.writeFile(file,"export function value(){ return 3; }\n","utf8");
  await assert.rejects(()=>service.saveSourceFile(root,{relativePath:"src/editable.mjs",content:"export function value(){ return 4; }\n",expectedHash:saved.hash}),/изменился после открытия/);
  const draft=await service.saveSourceDraft(root,{relativePath:"src/editable.mjs",content:"export function value(){ return 4; }\n"});
  assert.match(draft.draftPath,/capsules\/code-map\/revisions\/drafts\//);
  assert.match(await fs.readFile(path.join(root,...draft.draftPath.split("/")),"utf8"),/return 4/);
  assert.match(await fs.readFile(file,"utf8"),/return 3/);
  await assert.rejects(()=>service.readSourceFile(root,"../outside.mjs"),/Недопустимый путь/);
});

test("opens markdown, text, images and safe text revisions through the common file preview service",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const docs=path.join(root,"docs");await fs.mkdir(docs,{recursive:true});
  await fs.writeFile(path.join(docs,"guide.md"),"# Guide\n\nHello **Canvas**.\n","utf8");
  await fs.writeFile(path.join(docs,"notes.txt"),"initial note\n","utf8");
  await fs.writeFile(path.join(docs,"pixel.png"),Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL8JwAAAABJRU5ErkJggg==","base64"));
  const service=new CodeMapService();await service.ensure(root);
  const markdown=await service.readProjectFile(root,"docs/guide.md");
  assert.equal(markdown.kind,"text");assert.equal(markdown.markdown,true);assert.match(markdown.content,/Canvas/);
  const image=await service.readProjectFile(root,"docs/pixel.png");
  assert.equal(image.kind,"image");assert.match(image.dataUrl,/^data:image\/png;base64,/);
  const note=await service.readProjectFile(root,"docs/notes.txt");
  const saved=await service.saveTextFile(root,{relativePath:"docs/notes.txt",content:"updated note\n",expectedHash:note.hash});
  assert.equal(saved.ok,true);assert.match(saved.revisionPath,/capsules\/code-map\/revisions\//);
  assert.equal((await service.readProjectFile(root,"docs/notes.txt")).content,"updated note\n");
  const external=await service.readExternalFile(path.join(docs,"guide.md"));
  assert.equal(external.kind,"text");assert.equal(external.markdown,true);
});

test("does not index the installed memory system as user project code",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  await fs.mkdir(path.join(root,"src"),{recursive:true});
  await fs.mkdir(path.join(root,"Система памяти и управления","scripts"),{recursive:true});
  await fs.writeFile(path.join(root,"src","visible.mjs"),"export function visible(){return true}","utf8");
  await fs.writeFile(path.join(root,"Система памяти и управления","scripts","hidden.mjs"),"export function hidden(){return false}","utf8");
  const index=await new CodeMapService().scan(root);
  assert.deepEqual(index.files.map(item=>item.path),["src/visible.mjs"]);
});

test("does not traverse embedded SDK and agent directories",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  await fs.mkdir(path.join(root,"src"),{recursive:true});
  for(const directory of [".dotnet",".codex",".agents","bin","obj"]){
    await fs.mkdir(path.join(root,directory,"nested"),{recursive:true});
    await fs.writeFile(path.join(root,directory,"nested","ignored.mjs"),"export const ignored=true;","utf8");
  }
  await fs.writeFile(path.join(root,"src","visible.mjs"),"export const visible=true;","utf8");
  const index=await new CodeMapService().scan(root);
  assert.deepEqual(index.files.map(item=>item.path),["src/visible.mjs"]);
});

test("indexes C# declarations through the bundled Roslyn analyser",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const sourceDirectory=path.join(root,"src");await fs.mkdir(sourceDirectory,{recursive:true});
  await fs.writeFile(path.join(sourceDirectory,"Calculator.cs"),`using System;
using Demo.Services;
namespace Demo;
public sealed class Calculator {
  public int Add(int left,int right) => Twice(left) + right;
  private int Twice(int value) => value * 2;
}` ,"utf8");
  await fs.writeFile(path.join(sourceDirectory,"Formatter.cs"),`namespace Demo.Services;
public sealed class Formatter {
  public string Label(int value) => value.ToString();
}` ,"utf8");
  const index=await new CodeMapService().scan(root);
  assert.equal(index.status,"ready");
  assert.equal(index.files.length,2);
  assert.ok(index.files.every(item=>item.language==="csharp"));
  assert.ok(index.symbols.some(item=>item.kind==="class"&&item.name==="Calculator"));
  assert.ok(index.symbols.some(item=>item.kind==="method"&&item.name==="Add"&&item.exported));
  assert.ok(index.edges.some(item=>item.type==="contains"));
  const add=index.symbols.find(item=>item.name==="Add"),twice=index.symbols.find(item=>item.name==="Twice");
  assert.ok(index.edges.some(item=>item.type==="calls"&&item.from===add.id&&item.to===twice.id));
  assert.ok(index.edges.some(item=>item.type==="imports"&&item.from==="file:src/Calculator.cs"&&item.to==="file:src/Formatter.cs"));
  assert.ok(index.edges.some(item=>item.type==="imports"&&item.from==="file:src/Calculator.cs"&&item.to==="external:System"));
});

test("indexes and explicitly runs public Python functions in an isolated process",async t=>{
  const root=await temporaryProject();t.after(()=>removeTemporaryProject(root));
  const source=path.join(root,"calculator.py");
  await fs.writeFile(path.join(root,"helpers.py"),`def twice(value):
    return value * 2
`,"utf8");
  await fs.writeFile(source,`from helpers import twice
import json

def add(left, right):
    return left + right

def scale(value, *, factor=2):
    return value * factor

def _private(value):
    return value

class Formatter:
    def label(self, value):
        return str(value)
`,"utf8");
  const service=new CodeMapService();const index=await service.scan(root);
  assert.equal(index.files.length,2);
  assert.ok(index.files.every(item=>item.language==="python"));
  const add=index.symbols.find(item=>item.name==="add");
  const scale=index.symbols.find(item=>item.name==="scale");
  assert.ok(add?.exported);
  assert.deepEqual(add.parameters.map(item=>item.name),["left","right"]);
  assert.equal(scale.parameters[1].keywordOnly,true);
  assert.ok(index.symbols.some(item=>item.name==="_private"&&!item.exported));
  assert.ok(index.edges.some(item=>item.type==="imports"&&item.from==="file:calculator.py"&&item.to==="file:helpers.py"));
  assert.ok(index.edges.some(item=>item.type==="imports"&&item.from==="file:calculator.py"&&item.to==="external:json"));
  assert.deepEqual(await service.runExport(root,{symbolId:add.id,args:[17,25]}),{ok:true,value:42});
  assert.deepEqual(await service.runExport(root,{symbolId:scale.id,args:[9],kwargs:{factor:4}}),{ok:true,value:36});
});
