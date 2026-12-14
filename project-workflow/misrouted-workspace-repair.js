"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");

const safeId = value => {
  const id=String(value||"");
  if(!/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(id))throw new Error("Invalid project workspace identity.");
  return id;
};
const digest = value => crypto.createHash("sha256").update(value).digest("hex");
const readJson = async file => JSON.parse(await fs.readFile(file,"utf8"));
const exists = async file => fs.stat(file).then(()=>true,error=>error?.code==="ENOENT"?false:Promise.reject(error));

async function copyVerifiedTree(source,target){
  const stat=await fs.lstat(source);
  const targetStat=await fs.lstat(target).catch(error=>error?.code==="ENOENT"?null:Promise.reject(error));
  if(targetStat?.isSymbolicLink())throw new Error(`Unexpected link in canonical project workspace: ${target}`);
  if(stat.isSymbolicLink())throw new Error(`Unexpected link in project workspace: ${source}`);
  if(stat.isDirectory()){
    if(targetStat&&!targetStat.isDirectory())throw new Error(`Project workspace recovery conflict: ${target}`);
    await fs.mkdir(target,{recursive:true});
    for(const name of (await fs.readdir(source)).sort())await copyVerifiedTree(path.join(source,name),path.join(target,name));
    return;
  }
  if(!stat.isFile())throw new Error(`Unexpected project workspace entry: ${source}`);
  if(targetStat&&!targetStat.isFile())throw new Error(`Project workspace recovery conflict: ${target}`);
  const content=await fs.readFile(source);
  if(await exists(target)){
    const current=await fs.readFile(target);
    if(digest(current)!==digest(content))throw new Error(`Project workspace recovery conflict: ${target}`);
    return;
  }
  await fs.mkdir(path.dirname(target),{recursive:true});
  const temporary=`${target}.${process.pid}.${crypto.randomBytes(5).toString("hex")}.tmp`;
  try{
    await fs.writeFile(temporary,content,{flag:"wx"});
    if(await exists(target)){
      if(digest(await fs.readFile(target))!==digest(content))throw new Error(`Project workspace recovery conflict: ${target}`);
    }else await fs.rename(temporary,target);
  }finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
}

async function copyRevisionReceipts(source,target,workspace){
  const journal=path.join(source,".journal","project-document-operations");
  if(!await exists(journal))return;
  for(const name of await fs.readdir(journal)){
    if(!name.endsWith(".json"))continue;
    const id=safeId(name.slice(0,-5)),file=path.join(journal,name),value=await readJson(file);
    if(value.workspaceId!==workspace||value.operationId!==id)throw new Error(`Misrouted revision receipt belongs to another workspace: ${name}`);
    const revision=path.join(source,"revisions","project-documents",id,"revision.json");
    if(!await exists(revision))throw new Error(`Misrouted revision receipt has no revision: ${name}`);
    await copyVerifiedTree(file,path.join(target,".journal","project-document-operations",name));
  }
}

