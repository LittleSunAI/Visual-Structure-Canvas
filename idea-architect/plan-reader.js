"use strict";
const path=require("path");
const {safeId}=require("./paths"),{readJson}=require("./atomic-store"),boundary=require("./plan-artifact-boundary");
const invalid=message=>Object.assign(new Error(message),{code:"PLAN_METADATA_INVALID"});
function identifier(value,label){try{return safeId(value,label);}catch(error){throw invalid(error.message);}}
function assertMetadata(metadata,workspaceId,planId){
  if(!metadata||typeof metadata!=="object"||Array.isArray(metadata))throw invalid("Некорректный PLAN_WORKSPACE.json.");
  if(metadata.plan_id!==planId||(Number(metadata.schema_version)===2||metadata.idea_workspace_id)&&metadata.idea_workspace_id!==workspaceId)throw invalid("Владелец ветки плана не совпадает с её адресом.");
  if(Number(metadata.schema_version)===2||metadata.technical_workspace_id)identifier(metadata.technical_workspace_id,"technical workspace id");
  if(Number(metadata.schema_version)===2){
    if(!["standard","detailed"].includes(metadata.profile)||!Array.isArray(metadata.groups)||typeof metadata.state!=="string")throw invalid("Некорректные profile/groups/state ветки плана.");
    for(const group of metadata.groups)if(!group||typeof group!=="object"||!/^groups\/[0-9]{2,}\.json$/.test(group.relative_path||""))throw invalid("Некорректный путь группы плана.");
    for(const relative of Object.keys(metadata.artifact_hashes||{}))if(!boundary.assignedDocument(relative))throw invalid("Некорректный путь принятого документа плана.");
  }
  return metadata;
}
async function readMetadata(paths,workspaceId,planId){
  identifier(planId,"plan workspace id");
  let addresses;try{addresses=paths.plan(workspaceId,planId);}catch(error){throw invalid(error.message);}
  const workspaceRoot=paths.workspace(workspaceId).root;
  await boundary.safeFile(workspaceRoot,path.relative(workspaceRoot,addresses.metadata).replace(/\\/g,"/"));
  const metadata=await readJson(addresses.metadata,null);return metadata===null?null:assertMetadata(metadata,workspaceId,planId);
}
const localDataError=error=>error instanceof SyntaxError||["PLAN_METADATA_INVALID","PLAN_PATH_UNSAFE","EISDIR"].includes(error?.code);
function diagnostic(workspaceId,planId,error,metadata=null){
  return {plan_id:String(planId),idea_workspace_id:workspaceId,technical_workspace_id:metadata?.technical_workspace_id||null,profile:metadata?.profile||null,state:"BLOCKED",damaged:true,read_only_error:true,documents:[],groups:[],last_error:{code:error.code||"PLAN_JSON_INVALID",message:String(error.message||error)}};
}
module.exports={readMetadata,assertMetadata,identifier,localDataError,diagnostic};
