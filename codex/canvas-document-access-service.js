"use strict";

const fs=require("fs/promises");
const path=require("path");
const mammoth=require("mammoth");
const pdf=require("pdf-parse");
const {randomUUID}=require("crypto");
const {resolveAttachment}=require("../documents/document-reference-service");
const {CanvasRepository}=require("../canvas-addressed/canvas-repository");
const {ProjectMapDriver}=require("../project-workflow/project-map-driver");

const MAX_READ_BYTES=64*1024;

function stringSet(values){return new Set((values||[]).map(String).filter(Boolean));}
function own(value,key){return Object.prototype.hasOwnProperty.call(value||{},key);}
function text(value){return String(value??"").trim();}
function number(value,fallback){const parsed=Number(value);return Number.isFinite(parsed)?parsed:fallback;}
function clamp(value,min,max,fallback){return Math.max(min,Math.min(max,number(value,fallback)));}
function entitySummary(kind,entity){return {kind,id:String(entity.id),title:text(entity.title)||"Без названия",...(kind==="capsule"?{category:text(entity.category)||undefined,type:text(entity.type)||undefined}:{description:text(entity.description)||undefined,memberCount:Array.isArray(entity.memberIds)?entity.memberIds.length:0,parentGroupId:text(entity.parentGroupId)||null})};}
function publicAttachment(asset){
  return {id:String(asset?.id||""),name:String(asset?.name||asset?.relativePath||"Документ"),relativePath:String(asset?.relativePath||asset?.name||""),size:Number(asset?.size)||undefined,type:String(asset?.type||asset?.kind||"")||undefined};
}