async function repairMisroutedWorkspace({sourceRoot,targetRoot,projectId,workspaceId,taskIds}){
  const source=path.resolve(sourceRoot),target=path.resolve(targetRoot),owner=safeId(projectId),workspace=safeId(workspaceId);
  if(source===target||!await exists(source))return {recovered:false,taskCount:0};
  if(path.relative(source,target)===""||path.relative(target,source)==="")throw new Error("Project workspace recovery source and target overlap.");
  const marker=path.join(target,"misrouted-workspace-repair.v1.json");
  if(await exists(marker)){
    const completed=await readJson(marker);
    if(completed.schemaVersion!=="MisroutedWorkspaceRepair.v1"||completed.projectId!==owner||completed.workspaceId!==workspace||path.resolve(completed.sourceRoot||"")!==source)throw new Error("Project workspace recovery marker does not match its owner.");
    await copyRevisionReceipts(source,target,workspace);
    return {recovered:false,taskCount:0,alreadyRepaired:true};
  }
  const ids=[...new Set((taskIds||[]).map(safeId))];
  if(!ids.length)return {recovered:false,taskCount:0};
  const sourceManifest=path.join(source,"IDEA_WORKSPACE.json");
  if(await exists(sourceManifest)){
    const record=await readJson(sourceManifest);
    if(record?.metadata?.workspace_id!==workspace&&record?.workspace_id!==workspace)throw new Error("Misrouted workspace belongs to another workspace.");
  }
  if(!await exists(path.join(target,"IDEA_WORKSPACE.json")))throw new Error("Canonical project workspace is missing; recovery needs manual inspection.");
  const inputPackages=new Set();
  let found=0;
  for(const taskId of ids){
    const attachmentSource=path.join(source,"task-attachments",taskId);
    if(await exists(attachmentSource)){
      for(const generation of await fs.readdir(attachmentSource)){
        safeId(generation);
        const manifest=path.join(attachmentSource,generation,"attachment-set.json");
        if(await exists(manifest)){
          const record=await readJson(manifest);
          if(record.projectId!==owner||record.taskId!==taskId)throw new Error(`Misrouted attachment owner mismatch: ${taskId}`);
        }
        const snapshots=path.join(attachmentSource,generation,"input-snapshots");
        if(await exists(snapshots))for(const snapshot of await fs.readdir(snapshots)){
          safeId(snapshot);
          const file=path.join(snapshots,snapshot,"INPUT_SNAPSHOT.json");
          if(!await exists(file))continue;
          const value=await readJson(file);
          if(value.projectId!==owner||value.taskId!==taskId)throw new Error(`Misrouted input owner mismatch: ${taskId}`);
          if(value.packageId)inputPackages.add(safeId(value.packageId));
        }
      }
      await copyVerifiedTree(attachmentSource,path.join(target,"task-attachments",taskId));
      found++;
    }
    const draftSource=path.join(source,"advisor","tasks",taskId);
    if(await exists(draftSource)){
      for(const generation of await fs.readdir(path.join(draftSource,"current")).catch(error=>error?.code==="ENOENT"?[]:Promise.reject(error))) {
        const value=await readJson(path.join(draftSource,"current",generation));
        if(value.taskId!==taskId)throw new Error(`Misrouted draft owner mismatch: ${taskId}`);
      }
      await copyVerifiedTree(draftSource,path.join(target,"advisor","tasks",taskId));
    }
  }
  for(const packageId of inputPackages){
    const packageSource=path.join(source,"accepted-input",packageId);
    if(await exists(packageSource))await copyVerifiedTree(packageSource,path.join(target,"accepted-input",packageId));
  }
  const revisions=path.join(source,"revisions","project-documents");
  if(await exists(revisions))for(const revision of await fs.readdir(revisions)){
    safeId(revision);
    const sourceFile=path.join(revisions,revision,"revision.json");
    if(!await exists(sourceFile))continue;
    const value=await readJson(sourceFile);
    if(value.workspaceId!==workspace)throw new Error(`Misrouted revision belongs to another workspace: ${revision}`);
    await copyVerifiedTree(path.join(revisions,revision),path.join(target,"revisions","project-documents",revision));
  }
  await copyRevisionReceipts(source,target,workspace);
  const temporary=`${marker}.${process.pid}.${crypto.randomBytes(5).toString("hex")}.tmp`;
  try{
    await fs.writeFile(temporary,`${JSON.stringify({schemaVersion:"MisroutedWorkspaceRepair.v1",projectId:owner,workspaceId:workspace,sourceRoot:source,completedAt:new Date().toISOString()})}\n`,{flag:"wx"});
    await fs.rename(temporary,marker);
  }finally{await fs.rm(temporary,{force:true}).catch(()=>{});}
  return {recovered:found>0,taskCount:found};
}

module.exports={repairMisroutedWorkspace,copyVerifiedTree};
