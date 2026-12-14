"use strict";

const fs=require("fs/promises");
const path=require("path");
const crypto=require("crypto");
const {writeAtomic,writeJsonAtomic,readJson,withLock,now}=require("../atomic-store");
const {identifier}=require("./exchange-store");
const {identity,sameIdentity,snapshotError,mediaClass,inspectRegularFile,objectiveExclusion,sensitiveFileName}=require("./project-snapshot-policy");
const {canonicalJsonBytes,sha256Bytes,validateSnapshotManifest,compareCanonicalPaths,resultFingerprint,LIMITS,PATHS}=require("./package-format");
const {canonicalArchivePath}=require("./archive-path-policy");
const {ensureDiskSpace}=require("./disk-space");
const {validateLlmSnapshotAssembly}=require("./llm-snapshot-validator");

async function copyVerified(entry,destination,signal) {
  const pathIdentity=async()=>{
    const stat=await fs.lstat(entry.absolute_path,{bigint:true});
    if(!stat.isFile()||stat.isSymbolicLink()||!sameIdentity(identity(stat),entry.identity))throw snapshotError("snapshot_source_changed","Project file path changed before snapshot copy.");
    const real=await fs.realpath(entry.absolute_path),relative=path.relative(entry.real_root,real);
    if(real!==entry.real_path||relative.startsWith("..")||path.isAbsolute(relative))throw snapshotError("snapshot_source_changed","Project file path became a reparse or escaped the project before snapshot copy.");
  };
  await pathIdentity();
  const flags=require("fs").constants.O_RDONLY|(require("fs").constants.O_NOFOLLOW||0),input=await fs.open(entry.absolute_path,flags);
  let output=null;
  try {
    const before=identity(await input.stat({bigint:true}));
    if (!sameIdentity(before,entry.identity)) throw snapshotError("snapshot_source_changed","Project file changed before snapshot copy.");
    await pathIdentity();
    await fs.mkdir(path.dirname(destination),{recursive:true});
    output=await fs.open(destination,"wx");
    const hash=crypto.createHash("sha256");
    let bytes=0;
    for await (const chunk of input.createReadStream({autoClose:false})) {
      if (signal?.aborted) throw snapshotError("operation_cancelled","Snapshot copy was cancelled.");
      bytes+=chunk.length;
      if (bytes>entry.byte_length) throw snapshotError("snapshot_source_changed","Project file changed during snapshot copy.");
      hash.update(chunk);
      await output.write(chunk);
    }
    const after=identity(await input.stat({bigint:true}));
    const digest=hash.digest("hex");
    if (bytes!==entry.byte_length || digest!==entry.sha256 || !sameIdentity(after,entry.identity)) throw snapshotError("snapshot_source_changed","Project file changed during snapshot copy.");
    await pathIdentity();
  } finally {
    await output?.close().catch(()=>{});
    await input.close().catch(()=>{});
  }
}

class ProjectSnapshotService {
  constructor({exchangeStore,projectRootProvider,assemblyBuilder,assemblyReviewer,diskSpaceChecker=ensureDiskSpace,maxAssemblyAttempts=3,maxReviewAttempts=2}={}) {
    Object.assign(this,{exchangeStore,projectRootProvider,assemblyBuilder,assemblyReviewer,diskSpaceChecker,maxAssemblyAttempts,maxReviewAttempts});
    this.pending=new Map();
  }

  publicPrepared(prepared) {
    return {snapshot_id:prepared.snapshot_id,manifest:prepared.manifest,overview:prepared.overview,report:prepared.report,warnings:prepared.warnings,exclusions:prepared.exclusions,selection:prepared.selection,review:prepared.review,secret_summary:prepared.secret_summary,model:prepared.model,usage:prepared.usage,status:"AWAITING_CONFIRMATION"};
  }

