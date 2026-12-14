"use strict";

const crypto = require("crypto");

const SOURCE_KEY = /^[a-z0-9][a-z0-9._-]{0,119}$/u;

function mapError(message, code = "PROJECT_MAP_INVALID") {
  const error = new Error(message);
  error.code = code;
  return error;
}

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key,canonical(value[key])]));
}
function digest(value) { return `sha256:${crypto.createHash("sha256").update(JSON.stringify(canonical(value)),"utf8").digest("hex")}`; }
function sourceKey(value) {
  const normalized=String(value||"").normalize("NFKC").trim().toLowerCase();
  if(!SOURCE_KEY.test(normalized))throw mapError("projectMap.sourceKey must be a stable lowercase semantic key.");
  return normalized;
}
function command(value) {
  if(!value||typeof value!=="object"||Array.isArray(value)||!Number.isSafeInteger(value.baseRevision)||value.baseRevision<0||typeof value.commandId!=="string"||!value.commandId.trim()) {
    throw mapError("A map command requires baseRevision and commandId.");
  }
  return {baseRevision:value.baseRevision,commandId:value.commandId,authorization:value.authorization};
}
function semanticContent(kind,input,key) {
  if(!input||typeof input!=="object"||Array.isArray(input))throw mapError(`${kind} content is required.`);
  const title=String(input.title||"").trim();
  if(!title)throw mapError(`${kind} title is required.`);
  const content={...clone(input),title};
  for(const field of ["projectMap","sourceKey","order","groupIds","memberIds","parentGroupIds","visualParentGroupId","position","size"])delete content[field];
  if(kind === "group" && typeof content.description !== "string")content.description="";
  if(kind === "capsule"){
    if(typeof content.type!=="string")content.type="micro";
    if(typeof content.category!=="string")content.category="Механизмы";
  }
  const fingerprint=digest(content);
  content.projectMap={schemaVersion:1,sourceKey:key,generated:true,order:Number.isFinite(input.order)?Number(input.order):0,sourceFingerprint:fingerprint};
  return content;
}
function deterministicId(kind,key) { return `pm-${kind === "group" ? "g" : "c"}-${crypto.createHash("sha256").update(key,"utf8").digest("hex").slice(0,20)}`; }
function layout(kind,order=0) {
  const index=Math.max(0,Number.isFinite(order)?Math.floor(order):0);
  const column=index%4,row=Math.floor(index/4);
  return kind === "group"
    ? {position:{x:80+column*700,y:80+row*480},size:{width:620,height:380}}
    : {position:{x:120+column*300,y:140+row*220}};
}

class ProjectMapDriver {
  constructor({repository}={}) {
    const methods=["list","readCapsule","readGroup","createCapsule","createGroup","updateCapsule","updateGroup","setCapsuleMembership","putCapsuleConnection","putGroupConnection"];
    if(!repository||methods.some(name=>typeof repository[name]!=="function"))throw mapError("ProjectMapDriver requires the revision-safe CanvasRepository façade.","PROJECT_MAP_CONFIGURATION_INVALID");
    this.repository=repository;
  }

  async listMapEntities() {
    let cursor=null,revision=null;
    const items=[];
    do {
      const page=await this.repository.list({kind:"all",limit:500,cursor});
      if(revision!==null&&page.revision!==revision)throw mapError("Canvas revision changed while listing map entities.","PROJECT_MAP_STALE");
      revision=page.revision; items.push(...page.items); cursor=page.nextCursor;
    } while(cursor);
    const entities=[];
    for(const item of items) {
      const body=item.kind === "group" ? await this.repository.readGroup(item.id) : await this.repository.readCapsule(item.id);
      if(body.body.content?.projectMap?.generated===true)entities.push({kind:item.kind,id:item.id,summary:item,content:clone(body.body.content)});
    }
    return {revision,items:entities};
  }

  readMapEntity(kind,id) {
    if(kind === "group")return this.repository.readGroup(id);
    if(kind === "capsule")return this.repository.readCapsule(id);
    throw mapError("Map entity kind must be group or capsule.");
  }

