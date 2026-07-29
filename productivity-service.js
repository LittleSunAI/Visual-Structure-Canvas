"use strict";

const fs=require("fs/promises");
const path=require("path");
const os=require("os");
const {createHash,randomUUID}=require("crypto");
const {execFile}=require("child_process");
const {promisify}=require("util");

const execFileAsync=promisify(execFile);
const jsonClone=value=>JSON.parse(JSON.stringify(value));
const hash=value=>createHash("sha256").update(String(value||"")).digest("hex");
const slash=value=>String(value||"").replace(/\\/g,"/").replace(/^\/+|\/+$/g,"");

async function writeJsonAtomic(target,value){
  await fs.mkdir(path.dirname(target),{recursive:true});
  const temporary=`${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporary,JSON.stringify(value,null,2),"utf8");
  await fs.rename(temporary,target);
}

async function writeTextAtomic(target,value){
  await fs.mkdir(path.dirname(target),{recursive:true});
  const temporary=`${target}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporary,value,"utf8");
  await fs.rename(temporary,target);
}

async function readJson(target,fallback){
  try{return JSON.parse(await fs.readFile(target,"utf8"));}catch(error){return jsonClone(fallback);}
}

async function readUtf8Tail(target,maxBytes=50000){
  let handle=null;try{handle=await fs.open(target,"r");const stat=await handle.stat(),length=Math.min(stat.size,maxBytes),buffer=Buffer.alloc(length);await handle.read(buffer,0,length,Math.max(0,stat.size-length));return buffer.toString("utf8");}catch(error){return "";}finally{await handle?.close().catch(()=>{});}
}