class CanvasDocumentAccessService{
  constructor({pathsProvider,repositoryProvider=null}={}){
    if(typeof pathsProvider!=="function")throw new Error("CanvasDocumentAccessService requires pathsProvider.");
    this.pathsProvider=pathsProvider;
    this.repositoryProvider=typeof repositoryProvider==="function"?repositoryProvider:((_projectRoot,paths)=>new CanvasRepository({storeRoot:paths.store}));
    this.repositories=new Map();
    this.grants=new Map();
    this.documentReads=new Map();
  }
  grant(threadId,{projectRoot,selectedCapsuleIds=[],selectedGroupIds=[],revision=null,accessMode="fullAccess"}={}){
    if(!threadId||!projectRoot)return null;
    const paths=this.pathsProvider(projectRoot);
    const value={threadId:String(threadId),projectRoot:path.resolve(projectRoot),projectJsonPath:paths.projectJson,storeRoot:paths.store,revision:revision||null,accessMode:String(accessMode||"none"),capsuleIds:stringSet(selectedCapsuleIds),groupIds:stringSet(selectedGroupIds)};
    this.grants.set(String(threadId),value);for(const key of this.documentReads.keys())if(key.startsWith(`${String(threadId)}\0`))this.documentReads.delete(key);
    return value;
  }
  hasGrant(threadId){return Boolean(threadId&&this.grants.has(String(threadId)));}
  hasSelectedGrant(threadId){const grant=this.grants.get(String(threadId||""));return Boolean(grant&&(grant.capsuleIds.size||grant.groupIds.size));}
  revoke(threadId){const id=String(threadId||"");this.grants.delete(id);for(const key of this.documentReads.keys())if(key.startsWith(`${id}\0`))this.documentReads.delete(key);}
  documentReadKey(threadId,capsuleId,documentId){return `${String(threadId)}\0${String(capsuleId)}\0${String(documentId)}`;}
  repositoryFor(grant){
    const key=path.resolve(grant.storeRoot).toLocaleLowerCase("en-US");
    if(!this.repositories.has(key))this.repositories.set(key,this.repositoryProvider(grant.projectRoot,this.pathsProvider(grant.projectRoot)));
    return this.repositories.get(key);
  }
  async stateFor(threadId){
    const grant=this.grants.get(String(threadId||""));
    if(!grant)throw new Error("Canvas context is unavailable for this thread.");
    const repository=this.repositoryFor(grant),canonical=await fs.stat(repository.indexPath).then(stat=>stat.isFile()).catch(error=>error?.code==="ENOENT"?false:Promise.reject(error));
    if(canonical)return {grant,repository,index:await repository.loadIndex()};
    const state=JSON.parse(await fs.readFile(grant.projectJsonPath,"utf8"));
    return {grant,state};
  }
  async writeState(grant,state){
    await fs.writeFile(grant.projectJsonPath,JSON.stringify(state),"utf8");
    return state;
  }
  assertWritable(grant){
    if(!["workspaceWrite","fullAccess","projectMapWrite"].includes(grant.accessMode))throw new Error("Canvas changes require an explicit Canvas write grant in the current chat.");
  }
  repositoryCommand(grant,index,args={}){
    const mode=grant.accessMode==="projectMapWrite"?"workspaceWrite":grant.accessMode;
    return {baseRevision:Number.isInteger(args.baseRevision)?args.baseRevision:index.project.revision,commandId:text(args.commandId)||`tool-${randomUUID()}`,authorization:{mode}};
  }
  async listEntities(threadId,{kind="all",query="",limit=100,cursor=null}={}){
    const context=await this.stateFor(threadId),{grant}=context,needle=text(query).toLocaleLowerCase("ru-RU"),items=[];
    if(context.repository){
      if(grant.accessMode!=="none"){
        const result=await context.repository.list({kind,query,limit:clamp(limit,1,500,100),cursor});
        return {projectRoot:grant.projectRoot,revision:result.revision,entities:result.items,nextCursor:result.nextCursor};
      }
      if(kind==="all"||kind==="capsule")for(const id of grant.capsuleIds){const summary=context.index.capsules[id];if(summary)items.push({kind:"capsule",id,...summary});}
      if(kind==="all"||kind==="group")for(const id of grant.groupIds){const summary=context.index.groups[id];if(summary)items.push({kind:"group",id,...summary});}
      const filtered=needle?items.filter(item=>`${item.id} ${item.title} ${item.category||""} ${item.type||""}`.toLocaleLowerCase("ru-RU").includes(needle)):items;
      return {projectRoot:grant.projectRoot,revision:context.index.project.revision,entities:filtered.slice(0,clamp(limit,1,500,100)),total:filtered.length,nextCursor:null};
    }
    const {state}=context;
    const selectedOnly=grant.accessMode==="none";
    if(kind==="all"||kind==="capsule")for(const node of state.nodes||[])if(!selectedOnly||grant.capsuleIds.has(String(node?.id||"")))items.push(entitySummary("capsule",node));
    if(kind==="all"||kind==="group")for(const group of state.layouts||[])if(group?.layoutKind==="group"&&(!selectedOnly||grant.groupIds.has(String(group?.id||""))))items.push(entitySummary("group",group));
    const filtered=needle?items.filter(item=>`${item.title} ${item.category||""} ${item.description||""}`.toLocaleLowerCase("ru-RU").includes(needle)):items;
    return {projectRoot:grant.projectRoot,entities:filtered.slice(0,clamp(limit,1,200,100)),total:filtered.length};
  }
  async readEntity(threadId,{kind,id}={}){
    const context=await this.stateFor(threadId),{grant}=context,entityId=String(id||"");
    if(context.repository){
      if(kind==="capsule"){
        if(grant.accessMode==="none"&&!grant.capsuleIds.has(entityId))throw new Error("Capsule is outside the explicitly attached Canvas context.");
        const result=await context.repository.readCapsule(entityId),summary=result.summary;
        return {kind:"capsule",revision:result.revision,entity:{...result.body.content,id:entityId,x:summary.position.x,y:summary.position.y,groupIds:summary.groupIds,visualParentGroupId:summary.visualParentGroupId??null}};
      }
      if(kind==="group"){
        if(grant.accessMode==="none"&&!grant.groupIds.has(entityId))throw new Error("Group is outside the explicitly attached Canvas context.");
        const result=await context.repository.readGroup(entityId),summary=result.summary;
        const index=await context.repository.loadIndex(),memberIds=Object.entries(index.capsules).filter(([,capsule])=>capsule.groupIds.includes(entityId)).map(([capsuleId])=>capsuleId);
        return {kind:"group",revision:result.revision,entity:{...result.body.content,id:entityId,x:summary.position.x,y:summary.position.y,width:summary.size.width,height:summary.size.height,appearance:summary.appearance,lockElements:summary.lockElements,parentGroupIds:summary.parentGroupIds,visualParentGroupId:summary.visualParentGroupId??null,memberIds}};
      }
      throw new Error("Unknown Canvas entity kind.");
    }
    const {state}=context;
    if(kind==="capsule"){
      if(grant.accessMode==="none"&&!grant.capsuleIds.has(entityId))throw new Error("Capsule is outside the explicitly attached Canvas context.");
      const node=(state.nodes||[]).find(item=>String(item?.id||"")===entityId);
      if(!node)throw new Error("Canvas capsule does not exist.");
      const {attachments=[],sourcePath,...body}=node;
      return {kind:"capsule",entity:{...body,attachments:attachments.map(publicAttachment)}};
    }
    if(kind==="group"){
      if(grant.accessMode==="none"&&!grant.groupIds.has(entityId))throw new Error("Group is outside the explicitly attached Canvas context.");
      const group=(state.layouts||[]).find(item=>String(item?.id||"")===entityId&&item?.layoutKind==="group");
      if(!group)throw new Error("Canvas group does not exist.");
      return {kind:"group",entity:group};
    }
    throw new Error("Unknown Canvas entity kind.");
  }
  async documentText(file,logicalName){
    const extension=path.extname(String(logicalName||"")).toLowerCase();
    if(extension===".pdf")return String((await pdf(await fs.readFile(file))).text||"");
    if(extension===".docx")return String((await mammoth.extractRawText({path:file})).value||"");
    return fs.readFile(file,"utf8");
  }
  async readDocument(threadId,{capsuleId,documentId,offset=0,maxBytes=MAX_READ_BYTES}={}){
    const context=await this.stateFor(threadId),{grant}=context,nodeId=String(capsuleId||""),requestedDocumentId=String(documentId||"");
    if(grant.accessMode==="none"&&!grant.capsuleIds.has(nodeId))throw new Error("Capsule is outside the explicitly attached Canvas context.");
    if(context.repository){
      const capsule=await context.repository.readCapsule(nodeId),documentIds=new Set(["technical",...(capsule.body.content.documentSet?.additional||[])]);
      if(capsule.body.content.documentSet&&documentIds.has(requestedDocumentId)){
        const result=await context.repository.readCapsuleDocument(nodeId,requestedDocumentId),bytes=Buffer.from(result.content,"utf8"),start=Math.max(0,Math.min(Number(offset)||0,bytes.length)),limit=Math.max(1,Math.min(Number(maxBytes)||MAX_READ_BYTES,MAX_READ_BYTES)),end=Math.min(bytes.length,start+limit);
        this.documentReads.set(this.documentReadKey(threadId,nodeId,requestedDocumentId),{revision:result.canvasRevision,sha256:result.sha256});
        return {capsuleId:nodeId,documentId:requestedDocumentId,name:result.name,offset:start,nextOffset:end<bytes.length?end:null,totalBytes:bytes.length,content:bytes.subarray(start,end).toString("utf8"),sha256:result.sha256,revision:result.canvasRevision};
      }
      const assetId=requestedDocumentId,asset=(capsule.body.content.attachments||[]).find(item=>String(item?.id||"")===assetId);
      if(!asset)throw new Error("Document is not attached to the selected capsule.");
      const binding=(await context.repository.attachmentBinding(nodeId,assetId)).entry,locator=binding.locator;
      const absolute=locator.kind==="external"?path.resolve(locator.absolutePath):locator.kind==="project"?path.resolve(grant.projectRoot,...locator.relativePath.split("/")):path.resolve(grant.storeRoot,...locator.relativePath.split("/"));
      const available=await fs.stat(absolute).then(stat=>stat.isFile()).catch(()=>false);
      if(!available)throw new Error("Canvas document is unavailable.");
      const content=await this.documentText(absolute,asset.name||asset.relativePath||binding.displayName),bytes=Buffer.from(content,"utf8"),start=Math.max(0,Math.min(Number(offset)||0,bytes.length)),limit=Math.max(1,Math.min(Number(maxBytes)||MAX_READ_BYTES,MAX_READ_BYTES)),end=Math.min(bytes.length,start+limit);
      return {capsuleId:nodeId,documentId:assetId,name:asset.name||asset.relativePath||binding.displayName||"Документ",offset:start,nextOffset:end<bytes.length?end:null,totalBytes:bytes.length,content:bytes.subarray(start,end).toString("utf8"),revision:capsule.revision};
    }
    const assetId=requestedDocumentId,{state}=context;
    const node=(state.nodes||[]).find(item=>String(item?.id||"")===nodeId);
    const asset=(node?.attachments||[]).find(item=>String(item?.id||"")===assetId);
    if(!asset)throw new Error("Document is not attached to the selected capsule.");
    const resolved=await resolveAttachment(asset,{projectRoot:grant.projectRoot,storeRoot:grant.storeRoot});
    if(resolved.status!=="available")throw new Error(`Canvas document is ${resolved.status}.`);
    const content=await this.documentText(resolved.absolutePath,asset.name||asset.relativePath);
    const bytes=Buffer.from(content,"utf8"),start=Math.max(0,Math.min(Number(offset)||0,bytes.length)),limit=Math.max(1,Math.min(Number(maxBytes)||MAX_READ_BYTES,MAX_READ_BYTES)),end=Math.min(bytes.length,start+limit);
    return {capsuleId:nodeId,documentId:assetId,name:asset.name||asset.relativePath||path.basename(resolved.absolutePath),offset:start,nextOffset:end<bytes.length?end:null,totalBytes:bytes.length,content:bytes.subarray(start,end).toString("utf8")};
  }
  async writeDocument(threadId,{capsuleId,documentId,content,commandId}={}){
    const context=await this.stateFor(threadId),{grant}=context,nodeId=String(capsuleId||""),docId=String(documentId||"");this.assertWritable(grant);
    if(grant.accessMode==="projectMapWrite")throw new Error("Project map grant cannot write Canvas documents.");
    if(grant.accessMode==="none"&&!grant.capsuleIds.has(nodeId))throw new Error("Capsule is outside the explicitly attached Canvas context.");
    if(!context.repository)throw new Error("Capsule Markdown writing requires the current Canvas repository.");
    const read=this.documentReads.get(this.documentReadKey(threadId,nodeId,docId));if(!read)throw new Error("Read this capsule document before replacing it.");
    const result=await context.repository.writeCapsuleDocument(this.repositoryCommand(grant,context.index,{baseRevision:read.revision,commandId}),nodeId,docId,String(content??""),{expectedSha256:read.sha256}),fresh=await context.repository.readCapsuleDocument(nodeId,docId);
    this.documentReads.set(this.documentReadKey(threadId,nodeId,docId),{revision:fresh.canvasRevision,sha256:fresh.sha256});
    return {written:true,capsuleId:nodeId,documentId:docId,name:fresh.name,totalBytes:fresh.bytes,sha256:fresh.sha256,revision:result.revision};
  }
  normalizePatch(kind,current,patch={}){
    const next={...current};
    const commonText=["title","description","color"];
    for(const field of commonText)if(Object.prototype.hasOwnProperty.call(patch,field))next[field]=text(patch[field]);
    for(const field of ["x","y"])if(Object.prototype.hasOwnProperty.call(patch,field))next[field]=number(patch[field],number(current[field],0));
    if(kind==="group"){
      for(const field of ["width","height"])if(Object.prototype.hasOwnProperty.call(patch,field))next[field]=Math.max(24,number(patch[field],number(current[field],field==="width"?620:380)));
      if(Object.prototype.hasOwnProperty.call(patch,"backgroundOpacity"))next.backgroundOpacity=clamp(patch.backgroundOpacity,5,50,14);
      if(Object.prototype.hasOwnProperty.call(patch,"textScale"))next.textScale=clamp(patch.textScale,160,480,160);
      if(Object.prototype.hasOwnProperty.call(patch,"lockElements"))next.lockElements=Boolean(patch.lockElements);
      if(Object.prototype.hasOwnProperty.call(patch,"memberIds"))next.memberIds=[...new Set((patch.memberIds||[]).map(String).filter(Boolean))];
      if(Object.prototype.hasOwnProperty.call(patch,"parentGroupId"))next.parentGroupId=text(patch.parentGroupId);
      next.layoutKind="group";next.isGroup=true;
      if(!text(next.title)||!text(next.description))throw new Error("Canvas group requires a non-empty title and description.");
    }else{
      for(const field of ["category","type","url"])if(Object.prototype.hasOwnProperty.call(patch,field))next[field]=text(patch[field]);
      if(Object.prototype.hasOwnProperty.call(patch,"details"))next.details=(patch.details||[]).map(text).filter(Boolean);
      if(Object.prototype.hasOwnProperty.call(patch,"expanded"))next.expanded=Boolean(patch.expanded);
      if(Object.prototype.hasOwnProperty.call(patch,"compact"))next.compact=Boolean(patch.compact);
      if(!text(next.title))throw new Error("Canvas capsule requires a non-empty title.");
    }
    return next;
  }
  async createEntity(threadId,{kind,entity={},baseRevision,commandId}={}){
    const context=await this.stateFor(threadId),{grant}=context,id=`${kind==="group"?"layout":"node"}_${randomUUID()}`;
    this.assertWritable(grant);
    if(context.repository){
      if(grant.accessMode==="projectMapWrite"){
        const driver=new ProjectMapDriver({repository:context.repository}),mapCommand=this.repositoryCommand(grant,context.index,{baseRevision,commandId}),result=kind==="group"?await driver.createMapGroup(mapCommand,entity,{order:entity.order}):kind==="capsule"?await driver.createMapCapsule(mapCommand,entity,{order:entity.order}):null;
        if(!result)throw new Error("Unknown Canvas entity kind.");
        const created=result.created,read=await driver.readMapEntity(kind,created.id);return {created:true,revision:result.revision,...created,entity:{...read.body.content,id:created.id}};
      }
      if(kind==="group"){
        const {x=120,y=120,width=620,height=380,memberIds=[],parentGroupId,parentGroupIds,visualParentGroupId,lockElements=false,color,backgroundOpacity,textScale,...contentInput}=entity||{};
        const appearance={};if(color!==undefined)appearance.color=color;if(backgroundOpacity!==undefined)appearance.backgroundOpacity=backgroundOpacity;if(textScale!==undefined)appearance.textScale=textScale;
        const content={title:"",description:"",...contentInput};
        const parents=Array.isArray(parentGroupIds)?parentGroupIds:(text(parentGroupId)?[text(parentGroupId)]:[]);
        const result=await context.repository.createGroup(this.repositoryCommand(grant,context.index,{baseRevision,commandId}),{id,content,position:{x,y},size:{width,height},appearance,lockElements,parentGroupIds:parents,visualParentGroupId,memberIds});
        return {created:true,revision:result.revision,...result.created,entity:{...content,id,x,y,width,height,appearance,lockElements,parentGroupIds:parents,visualParentGroupId:visualParentGroupId??null,memberIds}};
      }
      if(kind!=="capsule")throw new Error("Unknown Canvas entity kind.");
      const {x=120,y=120,groupIds=[],visualParentGroupId,...contentInput}=entity||{};
      const content={title:"",category:"Пользовательские",type:"micro",description:"",details:[],expanded:false,...contentInput};
      const title=text(content.title)||"Новая капсула",description=text(content.description),details=Array.isArray(content.details)?content.details.map(text).filter(Boolean):[];
      const documentMarkdown=[`# ${title}`,"",...(description?[description,""]:[]),...(details.length?["## Подробности","",...details.map(value=>`- ${value}`),""]:[])].join("\n");
      const result=await context.repository.createCapsule(this.repositoryCommand(grant,context.index,{baseRevision,commandId}),{id,content,documentMarkdown,position:{x,y},groupIds,visualParentGroupId});
      return {created:true,revision:result.revision,...result.created,entity:{...content,id,x,y,groupIds,visualParentGroupId:visualParentGroupId??null}};
    }
    const {state}=context;
    if(kind==="group"){
      const group=this.normalizePatch("group",{id,layoutKind:"group",isGroup:true,title:"",description:"",x:120,y:120,width:620,height:380,color:"#8aa4ff",backgroundOpacity:14,textScale:160,lockElements:false,memberIds:[],parentGroupId:""},entity);
      state.layouts=Array.isArray(state.layouts)?state.layouts:[];state.layouts.push(group);await this.writeState(grant,state);return {created:true,...entitySummary("group",group),entity:group};
    }
    if(kind==="capsule"){
      const node=this.normalizePatch("capsule",{id,title:"",category:"Пользовательские",type:"micro",description:"",details:[],x:120,y:120,expanded:false},entity);
      state.nodes=Array.isArray(state.nodes)?state.nodes:[];state.nodes.push(node);await this.writeState(grant,state);return {created:true,...entitySummary("capsule",node),entity:node};
    }
    throw new Error("Unknown Canvas entity kind.");
  }
  async updateEntity(threadId,{kind,id,patch={},baseRevision,commandId}={}){
    const context=await this.stateFor(threadId),{grant}=context,entityId=String(id||"");
    this.assertWritable(grant);
    if(context.repository){
      if(grant.accessMode==="projectMapWrite"){
        const driver=new ProjectMapDriver({repository:context.repository}),current=await driver.readMapEntity(kind,entityId),marker=current.body.content?.projectMap,semantic={...current.body.content,...patch,sourceKey:patch.sourceKey||marker?.sourceKey,order:patch.order??marker?.order};delete semantic.projectMap;delete semantic.documentSet;delete semantic.attachments;
        const mapCommand=this.repositoryCommand(grant,context.index,{baseRevision,commandId}),structural=kind==="group"?{parentGroupIds:own(patch,"parentGroupIds")?patch.parentGroupIds:null,visualParentGroupId:own(patch,"visualParentGroupId")?patch.visualParentGroupId:undefined}:{visualParentGroupId:own(patch,"visualParentGroupId")?patch.visualParentGroupId:undefined},result=kind==="group"?await driver.updateMapGroup(mapCommand,entityId,semantic,structural):kind==="capsule"?await driver.updateMapCapsule(mapCommand,entityId,semantic,structural):null;
        if(!result)throw new Error("Unknown Canvas entity kind.");const read=await driver.readMapEntity(kind,entityId);return {updated:true,revision:result.revision,kind,id:entityId,entity:{...read.body.content,id:entityId}};
      }
      if(kind==="group"){
        const current=context.index.groups[entityId];if(!current)throw new Error("Canvas group does not exist.");
        const contentPatch={...patch};let position=null,size=null,appearancePatch=null,parentGroupIds=null,visualParentGroupId,memberIds=null,lockElements;
        if(own(patch,"x")||own(patch,"y")){position={x:own(patch,"x")?number(patch.x,current.position.x):current.position.x,y:own(patch,"y")?number(patch.y,current.position.y):current.position.y};delete contentPatch.x;delete contentPatch.y;}
        if(own(patch,"width")||own(patch,"height")){size={width:own(patch,"width")?number(patch.width,current.size.width):current.size.width,height:own(patch,"height")?number(patch.height,current.size.height):current.size.height};delete contentPatch.width;delete contentPatch.height;}
        const appearance={};for(const field of ["color","backgroundOpacity","textScale"])if(own(patch,field)){appearance[field]=patch[field];delete contentPatch[field];}if(Object.keys(appearance).length)appearancePatch=appearance;
        if(own(patch,"lockElements")){lockElements=patch.lockElements;delete contentPatch.lockElements;}
        if(own(patch,"memberIds")){memberIds=patch.memberIds;delete contentPatch.memberIds;}
        if(own(patch,"parentGroupIds")){parentGroupIds=patch.parentGroupIds;delete contentPatch.parentGroupIds;}
        else if(own(patch,"parentGroupId")){parentGroupIds=text(patch.parentGroupId)?[text(patch.parentGroupId)]:[];delete contentPatch.parentGroupId;}
        if(own(patch,"visualParentGroupId")){visualParentGroupId=patch.visualParentGroupId;delete contentPatch.visualParentGroupId;}
        const result=await context.repository.updateGroup(this.repositoryCommand(grant,context.index,{baseRevision,commandId}),entityId,{contentPatch:Object.keys(contentPatch).length?contentPatch:null,position,size,appearancePatch,lockElements,parentGroupIds,visualParentGroupId,memberIds});
        const read=await context.repository.readGroup(entityId),summary=read.summary,index=await context.repository.loadIndex(),members=Object.entries(index.capsules).filter(([,capsule])=>capsule.groupIds.includes(entityId)).map(([capsuleId])=>capsuleId);
        return {updated:true,revision:result.revision,kind:"group",id:entityId,entity:{...read.body.content,id:entityId,x:summary.position.x,y:summary.position.y,width:summary.size.width,height:summary.size.height,appearance:summary.appearance,lockElements:summary.lockElements,parentGroupIds:summary.parentGroupIds,visualParentGroupId:summary.visualParentGroupId??null,memberIds:members}};
      }
      if(kind!=="capsule")throw new Error("Unknown Canvas entity kind.");
      const contentPatch={...patch},current=context.index.capsules[entityId];
      if(!current)throw new Error("Canvas capsule does not exist.");
      let position=null,groupIds=null,visualParentGroupId;
      if(own(patch,"x")||own(patch,"y")){position={x:own(patch,"x")?number(patch.x,current.position.x):current.position.x,y:own(patch,"y")?number(patch.y,current.position.y):current.position.y};delete contentPatch.x;delete contentPatch.y;}
      if(own(patch,"groupIds")){groupIds=patch.groupIds;delete contentPatch.groupIds;}
      if(own(patch,"visualParentGroupId")){visualParentGroupId=patch.visualParentGroupId;delete contentPatch.visualParentGroupId;}
      const result=await context.repository.updateCapsule(this.repositoryCommand(grant,context.index,{baseRevision,commandId}),entityId,{contentPatch:Object.keys(contentPatch).length?contentPatch:null,position,groupIds,visualParentGroupId});
      const read=await context.repository.readCapsule(entityId),summary=read.summary;
      return {updated:true,revision:result.revision,kind:"capsule",id:entityId,entity:{...read.body.content,id:entityId,x:summary.position.x,y:summary.position.y,groupIds:summary.groupIds,visualParentGroupId:summary.visualParentGroupId??null}};
    }
    const {state}=context;
    const collection=kind==="group"?(state.layouts||[]):kind==="capsule"?(state.nodes||[]):null;
    if(!collection)throw new Error("Unknown Canvas entity kind.");
    const index=collection.findIndex(item=>String(item?.id||"")===entityId&&(kind!=="group"||item?.layoutKind==="group"));
    if(index<0)throw new Error(`Canvas ${kind} does not exist.`);
    collection[index]=this.normalizePatch(kind,collection[index],patch);await this.writeState(grant,state);
    return {updated:true,...entitySummary(kind,collection[index]),entity:collection[index]};
  }
  async setMembership(threadId,{capsuleId,groupIds=[],visualParentGroupId=null,baseRevision,commandId}={}){
    const context=await this.stateFor(threadId),{grant}=context,id=String(capsuleId||"");this.assertWritable(grant);
    if(grant.accessMode!=="projectMapWrite")throw new Error("Canvas membership tool is reserved for the project map façade.");
    if(!context.repository)throw new Error("Canvas membership changes require the current Canvas repository.");
    const driver=new ProjectMapDriver({repository:context.repository}),capsule=await driver.readMapEntity("capsule",id);if(capsule.body.content?.projectMap?.generated!==true)throw new Error("Canvas capsule is not owned by the project map.");
    for(const groupId of groupIds){const group=await driver.readMapEntity("group",groupId);if(group.body.content?.projectMap?.generated!==true)throw new Error("Canvas group is not owned by the project map.");}
    const result=await driver.setMapMembership(this.repositoryCommand(grant,context.index,{baseRevision,commandId}),id,[...new Set((groupIds||[]).map(String).filter(Boolean))],visualParentGroupId||null);
    return {updated:true,kind:"capsule",id,revision:result.revision};
  }
  async putConnection(threadId,{kind,connection,baseRevision,commandId}={}){
    const context=await this.stateFor(threadId),{grant}=context;this.assertWritable(grant);
    if(grant.accessMode!=="projectMapWrite")throw new Error("Canvas connection tool is reserved for the project map façade.");
    if(!context.repository)throw new Error("Canvas connection changes require the current Canvas repository.");
    const driver=new ProjectMapDriver({repository:context.repository});if(!["group","capsule"].includes(kind))throw new Error("Canvas connection kind must be capsule or group.");
    for(const id of [connection?.from,connection?.to]){const entity=await driver.readMapEntity(kind,id);if(entity.body.content?.projectMap?.generated!==true)throw new Error("Canvas connection endpoint is not owned by the project map.");}
    const value={...connection,id:`pm-link-${randomUUID()}`},result=await driver.putMapConnection(this.repositoryCommand(grant,context.index,{baseRevision,commandId}),kind,value);
    return {created:true,kind,id:value.id,revision:result.revision};
  }
  async deleteEntity(threadId,{kind,id,baseRevision,commandId}={}){
    const context=await this.stateFor(threadId),{grant}=context,entityId=String(id||"");
    this.assertWritable(grant);
    if(grant.accessMode==="projectMapWrite")throw new Error("Project map grant cannot delete Canvas entities.");
    if(context.repository){
      const result=kind==="group"
        ?await context.repository.softDeleteGroups(this.repositoryCommand(grant,context.index,{baseRevision,commandId}),[entityId])
        :kind==="capsule"
          ?await context.repository.softDeleteCapsules(this.repositoryCommand(grant,context.index,{baseRevision,commandId}),[entityId])
          :null;
      if(!result)throw new Error("Unknown Canvas entity kind.");
      return {deleted:true,kind,id:entityId,revision:result.revision,trashEntryId:result.deleted[0].entryId};
    }
    const {state}=context;
    if(kind==="group"){
      const before=(state.layouts||[]).length;state.layouts=(state.layouts||[]).filter(item=>String(item?.id||"")!==entityId);
      if(state.layouts.length===before)throw new Error("Canvas group does not exist.");
      for(const group of state.layouts)if(String(group?.parentGroupId||"")===entityId)group.parentGroupId="";
      state.groupConnections=(state.groupConnections||[]).filter(link=>String(link?.fromGroupId||"")!==entityId&&String(link?.toGroupId||"")!==entityId);
    }else if(kind==="capsule"){
      const before=(state.nodes||[]).length;state.nodes=(state.nodes||[]).filter(item=>String(item?.id||"")!==entityId);
      if(state.nodes.length===before)throw new Error("Canvas capsule does not exist.");
      state.connections=(state.connections||[]).filter(link=>String(link?.from||"")!==entityId&&String(link?.to||"")!==entityId);
      for(const group of state.layouts||[])group.memberIds=(group.memberIds||[]).filter(memberId=>String(memberId)!==entityId);
    }else throw new Error("Unknown Canvas entity kind.");
    await this.writeState(grant,state);return {deleted:true,kind,id:entityId};
  }
}

module.exports={CanvasDocumentAccessService,MAX_READ_BYTES};