  async createMapGroup(mapCommand,input,layoutHint={}) {
    const key=sourceKey(input?.sourceKey), content=semanticContent("group",input,key), placed=layout("group",layoutHint.order ?? input.order);
    await this.#assertUnique(key,null);
    return this.repository.createGroup(command(mapCommand),{id:deterministicId("group",key),content,position:placed.position,size:placed.size,parentGroupIds:input.parentGroupIds||[],visualParentGroupId:input.visualParentGroupId??null,memberIds:input.memberIds||[]});
  }

  async createMapCapsule(mapCommand,input,layoutHint={}) {
    const key=sourceKey(input?.sourceKey), content=semanticContent("capsule",input,key), placed=layout("capsule",layoutHint.order ?? input.order);
    await this.#assertUnique(key,null);
    return this.repository.createCapsule(command(mapCommand),{id:deterministicId("capsule",key),content,position:placed.position,groupIds:input.groupIds||[],visualParentGroupId:input.visualParentGroupId??null});
  }

  async updateMapGroup(mapCommand,id,input,structural={}) {
    const current=await this.repository.readGroup(id),key=sourceKey(input?.sourceKey||current.body.content?.projectMap?.sourceKey);
    this.#assertGeneratedUnchanged(current.body.content,key);
    await this.#assertUnique(key,id);
    const content=semanticContent("group",{...input,sourceKey:key},key);
    return this.repository.updateGroup(command(mapCommand),id,{contentPatch:content,position:structural.position||null,size:structural.size||null,parentGroupIds:structural.parentGroupIds||null,visualParentGroupId:structural.visualParentGroupId,memberIds:structural.memberIds||null});
  }

  async updateMapCapsule(mapCommand,id,input,structural={}) {
    const current=await this.repository.readCapsule(id),key=sourceKey(input?.sourceKey||current.body.content?.projectMap?.sourceKey);
    this.#assertGeneratedUnchanged(current.body.content,key);
    await this.#assertUnique(key,id);
    const content=semanticContent("capsule",{...input,sourceKey:key},key);
    return this.repository.updateCapsule(command(mapCommand),id,{contentPatch:content,position:structural.position||null,groupIds:structural.groupIds||null,visualParentGroupId:structural.visualParentGroupId});
  }

  setMapMembership(mapCommand,capsuleId,groupIds,visualParentGroupId=null) {
    return this.repository.setCapsuleMembership(command(mapCommand),capsuleId,{groupIds,visualParentGroupId});
  }

  putMapConnection(mapCommand,kind,connection) {
    if(kind === "group")return this.repository.putGroupConnection(command(mapCommand),connection);
    if(kind === "capsule")return this.repository.putCapsuleConnection(command(mapCommand),connection);
    throw mapError("Map connection kind must be group or capsule.");
  }

  async #assertUnique(key,exceptId) {
    const map=await this.listMapEntities();
    const matches=map.items.filter(item=>item.content.projectMap.sourceKey===key&&item.id!==exceptId);
    if(matches.length)throw mapError(`projectMap.sourceKey ${key} is already assigned.`,"PROJECT_MAP_CONFLICT");
  }

  #assertGeneratedUnchanged(content,key) {
    const marker=content?.projectMap;
    if(!marker||marker.generated!==true||marker.sourceKey!==key)throw mapError("Canvas entity is not owned by this project map.","PROJECT_MAP_CONFLICT");
    const semantic={...clone(content)};
    delete semantic.projectMap;
    // These fields are normalized by CanvasRepository on every capsule write
    // and are not part of MapBuilder-owned semantic content.
    delete semantic.documentSet;
    delete semantic.attachments;
    if(digest(semantic)!==marker.sourceFingerprint)throw mapError("Generated Canvas entity was edited manually and will not be overwritten.","PROJECT_MAP_CONFLICT");
  }
}

module.exports={ProjectMapDriver,digest,deterministicId};
