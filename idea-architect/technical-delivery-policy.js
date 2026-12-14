"use strict";

const fs = require("fs/promises");
const path = require("path");
const {sha256} = require("./atomic-store");
const {headingTitles} = require("./markdown-sections");

const DELIVERY_POLICY = "technical-delivery-v1";
const DESIGN = "final/TECHNICAL_DESIGN.md";
const VERIFICATION = "VERIFICATION.md";
const digest = content => `sha256:${sha256(content)}`;
const isDeliveryPath = relative => relative === DESIGN || relative === VERIFICATION
  || /^components\/(?:[^/]+\/)*[^/]+\.md$/iu.test(relative);

async function componentPaths(root) {
  const files = [];
  async function visit(directory, prefix) {
    const entries = await fs.readdir(directory, {withFileTypes:true}).catch(error => error?.code === "ENOENT" ? [] : Promise.reject(error));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const relative = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await visit(path.join(directory, entry.name), relative);
      else if (entry.isFile() && isDeliveryPath(relative)) files.push(relative);
    }
  }
  await visit(path.join(root, "components"), "components");
  return files.sort();
}

async function readDeliveryDocuments(root, {validate = false} = {}) {
  const result = [];
  const realRoot = await fs.realpath(root);
  for (const relativePath of [DESIGN, VERIFICATION, ...await componentPaths(root)]) {
    const file = path.join(root, ...relativePath.split("/"));
    const stat = await fs.lstat(file).catch(error => error?.code === "ENOENT" ? null : Promise.reject(error));
    if (!stat) {
      if (validate) throw new Error(`Отсутствует технический документ для передачи: ${relativePath}.`);
      continue;
    }
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`Недопустимый технический документ: ${relativePath}.`);
    const realFile = await fs.realpath(file);
    const back = path.relative(realRoot, realFile);
    if (!back || back === ".." || back.startsWith(`..${path.sep}`) || path.isAbsolute(back)) throw new Error(`Технический документ находится вне рабочей области: ${relativePath}.`);
    const content = await fs.readFile(file);
    if (!Buffer.from(content.toString("utf8"), "utf8").equals(content)) throw new Error(`Технический документ не является UTF-8: ${relativePath}.`);
    const text = content.toString("utf8");
    const headings = headingTitles(text);
    if (validate) {
      if (!headings.length || new Set(headings).size !== headings.length) throw new Error(`Заголовки технического документа отсутствуют или неоднозначны: ${relativePath}.`);
      if ([DESIGN, VERIFICATION].includes(relativePath)) {
        const body = text.replace(/^#.+$/mu, "").trim();
        if (!body || /^(?:пока не заполнено|not analyzed yet)\.?$/iu.test(body)) throw new Error(`Технический документ не заполнен: ${relativePath}.`);
      }
    }
    result.push({relative_path:relativePath,content,content_hash:digest(content),size:content.length,headings});
  }
  return result;
}

function reviewedDocuments(documents) {
  return documents.map(({relative_path,content_hash}) => ({relative_path,content_hash}));
}

function assertReviewedDocuments(result, documents) {
  if (result?.delivery_policy !== DELIVERY_POLICY || !Array.isArray(result.reviewed_documents)) {
    throw new Error("Проверьте техническую проработку, чтобы подготовить действующие документы для передачи.");
  }
  const actual = reviewedDocuments(documents);
  if (JSON.stringify(result.reviewed_documents) !== JSON.stringify(actual)) {
    throw new Error("Технические документы изменились после проверки. Повторите проверку текущей версии.");
  }
  return actual;
}

module.exports = {DELIVERY_POLICY, DESIGN, VERIFICATION, isDeliveryPath, readDeliveryDocuments, reviewedDocuments, assertReviewedDocuments};
