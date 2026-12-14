"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const {protectedPathsFor,assertWritableProjectPath}=require("./protected-paths");
const {inside} = require("./method-runner");
const {digest} = require("./checkpoint-service");
const {AtomicJsonStore} = require("../multi-project/atomic-json-store");

class IsolatedStepExecutor {
  constructor({workspaceRootProvider, runTurn, keepWorkspace = false, removeWorkspace = null, preserveContinuation = false} = {}) {
    if (typeof workspaceRootProvider !== "function" || typeof runTurn !== "function") throw new Error("IsolatedStepExecutor requires workspaceRootProvider and runTurn.");
    this.workspaceRootProvider = workspaceRootProvider;
    this.runTurn = runTurn;
    this.keepWorkspace = keepWorkspace;
    this.preserveContinuation = preserveContinuation;
    this.removeWorkspace = removeWorkspace || (target=>fs.rm(target,{recursive:true,force:true,maxRetries:10,retryDelay:100}));
  }

  resolve(root, relative, code = "INVALID_STEP_WRITE_SET") {
    const normalized = String(relative || "").replace(/\\/gu,"/");
    const absolute = path.resolve(root,...normalized.split("/"));
    if (!normalized || normalized.startsWith("/") || !inside(root,absolute)) throw Object.assign(new Error("Step path escapes its allowed root."), {code,path:normalized});
    return {normalized,absolute};
  }

  async seed(projectRoot, workspaceRoot, step) {
    const allowed = new Set((step.writeSet || []).map(value=>this.resolve(projectRoot,value).normalized));
    await fs.mkdir(workspaceRoot,{recursive:true});
    for (const relative of allowed) {
      const source = this.resolve(projectRoot,relative).absolute, target = this.resolve(workspaceRoot,relative).absolute;
      await fs.mkdir(path.dirname(target),{recursive:true});
      let info = null; try { info = await fs.lstat(source); } catch (error) { if (error?.code !== "ENOENT") throw error; }
      if (info) {
        if (!info.isFile() || info.isSymbolicLink()) throw Object.assign(new Error(`Step workspace supports regular files only: ${relative}.`), {code:"STEP_WRITE_TYPE_UNSUPPORTED",path:relative});
        await fs.copyFile(source,target);
      }
    }
    return allowed;
  }

  async listWorkspace(workspaceRoot) {
    const files = [];
    const visit = async directory => {
      for (const entry of await fs.readdir(directory,{withFileTypes:true})) {
        const absolute = path.join(directory,entry.name), relative = path.relative(workspaceRoot,absolute).split(path.sep).join("/");
        const info = await fs.lstat(absolute);
        if (info.isSymbolicLink()) throw Object.assign(new Error(`Step workspace created a link: ${relative}.`), {code:"STEP_WRITE_TYPE_UNSUPPORTED",path:relative});
        if (info.isDirectory()) await visit(absolute);
        else if (info.isFile()) files.push(relative);
        else throw Object.assign(new Error(`Step workspace created an unsupported object: ${relative}.`), {code:"STEP_WRITE_TYPE_UNSUPPORTED",path:relative});
      }
    };
    await visit(workspaceRoot);
    return files.sort();
  }

  async assertExpected(projectRoot, step, relative) {
    const expected = step.expectedHashes?.[relative];
    const target = this.resolve(projectRoot,relative).absolute;
    let current = null; try { current = await fs.readFile(target); } catch (error) { if (error?.code !== "ENOENT") throw error; }
    const actual = current ? digest(current) : null;
    if (actual !== (expected ?? null)) throw Object.assign(new Error(`Expected hash changed before applying ${relative}.`), {code:"STEP_EXPECTED_HASH_MISMATCH",path:relative,expected:expected ?? null,actual});
    return current;
  }