  rebuildPrepared(prepared) {
    prepared.selectedEntries.sort((left,right)=>compareCanonicalPaths(left.path,right.path));
    const files=prepared.selectedEntries.map(({path,byte_length,sha256,media_class})=>({path,byte_length,sha256,media_class}));
    prepared.manifest=validateSnapshotManifest({...prepared.manifest,inventory_fingerprint:resultFingerprint(files),file_count:files.length,total_bytes:files.reduce((sum,item)=>sum+item.byte_length,0),files});
    prepared.exclusions=[...prepared.manualExcluded.keys()].sort(compareCanonicalPaths).map(path=>({path,reason:"manual"}));
    const added=[...prepared.manualAdded].sort(compareCanonicalPaths);
    const manualLines=["","## Ручная корректировка состава","",`Включено файлов: ${files.length}.`,`Исключено вручную: ${prepared.exclusions.length}.`,`Добавлено вручную: ${added.length}.`];
    if(added.length)manualLines.push("",...added.map(path=>`- Добавлено: ${path}`));
    if(prepared.exclusions.length)manualLines.push("",...prepared.exclusions.map(item=>`- Исключено: ${item.path}`));
    prepared.report=prepared.baseReport.replace(/\s+$/u,"")+manualLines.join("\n")+"\n";
    prepared.reportBytes=Buffer.from(prepared.report,"utf8");
    prepared.selection={...prepared.selection,manual:{added,excluded:prepared.exclusions.map(item=>item.path)},summary:`${prepared.selection?.summary||"Состав подготовлен."} Ручная корректировка: добавлено ${added.length}, исключено ${prepared.exclusions.length}.`};
    prepared.totals={...(prepared.totals||{}),file_count:files.length,total_bytes:prepared.manifest.total_bytes};
    return this.publicPrepared(prepared);
  }

  pendingSnapshot(snapshotId) {
    const prepared=this.pending.get(String(snapshotId));
    if(!prepared)throw snapshotError("snapshot_preview_stale","Snapshot preview is no longer available; prepare it again.");
    return prepared;
  }

  async excludeFile(snapshotId,filePath) {
    const prepared=this.pendingSnapshot(snapshotId),key=String(filePath||"").normalize("NFC");
    const index=prepared.selectedEntries.findIndex(item=>item.path===key);
    if(index<0)return this.publicPrepared(prepared);
    const [entry]=prepared.selectedEntries.splice(index,1);
    prepared.manualExcluded.set(key,entry);
    prepared.manualAdded.delete(key);
    return this.rebuildPrepared(prepared);
  }

  async restoreFile(snapshotId,filePath) {
    const prepared=this.pendingSnapshot(snapshotId),key=String(filePath||"").normalize("NFC"),entry=prepared.manualExcluded.get(key);
    if(!entry)return this.publicPrepared(prepared);
    prepared.manualExcluded.delete(key);
    prepared.selectedEntries.push(entry);
    return this.rebuildPrepared(prepared);
  }