class RecoveryService{
  constructor({userDataPath,maxHistory=40}={}){
    this.root=path.join(userDataPath,"recovery");
    this.maxHistory=Math.max(20,Math.min(50,Number(maxHistory)||40));
    this.sessionFile=path.join(this.root,"session.json");
    this.previousSessionAbnormal=false;
    this.currentHashes=new Map();
    this.sourceHashes=new Map();
    this.snapshotQueues=new Map();
  }
  projectKey(projectRoot){return hash(path.resolve(projectRoot)).slice(0,24);}
  paths(projectRoot){const root=path.join(this.root,this.projectKey(projectRoot));return {root,current:path.join(root,"current.json"),history:path.join(root,"history.json"),snapshots:path.join(root,"snapshots"),sources:path.join(root,"sources")};}
  snapshotPath(paths,id){const safe=/^[a-zA-Z0-9-]{1,100}$/.test(String(id||""))?String(id):hash(id).slice(0,32);return path.join(paths.snapshots,`${safe}.json`);}
  async beginSession(){
    const previous=await readJson(this.sessionFile,null);
    this.previousSessionAbnormal=Boolean(previous?.active);
    await writeJsonAtomic(this.sessionFile,{active:true,pid:process.pid,startedAt:new Date().toISOString()});
    return {previousSessionAbnormal:this.previousSessionAbnormal};
  }
  async endSession(){await writeJsonAtomic(this.sessionFile,{active:false,closedAt:new Date().toISOString()});}
  saveSnapshot(projectRoot,projectJson,options={}){
    const key=this.projectKey(projectRoot),previous=this.snapshotQueues.get(key)||Promise.resolve();
    const operation=previous.catch(()=>{}).then(()=>this.saveSnapshotNow(projectRoot,projectJson,options));
    this.snapshotQueues.set(key,operation);operation.finally(()=>{if(this.snapshotQueues.get(key)===operation)this.snapshotQueues.delete(key);}).catch(()=>{});return operation;
  }
  async migrateHistory(paths,history){
    if(Number(history?.version)>=2)return {version:2,items:Array.isArray(history.items)?history.items:[]};
    const items=[];
    for(const legacy of (Array.isArray(history?.items)?history.items:[]).slice(0,this.maxHistory)){
      if(!legacy?.id||!legacy?.hash)continue;
      if(typeof legacy.projectJson==="string")await writeTextAtomic(this.snapshotPath(paths,legacy.id),legacy.projectJson);
      items.push({id:legacy.id,projectRoot:legacy.projectRoot,savedAt:legacy.savedAt,reason:legacy.reason,hash:legacy.hash,size:Buffer.byteLength(legacy.projectJson||"","utf8")});
    }
    return {version:2,items};
  }
  async saveSnapshotNow(projectRoot,projectJson,{reason="idle"}={}){
    const serialized=typeof projectJson==="string"?projectJson:JSON.stringify(projectJson);
    JSON.parse(serialized);
    const paths=this.paths(projectRoot),fingerprint=hash(serialized),now=new Date().toISOString(),cacheKey=paths.current;
    const previousHash=this.currentHashes.has(cacheKey)?this.currentHashes.get(cacheKey):(await readJson(paths.current,null))?.hash;
    if(previousHash===fingerprint)return {saved:false,unchanged:true,hash:fingerprint};
    const entry={id:randomUUID(),projectRoot:path.resolve(projectRoot),savedAt:now,reason,hash:fingerprint,size:Buffer.byteLength(serialized,"utf8")};
    await writeTextAtomic(this.snapshotPath(paths,entry.id),serialized);
    await writeJsonAtomic(paths.current,entry);
    this.currentHashes.set(cacheKey,fingerprint);
    const history=await this.migrateHistory(paths,await readJson(paths.history,{version:2,items:[]})),previousItems=history.items||[];
    history.items=[entry,...previousItems.filter(item=>item.hash!==fingerprint)].slice(0,this.maxHistory);
    await writeJsonAtomic(paths.history,history);
    const retained=new Set(history.items.map(item=>String(item.id)));
    for(const removed of previousItems)if(removed?.id&&!retained.has(String(removed.id)))await fs.rm(this.snapshotPath(paths,removed.id),{force:true});
    return {saved:true,hash:fingerprint,savedAt:now,historyCount:history.items.length};
  }
  async inspect(projectRoot,durableProjectJson=""){
    const paths=this.paths(projectRoot),draft=await readJson(paths.current,null),history=await readJson(paths.history,{items:[]});
    const durableHash=durableProjectJson?hash(durableProjectJson):null;
    const recoverable=Boolean(draft?.hash&&draft.hash!==durableHash&&(typeof draft.projectJson==="string"||await fs.stat(this.snapshotPath(paths,draft.id)).then(stat=>stat.isFile()).catch(()=>false)));
    return {recoverable,abnormalSession:this.previousSessionAbnormal,draft:recoverable?{id:draft.id,savedAt:draft.savedAt,reason:draft.reason,hash:draft.hash}:null,history:(history.items||[]).map(({id,savedAt,reason,hash})=>({id,savedAt,reason,hash}))};
  }
  async readSnapshot(projectRoot,id=null){
    const paths=this.paths(projectRoot),current=await readJson(paths.current,null);let entry=current;
    if(id){const history=await readJson(paths.history,{items:[]});entry=(history.items||[]).find(item=>item.id===id)||null;}
    if(!entry)return null;if(typeof entry.projectJson==="string")return entry;
    const projectJson=await fs.readFile(this.snapshotPath(paths,entry.id),"utf8").catch(()=>null);return projectJson===null?null:{...entry,projectJson};
  }
  async markDurable(projectRoot,projectJson){
    const paths=this.paths(projectRoot),draft=await readJson(paths.current,null),durableHash=hash(projectJson);
    if(draft?.hash===durableHash){await fs.rm(paths.current,{force:true});this.currentHashes.delete(paths.current);}
    return {durableHash,draftCleared:draft?.hash===durableHash};
  }
  async discard(projectRoot){const paths=this.paths(projectRoot);await fs.rm(paths.current,{force:true});this.currentHashes.delete(paths.current);return {discarded:true};}
  async saveSourceDraft(projectRoot,relativePath,content){
    if(typeof content!=="string")throw new Error("Черновик должен быть текстом.");
    if(Buffer.byteLength(content,"utf8")>8*1024*1024)throw new Error("Черновик больше 8 МБ.");
    const safe=slash(relativePath);if(!safe||safe.split("/").some(part=>part===".."))throw new Error("Недопустимый путь черновика.");
    const target=path.join(this.paths(projectRoot).sources,`${hash(safe).slice(0,20)}.json`);
    const fingerprint=hash(content),previousHash=this.sourceHashes.has(target)?this.sourceHashes.get(target):(await readJson(target,null))?.hash;
    if(previousHash===fingerprint)return {saved:false,unchanged:true,relativePath:safe,hash:fingerprint};
    const value={relativePath:safe,savedAt:new Date().toISOString(),hash:fingerprint,content};
    this.sourceHashes.set(target,fingerprint);
    await writeJsonAtomic(target,value);return {saved:true,...value,content:undefined};
  }
  async readSourceDraft(projectRoot,relativePath,currentHash=""){
    const safe=slash(relativePath);if(!safe)return null;
    const target=path.join(this.paths(projectRoot).sources,`${hash(safe).slice(0,20)}.json`),value=await readJson(target,null);
    if(!value||value.relativePath!==safe||value.hash===currentHash)return null;
    return value;
  }
  async discardSourceDraft(projectRoot,relativePath){
    const safe=slash(relativePath);if(!safe)return {discarded:false};
    const target=path.join(this.paths(projectRoot).sources,`${hash(safe).slice(0,20)}.json`);await fs.rm(target,{force:true});this.sourceHashes.delete(target);return {discarded:true};
  }
}

