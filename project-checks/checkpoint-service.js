"use strict";

const fs = require("node:fs/promises");
const nativeFs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const {execFile} = require("node:child_process");
const {promisify} = require("node:util");
const {inside} = require("./method-runner");
const {canonicalHash} = require("./domain");

const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const relativePath = (root, absolute) => path.relative(root, absolute).split(path.sep).join("/");
const depth = value => String(value || "").split("/").filter(Boolean).length;
const stableMtime = value => Number.isFinite(value) ? Math.trunc(value) : null;
const semanticEntry = entry => entry.type === "directory"
  ? {path:entry.path,type:entry.type,mode:entry.mode ?? null,mtimeMs:stableMtime(entry.mtimeMs)}
  : entry.type === "link"
    ? {path:entry.path,type:entry.type,linkTarget:entry.linkTarget || null,targetType:entry.targetType || null,mode:entry.mode ?? null}
    : {path:entry.path,type:entry.type,hash:entry.hash || null,size:Number(entry.size || 0),mode:entry.mode ?? null,mtimeMs:stableMtime(entry.mtimeMs),sparse:entry.sparse ?? null};
const fingerprintEntry = entry => semanticEntry(entry);
const treeFingerprint = entries => canonicalHash(entries.map(fingerprintEntry).sort((a,b)=>a.path.localeCompare(b.path)));
const repositoryBoundaries = entries => [...new Set((entries || []).map(item=>item.path).filter(value=>value!==".git"&&(/(^|\/)\.git$/u.test(value))))].map(value=>value.replace(/\/\.git$/u,""));
async function digestFile(filePath){const hash=crypto.createHash("sha256");for await(const chunk of nativeFs.createReadStream(filePath))hash.update(chunk);return hash.digest("hex");}
const execFileAsync=promisify(execFile);

class ProjectCheckpointService {
  constructor({store, maxBaselineBytes = 2 * 1024 ** 3, maxSessionBytes = 3 * 1024 ** 3, reserveBytes = 64 * 1024 ** 2, evidenceReserveBytes = 128 * 1024 ** 2, statfs = value => fs.statfs(value),exec=execFileAsync,ignoredRootsProvider=()=>[]} = {}) {
    this.store = store;
    this.ignoredRootsProvider=ignoredRootsProvider;
    this.maxBaselineBytes = maxBaselineBytes;
    this.maxSessionBytes = maxSessionBytes;
    this.reserveBytes = reserveBytes;
    this.evidenceReserveBytes = evidenceReserveBytes;
    this.statfs = statfs;
    this.exec=exec;
  }

  async gitPreflight(projectRoot){
    const run=async args=>String((await this.exec("git",args,{cwd:projectRoot,windowsHide:true,maxBuffer:16*1024*1024,encoding:"utf8"})).stdout||"").trim();
    try{
      const repositoryRoot=path.resolve(await run(["rev-parse","--show-toplevel"]));
      if(repositoryRoot!==path.resolve(projectRoot))return {available:true,state:"incomplete",reason:"git-root-mismatch",repositoryRoot};
      const head=await run(["rev-parse","HEAD"]),symbolicRef=await run(["symbolic-ref","-q","HEAD"]).catch(()=>null),gitDir=path.resolve(projectRoot,await run(["rev-parse","--git-dir"])),commonDir=path.resolve(projectRoot,await run(["rev-parse","--git-common-dir"])),indexPath=path.join(gitDir,"index");
      let indexHash=null;try{indexHash=digest(await fs.readFile(indexPath));}catch(error){if(error?.code!=="ENOENT")throw error;}
      const operationFiles=["MERGE_HEAD","REBASE_HEAD","CHERRY_PICK_HEAD","BISECT_LOG"],activeOperations=[];for(const name of operationFiles)if(await fs.stat(path.join(gitDir,name)).then(()=>true,()=>false))activeOperations.push(name);
      const status=await run(["status","--porcelain=v2","-z","--untracked-files=all"]),statusRecords=status.split("\0").filter(Boolean),submodules=(await run(["ls-files","--stage"])).split(/\r?\n/u).filter(line=>line.startsWith("160000 ")).map(line=>line.split("\t")[1]).filter(Boolean),worktreeRaw=await run(["worktree","list","--porcelain"]),worktrees=worktreeRaw.split(/\r?\n\r?\n/u).map(block=>Object.fromEntries(block.split(/\r?\n/u).filter(Boolean).map(line=>{const split=line.indexOf(" ");return split<0?[line,true]:[line.slice(0,split),line.slice(split+1)];}))).filter(item=>item.worktree),sparseCheckout=(await run(["config","--bool","core.sparseCheckout"]).catch(()=>"false"))==="true",sparseCheckoutCone=(await run(["config","--bool","core.sparseCheckoutCone"]).catch(()=>"false"))==="true";
      const staged=statusRecords.some(record=>/^[12u] [^.]/u.test(record)),unstaged=statusRecords.some(record=>/^[12u] .[^.]/u.test(record)),untracked=statusRecords.some(record=>record.startsWith("? "));
      return {available:true,state:activeOperations.length?"incomplete":"captured",repositoryRoot,head,symbolicRef,detached:!symbolicRef,gitDir,commonDir,indexHash,statusHash:digest(Buffer.from(status)),dirty:Boolean(status),staged,unstaged,untracked,activeOperations,submodules,worktrees,worktreeHash:canonicalHash(worktrees),sparseCheckout,sparseCheckoutCone,nestedRepositories:[],capturedAt:new Date().toISOString()};
    }catch(error){return {available:false,state:"unavailable",reason:String(error?.code||"not-a-git-repository"),capturedAt:new Date().toISOString()};}
  }

