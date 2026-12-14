'use strict';

const {localizedInstructions,hasLocalizedTaskDialogue}=require('./lightweight-prompts');
const source=require('./task-dialogue-instruction-parts');
const nativePolicy=JSON.parse(source.dialoguePolicy);
const invalid=()=>Object.assign(Error('Saved task-dialogue policy is invalid.'),{code:'SMART_MEMORY_INSTRUCTION_CHANGED'});

function sameShape(value,expected){
 if(typeof expected==='string')return typeof value==='string'&&value.trim().length>0;
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 if(Object.keys(value).sort().join('\0')!==Object.keys(expected).sort().join('\0'))return false;
 return Object.keys(expected).every(key=>sameShape(value[key],expected[key]));
}

function taskDialogue(selection){
 const part=localizedInstructions.resolve(selection);
 if(!hasLocalizedTaskDialogue(selection))return null;
 let policy;
 try{policy=JSON.parse(part('dialoguePolicy'));}catch{throw invalid();}
 if(!sameShape(policy,nativePolicy))throw invalid();
 const tokens=policy.state.match(/\{\{[^}]+\}\}/gu)||[];
 if(tokens.sort().join()!==['{{allowed}}','{{phase}}','{{rule}}'].sort().join())throw invalid();
 const state=(phase,actions)=>policy.state.replace(/\{\{(phase|allowed|rule)\}\}/gu,(_token,name)=>String({
  phase,allowed:actions.length?actions.join(', '):policy.noActions,rule:policy.rules[phase]||policy.noRule
 }[name]));
 return {part,policy,state};
}

module.exports={taskDialogue};
