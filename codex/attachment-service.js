const fs = require("fs/promises");
const {constants: fsConstants, realpathSync} = require("fs");
const path = require("path");
const crypto = require("crypto");
const config = require("./attachment-config");
const {userError} = require("./errors");
const INLINE_FILE_BYTES = 256 * 1024;
const INLINE_TOTAL_BYTES = 512 * 1024;

function safeName(name) {
  const extension = path.extname(name).toLowerCase();
  const base = path.basename(name, extension).replace(/[^\p{L}\p{N}._ -]/gu, "_").trim().slice(0, 100) || "attachment";
  return `${base}${extension}`;
}

function isInside(root, candidate) {
  if (!root || !candidate) return false;
  try {
    const resolvedRoot = realpathSync(root);
    const resolvedCandidate = realpathSync(candidate);
    const normalizedRoot = process.platform === "win32" ? resolvedRoot.toLowerCase() : resolvedRoot;
    const normalizedCandidate = process.platform === "win32" ? resolvedCandidate.toLowerCase() : resolvedCandidate;
    return normalizedCandidate === normalizedRoot || normalizedCandidate.startsWith(`${normalizedRoot}${path.sep}`);
  } catch (_) {
    return false;
  }
}

function assertStageOwner(metadata){const value=metadata.beforeCommit?.();if(value&&typeof value.then==='function')throw new TypeError('Attachment owner commit guard must be synchronous.');}

class AttachmentService {
  constructor({userDataPath, extractor, getProjectRoot = null, getProjectBinding = null}) {
    this.root = path.join(userDataPath, "codex-attachments", `session_${crypto.randomUUID()}`);
    this.extractor = extractor;
    this.getProjectRoot = typeof getProjectRoot === "function" ? getProjectRoot : () => null;
    this.getProjectBinding = typeof getProjectBinding === "function" ? getProjectBinding : () => null;
    this.items = new Map();
  }

  binding(metadata = {}) {
    const live = this.getProjectBinding() || {};
    const projectRoot = metadata.projectRoot || live.projectRoot || live.sourceRoot || this.getProjectRoot() || null;
    return {
      projectId: metadata.projectId !== undefined ? String(metadata.projectId || "") || null : live.projectId ? String(live.projectId) : null,
      contextEpoch: Number(metadata.contextEpoch ?? live.contextEpoch) || null,
      projectRoot: projectRoot ? path.resolve(projectRoot) : null
    };
  }
  ownedItems(owner = null) {
    const binding=this.binding();
    return [...this.items.values()].filter(item => {
      if((item.queueOwner || null)!==(owner || null))return false;
      if(binding.projectId)return item.projectId===binding.projectId;
      return !item.projectId;
    });
  }
  listForProject(projectId) { return [...this.items.values()].filter(item=>item.projectId===String(projectId)).map(item=>this.publicItem(item)); }
  list(owner = null) { return this.ownedItems(owner).map(item => this.publicItem(item)); }
  intentInputs(projectRoot, owner = null) {
    const references = [];
    const attachments = [];
    for (const item of this.ownedItems(owner)) {
      if(item.projectRoot&&projectRoot&&path.resolve(item.projectRoot)!==path.resolve(projectRoot))throw userError("attachment_project_mismatch",`Вложение ${item.name} принадлежит другому проекту.`,`Attachment ${item.id} is bound to another project root.`,true,{key:"codex.error.attachment_project_mismatch.db6e1eae25d5",args:{name:String(item.name)}});
      if (item.delivery === "project_path" || item.delivery === "live_reference" || isInside(projectRoot, item.sourcePath)) {
        references.push({
          id: item.id,
          name: item.name,
          kind: item.kind,
          size: item.size,
          path: item.sourcePath,
          delivery: item.delivery === "live_reference" ? "live_reference" : "project_path",
          origin: item.origin || "manual",
          ownerCapsuleId: item.ownerCapsuleId || null,
          relativePath: item.relativePath || null
        });
      } else {
        attachments.push({
          id: item.id,
          name: item.name,
          sourcePath: item.stagedPath,
          originalPath: item.sourcePath || null,
          kind: item.kind,
          size: item.size,
          delivery: "embedded_copy"
        });
      }
    }
    return {references, attachments};
  }
  takeForTask() {
    const result = this.ownedItems().map(item => ({
      name: item.name,
      sourcePath: item.stagedPath,
      originalPath: item.sourcePath || null,
      kind: item.kind,
      size: item.size,
      delivery: item.delivery || "embedded_copy",
      relativePath: item.relativePath || item.projectRelativePath || null,
      ownerCapsuleId: item.ownerCapsuleId || null,
      ownerCapsuleTitle: item.ownerCapsuleTitle || null
    }));
    this.clear();
    return result;
  }
  totalBytes() { return [...this.items.values()].reduce((sum, item) => sum + item.size, 0); }

