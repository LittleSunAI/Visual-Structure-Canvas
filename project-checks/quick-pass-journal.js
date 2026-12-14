"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const {protectedPathsFor,assertWritableProjectPath}=require("./protected-paths");
const {inside} = require("./method-runner");

const hash = value => crypto.createHash("sha256").update(value).digest("hex");

class QuickPassJournal {
  constructor({store}) { this.store = store; }

  async verifyRolledBack(projectRoot, journal) {
    const conflicts = [];
    for (const record of [...(journal?.records || [])].reverse()) {
      const target = path.resolve(projectRoot, record.path);
      if (!inside(projectRoot, target)) throw Object.assign(new Error("Journal path escapes project root."), {code:"INVALID_MUTATION_PATH"});
      let current = null; try { current = await fs.readFile(target); } catch (error) { if (error?.code !== "ENOENT") throw error; }
      if (!current || hash(current) !== record.beforeHash) conflicts.push(record.path);
    }
    return {verified:conflicts.length === 0, conflicts:[...new Set(conflicts)]};
  }

  async previewRollback(projectRoot, journal) {
    const changes = [], conflicts = [];
    for (const record of [...(journal?.records || [])].reverse()) {
      const target = path.resolve(projectRoot, record.path);
      if (!inside(projectRoot, target)) throw Object.assign(new Error("Journal path escapes project root."), {code:"INVALID_MUTATION_PATH"});
      let current = null; try { current = await fs.readFile(target); } catch (error) { if (error?.code !== "ENOENT") throw error; }
      if(current&&hash(current)===record.beforeHash)continue;
      const matches=record.deleted?current===null:Boolean(current)&&hash(current)===record.afterHash;
      if (!matches) conflicts.push(record.path);
      else changes.push(record.path);
    }
    return {state:"dry-run", changes:[...new Set(changes)], conflicts:[...new Set(conflicts)]};
  }

  seriesRecords(journals){
    const byPath=new Map();
    for(const journal of journals||[])for(const record of journal?.records||[]){const existing=byPath.get(record.path);if(existing){existing.afterHash=record.afterHash;existing.deleted=record.deleted===true;existing.lastPass=record.pass;}else byPath.set(record.path,{...record,firstPass:record.pass,lastPass:record.pass});}
    return [...byPath.values()];
  }

  async previewRollbackSeries(projectRoot,journals){
    const changes=[],conflicts=[];
    for(const record of this.seriesRecords(journals)){
      const target=path.resolve(projectRoot,record.path);if(!inside(projectRoot,target))throw Object.assign(new Error("Journal path escapes project root."),{code:"INVALID_MUTATION_PATH"});
      let current=null;try{current=await fs.readFile(target);}catch(error){if(error?.code!=="ENOENT")throw error;}
      if(current&&hash(current)===record.beforeHash)continue;
      const matches=record.deleted?current===null:Boolean(current)&&hash(current)===record.afterHash;if(!matches)conflicts.push(record.path);else changes.push(record.path);
    }
    return {state:"dry-run",changes,conflicts};
  }

  async verifySeriesRolledBack(projectRoot,journals){
    const conflicts=[];
    for(const record of this.seriesRecords(journals)){
      const target=path.resolve(projectRoot,record.path);let current=null;try{current=await fs.readFile(target);}catch(error){if(error?.code!=="ENOENT")throw error;}
      if(!current||hash(current)!==record.beforeHash)conflicts.push(record.path);
    }
    return {verified:conflicts.length===0,conflicts};
  }

