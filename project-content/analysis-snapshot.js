"use strict";
const fs=require("node:fs/promises"),path=require("node:path"),{constants}=require("node:fs");
const {createSnapshotWorkspace}=require("../implementation-map/snapshot-workspace");
const {actualSourcePath}=require("../implementation-map/source-policy");
const {physicalPath}=require("../multi-project/model-source-permissions");
const {SNAPSHOT_READ_TOOLS}=require("../implementation-map/snapshot-read-tools");
const {invariant}=require("../multi-project/errors");
const {serialize,fingerprint,hash}=require("./contracts");
const PAGE_BYTES=512*1024,CHUNK=24000;
const ROWS=["inventory","resources","storageCandidates","diagnostics","denied"];
const validHash=value=>typeof value==="string"&&/^sha256:[a-f0-9]{64}$/u.test(value);

function synchronousGuard(validate,signal){
  invariant(typeof validate==="function","CONTENT_ANALYSIS_GUARD_REQUIRED","A captured native resource guard is required.");
  return ()=>{invariant(!signal?.aborted,"OPERATION_STOPPED","Snapshot publication was stopped.");const result=validate();if(result&&typeof result.then==="function"){Promise.resolve(result).catch(()=>{});invariant(false,"CONTENT_ANALYSIS_GUARD_ASYNC","Publication needs the synchronous native permit.");}};
}
function pages(rows){
  invariant(Array.isArray(rows),"CONTENT_ANALYSIS_SNAPSHOT_INVALID","Snapshot index rows are missing.");
  const result=[];let page=[],bytes=2;
  for(const row of rows){const size=Buffer.byteLength(serialize(row))+1;invariant(size<PAGE_BYTES,"CONTENT_ANALYSIS_PAGE_TOO_LARGE","One mechanical index row exceeds the bounded delivery size.");if(page.length&&(page.length>=200||bytes+size>PAGE_BYTES)){result.push(page);page=[];bytes=2;}page.push(row);bytes+=size;}
  if(page.length)result.push(page);return result;
}
async function safeFile(root,relative,check){
  check();actualSourcePath(relative);const rootStat=await fs.lstat(root),lexical=value=>path.resolve(value).replace(/\\/gu,"/").replace(/\/$/u,"").toLowerCase();invariant(rootStat.isDirectory()&&!rootStat.isSymbolicLink()&&physicalPath(await fs.realpath(root))===lexical(root),"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Published snapshot root changed.");
  let target=root;for(const name of relative.split("/")){target=path.join(target,name);invariant(!(await fs.lstat(target)).isSymbolicLink(),"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Published snapshot contains a link.");}
  const stat=await fs.lstat(target);invariant(stat.isFile()&&stat.size<=8*1024*1024,"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Published snapshot file is missing or exceeds its read limit.");
  const handle=await fs.open(target,constants.O_RDONLY|(constants.O_NOFOLLOW||0));
  try{const opened=await handle.stat();invariant(opened.dev===stat.dev&&opened.ino===stat.ino&&opened.size===stat.size,"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Published file identity changed before reading.");check();const bytes=await handle.readFile(),after=await handle.stat();invariant(bytes.length===opened.size&&after.size===opened.size&&after.mtimeMs===opened.mtimeMs,"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Published file changed during reading.");check();const current=await fs.lstat(target);invariant(!current.isSymbolicLink()&&current.dev===opened.dev&&current.ino===opened.ino&&physicalPath(await fs.realpath(target))===lexical(target),"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Published file was redirected or replaced.");return bytes;}finally{await handle.close();}
}
async function verifyFiles(root,manifest,check){
  const expected=new Map(manifest.files.map(file=>[file.path,file]));
  invariant(expected.size===manifest.files.length,"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Duplicate published file address.");
  let found=0;
  async function walk(directory,relative=""){
    check();const stat=await fs.lstat(directory);invariant(stat.isDirectory()&&!stat.isSymbolicLink(),"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Published directory changed.");
    for(const entry of await fs.readdir(directory,{withFileTypes:true})){
      const name=relative?`${relative}/${entry.name}`:entry.name;actualSourcePath(name);
      invariant(!entry.isSymbolicLink(),"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Published snapshot contains a link.");
      if(entry.isDirectory()){await walk(path.join(directory,entry.name),name);continue;}
      if(name==="manifest.json")continue;
      const file=expected.get(name);invariant(file,"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Unexpected file in immutable analysis snapshot.");
      const bytes=await safeFile(root,name,check);invariant(bytes.length===file.bytes&&hash(bytes)===file.hash,"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Published snapshot bytes changed.");found++;
    }
  }
  await walk(root);invariant(found===expected.size,"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Published snapshot is incomplete.");
}

