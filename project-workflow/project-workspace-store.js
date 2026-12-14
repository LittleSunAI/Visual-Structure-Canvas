"use strict";

const path=require("path");
const crypto=require("crypto");
const fs=require('node:fs/promises');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {readJson,writeAtomic,withLock}=require("../idea-architect/atomic-store");
const {listAllProjectPrompts,getProjectPrompt}=require("./project-prompt-registry");
const {validateLocalizedPromptSnapshot,editableSnapshot,isFrozenPromptSnapshot}=require('../localization/prompt-snapshot-contract');

function workspaceError(message,code="PROJECT_WORKSPACE_STORE_INVALID"){const error=new Error(message);error.code=code;return error;}
function safe(value,label){const text=String(value||"");if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(text))throw workspaceError(`${label} is invalid.`);return text;}
function clone(value){return JSON.parse(JSON.stringify(value));}
function bodyHash(body){return `sha256:${crypto.createHash("sha256").update(body,"utf8").digest("hex")}`;}
async function readOwnedWorkspaceJson(dataRoot,file,rootFor,{signal,maxBytes}={}){
  const root=rootFor(),relative=path.relative(dataRoot,file),key=value=>process.platform==='win32'?value.toLowerCase():value;
  if(!relative||relative.startsWith('..')||path.isAbsolute(relative)||path.relative(root,file).startsWith('..'))throw workspaceError('Native workspace file escaped its owner.','RECONCILE_REQUIRED');
  const base=await fs.realpath(dataRoot);
  const check=async()=>{
    signal?.throwIfAborted();if(rootFor()!==root||key(await fs.realpath(dataRoot))!==key(base))throw workspaceError('Native workspace owner changed.','RECONCILE_REQUIRED');
    let current=dataRoot;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);let stat;try{stat=await fs.lstat(current);}catch(error){if(error.code==='ENOENT')break;throw error;}if(stat.isSymbolicLink()||key(await fs.realpath(current))!==key(path.resolve(base,path.relative(dataRoot,current))))throw workspaceError('Native workspace namespace is linked.','RECONCILE_REQUIRED');}
  };
  await check();const value=await new AtomicJsonStore({filePath:file}).readBounded(null,{signal,maxBytes});await check();return value;
}
function promptEntry(base,body=base.body,{revision=1,enabled=base.enabled!==false,title=base.title}={}){const normalizedTitle=String(title||base.promptId),normalizedEnabled=Boolean(enabled),isDefault=body===base.body&&normalizedTitle===base.title&&normalizedEnabled===(base.enabled!==false);return {promptId:base.promptId,title:normalizedTitle,role:base.role,profile:base.profile??null,operation:base.operation??null,enabled:normalizedEnabled,isDefault,version:isDefault?base.version:`custom-r${revision}`,hash:bodyHash(body),baseVersion:base.version,baseHash:base.hash,body};}
function validatePromptBundle(value){
  if(!value||typeof value!=="object"||Array.isArray(value)||value.schemaVersion!=="ProjectPromptBundle.v1"||!Array.isArray(value.prompts)||!value.prompts.length)throw workspaceError("Prompt JSON bundle must be ProjectPromptBundle.v1 with a non-empty prompts array.","PROJECT_PROMPT_BUNDLE_INVALID");
  if(Object.keys(value).some(key=>!["schemaVersion","prompts"].includes(key)))throw workspaceError("Prompt JSON bundle contains an unknown field.","PROJECT_PROMPT_BUNDLE_INVALID");
  const seen=new Set(),prompts=value.prompts.map((item,index)=>{if(!item||typeof item!=="object"||Array.isArray(item)||Object.keys(item).some(key=>!["promptId","title","enabled","body"].includes(key)))throw workspaceError(`Prompt bundle item ${index} is invalid.`,"PROJECT_PROMPT_BUNDLE_INVALID");const base=getProjectPrompt(item.promptId);if(seen.has(base.promptId))throw workspaceError(`Prompt bundle repeats ${base.promptId}.`,"PROJECT_PROMPT_BUNDLE_INVALID");seen.add(base.promptId);if(item.title!=null&&(typeof item.title!=="string"||!item.title.trim()))throw workspaceError(`Prompt ${base.promptId} title must be non-empty when present.`,"PROJECT_PROMPT_BUNDLE_INVALID");if(item.enabled!=null&&typeof item.enabled!=="boolean")throw workspaceError(`Prompt ${base.promptId} enabled must be boolean when present.`,"PROJECT_PROMPT_BUNDLE_INVALID");const body=String(item.body??"").trim();if(!body)throw workspaceError(`Prompt ${base.promptId} body must be non-empty.`,"PROJECT_PROMPT_BUNDLE_INVALID");return {promptId:base.promptId,title:String(item.title||base.title),enabled:item.enabled!==false,body};});
  return {schemaVersion:"ProjectPromptBundle.v1",prompts};
}

