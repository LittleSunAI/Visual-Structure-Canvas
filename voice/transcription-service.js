"use strict";

const fs=require("fs/promises");
const path=require("path");
const {randomUUID}=require("crypto");
const {inspectPcmWav}=require("./wav");
const {cloudTranscriptionTimeoutMs}=require("./cloud-transcribers");

const DEFAULT_CLOUD_RETRY_DELAYS_MS=Object.freeze([1500,4000]);
const MAX_CLOUD_RETRY_DELAY_MS=60*1000;

class VoiceTranscriptionService{
  constructor({dataRoot,settingsService,whisperTranscriber,openaiTranscriber,openrouterTranscriber,codexTranscriber,retryDelayMs,retryDelaysMs,logEvent}={}){
    this.tempDirectory=path.join(path.resolve(dataRoot),"voice","temp");this.settingsService=settingsService;this.whisper=whisperTranscriber;this.openai=openaiTranscriber;this.openrouter=openrouterTranscriber;this.codex=codexTranscriber;this.active=new Map();this.logEvent=typeof logEvent==="function"?logEvent:null;
    const configured=Array.isArray(retryDelaysMs)?retryDelaysMs:(retryDelayMs===undefined?DEFAULT_CLOUD_RETRY_DELAYS_MS:[retryDelayMs,retryDelayMs]);
    this.retryDelaysMs=configured.slice(0,2).map(value=>Math.min(MAX_CLOUD_RETRY_DELAY_MS,Math.max(0,Number(value)||0)));while(this.retryDelaysMs.length<2)this.retryDelaysMs.push(this.retryDelaysMs.at(-1)||0);
  }
  async initialize(){
    await fs.mkdir(this.tempDirectory,{recursive:true});
    for(const entry of await fs.readdir(this.tempDirectory,{withFileTypes:true}).catch(()=>[]))if(entry.isFile()&&/^(recording|transcript)-/u.test(entry.name))await fs.rm(path.join(this.tempDirectory,entry.name),{force:true}).catch(()=>{});
  }
  requestId(value){const id=String(value||"");if(!/^voice-[a-f0-9-]{20,80}$/iu.test(id))throw new Error("Некорректный идентификатор записи.");return id;}
  record(input){try{Promise.resolve(this.logEvent?.(input)).catch(()=>{});}catch(_){}}
  async waitBeforeRetry(signal,delayMs){
    if(signal?.aborted)throw Object.assign(new Error("Распознавание отменено."),{name:"AbortError"});
    const delay=Math.max(0,Number(delayMs)||0);if(!delay)return;
    await new Promise((resolve,reject)=>{const timer=setTimeout(done,delay);function done(){signal?.removeEventListener?.("abort",abort);resolve();}function abort(){clearTimeout(timer);signal?.removeEventListener?.("abort",abort);reject(Object.assign(new Error("Распознавание отменено."),{name:"AbortError"}));}signal?.addEventListener?.("abort",abort,{once:true});});
  }
  async transcribeCloud(transcriber,options,{provider,modelId,audioDurationSeconds,allowEmpty=false}={}){
    let lastError=null;const startedAt=Date.now(),deadline=startedAt+Math.max(1,Number(options.timeoutMs)||1),maximumAttempts=3;
    for(let attempt=1;attempt<=maximumAttempts;attempt+=1){
      const remainingMs=deadline-Date.now();if(remainingMs<=0)throw lastError||Object.assign(new Error("Сервис распознавания не ответил вовремя."),{code:"transcription_timeout",retryable:true});
      const attemptStartedAt=Date.now();
      try{
        const result=await transcriber.transcribe({...options,timeoutMs:remainingMs});
        this.record({level:attempt===1?"diagnostic":"work",category:"voice",action:attempt===1?"transcription-succeeded":"transcription-recovered",message:attempt===1?"Голосовая запись распознана.":"Голосовая запись распознана после автоматического повтора.",data:{provider,modelId,attempt,status:"success",durationMs:Date.now()-attemptStartedAt,audioDurationSeconds}});
        return result;
      }catch(error){
        if(allowEmpty&&error?.code==="transcription_empty")return {text:""};
        lastError=error;
        if(error?.name==="AbortError"){
          this.record({level:"diagnostic",category:"voice",action:"transcription-cancelled",message:"Распознавание голосовой записи отменено.",data:{provider,modelId,attempt,status:"cancelled",durationMs:Date.now()-attemptStartedAt,audioDurationSeconds}});
          throw error;
        }
        const retryable=Boolean(error?.retryable),configuredDelay=this.retryDelaysMs[attempt-1]||0,hasRetryAfter=error?.retryAfterMs!==null&&error?.retryAfterMs!==undefined&&Number.isFinite(Number(error.retryAfterMs)),retryAfterMs=hasRetryAfter?Math.max(0,Number(error.retryAfterMs)):null,delayMs=Math.min(MAX_CLOUD_RETRY_DELAY_MS,retryAfterMs??configuredDelay),willRetry=retryable&&attempt<maximumAttempts&&Date.now()+delayMs<deadline;
        this.record({level:willRetry?"important":"error",category:"voice",action:willRetry?"transcription-retry-scheduled":"transcription-failed",message:willRetry?"Временная ошибка распознавания; запланирован автоматический повтор.":"Голосовую запись не удалось распознать.",data:{provider,modelId,attempt,status:willRetry?"retrying":"failed",code:error?.code||error?.name||"transcription_failed",httpStatus:error?.status||null,retryAfterMs,delayMs:willRetry?delayMs:null,recoverable:retryable,durationMs:Date.now()-attemptStartedAt,audioDurationSeconds}});
        if(!willRetry)throw error;await this.waitBeforeRetry(options.signal,delayMs);
      }
    }
    throw lastError;
  }
  async transcribe(payload={}){
    const requestId=this.requestId(payload.requestId);if(this.active.has(requestId))throw new Error("Эта запись уже распознаётся.");if(this.active.size>=1)throw new Error("Дождитесь завершения текущего распознавания.");
    const {buffer,durationSeconds}=inspectPcmWav(payload.audio),controller=new AbortController();this.active.set(requestId,controller);
    try{
      const document=await this.settingsService.readDocument(),settings=document.settings,provider=settings.provider;
      let result;
      if(provider==="codex"){
        if(!this.codex)throw Object.assign(Error("Диктовка Codex ещё не подключена."),{code:"CODEX_AUDIO_UNAVAILABLE"});
        result=await this.codex.transcribe({buffer,language:settings.language,signal:controller.signal,timeoutMs:cloudTranscriptionTimeoutMs(durationSeconds)});
      }else if(provider==="local"){
        const wavPath=path.join(this.tempDirectory,`recording-${randomUUID()}.wav`);await fs.writeFile(wavPath,buffer,{flag:"wx"});
        try{result=await this.whisper.transcribe({wavPath,modelId:settings.localModelId,language:settings.language,glossary:settings.glossary,signal:controller.signal});}
        finally{await fs.rm(wavPath,{force:true}).catch(()=>{});}
      }else if(provider==="openai"){
        const key=await this.settingsService.key("openai");result=await this.transcribeCloud(this.openai,{buffer,key,model:settings.openaiModelId,language:settings.language,glossary:settings.glossary,signal:controller.signal,timeoutMs:cloudTranscriptionTimeoutMs(durationSeconds)},{provider,modelId:settings.openaiModelId,audioDurationSeconds:durationSeconds,allowEmpty:payload.allowEmpty===true});
      }else{
        const key=await this.settingsService.key("openrouter");result=await this.transcribeCloud(this.openrouter,{buffer,key,model:settings.openrouterModelId,language:settings.language,glossary:settings.glossary,signal:controller.signal,timeoutMs:cloudTranscriptionTimeoutMs(durationSeconds)},{provider,modelId:settings.openrouterModelId,audioDurationSeconds:durationSeconds,allowEmpty:payload.allowEmpty===true});
      }
      const text=String(result?.text||"").trim();
      if(!text&&payload.allowEmpty!==true)throw Object.assign(Error("Речь в записи не распознана."),{code:"transcription_empty"});
      if(text.length>100000)throw new Error("Сервис вернул слишком большой текст.");
      return {requestId,text,provider,durationSeconds};
    }catch(error){
      if(payload.allowEmpty===true&&error?.code==="transcription_empty")return {requestId,text:"",durationSeconds};
      throw error;
    }finally{this.active.delete(requestId);}
  }
  cancel(value){const id=this.requestId(value),controller=this.active.get(id);if(controller)controller.abort();return {cancelled:Boolean(controller)};}
  cancelAll(){for(const controller of this.active.values())controller.abort();}
}

module.exports={VoiceTranscriptionService};