// Backend-only atomic publication. The full original index keeps partial
// coverage; only its readable/redacted text subset goes through the existing
// code-map workspace writer. No raw bytes, private session key or source writes.
async function publishAnalysisSnapshot({parentRoot,inputHash,capture,validate,signal=null}){
  invariant(path.isAbsolute(parentRoot||"")&&validHash(inputHash)&&capture?.index?.schemaVersion==="ContentMechanicalIndex.v1"&&capture.snapshot?.redactedTexts instanceof Map&&typeof capture.verify==="function","CONTENT_ANALYSIS_SNAPSHOT_INVALID","Snapshot publication needs a native captured input.");
  const check=synchronousGuard(validate,signal);check();
  const parent=path.resolve(parentRoot);await fs.mkdir(parent,{recursive:true});
  invariant(!(await fs.lstat(parent)).isSymbolicLink()&&physicalPath(await fs.realpath(parent))===physicalPath(parent),"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Captured artifact root was redirected.");check();
  const {index,snapshot}=capture,files=[],writes=[];
  const text=snapshot.redactedTexts;
  invariant(text.size===snapshot.readInputs.length&&snapshot.readInputs.every(file=>text.has(file.path)),"CONTENT_ANALYSIS_SNAPSHOT_INVALID","Captured readable files are inconsistent.");
  for(const [name,value]of text){actualSourcePath(name);invariant(typeof value==="string"&&Buffer.byteLength(value)<=8*1024*1024,"CONTENT_ANALYSIS_SNAPSHOT_INVALID","Captured text exceeds the native read bound.");files.push({path:`text/${name}`,bytes:Buffer.byteLength(value),hash:hash(Buffer.from(value))});}
  const pageRefs={};
  for(const kind of [...ROWS,"added","modified","deleted","unchanged"]){
    const rows=ROWS.includes(kind)?index[kind]:index.changes?.[kind];pageRefs[kind]=[];
    for(const [number,items]of pages(rows).entries()){const relative=`index/${kind}-${String(number).padStart(5,"0")}.json`,bytes=Buffer.from(serialize(items));files.push({path:relative,bytes:bytes.length,hash:hash(bytes)});writes.push({relative,bytes});pageRefs[kind].push(relative);}
  }
  files.sort((a,b)=>a.path.localeCompare(b.path));
  const manifest={schemaVersion:"ContentAnalysisSnapshot.v1",inputHash,scopeKey:index.scopeKey,sourceFingerprint:index.sourceFingerprint,indexHash:fingerprint(index),analysisTypes:index.analysisTypes,coverage:index.coverage,...(index.selection?{selection:index.selection}:{}),pages:pageRefs,files};
  // Manifest itself stays bounded, even for native large-file profiles.
  invariant(Buffer.byteLength(serialize(manifest))<=8*1024*1024,"CONTENT_ANALYSIS_PAGE_TOO_LARGE","Snapshot manifest exceeds the native reader bound.");
  const root=path.join(parent,`analysis-${inputHash.slice(7)}`),manifestHash=fingerprint(manifest);
  const readCommitted=async()=>{
    const bytes=await safeFile(root,"manifest.json",check);let actual;try{actual=JSON.parse(bytes.toString("utf8"));}catch{invariant(false,"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Published manifest is invalid.");}
    invariant(fingerprint(actual)===manifestHash,"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Replay cannot replace a frozen analysis with new source/defaults.");await verifyFiles(root,actual,check);await capture.verify();check();
    return {root,manifest,manifestHash,inputHash};
  };
  const prior=await fs.lstat(root).catch(error=>{if(error.code==="ENOENT")return null;throw error;});
  if(prior){invariant(prior.isDirectory()&&!prior.isSymbolicLink(),"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Published snapshot root is not an owned directory.");return readCommitted();}
  // Windows mkdtemp otherwise rejects a valid nested native artifact path at
  // MAX_PATH. Keep ordinary canonical paths in claims/cleanup and extend only
  // the filesystem call, never the ownership scope.
  const createdStage=await fs.mkdtemp(path.toNamespacedPath(path.join(parent,".analysis-stage-"))),stage=path.join(parent,path.basename(createdStage));
  try{
    const readable={...snapshot,diagnostics:[],resources:[],resourceContextVersion:0};
    const prepared=await createSnapshotWorkspace({snapshot:readable,parentRoot:stage,verifySource:capture.verify,resourceGuard:check});
    await fs.rename(prepared,path.join(stage,"text"));
    for(const {relative,bytes}of writes){check();const file=path.join(stage,...relative.split("/"));await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,bytes,{flag:"wx",mode:0o444});}
    check();await fs.writeFile(path.join(stage,"manifest.json"),serialize(manifest),{flag:"wx",mode:0o444});
    await verifyFiles(stage,manifest,check);await capture.verify();check();
    try{await fs.rename(stage,root);}catch(error){if(!["EEXIST","ENOTEMPTY","EPERM"].includes(error.code))throw error;invariant(await fs.lstat(root).catch(()=>null),"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Analysis publication failed without a committed snapshot.");}
    return await readCommitted();
  }finally{
    // Only the exact mkdtemp child allocated by this invocation can be cleaned.
    invariant(path.dirname(stage)===parent&&path.basename(stage).startsWith(".analysis-stage-"),"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Invalid staging cleanup path.");await fs.rm(stage,{recursive:true,force:true});
  }
}

