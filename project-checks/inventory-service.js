"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const DEFAULT_EXCLUDED = new Set([".git", "node_modules", "dist", "out", "coverage", "releases", "artifacts", ".smart-memory-evidence"]);
const TEXT_EXTENSIONS = new Set([".js", ".cjs", ".mjs", ".jsx", ".ts", ".tsx", ".json", ".html", ".css", ".md", ".txt", ".yml", ".yaml", ".xml", ".py", ".cs", ".java", ".go", ".rs", ".php", ".rb", ".sh", ".ps1"]);

function relative(root, candidate) { return path.relative(root, candidate).split(path.sep).join("/"); }

class ScopeInventoryService {
  constructor({maxEntries = 50000, maxReadableBytes = 2 * 1024 * 1024, excludedNames = DEFAULT_EXCLUDED,ignoredRootsProvider=()=>[]} = {}) {
    this.maxEntries = maxEntries;
    this.maxReadableBytes = maxReadableBytes;
    this.excludedNames = new Set(excludedNames);
    this.ignoredRootsProvider=ignoredRootsProvider;
  }

  async scan(projectRoot, {exclusions = []} = {}) {
    const root = path.resolve(projectRoot);
    const physicalRoot=await fs.realpath(root),ignoredRoots=await Promise.all((await this.ignoredRootsProvider(root)||[]).filter(Boolean).map(value=>fs.realpath(value).catch(error=>error.code==="ENOENT"?path.resolve(value):Promise.reject(error))));
    const internalStorage=itemPath=>ignoredRoots.some(ignored=>{const from=path.relative(ignored,path.resolve(physicalRoot,...itemPath.split("/")));return from===""||!from.startsWith("..")&&!path.isAbsolute(from);});
    const entries = [];
    const normalizedExclusions=[...new Set((exclusions||[]).map(value=>String(value||"").trim().replace(/\\/gu,"/").replace(/^\.\//u,"").replace(/\/$/u,"")).filter(Boolean))];
    const userExcluded=itemPath=>normalizedExclusions.some(value=>itemPath===value||itemPath.startsWith(`${value}/`));
    let truncated = false;
    const visit = async directory => {
      let children;
      try { children = await fs.readdir(directory, {withFileTypes:true}); }
      catch (error) { entries.push({path:relative(root, directory), kind:"directory", coverage:"unreadable", error:error.code || "READ_FAILED"}); return; }
      children.sort((a, b) => a.name.localeCompare(b.name));
      for (const child of children) {
        if (entries.length >= this.maxEntries) { truncated = true; return; }
        const absolute = path.join(directory, child.name);
        const itemPath = relative(root, absolute);
        let stat;
        try { stat = await fs.lstat(absolute); }
        catch (error) { entries.push({path:itemPath, kind:"unknown", coverage:"unreadable", error:error.code || "STAT_FAILED"}); continue; }
        if(internalStorage(itemPath)){entries.push({path:itemPath,kind:stat.isDirectory()?"directory":stat.isFile()?"file":"other",coverage:"excluded",reason:"canvas-internal-storage"});continue;}
        if(userExcluded(itemPath)){entries.push({path:itemPath,kind:stat.isDirectory()?"directory":stat.isFile()?"file":stat.isSymbolicLink()?"symlink":"other",coverage:"excluded",reason:"user-excluded",size:stat.isDirectory()?undefined:stat.size});continue;}
        if (stat.isSymbolicLink()) { entries.push({path:itemPath, kind:"symlink", coverage:"unsupported", size:stat.size}); continue; }
        if (stat.isDirectory()) {
          if (this.excludedNames.has(child.name)) { entries.push({path:itemPath, kind:"directory", coverage:"excluded", reason:"generated-or-vendor"}); continue; }
          entries.push({path:itemPath, kind:"directory", coverage:"included"});
          await visit(absolute);
          if (truncated) return;
          continue;
        }
        if (!stat.isFile()) { entries.push({path:itemPath, kind:"other", coverage:"unsupported", size:stat.size}); continue; }
        const extension = path.extname(child.name).toLowerCase();
        if (!TEXT_EXTENSIONS.has(extension) || stat.size > this.maxReadableBytes) {
          entries.push({path:itemPath, kind:"file", coverage:"unsupported", size:stat.size, extension});
          continue;
        }
        try {
          const content = await fs.readFile(absolute);
          entries.push({path:itemPath, kind:"file", coverage:"included", size:stat.size, extension, hash:crypto.createHash("sha256").update(content).digest("hex")});
        } catch (error) {
          entries.push({path:itemPath, kind:"file", coverage:"unreadable", size:stat.size, extension, error:error.code || "READ_FAILED"});
        }
      }
    };
    await visit(root);
    const coverage = {included:0, excluded:0, unsupported:0, unreadable:0, truncated:truncated ? 1 : 0};
    for (const entry of entries) coverage[entry.coverage] = (coverage[entry.coverage] || 0) + 1;
    const fingerprint = crypto.createHash("sha256").update(entries.map(entry => `${entry.path}\0${entry.kind}\0${entry.hash || entry.size || ""}\0${entry.coverage}`).join("\n")).digest("hex");
    return {root, entries, coverage, fingerprint, truncated};
  }
}

module.exports = {ScopeInventoryService, DEFAULT_EXCLUDED, TEXT_EXTENSIONS};
