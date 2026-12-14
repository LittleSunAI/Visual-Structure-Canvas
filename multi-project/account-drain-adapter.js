"use strict";

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

class AccountDrainAdapter {
  constructor({admission,ownerTypes=[],timeoutMs=4000,pollMs=25,clock=Date.now,interrupt=null}={}){
    if(!admission||typeof admission.snapshot!=="function")throw new TypeError("admission is required");
    this.admission=admission;this.ownerTypes=new Set(ownerTypes.map(String));this.timeoutMs=Math.max(0,Number(timeoutMs)||0);this.pollMs=Math.max(1,Number(pollMs)||1);this.clock=clock;this.interrupt=interrupt;
  }
  active(){return (this.admission.snapshot().requests||[]).filter(item=>this.ownerTypes.has(String(item.ownerType))&&["running","pausing","unconfirmed"].includes(item.status)).map(item=>({projectId:item.projectId,ownerType:item.ownerType,ownerId:item.ownerId,status:item.status}));}
  async prepareForAccountSwitch(){
    const deadline=this.clock()+this.timeoutMs;
    let active=this.active();
    if(active.length&&this.interrupt){
      await this.interrupt(active);
      for(const owner of active)await this.admission.interruptOwner(owner.projectId,owner.ownerType,owner.ownerId,{outcome:"paused",reasonCode:"ACCOUNT_SWITCH"});
      active=this.active();
    }
    while(active.length&&this.clock()<deadline){await wait(this.pollMs);active=this.active();}
    if(active.length)return {status:"unconfirmed",safeContinuation:false,reason:"An active non-replayable request did not finish before account rotation.",activeOwners:active};
    return {status:"checkpointed",safeContinuation:false,owners:[]};
  }
  async resumeAfterAccountSwitch(){return [];}
}

module.exports={AccountDrainAdapter};
