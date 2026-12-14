"use strict";
const {invariant}=require('../multi-project/errors'),{normalizeClaim}=require('../multi-project/resource-coordinator');
// Synchronous per-chunk guard for an already admitted short metadata read.
// Context/lifecycle validation still runs before/after IO in MetadataAccess.
function ownedMetadataPermit({admission,lease,projectId}){
 invariant(admission&&lease?.leaseId&&lease.projectId===projectId&&['project-content-metadata','project-content-command','project-content'].includes(lease.ownerType),'CONTENT_METADATA_SCOPE_REQUIRED','Owned byte read needs its exact admitted non-model metadata owner.');
 return {validate(claims){const held=admission.validateLease(lease.leaseId,{projectId,ownerType:lease.ownerType,ownerId:lease.ownerId,requiresModel:false});invariant(held.requiresModel===false,'CONTENT_METADATA_SCOPE_REQUIRED','Owned metadata IO cannot borrow a model turn.');for(const claim of claims){const needed=normalizeClaim(projectId,claim);invariant(held.resourceClaims.some(value=>value.projectId===needed.projectId&&value.resourceRoot===needed.resourceRoot&&value.domain===needed.domain&&value.namespace===needed.namespace&&value.confidence==='exact'&&(value.mode==='write'||needed.mode==='read')),'CONTENT_METADATA_SCOPE_REQUIRED','Owned byte read lies outside its exact admitted material address.');}return held;}};
}
module.exports={ownedMetadataPermit};
