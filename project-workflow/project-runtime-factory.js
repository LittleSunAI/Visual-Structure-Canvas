"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const {readJson, writeAtomic, withLock} = require("../idea-architect/atomic-store");
const {ProjectRuntime} = require("./project-runtime");
const {ProjectWorkflowStore} = require("./project-store");
const {CrossStoreRevisionCommitter} = require("./cross-store-revision-commit");
const {ProjectTaskTransferCoordinator} = require("./project-task-transfer");
const {assertLocale,LOCALES}=require('../localization/locale-contract');
const workflowViewTexts=require('../localization/workflow-view-texts.json');

function factoryError(message, code = "PROJECT_RUNTIME_CONFIGURATION_INVALID", cause = null) {
  const error = new Error(message, cause ? {cause} : undefined);
  error.code = code;
  return error;
}

function targetInside(root, relativePath) {
  const target = path.resolve(root, ...relativePath.split("/"));
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw factoryError("Validated project document escaped its workspace root.");
  return target;
}

function hash(value) {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

async function syncDirectory(directory) {
  try {
    const handle=await fs.open(directory,"r");
    try{await handle.sync();}finally{await handle.close();}
  } catch(error) {
    if(!["EISDIR","EPERM","EINVAL","ENOTSUP","EBADF"].includes(error?.code)) throw error;
  }
}

async function writeDurableAtomic(file,content,{beforeCommit}={}) {
  await fs.mkdir(path.dirname(file),{recursive:true});
  const temporary=`${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  let renamed=false;
  try{
    const handle=await fs.open(temporary,"wx");
    try{await handle.writeFile(content,"utf8");await handle.sync();}finally{await handle.close();}
    for(let attempt=0;attempt<8;attempt+=1){
      try{await beforeCommit?.();await fs.rename(temporary,file);renamed=true;break;}
      catch(error){
        const transient=process.platform==="win32"&&["EPERM","EBUSY","EACCES"].includes(error?.code);
        if(!transient||attempt===7)throw error;
        await new Promise(resolve=>setTimeout(resolve,15*(2**attempt)));
      }
    }
    await syncDirectory(path.dirname(file));
  }finally{if(!renamed)await fs.rm(temporary,{force:true}).catch(()=>{});}
}

function safeOperationId(value) {
  const normalized = String(value || "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(normalized)) throw factoryError("crossStore.operationId is invalid.");
  return normalized;
}

function immutableDescriptor(prepared) {
  if (Array.isArray(prepared.documents)) {
    const serialized = `${JSON.stringify({kind:"PLAN_PACKAGE",nextRevision:prepared.nextRevision,documents:prepared.documents.map(item => ({kind:item.kind,relativePath:item.relativePath,bodyHash:item.bodyHash,serialized:item.serialized}))})}\n`;
    return {documentKind:"PLAN_PACKAGE",revision:prepared.nextRevision,bodyHash:`sha256:${hash(serialized)}`,serialized};
  }
  return {documentKind:prepared.kind,revision:prepared.nextRevision,bodyHash:prepared.bodyHash,serialized:prepared.serialized};
}

function canonicalMetadata(value) {
  if(Array.isArray(value))return value.map(canonicalMetadata);
  if(!value||typeof value!=="object")return value;
  return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonicalMetadata(value[key])]));
}

function metadataHash(value) {
  return value===undefined?null:`sha256:${hash(JSON.stringify(canonicalMetadata(value)))}`;
}

function sameMetadata(left, right) {
  return metadataHash(left) === metadataHash(right);
}

function defaultOperationId(workspaceId, descriptor) {
  return `doc-${hash(`${workspaceId}\n${descriptor.documentKind}\n${descriptor.revision}\n${descriptor.bodyHash}`).slice(0,40)}`;
}

function crossStoreContext(context) {
  if (!context || typeof context !== "object" || !context.crossStore) return null;
  const value = context.crossStore;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw factoryError("crossStore context must be an object.");
  const keys=Object.keys(value).sort();
  if(keys.some(key=>!["command","expectedStateRevision","operationId","runId"].includes(key))) throw factoryError("crossStore context contains an unknown field.");
  if (typeof value.runId !== "string" || !value.runId || !Number.isSafeInteger(value.expectedStateRevision) || value.expectedStateRevision < 1 || !value.command || typeof value.command !== "object" || Array.isArray(value.command)) {
    throw factoryError("crossStore requires runId, expectedStateRevision and an explicit command.");
  }
  return {...value,operationId:safeOperationId(value.operationId)};
}

class IaImmutableDocumentRevisionStore {
  constructor({documentRoot,workspaceId}) {
    this.documentRoot=path.resolve(documentRoot);
    this.workspaceId=String(workspaceId);
    this.revisionsRoot=path.join(this.documentRoot,"revisions","project-documents");
    this.operationsRoot=path.join(this.documentRoot,".journal","project-document-operations");
    this.logicalPrefix=`ia/w/${this.workspaceId}/`;
  }

  findByOperationId(operationId) {
    return readJson(path.join(this.operationsRoot,`${safeOperationId(operationId)}.json`),null);
  }

  async commitImmutableRevision({operationId,document,beforeCommit}) {
    if(beforeCommit!==undefined&&typeof beforeCommit!=="function")throw factoryError("Native revision guard must be a trusted callback.");
    const id=safeOperationId(operationId);
    if (!document||typeof document!=="object"||!Number.isSafeInteger(document.revision)||document.revision<1||typeof document.serialized!=="string"||typeof document.bodyHash!=="string"||typeof document.documentKind!=="string") {
      throw factoryError("Immutable document descriptor is invalid.","PROJECT_DOCUMENT_COMMIT_INVALID");
    }
    const operationFile=path.join(this.operationsRoot,`${id}.json`);
    return withLock(`${operationFile}.commit`,async()=>{
      const existing=await this.findByOperationId(id);
      if(existing){
        if(existing.bodyHash!==document.bodyHash||existing.documentKind!==document.documentKind||existing.revision!==document.revision||!sameMetadata(existing.metadata,document.metadata)) throw factoryError(`operationId ${id} was reused for different document content.`,"RECONCILE_REQUIRED");
        return existing;
      }
      const relativeArtifact=`revisions/project-documents/${id}/revision.json`;
      const artifact=targetInside(this.documentRoot,relativeArtifact);
      const metadata=document.metadata===undefined?{}:{metadata:canonicalMetadata(document.metadata),metadataHash:metadataHash(document.metadata)};
      const payload=`${JSON.stringify({schemaVersion:"IaProjectDocumentRevision.v1",workspaceId:this.workspaceId,operationId:id,documentKind:document.documentKind,revision:document.revision,bodyHash:document.bodyHash,serialized:document.serialized,...metadata})}\n`;
      const stored=await fs.readFile(artifact,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
      if(stored!==null&&stored!==payload) throw factoryError(`Immutable artifact for ${id} conflicts with the requested document.`,"RECONCILE_REQUIRED");
      if(stored===null) await writeDurableAtomic(artifact,payload,{beforeCommit});
      const receipt={schemaVersion:"IaProjectDocumentRevisionReceipt.v1",workspaceId:this.workspaceId,operationId:id,documentKind:document.documentKind,revision:document.revision,revisionRef:this.revisionReference(id,document.revision),bodyHash:document.bodyHash,committedAt:new Date().toISOString(),...metadata};
      await writeDurableAtomic(operationFile,`${JSON.stringify(receipt,null,2)}\n`,{beforeCommit});
      return receipt;
    });
  }

  revisionReference(operationId, revision) {
    return `${this.logicalPrefix}revisions/project-documents/${safeOperationId(operationId)}/revision.json?revision=${revision}`;
  }

  currentTaskDraftReference(taskId, generation) {
    const id=safeOperationId(taskId);
    if(!Number.isSafeInteger(generation)||generation<1)throw factoryError("Task generation must be a positive integer.");
    return `${this.logicalPrefix}advisor/tasks/${id}/current/${generation}.json`;
  }

  async openEmptyCurrentTaskGeneration({taskId,generation,createdAt}) {
    const id=safeOperationId(taskId),reference=this.currentTaskDraftReference(id,generation);
    const relative=reference.slice(this.logicalPrefix.length);
    const file=targetInside(this.documentRoot,relative);
    const payload=`${JSON.stringify({schemaVersion:"CurrentTaskDraft.v1",taskId:safeOperationId(taskId),generation,body:null,createdAt})}\n`;
    const stored=await fs.readFile(file,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
    if(stored!==null&&stored!==payload)throw factoryError(`CURRENT_TASK generation ${generation} already contains different data.`,"RECONCILE_REQUIRED");
    if(stored===null)await writeDurableAtomic(file,payload);
    const currentFile=path.join(this.documentRoot,"advisor","CURRENT_TASK.json");
    await writeDurableAtomic(currentFile,`${JSON.stringify({schemaVersion:"CurrentTaskDraft.v1",taskId:id,generation,body:null,createdAt})}\n`);
    return {reference,generation,created:stored===null};
  }

  async initializeAdvisorDocuments({taskId,generation,createdAt,locale='ru'}){
    const languageIndex=LOCALES.indexOf(assertLocale(locale));
    const opened=await this.openEmptyCurrentTaskGeneration({taskId,generation,createdAt}),documents={
      "USER_CONTEXT.md":"# USER CONTEXT\n\n"+workflowViewTexts['workflow.view.bootstrap.userContext'][languageIndex]+"\n",
      "AGREEMENTS.md":"# AGREEMENTS\n\n"+workflowViewTexts['workflow.view.bootstrap.agreements'][languageIndex]+"\n"
    };
    for(const [name,content] of Object.entries(documents)){const file=path.join(this.documentRoot,"advisor",name),stored=await fs.readFile(file,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));if(stored===null)await writeDurableAtomic(file,content);}
    return opened;
  }

  taskAdvisorDocumentPath(taskId,relativePath){
    if(!['USER_CONTEXT.md','AGREEMENTS.md'].includes(relativePath))throw factoryError('Unsupported task advisor document.');
    return targetInside(this.documentRoot,`advisor/tasks/${safeOperationId(taskId)}/discussion/${relativePath}`);
  }

  async readTaskAdvisorDocument({taskId,relativePath}){
    const file=this.taskAdvisorDocumentPath(taskId,relativePath),handle=await fs.open(file,'r').catch(error=>error?.code==='ENOENT'?null:Promise.reject(error));
    if(!handle)return {content:null,revision:null};
    try{
      const info=await handle.stat(),limit=512*1024;if(!info.isFile()||info.size>limit)throw factoryError('Task advisor document exceeds its read budget.','PROJECT_DOCUMENT_LIMIT');
      const buffer=Buffer.alloc(limit+1);let offset=0;
      while(offset<buffer.length){const {bytesRead}=await handle.read(buffer,offset,buffer.length-offset,offset);if(!bytesRead)break;offset+=bytesRead;}
      if(offset>limit)throw factoryError('Task advisor document exceeds its read budget.','PROJECT_DOCUMENT_LIMIT');
      const after=await handle.stat(),named=await fs.stat(file),same=(a,b)=>['dev','ino','size','mtimeMs','ctimeMs'].every(key=>a[key]===b[key]);
      if(!same(info,after)||!same(after,named))throw factoryError('Task advisor document changed during read.','READ_SOURCE_CHANGED');
      let content;try{content=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,offset));}catch(error){throw factoryError('Task advisor document contains invalid UTF-8.','PROJECT_DOCUMENT_ENCODING',error);}
      return {content,revision:`sha256:${hash(content)}`};
    }finally{await handle.close();}
  }

  async saveTaskAdvisorDocument({taskId,relativePath,content,expectedRevision}){
    const file=this.taskAdvisorDocumentPath(taskId,relativePath),normalized=String(content??'').replace(/\r\n?/gu,'\n');
    if(Buffer.byteLength(normalized)>512*1024)throw factoryError('Task advisor document exceeds its write budget.','PROJECT_DOCUMENT_LIMIT');
    return withLock(file,async()=>{
      const current=await this.readTaskAdvisorDocument({taskId,relativePath});
      if(current.revision!==expectedRevision)throw factoryError('Task advisor document changed.','PROJECT_CENTER_REVISION_CONFLICT');
      if(current.content!==normalized)await writeDurableAtomic(file,normalized);
      return {revision:`sha256:${hash(normalized)}`,changed:current.content!==normalized};
    });
  }

  async saveTaskCurrentGeneration({taskId,generation,body,expectedRevision}){
    const reference=this.currentTaskDraftReference(taskId,generation),file=targetInside(this.documentRoot,reference.slice(this.logicalPrefix.length));
    const serialized=require('./strict-json-documents').serializeProjectDocument('CURRENT_TASK',body);
    if(Buffer.byteLength(serialized)>512*1024)throw factoryError('Current task exceeds its write budget.','PROJECT_DOCUMENT_LIMIT');
    return withLock(file,async()=>{
      const current=await this.readCurrentTaskGeneration({taskId,generation,maxBytes:1024*1024}),old=current.body?`${JSON.stringify(current.body,null,2)}\n`:null,actual=old===null?null:`sha256:${hash(old)}`;
      if(actual!==expectedRevision)throw factoryError('Current task changed.','PROJECT_CENTER_REVISION_CONFLICT');
      const next=`${JSON.stringify({schemaVersion:'CurrentTaskDraft.v1',taskId:safeOperationId(taskId),generation,body:canonicalMetadata(body)})}\n`;
      if(serialized!==old)await writeDurableAtomic(file,next);
      return {reference,generation,revision:`sha256:${hash(`${JSON.stringify(canonicalMetadata(body),null,2)}\n`)}`,changed:serialized!==old};
    });
  }

  async readAdvisorHandoff({taskId,generation,taskScoped=false}){
    const id=safeOperationId(taskId);
    if(!Number.isSafeInteger(generation)||generation<1)throw factoryError("Task generation must be a positive integer.");
    const documents=[];
    for(const relativePath of ["USER_CONTEXT.md","AGREEMENTS.md"]){
      const content=taskScoped?(await this.readTaskAdvisorDocument({taskId:id,relativePath})).content:await fs.readFile(path.join(this.documentRoot,"advisor",relativePath),"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
      if(content===null)continue;
      documents.push({relativePath,content,contentHash:`sha256:${hash(content)}`});
    }
    const value=canonicalMetadata({schemaVersion:"AdvisorHandoff.v1",taskId:id,generation,documents});
    return {value,serialized:`${JSON.stringify(value,null,2)}\n`};
  }

  async initializeProjectBootstrap({projectId,taskId,generation=1,createdAt,sourceIdea,locale='ru'}) {
    const normalizedSource=`${String(sourceIdea||"").replace(/\r\n?/gu,"\n").trim()}\n`;
    if(normalizedSource.trim().length===0)throw factoryError("SOURCE_IDEA.md must be non-empty.","PROJECT_BOOTSTRAP_INVALID");
    const operationId=`bootstrap-${hash(`${this.workspaceId}\n${safeOperationId(projectId)}`).slice(0,40)}`;
    const bodyHash=`sha256:${hash(normalizedSource)}`;
    const sourceIdeaRevision=await this.commitImmutableRevision({
      operationId,
      document:{
        documentKind:"SOURCE_IDEA",
        revision:1,
        bodyHash,
        serialized:normalizedSource,
        metadata:{schemaVersion:"ProjectBootstrapProvenance.v1",projectId:safeOperationId(projectId),taskId:safeOperationId(taskId),createdAt}
      }
    });
    const sourceFile=path.join(this.documentRoot,"source","SOURCE_IDEA.md");
    const stored=await fs.readFile(sourceFile,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
    if(stored!==null&&stored!==normalizedSource)throw factoryError("Immutable SOURCE_IDEA.md conflicts with bootstrap provenance.","RECONCILE_REQUIRED");
    if(stored===null)await writeDurableAtomic(sourceFile,normalizedSource);
    const currentTask=await this.initializeAdvisorDocuments({taskId,generation,createdAt,locale});
    return {sourceIdeaRevision,currentTask};
  }

  async finalizeCurrentTaskGeneration({taskId,generation,body}) {
    const reference=this.currentTaskDraftReference(taskId,generation);
    const relative=reference.slice(this.logicalPrefix.length);
    const file=targetInside(this.documentRoot,relative);
    const payload=`${JSON.stringify({schemaVersion:"CurrentTaskDraft.v1",taskId:safeOperationId(taskId),generation,body:canonicalMetadata(body)})}\n`;
    const stored=await fs.readFile(file,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
    if(stored!==payload)await writeDurableAtomic(file,payload);
    await writeDurableAtomic(path.join(this.documentRoot,"advisor","CURRENT_TASK.json"),payload);
    return {reference,generation,changed:stored!==payload};
  }

  // Backend background tasks use the same native document format, but must
  // not change the shared Advisor CURRENT_TASK projection or its selection.
  // Their task-local draft is immutable; retries verify bytes instead of
  // overwriting a user's edited generation or a partially transferred task.
  async commitDetachedCurrentTaskGeneration({taskId,generation,body,guard=null}) {
    const reference=this.currentTaskDraftReference(taskId,generation),relative=reference.slice(this.logicalPrefix.length),file=targetInside(this.documentRoot,relative);
    if(guard!==null&&typeof guard!=="function")throw factoryError("Detached task guard must be a function.");
    const check=()=>{const result=guard?.();if(result&&typeof result.then==="function"){Promise.resolve(result).catch(()=>{});throw factoryError("Detached task writes require synchronous native guards.");}};
    const payload=`${JSON.stringify({schemaVersion:"CurrentTaskDraft.v1",taskId:safeOperationId(taskId),generation,body:canonicalMetadata(body)})}\n`;
    return withLock(file,async()=>{
      check();const stored=await fs.readFile(file,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));check();
      let empty=false,sameEmpty=false;if(stored!==null&&stored!==payload){let prior;try{prior=JSON.parse(stored);}catch{}const nativeEmpty=prior?.schemaVersion==="CurrentTaskDraft.v1"&&prior.taskId===taskId&&prior.generation===generation&&prior.body===null&&Object.keys(prior).every(key=>["schemaVersion","taskId","generation","body","createdAt"].includes(key));empty=body!==null&&nativeEmpty;sameEmpty=body===null&&nativeEmpty;}
      if(stored!==null&&stored!==payload&&!empty&&!sameEmpty)throw factoryError("Detached CURRENT_TASK generation contains different data.","RECONCILE_REQUIRED");
      if(stored===null||empty){check();await writeDurableAtomic(file,payload);}check();
      return {reference,generation,created:stored===null};
    });
  }

  async readCurrentTaskGeneration({taskId,generation,maxBytes=null}) {
    const reference=this.currentTaskDraftReference(taskId,generation),relative=reference.slice(this.logicalPrefix.length),file=targetInside(this.documentRoot,relative),draft=maxBytes===null?await readJson(file,null):await new AtomicJsonStore({filePath:file}).readBounded(null,{maxBytes});
    if(!draft||draft.schemaVersion!=="CurrentTaskDraft.v1"||draft.taskId!==safeOperationId(taskId)||draft.generation!==generation)throw factoryError("CURRENT_TASK generation is missing or damaged.","RECONCILE_REQUIRED");
    return {reference,body:draft.body||null};
  }

  async revisionExists(reference) {
    const normalized=String(reference||"");
    const draftMatch=/^ia\/w\/([^/]+)\/advisor\/tasks\/([A-Za-z0-9][A-Za-z0-9_-]{0,199})\/current\/([1-9][0-9]*)\.json$/u.exec(normalized);
    if(draftMatch){
      if(draftMatch[1]!==this.workspaceId)return false;
      const file=targetInside(this.documentRoot,normalized.slice(this.logicalPrefix.length));
      const draft=await readJson(file,null).catch(()=>null);
      return draft?.schemaVersion==="CurrentTaskDraft.v1"&&draft.taskId===draftMatch[2]&&draft.generation===Number(draftMatch[3]);
    }
    const match=/^ia\/w\/([^/]+)\/revisions\/project-documents\/([A-Za-z0-9][A-Za-z0-9_-]{0,199})\/revision\.json\?revision=([1-9][0-9]*)$/u.exec(normalized);
    if(!match||match[1]!==this.workspaceId)return false;
    const id=match[2],revision=Number(match[3]);
    if(!Number.isSafeInteger(revision)||revision<1)return false;
    const artifactFile=path.join(this.revisionsRoot,id,"revision.json");
    const receiptFile=path.join(this.operationsRoot,`${id}.json`);
    let artifact,receipt;
    try{
      [artifact,receipt]=await Promise.all([readJson(artifactFile,null),readJson(receiptFile,null)]);
    }catch(_){return false;}
    if(!artifact||!receipt)return false;
    return this.validRevision(normalized,artifact,receipt);
  }

  validRevision(reference,artifact,receipt){
    const match=/^ia\/w\/([^/]+)\/revisions\/project-documents\/([A-Za-z0-9][A-Za-z0-9_-]{0,199})\/revision\.json\?revision=([1-9][0-9]*)$/u.exec(String(reference||''));
    if(!match||match[1]!==this.workspaceId||!artifact||!receipt)return false;
    const id=match[2],revision=Number(match[3]),normalized=String(reference);
    if(!Number.isSafeInteger(revision)||revision<1)return false;
    const artifactValid=artifact.schemaVersion==="IaProjectDocumentRevision.v1"
      &&artifact.workspaceId===this.workspaceId&&artifact.operationId===id&&artifact.revision===revision
      &&typeof artifact.documentKind==="string"&&artifact.documentKind.length>0
      &&typeof artifact.serialized==="string"&&artifact.bodyHash===`sha256:${hash(artifact.serialized)}`
      &&(artifact.metadata===undefined?(artifact.metadataHash===undefined):artifact.metadataHash===metadataHash(artifact.metadata));
    const receiptValid=receipt.schemaVersion==="IaProjectDocumentRevisionReceipt.v1"
      &&receipt.workspaceId===this.workspaceId&&receipt.operationId===id&&receipt.revision===revision
      &&receipt.revisionRef===normalized&&receipt.documentKind===artifact.documentKind&&receipt.bodyHash===artifact.bodyHash
      &&sameMetadata(receipt.metadata,artifact.metadata)&&receipt.metadataHash===artifact.metadataHash;
    return artifactValid&&receiptValid;
  }

  async #readOwnedReadonly(file,{signal,maxBytes=4*1024*1024}={}){
    const relative=path.relative(this.documentRoot,file);if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw factoryError('Native document escaped its workspace.','RECONCILE_REQUIRED');
    const key=value=>process.platform==='win32'?value.toLowerCase():value;
    const base=await fs.realpath(this.documentRoot);
    const check=async()=>{let current=this.documentRoot;for(const part of ['',...relative.split(path.sep)]){if(part)current=path.join(current,part);const stat=await fs.lstat(current);if(stat.isSymbolicLink())throw factoryError('Native document path is linked.','RECONCILE_REQUIRED');}if(key(await fs.realpath(this.documentRoot))!==key(base)||key(await fs.realpath(file))!==key(path.resolve(base,relative)))throw factoryError('Native document path changed.','RECONCILE_REQUIRED');};
    await check();const value=await new AtomicJsonStore({filePath:file}).readBounded(null,{signal,maxBytes});await check();return value;
  }

  async readImmutableRevisionReadonly(reference,options={}){
    const normalized=String(reference||''),match=/^ia\/w\/([^/]+)\/revisions\/project-documents\/([A-Za-z0-9][A-Za-z0-9_-]{0,199})\/revision\.json\?revision=([1-9][0-9]*)$/u.exec(normalized);
    if(!match||match[1]!==this.workspaceId)throw factoryError('Native document belongs to another workspace.','RECONCILE_REQUIRED');
    const operationId=match[2],artifact=await this.#readOwnedReadonly(path.join(this.revisionsRoot,operationId,'revision.json'),options),receipt=await this.#readOwnedReadonly(path.join(this.operationsRoot,operationId+'.json'),options);
    if(!this.validRevision(normalized,artifact,receipt))throw factoryError('Immutable project document revision is missing or damaged.','RECONCILE_REQUIRED');
    return {artifact,receipt};
  }

  async revisionExistsReadonly(reference,options={}){
    const normalized=String(reference||''),draftMatch=/^ia\/w\/([^/]+)\/advisor\/tasks\/([A-Za-z0-9][A-Za-z0-9_-]{0,199})\/current\/([1-9][0-9]*)\.json$/u.exec(normalized);
    if(draftMatch){if(draftMatch[1]!==this.workspaceId)return false;const draft=await this.#readOwnedReadonly(targetInside(this.documentRoot,normalized.slice(this.logicalPrefix.length)),options);return draft?.schemaVersion==='CurrentTaskDraft.v1'&&draft.taskId===draftMatch[2]&&draft.generation===Number(draftMatch[3]);}
    try{await this.readImmutableRevisionReadonly(normalized,options);return true;}catch(error){if(options.signal?.aborted||['READ_LIMIT','CENTER_READ_LIMIT','READ_SOURCE_CHANGED'].includes(error.code))throw error;if(error.code==='ENOENT'||error.code==='RECONCILE_REQUIRED')return false;throw error;}
  }

  async readImmutableRevision(reference) {
    const normalized=String(reference||"");
    const match=/^ia\/w\/([^/]+)\/revisions\/project-documents\/([A-Za-z0-9][A-Za-z0-9_-]{0,199})\/revision\.json\?revision=([1-9][0-9]*)$/u.exec(normalized);
    if(!match||match[1]!==this.workspaceId||!await this.revisionExists(normalized)){
      throw factoryError("Immutable project document revision is missing or damaged.","RECONCILE_REQUIRED");
    }
    const operationId=match[2];
    const [artifact,receipt]=await Promise.all([
      readJson(path.join(this.revisionsRoot,operationId,"revision.json"),null),
      this.findByOperationId(operationId)
    ]);
    if(!artifact||!receipt)throw factoryError("Immutable project document revision is incomplete.","RECONCILE_REQUIRED");
    return {artifact,receipt};
  }

  async findPendingTaskTransfer({projectId,taskId,closedTaskGeneration,transferRevision,lifecycleRevision=0}) {
    const matches=[];
    const entries=await fs.readdir(this.operationsRoot,{withFileTypes:true}).catch(error=>error?.code==="ENOENT"?[]:Promise.reject(error));
    for(const entry of entries){
      if(!entry.isFile()||!entry.name.endsWith(".json"))continue;
      const receipt=await readJson(path.join(this.operationsRoot,entry.name),null);
      const metadata=receipt?.metadata;
      if(receipt?.documentKind!=="TASK_SNAPSHOT"||!["ProjectTaskTransfer.v1","ProjectTaskTransfer.v2","ProjectTaskTransfer.v3","ProjectTaskTransfer.v4","ProjectTaskTransfer.v5"].includes(metadata?.schemaVersion))continue;
      if(metadata.projectId!==projectId||metadata.taskId!==taskId
        ||metadata.closedTaskGeneration!==closedTaskGeneration||metadata.transferRevision!==transferRevision
        ||(metadata.lifecycleRevision??0)!==lifecycleRevision)continue;
      if(!await this.revisionExists(receipt.revisionRef))throw factoryError("Pending task transfer snapshot is damaged.","RECONCILE_REQUIRED");
      matches.push(receipt);
    }
    if(matches.length>1)throw factoryError("More than one pending task transfer snapshot matches the same generation.","RECONCILE_REQUIRED");
    return matches[0]||null;
  }
}

function createProjectRuntimeFactory({dispatchProjectWork,dataRoot,onDurableTransition=null,projectStoreProvider=null,resolveExecutionParent=null,resolveLinkedPolicy=null,capturePromptSelection=null}) {
  if (typeof dispatchProjectWork !== "function") throw factoryError("dispatchProjectWork adapter is required.");
  if(typeof dataRoot!=="string"||!dataRoot.trim()||!path.isAbsolute(dataRoot)) throw factoryError("An absolute stable dataRoot is required.");
  if(projectStoreProvider!==null&&typeof projectStoreProvider!=="function")throw factoryError("projectStoreProvider must be a function when supplied.");
  return ({documentRoot,workspaceId,projectId}) => {
    if (typeof documentRoot !== "string" || !documentRoot.trim() || !path.isAbsolute(documentRoot)) {
      throw factoryError("An absolute project document root is required.");
    }
    if(typeof projectId!=="string"||!projectId.trim()) throw factoryError("A projectId is required.");
    const root = path.resolve(documentRoot);
    const revisionStore=new IaImmutableDocumentRevisionStore({documentRoot:root,workspaceId});
    const suppliedProjectStore=projectStoreProvider?.();
    if(suppliedProjectStore!==undefined&&suppliedProjectStore!==null&&(
      typeof suppliedProjectStore.commitRunTransition!=="function"
      ||typeof suppliedProjectStore.readRunState!=="function"
      ||typeof suppliedProjectStore.listRuns!=="function"
    ))throw factoryError("projectStoreProvider returned an invalid project store.");
    const projectStore=suppliedProjectStore||new ProjectWorkflowStore({dataRoot,documentRevisionExists:reference=>revisionStore.revisionExists(reference),onTransitionCommitted:onDurableTransition});
    const transferCoordinator=new ProjectTaskTransferCoordinator({projectStore,documentStore:revisionStore,projectId,resolveExecutionParent,resolveLinkedPolicy,capturePromptSelection});
    let runtime=null;
    const commitPrepared=async(prepared,context,rebuildDerived)=>{
      const descriptor=immutableDescriptor(prepared);
      const activation=crossStoreContext(context);
      const id=activation?.operationId||defaultOperationId(workspaceId,descriptor);
      if(!activation){
        const receipt=await revisionStore.commitImmutableRevision({operationId:id,document:descriptor});
        if(!await revisionStore.revisionExists(receipt.revisionRef)) throw factoryError("Immutable document revision is missing after commit.","PROJECT_DOCUMENT_REVISION_MISSING");
        await rebuildDerived();
        return {...receipt,committed:true,linked:false};
      }
      const committer=new CrossStoreRevisionCommitter({
        documentStore:revisionStore,
        projectStore,
        rebuildDerived,
        prepareTransition:({revision})=>runtime.prepareDocumentActivation({
          runId:activation.runId,
          expectedStateRevision:activation.expectedStateRevision,
          command:activation.command,
          revision
        })
      });
      return committer.commitAndActivate({operationId:id,projectId,runId:activation.runId,document:descriptor});
    };
    const commitValidatedDocument=(prepared,context)=>commitPrepared(prepared,context,()=>writeAtomic(targetInside(root,prepared.relativePath),prepared.serialized));
    const commitValidatedPlanPackage=(prepared,context)=>commitPrepared(prepared,context,async()=>{for(const document of prepared.documents)await writeAtomic(targetInside(root,document.relativePath),document.serialized);});
    runtime = new ProjectRuntime({
      commitValidatedDocument,
      commitValidatedPlanPackage,
      dispatchValidatedWork: (boundary, invocation) => dispatchProjectWork({projectId, workspaceId, boundary, invocation}),
      lifecycleStore: projectStore,
      projectId,
      transferProjectTask: (request, internal) => transferCoordinator.transferToWork(request, internal),
      recoverProjectTransfers: () => transferCoordinator.recoverPendingTransfers(),
      recoverProjectTaskTransfer: taskId => transferCoordinator.recoverTaskTransfer(taskId),
      readImmutableDocument: reference => revisionStore.readImmutableRevision(reference),
      commitImmutableArtifact: request => revisionStore.commitImmutableRevision(request)
    });
    return runtime;
  };
}

module.exports = {IaImmutableDocumentRevisionStore,createProjectRuntimeFactory};
