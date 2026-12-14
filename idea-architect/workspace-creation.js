'use strict';
// Reuse the native initializer, with one durable identity for a new workspace.
// A replay repairs only missing initial files; it cannot reset an edited idea.
const fs=require('node:fs/promises'),path=require('node:path');
const {isDeepStrictEqual:same}=require('node:util');
const {withLock,sha256,writeJsonAtomic,writeAtomic}=require('./atomic-store');
const {invariant}=require('../multi-project/errors');
const {AtomicJsonStore}=require('../multi-project/atomic-json-store');
const digest=value=>sha256(JSON.stringify(value));
const identity=(projectId,commandId,{kind='workspace',parentId=null}={})=>kind==='workspace'?'ia-assistant-'+digest([projectId,commandId]).slice(0,40):(kind==='technical'?'tech-assistant-':'plan-assistant-')+digest([projectId,kind,parentId,commandId]).slice(0,40);

async function ordinary(root,file){
 const relative=path.relative(root,file);invariant(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'IDEA_CREATION_PATH','Creation path escaped its native store.');
 let current=path.parse(root).root;
 for(const part of path.relative(current,file).split(path.sep)){
  current=path.join(current,part);let stat;try{stat=await fs.lstat(current);}catch(error){if(error.code==='ENOENT')return;throw error;}
  invariant(!stat.isSymbolicLink()&&(current===file?stat.isFile():stat.isDirectory()),'IDEA_CREATION_PATH','Creation requires ordinary owned files and directories.');
 }
}

async function read(store,creation,{kind='workspace',parentId=null}={}){
 const key=kind==='workspace'?[store.projectId,creation.commandId]:[store.projectId,kind,parentId,creation.commandId],file=path.join(store.paths.root,'creation',digest(key)+'.json');await ordinary(store.paths.projectStore,file);
 const record=await new AtomicJsonStore({filePath:file}).readBounded(null,{maxBytes:8*1024*1024});
 if(record)invariant(record.schemaVersion===1&&record.projectId===store.projectId&&record.workspaceId===identity(store.projectId,creation.commandId,{kind,parentId})&&(record.spaceKind||'workspace')===kind&&(record.parentId||null)===parentId&&same(record.creation,creation)&&['prepared','completed'].includes(record.state),'IDEA_CREATION_CONFLICT','Workspace creation belongs to a different request.');
 return {file,record};
}

async function create(store,input,{creation,assertCurrent}={}){
 invariant(input?.flowVersion===2&&input.subjectType==='CAPSULE'&&typeof input.subjectId==='string'&&input.subjectId.trim()&&input.sourceSnapshot?.subject?.id===input.subjectId&&!input.basedOn&&!input.basedOnDocuments,'IDEA_CREATION_INVALID','New foundation requires an exact native capsule snapshot.');
 return initializeOwned(store,input,{creation,assertCurrent,setup:async id=>{await store.registerWorkspaceStorage(id,{assertCurrent});return store.paths.workspace(id);},readOwner:id=>store.readWorkspaceMetadataReadonly(id),replay:id=>store.getWorkspace(id),initialize:(id,options)=>store.initializeWorkspace(input,{...options,workspaceId:id})});
}

async function createTechnical(store,parentId,input,{creation,assertCurrent}={}){
 require('./paths').safeId(parentId);
 invariant(Number.isSafeInteger(input.expectedIdeaRevision)&&input.expectedIdeaRevision>0&&input.activate===false,'IDEA_CREATION_INVALID','New technical branch requires the exact checked idea revision.');
 return initializeOwned(store,{parentId,...input},{kind:'technical',parentId,creation,assertCurrent,setup:async id=>{await store.registerTechnicalStorage(parentId,id,{assertCurrent});return store.paths.technical(parentId,id);},readOwner:id=>store.readTechnicalMetadataReadonly(parentId,id),replay:async id=>(await store.readTechnicalMetadataReadonly(parentId,id)).metadata,initialize:(id,options)=>store.initializeTechnicalWorkspace(parentId,input,{...options,technicalWorkspaceId:id})});
}

// The same native initializers serve UI creation and trusted durable creation.
// There is no extra task/state machine or second execution queue here.
async function initializeOwned(store,input,{kind='workspace',parentId=null,creation,assertCurrent,setup,readOwner,replay,initialize}){
 invariant(typeof assertCurrent==='function'&&creation&&typeof creation.commandId==='string'&&creation.commandId.length>0&&creation.commandId.length<=256&&/^[a-f0-9]{64}$/u.test(creation.fingerprint),'IDEA_CREATION_INVALID','A trusted exact workspace creation is required.');
 invariant(Buffer.byteLength(JSON.stringify(input))<=4*1024*1024,'IDEA_CREATION_LIMIT','Foundation source exceeds its native limit.');
 return withLock(store.paths.root+'.workspace-creation',async()=>{
  assertCurrent();let {file,record}=await read(store,creation,{kind,parentId});assertCurrent();const inputHash=digest(input),workspaceId=identity(store.projectId,creation.commandId,{kind,parentId});
  if(record)invariant(record.inputHash===inputHash,'IDEA_CREATION_CONFLICT','The same creation command has different input.');
  await ordinary(store.paths.projectStore,store.paths.layoutFile);
  await store.ensureStorageLayout({assertCurrent});const paths=await setup(workspaceId);
  for(const candidate of Object.values(paths).filter(value=>typeof value==='string'&&path.isAbsolute(value)&&value!==paths.root).map(value=>path.extname(value)?value:path.join(value,'.creation-check')))await ordinary(store.paths.projectStore,candidate);
  if(record?.state==='completed'){
   const owner=await readOwner(workspaceId);
   invariant(owner&&same(owner.metadata.assistant_creation,creation),'IDEA_CREATION_CONFLICT','Created workspace identity changed.');assertCurrent();return replay(workspaceId);
  }
  if(!record){
   const existing=await fs.lstat(paths.root).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
   invariant(!existing,'IDEA_CREATION_CONFLICT','An unowned workspace already occupies this identity.');
   record={schemaVersion:1,projectId:store.projectId,workspaceId,spaceKind:kind,parentId,creation,inputHash,state:'prepared',createdAt:new Date().toISOString()};
   await writeJsonAtomic(file,record,{assertCurrent});
  }
  const put=async(candidate,content,options)=>{
   assertCurrent();await ordinary(store.paths.projectStore,candidate);let prior;try{prior=await fs.readFile(candidate,'utf8');}catch(error){if(error.code!=='ENOENT')throw error;}
   if(prior!==undefined){invariant(prior===content,'IDEA_CREATION_CONFLICT','An initial workspace file has changed; it was not reset.');assertCurrent();return;}
   await writeAtomic(candidate,content,options);
  };
  return initialize(workspaceId,{createdAt:record.createdAt,creation,assertCurrent,writeText:put,writeJson:(candidate,value,options)=>put(candidate,JSON.stringify(value,null,2)+'\n',options),onInitialized:async()=>{assertCurrent();await writeJsonAtomic(file,{...record,state:'completed'},{assertCurrent});}});
 });
}
module.exports={create,createTechnical,initializeOwned,read,identity,ordinary};
