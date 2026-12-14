"use strict";
// Only the principal's resource-free control conversation may outlive worker
// queue pauses. Provider/account/shutdown fences and model capacity still apply.
// Analysts, native workers, raw project access and delegated leases never match.
function isCoordinatorAdmission(request){
 return request?.projectId==="global-advisor"&&request.ownerType==="auxiliary"&&typeof request.ownerId==="string"&&request.ownerId.startsWith("advisor:")&&request.requiresModel===true&&request.class==="interactive"&&Array.isArray(request.resourceClaims)&&request.resourceClaims.length===0&&!request.resourceParent;
}
module.exports={isCoordinatorAdmission};
