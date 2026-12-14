"use strict";

const fs=require("node:fs/promises");
const fsSync=require("node:fs");
const path=require("node:path");
const crypto=require("node:crypto");
const {compactPhysicalKey,isInside}=require("./project-storage-adapter");
const {copyVerifiedTree}=require("./misrouted-workspace-repair");

const safeId=value=>{
  const id=String(value||"");
  if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(id))throw new Error("Invalid project workflow identity.");
  return id;
};
const readJson=async file=>JSON.parse(await fs.readFile(file,"utf8"));
const readIfPresent=async file=>fs.readFile(file,"utf8").then(JSON.parse,error=>error?.code==="ENOENT"?null:Promise.reject(error));
const entries=async root=>fs.readdir(root,{withFileTypes:true}).then(list=>list.filter(item=>item.isDirectory()&&!item.isSymbolicLink()),error=>error?.code==="ENOENT"?[]:Promise.reject(error));

class ProjectOwnerLayout{
  constructor({dataRoot,storage}){
    if(!path.isAbsolute(String(dataRoot||""))||!storage)throw new Error("Project owner layout requires dataRoot and catalog storage.");
    this.dataRoot=path.resolve(dataRoot);
    this.storage=storage;
    this.owners=new Map();
    this.records=new Map();
    this.globalProjectRoot=path.join(this.dataRoot,"project-workflow","projects");
    this.globalPromptRoot=path.join(this.dataRoot,"project-workflow","workspace-prompts");
    this.globalConversationRoot=path.join(this.dataRoot,"project-workflow","workspace-conversations");
    this.globalReceiptRoot=path.join(this.dataRoot,"project-domain","turn-receipts");
  }

