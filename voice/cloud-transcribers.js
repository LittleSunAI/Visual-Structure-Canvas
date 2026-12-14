"use strict";

const {OPENROUTER_FALLBACK_MODELS}=require("./catalog");

const MIN_TRANSCRIPTION_TIMEOUT_MS=5*60*1000;
const MAX_TRANSCRIPTION_TIMEOUT_MS=20*60*1000;

function transcriptionError(message,{code="transcription_failed",retryable=false,status=null,retryAfterMs=null}={}){
  return Object.assign(new Error(message),{code,retryable,status,retryAfterMs});
}

function cloudTranscriptionTimeoutMs(durationSeconds){
  const durationMs=Math.max(0,Number(durationSeconds)||0)*1000;
  return Math.ceil(Math.min(MAX_TRANSCRIPTION_TIMEOUT_MS,Math.max(MIN_TRANSCRIPTION_TIMEOUT_MS,durationMs+5*60*1000)));
}

function responseRetryAfterMs(response,now=Date.now()){
  const value=String(response?.headers?.get?.("retry-after")||"").trim();if(!value)return null;
  const seconds=Number(value);if(Number.isFinite(seconds))return Math.max(0,Math.round(seconds*1000));
  const date=Date.parse(value);return Number.isFinite(date)?Math.max(0,date-now):null;
}

function providerError(provider,responseOrStatus){
  const status=Number(responseOrStatus?.status??responseOrStatus),retryAfterMs=responseRetryAfterMs(responseOrStatus);
  const name=provider==="openai"?"OpenAI":"OpenRouter";
  if(status===401||status===403)return transcriptionError(`${name}: API-ключ отклонён.`,{code:"transcription_auth",status});
  if(status===402)return transcriptionError(`${name}: недостаточно средств на API-счёте.`,{code:"transcription_billing",status});
  if(status===413)return transcriptionError(`${name}: запись слишком большая.`,{code:"transcription_too_large",status});
  if(status===429)return transcriptionError(`${name}: превышен лимит запросов.`,{code:"transcription_rate_limit",retryable:true,status,retryAfterMs});
  if(status>=500)return transcriptionError(`${name}: сервис временно недоступен (HTTP ${status}).`,{code:"transcription_service_unavailable",retryable:true,status,retryAfterMs});
  return transcriptionError(`${name}: запрос отклонён (HTTP ${status}).`,{code:"transcription_rejected",status});
}

async function withTimeout(fetchImpl,url,options={},timeoutMs=120000){
  const controller=new AbortController(),upstream=options.signal,abort=()=>controller.abort(upstream?.reason);if(upstream?.aborted)abort();else upstream?.addEventListener?.("abort",abort,{once:true});
  const timer=setTimeout(()=>controller.abort(new Error("timeout")),timeoutMs);timer.unref?.();
  try{return await fetchImpl(url,{...options,signal:controller.signal});}
  catch(error){if(controller.signal.aborted){if(upstream?.aborted)throw Object.assign(new Error("Распознавание отменено."),{name:"AbortError"});throw transcriptionError("Сервис распознавания не ответил вовремя.",{code:"transcription_timeout",retryable:true});}throw transcriptionError("Не удалось подключиться к сервису распознавания.",{code:"transcription_network",retryable:true});}
  finally{clearTimeout(timer);upstream?.removeEventListener?.("abort",abort);}
}

function glossaryTerms(value){return String(value||"").split(/[\n,;]+/u).map(item=>item.trim()).filter(Boolean).slice(0,50).map(item=>item.slice(0,100));}

class OpenAITranscriber{
  constructor({fetchImpl=global.fetch}={}){this.fetch=fetchImpl;}
  async transcribe({buffer,key,model,language,glossary,signal,timeoutMs}){
    const form=new FormData();form.append("file",new Blob([buffer],{type:"audio/wav"}),"recording.wav");form.append("model",model);
    const terms=glossaryTerms(glossary),prompt=terms.join(", ").slice(0,1000);if(prompt)form.append("prompt",prompt);
    if(model==="gpt-transcribe"){
      if(language!=="auto")form.append("languages[]","ru");for(const term of terms)form.append("keywords[]",term.replace(/[<>\r\n]/gu," "));
    }else if(language!=="auto")form.append("language","ru");
    const response=await withTimeout(this.fetch,"https://api.openai.com/v1/audio/transcriptions",{method:"POST",headers:{Authorization:`Bearer ${key}`},body:form,signal},timeoutMs);
    if(!response.ok)throw providerError("openai",response);
    const result=await response.json().catch(()=>null),text=String(result?.text||"").trim();if(!text)throw transcriptionError("OpenAI вернул пустую транскрипцию.",{code:"transcription_empty",retryable:true});return {text};
  }
  async testKey(key){const response=await withTimeout(this.fetch,"https://api.openai.com/v1/models",{headers:{Authorization:`Bearer ${key}`}},30000);if(!response.ok)throw providerError("openai",response);return {ok:true};}
}

class OpenRouterTranscriber{
  constructor({fetchImpl=global.fetch}={}){this.fetch=fetchImpl;}
  async transcribe({buffer,key,model,language,glossary,signal,timeoutMs}){
    const terms=glossaryTerms(glossary),body={model,input_audio:{data:buffer.toString("base64"),format:"wav"}};if(language!=="auto")body.language="ru";
    if(terms.length)body.provider={options:{groq:{prompt:`Expected vocabulary: ${terms.join(", ").slice(0,900)}`}}};
    const response=await withTimeout(this.fetch,"https://openrouter.ai/api/v1/audio/transcriptions",{method:"POST",headers:{Authorization:`Bearer ${key}`,"Content-Type":"application/json","HTTP-Referer":"https://visual-structure-canvas.local","X-Title":"Visual Structure Canvas"},body:JSON.stringify(body),signal},timeoutMs);
    if(!response.ok)throw providerError("openrouter",response);
    const result=await response.json().catch(()=>null),text=String(result?.text||"").trim();if(!text)throw transcriptionError("OpenRouter вернул пустую транскрипцию.",{code:"transcription_empty",retryable:true});return {text};
  }
  async models(key=""){
    const headers=key?{Authorization:`Bearer ${key}`}:{},response=await withTimeout(this.fetch,"https://openrouter.ai/api/v1/models?output_modalities=transcription",{headers},30000);if(!response.ok)throw providerError("openrouter",response);
    const result=await response.json().catch(()=>null),models=Array.isArray(result?.data)?result.data.map(item=>({id:String(item?.id||""),name:String(item?.name||item?.id||"")})).filter(item=>/^[a-z0-9][a-z0-9._/-]{1,199}$/iu.test(item.id)):[];return models.length?models:OPENROUTER_FALLBACK_MODELS;
  }
  async testKey(key){const response=await withTimeout(this.fetch,"https://openrouter.ai/api/v1/key",{headers:{Authorization:`Bearer ${key}`}},30000);if(!response.ok)throw providerError("openrouter",response);return {ok:true};}
}

module.exports={OpenAITranscriber,OpenRouterTranscriber,withTimeout,providerError,responseRetryAfterMs,glossaryTerms,cloudTranscriptionTimeoutMs,transcriptionError};
