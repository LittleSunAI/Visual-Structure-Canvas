'use strict';

const {InstructionCatalog,LOCALES,bodyHash}=require('./instruction-catalog');
const {assertLocale}=require('./locale-contract');
const {digest}=require('./snapshot-digest');

const exactKeys=(value,keys)=>Boolean(value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).sort().join('\0')===[...keys].sort().join('\0'));

function createInstructionSet({owner,version,schemaVersion,bodies,errorCode}) {
  const keys=Object.keys(bodies);
  const promptId=key=>`project-platform.${owner}-${key}.v1`;
  const invalid=()=>Object.assign(Error(`Saved ${owner} instructions do not match the native instruction set.`),{code:errorCode});
  const sources=()=>keys.map(key=>({
    promptId:promptId(key),version,body:bodies[key],hash:bodyHash(bodies[key]),isDefault:true
  }));
  function capture(locale,catalog) {
    assertLocale(locale);
    if(locale==='ru')return null;
    const resolver=catalog||new InstructionCatalog();
    const parts=Object.fromEntries(sources().map((source,index)=>[keys[index],resolver.resolve(source,{locale})]));
    return {schemaVersion,locale,parts,hash:digest({locale,parts})};
  }
  function resolve(selection) {
    if(selection==null)return Object.assign(key=>{
      if(!Object.hasOwn(bodies,key))throw invalid();
      return bodies[key];
    },{locale:"ru"});
    if(!exactKeys(selection,['schemaVersion','locale','parts','hash']))throw invalid();
    const {locale,parts,hash}=selection;
    if(selection.schemaVersion!==schemaVersion||!LOCALES.includes(locale)||!exactKeys(parts,keys))throw invalid();
    for(const key of keys){
      const part=parts[key];
      if(!exactKeys(part,['schemaVersion','promptId','locale','sourceVersion','sourceHash','translationRevision','body','bodyHash','catalogVersion'])||
         part.schemaVersion!=='LocalizedInstruction.v1'||part.locale!==locale||part.promptId!==promptId(key)||
         part.sourceVersion!==version||!/^sha256:[a-f0-9]{64}$/u.test(part.sourceHash)||
         !Number.isSafeInteger(part.translationRevision)||part.translationRevision<1||
         !/^instructions-project-[a-f0-9]{20}$/u.test(part.catalogVersion)||
         typeof part.body!=='string'||!part.body.trim()||Buffer.byteLength(part.body)>65536||part.bodyHash!==bodyHash(part.body))throw invalid();
    }
    if(hash!==digest({locale,parts}))throw invalid();
    return Object.assign(key=>{
      if(!Object.hasOwn(parts,key))throw invalid();
      return parts[key].body;
    },{locale});
  }
  return {sources,capture,resolve};
}

module.exports={createInstructionSet};
