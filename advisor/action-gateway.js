"use strict";

const crypto=require("crypto");
const {readActionCatalog}=require("./action-catalog");
const {RegisteredActionRunner}=require("./registered-action-runner");

function safeResult(result){return {status:result.status,exitCode:result.exitCode,signal:result.signal,pid:result.pid,startedAt:result.startedAt,finishedAt:result.finishedAt,stdout:String(result.stdout||"").slice(0,131072),stderr:String(result.stderr||"").slice(0,131072),stdoutTruncated:Boolean(result.stdoutTruncated),stderrTruncated:Boolean(result.stderrTruncated)};}
function eventBody(event){try{return JSON.parse(String(event.text||""));}catch(_){return null;}}
function parameterDigest(parameters){return crypto.createHash("sha256").update(JSON.stringify(Object.fromEntries(Object.keys(parameters).sort().map(key=>[key,parameters[key]])))).digest("hex");}

class AdvisorActionGateway{
  constructor({projectCatalog,scopes,settingsStore,audit,runner=new RegisteredActionRunner(),admit=null,clock=Date.now}={}){this.projectCatalog=projectCatalog;this.scopes=scopes;this.settingsStore=settingsStore;this.audit=audit;this.runner=runner;this.admit=admit;this.clock=clock;this.inFlight=new Map();}
  async previous(commandId){for(const event of (await this.audit.all()).reverse()){const body=eventBody(event);if(body?.commandId===commandId)return body;}return null;}
  run(input={}){
    const id=String(input.commandId||input.clientRequestId||"").trim(),signature=JSON.stringify([String(input.projectId||""),String(input.actionId||""),parameterDigest(input.parameters||{})]);
    const existing=this.inFlight.get(id);
    if(existing){if(existing.signature!==signature)return Promise.reject(Object.assign(new Error("Command belongs to another action target."),{code:"ACTION_IDEMPOTENCY_CONFLICT"}));return existing.promise;}
    const promise=this.#run(input).finally(()=>{if(this.inFlight.get(id)?.promise===promise)this.inFlight.delete(id);});
    this.inFlight.set(id,{signature,promise});return promise;
  }
  async #run({clientRequestId,commandId=clientRequestId,projectId,actionId,parameters={},expectedCatalogRevision=null,expectedCatalogDigest=null,initiator="user"}={}){
    const id=String(commandId||"").trim();if(!id||id.length>200)throw Object.assign(new Error("A stable commandId is required."),{code:"INVALID_COMMAND_ID"});
    const prior=await this.previous(id);if(prior){
      const requestedHash=prior.parameterHashVersion===2?parameterDigest(parameters):crypto.createHash("sha256").update(JSON.stringify(parameters)).digest("hex");
      if(prior.projectId!==String(projectId||"")||prior.actionId!==String(actionId||"")||prior.parameterHash!==requestedHash)throw Object.assign(new Error("Command belongs to another action target or parameter set."),{code:"ACTION_IDEMPOTENCY_CONFLICT"});
      if(["completed","failed","stopped"].includes(prior.status))return {...prior,idempotentReplay:true};throw Object.assign(new Error("The action has an accepted but unresolved outcome; reconcile it before retrying."),{code:"ACTION_INDETERMINATE",actionRunId:prior.actionRunId});
    }
    const project=await this.projectCatalog.resolve(String(projectId||""),{requireUuid:false}),settings=await this.settingsStore.get(),catalog=await readActionCatalog(project.sourceRoot),action=catalog.actions.find(item=>item.id===String(actionId||""));
    if(!action)throw Object.assign(new Error("Registered action was not found."),{code:"ACTION_NOT_FOUND"});
    if(expectedCatalogRevision!==null&&Number(expectedCatalogRevision)!==catalog.revision)throw Object.assign(new Error("Action catalog revision changed."),{code:"STALE_ACTION_CATALOG"});
    if(expectedCatalogDigest!==null&&String(expectedCatalogDigest)!==catalog.sourceDigest)throw Object.assign(new Error("Action catalog content changed."),{code:"STALE_ACTION_CATALOG"});
    if(!action.supportedProfiles.includes(settings.profileId))throw Object.assign(new Error("Action is not allowed by the active technical profile."),{code:"ACTION_PROFILE_DENIED"});
    if(settings.profileId==="advice_read_only"&&!action.readOnly)throw Object.assign(new Error("Read/advice profile permits only explicit read-only handles."),{code:"ACTION_PROFILE_DENIED"});
    if(settings.profileId==="attached_projects"&&!this.scopes.allows(project.sourceRoot))throw Object.assign(new Error("Project is registered but not explicitly attached to the advisor."),{code:"ACTION_SCOPE_DENIED"});
    const actionRunId=crypto.randomUUID(),parameterHash=parameterDigest(parameters),accepted={schemaVersion:1,event:"action.accepted",status:"accepted",actionRunId,commandId:id,clientRequestId:String(clientRequestId||""),projectId:project.projectId,actionId:action.id,initiator:String(initiator),catalogRevision:catalog.revision,catalogDigest:catalog.sourceDigest,parameterHash,parameterHashVersion:2,acceptedAt:new Date(this.clock()).toISOString()};
    // This durable record is the commit point. A process is never spawned if
    // persisting it fails.
    await this.audit.append({eventId:`action:${actionRunId}:accepted`,kind:"action",inputMode:String(initiator)==="voice"?"voice":"text",status:"accepted",projectRefs:[project.projectId],text:JSON.stringify(accepted)});
    let terminal;
    try{
      const execute=()=>this.runner.run({actionRunId,commandId:id,projectId:project.projectId,action,parameters});
      const result=safeResult(await (this.admit?this.admit({actionRunId,commandId:id,project,action},execute):execute()));
      terminal={...accepted,event:`action.${result.status}`,status:result.status,result};
    }catch(error){
      terminal={...accepted,event:"action.failed",status:"failed",result:{status:"failed",code:String(error?.code||"ACTION_RUN_FAILED"),message:String(error?.message||error)}};
    }
    try{
      await this.audit.append({eventId:`action:${actionRunId}:terminal`,kind:"action",inputMode:"system",status:terminal.status,projectRefs:[project.projectId],text:JSON.stringify(terminal)});
      return terminal;
    }catch(error){
      // The side effect already reached a terminal process outcome, but its
      // terminal audit record did not. Never relabel that outcome as a normal
      // failure: callers must reconcile the durable accepted record first.
      return {...accepted,event:"action.indeterminate",status:"indeterminate",result:{observedOutcome:terminal.result,persistenceCode:String(error?.code||"ACTION_AUDIT_FAILED"),persistenceMessage:String(error?.message||error)}};
    }
  }
  stop(actionRunId){return this.runner.stop(actionRunId);}
  async stopProject(projectId){const running=this.runner.list().filter(item=>String(item.projectId)===String(projectId));await Promise.all(running.map(item=>this.runner.stop(item.actionRunId)));return {stopped:running.length};}
  state(){return {running:this.runner.list()};}
}

module.exports={AdvisorActionGateway,safeResult,eventBody};
