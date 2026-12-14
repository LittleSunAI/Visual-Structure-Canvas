"use strict";

const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const mammoth = require("mammoth");
const pdf = require("pdf-parse");
const attachmentConfig = require("../codex/attachment-config");
const {inside, normalizeRelative, safeId} = require("./paths");
const {now, readJson, sha256, writeJsonAtomic} = require("./atomic-store");
const {ArchiveMaterialService, validateIdeaArchive} = require("./archive-material-service");

const THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;

function extensionKind(extension) {
  if (extension === ".zip") return "archive";
  if (attachmentConfig.imageExtensions.has(extension)) return "image";
  if (attachmentConfig.documentExtensions.has(extension)) return "document";
  if (attachmentConfig.textExtensions.has(extension)) return "text";
  return null;
}

function publicMaterial(item) {
  if (!item) return null;
  return {
    id:item.id,
    name:item.name,
    extension:item.extension,
    kind:item.kind,
    size:item.size,
    order:item.order,
    role:item.role,
    snapshot_status:item.snapshot_status || null,
    snapshot_hash:item.snapshot_hash || null,
    snapshot_error:item.snapshot_error || null
  };
}

class FoundationMaterialService {
  constructor({storeProvider}) { this.storeProvider = storeProvider; this.archiveMaterialService = new ArchiveMaterialService(); }
  store() { return this.storeProvider(); }

  async validateSource(sourcePath) {
    const absolute = path.resolve(String(sourcePath || ""));
    let stat;
    try { stat = await fs.lstat(absolute); }
    catch (_) { throw new Error(`Файл недоступен: ${path.basename(absolute) || "материал"}.`); }
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error("Поддерживаются только обычные файлы без символических ссылок.");
    if (stat.size > attachmentConfig.maxFileBytes) throw new Error(`Файл превышает лимит ${attachmentConfig.maxFileBytes} байт.`);
    const extension = path.extname(absolute).toLowerCase();
    const kind = extensionKind(extension);
    if (!kind) throw new Error(`Неподдерживаемый тип материала: ${extension || "без расширения"}.`);
    if (kind === "archive") await validateIdeaArchive(absolute);
    return {absolute, stat, extension, kind};
  }

  async add(workspaceId, sourcePaths, expectedFoundationRevision) {
    const store = this.store();
    const workspace = await store.getWorkspace(workspaceId);
    const existing = (workspace.materialsManifest.materials || []).filter(item => item.role === "FOUNDATION");
    const normalized = [];
    const seen = new Set(existing.map(item => String(item.source_path || "").toLowerCase()).filter(Boolean));
    let total = existing.reduce((sum, item) => sum + Number(item.size || 0), 0);
    for (const value of sourcePaths || []) {
      const source = await this.validateSource(value);
      const key = source.absolute.toLowerCase();
      if (seen.has(key)) continue;
      if (existing.length + normalized.length >= attachmentConfig.maxFiles) throw new Error(`К основанию можно добавить не более ${attachmentConfig.maxFiles} файлов.`);
      if (total + source.stat.size > attachmentConfig.maxTotalBytes) throw new Error(`Общий размер материалов превышает ${attachmentConfig.maxTotalBytes} байт.`);
      seen.add(key);
      total += source.stat.size;
      normalized.push({
        id:`fm-${crypto.randomUUID()}`,
        name:path.basename(source.absolute),
        extension:source.extension,
        kind:source.kind,
        size:source.stat.size,
        source_path:source.absolute,
        source_fingerprint:{size:source.stat.size, modified_ms:source.stat.mtimeMs},
        snapshot_status:"PENDING",
        snapshot_path:null,
        snapshot_hash:null,
        snapshot_error:null,
        attached_at:now()
      });
    }
    if (!normalized.length) return {foundation:workspace.foundation, materials:existing.map(publicMaterial)};
    const result = await store.mutateFoundationMaterials(workspaceId, {expectedFoundationRevision, add:normalized});
    return {foundation:result.foundation, materials:result.materials.filter(item => item.role === "FOUNDATION").map(publicMaterial)};
  }

  async remove(workspaceId, materialId, expectedFoundationRevision) {
    safeId(materialId, "foundation material id");
    const result = await this.store().mutateFoundationMaterials(workspaceId, {expectedFoundationRevision, removeId:materialId});
    return {foundation:result.foundation, materials:result.materials.filter(item => item.role === "FOUNDATION").map(publicMaterial)};
  }

  async ensureDiskSpace(directory, requiredBytes) {
    if (typeof fs.statfs !== "function") return;
    const stat = await fs.statfs(directory);
    const available = Number(stat.bavail) * Number(stat.bsize);
    if (Number.isFinite(available) && available < requiredBytes + 8 * 1024 * 1024) throw new Error("Недостаточно свободного места для фиксации материалов основания.");
  }

