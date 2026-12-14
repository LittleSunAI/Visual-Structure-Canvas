"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const {execFile} = require("node:child_process");
const {promisify} = require("node:util");
const {canonicalHash} = require("./domain");
const {digest} = require("./checkpoint-service");
const {writeJsonAtomic} = require("./store");

const execFileAsync = promisify(execFile);

class CampaignCommitService {
  constructor({store, checkpointService, exec = execFileAsync, clock = () => new Date().toISOString()} = {}) { this.store=store;this.checkpointService=checkpointService;this.exec=exec;this.clock=clock; }

  async git(projectRoot,args,{env={}}={}) {
    const result = await this.exec("git",args,{cwd:projectRoot,windowsHide:true,maxBuffer:8*1024*1024,encoding:"utf8",env:{...process.env,...env}});
    return String(result.stdout || "").trim();
  }

  async headContent(projectRoot,relative) {
    try { const result=await this.exec("git",["show",`HEAD:${relative}`],{cwd:projectRoot,windowsHide:true,maxBuffer:64*1024*1024,encoding:null,env:process.env});return Buffer.from(result.stdout); }
    catch (_) { return null; }
  }

  async createGitCommit(projectRoot,session,mutations) {
    const top = path.resolve(await this.git(projectRoot,["rev-parse","--show-toplevel"]));
    if (top !== path.resolve(projectRoot)) throw Object.assign(new Error("Project root is not the Git worktree root."),{code:"GIT_ROOT_MISMATCH"});
    const baselineGit=session.baseline?.git;
    if(baselineGit?.available!==true||baselineGit.state!=="captured")throw Object.assign(new Error("A complete baseline Git preflight is unavailable."),{code:"GIT_BASELINE_INCOMPLETE"});
    const repositoryBoundaries=[...(baselineGit.submodules||[]),...(baselineGit.nestedRepositories||[])];
    const boundaryFor=value=>repositoryBoundaries.find(boundary=>value===boundary||value.startsWith(`${boundary}/`));
    for(const mutation of mutations){const boundary=boundaryFor(mutation.path);if(boundary)throw Object.assign(new Error(`Campaign mutation crosses a nested repository boundary: ${mutation.path}.`),{code:"GIT_REPOSITORY_BOUNDARY",path:mutation.path,boundary});}
    const gitDir = await this.git(projectRoot,["rev-parse","--git-dir"]), operationFiles=["MERGE_HEAD","REBASE_HEAD","CHERRY_PICK_HEAD","BISECT_LOG"];
    for(const name of operationFiles)if(await fs.stat(path.resolve(projectRoot,gitDir,name)).then(()=>true,()=>false))throw Object.assign(new Error("Git has an unfinished operation."),{code:"GIT_OPERATION_ACTIVE"});
    const baseline = new Map(this.checkpointService.baselineEntries(session.baseline).map(item=>[item.path,item]));
    for (const mutation of mutations) {
      const original=baseline.get(mutation.path),head=await this.headContent(projectRoot,mutation.path),headHash=head?digest(head):null;
      if ((original?.type || null) !== (head ? "file" : null) || (original?.hash || null) !== headHash) throw Object.assign(new Error(`Campaign path depends on a dirty Git base: ${mutation.path}.`),{code:"GIT_DIRTY_BASE_DEPENDENCY",path:mutation.path});
      if (mutation.afterType && mutation.afterType !== "file") throw Object.assign(new Error("Typed non-file mutations require a change package."),{code:"GIT_TYPED_MUTATION_UNSUPPORTED"});
      let current=null;try{current=await fs.readFile(path.resolve(projectRoot,...mutation.path.split("/")));}catch(error){if(error?.code!=="ENOENT")throw error;}
      if((current?digest(current):null)!==(mutation.afterHash||null))throw Object.assign(new Error(`Campaign-owned path changed after its recorded mutation: ${mutation.path}.`),{code:"GIT_OWNED_PATH_DIVERGED",path:mutation.path});
    }
    const sessionPaths=this.store.paths(projectRoot,session.sessionId),temporary=await fs.mkdtemp(path.join(sessionPaths.campaign,"git-index-")),indexFile=path.join(temporary,"index"),realHead=await this.git(projectRoot,["rev-parse","HEAD"]);
    if(realHead!==baselineGit.head)throw Object.assign(new Error("Git HEAD changed after the campaign baseline."),{code:"GIT_STATE_CHANGED",baselineHead:baselineGit.head,currentHead:realHead});
    let realIndex=null;try{realIndex=await fs.readFile(path.resolve(projectRoot,gitDir,"index"));}catch(_){}
    const env={GIT_INDEX_FILE:indexFile,GIT_CONFIG_COUNT:"2",GIT_CONFIG_KEY_0:"commit.gpgSign",GIT_CONFIG_VALUE_0:"false",GIT_CONFIG_KEY_1:"core.hooksPath",GIT_CONFIG_VALUE_1:path.join(temporary,"no-hooks")};
    try {
      await this.git(projectRoot,["read-tree","HEAD"],{env});
      if (mutations.length) await this.git(projectRoot,["add","-A","--",...mutations.map(item=>item.path)],{env});
      const tree=await this.git(projectRoot,["write-tree"],{env});
      const commit=await this.git(projectRoot,["commit-tree",tree,"-p",realHead,"-m",`Project Checks ${session.sessionId}`],{env});
      const ref=`refs/vsc/project-checks/${session.sessionId}`;
      if(await this.git(projectRoot,["rev-parse","HEAD"])!==realHead)throw Object.assign(new Error("Git HEAD changed during campaign commit."),{code:"GIT_STATE_CHANGED"});
      let afterIndex=null;try{afterIndex=await fs.readFile(path.resolve(projectRoot,gitDir,"index"));}catch(_){}
      if((realIndex||afterIndex)&&(!realIndex||!afterIndex||!realIndex.equals(afterIndex)))throw Object.assign(new Error("Git index changed during campaign commit."),{code:"GIT_INDEX_CHANGED"});
      await this.git(projectRoot,["update-ref",ref,commit]);
      return {kind:"git-commit",state:"verified",commit,ref,baseHead:realHead,tree,mutationCount:mutations.length,createdAt:this.clock(),headMoved:false,indexChanged:false,hooksRun:false,pushed:false};
    } finally { await fs.rm(temporary,{recursive:true,force:true,maxRetries:3,retryDelay:20}); }
  }

