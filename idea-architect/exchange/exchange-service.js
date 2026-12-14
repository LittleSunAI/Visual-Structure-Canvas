"use strict";

const fs = require("fs/promises");
const fsSync = require("fs");
const path = require("path");
const crypto = require("crypto");
const {ExchangeStore, identifier} = require("./exchange-store");
const {buildPackagePlan} = require("./package-mapper");
const {sha256Bytes, canonicalJsonBytes,PATHS} = require("./package-format");
const {writeDestinationArchive} = require("./destination-transaction");
const {recoverDestinationTransaction} = require("./destination-transaction");
const {captureTargetState,sameTargetState} = require("./destination-transaction");
const {captureSubject} = require("../service");
const {SUBJECT_TYPE} = require("../constants");
const {ImportValidator} = require("./import-validator");
const {LIMITS} = require("./limits");
const {ImportCommitService} = require("./import-commit-service");
const {ProjectSnapshotService} = require("./project-snapshot-service");
const {MergeService,exactCandidate}=require("./merge-service");
const {writeJsonAtomic,writeAtomic,readJson}=require("../atomic-store");
const {ensureDiskSpace}=require("./disk-space");

function exportSource(value = {}) {
  if (value.kind === "workspace" && value.workspace_id) return {kind: "workspace", workspace_id: String(value.workspace_id)};
  return {kind: "blank", workspace_id: null};
}

function safeArchiveName(value) {
  return String(value||"idea-package").normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f]/gu,"-").replace(/[. ]+$/u,"").slice(0,96)||"idea-package";
}

function foundationText(snapshot) {
  const subject = snapshot?.subject || {};
  const capsule = snapshot?.capsules?.[0] || {};
  const details = Array.isArray(capsule.details) ? capsule.details.map(item => String(item).trim()).filter(Boolean).slice(0, 50) : [];
  const lines = [
    "# Основание идеи", "",
    "## Выбранная капсула", "",
    String(subject.title || subject.id || "Без названия"), "",
    "## Исходное намерение", "",
    String(subject.description || capsule.explanation || "Намерение уточняется в диалоге.").trim() || "Намерение уточняется в диалоге."
  ];
  if (details.length) lines.push("", "## Детали", "", ...details.map(item => "- " + item));
  lines.push("");
  return lines.join("\n");
}

function planHash(plan) {
  const entries = plan.entries.map(entry => ({
    path: entry.path,
    directory: Boolean(entry.directory),
    read_only: Boolean(entry.readOnly),
    byte_length: entry.bytes?.length || entry.size || 0,
    sha256: entry.bytes ? sha256Bytes(entry.bytes) : (entry.sha256 || null)
  }));
  return sha256Bytes(canonicalJsonBytes(entries));
}

function inside(root,candidate){const relative=path.relative(path.resolve(root),path.resolve(candidate));return relative===""||(!relative.startsWith("..")&&!path.isAbsolute(relative));}
function safeMaterialName(value,index){const base=path.basename(String(value||`material-${index}`)).normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f]/gu,"_").replace(/[. ]+$/u,"").slice(0,160)||`material-${index}`;return `${String(index).padStart(2,"0")}-${base}`;}
async function verifiedFileEntry(root,file,{size=null,sha256=null}={}){const target=path.resolve(file);if(!inside(root,target))throw Object.assign(new Error("Workspace exchange source escapes its workspace."),{code:"exchange_source_escape"});const stat=await fs.lstat(target);if(!stat.isFile()||stat.isSymbolicLink())throw Object.assign(new Error("Workspace exchange source is not a regular file."),{code:"exchange_source_type"});if(size!=null&&Number(size)!==stat.size)throw Object.assign(new Error("Workspace exchange source changed."),{code:"exchange_source_changed"});return {filePath:target,size:stat.size,sha256:sha256?String(sha256).replace(/^sha256:/u,""):null};}

async function copySelectedArchive(source,destination) {
  const flags=fsSync.constants.O_RDONLY | (fsSync.constants.O_NOFOLLOW || 0);
  const input=await fs.open(source,flags);
  let output=null;
  try {
    const before=await input.stat({bigint:true});
    if (!before.isFile() || before.isSymbolicLink() || before.size>BigInt(LIMITS.archive.hardBytes)) throw Object.assign(new Error("Выбранный ZIP должен быть обычным файлом не больше 512 МиБ."),{code:"archive_source_type"});
    output=await fs.open(destination,"wx");
    const hash=crypto.createHash("sha256");
    let bytes=0;
    for await (const chunk of input.createReadStream({autoClose:false})) {
      bytes+=chunk.length;
      if (bytes>LIMITS.archive.hardBytes || BigInt(bytes)>before.size) throw Object.assign(new Error("Выбранный ZIP изменился во время копирования."),{code:"import_source_changed"});
      hash.update(chunk);
      await output.write(chunk);
    }
    const after=await input.stat({bigint:true});
    if (BigInt(bytes)!==before.size || before.dev!==after.dev || before.ino!==after.ino || before.size!==after.size || before.mtimeNs!==after.mtimeNs) throw Object.assign(new Error("Выбранный ZIP изменился во время копирования."),{code:"import_source_changed"});
    return {byte_length:bytes,sha256:hash.digest("hex")};
  } finally {
    await output?.close().catch(()=>{});
    await input.close().catch(()=>{});
  }
}

class ExchangeService {
  constructor({workflowStore, projectContextService, ideaArchitectService, chooseExportDestination, automaticExportDestination, chooseSnapshotAdditions, chooseImportArchive, copyExportFileToClipboard, revealExportFileInFolder, snapshotAssemblyBuilder,snapshotAssemblyReviewer,snapshotOverviewBuilder,mergeBuilder,mergeContextLimitProvider,getInstructionLocale=()=>"ru"} = {}) {
    Object.assign(this, {workflowStore, projectContextService, ideaArchitectService, chooseExportDestination, automaticExportDestination, chooseSnapshotAdditions, chooseImportArchive, copyExportFileToClipboard, revealExportFileInFolder, snapshotAssemblyBuilder:snapshotAssemblyBuilder||snapshotOverviewBuilder,snapshotAssemblyReviewer,mergeBuilder,mergeContextLimitProvider,getInstructionLocale});
    this.stores = new Map();
    this.controllers = new Map();
    this.recoveredProjects = new Set();
    this.snapshotServices = new Map();
    this.sessionOperationIds = new Set();
  }

  snapshotService(projectRoot = this.projectRoot()) {
    const key=path.resolve(projectRoot).toLowerCase();
    if(!this.snapshotServices.has(key))this.snapshotServices.set(key,new ProjectSnapshotService({
      exchangeStore:this.store(projectRoot),
      projectRootProvider:async()=>projectRoot,
      assemblyBuilder:this.snapshotAssemblyBuilder,
      assemblyReviewer:this.snapshotAssemblyReviewer
    }));
    return this.snapshotServices.get(key);
  }

  projectRoot() {
    const root = this.projectContextService?.getContext?.().currentProjectDirectory || null;
    if (!root) throw new Error("Сначала откройте проект.");
    return root;
  }

  store(projectRoot = this.projectRoot()) {
    const key = path.resolve(projectRoot).toLowerCase();
    if (!this.stores.has(key)) {
      const paths = this.workflowStore.paths(projectRoot);
      this.stores.set(key, new ExchangeStore({projectStore: paths.store}));
    }
    return this.stores.get(key);
  }

  async selectedCapsule(capsuleId) {
    if (!capsuleId) throw new Error("Сначала выберите капсулу.");
    return captureSubject(await this.ideaArchitectService.canvas(), SUBJECT_TYPE.CAPSULE, capsuleId);
  }

  async sourceOptions(capsuleId) {
    if (!capsuleId) return [{kind: "blank", workspace_id: null, title: "Чистая заготовка", disabled: true}];
    const ideaStore = this.ideaArchitectService.store();
    const index = await ideaStore.readIndex();
    const workspaces = await ideaStore.listWorkspaces({subjectType: SUBJECT_TYPE.CAPSULE, subjectId: capsuleId});
    const options = [{kind: "blank", workspace_id: null, title: "Чистая заготовка", stage: null, updated_at: null, active: false}];
    for (const item of workspaces) {
      options.push({
        kind: "workspace",
        workspace_id: item.idea_workspace_id,
        title: item.title,
        stage: item.current_stage,
        updated_at: item.updated_at,
        active: item.idea_workspace_id === index.last_opened_workspace_id
      });
    }
    return options;
  }

  async getState({capsuleId = null} = {}) {
    await this.recoverProject();
    const sources = await this.sourceOptions(capsuleId);
    const capsule = capsuleId ? await this.selectedCapsule(capsuleId) : null;
    const [snapshots,exports,exportOperation,importOperation,snapshotOperation] = await Promise.all([
      this.snapshotService().list(),
      capsuleId ? this.store().listExportReceipts({capsuleId,limit:30}) : [],
      this.store().latestOperation({capsuleId,kind:"EXPORT"}),
      this.store().latestOperation({capsuleId,kind:"IMPORT"}),
      this.store().latestOperation({kind:"SNAPSHOT"})
    ]);
    const operations={export:exportOperation,import:importOperation,snapshot:snapshotOperation};
    const operation=[exportOperation,importOperation,snapshotOperation].filter(Boolean).sort((left,right)=>String(right.updated_at).localeCompare(String(left.updated_at)))[0]||null;
    return {
      capsule_id: capsuleId || null,
      capsule: capsule ? {id:String(capsuleId),title:String(capsule.subject?.title||capsuleId)} : null,
      disabled_reason: capsuleId ? null : "Сначала выберите капсулу",
      sources,
      operation,
      operations,
      snapshots,
      exports
    };
  }

