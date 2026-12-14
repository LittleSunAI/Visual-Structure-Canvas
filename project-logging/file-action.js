"use strict";

const fs=require("node:fs/promises"),path=require("node:path"),crypto=require("node:crypto");
const {AtomicJsonStore}=require("../multi-project/atomic-json-store");
const {setTimeout:delay}=require("node:timers/promises");
const {canonical,inside}=require("./scanner");
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const hash=value=>crypto.createHash("sha256").update(value).digest("hex");
const conflict=message=>Object.assign(new Error(message),{code:"LOGGING_RECOVERY_CONFLICT"});
async function read(file){try{return await fs.readFile(file,"utf8");}catch(cause){if(cause.code==="ENOENT")return null;throw cause;}}
async function bounded(root,relative){
  if(typeof relative!=="string"||path.isAbsolute(relative))throw conflict("Недопустимый относительный путь записи.");
  const base=await canonical(root),target=path.resolve(base,relative),real=await canonical(target);
  if(!inside(base,target)||!inside(base,real)||target===base)throw conflict(`Путь ${relative} выходит за область операции.`);
  return target;
}
async function replace(root,relative,value){
  let target=await bounded(root,relative);
  if(value===null){await fs.unlink(target).catch(cause=>{if(cause.code!=="ENOENT")throw cause;});return;}
  await fs.mkdir(path.dirname(target),{recursive:true});target=await bounded(root,relative);
  const temporary=`${target}.vsc-${crypto.randomUUID()}.tmp`;let handle;
  try{
    handle=await fs.open(temporary,"wx");await handle.writeFile(value,"utf8");await handle.sync();await handle.close();handle=null;
    for(let attempt=0;;attempt++){
      await bounded(root,relative);
      try{await fs.rename(temporary,target);break;}catch(cause){if(!["EPERM","EBUSY","EACCES"].includes(cause.code)||attempt>=4)throw cause;await delay(25*(attempt+1));}
    }
  }finally{if(handle)await handle.close().catch(()=>{});await fs.unlink(temporary).catch(cause=>{if(cause.code!=="ENOENT")throw cause;});}
}
function restoreFields(current,before,after){
  if(same(current,after))return before;
  if(!before||!after||!current||[before,after,current].some(value=>typeof value!=="object"||Array.isArray(value)))return current;
  const result={...current};
  for(const key of new Set([...Object.keys(before),...Object.keys(after)])){
    if(same(before[key],after[key]))continue;
    const restored=restoreFields(current[key],before[key],after[key]);
    if(restored===undefined)delete result[key];else result[key]=restored;
  }
  return result;
}
function restoreManifest(current,before,after){
  if(!current)return before;
  const original=before||{points:[],sets:[],runtime:null},planned=after||{points:[],sets:[],runtime:null};
  const result=restoreFields(current,original,planned);
  for(const [field,id] of [["points","pointId"],["sets","setId"]]){
    const old=new Map((original[field]||[]).map(item=>[item[id],item])),next=new Map((planned[field]||[]).map(item=>[item[id],item])),actual=new Map((current[field]||[]).map(item=>[item[id],item]));
    for(const key of new Set([...old.keys(),...next.keys()])){
      if(same(old.get(key),next.get(key)))continue;
      if(!same(actual.get(key),next.get(key))&&!same(actual.get(key),old.get(key)))throw conflict(`Запись ${field}/${key} изменена другим действием.`);
      if(old.has(key))actual.set(key,old.get(key));else actual.delete(key);
    }
    result[field]=[...actual.values()];
  }
  const plannedIds=new Set(planned.points.map(point=>point.pointId));
  if(result.points.length&&(!original.runtime||result.points.some(point=>!plannedIds.has(point.pointId))))result.runtime=current.runtime;
  result.revision=Number(current.revision||0)+1;
  if(!before&&!result.points.length&&!result.sets.length&&!result.runtime)return null;
  return result;
}

