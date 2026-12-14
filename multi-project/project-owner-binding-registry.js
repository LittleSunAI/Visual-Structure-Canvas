"use strict";

const {AtomicJsonStore} = require("./atomic-json-store");
const {invariant} = require("./errors");

// Workflow task IDs (including the initial "project-task") are local to a
// project. Provider thread owners retain their existing global identities.
function key(ownerType, ownerId, projectId) { return ownerType==="project-workflow" ? `${String(ownerType)}\u0000${String(projectId)}\u0000${String(ownerId)}` : `${String(ownerType)}\u0000${String(ownerId)}`; }
function emptyState() { return {schemaVersion:1, revision:0, bindings:{}, updatedAt:new Date(0).toISOString()}; }
function assertThreadAvailable(bindings,bindingKey,requested,threadId){
  const value=String(threadId||"").trim();if(!value)return;
  // Multiple ordinary submission records may legitimately point at their one
  // canonical ordinary chat.  Crossing a subsystem boundary is never valid.
  const collision=Object.entries(bindings).find(([otherKey,record])=>otherKey!==bindingKey&&String(record?.correlations?.threadId||"")===value&&(record?.ownerType!==requested.ownerType||record?.projectId!==requested.projectId));
  invariant(!collision,"TARGET_MISMATCH","Conversation thread is already bound to another execution owner.",{threadId:value,ownerType:requested.ownerType,ownerId:requested.ownerId,existingOwnerType:collision?.[1]?.ownerType,existingOwnerId:collision?.[1]?.ownerId});
}

class ProjectOwnerBindingRegistry {
  constructor({filePath, store = null, clock = Date.now} = {}) {
    this.store = store || new AtomicJsonStore({filePath});
    this.clock = clock;
    this.state = null;
    this.serial = Promise.resolve();
  }

  async initialize() {
    if (this.state) return this.snapshot();
    const raw = await this.store.read(null);
    const state = raw?.schemaVersion === 1 && raw.bindings && typeof raw.bindings === "object" ? raw : emptyState();
    // Preserve legacy task bindings under their full identity on load. This
    // does not create a new owner, change correlations or discard history.
    const bindings={};
    for(const record of Object.values(state.bindings)){
      const bindingKey=key(record.ownerType,record.ownerId,record.projectId);
      invariant(!bindings[bindingKey],"TARGET_MISMATCH","Duplicate persisted execution owner identity.");bindings[bindingKey]=record;
    }
    this.state={...state,bindings};
    return this.snapshot();
  }

  async resolveOrClaim({projectId, contextEpoch, ownerType, ownerId, target = {}} = {}) {
    const requested = {projectId:String(projectId||""), contextEpoch:Number(contextEpoch), ownerType:String(ownerType||""), ownerId:String(ownerId||"")};
    invariant(requested.projectId && requested.ownerType && requested.ownerId, "TARGET_MISMATCH", "Owner binding is incomplete.");
    invariant(Number.isInteger(requested.contextEpoch) && requested.contextEpoch > 0, "STALE_PROJECT_CONTEXT", "Owner binding requires a project context epoch.");
    const operation = this.serial.catch(()=>{}).then(async()=>{
      const bindingKey=key(requested.ownerType,requested.ownerId,requested.projectId),existing=this.state.bindings[bindingKey];
      assertThreadAvailable(this.state.bindings,bindingKey,requested,target?.threadId);
      if(existing){
        invariant(existing.projectId===requested.projectId,"TARGET_MISMATCH","Execution owner already belongs to another project.",{ownerType:requested.ownerType,ownerId:requested.ownerId,expectedProjectId:existing.projectId,actualProjectId:requested.projectId});
        return {...existing,existing:true};
      }
      const correlations={};
      for(const name of ["taskId","runId","threadId","turnId","operationId","jobId","sessionId","workspaceId","workItemId"]){const value=String(target?.[name]||"").trim();if(value)correlations[name]=value;}
      const now=new Date(this.clock()).toISOString(),record={schemaVersion:1,...requested,correlations,createdAt:now,updatedAt:now};
      const next={...this.state,bindings:{...this.state.bindings,[bindingKey]:record},revision:Number(this.state.revision||0)+1,updatedAt:now};
      await this.store.write(next);this.state=next;
      return {...record,existing:false};
    });
    this.serial=operation;
    return operation;
  }

  async correlate({projectId, contextEpoch, ownerType, ownerId, target = {}} = {}) {
    const requested={projectId:String(projectId||""),contextEpoch:Number(contextEpoch),ownerType:String(ownerType||""),ownerId:String(ownerId||"")};
    invariant(requested.projectId&&requested.ownerType&&requested.ownerId,"TARGET_MISMATCH","Owner binding is incomplete.");
    invariant(Number.isInteger(requested.contextEpoch)&&requested.contextEpoch>0,"STALE_PROJECT_CONTEXT","Owner binding requires a project context epoch.");
    const operation=this.serial.catch(()=>{}).then(async()=>{
      const bindingKey=key(requested.ownerType,requested.ownerId,requested.projectId),existing=this.state.bindings[bindingKey];
      invariant(existing,"TARGET_MISMATCH","Execution owner must be claimed before correlations are recorded.",{ownerType:requested.ownerType,ownerId:requested.ownerId});
      invariant(existing.projectId===requested.projectId,"TARGET_MISMATCH","Execution owner already belongs to another project.",{ownerType:requested.ownerType,ownerId:requested.ownerId,expectedProjectId:existing.projectId,actualProjectId:requested.projectId});
      const correlations={...(existing.correlations||{})};
      assertThreadAvailable(this.state.bindings,bindingKey,requested,target?.threadId);
      const stable=new Set(["taskId","threadId","jobId","sessionId","workspaceId","workItemId"]);
      for(const name of ["taskId","runId","threadId","turnId","operationId","jobId","sessionId","workspaceId","workItemId"]){const value=String(target?.[name]||"").trim();if(value){const prior=String(correlations[name]||"").trim();
        // An Idea Architect workspace owns several stage-specific conversations.
        // Their ownership is checked per thread by the chat registry; this binding owns the workspace, not one thread.
        const immutable=stable.has(name)&&!(requested.ownerType==="idea-architect"&&name==="threadId");
        invariant(!immutable||!prior||prior===value,"TARGET_MISMATCH","Execution owner correlation changed after dispatch.",{ownerType:requested.ownerType,ownerId:requested.ownerId,name,prior,value});correlations[name]=value;}}
      const now=new Date(this.clock()).toISOString(),record={...existing,contextEpoch:requested.contextEpoch,correlations,updatedAt:now};
      const next={...this.state,bindings:{...this.state.bindings,[bindingKey]:record},revision:Number(this.state.revision||0)+1,updatedAt:now};await this.store.write(next);this.state=next;return JSON.parse(JSON.stringify(record));
    });
    this.serial=operation;return operation;
  }

  get(ownerType,ownerId,projectId){
    const candidates=ownerType==="project-workflow"&&!projectId?Object.values(this.state?.bindings||{}).filter(record=>record.ownerType===ownerType&&record.ownerId===String(ownerId)):null;
    const value=candidates?(candidates.length===1?candidates[0]:null):this.state?.bindings?.[key(ownerType,ownerId,projectId)];return value?JSON.parse(JSON.stringify(value)):null;
  }
  forProject(projectId){return Object.values(this.state?.bindings||{}).filter(item=>item.projectId===String(projectId)).map(item=>JSON.parse(JSON.stringify(item)));}
  snapshot(){return JSON.parse(JSON.stringify(this.state||emptyState()));}
}

module.exports={ProjectOwnerBindingRegistry};
