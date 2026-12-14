"use strict";

const fs=require("fs/promises");
const fsSync=require("fs");
const path=require("path");
const crypto=require("crypto");
const {randomUUID}=require("crypto");
const {resolveAttachment,normalizeCanvasState,isInside,cleanRelative}=require("./document-reference-service");
const {safeName,sha256File}=require("./document-collection-service");
const {PACKAGE_FORMAT,PortableProjectService,readPackageManifest}=require("../canvas-addressed/portable-project-service");

function safeParts(value){return String(value||"").replace(/\\/g,"/").split("/").map(safeName).filter(Boolean);}
function idSuffix(id){return crypto.createHash("sha256").update(String(id||"")).digest("hex").slice(0,7);}
function timestamp(date=new Date()){return date.toISOString().replace("T"," ").replace(/:/g,"-").slice(0,19);}
function semanticGroups(state){return (state.layouts||[]).filter(group=>group?.layoutKind==="group"&&group?.isGroup!==false);}
function groupPath(groupsById,id){const result=[],seen=new Set();let current=groupsById.get(String(id));while(current&&!seen.has(String(current.id))){seen.add(String(current.id));result.unshift(safeName(current.title||"Группа"));current=current.parentGroupId?groupsById.get(String(current.parentGroupId)):null;}return result;}
function sha256Text(value){return crypto.createHash("sha256").update(String(value),"utf8").digest("hex");}
async function readPortablePackage(projectRoot){
  try{
    const manifest=JSON.parse(await fs.readFile(path.join(projectRoot,"project-manifest.json"),"utf8"));
    if(manifest?.format===PACKAGE_FORMAT&&manifest?.schemaVersion===1){return {manifest:await readPackageManifest(projectRoot),canonical:true};}
    if(manifest?.format!=="visual-structure-canvas-portable-export"||manifest?.schemaVersion!==2)return null;
    const entry=cleanRelative(manifest?.project?.entry||"project.json");
    if(!entry)return null;
    const entryPath=path.resolve(projectRoot,...entry.split("/"));
    if(!isInside(projectRoot,entryPath))return null;
    const rawState=await fs.readFile(entryPath,"utf8");
    if(manifest?.project?.stateSha256&&sha256Text(rawState)!==manifest.project.stateSha256)return null;
    const state=JSON.parse(rawState);
    if(!state?.canvas||!Array.isArray(state.nodes))return null;
    return {manifest,state};
  }catch(_){return null;}
}