  async freeze(workspaceId, {launchId, capsuleSnapshot, subjectAvailability, intentText, implementationMode, projectRulesHash = null, projectObservedAt = null, promptSetVersion = null} = {}) {
    const store = this.store();
    const workspace = await store.getWorkspace(workspaceId);
    if (!workspace.foundation || workspace.foundation.status !== "STARTING" || workspace.foundation.active_launch_id !== launchId) throw new Error("Основание идеи не находится в состоянии запуска.");
    safeId(launchId, "foundation launch id");
    const paths = store.paths.workspace(workspaceId);
    const tmp = path.join(paths.foundationSnapshots, `${launchId}.tmp`);
    const published = path.join(paths.foundationSnapshots, launchId);
    const records = (workspace.materialsManifest.materials || []).filter(item => workspace.foundation.material_ids.includes(item.id));
    await fs.mkdir(paths.foundationSnapshots, {recursive:true});
    await fs.rm(tmp, {recursive:true,force:true});
    await fs.mkdir(tmp, {recursive:false});
    await this.ensureDiskSpace(paths.foundationSnapshots, records.reduce((sum, item) => sum + Number(item.size || 0), 0));
    const items = [];
    const preparedAttachments = [];
    try {
      for (const [index, item] of records.entries()) {
        const result = {id:item.id,name:item.name,kind:item.kind,size:Number(item.size || 0),status:"UNREADABLE",path:null,hash:null,error:null};
        let destination = null;
        try {
          const source = path.resolve(String(item.source_path || ""));
          const before = await fs.lstat(source);
          if (!before.isFile() || before.isSymbolicLink()) throw new Error("Источник больше не является обычным файлом.");
          if (before.size > attachmentConfig.maxFileBytes || before.size > Number(item.size || before.size)) throw new Error("Размер источника вышел за принятый лимит.");
          const safeName = `${String(index + 1).padStart(2,"0")}-${item.id}${path.extname(item.name).toLowerCase()}`;
          destination = path.join(tmp, safeName);
          await fs.copyFile(source, destination);
          const copied = await fs.lstat(destination);
          if (!copied.isFile() || copied.size > attachmentConfig.maxFileBytes || copied.size > Number(item.size || 0)) throw new Error("Зафиксированная копия вышла за принятый лимит.");
          const bytes = await fs.readFile(destination);
          result.status = "COPIED";
          result.size = copied.size;
          result.path = safeName;
          result.hash = `sha256:${sha256(bytes)}`;
          if (item.kind === "archive") await validateIdeaArchive(destination);
          const attachment = {id:item.id,name:item.name,extension:item.extension,kind:item.kind,size:copied.size,stagedPath:destination,delivery:"embedded_copy"};
          if (item.kind === "text") {
            attachment.inlineText = bytes.subarray(0, Math.min(bytes.length, 256 * 1024)).toString("utf8");
            attachment.inlineTextTruncated = bytes.length > 256 * 1024;
          }
          if (item.kind !== "archive") preparedAttachments.push(attachment);
        } catch (error) {
          if (destination) await fs.rm(destination,{force:true}).catch(()=>{});
          result.error = String(error?.message || error).slice(0, 300);
        }
        items.push(result);
      }
      const snapshot = {
        schema_version:1,
        launch_id:launchId,
        captured_at:now(),
        subject:workspace.metadata.subject,
        subject_availability:subjectAvailability,
        capsule_snapshot:capsuleSnapshot,
        intent_text:String(intentText || ""),
        implementation_mode:implementationMode,
        materials:items,
        prompt_set_version:promptSetVersion,
        ...(implementationMode === "ON" ? {project_rules_hash:projectRulesHash,project_observed_at:projectObservedAt} : {})
      };
      await writeJsonAtomic(path.join(tmp, "FOUNDATION_SNAPSHOT.json"), snapshot);
      await fs.rename(tmp, published);
      for (const attachment of preparedAttachments) attachment.stagedPath = path.join(published, path.basename(attachment.stagedPath));
      return {snapshot,published,preparedAttachments};
    } catch (error) {
      await fs.rm(tmp, {recursive:true,force:true}).catch(() => {});
      throw error;
    }
  }

  async discardSnapshot(workspaceId, launchId) {
    safeId(launchId, "foundation launch id");
    const root = this.store().paths.workspace(workspaceId).foundationSnapshots;
    const target = path.join(root, launchId);
    if (!inside(root, target)) throw new Error("Небезопасный путь снимка основания.");
    await fs.rm(target, {recursive:true,force:true});
  }

  async finalizeManifest(workspaceId, launchId) {
    const store = this.store();
    const paths = store.paths.workspace(workspaceId);
    const snapshot = await readJson(path.join(paths.foundationSnapshots, safeId(launchId), "FOUNDATION_SNAPSHOT.json"), null);
    if (!snapshot) throw new Error("Зафиксированный снимок основания не найден.");
    const byId = new Map((snapshot.materials || []).map(item => [item.id,item]));
    const manifest = await readJson(paths.materialsManifest, {schema_version:1,materials:[]});
    const materials = (manifest.materials || []).map(item => {
      if (item.role !== "FOUNDATION" || !byId.has(item.id)) return item;
      const frozen = byId.get(item.id);
      const next = {...item,source_path:undefined,source_fingerprint:undefined,snapshot_status:frozen.status,snapshot_hash:frozen.hash,snapshot_error:frozen.error,snapshot_path:frozen.path ? `source/foundation/${launchId}/${frozen.path}` : null,delivery:frozen.path ? "durable_copy" : "unreadable",path:frozen.path ? `source/foundation/${launchId}/${frozen.path}` : null};
      delete next.source_path;
      delete next.source_fingerprint;
      return next;
    });
    await writeJsonAtomic(paths.materialsManifest, {...manifest,materials,updated_at:now()});
    return materials.map(publicMaterial);
  }

