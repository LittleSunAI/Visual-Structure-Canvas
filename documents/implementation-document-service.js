"use strict";

const fs = require("fs/promises");
const path = require("path");

function isVisibleDocumentName(name) {
  const lower = String(name || "").toLowerCase();
  return lower.endsWith(".md") && lower !== "readme.md" && lower !== "index.md";
}

function titleFromMarkdown(value, fallback) {
  const match = String(value || "").match(/^#\s+(.+?)\s*$/mu);
  return match?.[1]?.trim() || fallback;
}

class ImplementationDocumentService {
  constructor({pathsProvider} = {}) {
    if (typeof pathsProvider !== "function") throw new Error("ImplementationDocumentService requires pathsProvider.");
    this.pathsProvider = pathsProvider;
  }

  root(projectRoot) {
    if (!projectRoot) throw new Error("Проект не выбран.");
    const root = this.pathsProvider(projectRoot)?.implementationDocs;
    if (!root) throw new Error("Папка документов подготовки внедрения недоступна.");
    return path.resolve(root);
  }

  async list(projectRoot) {
    const root = this.root(projectRoot);
    let entries;
    try { entries = await fs.readdir(root, {withFileTypes: true}); }
    catch (error) { if (error?.code === "ENOENT") return []; throw error; }
    const documents = [];
    for (const entry of entries) {
      if (!entry.isFile() || !isVisibleDocumentName(entry.name)) continue;
      const absolutePath = path.join(root, entry.name);
      const info = await fs.lstat(absolutePath);
      if (!info.isFile() || info.isSymbolicLink()) continue;
      const handle = await fs.open(absolutePath, "r");
      let preview = "";
      try {
        const buffer = Buffer.alloc(Math.min(16384, Math.max(1, info.size)));
        const {bytesRead} = await handle.read(buffer, 0, buffer.length, 0);
        preview = buffer.subarray(0, bytesRead).toString("utf8");
      } finally { await handle.close(); }
      documents.push({
        id: entry.name,
        name: entry.name,
        title: titleFromMarkdown(preview, path.basename(entry.name, path.extname(entry.name))),
        size: info.size,
        modifiedAt: info.mtime.toISOString()
      });
    }
    documents.sort((left, right) => Date.parse(right.modifiedAt) - Date.parse(left.modifiedAt) || left.name.localeCompare(right.name, "ru"));
    return documents;
  }

  async resolve(projectRoot, ids) {
    const root = this.root(projectRoot), result = [], seen = new Set();
    for (const rawId of Array.isArray(ids) ? ids : []) {
      const id = String(rawId || "");
      if (!id || path.basename(id) !== id || !isVisibleDocumentName(id)) throw new Error("Выбран недопустимый документ подготовки внедрения.");
      const key = id.toLowerCase();
      if (seen.has(key)) continue;
      const absolutePath = path.resolve(root, id);
      if (path.dirname(absolutePath).toLowerCase() !== root.toLowerCase()) throw new Error("Документ находится вне папки подготовки внедрения.");
      let info;
      try { info = await fs.lstat(absolutePath); }
      catch (error) { if (error?.code === "ENOENT") throw new Error(`Документ «${id}» больше не существует.`); throw error; }
      if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Документ «${id}» недоступен для прикрепления.`);
      seen.add(key); result.push(absolutePath);
    }
    return result;
  }
}

module.exports = {ImplementationDocumentService, isVisibleDocumentName, titleFromMarkdown};
