'use strict';
const fail=()=>Object.assign(Error('Saved Assistant tool descriptions do not match the native tool interface.'),{code:'ADVISOR_INSTRUCTION_CHANGED'});
const exact=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join('\0')===[...keys].sort().join('\0');
function readToolTextData(instructionSet){
 const text=require('./instructions').conversationInstructions.resolve(instructionSet)('toolDescriptions');
 let data;try{data=JSON.parse(text);}catch{throw fail();}
 if(!exact(data,['schemaVersion','entries','principal','live','analyst'])||data.schemaVersion!==1||!data.entries||typeof data.entries!=='object'||Array.isArray(data.entries)||Object.keys(data.entries).length>128)throw fail();
 for(const [key,body]of Object.entries(data.entries))if(!/^[A-Za-z][A-Za-z0-9_.:-]{0,199}$/u.test(key)||typeof body!=='string'||!body.trim()||body.length>12000)throw fail();
 for(const mode of ['principal','live','analyst']){
  const map=data[mode];if(!map||typeof map!=='object'||Array.isArray(map)||Object.keys(map).length>128)throw fail();
  for(const [key,value]of Object.entries(map))if(!/^[A-Za-z][A-Za-z0-9_.:-]{0,199}$/u.test(key)||!Object.hasOwn(data.entries,value))throw fail();
 }
 return data;
}
function localizeToolDefinitions(definitions,mode,instructionSet){
 if(!['principal','live','analyst'].includes(mode))throw fail();
 // Historical sets predate tool-description capture and keep native definitions.
 if(instructionSet==null)return definitions;
 if(/^AdvisorInstructionSet\.v[1-5]$/u.test(instructionSet.schemaVersion)){require('./instructions').conversationInstructions.resolve(instructionSet);return definitions;}
 const data=readToolTextData(instructionSet),map=data[mode];
 const description=key=>{if(!Object.hasOwn(map,key))throw fail();return data.entries[map[key]];};
 return definitions.map(entry=>{
  if(entry.type==='namespace')return {...entry,...(entry.description?{description:description('namespace:'+entry.name)}:{}),tools:entry.tools.map(tool=>({...tool,...(tool.description?{description:description(mode==='analyst'?entry.name+'.'+tool.name:tool.name)}:{})}))};
  return {...entry,...(entry.description?{description:description(entry.name)}:{})};
 });
}
// Development verification only. Runtime language selection never imports workers
// or reconstructs schemas from translated text.
function nativeToolTextSource(){
 const {LIVE_TOOLS}=require('./live-service'),{ADVISOR_DYNAMIC_TOOLS}=require('./runtime'),analysis=require('./analysis-service');
 const bridge=require(require('node:path').join(require('./manual-root'),'contracts/model-tools.json')).newTools.map(t=>({name:t.name,description:t.purpose}));
 const source={schemaVersion:1,entries:{},principal:{},live:{},analyst:{}};
 function add(mode,key,text){let id=mode+':'+key;if(mode==='live'&&source.principal[key]&&source.entries[source.principal[key]]===text)id=source.principal[key];else source.entries[id]=text;source[mode][key]=id;}
 for(const namespace of ADVISOR_DYNAMIC_TOOLS){if(namespace.description)add('principal','namespace:'+namespace.name,namespace.description);for(const tool of namespace.tools)if(tool.description)add('principal',tool.name,tool.description);}
 for(const tool of [...LIVE_TOOLS,...bridge])if(tool.description)add('live',tool.name,tool.description);
 for(const namespace of [...analysis.RECORD_DYNAMIC_TOOLS,...analysis.INTENT_DYNAMIC_TOOLS,...analysis.MANUAL_DYNAMIC_TOOLS,...require('./direct-service').DIRECT_TOOLS]){add('analyst','namespace:'+namespace.name,namespace.description);for(const tool of namespace.tools)add('analyst',namespace.name+'.'+tool.name,tool.description);}
 return source;
}
module.exports={readToolTextData,localizeToolDefinitions,nativeToolTextSource};