// Durable facts for one existing operation. This is not a global task manager.
class LoggingFileAction {
  constructor({projectRoot,storeRoot,operationRoot,name}){
    if(!/^[a-z-]+$/.test(name))throw new Error("Invalid logging action name");
    this.projectRoot=projectRoot;this.storeRoot=storeRoot;this.operationRoot=operationRoot;this.name=name;this.state=null;
  }
  async journal(){
    const relative=path.relative(await canonical(this.storeRoot),path.join(this.operationRoot,`action-${this.name}.json`));
    return new AtomicJsonStore({filePath:await bounded(this.storeRoot,relative)});
  }
  async load(){this.state=await (await this.journal()).read(null);return this.state;}
  async _readonlyFile(file,{signal,maxBytes}={}){
    const {invariant}=require('../multi-project/errors'),{readBoundedBuffer}=require('../multi-project/bounded-file-read'),root=path.resolve(this.storeRoot),target=path.resolve(file),relative=path.relative(root,target);
    invariant(relative&&!relative.startsWith('..')&&!path.isAbsolute(relative),'TARGET_MISMATCH','File action reference is outside its native store.');
    const check=async()=>{let current=root;for(const part of ['',...relative.split(path.sep)]){signal?.throwIfAborted();if(part)current=path.join(current,part);try{invariant(!(await fs.lstat(current)).isSymbolicLink(),'LOGGING_READ_LINK','Linked file action source is unavailable.');}catch(cause){if(cause.code!=='ENOENT')throw cause;}}};
    await check();let handle;try{handle=await fs.open(target,'r');}catch(cause){if(cause.code==='ENOENT')return null;throw cause;}
    try{const before=await handle.stat(),same=(a,b)=>['dev','ino','size','mtimeMs','ctimeMs'].every(k=>a[k]===b[k]);invariant(before.isFile(),'LOGGING_READ_INVALID','File action source is not a regular file.');const bytes=await readBoundedBuffer(handle,{maxBytes,signal});await check();invariant(same(before,await handle.stat())&&same(before,await fs.stat(target)),'CENTER_READ_CHANGED','File action source changed during read.');return {text:new TextDecoder('utf-8',{fatal:true}).decode(bytes),hash:hash(bytes),bytes:bytes.length};}finally{await handle.close();}
  }
  async loadReadonly({signal}={}){
    const {invariant}=require('../multi-project/errors'),file=path.join(this.operationRoot,`action-${this.name}.json`),read=await this._readonlyFile(file,{signal,maxBytes:512*1024});if(!read)return null;
    const value=JSON.parse(read.text),operationId=path.basename(this.operationRoot),validId=v=>typeof v==='string'&&/^[a-f0-9-]{36}$/i.test(v);
    invariant(validId(value?.id)&&value.name===this.name&&['PREPARED','APPLYING','COMMITTED','ROLLING_BACK','ROLLED_BACK'].includes(value.phase)&&Array.isArray(value.entries)&&value.entries.length<=5000&&(!value.metadata?.operationId||value.metadata.operationId===operationId),'LOGGING_READ_INVALID','File action identity/schema is invalid.');
    for(const [i,entry]of value.entries.entries()){
      invariant(entry&&['source','store'].includes(entry.area)&&typeof entry.relative==='string'&&entry.relative.length>0&&!path.isAbsolute(entry.relative)&&!entry.relative.includes(':')&&!entry.relative.split(/[\\/]/).includes('..'),'LOGGING_READ_INVALID','Invalid journal file subject.');
      for(const version of ['before','after']){const expected=path.relative(path.resolve(this.storeRoot),path.join(this.operationRoot,'actions',value.id,`${i}-${version}.txt`));invariant(entry[version]===null||typeof entry[version]==='string'&&path.normalize(entry[version])===expected&&/^[a-f0-9]{64}$/i.test(entry[version+'Hash']),'LOGGING_READ_INVALID','Saved version is not bound to this action and entry.');}
    }
    return {value,sourceRevision:'sha256:'+read.hash};
  }
  async readVersionReadonly({journalId,index,version,expectedHash,signal}={}){
    const {invariant}=require('../multi-project/errors');invariant(['before','after'].includes(version)&&Number.isSafeInteger(index)&&index>=0,'TARGET_MISMATCH','Invalid file version selection.');
    const record=await this.loadReadonly({signal});invariant(record&&record.value.id===journalId&&index<record.value.entries.length,'TARGET_MISMATCH','Saved action version changed.');const entry=record.value.entries[index],digest=entry[version+'Hash'];
    invariant(entry[version]!==null&&typeof expectedHash==='string'&&expectedHash.replace(/^sha256:/,'')===digest,'TARGET_MISMATCH','Exact recorded file digest is required.');
    const read=await this._readonlyFile(path.join(this.storeRoot,entry[version]),{maxBytes:1024*1024,signal});invariant(read&&read.hash===digest,'LOGGING_SAVED_VERSION_CHANGED','Saved file version is missing or changed.');
    invariant(record.sourceRevision===(await this.loadReadonly({signal}))?.sourceRevision,'CENTER_READ_CHANGED','File action changed while its version was read.');
    return {relativePath:entry.relative,area:entry.area,version:'saved-journal-version',side:version,journalId,index,sha256:'sha256:'+read.hash,matchesRecordedDigest:true,byteLength:read.bytes,text:read.text,sourceRevision:record.sourceRevision,currentFilesVerified:false};
  }
  async save(){await (await this.journal()).write(this.state);}
  async markStarted(entry){entry.started=true;await this.save();}
  async prepare(changes,metadata={}){
    const previous=await this.load();
    if(previous&&!["COMMITTED","ROLLED_BACK"].includes(previous.phase))throw conflict("Предыдущее изменение файлов ещё не восстановлено.");
    const id=crypto.randomUUID(),entries=[];
    for(let index=0;index<changes.length;index++){
      const change=changes[index],area=change.area||"source",root=area==="source"?this.projectRoot:this.storeRoot;
      if(!["source","store"].includes(area))throw conflict("Неизвестная область записи.");
      const target=await bounded(root,change.relative),actual=await read(target);
      if(actual!==change.before)throw conflict(`Файл ${change.relative} изменился перед подготовкой.`);
      const blobs={};
      for(const version of ["before","after"]){
        if(change[version]===null){blobs[version]=null;continue;}
        const relative=path.relative(await canonical(this.storeRoot),path.join(this.operationRoot,"actions",id,`${index}-${version}.txt`));
        await replace(this.storeRoot,relative,change[version]);blobs[version]=relative;blobs[`${version}Hash`]=hash(change[version]);
      }
      entries.push({area,relative:change.relative,kind:change.kind||"source",...blobs});
    }
    this.state={id,name:this.name,phase:"PREPARED",preparedAt:new Date().toISOString(),metadata,entries};await this.save();return this.state;
  }
  root(entry){if(!["source","store"].includes(entry.area))throw conflict("Повреждена область записи операции.");return entry.area==="source"?this.projectRoot:this.storeRoot;}
  async version(entry,key){if(entry[key]===null)return null;const value=await read(await bounded(this.storeRoot,entry[key]));if(value===null||hash(value)!==entry[`${key}Hash`])throw conflict("Сохранённая версия файла операции отсутствует или повреждена.");return value;}
  async apply({onWritten=()=>{},beforeCommit=()=>{},writeEntry=null}={}){
    this.state.phase="APPLYING";await this.save();let done=0;
    for(const entry of this.state.entries){
      const root=this.root(entry),before=await this.version(entry,"before"),after=await this.version(entry,"after"),current=await read(await bounded(root,entry.relative));
      if(current!==before)throw conflict(`Файл ${entry.relative} изменился при применении.`);
      if(!writeEntry||!await writeEntry(entry,before,after)){
        await this.markStarted(entry);
        if(await read(await bounded(root,entry.relative))!==before)throw conflict(`Файл ${entry.relative} изменился перед заменой.`);
        await replace(root,entry.relative,after);
      }
      entry.written=true;await this.save();await onWritten(entry,++done);
    }
    const receipt=await beforeCommit();this.state.receipt=receipt;this.state.phase="COMMITTED";this.state.committedAt=new Date().toISOString();await this.save();return receipt;
  }
  async rollback({restoreEntry=null}={}){
    if(!this.state)await this.load();if(!this.state||this.state.phase==="ROLLED_BACK")return {restored:0};
    const updates=[],manifestEntry=this.state.entries.find(item=>item.kind==="manifest");let retainRuntime=false;
    if(manifestEntry){
      const currentText=await read(await bounded(this.storeRoot,manifestEntry.relative));
      const beforeText=await this.version(manifestEntry,"before"),afterText=await this.version(manifestEntry,"after");
      const parse=value=>value===null?null:JSON.parse(value),restored=restoreManifest(parse(currentText),parse(beforeText),parse(afterText));
      const planned=parse(afterText),original=parse(beforeText),plannedIds=new Set((planned?.points||[]).map(point=>point.pointId));
      retainRuntime=Boolean(restored?.points?.length&&(!original?.runtime||restored.points.some(point=>!plannedIds.has(point.pointId))));
    }
    // Validate every source before touching any file. An external edit stops recovery.
    for(const entry of this.state.entries){
      if(entry.area==="store"&&!entry.started&&!entry.written)continue;
      const root=this.root(entry),current=await read(await bounded(root,entry.relative)),before=await this.version(entry,"before"),after=await this.version(entry,"after");
      if(entry.area==="source"){
        if(retainRuntime&&entry.relative.replaceAll("\\","/").startsWith("__vsc_logging__/"))continue;
        if(current!==before&&current!==after)throw conflict(`Файл ${entry.relative} изменён вне восстанавливаемой записи.`);
        updates.push({entry,value:before,expected:current,before,after});
      }else if(entry.kind==="manifest"){
        const parse=value=>value===null?null:JSON.parse(value),restored=restoreManifest(parse(current),parse(before),parse(after));
        updates.push({entry,value:restored===null?null:JSON.stringify(restored,null,2)+"\n",expected:current,before,after});
      }else if(entry.kind==="profile"){
        const parse=value=>value===null?null:JSON.parse(value),restored=restoreFields(parse(current),parse(before),parse(after));
        updates.push({entry,value:restored===null?null:JSON.stringify(restored,null,2)+"\n",expected:current,before,after});
      }else{
        if(current!==before&&current!==after)throw conflict(`Данные ${entry.relative} изменены другим действием.`);
        updates.push({entry,value:before,expected:current,before,after});
      }
    }
    this.state.phase="ROLLING_BACK";await this.save();
    for(const {entry,value,expected,before,after} of updates.reverse()){
      if(restoreEntry&&await restoreEntry(entry,before,after))continue;
      if(await read(await bounded(this.root(entry),entry.relative))!==expected)throw conflict(`Файл ${entry.relative} изменился во время возврата.`);
      await replace(this.root(entry),entry.relative,value);
    }
    this.state.phase="ROLLED_BACK";this.state.restoredAt=new Date().toISOString();await this.save();return {restored:updates.filter(item=>item.entry.area==="source").length};
  }
}
module.exports={LoggingFileAction,restoreFields,bounded};
