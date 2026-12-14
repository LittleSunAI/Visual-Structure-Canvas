"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const displaySnapshot=require('./managed-display-snapshot');
const nativeMessageBinding=require('./native-message-binding');

function materialReferenceReadonly(projectPath,threadId,kind,item){
  const id=kind==='material'?item?.materialId||item?.id:item?.id;
  if(!['material','document'].includes(kind)||typeof id!=='string'||!id||id.length>250||/[\r\n\0]/u.test(id))return null;
  const revision=crypto.createHash('sha256').update(JSON.stringify([projectPath,threadId,kind,item])).digest('hex');
  return `ordinary-${kind}:${encodeURIComponent(id)}:${revision}`;
}
function materialTextPreviewSupportedReadonly(kind,item){
  const filename=kind==='material'?item?.sourcePath:item?.path;
  return !item?.excludedAt&&typeof filename==='string'&&path.isAbsolute(filename)&&['.txt','.md','.markdown','.json','.jsonl','.js','.cjs','.mjs','.ts','.tsx','.jsx','.css','.html','.xml','.yaml','.yml','.csv','.log'].includes(path.extname(filename).toLowerCase());
}

function emptyBucket() {
  return {schemaVersion: 2, activeThreadId: null, activeThreadIds: {ordinary:null}, threadIds: [], threadOwners: {}, bridgeMessages: {}, activeCanvasContexts: {}, implementationContexts: {}, pendingImplementationContext: null, documentReferences: {}, threadMaterials: {}};
}

function ordinaryInstructionSets(bucket){
  const value=bucket.ordinaryInstructionSets;
  if(value!==undefined&&(!value||typeof value!=='object'||Array.isArray(value)))throw Object.assign(Error('Saved ordinary-chat instruction bindings are invalid.'),{code:'ORDINARY_INSTRUCTION_CHANGED'});
  return value;
}

function validInstructionHash(value){return typeof value==='string'&&/^sha256:[a-f0-9]{64}$/u.test(value);}

const CONVERSATION_OWNER_KINDS = new Set(["ordinary", "idea-architect", "smart-memory", "project-check", "project-workflow", "experimental-testing", "project-cleanup", "project-logging", "project-autotests", "project-content", "ui-design", "code-map", "implementation-map", "auxiliary"]);

function normalizeThreadOwner(value, fallbackKind = null) {
  const kind=String(value?.kind||fallbackKind||"").trim();
  if(!CONVERSATION_OWNER_KINDS.has(kind))return null;
  const result={kind};
  for(const key of ["ownerId","workspaceId","stage","technicalWorkspaceId","planId","taskId","runId","sessionId","channel","operationId","role"]){
    const item=String(value?.[key]||"").trim();if(item)result[key]=item;
  }
  return result;
}

function sameThreadOwner(left,right){
  const a=normalizeThreadOwner(left),b=normalizeThreadOwner(right);
  return Boolean(a&&b&&JSON.stringify(a)===JSON.stringify(b));
}

function conversationOwnerMismatch(threadId, actualOwner, expectedOwner) {
  const expected=typeof expectedOwner==="string"?{kind:expectedOwner}:normalizeThreadOwner(expectedOwner);
  const error=new Error(`Thread ${threadId} belongs to ${actualOwner?.kind||"an unknown owner"}, not ${expected?.kind||"the requested owner"}.`);
  error.code="CONVERSATION_OWNER_MISMATCH";
  error.actualOwner=actualOwner||null;
  error.expectedOwner=expected||null;
  return error;
}

function normalizeBucket(value) {
  const legacyIds = Array.isArray(value?.threadIds) ? [...new Set(value.threadIds.map(String).filter(Boolean))] : [];
  const storedOwners=value?.threadOwners&&typeof value.threadOwners==="object"&&!Array.isArray(value.threadOwners)?value.threadOwners:{};
  const threadOwners={};
  for(const [threadId,owner] of Object.entries(storedOwners)){const normalized=normalizeThreadOwner(owner);if(normalized)threadOwners[String(threadId)]=normalized;}
  for(const threadId of legacyIds)if(!threadOwners[threadId])threadOwners[threadId]={kind:"ordinary"};
  const ordinaryIds=legacyIds.filter(threadId=>threadOwners[threadId]?.kind==="ordinary");
  const activeThreadIds=value?.activeThreadIds&&typeof value.activeThreadIds==="object"&&!Array.isArray(value.activeThreadIds)?{...value.activeThreadIds}:{};
  const legacyActive=String(value?.activeThreadId||"").trim()||null;
  if(!Object.prototype.hasOwnProperty.call(activeThreadIds,"ordinary"))activeThreadIds.ordinary=legacyActive;
  if(activeThreadIds.ordinary&&threadOwners[activeThreadIds.ordinary]?.kind!=="ordinary")activeThreadIds.ordinary=null;
  return {
    schemaVersion: 2,
    activeThreadId: activeThreadIds.ordinary || null,
    activeThreadIds,
    threadIds: ordinaryIds,
    threadOwners,
    bridgeMessages: value?.bridgeMessages && typeof value.bridgeMessages === "object" && !Array.isArray(value.bridgeMessages) ? {...value.bridgeMessages} : {},
    activeCanvasContexts: value?.activeCanvasContexts && typeof value.activeCanvasContexts === "object" && !Array.isArray(value.activeCanvasContexts) ? {...value.activeCanvasContexts} : {},
    implementationContexts: value?.implementationContexts && typeof value.implementationContexts === "object" && !Array.isArray(value.implementationContexts) ? {...value.implementationContexts} : {},
    pendingImplementationContext: value?.pendingImplementationContext && typeof value.pendingImplementationContext === "object" ? JSON.parse(JSON.stringify(value.pendingImplementationContext)) : null,
    documentReferences: value?.documentReferences && typeof value.documentReferences === "object" && !Array.isArray(value.documentReferences) ? {...value.documentReferences} : {},
    threadMaterials: value?.threadMaterials && typeof value.threadMaterials === "object" && !Array.isArray(value.threadMaterials) ? {...value.threadMaterials} : {},
    ordinaryLibraryCleanups: value?.ordinaryLibraryCleanups && typeof value.ordinaryLibraryCleanups === 'object' && !Array.isArray(value.ordinaryLibraryCleanups) ? {...value.ordinaryLibraryCleanups} : {},
    ...(value&&Object.hasOwn(value,'ordinaryLibraryActivity')?{ordinaryLibraryActivity:{...value.ordinaryLibraryActivity}}:{}),
    ...(value&&Object.hasOwn(value,'ordinaryWorkspaces')?{ordinaryWorkspaces:value.ordinaryWorkspaces&&typeof value.ordinaryWorkspaces==='object'&&!Array.isArray(value.ordinaryWorkspaces)?{...value.ordinaryWorkspaces}:value.ordinaryWorkspaces}:{}),
    ...(value&&Object.hasOwn(value,'ordinaryInstructionSets')?{ordinaryInstructionSets:value.ordinaryInstructionSets&&typeof value.ordinaryInstructionSets==='object'&&!Array.isArray(value.ordinaryInstructionSets)?{...value.ordinaryInstructionSets}:value.ordinaryInstructionSets}:{})
  };
}

function normalizeThreadSnapshot(value, threadId = null) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const id = String(value.threadId || threadId || "").trim();
  if (!id) return null;
  const managed=value.retention?.policy==='managed-public-snapshot';
  let messages = Array.isArray(value.messages)
    ? value.messages.filter(item => item && typeof item === "object").slice(managed?0:-1000).map(item => {
      const copy = nativeMessageBinding.sanitize(JSON.parse(JSON.stringify(item)),{threadId:id});
      if (copy.streaming) {
        copy.streaming = false;
        copy.stopped = true;
      }
      return copy;
    })
    : [];
  // Keep the local snapshot bounded and make a damaged/huge chat unable to block
  // opening the workspace. Older messages are available from App Server after
  // the connection recovers.
  while (!managed && messages.length > 1 && Buffer.byteLength(JSON.stringify(messages), "utf8") > 8 * 1024 * 1024) {
    messages = messages.slice(Math.max(1, Math.floor(messages.length / 10)));
  }
  const snapshot={
    schemaVersion: 1,
    threadId: id,
    title: String(value.title || "Новый чат").slice(0, 500),
    messages,
    updatedAt: value.updatedAt || new Date().toISOString(),
    ...displaySnapshot.metadata(value)
  };
  return managed?displaySnapshot.bounded(snapshot):snapshot;
}