  async listSnapshots() { return this.snapshotService().list(); }

  async createSnapshot({mode="quick"}={}) {
    return this.prepareSnapshot({mode});
  }

  async prepareSnapshot({mode="quick",operationId=null,modelId=null,reasoningEffort=null,capsuleId=null}={}, {instructionSet:inheritedInstructionSet=undefined}={}) {
    const store=this.store();
    if(capsuleId)await this.selectedCapsule(capsuleId);
    const parts=require('./instruction-parts'),existing=operationId?await store.getOperation(operationId):null;
    const instructionSet=existing?(existing.input.instruction_set??null):inheritedInstructionSet!==undefined?inheritedInstructionSet:parts.capture(this.getInstructionLocale());
    parts.render(instructionSet);
    const created=await store.createOperation({operationId:operationId||identifier("op"),kind:"SNAPSHOT",input:{mode,model_id:modelId||null,reasoning_effort:reasoningEffort||null,...(capsuleId?{capsule_id:String(capsuleId)}:{}),...(instructionSet?{instruction_set:instructionSet}:{})}});
    this.sessionOperationIds.add(created.operation_id);
    if(created.status==="AWAITING_CONFIRMATION"||created.status==="SUCCEEDED")return created;
    if((await store.transitionIfNotCancelled(created.operation_id,"PREPARING",{step:"snapshot_inventory"})).status==="CANCELLED")return store.getOperation(created.operation_id);
    const controller=new AbortController();this.controllers.set(created.operation_id,controller);
    try{
      if((await store.transitionIfNotCancelled(created.operation_id,"RUNNING",{step:mode==="deep"?"snapshot_llm_deep":"snapshot_llm_quick",progress:{files:0,bytes:0,message:mode==="deep"?"LLM подробно анализирует и собирает проект":"LLM поверхностно изучает и быстро собирает проект"}})).status==="CANCELLED")return store.getOperation(created.operation_id);
      const preview=await this.snapshotService().prepare({mode,modelId,reasoningEffort,instructionSet,signal:controller.signal,onAttempt:async({attempt,maxAttempts,issues})=>{
        if(attempt<=1)return;
        await store.transitionIfNotCancelled(created.operation_id,"RUNNING",{step:"snapshot_llm_repair",progress:{files:0,bytes:0,message:`LLM дорабатывает сборку: попытка ${attempt} из ${maxAttempts}, замечаний ${issues.length}`}});
      },onReview:async({attempt,maxAttempts,issues})=>{
        await store.transitionIfNotCancelled(created.operation_id,"RUNNING",{step:attempt===1?"snapshot_llm_review":"snapshot_llm_review_repair",progress:{files:0,bytes:0,message:attempt===1?"Новый вызов LLM независимо проверяет полноту и сам исправляет снимок":`LLM исправляет результат независимой проверки: попытка ${attempt} из ${maxAttempts}, замечаний ${issues.length}`}});
      }});if(controller.signal.aborted||(await store.getOperation(created.operation_id,{includePrivate:true})).cancel_requested){await this.snapshotService().discard(preview.snapshot_id);throw Object.assign(new Error("Snapshot was cancelled."),{code:"operation_cancelled"});}
      const ready=await store.transitionIfNotCancelled(created.operation_id,"AWAITING_CONFIRMATION",{step:"snapshot_preview",preview,private:{snapshot_id:preview.snapshot_id}});if(ready.status==="CANCELLED")await this.snapshotService().discard(preview.snapshot_id);return ready;
    }catch(error){
      const cancelled=controller.signal.aborted||error.code==="operation_cancelled";await store.transition(created.operation_id,cancelled?"CANCELLED":"FAILED",{step:cancelled?"cancelled":"snapshot_failed",safe_error:cancelled?null:{code:error.code||"snapshot_failed",message:error.message},result:cancelled?{message:"Изменения не применены"}:null}).catch(()=>{});if(!cancelled)throw error;return store.getOperation(created.operation_id);
    }finally{this.controllers.delete(created.operation_id);}
  }
  async commitSnapshot({operationId}={}) {
    const store=this.store();
    const operation=await store.getOperation(operationId,{includePrivate:true});
    if(operation?.kind==="SNAPSHOT"&&operation.status==="SUCCEEDED")return store.getOperation(operationId);
    if(!operation||operation.kind!=="SNAPSHOT"||operation.status!=="AWAITING_CONFIRMATION")throw new Error("Snapshot preview is not ready for confirmation.");
    const controller=new AbortController();this.controllers.set(operationId,controller);
    try{
      if((await store.transitionIfNotCancelled(operationId,"RUNNING",{step:"snapshot_copy",progress:{files:0,bytes:0,message:"Проверка и копирование файлов"}})).status==="CANCELLED")return store.getOperation(operationId);
      const result=await this.snapshotService().commit({snapshotId:operation.private.snapshot_id,signal:controller.signal,beforePublish:async()=>{
        if(controller.signal.aborted||(await store.getOperation(operationId,{includePrivate:true})).cancel_requested)throw Object.assign(new Error("Snapshot was cancelled."),{code:"operation_cancelled"});
        await store.transition(operationId,"COMMITTING",{step:"snapshot_publish"});
      }});
      return store.transition(operationId,"SUCCEEDED",{step:"completed",result:{snapshot_id:result.manifest.snapshot_id,manifest:result.manifest,warnings:result.warnings,exclusions:result.exclusions}});
    }catch(error){
      const current=await store.getOperation(operationId),cancelled=(controller.signal.aborted||error.code==="operation_cancelled")&&current?.status!=="COMMITTING";
      await store.transition(operationId,cancelled?"CANCELLED":"FAILED",{step:cancelled?"cancelled":"snapshot_failed",safe_error:cancelled?null:{code:error.code||"snapshot_failed",message:error.message},result:cancelled?{message:"Изменения не применены"}:null}).catch(()=>{});
      if(!cancelled)throw error;return store.getOperation(operationId);
    }finally{this.controllers.delete(operationId);}
  }
  async snapshotFreshness({snapshotId}={}) { return this.snapshotService().freshness(snapshotId); }
  async snapshotDeleteImpact({snapshotId}={}) { return this.snapshotService().deleteImpact(snapshotId); }
  async deleteSnapshot(payload={}) { return this.snapshotService().delete(payload); }

  async snapshotPreviewOperation(operationId) {
    const operation=await this.store().getOperation(operationId,{includePrivate:true});
    if(!operation||operation.kind!=="SNAPSHOT"||operation.status!=="AWAITING_CONFIRMATION"||!operation.private?.snapshot_id)throw new Error("Snapshot preview is not ready for editing.");
    return operation;
  }

  async excludeSnapshotFile({operationId,filePath}={}) {
    const operation=await this.snapshotPreviewOperation(operationId),preview=await this.snapshotService().excludeFile(operation.private.snapshot_id,filePath);
    return this.store().mutateOperation(operationId,current=>({...current,preview}));
  }

  async restoreSnapshotFile({operationId,filePath}={}) {
    const operation=await this.snapshotPreviewOperation(operationId),preview=await this.snapshotService().restoreFile(operation.private.snapshot_id,filePath);
    return this.store().mutateOperation(operationId,current=>({...current,preview}));
  }

  async addSnapshotFiles({operationId,kind="files"}={}) {
    const operation=await this.snapshotPreviewOperation(operationId);
    if(typeof this.chooseSnapshotAdditions!=="function")throw new Error("Выбор дополнительных файлов недоступен.");
    const selected=await this.chooseSnapshotAdditions({kind:kind==="folder"?"folder":"files",projectRoot:this.projectRoot()});
    if(!Array.isArray(selected)||!selected.length)return this.store().getOperation(operationId);
    const preview=await this.snapshotService().addPaths(operation.private.snapshot_id,selected);
    return this.store().mutateOperation(operationId,current=>({...current,preview}));
  }