  async freeBytes(projectRoot) {
    const root = this.store.paths(projectRoot).root;
    await fs.mkdir(root, {recursive:true});
    const value = await this.statfs(root);
    const available = BigInt(value.bavail ?? value.bfree ?? 0) * BigInt(value.bsize ?? value.frsize ?? 0);
    return Number(available > BigInt(Number.MAX_SAFE_INTEGER) ? BigInt(Number.MAX_SAFE_INTEGER) : available);
  }

  async sessionBytes(projectRoot, sessionId) {
    const root = this.store.paths(projectRoot, sessionId).session;
    let total = 0;
    const visit = async directory => {
      let children;
      try { children = await fs.readdir(directory, {withFileTypes:true}); } catch (error) { if (error?.code === "ENOENT") return; throw error; }
      for (const child of children) {
        const target = path.join(directory, child.name);
        if (child.isDirectory()) await visit(target);
        else if (child.isFile()) total += (await fs.stat(target)).size;
      }
    };
    await visit(root);
    return total;
  }

  async assignBudget(projectRoot, sessionId) {
    const freeBytes = await this.freeBytes(projectRoot);
    const sessionLimit = Math.max(0, Math.min(this.maxSessionBytes, freeBytes - this.reserveBytes));
    const baselineLimit = Math.max(0, Math.min(this.maxBaselineBytes, sessionLimit - this.evidenceReserveBytes));
    return {sessionLimit, baselineLimit, reserveBytes:this.reserveBytes, evidenceReserveBytes:this.evidenceReserveBytes, freeBytesAtSetup:freeBytes, measuredAt:new Date().toISOString()};
  }

  async assertStorageBudget(projectRoot, session, {baselineBytes = 0, additionalBytes = 0} = {}) {
    const budget = session.storageBudget || await this.assignBudget(projectRoot, session.sessionId);
    const freeBytes = await this.freeBytes(projectRoot);
    const usedBytes = await this.sessionBytes(projectRoot, session.sessionId);
    if (baselineBytes > budget.baselineLimit) throw Object.assign(new Error("Baseline exceeds the session storage budget."), {code:"BASELINE_STORAGE_BLOCKED",reason:"storage",estimated:baselineBytes,max:budget.baselineLimit,freeBytes});
    const required = usedBytes + baselineBytes + additionalBytes + budget.evidenceReserveBytes;
    if (required > budget.sessionLimit || baselineBytes + additionalBytes + this.reserveBytes > freeBytes) throw Object.assign(new Error("Project check does not have enough storage for this operation."), {code:"SESSION_STORAGE_BLOCKED",reason:"storage",required,sessionLimit:budget.sessionLimit,freeBytes});
    return {...budget,freeBytes,usedBytes,required};
  }

