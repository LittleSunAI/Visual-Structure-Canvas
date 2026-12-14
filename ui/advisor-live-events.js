"use strict";

// Slow backend continuations retain their order. Transcripts and transport
// confirmations have their own ordered path and never wait for a local tool.
class AdvisorLiveEvents {
  constructor({handle,onError=()=>{}}){this.handle=handle;this.onError=onError;this.backend=Promise.resolve();this.fast=Promise.resolve();this.pendingBackend=0;}
  dispatch(event,sessionId){
    const lane=event.type==="response.event"?"backend":"fast";
    if(lane==="backend")this.pendingBackend++;
    const next=this[lane].catch(()=>{}).then(()=>this.handle(event,sessionId));
    this[lane]=next.catch(error=>this.onError(error,event,sessionId)).finally(()=>{if(lane==="backend")this.pendingBackend--;});
    return this[lane];
  }
}
if(typeof module!=="undefined")module.exports={AdvisorLiveEvents};else window.AdvisorLiveEvents=AdvisorLiveEvents;