class GitChangeService{
  constructor({statusCacheTtlMs=1500}={}){this.statusCacheTtlMs=Math.max(250,Math.min(5000,Number(statusCacheTtlMs)||1500));this.statusCache=new Map();}
  safeRef(value,fallback=null){const ref=String(value??fallback??"").trim();if(!ref||ref.startsWith("-")||!/^[A-Za-z0-9._/@{}~^:+-]+$/.test(ref))throw new Error("Недопустимая Git-ссылка.");return ref;}
  async run(projectRoot,args,{maxBuffer=16*1024*1024}={}){
    try{return (await execFileAsync("git",args,{cwd:path.resolve(projectRoot),windowsHide:true,timeout:20000,maxBuffer,encoding:"utf8"})).stdout;}
    catch(error){const message=String(error?.stderr||error?.message||error).trim();throw new Error(message||"Git недоступен.");}
  }
  async status(projectRoot){
    const key=path.resolve(projectRoot),cached=this.statusCache.get(key),now=Date.now();
    if(cached&&cached.expiresAt>now)return cached.promise;
    const promise=(async()=>{try{
      const root=(await this.run(projectRoot,["rev-parse","--show-toplevel"])).trim();
      const branch=(await this.run(projectRoot,["branch","--show-current"])).trim()||"(detached HEAD)";
      const head=(await this.run(projectRoot,["rev-parse","--short","HEAD"])).trim();
      return {available:true,root,branch,head};
    }catch(error){return {available:false,error:error.message};}})();
    this.statusCache.set(key,{expiresAt:now+this.statusCacheTtlMs,promise});
    return promise;
  }
  async refs(projectRoot){
    const status=await this.status(projectRoot);if(!status.available)return {...status,refs:[]};
    const output=await this.run(projectRoot,["for-each-ref","--format=%(refname:short)","refs/heads","refs/remotes"]);
    return {...status,refs:[...new Set(output.split(/\r?\n/).map(value=>value.trim()).filter(Boolean))].slice(0,200)};
  }
  parseNameStatus(output){
    const changes=[];
    for(const line of String(output||"").split(/\r?\n/).filter(Boolean)){
      const parts=line.split("\t"),raw=parts.shift()||"",status=raw[0],score=Number(raw.slice(1))||null;
      if(status==="R"||status==="C")changes.push({status,path:parts[1],previousPath:parts[0],score});
      else changes.push({status,path:parts[0],previousPath:null,score});
    }
    return changes;
  }
  async summary(projectRoot,{base="HEAD",target=null}={}){
    const repo=await this.status(projectRoot);if(!repo.available)return {...repo,changes:[]};
    base=this.safeRef(base,"HEAD");if(target)target=this.safeRef(target);
    const args=target?["diff","--name-status","-M","-C",base,target,"--"]:["diff","--name-status","-M","-C",base,"--"];
    const changes=this.parseNameStatus(await this.run(projectRoot,args));
    if(!target){
      const untracked=(await this.run(projectRoot,["ls-files","--others","--exclude-standard","--"])).split(/\r?\n/).filter(Boolean);
      const knownPaths=new Set(changes.map(item=>item.path));
      for(const file of untracked)if(!knownPaths.has(file)){knownPaths.add(file);changes.push({status:"A",path:file,previousPath:null,untracked:true});}
    }
    const counts={added:0,modified:0,deleted:0,renamed:0,copied:0};
    for(const item of changes){if(item.status==="A")counts.added++;else if(item.status==="D")counts.deleted++;else if(item.status==="R")counts.renamed++;else if(item.status==="C")counts.copied++;else counts.modified++;}
    return {...repo,available:true,base,target:target||"Рабочая копия",counts,changes};
  }
  async diff(projectRoot,{base="HEAD",target=null,filePath}={}){
    const safe=slash(filePath);if(!safe||safe.split("/").some(part=>part===".."))throw new Error("Недопустимый путь файла.");
    base=this.safeRef(base,"HEAD");if(target)target=this.safeRef(target);
    const args=target?["diff","--no-ext-diff","--unified=3",base,target,"--",safe]:["diff","--no-ext-diff","--unified=3",base,"--",safe];
    let content=await this.run(projectRoot,args);
    if(!content&&target===null){try{content=await fs.readFile(path.join(projectRoot,...safe.split("/")),"utf8");}catch(error){content="";}}
    return {filePath:safe,content:content.slice(0,2_000_000),truncated:content.length>2_000_000};
  }
}