  async previewBaseline(projectRoot, session) {
    const entries=await this.projectEntries(projectRoot),uniqueFiles=new Map();
    for(const item of entries)if(item.type==="file"&&!uniqueFiles.has(item.hash))uniqueFiles.set(item.hash,Number(item.size||0));
    const estimatedBytes=[...uniqueFiles.values()].reduce((sum,size)=>sum+size,0),storage=await this.assertStorageBudget(projectRoot,session,{baselineBytes:estimatedBytes}),git=await this.gitPreflight(projectRoot);if(git.available)git.nestedRepositories=repositoryBoundaries(entries).filter(value=>!(git.submodules||[]).includes(value));
    return {state:"ready",createdAt:new Date().toISOString(),treeFingerprint:treeFingerprint(entries),objectCount:entries.length,fileCount:entries.filter(item=>item.type==="file").length,directoryCount:entries.filter(item=>item.type==="directory").length,linkCount:entries.filter(item=>item.type==="link").length,uniqueBlobCount:uniqueFiles.size,estimatedBytes,storage:{freeBytes:storage.freeBytes,usedBytes:storage.usedBytes,required:storage.required,sessionLimit:storage.sessionLimit,baselineLimit:storage.baselineLimit,reserveBytes:storage.reserveBytes,evidenceReserveBytes:storage.evidenceReserveBytes},git};
  }

  validateRelative(projectRoot, value, code = "INVALID_BASELINE_PATH") {
    const relative = String(value || "").replace(/\\/gu, "/");
    const absolute = path.resolve(projectRoot, ...relative.split("/"));
    if (!relative || relative.startsWith("/") || !inside(projectRoot, absolute)) throw Object.assign(new Error("Checkpoint path escapes project root."), {code,path:relative});
    return {relative,absolute};
  }

  async protectedStorageRoots(projectRoot){
    const root=await fs.realpath(projectRoot),candidates=[this.store.paths(projectRoot).root,...await this.ignoredRootsProvider(projectRoot)||[]],protectedRoots=[];
    for(const candidate of candidates.filter(Boolean)){
      const physical=await fs.realpath(candidate).catch(error=>error.code==="ENOENT"?path.resolve(candidate):Promise.reject(error)),relative=path.relative(root,physical);
      if(relative==="")throw Object.assign(new Error("Native Canvas storage cannot be a source baseline target."),{code:"BASELINE_NATIVE_STORAGE_TARGET"});
      if(!relative.startsWith("..")&&!path.isAbsolute(relative))protectedRoots.push(physical);
    }
    return {root,protectedRoots};
  }
  async projectEntries(projectRoot, {includeContent = false, session = null} = {}) {
    const root = path.resolve(projectRoot), entries = [];
    const {root:physicalRoot,protectedRoots}=await this.protectedStorageRoots(root);
    const visit = async directory => {
      const children = await fs.readdir(directory, {withFileTypes:true});
      children.sort((a,b)=>a.name.localeCompare(b.name));
      for (const child of children) {
        const physical=path.resolve(physicalRoot,path.relative(root,path.join(directory,child.name)));
        if(protectedRoots.some(protectedRoot=>inside(protectedRoot,physical)))continue;
        const absolute = path.join(directory, child.name), info = await fs.lstat(absolute), item = {
          path:relativePath(root, absolute),
          type:info.isSymbolicLink() ? "link" : info.isDirectory() ? "directory" : info.isFile() ? "file" : "unsupported",
          mode:info.mode, mtimeMs:info.mtimeMs, birthtimeMs:info.birthtimeMs, size:info.size,
          sparse:Number.isFinite(info.blocks) ? info.blocks * 512 < info.size : null
        };
        if (item.type === "unsupported") throw Object.assign(new Error(`Baseline cannot preserve ${item.path}.`), {code:"BASELINE_UNSUPPORTED_OBJECT",path:item.path});
        if (item.type === "link") {
          item.linkTarget = await fs.readlink(absolute);
          const resolvedTarget = path.resolve(path.dirname(absolute),item.linkTarget);
          if (!inside(root,resolvedTarget)) item.targetType = "external";
          else try { const target = await fs.stat(absolute); item.targetType = target.isDirectory() ? "directory" : target.isFile() ? "file" : "other"; }
          catch (_) { item.targetType = "missing"; }
        } else if (item.type === "file") {
          let content=null,blob=null,fileHash=null;
          try {
            if(includeContent&&session&&this.store.putFileBlob)blob=await this.store.putFileBlob(root,session.sessionId,absolute);
            else if(includeContent)content=await fs.readFile(absolute);
            else fileHash=await digestFile(absolute);
          } catch (error) { throw Object.assign(new Error(`Baseline cannot read ${item.path}.`), {code:"BASELINE_INCOMPLETE",cause:error,path:item.path}); }
          const after = await fs.lstat(absolute);
          if (!after.isFile() || after.size !== info.size || after.mtimeMs !== info.mtimeMs) throw Object.assign(new Error(`Baseline source changed while reading ${item.path}.`), {code:"BASELINE_UNSTABLE",path:item.path});
          item.hash = blob?.hash||fileHash||digest(content);
          if (includeContent) {
            if (!session) throw new Error("A session is required to capture checkpoint content.");
            blob ||= await this.store.putBlob(projectRoot, session.sessionId, content);
            if (blob.hash !== item.hash) throw Object.assign(new Error("Baseline read-back failed."), {code:"BASELINE_CORRUPT",path:item.path});
            item.blobHash = blob.hash;
          }
        } else if (item.type === "directory") await visit(absolute);
        entries.push(item);
      }
    };
    await visit(root);
    return entries.sort((a,b)=>a.path.localeCompare(b.path));
  }

