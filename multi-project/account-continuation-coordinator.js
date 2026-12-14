"use strict";

class AccountContinuationCoordinator {
  constructor({admission, handlers = {}} = {}) {
    if (!admission || typeof admission.snapshot !== "function") throw new TypeError("admission is required");
    this.admission = admission;
    this.handlers = new Map(Object.entries(handlers));
  }

  setHandler(ownerType, handler) {
    this.handlers.set(String(ownerType), handler);
    return this;
  }

  adapter(ownerType) {
    const type = String(ownerType);
    return {
      prepareForAccountSwitch: input => this.prepare(type, input),
      resumeAfterAccountSwitch: input => this.resume(type, input)
    };
  }

  running(ownerType, {recovering = false} = {}) {
    const type = String(ownerType);
    const active = (this.admission.snapshot().requests || []).filter(item => item.ownerType === type && (item.status === "running" || recovering && item.status === "unconfirmed"));
    // The project IPC boundary and the durable feature runtime can hold two
    // leases for one logical owner. Checkpoint that owner once and interrupt
    // every matching lease through interruptOwner().
    return [...new Map(active.map(item => [`${item.projectId}\0${item.ownerId}`,item])).values()];
  }

  async prepare(ownerType, input = {}) {
    const active = this.running(ownerType,{recovering:input.recovering===true});
    if (!active.length) return {status:"checkpointed", safeContinuation:false, owners:[]};
    const handler = this.handlers.get(ownerType);
    if (!handler || typeof handler.checkpoint !== "function") {
      return {status:"unconfirmed", safeContinuation:false, owners:[], reason:`No account-switch handler for ${ownerType}`, activeOwners:active.map(item => ({projectId:item.projectId, ownerId:item.ownerId}))};
    }
    const owners = [],failures=[];
    for (const request of active) {
      try{
        const continuation = await handler.checkpoint({...request, transactionId:input.transactionId, oldGeneration:input.oldGeneration});
        if(continuation?.resumable===false){failures.push({projectId:request.projectId,ownerId:request.ownerId,reason:`Active ${ownerType} owner did not produce a durable continuation.`});continue;}
        owners.push({projectId:request.projectId, ownerId:request.ownerId, continuation:continuation || {}});
        await this.admission.interruptOwner(request.projectId, request.ownerType, request.ownerId, {outcome:"paused", reasonCode:"ACCOUNT_SWITCH", stopped:true});
      }catch(error){failures.push({projectId:request.projectId,ownerId:request.ownerId,reason:String(error?.message||error)});}
    }
    // Every independent active owner must reach a durable boundary. A partial
    // checkpoint is not sufficient: switching would still kill the owner that
    // failed. Successfully paused owners remain in the record so the barrier
    // can wake them again when it aborts the account switch.
    const status=failures.length?"unconfirmed":"checkpointed";
    return {status, safeContinuation:owners.length > 0, owners,failures,...(status==="unconfirmed"?{reason:`One or more active ${ownerType} owners did not reach a durable checkpoint.`}:{})};
  }

  async resume(ownerType, input = {}) {
    const checkpoint = input.checkpoint || {};
    const owners = Array.isArray(checkpoint.owners) ? checkpoint.owners : [];
    if (!owners.length) return [];
    const handler = this.handlers.get(ownerType);
    if (!handler || typeof handler.resume !== "function") throw Object.assign(new Error(`No account-switch resume handler for ${ownerType}`), {code:"ACCOUNT_SWITCH_RESUME_UNAVAILABLE"});
    const results = [];
    for (const owner of owners) {
      try{results.push(await handler.resume({...owner, transactionId:input.transactionId, oldGeneration:input.oldGeneration, newGeneration:input.newGeneration}));}
      catch(error){results.push({status:"failed",projectId:owner.projectId,ownerId:owner.ownerId,error:String(error?.message||error)});}
    }
    if(results.some(item=>item?.status==="failed"))return {status:"degraded",results};
    return results;
  }
}

module.exports = {AccountContinuationCoordinator};