const DEFAULT_AI_SETTINGS={operationTokenLimit:250000,dailyTokenLimit:1000000,projectTokenLimit:5000000,customExclusions:[],blockOnSecrets:true};
const SECRET_PATTERNS=[
  ["Закрытый ключ",/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
  ["OpenAI API-ключ",/\bsk-[A-Za-z0-9_-]{20,}\b/],
  ["GitHub-токен",/\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b/],
  ["AWS access key",/\bAKIA[0-9A-Z]{16}\b/],
  ["Пароль в конфигурации",/\b(?:password|passwd|secret)\s*[:=]\s*["'][^"']{6,}["']/i]
];

class AiSafetyService{
  constructor({userDataPath,codeMapService}){this.file=path.join(userDataPath,"ai-safety.json");this.ledgerFile=path.join(userDataPath,"ai-usage-ledger.json");this.codeMapService=codeMapService;this.approvals=new Map();this.secretScanCache=new Map();this.settingsCache=null;this.ledgerCache=null;}
  async settings(){if(!this.settingsCache)this.settingsCache={...DEFAULT_AI_SETTINGS,...await readJson(this.file,{})};return {...this.settingsCache,customExclusions:[...(this.settingsCache.customExclusions||[])]};}
  async updateSettings(patch={}){
    const current=await this.settings(),next={...current};
    for(const key of ["operationTokenLimit","dailyTokenLimit","projectTokenLimit"])if(Number.isFinite(Number(patch[key])))next[key]=Math.max(1000,Math.round(Number(patch[key])));
    if(Array.isArray(patch.customExclusions))next.customExclusions=patch.customExclusions.map(String).map(v=>v.trim()).filter(Boolean).slice(0,100);
    if(typeof patch.blockOnSecrets==="boolean")next.blockOnSecrets=patch.blockOnSecrets;
    await writeJsonAtomic(this.file,next);this.settingsCache=next;this.secretScanCache.clear();return {...next};
  }
  excluded(filePath,settings){
    const value=`/${slash(filePath).toLowerCase()}`,name=value.split("/").pop();
    if(/\/(?:\.git|node_modules|dist|releases|artifacts|coverage)\//.test(value))return "служебная папка";
    if(/(?:^|\/)\.env(?:\.|$)/.test(value)||/\.(?:pem|key|p12|pfx)$/i.test(name)||/^(?:id_rsa|id_ed25519)$/i.test(name))return "секретный тип файла";
    for(const pattern of settings.customExclusions||[]){const token=slash(pattern).toLowerCase().replace(/\*/g,"");if(token&&value.includes(token))return `маска ${pattern}`;}
    return null;
  }
  async usage(projectRoot){
    const ledger=this.ledgerCache||(this.ledgerCache=await readJson(this.ledgerFile,{entries:[]})),today=new Date().toISOString().slice(0,10),projectKey=hash(path.resolve(projectRoot)).slice(0,24);
    const number=value=>Number.isFinite(Number(value))?Number(value):0;
    return {today:(ledger.entries||[]).filter(e=>e.day===today).reduce((sum,e)=>sum+number(e.totalTokens),0),project:(ledger.entries||[]).filter(e=>e.projectKey===projectKey).reduce((sum,e)=>sum+number(e.totalTokens),0)};
  }
  async recordUsage(projectRoot,usage={},metadata={}){
    const ledger=this.ledgerCache||(this.ledgerCache=await readJson(this.ledgerFile,{version:1,entries:[]})),totalTokens=Number(usage.totalTokens)||Number(usage.inputTokens||0)+Number(usage.outputTokens||0);
    ledger.entries.push({at:new Date().toISOString(),day:new Date().toISOString().slice(0,10),projectKey:hash(path.resolve(projectRoot)).slice(0,24),totalTokens,inputTokens:Number(usage.inputTokens)||0,outputTokens:Number(usage.outputTokens)||0,modelId:String(metadata.modelId||""),operation:String(metadata.operation||"description")});
    ledger.entries=ledger.entries.slice(-5000);this.ledgerCache=ledger;await writeJsonAtomic(this.ledgerFile,ledger);return {recorded:true,totalTokens};
  }
  issueApproval(projectRoot,report){
    const now=Date.now();for(const [id,value] of this.approvals)if(value.used||value.expiresAt<now)this.approvals.delete(id);
    while(this.approvals.size>=256)this.approvals.delete(this.approvals.keys().next().value);
    this.approvals.set(report.approvalId,{projectRoot:path.resolve(projectRoot),expiresAt:now+10*60*1000,blocked:report.blocked,used:false});return report;
  }
  async preflight(projectRoot,{scope={kind:"project",path:""},mode="project",modelId="",reasoningEffort=""}={}){
    const settings=await this.settings(),tree=await this.codeMapService.projectTree(projectRoot),root=slash(scope.path),all=(tree.entries||[]).filter(item=>item.type==="file"&&(scope.kind==="project"||item.path===root||item.path.startsWith(`${root}/`)));
    const included=[],excluded=[],extensions={},secrets=[],scanCandidates=[];let characters=0;
    for(const item of all){
      const reason=this.excluded(item.path,settings);if(reason){excluded.push({path:item.path,reason});continue;}
      if(item.size>4*1024*1024){excluded.push({path:item.path,reason:"файл больше 4 МБ"});continue;}
      included.push({path:item.path,size:item.size,extension:item.extension||"(без расширения)"});extensions[item.extension||"(без расширения)"]=(extensions[item.extension||"(без расширения)"]||0)+1;
      characters+=Math.min(Number(item.size)||0,512000);
      if(item.size<=512000)scanCandidates.push(item);
    }
    const resolvedRoot=path.resolve(projectRoot);
    const scan=async item=>{
      const cacheKey=`${resolvedRoot}|${item.path}`,fingerprint=`${item.size||0}|${item.mtimeMs||0}`,cached=this.secretScanCache.get(cacheKey);
      if(cached?.fingerprint===fingerprint){secrets.push(...cached.findings.map(value=>({...value})));return;}
      const findings=[];
      try{
        const target=path.resolve(resolvedRoot,...slash(item.path).split("/"));
        let content="";
        if(target.startsWith(`${resolvedRoot}${path.sep}`)){
          const buffer=await fs.readFile(target);if(buffer.includes(0))return;content=buffer.toString("utf8");
        }else return;
        for(const [label,pattern] of SECRET_PATTERNS)if(pattern.test(content))findings.push({path:item.path,type:label});
      }catch(error){
        try{const preview=await this.codeMapService.readProjectFile(projectRoot,item.path);if(preview.kind==="text")for(const [label,pattern] of SECRET_PATTERNS)if(pattern.test(preview.content))findings.push({path:item.path,type:label});}catch(fallbackError){}
      }
      secrets.push(...findings);this.secretScanCache.set(cacheKey,{fingerprint,findings});if(this.secretScanCache.size>20000)this.secretScanCache.delete(this.secretScanCache.keys().next().value);
    };
    for(let offset=0;offset<scanCandidates.length;offset+=16){await Promise.all(scanCandidates.slice(offset,offset+16).map(scan));}
    const estimatedInputTokens=Math.ceil(characters/4),estimatedOutputTokens=Math.max(800,Math.ceil(included.length*(mode==="code"?650:220))),estimatedTokens=estimatedInputTokens+estimatedOutputTokens,current=await this.usage(projectRoot);
    const limitWarnings=[];
    if(estimatedTokens>settings.operationTokenLimit)limitWarnings.push("Лимит одной операции");
    if(current.today+estimatedTokens>settings.dailyTokenLimit)limitWarnings.push("Дневной лимит");
    if(current.project+estimatedTokens>settings.projectTokenLimit)limitWarnings.push("Лимит проекта");
    const approvalId=randomUUID(),blocked=Boolean((settings.blockOnSecrets&&secrets.length)||limitWarnings.length);
    const report={approvalId,createdAt:new Date().toISOString(),scope,mode,modelId,reasoningEffort,included,excluded,extensions,secrets,estimatedInputTokens,estimatedOutputTokens,estimatedTokens,usage:current,limits:settings,limitWarnings,blocked};
    return this.issueApproval(projectRoot,report);
  }
  async messagePreflight(projectRoot,{text="",attachments=[],selectedCapsuleCount=0,modelId="",reasoningEffort=""}={}){
    const settings=await this.settings(),included=[],excluded=[],extensions={},secrets=[];let characters=String(text).length;
    for(const [label,pattern] of SECRET_PATTERNS)if(pattern.test(String(text)))secrets.push({path:"Текст сообщения",type:label});
    for(const raw of Array.isArray(attachments)?attachments:[]){
      const filePath=String(raw?.name||raw?.fileName||raw?.path||"вложение"),size=Math.max(0,Number(raw?.size)||Number(raw?.bytes)||0),reason=this.excluded(filePath,settings),extension=path.extname(filePath).toLowerCase()||"(без расширения)";
      if(reason){excluded.push({path:filePath,reason});continue;}included.push({path:filePath,size,extension});extensions[extension]=(extensions[extension]||0)+1;characters+=Math.min(size,512000);
    }
    if(Number(selectedCapsuleCount)>0){included.push({path:`Выбранные капсулы: ${Number(selectedCapsuleCount)}`,size:0,extension:"контекст"});extensions["контекст"]=(extensions["контекст"]||0)+1;characters+=Number(selectedCapsuleCount)*1200;}
    if(!included.length)included.push({path:"Текст сообщения",size:String(text).length,extension:"сообщение"});
    const estimatedInputTokens=Math.ceil(characters/4),estimatedOutputTokens=Math.max(800,Math.ceil(estimatedInputTokens*.6)),estimatedTokens=estimatedInputTokens+estimatedOutputTokens,current=await this.usage(projectRoot),limitWarnings=[];
    if(estimatedTokens>settings.operationTokenLimit)limitWarnings.push("Лимит одной операции");if(current.today+estimatedTokens>settings.dailyTokenLimit)limitWarnings.push("Дневной лимит");if(current.project+estimatedTokens>settings.projectTokenLimit)limitWarnings.push("Лимит проекта");
    const approvalId=randomUUID(),blocked=Boolean((settings.blockOnSecrets&&secrets.length)||limitWarnings.length),report={approvalId,createdAt:new Date().toISOString(),scope:{kind:"message",path:""},mode:"chat",modelId,reasoningEffort,included,excluded,extensions,secrets,estimatedInputTokens,estimatedOutputTokens,estimatedTokens,usage:current,limits:settings,limitWarnings,blocked};
    return this.issueApproval(projectRoot,report);
  }
  approve(projectRoot,{approvalId,confirmed=false}={}){
    const approval=this.approvals.get(String(approvalId||""));
    if(!approval||approval.used||approval.expiresAt<Date.now()||approval.projectRoot!==path.resolve(projectRoot))throw new Error("Предпросмотр ИИ устарел. Откройте его снова.");
    if(approval.blocked&&!confirmed)throw new Error("Найдены секреты или превышение лимита. Требуется явное подтверждение.");
    this.approvals.delete(String(approvalId||""));return true;
  }
}

class ReleaseService{
  constructor({userDataPath,app,applicationLogService}){this.userDataPath=userDataPath;this.app=app;this.logs=applicationLogService;}
  info(){return {name:this.app.getName(),version:this.app.getVersion(),electron:process.versions.electron,node:process.versions.node,chrome:process.versions.chrome,platform:`${process.platform} ${process.arch}`,packaged:this.app.isPackaged,channel:process.env.VSC_UPDATE_CHANNEL||"stable",indexSchema:6,build:process.env.VSC_BUILD_ID||"local"};}
  async supportData(){
    const startup=await readUtf8Tail(path.join(this.userDataPath,"startup-errors.log"),50000);
    const crashFiles=await fs.readdir(this.app.getPath?.("crashDumps")||path.join(this.userDataPath,"Crashpad")).catch(()=>[]);
    const journal=this.logs?.summary?.()||{};delete journal.logsDirectory;
    return {createdAt:new Date().toISOString(),notice:"Исходный код, содержимое файлов и секреты не включаются.",application:this.info(),system:{release:os.release(),totalMemoryMb:Math.round(os.totalmem()/1024/1024),freeMemoryMb:Math.round(os.freemem()/1024/1024),locale:Intl.DateTimeFormat().resolvedOptions().locale},journal,crashReports:{count:crashFiles.length,names:crashFiles.map(name=>path.basename(name)).slice(-50)},startupErrors:startup.slice(-50000)};
  }
}

module.exports={RecoveryService,GitChangeService,AiSafetyService,ReleaseService,writeJsonAtomic,readJson};
