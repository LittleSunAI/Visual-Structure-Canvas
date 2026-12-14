"use strict";
const {randomUUID} = require("node:crypto");
const {AsyncLocalStorage} = require("node:async_hooks");
const {invariant} = require("../multi-project/errors");
const {physicalPath} = require("../multi-project/model-source-permissions");
const {safeId,fingerprint} = require("./contracts");
const observationScope = new AsyncLocalStorage();
const passiveReadOwners = new Set();
const observationOwner = value => `${value.projectId}:${value.ownerId}`;
// Reconciliation cannot wait for admission which startup opens after recovery.
// This is a host-only read context: unavailable proof remains unknown, and the
// ordinary metadata/command callers keep their existing admission behaviour.
const withMetadataObservation = callback => observationScope.run(true, callback);
// An admitted worker may be launched by a queue wake emitted inside an
// observer. Its execution is active IO; the surrounding observer stays passive.
const withMetadataExecution = callback => observationScope.run(false, callback);
const isMetadataObservation = () => observationScope.getStore()===true;
// Only the observer's addressed READ grant/release is passive. A writer,
// ordinary read, expiry, provider change or native transition must still wake
// the common queue. This changes notifications, never admission or ownership.
// Broker drain can grant a queued read from a different caller's async scope.
// Track only its temporary trusted request identity, not the emitting scope.
const shouldWakeForContentResourceChange = event => !(['acquired','released'].includes(event?.type)
  && event.payload?.ownerType==='project-content-metadata'
  && passiveReadOwners.has(observationOwner(event.payload))
  && event.payload.claims?.length>0
  && event.payload.claims.every(claim=>claim.mode==='read'));

const contextIdentity = runtime => {
  invariant(runtime?.projectId && runtime.sourceRoot && Number.isSafeInteger(runtime.contextEpoch), "CONTENT_CONTEXT_REQUIRED", "Metadata needs the current native project context.");
  return fingerprint({projectId:runtime.projectId,contextEpoch:runtime.contextEpoch,sourceRoot:physicalPath(runtime.sourceRoot),canvasRoot:runtime.canvasStoreRoot?physicalPath(runtime.canvasStoreRoot):null});
};
// Short addressed metadata access, through the existing broker. No model slot,
// native phase, same-owner bypass or blanket draft-root reservation.
class ContentMetadataAccess {
  constructor({admission,contextForProject}) {
    invariant(admission && typeof contextForProject === "function", "CONTENT_METADATA_ADMISSION_REQUIRED", "Content metadata requires the common admission broker.");
    Object.assign(this,{admission,contextForProject});
  }
  async captureContext(projectId) {
    safeId(projectId);
    const runtime=await this.contextForProject(projectId);
    invariant(runtime?.projectId===projectId,"TARGET_MISMATCH","Metadata belongs to another project context.");
    return {projectId,identity:contextIdentity(runtime),accountGeneration:Number(this.admission.accountGeneration())};
  }
  async run(context,claims,callback,existingLease=null,{signal=null,existingOwner=null,captureRequest=null,waitForAdmission=true}={}) {
    invariant(context && Array.isArray(claims) && claims.length && claims.every(claim=>claim.resourceRoot && claim.confidence==="exact"),"CONTENT_METADATA_SCOPE_REQUIRED","Metadata access requires exact native record addresses.");
    invariant(!signal?.aborted,"OPERATION_STOPPED","Addressed metadata IO was stopped before admission.");
    const ownerId=existingLease ? existingLease.ownerId : `metadata-${randomUUID()}`;
    const request={projectId:context.projectId,ownerType:"project-content-metadata",ownerId,idempotencyKey:ownerId,accountGeneration:context.accountGeneration,requiresModel:false,resourceClaims:claims};
    captureRequest?.(request);
    const passiveRead=!existingLease&&isMetadataObservation()&&claims.every(claim=>claim.mode==='read');
    if(passiveRead)passiveReadOwners.add(observationOwner(request));
    try {
    let lease=existingLease;
    if(!lease && (observationScope.getStore()||waitForAdmission===false)){
      if(observationScope.getStore())invariant(claims.every(claim=>claim.mode==='read'),'CONTENT_METADATA_SCOPE_REQUIRED','Native observation admits only exact reads.');
      const accepted=await this.admission.accept(request);
      if(accepted.status!=='running'){
        // Interrupt only this unused short request. If it acquired a lease
        // meanwhile, no callback/IO started, so that lease can safely settle.
        await this.admission.interruptRequest(accepted.requestId);
        const current=this.admission.snapshot().requests.find(item=>item.requestId===accepted.requestId);
        if(current?.lease)await this.admission.release(current.lease.leaseId,{outcome:'stopped'});
        invariant(false,'CONTENT_METADATA_NOT_READY','Native metadata is not admitted; retain its cycle and reconcile later.');
      }
      lease=accepted.lease;
    }
    if(!lease)lease=await this.admission.acquire(request,{signal,requestScopedCancellation:true});
    let outcome="completed";
    try {
      const validate=async()=>{
        invariant(!signal?.aborted,"OPERATION_STOPPED","Addressed metadata IO was stopped.");
        const live=await this.contextForProject(context.projectId);
        invariant(contextIdentity(live)===context.identity,"STALE_PROJECT_CONTEXT","Metadata request belongs to an obsolete project context.");
        invariant(!live.lifecycle || live.lifecycle==="open","CLOSING_IN_PROGRESS","Metadata cannot write a closing project.");
        invariant(!existingOwner || existingLease&&existingOwner.ownerId===ownerId&&['project-content','project-content-command'].includes(existingOwner.ownerType),'CONTENT_METADATA_SCOPE_REQUIRED','Borrowed native metadata identity must match its trusted invocation.');
        const checked=this.admission.validateLease(lease.leaseId,{projectId:context.projectId,ownerType:existingLease?(existingOwner?.ownerType||"project-content-command"):"project-content-metadata",ownerId});
        if(existingLease){
          const {normalizeClaim}=require("../multi-project/resource-coordinator");
          invariant(checked.requiresModel===false,"CONTENT_METADATA_SCOPE_REQUIRED","Message capture cannot borrow a model lease.");
          for(const claim of claims){const needed=normalizeClaim(context.projectId,claim);invariant(checked.resourceClaims.some(held=>held.projectId===needed.projectId && held.resourceRoot===needed.resourceRoot && held.domain===needed.domain && held.namespace===needed.namespace && held.confidence==="exact" && (held.mode==="write" || needed.mode==="read")),"CONTENT_METADATA_SCOPE_REQUIRED","Borrowed metadata grant must cover every exact native record.");}
        }
      };
      await validate();
      return await callback(validate,{lease});
    } catch(error) {outcome="error";throw error;}
    finally {if(!existingLease)await this.admission.release(lease.leaseId,{outcome});}
    } finally {if(passiveRead)passiveReadOwners.delete(observationOwner(request));}
  }
}
module.exports={ContentMetadataAccess,withMetadataObservation,withMetadataExecution,isMetadataObservation,shouldWakeForContentResourceChange,contextIdentity};