  async addPaths(snapshotId,selectedPaths=[]) {
    const prepared=this.pendingSnapshot(snapshotId),projectRoot=path.resolve(prepared.projectRoot),realRoot=await fs.realpath(projectRoot),found=new Map();
    const inspect=async absolute=>{
      const target=path.resolve(absolute),relativeNative=path.relative(projectRoot,target);
      if(relativeNative===""||relativeNative.startsWith("..")||path.isAbsolute(relativeNative))throw snapshotError("snapshot_manual_outside_project","Добавлять в снимок можно только файлы текущего проекта.");
      const relative=relativeNative.split(path.sep).join("/").normalize("NFC"),stat=await fs.lstat(target,{bigint:true});
      if(stat.isSymbolicLink())throw snapshotError("snapshot_manual_reparse","Символические ссылки и точки соединения нельзя добавлять в ZIP.",{path:relative});
      if(stat.isDirectory()){
        if(objectiveExclusion(relative,true))return;
        const real=await fs.realpath(target),containment=path.relative(realRoot,real);
        if(containment.startsWith("..")||path.isAbsolute(containment))throw snapshotError("snapshot_manual_reparse","Папка выходит за пределы текущего проекта.",{path:relative});
        for await(const item of await fs.opendir(target))await inspect(path.join(target,item.name));
        return;
      }
      if(!stat.isFile())return;
      if(objectiveExclusion(relative,false))return;
      if(sensitiveFileName(path.basename(relative)))throw snapshotError("snapshot_manual_secret","Файл с потенциально секретным именем нельзя добавить в ZIP.",{path:relative});
      canonicalArchivePath(PATHS.programFiles+"/"+relative);
      const numericSize=Number(stat.size);
      if(!Number.isSafeInteger(numericSize)||numericSize>LIMITS.entry.hardBytes)throw snapshotError("snapshot_file_limit","Добавляемый файл превышает допустимый размер.",{path:relative});
      const real=await fs.realpath(target),containment=path.relative(realRoot,real);
      if(containment.startsWith("..")||path.isAbsolute(containment))throw snapshotError("snapshot_manual_reparse","Файл выходит за пределы текущего проекта.",{path:relative});
      const expected=identity(stat),checked=await inspectRegularFile({absolutePath:target,relativePath:relative,expected,signal:null});
      if(!checked.valid_text_encoding)throw snapshotError("snapshot_manual_encoding","Текстовый файл имеет неподдерживаемую кодировку.",{path:relative});
      if(checked.secret!=="none")throw snapshotError("snapshot_manual_secret","Файл содержит признаки секрета и не может быть добавлен в ZIP.",{path:relative});
      found.set(relative,{path:relative,absolute_path:target,real_path:real,real_root:realRoot,byte_length:numericSize,sha256:checked.sha256,media_class:mediaClass(relative),identity:expected});
    };
    for(const selected of Array.isArray(selectedPaths)?selectedPaths:[])await inspect(selected);
    const current=new Map(prepared.selectedEntries.map(item=>[item.path,item]));
    for(const [relative,entry] of found){prepared.manualExcluded.delete(relative);current.set(relative,entry);prepared.manualAdded.add(relative);}
    const entries=[...current.values()],total=entries.reduce((sum,item)=>sum+item.byte_length,0);
    if(entries.length>LIMITS.entries.hard)throw snapshotError("snapshot_count_limit","Состав ZIP превышает допустимое количество файлов.");
    if(total>LIMITS.cumulative.hardBytes)throw snapshotError("snapshot_total_limit","Состав ZIP превышает допустимый общий размер.");
    prepared.selectedEntries=entries;
    return this.rebuildPrepared(prepared);
  }

  async list() {
    await this.exchangeStore.ensure();
    const index=await readJson(this.exchangeStore.paths.snapshotIndex,{schema_version:1,revision:0,snapshots:[]});
    const slots=new Map();
    return (index.snapshots||[]).filter(item=>!item.deleted_at).map(item=>{
      const position=Number(slots.get(item.mode)||0);slots.set(item.mode,position+1);
      return {...item,version_slot:position===0?"current":"previous",index_revision:Number(index.revision||0)};
    });
  }

  async freshness(snapshotId,{signal=null}={}) {
    const saved=await this.read(snapshotId);
    const projectRoot=path.resolve(await this.projectRootProvider());
    const current=[];
    for(const file of saved.manifest.files){
      if(signal?.aborted)throw snapshotError("operation_cancelled","Snapshot freshness check was cancelled.");
      const absolute=path.resolve(projectRoot,...file.path.split("/")),relative=path.relative(projectRoot,absolute);
      if(relative.startsWith("..")||path.isAbsolute(relative))return {snapshot_id:snapshotId,status:"stale",saved_fingerprint:saved.manifest.inventory_fingerprint,current_fingerprint:null};
      let stat;try{stat=await fs.lstat(absolute,{bigint:true});}catch(_){return {snapshot_id:snapshotId,status:"stale",saved_fingerprint:saved.manifest.inventory_fingerprint,current_fingerprint:null};}
      if(!stat.isFile()||stat.isSymbolicLink()||Number(stat.size)!==file.byte_length)return {snapshot_id:snapshotId,status:"stale",saved_fingerprint:saved.manifest.inventory_fingerprint,current_fingerprint:null};
      const hash=crypto.createHash("sha256");for await(const chunk of require("fs").createReadStream(absolute))hash.update(chunk);
      const digest=hash.digest("hex");if(digest!==file.sha256)return {snapshot_id:snapshotId,status:"stale",saved_fingerprint:saved.manifest.inventory_fingerprint,current_fingerprint:null};
      current.push({path:file.path,media_class:file.media_class,byte_length:file.byte_length,sha256:digest});
    }
    const currentFingerprint=resultFingerprint(current),ready=currentFingerprint===saved.manifest.inventory_fingerprint;
    return {snapshot_id:snapshotId,status:ready?"ready":"stale",saved_fingerprint:saved.manifest.inventory_fingerprint,current_fingerprint:currentFingerprint};
  }

