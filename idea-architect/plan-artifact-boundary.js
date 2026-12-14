"use strict";

const fs = require("fs/promises"), path = require("path");
const {writeAtomic, sha256} = require("./atomic-store");

const hash = bytes => `sha256:${sha256(bytes)}`;
const assignedDocument = relative => /^(PLAN\.json|VERIFICATION_PLAN\.json|groups\/[0-9]{2,}\.json)$/.test(relative);

// Model roots and copied input paths never follow junctions or symbolic links.
async function safeFile(root, relative) {
  if (typeof relative !== "string" || !relative || relative.includes("\\") || relative.includes(":")
      || relative.startsWith("/") || relative.split("/").some(part => !part || part === "." || part === "..")) {
    throw Object.assign(new Error(`Unsafe plan artifact path: ${relative}`),{code:"PLAN_PATH_UNSAFE"});
  }
  let current = path.resolve(root);
  for (const part of [null, ...relative.split("/")]) {
    if (part !== null) current = path.join(current, part);
    try {
      if ((await fs.lstat(current)).isSymbolicLink()) throw Object.assign(new Error(`Linked plan artifact is not allowed: ${current}`),{code:"PLAN_PATH_UNSAFE"});
    } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  return current;
}

async function snapshot(root) {
  const files = new Map();
  async function visit(relative = "") {
    const directory = relative ? await safeFile(root, relative) : await safeFile(root, "__root_check__").then(() => path.resolve(root));
    let entries;
    try { entries = await fs.readdir(directory, {withFileTypes:true}); }
    catch (error) { if (error.code === "ENOENT") return; throw error; }
    for (const entry of entries) {
      const child = relative ? `${relative}/${entry.name}` : entry.name;
      const file = await safeFile(root, child);
      if (entry.isDirectory()) await visit(child);
      else if (entry.isFile()) files.set(child, await fs.readFile(file));
    }
  }
  await visit();
  return files;
}

function hashes(files) { return Object.fromEntries([...files].map(([relative, bytes]) => [relative, hash(bytes)])); }
async function assertSnapshot(root, expected) {
  const actual = await snapshot(root);
  if (actual.size !== expected.size || [...expected].some(([relative, bytes]) => !actual.get(relative)?.equals(bytes))) {
    const error = new Error("Проверенный набор документов изменился; результат нельзя принять.");
    error.code = "PLAN_REVIEW_CONTENT_CHANGED";
    throw error;
  }
}

async function copyFiles(root, files) {
  for (const [relative, bytes] of files) await writeAtomic(await safeFile(root, relative), bytes);
}

async function resetCopy(root, files) {
  // Remove stale copies individually after validating the complete existing tree.
  const previous = await snapshot(root);
  for (const relative of previous.keys()) if (!files.has(relative)) await fs.rm(await safeFile(root, relative), {force:true});
  const changed=new Map([...files].filter(([relative,bytes])=>!previous.get(relative)?.equals(bytes)));
  await copyFiles(root, changed);
}

async function artifacts(root, metadata, {source = false} = {}) {
  const files = new Map();
  const relatives = ["PLAN.json", ...(metadata.groups || []).map(group => group.relative_path), "VERIFICATION_PLAN.json"];
  for (const relative of relatives) {
    if (!assignedDocument(relative)) throw new Error(`Unsafe plan document: ${relative}`);
    try { files.set(relative, await fs.readFile(await safeFile(root, relative))); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  if (source) {
    const sourceRoot = await safeFile(root, "source");
    for (const [relative, bytes] of await snapshot(sourceRoot)) files.set(`source/${relative}`, bytes);
  }
  return files;
}

async function assertFiles(root, expected) {
  for (const [relative, bytes] of expected) {
    const current = await fs.readFile(await safeFile(root, relative));
    if (!current.equals(bytes)) {
      const error = new Error(`Проверенный документ изменился: ${relative}.`);
      error.code = "PLAN_REVIEW_CONTENT_CHANGED";
      throw error;
    }
  }
}

module.exports = {assignedDocument, safeFile, snapshot, hashes, hash, assertSnapshot, assertFiles, copyFiles, resetCopy, artifacts};
