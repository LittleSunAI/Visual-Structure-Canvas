"use strict";

const fs=require("fs/promises");
const path=require("path");
const crypto=require("crypto");
const {writeAtomic,withLock}=require("../idea-architect/atomic-store");
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');

const SAFE=/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/u;
function receiptError(message,code="PROJECT_TURN_RECEIPT_INVALID"){const error=new Error(message);error.code=code;return error;}
function safe(value,label){const normalized=String(value||"").replace(/[^A-Za-z0-9._-]/gu,"_");if(!SAFE.test(normalized))throw receiptError(`${label} is invalid.`);return normalized;}

class ProjectTurnReceiptStore{
  constructor({dataRoot,layout=null,now=()=>new Date().toISOString()}={}){if(typeof dataRoot!=="string"||!path.isAbsolute(dataRoot))throw receiptError("An absolute dataRoot is required.");this.dataRoot=path.resolve(dataRoot);this.root=path.join(this.dataRoot,"project-domain","turn-receipts");this.layout=layout;this.now=now;}
  projectRoot(projectId){return this.layout?this.layout.receiptRoot(projectId):path.join(this.root,projectId);}
  continuationPath(projectId,runId,workItemId){return path.join(this.projectRoot(safe(projectId,"projectId")),"continuations",safe(runId,"runId"),`${safe(workItemId,"workItemId")}.json`);}
  async readContinuation({projectId,runId,workItemId,includeBaseline=true}){
    const file=this.continuationPath(projectId,runId,workItemId);
    const content=await fs.readFile(file,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
    if(content===null)return null;
    let record;try{record=JSON.parse(content);}catch{throw receiptError("Stored continuation is damaged.","RECONCILE_REQUIRED");}
    if(record.schemaVersion!=="ProjectWorkContinuation.v1"||record.projectId!==String(projectId)||record.runId!==String(runId)||record.workItemId!==String(workItemId))throw receiptError("Stored continuation identity is invalid.","RECONCILE_REQUIRED");
    if(includeBaseline&&record.mutationBaselineRef&&!record.mutationBaseline){
      if(!/^[a-f0-9]{64}\.json$/u.test(record.mutationBaselineRef))throw receiptError("Invalid continuation baseline reference.");
      record.mutationBaseline=JSON.parse(await fs.readFile(path.join(this.projectRoot(projectId),"baselines",record.mutationBaselineRef),"utf8"));
    }
    return record;
  }
  async updateContinuation({projectId,runId,workItemId,patch}){
    const file=this.continuationPath(projectId,runId,workItemId);
    return withLock(`${file}.lock`,async()=>{
      const previous=await this.readContinuation({projectId,runId,workItemId,includeBaseline:false});
      const next={schemaVersion:"ProjectWorkContinuation.v1",projectId:String(projectId),runId:String(runId),workItemId:String(workItemId),...previous,...patch,updatedAt:this.now()};
      if(next.mutationBaseline){
        const content=JSON.stringify(next.mutationBaseline),name=`${crypto.createHash("sha256").update(content).digest("hex")}.json`,baselinePath=path.join(this.projectRoot(projectId),"baselines",name);
        if(!await fs.stat(baselinePath).catch(error=>error.code==="ENOENT"?null:Promise.reject(error)))await writeAtomic(baselinePath,content);
        next.mutationBaselineRef=name;delete next.mutationBaseline;
      }
      await writeAtomic(file,`${JSON.stringify(next,null,2)}\n`);
      return next;
    });
  }
  async clearContinuation({projectId,runId,workItemId}){
    const file=this.continuationPath(projectId,runId,workItemId);
    await withLock(`${file}.lock`,()=>fs.rm(file,{force:true}));
  }
  resolveSnapshot(projectId,file,{readonly=false}={}){return (readonly?this.layout?.relocateReceiptSnapshotReadonly?.(projectId,file):this.layout?.relocateReceiptSnapshot?.(projectId,file))||file;}
  relocatePayload(projectId,payload,options={}){
    if(!this.layout||!payload?.contextDelivery)return payload;
    const context=payload.contextDelivery;
    return {...payload,contextDelivery:{...context,
      ...(context.bootstrapSnapshotPath?{bootstrapSnapshotPath:this.resolveSnapshot(projectId,context.bootstrapSnapshotPath,options)}:{}),
      documents:(context.documents||[]).map(document=>({...document,
        ...(document.snapshotPath?{snapshotPath:this.resolveSnapshot(projectId,document.snapshotPath,options)}:{})
      }))
    }};
  }
  async prepareContext({projectId,delivery}={}){return this.#snapshotContext(safe(projectId,"projectId"),delivery);}
  async write({projectId,runId,workItemId,accepted}){
    const project=safe(projectId,"projectId"),thread=safe(accepted?.threadId,"threadId"),turn=safe(accepted?.turnId,"turnId"),file=path.join(this.projectRoot(project),thread,`${turn}.json`),reference=`project-turns/${project}/${thread}/${turn}.json`;
    const contextDelivery=accepted.contextDelivery?(accepted.contextDelivery.bootstrapSnapshotPath?accepted.contextDelivery:await this.#snapshotContext(project,accepted.contextDelivery)):null;
    const body={schemaVersion:"ProjectTurnReceipt.v1",projectId:project,runId:safe(runId,"runId"),workItemId:safe(workItemId,"workItemId"),threadId:thread,turnId:turn,structuredOutput:accepted.structuredOutput||null,...(accepted.response!==undefined?{rawResponse:accepted.response}:{}),activities:accepted.activities||[],codeStats:accepted.codeStats||{},modelId:accepted.modelId||null,reasoningEffort:accepted.reasoningEffort||null,usage:accepted.usage||null,...(accepted.taskLifecycleRevision!==undefined?{taskLifecycleRevision:accepted.taskLifecycleRevision}:{}),...(accepted.instructionDelivery?{instructionDelivery:{...accepted.instructionDelivery}}:{}),...(accepted.invocationReceipt?{invocationReceipt:{...accepted.invocationReceipt}}:{}),...(accepted.mutationBaseline?{mutationBaseline:accepted.mutationBaseline}:{}),...(accepted.mutationEvidence?{mutationEvidence:accepted.mutationEvidence}:{}),...(accepted.fileState?{fileState:accepted.fileState}:{}),...(contextDelivery?{contextDelivery}:{})};
    let payload;
    await withLock(`${file}.lock`,async()=>{
      const existing=await fs.readFile(file,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
      if(existing!==null){
        let parsed;try{parsed=JSON.parse(existing);}catch(error){throw receiptError("Stored turn receipt is damaged.","RECONCILE_REQUIRED");}
        parsed=this.relocatePayload(project,parsed);
        for(const field of ["projectId","runId","workItemId","threadId","turnId"])if(parsed[field]!==body[field])throw receiptError("A turn receipt belongs to another assignment.","RECONCILE_REQUIRED");
        for(const field of ["structuredOutput","rawResponse"]){if(parsed[field]!=null&&body[field]!=null&&JSON.stringify(parsed[field])!==JSON.stringify(body[field]))throw receiptError("The original turn response cannot be replaced.","RECONCILE_REQUIRED");}
        if(body.taskLifecycleRevision!==undefined&&(parsed.taskLifecycleRevision??0)!==body.taskLifecycleRevision)throw receiptError("A turn receipt belongs to an earlier task lifecycle.","RECONCILE_REQUIRED");
        const next={...parsed};
        for(const field of ["structuredOutput","rawResponse","mutationBaseline","mutationEvidence","fileState","contextDelivery","instructionDelivery","invocationReceipt","modelId","reasoningEffort","usage"]){
          if((next[field]===undefined||next[field]===null)&&body[field]!==undefined&&body[field]!==null)next[field]=body[field];
        }
        const seen=new Set((next.activities||[]).map(value=>JSON.stringify(value)));
        for(const activity of body.activities||[]){const key=JSON.stringify(activity);if(!seen.has(key)){next.activities.push(activity);seen.add(key);}}
        next.codeStats={...body.codeStats,...next.codeStats};
        if(JSON.stringify(next)!==JSON.stringify(parsed)){next.updatedAt=this.now();await writeAtomic(file,`${JSON.stringify(next,null,2)}\n`);}
        payload=next;return;
      }
      payload={...body,recordedAt:this.now()};await writeAtomic(file,`${JSON.stringify(payload,null,2)}\n`);
    });
    return {reference,payload};
  }

  async #snapshotContext(project,delivery){
    const preparedBootstrap=delivery.bootstrapSnapshotPath?path.resolve(this.resolveSnapshot(project,String(delivery.bootstrapSnapshotPath))):null,bootstrapText=typeof delivery.bootstrapText==="string"?delivery.bootstrapText:preparedBootstrap?await fs.readFile(preparedBootstrap,"utf8").catch(()=>null):null;
    if(bootstrapText===null)throw receiptError("Delivered bootstrap context is no longer readable.","PROJECT_CONTEXT_RECEIPT_MISSING");
    const bootstrapContentHash=`sha256:${crypto.createHash("sha256").update(bootstrapText,"utf8").digest("hex")}`;
    if(delivery.contextHash&&delivery.contextHash!==bootstrapContentHash)throw receiptError("Delivered bootstrap context does not match its contextHash.","PROJECT_CONTEXT_RECEIPT_MISMATCH");
    const bootstrapSnapshotPath=path.join(this.projectRoot(project),"context",bootstrapContentHash.slice(7),"bootstrap.txt"),existingBootstrap=await fs.readFile(bootstrapSnapshotPath,"utf8").catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
    if(existingBootstrap===null)await writeAtomic(bootstrapSnapshotPath,bootstrapText);else if(existingBootstrap!==bootstrapText)throw receiptError("A bootstrap context hash was reused with different content.","RECONCILE_REQUIRED");
    const documents=[];
    for(const [index,document] of (delivery.documents||[]).entries()){
      const sourcePath=path.resolve(String(document.sourcePath||"")),preparedSnapshot=document.snapshotPath?path.resolve(this.resolveSnapshot(project,String(document.snapshotPath))):null;let content;
      // Attachments include PNG and other binary files. Hash and snapshot the
      // original bytes, just as the context resolver does; UTF-8 decoding is lossy.
      try{content=await fs.readFile(preparedSnapshot||sourcePath);}catch(error){throw receiptError(`Delivered context is no longer readable: ${preparedSnapshot||sourcePath}.`,"PROJECT_CONTEXT_RECEIPT_MISSING");}
      const actualHash=`sha256:${crypto.createHash("sha256").update(content).digest("hex")}`;
      if(document.contentHash&&document.contentHash!==actualHash)throw receiptError(`Delivered context changed before its receipt was committed: ${preparedSnapshot||sourcePath}.`,"PROJECT_CONTEXT_RECEIPT_MISMATCH");
      const extension=path.extname(sourcePath).replace(/[^A-Za-z0-9.]/gu,"").slice(0,12),snapshotPath=path.join(this.projectRoot(project),"context",actualHash.slice(7),`${index+1}${extension||".txt"}`);
      const existing=await fs.readFile(snapshotPath).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
      if(existing===null)await writeAtomic(snapshotPath,content);else if(!existing.equals(content))throw receiptError("A context snapshot hash was reused with different content.","RECONCILE_REQUIRED");
      documents.push({...document,sourcePath,contentHash:actualHash,snapshotPath});
    }
    const result={...delivery,bootstrapContentHash,bootstrapSnapshotPath,documents};delete result.bootstrapText;return result;
  }

  async read(reference){
    const match=/^project-turns\/([^/]+)\/([^/]+)\/([^/]+)\.json$/u.exec(String(reference||""));
    if(!match)throw receiptError("Turn receipt reference is invalid.");
    const project=safe(match[1],"projectId"),thread=safe(match[2],"threadId"),turn=safe(match[3],"turnId");
    const file=path.join(this.projectRoot(project),thread,`${turn}.json`);
    let payload;
    try{payload=JSON.parse(await fs.readFile(file,"utf8"));}
    catch(error){
      if(error?.code==="ENOENT")throw receiptError("Turn receipt is missing.","PROJECT_TURN_RECEIPT_MISSING");
      throw receiptError("Stored turn receipt is damaged.","RECONCILE_REQUIRED");
    }
    if(payload?.schemaVersion!=="ProjectTurnReceipt.v1"||payload.projectId!==project||payload.threadId!==thread||payload.turnId!==turn
      ||typeof payload.runId!=="string"||typeof payload.workItemId!=="string"||(!payload.structuredOutput&&payload.rawResponse==null)
      ||!Array.isArray(payload.activities))throw receiptError("Stored turn receipt identity or payload is invalid.","RECONCILE_REQUIRED");
    return {reference:`project-turns/${project}/${thread}/${turn}.json`,payload:this.relocatePayload(project,payload)};
  }

  async readReadonly(reference,{projectId,runId=null,workItemId=null,signal,maxBytes=4*1024*1024}={}){
    const match=/^project-turns\/([^/]+)\/([^/]+)\/([^/]+)\.json$/u.exec(String(reference||''));
    if(!match||match[1]!==projectId||match.slice(1).some(id=>safe(id,'receipt identity')!==id))throw receiptError('Turn receipt is outside the exact captured project.');
    const [project,thread,turn]=match.slice(1),rootFor=()=>this.layout?this.layout.receiptRootReadonly(project):path.join(this.root,project),root=rootFor(),file=path.join(root,thread,turn+'.json');
    const relative=path.relative(this.dataRoot,file),key=value=>process.platform==='win32'?value.toLowerCase():value;
    if(!relative||relative.startsWith('..')||path.isAbsolute(relative))throw receiptError('Turn receipt escaped its native data root.','RECONCILE_REQUIRED');
    const base=await fs.realpath(this.dataRoot);
    const check=async()=>{if(rootFor()!==root)throw receiptError('Turn receipt owner changed.','RECONCILE_REQUIRED');for(const filePath of [root,path.dirname(file),file])if((await fs.lstat(filePath)).isSymbolicLink())throw receiptError('Turn receipt namespace is linked.','RECONCILE_REQUIRED');if(key(await fs.realpath(this.dataRoot))!==key(base)||key(await fs.realpath(file))!==key(path.resolve(base,relative)))throw receiptError('Turn receipt escaped its owner.','RECONCILE_REQUIRED');};
    await check();const payload=await new AtomicJsonStore({filePath:file}).readBounded(null,{signal,maxBytes});await check();
    if(payload?.schemaVersion!=='ProjectTurnReceipt.v1'||payload.projectId!==project||payload.threadId!==thread||payload.turnId!==turn||typeof payload.runId!=='string'||typeof payload.workItemId!=='string'||!payload.structuredOutput&&payload.rawResponse==null||!Array.isArray(payload.activities)||runId!==null&&payload.runId!==runId||workItemId!==null&&payload.workItemId!==workItemId)throw receiptError('Native turn receipt identity or selected assignment is invalid.','RECONCILE_REQUIRED');
    return {reference,payload:this.relocatePayload(project,payload,{readonly:true})};
  }

  async latestForWorkItem({projectId,runId,workItemId}={}){
    const project=safe(projectId,"projectId"),run=safe(runId,"runId"),work=safe(workItemId,"workItemId"),projectRoot=this.projectRoot(project);
    const threadEntries=await fs.readdir(projectRoot,{withFileTypes:true}).catch(error=>error?.code==="ENOENT"?[]:Promise.reject(error));
    let latest=null;
    for(const threadEntry of threadEntries){
      if(!threadEntry.isDirectory()||!SAFE.test(threadEntry.name))continue;
      const threadRoot=path.join(projectRoot,threadEntry.name),turnEntries=await fs.readdir(threadRoot,{withFileTypes:true}).catch(error=>error?.code==="ENOENT"?[]:Promise.reject(error));
      for(const turnEntry of turnEntries){
        if(!turnEntry.isFile()||!turnEntry.name.endsWith(".json"))continue;
        let payload;
        try{payload=JSON.parse(await fs.readFile(path.join(threadRoot,turnEntry.name),"utf8"));}catch(_){continue;}
        if(payload?.schemaVersion!=="ProjectTurnReceipt.v1"||payload.projectId!==project||payload.runId!==run||payload.workItemId!==work||payload.threadId!==threadEntry.name)continue;
        if(!latest||String(payload.recordedAt||"")>String(latest.payload.recordedAt||""))latest={reference:`project-turns/${project}/${threadEntry.name}/${path.basename(turnEntry.name,".json")}.json`,payload:this.relocatePayload(project,payload)};
      }
    }
    return latest;
  }

  async listForRun({projectId,runId}={}){
    const project=safe(projectId,"projectId"),run=safe(runId,"runId"),projectRoot=this.projectRoot(project),values=[];
    const threadEntries=await fs.readdir(projectRoot,{withFileTypes:true}).catch(error=>error?.code==="ENOENT"?[]:Promise.reject(error));
    for(const threadEntry of threadEntries){
      if(!threadEntry.isDirectory()||!SAFE.test(threadEntry.name)||threadEntry.name==="context")continue;
      const threadRoot=path.join(projectRoot,threadEntry.name),turnEntries=await fs.readdir(threadRoot,{withFileTypes:true}).catch(error=>error?.code==="ENOENT"?[]:Promise.reject(error));
      for(const turnEntry of turnEntries){
        if(!turnEntry.isFile()||!turnEntry.name.endsWith(".json"))continue;
        let payload;try{payload=JSON.parse(await fs.readFile(path.join(threadRoot,turnEntry.name),"utf8"));}catch(_){continue;}
        if(payload?.schemaVersion==="ProjectTurnReceipt.v1"&&payload.projectId===project&&payload.runId===run&&payload.threadId===threadEntry.name)values.push({reference:`project-turns/${project}/${threadEntry.name}/${path.basename(turnEntry.name,".json")}.json`,payload:this.relocatePayload(project,payload)});
      }
    }
    return values.sort((left,right)=>String(left.payload.recordedAt||"").localeCompare(String(right.payload.recordedAt||""))||left.reference.localeCompare(right.reference));
  }
}

module.exports={ProjectTurnReceiptStore};