  async readFrozenMaterial(workspaceId, launchId, {materialId, offset = 0, maxBytes = 65536} = {}) {
    safeId(launchId, "foundation launch id");
    const root = path.join(this.store().paths.workspace(workspaceId).foundationSnapshots, launchId);
    const snapshot = await readJson(path.join(root, "FOUNDATION_SNAPSHOT.json"), null);
    const material = snapshot?.materials?.find(item => item.id === String(materialId || ""));
    if (!material || material.status !== "COPIED" || !material.path) throw new Error("Зафиксированный материал основания недоступен.");
    const relative = normalizeRelative(material.path);
    const file = path.resolve(root, ...relative.split("/"));
    if (!inside(root, file)) throw new Error("Путь зафиксированного материала выходит за границы снимка.");
    if (material.kind === "image") return {materialId:material.id,name:material.name,kind:"image",size:material.size,changed:false,message:"Изображение передано модели как визуальное вложение зафиксированного старта."};
    if (material.kind === "archive") return {materialId:material.id,name:material.name,kind:"archive",size:material.size,changed:false,message:"ZIP-архив нельзя читать как текст. Используйте open_idea_archive с этим materialId."};
    const extension = path.extname(material.name || file).toLowerCase();
    let content;
    if (extension === ".pdf") content = String((await pdf(await fs.readFile(file))).text || "");
    else if (extension === ".docx") content = String((await mammoth.extractRawText({path:file})).value || "");
    else if ([".xlsx", ".ods"].includes(extension)) throw new Error("Табличный материал зафиксирован, но текстовое чтение этого формата пока недоступно.");
    else content = await fs.readFile(file, "utf8");
    const buffer = Buffer.from(content, "utf8");
    const start = Math.min(Math.max(0, Number(offset) || 0), buffer.length);
    const length = Math.max(1, Math.min(65536, Number(maxBytes) || 65536));
    const end = Math.min(buffer.length, start + length);
    return {materialId:material.id,name:material.name,kind:material.kind,size:material.size,changed:false,offset:start,nextOffset:end,eof:end>=buffer.length,content:buffer.subarray(start,end).toString("utf8")};
  }

  async openFrozenArchive(workspaceId, launchId, {materialId, transactionRoot} = {}) {
    safeId(launchId, "foundation launch id");
    const root = path.join(this.store().paths.workspace(workspaceId).foundationSnapshots, launchId);
    const snapshot = await readJson(path.join(root, "FOUNDATION_SNAPSHOT.json"), null);
    const material = snapshot?.materials?.find(item => item.id === String(materialId || ""));
    if (!material || material.kind !== "archive" || material.status !== "COPIED" || !material.path) throw new Error("Зафиксированный ZIP-архив основания недоступен.");
    const relative = normalizeRelative(material.path);
    const file = path.resolve(root, ...relative.split("/"));
    if (!inside(root, file)) throw new Error("Путь ZIP-архива выходит за границы снимка основания.");
    return this.archiveMaterialService.open({archivePath:file,materialId:material.id,materialName:material.name,transactionRoot,expectedHash:material.hash});
  }

  async thumbnail(workspaceId, materialId) {
    const workspace = await this.store().getWorkspace(workspaceId);
    const item = (workspace.materialsManifest.materials || []).find(value => value.id === String(materialId) && value.role === "FOUNDATION");
    if (!item || item.kind !== "image") throw new Error("Миниатюра не принадлежит текущему основанию идеи.");
    const paths = this.store().paths.workspace(workspaceId);
    let file;
    if (workspace.foundation?.status === "COMPLETED" && item.snapshot_path) {
      const relative = normalizeRelative(item.snapshot_path);
      file = path.resolve(paths.root, ...relative.split("/"));
      if (!inside(paths.root, file)) throw new Error("Путь миниатюры выходит за границы workspace.");
    } else file = path.resolve(String(item.source_path || ""));
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > THUMBNAIL_MAX_BYTES) return {available:false,reason:"Изображение слишком велико или недоступно для безопасной миниатюры."};
    const bytes = await fs.readFile(file);
    const mime = item.extension === ".png" ? "image/png" : item.extension === ".webp" ? "image/webp" : "image/jpeg";
    return {available:true,mime_type:mime,data_url:`data:${mime};base64,${bytes.toString("base64")}`};
  }
}

module.exports = {FoundationMaterialService, extensionKind, publicMaterial};
