(function(global){
 "use strict";
 class AdvisorLocalDictation{
  constructor({voiceApi,advisorApi,encode,now=Date.now,address=()=>({}),onState=()=>{},onError=()=>{},onSpeech=()=>{},shortSilenceMs=2000,longSilenceMs=60000,maxSeconds=590}={}){
   Object.assign(this,{voiceApi,advisorApi,encode,now,address,onState,onError,onSpeech,shortSilenceMs,longSilenceMs,maxSeconds});this.enabled=false;this.active=false;this.queue=[];this.ring=[];this.ringSamples=0;this.chunks=[];this.samples=0;this.generation=0;this.pending=null;this.draining=false;this.sequence=0;this.retries=[];
  }
  setAddressPhrase(phrase,engine){this.phrase=String(phrase||"").trim();this.engine=engine;if(!this.phrase)throw Error("Настройте локальную фразу обращения.");}
  start(phrase,engine){this.setAddressPhrase(phrase,engine);this.enabled=true;this.generation++;this.active=false;this.utterances=new Map();this.report();}
  report(){this.onState({enabled:this.enabled,recording:this.active,recognizing:Boolean(this.pending),queued:this.queue.length,failed:Boolean(this.retryItem),notice:this.notice||"",waiting:this.enabled&&!this.active});}
  beginUtterance(id){if(!this.enabled||this.active||this.engine==="openwakeword"||!Number.isSafeInteger(id))return;this.utterances.set(id,{chunks:[],samples:0,quietSamples:0,overflow:false,lastAt:this.now()});while(this.utterances.size>2)this.utterances.delete(this.utterances.keys().next().value);}
  wake({utteranceId}={}){
   if(!this.enabled||this.active||this.samples)return;
   if(this.transportContinuing){this.queue.push({data:null,text:'',rawText:'',address:this.captured,generation:this.generation,id:'voice-'+global.crypto.randomUUID(),utteranceId:this.transportId,segment:this.transportSegment,final:true});this.transportId=null;this.transportSegment=0;this.transportContinuing=false;void this.drain();}
   const rolling=this.engine==="openwakeword";
   const candidate=rolling||utteranceId===undefined?null:this.utterances.get(utteranceId);
   if(!rolling&&utteranceId!==undefined&&(!candidate||candidate.overflow)){this.onError("Начало обращения уже недоступно. Повторите обращение и дождитесь начала записи.");return;}
   const captured=candidate?[...this.utterances].filter(([id])=>id>=utteranceId).map(([,value])=>value):[];
   this.chunks=candidate?captured.flatMap(value=>value.chunks):this.ring.map(chunk=>chunk.slice());this.samples=this.chunks.reduce((sum,chunk)=>sum+chunk.length,0);
   if(this.samples>this.maxSeconds*16000){this.chunks=[];this.samples=0;this.onError("Обращение превышает максимальную длину записи. Повторите его короче.");return;}
   this.utterances.clear();this.notice="";this.active=true;this.captured={...this.address(),phrase:this.phrase,engine:this.engine};this.hasSpeech=true;this.silentSamples=captured.at(-1)?.quietSamples||0;this.report();return true;
  }
  audio(data,{utteranceId,preRoll=false}={}){
   if(!this.enabled)return;const chunk=new Int16Array(data).slice();if(!chunk.length)return;let energy=0;for(const sample of chunk)energy+=(sample/32768)**2;const speech=Math.sqrt(energy/chunk.length)>.008;
   if(!this.active&&this.utterances?.has(utteranceId)){const candidate=this.utterances.get(utteranceId);candidate.lastAt=this.now();if(!candidate.overflow){if(candidate.samples+chunk.length>this.maxSeconds*16000){candidate.overflow=true;candidate.chunks=[];candidate.samples=0;}else{candidate.chunks.push(chunk);candidate.samples+=chunk.length;candidate.quietSamples=speech?0:candidate.quietSamples+chunk.length;}}}
   if(preRoll)return;
   if(speech)this.onSpeech();
   this.ring.push(chunk);this.ringSamples+=chunk.length;while(this.ringSamples>32000&&this.ring.length){this.ringSamples-=this.ring.shift().length;}
   if(!this.active)return;
   if(speech){this.hasSpeech=true;this.silentSamples=0;}
   else this.silentSamples+=chunk.length;
   if(!this.hasSpeech)return;
   if(this.samples+chunk.length>this.maxSeconds*16000){this.flush(true);if(this.queue.length>=2){this.active=false;this.onError("Очередь распознавания заполнена. Дождитесь её завершения и повторите обращение.");this.report();return;}}
   this.chunks.push(chunk);this.samples+=chunk.length;
  }
  tick(){if(!this.enabled)return;for(const [id,candidate]of this.utterances||[])if(this.now()-candidate.lastAt>10000)this.utterances.delete(id);if(!this.active)return;const silence=this.silentSamples/16;if(silence>=this.shortSilenceMs&&this.samples&&this.hasSpeech)this.flush();if(silence>=this.shortSilenceMs&&this.transportContinuing&&!this.samples){this.queue.push({data:null,text:'',rawText:'',address:this.captured,generation:this.generation,id:'voice-'+global.crypto.randomUUID(),utteranceId:this.transportId,segment:this.transportSegment,final:true});this.transportId=null;this.transportSegment=0;this.transportContinuing=false;void this.drain();}if(silence>=this.longSilenceMs){this.active=false;this.chunks=[];this.samples=0;this.hasSpeech=false;this.report();}}
  flush(continues=false){
   if(!this.samples)return;
   if(this.queue.length>=2){this.active=false;this.onError("Следующая реплика сохранена в буфере: очередь заполнена. Остановите режим или дождитесь освобождения.");this.report();return;}
   // The detector may confirm an old utterance after its end. Wall-clock
   // silence is not necessarily audio already buffered: trim actual samples,
   // otherwise a delayed detector or renderer can cut spoken final words.
   const raw=new Int16Array(this.samples);let at=0;
   for(const chunk of this.chunks){raw.set(chunk,at);at+=chunk.length;}
   let end=raw.length;while(end>0){const start=Math.max(0,end-160);let energy=0;for(let i=start;i<end;i++)energy+=(raw[i]/32768)**2;if(Math.sqrt(energy/(end-start))>.0015)break;end=start;}
   const data=raw.subarray(0,Math.min(raw.length,Math.max(1,end+4000)));
   this.transportId||='voice-'+global.crypto.randomUUID();const utteranceId=this.transportId,segment=this.transportSegment||0;this.transportSegment=segment+1;this.transportContinuing=continues;if(!continues){this.transportId=null;this.transportSegment=0;}
   this.queue.push({data,address:this.captured,generation:this.generation,utteranceId,segment,final:!continues,id:`voice-${global.crypto.randomUUID()}`});this.chunks=[];this.samples=0;this.hasSpeech=false;this.report();void this.drain();
  }
  async drain(){
   if(this.draining)return;this.draining=true;
   try{while(this.queue.length&&this.enabled){const item=this.queue[0];this.pending=item.id;this.report();
    try{
     if(!item.text&&item.data){
      const floats=new Float32Array(item.data.length);for(let i=0;i<floats.length;i++)floats[i]=item.data[i]/32768;
      const audio=this.encode([floats],16000),result=await this.voiceApi.transcribe({requestId:item.id,audio,allowEmpty:true});
      if(!this.enabled||item.generation!==this.generation)break;
      const names=item.address.engine==="openwakeword"&&item.address.phrase==="hey jarvis"?[item.address.phrase,"хей джарвис","эй джарвис","jarvis","джарвис"]:[item.address.phrase];
      const escaped=names.map(name=>name.split(/\s+/u).map(word=>word.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("[\\s,.:;!?—-]+")).join("|");
      const addressPrefix=new RegExp("^(?:(?:"+escaped+")(?:[\\s,.:;!?—-]+|$))+","iu");
      item.rawText=String(result.text||"").trim();item.text=item.rawText.replace(addressPrefix,"").trim();
      if(!item.text){
       this.notice=result.text?"":"Речь не распознана. Можно говорить снова.";
       if(!item.utteranceId||!this.advisorApi.enqueueVoiceMessage)continue;
      }
      item.data=null;
     }
     if(!this.enabled||item.generation!==this.generation)break;
     await (this.advisorApi.enqueueVoiceMessage||this.advisorApi.enqueueMessage)({rawText:item.rawText,utteranceId:item.utteranceId,segment:item.segment,final:item.final,expectedSettingsRevision:item.address.settingsRevision,role:"advisor",clientMessageId:item.id,text:item.text,projectId:item.address.projectId||null,expectedEpoch:item.address.epoch,expectedAccountGeneration:item.address.accountGeneration??null});
     if(item.generation===this.generation&&item.text)this.notice="";
    }catch(error){
     if(this.enabled&&item.generation===this.generation){
      this.retries.push(item);this.retryItem=this.retries[0];
      this.notice=String(error.message||"Не удалось обработать запись.").replace(/^Error invoking remote method '[^']+': [\w.]+:\s*/u,"");
     }
    }finally{
     if(this.queue[0]===item)this.queue.shift();
     if(this.pending===item.id)this.pending=null;
     this.report();
    }
   }}finally{
    this.draining=false;
    if(this.queue.length<2&&this.samples&&!this.active)this.flush();
    if(this.enabled&&this.queue.length)queueMicrotask(()=>this.drain());
   }
  }
  retry(){
   if(!this.enabled||!this.retryItem||this.queue.length>=2)return;
   this.queue.push(this.retries.shift()||this.retryItem);this.retryItem=this.retries[0]||null;this.notice="";this.report();void this.drain();
  }
  async stop(){this.enabled=false;this.active=false;this.generation++;const id=this.pending;this.pending=null;this.chunks=[];this.ring=[];this.utterances?.clear();this.queue=[];this.samples=this.ringSamples=0;this.retryItem=null;this.retries=[];this.notice="";this.transportId=null;this.transportSegment=0;this.transportContinuing=false;if(id)await this.voiceApi.cancelTranscription(id).catch(()=>{});this.report();}
 }
 if(typeof module!=="undefined")module.exports={AdvisorLocalDictation};else global.AdvisorLocalDictation=AdvisorLocalDictation;
})(typeof window!=="undefined"?window:globalThis);