  async stageFiles(sourcePaths, metadata = {}) {
    const added = [];
    for (const sourcePath of sourcePaths || []) added.push(await this.stageFile(sourcePath, metadata));
    return added;
  }

  async stageFile(sourcePath, metadata = {}) {
    assertStageOwner(metadata);
    const resolvedSourcePath = path.resolve(String(sourcePath || ""));
    const normalizedPath = resolvedSourcePath.toLowerCase();
    const requestedOwner = metadata.queueOwner || null;
    const binding=this.binding(metadata);
    const duplicate = [...this.items.values()].find(item => item.projectId===binding.projectId&&item.sourcePath && path.resolve(item.sourcePath).toLowerCase() === normalizedPath && (item.queueOwner || null) === requestedOwner);
    if (duplicate) return this.publicItem(duplicate);
    const reusable = [...this.items.values()].find(item => item.projectId===binding.projectId&&item.sourcePath && path.resolve(item.sourcePath).toLowerCase() === normalizedPath);
    if (reusable) {
      if (this.items.size >= config.maxFiles) throw userError("attachment_limit", "Превышено количество вложений.", `Max attachment count is ${config.maxFiles}.`);
      const clone = {...reusable, id:crypto.randomUUID(), queueOwner:requestedOwner, persistentDirectory:null};
      assertStageOwner(metadata);this.items.set(clone.id, clone);
      return this.publicItem(clone);
    }
    if (this.items.size >= config.maxFiles) throw userError("attachment_limit", "Превышено количество вложений.", `Max attachment count is ${config.maxFiles}.`);
    const info = await fs.lstat(resolvedSourcePath);
    if (!info.isFile() || info.isSymbolicLink()) throw userError("unsupported_attachment", "Поддерживаются только обычные файлы, без ссылок.", `Rejected attachment path ${sourcePath}.`);
    if (info.size > config.maxFileBytes) throw userError("attachment_too_large", "Файл слишком большой.", `${sourcePath} exceeds max file size.`);
    if (this.totalBytes() + info.size > config.maxTotalBytes) throw userError("attachment_total_too_large", "Превышен общий размер вложений.", "Total attachment size limit exceeded.");
    const extension = path.extname(resolvedSourcePath).toLowerCase();
    if (!config.imageExtensions.has(extension) && !config.textExtensions.has(extension) && !config.documentExtensions.has(extension)) {
      throw userError("unsupported_attachment", "Файл не поддерживается.", `Unsupported attachment extension: ${extension || "none"}.`);
    }
    const id = crypto.randomUUID();
    const name = safeName(path.basename(resolvedSourcePath));
    const projectRoot = binding.projectRoot;
    const projectReference = isInside(projectRoot, resolvedSourcePath);
    const liveReference = metadata.deliveryMode !== "embedded_copy";
    const projectRelativePath = projectReference
      ? path.relative(path.resolve(projectRoot), resolvedSourcePath).split(path.sep).join("/")
      : null;
    const pendingDir = path.join(this.root, "pending");
    let stagedPath = resolvedSourcePath;
    if (!projectReference && !liveReference) {
      await fs.mkdir(pendingDir, {recursive: true});
      stagedPath = path.join(pendingDir, `${id}_${name}`);
      await fs.copyFile(resolvedSourcePath, stagedPath, fsConstants.COPYFILE_EXCL);
    }
    const kind = config.imageExtensions.has(extension) ? "image" : config.documentExtensions.has(extension) ? "document" : "text";
    const item = {id, name, extension, kind, size: info.size, sourcePath:resolvedSourcePath, stagedPath, extractedPath: null, status: "ready", delivery:projectReference ? "project_path" : liveReference ? "live_reference" : "embedded_copy", projectId:binding.projectId,contextEpoch:binding.contextEpoch,projectRoot:binding.projectRoot,projectRelativePath, origin: metadata.origin || "manual", ownerCapsuleId: metadata.ownerCapsuleId || null, ownerCapsuleTitle: metadata.ownerCapsuleTitle || null, relativePath: metadata.relativePath || projectRelativePath || null, queueOwner:requestedOwner, persistentDirectory:null};
    try {
      if (kind === "document" && !projectReference && !liveReference) item.extractedPath = await this.extractor.extract(stagedPath, extension, pendingDir, `${id}_${path.basename(name, extension)}`);
    } catch (error) {
      if (!projectReference && !liveReference) await fs.rm(stagedPath, {force: true});
      throw error;
    }
    assertStageOwner(metadata);this.items.set(id, item);
    return this.publicItem(item);
  }