  async recoverProject() {
    const key = path.resolve(this.projectRoot()).toLowerCase();
    if (this.recoveredProjects.has(key)) return;
    this.recoveredProjects.add(key);
    const store = this.store();
    for (const operation of await store.listOperations({includePrivate:true})) {
      if (!["RUNNING","COMMITTING","RECOVERING"].includes(operation.status) && !(operation.kind==="SNAPSHOT"&&operation.status==="AWAITING_CONFIRMATION"&&!this.sessionOperationIds.has(operation.operation_id))) continue;
      try {
        await store.transition(operation.operation_id, "RECOVERING", {step:"startup_recovery"});
        if(operation.kind==="SNAPSHOT"){
          const snapshotId=operation.private?.snapshot_id,indexed=(await this.snapshotService().list()).some(item=>item.snapshot_id===snapshotId);
          if(indexed){const saved=await this.snapshotService().read(snapshotId);await store.transition(operation.operation_id,"SUCCEEDED",{step:"recovered_completed",result:{snapshot_id:snapshotId,manifest:saved.manifest,recovered:true}});}
          else{if(snapshotId)await fs.rm(store.paths.snapshot(snapshotId).root,{recursive:true,force:true}).catch(()=>{});await fs.rm(store.paths.transaction(snapshotId||operation.operation_id),{recursive:true,force:true}).catch(()=>{});await store.transition(operation.operation_id,"FAILED",{step:"recovery_failed",safe_error:{code:"interrupted_snapshot",message:"Прерванный снимок не был опубликован; временные данные удалены."}});}
          continue;
        }
        if(operation.kind==="MERGE_UNDO"){
          const recovered=await new MergeService({ideaStore:this.ideaArchitectService.store(),exchangeStore:store}).recover({operationId:operation.operation_id,workspaceId:operation.input.workspace_id});await fs.rm(store.paths.transaction(operation.operation_id),{recursive:true,force:true}).catch(()=>{});if(recovered?.recovered==="committed")await store.transition(operation.operation_id,"SUCCEEDED",{step:"recovered_completed",result:{workspace_id:recovered.workspace_id,mode:"compensating_revision",recovered:true}});else await store.transition(operation.operation_id,"FAILED",{step:"recovered_predecessor",safe_error:{code:"interrupted_undo",message:"Прерванная отмена безопасно возвращена к предыдущей ревизии."}});continue;
        }
        if (operation.kind === "IMPORT") {
          if(operation.private?.merge_workspace_id){
            const merge=new MergeService({ideaStore:this.ideaArchitectService.store(),exchangeStore:store,modelBuilder:this.mergeBuilder});const recovered=await merge.recover({operationId:operation.operation_id,workspaceId:operation.private.merge_workspace_id});
            await fs.rm(store.paths.transaction(operation.operation_id),{recursive:true,force:true}).catch(()=>{});
            if(recovered?.recovered==="committed")await store.transition(operation.operation_id,"SUCCEEDED",{step:"recovered_completed",result:{workspace_id:recovered.workspace_id,mode:"ai_merge",recovered:true}});
            else await store.transition(operation.operation_id,"FAILED",{step:"recovered_predecessor",safe_error:{code:"interrupted_merge",message:"Прерванное AI-внедрение безопасно возвращено к предыдущей ревизии."}});
            continue;
          }
          const commitService=new ImportCommitService({ideaStore:this.ideaArchitectService.store(),exchangeStore:store});
          const workspace=await commitService.recover({...operation,status:"RECOVERING"});
          if (workspace) {
            await fs.rm(store.paths.transaction(operation.operation_id),{recursive:true,force:true}).catch(()=>{});
            await store.transition(operation.operation_id,"SUCCEEDED",{step:"recovered_completed",result:{workspace_id:workspace.metadata.workspace_id,import_id:workspace.metadata.exchange_origin?.import_id,stage:workspace.metadata.current_stage,recovered:true}});
          } else {
            await fs.rm(store.paths.transaction(operation.operation_id),{recursive:true,force:true}).catch(()=>{});
            await store.transition(operation.operation_id,"FAILED",{step:"recovery_failed",safe_error:{code:"interrupted_operation",message:"Прерванный импорт не был опубликован; временные данные удалены."}});
          }
          continue;
        }
        if (!operation.private?.destination_path) {
          await store.transition(operation.operation_id, "FAILED", {step:"recovery_failed",safe_error:{code:"interrupted_operation",message:"Операция была прервана перезапуском; временный результат не опубликован."}});
          continue;
        }
        const line = await store.line(operation.input.package_line_id);
        let published = line?.published?.[String(operation.input.generation)];
        if(!published&&operation.private?.recovery_receipt&&operation.private?.final_hash){const targetState=await captureTargetState(operation.private.destination_path).catch(()=>null);if(targetState?.kind==="file"&&targetState.sha256===operation.private.final_hash){const receipt={...operation.private.recovery_receipt,completed_at:new Date().toISOString()};await store.writeExportReceipt(receipt);await store.writeExportLocator({export_id:receipt.export_id,destination_path:operation.private.destination_path,archive_sha256:receipt.archive_sha256});await store.publishGeneration({lineId:operation.input.package_line_id,generation:operation.input.generation,operationId:operation.operation_id,receipt});published={operation_id:operation.operation_id,export_id:receipt.export_id,archive_sha256:receipt.archive_sha256};}}
        const recovered = await recoverDestinationTransaction(operation.private, {
          ledgerHasHash:async hash => published?.operation_id === operation.operation_id && published?.archive_sha256 === hash
        });
        if (recovered.outcome === "committed") {
          await store.transition(operation.operation_id, "SUCCEEDED", {
            step:"recovered_completed",
            result:{
              export_id:published?.export_id || null,
              destination_basename:path.basename(operation.private.destination_path),
              archive_sha256:operation.private.final_hash,
              recovered:true
            }
          });
        } else {
          await store.releaseGeneration({lineId:operation.input.package_line_id,generation:operation.input.generation,operationId:operation.operation_id});
          await store.transition(operation.operation_id, "FAILED", {step:"recovered_predecessor",safe_error:{code:"interrupted_operation",message:"Прерванная публикация безопасно возвращена к предыдущему состоянию."}});
        }
      } catch (error) {
        const current = await store.getOperation(operation.operation_id);
        if (current && !["SUCCEEDED","FAILED","CANCELLED"].includes(current.status)) {
          await store.transition(operation.operation_id, "FAILED", {step:"recovery_failed",safe_error:{code:error.code || "recovery_failed",message:"Не удалось завершить восстановление публикации ZIP."}}).catch(()=>{});
        }
      }
    }
  }

  async startExportDraft(payload = {}) {
    const store = this.store();
    const operationId = payload.operationId || identifier("op");
    const selectedSource = exportSource(payload.source);
    const replay = await store.getOperation(operationId);
    if(replay){const same=replay.kind==="EXPORT"&&String(replay.input?.capsule_id)===String(payload.capsuleId)&&String(replay.input?.source?.kind)===String(selectedSource.kind)&&String(replay.input?.source?.workspace_id||"")===String(selectedSource.workspace_id||"")&&String(replay.input?.implementation_context?.snapshot_id||"")===String(payload.snapshotId||"");if(!same)throw Object.assign(new Error("Operation id was already used with different input."),{code:"operation_input_conflict"});return replay;}
    const capsule = await this.selectedCapsule(payload.capsuleId);
    let source = {kind: "blank", workspace_id: null, workspace_revision: null};
    let lineId = null;
    if (selectedSource.kind === "workspace") {
      const workspace = await this.ideaArchitectService.store().getWorkspace(selectedSource.workspace_id);
      if (String(workspace.metadata.subject.id) !== String(payload.capsuleId)) throw new Error("Выбранная проработка относится к другой капсуле.");
      source = {kind: "workspace", workspace_id: selectedSource.workspace_id, workspace_revision: "rev-" + Number(workspace.metadata.idea_revision || 0)};
      lineId = workspace.metadata.exchange_origin?.package_line_id || null;
    }
    let line=lineId?await store.line(lineId):null;
    if(!line){line=await store.findOrCreateLineForSource({capsuleId:payload.capsuleId,source});lineId=line.line_id;}
    let implementationContext={kind:"off",snapshot_id:null};
    if (payload.snapshotId) {
      const selected=await this.snapshotService().read(payload.snapshotId);
      implementationContext={kind:"snapshot",snapshot_id:selected.manifest.snapshot_id};
    }
    return store.createOperation({
      operationId,
      kind: "EXPORT",
      input: {
        capsule_id: String(payload.capsuleId),
        capsule_title: String(capsule.subject.title || payload.capsuleId),
        source,
        package_line_id: lineId,
        generation: line.next_generation,
        implementation_context: implementationContext
      }
    });
  }

