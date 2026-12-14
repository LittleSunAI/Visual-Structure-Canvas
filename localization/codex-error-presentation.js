'use strict';
((root,factory)=>{
 const data=typeof module==='object'&&module.exports?require('./codex-error-definitions.json'):root.CanvasCodexErrorDefinitions;
 const api=factory(data);if(typeof module==='object'&&module.exports)module.exports=api;else root.CanvasCodexErrors=api;
})(typeof globalThis==='object'?globalThis:this,data=>{
 const byKey=new Map(),bySource=new Map(),empty=Object.freeze({lookup:()=>null,count:0});
 if(data?.schemaVersion!=='CodexErrorPresentation.v1'||!Array.isArray(data.entries)||data.entries.length>256)return empty;
 const parameters=text=>[...new Set([...text.matchAll(/\{([A-Za-z]\w*)\}/g)].map(match=>match[1]))].sort();
 for(const item of data.entries){
  if(!item||typeof item.key!=='string'||!/^codex\.error\.[A-Za-z0-9_.-]+$/.test(item.key)||typeof item.code!=='string'||typeof item.source!=='string'||!Array.isArray(item.args)||item.args.some(arg=>typeof arg!=='string')||JSON.stringify([...item.args].sort())!==JSON.stringify(parameters(item.source))||byKey.has(item.key))return empty;
  const entry=Object.freeze({...item,args:Object.freeze([...item.args])});byKey.set(entry.key,entry);
  if(!entry.args.length){const id=entry.code+'\0'+entry.source;if(bySource.has(id))return empty;bySource.set(id,entry);}
 }
 const format=(source,args)=>source.replace(/\{([A-Za-z]\w*)\}/g,(_whole,name)=>String(args[name]));
 function lookup(error){
  if(!error||typeof error.code!=='string'||typeof error.userMessage!=='string')return null;
  const metadata=error.presentation;
  if(metadata&&typeof metadata==='object'&&!Array.isArray(metadata)){
   const entry=byKey.get(metadata.key),args=metadata.args;
   if(entry&&entry.code===error.code&&args&&typeof args==='object'&&!Array.isArray(args)&&Object.keys(args).length===entry.args.length&&entry.args.every(name=>Object.hasOwn(args,name)&&(typeof args[name]==='string'||typeof args[name]==='number'&&Number.isFinite(args[name])))){
    const owned=Object.fromEntries(entry.args.map(name=>[name,args[name]]));
    if(format(entry.source,owned)===error.userMessage)return Object.freeze({key:entry.key,args:Object.freeze(owned)});
   }
  }
  const entry=bySource.get(error.code+'\0'+error.userMessage);
  return entry?Object.freeze({key:entry.key,args:Object.freeze({})}):null;
 }
 return Object.freeze({lookup,count:byKey.size});
});
