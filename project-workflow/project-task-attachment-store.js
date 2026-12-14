"use strict";

const fs=require("node:fs/promises");
const path=require("node:path");
const crypto=require("node:crypto");
const {writeAtomic,withLock}=require("../idea-architect/atomic-store");

const SET_VERSION="ProjectTaskAttachmentSet.v1";
const SNAPSHOT_VERSION="ProjectTaskInputSnapshot.v1";
const SAFE_ID=/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u;
const HASH=/^sha256:[a-f0-9]{64}$/u;
const EDITABLE=new Set([".md",".txt",".json",".yaml",".yml"]);
const MAX_FILE_BYTES=8*1024*1024;
const MAX_DOCUMENTS=256;

function attachmentError(message,code="PROJECT_TASK_ATTACHMENTS_INVALID"){const error=new Error(message);error.code=code;return error;}
function sha(value){return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;}
function safeId(value,label){const result=String(value||"").trim();if(!SAFE_ID.test(result))throw attachmentError(`${label} is invalid.`);return result;}
function relativePath(value,label="relativePath"){
  const result=String(value||"").replace(/\\/gu,"/");
  if(!result||path.posix.isAbsolute(result)||path.posix.normalize(result)!==result||result.split("/").includes(".."))throw attachmentError(`${label} is unsafe.`);
  return result;
}
function inside(root,relative){const target=path.resolve(root,...relativePath(relative).split("/")),back=path.relative(root,target);if(!back||back.startsWith("..")||path.isAbsolute(back))throw attachmentError("Attachment path escaped its storage root.");return target;}
function canonical(value){if(Array.isArray(value))return value.map(canonical);if(!value||typeof value!=="object")return value;return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));}
function role(relative,sourceStage){
  const stage=String(sourceStage||""),base=path.posix.basename(relative).toUpperCase();
  if(relative.startsWith("plan/VERIFICATION")||relative.includes("verification"))return "verification";
  if(relative.startsWith("plan/"))return "plan";
  if(relative.startsWith("idea/")||base==="SOURCE_IDEA.MD")return "idea";
  if((stage==="TECHNICAL"||stage.startsWith("PLAN_"))&&relative.endsWith(".md"))return "tech";
  if(relative.startsWith("technical/"))return "tech";
  if(base==="DECISIONS.MD"&&stage==="IDEA")return "idea";
  return "supplemental";
}
function format(relative){return path.extname(relative).slice(1).toLowerCase()||"bin";}
function clone(value){return JSON.parse(JSON.stringify(value));}

class ProjectTaskAttachmentStore{
  constructor({documentRoot,now=()=>new Date().toISOString()}={}){
    if(typeof documentRoot!=="string"||!path.isAbsolute(documentRoot))throw attachmentError("An absolute documentRoot is required.");
    this.root=path.join(path.resolve(documentRoot),"task-attachments");this.now=now;
  }

  paths(taskId,generation){const task=safeId(taskId,"taskId");if(!Number.isSafeInteger(generation)||generation<1)throw attachmentError("generation must be positive.");const root=path.join(this.root,task,String(generation));return {root,manifest:path.join(root,"attachment-set.json"),snapshots:path.join(root,"snapshots"),inputs:path.join(root,"input-snapshots")};}