  async deleteImpact(snapshotId) {
    await this.exchangeStore.ensure();
    const initialIndex=await readJson(this.exchangeStore.paths.snapshotIndex,{schema_version:1,revision:0,snapshots:[]});
    const tombstone=(initialIndex.snapshots||[]).find(item=>item.snapshot_id===snapshotId&&item.deleted_at);
    if(tombstone)return {snapshot_id:snapshotId,index_revision:Number(initialIndex.revision||0),already_deleted:true,references:tombstone.delete_impact||{exports:0,imports:0,revisions:0,total:0}};
    await this.read(snapshotId);
    const countReferences=async root=>{
      let count=0;
      for(const item of await fs.readdir(root,{withFileTypes:true}).catch(()=>[])){
        if(!item.isDirectory())continue;
        const receipt=await readJson(path.join(root,item.name,"RECEIPT.json"),null);
        if(String(receipt?.snapshot_id||receipt?.program_snapshot_id||"")===String(snapshotId))count+=1;
      }
      return count;
    };
    const [exportsCount,importsCount]=await Promise.all([countReferences(this.exchangeStore.paths.exports),countReferences(this.exchangeStore.paths.imports)]);
    let revisionsCount=0;const workspaces=path.join(this.exchangeStore.paths.ideaArchitect,this.exchangeStore.paths.compact?"w":"workspaces");for(const workspace of await fs.readdir(workspaces,{withFileTypes:true}).catch(()=>[])){if(!workspace.isDirectory())continue;const revisions=path.join(workspaces,workspace.name,"revisions","exchange-merge");for(const revision of await fs.readdir(revisions,{withFileTypes:true}).catch(()=>[])){if(!revision.isDirectory())continue;const report=await readJson(path.join(revisions,revision.name,"MERGE_REPORT.json"),null);if(String(report?.snapshot_id||"")===String(snapshotId))revisionsCount+=1;}}
    const index=await readJson(this.exchangeStore.paths.snapshotIndex,{schema_version:1,revision:0,snapshots:[]});
    return {snapshot_id:snapshotId,index_revision:Number(index.revision||0),references:{exports:exportsCount,imports:importsCount,revisions:revisionsCount,total:exportsCount+importsCount+revisionsCount}};
  }

  async delete({snapshotId,expectedIndexRevision,confirmed=false}={}) {
    if(!confirmed)throw snapshotError("snapshot_delete_confirmation","Snapshot deletion requires confirmation of its impact preview.");
    const catalog=await readJson(this.exchangeStore.paths.snapshotIndex,{schema_version:1,revision:0,snapshots:[]});
    const prior=(catalog.snapshots||[]).find(value=>value.snapshot_id===snapshotId);
    if(prior?.deleted_at){await fs.rm(this.exchangeStore.paths.snapshot(snapshotId).root,{recursive:true,force:true});return {snapshot_id:snapshotId,deleted:true,already_deleted:true,references:prior.delete_impact||{exports:0,imports:0,revisions:0,total:0}};}
    const impact=await this.deleteImpact(snapshotId);
    if(Number(expectedIndexRevision)!==impact.index_revision)throw snapshotError("snapshot_delete_stale","Snapshot catalog changed after the impact preview.");
    const target=this.exchangeStore.paths.snapshot(snapshotId);
    await withLock(this.exchangeStore.paths.root+".mutation",async()=>{
      const index=await readJson(this.exchangeStore.paths.snapshotIndex,{schema_version:1,revision:0,snapshots:[]});
      if(Number(index.revision||0)!==impact.index_revision)throw snapshotError("snapshot_delete_stale","Snapshot catalog changed after the impact preview.");
      const item=(index.snapshots||[]).find(value=>value.snapshot_id===snapshotId&&!value.deleted_at);
      if(!item)throw snapshotError("snapshot_missing","Snapshot is not available.");
      item.deleted_at=now();
      item.delete_impact=impact.references;
      index.revision=Number(index.revision||0)+1;
      await writeJsonAtomic(this.exchangeStore.paths.snapshotIndex,index);
    });
    await fs.rm(target.root,{recursive:true,force:true});
    return {snapshot_id:snapshotId,deleted:true,references:impact.references};
  }