  async packageInputs(operation) {
    const capsule = await this.selectedCapsule(operation.input.capsule_id);
    const documents = {};
    const extras=[];
    const materials=[];
    let revision = null;
    if (operation.input.source.kind === "workspace") {
      const workspaceId = operation.input.source.workspace_id;
      const workspace = await this.ideaArchitectService.store().getWorkspace(workspaceId);
      if (String(workspace.metadata.subject.id) !== String(operation.input.capsule_id)) throw new Error("Выбранная проработка больше не принадлежит этой капсуле.");
      revision = Number(workspace.metadata.idea_revision || 0);
      if ("rev-" + revision !== operation.input.source.workspace_revision) {
        const error = new Error("Проработка изменилась после выбора источника.");
        error.code = "source_revision_changed";
        throw error;
      }
      const all = await this.ideaArchitectService.store().listDocuments(workspaceId);
      const allowed = new Map(all.filter(item => item.scope === "idea").map(item => [item.relativePath, item.content]));
      documents.understanding = allowed.get("IDEA.md");
      documents.ideas = allowed.get("DECISIONS.md");
      documents.notes = allowed.get("NOTES.md");
      documents.finalIdea = allowed.get("IDEA.md");
      documents.humanBrief = allowed.get("IDEA.md");
      const workspacePaths=this.ideaArchitectService.store().paths.workspace(workspaceId);
      const exportedPaths=new Set();
      for(const item of all.filter(value=>value.scope==="idea"&&value.relativePath.startsWith("branches/")&&/\.md$/iu.test(value.relativePath))){const relative=item.relativePath.slice("branches/".length);const packagePath=PATHS.branches+"/"+relative;extras.push({path:packagePath,bytes:Buffer.from(item.content,"utf8")});exportedPaths.add(packagePath.normalize("NFC").toLocaleLowerCase("en-US"));}
      const importId=workspace.metadata.exchange_origin?.import_id;
      if(importId){const sourceRoot=path.join(workspacePaths.source,"exchange",String(importId)),manifest=await readJson(path.join(sourceRoot,"IMPORT_MANIFEST.json"),null);for(const entry of manifest?.accepted||[]){if(!["phase_extra_text","phase_attachment"].includes(entry.classification))continue;const key=String(entry.path).normalize("NFC").toLocaleLowerCase("en-US");if(exportedPaths.has(key))continue;const phase=entry.path.startsWith(PATHS.phase1+"/")?"phase-1":"phase-2",relative=entry.path.slice((phase==="phase-1"?PATHS.phase1:PATHS.phase2).length+1),file=path.join(sourceRoot,phase,...relative.split("/"));extras.push({path:entry.path,...await verifiedFileEntry(workspacePaths.root,file,{size:entry.byte_length,sha256:entry.sha256})});exportedPaths.add(key);}}
      const foundationIds=new Set(workspace.foundation?.material_ids||[]),foundationMaterials=(workspace.materialsManifest?.materials||[]).filter(item=>item.role==="FOUNDATION"&&foundationIds.has(item.id));
      if(foundationMaterials.length>LIMITS.attachments.count)throw Object.assign(new Error("Foundation materials exceed the exchange contract."),{code:"material_count_limit"});let materialBytes=0;
      for(const [index,item] of foundationMaterials.entries()){if(!item.path)throw Object.assign(new Error("A foundation material has no durable copy."),{code:"material_unavailable"});const file=path.join(workspacePaths.root,...String(item.path).replace(/\\/g,"/").split("/")),verified=await verifiedFileEntry(workspacePaths.root,file,{size:item.size,sha256:item.snapshot_hash});if(verified.size>LIMITS.attachments.entryBytes||(materialBytes+=verified.size)>LIMITS.attachments.cumulativeBytes)throw Object.assign(new Error("Foundation materials exceed the exchange size contract."),{code:"material_size_limit"});materials.push({relativePath:safeMaterialName(item.name,index+1),...verified});}
    }
    return {capsule, documents, extras, materials, revision};
  }

  async buildPlan(operation, fixed = {}) {
    const inputs = await this.packageInputs(operation);
    const program=operation.input.implementation_context?.kind==="snapshot"
      ? await this.snapshotService().read(operation.input.implementation_context.snapshot_id)
      : null;
    return buildPackagePlan({
      capsuleId: operation.input.capsule_id,
      capsuleTitle: operation.input.capsule_title,
      foundation: foundationText(inputs.capsule),
      source: operation.input.source,
      lineId: operation.input.package_line_id,
      generation: operation.input.generation,
      originToken: fixed.origin_token,
      createdAt: fixed.created_at,
      documents: inputs.documents,
      extras:inputs.extras,
      materials:inputs.materials,
      program
    });
  }

  async prepareExportPreview(payload = {}) {
    const store = this.store();
    let operation = await store.getOperation(payload.operationId, {includePrivate: true});
    if (!operation || operation.kind !== "EXPORT") throw new Error("Export operation not found.");
    if (operation.status === "AWAITING_CONFIRMATION") return store.getOperation(payload.operationId);
    if((await store.transitionIfNotCancelled(payload.operationId, "PREPARING", {step: "package_preview"})).status==="CANCELLED")return store.getOperation(payload.operationId);
    const fixed = {origin_token: operation.private?.origin_token || require("./package-format").createOriginToken(), created_at: operation.private?.created_at || new Date().toISOString()};
    try {
      const plan = await this.buildPlan(operation, fixed);
      const preview = {
        source: operation.input.source,
        package_line_id: operation.input.package_line_id,
        generation: operation.input.generation,
        program_status: plan.program_status,
        snapshot_id:plan.snapshot_id,
        files: plan.entries.slice(0, 200).map(entry => ({path: entry.path, byte_length: entry.bytes?.length || entry.size || 0, read_only: Boolean(entry.readOnly), directory: Boolean(entry.directory)})),
        totals: plan.totals,
        warnings: []
      };
      return store.transitionIfNotCancelled(payload.operationId, "AWAITING_CONFIRMATION", {
        step: "preview_ready",
        preview,
        private: {
          origin_token: fixed.origin_token,
          created_at: fixed.created_at,
          plan_hash: planHash(plan),
          manifest_sha256: plan.manifest_sha256
        }
      });
    } catch (error) {
      const current=await store.getOperation(payload.operationId);if(current?.status==="CANCELLED")return current;await store.transition(payload.operationId, "FAILED", {step: "preview_failed", safe_error: {code: error.code || "preview_failed", message: error.message}});
      throw error;
    }
  }

  async writeExport(payload = {}) {
    const store = this.store();
    const operation = await store.getOperation(payload.operationId, {includePrivate: true});
    if (!operation || operation.kind !== "EXPORT") throw new Error("Export operation not found.");
    if (operation.status === "SUCCEEDED") return store.getOperation(payload.operationId);
    if (operation.status !== "AWAITING_CONFIRMATION") throw new Error("Export preview must be confirmed before writing ZIP.");
    const suggestedName=safeArchiveName(operation.input.capsule_title)+"--g"+operation.input.generation+".zip";
    let destination=typeof this.automaticExportDestination==="function"?await this.automaticExportDestination({suggestedName,operation,projectStore:store.paths.archiveExports}):null;
    if(!destination?.filePath){
      await fs.mkdir(store.paths.archiveExports,{recursive:true});
      for(let suffix=0;suffix<1000;suffix+=1){const fileName=suffix?suggestedName.replace(/\.zip$/u,`-${suffix+1}.zip`):suggestedName,filePath=path.join(store.paths.archiveExports,fileName),expectedTargetState=await captureTargetState(filePath);if(expectedTargetState.kind==="absent"){destination={cancelled:false,filePath,expectedTargetState,overwriteConfirmed:false};break;}}
    }
    if(!destination?.filePath)throw new Error("Не удалось подобрать свободное имя ZIP в папке проекта Canvas.");
    destination={cancelled:false,filePath:path.resolve(destination.filePath),expectedTargetState:destination.expectedTargetState||await captureTargetState(destination.filePath),overwriteConfirmed:Boolean(destination.overwriteConfirmed)};
    if((await store.getOperation(operation.operation_id))?.status==="CANCELLED")return store.getOperation(operation.operation_id);
    const plan = await this.buildPlan(operation, operation.private);
    if (planHash(plan) !== operation.private.plan_hash) {
      const error = new Error("Export plan changed after preview.");
      error.code = "export_plan_changed";
      throw error;
    }
    const controller = new AbortController();
    this.controllers.set(operation.operation_id, controller);
    let reserved = false;
    try {
      await ensureDiskSpace(path.dirname(destination.filePath),plan.totals.uncompressed_bytes);
      await store.reserveGeneration({lineId: operation.input.package_line_id, generation: operation.input.generation, operationId: operation.operation_id});
      reserved = true;
      if((await store.transitionIfNotCancelled(operation.operation_id, "RUNNING", {step: "zip_write", progress: {files: 0, bytes: 0, message: "Сборка ZIP"}})).status==="CANCELLED"){await store.releaseGeneration({lineId:operation.input.package_line_id,generation:operation.input.generation,operationId:operation.operation_id});reserved=false;return store.getOperation(operation.operation_id);}
      const exportId = identifier("export");
      const result = await writeDestinationArchive({
        destinationPath: destination.filePath,
        entries: plan.entries,
        expectedTargetState: destination.expectedTargetState,
        overwriteConfirmed: destination.overwriteConfirmed,
        signal: controller.signal,
        updatePrivate: privateState => store.mutateOperation(operation.operation_id, current => ({...current, private: {...(current.private || {}), ...privateState}})),
        beforePublish: async archive => {
          await store.mutateOperation(operation.operation_id,current=>({...current,private:{...(current.private||{}),recovery_receipt:{schema_version:1,export_id:exportId,operation_id:operation.operation_id,capsule_id:operation.input.capsule_id,source:operation.input.source,package_line_id:operation.input.package_line_id,generation:operation.input.generation,program_status:plan.program_status,snapshot_id:plan.snapshot_id,manifest_sha256:plan.manifest_sha256,origin_token:operation.private.origin_token,read_only_integrity:plan.manifest.read_only_integrity,archive_sha256:archive.sha256,archive_byte_length:archive.byte_length,destination_basename:path.basename(destination.filePath),created_at:operation.private.created_at}}}));
          await store.transition(operation.operation_id, "COMMITTING", {step: "destination_publish", progress: {files: plan.entries.length, bytes: plan.totals.uncompressed_bytes, message: "Завершается безопасная запись"}});
        },
        commitReceipt: async archive => {
          const receipt = {
            schema_version: 1,
            export_id: exportId,
            operation_id: operation.operation_id,
            capsule_id: operation.input.capsule_id,
            source: operation.input.source,
            package_line_id: operation.input.package_line_id,
            generation: operation.input.generation,
            program_status: plan.program_status,
            snapshot_id: plan.snapshot_id,
            manifest_sha256: plan.manifest_sha256,
            origin_token: operation.private.origin_token,
            read_only_integrity: plan.manifest.read_only_integrity,
            archive_sha256: archive.sha256,
            archive_byte_length: archive.byte_length,
            destination_basename: archive.destination_basename,
            created_at: operation.private.created_at,
            completed_at: new Date().toISOString()
          };
          await store.writeExportReceipt(receipt);
          await store.writeExportLocator({export_id:exportId,destination_path:destination.filePath,archive_sha256:archive.sha256});
          await store.publishGeneration({lineId: operation.input.package_line_id, generation: operation.input.generation, operationId: operation.operation_id, receipt});
          return receipt;
        }
      });
      reserved = false;
      return store.transition(operation.operation_id, "SUCCEEDED", {
        step: "completed",
        result: {export_id: exportId, destination_basename: result.destination_basename, archive_sha256: result.sha256, archive_byte_length: result.byte_length}
      });
    } catch (error) {
      if (reserved) await store.releaseGeneration({lineId: operation.input.package_line_id, generation: operation.input.generation, operationId: operation.operation_id});
      const current = await store.getOperation(operation.operation_id);
      if (!["SUCCEEDED", "FAILED", "CANCELLED"].includes(current.status)) {
        const cancelled=(controller.signal.aborted||current.cancel_requested||error.code==="operation_cancelled")&&current.status!=="COMMITTING";
        await store.transition(operation.operation_id,cancelled?"CANCELLED":"FAILED",cancelled?{step:"cancelled",safe_error:null,result:{message:"Изменения не применены"}}:{step:"write_failed",safe_error:{code:error.code||"export_failed",message:error.message}});
      }
      throw error;
    } finally {
      this.controllers.delete(operation.operation_id);
    }
  }