  async prepare({projectId,taskId,generation,implementationSessionId,verified}={}){
    const project=safeId(projectId,"projectId"),session=safeId(implementationSessionId,"implementationSessionId"),paths=this.paths(taskId,generation);
    if(!verified?.manifest||!Array.isArray(verified.documents)||!verified.documents.length||verified.documents.length>MAX_DOCUMENTS)throw attachmentError("Verified implementation package is empty or too large.");
    return withLock(`${paths.root}.lock`,async()=>{
      const current=await this.#readManifest(paths.manifest);
      if(current){if(current.projectId!==project||current.implementationSessionId!==session||current.source.manifestHash!==verified.manifestHash)throw attachmentError("Prepared attachment set conflicts with the existing task generation.","RECONCILE_REQUIRED");return clone(current);}
      const documents=[];
      for(const item of verified.documents){
        const relative=relativePath(item.relativePath),content=Buffer.from(item.content);if(content.length>MAX_FILE_BYTES)throw attachmentError(`Implementation document is too large: ${relative}.`);
        const contentHash=sha(content);if(contentHash!==item.contentHash)throw attachmentError(`Implementation document changed during preparation: ${relative}.`);
        const extension=path.extname(relative).toLowerCase(),snapshotRelative=`snapshots/${contentHash.slice(7)}/${relative}`,snapshotPath=inside(paths.root,snapshotRelative);
        await fs.mkdir(path.dirname(snapshotPath),{recursive:true});const existing=await fs.readFile(snapshotPath).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));if(existing===null)await writeAtomic(snapshotPath,content);else if(!existing.equals(content))throw attachmentError(`Attachment snapshot hash collision: ${relative}.`,`RECONCILE_REQUIRED`);
        documents.push({attachmentId:`attachment-${crypto.createHash("sha256").update(relative).digest("hex").slice(0,24)}`,relativePath:relative,title:String(item.entry?.title||path.basename(relative)),purpose:String(item.entry?.purpose||""),role:role(relative,verified.manifest.source_stage),format:format(relative),size:content.length,required:true,editable:EDITABLE.has(extension),sourcePath:path.join(verified.root,String(verified.manifest.documents_directory||"documents"),...relative.split("/")),sourceHash:contentHash,currentSnapshot:snapshotRelative,currentHash:contentHash,revision:1,origin:"idea-architect",changedInTask:false,updatedAt:this.now()});
      }
      const manifest={schemaVersion:SET_VERSION,projectId:project,taskId:safeId(taskId,"taskId"),generation,revision:1,implementationSessionId:session,source:{packageId:safeId(verified.packageId,"packageId"),manifestHash:verified.manifestHash,manifest:clone(verified.manifest)},documents,createdAt:this.now(),updatedAt:this.now()};
      await writeAtomic(paths.manifest,`${JSON.stringify(manifest,null,2)}\n`);return clone(manifest);
    });
  }

  async read(taskId,generation,{verifyContent=true}={}){
    const paths=this.paths(taskId,generation),manifest=await this.#readManifest(paths.manifest);if(!manifest)return null;this.#validateManifest(manifest,taskId,generation);
    if(verifyContent)for(const item of manifest.documents){const content=await fs.readFile(inside(paths.root,item.currentSnapshot)).catch(error=>{throw attachmentError(`Attachment snapshot is unavailable: ${item.relativePath}.`,error?.code==="ENOENT"?"PROJECT_TASK_ATTACHMENT_MISSING":"PROJECT_TASK_ATTACHMENTS_INVALID");});if(sha(content)!==item.currentHash)throw attachmentError(`Attachment snapshot hash mismatch: ${item.relativePath}.`,"PROJECT_TASK_ATTACHMENT_CHANGED");}
    return clone(manifest);
  }

  async projectDocuments(taskId,generation){const set=await this.read(taskId,generation);if(!set)return [];const paths=this.paths(taskId,generation),result=[];for(const item of set.documents){const sourcePath=inside(paths.root,item.currentSnapshot),content=await fs.readFile(sourcePath,"utf8");result.push({documentId:`attachment:${item.attachmentId}`,attachmentId:item.attachmentId,scope:"attachment",relativePath:item.relativePath,title:item.title,content,revision:item.revision,format:item.format,readOnly:!item.editable,available:true,ownerRole:"attachment",sourcePath,contentHash:item.currentHash,role:item.role,origin:item.origin,changedInTask:item.changedInTask});}return result;}

  async delivery(taskId,generation){const documents=await this.projectDocuments(taskId,generation);return documents.map(item=>({name:item.relativePath.replaceAll("/","__"),sourcePath:item.sourcePath,contentHash:item.contentHash,attachmentId:item.attachmentId,revision:item.revision}));}

  async updateBatch(taskId,generation,{expectedSetRevision,updates=[]}={}){
    if(!Array.isArray(updates)||!updates.length||updates.length>32)throw attachmentError("attachmentUpdates must contain 1 to 32 items.");const paths=this.paths(taskId,generation);
    return withLock(`${paths.root}.lock`,async()=>{
      const current=await this.read(taskId,generation);if(!current)throw attachmentError("Task attachment set is missing.","PROJECT_TASK_ATTACHMENT_MISSING");if(current.revision!==expectedSetRevision)throw attachmentError("Task attachment set revision conflict.","PROJECT_CENTER_REVISION_CONFLICT");
      const byId=new Map(current.documents.map(item=>[item.attachmentId,item])),seen=new Set(),nextDocuments=current.documents.map(item=>({...item}));
      for(const update of updates){const id=safeId(update?.attachmentId,"attachmentId");if(seen.has(id))throw attachmentError(`Duplicate attachment update: ${id}.`);seen.add(id);const source=byId.get(id);if(!source)throw attachmentError(`Attachment does not belong to this task generation: ${id}.`,"PROJECT_CENTER_SCOPE_MISMATCH");if(!source.editable)throw attachmentError(`Attachment is read-only: ${source.relativePath}.`,`PROJECT_CENTER_DOCUMENT_READ_ONLY`);const content=Buffer.from(String(update.content??""),"utf8");if(!content.length||content.length>MAX_FILE_BYTES)throw attachmentError(`Attachment content size is invalid: ${source.relativePath}.`);if(source.format==="json")try{JSON.parse(content.toString("utf8"));}catch(error){throw attachmentError(`${source.relativePath} is not valid JSON: ${error.message}`);}const contentHash=sha(content),nextRevision=source.revision+1,snapshotRelative=`snapshots/${contentHash.slice(7)}/${source.relativePath}`,snapshotPath=inside(paths.root,snapshotRelative);await fs.mkdir(path.dirname(snapshotPath),{recursive:true});const existing=await fs.readFile(snapshotPath).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));if(existing===null)await writeAtomic(snapshotPath,content);else if(!existing.equals(content))throw attachmentError(`Attachment snapshot hash collision: ${source.relativePath}.`,`RECONCILE_REQUIRED`);const index=nextDocuments.findIndex(item=>item.attachmentId===id);nextDocuments[index]={...source,size:content.length,currentSnapshot:snapshotRelative,currentHash:contentHash,revision:nextRevision,changedInTask:true,updatedAt:this.now()};}
      const next={...current,revision:current.revision+1,documents:nextDocuments,updatedAt:this.now()};await writeAtomic(paths.manifest,`${JSON.stringify(next,null,2)}\n`);return clone(next);
    });
  }

  async seal(taskId,generation,{expectedSetRevision}={}){
    const set=await this.read(taskId,generation),paths=this.paths(taskId,generation);if(!set)throw attachmentError("Task attachment set is missing.","PROJECT_TASK_ATTACHMENT_MISSING");if(expectedSetRevision!==undefined&&set.revision!==expectedSetRevision)throw attachmentError("Task attachment set revision conflict.","PROJECT_CENTER_REVISION_CONFLICT");
    const descriptor={schemaVersion:SNAPSHOT_VERSION,projectId:set.projectId,taskId:set.taskId,generation:set.generation,setRevision:set.revision,sourcePackageId:set.source.packageId,sourceManifestHash:set.source.manifestHash,taskRevised:set.documents.some(item=>item.changedInTask),documents:set.documents.map(item=>({attachmentId:item.attachmentId,relativePath:item.relativePath,role:item.role,format:item.format,required:item.required,revision:item.revision,contentHash:item.currentHash}))},snapshotHash=sha(JSON.stringify(canonical(descriptor))),packageId=`task-${snapshotHash.slice(7,47)}`,root=path.join(paths.inputs,snapshotHash.slice(7));
    await fs.mkdir(path.join(root,"documents"),{recursive:true});
    for(const item of set.documents){const source=inside(paths.root,item.currentSnapshot),target=inside(path.join(root,"documents"),item.relativePath);await fs.mkdir(path.dirname(target),{recursive:true});const content=await fs.readFile(source),existing=await fs.readFile(target).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));if(existing===null)await writeAtomic(target,content);else if(!existing.equals(content))throw attachmentError(`Input snapshot conflict: ${item.relativePath}.`,`RECONCILE_REQUIRED`);}
    const source=clone(set.source.manifest),documents=source.documents.map(entry=>{const item=set.documents.find(document=>document.relativePath===entry.relative_path);if(!item)throw attachmentError(`Source manifest document is missing from attachment set: ${entry.relative_path}.`);return {...entry,content_hash:item.currentHash,size:item.size};}),canonicalDocument=String(source.canonical_document||""),canonicalItem=set.documents.find(item=>item.relativePath===canonicalDocument);if(!canonicalItem)throw attachmentError("Canonical document is missing from task attachment set.");const packageManifest={...source,package_id:packageId,canonical_hash:canonicalItem.currentHash,documents,task_input_snapshot:{schema_version:SNAPSHOT_VERSION,source_package_id:set.source.packageId,source_manifest_hash:set.source.manifestHash,set_revision:set.revision,snapshot_hash:snapshotHash,task_revised:descriptor.taskRevised}};
    await writeAtomic(path.join(root,"MANIFEST.json"),`${JSON.stringify(packageManifest,null,2)}\n`);await writeAtomic(path.join(root,"INPUT_SNAPSHOT.json"),`${JSON.stringify({...descriptor,snapshotHash,packageId},null,2)}\n`);return {schemaVersion:SNAPSHOT_VERSION,snapshotHash,packageId,packageRoot:root,setRevision:set.revision,taskRevised:descriptor.taskRevised,documents:clone(descriptor.documents)};
  }

  async #readManifest(file){try{return JSON.parse(await fs.readFile(file,"utf8"));}catch(error){if(error?.code==="ENOENT")return null;throw attachmentError(`Task attachment manifest is damaged: ${error.message}.`,`RECONCILE_REQUIRED`);}}
  #validateManifest(value,taskId,generation){if(value?.schemaVersion!==SET_VERSION||value.taskId!==String(taskId)||value.generation!==generation||!SAFE_ID.test(String(value.projectId||""))||!SAFE_ID.test(String(value.implementationSessionId||""))||!Number.isSafeInteger(value.revision)||value.revision<1||!Array.isArray(value.documents)||!value.documents.length||value.documents.length>MAX_DOCUMENTS||!HASH.test(String(value.source?.manifestHash||"")))throw attachmentError("Task attachment manifest is invalid.","RECONCILE_REQUIRED");for(const item of value.documents){relativePath(item.relativePath);relativePath(item.currentSnapshot,"currentSnapshot");if(!SAFE_ID.test(String(item.attachmentId||""))||!HASH.test(String(item.sourceHash||""))||!HASH.test(String(item.currentHash||""))||!Number.isSafeInteger(item.revision)||item.revision<1)throw attachmentError("Task attachment entry is invalid.","RECONCILE_REQUIRED");}}
}

module.exports={ProjectTaskAttachmentStore,SET_VERSION,SNAPSHOT_VERSION};
