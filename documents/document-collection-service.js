"use strict";

const fs=require("fs/promises");
const fsSync=require("fs");
const path=require("path");
const crypto=require("crypto");
const {randomUUID}=require("crypto");
const {resolveAttachment,normalizeCanvasState}=require("./document-reference-service");

function safeName(value){
  const cleaned=String(value||"document").replace(/[<>:"/\\|?*\x00-\x1f]/g,"_").trim().replace(/[. ]+$/g,"");
  return (cleaned||"document").slice(0,100);
}
function sha256File(file){return new Promise((resolve,reject)=>{const hash=crypto.createHash("sha256"),stream=fsSync.createReadStream(file);stream.on("data",chunk=>hash.update(chunk));stream.on("error",reject);stream.on("end",()=>resolve(hash.digest("hex")));});}

class DocumentCollectionService{
  constructor({storage,pathsProvider}={}){if(!storage||typeof pathsProvider!=="function")throw new Error("DocumentCollectionService requires storage and pathsProvider.");this.storage=storage;this.pathsProvider=pathsProvider;this.plans=new Map();}
  async inspect(projectRoot,{nodeIds=null}={}){
    const paths=this.pathsProvider(projectRoot),state=JSON.parse((await this.storage.loadCanvasProject(projectRoot)).projectJson),selected=nodeIds?.length?new Set(nodeIds.map(String)):null,items=[],missing=[];
    for(const node of state.nodes||[]){
      if(selected&&!selected.has(String(node.id)))continue;
      for(const asset of node.attachments||[]){
        // Native capsule documents already belong to the canonical repository.
        // Their legacy attachment is a view, not an external file to collect.
        if(asset.capsuleDocument===true)continue;
        const resolved=await resolveAttachment(asset,{projectRoot,storeRoot:paths.store});
        const record={nodeId:String(node.id),assetId:String(asset.id),name:asset.name||asset.relativePath||"document",status:resolved.status,source:asset.source||null,absolutePath:resolved.absolutePath||null,size:resolved.size||0,modifiedMs:resolved.modifiedMs||0};
        items.push(record);if(resolved.status!=="available")missing.push(record);
      }
    }
    const token=randomUUID(),plan={token,projectRoot:path.resolve(projectRoot),items,createdAt:Date.now()};this.plans.set(token,plan);
    return {token,documents:items.length,available:items.length-missing.length,missing:missing.map(item=>({nodeId:item.nodeId,assetId:item.assetId,name:item.name,status:item.status})),totalBytes:items.reduce((sum,item)=>sum+item.size,0)};
  }
  async collect(projectRoot,token){
    const plan=this.plans.get(String(token||""));this.plans.delete(String(token||""));
    if(!plan||plan.projectRoot!==path.resolve(projectRoot)||Date.now()-plan.createdAt>10*60*1000)throw new Error("План сбора документов устарел. Выполните проверку ещё раз.");
    if(plan.items.some(item=>item.status!=="available"))throw new Error("Не все документы доступны; сбор отменён без изменений.");
    const paths=this.pathsProvider(projectRoot),state=JSON.parse((await this.storage.loadCanvasProject(projectRoot)).projectJson),transactionId=randomUUID(),journal=path.join(paths.documents,"transactions",`${transactionId}.json`),copied=new Set();
    await fs.mkdir(path.dirname(journal),{recursive:true});await fs.writeFile(journal,JSON.stringify({transactionId,status:"staging",startedAt:new Date().toISOString(),items:plan.items.map(item=>({nodeId:item.nodeId,assetId:item.assetId,name:item.name}))},null,2),"utf8");
    try{
      for(const planned of plan.items){
        const node=(state.nodes||[]).find(item=>String(item.id)===planned.nodeId),asset=(node?.attachments||[]).find(item=>String(item.id)===planned.assetId);
        if(!asset)throw new Error(`Документ ${planned.name} изменился после проверки.`);
        const resolved=await resolveAttachment(asset,{projectRoot,storeRoot:paths.store});
        if(resolved.status!=="available"||resolved.size!==planned.size||Math.round(resolved.modifiedMs)!==Math.round(planned.modifiedMs))throw new Error(`Документ ${planned.name} изменился или стал недоступен после проверки.`);
        const digest=await sha256File(resolved.absolutePath),relative=`documents/collected/${digest.slice(0,2)}/${digest}/${safeName(planned.name)}`,target=path.join(paths.store,...relative.split("/"));
        await fs.mkdir(path.dirname(target),{recursive:true});
        try{await fs.copyFile(resolved.absolutePath,target,fsSync.constants.COPYFILE_EXCL);copied.add(relative);}catch(error){if(error?.code!=="EEXIST")throw error;}
        if(await sha256File(target)!==digest)throw new Error(`Контрольная сумма копии ${planned.name} не совпала.`);
        if(asset.source?.location!=="canvas-managed")asset.originalSource=asset.originalSource||asset.source||null;
        asset.source={location:"canvas-managed",path:relative};asset.managedObjectId=digest;delete asset.sourcePath;delete asset.projectCopyPath;
      }
      const normalized=normalizeCanvasState(state,{projectRoot,storeRoot:paths.store}),saved=await this.storage.saveCanvasProject(projectRoot,JSON.stringify(normalized));
      const available=[];for(const node of normalized.nodes||[])for(const asset of node.attachments||[]){const resolved=await resolveAttachment(asset,{projectRoot,storeRoot:paths.store});if(resolved.status==="available")available.push({bindingKey:`${node.id}:${asset.id}`,name:asset.name,relativePath:asset.relativePath||asset.name,sourcePath:resolved.absolutePath});}
      await this.storage.linkDocumentEntries(projectRoot,available,"canvas-link");
      await fs.writeFile(journal,JSON.stringify({transactionId,status:"committed",finishedAt:new Date().toISOString(),copied:[...copied]},null,2),"utf8");
      return {projectJson:saved.projectJson,copied:copied.size,documents:plan.items.length};
    }catch(error){await fs.writeFile(journal,JSON.stringify({transactionId,status:"failed",finishedAt:new Date().toISOString(),error:String(error?.message||error)},null,2),"utf8").catch(()=>{});throw error;}
  }
}

module.exports={DocumentCollectionService,safeName,sha256File};