  async resolveExportFile(exportId) {
    const store=this.store();
    const [receipt,locator]=await Promise.all([store.readExportReceipt(exportId),store.readExportLocator(exportId)]);
    const unavailable=()=>Object.assign(new Error("Готовый ZIP не найден. Возможно, файл был перемещён или удалён."),{code:"export_file_unavailable"});
    if(!receipt||!locator?.destination_path||String(locator.export_id)!==String(receipt.export_id))throw unavailable();
    const target=await captureTargetState(locator.destination_path).catch(()=>null);
    if(target?.kind!=="file"||target.sha256!==receipt.archive_sha256||String(locator.archive_sha256)!==String(receipt.archive_sha256))throw unavailable();
    return {filePath:locator.destination_path,receipt};
  }

  async copyExportFile({exportId}={}) {
    if(typeof this.copyExportFileToClipboard!=="function")throw new Error("Копирование файла недоступно.");
    const resolved=await this.resolveExportFile(exportId);
    await this.copyExportFileToClipboard(resolved.filePath);
    return {ok:true,export_id:resolved.receipt.export_id,destination_basename:resolved.receipt.destination_basename};
  }

  async saveExportCopy({exportId}={}) {
    if(typeof this.chooseExportDestination!=="function")throw new Error("Выбор места для копии недоступен.");
    const resolved=await this.resolveExportFile(exportId),destination=await this.chooseExportDestination({suggestedName:resolved.receipt.destination_basename});
    if(!destination||destination.cancelled||!destination.filePath)return {cancelled:true};
    const target=path.resolve(destination.filePath);
    if(target===path.resolve(resolved.filePath))return {cancelled:false,filePath:target,same_file:true};
    const current=await captureTargetState(target);
    if(!sameTargetState(current,destination.expectedTargetState||{kind:"absent"}))throw Object.assign(new Error("Выбранный файл изменился после подтверждения."),{code:"destination_changed"});
    if(current.kind==="file"&&!destination.overwriteConfirmed)throw Object.assign(new Error("Замена существующего файла не подтверждена."),{code:"overwrite_not_confirmed"});
    await ensureDiskSpace(path.dirname(target),resolved.receipt.archive_byte_length||0);
    const token=crypto.randomBytes(6).toString("hex"),temporary=target+".canvas-copy-"+token+".tmp",backup=target+".canvas-copy-"+token+".bak";
    await fs.mkdir(path.dirname(target),{recursive:true});
    try{
      await fs.copyFile(resolved.filePath,temporary,fsSync.constants.COPYFILE_EXCL);
      const copied=await captureTargetState(temporary);
      if(copied.kind!=="file"||copied.sha256!==resolved.receipt.archive_sha256)throw new Error("Проверка созданной копии ZIP не пройдена.");
      if(current.kind==="file")await fs.rename(target,backup);
      try{await fs.rename(temporary,target);}catch(error){if(current.kind==="file")await fs.rename(backup,target).catch(()=>{});throw error;}
      await fs.rm(backup,{force:true});
      return {cancelled:false,filePath:target,destination_basename:path.basename(target)};
    }finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
  }

  async revealExportFile({exportId}={}) {
    if(typeof this.revealExportFileInFolder!=="function")throw new Error("Открытие папки недоступно.");
    const resolved=await this.resolveExportFile(exportId);
    await this.revealExportFileInFolder(resolved.filePath);
    return {ok:true,export_id:resolved.receipt.export_id,destination_basename:resolved.receipt.destination_basename};
  }

  async cancel(payload = {}) {
    const store = this.store();
    const operation = await store.getOperation(payload.operationId);
    if (!operation) throw new Error("Exchange operation not found.");
    await store.requestCancel(payload.operationId);
    if (operation.status !== "COMMITTING") this.controllers.get(payload.operationId)?.abort();
    if (["DRAFT", "PREPARING", "AWAITING_CONFIRMATION"].includes(operation.status)) {
      const privateOperation = await store.getOperation(payload.operationId,{includePrivate:true});
      if (privateOperation?.kind === "IMPORT") await fs.rm(store.paths.transaction(payload.operationId),{recursive:true,force:true}).catch(()=>{});
      if (privateOperation?.kind === "SNAPSHOT" && privateOperation.private?.snapshot_id) await this.snapshotService().discard(privateOperation.private.snapshot_id);
      return store.transition(payload.operationId, "CANCELLED", {step: "cancelled", result: {message: "Изменения не применены"}});
    }
    return store.getOperation(payload.operationId);
  }

  async retryFailed({operationId}={}) {
    const store=this.store(),failed=await store.getOperation(operationId,{includePrivate:true});
    if(!failed||failed.status!=="FAILED")throw new Error("Only a failed exchange operation can be retried.");
    const nextId=identifier("op");
    if(failed.kind==="EXPORT")return this.startExportDraft({operationId:nextId,capsuleId:failed.input.capsule_id,source:failed.input.source,snapshotId:failed.input.implementation_context?.snapshot_id||null});
    if(failed.kind==="SNAPSHOT")return this.prepareSnapshot({operationId:nextId,mode:failed.input.mode,modelId:failed.input.model_id||null,reasoningEffort:failed.input.reasoning_effort||null,capsuleId:failed.input.capsule_id||null},{instructionSet:failed.input.instruction_set??null});
    if(failed.kind==="IMPORT")return this.selectImportArchive({operationId:nextId,capsuleId:failed.input.capsule_id});
    throw new Error("This operation kind is not retryable.");
  }

  async selectImportArchive(payload = {}) {
    const capsule = await this.selectedCapsule(payload.capsuleId);
    if (typeof this.chooseImportArchive !== "function") throw new Error("Import archive dialog is unavailable.");
    const store = this.store();
    const operationId = payload.operationId || identifier("op");
    let operation = await store.getOperation(operationId,{includePrivate:true});
    if(operation){if(operation.kind!=="IMPORT"||String(operation.input?.capsule_id)!==String(payload.capsuleId))throw Object.assign(new Error("Operation id was already used with different input."),{code:"operation_input_conflict"});if(operation.status!=="DRAFT"||operation.private?.source_copy)return store.getOperation(operationId);}
    if (!operation) {
      operation = await store.createOperation({
        operationId,
        kind:"IMPORT",
        input:{capsule_id:String(payload.capsuleId),capsule_title:String(capsule.subject.title || payload.capsuleId)}
      });
    }
    const selected = await this.chooseImportArchive();
    if (!selected || selected.cancelled) return store.getOperation(operationId);
    const source = path.resolve(selected.filePath);
    const tx = store.paths.transaction(operationId);
    await fs.rm(tx,{recursive:true,force:true});
    await fs.mkdir(tx,{recursive:true});
    const copy = path.join(tx,"SOURCE.zip");
    try { await copySelectedArchive(source,copy); }
    catch (error) {
      await fs.rm(tx,{recursive:true,force:true});
      throw error;
    }
    return store.mutateOperation(operationId,current => ({
      ...current,
      step:"archive_selected",
      private:{...(current.private || {}),source_copy:copy,transaction_root:tx}
    }));
  }