class ProjectPromptStore{
  constructor({dataRoot,layout=null,now=()=>new Date().toISOString()}={}){if(typeof dataRoot!=="string"||!path.isAbsolute(dataRoot))throw workspaceError("ProjectPromptStore requires an absolute dataRoot.");this.dataRoot=path.resolve(dataRoot);this.root=path.join(dataRoot,"project-workflow","workspace-prompts");this.layout=layout;this.now=now;}
  #file(projectId,revision){return path.join(this.layout?this.layout.promptRoot(projectId):path.join(this.root,safe(projectId,"projectId")),`revision-${revision}.json`);}
  snapshotPath(projectId,revision=1){safe(projectId,"projectId");if(!Number.isSafeInteger(revision)||revision<1)throw workspaceError("Prompt revision must be positive.");return this.#file(projectId,revision);}
  #defaults(projectId){return {schemaVersion:"ProjectPromptSnapshot.v1",projectId,revision:1,entries:Object.fromEntries(listAllProjectPrompts().map(item=>[item.promptId,promptEntry(item)])),createdAt:this.now()};}
  async read(projectId,revision=1){if(!Number.isSafeInteger(revision)||revision<1)throw workspaceError("Prompt revision must be positive.");const file=this.#file(projectId,revision);let value=await readJson(file,null);if(!value&&revision===1)value=await withLock(`${file}.init`,async()=>{const existing=await readJson(file,null);if(existing)return existing;const initial=this.#defaults(projectId);await writeAtomic(file,`${JSON.stringify(initial,null,2)}\n`);return initial;});if(!value)return null;if(isFrozenPromptSnapshot(value))return validateLocalizedPromptSnapshot(value);return this.currentSelectionView(value);}
  currentSelectionView(snapshot){if(isFrozenPromptSnapshot(snapshot))return clone(validateLocalizedPromptSnapshot(snapshot));const defaults=this.#defaults(snapshot.projectId),entries={...defaults.entries,...snapshot.entries};for(const [promptId,entry]of Object.entries(entries))if(entry?.isDefault===true&&defaults.entries[promptId])entries[promptId]=defaults.entries[promptId];return clone({...snapshot,entries});}
  async readReadonly(projectId,revision,{signal,maxBytes=4*1024*1024}={}){
    const id=safe(projectId,'projectId');if(!Number.isSafeInteger(revision)||revision<1)throw workspaceError('Exact saved prompt revision is required.');
    const rootFor=()=>this.layout?this.layout.promptRootReadonly(id):path.join(this.root,id),file=path.join(rootFor(),`revision-${revision}.json`),value=await readOwnedWorkspaceJson(this.dataRoot,file,rootFor,{signal,maxBytes});
    if(value===null)return {snapshot:null,coverage:{complete:false,code:'PROJECT_PROMPT_NOT_RECORDED'}};
    if((value.schemaVersion!=='ProjectPromptSnapshot.v1'&&!isFrozenPromptSnapshot(value))||value.projectId!==id||value.revision!==revision||!value.entries||typeof value.entries!=='object'||Array.isArray(value.entries))throw workspaceError('Saved prompt snapshot identity is invalid.','RECONCILE_REQUIRED');
    for(const [promptId,entry]of Object.entries(value.entries))if(!entry||entry.promptId!==promptId||typeof entry.body!=='string'||entry.hash!==bodyHash(entry.body)||typeof entry.version!=='string'||typeof entry.role!=='string'||typeof entry.enabled!=='boolean')throw workspaceError('Saved prompt entry or body hash is invalid.','RECONCILE_REQUIRED');
    if(isFrozenPromptSnapshot(value))validateLocalizedPromptSnapshot(value);
    // Do not merge current registry defaults into a historical revision.
    return {snapshot:value,coverage:{complete:true,savedOnly:true,registryDefaultsMerged:false}};
  }
  async getRecorded(projectId,promptId,revision,{signal}={}){
    const {snapshot}=await this.readReadonly(projectId,revision,{signal});
    if(!snapshot)throw workspaceError(`Recorded prompt revision ${revision} is missing.`,"PROJECT_PROMPT_SNAPSHOT_MISSING");
    const entry=snapshot.entries[promptId];
    if(!entry)throw workspaceError(`Prompt ${promptId} is absent from recorded revision ${revision}.`,"PROJECT_PROMPT_NOT_RECORDED");
    return {...entry,snapshotRevision:revision};
  }
  async ensureRecordedForLaunch(projectId,revision,{beforeCommit}={}){
    const file=this.snapshotPath(projectId,revision);
    return withLock(`${file}.init`,async()=>{
      const {snapshot}=await this.readReadonly(projectId,revision);if(snapshot)return snapshot;
      // Only a never-recorded initial native default may be created. Missing
      // custom/history revisions must never be substituted by today's defaults.
      if(revision!==1)throw workspaceError(`Recorded prompt revision ${revision} is missing.`,"PROJECT_PROMPT_SNAPSHOT_MISSING");
      const initial=this.#defaults(projectId);await writeAtomic(file,`${JSON.stringify(initial,null,2)}\n`,{beforeCommit});
      return (await this.readReadonly(projectId,revision)).snapshot;
    });
  }
  async get(projectId,promptId,revision=1){const snapshot=await this.read(projectId,revision);if(!snapshot)throw workspaceError(`Prompt snapshot revision ${revision} is missing.`,"PROJECT_PROMPT_SNAPSHOT_MISSING");if(isFrozenPromptSnapshot(snapshot)){const entry=snapshot.entries[promptId];if(!entry)throw workspaceError('Selected frozen instruction is missing.','PROJECT_PROMPT_NOT_RECORDED');return {...entry,snapshotRevision:revision};}const override=snapshot.entries[promptId],base=getProjectPrompt(promptId);return {...base,...(override||{}),snapshotRevision:revision};}
  async save(projectId,{expectedRevision,promptId,body,title=null,enabled=true,savedOnly=false}={}){const id=safe(projectId,"projectId"),text=String(body??"").trim();if(!text)throw workspaceError("Prompt body must be non-empty.");const current=savedOnly?(await this.readReadonly(id,expectedRevision)).snapshot:await this.read(id,expectedRevision);if(!current||current.revision!==expectedRevision)throw workspaceError("Prompt revision conflict.","PROJECT_CENTER_REVISION_CONFLICT");const base=getProjectPrompt(promptId),revision=await this.#nextFreeRevision(id,expectedRevision),next={...editableSnapshot(current),revision,entries:{...current.entries,[promptId]:{...promptEntry(base,text,{revision,title:title||current.entries[promptId]?.title,enabled}),updatedAt:this.now()}},createdAt:this.now()};await this.#write(id,next);return clone(next);}
  async previewBundle(projectId,{revision=1,bundle,savedOnly=false}={}){const current=savedOnly?(await this.readReadonly(projectId,revision)).snapshot:await this.read(projectId,revision);if(!current)throw workspaceError("Original prompt snapshot is unavailable.","PROJECT_PROMPT_SNAPSHOT_MISSING");const normalized=validatePromptBundle(bundle);return {schemaVersion:"ProjectPromptBundlePreview.v1",projectId,baseRevision:revision,items:normalized.prompts.map(item=>{const before=current.entries[item.promptId]||promptEntry(getProjectPrompt(item.promptId)),afterHash=bodyHash(item.body);return {...item,beforeHash:before.hash,afterHash,changed:before.hash!==afterHash||before.enabled!==item.enabled||before.title!==item.title};})};}
  async saveBundle(projectId,{expectedRevision,bundle,savedOnly=false}={}){const id=safe(projectId,"projectId"),current=savedOnly?(await this.readReadonly(id,expectedRevision)).snapshot:await this.read(id,expectedRevision);if(!current||current.revision!==expectedRevision)throw workspaceError("Prompt revision conflict.","PROJECT_CENTER_REVISION_CONFLICT");const normalized=validatePromptBundle(bundle),revision=await this.#nextFreeRevision(id,expectedRevision),entries={...current.entries};for(const item of normalized.prompts){const base=getProjectPrompt(item.promptId);entries[item.promptId]={...promptEntry(base,item.body,{revision,title:item.title,enabled:item.enabled}),updatedAt:this.now()};}const next={...editableSnapshot(current),revision,entries,createdAt:this.now()};await this.#write(id,next);return clone(next);}
  async #nextFreeRevision(projectId,activeRevision){let revision=activeRevision+1;while(await readJson(this.#file(projectId,revision),null))revision++;return revision;}
  async #write(projectId,snapshot){await withLock(`${this.#file(projectId,snapshot.revision)}.lock`,async()=>{if(await readJson(this.#file(projectId,snapshot.revision),null))throw workspaceError("Prompt revision already exists.","PROJECT_CENTER_REVISION_CONFLICT");await writeAtomic(this.#file(projectId,snapshot.revision),`${JSON.stringify(snapshot,null,2)}\n`);});}
}

class ProjectConversationStore{
  constructor({dataRoot,layout=null,now=()=>new Date().toISOString()}={}){if(typeof dataRoot!=="string"||!path.isAbsolute(dataRoot))throw workspaceError("ProjectConversationStore requires an absolute dataRoot.");this.dataRoot=path.resolve(dataRoot);this.root=path.join(dataRoot,"project-workflow","workspace-conversations");this.layout=layout;this.now=now;}
  #file(projectId,taskId){return path.join(this.layout?this.layout.conversationRoot(projectId):path.join(this.root,safe(projectId,"projectId")),`${safe(taskId,"taskId")}.json`);}
  async list(projectId,taskId){const value=await readJson(this.#file(projectId,taskId),{schemaVersion:"ProjectConversation.v1",projectId,taskId,messages:[]});return clone(value.messages||[]);}
  async #readConversationReadonly(projectId,taskId,{signal,maxBytes=4*1024*1024}={}){
    const project=safe(projectId,'projectId'),task=safe(taskId,'taskId');
    const rootFor=()=>this.layout?this.layout.conversationRootReadonly(project):path.join(this.root,project),file=path.join(rootFor(),task+'.json'),value=await readOwnedWorkspaceJson(this.dataRoot,file,rootFor,{signal,maxBytes});
    if(value===null)return null;
    if(value.schemaVersion!=='ProjectConversation.v1'||value.projectId!==project||value.taskId!==task||!Array.isArray(value.messages))throw workspaceError('Native conversation identity is invalid.','RECONCILE_REQUIRED');
    const seen=new Set();for(const item of value.messages)if(!item||typeof item.messageId!=='string'||!item.messageId||seen.has(item.messageId)||!['advisor','thinker'].includes(item.channel)||!['user','assistant','system'].includes(item.role)||typeof item.text!=='string'||typeof item.at!=='string'||!item.metadata||typeof item.metadata!=='object'||Array.isArray(item.metadata))throw workspaceError('Native conversation message is invalid.','RECONCILE_REQUIRED');else seen.add(item.messageId);
    return value;
  }
  async findAnswerReadonly(projectId,taskId,commandId,options={}){
    safe(commandId,'commandId');const value=await this.#readConversationReadonly(projectId,taskId,options),entries=value?.messages.filter(item=>item.metadata.answerCommandId===commandId)||[];
    if(entries.length>1||entries.some(item=>item.channel!=='thinker'||item.role!=='user'))throw workspaceError('Native answer command has ambiguous message ownership.','RECONCILE_REQUIRED');return entries.length?clone(entries[0]):null;
  }
  async replyControlReadonly(projectId,taskId,commandId){
    safe(commandId,'commandId');const value=await this.#readConversationReadonly(projectId,taskId),found=[];
    for(const message of value?.messages||[]){
      const receipts=message.metadata.replyControlReceipts;if(receipts===undefined)continue;
      if(!Array.isArray(receipts)||receipts.length>64)throw workspaceError('Native reply receipts are invalid.','RECONCILE_REQUIRED');
      for(const receipt of receipts){
        if(!receipt||message.role!=='user'||receipt.clientRequestId!==message.metadata.clientRequestId||receipt.channel!==message.channel||!['REQUESTED','STOPPED','COMPLETED','UNCONFIRMED'].includes(receipt.state)||typeof receipt.commandId!=='string'||!/^sha256:[a-f0-9]{64}$/.test(receipt.fingerprint)||!Number.isFinite(Date.parse(receipt.requestedAt))||(receipt.checkpoint!==null&&(!receipt.checkpoint||typeof receipt.checkpoint.threadId!=='string'||!receipt.checkpoint.threadId||typeof receipt.checkpoint.turnId!=='string'||!receipt.checkpoint.turnId)))throw workspaceError('Native reply receipt identity is invalid.','RECONCILE_REQUIRED');
        if(receipt.commandId===commandId)found.push(receipt);
      }
    }
    if(found.length>1)throw workspaceError('Ambiguous native reply receipt.','RECONCILE_REQUIRED');return found.length?clone(found[0]):null;
  }
  async commitReplyControl(projectId,taskId,receipt,{beforeCommit=async()=>{}}={}){
    safe(receipt.commandId,'commandId');safe(receipt.clientRequestId,'clientRequestId');
    if(!['advisor','thinker'].includes(receipt.channel)||!['REQUESTED','STOPPED','COMPLETED','UNCONFIRMED'].includes(receipt.state)||!/^sha256:[a-f0-9]{64}$/.test(receipt.fingerprint))throw workspaceError('Invalid native reply control.');
    const file=this.#file(projectId,taskId);return withLock(`${file}.lock`,async()=>{
      const value=await this.#readConversationReadonly(projectId,taskId);if(!value)throw workspaceError('Native conversation is unavailable.','PROJECT_CENTER_NOT_FOUND');
      const subjects=value.messages.filter(item=>item.channel===receipt.channel&&item.role==='user'&&item.metadata.clientRequestId===receipt.clientRequestId);
      if(subjects.length!==1)throw workspaceError('Reply subject is not exact.','TARGET_MISMATCH');const subject=subjects[0],receipts=subject.metadata.replyControlReceipts||[],known=await this.replyControlReadonly(projectId,taskId,receipt.commandId);
      if(known){if(known.fingerprint!==receipt.fingerprint)throw workspaceError('Reply command changed.','PROJECT_CENTER_COMMAND_CONFLICT');if(known.state!=='REQUESTED'||receipt.state==='REQUESTED')return {...known,replayed:true};}
      else if(receipt.state!=='REQUESTED'||receipts.length>=64)throw workspaceError('Native reply receipt is not available.','READ_LIMIT');
      await beforeCommit();subject.metadata.replyControlReceipts=[...receipts.filter(item=>item.commandId!==receipt.commandId),clone(receipt)];await writeAtomic(file,`${JSON.stringify(value,null,2)}\n`);return {...clone(receipt),replayed:false};
    });
  }
  async findAcceptanceReadonly(projectId,taskId,commandId,options={}){
    safe(commandId,'commandId');const value=await this.#readConversationReadonly(projectId,taskId,options),entries=value?.messages.filter(item=>item.metadata.acceptanceCommandId===commandId)||[];
    if(entries.length>1||entries.some(item=>item.channel!=='thinker'||!['passed','skipped','commented'].includes(item.metadata.action)||item.role!==(item.metadata.action==='commented'?'user':'system')))throw workspaceError('Native acceptance command has ambiguous message ownership.','RECONCILE_REQUIRED');return entries.length?clone(entries[0]):null;
  }
  async findChatTransferReadonly(projectId,taskId,commandId,options={}){
    safe(commandId,'commandId');const value=await this.#readConversationReadonly(projectId,taskId,options),entries=value?.messages.filter(item=>item.metadata.transferCommandId===commandId)||[];
    if(entries.length>1||entries.some(item=>item.channel!=='advisor'||item.role!=='system'||!/^sha256:[a-f0-9]{64}$/.test(item.metadata.transferFingerprint||'')||!Array.isArray(item.metadata.attachments)))throw workspaceError('Native transfer command has ambiguous message ownership.','RECONCILE_REQUIRED');return entries.length?clone(entries[0]):null;
  }
  async findMaterialReadonly(projectId,taskId,{channel,name,contentHash},options={}){
    if(!['advisor','thinker'].includes(channel)||typeof name!=='string'||!name||name.length>255||!/^sha256:[a-f0-9]{64}$/.test(contentHash||''))throw workspaceError('Exact native material reference is required.');
    const value=await this.#readConversationReadonly(projectId,taskId,options),matches=new Map();
    for(const message of value?.messages||[])if(message.channel===channel){const files=message.metadata.attachments;if(files!==undefined&&!Array.isArray(files))throw workspaceError('Native material metadata is invalid.','RECONCILE_REQUIRED');for(const item of [...(files||[]),...(message.metadata.transferSettingsFile?[message.metadata.transferSettingsFile]:[])])if(item?.name===name&&item.contentHash===contentHash){if(typeof item.snapshotPath!=='string')throw workspaceError('Native material receipt is invalid.','RECONCILE_REQUIRED');const receipt={name:item.name,snapshotPath:item.snapshotPath,contentHash:item.contentHash,size:item.size},before=matches.get(item.snapshotPath);if(before&&JSON.stringify(before)!==JSON.stringify(receipt))throw workspaceError('Native material receipt changed.','RECONCILE_REQUIRED');matches.set(item.snapshotPath,receipt);}}
    if(matches.size!==1)throw workspaceError('Material is unavailable in this task channel.','PROJECT_CENTER_NOT_FOUND');
    const material=[...matches.values()][0];return {material:clone(material),sourceRevision:bodyHash(JSON.stringify(material))};
  }
  async pageReadonly(projectId,taskId,{channel=null,cursor=null,limit=30,signal,maxBytes=4*1024*1024}={}){
    if(!Number.isSafeInteger(limit)||limit<1||limit>100||channel!==null&&!['advisor','thinker'].includes(channel))throw workspaceError('Native conversation page options are invalid.');
    const value=await this.#readConversationReadonly(projectId,taskId,{signal,maxBytes});
    if(value===null){if(cursor!==null)throw workspaceError('Native conversation cursor source is missing.','CENTER_READ_CHANGED');return {items:[],cursor:null,coverage:{complete:false,code:'PROJECT_CONVERSATION_NOT_RECORDED',scope:'task'}};}
    const sourceHash=bodyHash(JSON.stringify(value)),selected=value.messages.filter(item=>channel===null||item.channel===channel),offset=cursor?.offset??0;
    if(cursor!==null&&(!cursor||typeof cursor!=='object'||cursor.sourceHash!==sourceHash||cursor.channel!==channel||!Number.isSafeInteger(offset)||offset<0||offset>=selected.length))throw workspaceError('Native conversation page changed.','CENTER_READ_CHANGED');
    const items=selected.slice(offset,offset+limit);
    return {items,cursor:offset+limit<selected.length?{offset:offset+limit,sourceHash,channel}:null,sourceRevision:sourceHash,coverage:{complete:true,scope:'task',total:selected.length,runBinding:'per-message-metadata-only'}};
  }
  async append(projectId,taskId,{channel,role,text,metadata={},clientRequestId=null,beforeCommit}){if(beforeCommit!==undefined&&typeof beforeCommit!=="function")throw workspaceError("Native conversation guard must be a trusted callback.");if(!["advisor","thinker"].includes(channel)||!["user","assistant","system"].includes(role))throw workspaceError("Conversation channel or role is invalid.");const body=String(text||"").trim();if(!body)throw workspaceError("Conversation message must be non-empty.");const requestId=clientRequestId==null?null:safe(clientRequestId,"clientRequestId"),file=this.#file(projectId,taskId);return withLock(`${file}.lock`,async()=>{const value=await readJson(file,{schemaVersion:"ProjectConversation.v1",projectId,taskId,messages:[]}),nativeCommand=requestId&&(metadata.answerCommandId===requestId||metadata.acceptanceCommandId===requestId||metadata.transferCommandId===requestId),existing=requestId&&value.messages.find(item=>item.metadata?.clientRequestId===requestId&&(nativeCommand||item.channel===channel&&item.role===role));if(existing){if(existing.text!==body||nativeCommand&&(existing.channel!==channel||existing.role!==role||Object.keys(metadata).some(key=>JSON.stringify(existing.metadata[key])!==JSON.stringify(metadata[key]))||Object.keys(existing.metadata).some(key=>key!=='clientRequestId'&&!Object.hasOwn(metadata,key))))throw workspaceError("Conversation request was reused with different text.","PROJECT_CONVERSATION_REQUEST_CONFLICT");return clone(existing);}const message={messageId:`message-${crypto.randomUUID()}`,channel,role,text:body,metadata:{...clone(metadata),...(requestId?{clientRequestId:requestId}:{})},at:this.now()};value.messages.push(message);await beforeCommit?.();await writeAtomic(file,`${JSON.stringify(value,null,2)}\n`);return clone(message);});}
}

module.exports={ProjectPromptStore,ProjectConversationStore,validatePromptBundle};
