"use strict";

const path = require("path");
const crypto = require("crypto");
const {AtomicRevisionStore} = require("./atomic-revision-store");

const DOCUMENTS = Object.freeze(["notes", "assignments", "observations", "questions", "memory", "permissions", "prohibitions"]);

function initialDocument(name) {
  const payload = {schemaVersion:1, revision:0, updatedAt:new Date(0).toISOString(), entries:[]};
  if (name === "assignments") payload.currentFocus = null;
  if (name === "memory") payload.sections = {userAndAgreements:[], environment:[], verifiedPractices:[]};
  if (name === "prohibitions") payload.entries = [{id:"product-default-no-code-without-request", statement:"Не изменяй код без явного поручения пользователя", scope:{kind:"global", projectId:null}, origin:"product-default", createdAt:new Date(0).toISOString(), expiry:null, evidenceRefs:[]}];
  return payload;
}

class AdvisorDocumentStore {
  constructor({root, clock = Date.now} = {}) {
    this.root = path.resolve(root);
    this.clock = clock;
    this.stores = new Map(DOCUMENTS.map(name => [name, new AtomicRevisionStore({
      filePath:path.join(this.root, `${name}.json`), clock, initialValue:() => initialDocument(name),
      validate:value => Array.isArray(value.entries) && (name !== "memory" || value.sections && typeof value.sections === "object")
    })]));
  }