  async validateImport(payload = {}) {
    const store = this.store();
    const operation = await store.getOperation(payload.operationId,{includePrivate:true});
    if (!operation || operation.kind !== "IMPORT" || !operation.private?.source_copy) throw new Error("Import archive has not been selected.");
    if((await store.transitionIfNotCancelled(operation.operation_id,"PREPARING",{step:"archive_preflight"})).status==="CANCELLED")return store.getOperation(operation.operation_id);
    if((await store.transitionIfNotCancelled(operation.operation_id,"RUNNING",{step:"archive_validation"})).status==="CANCELLED")return store.getOperation(operation.operation_id);
    const controller=new AbortController();this.controllers.set(operation.operation_id,controller);
    const quarantine = path.join(store.paths.transaction(operation.operation_id),"quarantine");
    const validator = new ImportValidator({
      findExportReceipt:query => store.findExportReceipt(query),
      findDuplicate:query => store.findDuplicate(query),
      findSnapshotStatus:async snapshot => {
        try {
          const local=await this.snapshotService().read(snapshot.snapshot_id);
          if(local.manifest.inventory_fingerprint!==snapshot.inventory_fingerprint)return "stale";
          return (await this.snapshotService().freshness(snapshot.snapshot_id)).status;
        } catch (_) { return "unverified"; }
      }
    });
    try {
      const assessment = await validator.validate({
        archivePath:operation.private.source_copy,
        quarantineRoot:quarantine,
        selectedCapsuleId:operation.input.capsule_id,
        signal:controller.signal
      });
      if(controller.signal.aborted||(await store.getOperation(operation.operation_id,{includePrivate:true})).cancel_requested)throw Object.assign(new Error("Import validation was cancelled."),{code:"operation_cancelled"});
      const preview = {
        archive:assessment.archive,
        manifest_status:assessment.manifest_status,
        origin:assessment.origin,
        integrity:assessment.integrity,
        snapshot_status:assessment.snapshot_status,
        fingerprint:assessment.fingerprint,
        duplicate:assessment.duplicate,
        accepted:assessment.accepted_preview,
        rejected:assessment.rejected_preview,
        missing:assessment.missing,
        content:assessment.content,
        requires_content_review:assessment.requires_content_review,
        recovery_required:assessment.recovery_required,
        totals:assessment.totals
      };
      const ready=await store.transitionIfNotCancelled(operation.operation_id,"AWAITING_CONFIRMATION",{
        step:assessment.recovery_required ? "draft_recovery_required" : assessment.requires_content_review ? "content_review_required" : "import_preview_ready",
        preview,
        private:{...operation.private,quarantine_root:quarantine,assessment}
      });
      if(ready.status==="CANCELLED")await fs.rm(store.paths.transaction(operation.operation_id),{recursive:true,force:true}).catch(()=>{});return ready;
    } catch (error) {
      await fs.rm(store.paths.transaction(operation.operation_id),{recursive:true,force:true}).catch(()=>{});
      const cancelled=controller.signal.aborted||error.code==="operation_cancelled";
      await store.transition(operation.operation_id,cancelled?"CANCELLED":"FAILED",{step:cancelled?"cancelled":"validation_failed",safe_error:cancelled?null:{code:error.code || "import_validation_failed",message:error.message},result:cancelled?{message:"Изменения не применены"}:null});
      if(!cancelled)throw error;return store.getOperation(operation.operation_id);
    }finally{this.controllers.delete(operation.operation_id);}
  }

  async commitNewWorkspace(payload = {}) {
    const store = this.store();
    const operation = await store.getOperation(payload.operationId,{includePrivate:true});
    if(operation?.kind==="IMPORT"&&operation.status==="SUCCEEDED"&&operation.result?.workspace_id)return store.getOperation(payload.operationId);
    if (!operation || operation.kind !== "IMPORT" || operation.status !== "AWAITING_CONFIRMATION" || !operation.private?.assessment) throw new Error("Validated import preview is required before commit.");
    const assessment = operation.private.assessment;
    if(assessment.recovery_required)throw Object.assign(new Error("Partial package must be restored through the explicit draft recovery path."),{code:"draft_recovery_required"});
    if (assessment.requires_content_review && operation.private?.content_review_resolution?.decision !== "import_without_promotion") {
      const error = new Error("Требуется явно подтвердить содержательную проверку.");
      error.code = "content_review_required";
      throw error;
    }
    if (assessment.duplicate?.relation === "exact" && payload.confirmExactDuplicate !== true) {
      const error = new Error("Такой архив уже импортировался; требуется явное подтверждение точного дубля.");
      error.code = "duplicate_confirmation_required";
      throw error;
    }
    const subjectSnapshot = await this.selectedCapsule(operation.input.capsule_id);
    if((await store.transitionIfNotCancelled(operation.operation_id,"RUNNING",{step:"workspace_build",progress:{files:assessment.totals.accepted,bytes:assessment.archive.total_uncompressed_bytes,message:"Подготовка новой проработки"}})).status==="CANCELLED")return store.getOperation(operation.operation_id);
    if((await store.transitionIfNotCancelled(operation.operation_id,"COMMITTING",{step:"workspace_commit",progress:{files:assessment.totals.accepted,bytes:assessment.archive.total_uncompressed_bytes,message:"Создание новой проработки"}})).status==="CANCELLED")return store.getOperation(operation.operation_id);
    try {
      const commitService = new ImportCommitService({ideaStore:this.ideaArchitectService.store(),exchangeStore:store});
      const workspace = await commitService.commit({operationId:operation.operation_id,assessment,subjectSnapshot,title:payload.title});
      await fs.rm(store.paths.transaction(operation.operation_id),{recursive:true,force:true}).catch(()=>{});
      return store.transition(operation.operation_id,"SUCCEEDED",{
        step:"completed",
        result:{workspace_id:workspace.metadata.workspace_id,import_id:workspace.metadata.exchange_origin?.import_id,stage:workspace.metadata.current_stage}
      });
    } catch (error) {
      const current=await store.getOperation(operation.operation_id,{includePrivate:true});
      if(current?.status==="COMMITTING"){
        try{const recovered=await new ImportCommitService({ideaStore:this.ideaArchitectService.store(),exchangeStore:store}).recover(current);if(recovered){await fs.rm(store.paths.transaction(operation.operation_id),{recursive:true,force:true}).catch(()=>{});return store.transition(operation.operation_id,"SUCCEEDED",{step:"recovered_completed",result:{workspace_id:recovered.metadata.workspace_id,import_id:recovered.metadata.exchange_origin?.import_id,stage:recovered.metadata.current_stage,recovered:true}});}await store.transition(operation.operation_id,"FAILED",{step:"commit_failed",safe_error:{code:error.code||"import_commit_failed",message:error.message}});}catch(recoveryError){throw Object.assign(recoveryError,{cause:error});}
      }
      throw error;
    }
  }

  async resolveContentReview({operationId,decision}={}) {
    if(decision!=="import_without_promotion")throw Object.assign(new Error("Borderline content can only be imported without automatic stage promotion."),{code:"content_review_decision"});
    const store=this.store();
    const operation=await store.getOperation(operationId,{includePrivate:true});
    if(!operation||operation.kind!=="IMPORT"||operation.status!=="AWAITING_CONFIRMATION"||!operation.private?.assessment?.requires_content_review)throw new Error("Content review is not required for this import.");
    return store.mutateOperation(operationId,current=>({...current,private:{...current.private,content_review_resolution:{decision,resolved_at:new Date().toISOString()}}}));
  }
  async prepareDraftRecovery({operationId}={}){const store=this.store(),operation=await store.getOperation(operationId,{includePrivate:true});if(!operation||operation.status!=="AWAITING_CONFIRMATION"||!operation.private?.assessment?.recovery_required)throw new Error("Draft recovery is not available for this import.");return store.mutateOperation(operationId,current=>({...current,step:"draft_recovery_preview",preview:{...current.preview,recovery:{mode:"deterministic_new_draft",missing:current.private.assessment.missing,mapping:current.private.assessment.accepted.map(item=>({path:item.path,classification:item.classification}))}},private:{...current.private,draft_recovery_confirmed:true}}));}
  async commitDraftRecovery({operationId,title=null}={}){const store=this.store(),operation=await store.getOperation(operationId,{includePrivate:true});if(operation?.kind==="IMPORT"&&operation.status==="SUCCEEDED"&&operation.result?.workspace_id)return store.getOperation(operationId);if(!operation||operation.status!=="AWAITING_CONFIRMATION"||!operation.private?.draft_recovery_confirmed)throw new Error("Confirmed draft recovery preview is required.");const assessment={...operation.private.assessment,content:{...operation.private.assessment.content,idea:"IDEA_INCOMPLETE",source_sections:{development:"INCOMPLETE",canonical:"INCOMPLETE"},highest_candidate_stage:"FOUNDATION",requires_content_review:false},requires_content_review:false},subjectSnapshot=await this.selectedCapsule(operation.input.capsule_id);if((await store.transitionIfNotCancelled(operationId,"RUNNING",{step:"draft_recovery_build"})).status==="CANCELLED")return store.getOperation(operationId);if((await store.transitionIfNotCancelled(operationId,"COMMITTING",{step:"draft_recovery_commit"})).status==="CANCELLED")return store.getOperation(operationId);try{const commitService=new ImportCommitService({ideaStore:this.ideaArchitectService.store(),exchangeStore:store});const workspace=await commitService.commit({operationId,assessment,subjectSnapshot,title:title||"Восстановленный черновик"});await fs.rm(store.paths.transaction(operationId),{recursive:true,force:true});return store.transition(operationId,"SUCCEEDED",{step:"completed",result:{workspace_id:workspace.metadata.workspace_id,import_id:workspace.metadata.exchange_origin?.import_id,stage:workspace.metadata.current_stage,mode:assessment.recovery_ai?"draft_recovery_ai":"draft_recovery"}});}catch(error){const current=await store.getOperation(operationId,{includePrivate:true});if(current?.status==="COMMITTING"){try{const recovered=await new ImportCommitService({ideaStore:this.ideaArchitectService.store(),exchangeStore:store}).recover(current);if(recovered){await fs.rm(store.paths.transaction(operationId),{recursive:true,force:true}).catch(()=>{});return store.transition(operationId,"SUCCEEDED",{step:"recovered_completed",result:{workspace_id:recovered.metadata.workspace_id,import_id:recovered.metadata.exchange_origin?.import_id,stage:recovered.metadata.current_stage,mode:assessment.recovery_ai?"draft_recovery_ai":"draft_recovery",recovered:true}});}await store.transition(operationId,"FAILED",{step:"draft_recovery_failed",safe_error:{code:error.code||"draft_recovery_failed",message:error.message}});}catch(recoveryError){throw Object.assign(recoveryError,{cause:error});}}throw error;}}