  ownerRoot(projectId){
    const id=safeId(projectId),root=this.owners.get(id)||this.registerConnectedOwner(id);
    if(!root)throw Object.assign(new Error(`Project workflow owner is unknown: ${id}`),{code:"PROJECT_OWNER_UNKNOWN"});
    return root;
  }
  registerConnectedOwner(projectId){
    const id=safeId(projectId),entry=this.storage.registry?.projects?.[id];
    if(!entry)return null;
    const root=path.join(this.dataRoot,"projects",String(entry.storeDir||id));
    if(!isInside(path.join(this.dataRoot,"projects"),root))throw new Error(`Invalid registered storeDir: ${id}`);
    const manifest=JSON.parse(fsSync.readFileSync(path.join(root,"project.json"),"utf8"));
    if(manifest.projectId!==id||entry.projectUuid&&manifest.projectUuid!==entry.projectUuid)throw new Error(`Registered project storage identity mismatch: ${id}`);
    this.owners.set(id,root);
    return root;
  }
  projectIds(){for(const id of Object.keys(this.storage.registry?.projects||{}))this.ownerRoot(id);return [...this.owners.keys()];}
  projectBase(projectId){return path.join(this.ownerRoot(projectId),"project-workflow");}
  projectRecordRoot(projectId){return path.join(this.projectBase(projectId),"projects",compactPhysicalKey(safeId(projectId),"p"));}
  projectRecordRootReadonly(projectId){
    const id=safeId(projectId),root=this.owners.get(id);
    if(!root)throw Object.assign(new Error(`Project workflow owner is not bound: ${id}`),{code:"PROJECT_OWNER_UNKNOWN"});
    return path.join(root,"project-workflow","projects",compactPhysicalKey(id,"p"));
  }
  ownedProjectIdsReadonly(projectId,{ownerRoot=null}={}){
    const id=safeId(projectId),root=this.owners.get(id);
    if(!root)throw Object.assign(new Error(`Project workflow owner is not bound: ${id}`),{code:"PROJECT_OWNER_UNKNOWN"});
    const key=value=>process.platform==='win32'?path.resolve(value).toLowerCase():path.resolve(value);
    if(ownerRoot!==null&&key(root)!==key(ownerRoot))throw Object.assign(new Error('Project workflow owner changed its catalog root.'),{code:'PROJECT_OWNER_UNKNOWN'});
    return [...this.owners].filter(([,owner])=>owner===root).map(([key])=>key).sort();
  }
  catalogProjectIdReadonly(projectId){
    const id=safeId(projectId),root=this.owners.get(id);if(!root)return null;
    const ids=Object.keys(this.storage.registry?.projects||{}).filter(candidate=>this.owners.get(candidate)===root);
    return ids.length===1?ids[0]:null;
  }
  promptRoot(projectId){return path.join(this.projectBase(projectId),"workspace-prompts",safeId(projectId));}
  conversationRoot(projectId){return path.join(this.projectBase(projectId),"workspace-conversations",safeId(projectId));}
  promptRootReadonly(projectId){return path.join(this.#projectBaseReadonly(projectId),'workspace-prompts',safeId(projectId));}
  conversationRootReadonly(projectId){return path.join(this.#projectBaseReadonly(projectId),'workspace-conversations',safeId(projectId));}
  #projectBaseReadonly(projectId){
    const root=this.owners.get(safeId(projectId));if(!root)throw Object.assign(new Error('Native workspace owner is not bound.'),{code:'PROJECT_OWNER_UNKNOWN'});
    return path.join(root,'project-workflow');
  }
  receiptRoot(projectId){return path.join(this.projectBase(projectId),"turn-receipts",safeId(projectId));}
  receiptRootReadonly(projectId){
    const id=safeId(projectId),root=this.owners.get(id);if(!root)throw Object.assign(new Error('Native receipt owner is not bound.'),{code:'PROJECT_OWNER_UNKNOWN'});
    return path.join(root,'project-workflow','turn-receipts',id);
  }
  authorizedProjectFile(file){
    const target=path.resolve(file);
    return this.projectIds().some(id=>isInside(this.projectRecordRoot(id),target));
  }
  relocateReceiptSnapshot(projectId,file){
    const source=path.join(this.globalReceiptRoot,safeId(projectId)),absolute=path.resolve(file);
    if(!isInside(source,absolute))return file;
    return path.join(this.receiptRoot(projectId),path.relative(source,absolute));
  }
  relocateReceiptSnapshotReadonly(projectId,file){
    const source=path.join(this.globalReceiptRoot,safeId(projectId)),absolute=path.resolve(file);
    if(!isInside(source,absolute))return file;
    return path.join(this.receiptRootReadonly(projectId),path.relative(source,absolute));
  }
  bindVariant(projectId,parentProjectId){
    const id=safeId(projectId),parent=safeId(parentProjectId),owner=this.ownerRoot(parent),previous=this.owners.get(id);
    if(previous&&previous!==owner)throw new Error(`Project workflow variant ${id} belongs to another project.`);
    this.owners.set(id,owner);
  }

  async prepare(){
    this.storage.registry=this.storage.loadRegistrySync();
    const registry=this.storage.registry.projects||{};
    for(const [id,entry] of Object.entries(registry)){
      safeId(id);
      const root=path.join(this.dataRoot,"projects",String(entry.storeDir||id));
      if(!isInside(path.join(this.dataRoot,"projects"),root))throw new Error(`Invalid registered storeDir: ${id}`);
      const manifest=await readIfPresent(path.join(root,"project.json"));
      if(manifest?.projectId!==id||entry.projectUuid&&manifest?.projectUuid!==entry.projectUuid)throw new Error(`Registered project storage identity mismatch: ${id}`);
      this.owners.set(id,root);
    }
    const oldRecords=new Map();
    for(const item of await entries(this.globalProjectRoot)){
      const record=await readIfPresent(path.join(this.globalProjectRoot,item.name,"project.json"));
      if(!record)continue;
      const id=safeId(record.projectId);
      if(compactPhysicalKey(id,"p")!==item.name)throw new Error(`Project workflow directory identity mismatch: ${id}`);
      oldRecords.set(id,{record,root:path.join(this.globalProjectRoot,item.name)});
      this.records.set(id,record);
    }
    for(const ownerRoot of new Set(this.owners.values())){
      const root=path.join(ownerRoot,"project-workflow","projects");
      for(const item of await entries(root)){
        const record=await readIfPresent(path.join(root,item.name,"project.json"));
        if(!record)continue;
        const id=safeId(record.projectId);
        if(compactPhysicalKey(id,"p")!==item.name)throw new Error(`Project workflow directory identity mismatch: ${id}`);
        if(this.records.has(id)&&JSON.stringify(this.records.get(id))!==JSON.stringify(record)){
          const marker=path.join(ownerRoot,"project-workflow","owner-layout.v1.json");
          if(!await readIfPresent(marker))throw new Error(`Project workflow record conflict before migration: ${id}`);
        }
        this.records.set(id,record);
      }
    }
    const resolving=new Set();
    const resolve=id=>{
      if(this.owners.has(id))return this.owners.get(id);
      if(resolving.has(id))throw new Error(`Cyclic project workflow parent: ${id}`);
      const parent=this.records.get(id)?.parentProjectId;
      if(!parent)return null;
      resolving.add(id);
      const root=resolve(safeId(parent));
      resolving.delete(id);
      if(root)this.owners.set(id,root);
      return root;
    };
    for(const id of this.records.keys())resolve(id);
    const orphaned=[...this.records.keys()].filter(id=>!this.owners.has(id));
    const byOwner=new Map();
    for(const [id,item] of oldRecords){
      const owner=this.owners.get(id);
      if(!owner)continue;
      if(!byOwner.has(owner))byOwner.set(owner,[]);
      byOwner.get(owner).push({id,root:item.root});
    }
    let migrated=0;
    for(const [ownerRoot,projects] of byOwner){
      const marker=path.join(ownerRoot,"project-workflow","owner-layout.v1.json");
      if(await readIfPresent(marker))continue;
      for(const {id,root} of projects){
        await copyVerifiedTree(root,this.projectRecordRoot(id));
        for(const [oldRoot,newRoot] of [
          [this.globalPromptRoot,this.promptRoot(id)],
          [this.globalConversationRoot,this.conversationRoot(id)],
          [this.globalReceiptRoot,this.receiptRoot(id)]
        ]){
          const source=path.join(oldRoot,id);
          if((await fs.stat(source).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error)))?.isDirectory())await copyVerifiedTree(source,newRoot);
        }
        migrated++;
      }
      await fs.mkdir(path.dirname(marker),{recursive:true});
      const temporary=`${marker}.${process.pid}.${crypto.randomBytes(5).toString("hex")}.tmp`;
      try{
        await fs.writeFile(temporary,`${JSON.stringify({schemaVersion:"ProjectOwnerLayout.v1",projectIds:projects.map(item=>item.id).sort(),completedAt:new Date().toISOString()})}\n`,{flag:"wx"});
        await fs.rename(temporary,marker);
      }finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
    }
    return {migrated,orphaned};
  }
}

module.exports={ProjectOwnerLayout};
