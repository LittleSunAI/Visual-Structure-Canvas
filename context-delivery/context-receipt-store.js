"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const {sha256} = require("./path-policy");

async function writeAtomic(filePath, value) {
  await fs.mkdir(path.dirname(filePath), {recursive:true});
  const temporary = `${filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await fs.writeFile(temporary, value, {encoding:"utf8", flag:"wx"});
  await fs.rename(temporary, filePath);
}

function safeSegment(value) { return String(value || "unknown").replace(/[^A-Za-z0-9._-]+/gu, "_").slice(0, 160) || "unknown"; }

class ContextReceiptStore {
  constructor({rootProvider, clock = () => new Date().toISOString()} = {}) {
    if (typeof rootProvider !== "function") throw new Error("ContextReceiptStore requires rootProvider.");
    this.rootProvider = rootProvider; this.clock = clock;
  }

  async prepare({projectRoot, sessionId, package:delivery}) {
    const root = this.rootProvider(projectRoot, sessionId), assignment = safeSegment(delivery.assignmentId), directory = path.join(root, "prepared", assignment, delivery.contextHash.replace(/^sha256:/u, ""));
    await fs.mkdir(directory, {recursive:true});
    const bootstrapSnapshotPath = path.join(directory, "BOOTSTRAP.txt");
    await writeAtomic(bootstrapSnapshotPath, delivery.bootstrapText).catch(async error => { if (error?.code !== "EEXIST") throw error;const existing=await fs.readFile(bootstrapSnapshotPath,"utf8");if(existing!==delivery.bootstrapText)throw Object.assign(new Error("Prepared bootstrap snapshot conflicts with existing immutable content."),{code:"CONTEXT_SNAPSHOT_CONFLICT"}); });
    const documents = [],captured=delivery._capturedMaterials,attachmentSnapshots=new Map();
    for (let index = 0; index < delivery.documents.length; index += 1) {
      const document = delivery.documents[index], snapshotPath = path.join(directory, `${String(index + 1).padStart(3, "0")}-${safeSegment(document.label)}.txt`);
      let body = "";
      if(captured)body=captured[index].body;
      else if (document.sourcePath) body = await fs.readFile(document.sourcePath, "utf8");
      else {
        const begin = `--- НАЧАЛО ${document.label} ---`, end = `--- КОНЕЦ ${document.label} ---`, start = delivery.bootstrapText.indexOf(begin), finish = delivery.bootstrapText.indexOf(end, start);
        if (start >= 0 && finish >= 0) body = delivery.bootstrapText.slice(start + begin.length, finish).replace(/^\n(?:Источник:.*\n)?/u, "").trimEnd();
      }
      if (sha256(body) !== document.contentHash) throw Object.assign(new Error(`Context material changed before invoke: ${document.label}.`), {code:"CONTEXT_MATERIAL_CHANGED", materialId:document.id});
      await writeAtomic(snapshotPath, body).catch(async error => { if (error?.code !== "EEXIST") throw error;const existing=await fs.readFile(snapshotPath,"utf8");if(sha256(existing)!==document.contentHash)throw Object.assign(new Error(`Prepared material snapshot conflicts with existing immutable content: ${document.label}.`),{code:"CONTEXT_SNAPSHOT_CONFLICT",materialId:document.id}); });
      documents.push({...document, snapshotPath});
      if(captured?.[index]?.sourceBytes&&document.sourcePath){
        const attachmentPath=path.join(directory,`${String(index+1).padStart(3,"0")}-attachment${path.extname(document.sourcePath)}`);
        await writeAtomic(attachmentPath,captured[index].sourceBytes);attachmentSnapshots.set(document.sourcePath,attachmentPath);
      }
    }
    const {_capturedMaterials,...packageData}=delivery;
    const attachments=delivery.attachments.map(item=>attachmentSnapshots.has(item.sourcePath)?{...item,originalSourcePath:item.sourcePath,sourcePath:attachmentSnapshots.get(item.sourcePath)}:item);
    return {...packageData,attachments,readablePaths:[...new Set([...delivery.readablePaths,...attachmentSnapshots.values()])],bootstrapSnapshotPath, documents, preparedAt:this.clock()};
  }

  async commit({projectRoot, sessionId, prepared, threadId, turnId, modelId = null, reasoningEffort = null, promptId = null, promptVersion = null, bootstrapIncluded = true, instructionDelivery = null}) {
    const root = this.rootProvider(projectRoot, sessionId), reference = path.join("turns", safeSegment(threadId), `${safeSegment(turnId)}.json`), filePath = path.join(root, reference);
    const payload = {schemaVersion:"ContextDeliveryReceipt.v1", sessionId:String(sessionId), assignmentId:prepared.assignmentId, role:prepared.role, threadId:String(threadId), turnId:String(turnId), contextHash:prepared.contextHash, bootstrapSnapshotPath:prepared.bootstrapSnapshotPath, bootstrapIncluded:Boolean(bootstrapIncluded), documents:prepared.documents, warnings:prepared.warnings, promptId, promptVersion, modelId, reasoningEffort, instructionDelivery, committedAt:this.clock()};
    try { await writeAtomic(filePath, `${JSON.stringify(payload, null, 2)}\n`); }
    catch (error) {
      if (error?.code !== "EEXIST") throw error;
      const existing = JSON.parse(await fs.readFile(filePath, "utf8"));
      const comparable = value => ({...value, committedAt:null});
      if (JSON.stringify(comparable(existing)) !== JSON.stringify(comparable(payload))) throw Object.assign(new Error("Context receipt already exists with different content."), {code:"CONTEXT_RECEIPT_CONFLICT", reference});
      return {reference:reference.replace(/\\/gu, "/"), payload:existing};
    }
    return {reference:reference.replace(/\\/gu, "/"), payload};
  }

  async list({projectRoot, sessionId}) {
    const root = this.rootProvider(projectRoot, sessionId), turns = path.join(root, "turns"), receipts = [];
    const threads = await fs.readdir(turns, {withFileTypes:true}).catch(error => error?.code === "ENOENT" ? [] : Promise.reject(error));
    for (const thread of threads) {
      if (!thread.isDirectory()) continue;
      const directory = path.join(turns, thread.name), entries = await fs.readdir(directory, {withFileTypes:true});
      for (const entry of entries) {
        if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== ".json") continue;
        const payload = JSON.parse(await fs.readFile(path.join(directory, entry.name), "utf8"));
        receipts.push({reference:path.posix.join("turns", thread.name, entry.name), ...payload});
      }
    }
    return receipts.sort((left, right) => String(left.committedAt || "").localeCompare(String(right.committedAt || "")));
  }
}

module.exports = {ContextReceiptStore, safeSegment};