  async pinMergeInstructions(operationId){
    const parts=require('./instruction-parts');let selected;
    await this.store().mutateOperation(operationId,operation=>{
      if(operation.kind!=='IMPORT'||operation.status!=='AWAITING_CONFIRMATION'||!operation.private?.assessment||operation.cancel_requested)throw Object.assign(Error('Validated import preview changed before capturing its instructions.'),{code:'merge_instruction_owner_changed'});
      const data=operation.private;
      if(Object.hasOwn(data,'merge_instruction_set'))selected=data.merge_instruction_set;
      else {
        const historical=Boolean(data.merge_workspace_id||data.draft_recovery_ai_candidate||/^(?:merge_|draft_recovery_ai_)/u.test(operation.step||''));
        selected=historical?null:parts.capture(this.getInstructionLocale());
      }
      parts.render(selected);
      return {...operation,private:{...data,merge_instruction_set:selected}};
    });
    return selected;
  }

  async prepareDraftRecoveryAI({operationId}={}){
    const store=this.store(),operation=await store.getOperation(operationId,{includePrivate:true});
    if(!operation||operation.status!=="AWAITING_CONFIRMATION"||!operation.private?.assessment?.recovery_required)throw new Error("AI draft recovery is not available for this import.");
    if(typeof this.mergeBuilder!=="function")throw new Error("AI draft recovery model operation is unavailable.");
    const instructionSet=await this.pinMergeInstructions(operationId);operation.private={...operation.private,merge_instruction_set:instructionSet};
    if((await store.transitionIfNotCancelled(operationId,"RUNNING",{step:"draft_recovery_ai_model"})).status==="CANCELLED")return store.getOperation(operationId);const controller=new AbortController();this.controllers.set(operationId,controller);
    try{
      const assessment=operation.private.assessment,imported={};
      for(const [key,external] of Object.entries({understanding:PATHS.understanding,ideas:PATHS.ideas,notes:PATHS.notes,finalIdea:PATHS.finalIdea,humanBrief:PATHS.humanBrief}))imported[key]=await fs.readFile(path.join(assessment.quarantine_root,...external.split("/")),"utf8").catch(error=>error.code==="ENOENT"?"":Promise.reject(error));
      const extras=[];for(const item of assessment.accepted||[]){if(item.classification!=="phase_extra_text")continue;extras.push({path:item.path,text:await fs.readFile(path.join(assessment.quarantine_root,...item.path.split("/")),"utf8")});}
      const input={current:{idea:"",decisions:"",notes:""},imported:{idea:imported.finalIdea||[imported.understanding,imported.ideas].filter(Boolean).join("\n\n"),decisions:imported.ideas||"",notes:[imported.notes,imported.humanBrief].filter(Boolean).join("\n\n")},extras},contextLimit=typeof this.mergeContextLimitProvider==="function"?await this.mergeContextLimitProvider():114688,required=Buffer.byteLength(JSON.stringify(input));if(required>Math.floor(contextLimit*.7))throw Object.assign(new Error("Required draft recovery text does not fit the selected model context profile."),{code:"merge_context_limit"});
      const candidate=exactCandidate(await this.mergeBuilder({input,signal:controller.signal,instructionSet}));if(controller.signal.aborted||(await store.getOperation(operationId,{includePrivate:true})).cancel_requested)throw Object.assign(new Error("Draft recovery was cancelled."),{code:"operation_cancelled"});
      if(candidate.conflicts.some(item=>item.required))throw Object.assign(new Error("AI draft recovery returned unresolved conflicts."),{code:"draft_recovery_ai_conflicts"});
      const candidatePath=path.join(store.paths.transaction(operationId),"draft-recovery-ai","CANDIDATE.json");await fs.mkdir(path.dirname(candidatePath),{recursive:true});await writeJsonAtomic(candidatePath,candidate);
      return store.transitionIfNotCancelled(operationId,"AWAITING_CONFIRMATION",{step:"draft_recovery_ai_preview",preview:{...operation.preview,recovery:{mode:"isolated_ai_new_draft",missing:assessment.missing,documents:Object.fromEntries(Object.entries(candidate.documents).map(([key,value])=>[key,{byte_length:Buffer.byteLength(value),sha256:sha256Bytes(Buffer.from(value))}]))}},private:{...operation.private,draft_recovery_confirmed:true,draft_recovery_ai_candidate:candidatePath}});
    }catch(error){await fs.rm(store.paths.transaction(operationId),{recursive:true,force:true}).catch(()=>{});const cancelled=controller.signal.aborted||error.code==="operation_cancelled";await store.transition(operationId,cancelled?"CANCELLED":"FAILED",{step:cancelled?"cancelled":"draft_recovery_ai_failed",safe_error:cancelled?null:{code:error.code||"draft_recovery_ai_failed",message:error.message},result:cancelled?{message:"Изменения не применены"}:null});if(!cancelled)throw error;return store.getOperation(operationId);}finally{this.controllers.delete(operationId);}
  }
  async commitDraftRecoveryAI({operationId,title=null}={}){
    const store=this.store(),operation=await store.getOperation(operationId,{includePrivate:true});if(operation?.kind==="IMPORT"&&operation.status==="SUCCEEDED"&&operation.result?.workspace_id)return store.getOperation(operationId);const candidate=await readJson(operation?.private?.draft_recovery_ai_candidate,null);
    if(!candidate||operation.status!=="AWAITING_CONFIRMATION")throw new Error("Confirmed AI draft recovery preview is required.");
    const externalDocuments={understanding:candidate.documents.idea,ideas:candidate.documents.decisions,notes:candidate.documents.notes,finalIdea:candidate.documents.idea,humanBrief:candidate.documents.idea};
    for(const [key,external] of Object.entries({understanding:PATHS.understanding,ideas:PATHS.ideas,notes:PATHS.notes,finalIdea:PATHS.finalIdea,humanBrief:PATHS.humanBrief})){const destination=path.join(operation.private.assessment.quarantine_root,...external.split("/"));await fs.mkdir(path.dirname(destination),{recursive:true});await writeAtomic(destination,externalDocuments[key]);}
    await store.mutateOperation(operationId,current=>({...current,private:{...current.private,assessment:{...current.private.assessment,recovery_ai:{candidate_hashes:Object.fromEntries(Object.entries(candidate.documents).map(([key,value])=>[key,sha256Bytes(Buffer.from(value))])),accepted_at:new Date().toISOString()}}}}));
    return this.commitDraftRecovery({operationId,title});
  }

