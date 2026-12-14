"use strict";

const dictationFailureKinds=new Map([
  ["transcription_empty","empty"],["VOICE_LOCAL_EMPTY","empty"],
  ["transcription_timeout","timeout"],["CODEX_AUDIO_TIMEOUT","timeout"],["VOICE_LOCAL_TIMEOUT","timeout"],
  ["transcription_network","network"],["CODEX_AUDIO_NETWORK","network"],
  ["transcription_rate_limit","rateLimit"],["CODEX_AUDIO_LIMIT","rateLimit"],
  ["transcription_auth","authentication"],["CODEX_AUDIO_AUTH_REQUIRED","authentication"],
  ["transcription_billing","billing"],["transcription_service_unavailable","serviceUnavailable"],
  ["transcription_too_large","tooLarge"],["CODEX_AUDIO_SIZE","tooLarge"],
  ["CODEX_AUDIO_UNAVAILABLE","codexUnavailable"],["CODEX_AUDIO_ACCOUNT_CHANGED","accountChanged"],
  ["CODEX_AUDIO_FORBIDDEN","forbidden"],["VOICE_LOCAL_RUNTIME_MISSING","localRuntimeMissing"]
]);

function registerVoiceIpc({ipcMain,getMainWindow,settingsService,modelManager,transcriptionService,openaiTranscriber,openrouterTranscriber,ttsService,chooseTtsBundle,authorizeNotification=null,isAudioHost=()=>false}={}){
  const hostChannels=new Set(["voice:get-state","voice:transcribe","voice:cancel","voice:tts-synthesize","voice:tts-stop"]);
  const assertSender=(event,channel)=>{if(isAudioHost(event.sender)&&hostChannels.has(channel)&&(!event.senderFrame||event.senderFrame===event.sender.mainFrame))return;
    const window=getMainWindow?.();
    if(!window||window.isDestroyed?.()||event.sender!==window.webContents||event.senderFrame&&event.senderFrame!==event.sender.mainFrame)throw new Error("Voice IPC is available only to the main Canvas window.");
  };
  const handle=(channel,fn)=>ipcMain.handle(channel,async(event,...args)=>{assertSender(event,channel);return fn(...args);});
  const state=async()=>{
    const value=await settingsService.publicState({modelManager});
    return {...value,ttsVoices:{silero:require('../voice/tts-voices').SILERO_SPEAKERS.map(row=>({...row,available:Boolean(ttsService?.available('silero'))})),piper:require('../voice/tts-voices').PIPER_MODELS.map(row=>({...row,available:Boolean(ttsService?.available('piper',row.id))}))},ttsInstalling:Boolean(ttsService?.installation),ttsAvailable:Object.fromEntries(["piper","silero"].map(engine=>[engine,Boolean(ttsService?.available(engine))]))};
  };
  handle("voice:get-state",state);
  handle("voice:save-settings",async payload=>{
    const before=(await settingsService.readDocument()).settings;
    const {settings}=await settingsService.save(payload||{});
    if(before.ttsEnabled&&!settings.ttsEnabled||before.speakResponses&&!settings.speakResponses)await ttsService?.stop();
    return state();
  });
  handle("voice:test-key",async payload=>{
    const provider=payload?.provider;if(!["openai","openrouter"].includes(provider))throw new Error("Неизвестный облачный провайдер.");
    const key=await settingsService.key(provider,payload?.apiKey),result=provider==="openai"?await openaiTranscriber.testKey(key):await openrouterTranscriber.testKey(key);return {...result,state:await state()};
  });
  handle("voice:openrouter-models",async payload=>{let key="";try{key=await settingsService.key("openrouter",payload?.apiKey);}catch(_){}const models=await openrouterTranscriber.models(key);return {models};});
  handle("voice:model-download",async id=>{await modelManager.download(id);return state();});
  handle("voice:model-cancel",async id=>{modelManager.cancel(id);return state();});
  handle("voice:model-remove",async id=>{await modelManager.remove(id);return state();});
  handle("voice:model-verify",async id=>{await modelManager.verify(id);return state();});
  handle("voice:transcribe",async payload=>{
    try{return await transcriptionService.transcribe(payload||{});}
    catch(error){
      // Background capture and wake training keep their existing failure transport.
      if(payload?.allowEmpty===true)throw error;
      const kind=error?.name==="AbortError"?"cancelled":dictationFailureKinds.get(error?.code)||"failed";
      throw Error(`[Canvas Dictation:${kind}] ${error?.message||""}`,{cause:error});
    }
  });
  handle("voice:cancel",requestId=>transcriptionService.cancel(requestId));
  handle("voice:tts-synthesize",async payload=>{
    if(!ttsService)throw new Error("Озвучка не настроена в этом запуске Canvas.");
    const settings=(await settingsService.readDocument()).settings;
    const sample=payload?.sample===true;
    const notification=!sample&&payload?.kind==="notification";
    if(!sample&&!settings.ttsEnabled)return null;
    if(notification){
      if(!authorizeNotification||!await authorizeNotification(payload.notificationId))return null;
    }else if(!sample&&!settings.speakResponses)return null;
    const provider=sample?payload.provider:settings.ttsProvider;
    const text=sample?"Здравствуйте. Это пример озвучки Ассистента Canvas.":payload?.text;
    const speaker=sample?payload.speaker:settings.ttsSpeaker;
    const modelId=sample?payload.modelId:settings.ttsPiperModelId,started=Date.now();
    const wavBase64=await ttsService.synthesize({provider,text,speaker,modelId});
    if(notification&&!await authorizeNotification(payload.notificationId))return null;
    return {wavBase64,provider,speaker,modelId,synthesisMs:Date.now()-started};
  });
  handle("voice:tts-stop",()=>ttsService?.stop());
  handle("voice:tts-install",async()=>{
    if(!ttsService||!chooseTtsBundle)throw Error("Установка голосов недоступна.");
    let last=-5;
    await ttsService.install(chooseTtsBundle,({copied,total})=>{
      const percent=Math.floor(100*copied/total);
      const window=getMainWindow?.();
      if(window&&!window.isDestroyed()&&(percent>=last+5||copied===total)){
        last=percent;
        window.webContents.send("voice:tts-install-progress",{copied,total});
      }
    });
    return state();
  });
  handle("voice:tts-cancel-install",()=>ttsService?.cancelInstallation());
}

module.exports={registerVoiceIpc};
