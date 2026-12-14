"use strict";
const path=require('node:path'),{AtomicJsonStore}=require('../multi-project/atomic-json-store');
const initial=()=>({schemaVersion:1,revision:0,updatedAt:null,overlay:{enabled:false,bounds:null},lastChatByAccount:{}});
const fail=(code,message)=>Object.assign(Error(message),{code});
function chatAddress(value){
 if(!value||!['advisor','analyst','executor'].includes(value.role))throw fail('ADVISOR_UI_PREFERENCE','Неизвестный чат.');
 const result={role:value.role};for(const key of ['address','threadId','projectId']){const id=value[key]??null;if(id!==null&&(typeof id!=='string'||id.length>200||/[\x00-\x1f]/u.test(id)))throw fail('ADVISOR_UI_PREFERENCE','Неверный адрес чата.');result[key]=id;}return result;
}
function bounds(value){if(value===null)return null;if(!value||!['x','y','width','height'].every(k=>Number.isInteger(value[k]))||Math.abs(value.x)>100000||Math.abs(value.y)>100000||value.width<260||value.width>640||value.height<48||value.height>180)throw fail('ADVISOR_UI_PREFERENCE','Недопустимый размер мини-панели.');return Object.fromEntries(['x','y','width','height'].map(k=>[k,value[k]]));}
class AdvisorUiPreferences {
 constructor({dataRoot,accountKey=()=>null,accountGeneration=()=>0}){Object.assign(this,{accountKey,accountGeneration});this.store=new AtomicJsonStore({filePath:path.join(dataRoot,'ui-preferences.json')});this.queue=Promise.resolve();this.memory=new Map();}
 async document(){const v=await this.store.read(initial());if(v.schemaVersion!==1||!Number.isSafeInteger(v.revision)||!v.overlay||typeof v.overlay.enabled!=='boolean'||!v.lastChatByAccount||Array.isArray(v.lastChatByAccount))throw fail('ADVISOR_UI_PREFERENCE_CORRUPT','Настройки мини-панели повреждены; файл не перезаписан.');bounds(v.overlay.bounds);for(const chat of Object.values(v.lastChatByAccount))chatAddress(chat);return v;}
 async read(){const v=await this.document(),key=this.accountKey();return {revision:v.revision,accountKey:key,accountGeneration:this.accountGeneration(),overlay:v.overlay,lastChat:key?v.lastChatByAccount[key]||null:this.memory.get(this.accountGeneration())||null};}
 save(payload={}){
  const patch=JSON.parse(JSON.stringify(payload)),generation=this.accountGeneration(),key=this.accountKey();
  const next=this.queue.catch(()=>{}).then(async()=>{
   if(generation!==this.accountGeneration()||key!==this.accountKey()||patch.expectedAccountGeneration!==undefined&&patch.expectedAccountGeneration!==generation)throw fail('ADVISOR_UI_ACCOUNT_CHANGED','Аккаунт настроек изменился.');
   const v=await this.document();if(patch.expectedRevision!==undefined&&patch.expectedRevision!==v.revision)throw fail('STALE_REVISION','Настройки интерфейса изменились.');
   if(patch.chat){const chat=chatAddress(patch.chat);if(key){v.lastChatByAccount[key]=chat;const keys=Object.keys(v.lastChatByAccount);while(keys.length>32)delete v.lastChatByAccount[keys.shift()];}else {this.memory.set(generation,chat);while(this.memory.size>32)this.memory.delete(this.memory.keys().next().value);}}
   if(patch.overlay){if(patch.overlay.enabled!==undefined){if(typeof patch.overlay.enabled!=='boolean')throw fail('ADVISOR_UI_PREFERENCE','Неверное состояние мини-панели.');v.overlay.enabled=patch.overlay.enabled;}if(patch.overlay.bounds!==undefined)v.overlay.bounds=bounds(patch.overlay.bounds);}
   if(!patch.chat||key||patch.overlay){v.revision++;v.updatedAt=new Date().toISOString();await this.store.write(v,{assertCurrent:()=>{if(generation!==this.accountGeneration()||key!==this.accountKey())throw fail('ADVISOR_UI_ACCOUNT_CHANGED','Аккаунт изменился перед записью.');}});}
   return this.read();
  });this.queue=next;return next;
 }
}
module.exports={AdvisorUiPreferences,chatAddress,bounds};
