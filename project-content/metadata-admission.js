"use strict";

const path = require("node:path");
const {physicalPath} = require("../multi-project/model-source-permissions");
const {invariant} = require("../multi-project/errors");
const {safeId, operationIdFor, recordPath} = require("./contracts");

// Addressed writes only; no blanket draft-root lease or renderer-supplied path.
function contentSaveAdmission({runtime, envelope, rootForProject, bindingFileForProject, preparedReadClaims=[],pairedAcceptance=false}) {
  const request = envelope?.payload?.args?.[0] || {};
  const root = rootForProject(runtime.projectId), taskId = safeId(request.taskId, "taskId");
  if(request.type==='acceptance'){
    const operationId=safeId(request.operationId),acceptedId=require('./prepared-acceptance').acceptedIdFor(runtime.projectId,taskId,request.commandId);
    const claims=[['accepted',acceptedId,'write'],['operations',operationId,'read'],['inputs',operationId,'read']].map(([kind,id,mode])=>({resourceRoot:physicalPath(recordPath(root,kind,id)),domain:'documents',namespace:'project-content-documents',mode,confidence:'exact'}));
    if(pairedAcceptance)return {requiresModel:false,claims:[claims[0]]};
    claims.push({resourceRoot:physicalPath(path.join(root,'artifacts','operations',operationId)),domain:'documents',namespace:'project-content-artifacts',mode:'read',confidence:'exact'},...preparedReadClaims);return {requiresModel:false,claims};
  }
  const paths = [];
  paths.push(recordPath(root, "commands", safeId(request.commandId, "commandId")));
  if (["create-task", "task", "instruction"].includes(request.type)) paths.push(recordPath(root, "tasks", taskId));
  if (request.type === "create-task") {
    paths.push(path.join(root, "owner.json"));
    if (bindingFileForProject) paths.push(bindingFileForProject(runtime.projectId));
  }
  else if (request.type === "instruction") paths.push(recordPath(root, "instructions", safeId(request.instructionId, "instructionId")));
  else if (request.type === "layout") paths.push(recordPath(root, "layouts", taskId));
  else invariant(request.type === "task", "CONTENT_UNKNOWN_COMMAND", "Unknown content metadata action.");
  const claims=paths.map(value => ({resourceRoot: physicalPath(value), domain: "documents", namespace: "project-content-documents", mode: "write", confidence: "exact"}));
  if(request.type==='task'&&Object.hasOwn(request.patch||{},'importAssignments')){const values=require('./import-assignments').importAssignments(request.patch.importAssignments);claims.push(...require('./import-assignments').importReadClaims(root,require('./import-assignments').assignmentRefs(values)));for(const value of values.filter(a=>a.scope.kind==='new'))claims.push({resourceRoot:physicalPath(recordPath(root,'instructions',value.scope.instructionId)),domain:'documents',namespace:'project-content-documents',mode:'read',confidence:'exact'});}
  return {requiresModel:false,claims};
}

async function contentCaptureClaims({store, projectId, taskId, commandId, type=null, payload=null}) {
  const locations = await store.locations(projectId), operationId = operationIdFor(projectId, taskId, commandId);
  const paths = [recordPath(locations.root, "tasks", taskId), recordPath(locations.root, "commands", commandId)];
  if(type==="discuss" && typeof payload?.text==="string" && payload.text.trim()){
    const {channelIdFor,messageIdFor}=require("./conversations"),role=require("./discussion-role").discussionRole(payload);
    paths.push(recordPath(locations.root,"channels",channelIdFor(taskId,role)),recordPath(locations.root,"chat-messages",messageIdFor(taskId,role,"user",operationId)));
  }
  // Replay reads the immutable input/operation; it does not acquire a writer
  // against an already executing parent to acknowledge the same command.
  if (!await store.read(projectId, "operations", operationId)) {
    paths.push(recordPath(locations.root, "inputs", operationId), recordPath(locations.root, "operations", operationId));
  }
  const claims=paths.map(value => ({resourceRoot: physicalPath(value), domain: "documents", namespace: "project-content-documents", mode: "write", confidence: "exact"}));
  if(type==='apply'&&!await store.read(projectId,'inputs',operationId)){
    invariant(payload?.acceptedSetRef?.kind==='accepted','CONTENT_APPLICATION_INPUT_REQUIRED','Apply captures an existing accepted set.');
    claims.push({resourceRoot:physicalPath(recordPath(locations.root,'accepted',safeId(payload.acceptedSetRef.id))),domain:'documents',namespace:'project-content-documents',mode:'read',confidence:'exact'});
  }
  if(type==='discover'&&!await store.read(projectId,'inputs',operationId)){
    const head=await store.read(projectId,'catalog','project'),priorId=head?.discoveryPublication?.operationId;
    const refs=[['catalog','project']];if(priorId){safeId(priorId);refs.push(['operations',priorId],['inputs',priorId]);}
    for(const [kind,id]of refs)claims.push({resourceRoot:physicalPath(recordPath(locations.root,kind,id)),domain:'documents',namespace:'project-content-documents',mode:'read',confidence:'exact'});
  }
  if(type==="evaluate"&&payload?.scope==="materials"&&!await store.read(projectId,"inputs",operationId)){
    const head=await store.read(projectId,"catalog","project");
    invariant(head?.revision===payload.catalogRevision,"CONTENT_STALE_CURSOR","Selected evaluation must use the requested catalog revision.");
    for(const [kind,id]of [["catalog","project"],...head.pages.map(page=>["catalog-pages",page.id])])claims.push({resourceRoot:physicalPath(recordPath(locations.root,kind,id)),domain:"documents",namespace:"project-content-documents",mode:"read",confidence:"exact"});
  }
  if(["prepare","prepare-and-apply"].includes(type)&&!await store.read(projectId,"inputs",operationId)){
    const task=await store.read(projectId,"tasks",taskId),instructions=[];
    invariant(task,"CONTENT_TASK_NOT_FOUND","Preparation requires its native task.");
    for(const id of task.instructionIds){const instruction=await store.read(projectId,"instructions",id);invariant(instruction?.taskId===taskId,"CONTENT_INSTRUCTION_MISSING","Preparation instruction lost its native owner.");instructions.push(instruction);claims.push({resourceRoot:physicalPath(recordPath(locations.root,"instructions",id)),domain:"documents",namespace:"project-content-documents",mode:"read",confidence:"exact"});}
    const targets=require("./preparation-input").preparationTargets(task,instructions);
    if(task.importAssignments?.length)claims.push(...require('./import-assignments').importReadClaims(locations.root,require('./import-assignments').assignmentRefs(task.importAssignments)));
    if(targets.materialIds.length){const head=await store.read(projectId,"catalog","project");invariant(head,"CONTENT_EVALUATION_MATERIAL_MISSING","Preparation materials require the existing catalog.");for(const [kind,id]of [["catalog","project"],...head.pages.map(page=>["catalog-pages",page.id])])claims.push({resourceRoot:physicalPath(recordPath(locations.root,kind,id)),domain:"documents",namespace:"project-content-documents",mode:"read",confidence:"exact"});}
  }
  return claims;
}

module.exports = {contentSaveAdmission, contentCaptureClaims};