class DocumentExportService{
  constructor({storage,pathsProvider}={}){if(!storage||typeof pathsProvider!=="function")throw new Error("DocumentExportService requires storage and pathsProvider.");this.storage=storage;this.pathsProvider=pathsProvider;this.plans=new Map();this.portable=new PortableProjectService({storage,pathsProvider});}
  async inspect(projectRoot){
    if(this.storage.isCanonical(projectRoot)){const plan=await this.portable.inspect(projectRoot);return {...plan,copies:plan.uniqueBlobs,missing:[]};}
    const paths=this.pathsProvider(projectRoot),state=JSON.parse((await this.storage.loadCanvasProject(projectRoot)).projectJson),groups=semanticGroups(state),groupsById=new Map(groups.map(group=>[String(group.id),group])),items=[],used=new Map(),missing=[];
    for(const node of state.nodes||[])for(const asset of node.attachments||[]){
      const resolved=await resolveAttachment(asset,{projectRoot,storeRoot:paths.store}),memberships=groups.filter(group=>(group.memberIds||group.memberNodeIds||[]).map(String).includes(String(node.id)));
      const normalizedBranches=(memberships.length?memberships.map(group=>groupPath(groupsById,group.id)):[["_Без группы"]]).sort((a,b)=>a.join("/").localeCompare(b.join("/"),"ru"));
      const leaf=safeParts(asset.relativePath||asset.name);if(!leaf.length)leaf.push(safeName(asset.name||"document"));
      const presentations=normalizedBranches.map((branch,index)=>{
        let relative=["capsules","documents",...branch,safeName(node.title||"Капсула"),...leaf].join("/");const key=relative.toLowerCase(),owner=used.get(key);if(owner&&owner!==`${node.id}:${asset.id}`){const parts=relative.split("/"),file=parts.pop(),ext=path.extname(file),base=file.slice(0,file.length-ext.length);relative=[...parts,`${base}-${idSuffix(asset.id)}${ext}`].join("/");}used.set(relative.toLowerCase(),`${node.id}:${asset.id}`);return {relativePath:relative,role:index===0?"canonical":"presentation-copy",groupPath:branch};
      });
      const item={nodeId:String(node.id),assetId:String(asset.id),name:asset.name||asset.relativePath||"document",status:resolved.status,absolutePath:resolved.absolutePath||null,size:resolved.size||0,modifiedMs:resolved.modifiedMs||0,presentations};items.push(item);if(item.status!=="available")missing.push(item);
    }
    const token=randomUUID();this.plans.set(token,{token,projectRoot:path.resolve(projectRoot),project:{id:String(paths.projectUuid||paths.projectId||randomUUID()),title:path.basename(path.resolve(projectRoot))||"Canvas project"},state,items,createdAt:Date.now()});
    return {token,capsules:new Set(items.map(item=>item.nodeId)).size,groups:groups.length,documents:items.length,copies:items.reduce((sum,item)=>sum+item.presentations.length,0),totalBytes:items.reduce((sum,item)=>sum+item.size*item.presentations.length,0),missing:missing.map(item=>({nodeId:item.nodeId,assetId:item.assetId,name:item.name,status:item.status}))};
  }
  async export(projectRoot,token,parentDirectory,{allowMissing=false}={}){
    if(this.portable.plans.has(String(token||""))){const result=await this.portable.export(projectRoot,token,parentDirectory);return {...result,copied:result.uniqueBlobs,skipped:0,manifestEntries:result.files};}
    const plan=this.plans.get(String(token||""));this.plans.delete(String(token||""));if(!plan||plan.projectRoot!==path.resolve(projectRoot)||Date.now()-plan.createdAt>10*60*1000)throw new Error("План экспорта устарел. Выполните проверку ещё раз.");
    const paths=this.pathsProvider(projectRoot),parent=path.resolve(parentDirectory);if(isInside(projectRoot,parent)||isInside(paths.store,parent))throw new Error("Экспорт нельзя создавать внутри текущего проекта или его хранилища Canvas.");
    const base=`${safeName(path.basename(projectRoot)||"Canvas project")} — export — ${timestamp()}`;let destination=path.join(parent,base),suffix=2;while(await fs.access(destination).then(()=>true).catch(()=>false))destination=path.join(parent,`${base} (${suffix++})`);
    const temporary=path.join(parent,`.${path.basename(destination)}.${randomUUID()}.tmp`);await fs.mkdir(temporary,{recursive:false});const exported=normalizeCanvasState(plan.state,{projectRoot,storeRoot:paths.store}),manifest=[];let copied=0,skipped=0;
    try{
      for(const item of plan.items){
        const node=(exported.nodes||[]).find(entry=>String(entry.id)===item.nodeId),asset=(node?.attachments||[]).find(entry=>String(entry.id)===item.assetId);
        if(item.status!=="available"){if(!allowMissing)throw new Error(`Документ ${item.name} недоступен.`);skipped++;if(asset){asset.exportStatus="missing";delete asset.source;delete asset.originalSource;}manifest.push({documentId:item.assetId,capsuleId:item.nodeId,status:"missing"});continue;}
        const info=await fs.stat(item.absolutePath);if(info.size!==item.size||Math.round(info.mtimeMs)!==Math.round(item.modifiedMs))throw new Error(`Документ ${item.name} изменился после предварительной проверки.`);
        const digest=await sha256File(item.absolutePath);
        for(const presentation of item.presentations){const target=path.join(temporary,...presentation.relativePath.split("/"));await fs.mkdir(path.dirname(target),{recursive:true});await fs.copyFile(item.absolutePath,target,fsSync.constants.COPYFILE_EXCL);if(await sha256File(target)!==digest)throw new Error(`Проверка копии ${item.name} не пройдена.`);copied++;manifest.push({documentId:item.assetId,capsuleId:item.nodeId,groupPath:presentation.groupPath,exportPath:presentation.relativePath,size:item.size,sha256:digest,status:"copied",role:presentation.role});}
        if(asset){asset.source={location:"project",path:item.presentations[0].relativePath};delete asset.originalSource;delete asset.managedObjectId;delete asset.sourcePath;delete asset.projectCopyPath;}
      }
      exported.portableExport={schemaVersion:2,exportedAt:new Date().toISOString()};
      const projectJson=`${JSON.stringify(exported,null,2)}\n`;
      const projectManifest={
        format:"visual-structure-canvas-portable-export",
        schemaVersion:2,
        exportedAt:exported.portableExport.exportedAt,
        project:{id:plan.project.id,title:plan.project.title,entry:"project.json",documentsRoot:"capsules/documents",projectFormat:exported.projectFormat,documentReferenceVersion:exported.documentReferenceVersion,stateSha256:sha256Text(projectJson)},
        summary:{capsules:(exported.nodes||[]).length,groups:semanticGroups(exported).length,documents:plan.items.length,copies:manifest.filter(item=>item.status==="copied").length,missing:skipped},
        documents:manifest
      };
      await fs.writeFile(path.join(temporary,"project.json"),projectJson,"utf8");
      await fs.writeFile(path.join(temporary,"project-manifest.json"),`${JSON.stringify(projectManifest,null,2)}\n`,"utf8");
      await fs.writeFile(path.join(temporary,"README.txt"),`Переносимая копия Visual Structure Canvas.\nОткройте всю эту папку кнопкой «Открыть проект».\nГлавный паспорт: project-manifest.json. Состояние Canvas: project.json.\nКанонические документы находятся в capsules/documents. Абсолютные исходные пути удалены.\nПропущено документов: ${skipped}.\n`,"utf8");
      await fs.rename(temporary,destination);return {projectRoot:destination,copied,skipped,documents:plan.items.length,manifestEntries:manifest.length};
    }catch(error){await fs.rm(temporary,{recursive:true,force:true}).catch(()=>{});throw error;}
  }
  async importPortable(packageRoot,destinationStoreRoot,options={}){return this.portable.importPackage(packageRoot,destinationStoreRoot,options);}
}

module.exports={DocumentExportService,groupPath,timestamp,readPortablePackage,sha256Text};