  async stageClipboardImage(dataUrl, metadata = {}) {
    assertStageOwner(metadata);
    const match = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(String(dataUrl || ""));
    if (!match) throw userError("unsupported_attachment", "Буфер обмена не содержит поддерживаемого изображения.", "Clipboard image data URL was invalid.");
    const extension = match[1].toLowerCase() === "jpeg" ? ".jpg" : `.${match[1].toLowerCase()}`;
    const buffer = Buffer.from(match[2], "base64");
    if (buffer.length > config.maxFileBytes) throw userError("attachment_too_large", "Файл слишком большой.", "Clipboard image exceeds max file size.");
    if (this.items.size >= config.maxFiles || this.totalBytes() + buffer.length > config.maxTotalBytes) throw userError("attachment_limit", "Превышен лимит вложений.", "Clipboard image exceeded attachment limits.");
    const id = crypto.randomUUID();
    const pendingDir = path.join(this.root, "pending");
    await fs.mkdir(pendingDir, {recursive: true});
    const name = `clipboard-${new Date().toISOString().replace(/[:.]/g, "-")}${extension}`;
    const stagedPath = path.join(pendingDir, `${id}_${name}`);
    await fs.writeFile(stagedPath, buffer, {flag: "wx"});
    const binding=this.binding(metadata);
    const item = {id, name, extension, kind: "image", size: buffer.length, sourcePath: null, stagedPath, extractedPath: null, status: "ready", delivery:"embedded_copy", projectId:binding.projectId,contextEpoch:binding.contextEpoch,projectRoot:binding.projectRoot,projectRelativePath:null, origin:"clipboard", queueOwner:metadata.queueOwner || null, persistentDirectory:null};
    assertStageOwner(metadata);this.items.set(id, item);
    return this.publicItem(item);
  }

  async prepareForTurn({threadId, owner = null}) {
    const turnDirectory = path.join(this.root, `thread_${safeName(threadId)}`, `turn_${crypto.randomUUID()}`);
    await fs.mkdir(turnDirectory, {recursive: true});
    const result = [];
    for (const item of this.ownedItems(owner)) {
      if (item.delivery === "project_path" || item.delivery === "live_reference") {
        result.push({...item});
        continue;
      }
      const stagedPath = path.join(turnDirectory, `${item.id}_${item.name}`);
      await fs.copyFile(item.stagedPath, stagedPath, fsConstants.COPYFILE_EXCL);
      let extractedPath = null;
      if (item.extractedPath) {
        extractedPath = path.join(turnDirectory, `${item.id}_${path.basename(item.name, item.extension)}.extracted.txt`);
        await fs.copyFile(item.extractedPath, extractedPath, fsConstants.COPYFILE_EXCL);
      }
      result.push({...item, stagedPath, extractedPath});
    }
    for (const item of result) {
      if (item.kind !== "document" || item.extractedPath) continue;
      try {
        item.extractedPath = await this.extractor.extract(item.stagedPath, item.extension, turnDirectory, `${item.id}_${path.basename(item.name, item.extension)}`);
      } catch (error) {
        if (item.delivery !== "live_reference" && item.delivery !== "project_path") throw error;
        item.extractionError = error?.userMessage || error?.message || "Не удалось извлечь текст документа.";
      }
    }
    let inlineBudget = INLINE_TOTAL_BYTES;
    for (const item of result) {
      const readablePath = item.kind === "text" ? item.stagedPath : item.extractedPath;
      if (!readablePath || inlineBudget <= 0) continue;
      try {
        const buffer = await fs.readFile(readablePath);
        const length = Math.min(buffer.length, INLINE_FILE_BYTES, inlineBudget);
        item.inlineText = buffer.subarray(0, length).toString("utf8");
        item.inlineTextTruncated = length < buffer.length;
        inlineBudget -= length;
      } catch (_) {}
    }
    return result;
  }

