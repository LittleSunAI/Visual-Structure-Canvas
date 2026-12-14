"use strict";

const fs=require("node:fs/promises");
const nativeFs=require("node:fs");
const path=require("node:path");
const crypto=require("node:crypto");
const {pipeline}=require("node:stream/promises");
const {inside}=require("./inventory-service");
const {relativePolicyPath}=require('./path-policy');
const {CleanupApplicationJournal}=require('./application-journal');

const slash=value=>value.replace(/\\/g,"/");
const ignored=new Set([".git","node_modules",".idea",".vscode",".vs"]);
function stop(signal){if(signal?.aborted)throw Object.assign(new Error("Операция очистки остановлена."),{code:"OPERATION_STOPPED"});}
async function hashFile(file,signal=null){const hash=crypto.createHash("sha256");await pipeline(nativeFs.createReadStream(file),hash,signal?{signal}:{});return `sha256:${hash.digest("hex")}`;}
function safePath(root,relative){
  const normalized=relativePolicyPath(relative),absolute=path.resolve(root,...normalized.split("/"));
  const escape=()=>Object.assign(new Error("Путь операции выходит за рабочую область."),{code:"CLEANUP_PATH_ESCAPE"});
  if(!normalized||!inside(root,absolute))throw escape();
  let ancestor=absolute;
  while(!nativeFs.existsSync(ancestor)&&path.dirname(ancestor)!==ancestor)ancestor=path.dirname(ancestor);
  const realRoot=nativeFs.realpathSync(root),realAncestor=nativeFs.realpathSync(ancestor);
  if(!inside(realRoot,realAncestor))throw escape();
  return absolute;
}