  async prepare({mode="quick",signal=null,modelId=null,reasoningEffort=null,instructionSet=null,onAttempt=async()=>{},onReview=async()=>{}}={}) {
    if (!["quick","deep"].includes(mode)) throw snapshotError("snapshot_mode","Snapshot mode must be quick or deep.");
    await this.exchangeStore.ensure();
    if (typeof this.projectRootProvider!=="function") throw new Error("Project root provider is unavailable.");
    if (typeof this.assemblyBuilder!=="function") throw new Error("Snapshot assembly model operation is unavailable.");
    if (typeof this.assemblyReviewer!=="function") throw new Error("Snapshot assembly review model operation is unavailable.");
    const projectRoot=path.resolve(await this.projectRootProvider());
    const snapshotId=identifier("snapshot"),assemblyRoot=this.exchangeStore.paths.transaction(`assembly-${snapshotId}`),filesDirectory=this.exchangeStore.paths.compact?"F":"FILES";
    await fs.rm(assemblyRoot,{recursive:true,force:true});await fs.mkdir(assemblyRoot,{recursive:true});
    let validation=null,modelResult=null,reviewValidation=null,reviewResult=null;
    try{
      for(let attempt=1;attempt<=this.maxAssemblyAttempts;attempt+=1){
        if(signal?.aborted)throw snapshotError("operation_cancelled","Snapshot assembly was cancelled.");
        await onAttempt({attempt,maxAttempts:this.maxAssemblyAttempts,mode,issues:validation?.issues||[]});
        try{modelResult=await this.assemblyBuilder({instructionSet,mode,projectRoot,stagingRoot:assemblyRoot,filesDirectory,attempt,validationIssues:validation?.issues||[],modelId,reasoningEffort,signal});}
        catch(error){
          if(signal?.aborted||error.code==="operation_cancelled"||attempt===this.maxAssemblyAttempts)throw error;
          validation={ok:false,issues:[{code:"model_attempt_failed",message:"Предыдущий вызов LLM завершился до окончания сборки. Проверь существующие файлы и заверши работу."}]};
          continue;
        }
        validation=await validateLlmSnapshotAssembly({projectRoot,stagingRoot:assemblyRoot,mode,filesDirectory});
        if(validation.ok)break;
      }
      if(!validation?.ok)throw snapshotError("snapshot_assembly_incomplete","LLM не смогла подготовить корректную сборку проекта после автоматической доработки.",{issues:(validation?.issues||[]).map(item=>item.code)});
      const initialValidation=validation;
      for(let attempt=1;attempt<=this.maxReviewAttempts;attempt+=1){
        if(signal?.aborted)throw snapshotError("operation_cancelled","Snapshot assembly review was cancelled.");
        await onReview({attempt,maxAttempts:this.maxReviewAttempts,mode,issues:reviewValidation?.issues||[]});
        try{
          reviewResult=await this.assemblyReviewer({instructionSet,mode,projectRoot,stagingRoot:assemblyRoot,filesDirectory,attempt,validationIssues:reviewValidation?.issues||[],initialValidation,modelId,reasoningEffort,signal});
        }catch(error){
          if(signal?.aborted||error.code==="operation_cancelled"||attempt===this.maxReviewAttempts)throw error;
          reviewValidation={ok:false,issues:[{code:"review_model_attempt_failed",message:"Предыдущая независимая LLM-проверка прервалась. Заново проверь сборку и заверши исправления."}]};
          continue;
        }
        const remainingGaps=Array.isArray(reviewResult?.remainingGaps)?reviewResult.remainingGaps.filter(Boolean):[];
        if(reviewResult?.status!=="complete"||reviewResult?.verdict!=="pass"||remainingGaps.length){
          reviewValidation={ok:false,issues:[{code:"llm_review_incomplete",message:"LLM не подтвердила полноту снимка после самостоятельной проверки.",details:{status:reviewResult?.status||null,verdict:reviewResult?.verdict||null,remaining_gaps:remainingGaps.slice(0,20)}}]};
          continue;
        }
        reviewValidation=await validateLlmSnapshotAssembly({projectRoot,stagingRoot:assemblyRoot,mode,filesDirectory});
        if(reviewValidation.ok){validation=reviewValidation;break;}
      }
      if(!reviewValidation?.ok)throw snapshotError("snapshot_review_incomplete","LLM не смогла подтвердить и исправить полноту снимка после независимой проверки.",{issues:(reviewValidation?.issues||[]).map(item=>item.code)});
    }catch(error){await fs.rm(assemblyRoot,{recursive:true,force:true}).catch(()=>{});throw error;}
    const {overview,report,entries:selectedEntries,warnings,selection,totals}=validation;
    const overviewBytes=Buffer.from(overview,"utf8");
    if (!overview.trim() || overviewBytes.length>LIMITS.parser.coreMarkdownBytes) throw snapshotError("snapshot_overview_invalid","Snapshot overview is empty or exceeds its parser limit.");
    if (overview.includes(projectRoot)) throw snapshotError("snapshot_overview_identity","Snapshot overview disclosed the connected project path.");
    const reportBytes=Buffer.from(report,"utf8");
    const createdAt=now();
    const files=selectedEntries.map(({path,byte_length,sha256,media_class})=>({path,byte_length,sha256,media_class})).sort((left,right)=>compareCanonicalPaths(left.path,right.path));
    const manifest=validateSnapshotManifest({
      schema:"visual-structure-canvas.project-snapshot",schema_version:"1.0",status:"included",
      snapshot_id:snapshotId,mode,created_at:createdAt,policy_version:"1",
      inventory_fingerprint:validation.inventory_fingerprint,overview_sha256:sha256Bytes(overviewBytes),
      file_count:files.length,total_bytes:files.reduce((sum,item)=>sum+item.byte_length,0),files
    });
    const review={status:reviewResult.status,verdict:reviewResult.verdict,summary:reviewResult.summary,changes:reviewResult.changes||null,remaining_gaps:reviewResult.remainingGaps||[],model:reviewResult.model||reviewResult.modelId||null,reasoning_effort:reviewResult.reasoningEffort||null,usage:reviewResult.usage||null,attempts:reviewResult.attempt||null};
    const reviewedSelection={...selection,review};
    const prepared={snapshot_id:snapshotId,projectRoot,assemblyRoot,manifest,overview,overviewBytes,report,baseReport:report,reportBytes,selectedEntries,warnings,exclusions:[],manualExcluded:new Map(),manualAdded:new Set(),selection:reviewedSelection,review,secret_summary:{high_confidence:0,heuristic:0,path_based:0},model:modelResult?.model||modelResult?.modelId||review.model||null,usage:modelResult?.usage||null,attempts:modelResult?.attempt||null,totals,created_at:createdAt};
    this.pending.set(snapshotId,prepared);
    return this.publicPrepared(prepared);
  }

