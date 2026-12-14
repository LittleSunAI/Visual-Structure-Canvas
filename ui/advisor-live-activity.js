"use strict";

// A backend completion may request local tools and another backend response.
// Observe events immediately, before the asynchronous tool/event queue.
class AdvisorLiveActivity {
  constructor({clock=Date.now,replyWaitMs=30000,speechTailMs=2000}={}){this.clock=clock;this.replyWaitMs=replyWaitMs;this.speechTailMs=speechTailMs;this.reset();}
  reset(){this.jobs=new Map();this.continuations=new Map();this.eventIds=new Set();this.finishedResponses=new Set();this.lastActivityAt=this.clock();this.replyUntil=0;this.speechUntil=0;this.wasBusy=false;}
  touch(){this.lastActivityAt=this.clock();}
  observe(event){
    const now=this.clock();
    if(event.event_id){if(this.eventIds.has(event.event_id))return;this.eventIds.add(event.event_id);if(this.eventIds.size>3000)this.eventIds.delete(this.eventIds.values().next().value);}
    if(event.type==="error"&&this.continuations.has(event.client_event_id)){this.jobs.delete(this.continuations.get(event.client_event_id));this.continuations.delete(event.client_event_id);this.replyUntil=0;this.touch();}
    if(event.type==="session.delegation.created"){
      if(event.response_id&&this.finishedResponses.has(event.response_id))return;
      const key=String(event.delegation?.id||event.delegation_id||event.response_id||"default");
      if(!this.jobs.has(key))this.jobs.set(key,{responseId:event.response_id||null,calls:new Set()});
    }
    if(event.type==="session.input_transcript.delta")this.touch();
    if(event.type==="session.output_transcript.delta")this.assistantSpeech();
    if(event.type!=="response.event")return;
    const inner=event.event||{},key=String(event.delegation_id||inner.response_id||inner.response?.id||"default"),id=inner.response_id||inner.response?.id||null;
    if(inner.type==="response.created"){
      if(id&&this.finishedResponses.has(id))return;
      const prior=this.jobs.get(key);
      if(!prior||!id||prior.responseId!==id)this.jobs.set(key,{responseId:id,calls:new Set()});
      this.replyUntil=0;
    }
    if(inner.type==="response.output_item.done"&&inner.item?.type==="function_call"){
      if(id&&this.finishedResponses.has(id))return;
      const job=this.jobs.get(key)||{responseId:id,calls:new Set()};job.calls.add(inner.item.call_id);this.jobs.set(key,job);
    }
    if(["response.completed","response.failed","response.cancelled","response.incomplete"].includes(inner.type)){
      const job=this.jobs.get(key);if(job?.responseId&&id&&job.responseId!==id)return;
      if(id){if(inner.type==="response.completed"&&this.finishedResponses.has(id))return;this.finishedResponses.add(id);if(this.finishedResponses.size>3000)this.finishedResponses.delete(this.finishedResponses.values().next().value);}
      // Keep the job locked throughout local execution and response.create.
      if(inner.type==="response.completed"&&job?.calls.size)return;
      this.jobs.delete(key);this.touch();
      this.replyUntil=inner.type==="response.completed"?now+this.replyWaitMs:0;
    }
  }
  outgoing(commands,event){const inner=event?.event||{},key=String(event?.delegation_id||inner.response_id||inner.response?.id||"default");for(const command of commands||[])if(command.type==="response.create"&&command.event_id)this.continuations.set(command.event_id,key);if(this.continuations.size>64)this.continuations.delete(this.continuations.keys().next().value);}
  assistantSpeech(){this.touch();this.replyUntil=0;this.speechUntil=this.clock()+this.speechTailMs;}
  sampleAudio(rms){if(Number.isFinite(rms)&&rms>0.0005)this.assistantSpeech();}
  failed(event){const inner=event?.event||{},key=String(event?.delegation_id||inner.response_id||inner.response?.id||"default");this.jobs.delete(key);this.replyUntil=0;this.touch();}
  busy(){return this.jobs.size>0||this.clock()<this.replyUntil||this.clock()<this.speechUntil;}
  tick(){const busy=this.busy();if(busy||this.wasBusy)this.touch();this.wasBusy=busy;return busy;}
  canSleep(idleMs){return !this.tick()&&this.clock()-this.lastActivityAt>=idleMs;}
  label(){return this.jobs.size?"Изучаю запрос · автосон отложен":this.clock()<this.replyUntil?"Ожидаю голосовой ответ":this.clock()<this.speechUntil?"Ассистент отвечает":"Разговор идёт";}
}
if(typeof module!=="undefined")module.exports={AdvisorLiveActivity};else window.AdvisorLiveActivity=AdvisorLiveActivity;
