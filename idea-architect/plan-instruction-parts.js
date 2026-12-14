'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {createInstructionSet}=require('../localization/frozen-instruction-set');

const profiles=['standard','detailed'],roles=['author','reviewer'];
const roleBodies=Object.freeze(Object.fromEntries(profiles.flatMap(profile=>roles.map(role=>{
  const key=`${profile}-${role}`;
  return [key,fs.readFileSync(path.join(__dirname,'prompts',`plan-${key}.system.md`),'utf8')];
}))));
const wrappers=Object.freeze({
  "authorAssignment": "Dispatcher operation:\n{{command}}\n\nAllowed JSON files in your writable cwd: {{allowed}}. Read-only frozen source and accepted JSON context: {{context}}. Read source/TECHNICAL_MANIFEST.json and source/technical under that context. Write only assigned JSON files in cwd. Do not write in the context or canonical store. Finish with an explicit completed, continue, or blocked on the last line, or a JSON object with status. Explain a blocker when blocked; no summary is required.",
  "reviewerAssignment": "Review the current factual JSON artifact: {{command}}. Locally extracted explanatory notes (original bytes retained) must be considered against TECH; any actual new requirement or constraint must be represented in the applicable implementation fields before pass: {{notes}}. PLAN.json groups contain number, title and purpose, not file paths. A group numbered N has the deterministic file groups/NN.json (two-digit zero padding). Inspect only files for group numbers in the active PLAN.json. Do not change files. Finish with pass on the last line when accepted, or a JSON object with verdict pass/revise/blocked. For revise, include issues as an array of objects with problem and, when applicable, artifact, evidence, requiredChange. Explain a blocker when blocked. No decorative summary is required.",
  "reviewScope": "\nReview scope: {{scope}}{{only}}. Source and accepted documents outside this scope are context, not new assignments. Do not require artifacts from later stages. {{reviewDetails}}",
  "scopeOnly": " only",
  "mapReview": "Group documents and their steps are prepared after map acceptance; their absence is not a defect. Check map coverage, group purposes and order now, not task decomposition in future group files.",
  "artifactReview": "Check the actual assigned artifacts against TECH and accepted context; retain all applicable functional and consistency checks.",
  "continueAssignment": "Продолжай то же назначение. {{command}}"
});
const bodies=Object.freeze({...roleBodies,...wrappers});
const corrections=Object.freeze({
  formatCorrection:"Исправь адресную проблему документа для {{label}}; не теряй смысл неизвестных полей:\n{{message}}",
  reviewCorrection:"Исправь замечания проверяющего для {{label}}:\n{{issues}}",
  wholeFormatCorrection:"Исправь адресную проблему whole PLAN без потери смысла: {{message}}",
  wholeReviewCorrection:"Исправь замечания проверяющего whole PLAN: {{issues}}"
});
const legacyInstructions=createInstructionSet({owner:"idea-plan",version:"idea-architect-plan.v1",schemaVersion:"IdeaPlanInstructionSet.v1",bodies:roleBodies,errorCode:"IDEA_PLAN_INSTRUCTION_CHANGED"});
const v2Instructions=createInstructionSet({
  owner:'idea-plan',version:'idea-architect-plan.v1',schemaVersion:'IdeaPlanInstructionSet.v2',
  bodies,errorCode:'IDEA_PLAN_INSTRUCTION_CHANGED'
});
const instructions=createInstructionSet({
  owner:'idea-plan',version:'idea-architect-plan.v1',schemaVersion:'IdeaPlanInstructionSet.v3',
  bodies:{...bodies,...corrections},errorCode:'IDEA_PLAN_INSTRUCTION_CHANGED'
});
function planInstructions(metadata){
  const selection=metadata.instruction_set||null;
  if((metadata.instruction_set_hash??null)!==(selection?.hash??null)){
    throw Object.assign(Error('The plan instruction set has changed.'),{code:'IDEA_PLAN_INSTRUCTION_CHANGED'});
  }
  return selection?resolveSelection(selection):null;
}
function resolveSelection(selection){
  const version=selection?.schemaVersion;
  if(version==="IdeaPlanInstructionSet.v1")return legacyInstructions.resolve(selection);
  if(version==="IdeaPlanInstructionSet.v2")return v2Instructions.resolve(selection);
  return instructions.resolve(selection);
}

function part(metadata,key){
 const selection=metadata.instruction_set;
 const resolved=planInstructions(metadata);
 if((!selection||['IdeaPlanInstructionSet.v1','IdeaPlanInstructionSet.v2'].includes(selection.schemaVersion))&&Object.hasOwn(corrections,key))return corrections[key];
 if(!selection||selection.schemaVersion==="IdeaPlanInstructionSet.v1"){
  if(!Object.hasOwn(wrappers,key))throw Error("Unknown plan instruction part.");
  return wrappers[key];
 }
 return resolved(key);
}
function render(metadata,key,values){
 return part(metadata,key).replace(/\{\{([A-Za-z]+)\}\}/gu,(_match,slot)=>{
  if(!Object.hasOwn(values,slot))throw Object.assign(Error("Missing plan instruction input: "+slot),{code:"IDEA_PLAN_INSTRUCTION_CHANGED"});
  return String(values[slot]);
 });
}
module.exports={...instructions,resolve:resolveSelection,planInstructions,part,render};