  async prepareMerge({operationId,workspaceId}={}){
    const store=this.store();const operation=await store.getOperation(operationId,{includePrivate:true});
    if(!operation||operation.kind!=="IMPORT"||operation.status!=="AWAITING_CONFIRMATION"||!operation.private?.assessment)throw new Error("Validated import preview is required before AI merge.");
    const workspace=await this.ideaArchitectService.store().getWorkspace(workspaceId);if(String(workspace.metadata.subject?.id)!==String(operation.input.capsule_id))throw new Error("Current workspace belongs to another capsule.");
    const instructionSet=await this.pinMergeInstructions(operationId);operation.private={...operation.private,merge_instruction_set:instructionSet};
    if((await store.transitionIfNotCancelled(operationId,"RUNNING",{step:"merge_model",progress:{files:0,bytes:0,message:"AI готовит кандидат объединения"}})).status==="CANCELLED")return store.getOperation(operationId);const controller=new AbortController();this.controllers.set(operationId,controller);
    try{const contextLimitBytes=typeof this.mergeContextLimitProvider==="function"?await this.mergeContextLimitProvider():undefined;const service=new MergeService({ideaStore:this.ideaArchitectService.store(),exchangeStore:store,modelBuilder:this.mergeBuilder,...(contextLimitBytes?{contextLimitBytes}:{})});const preview={...(await service.prepare({operationId,assessment:operation.private.assessment,workspaceId,sourceZip:operation.private.source_copy,signal:controller.signal,instructionSet})),mode:"ai_merge"};if(controller.signal.aborted||(await store.getOperation(operationId,{includePrivate:true})).cancel_requested)throw Object.assign(new Error("Merge was cancelled."),{code:"operation_cancelled"});return store.transitionIfNotCancelled(operationId,"AWAITING_CONFIRMATION",{step:preview.conflicts.some(item=>item.required)?"merge_conflicts":"merge_preview_ready",preview:{...operation.preview,merge:preview},private:{...operation.private,merge_workspace_id:workspaceId,merge_mode:"ai_merge"}});}catch(error){const cancelled=controller.signal.aborted||error.code==="operation_cancelled";if(cancelled)await fs.rm(store.paths.transaction(operationId),{recursive:true,force:true}).catch(()=>{});else await fs.rm(path.join(store.paths.transaction(operationId),"merge"),{recursive:true,force:true}).catch(()=>{});const current=await store.getOperation(operationId);if(current?.status!=="CANCELLED")await store.transition(operationId,cancelled?"CANCELLED":"AWAITING_CONFIRMATION",{step:cancelled?"cancelled":"merge_retryable",safe_error:cancelled?null:{code:error.code||"merge_failed",message:error.message},result:cancelled?{message:"Изменения не применены"}:null});if(!cancelled)throw error;return store.getOperation(operationId);}finally{this.controllers.delete(operationId);}
  }
  async prepareReplacement({operationId,workspaceId}={}){
    const store=this.store(),operation=await store.getOperation(operationId,{includePrivate:true});
    if(!operation||operation.kind!=="IMPORT"||operation.status!=="AWAITING_CONFIRMATION"||!operation.private?.assessment)throw new Error("Validated import preview is required before replacement.");
    const workspace=await this.ideaArchitectService.store().getWorkspace(workspaceId);if(String(workspace.metadata.subject?.id)!==String(operation.input.capsule_id))throw new Error("Current workspace belongs to another capsule.");
    if((await store.transitionIfNotCancelled(operationId,"RUNNING",{step:"replacement_prepare",progress:{files:5,bytes:0,message:"Подготовка полной замены документов"}})).status==="CANCELLED")return store.getOperation(operationId);
    try{const service=new MergeService({ideaStore:this.ideaArchitectService.store(),exchangeStore:store});const preview=await service.prepareReplacement({operationId,assessment:operation.private.assessment,workspaceId,sourceZip:operation.private.source_copy});return store.transitionIfNotCancelled(operationId,"AWAITING_CONFIRMATION",{step:"replacement_preview_ready",preview:{...operation.preview,merge:preview},private:{...operation.private,merge_workspace_id:workspaceId,merge_mode:"full_replace"}});}catch(error){await fs.rm(path.join(store.paths.transaction(operationId),"merge"),{recursive:true,force:true}).catch(()=>{});await store.transition(operationId,"AWAITING_CONFIRMATION",{step:"replacement_retryable",safe_error:{code:error.code||"replacement_failed",message:error.message}});throw error;}
  }
  async resolveConflict({operationId,conflictId,resolution,edited}={}){
    const store=this.store(),operation=await store.getOperation(operationId,{includePrivate:true});if(!operation||operation.status!=="AWAITING_CONFIRMATION"||!operation.private?.merge_workspace_id)throw new Error("Merge preview is required before resolving conflicts.");
    if((await store.transitionIfNotCancelled(operationId,"RUNNING",{step:"merge_resolving_conflict",safe_error:null,progress:{files:0,bytes:0,message:"Resolving the selected idea conflict"}})).status==="CANCELLED")return store.getOperation(operationId);
    const controller=new AbortController();this.controllers.set(operationId,controller);
    try{
      const contextLimitBytes=typeof this.mergeContextLimitProvider==="function"?await this.mergeContextLimitProvider():undefined,service=new MergeService({ideaStore:this.ideaArchitectService.store(),exchangeStore:store,modelBuilder:this.mergeBuilder,...(contextLimitBytes?{contextLimitBytes}:{})}),resolved=await service.resolve({operationId,conflictId,resolution,edited,signal:controller.signal});
      if(controller.signal.aborted||(await store.getOperation(operationId,{includePrivate:true})).cancel_requested)throw Object.assign(new Error("Merge conflict resolution was cancelled."),{code:"operation_cancelled"});
      return store.transitionIfNotCancelled(operationId,"AWAITING_CONFIRMATION",{step:"merge_conflicts",preview:{...operation.preview,merge:{...operation.preview.merge,documents:resolved.documents,report:resolved.report,conflicts:resolved.conflicts}}});
    }catch(error){
      const cancelled=controller.signal.aborted||error.code==="operation_cancelled",current=await store.getOperation(operationId);if(current?.status!=="CANCELLED")await store.transition(operationId,cancelled?"CANCELLED":"AWAITING_CONFIRMATION",{step:cancelled?"cancelled":"merge_conflict_retryable",safe_error:cancelled?null:{code:error.code||"merge_conflict_failed",message:error.message},result:cancelled?{message:"Changes were not applied"}:null});if(!cancelled)throw error;return store.getOperation(operationId);
    }finally{this.controllers.delete(operationId);}
  }
  async commitMerge({operationId}={}){
    const store=this.store(),operation=await store.getOperation(operationId,{includePrivate:true});if(operation?.kind==="IMPORT"&&operation.status==="SUCCEEDED"&&["ai_merge","full_replace"].includes(operation.result?.mode))return store.getOperation(operationId);if(!operation||operation.kind!=="IMPORT"||operation.status!=="AWAITING_CONFIRMATION"||!operation.private?.merge_workspace_id)throw new Error("Import preview is required before commit.");
    const mode=operation.private.merge_mode==="full_replace"?"full_replace":"ai_merge";
    if((await store.transitionIfNotCancelled(operationId,"RUNNING",{step:"merge_commit_prepare",progress:{files:5,bytes:0,message:"Проверка кандидата ревизии"}})).status==="CANCELLED")return store.getOperation(operationId);
    const service=new MergeService({ideaStore:this.ideaArchitectService.store(),exchangeStore:store,modelBuilder:this.mergeBuilder});
    try{await service.preflight({operationId});}catch(error){
      const rebuild=error.code==="merge_candidate_stale";
      if(rebuild)await fs.rm(path.join(store.paths.transaction(operationId),"merge"),{recursive:true,force:true}).catch(()=>{});
      await store.mutateOperation(operationId,current=>({...current,status:"AWAITING_CONFIRMATION",step:rebuild?"merge_rebuild_required":"merge_confirmation_required",safe_error:{code:error.code||"merge_preflight_failed",message:error.message},preview:rebuild?{...current.preview,merge:null}:current.preview,private:rebuild?{...current.private,merge_workspace_id:null}:current.private,updated_at:new Date().toISOString()}));
      throw error;
    }
    if((await store.transitionIfNotCancelled(operationId,"COMMITTING",{step:"merge_commit",progress:{files:5,bytes:0,message:"Завершается единая обратимая ревизия"}})).status==="CANCELLED")return store.getOperation(operationId);
    try{const result=await service.commit({operationId,sourceZip:operation.private.source_copy});await fs.rm(store.paths.transaction(operationId),{recursive:true,force:true});return store.transition(operationId,"SUCCEEDED",{step:"completed",result:{...result,mode}});}catch(error){const current=await store.getOperation(operationId,{includePrivate:true});if(current?.status==="COMMITTING"){let recovered;try{recovered=await service.recover({operationId,workspaceId:operation.private.merge_workspace_id});}catch(recoveryError){throw Object.assign(recoveryError,{cause:error});}if(recovered?.recovered==="committed"){await fs.rm(store.paths.transaction(operationId),{recursive:true,force:true}).catch(()=>{});return store.transition(operationId,"SUCCEEDED",{step:"recovered_completed",result:{workspace_id:recovered.workspace_id,mode,recovered:true}});}await fs.rm(store.paths.transaction(operationId),{recursive:true,force:true}).catch(()=>{});await store.transition(operationId,"FAILED",{step:"merge_commit_failed",safe_error:{code:error.code||"merge_commit_failed",message:error.message}});}throw error;}
  }
  async undoMerge({workspaceId,mergeOperationId,operationId=identifier("op-undo")}={}){
    const store=this.store(),created=await store.createOperation({operationId,kind:"MERGE_UNDO",input:{workspace_id:workspaceId,merge_operation_id:mergeOperationId}});if(created.status!=="DRAFT")return created;await store.transition(operationId,"PREPARING",{step:"undo_prepare"});await store.transition(operationId,"RUNNING",{step:"undo_build"});await store.transition(operationId,"COMMITTING",{step:"undo_commit"});
    const service=new MergeService({ideaStore:this.ideaArchitectService.store(),exchangeStore:store});
    try{const result=await service.undo({workspaceId,mergeOperationId,undoOperationId:operationId});await fs.rm(store.paths.transaction(operationId),{recursive:true,force:true}).catch(()=>{});return store.transition(operationId,"SUCCEEDED",{step:"completed",result:{...result,mode:"compensating_revision"}});}catch(error){let recovered;try{recovered=await service.recover({operationId,workspaceId});}catch(recoveryError){throw Object.assign(recoveryError,{cause:error});}if(recovered?.recovered==="committed"){await fs.rm(store.paths.transaction(operationId),{recursive:true,force:true}).catch(()=>{});return store.transition(operationId,"SUCCEEDED",{step:"recovered_completed",result:{workspace_id:workspaceId,operation_id:operationId,undo_of:mergeOperationId,mode:"compensating_revision",recovered:true}});}await fs.rm(store.paths.transaction(operationId),{recursive:true,force:true}).catch(()=>{});await store.transition(operationId,"FAILED",{step:"undo_failed",safe_error:{code:error.code||"merge_undo_failed",message:error.message}}).catch(()=>{});throw error;}
  }
}

module.exports = {ExchangeService, foundationText, planHash, exportSource, copySelectedArchive};
