'use strict';

const fs=require('node:fs'),path=require('node:path');
const {createInstructionSet}=require('../localization/frozen-instruction-set');
const {BROWSER_USAGE_INSTRUCTIONS}=require('../codex/browser-mcp');

const FILES=Object.freeze({
  "idea": "phase-1.system.md",
  "technical": "phase-2.system.md",
  "notes": "notes-policy.system.md",
  "foundation": "foundation-start.system.md",
  "readiness": "working-stage-readiness.system.md",
  "ideaReadiness": "phase-1-readiness.system.md",
  "technicalReadiness": "phase-2-readiness.system.md",
  "transition": "phase-idea-to-technical.transition.system.md",
  "transitionAudit": "transition-readiness.system.md",
  "autonomy": "runtime-autonomy-common.system.md",
  "userLeads": "runtime-autonomy-user-leads.system.md",
  "collaborative": "runtime-autonomy-collaborative.system.md",
  "aiLeads": "runtime-autonomy-ai-leads.system.md",
  "autonomous": "runtime-autonomy-autonomous.system.md"
});
const fileKeys=Object.fromEntries(Object.entries(FILES).map(([key,file])=>[file,key]));
const bodies=Object.freeze({
  ...Object.fromEntries(Object.entries(FILES).map(([key,file])=>[key,fs.readFileSync(path.join(__dirname,'prompts',file),'utf8')])),
  browser:BROWSER_USAGE_INSTRUCTIONS,
  currentMode:'Текущий autonomy_mode: {{mode}}.',
  controlMode:'Это контрольная стадия: autonomy_mode к ней не применяется.',
  ...require('./stage-runtime-instructions'),
  ...require('./stage-delivery-instructions')
});
const legacyInstructions=createInstructionSet({owner:'idea-stage',version:'idea-architect-stage.v1',schemaVersion:'IdeaStageInstructionSet.v1',bodies,errorCode:'IDEA_STAGE_INSTRUCTION_CHANGED'});
const documentTemplates=JSON.stringify(require('./document-templates.json'));
const instructions=createInstructionSet({
  owner:'idea-stage',version:'idea-architect-stage.v1',schemaVersion:'IdeaStageInstructionSet.v2',
  bodies:{...bodies,documentTemplates},errorCode:'IDEA_STAGE_INSTRUCTION_CHANGED'
});
function resolveSelection(selection){
  if(selection?.schemaVersion==='IdeaStageInstructionSet.v1'){
    const read=legacyInstructions.resolve(selection);
    return Object.assign(key=>key==='documentTemplates'?documentTemplates:read(key),{locale:read.locale});
  }
  return instructions.resolve(selection);
}

function selection(metadata){
  const saved=metadata?.stage_instruction_set??null;
  if((metadata?.stage_instruction_set_hash??null)!==(saved?.hash??null)){
    throw Object.assign(Error('Saved Idea Architect stage instruction binding changed.'),{code:'IDEA_STAGE_INSTRUCTION_CHANGED'});
  }
  return saved;
}

function resolveFile(part,file){
  if(!Object.hasOwn(fileKeys,file))throw Object.assign(Error('Unknown Idea Architect instruction file.'),{code:'IDEA_STAGE_INSTRUCTION_CHANGED'});
  return part(fileKeys[file]);
}

function renderParts(instructionSet){
  const read=resolveSelection(instructionSet);
  return (key,values={})=>read(key).replace(/\{\{([a-zA-Z]+)\}\}/gu,(_token,name)=>{
    if(!Object.hasOwn(values,name))throw Object.assign(Error('Missing Idea Architect instruction input.'),{code:'IDEA_STAGE_INSTRUCTION_CHANGED'});
    return String(values[name]);
  });
}

module.exports={...instructions,resolve:resolveSelection,FILES,selection,resolveFile,renderParts};

