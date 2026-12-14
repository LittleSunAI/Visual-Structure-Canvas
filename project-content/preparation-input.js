"use strict";
const {invariant}=require("../multi-project/errors"),{safeId,ids,clone,fingerprint}=require("./contracts");
const {capturePreparationSelection}=require("./preparation-selection");

// Freeze assignments under the native command capture lock. This describes
// work only: no model, source write, reviewer pass or accepted set is created.
function preparationTargets(task,instructions){
 const groups=new Map();
 for(const group of task.groups){safeId(group.id,"groupId");invariant(!groups.has(group.id),"CONTENT_PREPARATION_GROUP_CHANGED","Duplicate preparation group.");groups.set(group.id,{...clone(group),materialIds:ids(group.materialIds||[],"group materialIds")});}
 const materialIds=new Set(task.selectedMaterialIds),assignments=[];
 for(const assignment of task.importAssignments||[])if(assignment.scope.kind==='group'){const group=groups.get(assignment.scope.groupId);invariant(group?.materialIds.length,'CONTENT_IMPORT_ASSIGNMENT_TARGET_MISSING','Assigned import group requires its existing destinations.');for(const id of group.materialIds)materialIds.add(id);}
 for(const instruction of instructions){
  invariant(instruction.taskId===task.id,"CONTENT_TARGET_MISMATCH","Preparation instruction belongs to another task.");
  const {scope}=instruction;
  if(scope.kind==="group"){
   const group=groups.get(scope.groupId);invariant(group&&group.materialIds.length,"CONTENT_PREPARATION_GROUP_CHANGED","An assigned group must have explicit nonempty membership.");
   for(const materialId of group.materialIds)materialIds.add(materialId);
   assignments.push({instruction,materialIds:[...group.materialIds]});
  }else if(["material","fragment"].includes(scope.kind)){
   safeId(scope.materialId);materialIds.add(scope.materialId);assignments.push({instruction,materialIds:[scope.materialId]});
  }else if(scope.kind==="new")assignments.push({instruction,materialIds:[]});
  else invariant(false,"CONTENT_INVALID_SCOPE","Unsupported preparation instruction scope.");
 }
 return {materialIds:[...materialIds].sort(),assignments,groups:[...groups.values()]};
}
async function capturePreparationInput(records,task,instructions,payload){
 invariant(payload.text===undefined||typeof payload.text==="string","CONTENT_INVALID_INSTRUCTION","Preparation request is text, not a model checklist.");
 const targets=preparationTargets(task,instructions),selection=targets.materialIds.length?await capturePreparationSelection(records,targets.materialIds):null;
 const materials=new Map((selection?.materials||[]).map(material=>[material.materialId,material])),jobs=[];
 const instructionRef=value=>({id:value.id,revision:value.revision,hash:fingerprint(value),mode:value.mode,text:value.text,scope:clone(value.scope)});
 for(const materialId of targets.materialIds){
  const requirements=require('./material-requirements').resolveMaterialRequirements(task,materialId);
  const material=materials.get(materialId),assigned=targets.assignments.filter(value=>value.materialIds.includes(materialId)).map(value=>instructionRef(value.instruction));
  for(const wish of assigned.filter(w=>w.scope.kind==="fragment"))invariant(wish.scope.sourceVersion===material.sourceVersion,"CONTENT_PREPARATION_SOURCE_STALE","Fragment instruction is bound to another source version.");
  const whole=assigned.filter(wish=>wish.scope.kind!=='fragment'),fragments=new Map();
  for(const wish of assigned.filter(w=>w.scope.kind==='fragment')){
   const locator=wish.scope.locator;invariant(locator?.kind==='utf16'&&Number.isSafeInteger(locator.start)&&Number.isSafeInteger(locator.end)&&locator.start>=0&&locator.end>locator.start&&typeof wish.scope.quote==='string'&&wish.scope.quote.length===locator.end-locator.start,'CONTENT_PREPARATION_FRAGMENT_INVALID','Fragment work needs its exact native UTF-16 address and quote.');
   const key=fingerprint({materialId,sourceVersion:material.sourceVersion,locator}),entry=fragments.get(key);
   invariant(!entry||entry.scope.quote===wish.scope.quote,'CONTENT_PREPARATION_FRAGMENT_INVALID','One source address cannot contain two different quotations.');
   if(entry)entry.instructions.push(wish);else fragments.set(key,{scope:clone(wish.scope),instructions:[wish]});
  }
  // A fragment request prepares replacement bytes for that fragment, never
  // the surrounding file. Whole/group work remains a separate assignment.
  if(!fragments.size||whole.length)jobs.push({id:`pj-${fingerprint({materialId}).slice(7,47)}`,kind:"existing",materialId,material,requirements,instructions:whole});
  for(const [key,entry]of fragments)jobs.push({id:`pj-${key.slice(7,47)}`,kind:'existing',materialId,material,scope:entry.scope,requirements:clone(requirements),instructions:entry.instructions});
 }
 for(const assignment of targets.assignments.filter(value=>value.instruction.scope.kind==="new")){
  const instruction=assignment.instruction;
  jobs.push({id:`pj-${fingerprint({instructionId:instruction.id}).slice(7,47)}`,kind:"new",destination:clone(instruction.scope),requirements:clone(task.requirements),instructions:[instructionRef(instruction)]});
 }
 // A plain request for new content has no invented project path. The editor
 // prepares content; native application resolves the destination later.
 if(!jobs.length&&payload.text?.trim())jobs.push({id:`pj-${fingerprint({taskId:task.id,request:payload.text}).slice(7,47)}`,kind:"new",destination:{kind:"new"},requirements:clone(task.requirements),instructions:[]});
 // Public assignments contain refs, not trusted media/source types. For an
 // explicitly typed assigned new job, the service validates the actual native
 // captured source immediately below this capture, before input/operation save.
 for(const job of jobs)if(!(job.kind==='new'&&['text','image','audio','video'].includes(job.destination?.type)&&(task.importAssignments||[]).some(a=>require('./import-assignments').appliesToJob(a,job,task.groups))))require('./preparation-capability').assertPreparationJob(job,task.importAssignments||[],task.groups);
 // Saving an empty request remains valid native capture, as before. It does
 // not manufacture material work or a successful preparation/review result.
 const fixMode=task.settings.fixMode||"collect";
 invariant(["immediate","collect"].includes(fixMode),"CONTENT_PREPARATION_FIX_MODE_INVALID","Choose immediate correction or collecting review issues first.");
 return {schemaVersion:"ContentPreparationInput.v1",taskRevision:task.revision,requestText:payload.text||"",fixMode,selection,groups:targets.groups,jobs};
}
module.exports={preparationTargets,capturePreparationInput};