// This reader can target the current operation snapshot while native chat cwd
// remains pinned to its original operation. The caller admits both exact roots.
function createAnalysisSnapshotReader({publication,validate,validateCall,signal=null}){
  invariant(path.isAbsolute(publication?.root||"")&&fingerprint(publication.manifest)===publication.manifestHash&&typeof validate==="function","CONTENT_ANALYSIS_SNAPSHOT_INVALID","Native reader needs its exact published snapshot.");
  const root=path.resolve(publication.root),manifest=structuredClone(publication.manifest),manifestHash=publication.manifestHash,expected=new Map(manifest.files.map(file=>[file.path,file]));let reads=0;
  const check=()=>invariant(!signal?.aborted,"OPERATION_STOPPED","Snapshot read was stopped.");
  const authorized=async()=>{check();await validate();check();const bytes=await safeFile(root,"manifest.json",check);invariant(fingerprint(JSON.parse(bytes.toString("utf8")))===manifestHash,"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Analysis manifest changed during the native turn.");};
  const pending=new Set();
  const handle=async(name,args={})=>{
    await authorized();const offset=args.offset??0;invariant(Number.isSafeInteger(offset)&&offset>=0,"INVALID_SNAPSHOT_REQUEST","Invalid snapshot offset.");
    let result;
    if(name==="map_snapshot_list"){const names=["manifest.json",...expected.keys()].sort();result={files:names.slice(offset,offset+200),total:names.length,nextOffset:offset+200<names.length?offset+200:null};}
    else{
      invariant(name==="map_snapshot_read","UNKNOWN_SNAPSHOT_TOOL","Unknown snapshot tool.");actualSourcePath(args.path);
      const fact=expected.get(args.path);invariant(fact||args.path==="manifest.json","CONTENT_ANALYSIS_SNAPSHOT_CHANGED","File is not in this immutable analysis snapshot.");
      const bytes=await safeFile(root,args.path,check);
      invariant(fact?bytes.length===fact.bytes&&hash(bytes)===fact.hash:fingerprint(JSON.parse(bytes.toString("utf8")))===manifestHash,"CONTENT_ANALYSIS_SNAPSHOT_CHANGED","Snapshot bytes no longer match this operation.");
      const value=bytes.toString("utf8");result={path:args.path,offset,totalCharacters:value.length,text:value.slice(offset,offset+CHUNK),nextOffset:offset+CHUNK<value.length?offset+CHUNK:null};
    }
    await authorized();if(name==="map_snapshot_read"&&args.path.startsWith("text/"))reads++;return result;
  };
  return {root,tools:SNAPSHOT_READ_TOOLS,...(validateCall?{validateCall}:{}),get sourceReadCount(){return reads;},get activeReadCount(){return pending.size;},async waitForIdle(){while(pending.size)await Promise.allSettled([...pending]);},handleTool(name,args){const call=handle(name,args).finally(()=>pending.delete(call));pending.add(call);return call;}};
}
async function readPublishedAnalysisManifest(root,check){return JSON.parse((await safeFile(root,"manifest.json",check)).toString("utf8"));}
module.exports={publishAnalysisSnapshot,createAnalysisSnapshotReader,readPublishedAnalysisManifest};
