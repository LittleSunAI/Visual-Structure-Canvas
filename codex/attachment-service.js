const fs = require("fs/promises");
const {constants: fsConstants} = require("fs");
const path = require("path");
const crypto = require("crypto");
const config = require("./attachment-config");
const {userError} = require("./errors");

function safeName(name) {
  const extension = path.extname(name).toLowerCase();
  const base = path.basename(name, extension).replace(/[^\p{L}\p{N}._ -]/gu, "_").trim().slice(0, 100) || "attachment";
  return `${base}${extension}`;
}

class AttachmentService {
  constructor({userDataPath, extractor}) {
    this.root = path.join(userDataPath, "codex-attachments", `session_${crypto.randomUUID()}`);
    this.extractor = extractor;
    this.items = new Map();
  }

  list() { return [...this.items.values()].map(({sourcePath, ...item}) => ({...item})); }
  takeForTask() {
    const result = [...this.items.values()].map(item => ({
      name: item.name,
      sourcePath: item.stagedPath,
      originalPath: item.sourcePath || null,
      kind: item.kind,
      size: item.size
    }));
    this.items.clear();
    return result;
  }
  totalBytes() { return [...this.items.values()].reduce((sum, item) => sum + item.size, 0); }

  async stageFiles(sourcePaths, metadata = {}) {
    const added = [];
    for (const sourcePath of sourcePaths || []) added.push(await this.stageFile(sourcePath, metadata));
    return added;
  }

  async stageFile(sourcePath, metadata = {}) {
    const normalizedPath = path.resolve(String(sourcePath || "")).toLowerCase();
    const duplicate = [...this.items.values()].find(item => item.sourcePath && path.resolve(item.sourcePath).toLowerCase() === normalizedPath);
    if (duplicate) return this.publicItem(duplicate);
    if (this.items.size >= config.maxFiles) throw userError("attachment_limit", "Превышено количество вложений.", `Max attachment count is ${config.maxFiles}.`);
    const info = await fs.lstat(sourcePath);
    if (!info.isFile() || info.isSymbolicLink()) throw userError("unsupported_attachment", "Поддерживаются только обычные файлы, без ссылок.", `Rejected attachment path ${sourcePath}.`);
    if (info.size > config.maxFileBytes) throw userError("attachment_too_large", "Файл слишком большой.", `${sourcePath} exceeds max file size.`);
    if (this.totalBytes() + info.size > config.maxTotalBytes) throw userError("attachment_total_too_large", "Превышен общий размер вложений.", "Total attachment size limit exceeded.");
    const extension = path.extname(sourcePath).toLowerCase();
    if (!config.imageExtensions.has(extension) && !config.textExtensions.has(extension) && !config.documentExtensions.has(extension)) {
      throw userError("unsupported_attachment", "Файл не поддерживается.", `Unsupported attachment extension: ${extension || "none"}.`);
    }
    const id = crypto.randomUUID();
    const name = safeName(path.basename(sourcePath));
    const pendingDir = path.join(this.root, "pending");
    await fs.mkdir(pendingDir, {recursive: true});
    const stagedPath = path.join(pendingDir, `${id}_${name}`);
    await fs.copyFile(sourcePath, stagedPath, fsConstants.COPYFILE_EXCL);
    const kind = config.imageExtensions.has(extension) ? "image" : config.documentExtensions.has(extension) ? "document" : "text";
    const item = {id, name, extension, kind, size: info.size, sourcePath, stagedPath, extractedPath: null, status: "ready", origin: metadata.origin || "manual", ownerCapsuleId: metadata.ownerCapsuleId || null, ownerCapsuleTitle: metadata.ownerCapsuleTitle || null, relativePath: metadata.relativePath || null};
    try {
      if (kind === "document") item.extractedPath = await this.extractor.extract(stagedPath, extension, pendingDir, `${id}_${path.basename(name, extension)}`);
    } catch (error) {
      await fs.rm(stagedPath, {force: true});
      throw error;
    }
    this.items.set(id, item);
    return this.publicItem(item);
  }

  async stageClipboardImage(dataUrl) {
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
    const item = {id, name, extension, kind: "image", size: buffer.length, sourcePath: null, stagedPath, extractedPath: null, status: "ready"};
    this.items.set(id, item);
    return this.publicItem(item);
  }

  async prepareForTurn({threadId}) {
    const turnDirectory = path.join(this.root, `thread_${safeName(threadId)}`, `turn_${crypto.randomUUID()}`);
    await fs.mkdir(turnDirectory, {recursive: true});
    const result = [];
    for (const item of this.items.values()) {
      const stagedPath = path.join(turnDirectory, `${item.id}_${item.name}`);
      await fs.copyFile(item.stagedPath, stagedPath, fsConstants.COPYFILE_EXCL);
      let extractedPath = null;
      if (item.extractedPath) {
        extractedPath = path.join(turnDirectory, `${item.id}_${path.basename(item.name, item.extension)}.extracted.txt`);
        await fs.copyFile(item.extractedPath, extractedPath, fsConstants.COPYFILE_EXCL);
      }
      result.push({...item, stagedPath, extractedPath});
    }
    return result;
  }

  remove(id) { const item = this.items.get(id); this.items.delete(id); return item ? this.publicItem(item) : null; }
  clear() { this.items.clear(); }
  async cleanup() { this.items.clear(); await fs.rm(this.root, {recursive: true, force: true}); }
  publicItem({sourcePath, stagedPath, extractedPath, ...item}) { return {...item}; }
}

module.exports = {AttachmentService};