class CleanupWorkspaceService{
  constructor({store}={}){this.store=store;this.applications=new CleanupApplicationJournal({store});}
  async inspectApplications(request){return this.applications.inspect(request);}
  async finalizeApplication(request){return this.applications.finalize(request);}
  async recoverPreparation({projectId,sessionId,sourceRoot,signal=null}){
    const paths=this.store.sessionPaths(projectId,sessionId),record=await this.store.readJson(projectId,sessionId,'workspace-preparation.json',null);
    if(!record)return null;
    const conflict=()=>Object.assign(new Error('Незавершённая подготовка не совпадает с рабочей копией. Файлы сохранены.'),{code:'CLEANUP_WORKSPACE_PREPARATION_CONFLICT',recoveryRequired:true});
    if(record.sourceRoot!==path.resolve(sourceRoot)||!record.manifest?.entries||!['STAGED','READY'].includes(record.status))throw conflict();
    for(const [key,prefix] of [['staging','.workspace.'],['baselineStaging','.baseline.']])if(path.dirname(record[key]||'')!==paths.root||!path.basename(record[key]).startsWith(prefix)||!path.basename(record[key]).endsWith('.staging'))throw conflict();
    let published=false;try{await fs.access(paths.workspace);published=true;}catch(error){if(error.code!=='ENOENT')throw error;}
    if(published){if(JSON.stringify((await this.manifest(paths.workspace,{signal})).entries)!==JSON.stringify(record.manifest.entries))throw conflict();}
    else{if(JSON.stringify((await this.manifest(record.staging,{signal})).entries)!==JSON.stringify(record.manifest.entries))throw conflict();await fs.rename(record.staging,paths.workspace);}
    let baseline;try{baseline=JSON.parse(await fs.readFile(path.join(paths.baseline,'manifest.json'),'utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
    if(baseline){if(JSON.stringify(baseline)!==JSON.stringify(record.manifest))throw conflict();}
    else{const staged=JSON.parse(await fs.readFile(path.join(record.baselineStaging,'manifest.json'),'utf8'));if(JSON.stringify(staged)!==JSON.stringify(record.manifest))throw conflict();await fs.rename(record.baselineStaging,paths.baseline);}
    if(record.status!=='READY')await this.store.writeJson(projectId,sessionId,'workspace-preparation.json',{...record,status:'READY'});
    return {workspaceRoot:paths.workspace,manifest:record.manifest,files:record.manifest.entries.length,bytes:record.manifest.entries.reduce((sum,entry)=>sum+entry.size,0),generation:1};
  }
  async prepare({projectId,sessionId,sourceRoot,signal=null,onProgress=()=>{},includeDependencies=false}){const recovered=await this.recoverPreparation({projectId,sessionId,sourceRoot,signal});if(recovered)return recovered;const paths=this.store.sessionPaths(projectId,sessionId),source=path.resolve(sourceRoot);if(inside(source,paths.root)||inside(paths.root,source))throw Object.assign(new Error("Рабочая область очистки должна быть вне исходного проекта."),{code:"CLEANUP_WORKSPACE_OVERLAP"});const staging=path.join(paths.root,`.workspace.${crypto.randomUUID()}.staging`),baselineStaging=path.join(paths.root,`.baseline.${crypto.randomUUID()}.staging`),manifest={schemaVersion:1,sourceRoot:source,createdAt:new Date().toISOString(),entries:[],excluded:[]};await fs.mkdir(staging,{recursive:true});await fs.mkdir(baselineStaging,{recursive:true});let files=0,bytes=0,persisted=false;for(const existing of [paths.workspace,paths.baseline]){try{await fs.access(existing);throw Object.assign(new Error('Рабочая копия уже существует без достоверной подготовки; её содержимое сохранено.'),{code:'CLEANUP_WORKSPACE_PREPARATION_CONFLICT',recoveryRequired:true});}catch(error){if(error.code!=='ENOENT')throw error;}}
    const object=async(file,hash)=>{const digest=hash.replace(/^sha256:/,""),directory=path.join(paths.blobs,digest.slice(0,2)),target=path.join(directory,digest);await fs.mkdir(directory,{recursive:true});try{await fs.copyFile(file,target,nativeFs.constants.COPYFILE_EXCL);}catch(error){if(error.code!=="EEXIST")throw error;}};
    const walk=async(directory,target,relativeDir="")=>{stop(signal);await fs.mkdir(target,{recursive:true});for(const entry of (await fs.readdir(directory,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){stop(signal);const relative=slash(path.join(relativeDir,entry.name)),from=path.join(directory,entry.name),to=path.join(target,entry.name);if(entry.isDirectory()&&ignored.has(entry.name)&&!(includeDependencies&&entry.name==="node_modules")){manifest.excluded.push({path:relative,reason:"ignored-root"});continue;}const stat=await fs.lstat(from);if(stat.isSymbolicLink()){if(includeDependencies&&relative.split("/").includes("node_modules"))throw Object.assign(new Error(`Среда зависимостей содержит ссылку, требующую отдельной подготовки: ${relative}`),{code:"CLEANUP_DEPENDENCY_ENVIRONMENT_UNAVAILABLE"});manifest.excluded.push({path:relative,reason:"symbolic-link"});continue;}if(entry.isDirectory()){await walk(from,to,relative);continue;}if(!entry.isFile()){manifest.excluded.push({path:relative,reason:"unsupported-type"});continue;}await fs.mkdir(path.dirname(to),{recursive:true});await fs.copyFile(from,to,nativeFs.constants.COPYFILE_EXCL);const hash=await hashFile(to,signal);await object(to,hash);manifest.entries.push({path:relative,size:stat.size,hash});files+=1;bytes+=stat.size;onProgress({files,bytes,path:relative});}};
    try{await walk(source,staging);for(const entry of manifest.entries){stop(signal);if(await hashFile(safePath(source,entry.path),signal)!==entry.hash)throw Object.assign(new Error(`Исходный проект изменился во время подготовки: ${entry.path}`),{code:"SOURCE_CHANGED_DURING_PREPARATION"});}await new (require("../multi-project/atomic-json-store").AtomicJsonStore)({filePath:path.join(baselineStaging,"manifest.json")}).write(manifest);await this.store.writeJson(projectId,sessionId,'workspace-preparation.json',{schemaVersion:1,sourceRoot:source,status:'STAGED',staging,baselineStaging,manifest});persisted=true;return await this.recoverPreparation({projectId,sessionId,sourceRoot:source,signal});}catch(error){if(!persisted){await fs.rm(staging,{recursive:true,force:true}).catch(()=>{});await fs.rm(baselineStaging,{recursive:true,force:true}).catch(()=>{});}throw error;}}
  async manifest(directory,{signal=null,excludeIgnored=false}={}){const root=path.resolve(directory),entries=[];if((await fs.lstat(root)).isSymbolicLink())throw Object.assign(new Error('Рабочая копия заменена ссылкой.'),{code:'CLEANUP_SYMLINK_UNSUPPORTED'});const walk=async(current,relativeDir="")=>{stop(signal);for(const entry of (await fs.readdir(current,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){stop(signal);const relative=slash(path.join(relativeDir,entry.name)),absolute=path.join(current,entry.name);if(entry.isDirectory()&&excludeIgnored&&ignored.has(entry.name))continue;const stat=await fs.lstat(absolute);if(stat.isSymbolicLink())throw Object.assign(new Error(`Неподдерживаемая ссылка: ${relative}`),{code:"CLEANUP_SYMLINK_UNSUPPORTED"});if(entry.isDirectory()){await walk(absolute,relative);continue;}if(entry.isFile())entries.push({path:relative,size:stat.size,hash:await hashFile(absolute,signal)});}};await walk(root);return {schemaVersion:1,createdAt:new Date().toISOString(),entries};}
  async diff({projectId,sessionId,signal=null}){const paths=this.store.sessionPaths(projectId,sessionId),baseline=JSON.parse(await fs.readFile(path.join(paths.baseline,"manifest.json"),"utf8")),current=await this.manifest(paths.workspace,{signal}),before=new Map(baseline.entries.map(item=>[item.path,item])),after=new Map(current.entries.map(item=>[item.path,item])),changes=[];for(const relative of [...new Set([...before.keys(),...after.keys()])].sort()){const prior=before.get(relative),next=after.get(relative);if(prior?.hash===next?.hash)continue;if(next){const source=safePath(paths.workspace,relative),digest=next.hash.replace(/^sha256:/,""),objectPath=path.join(paths.blobs,digest.slice(0,2),digest);await fs.mkdir(path.dirname(objectPath),{recursive:true});try{await fs.copyFile(source,objectPath,nativeFs.constants.COPYFILE_EXCL);}catch(error){if(error.code!=="EEXIST")throw error;}if(await hashFile(objectPath,signal)!==next.hash)throw Object.assign(new Error(`Объект изменения повреждён: ${relative}`),{code:"CLEANUP_OBJECT_CORRUPT"});}changes.push({path:relative,type:!prior?"added":!next?"deleted":"modified",beforeHash:prior?.hash||null,afterHash:next?.hash||null,size:next?.size||0});}return {schemaVersion:1,createdAt:new Date().toISOString(),changes};}
  async sourceDrift({sourceRoot,changes,signal=null}){for(const change of changes){stop(signal);const target=safePath(sourceRoot,change.path);let actual=null;try{actual=await hashFile(target,signal);}catch(error){if(error.code!=="ENOENT")throw error;}if(actual!==(change.beforeHash||null))return {path:change.path,expectedHash:change.beforeHash||null,actualHash:actual};}return null;}
  async apply(request){return this.applications.apply(request);}
  async revert(request){return this.applications.revert(request);}

}

module.exports={CleanupWorkspaceService,hashFile,safePath};
