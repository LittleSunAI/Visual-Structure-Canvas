"use strict";

// Provider payloads have no Canvas ownerKind. Trust the backend admission
// context instead. Steering borrows only the live turn's own recorded lease.
function createModelDispatchGuard({admission,context,providerReady,validateTarget=null}){
 return ({runtime,request,kind="start"})=>{
  if(!providerReady())return false;
  const admitted=kind==="steer"?runtime?.modelExecution:context.getStore();
  if(!admitted?.admissionLeaseId&&!admitted?.lease?.leaseId)return false;
  const binding={projectId:admitted.projectId,ownerType:admitted.ownerType,ownerId:admitted.ownerId,admissionLeaseId:admitted.admissionLeaseId||admitted.lease.leaseId};
  const lease=admission.validateLease(binding.admissionLeaseId,{projectId:binding.projectId,ownerType:binding.ownerType,ownerId:binding.ownerId,requiresModel:true});
  if(validateTarget)validateTarget({runtime,request,kind,binding,lease});
  return Object.freeze(binding);
 };
}
module.exports={createModelDispatchGuard};
