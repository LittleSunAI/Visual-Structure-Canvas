'use strict';
const native=require('./channel-instruction-templates.json');
const {createInstructionSet}=require('../localization/frozen-instruction-set');
const {digest}=require('../localization/snapshot-digest');
const {assertLocale}=require('../localization/locale-contract');
const instructions=createInstructionSet({owner:'project-channel',version:'project-channel.v1',schemaVersion:'ProjectChannelInstructionSet.v1',bodies:{templates:JSON.stringify(native)},errorCode:'PROJECT_CHANNEL_INSTRUCTION_CHANGED'});
const invalid=()=>Object.assign(Error('Saved project channel instructions changed.'),{code:'PROJECT_CHANNEL_INSTRUCTION_CHANGED'});
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join('\0')===[...keys].sort().join('\0');

function validate(binding,owner){
  const keys=['schemaVersion','projectId','taskId','channel','sourceRevision','promptRevision','locale','instructionSet','hash'];
  if(!exact(binding,keys)||binding.schemaVersion!=='ProjectChannelInstructions.v1'||!['advisor','thinker'].includes(binding.channel)||
    !['projectId','taskId'].every(key=>typeof binding[key]==='string'&&/^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u.test(binding[key]))||
    !['sourceRevision','promptRevision'].every(key=>Number.isSafeInteger(binding[key])&&binding[key]>0))throw invalid();
  try{assertLocale(binding.locale);}catch{throw invalid();}
  const {hash,...identity}=binding;
  if(hash!==digest(identity)||instructions.resolve(binding.instructionSet).locale!==binding.locale)throw invalid();
  if(owner&&['projectId','taskId','channel'].some(key=>owner[key]!==binding[key]))throw invalid();
  return binding;
}

function capture({projectId,taskId,channel,sourceRevision,promptRevision,locale}){
  const identity={schemaVersion:'ProjectChannelInstructions.v1',projectId,taskId,channel,sourceRevision,promptRevision,locale,instructionSet:instructions.capture(locale)};
  return validate({...identity,hash:digest(identity)});
}

function render(binding=null,owner){
  if(binding!==null)validate(binding,owner);
  let values;
  try{values=JSON.parse(instructions.resolve(binding?.instructionSet??null)('templates'));}catch(error){if(error.code)throw error;throw invalid();}
  if(!exact(values,Object.keys(native))||Object.values(values).some(value=>typeof value!=='string'||!value.trim()))throw invalid();
  const slots=text=>(text.match(/\{\{[A-Za-z]+\}\}/gu)||[]).sort().join('\0');
  if(Object.keys(native).some(key=>slots(native[key])!==slots(values[key])))throw invalid();
  const read=(key,args={})=>{
    if(!Object.hasOwn(values,key))throw invalid();
    const expected=[...new Set([...native[key].matchAll(/\{\{([A-Za-z]+)\}\}/gu)].map(match=>match[1]))].sort();
    if(!exact(args,expected)||expected.some(name=>typeof args[name]!=='string'))throw invalid();
    return values[key].replace(/\{\{([A-Za-z]+)\}\}/gu,(_slot,name)=>args[name]);
  };
  return Object.assign(read,{locale:binding?.locale??'ru'});
}

function bindingForMessage(message,history,owner){
  const direct=message?.metadata?.projectChannelInstructions,reference=message?.metadata?.projectChannelInstructionRef;
  if(direct){if(reference!==undefined)throw invalid();return validate(direct,owner);}
  if(reference===undefined)return null;
  if(typeof reference!=='string'||!/^sha256:[a-f0-9]{64}$/u.test(reference))throw invalid();
  const matches=history.filter(item=>item.role==='user'&&item.channel===owner.channel&&item.metadata?.projectChannelInstructions?.hash===reference);
  if(matches.length!==1)throw invalid();
  return validate(matches[0].metadata.projectChannelInstructions,owner);
}

async function selectChannelBinding({projectId,task,channel,history=[],sourceRevision,locale,promptStore,selectPrompts,beforeCommit}){
  const owner={projectId,taskId:task.taskId,channel},messages=history.filter(message=>message.channel===channel);
  const latest=[...messages].reverse().find(message=>message.role==='user'&&(message.metadata?.projectChannelInstructions||message.metadata?.projectChannelInstructionRef));
  const previous=latest?bindingForMessage(latest,messages,owner):null;
  if(previous){validate(previous,owner);if(previous.sourceRevision===sourceRevision||previous.promptRevision===sourceRevision)return previous;}
  else if(messages.length)return null;
  await beforeCommit?.();
  const promptRevision=await selectPrompts({projectId,sourceRevision,sourcePolicy:'recorded',locale,beforeCommit});
  const {snapshot}=await promptStore.readReadonly(projectId,promptRevision);
  if(!snapshot?.selection?.locale)throw invalid();
  await beforeCommit?.();
  return capture({...owner,sourceRevision,promptRevision,locale:snapshot.selection.locale});
}

module.exports={...instructions,captureBinding:capture,validate,render,bindingForMessage,selectChannelBinding};