  claimDraftForQueue(queueId) {
    const claimed = this.ownedItems();
    for (const item of claimed) item.queueOwner = queueId;
    return claimed.map(item => this.publicItem(item));
  }
  reassignOwner(fromOwner, toOwner) {
    for (const item of this.ownedItems(fromOwner)) item.queueOwner = toOwner || null;
    return this.list(toOwner || null);
  }
  async persistOwner(owner, directory, {snapshotProjectReferences = false, snapshotLiveReferences = false} = {}) {
    await fs.mkdir(directory, {recursive: true});
    const records = [];
    for (const item of this.ownedItems(owner)) {
      if ((item.delivery !== "live_reference" || snapshotLiveReferences) && (item.delivery !== "project_path" || snapshotProjectReferences) && item.persistentDirectory !== directory) {
        const durablePath = path.join(directory, `${item.id}_${item.name}`);
        await fs.copyFile(item.stagedPath, durablePath);
        let durableExtracted = null;
        if (item.extractedPath) {
          durableExtracted = path.join(directory, `${item.id}.extracted.txt`);
          await fs.copyFile(item.extractedPath, durableExtracted);
        }
        item.stagedPath = durablePath;
        item.extractedPath = durableExtracted;
        item.persistentDirectory = directory;
        if ((snapshotProjectReferences && item.delivery === "project_path") || (snapshotLiveReferences && item.delivery === "live_reference")) item.delivery = "embedded_copy";
      }
      records.push({...item});
    }
    return records;
  }
  async restoreOwner(owner, records = []) {
    const binding=this.binding();
    for (const record of records) {
      if (!record?.id || this.items.has(record.id)) continue;
      if(binding.projectId&&record.projectId&&binding.projectId!==String(record.projectId))throw userError("attachment_project_mismatch",`Вложение ${record.name||record.id} принадлежит другому проекту.`,`Restored attachment ${record.id} is bound to another project.`,true,{key:"codex.error.attachment_project_mismatch.db6e1eae25d5",args:{name:String(record.name||record.id)}});
      const readablePath = record.delivery === "project_path" ? record.sourcePath : record.stagedPath;
      try { await fs.access(readablePath); } catch (_) { continue; }
      this.items.set(record.id, {...record,projectId:record.projectId||binding.projectId||null,contextEpoch:record.contextEpoch||binding.contextEpoch||null,projectRoot:record.projectRoot||binding.projectRoot||null, queueOwner:owner});
    }
    return this.list(owner);
  }
  records(owner = null) { return this.ownedItems(owner).map(item => ({...item})); }
  removeCapturedLibraryItems(records,{projectId,projectRoot}) {
    const {check,hash,key}=require('./ordinary-library-files');for(const captured of records){const current=this.items.get(captured.id);if(!current)continue;check(!current.queueOwner&&current.projectId===projectId&&current.projectRoot&&key(current.projectRoot)===key(projectRoot)&&hash(JSON.stringify(current))===hash(JSON.stringify(captured)),'CHAT_LIBRARY_CHANGED','Вложение изменилось после команды очистки.');}
    for(const captured of records)this.items.delete(captured.id);
  }
  async validateOwner(owner = null) {
    for (const item of this.ownedItems(owner)) {
      const readablePath = item.delivery === "project_path" || item.delivery === "live_reference" ? item.sourcePath : item.stagedPath;
      let info;
      try { info = await fs.lstat(readablePath); }
      catch (_) { throw userError("attachment_missing",`Прикреплённый файл недоступен: ${item.name}.`,`Attachment disappeared before the turn: ${readablePath}`,true,{key:"codex.error.attachment_missing.036bf4ebbc33",args:{name:String(item.name)}}); }
      if (!info.isFile() || info.isSymbolicLink()) throw userError("unsupported_attachment",`Прикреплённый файл недоступен: ${item.name}.`,`Attachment is no longer a regular file: ${readablePath}`,true,{key:"codex.error.unsupported_attachment.036bf4ebbc33",args:{name:String(item.name)}});
      item.size = info.size;
    }
    return this.list(owner);
  }
  async discardQueue(queueId) {
    const removed = [];
    const directories = new Set();
    for (const item of this.ownedItems(queueId)) { this.items.delete(item.id); if (item.persistentDirectory) directories.add(item.persistentDirectory); removed.push(this.publicItem(item)); }
    for (const directory of directories) await fs.rm(directory, {recursive:true, force:true});
    return removed;
  }
  remove(id) { const item=this.items.get(id),binding=this.binding();if(!item||(binding.projectId?item.projectId!==binding.projectId:Boolean(item.projectId)))return null;this.items.delete(id);return this.publicItem(item); }
  clear(owner = null) { for (const item of this.ownedItems(owner)) this.items.delete(item.id); }
  async cleanup() { this.items.clear(); await fs.rm(this.root, {recursive: true, force: true}); }
  publicItem({sourcePath, stagedPath, extractedPath, queueOwner, persistentDirectory, inlineText, inlineTextTruncated, ...item}) { return {...item, openPath:item.delivery === "project_path" || item.delivery === "live_reference" ? sourcePath : (stagedPath || sourcePath || null)}; }
}

module.exports = {AttachmentService};