  store(name) { const store = this.stores.get(String(name)); if (!store) throw Object.assign(new Error("Unknown advisor document."), {code:"UNKNOWN_DOCUMENT"}); return store; }
  async initialize() { await Promise.all([...this.stores.values()].map(store => store.load())); }
  async list() { return Object.fromEntries(await Promise.all(DOCUMENTS.map(async name => [name, await this.store(name).get()]))); }
  async get(name) { return this.store(name).get(); }
  async saveWorkItem({id,title,description,projectId,projectName,origin="openai-live"}) {
    const store=this.store("assignments"),key=String(id||"").trim();
    if(!key||!String(title||"").trim()||!String(description||"").trim())throw Object.assign(new Error("Work item needs an ID, title and description."),{code:"INVALID_ADVISOR_WORK_ITEM"});
    return store.update(null,current=>{
      const prior=current.entries.find(item=>item.id===key);
      if(prior){if(prior.kind!=="work-item"||prior.projectId!==(projectId??null)||prior.title!==title||prior.description!==description)throw Object.assign(new Error("Work item ID already belongs to different content."),{code:"ADVISOR_WORK_ITEM_CONFLICT"});return current;}
      current.entries.push({id:key,kind:"work-item",title,description,projectId:projectId??null,projectName:projectId?String(projectName||""):null,state:"open",origin,createdAt:new Date(this.clock()).toISOString(),updatedAt:new Date(this.clock()).toISOString()});
      current.currentFocus=key;
      return current;
    });
  }
  async setCurrentFocus(workItemId) {
    const key=workItemId==null?null:String(workItemId);
    return this.store("assignments").update(null,current=>{
      if(key&&!current.entries.some(item=>item.id===key&&item.kind==="work-item"))throw Object.assign(new Error("Advisor work item was not found."),{code:"ADVISOR_WORK_ITEM_NOT_FOUND"});
      current.currentFocus=key;
      return current;
    });
  }
  async clarifyWorkItem(workItemId,{id,text}){
    const value=String(text||"").trim();if(!value||value.length>10000)throw Object.assign(new Error("Уточнение должно содержать до 10 000 символов."),{code:"INVALID_ADVISOR_CLARIFICATION"});
    return this.store("assignments").update(null,current=>{
      const item=current.entries.find(entry=>entry.id===workItemId&&entry.kind==="work-item");
      if(!item)throw Object.assign(new Error("Дело не найдено."),{code:"ADVISOR_WORK_ITEM_NOT_FOUND"});
      if(item.launchPassport||item.acceptedLaunch)throw Object.assign(new Error("Это дело уже передаётся или запущено. Уточните действующую задачу через её вопрос или чат."),{code:"ADVISOR_WORK_ALREADY_LAUNCHED"});
      item.clarifications||=[];const prior=item.clarifications.find(entry=>entry.id===id);
      if(prior){if(prior.text!==value)throw Object.assign(new Error("Адрес уточнения уже занят другим текстом."),{code:"ADVISOR_CLARIFICATION_CONFLICT"});return current;}
      item.clarifications.push({id,text:value,at:new Date(this.clock()).toISOString()});item.intentCheck=null;item.updatedAt=new Date(this.clock()).toISOString();return current;
    });
  }
  async setWorkItemIntent(workItemId,revision,filePath){
    return this.store("assignments").update(null,current=>{
      const item=current.entries.find(value=>value.id===workItemId&&value.kind==="work-item");
      if(!item)throw Object.assign(new Error("Advisor work item was not found."),{code:"ADVISOR_WORK_ITEM_NOT_FOUND"});
      item.intentRevision=revision;item.intentPath=filePath;item.intentCheck=null;item.updatedAt=new Date(this.clock()).toISOString();return current;
    });
  }
  async setWorkItemAuthor(workItemId,assignmentId){
    return this.store("assignments").update(null,current=>{
      const item=current.entries.find(value=>value.id===workItemId&&value.kind==="work-item");
      if(!item)throw Object.assign(new Error("Advisor work item was not found."),{code:"ADVISOR_WORK_ITEM_NOT_FOUND"});
      if(item.authorAssignmentId&&item.authorAssignmentId!==assignmentId)throw Object.assign(new Error("This work item already has an author chat."),{code:"ADVISOR_AUTHOR_EXISTS"});
      item.authorAssignmentId=assignmentId;item.updatedAt=new Date(this.clock()).toISOString();return current;
    });
  }
  async setIntentCheck(workItemId,{revision,verdict,comment,assignmentId}){
    return this.store("assignments").update(null,current=>{
      const item=current.entries.find(value=>value.id===workItemId&&value.kind==="work-item");
      if(!item)throw Object.assign(new Error("Advisor work item was not found."),{code:"ADVISOR_WORK_ITEM_NOT_FOUND"});
      if(item.intentRevision!==revision)return current;
      item.intentCheck={revision,verdict,comment:comment||null,assignmentId,checkedAt:new Date(this.clock()).toISOString()};item.updatedAt=new Date(this.clock()).toISOString();return current;
    });
  }
  async acceptWorkItemLaunch(workItemId,passport){
    return this.store("assignments").update(null,current=>{
      const item=current.entries.find(value=>value.id===workItemId&&value.kind==="work-item");
      if(!item)throw Object.assign(new Error("Advisor work item was not found."),{code:"ADVISOR_WORK_ITEM_NOT_FOUND"});
      const prior=item.acceptedLaunch||item.launchPassport;
      if(prior){const fields=["workItemId","projectId","route","settingsMode","settingsOverride","questionMode","title","instruction","expectedResult","intentRevision","projectSettingsRevision"];if(fields.some(field=>JSON.stringify(prior[field])!==JSON.stringify(passport[field])))throw Object.assign(new Error("This work item already has a different accepted launch."),{code:"ADVISOR_LAUNCH_CONFLICT"});}
      if(item.acceptedLaunch)return current;
      if(!item.launchPassport)item.launchPassport=passport;
      return current;
    });
  }
  async confirmWorkItemLaunch(workItemId,{taskId,runId,transferRevision},{assertCurrent}={}){
    return this.store("assignments").update(null,current=>{
      const item=current.entries.find(value=>value.id===workItemId&&value.kind==="work-item");
      if(!item||!item.launchPassport&&!item.acceptedLaunch)throw Object.assign(new Error("Advisor launch passport is missing."),{code:"ADVISOR_LAUNCH_PASSPORT_MISSING"});
      if(item.launchResult&&item.launchResult.runId!==runId)throw Object.assign(new Error("This work item already has another run."),{code:"ADVISOR_LAUNCH_CONFLICT"});
      item.acceptedLaunch||=item.launchPassport;delete item.launchPassport;
      item.launchResult={taskId,runId,transferRevision,confirmedAt:new Date(this.clock()).toISOString()};item.state="transferred";item.updatedAt=new Date(this.clock()).toISOString();return current;
    },{assertCurrent});
  }
  async mutate(name, expectedRevision, command = {}) {
    return this.store(name).update(expectedRevision, current => {
      const type = String(command.type || "");
      if (type === "upsert") {
        const entry = {...(command.entry || {})};
        entry.id = String(entry.id || crypto.randomUUID());
        entry.updatedAt = new Date(this.clock()).toISOString();
        const index = current.entries.findIndex(item => item.id === entry.id);
        if (index < 0) current.entries.push(entry); else current.entries[index] = {...current.entries[index], ...entry};
      } else if (type === "remove") {
        current.entries = current.entries.filter(item => item.id !== String(command.id || ""));
      } else if (type === "replace") {
        if (!Array.isArray(command.entries)) throw Object.assign(new Error("entries must be an array."), {code:"INVALID_DOCUMENT_COMMAND"});
        current.entries = command.entries;
      } else if (type === "set-section" && name === "memory") {
        const section = String(command.section || "");
        if (!Object.prototype.hasOwnProperty.call(current.sections, section) || !Array.isArray(command.entries)) throw Object.assign(new Error("Invalid memory section."), {code:"INVALID_DOCUMENT_COMMAND"});
        current.sections[section] = command.entries;
      } else throw Object.assign(new Error("Unknown document command."), {code:"INVALID_DOCUMENT_COMMAND"});
      return current;
    });
  }
  async resetForFullReset(){
    const cleared=[];
    for(const name of ["notes","assignments","observations","questions","memory"]){const store=this.store(name),current=await store.get();cleared.push(await store.update(current.revision,value=>({...value,entries:name==="assignments"?value.entries.filter(entry=>entry.kind==="work-item"||entry.projectId||entry.workItemId):["questions","observations"].includes(name)?value.entries.filter(entry=>entry.projectId||entry.workItemId):[],...(name==="assignments"?{currentFocus:null}:{}),...(name==="memory"?{sections:{userAndAgreements:[],environment:[],verifiedPractices:[]}}:{})})));}
    return cleared;
  }
}

module.exports = {AdvisorDocumentStore, DOCUMENTS, initialDocument};