  async projectFiles(projectRoot) { return (await this.projectEntries(projectRoot)).filter(item => item.type === "file"); }

  async createBaseline(projectRoot, session, inventory) {
    let scanned = await this.projectEntries(projectRoot);
    const estimate=entries=>{const unique=new Map();for(const item of entries.filter(value=>value.type==="file"))if(!unique.has(item.hash))unique.set(item.hash,item.size);return [...unique.values()].reduce((sum,size)=>sum+size,0);};
    let estimated=estimate(scanned);
    await this.assertStorageBudget(projectRoot, session, {baselineBytes:estimated});
    const baseline = {schemaVersion:2,state:"creating",createdAt:new Date().toISOString(),projectFingerprint:inventory?.fingerprint || null,totalBytes:estimated,entries:[],files:[],captureAttempts:0};
    await this.store.writeBaseline(projectRoot, session.sessionId, baseline);
    let stable=false;
    for(let attempt=1;attempt<=3;attempt+=1){
      estimated=estimate(scanned);await this.assertStorageBudget(projectRoot,session,{baselineBytes:estimated});
      baseline.captureAttempts=attempt;baseline.totalBytes=estimated;baseline.entries=await this.projectEntries(projectRoot,{includeContent:true,session});
      const confirmed=await this.projectEntries(projectRoot);
      if(treeFingerprint(baseline.entries)===treeFingerprint(confirmed)){stable=true;break;}
      scanned=confirmed;baseline.lastUnstableAt=new Date().toISOString();await this.store.writeBaseline(projectRoot,session.sessionId,baseline);
    }
    if(!stable)throw Object.assign(new Error("Project did not stabilize during the bounded baseline capture."),{code:"BASELINE_UNSTABLE",attempts:baseline.captureAttempts});
    baseline.files = baseline.entries.filter(item=>item.type === "file").map(item=>({path:item.path,hash:item.hash,size:item.size,blobHash:item.blobHash}));
    baseline.treeFingerprint = treeFingerprint(baseline.entries);
    baseline.git=await this.gitPreflight(projectRoot);if(baseline.git.available)baseline.git.nestedRepositories=repositoryBoundaries(baseline.entries).filter(value=>!(baseline.git.submodules||[]).includes(value));
    baseline.state = "verified"; baseline.verifiedAt = new Date().toISOString();
    await this.store.writeBaseline(projectRoot, session.sessionId, baseline);
    return baseline;
  }

  baselineEntries(baseline) {
    if (Array.isArray(baseline?.entries)) return baseline.entries;
    return (baseline?.files || []).map(item => ({...item,type:"file",blobHash:item.blobHash || item.hash,mode:null,mtimeMs:null,sparse:null}));
  }

