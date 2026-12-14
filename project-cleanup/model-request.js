"use strict";
const {resolve}=require("./instruction-parts");
function buildModelPayload(request){
  return {schemaVersion:1,role:request.role,sessionId:request.sessionId,settings:{searchPreset:request.settings?.searchPreset,depth:request.settings?.depth,policy:request.settings?.policy,confirmation:request.settings?.confirmation,executionStrategy:request.settings?.executionStrategy},userRequest:request.userRequest||undefined,text:request.text||undefined,history:request.history||undefined,materials:request.materials||undefined,materialHistory:request.materialHistory||undefined,sessionState:request.sessionState||undefined,finalReceipt:request.finalReceipt||undefined,candidates:require("./finding-presentation").modelCandidates(request.candidates)||undefined,buildContract:request.buildContract||undefined,spec:request.spec||undefined,batchChanges:request.batchChanges||undefined,verificationPlan:request.verificationPlan||undefined,checks:request.checks||undefined,baselineResults:request.baselineResults||undefined,changes:request.changes||undefined,checkArtifacts:request.checkArtifacts||undefined};
}
function buildModelRequest({role,text="",instructions="",payload={},part=resolve(null)}){
  const task=role==="cleanupAdvisor"?text:part("turn").replace("{role}",()=>role);
  return [task,instructions?part("turnAdditional")+"\n"+instructions:"",part("context")+"\n"+JSON.stringify(payload)].filter(Boolean).join("\n\n");
}
module.exports={buildModelRequest,buildModelPayload};
