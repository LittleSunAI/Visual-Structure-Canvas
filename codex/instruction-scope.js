"use strict";

const crypto=require("crypto");
const fs=require("fs/promises");
const path=require("path");

const INSTRUCTION_SCOPES=Object.freeze({
  ORDINARY_PROJECT:"ordinary-project",
  CONTINUOUS_MANAGED:"continuous-managed",
  ROLE_ISOLATED:"role-isolated"
});
const VALUES=new Set(Object.values(INSTRUCTION_SCOPES));

function instructionScopeError(value){
  const error=new Error(value?`Unknown instructionScope: ${value}.`:"Internal model dispatch requires an explicit instructionScope.");
  error.code="INSTRUCTION_SCOPE_REQUIRED";
  return error;
}

function requireInstructionScope(value,allowed=VALUES){
  const normalized=String(value||"").trim();
  if(!VALUES.has(normalized)||!allowed.has(normalized))throw instructionScopeError(normalized);
  return normalized;
}

function sha256(value){return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;}
async function fileHash(file){try{return sha256(await fs.readFile(file));}catch(_){return null;}}
function permissionRoots(policy){
  const profileId=policy?.permissionProfileId,profile=profileId?policy?.permissionProfileConfig?.[`permissions.${profileId}`]:null,filesystem=profile?.filesystem||{};
  if(profile?.extends||profileId===":workspace"||profileId===":read-only"){
    const parent=profile?.extends||profileId;
    return {
      readableRoots:[],
      writableRoots:parent===":workspace"?[...new Set((policy?.permissionRuntimeWorkspaceRoots||[]).map(value=>path.resolve(value)))]:[],
      rootScope:"declared-runtime-roots; inherited and temporary permissions require effective verification"
    };
  }
  const readable=[],writable=[];
  for(const [root,access] of Object.entries(filesystem)){
    if(root.startsWith(":"))continue;
    if(access==="read"||access==="write")readable.push(path.resolve(root));
    if(access==="write")writable.push(path.resolve(root));
  }
  if(!profile){
    const sandbox=policy?.sandboxPolicy||{};
    if(sandbox.type==="dangerFullAccess")return {readableRoots:["*"],writableRoots:["*"]};
    for(const root of sandbox.writableRoots||[]){
      const resolved=path.resolve(root);readable.push(resolved);writable.push(resolved);
    }
    if(policy?.cwd)readable.push(path.resolve(policy.cwd));
    if(sandbox.type==="readOnly"&&!readable.length)readable.push("*");
  }
  return {readableRoots:[...new Set(readable)],writableRoots:[...new Set(writable)]};
}

async function instructionDeliveryReceipt({scope,ownerKind=null,ownerId=null,role=null,mode=null,instructionSourcePaths=[],developerInstructions="",requestedModelId=null,resolvedModelId=null,requestedReasoningEffort=null,resolvedReasoningEffort=null,accessMode=null,workingRoot=null,controlPlaneRoot=null,policy=null,permissionConfirmation=null,attachments=[],outputSchema=null,userRules=null}={}){
  const sources=[];
  for(const source of [...new Set((instructionSourcePaths||[]).filter(Boolean).map(value=>path.resolve(value)))])sources.push({path:source,sha256:await fileHash(source)});
  const deliveredAttachments=[];
  for(const item of attachments||[]){
    const sourcePath=item?.stagedPath||item?.snapshotPath||item?.sourcePath||null;
    deliveredAttachments.push({name:String(item?.name||sourcePath&&path.basename(sourcePath)||"attachment"),sha256:item?.contentHash||sourcePath&&await fileHash(sourcePath)||null});
  }
  const roots=permissionRoots(policy);
  return {
    schemaVersion:"InstructionDelivery.v1",instructionScope:scope,ownerKind,ownerId,role,mode,...(userRules?{userRules}:{}),
    instructionSources:sources,developerInstructionHash:sha256(Buffer.from(String(developerInstructions||""),"utf8")),
    requestedModelId,resolvedModelId,requestedReasoningEffort,resolvedReasoningEffort,
    accessMode:accessMode||policy?.accessMode||null,requestedPermissionProfileId:policy?.permissionProfileId||null,
    observedPermissionProfileId:permissionConfirmation?.activePermissionProfile?.id||null,
    observedWorkingRoot:permissionConfirmation?.cwd?path.resolve(permissionConfirmation.cwd):null,
    observedRuntimeWorkspaceRoots:Array.isArray(permissionConfirmation?.runtimeWorkspaceRoots)?permissionConfirmation.runtimeWorkspaceRoots.map(value=>path.resolve(value)):null,
    workingRoot:workingRoot?path.resolve(workingRoot):policy?.cwd?path.resolve(policy.cwd):null,
    controlPlaneRoot:controlPlaneRoot?path.resolve(controlPlaneRoot):null,...roots,attachments:deliveredAttachments,
    outputSchemaHash:outputSchema?sha256(Buffer.from(JSON.stringify(outputSchema),"utf8")):null
  };
}

module.exports={INSTRUCTION_SCOPES,requireInstructionScope,instructionDeliveryReceipt,permissionRoots};