  async createPackage(projectRoot,session,mutations,reason) {
    const packaged=[];
    for(const mutation of mutations){let blobHash=mutation.afterBlobHash||null,size=0;if(mutation.afterType === "file"){if(blobHash){const content=await this.store.readBlob(projectRoot,session.sessionId,blobHash);if(digest(content)!==mutation.afterHash)throw Object.assign(new Error("Recorded campaign blob is corrupt."),{code:"CHANGE_PACKAGE_CORRUPT",path:mutation.path});size=content.length;}else{const content=await fs.readFile(path.resolve(projectRoot,...mutation.path.split("/")));if(digest(content)!==mutation.afterHash)throw Object.assign(new Error("Campaign-owned path diverged before packaging."),{code:"GIT_OWNED_PATH_DIVERGED",path:mutation.path});const blob=await this.store.putBlob(projectRoot,session.sessionId,content);blobHash=blob.hash;size=blob.size;}}packaged.push({...mutation,blobHash,size});}
    const payload={schemaVersion:1,sessionId:session.sessionId,createdAt:this.clock(),baselineFingerprint:session.baseline?.treeFingerprint || null,mutations:packaged,reason:String(reason?.code || reason?.message || reason || "git-unavailable")};
    payload.hash=canonicalHash({...payload,hash:undefined});
    const file=path.join(this.store.paths(projectRoot,session.sessionId).reports,"CHANGE_PACKAGE.json");
    await writeJsonAtomic(file,payload);
    const read=JSON.parse(await fs.readFile(file,"utf8")),hash=read.hash;delete read.hash;
    if(hash!==canonicalHash({...read,hash:undefined}))throw Object.assign(new Error("Change package verification failed."),{code:"CHANGE_PACKAGE_CORRUPT"});
    return {kind:"change-package",state:"verified",hash,path:"reports/CHANGE_PACKAGE.json",mutationCount:mutations.length,reason:payload.reason,createdAt:payload.createdAt};
  }

  async finalize({projectRoot,session}) {
    const mutations=structuredClone(session.campaign?.mutations||[]);
    if(session.baseline?.git?.available!==true||session.baseline.git.state!=="captured")return this.createPackage(projectRoot,session,mutations,{code:session.baseline?.git?.reason||"git-baseline-unavailable"});
    try { return await this.createGitCommit(projectRoot,session,mutations); }
    catch (error) { return this.createPackage(projectRoot,session,mutations,error); }
  }
}

module.exports={CampaignCommitService};
