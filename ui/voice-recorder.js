(function(){
  "use strict";

  const api=window.desktopAPI?.voice;
  if(!api||!window.VoiceAudio)return;

  const phaseMessages={
    requesting:["voice.recorder.requesting","Подключаю микрофон…"],
    recording:["voice.recorder.recording","Идёт запись"],
    preparing:["voice.recorder.preparing","Подготавливаю запись…"],
    transcribing:["voice.recorder.transcribing","Распознаю запись…"],
    cancelling:["voice.recorder.cancelling","Отменяю запись…"]
  };
  const captureErrors={
    NotAllowedError:["voice.recorder.denied","Windows не разрешила доступ к микрофону. Проверьте параметры конфиденциальности."],
    NotFoundError:["voice.recorder.notFound","Микрофон не найден."],
    OverconstrainedError:["voice.recorder.unavailable","Выбранный микрофон больше недоступен. Выберите другой в настройках."],
    VoiceLocalModelUnavailable:["voice.recorder.localModel","Сначала загрузите выбранную локальную модель Whisper."]
  };
  const transcriptionErrors={
    empty:["voice.recorder.empty","Речь в записи не распознана."],
    timeout:["voice.recorder.timeout","Сервис распознавания не ответил вовремя."],
    network:["voice.recorder.network","Не удалось подключиться к сервису распознавания."],
    rateLimit:["voice.recorder.rateLimit","Превышен лимит запросов на распознавание."],
    authentication:["voice.recorder.authentication","Проверьте вход в аккаунт или ключ сервиса распознавания."],
    billing:["voice.recorder.billing","Недостаточно средств на счёте сервиса распознавания."],
    serviceUnavailable:["voice.recorder.serviceUnavailable","Сервис распознавания временно недоступен."],
    tooLarge:["voice.recorder.tooLarge","Запись превышает допустимый размер."],
    codexUnavailable:["voice.recorder.codexUnavailable","Диктовка Codex пока недоступна."],
    accountChanged:["voice.recorder.accountChanged","Во время распознавания изменился аккаунт. Текст записи не вставлен."],
    forbidden:["voice.recorder.forbidden","У аккаунта нет доступа к диктовке ChatGPT."],
    localRuntimeMissing:["voice.recorder.localRuntimeMissing","В этой сборке Canvas отсутствует локальный движок Whisper."]
  };
  const fallbackError=["voice.recorder.failed","Не удалось записать или распознать голос."];
  const retryHelp="Аудио не потеряно — нажмите ↻, чтобы повторить распознавание, или начните новую запись.";
  const messageText=([key,fallback])=>key&&window.CanvasI18n?.getState().applied?window.CanvasI18n.t(key):fallback;

  const controllers=new Set();
  const listeners=new WeakMap();
  const unavailable={available:false,phase:"idle",canCancel:false,canRetry:false};
  const publish=input=>{const value=[...controllers].find(item=>item.input===input)?.snapshot()||unavailable;for(const listener of listeners.get(input)||[])listener(value);};

  function attach({button,cancelButton,retryButton,input,status}){
    if(!button||!cancelButton||!retryButton||!input||!status)return null;
    const existing=[...controllers].find(item=>item.input===input);if(existing)return existing;
    let phase="idle",recorder=null,requestId=null,retryAudio=null,destroyed=false,operation=0,ownerKey=null;

    let statusBinding,notice=null,paintedMessage,paintedRetry=false;
    function paintStatus(){
      const message=notice?.message??phaseMessages[phase];
      const retry=notice?.retry===true;
      status.dataset.tone=notice?"error":"";
      status.title=notice?.detail||"";
      status.hidden=!message;
      if(message===paintedMessage&&retry===paintedRetry)return;
      paintedMessage=message;
      paintedRetry=retry;
      statusBinding?.();
      statusBinding=null;
      if(!message){status.textContent="";return;}
      const i18n=window.CanvasI18n;
      if(retry){
        if(!i18n?.getState().applied)status.textContent=messageText(message)+" "+retryHelp;
        statusBinding=i18n?.bind(status,"voice.recorder.retry",{args:()=>({error:messageText(message)})});
      }else{
        if(!message[0]||!i18n?.getState().applied)status.textContent=messageText(message);
        if(message[0])statusBinding=i18n?.bind(status,message[0]);
      }
    }

    function render(){
      if(destroyed)return;
      const busy=["requesting","preparing","transcribing"].includes(phase);
      button.classList.toggle("is-recording",phase==="recording");
      button.classList.toggle("is-busy",busy);
      button.setAttribute("aria-pressed",String(phase==="recording"));
      button.disabled=phase!=="recording"&&(input.disabled||input.readOnly||busy||phase==="cancelling");
      button.textContent=phase==="recording"?"■":"🎙";
      const i18n=window.CanvasI18n,recording=phase==="recording";
      const key=recording?'chat.stopAndTranscribe':'chat.record';
      if(!i18n?.getState().applied){
        button.title=recording?"Остановить и распознать запись":"Записать голос";
        button.setAttribute("aria-label",button.title);
      }
      i18n?.bind(button,key,{attribute:'title'});
      i18n?.bind(button,key,{attribute:'aria-label'});
      cancelButton.hidden=phase==="idle";
      cancelButton.disabled=phase==="idle";
      retryButton.hidden=!retryAudio||phase!=="idle";
      retryButton.disabled=!retryAudio||phase!=="idle"||input.disabled;
      paintStatus();
      publish(input);
    }

    function describeFailure(error){
      const raw=String(error?.message||"").replace(/^Error invoking remote method '[^']+': [\w.]+:\s*/u,"");
      const match=/^\[Canvas Dictation:([A-Za-z]+)\] ?([\s\S]*)$/u.exec(raw);
      const kind=match?.[1],detail=match?.[2]??raw;
      if(error?.name==="AbortError"||kind==="cancelled")return null;
      if(Object.hasOwn(captureErrors,error?.name))return {message:captureErrors[error.name],detail};
      if(!match&&raw)return {message:[null,raw],detail};
      const message=Object.hasOwn(transcriptionErrors,kind)?transcriptionErrors[kind]:fallbackError;
      return {message,detail};
    }

    async function releaseOtherControllers(){
      for(const other of controllers)if(other!==controller)await other.cancel();
    }

    async function start(){
      if(input.disabled||input.readOnly||phase!=="idle")return;
      const currentOperation=++operation;
      phase="requesting";
      notice=null;
      render();
      try{
        await releaseOtherControllers();
        if(destroyed||currentOperation!==operation)return;
        const state=await api.getState(),settings=state.settings;
        if(destroyed||currentOperation!==operation)return;
        if(settings.provider==="local"){
          const model=state.catalog.localModels.find(item=>item.id===settings.localModelId);
          if(model?.status?.state!=="ready"){
            window.dispatchEvent(new CustomEvent("voice:open-settings"));
            throw Object.assign(new Error(captureErrors.VoiceLocalModelUnavailable[1]),{name:"VoiceLocalModelUnavailable"});
          }
        }
        const currentRecorder=new window.VoiceAudio.WavRecorder({maxDurationSeconds:settings.maxDurationSeconds,onLimit:()=>{if(phase==="recording")void stop();}});recorder=currentRecorder;
        await currentRecorder.start(settings.deviceId);
        if(destroyed||currentOperation!==operation){await currentRecorder.cancel().catch(()=>{});return;}retryAudio=null;
        notice=null;
        phase="recording";
        render();
        window.VoiceAudio.microphoneDevices().then(devices=>window.dispatchEvent(new CustomEvent("voice:devices-changed",{detail:devices}))).catch(()=>{});
      }catch(error){
        if(destroyed||currentOperation!==operation)return;
        const failedRecorder=recorder;await failedRecorder?.cancel?.().catch(()=>{});if(destroyed||currentOperation!==operation)return;recorder=null;
        phase="idle";
        notice=describeFailure(error);
        render();
      }
    }

    function appendTranscript(text){
      const transcript=String(text||"").trim();
      if(!transcript||destroyed)return;
      const current=input.value,separator=current&&!/\s$/u.test(current)?" ":"";
      input.value=`${current}${separator}${transcript}`;
      input.dispatchEvent(new Event("input",{bubbles:true}));
      input.focus();
      input.setSelectionRange(input.value.length,input.value.length);
    }

    async function transcribeAudio(audio){
      const currentOperation=++operation;
      phase="transcribing";
      requestId=`voice-${crypto.randomUUID()}`;
      notice=null;
      render();
      try{
        const result=await api.transcribe({requestId,audio});
        if(destroyed||currentOperation!==operation)return;
        appendTranscript(result.text);
        retryAudio=null;
        notice=null;
        phase="idle";
      }catch(error){
        if(destroyed||currentOperation!==operation)return;
        const failure=describeFailure(error);
        if(!failure){
          retryAudio=null;
          notice=null;
          phase="idle";
        }else{
          retryAudio=audio;phase="idle";
          notice={...failure,retry:true};
        }
      }finally{
        if(currentOperation===operation){requestId=null;recorder=null;render();}
      }
    }

    async function stop(){
      if(phase!=="recording"||!recorder)return;
      const currentOperation=operation;
      phase="preparing";
      notice=null;
      render();
      try{
        const audio=await recorder.stop();
        if(destroyed||currentOperation!==operation)return;
        recorder=null;
        await transcribeAudio(audio);
      }catch(error){
        if(destroyed||currentOperation!==operation)return;
        notice=describeFailure(error);
        phase="idle";
        recorder=null;
        render();
      }
    }

    async function retry(){
      if(phase!=="idle"||!retryAudio)return;
      await releaseOtherControllers();
      if(destroyed)return;
      await transcribeAudio(retryAudio);
    }

    async function cancel(){
      const currentOperation=++operation;
      const pending=requestId,currentRecorder=recorder;
      requestId=null;
      recorder=null;
      phase="cancelling";render();
      if(currentRecorder)await currentRecorder.cancel().catch(()=>{});
      if(pending)await api.cancelTranscription(pending).catch(()=>{});
      if(currentOperation!==operation)return;
      retryAudio=null;
      phase="idle";
      if(!destroyed){notice=null;render();}
    }

    const onRecord=event=>{event?.preventDefault?.();phase==="recording"?void stop():phase==="idle"?void start():undefined;};
    const onCancel=event=>{event?.preventDefault?.();void cancel();};
    const onRetry=event=>{event?.preventDefault?.();void retry();};
    const onBeforeUnload=()=>void cancel();
    const observer=new MutationObserver(render);
    const controller={
      input,
      cancel,
      snapshot:()=>({available:!destroyed,phase,canCancel:!destroyed&&phase!=="idle"&&phase!=="cancelling",canRetry:!destroyed&&Boolean(retryAudio)&&phase==="idle"}),
      setOwner(owner){
        const next=JSON.stringify(owner??null);
        if(next===ownerKey)return;
        ownerKey=next;
        // cancel invalidates the operation synchronously, before any device/IPC await.
        void cancel();
      },
      async destroy(){
        if(destroyed)return;
        destroyed=true;
        ++operation;
        button.removeEventListener("click",onRecord);
        cancelButton.removeEventListener("click",onCancel);
        retryButton.removeEventListener("click",onRetry);
        window.removeEventListener("beforeunload",onBeforeUnload);
        observer.disconnect();
        statusBinding?.();
        controllers.delete(controller);
        publish(input);
        const pending=requestId,currentRecorder=recorder;
        requestId=null;
        recorder=null;
        retryAudio=null;
        if(currentRecorder)await currentRecorder.cancel().catch(()=>{});
        if(pending)await api.cancelTranscription(pending).catch(()=>{});
      }
    };

    controllers.add(controller);
    button.addEventListener("click",onRecord);
    cancelButton.addEventListener("click",onCancel);
    retryButton.addEventListener("click",onRetry);
    observer.observe(input,{attributes:true,attributeFilter:["disabled","readonly"]});
    window.addEventListener("beforeunload",onBeforeUnload);
    render();
    return controller;
  }

  window.VoiceRecorder={attach,subscribeForInput(input,listener){let set=listeners.get(input);if(!set){set=new Set();listeners.set(input,set);}set.add(listener);listener([...controllers].find(item=>item.input===input)?.snapshot()||unavailable);return()=>{set.delete(listener);if(!set.size)listeners.delete(input);};},setOwner(input,owner){for(const controller of controllers)if(controller.input===input)controller.setOwner(owner);},cancelForInput(input){return Promise.all([...controllers].filter(controller=>controller.input===input).map(controller=>controller.cancel()));}};
  attach({
    button:document.getElementById("codexVoiceRecord"),
    cancelButton:document.getElementById("codexVoiceCancel"),
    retryButton:document.getElementById("codexVoiceRetry"),
    input:document.getElementById("codexChatInput"),
    status:document.getElementById("codexVoiceStatus")
  });
  window.dispatchEvent(new Event("voice:ready"));
})();
