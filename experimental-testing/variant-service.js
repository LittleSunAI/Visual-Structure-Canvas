"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");
const crypto=require("node:crypto");
const {safeRelative,assertNoLinks,verifyObject,expectFile,replaceFile}=require("./file-operations");

const journalFiles=require("./file-journal");
const sha256=value=>crypto.createHash("sha256").update(value).digest("hex");
const slash=value=>value.replace(/\\/g,"/");
function stopped(signal){if(signal?.aborted){const error=new Error("Операция остановлена.");error.code="OPERATION_STOPPED";throw error;}}

class VariantService{
  constructor({store}={}){this.store=store;}
  async manifest(projectId,variantId,baselineId=null,{bounded=false}={}){
    if(typeof variantId!=="string"||!variantId||(!/^[a-z0-9-]+$/i.test(variantId))||(variantId!==baselineId&&!/^variant-[a-f0-9]{20}$/i.test(variantId)))throw Object.assign(new Error("Некорректный идентификатор варианта."),{code:"INVALID_TESTING_VARIANT"});
    const paths=this.store.paths(projectId),target=variantId===baselineId?path.join(paths.baseline,"manifest.json"):path.join(paths.variants,`${variantId}.json`);
    if(bounded){await assertNoLinks(paths.root,target);const value=await new (require("../multi-project/atomic-json-store").AtomicJsonStore)({filePath:target}).readBounded(null,{maxBytes:4*1024*1024});await assertNoLinks(paths.root,target);if(!value)throw Object.assign(new Error("Манифест варианта отсутствует."),{code:"TESTING_VARIANT_NOT_FOUND"});return value;}return JSON.parse(await fs.readFile(target,"utf8"));
  }
  async #entries(projectId,signal=null){
    const paths=await this.store.ensureLayout(projectId),entries=[];
    const walk=async(dir,relativeDir="")=>{
      stopped(signal);
      const names=await fs.readdir(dir,{withFileTypes:true});names.sort((a,b)=>a.name.localeCompare(b.name));
      for(const entry of names){
        stopped(signal);const relative=path.join(relativeDir,entry.name),absolute=path.join(dir,entry.name),stat=await fs.lstat(absolute);
        if(stat.isSymbolicLink()){const error=new Error(`Полигон содержит неподдерживаемую ссылку: ${slash(relative)}`);error.code="WORKTREE_SYMLINK_UNSUPPORTED";throw error;}
        if(stat.isDirectory()){await walk(absolute,relative);continue;}if(!stat.isFile())continue;
        const content=await fs.readFile(absolute),hash=sha256(content),objectDir=path.join(paths.objects,hash.slice(0,2)),objectPath=path.join(objectDir,hash);await fs.mkdir(objectDir,{recursive:true});
        try{await fs.writeFile(objectPath,content,{flag:"wx"});}catch(error){if(error.code!=="EEXIST")throw error;await verifyObject(paths,`sha256:${hash}`);}
        entries.push({path:slash(relative),size:content.length,hash:`sha256:${hash}`});
      }
    };
    await walk(paths.worktree);entries.sort((a,b)=>a.path.localeCompare(b.path));
    return entries;
  }
  async capture({projectId,parentVariantId,baselineId,signal=null}){
    const paths=await this.store.ensureLayout(projectId),entries=await this.#entries(projectId,signal);
    const parent=await this.manifest(projectId,parentVariantId||baselineId,baselineId),parentEntries=(parent.entries||[]).map(item=>({path:item.path,size:item.size,hash:item.hash}));
    if(JSON.stringify(entries)===JSON.stringify(parentEntries))return {variantId:parentVariantId,changed:false,entries,changes:[]};
    const before=new Map(parentEntries.map(item=>[item.path,item])),after=new Map(entries.map(item=>[item.path,item])),changes=[];
    for(const name of [...new Set([...before.keys(),...after.keys()])].sort()){
      const prior=before.get(name),next=after.get(name);if(prior?.hash===next?.hash)continue;
      changes.push({path:name,type:!prior?"added":!next?"deleted":"modified",beforeHash:prior?.hash||null,afterHash:next?.hash||null});
    }
    const digest=sha256(Buffer.from(JSON.stringify(entries))),variantId=`variant-${digest.slice(0,20)}`,manifest={schemaVersion:1,variantId,parentVariantId,createdAt:new Date().toISOString(),entries,changes};
    const target=path.join(paths.variants,`${variantId}.json`);try{await fs.writeFile(target,`${JSON.stringify(manifest,null,2)}\n`,{flag:"wx"});}catch(error){if(error.code!=="EEXIST")throw error;}
    return {variantId,changed:true,entries,changes};
  }
  async restore({projectId,taskId=null,variantId,baselineId,operationId=null,signal=null,onJournal=null}){
    const paths=this.store.paths(projectId),target=await this.manifest(projectId,variantId,baselineId),wanted=new Map();
    // Validate the complete target before even capturing or changing the worktree.
    for(const item of target.entries||[]){stopped(signal);const destination=safeRelative(paths.worktree,item.path);await assertNoLinks(paths.worktree,destination);if(wanted.has(item.path))throw Object.assign(new Error("Повторный путь в варианте."),{code:"TESTING_OBJECT_CORRUPT"});await verifyObject(paths,item.hash);wanted.set(item.path,item);}
    const existing=new Map((await this.#entries(projectId,signal)).map(item=>[item.path,item])),changes=[];
    for(const relative of [...new Set([...existing.keys(),...wanted.keys()])].sort()){const before=existing.get(relative)?.hash||null,after=wanted.get(relative)?.hash||null;if(before!==after)changes.push({path:relative,beforeHash:before,afterHash:after});}
    const journal=await journalFiles.create(paths,{kind:"restore",operationId,taskId,variantId,baselineId,entries:changes});
    await onJournal?.(journal);await journalFiles.apply({paths,root:paths.worktree,journal,signal,suffix:"restore"});
    const actual=await this.#entries(projectId);if(JSON.stringify(actual)!==JSON.stringify((target.entries||[]).map(item=>({path:item.path,size:item.size,hash:item.hash})).sort((a,b)=>a.path.localeCompare(b.path)))){journal.status="RECOVERY_REQUIRED";journal.error={code:"TESTING_FILE_CONFLICT",message:"Полигон изменился во время восстановления."};await journalFiles.save(paths,journal);throw Object.assign(new Error(journal.error.message),{code:journal.error.code,restoreState:"RECOVERY_REQUIRED",journalId:journal.applicationId});}
    return {variantId,files:wanted.size,journalId:journal.applicationId};
  }
  async resumeJournal({projectId,taskId,operationId,journalId,expectedSubject,signal=null}){
    const paths=this.store.paths(projectId),journal=await journalFiles.readReadonly(paths,journalId);
    if(journal.kind!=='restore'||journal.taskId!==taskId||journal.operationId!==operationId||journalFiles.subject(journal)!==expectedSubject)throw Object.assign(new Error('Продолжение относится к другому восстановлению варианта.'),{code:'TESTING_JOURNAL_NOT_OWNED'});
    const target=await this.manifest(projectId,journal.variantId,journal.baselineId,{bounded:true}),committed=await journalFiles.resume({paths,root:paths.worktree,journalId,expectedSubject,signal,suffix:'restore'}),actual=await this.#entries(projectId);
    if(JSON.stringify(actual)!==JSON.stringify((target.entries||[]).map(item=>({path:item.path,size:item.size,hash:item.hash})).sort((a,b)=>a.path.localeCompare(b.path))))throw Object.assign(new Error('Фактический вариант отличается от сохранённой цели; новые байты сохранены.'),{code:'TESTING_FILE_CONFLICT',restoreState:'RECOVERY_REQUIRED',journalId});
    return{variantId:committed.variantId,files:(target.entries||[]).length,journalId};
  }
  async reconcile({projectId,taskId=null,journalId=null}){
    const paths=this.store.paths(projectId),records=[];for(const journal of (await journalFiles.list(paths)).sort((a,b)=>String(a.createdAt||"").localeCompare(String(b.createdAt||"")))){if(journalId&&journal.applicationId===journalId&&(!journal.kind||journal.invalid)){records.push({journalId,taskId,kind:'restore',status:'RECOVERY_REQUIRED',error:journal.error||{code:'INVALID_TESTING_JOURNAL',message:'Запись восстановления повреждена; файлы сохранены.'}});continue;}if(journal.kind!=="restore"||taskId&&journal.taskId!==taskId||journalId&&journal.applicationId!==journalId)continue;try{if(!journal.metadataRecorded)await journalFiles.inspect(paths,paths.worktree,journal);let targetMatches=false;if(journal.status==="COMMITTED"){const target=await this.manifest(projectId,journal.variantId,journal.baselineId),actual=await this.#entries(projectId);targetMatches=JSON.stringify(actual)===JSON.stringify((target.entries||[]).map(item=>({path:item.path,size:item.size,hash:item.hash})).sort((a,b)=>a.path.localeCompare(b.path)));}records.push({journalId:journal.applicationId,taskId:journal.taskId,kind:"restore",status:journal.status,variantId:journal.variantId,targetMatches,error:journal.error||journal.recovery||null});}catch(error){records.push({journalId:journal.applicationId,taskId:journal.taskId,kind:"restore",status:"RECOVERY_REQUIRED",error:{code:error.code||"VARIANT_RECOVERY_FAILED",message:error.message}});}}return records;
  }
  async recover({projectId,taskId,journalId,signal=null}){const paths=this.store.paths(projectId),journal=await journalFiles.journalStore(paths,String(journalId)).read();if(!journal||journal.kind!=="restore"||journal.taskId!==taskId)throw Object.assign(new Error("Журнал не принадлежит этой задаче."),{code:"TESTING_JOURNAL_NOT_OWNED"});await journalFiles.rollback({paths,root:paths.worktree,journal,signal});return journal;}

}

module.exports={VariantService};