  async assertStepPreconditions(projectRoot, session, step) {
    if (session.baseline?.state !== "verified") throw Object.assign(new Error("A verified campaign baseline is required."), {code:"BASELINE_UNAVAILABLE"});
    if (!step || !["planned","revise"].includes(step.state)) throw Object.assign(new Error("Implementation step is not writable in its current state."), {code:"STEP_STATE_BLOCKED"});
    const writeSet = [...new Set((step.writeSet || []).map(String))];
    if (!writeSet.length || writeSet.length !== (step.writeSet || []).length) throw Object.assign(new Error("Implementation step requires a non-empty unique write set."), {code:"INVALID_STEP_WRITE_SET"});
    const expected = step.expectedHashes || {};
    for (const value of writeSet) {
      const {absolute,relative} = this.validateRelative(projectRoot, value, "INVALID_STEP_WRITE_SET");
      if (!Object.prototype.hasOwnProperty.call(expected, relative)) throw Object.assign(new Error(`Expected hash is missing for ${relative}.`), {code:"STEP_EXPECTED_HASH_REQUIRED",path:relative});
      let info = null; try { info = await fs.lstat(absolute); } catch (error) { if (error?.code !== "ENOENT") throw error; }
      if (expected[relative] == null) {
        if (info) throw Object.assign(new Error(`Expected new path already exists: ${relative}.`), {code:"STEP_EXPECTED_HASH_MISMATCH",path:relative});
        continue;
      }
      if (!info?.isFile()) throw Object.assign(new Error(`Expected file is missing or changed: ${relative}.`), {code:"STEP_EXPECTED_HASH_MISMATCH",path:relative});
      const actual = digest(await fs.readFile(absolute));
      if (actual !== expected[relative]) throw Object.assign(new Error(`Expected hash changed for ${relative}.`), {code:"STEP_EXPECTED_HASH_MISMATCH",path:relative,expected:expected[relative],actual});
    }
    const active = (session.implementationPlan?.steps || []).filter(item => item.stepId !== step.stepId && item.state === "executing");
    const overlaps = (left,right) => (left || []).some(item => (right || []).includes(item));
    if (active.some(item => overlaps(item.writeSet,writeSet) || overlaps(item.resourceSet,step.resourceSet))) throw Object.assign(new Error("Implementation step write/resource set is locked."), {code:"STEP_RESOURCE_LOCKED"});
    return true;
  }

  async mutationManifest(projectRoot, baseline,currentEntries=null) {
    const current = currentEntries||await this.projectEntries(projectRoot), before = new Map(this.baselineEntries(baseline).map(item=>[item.path,item])), mutations = [];
    for (const item of current) {
      const original = before.get(item.path), left = original ? semanticEntry(original) : null, right = semanticEntry(item);
      if (!original || canonicalHash(left) !== canonicalHash(right)) mutations.push({path:item.path,beforeHash:original?.hash || null,afterHash:item.hash || null,beforeType:original?.type || null,afterType:item.type,kind:original ? "modified" : "added"});
      before.delete(item.path);
    }
    for (const original of before.values()) mutations.push({path:original.path,beforeHash:original.hash || null,afterHash:null,beforeType:original.type,afterType:null,kind:"deleted"});
    return mutations.sort((a,b)=>a.path.localeCompare(b.path));
  }

  async removeEntry(target, info = null) {
    const value = info || await fs.lstat(target).catch(error=>error?.code === "ENOENT" ? null : Promise.reject(error));
    if (!value) return;
    if (value.isDirectory() && !value.isSymbolicLink()) await fs.rm(target,{recursive:true,force:true,maxRetries:3,retryDelay:20});
    else await fs.unlink(target);
  }

  async applyManifest(projectRoot, session, entries) {
    const root = path.resolve(projectRoot), targetPaths = new Set(entries.map(item=>item.path));
    const {root:physicalRoot,protectedRoots}=await this.protectedStorageRoots(root);
    for(const item of entries)if(protectedRoots.some(protectedRoot=>inside(protectedRoot,path.resolve(physicalRoot,...item.path.split("/")))))throw Object.assign(new Error("Baseline includes native Canvas storage."),{code:"BASELINE_INCLUDES_NATIVE_STORAGE",path:item.path});
    const current = await this.projectEntries(root);
    for(const item of current)if(!targetPaths.has(item.path)&&item.type==="directory"&&protectedRoots.some(protectedRoot=>inside(path.resolve(physicalRoot,...item.path.split("/")),protectedRoot)))throw Object.assign(new Error("Restore would delete a native storage parent."),{code:"BASELINE_NATIVE_STORAGE_PARENT",path:item.path});
    for (const item of current.sort((a,b)=>depth(b.path)-depth(a.path))) if (!targetPaths.has(item.path)) await this.removeEntry(path.resolve(root,...item.path.split("/")));
    for (const item of entries.sort((a,b)=>depth(a.path)-depth(b.path))) {
      const {absolute} = this.validateRelative(root,item.path,"INVALID_RESTORE_PATH");
      let existing = null; try { existing = await fs.lstat(absolute); } catch (error) { if (error?.code !== "ENOENT") throw error; }
      const sameType = existing && ((item.type === "file" && existing.isFile() && !existing.isSymbolicLink()) || (item.type === "directory" && existing.isDirectory() && !existing.isSymbolicLink()) || (item.type === "link" && existing.isSymbolicLink()));
      if (existing && !sameType) { await this.removeEntry(absolute,existing); existing = null; }
      if (item.type === "directory") await fs.mkdir(absolute,{recursive:true});
      else if (item.type === "file") {
        await fs.mkdir(path.dirname(absolute),{recursive:true});
        const content = await this.store.readBlob(projectRoot,session.sessionId,item.blobHash || item.hash), temporary = `${absolute}.${process.pid}.${crypto.randomUUID()}.restore`;
        await fs.writeFile(temporary,content,{flag:"wx"});
        if (existing) await fs.unlink(absolute);
        await fs.rename(temporary,absolute);
      } else if (item.type === "link") {
        if (existing) await fs.unlink(absolute);
        await fs.mkdir(path.dirname(absolute),{recursive:true});
        const kind = process.platform === "win32" && item.targetType === "directory" ? "junction" : item.targetType === "directory" ? "dir" : "file";
        await fs.symlink(item.linkTarget,absolute,kind);
      }
    }
    for (const item of entries.filter(value=>value.type !== "link").sort((a,b)=>depth(b.path)-depth(a.path))) {
      const {absolute} = this.validateRelative(root,item.path,"INVALID_RESTORE_PATH");
      if (Number.isInteger(item.mode)) await fs.chmod(absolute,item.mode).catch(error=>{ if (error?.code !== "ENOSYS") throw error; });
      if (Number.isFinite(item.mtimeMs)) await fs.utimes(absolute,new Date(item.mtimeMs),new Date(item.mtimeMs)).catch(error=>{ if (error?.code !== "ENOSYS") throw error; });
    }
  }

