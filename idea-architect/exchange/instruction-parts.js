'use strict';
const native=require('./instruction-templates.json');
const {createInstructionSet}=require('../../localization/frozen-instruction-set');
const instructions=createInstructionSet({owner:'idea-exchange',version:'idea-exchange.v1',schemaVersion:'IdeaExchangeInstructionSet.v1',bodies:{templates:JSON.stringify(native)},errorCode:'IDEA_EXCHANGE_INSTRUCTION_CHANGED'});
const invalid=()=>Object.assign(Error('Saved idea exchange instructions changed.'),{code:'IDEA_EXCHANGE_INSTRUCTION_CHANGED'});
const exact=(value,keys)=>Boolean(value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join('\0')===[...keys].sort().join('\0'));
const slots=text=>(text.match(/\{p\d+\}/gu)||[]).sort().join('\0');
function render(selection=null){
 let frames;try{frames=JSON.parse(instructions.resolve(selection)('templates'));}catch(error){if(error.code)throw error;throw invalid();}
 if(!exact(frames,Object.keys(native))||Object.keys(native).some(key=>typeof frames[key]!=='string'||slots(frames[key])!==slots(native[key])))throw invalid();
 const read=(key,args={})=>{
  if(!Object.hasOwn(frames,key))throw invalid();
  const expected=[...new Set([...native[key].matchAll(/\{(p\d+)\}/gu)].map(match=>match[1]))];
  if(!exact(args,expected))throw invalid();
  return frames[key].replace(/\{(p\d+)\}/gu,(_slot,name)=>String(args[name]));
 };
 return Object.assign(read,{locale:selection?.locale??'ru'});
}
module.exports={...instructions,render};
