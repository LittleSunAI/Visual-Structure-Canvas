"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");
const crypto=require("node:crypto");
const {AtomicJsonStore}=require("../multi-project/atomic-json-store");

const clone=value=>JSON.parse(JSON.stringify(value));
const now=()=>new Date().toISOString();
function fail(code,message,details={}){const error=new Error(message);error.code=code;error.details=details;throw error;}

function initialState({projectId,sourceRoot,dataRoot}){
  return {schemaVersion:1,projectId:String(projectId),sourceRoot:path.resolve(sourceRoot),dataRoot:path.resolve(dataRoot),revision:0,
    preparation:{status:"NOT_PREPARED",operationId:null,startedAt:null,completedAt:null,error:null,progress:{files:0,bytes:0}},
    groups:[],tasks:[],activeVariantId:null,baselineId:null,createdAt:now(),updatedAt:now()};
}

class ExperimentalTestingStore{
  constructor({rootForProject,startupRootsForProject=null}={}){if(typeof rootForProject!=="function")throw new Error("ExperimentalTestingStore requires rootForProject().");this.rootForProject=rootForProject;this.startupRootsForProject=startupRootsForProject;this.serial=new Map();this.fileSerial=new Map();}
  async startupStoragePresenceReadonly(projectId){
    // Startup inventory must distinguish an unused tool from an unreadable
    // existing owner. Do not resolve a writable polygon, create a root or
    // switch to an empty namespace while checking this fact.
    if(!this.startupRootsForProject)return null;
    const roots=await this.startupRootsForProject(String(projectId));
    if(!Array.isArray(roots)||!roots.length||roots.length>4||roots.some(root=>typeof root!=="string"||!path.isAbsolute(root)))fail('TESTING_STARTUP_ROOT_INVALID','Configured polygon inventory roots are invalid.');
    let present=false;
    for(const root of roots){
      const full=path.resolve(root),drive=path.parse(full).root;
      if(full===drive)fail('TESTING_STARTUP_ROOT_INVALID','A drive root is not a polygon namespace.');
      let current=drive;
      for(const part of path.relative(drive,full).split(path.sep)){
        current=path.join(current,part);let stat;
        try{stat=await fs.lstat(current);}catch(error){if(error.code==='ENOENT')break;throw error;}
        if(stat.isSymbolicLink())fail('TESTING_READ_LINK','Polygon startup namespace is linked.');
        if(!stat.isDirectory())fail('TESTING_READ_INVALID','Polygon startup namespace is not a directory.');
        if(current===full)present=true;
      }
    }
    return present;
  }
  paths(projectId){const root=path.resolve(this.rootForProject(String(projectId)));return {root,state:path.join(root,"state.json"),worktree:path.join(root,"worktree"),baseline:path.join(root,"baseline"),variants:path.join(root,"variants"),objects:path.join(root,"objects"),tasks:path.join(root,"tasks"),lab:path.join(root,"lab"),datasets:path.join(root,"datasets"),materials:path.join(root,"materials"),applications:path.join(root,"applications"),journal:path.join(root,"journal")};}
  async readReadonly(projectId,{signal,maxBytes=4*1024*1024}={}){
    const paths=this.paths(projectId),check=async()=>{for(const file of [paths.root,paths.state]){try{if((await fs.lstat(file)).isSymbolicLink())fail('TESTING_READ_LINK','Linked testing state is unavailable.');}catch(error){if(error.code!=='ENOENT')throw error;}}};
    await check();const value=await new AtomicJsonStore({filePath:paths.state}).readBounded(null,{signal,maxBytes});await check();
    if(value&&(value.schemaVersion!==1||value.projectId!==String(projectId)||!Array.isArray(value.tasks)||!Array.isArray(value.groups)))fail('TESTING_READ_INVALID','Testing state identity or schema is invalid.');
    return value;
  }
  async readTaskJsonReadonly(projectId,taskId,name,{signal,maxBytes=4*1024*1024}={}){
    const fixed=new Set(['CHAT.json','RUN_INDEX.json','ANALYSIS_INDEX.json','CHANGE_INDEX.json','APPLICATION_INDEX.json','MATERIALS.json','EXECUTION_PLAN.json','AUTO_ANALYSIS.json']);
    if(!fixed.has(name)&&!/^APPLICATION-(?:CANDIDATE-)?[A-Za-z0-9_-]{1,150}\.json$/u.test(name)&&!/^(RUN|ANALYSIS|CHANGE)-[A-Za-z0-9_-]{1,150}\.json$/u.test(name)&&!/^TURN-(advisor|collector|analyst|executor)-[A-Za-z0-9_-]{1,150}\.json$/u.test(name))fail('INVALID_TASK_FILE','Only a native testing record can be read.');
    return this.#readTaskJsonBounded(projectId,taskId,name,{signal,maxBytes});
  }
  saveTaskInstructionSet(projectId,taskId,selection){
    return this.writeTaskJson(projectId,taskId,'INSTRUCTION-SET.json',{projectId:String(projectId),taskId,selection});
  }
  readTaskInstructionSet(projectId,taskId){
    return this.#readTaskJsonBounded(projectId,taskId,'INSTRUCTION-SET.json',{maxBytes:192*1024});
  }
  async #readTaskJsonBounded(projectId,taskId,name,{signal,maxBytes}){
    const root=this.paths(projectId).root,target=this.#taskPath(projectId,taskId,name),relative=path.relative(root,target),key=value=>process.platform==='win32'?value.toLowerCase():value;
    const base=await fs.realpath(root),check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);try{if((await fs.lstat(current)).isSymbolicLink()||key(await fs.realpath(current))!==key(path.resolve(base,path.relative(root,current))))fail('TESTING_READ_LINK','Native testing namespace is linked.');}catch(error){if(error.code==='ENOENT')break;throw error;}}};
    await check();const value=await new AtomicJsonStore({filePath:target}).readBounded(null,{signal,maxBytes});await check();
    if(value&&(typeof value!=='object'||Array.isArray(value)||value.taskId!==undefined&&value.taskId!==String(taskId)||value.projectId!==undefined&&value.projectId!==String(projectId)))fail('TESTING_READ_INVALID','Native testing record identity is invalid.');return value;
  }
  async readTaskDocumentReadonly(projectId,taskId,name,{signal,maxBytes=1024*1024}={}){
    if(!['NOTEBOOK.md','PROBE_QUEUE.md'].includes(name))fail('INVALID_TASK_FILE','Only an assigned native task document can be opened.');
    const root=this.paths(projectId).root,target=this.#taskPath(projectId,taskId,name),relative=path.relative(root,target),base=await fs.realpath(root),key=value=>process.platform==='win32'?value.toLowerCase():value;
    const check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);try{if((await fs.lstat(current)).isSymbolicLink()||key(await fs.realpath(current))!==key(path.resolve(base,path.relative(root,current))))fail('TESTING_READ_LINK','Native testing document namespace is linked.');}catch(error){if(error.code==='ENOENT')break;throw error;}}};
    signal?.throwIfAborted();await check();let handle;try{handle=await fs.open(target,'r');}catch(error){if(error.code==='ENOENT')return null;throw error;}
    try{
      const initial=await handle.stat();if(!initial.isFile())fail('TESTING_READ_INVALID','Native testing document is not a file.');
      const bytes=await require('../multi-project/bounded-file-read').readBoundedBuffer(handle,{signal,maxBytes}),after=await handle.stat();await check();const named=await fs.stat(target),same=value=>['dev','ino','size','mtimeMs','ctimeMs'].every(field=>initial[field]===value[field]);
      if(!same(after)||!same(named)||bytes.length!==initial.size)fail('CENTER_READ_CHANGED','Native testing document changed during read.');
      let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{fail('TESTING_READ_INVALID','Native testing document has invalid UTF-8.');}
      return {reference:name,text,hash:'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex'),bytes:bytes.length,version:'current-owned-document',acceptedVersionKnown:false};
    }finally{await handle.close();}
  }
  async journalReadonly(projectId,taskId,journalId,{sourceRoot,metadataOnly=false,signal,maxBytes=128*1024}={}){
    const {invariant}=require('../multi-project/errors'),{savedRevision}=require('../multi-project/control-center-read-utils'),{physicalPath}=require('../multi-project/model-source-permissions');
    invariant(typeof taskId==='string'&&/^[A-Za-z0-9_-]{1,150}$/.test(taskId)&&typeof journalId==='string'&&/^(application|revert|restore)-[a-z0-9-]{1,150}$/i.test(journalId),'TARGET_MISMATCH','Exact native testing journal identity is required.');
    invariant(typeof sourceRoot==='string'&&sourceRoot&&Number.isSafeInteger(maxBytes)&&maxBytes>0&&maxBytes<=1024*1024,'TARGET_MISMATCH','Native testing journal source or byte bound is invalid.');
    const paths=this.paths(projectId),file=path.join(paths.journal,journalId,'journal.json'),base=await fs.realpath(paths.root),relative=path.relative(paths.root,file);
    const check=async()=>{let current=paths.root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);try{const stat=await fs.lstat(current);invariant(!stat.isSymbolicLink()&&physicalPath(await fs.realpath(current))===physicalPath(path.resolve(base,path.relative(paths.root,current))),'TESTING_READ_LINK','Native file journal namespace is linked.');}catch(error){if(error.code==='ENOENT')return false;throw error;}}invariant(this.paths(projectId).root===paths.root,'CENTER_READ_CHANGED','Native testing journal root changed.');return true;};
    signal?.throwIfAborted();if(!await check())return null;const initial=await fs.stat(file);invariant(initial.isFile(),'TESTING_READ_INVALID','Native journal is not a file.');
    const revision=stat=>savedRevision([String(projectId),taskId,physicalPath(sourceRoot),physicalPath(paths.root),journalId,...['dev','ino','size','mtimeMs','ctimeMs'].map(k=>stat[k])]),sourceRevision=revision(initial);
    if(metadataOnly){invariant(await check()&&revision(await fs.stat(file))===sourceRevision,'CENTER_READ_CHANGED','Native file journal changed during capture.');return {journalId,sourceRevision,bytes:initial.size};}
    const state=await this.readReadonly(projectId,{signal,maxBytes:1024*1024});invariant(state&&state.tasks.filter(task=>task.taskId===taskId).length===1&&physicalPath(state.sourceRoot)===physicalPath(sourceRoot)&&physicalPath(state.dataRoot)===physicalPath(paths.root),'TARGET_MISMATCH','Native journal task/source belongs to another project.');
    const saved=await new AtomicJsonStore({filePath:file}).readBounded(null,{signal,maxBytes,withSource:true}),record=saved?.value;
    invariant(record?.schemaVersion===1&&record.taskId===taskId&&record.applicationId===journalId&&['promotion-confirm','promotion-revert','restore'].includes(record.kind)&&['PREPARED','APPLYING','COMMITTED','ROLLING_BACK','ROLLED_BACK','RECOVERY_REQUIRED'].includes(record.status)&&Array.isArray(record.entries),'TESTING_READ_INVALID','Native journal has a foreign or invalid identity/status.');
    invariant(record.kind==='restore'?journalId.startsWith('restore-'):typeof record.sourceRoot==='string'&&physicalPath(record.sourceRoot)===physicalPath(sourceRoot)&&journalId.startsWith(record.kind==='promotion-revert'?'revert-':'application-'),'TARGET_MISMATCH','Native journal source/kind is different.');
    const names=new Set();for(const row of record.entries)invariant(row&&typeof row.path==='string'&&row.path&&!/[\\\\\0]/.test(row.path)&&!path.posix.isAbsolute(row.path)&&!path.win32.isAbsolute(row.path)&&!row.path.split('/').some(part=>['','..','.'].includes(part))&&!names.has(row.path)&&names.add(row.path)&&['beforeHash','afterHash'].every(key=>row[key]===null||typeof row[key]==='string'&&/^sha256:[a-f0-9]{64}$/i.test(row[key])),'TESTING_READ_INVALID','Native journal file assignment is invalid.');
    invariant(await check()&&revision(await fs.stat(file))===sourceRevision&&savedRevision(state)===savedRevision(await this.readReadonly(projectId,{signal,maxBytes:1024*1024})),'CENTER_READ_CHANGED','Native journal or task changed during read.');
    return {journalId,sourceRevision,sha256:saved.sha256,bytes:saved.bytes,record};
  }
  async variantFileReadonly(projectId,taskId,{kind,nativeId,side,relativePath,expectedHash,sourceRoot,runId=null},{signal,maxBytes=256*1024}={}){
    const {invariant}=require('../multi-project/errors'),{savedRevision}=require('../multi-project/control-center-read-utils'),{physicalPath}=require('../multi-project/model-source-permissions');
    invariant(['run','change','candidate','application'].includes(kind)&&typeof nativeId==='string'&&/^[A-Za-z0-9_-]{1,150}$/.test(nativeId)&&['before','after'].includes(side)&&typeof relativePath==='string'&&relativePath.length<=4096&&!/[\\:\0]/u.test(relativePath)&&relativePath.split('/').every(part=>part&&part!=='.'&&part!=='..')&&/^sha256:[a-f0-9]{64}$/.test(expectedHash||'')&&typeof sourceRoot==='string'&&path.isAbsolute(sourceRoot),'TARGET_MISMATCH','Exact saved polygon operation/file/side/hash/source is required.');
    invariant(Number.isSafeInteger(maxBytes)&&maxBytes>0&&maxBytes<=1024*1024,'READ_LIMIT','Invalid saved polygon file budget.');
    const paths=this.paths(projectId),base=await fs.realpath(paths.root),physical=physicalPath,check=async file=>{const relative=path.relative(paths.root,file);invariant(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'TARGET_MISMATCH','Polygon version escaped native storage.');let current=paths.root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);const stat=await fs.lstat(current);invariant(!stat.isSymbolicLink()&&physical(await fs.realpath(current))===physical(path.resolve(base,path.relative(paths.root,current))),'TESTING_READ_LINK','Saved polygon version is linked.');}invariant(this.paths(projectId).root===paths.root,'CENTER_READ_CHANGED','Native polygon root changed.');};
    const state=await this.readReadonly(projectId,{signal,maxBytes:1024*1024});invariant(state&&state.tasks.filter(task=>task.taskId===String(taskId)).length===1&&physical(state.sourceRoot)===physical(sourceRoot)&&physical(state.dataRoot)===physical(paths.root),'TARGET_MISMATCH','Saved polygon task/source belongs to another project.');
    const promotion=['candidate','application'].includes(kind),definition={run:['runId','RUN','RUN_INDEX.json','runs'],change:['changeId','CHANGE','CHANGE_INDEX.json','changes'],candidate:['candidateId','APPLICATION-CANDIDATE','APPLICATION_INDEX.json','candidates'],application:['applicationId','APPLICATION','APPLICATION_INDEX.json','applications']}[kind],[field,prefix,indexName,list]=definition,name=prefix+'-'+nativeId+'.json',index=await this.readTaskJsonReadonly(projectId,taskId,indexName,{signal,maxBytes:2*1024*1024}),record=await this.readTaskJsonReadonly(projectId,taskId,name,{signal,maxBytes:1024*1024}),rows=index?.[list];
    invariant(Array.isArray(rows)&&rows.filter(row=>row[field]===nativeId).length===1&&record?.[field]===nativeId&&record.taskId===String(taskId),'TARGET_MISMATCH','Saved polygon operation is not an exact indexed task member.');
    const indexed=rows.find(row=>row[field]===nativeId),bindingKeys=promotion?['runId','candidateId','baseVariantId','candidateVariantId','revision','sourceAnchorId','diff',...(kind==='candidate'?['allDiff']:[])]:['inputVariantId','outputVariantId','changes'];invariant(bindingKeys.every(key=>savedRevision(indexed[key]??null)===savedRevision(record[key]??null)),'CENTER_READ_CHANGED','Polygon index and saved operation disagree.');
    let sourceRuns=null;if(promotion){invariant(typeof runId==='string'&&record.runId===runId,'TARGET_MISMATCH','Saved promotion belongs to another selected source run.');const runs=sourceRuns=await this.readTaskJsonReadonly(projectId,taskId,'RUN_INDEX.json',{signal,maxBytes:2*1024*1024});invariant(runs?.schemaVersion===1&&Array.isArray(runs.runs)&&runs.runs.filter(row=>row.runId===runId).length===1,'TARGET_MISMATCH','Saved promotion source run is not an exact task member.');}
    const fileRows=promotion?(kind==='candidate'?record.allDiff??record.diff:record.diff):record.changes;invariant(Array.isArray(fileRows),'TARGET_MISMATCH','Saved operation file inventory is unavailable.');const files=fileRows.filter(file=>file.path===relativePath);invariant(files.length===1&&files[0][side+'Hash']===expectedHash,'TARGET_MISMATCH','File path/side/hash is not assigned to this polygon operation.');
    const variantId=promotion?(side==='before'?record.baseVariantId??null:record.candidateVariantId??null):side==='before'?record.inputVariantId:record.outputVariantId;let manifest=null,readManifest=null,expectedSize=null;
    if(!promotion){invariant(typeof variantId==='string'&&(variantId===state.baselineId||/^variant-[a-f0-9]{20}$/.test(variantId)),'TARGET_MISMATCH','Saved polygon variant is invalid.');const manifestFile=variantId===state.baselineId?path.join(paths.baseline,'manifest.json'):path.join(paths.variants,variantId+'.json');readManifest=async()=>{await check(manifestFile);const value=await new AtomicJsonStore({filePath:manifestFile}).readBounded(null,{signal,maxBytes:2*1024*1024});await check(manifestFile);return value;};manifest=await readManifest();
     invariant(manifest?.schemaVersion===1&&Array.isArray(manifest.entries)&&(variantId===state.baselineId?manifest.projectId===String(projectId)&&physical(manifest.sourceRoot)===physical(sourceRoot):manifest.variantId===variantId),'TARGET_MISMATCH','Native variant manifest belongs to another variant/source.');const entries=manifest.entries.filter(entry=>entry.path===relativePath);invariant(entries.length===1&&entries[0].hash===expectedHash&&Number.isSafeInteger(entries[0].size)&&entries[0].size>=0,'TARGET_MISMATCH','Saved file digest is absent from its assigned variant.');expectedSize=entries[0].size;
    }
    const digest=expectedHash.slice(7),file=path.join(paths.objects,digest.slice(0,2),digest);let handle;
    try{
      signal?.throwIfAborted();await check(file);const named=await fs.stat(file);handle=await fs.open(file,'r');const before=await handle.stat(),same=other=>['dev','ino','size','mtimeMs','ctimeMs'].every(key=>before[key]===other[key]);invariant(before.isFile()&&same(named),'CENTER_READ_CHANGED','Saved polygon object identity changed.');invariant(before.size<=maxBytes,'READ_LIMIT','Saved polygon text exceeds the byte budget.');
      const bytes=await require('../multi-project/bounded-file-read').readBoundedBuffer(handle,{maxBytes,signal});invariant((expectedSize===null||bytes.length===expectedSize)&&'sha256:'+crypto.createHash('sha256').update(bytes).digest('hex')===expectedHash,'TESTING_FILE_HASH_CHANGED','Saved polygon bytes do not match the assigned version.');let text;try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}catch{fail('TESTING_FILE_NOT_TEXT','Saved polygon file is not valid UTF8.');}invariant(!text.includes('\0'),'TESTING_FILE_NOT_TEXT','Saved polygon file is not text.');
      invariant(savedRevision(state)===savedRevision(await this.readReadonly(projectId,{signal,maxBytes:1024*1024}))&&savedRevision(index)===savedRevision(await this.readTaskJsonReadonly(projectId,taskId,indexName,{signal,maxBytes:2*1024*1024}))&&savedRevision(record)===savedRevision(await this.readTaskJsonReadonly(projectId,taskId,name,{signal,maxBytes:1024*1024}))&&(!sourceRuns||savedRevision(sourceRuns)===savedRevision(await this.readTaskJsonReadonly(projectId,taskId,'RUN_INDEX.json',{signal,maxBytes:2*1024*1024})))&&(!readManifest||savedRevision(manifest)===savedRevision(await readManifest())),'CENTER_READ_CHANGED','Native polygon assignment changed during version read.');
      await check(file);invariant(same(await handle.stat())&&same(await fs.stat(file))&&bytes.length===before.size,'CENTER_READ_CHANGED','Saved polygon object changed during readback.');signal?.throwIfAborted();
      return {relativePath,side,kind,nativeId,...(promotion?{sourceRunId:record.runId}:{}),variantId,versionBasis:promotion?'native-promotion-receipt':'native-variant-manifest',sha256:expectedHash,byteLength:bytes.length,text,hashVerified:true,version:'saved-native-polygon-object',currentSourceVerified:false,sourceRevision:savedRevision([projectId,paths.root,taskId,kind,nativeId,side,relativePath,expectedHash,state,index,record,manifest])};
    }catch(error){if(error.code==='ENOENT')fail('TESTING_FILE_UNAVAILABLE','Assigned native polygon file bytes are not retained.');throw error;}finally{await handle?.close();}
  }
  async read(projectId,{sourceRoot}={}){
    const paths=this.paths(projectId),store=new AtomicJsonStore({filePath:paths.state}),value=await store.read(null);
    if(value)return clone(value);
    if(!sourceRoot)return null;
    return initialState({projectId,sourceRoot,dataRoot:paths.root});
  }
  write(projectId,updater,{sourceRoot,expectedRevision=null,assertCurrent}={}){
    if(assertCurrent!==undefined&&typeof assertCurrent!=='function')throw new TypeError('Native testing guard must be a trusted synchronous callback.');
    const key=String(projectId),previous=this.serial.get(key)||Promise.resolve();
    const operation=previous.catch(()=>{}).then(async()=>{
      const paths=this.paths(key),store=new AtomicJsonStore({filePath:paths.state});
      const current=(await store.read(null))||initialState({projectId:key,sourceRoot,dataRoot:paths.root});
      if(expectedRevision!==null&&Number(expectedRevision)!==Number(current.revision))fail("STALE_REVISION","Состояние тестирования уже изменилось.",{expected:Number(expectedRevision),actual:Number(current.revision)});
      assertCurrent?.();const draft=clone(current),result=await updater(draft,paths),next=result&&result.state?result.state:draft;
      next.schemaVersion=1;next.projectId=key;next.revision=Number(current.revision)+1;next.updatedAt=now();
      await fs.mkdir(paths.root,{recursive:true});await store.write(next,{assertCurrent});
      return {state:clone(next),result:result&&result.state?result.result:result};
    }).finally(()=>{if(this.serial.get(key)===operation)this.serial.delete(key);});
    this.serial.set(key,operation);return operation;
  }
  async ensureLayout(projectId){const value=this.paths(projectId);await Promise.all([value.root,value.tasks,value.lab,value.datasets,value.materials,value.applications,value.journal,value.objects,value.baseline,value.variants].map(dir=>fs.mkdir(dir,{recursive:true})));return value;}
  #taskPath(projectId,taskId,name){for(const value of [taskId,name])if(!value||/[\\/:\x00]/.test(String(value))||[".",".."].includes(String(value)))fail("INVALID_TASK_FILE","Некорректный адрес документа задачи.");return path.join(this.paths(projectId).tasks,String(taskId),String(name));}
  #serialFile(target,operation){const previous=this.fileSerial.get(target)||Promise.resolve();const next=previous.catch(()=>{}).then(operation).finally(()=>{if(this.fileSerial.get(target)===next)this.fileSerial.delete(target);});this.fileSerial.set(target,next);return next;}
  async #writeFile(target,text){await fs.mkdir(path.dirname(target),{recursive:true});const temporary=`${target}.${process.pid}.${crypto.randomUUID()}.tmp`;try{await fs.writeFile(temporary,String(text??""),"utf8");for(let attempt=0;;attempt++){try{await fs.rename(temporary,target);break;}catch(error){if(!["EPERM","EBUSY","EACCES"].includes(error.code)||attempt===13)throw error;await new Promise(resolve=>setTimeout(resolve,20*(attempt+1)));}}}finally{await fs.rm(temporary,{force:true}).catch(()=>{});}return target;}
  async #readFile(target){try{return await fs.readFile(target,"utf8");}catch(error){if(error.code==="ENOENT")return "";throw error;}}
  writeTaskDocument(projectId,taskId,name,text){const target=this.#taskPath(projectId,taskId,name);return this.#serialFile(target,()=>this.#writeFile(target,text));}
  readTaskDocument(projectId,taskId,name){return this.#readFile(this.#taskPath(projectId,taskId,name));}
  // Only the read/modify/write is serialized; no model wait holds this queue.
  updateTaskJson(projectId,taskId,name,fallback,update){const target=this.#taskPath(projectId,taskId,name);return this.#serialFile(target,async()=>{const text=await this.#readFile(target),current=text.trim()?JSON.parse(text):clone(fallback);const result=await update(current);const next=result===undefined?current:result;await this.#writeFile(target,`${JSON.stringify(next,null,2)}\n`);return clone(next);});}
  writeTaskDocumentIfUnchanged(projectId,taskId,name,expected,text){const target=this.#taskPath(projectId,taskId,name);return this.#serialFile(target,async()=>{if(await this.#readFile(target)!==String(expected??""))return false;await this.#writeFile(target,text);return true;});}
  async writeTaskJson(projectId,taskId,name,value){return this.writeTaskDocument(projectId,taskId,name,`${JSON.stringify(value,null,2)}\n`);}
  async readTaskJson(projectId,taskId,name,fallback){const text=await this.readTaskDocument(projectId,taskId,name);if(!text.trim())return clone(fallback);return JSON.parse(text);}
}

module.exports={ExperimentalTestingStore,initialState};
