'use strict';
const crypto=require('node:crypto');
const {BODIES,partId}=require('../project-workflow/project-instruction-parts');
const {validateLocalizedPromptSnapshot,isFrozenPromptSnapshot}=require('./prompt-snapshot-contract');
function missing(){throw Object.assign(new Error('The exact recorded workflow instruction composition is unavailable.'),{code:'PROJECT_PROMPT_NOT_RECORDED'});}
const nativeSlots=Object.freeze({'html-output':['evidenceRoot'],'content-context-count':['count'],...require('../project-workflow/context-detail-instructions').PARAMETER_SLOTS});
function nativePart(key,params={}){
 if(!Object.hasOwn(BODIES,key))missing();
 const expected=nativeSlots[key]||[];
 if(Object.keys(params).sort().join('\0')!==expected.join('\0')||expected.some(name=>typeof params[name]!=='string'))missing();
 return expected.length?BODIES[key].replace(/\{([A-Za-z]+)\}/gu,(_token,name)=>params[name]):BODIES[key];
}
function reader(snapshot){
 if(!snapshot)missing();
 if(isFrozenPromptSnapshot(snapshot))validateLocalizedPromptSnapshot(snapshot);
 // Historical v1/v2 runs retain the original platform language. Never look up
 // the current UI locale or current translation resources while resuming.
 const read=(key,params={})=>{
  if(!snapshot.dependencies||!Object.hasOwn(snapshot.dependencies,partId(key)))return nativePart(key,params);
  const text=snapshot.dependencies[partId(key)]?.body;
  if(typeof text!=='string')missing();
  const expected=nativeSlots[key]||[];
  if(Object.keys(params).sort().join('\0')!==expected.join('\0')||expected.some(name=>typeof params[name]!=='string'))missing();
  // Only owned template slots are substituted; paths and user text are opaque.
  return expected.length?text.replace(/\{([A-Za-z]+)\}/gu,(_token,name)=>params[name]):text;
 };
 Object.defineProperty(read,'locale',{value:isFrozenPromptSnapshot(snapshot)?snapshot.selection.locale:'ru'});
 return read;
}
async function readWorkflowInstructionParts(store,projectId,revision){return reader((await store.readReadonly(projectId,revision)).snapshot);}
async function recordedWorkflowPrompt(store,state,selected){
 const revision=state.settingsSnapshot.promptSelectionRevision,{snapshot}=await store.readReadonly(state.projectId,revision);
 const parts=reader(snapshot),entry=snapshot.entries[selected.promptId];
 if(!entry)missing();
 const prompt={...entry,snapshotRevision:revision},extra=selected.targetKind?parts('plan-'+selected.targetKind):selected.verificationPlanTarget?parts('verification-plan'):null;
 if(extra===null)return prompt;
 const body=prompt.body+'\n\n'+extra,hash='sha256:'+crypto.createHash('sha256').update(body,'utf8').digest('hex');
 return {...prompt,body,hash,...(selected.targetKind?{targetKind:selected.targetKind}:{verificationPlanTarget:true})};
}
function executionPartKey(activation){return String(activation?.targetRef||'').includes('#step=')?'execution-step':activation?.specificationContext?.purpose==='EXECUTE'&&activation.specificationContext.unitId==='whole'?'execution-whole':'execution-task';}
module.exports={readWorkflowInstructionParts,recordedWorkflowPrompt,executionPartKey,nativePart};
