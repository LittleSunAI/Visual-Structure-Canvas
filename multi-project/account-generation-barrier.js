"use strict";

const crypto = require("crypto");
const {AtomicJsonStore} = require("./atomic-json-store");
const {invariant} = require("./errors");

class AccountGenerationBarrier {
  constructor({filePath, admission, adapters = {}, switchCredentials, observeOldGeneration = async () => [], afterAdmissionReopen = null, onCompleted = async () => {}, clock = Date.now, timeoutMs = 180000, idFactory = crypto.randomUUID} = {}) {
    this.store = new AtomicJsonStore({filePath}); this.admission = admission; this.adapters = new Map(Object.entries(adapters));
    this.switchCredentials = switchCredentials; this.observeOldGeneration = observeOldGeneration; this.afterAdmissionReopen = typeof afterAdmissionReopen === "function" ? afterAdmissionReopen : null; this.onCompleted = onCompleted; this.clock = clock; this.timeoutMs = timeoutMs; this.idFactory = idFactory;
    this.state = {schemaVersion: 1, generation: 0, transaction: null}; this.serial = Promise.resolve();
  }

  async initialize({generation = 0} = {}) {
    const raw = await this.store.read(null);
    if (raw?.schemaVersion === 1) this.state = raw;
    else { this.state = {...this.state, generation:Math.max(0, Number(generation) || 0)}; await this.store.write(this.state); }
    // A normal application shutdown deliberately closes global admission and
    // persists that fence.  It is a process-lifetime barrier, so do not carry
    // it into the next healthy process.  An unfinished account switch is the
    // exception: its barrier remains closed until reconciliation is explicit.
    if (!this.state.transaction || ["COMPLETED", "FAILED"].includes(this.state.transaction.phase)) {
      await this.admission.reopenGlobal();
    } else {
      await this.admission.closeGlobal({reason:"account-switch-recovery"});
    }
    return this.snapshot();
  }
  generation() { return this.state.generation; }

