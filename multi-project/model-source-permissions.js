"use strict";
const fs=require("node:fs"),path=require("node:path");
const {invariant}=require("./errors");
const {turnRequestPolicy}=require("../codex/turn-request-builder");

function physicalPath(value){
 let current=path.resolve(value),suffix=[];
 for(;;){
  try{return path.join(fs.realpathSync.native(current),...suffix).replace(/\\/g,"/").replace(/\/$/,"").toLowerCase();}
  catch(error){
   if(!["ENOENT","ENOTDIR"].includes(error.code))throw error;
   const parent=path.dirname(current);if(parent===current)throw error;
   suffix.unshift(path.basename(current));current=parent;
  }
 }
}
const inside=(child,root)=>child===root||child.startsWith(root+"/");
function sourceWriteRoots(request,policy){
 if(request.permissions){
  invariant(request.permissions===policy.permissionProfileId,"MODEL_PERMISSION_SCOPE_CHANGED","Turn permissions changed after preparation.");
  const profile=policy.permissionProfileConfig?.[`permissions.${request.permissions}`];
  invariant(profile,"MODEL_PERMISSION_SCOPE_UNKNOWN","The actual permission profile is not recorded.");
  if(profile.extends===":read-only")return [];
  if(profile.extends===":workspace")return [...(request.runtimeWorkspaceRoots||[]),request.cwd].filter(Boolean);
  invariant(profile.filesystem&&profile.filesystem[":root"]==="deny","MODEL_PERMISSION_SCOPE_UNKNOWN","The custom filesystem boundary is unknown.");
  return Object.entries(profile.filesystem).filter(([root,mode])=>!root.startsWith(":")&&mode==="write").map(([root])=>root);
 }
 if(request.sandboxPolicy?.type==="readOnly")return [];
 invariant(request.sandboxPolicy?.type==="workspaceWrite","MODEL_PERMISSION_SCOPE_UNKNOWN","The actual source permission boundary is unknown.");
 // workspace-write treats cwd as writable as well as explicit writableRoots.
 return [...(request.sandboxPolicy.writableRoots||[]),request.cwd].filter(Boolean);
}

function validateModelSourcePermissions({request,lease,sourceRoot}){
 const policy=turnRequestPolicy(request);
 invariant(policy,"MODEL_PERMISSION_SCOPE_UNKNOWN","Dispatch requires the policy used to prepare this request.");
 const claims=lease.resourceClaims||[];
 const systemWriter=claims.some(claim=>claim.domain==="source"&&claim.mode==="write"&&claim.namespace==="system-wide");
 if(request.sandboxPolicy?.type==="dangerFullAccess"){
  invariant(systemWriter,"MODEL_SOURCE_WRITE_NOT_ADMITTED","Full access requires a system-wide source writer.");return;
 }
 const product=physicalPath(sourceRoot),roots=sourceWriteRoots(request,policy).map(physicalPath);
 for(const root of roots){
  if(!inside(root,product)&&!inside(product,root))continue;
  const covered=systemWriter||claims.some(claim=>claim.domain==="source"&&claim.mode==="write"&&claim.resourceRoot&&claim.namespace==="project-baseline"&&inside(root,physicalPath(claim.resourceRoot)));
  invariant(covered,"MODEL_SOURCE_WRITE_NOT_ADMITTED","Prepared model permissions exceed the admitted source scope.");
 }
}
module.exports={validateModelSourcePermissions,physicalPath};