  async rollbackSeries(projectRoot,session,journals){
    const preview=await this.previewRollbackSeries(projectRoot,journals);if(preview.conflicts.length)return {state:"attention",changes:preview.changes,conflicts:preview.conflicts,verified:false};
    for(const record of this.seriesRecords(journals)){if(!preview.changes.includes(record.path))continue;const target=path.resolve(projectRoot,record.path),before=await this.store.readBlob(projectRoot,session.sessionId,record.beforeBlob);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,before);}
    const verification=await this.verifySeriesRolledBack(projectRoot,journals);return {state:verification.verified?"rolled-back":"attention",changes:preview.changes,conflicts:verification.conflicts,verified:verification.verified};
  }

  async apply(projectRoot, session, pass, mutations, grant, grantService) {
    const protectedPaths=protectedPathsFor(session);
    const allowed = new Set((session.quickScope?.paths || []).map(value => String(value).replace(/\\/gu, "/")));
    const prepared = [], seen = new Set();
    for (const mutation of mutations || []) {
      const relative = String(mutation.path || "").replace(/\\/gu, "/").replace(/^\.\//u, "");
      await assertWritableProjectPath(projectRoot,relative,protectedPaths);
      const target = path.resolve(projectRoot, ...relative.split("/"));
      if (!inside(projectRoot, target)) throw Object.assign(new Error("Quick pass mutation escapes project root."), {code:"INVALID_MUTATION_PATH"});
      if (!allowed.has(relative)) throw Object.assign(new Error("Quick pass mutation is outside the reviewed scope."), {code:"QUICK_SCOPE_VIOLATION", path:relative});
      if (seen.has(relative)) throw Object.assign(new Error("Quick pass contains duplicate mutation paths."), {code:"DUPLICATE_MUTATION_PATH",path:relative});
      seen.add(relative);
      grantService.assertMatches(grant, {sessionId:session.sessionId, generation:session.generation, scopeHash:session.quickScope?.hash || session.scope.hash, planHash:session.criteriaPlan.hash, capabilities:["quick-write"], sideEffects:mutation.sideEffects || [], mode:"quick"});
      const before = await fs.readFile(target);
      const expected = String(mutation.expectedHash || "").toLowerCase();
      if (!/^[a-f0-9]{64}$/u.test(expected)) throw Object.assign(new Error("Quick pass requires an exact source hash."), {code:"MUTATION_EXPECTED_HASH_REQUIRED", path:mutation.path});
      if (expected !== hash(before)) throw Object.assign(new Error("Quick pass precondition changed."), {code:"MUTATION_CONFLICT", path:mutation.path});
      const deleting=(mutation.sideEffects||[]).includes("deletion");
      prepared.push({mutation,relative,target,before,deleting,next:deleting?null:Buffer.from(String(mutation.content ?? ""), "utf8")});
    }
    const scopeHash=session.quickScope?.hash||session.scope.hash,journal = {sessionId:session.sessionId,pass,scopeHash,planHash:session.criteriaPlan.hash,generation:session.generation,grantId:grant.grantId,state:"applying", records:[], updatedAt:new Date().toISOString()};
    await this.store.writeQuickPassJournal(projectRoot, session.sessionId, journal);
    for (const item of prepared) {
      const {mutation,relative,target,before,deleting,next}=item;
      await assertWritableProjectPath(projectRoot,relative,protectedPathsFor(session));
      const blob = await this.store.putBlob(projectRoot, session.sessionId, before);
      const record={path:relative,beforeHash:hash(before),beforeBlob:blob.hash,afterHash:deleting?null:hash(next),deleted:deleting,grantId:grant.grantId,scopeHash,pass,state:"intent",at:new Date().toISOString()};
      journal.records.push(record);journal.updatedAt=new Date().toISOString();await this.store.writeQuickPassJournal(projectRoot,session.sessionId,journal);
      const assertUnchanged=async()=>{await assertWritableProjectPath(projectRoot,relative,protectedPathsFor(session));const current=await fs.readFile(target).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));if(!current||hash(current)!==record.beforeHash)throw Object.assign(new Error("The project file changed before committing a quick mutation."),{code:"MUTATION_CONFLICT",path:relative});};
      await assertUnchanged();
      if(deleting)await fs.unlink(target);
      else{const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;await fs.writeFile(temporary, next, {flag:"wx"});try{await assertUnchanged();await fs.rename(temporary, target);}catch(error){await fs.unlink(temporary).catch(()=>{});throw error;}}
      record.state="committed";journal.updatedAt=new Date().toISOString();await this.store.writeQuickPassJournal(projectRoot,session.sessionId,journal);
    }
    journal.state="committed";journal.updatedAt=new Date().toISOString();await this.store.writeQuickPassJournal(projectRoot,session.sessionId,journal);return journal;
  }

  async rollback(projectRoot, session, journal) {
    const conflicts = [];
    for (const record of [...(journal.records || [])].reverse()) {
      const target = path.resolve(projectRoot, record.path);
      if (!inside(projectRoot, target)) throw Object.assign(new Error("Journal path escapes project root."), {code:"INVALID_MUTATION_PATH"});
      let current=null;try{current=await fs.readFile(target);}catch(error){if(error?.code!=="ENOENT")throw error;}
      if(current&&hash(current)===record.beforeHash)continue;
      const matches=record.deleted?current===null:Boolean(current)&&hash(current)===record.afterHash;
      if (!matches) { conflicts.push(record.path); continue; }
      const before = await this.store.readBlob(projectRoot, session.sessionId, record.beforeBlob);
      await fs.mkdir(path.dirname(target),{recursive:true});
      await fs.writeFile(target, before);
    }
    const verification = await this.verifyRolledBack(projectRoot, journal);
    return {state:conflicts.length || verification.conflicts.length ? "attention" : "rolled-back", conflicts:[...new Set([...conflicts,...verification.conflicts])], verified:conflicts.length===0&&verification.conflicts.length===0};
  }
}

module.exports = {QuickPassJournal, hash};