  switch(input = {}) {
    // Individual I/O calls own their timeouts. Do not release serialization
    // while an uncancelled credential change is still running in the background.
    const operation = this.serial.catch(() => {}).then(() => this.#switch(input));
    this.serial = operation;
    return operation;
  }

  async #switch(input) {
    const unfinished=this.state.transaction&&! ["COMPLETED", "FAILED"].includes(this.state.transaction.phase);
    let transactionId,oldGeneration;
    if(unfinished){
      transactionId=this.state.transaction.transactionId;
      oldGeneration=Number(this.state.transaction.oldGeneration??this.state.generation);
      this.state.transaction.checkpoints||={};
      this.state.transaction.recoveredAt=this.clock();
    }else{
      transactionId = this.idFactory(); oldGeneration = this.state.generation;
      this.state.transaction = {transactionId, phase: "FENCING", oldGeneration, requestedAt: this.clock(), trigger: input.trigger || null, checkpoints: {}};
    }
    await this.store.write(this.state);
    await this.admission.closeGlobal({reason: "account-switch"});
    this.state.transaction.phase = "CHECKPOINTING"; await this.store.write(this.state);
    for(const [id,adapter] of this.adapters){
      if(Object.hasOwn(this.state.transaction.checkpoints,id))continue;
      try{this.state.transaction.checkpoints[id]=await adapter.prepareForAccountSwitch({transactionId,oldGeneration,recovering:Boolean(unfinished)});}
      catch(error){this.state.transaction.checkpoints[id]={status:"unconfirmed",reason:String(error?.message||error)};}
      await this.store.write(this.state);
    }
    const unconfirmed=Object.entries(this.state.transaction.checkpoints).filter(([,checkpoint])=>checkpoint?.status==="unconfirmed");
    if(unconfirmed.length){
      await this.admission.reopenGlobal();
      const continuations=await this.#resumeCheckpoints({transactionId,oldGeneration,newGeneration:oldGeneration});
      this.state.transaction={...this.state.transaction,phase:"FAILED",outcome:"checkpoint-failed",failedAt:this.clock(),continuations,checkpointFailures:unconfirmed.map(([id,checkpoint])=>({id,reason:checkpoint.reason||"unconfirmed"}))};
      await this.store.write(this.state);
      const error=Object.assign(new Error("Account switch was stopped because active work could not be checkpointed safely."),{code:"ACCOUNT_SWITCH_CHECKPOINT_FAILED",checkpoint:this.snapshot()});
      throw error;
    }
    this.state.transaction.phase = "SWITCHING"; await this.store.write(this.state);
    let credentials;
    const confirmedGeneration=Number(input.confirmedGeneration||0);
    try{credentials=unfinished&&confirmedGeneration>oldGeneration?{switched:true,generation:confirmedGeneration,recovered:true}:await this.switchCredentials({...input,deferRecovery:true});}
    catch(error){
      this.state.transaction={...this.state.transaction,phase:"FAILED",outcome:"error",failedAt:this.clock(),error:String(error?.message||error)};
      for(const [id,adapter] of this.adapters){
        try{await adapter.accountSwitchFailed?.({error,checkpoint:this.state.transaction.checkpoints[id]});}
        catch(failure){this.state.transaction.ownerFailure=String(failure?.message||failure);}
      }
      await this.admission.reopenGlobal();
      if(error?.code==="ACCOUNT_SWITCH_CHECKPOINT_FAILED"){
        await this.admission.reopenGlobal();
        const finishRecovery=typeof input.afterAdmissionReopen==="function"?input.afterAdmissionReopen:this.afterAdmissionReopen;
        if(typeof finishRecovery==="function")this.state.transaction.postSwitch=await finishRecovery({transactionId,oldGeneration,newGeneration:oldGeneration,credentials:null});
      }
      await this.store.write(this.state);
      throw error;
    }
    if (credentials?.switched === false) {
      await this.admission.reopenGlobal();
      const continuations=await this.#resumeCheckpoints({transactionId,oldGeneration,newGeneration:oldGeneration});
      const finishRecovery = typeof input.afterAdmissionReopen === "function" ? input.afterAdmissionReopen : this.afterAdmissionReopen;
      const postSwitch = typeof finishRecovery === "function"
        ? await finishRecovery({transactionId,oldGeneration,newGeneration:oldGeneration,credentials})
        : null;
      this.state.transaction = {...this.state.transaction, phase:"COMPLETED", outcome:postSwitch?.status === "failed"?"degraded":"not-switched", completedAt:this.clock(), continuations, postSwitch, credentialsConfirmed:false};
      await this.store.write(this.state);
      const completed = this.snapshot();
      await this.onCompleted(completed);
      return completed;
    }
    const newGeneration = Math.max(oldGeneration + 1,Number(credentials?.generation||0));
    this.state.generation = newGeneration; this.state.transaction.newGeneration = newGeneration; this.state.transaction.phase = "RECONCILING"; await this.store.write(this.state);
    const observations = await this.observeOldGeneration({transactionId, oldGeneration, newGeneration});
    // New work may only be dispatched against the new generation. Reopen the
    // admission gate before asking proven owners to continue.
    await this.admission.reopenGlobal();
    const continuations=await this.#resumeCheckpoints({transactionId,oldGeneration,newGeneration});
    const finishRecovery = typeof input.afterAdmissionReopen === "function" ? input.afterAdmissionReopen : this.afterAdmissionReopen;
    const postSwitch = typeof finishRecovery === "function"
      ? await finishRecovery({transactionId,oldGeneration,newGeneration,credentials})
      : null;
    const outcome = postSwitch?.status === "failed" || continuations.some(item=>item.status==="rejected"||item.value?.status==="degraded") ? "degraded" : "completed";
    this.state.transaction = {...this.state.transaction, phase: "COMPLETED", outcome, completedAt: this.clock(), observations, continuations, postSwitch, credentialsConfirmed: Boolean(credentials)};
    await this.store.write(this.state);
    const completed = this.snapshot();
    await this.onCompleted(completed);
    return completed;
  }

  async #resumeCheckpoints({transactionId,oldGeneration,newGeneration}){
    const continuations=[];
    for(const [id,adapter] of this.adapters){
      const checkpoint=this.state.transaction.checkpoints[id];
      // On a checkpoint failure the same adapter may already have paused some
      // owners before another independent owner failed. Resume those proven
      // continuations as the switch is rolled back.
      if(checkpoint?.safeContinuation!==true)continue;
      try{continuations.push({id,status:"fulfilled",value:await adapter.resumeAfterAccountSwitch?.({transactionId,oldGeneration,newGeneration,checkpoint})});}
      catch(error){continuations.push({id,status:"rejected",reason:String(error?.message||error)});}
    }
    return continuations;
  }

  snapshot() { return JSON.parse(JSON.stringify(this.state)); }
}

module.exports = {AccountGenerationBarrier};
