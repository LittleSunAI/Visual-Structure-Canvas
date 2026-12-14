"use strict";
const {invariant}=require("../multi-project/errors");
const {ROLES}=require("./roles");
const {clone}=require("./contracts");
const COMMAND_ROLES=Object.freeze({discuss:["advisor"],discover:["analyst"],evaluate:["analyst"],prepare:["editor","material-reviewer"],apply:["executor","implementation-reviewer"],"prepare-and-apply":ROLES,import:[],receive:[]});

// Called before immutable operation capture, never from a selected UI chat.
// Replay reads its captured map; current defaults cannot rewrite an assignment.
async function captureRoleAssignments({projectId,type,task,promptPins,selectProfiles,payload={},locale="ru"}) {
  const roles=type==="discuss"?[require("./discussion-role").discussionRole(payload)]:type==='receive'&&require('./receiving-plan').isSearchReceiving(payload)?['analyst']:COMMAND_ROLES[type];invariant(roles,"CONTENT_INVALID_COMMAND","Unknown Content operation.");
  if(!roles.length)return {};
  const selected=await selectProfiles(projectId),overrides=task.settings.roleProfiles || {},assignments={};
  invariant(Number.isSafeInteger(selected?.promptRevision) && selected.promptRevision>0,"CONTENT_INVALID_REVISION","Native prompt selection has no revision.");
  if(task.assistantCreation)invariant(task.assistantCreation.promptRevision===selected.promptRevision,"CONTENT_ASSISTANT_PROMPT_CHANGED","Content instructions changed after Assistant preparation; do not replace the frozen selection.");
  for(const role of roles) {
    const profile=overrides[role] || {},modelId=profile.modelId || selected.modelId,reasoningEffort=profile.reasoningEffort || selected.reasoningEffort;
    invariant(typeof modelId==="string" && modelId.trim() && typeof reasoningEffort==="string" && reasoningEffort.trim(),"CONTENT_MODEL_SELECTION_MISSING","Choose the role model and effort through the existing model settings.");
    assignments[role]={
      promptRef:await promptPins.capture(projectId,{role,promptRevision:selected.promptRevision,locale,operationType:type}),
      modelId,reasoningEffort
    };
  }
  return clone(assignments);
}
module.exports={captureRoleAssignments,COMMAND_ROLES};