  async commit(options={}){return withLock(this.exchangeStore.paths.transaction(options.snapshotId)+".commit",()=>this.commitLocked(options));}

  async commitLocked({snapshotId,signal=null,beforePublish=async()=>{}}={}) {
    const prepared=this.pending.get(String(snapshotId));
    if(!prepared){try{const saved=await this.read(snapshotId);return {manifest:saved.manifest,overview:saved.overview,status:"SUCCEEDED",idempotent_replay:true};}catch(_){throw snapshotError("snapshot_preview_stale","Snapshot preview is no longer available; prepare it again.");}}
    const {manifest,overview,overviewBytes,report,reportBytes,selectedEntries,warnings,exclusions,selection,review,secret_summary,model,assemblyRoot}=prepared;
    const target=this.exchangeStore.paths.snapshot(snapshotId);
    const tx=this.exchangeStore.paths.transaction(snapshotId);
    let published=false,retired=[];
    await this.diskSpaceChecker(this.exchangeStore.paths.transactions,manifest.total_bytes+overviewBytes.length+reportBytes.length);
    await fs.rm(tx,{recursive:true,force:true});
    const filesDirectory=this.exchangeStore.paths.compact?"F":"FILES";
    await fs.mkdir(path.join(tx,filesDirectory),{recursive:true});
    try {
      for (const entry of selectedEntries) await copyVerified(entry,path.join(tx,filesDirectory,...entry.path.split("/")),signal);
      await writeAtomic(path.join(tx,"PROJECT_OVERVIEW.md"),overviewBytes);
      await writeAtomic(path.join(tx,"SELECTION_REPORT.md"),reportBytes);
      await writeAtomic(path.join(tx,"SNAPSHOT.json"),canonicalJsonBytes(manifest));
      if(signal?.aborted)throw snapshotError("operation_cancelled","Snapshot was cancelled before publication.");
      await beforePublish({snapshot_id:snapshotId,manifest});
      if(signal?.aborted)throw snapshotError("operation_cancelled","Snapshot was cancelled before publication.");
      await withLock(this.exchangeStore.paths.root+".mutation",async()=>{
        await fs.rename(tx,target.root);
        published=true;
        const index=await readJson(this.exchangeStore.paths.snapshotIndex,{schema_version:1,revision:0,snapshots:[]});
        index.snapshots.unshift({snapshot_id:snapshotId,mode:manifest.mode,created_at:manifest.created_at,file_count:manifest.file_count,total_bytes:manifest.total_bytes,inventory_fingerprint:manifest.inventory_fingerprint,warnings,selection_summary:selection?.summary||null,review_summary:review?.summary||null,model:model||null,secret_summary,deleted_at:null});
        const live=index.snapshots.filter(item=>item.mode===manifest.mode&&!item.deleted_at);
        for(const item of live.slice(2)){item.deleted_at=now();item.replaced_by=snapshotId;retired.push(item.snapshot_id);}
        index.revision=Number(index.revision||0)+1;
        await writeJsonAtomic(this.exchangeStore.paths.snapshotIndex,index);
      });
      await fs.rm(assemblyRoot,{recursive:true,force:true}).catch(()=>{});
      for(const retiredId of retired)await fs.rm(this.exchangeStore.paths.snapshot(retiredId).root,{recursive:true,force:true}).catch(()=>{});
      this.pending.delete(String(snapshotId));
      return {manifest,overview,report,warnings,exclusions,selection,review,secret_summary,model,status:"SUCCEEDED"};
    } catch (error) {
      if(published){const index=await readJson(this.exchangeStore.paths.snapshotIndex,{schema_version:1,snapshots:[]});if((index.snapshots||[]).some(item=>item.snapshot_id===snapshotId&&!item.deleted_at)){await fs.rm(assemblyRoot,{recursive:true,force:true}).catch(()=>{});this.pending.delete(String(snapshotId));return {manifest,overview,report,warnings,exclusions,selection,review,secret_summary,model,status:"SUCCEEDED",recovered_after_publish_error:true};}await fs.rm(target.root,{recursive:true,force:true}).catch(()=>{});}
      await fs.rm(tx,{recursive:true,force:true}).catch(()=>{});
      await fs.rm(assemblyRoot,{recursive:true,force:true}).catch(()=>{});
      throw error;
    }
  }

