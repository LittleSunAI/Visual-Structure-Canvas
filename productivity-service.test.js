"use strict";

const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("fs/promises");
const os=require("os");
const path=require("path");
const {execFile}=require("child_process");
const {promisify}=require("util");
const {RecoveryService,GitChangeService,AiSafetyService,ReleaseService}=require("./productivity-service");

const exec=promisify(execFile);
async function temporary(prefix){return fs.mkdtemp(path.join(os.tmpdir(),prefix));}

test("recovery snapshots are separate, bounded, inspectable and discardable",async t=>{
  const root=await temporary("vsc-recovery-project-"),userData=await temporary("vsc-recovery-data-");
  t.after(()=>Promise.all([fs.rm(root,{recursive:true,force:true}),fs.rm(userData,{recursive:true,force:true})]));
  const service=new RecoveryService({userDataPath:userData,maxHistory:20});
  assert.equal((await service.beginSession()).previousSessionAbnormal,false);
  const durable=JSON.stringify({nodes:[],canvas:{zoom:1}}),draft=JSON.stringify({nodes:[{id:"one"}],canvas:{zoom:1}});
  assert.equal((await service.saveSnapshot(root,draft)).saved,true);
  assert.equal((await service.saveSnapshot(root,draft)).unchanged,true);
  const report=await service.inspect(root,durable);
  assert.equal(report.recoverable,true);assert.equal(report.history.length,1);
  assert.equal(JSON.parse((await service.readSnapshot(root)).projectJson).nodes[0].id,"one");
  await service.markDurable(root,draft);assert.equal((await service.inspect(root,draft)).recoverable,false);
  await service.saveSourceDraft(root,"src/file.js","const answer = 42;");
  assert.equal(await fs.readFile(path.join(root,"src","file.js"),"utf8").catch(()=>null),null);
  const sourceDraft=await service.readSourceDraft(root,"src/file.js","different");assert.equal(sourceDraft.content,"const answer = 42;");
  await service.discardSourceDraft(root,"src/file.js");assert.equal(await service.readSourceDraft(root,"src/file.js","different"),null);
  await service.endSession();
  const next=new RecoveryService({userDataPath:userData});assert.equal((await next.beginSession()).previousSessionAbnormal,false);await next.endSession();
});

test("recovery detects an interrupted previous session",async t=>{
  const userData=await temporary("vsc-recovery-session-");t.after(()=>fs.rm(userData,{recursive:true,force:true}));
  const first=new RecoveryService({userDataPath:userData});await first.beginSession();
  const second=new RecoveryService({userDataPath:userData});assert.equal((await second.beginSession()).previousSessionAbnormal,true);await second.endSession();
});

test("recovery history writes a small index instead of rewriting every snapshot",async t=>{
  const root=await temporary("vsc-recovery-index-project-"),userData=await temporary("vsc-recovery-index-data-");t.after(()=>Promise.all([fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:50}),fs.rm(userData,{recursive:true,force:true,maxRetries:5,retryDelay:50})]));
  const service=new RecoveryService({userDataPath:userData,maxHistory:20}),payload="x".repeat(120000);
  for(let index=0;index<20;index++)await service.saveSnapshot(root,JSON.stringify({index,payload}));
  const paths=service.paths(root),history=JSON.parse(await fs.readFile(paths.history,"utf8")),indexSize=(await fs.stat(paths.history)).size,snapshots=await fs.readdir(paths.snapshots);
  assert.equal(history.version,2);assert.equal(history.items.length,20);assert.equal(snapshots.length,20);assert.ok(indexSize<20000,`history index unexpectedly large: ${indexSize}`);
});

test("legacy inline recovery history remains readable and migrates on the next save",async t=>{
  const root=await temporary("vsc-recovery-legacy-project-"),userData=await temporary("vsc-recovery-legacy-data-");t.after(()=>Promise.all([fs.rm(root,{recursive:true,force:true}),fs.rm(userData,{recursive:true,force:true})]));
  const service=new RecoveryService({userDataPath:userData}),paths=service.paths(root),legacyJson=JSON.stringify({nodes:[{id:"legacy"}],canvas:{}}),legacy={id:"legacy-id",projectRoot:root,savedAt:new Date().toISOString(),reason:"idle",hash:require("crypto").createHash("sha256").update(legacyJson).digest("hex"),projectJson:legacyJson};
  await fs.mkdir(paths.root,{recursive:true});await fs.writeFile(paths.current,JSON.stringify(legacy),"utf8");await fs.writeFile(paths.history,JSON.stringify({version:1,items:[legacy]}),"utf8");
  assert.equal(JSON.parse((await service.readSnapshot(root)).projectJson).nodes[0].id,"legacy");
  await service.saveSnapshot(root,JSON.stringify({nodes:[{id:"next"}],canvas:{}}));
  const migrated=JSON.parse(await fs.readFile(paths.history,"utf8"));assert.equal(migrated.version,2);assert.equal(JSON.parse((await service.readSnapshot(root,"legacy-id")).projectJson).nodes[0].id,"legacy");assert.equal("projectJson" in migrated.items[1],false);
});

