"use strict";
const crypto=require('node:crypto');
const fail=(code,message)=>Object.assign(Error(message),{code});
class VoiceUtterances {
 constructor({clock=Date.now}={}){this.clock=clock;this.items=new Map();}
 accept(payload){
  if(payload.utteranceId===undefined)return {complete:true,payload};
  const {utteranceId,segment,final}=payload;if(!/^voice-[a-z0-9-]{1,100}$/iu.test(utteranceId)||!Number.isInteger(segment)||segment<0||segment>=16||typeof final!=='boolean')throw fail('ADVISOR_VOICE_SEGMENT','Неверная граница голосовой реплики.');
  for(const [key,value]of this.items)if(value.expires<this.clock())this.items.delete(key);
  const key=JSON.stringify([payload.expectedAccountGeneration,payload.expectedEpoch,utteranceId]),address=JSON.stringify([payload.projectId??null,payload.expectedSettingsRevision??null]);
  let item=this.items.get(key);if(!item){if(this.items.size>=32)this.items.delete(this.items.keys().next().value);item={address,parts:new Map(),last:null,expires:this.clock()+30*60000};this.items.set(key,item);}
  if(item.address!==address)throw fail('ADVISOR_QUEUE_ADDRESS_CHANGED','Части реплики принадлежат разным адресам.');
  const rawText=String(payload.rawText??payload.text??''),text=String(payload.text||''),hash=crypto.createHash('sha256').update(JSON.stringify([rawText,text,final])).digest('hex'),old=item.parts.get(segment);
  if(old&&old.hash!==hash)throw fail('ADVISOR_QUEUE_CONFLICT','Часть реплики уже имеет другой текст.');
  if(final&&item.last!==null&&item.last!==segment||item.last!==null&&segment>item.last)throw fail('ADVISOR_VOICE_SEGMENT','Окончание реплики изменилось.');
  item.parts.set(segment,{rawText,text,hash});if(final)item.last=segment;
  if([...item.parts.values()].reduce((n,p)=>n+p.rawText.length+p.text.length,0)>200000){this.items.delete(key);throw fail('ADVISOR_QUEUE_INVALID','Голосовая реплика слишком длинная.');}
  if(item.last===null||Array.from({length:item.last+1},(_,i)=>i).some(i=>!item.parts.has(i)))return {complete:false,waiting:true};
  const ordered=Array.from({length:item.last+1},(_,i)=>item.parts.get(i));
  return {complete:true,payload:{...payload,clientMessageId:utteranceId,text:ordered.map(p=>p.text).join(' ').trim(),rawText:ordered.map(p=>p.rawText).join(' ').trim()}};
 }
 clear(){this.items.clear();}
}
module.exports={VoiceUtterances};
