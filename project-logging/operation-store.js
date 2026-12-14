"use strict";

const {AtomicJsonStore}=require("../multi-project/atomic-json-store");
const copy=value=>JSON.parse(JSON.stringify(value));
const equal=(left,right)=>JSON.stringify(left)===JSON.stringify(right);

// Only disk updates are serialized. A model turn never holds this queue.
class LoggingOperationStore {
  constructor(fileFor){this.fileFor=fileFor;this.pending=new Map();this.bases=new WeakMap();}
  async read(projectId,operationId){
    const value=await new AtomicJsonStore({filePath:this.fileFor(projectId,operationId)}).read(null);
    if(value)this.bases.set(value,copy(value));
    return value;
  }
  async readReadonly(projectId,operationId,options={}){
    const value=await new AtomicJsonStore({filePath:this.fileFor(projectId,operationId)}).readBounded(null,options);
    if(value&&(String(value.projectId)!==String(projectId)||String(value.operationId)!==String(operationId)||value.schemaVersion!==1))throw Object.assign(new Error('Logging operation identity or schema is invalid.'),{code:'LOGGING_READ_INVALID'});
    return value;
  }
  createInitial(state,{assertCurrent}={}){
    const key=`${state.projectId}:${state.operationId}`,prior=this.pending.get(key)||Promise.resolve();
    const action=prior.catch(()=>{}).then(async()=>{
      const current=await this.readReadonly(state.projectId,state.operationId,{maxBytes:4*1024*1024});assertCurrent?.();
      if(current){this.bases.set(current,copy(current));return {state:current,created:false};}
      const next={...copy(state),revision:1,updatedAt:new Date().toISOString()};
      await new AtomicJsonStore({filePath:this.fileFor(state.projectId,state.operationId)}).write(next,{assertCurrent});
      this.bases.set(next,copy(next));return {state:next,created:true};
    }).finally(()=>{if(this.pending.get(key)===action)this.pending.delete(key);});this.pending.set(key,action);return action;
  }
  commit(projectId,operationId,updater,{assertCurrent}={}){
    const key=`${projectId}:${operationId}`,prior=this.pending.get(key)||Promise.resolve();
    const action=prior.catch(()=>{}).then(async()=>{
      const store=new AtomicJsonStore({filePath:this.fileFor(projectId,operationId)}),current=await this.readReadonly(projectId,operationId,{maxBytes:4*1024*1024});
      if(!current)throw Object.assign(Error('Добавление логирования не найдено.'),{code:'TARGET_MISMATCH'});
      assertCurrent?.();const result=await updater(copy(current));
      if(!result.next||equal(result.next,current))return {state:current,value:result.value};
      const next={...result.next,revision:current.revision+1,updatedAt:new Date().toISOString()};await store.write(next,{assertCurrent});return {state:copy(next),value:result.value};
    }).finally(()=>{if(this.pending.get(key)===action)this.pending.delete(key);});
    this.pending.set(key,action);return action;
  }
  adoptFields(state,saved,fields){
    const base=this.bases.get(state);for(const field of fields){if(Object.hasOwn(saved,field)){state[field]=copy(saved[field]);if(base)base[field]=copy(saved[field]);}else{delete state[field];if(base)delete base[field];}}
    state.revision=saved.revision;state.updatedAt=saved.updatedAt;if(base){base.revision=saved.revision;base.updatedAt=saved.updatedAt;}
  }
  save(state){
    const desired=copy(state),base=this.bases.get(state),key=`${state.projectId}:${state.operationId}`;
    const prior=this.pending.get(key)||Promise.resolve();
    const action=prior.catch(()=>{}).then(async()=>{
      const store=new AtomicJsonStore({filePath:this.fileFor(desired.projectId,desired.operationId)});
      const current=await store.read(null),next=current?copy(current):{};
      for(const field of new Set([...Object.keys(base||{}),...Object.keys(desired)])){
        if(["revision","updatedAt"].includes(field)||base&&equal(base[field],desired[field]))continue;
        if(field==="modelTurns"&&base&&current){
          next.modelTurns={...current.modelTurns};
          for(const role of new Set([...Object.keys(base.modelTurns||{}),...Object.keys(desired.modelTurns||{})])){
            if(equal(base.modelTurns?.[role],desired.modelTurns?.[role]))continue;
            if(desired.modelTurns&&Object.hasOwn(desired.modelTurns,role))next.modelTurns[role]=copy(desired.modelTurns[role]);
            else delete next.modelTurns[role];
          }
        }else if(field==="chat"&&base&&current){
          const original=base.chat||[],incoming=desired.chat||[];
          if(!equal(original,incoming.slice(0,original.length)))throw Object.assign(new Error("История разговора изменена вместо добавления сообщения."),{code:"LOGGING_CHAT_CONFLICT"});
          next.chat=[...(current.chat||[])];
          for(const message of incoming.slice(original.length)){
            if(message.id&&next.chat.some(item=>item.id===message.id))continue;
            next.chat.push(copy(message));
          }
        }else if(Object.hasOwn(desired,field))next[field]=copy(desired[field]);
        else delete next[field];
      }
      next.revision=Number(current?.revision||0)+1;next.updatedAt=new Date().toISOString();
      await store.write(next);
      // Keep mutations made while this save waited; they belong to the next save.
      for(const field of new Set([...Object.keys(state),...Object.keys(next)])){
        if(!equal(state[field],desired[field])){
          if(field==="modelTurns"){
            const local=state.modelTurns||{},combined={...next.modelTurns};
            for(const role of new Set([...Object.keys(local),...Object.keys(desired.modelTurns||{})])){
              if(equal(local[role],desired.modelTurns?.[role]))continue;
              if(Object.hasOwn(local,role))combined[role]=copy(local[role]);else delete combined[role];
            }
            state.modelTurns=combined;
          }else if(field==="chat"&&equal(desired.chat||[],(state.chat||[]).slice(0,(desired.chat||[]).length))){
            const combined=[...(next.chat||[])];
            for(const message of (state.chat||[]).slice((desired.chat||[]).length))if(!message.id||!combined.some(item=>item.id===message.id))combined.push(copy(message));
            state.chat=combined;
          }
          continue;
        }
        if(Object.hasOwn(next,field))state[field]=copy(next[field]);else delete state[field];
      }
      this.bases.set(state,copy(next));
      return copy(next);
    }).finally(()=>{if(this.pending.get(key)===action)this.pending.delete(key);});
    this.pending.set(key,action);return action;
  }
}
module.exports={LoggingOperationStore};
