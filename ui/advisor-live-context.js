"use strict";
// BPE tokens contain at least one UTF-8 byte. This conservative bound stays
// below the API's 500-token append limit without guessing a tokenizer/model.
function contextChunks(text){const encoder=new TextEncoder(),chunks=[];let chunk="",bytes=0;for(const char of String(text||"")){const size=encoder.encode(char).length;if(bytes+size>480){chunks.push(chunk);chunk="";bytes=0;}chunk+=char;bytes+=size;}if(chunk)chunks.push(chunk);return chunks;}
// Saving data does not restart Live or generate another backend response.
class AdvisorLiveContext{
 constructor({id=()=>crypto.randomUUID(),clock=Date.now}={}){this.id=id;this.clock=clock;this.reset();}
 reset(){this.desired=null;this.applied=null;this.pending=null;this.failed=null;}
 begin(token){this.applied=token;this.pending=null;this.failed=null;}
 update(value){this.desired=value||null;if(this.failed?.token!==value?.token)this.failed=null;}
 pump(send,{active=false,busy=false,paused=false}={}){
  if(!active||busy||paused||this.pending||!this.desired||this.desired.token===this.applied||this.failed?.token===this.desired.token)return;
  const value=this.desired,front=contextChunks(value.frontend).map(content=>({id:this.id(),content})),frontendIds=front.map(c=>c.id),backendId=this.id();this.pending={token:value.token,frontendIds,ackedFrontend:new Set(),backendId,backend:false,at:this.clock()};
  try{for(const c of front)send({type:"session.instructions.append",event_id:c.id,delegation_id:null,content:c.content});send({type:"session.update",event_id:backendId,session:{delegation:{type:"responses",responses:{instructions:value.backend,...(value.backendModel?{model:value.backendModel}:{}),...(value.backendEffort?{reasoning:{effort:value.backendEffort}}:{})}}}});}catch(error){this.failed={token:value.token,message:error.message};this.pending=null;}
 }
 observe(event){
  const p=this.pending;if(!p)return;const id=event.client_event_id||event.error?.client_event_id;
  if(event.type==="error"&&[...p.frontendIds,p.backendId].includes(id)){this.failed={token:p.token,message:event.error?.message||"Обновление инструкции отклонено"};this.pending=null;return;}
  if(event.type==="session.instructions.appended"&&p.frontendIds.includes(id))p.ackedFrontend.add(id);
  if(event.type==="session.updated"&&id===p.backendId)p.backend=true;
  if(p.ackedFrontend.size===p.frontendIds.length&&p.backend){this.applied=p.token;this.pending=null;this.failed=null;}
 }
 status(){return this.failed?{state:"error",text:`Сохранено; Live не подтвердил обновление: ${this.failed.message}`}:this.pending||this.desired&&this.desired.token!==this.applied?{state:"pending",text:"Договорённости сохранены; обновление Live ожидает подтверждения"}:{state:"applied",text:"Договорённости применены"};}
}
if(typeof module!=="undefined")module.exports={AdvisorLiveContext,contextChunks};else window.AdvisorLiveContext=AdvisorLiveContext;