test("git service reports modified and untracked files and returns a diff",async t=>{
  const root=await temporary("vsc-git-");t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const run=args=>exec("git",args,{cwd:root,windowsHide:true});
  await run(["init"]);await run(["config","user.email","tests@example.invalid"]);await run(["config","user.name","VSC Tests"]);
  await fs.writeFile(path.join(root,"alpha.txt"),"alpha\n","utf8");await run(["add","."]);await run(["commit","-m","initial"]);
  await fs.writeFile(path.join(root,"alpha.txt"),"alpha changed\n","utf8");await fs.writeFile(path.join(root,"new.txt"),"new\n","utf8");
  const service=new GitChangeService(),summary=await service.summary(root);
  assert.equal(summary.available,true);assert.ok(summary.changes.some(item=>item.path==="alpha.txt"&&item.status==="M"));assert.ok(summary.changes.some(item=>item.path==="new.txt"&&item.status==="A"));
  const diff=await service.diff(root,{filePath:"alpha.txt"});assert.match(diff.content,/alpha changed/);
  await assert.rejects(()=>service.diff(root,{filePath:"../outside.txt"}),/Недопустимый путь/);
  await assert.rejects(()=>service.summary(root,{base:"--output=outside.txt"}),/Недопустимая Git-ссылка/);
});

test("git workspace reuses its short-lived repository status",async()=>{
  const service=new GitChangeService({statusCacheTtlMs:1500});let calls=0;
  service.run=async(_root,args)=>{calls++;const command=args[0];if(command==="rev-parse"&&args[1]==="--show-toplevel")return "C:/project\n";if(command==="branch")return "main\n";if(command==="rev-parse")return "abc123\n";if(command==="for-each-ref")return "main\n";return "";};
  await service.refs("C:\\project");await service.summary("C:\\project");
  assert.equal(calls,6,"refs + summary should share the three repository status commands");
});

test("AI preflight excludes secret files, detects tokens and enforces confirmation",async t=>{
  const userData=await temporary("vsc-ai-safety-");t.after(()=>fs.rm(userData,{recursive:true,force:true}));
  const files={"src/app.js":"export const run = () => true;","config.txt":"token = 'sk-abcdefghijklmnopqrstuvwxyz123456'",".env":"SECRET=nope"};
  const codeMapService={async projectTree(){return {entries:Object.entries(files).map(([file,content])=>({type:"file",path:file,name:path.basename(file),extension:path.extname(file),size:Buffer.byteLength(content)}))};},async readProjectFile(_root,file){return {kind:"text",content:files[file]};}};
  const service=new AiSafetyService({userDataPath:userData,codeMapService}),report=await service.preflight("C:\\project",{scope:{kind:"project",path:""},modelId:"test"});
  assert.ok(report.excluded.some(item=>item.path===".env"));assert.ok(report.secrets.some(item=>item.path==="config.txt"));assert.equal(report.blocked,true);
  assert.throws(()=>service.approve("C:\\project",{approvalId:report.approvalId}),/явное подтверждение/);
  assert.equal(service.approve("C:\\project",{approvalId:report.approvalId,confirmed:true}),true);
  assert.throws(()=>service.approve("C:\\project",{approvalId:report.approvalId,confirmed:true}),/устарел/);
  const message=await service.messagePreflight("C:\\project",{text:"password='very-secret'",attachments:[{name:"notes.txt",size:100},{name:"client.pem",size:100}]});
  assert.ok(message.secrets.length);assert.ok(message.excluded.some(item=>item.path==="client.pem"));assert.equal(message.blocked,true);
});

test("AI secret scans are cached by file metadata and approval memory is bounded",async t=>{
  const userData=await temporary("vsc-ai-cache-"),root=await temporary("vsc-ai-cache-project-");t.after(()=>Promise.all([fs.rm(userData,{recursive:true,force:true}),fs.rm(root,{recursive:true,force:true})]));
  let reads=0,mtimeMs=1;const codeMapService={async projectTree(){return {entries:[{type:"file",path:"app.js",name:"app.js",extension:".js",size:20,mtimeMs}]};},async readProjectFile(){reads++;return {kind:"text",content:"const value = true;"};}};
  const service=new AiSafetyService({userDataPath:userData,codeMapService});await service.preflight(root,{});await service.preflight(root,{});assert.equal(reads,1);mtimeMs=2;await service.preflight(root,{});assert.equal(reads,2);
  for(let index=0;index<300;index++)await service.messagePreflight(root,{text:`message ${index}`});assert.ok(service.approvals.size<=256);
});

test("support diagnostics disclose no project source",async t=>{
  const userData=await temporary("vsc-release-");t.after(()=>fs.rm(userData,{recursive:true,force:true}));
  await fs.writeFile(path.join(userData,"startup-errors.log"),"technical failure","utf8");
  const app={getName:()=>"VSC",getVersion:()=>"1.2.3",isPackaged:false};
  const service=new ReleaseService({userDataPath:userData,app,applicationLogService:{summary:()=>({entries:2})}}),data=await service.supportData();
  assert.equal(data.application.version,"1.2.3");assert.equal(data.journal.entries,2);assert.match(data.notice,/Исходный код/);assert.equal("projectFiles" in data,false);
});
