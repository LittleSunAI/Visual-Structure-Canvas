"use strict";
const {EventEmitter}=require("node:events");
const {limitWindows}=require("../codex/rate-limit-math");
const {isCapacityError}=require("../project-workflow/project-scheduler");
const {notifyObservers}=require("./notify-observers");
function isProviderAccessFailure(error){
 if(isCapacityError(error))return true;
 // Authentication can fail between roles while cached limit statistics still
 // look positive. Treat the exact native error as unavailable access, not a
 // completed task and not a reason to start the next queued model.
 const seen=new Set();for(let value=error;value&&typeof value==='object'&&!seen.has(value);value=value.cause){seen.add(value);if(value.code==='authentication_required'||value.errorCode==='authentication_required')return true;}return false;
}
function invalidWindows(response={}){
 const byId=response.rateLimitsByLimitId,snapshots=byId&&typeof byId==="object"&&Object.keys(byId).length?Object.values(byId):[response.rateLimits];
 return snapshots.filter(Boolean).some(snapshot=>[snapshot.primary,snapshot.secondary].filter(Boolean).some(window=>typeof window.usedPercent!=="number"||!Number.isFinite(window.usedPercent)||window.usedPercent<0||window.usedPercent>100));
}

// Reuses the native account reader and the broker's persisted quota fence.
// Cached statistics, reset timestamps and partial positive updates cannot
// reopen admission. Only a fresh read bound to the current RPC/account can.
class ProviderAccessBinding extends EventEmitter{
 constructor({usage,admission,accountGeneration,wake=()=>{}}){
  super();Object.assign(this,{usage,admission,accountGeneration,wake});this.proof=null;this.closed=false;this.fenceRevision=0;this.minimumReadSequence=-1;this.fencePending=null;
  this.onEvidence=e=>this.handle(e).catch(error=>notifyObservers(this,"diagnostic",{code:error.code||"PROVIDER_EVIDENCE_FAILED",message:String(error.message)}));
  this.onChanged=()=>{if(usage.account.status!=="ready")this.proof=null;this.wake();};
  this.onTerminal=result=>{void this.reportCapacityFailure({error:{cause:result.error,code:result.errorCode},accountGeneration:result.accountGeneration??Number(this.accountGeneration())}).catch(error=>notifyObservers(this,"diagnostic",{code:"PROVIDER_FENCE_FAILED",message:String(error.message)}));};
  usage.on("provider-evidence",this.onEvidence);usage.on("changed",this.onChanged);usage.on("turn-terminal",this.onTerminal);
 }
 current(e){return !this.closed&&e.rpc===this.usage.rpc&&e.accountGeneration===Number(this.accountGeneration())&&e.sequence===this.usage.accessEvidenceSequence;}
 isReady(){return !this.closed&&this.proof?.rpc===this.usage.rpc&&this.proof?.accountGeneration===Number(this.accountGeneration())&&this.usage.account.status==="ready"&&this.admission.isProviderAvailable();}
 async reportCapacityFailure({error,accountGeneration}){
  if(this.closed||Number(accountGeneration)!==Number(this.accountGeneration())||!isProviderAccessFailure(error))return false;
  // Invalidate synchronously, even if persisting the common fence fails. A
  // read already requested before this error cannot prove recovery afterwards.
  this.proof=null;this.fenceRevision++;this.minimumReadSequence=this.usage.accessEvidenceSequence;
  const pending=this.admission.setRateLimit(0);this.fencePending=pending;
  try{await pending;this.wake();return true;}finally{if(this.fencePending===pending)this.fencePending=null;}
 }
 async handle(e){
  if(!this.current(e))return;
  if(invalidWindows(e.response)){this.proof=null;this.wake();return;}
  const windows=limitWindows(e.response);
  if(windows.some(window=>window.remainingPercent<=0)){
   this.proof=null;await this.admission.setRateLimit(0);this.wake();return;
  }
  if(e.kind!=="read")return;
  this.proof=null;
  if(!windows.length){this.wake();return;}
  if(e.sequence<=this.minimumReadSequence)return;
  const revision=this.fenceRevision;
  if(this.fencePending)await this.fencePending.catch(()=>{});
  if(!this.current(e)||revision!==this.fenceRevision)return;
  await this.admission.confirmProviderAccess({accountGeneration:e.accountGeneration});
  if(!this.current(e)||revision!==this.fenceRevision)return;
  this.proof={rpc:e.rpc,accountGeneration:e.accountGeneration};
  this.wake();await this.admission.refreshAdmission();
 }
 dispose(){this.closed=true;this.proof=null;this.usage.off("provider-evidence",this.onEvidence);this.usage.off("changed",this.onChanged);this.usage.off("turn-terminal",this.onTerminal);}
}
module.exports={ProviderAccessBinding,isProviderAccessFailure};