  async create(options={}) {
    const preview=await this.prepare(options);
    return this.commit({snapshotId:preview.snapshot_id,signal:options.signal||null});
  }

  async discard(snapshotId) { const prepared=this.pending.get(String(snapshotId));this.pending.delete(String(snapshotId));if(prepared?.assemblyRoot)await fs.rm(prepared.assemblyRoot,{recursive:true,force:true}).catch(()=>{});return Boolean(prepared); }

  async read(snapshotId) {
    const target=this.exchangeStore.paths.snapshot(snapshotId);
    const manifest=validateSnapshotManifest(await readJson(target.manifest,null));
    const overview=await fs.readFile(target.overview,"utf8");
    const report=await fs.readFile(target.report,"utf8").catch(error=>error.code==="ENOENT"?"# Отчёт отбора\n\nОтчёт недоступен для снимка предыдущей версии.\n":Promise.reject(error));
    if (sha256Bytes(Buffer.from(overview,"utf8"))!==manifest.overview_sha256) throw snapshotError("snapshot_corrupt","Snapshot overview hash is invalid.");
    const entries=[];
    for (const file of manifest.files) {
      const filePath=path.join(target.files,...file.path.split("/"));
      const stat=await fs.lstat(filePath);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size!==file.byte_length) throw snapshotError("snapshot_corrupt","Snapshot file metadata is invalid.");
      const digest=crypto.createHash("sha256");for await(const chunk of require("fs").createReadStream(filePath))digest.update(chunk);if(digest.digest("hex")!==file.sha256)throw snapshotError("snapshot_corrupt","Snapshot file hash is invalid.");
      entries.push({...file,filePath});
    }
    return {manifest,overview,report,entries};
  }
}

module.exports={ProjectSnapshotService,copyVerified};