  async apply(projectRoot, workspaceRoot, step, allowed, {sourceHashes=step.expectedHashes||{},protectedPaths=[],mutationIntents=[],saveIntent=null}={}) {
    const workspaceFiles = new Set(await this.listWorkspace(workspaceRoot));
    const unexpected = [...workspaceFiles].filter(item=>!allowed.has(item));
    if (unexpected.length) throw Object.assign(new Error("Executor produced files outside the reviewed write set."), {code:"STEP_WRITE_SET_VIOLATION",paths:unexpected});
    const originals = new Map(), mutations = [], applied = [],changed=[];
    const intentByPath=new Map(mutationIntents.map(item=>[item.path,item]));
    for(const relative of allowed){
      const staged=workspaceFiles.has(relative)?await fs.readFile(this.resolve(workspaceRoot,relative).absolute):null;
      const afterHash=staged===null?null:digest(staged),sourceHash=sourceHashes[relative]??null;
      const intent=intentByPath.get(relative);
      if(intent){
        if(intent.beforeHash!==sourceHash||intent.afterHash!==afterHash)throw Object.assign(new Error(`The saved worker result changed for ${relative}.`),{code:"STEP_WORKSPACE_CHANGED",path:relative});
        await assertWritableProjectPath(projectRoot,relative,protectedPaths);
        const live=await fs.readFile(this.resolve(projectRoot,relative).absolute).catch(error=>error.code==="ENOENT"?null:Promise.reject(error));
        if((live===null?null:digest(live))===afterHash){mutations.push({...intent});continue;}
      }
      // Compare to the copy issued to the worker. A newer live file is not
      // evidence that an unchanged staged file belongs to the worker's diff.
      if(afterHash===sourceHash)continue;
      await assertWritableProjectPath(projectRoot,relative,protectedPaths);changed.push(relative);
      originals.set(relative,await this.assertExpected(projectRoot,{...step,expectedHashes:{...step.expectedHashes,[relative]:sourceHash}},relative));
    }
    try {
      for (const relative of changed) {
        await assertWritableProjectPath(projectRoot,relative,protectedPaths);
        const target = this.resolve(projectRoot,relative).absolute, staged = this.resolve(workspaceRoot,relative).absolute;
        const original=originals.get(relative),live=await fs.readFile(target).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error)),originalHash=original?digest(original):null,liveHash=live?digest(live):null;
        if(liveHash!==originalHash)throw Object.assign(new Error(`Concurrent edit detected immediately before applying ${relative}.`),{code:"STEP_EXPECTED_HASH_MISMATCH",path:relative,expected:originalHash,actual:liveHash});
        if (workspaceFiles.has(relative)) {
          const content = await fs.readFile(staged), before = original, afterHash = digest(content);
          if (before && originalHash === afterHash) continue;
          await saveIntent?.({path:relative,kind:before?"modified":"added",beforeHash:originalHash,afterHash});
          await fs.mkdir(path.dirname(target),{recursive:true});
          const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.step`;
          await fs.writeFile(temporary,content,{flag:"wx"});
          try{await assertWritableProjectPath(projectRoot,relative,protectedPaths);}catch(error){await fs.unlink(temporary).catch(()=>{});throw error;}
          const beforeCommit=await fs.readFile(target).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error)),beforeCommitHash=beforeCommit===null?null:digest(beforeCommit);
          if(beforeCommitHash!==originalHash){await fs.unlink(temporary).catch(()=>{});throw Object.assign(new Error(`Concurrent edit detected before committing ${relative}.`),{code:"STEP_EXPECTED_HASH_MISMATCH",path:relative,expected:originalHash,actual:beforeCommitHash});}
          await fs.rename(temporary,target).catch(async error=>{if(error?.code!=="EEXIST"&&error?.code!=="EPERM")throw error;if(!original){await fs.unlink(temporary).catch(()=>{});throw Object.assign(new Error(`Concurrent file creation detected for ${relative}.`),{code:"STEP_EXPECTED_HASH_MISMATCH",path:relative,expected:null});}const beforeReplace=await fs.readFile(target).catch(value=>value?.code==="ENOENT"?null:Promise.reject(value));if(!beforeReplace||digest(beforeReplace)!==originalHash){await fs.unlink(temporary).catch(()=>{});throw Object.assign(new Error(`Concurrent edit detected before replacing ${relative}.`),{code:"STEP_EXPECTED_HASH_MISMATCH",path:relative,expected:originalHash,actual:beforeReplace?digest(beforeReplace):null});}await fs.unlink(target);await fs.rename(temporary,target);});
          const written=await fs.readFile(target);if(digest(written)!==afterHash)throw Object.assign(new Error(`Applied file changed before verification: ${relative}.`),{code:"STEP_EXPECTED_HASH_MISMATCH",path:relative,expected:afterHash,actual:digest(written)});
          const mutation={path:relative,kind:before?"modified":"added",beforeHash:originalHash,afterHash};mutations.push(mutation);applied.push(mutation);
        } else if (originals.get(relative)) {
          await saveIntent?.({path:relative,kind:"deleted",beforeHash:originalHash,afterHash:null});
          const beforeDelete=await fs.readFile(target).catch(value=>value?.code==="ENOENT"?null:Promise.reject(value));if(!beforeDelete||digest(beforeDelete)!==originalHash)throw Object.assign(new Error(`Concurrent edit detected before deleting ${relative}.`),{code:"STEP_EXPECTED_HASH_MISMATCH",path:relative,expected:originalHash,actual:beforeDelete?digest(beforeDelete):null});
          await fs.unlink(target);
          const mutation={path:relative,kind:"deleted",beforeHash:originalHash,afterHash:null};mutations.push(mutation);applied.push(mutation);
        }
      }
      return mutations;
    } catch (error) {
      const conflicts=[];
      for (const mutation of [...applied].reverse()) {
        try{await assertWritableProjectPath(projectRoot,mutation.path,protectedPaths);}catch{conflicts.push(mutation.path);continue;}
        const target=this.resolve(projectRoot,mutation.path).absolute,current=await fs.readFile(target).catch(value=>value?.code==="ENOENT"?null:Promise.reject(value)),currentHash=current?digest(current):null;
        if(currentHash!==mutation.afterHash){conflicts.push(mutation.path);continue;}
        const content=originals.get(mutation.path);if(content){await fs.mkdir(path.dirname(target),{recursive:true});const temporary=`${target}.${process.pid}.${crypto.randomUUID()}.rollback`;await fs.writeFile(temporary,content,{flag:"wx"});if(current)await fs.unlink(target);await fs.rename(temporary,target);}else await fs.unlink(target).catch(value=>{if(value?.code!=="ENOENT")throw value;});
      }
      if(conflicts.length)throw Object.assign(new Error("Step apply failed and concurrent edits prevented a safe rollback."),{code:"STEP_ROLLBACK_CONFLICT",paths:conflicts,cause:error});
      throw error;
    }
  }

  async run({session,step,projectRoot}) {
    const protectedPaths=protectedPathsFor(session);
    for(const relative of step.writeSet||[])await assertWritableProjectPath(projectRoot,relative,protectedPaths);
    const operation=session.campaign?.activeStep?.commandId;
    const durable=this.preserveContinuation&&Boolean(operation);
    const workspaceId=durable?crypto.createHash("sha256").update(JSON.stringify([session.sessionId,step.stepId,operation])).digest("hex"):`${step.stepId}-${crypto.randomUUID()}`;
    const workspaceRoot = path.join(this.workspaceRootProvider(projectRoot,session),workspaceId);
    const checkpoint=durable?new AtomicJsonStore({filePath:`${workspaceRoot}.json`}):null;
    const saved=await checkpoint?.read(null);
    if(saved?.execution)return saved.execution;
    const allowed=saved?.seeded?new Set((step.writeSet||[]).map(value=>this.resolve(projectRoot,value).normalized)):await this.seed(projectRoot,workspaceRoot,step);
    let sourceHashes=saved?.sourceHashes;
    if(!sourceHashes){
      if(saved?.seeded)sourceHashes={...(step.expectedHashes||{})};
      else{sourceHashes={};for(const relative of allowed){const original=await fs.readFile(this.resolve(workspaceRoot,relative).absolute).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));sourceHashes[relative]=original===null?null:digest(original);}}
    }
    const continuation={...saved,seeded:true,sourceHashes,mutationIntents:saved?.mutationIntents||[]};
    if(checkpoint&&!saved?.seeded)await checkpoint.write(continuation);
    let result=null,primaryError=null,turn=null;
    try {
      turn = saved?.preparedTurn||await this.runTurn({session,step,projectRoot,workspaceRoot,allowedPaths:[...allowed]});
      if(checkpoint&&!saved?.preparedTurn){continuation.preparedTurn={threadId:turn?.threadId||null,turnId:turn?.turnId||null,modelId:turn?.modelId||null,reasoningEffort:turn?.reasoningEffort||null,usage:turn?.usage||null};await checkpoint.write(continuation);}
      const saveIntent=checkpoint?async mutation=>{continuation.mutationIntents=[...continuation.mutationIntents.filter(item=>item.path!==mutation.path),mutation];await checkpoint.write(continuation);}:null;
      const mutations = await this.apply(projectRoot,workspaceRoot,step,allowed,{sourceHashes,protectedPaths:protectedPathsFor(session),mutationIntents:continuation.mutationIntents,saveIntent});
      result={threadId:turn?.threadId || null,turnId:turn?.turnId || null,modelId:turn?.modelId||null,reasoningEffort:turn?.reasoningEffort||null,usage:turn?.usage||null,mutations,workspaceRestricted:true};
      if(checkpoint)await checkpoint.write({...continuation,execution:result});
    } catch(error){if(turn)error.modelRun={threadId:turn?.threadId||null,turnId:turn?.turnId||null,modelId:turn?.modelId||null,reasoningEffort:turn?.reasoningEffort||null,usage:turn?.usage||null};if(durable&&!turn)error.resumableWorkspace=true;primaryError=error;}
    let cleanup=null;
    if(!this.keepWorkspace&&!durable)try{await this.removeWorkspace(workspaceRoot);}catch(error){cleanup={state:"deferred",workspaceId:path.basename(workspaceRoot),code:error?.code||"WORKSPACE_CLEANUP_FAILED",message:String(error?.message||"Temporary workspace cleanup failed.")};}
    if(primaryError){if(cleanup)primaryError.workspaceCleanup=cleanup;throw primaryError;}
    if(cleanup)result.workspaceCleanup=cleanup;
    return result;
  }

  async hasPreparedExecution({session,step,projectRoot}) {
    const operation=session.campaign?.activeStep?.commandId;
    if(!this.preserveContinuation||!operation||!step)return false;
    const workspaceId=crypto.createHash("sha256").update(JSON.stringify([session.sessionId,step.stepId,operation])).digest("hex");
    const checkpoint=new AtomicJsonStore({filePath:path.join(this.workspaceRootProvider(projectRoot,session),`${workspaceId}.json`)});
    try{const saved=await checkpoint.read(null);return saved?.seeded===true&&Boolean(saved.preparedTurn||saved.execution);}catch{return false;}
  }
}

module.exports = {IsolatedStepExecutor};