async function writeJsonAtomic(file, value, beforeRename=null) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(3).toString("hex")}.tmp`;
  await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  let renamed = false;
  try {
    for (let attempt = 0; attempt < 8; attempt += 1) {
      try {
        if(beforeRename&&!(await beforeRename()))return false;
        await fs.rename(temporary, file);
        renamed = true;
        break;
      } catch (error) {
        const transient = process.platform === "win32" && ["EPERM", "EBUSY", "EACCES"].includes(error?.code);
        if (!transient || attempt === 7) throw error;
        await new Promise(resolve => setTimeout(resolve, 15 * (2 ** attempt)));
      }
    }
  } finally {
    if (!renamed) await fs.rm(temporary, {force: true}).catch(() => {});
  }
}

class ThreadRegistry {
  constructor({userDataPath, filePathForProject = null} = {}) {
    this.filePathForProject = typeof filePathForProject === "function" ? filePathForProject : null;
    this.filePath = userDataPath ? path.join(userDataPath, "codex-thread-registry.json") : null;
    if (!this.filePathForProject && !this.filePath) throw new Error("ThreadRegistry requires project storage or userDataPath.");
    this.data = {version: 1, projects: {}};
    this.loaded = false;
    this.projectBuckets = new Map();
    this.projectLoads = new Map();
    this.writeQueues = new Map();
    this.snapshotHashes = new Map();
  }

  key(projectPath) {
    return projectPath ? path.resolve(projectPath).replace(/[\\/]+$/, "").toLowerCase() : "__global__";
  }

  snapshotFilePath(projectPath, threadId) {
    const threadKey = crypto.createHash("sha256").update(String(threadId || "")).digest("hex");
    if (this.filePathForProject) {
      return path.join(path.dirname(this.filePathForProject(projectPath)), "snapshots", `${threadKey}.json`);
    }
    const projectKey = crypto.createHash("sha256").update(this.key(projectPath)).digest("hex");
    return path.join(path.dirname(this.filePath), "codex-thread-snapshots", projectKey, `${threadKey}.json`);
  }

  ordinaryInstructionFile(projectPath, hash){
    if(!validInstructionHash(hash))throw Object.assign(Error('Saved ordinary-chat instruction reference is invalid.'),{code:'ORDINARY_INSTRUCTION_CHANGED'});
    const snapshots=path.dirname(this.snapshotFilePath(projectPath,''));
    return path.join(path.dirname(snapshots),path.basename(snapshots)+'-ordinary-instructions',hash.slice(7)+'.json');
  }

  async readOrdinaryInstructionResource(projectPath, hash){
    const file=this.ordinaryInstructionFile(projectPath,hash);
    const value=await new AtomicJsonStore({filePath:file}).readBounded(null,{maxBytes:65536});
    if(!value||value.hash!==hash)throw Object.assign(Error('Saved ordinary-chat instruction resource is missing or changed.'),{code:'ORDINARY_INSTRUCTION_CHANGED'});
    require('./ordinary-instruction-parts').resolve(value);
    return value;
  }

  async load(projectPath = null) {
    if (this.filePathForProject) {
      return this.loadProjectBucket(projectPath);
    }
    if (this.loaded) return this.data;
    this.loaded = true;
    try {
      const read = JSON.parse(await fs.readFile(this.filePath, "utf8"));
      if (read?.version === 1 && read.projects) this.data = {version:1,projects:Object.fromEntries(Object.entries(read.projects).map(([key,value])=>[key,normalizeBucket(value)]))};
    } catch (_) {}
    return this.data;
  }

  async readBucketReadonly(projectPath,{signal,maxBytes=8*1024*1024}={}){
    const filename=this.filePathForProject?this.filePathForProject(projectPath):this.filePath;
    const check=async()=>{for(const file of [path.dirname(filename),filename]){try{if((await fs.lstat(file)).isSymbolicLink())throw new Error('Linked conversation registry is unavailable.');}catch(error){if(error.code!=='ENOENT')throw error;}}};
    await check();const stored=await new AtomicJsonStore({filePath:filename}).readBounded(null,{signal,maxBytes});await check();
    if(stored===null)return {bucket:null,coverage:{complete:true,storeAbsent:true}};
    if(!this.filePathForProject&&(stored.version!==1||!stored.projects||typeof stored.projects!=='object'||Array.isArray(stored.projects)))throw new Error('Saved global conversation registry is invalid.');
    const raw=this.filePathForProject?stored:stored.projects[this.key(projectPath)];
    if(raw===undefined)return {bucket:null,coverage:{complete:true,storeAbsent:true}};
    if(!raw||typeof raw!=='object'||Array.isArray(raw)||raw.schemaVersion!==undefined&&![1,2].includes(raw.schemaVersion)||raw.threadIds!==undefined&&!Array.isArray(raw.threadIds)||raw.threadOwners!==undefined&&(!raw.threadOwners||typeof raw.threadOwners!=='object'||Array.isArray(raw.threadOwners)))throw new Error('Saved conversation bucket is invalid.');
    if(!Array.isArray(raw.threadIds)&&raw.threadOwners===undefined)throw new Error('Saved conversation bucket has no native owner index.');
    const issues=[],invalid=new Set(),validId=id=>typeof id==='string'&&id.trim()===id&&id.length>0&&id.length<=250&&!/[\r\n\0]/.test(id);
    for(const [threadId,owner]of Object.entries(raw.threadOwners||{}))if(!validId(threadId)||!normalizeThreadOwner(owner)){invalid.add(threadId);issues.push({code:'THREAD_OWNER_INVALID'});}
    const threadIds=(raw.threadIds||[]).filter(id=>{if(validId(id))return true;issues.push({code:'THREAD_ID_INVALID'});return false;});
    const bucket=normalizeBucket({...raw,threadIds});
    if(raw.ordinaryWorkspaces!==undefined){
      if(!raw.ordinaryWorkspaces||typeof raw.ordinaryWorkspaces!=='object'||Array.isArray(raw.ordinaryWorkspaces))throw new Error('Saved ordinary workspace bindings are invalid.');
      const seen=new Set();for(const id of bucket.threadIds){const workspace=raw.ordinaryWorkspaces[id]??'thread:'+id;if(!require('./ordinary-chat-workspace').validKey(workspace)||seen.has(workspace))throw new Error('Saved ordinary workspace binding is invalid or ambiguous.');seen.add(workspace);}
    }
    for(const threadId of invalid){delete bucket.threadOwners[threadId];bucket.threadIds=bucket.threadIds.filter(id=>id!==threadId);for(const key of Object.keys(bucket.activeThreadIds))if(bucket.activeThreadIds[key]===threadId)bucket.activeThreadIds[key]=null;if(bucket.activeThreadId===threadId)bucket.activeThreadId=null;}
    return {bucket,coverage:{complete:!issues.length,legacy:raw.schemaVersion!==2,issues}};
  }

  // Compact title metadata from this owner's existing canonical snapshot header.
  // Does not parse message bodies or scan full histories, normalize caches, create snapshots or repair legacy files.
  async readOrdinarySummariesReadonly(projectPath,{threadIds,expectedBucketRevision,signal,maxHeaderBytes=4096}={}){
    const {invariant}=require('../multi-project/errors'),{savedRevision}=require('../multi-project/control-center-read-utils'),{readNativeBytes}=require('../multi-project/bounded-file-read');
    invariant(Array.isArray(threadIds)&&threadIds.length<=100&&new Set(threadIds).size===threadIds.length,'CENTER_READ_LIMIT','Invalid native title page.');
    invariant(Number.isSafeInteger(maxHeaderBytes)&&maxHeaderBytes>=256&&maxHeaderBytes<=4096,'CENTER_READ_LIMIT','Invalid native title header bound.');
    const before=await this.readBucketReadonly(projectPath,{signal});
    if(expectedBucketRevision!==undefined)invariant(savedRevision(before.bucket)===expectedBucketRevision,'CENTER_READ_CHANGED','Native title page registry changed.');
    const selection=value=>threadIds.map(id=>{invariant(typeof id==='string'&&value.bucket?.threadIds.includes(id)&&value.bucket.threadOwners[id]?.kind==='ordinary','TARGET_MISMATCH','Title belongs to another native conversation owner.');return {threadId:id,owner:value.bucket.threadOwners[id]};});
    const selected=selection(before),summaries={},issues=[];let headerBytesRead=0;
    const root=this.filePathForProject?path.dirname(this.filePathForProject(projectPath)):path.dirname(this.filePath),same=(a,b)=>['dev','ino','size','mtimeMs','ctimeMs'].every(key=>a[key]===b[key]);
    for(const {threadId}of selected){
      signal?.throwIfAborted();let handle;
      try{
        const filename=this.snapshotFilePath(projectPath,threadId),relative=path.relative(root,filename);invariant(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'TARGET_MISMATCH','Native title escaped its owned snapshot directory.');
        const check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);invariant(!(await fs.lstat(current)).isSymbolicLink(),'CENTER_DETAIL_UNAVAILABLE','Linked native title source is unavailable.');}};
        await check();handle=await fs.open(filename,'r');const stat=await handle.stat();invariant(stat.isFile(),'CENTER_DETAIL_UNAVAILABLE','Native title source is not a file.');
        const buffer=Buffer.alloc(Math.min(maxHeaderBytes,Math.max(1,stat.size))),{bytesRead}=await readNativeBytes(handle,buffer,0,buffer.length,0);headerBytesRead+=bytesRead;
        // A cut inside a later message's UTF-8 character must not corrupt an already complete header.
        const text=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,bytesRead),{stream:bytesRead<stat.size});
        const match=/^\s*\{\s*"schemaVersion"\s*:\s*1\s*,\s*"threadId"\s*:\s*("(?:[^"\\]|\\.)*")\s*,\s*"title"\s*:\s*("(?:[^"\\]|\\.)*")\s*,\s*"messages"\s*:\s*\[/u.exec(text);
        invariant(match,'CENTER_DETAIL_UNAVAILABLE','Canonical native snapshot title header is unavailable within bound.');
        const id=JSON.parse(match[1]),title=JSON.parse(match[2]);invariant(id===threadId&&typeof title==='string'&&title.length<=500&&title.trim(),'TARGET_MISMATCH','Native title header identity or title is invalid.');
        const after=await handle.stat(),named=await fs.stat(filename);await check();invariant(same(stat,after)&&same(after,named),'CENTER_READ_CHANGED','Native title source changed during read.');
        summaries[threadId]={title,source:'native-chat-snapshot-header',headerHash:'sha256:'+crypto.createHash('sha256').update(match[0]).digest('hex'),historyHydrated:false,messageBodyParsed:false};
      }catch(error){if(signal?.aborted||error.code==='CENTER_READ_LIMIT'||error.code==='CENTER_READ_CHANGED')throw error;
              if(error.code==='ENOENT'){try{const {ChatRecoveryJournal}=require('./chat-recovery-journal'),title=await new ChatRecoveryJournal({directoryForProject:()=>root}).readTitleReadonly(projectPath,threadId,{signal,maxBytes:maxHeaderBytes});headerBytesRead+=title.bytesRead;summaries[threadId]={title:title.title,source:title.source,titleRecordedAt:title.titleRecordedAt,headerHash:title.headerHash,historyHydrated:false,messageBodyParsed:false};continue;}catch(failure){if(signal?.aborted||failure.code==='CENTER_READ_LIMIT'||failure.code==='CENTER_READ_CHANGED')throw failure;}}
              issues.push({code:'THREAD_SUMMARY_HEADER_UNAVAILABLE',threadId});}
      finally{if(handle)await handle.close();}
    }
    const after=await this.readBucketReadonly(projectPath,{signal});invariant(savedRevision(selected)===savedRevision(selection(after)),'CENTER_READ_CHANGED','Native title owner binding changed during read.');
    if(expectedBucketRevision!==undefined)invariant(savedRevision(after.bucket)===expectedBucketRevision,'CENTER_READ_CHANGED','Native title page registry changed during read.');
    return {summaries,sourceRevision:savedRevision(summaries),headerBytesRead,coverage:{complete:before.coverage.complete&&after.coverage.complete&&!issues.length,source:'native-chat-snapshot-header-only',maxHeaderBytes,historyHydrated:false,messageBodyParsed:false,issues:[...(before.coverage.issues||[]),...(after.coverage.issues||[]),...issues]}};
  }

  async readThreadReadonly(projectPath,threadId,{signal,withSnapshot=false,maxBytes=8*1024*1024}={}){
    return this.#readOwnedSnapshotReadonly(projectPath,threadId,{signal,withSnapshot,maxBytes});
  }

  async ordinaryLibraryWorkspaceReadonly(projectPath,workspaceId){
    const {check,hash,plain,relative,signature}=require('./ordinary-library-files');check(require('./ordinary-chat-workspace').validKey(workspaceId),'TARGET_MISMATCH','Не подтверждён разговор библиотеки.');
    const select=saved=>{check(saved.coverage.complete,'CHAT_LIBRARY_UNCONFIRMED','Индекс разговоров неполон.');const bucket=saved.bucket;if(!bucket){check(workspaceId.startsWith('draft:'),'TARGET_MISMATCH','Не найден владелец библиотеки.');return {threadId:null,activity:null};}check(bucket.threadIds.length<=20000&&Object.keys(bucket.threadOwners).length<=20000,'READ_LIMIT','Слишком много владельцев разговоров.');const matches=Object.entries(bucket.threadOwners).filter(([id,owner])=>owner.kind==='ordinary'&&(bucket.ordinaryWorkspaces?.[id]||'thread:'+id)===workspaceId);check(matches.length<=1&&(matches.length||workspaceId.startsWith('draft:')),'TARGET_MISMATCH','Привязка библиотеки неоднозначна.');if(!matches.length)return {threadId:null,activity:null};const threadId=matches[0][0];check(bucket.threadIds.includes(threadId),'TARGET_MISMATCH','Обычный разговор отсутствует в native индексе.');return {threadId,activity:bucket.ordinaryLibraryActivity?.[threadId]??null,legacyReferences:!bucket.ordinaryLibraryActivity?.[threadId]&&!!((bucket.threadMaterials[threadId]||[]).length||(bucket.documentReferences[threadId]||[]).length)};};
    const before=await this.readBucketReadonly(projectPath,{maxBytes:8*1024*1024}),selected=select(before),registryFile=this.filePathForProject?this.filePathForProject(projectPath):this.filePath,root=path.dirname(registryFile),files=[];
    if(selected.threadId){const file=this.snapshotFilePath(projectPath,selected.threadId);relative(root,file);files.push(file);if(selected.legacyReferences)files.push(registryFile);}
    let latestActivity=selected.activity===null?null:Date.parse(selected.activity);check(latestActivity===null||Number.isFinite(latestActivity),'CHAT_LIBRARY_UNCONFIRMED','Не подтверждено время материалов разговора.');const observed=[];for(const file of files){const stat=await plain(file,{missing:true});if(!stat)continue;check(stat.isFile(),'CHAT_LIBRARY_UNCONFIRMED','Не подтверждён native файл активности.');observed.push({file,identity:signature(stat)});latestActivity=Math.max(latestActivity||0,stat.mtimeMs);}
    check(hash(JSON.stringify(select(await this.readBucketReadonly(projectPath,{maxBytes:8*1024*1024}))))===hash(JSON.stringify(selected)),'CHAT_LIBRARY_CHANGED','Владелец библиотеки изменился.');for(const row of observed)check(JSON.stringify(signature(await plain(row.file)))===JSON.stringify(row.identity),'CHAT_LIBRARY_CHANGED','Разговор изменился во время проверки.');return {threadId:selected.threadId,workspaceId,latestActivity,coverage:{complete:true,source:'native-library-owner-activity'}};
  }

  async readMaterialReadonly(projectPath,threadId,{reference,signal,maxBytes=256*1024}={}){
    const {invariant}=require('../multi-project/errors'),{readBoundedBuffer}=require('../multi-project/bounded-file-read');
    invariant(typeof reference==='string'&&reference.length<=1600&&/^ordinary-(material|document):[^:]+:[a-f0-9]{64}$/.test(reference),'TARGET_MISMATCH','Exact retained material reference is required.');
    invariant(Number.isSafeInteger(maxBytes)&&maxBytes>0&&maxBytes<=256*1024,'CENTER_READ_LIMIT','Invalid native material byte limit.');
    const source=await this.readThreadReadonly(projectPath,threadId,{signal}),kind=reference.startsWith('ordinary-material:')?'material':'document',items=kind==='material'?source.threadMaterials:source.documentReferences;
    const matches=items.filter(item=>materialReferenceReadonly(projectPath,threadId,kind,item)===reference);
    invariant(matches.length===1,'CENTER_READ_CHANGED','Retained material binding changed or is ambiguous.');
    const item=matches[0],filename=kind==='material'?item.sourcePath:item.path;
    invariant(materialTextPreviewSupportedReadonly(kind,item),'CENTER_DETAIL_UNAVAILABLE','This retained material has no supported text preview; use its native original viewer.');
    const absolute=path.resolve(filename),parsed=path.parse(absolute),parts=path.relative(parsed.root,absolute).split(path.sep);
    const checkPath=async()=>{
      signal?.throwIfAborted();let current=parsed.root,last;
      for(const part of parts){current=path.join(current,part);last=await fs.lstat(current);invariant(!last.isSymbolicLink(),'CENTER_DETAIL_UNAVAILABLE','Linked material source is unavailable.');}
      invariant(last?.isFile(),'CENTER_DETAIL_UNAVAILABLE','Material source is not a regular file.');return last;
    };
    const before=await checkPath(),same=(a,b)=>['dev','ino','size','mtimeMs','ctimeMs'].every(key=>a[key]===b[key]);
    const handle=await fs.open(absolute,'r');let bytes;
    try{
      invariant(same(before,await handle.stat()),'CENTER_READ_CHANGED','Material source changed before read.');
      try{bytes=await readBoundedBuffer(handle,{signal,maxBytes});}catch(error){if(error?.code==='READ_LIMIT')error.code='CENTER_READ_LIMIT';throw error;}
      invariant(same(before,await handle.stat())&&same(before,await checkPath()),'CENTER_READ_CHANGED','Material source changed during read.');
    }finally{await handle.close();}
    const after=await this.readThreadReadonly(projectPath,threadId,{signal});
    invariant(source.sourceRevision===after.sourceRevision,'CENTER_READ_CHANGED','Thread/material ownership changed while reading original.');
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes),bodyHash='sha256:'+crypto.createHash('sha256').update(bytes).digest('hex');
    return {reference,threadId,document:{title:item.name||item.title||path.basename(absolute),text,bodyHash,byteLength:bytes.length,modifiedAt:new Date(before.mtimeMs).toISOString(),versionBasis:'current-native-bound-file-not-historical-snapshot',savedMetadata:item},sourceRevision:require('../multi-project/control-center-read-utils').savedRevision([source.sourceRevision,reference,bodyHash]),coverage:{complete:false,source:'native-thread-material-owner',issues:[{code:'ORDINARY_MATERIAL_CURRENT_FILE_NOT_FROZEN_HISTORY'}]}};
  }

  async readOwnedThreadReadonly(projectPath,threadId,{owner,signal,withSnapshot=true,maxBytes=8*1024*1024}={}){
    const normalized=normalizeThreadOwner(owner);
    if(!normalized||normalized.kind==='ordinary'||!normalized.ownerId)throw Object.assign(Error('Exact native worker owner is required.'),{code:'TARGET_MISMATCH'});
    return this.#readOwnedSnapshotReadonly(projectPath,threadId,{owner:normalized,signal,withSnapshot,maxBytes});
  }

  async #readOwnedSnapshotReadonly(projectPath,threadId,{owner=null,signal,withSnapshot=false,maxBytes=8*1024*1024}={}){
    const {invariant}=require('../multi-project/errors'),{savedRevision}=require('../multi-project/control-center-read-utils');
    invariant(typeof threadId==='string'&&threadId.trim()===threadId&&threadId.length>0&&threadId.length<=250&&!/[\r\n\0]/u.test(threadId),'TARGET_MISMATCH','Native thread identity is invalid.');
    const select=value=>{
      invariant(owner?sameThreadOwner(value.bucket?.threadOwners[threadId],owner):value.bucket?.threadIds.includes(threadId)&&value.bucket.threadOwners[threadId]?.kind==='ordinary','TARGET_MISMATCH','Native thread differs from its exact conversation owner in this project.');
      return {threadId,owner:value.bucket.threadOwners[threadId],documentReferences:value.bucket.documentReferences[threadId]??[],threadMaterials:value.bucket.threadMaterials[threadId]??[],...(value.bucket.ordinaryLibraryCleanups?.[threadId]?{libraryCleanupCommandId:value.bucket.ordinaryLibraryCleanups[threadId]}:{}),...(value.bucket.ordinaryWorkspaces?.[threadId]!==undefined?{ordinaryWorkspaceId:value.bucket.ordinaryWorkspaces[threadId]}:{})};
    };
    const initial=await this.readBucketReadonly(projectPath,{signal,maxBytes}),selected=select(initial),filename=this.snapshotFilePath(projectPath,threadId),root=this.filePathForProject?path.dirname(this.filePathForProject(projectPath)):path.dirname(this.filePath);
    const readSnapshot=async()=>{
      const relative=path.relative(root,filename);invariant(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'TARGET_MISMATCH','Native snapshot escaped its owned chat store.');
      const check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);try{invariant(!(await fs.lstat(current)).isSymbolicLink(),'CENTER_DETAIL_UNAVAILABLE','Native chat snapshot is linked.');}catch(error){if(error.code!=='ENOENT')throw error;}}};
      await check();const value=await new AtomicJsonStore({filePath:filename}).readBounded(null,{signal,maxBytes});await check();
      if(value===null)return null;
      invariant(value.schemaVersion===1&&value.threadId===threadId&&typeof value.title==='string'&&Array.isArray(value.messages),'CENTER_PROVIDER_INVALID','Native chat snapshot identity or schema is invalid.');
      const ids=new Set();for(const message of value.messages){invariant(message&&typeof message.id==='string'&&message.id&&!ids.has(message.id)&&['user','assistant','system'].includes(message.role)&&typeof message.text==='string','CENTER_PROVIDER_INVALID','Native saved message is invalid or ambiguous.');ids.add(message.id);}
      return value;
    };
    const snapshot=withSnapshot?await readSnapshot():null,after=await this.readBucketReadonly(projectPath,{signal,maxBytes});
    invariant(savedRevision(selected)===savedRevision(select(after)),'CENTER_READ_CHANGED','Native thread ownership/materials changed during read.');
    if(withSnapshot)invariant(savedRevision(snapshot)===savedRevision(await readSnapshot()),'CENTER_READ_CHANGED','Native saved chat changed during read.');
    const publicSnapshot=snapshot?{...snapshot,...(snapshot.publicActivities!==undefined?displaySnapshot.metadata({publicActivities:snapshot.publicActivities,publicActivityRetention:snapshot.publicActivityRetention}):{}),messages:snapshot.messages.map(message=>nativeMessageBinding.sanitize(message,{threadId,...(owner?.taskId?{taskId:owner.taskId}:{}),...(owner?.role?{nativeRole:owner.role}:{})}))}:null;
    return {...selected,snapshot:publicSnapshot,sourceRevision:savedRevision([selected,snapshot]),coverage:{complete:initial.coverage.complete&&after.coverage.complete&&(!withSnapshot||snapshot!==null),source:withSnapshot?'saved-native-chat-snapshot':'native-thread-registry',fullThreadHistoryKnown:false,issues:[...(initial.coverage.issues||[]),...(after.coverage.issues||[]),...(withSnapshot&&snapshot===null?[{code:'THREAD_SNAPSHOT_NOT_RECORDED'}]:[])]}};
  }

  async readMailboxReceiptReadonly(projectPath,threadId,{owner,messageId,signal,maxBytes=128*1024}={}){
    const {invariant}=require('../multi-project/errors'),{savedRevision}=require('../multi-project/control-center-read-utils');
    invariant(typeof threadId==='string'&&threadId.length>0&&threadId.length<=250&&!/[\r\n\0]/u.test(threadId)&&['project-content','project-workflow'].includes(owner?.kind),'TARGET_MISMATCH','Native mailbox needs its exact worker thread.');
    require('../project-content/contracts').safeId(messageId);
    const checkOwner=async()=>{const value=await this.readBucketReadonly(projectPath,{signal});invariant(sameThreadOwner(value.bucket?.threadOwners[threadId],owner),'TARGET_MISMATCH','Native mailbox thread belongs to another owner.');return value.bucket.threadOwners[threadId];};
    const initial=await checkOwner(),root=this.filePathForProject?path.dirname(this.filePathForProject(projectPath)):path.dirname(this.filePath),filename=path.join(`${this.snapshotFilePath(projectPath,threadId)}.mailbox`,`${messageId}.json`),relative=path.relative(root,filename);
    invariant(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'TARGET_MISMATCH','Native mailbox escaped its chat store.');
    const canonical=await fs.realpath(root),key=value=>process.platform==='win32'?value.toLowerCase():value;
    const check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);try{invariant(!(await fs.lstat(current)).isSymbolicLink(),'CENTER_DETAIL_UNAVAILABLE','Native mailbox source is linked.');}catch(error){if(error.code!=='ENOENT')throw error;}}
      invariant(key(await fs.realpath(root))===key(canonical),'CENTER_READ_CHANGED','Native mailbox root changed.');
      const actual=await fs.realpath(filename).catch(error=>error.code==='ENOENT'?null:Promise.reject(error));if(actual!==null)invariant(key(actual)===key(path.resolve(canonical,relative)),'CENTER_DETAIL_UNAVAILABLE','Native mailbox left its canonical owner.');};
    await check();const value=await new AtomicJsonStore({filePath:filename}).readBounded(null,{signal,maxBytes});await check();
    invariant(savedRevision(initial)===savedRevision(await checkOwner()),'CENTER_READ_CHANGED','Native mailbox owner changed during read.');
    return {value,sourceRevision:savedRevision([initial,value])};
  }

  async loadProjectBucket(projectPath) {
    const key = this.key(projectPath);
    if (this.projectBuckets.has(key)) return this.projectBuckets.get(key);
    if (this.projectLoads.has(key)) return this.projectLoads.get(key);
    const operation = (async () => {
      let value = emptyBucket();
      try {
        value = normalizeBucket(JSON.parse(await fs.readFile(this.filePathForProject(projectPath), "utf8")));
      } catch (_) {}
      this.projectBuckets.set(key, value);
      return value;
    })().finally(() => this.projectLoads.delete(key));
    this.projectLoads.set(key, operation);
    return operation;
  }

  bucket(projectPath) {
    const key = this.key(projectPath);
    if (this.filePathForProject) {
      const bucket = this.projectBuckets.get(key);
      if (!bucket) throw new Error("Project chat registry was not loaded.");
      return bucket;
    }
    const bucket = this.data.projects[key] ||= emptyBucket();
    if (bucket.schemaVersion !== 2) this.data.projects[key] = normalizeBucket(bucket);
    const current=this.data.projects[key];
    if (!current.threadOwners || typeof current.threadOwners !== "object" || Array.isArray(current.threadOwners)) current.threadOwners = {};
    if (!current.activeThreadIds || typeof current.activeThreadIds !== "object" || Array.isArray(current.activeThreadIds)) current.activeThreadIds = {ordinary:current.activeThreadId||null};
    if (!Array.isArray(current.threadIds)) current.threadIds = [];
    if (!current.bridgeMessages || typeof current.bridgeMessages !== "object" || Array.isArray(current.bridgeMessages)) current.bridgeMessages = {};
    if (!current.activeCanvasContexts || typeof current.activeCanvasContexts !== "object" || Array.isArray(current.activeCanvasContexts)) current.activeCanvasContexts = {};
    if (!current.implementationContexts || typeof current.implementationContexts !== "object" || Array.isArray(current.implementationContexts)) current.implementationContexts = {};
    if (!current.documentReferences || typeof current.documentReferences !== "object" || Array.isArray(current.documentReferences)) current.documentReferences = {};
    if (!current.threadMaterials || typeof current.threadMaterials !== "object" || Array.isArray(current.threadMaterials)) current.threadMaterials = {};
    if (!current.pendingImplementationContext || typeof current.pendingImplementationContext !== "object") current.pendingImplementationContext = null;
    return current;
  }

  async readyBucket(projectPath) {
    await this.load(projectPath);
    return this.bucket(projectPath);
  }

  async add(projectPath, threadId,{ordinaryWorkspaceId=undefined,makeActive=true,ordinaryInstructionSet=undefined}={}) {
    return this.register(projectPath,threadId,{ordinaryWorkspaceId,ordinaryInstructionSet,makeActive,owner:{kind:"ordinary"}});
  }

  async register(projectPath, threadId, {makeActive = false, owner = {kind:"ordinary"}, allowReassign = false, allowFoundationTransition = false,ordinaryWorkspaceId=undefined,ordinaryInstructionSet=undefined} = {}) {
    const value = String(threadId || "").trim();
    if (!value) throw new Error("A thread id is required.");
    if(typeof makeActive!=='boolean'&&typeof makeActive!=='function')throw new Error('Active selection needs a native boolean or guarded callback.');
    const bucket = await this.readyBucket(projectPath);
    const normalizedOwner=normalizeThreadOwner(owner,"ordinary");
    if(!normalizedOwner)throw new Error("A supported conversation owner is required.");
    if(ordinaryWorkspaceId!==undefined){
      if(normalizedOwner.kind!=='ordinary'||!require('./ordinary-chat-workspace').validKey(ordinaryWorkspaceId))throw new Error('Ordinary workspace needs its exact ordinary owner.');
      if(bucket.ordinaryWorkspaces!==undefined&&(!bucket.ordinaryWorkspaces||typeof bucket.ordinaryWorkspaces!=='object'||Array.isArray(bucket.ordinaryWorkspaces)))throw new Error('Saved ordinary workspace bindings are invalid.');
      const saved=bucket.ordinaryWorkspaces||{};
      if(saved[value]!==undefined&&saved[value]!==ordinaryWorkspaceId||bucket.threadIds.some(id=>id!==value&&(saved[id]??'thread:'+id)===ordinaryWorkspaceId))throw new Error('Ordinary workspace is already bound to another conversation.');
    }
    const previous=bucket.threadOwners[value]||null;
    const canMigrateLegacyOrdinary=Boolean(allowReassign&&previous?.kind==="ordinary"&&normalizedOwner.kind!=="ordinary"&&!ordinaryInstructionSets(bucket)?.[value]);
    const canAdvanceFoundation=Boolean(allowFoundationTransition&&normalizedOwner.kind==="idea-architect"&&normalizedOwner.stage==="IDEA"&&normalizedOwner.workspaceId&&normalizedOwner.ownerId===normalizedOwner.workspaceId&&Object.keys(normalizedOwner).length===4&&sameThreadOwner(previous,{...normalizedOwner,stage:"FOUNDATION"}));
    if(previous&&!sameThreadOwner(previous,normalizedOwner)&&!canMigrateLegacyOrdinary&&!canAdvanceFoundation){
      const error=conversationOwnerMismatch(value,previous,normalizedOwner);error.requestedOwner=normalizedOwner;throw error;
    }
    if(ordinaryInstructionSet!=null){
      const selection=structuredClone(ordinaryInstructionSet);
      require('./ordinary-instruction-parts').resolve(selection);
      const prior=ordinaryInstructionSets(bucket)?.[value];
      if(normalizedOwner.kind!=='ordinary'||previous&&prior!==selection.hash)throw Object.assign(Error('Ordinary chat instructions are immutable once a thread is registered.'),{code:'ORDINARY_INSTRUCTION_CHANGED'});
      const file=this.ordinaryInstructionFile(projectPath,selection.hash);
      const store=new AtomicJsonStore({filePath:file});
      const stored=await store.readBounded(null,{maxBytes:65536});
      if(stored===null)await store.write(selection);
      else {
        require('./ordinary-instruction-parts').resolve(stored);
        if(stored.hash!==selection.hash)throw Object.assign(Error('Saved ordinary-chat instruction resource changed.'),{code:'ORDINARY_INSTRUCTION_CHANGED'});
      }
      if(bucket.threadOwners[value]!==undefined&&(!sameThreadOwner(bucket.threadOwners[value],normalizedOwner)||ordinaryInstructionSets(bucket)?.[value]!==selection.hash))throw Object.assign(Error('Ordinary chat owner changed while saving its instructions.'),{code:'ORDINARY_INSTRUCTION_CHANGED'});
      bucket.ordinaryInstructionSets||={};bucket.ordinaryInstructionSets[value]=selection.hash;
    }
    bucket.threadOwners[value]=normalizedOwner;
    if(ordinaryWorkspaceId!==undefined){bucket.ordinaryWorkspaces||={};bucket.ordinaryWorkspaces[value]=ordinaryWorkspaceId;}
    if(normalizedOwner.kind==="ordinary"){
      if(!bucket.threadIds.includes(value))bucket.threadIds.unshift(value);
    }else{
      bucket.threadIds=bucket.threadIds.filter(id=>id!==value);
      if(bucket.activeThreadId===value){bucket.activeThreadId=null;bucket.activeThreadIds.ordinary=null;}
    }
    if(typeof makeActive==='function'?makeActive():makeActive){bucket.activeThreadIds[normalizedOwner.kind]=value;if(normalizedOwner.kind==="ordinary")bucket.activeThreadId=value;}
    await this.save(projectPath);
    return bucket;
  }

  async claimThreadOwner(projectPath,threadId,owner,options={}){
    await this.register(projectPath,threadId,{owner,makeActive:Boolean(options.makeActive),allowReassign:Boolean(options.allowReassign),allowFoundationTransition:options.allowFoundationTransition===true});
    return this.threadOwner(projectPath,threadId);
  }

  async threadOwner(projectPath,threadId){const bucket=await this.readyBucket(projectPath);const owner=bucket.threadOwners[String(threadId||"")];return owner?JSON.parse(JSON.stringify(owner)):null;}

  async ordinaryInstructionSet(projectPath,threadId){
    const bucket=await this.readyBucket(projectPath),key=String(threadId||'');
    const hash=ordinaryInstructionSets(bucket)?.[key];
    if(hash===undefined)return null;
    if(bucket.threadOwners[key]?.kind!=='ordinary')throw conversationOwnerMismatch(key,bucket.threadOwners[key],{kind:'ordinary'});
    const value=await this.readOrdinaryInstructionResource(projectPath,hash);
    if(bucket.threadOwners[key]?.kind!=='ordinary'||ordinaryInstructionSets(bucket)?.[key]!==hash)throw Object.assign(Error('Ordinary chat owner changed while reading its instructions.'),{code:'ORDINARY_INSTRUCTION_CHANGED'});
    return value;
  }

  async assertThreadOwner(projectPath,threadId,expected){
    const owner=await this.threadOwner(projectPath,threadId);
    const expectedOwner=typeof expected==="string"?normalizeThreadOwner({kind:expected}):normalizeThreadOwner(expected);
    if(!owner||!expectedOwner||(typeof expected==="string"?owner.kind!==expectedOwner.kind:!sameThreadOwner(owner,expectedOwner)))throw conversationOwnerMismatch(threadId,owner,expectedOwner);
    return owner;
  }

  async activeFor(projectPath,kind="ordinary"){const bucket=await this.readyBucket(projectPath);return bucket.activeThreadIds[String(kind)]||null;}

  async setActiveFor(projectPath,kind,threadId){
    const ownerKind=String(kind||"");if(!CONVERSATION_OWNER_KINDS.has(ownerKind))throw new Error("A supported conversation owner kind is required.");
    const bucket=await this.readyBucket(projectPath),value=String(threadId||"").trim()||null;
    if(value){const owner=bucket.threadOwners[value];if(!owner||owner.kind!==ownerKind){const error=new Error(`Thread ${value} does not belong to ${ownerKind}.`);error.code="CONVERSATION_OWNER_MISMATCH";throw error;}}
    bucket.activeThreadIds[ownerKind]=value;if(ownerKind==="ordinary")bucket.activeThreadId=value;await this.save(projectPath);return bucket;
  }

  async importProjectThread(projectPath, threadId) {
    const value = String(threadId || "").trim();
    const bucket = await this.readyBucket(projectPath);
    if (!value) return {imported: false, activeThreadId: bucket.activeThreadId};
    if (bucket.threadIds.includes(value)) return {imported: false, activeThreadId: bucket.activeThreadId};
    bucket.threadIds.unshift(value);
    bucket.threadOwners[value]={kind:"ordinary"};
    if (!bucket.activeThreadId) {bucket.activeThreadId = value;bucket.activeThreadIds.ordinary=value;}
    await this.save(projectPath);
    return {imported: true, activeThreadId: bucket.activeThreadId};
  }

  async setActive(projectPath, threadId,{ifCurrent=null}={}) {
    const bucket = await this.readyBucket(projectPath);
    if(ifCurrent!==null&&typeof ifCurrent!=='function')throw new Error('Selection guard must be a native callback.');
    if(ifCurrent&&!ifCurrent())return bucket;
    const value=String(threadId||"").trim()||null;
    if(value){const owner=bucket.threadOwners[value]||{kind:"ordinary"};if(owner.kind!=="ordinary"){const error=new Error(`Thread ${value} is not an ordinary chat.`);error.code="CONVERSATION_OWNER_MISMATCH";throw error;}bucket.threadOwners[value]=owner;if(!bucket.threadIds.includes(value))bucket.threadIds.unshift(value);}
    bucket.activeThreadId = value;
    bucket.activeThreadIds.ordinary=value;
    await this.save(projectPath);
    return bucket;
  }

  async clearActive(projectPath, threadId) {
    const bucket = await this.readyBucket(projectPath);
    if (!threadId || bucket.activeThreadId === threadId) {bucket.activeThreadId = null;bucket.activeThreadIds.ordinary=null;}
    await this.save(projectPath);
    return bucket;
  }

  async remove(projectPath, threadId) {
    const bucket = await this.readyBucket(projectPath);
    bucket.threadIds = bucket.threadIds.filter(id => id !== threadId);
    delete bucket.bridgeMessages[String(threadId)];
    delete bucket.activeCanvasContexts[String(threadId)];
    delete bucket.implementationContexts[String(threadId)];
    delete bucket.documentReferences[String(threadId)];
    delete bucket.threadMaterials[String(threadId)];
    if(bucket.ordinaryLibraryCleanups)delete bucket.ordinaryLibraryCleanups[String(threadId)];if(bucket.ordinaryLibraryActivity)delete bucket.ordinaryLibraryActivity[String(threadId)];
    if(bucket.ordinaryWorkspaces)delete bucket.ordinaryWorkspaces[String(threadId)];
    if(bucket.ordinaryInstructionSets)delete bucket.ordinaryInstructionSets[String(threadId)];
    const owner=bucket.threadOwners[String(threadId)]||null;
    delete bucket.threadOwners[String(threadId)];
    if(owner&&bucket.activeThreadIds[owner.kind]===threadId)bucket.activeThreadIds[owner.kind]=null;
    if (bucket.activeThreadId === threadId) bucket.activeThreadId = null;
    await this.save(projectPath);
    await fs.rm(this.snapshotFilePath(projectPath, threadId), {force: true}).catch(() => {});
    this.snapshotHashes.delete(`${this.key(projectPath)}::${String(threadId)}`);
    return bucket;
  }

  async setThreadSnapshot(projectPath, threadId, value, options={}) {
    return this.enqueueThreadSnapshot(projectPath,threadId,value,options);
  }

  enqueueThreadSnapshot(projectPath,threadId,value,options={}) {
    this.snapshotWrites ||= new Map();
    const key=`${this.key(projectPath)}::${String(threadId)}`;
    // One active atomic write and one coalesced latest payload, including normal
    // foreground writes. A superseded temporary file never replaces the latest.
    const previous=this.snapshotWrites.get(key);
    const request={value:JSON.parse(JSON.stringify(value)),options};
    const promise=new Promise((resolve,reject)=>{request.resolve=resolve;request.reject=reject;});
    if(previous){
      if(previous.pending)previous.pending.resolve({writeChanged:false,reason:'superseded'});
      previous.pending=request;previous.latest=request;
    }else{
      const state={pending:request,latest:request};this.snapshotWrites.set(key,state);
      void (async()=>{
        while(state.pending){const next=state.pending;state.pending=null;
          try{next.resolve(await this.writeThreadSnapshot(projectPath,threadId,next.value,{...next.options,isLatest:()=>state.latest===next}));}catch(error){next.reject(error);}
        }
        this.snapshotWrites.delete(key);
      })();
    }
    return promise;
  }

  async writeThreadSnapshot(projectPath, threadId, value, {expectedOwner=null,isCurrent=()=>true,isLatest=()=>true,managed=false}={}) {
    const allowed=async()=>{
      if(!isLatest()||!isCurrent())return false;
      if(expectedOwner){const source=await this.readOwnedThreadReadonly(projectPath,threadId,{owner:expectedOwner,withSnapshot:false,maxBytes:2*1024*1024});if(!sameThreadOwner(source.owner,expectedOwner))return false;}
      return isLatest()&&isCurrent();
    };
    if(!await allowed())return {writeChanged:false,reason:'stale-observation'};
    if(managed){
      const prior=await this.readOwnedThreadReadonly(projectPath,threadId,{owner:expectedOwner,withSnapshot:true,maxBytes:2*1024*1024});
      value=displaySnapshot.bounded(value,prior.snapshot);
    }
    const snapshot = normalizeThreadSnapshot(value, threadId);
    if (!snapshot) throw new Error("Thread snapshot needs a chat thread.");
    const cacheKey=`${this.key(projectPath)}::${snapshot.threadId}`,semantic={...snapshot};delete semantic.updatedAt;
    const fingerprint=crypto.createHash("sha256").update(JSON.stringify(semantic)).digest("hex");
    let previousHash=this.snapshotHashes.get(cacheKey),previous=null;
    if(!previousHash){
      previous=await this.threadSnapshot(projectPath,snapshot.threadId);
      if(previous){const comparable={...previous};delete comparable.updatedAt;previousHash=crypto.createHash("sha256").update(JSON.stringify(comparable)).digest("hex");this.snapshotHashes.set(cacheKey,previousHash);}
    }
    if(previousHash===fingerprint){const result=previous||snapshot;Object.defineProperty(result,"writeChanged",{value:false,enumerable:false});return result;}
    if(await writeJsonAtomic(this.snapshotFilePath(projectPath, snapshot.threadId), snapshot,allowed)===false)return {writeChanged:false,reason:'stale-observation'};
    this.snapshotHashes.set(cacheKey,fingerprint);
    const result=JSON.parse(JSON.stringify(snapshot));Object.defineProperty(result,"writeChanged",{value:true,enumerable:false});return result;
  }

  async threadSnapshot(projectPath, threadId) {
    if (!threadId) return null;
    try {
      const value = JSON.parse(await fs.readFile(this.snapshotFilePath(projectPath, threadId), "utf8"));
      const snapshot=normalizeThreadSnapshot(value,threadId),semantic={...snapshot};delete semantic.updatedAt;this.snapshotHashes.set(`${this.key(projectPath)}::${String(threadId)}`,crypto.createHash("sha256").update(JSON.stringify(semantic)).digest("hex"));return snapshot;
    } catch (_) {
      return null;
    }
  }

  async addBridgeMessage(projectPath, threadId, message) {
    if (!threadId) throw new Error("Bridge message needs a chat thread.");
    const bucket = await this.readyBucket(projectPath);
    const key = String(threadId), messages = bucket.bridgeMessages[key] ||= [];
    if (!messages.some(item => item?.id === message?.id)) messages.push({...message});
    if (messages.length > 200) bucket.bridgeMessages[key] = messages.slice(-200);
    await this.save(projectPath);
    return bucket;
  }

  async bridgeMessages(projectPath, threadId) {
    const bucket = await this.readyBucket(projectPath);
    return [...(bucket.bridgeMessages[String(threadId)] || [])].map(item => ({...item}));
  }

  async activeCanvasContext(projectPath, threadId) {
    if (!threadId) return null;
    const bucket = await this.readyBucket(projectPath);
    const value = bucket.activeCanvasContexts[String(threadId)];
    return value && typeof value === "object" ? JSON.parse(JSON.stringify(value)) : null;
  }

  async setActiveCanvasContext(projectPath, threadId, value) {
    if (!threadId) throw new Error("Active Canvas context needs a chat thread.");
    const bucket = await this.readyBucket(projectPath);
    const key = String(threadId);
    if (value && typeof value === "object") bucket.activeCanvasContexts[key] = JSON.parse(JSON.stringify(value));
    else delete bucket.activeCanvasContexts[key];
    await this.save(projectPath);
    return this.activeCanvasContext(projectPath, threadId);
  }

  async implementationContext(projectPath, threadId) {
    if (!threadId) return null;
    const bucket = await this.readyBucket(projectPath);
    const value = bucket.implementationContexts[String(threadId)];
    return value && typeof value === "object" ? JSON.parse(JSON.stringify(value)) : null;
  }

  async setImplementationContext(projectPath, threadId, value) {
    if (!threadId) throw new Error("Implementation context needs a chat thread.");
    const bucket = await this.readyBucket(projectPath);
    const key = String(threadId);
    if (value && typeof value === "object") bucket.implementationContexts[key] = JSON.parse(JSON.stringify(value));
    else delete bucket.implementationContexts[key];
    await this.save(projectPath);
    return this.implementationContext(projectPath, threadId);
  }

  async pendingImplementationContext(projectPath) {
    const bucket = await this.readyBucket(projectPath);
    return bucket.pendingImplementationContext ? JSON.parse(JSON.stringify(bucket.pendingImplementationContext)) : null;
  }

  async setPendingImplementationContext(projectPath, value,{ifCurrent=null}={}) {
    const bucket = await this.readyBucket(projectPath);
    if(ifCurrent!==null&&typeof ifCurrent!=='function')throw new Error('Pending context guard must be a native callback.');
    if(ifCurrent&&!ifCurrent())return bucket.pendingImplementationContext;
    bucket.pendingImplementationContext = value && typeof value === "object" ? JSON.parse(JSON.stringify(value)) : null;
    await this.save(projectPath);
    return this.pendingImplementationContext(projectPath);
  }

  async documentReferences(projectPath, threadId) {
    if (!threadId) return [];
    const bucket = await this.readyBucket(projectPath);
    const value = bucket.documentReferences[String(threadId)];
    return Array.isArray(value) ? JSON.parse(JSON.stringify(value)) : [];
  }

  async setDocumentReferences(projectPath, threadId, value) {
    if (!threadId) throw new Error("Document references need a chat thread.");
    const bucket = await this.readyBucket(projectPath);
    const key = String(threadId);
    const references = Array.isArray(value) ? value.filter(item => item && typeof item === "object") : [];
    if (references.length) bucket.documentReferences[key] = JSON.parse(JSON.stringify(references));
    else delete bucket.documentReferences[key];
    if(bucket.threadOwners[key]?.kind==='ordinary'){bucket.ordinaryLibraryActivity||={};bucket.ordinaryLibraryActivity[key]=new Date().toISOString();}
    await this.save(projectPath);
    return this.documentReferences(projectPath, threadId);
  }

  async threadMaterials(projectPath, threadId) {
    if (!threadId) return [];
    const bucket = await this.readyBucket(projectPath);
    const value = bucket.threadMaterials[String(threadId)];
    return Array.isArray(value) ? JSON.parse(JSON.stringify(value)) : [];
  }

  async ordinaryLibraryDependenciesReadonly(projectPath,{threadId=null,paths=[]}={}) {
    const {check,key,hash}=require('./ordinary-library-files');check(Array.isArray(paths)&&paths.length<=512,'READ_LIMIT','Слишком много проверяемых материалов.');const targets=new Set(paths.map(key)),saved=await this.readBucketReadonly(projectPath,{maxBytes:8*1024*1024});check(saved.coverage.complete,'CHAT_LIBRARY_REFERENCE_HELD','Индекс владельцев материалов неполон.');const bucket=saved.bucket;if(!bucket)return {held:false,coverage:{complete:true},revision:hash('absent')};
    let entries=0;const references=[];for(const [id,items]of Object.entries(bucket.threadMaterials||{})){check(Array.isArray(items),'CHAT_LIBRARY_REFERENCE_HELD','Состав материалов другого разговора не подтверждён.');for(const item of items){check(++entries<=20000,'READ_LIMIT','Слишком много ссылок материалов.');if(id!==threadId&&[item?.sourcePath,item?.stagedPath].some(file=>typeof file==='string'&&path.isAbsolute(file)&&targets.has(key(file))))references.push(id);}}
    for(const [id,items]of Object.entries(bucket.documentReferences||{})){check(Array.isArray(items),'CHAT_LIBRARY_REFERENCE_HELD','Документы другого разговора не подтверждены.');for(const item of items){check(++entries<=20000,'READ_LIMIT','Слишком много ссылок документов.');if(id!==threadId&&[item?.path,item?.sourcePath].some(file=>typeof file==='string'&&path.isAbsolute(file)&&targets.has(key(file))))references.push(id);}}
    return {held:references.length>0,coverage:{complete:true},revision:hash(JSON.stringify([...new Set(references)].sort()))};
  }

  async clearOrdinaryLibraryReferences(projectPath,threadId,{expected,commandId}) {
    const {check,hash}=require('./ordinary-library-files'),bucket=await this.readyBucket(projectPath),id=String(threadId),select=()=>({threadMaterials:bucket.threadMaterials[id]||[],documentReferences:bucket.documentReferences[id]||[],ordinaryWorkspaceId:bucket.ordinaryWorkspaces?.[id]||null,libraryCleanupCommandId:bucket.ordinaryLibraryCleanups?.[id]||null});
    check(bucket.threadOwners[id]?.kind==='ordinary'&&bucket.threadIds.includes(id),'TARGET_MISMATCH','Владелец очищаемой библиотеки изменился.');const current=select();if(current.libraryCleanupCommandId===commandId&&current.threadMaterials.every(item=>item.libraryCleanupCommandId===commandId)&&!current.documentReferences.length)return current;
    check(hash(JSON.stringify(current))===hash(JSON.stringify(expected)),'CHAT_LIBRARY_CHANGED','Материалы изменились до завершения очистки.');const clearedAt=new Date().toISOString();bucket.threadMaterials[id]=current.threadMaterials.map(item=>({...item,excludedAt:item.excludedAt||clearedAt,libraryCleanupCommandId:commandId}));delete bucket.documentReferences[id];bucket.ordinaryLibraryCleanups||={};bucket.ordinaryLibraryCleanups[id]=commandId;await this.save(projectPath);return select();
  }

  async setThreadMaterials(projectPath, threadId, value) {
    if (!threadId) throw new Error("Thread materials need a chat thread.");
    const bucket = await this.readyBucket(projectPath), key = String(threadId);
    const items = Array.isArray(value) ? value.filter(item => item && typeof item === "object") : [];
    if (items.length) bucket.threadMaterials[key] = JSON.parse(JSON.stringify(items));
    else delete bucket.threadMaterials[key];
    if(bucket.threadOwners[key]?.kind==='ordinary'){bucket.ordinaryLibraryActivity||={};bucket.ordinaryLibraryActivity[key]=new Date().toISOString();}
    await this.save(projectPath);
    return this.threadMaterials(projectPath, threadId);
  }

  async appendThreadMaterials(projectPath, threadId, messageId, value) {
    const current = await this.threadMaterials(projectPath, threadId), seen = new Set(current.map(item => String(item.materialId || item.id)));
    for (const source of value || []) {
      const materialId = String(source?.materialId || source?.id || "").trim();
      if (!materialId || seen.has(materialId)) continue;
      seen.add(materialId); current.push({...source, materialId, messageId:String(messageId || source?.messageId || "") || null});
    }
    return this.setThreadMaterials(projectPath, threadId, current.slice(-500));
  }

  async excludeThreadMaterial(projectPath, threadId, materialId, excludedAt = new Date().toISOString()) {
    const current = await this.threadMaterials(projectPath, threadId), target = String(materialId || "");
    const next = current.map(item => String(item.materialId || item.id) === target ? {...item, excludedAt} : item);
    await this.setThreadMaterials(projectPath, threadId, next);
    return next;
  }

  async get(projectPath) {
    const bucket = await this.readyBucket(projectPath);
    return {...bucket, threadIds: [...bucket.threadIds], activeThreadIds:{...bucket.activeThreadIds}, threadOwners:JSON.parse(JSON.stringify(bucket.threadOwners)), bridgeMessages: {...bucket.bridgeMessages}, activeCanvasContexts: {...bucket.activeCanvasContexts}, implementationContexts: {...bucket.implementationContexts}, pendingImplementationContext:bucket.pendingImplementationContext?JSON.parse(JSON.stringify(bucket.pendingImplementationContext)):null, documentReferences:{...bucket.documentReferences}, threadMaterials:{...bucket.threadMaterials}};
  }

  async save(projectPath = null) {
    if (!this.filePathForProject) {
      await writeJsonAtomic(this.filePath, this.data);
      return this.data;
    }
    const key = this.key(projectPath);
    const bucket = this.bucket(projectPath);
    const file = this.filePathForProject(projectPath);
    const previous = this.writeQueues.get(key) || Promise.resolve();
    const operation = previous.catch(() => {}).then(() => writeJsonAtomic(file, bucket));
    const tracked = operation.finally(() => {
      if (this.writeQueues.get(key) === tracked) this.writeQueues.delete(key);
    });
    this.writeQueues.set(key, tracked);
    await tracked;
    return bucket;
  }
}

module.exports = {ThreadRegistry,materialReferenceReadonly,materialTextPreviewSupportedReadonly,normalizeThreadSnapshot,normalizeThreadOwner,sameThreadOwner,CONVERSATION_OWNER_KINDS};