  async restore(projectRoot, session, baseline, {dryRun = false,expectedCurrentFingerprint=null} = {}) {
    if (baseline?.state !== "verified") throw Object.assign(new Error("Only a verified baseline can be restored."), {code:"BASELINE_UNAVAILABLE"});
    const {root:physicalRoot,protectedRoots}=await this.protectedStorageRoots(projectRoot);
    for(const item of this.baselineEntries(baseline))if(protectedRoots.some(protectedRoot=>inside(protectedRoot,path.resolve(physicalRoot,...item.path.split("/")))))throw Object.assign(new Error("Baseline includes native Canvas storage; it cannot be restored."),{code:"BASELINE_INCLUDES_NATIVE_STORAGE",path:item.path});
    const current=await this.projectEntries(projectRoot),currentTreeFingerprint=treeFingerprint(current),changes = await this.mutationManifest(projectRoot,baseline,current);
    if(expectedCurrentFingerprint&&currentTreeFingerprint!==expectedCurrentFingerprint)throw Object.assign(new Error("Проект изменился после показа восстановления. Просмотрите актуальную разницу."),{code:"RESTORE_PREVIEW_STALE",nativeEffectNotStarted:true,expectedFingerprint:expectedCurrentFingerprint,actualFingerprint:currentTreeFingerprint});
    if (dryRun) return {state:"dry-run",changes:changes.map(item=>item.path),mutations:changes,currentTreeFingerprint,baselineFingerprint:baseline.treeFingerprint || treeFingerprint(this.baselineEntries(baseline))};
    const rollback = await this.projectEntries(projectRoot,{includeContent:true,session});
    if(expectedCurrentFingerprint&&treeFingerprint(rollback)!==expectedCurrentFingerprint)throw Object.assign(new Error("Проект изменился до первой записи восстановления."),{code:"RESTORE_PREVIEW_STALE",nativeEffectNotStarted:true});
    try {
      await this.applyManifest(projectRoot,session,structuredClone(this.baselineEntries(baseline)));
      const restored = await this.projectEntries(projectRoot), actualFingerprint = treeFingerprint(restored), expectedFingerprint = baseline.treeFingerprint || treeFingerprint(this.baselineEntries(baseline));
      if (actualFingerprint !== expectedFingerprint) throw Object.assign(new Error("Restored project fingerprint does not match the baseline."), {code:"RESTORE_FINGERPRINT_MISMATCH",expectedFingerprint,actualFingerprint});
      return {state:"restored",changes:changes.map(item=>item.path),mutations:changes,expectedFingerprint,actualFingerprint,verified:true};
    } catch (error) {
      try { await this.applyManifest(projectRoot,session,rollback); }
      catch (rollbackError) { throw Object.assign(new Error("Restore failed and the pre-restore tree could not be recovered."), {code:"RESTORE_TRANSACTION_FAILED",cause:error,rollbackError}); }
      throw error;
    }
  }
}

module.exports = {ProjectCheckpointService, digest, treeFingerprint, semanticEntry, repositoryBoundaries};
