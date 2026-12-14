"use strict";
// Only audio transport lives here: no canvas, task lists, polling, or UI window.
(()=>{
 const api=window.desktopAPI.advisor,host=window.desktopAPI.audioHost;
 const microphone=new window.AdvisorMicrophone({getUserMedia:()=>navigator.mediaDevices.getUserMedia({audio:{echoCancellation:{ideal:'all'},noiseSuppression:true,autoGainControl:true},video:false})});
 const liveActivity=new window.AdvisorLiveActivity(),liveContext=new window.AdvisorLiveContext(),notificationDelivery=new window.AdvisorNotificationDelivery();
 let commandRevision=0,transportGeneration=0,state=null,voiceArmed=false,sleeping=false,sleepReason=null,wakeReady=false,wakeTesting=false,wakeResuming=false,wakeBoundary=null,wakeRequest=0;
 let testFinish=null,trainingRecorder=null,trainingFinish=null,captureCleanup=Promise.resolve();
 let realtimePeer=null,realtimeStream=null,liveChannel=null,liveSessionId=null,liveCloseTimer=null,liveStarting=false,liveClosing=false,liveEvents=null,readySessionId=null,liveReadyConfirmation='chime';
 let audioContext=null,audioSource=null,audioTap=null,audioSink=null,audioDestination=null,playbackContext=null,voiceOutput=null,voiceVolume=100,audioSettings=null,inputLevel=0,streamText='',errorText='',errorOrigin=null;
 let pauseRequested=false,inputMuted=false,inputControl=null,inputControlTimer=null,inputCommandSequence=0,inputConfirmedSequence=0,inputCommands=new Map(),modeCloseRequest=null;
 let idleTimer=null,lastActivityAt=0,closePurpose='user',pendingWakeNotification=null,notificationInFlight=null,notificationTimer=null,announcedNotificationIds=new Set(),wakeTestTimer=null,wakeFeedback='';
 let localDictationTimer=null,localDictationState={enabled:false},localDictationStarting=false,localStartGeneration=0,localWakeConfirmation=null,unwatchMicrophone=()=>{},microphoneMuted=false;
 const DEFAULT_IDLE_SECONDS=45,voiceRecorder=null,roleChat={projectId:null};
 const ensurePlaybackContext=()=>playbackContext||(playbackContext=window.AdvisorAudioArbiter.context());
 const requestMicrophone=()=>microphone.acquire();
 const waitIce=peer=>peer.iceGatheringState==='complete'?Promise.resolve():new Promise((resolve,reject)=>{const timer=setTimeout(()=>{cleanup();reject(Error('Не удалось подготовить WebRTC.'));},10000),changed=()=>{if(peer.iceGatheringState==='complete'){cleanup();resolve();}},cleanup=()=>{clearTimeout(timer);peer.removeEventListener('icegatheringstatechange',changed);};peer.addEventListener('icegatheringstatechange',changed);});
 const localWakeAddress=settings=>settings?.conversationMode==='codex-wake'&&settings.localWakeEngine==='openwakeword'?{engine:'openwakeword',modelId:settings.localWakeModelId||'hey_jarvis',phrase:settings.localWakeModelPhrase||'hey jarvis'}:{engine:'vosk',phrase:settings?.wakePhrase||''};
 const wakeConfig=mode=>({mode,...(mode==='dictation'?localWakeAddress(state?.settings):{phrase:state?.settings?.wakePhrase||''}),pausePhrase:state?.settings?.pausePhrase||''});
 const syncAvailability=next=>api.setAvailability({state:next,revision:commandRevision});
 const updateBehavior=patch=>api.setBehavior(patch);
 const renderAudioDiagnostics=()=>render();
 let reportTimer=null,lastReport=0,lastCritical='';
 function render(){if(!state)return;const critical=JSON.stringify([voiceArmed,sleeping,wakeReady,wakeTesting,liveStarting,liveClosing,localDictationState,errorText,wakeFeedback]);if(critical!==lastCritical||Date.now()-lastReport>=100){lastCritical=critical;lastReport=Date.now();clearTimeout(reportTimer);reportTimer=null;renderNow();}else if(!reportTimer)reportTimer=setTimeout(()=>{reportTimer=null;lastReport=Date.now();renderNow();},100);}
 let lastAudibleState='off';
 function renderNow(){if(!state)return;const audibleState=voiceArmed?(sleeping||localDictationState.waiting?'sleep':'active'):'off';if(audibleState==='sleep'&&lastAudibleState==='active'&&!state.settings.dnd&&voiceVolume>0)void window.AdvisorAudioArbiter.earcon(voiceVolume).catch(()=>{});lastAudibleState=audibleState;return host.report({revision:commandRevision,state:{availability:voiceArmed?(sleeping||localDictationState.waiting?'sleep':'active'):'off',capture:Boolean(realtimeStream),mode:state.settings.conversationMode,ready:wakeReady,connecting:localDictationStarting||liveStarting,closing:liveClosing,local:localDictationState,voiceArmed,sleeping,wakeReady,liveSessionId,error:errorText||null,feedback:wakeFeedback,audioSettings,inputLevel,testing:wakeTesting}}).catch(()=>{});}
 function showError(message,{origin=null}={}){errorText=String(message);errorOrigin=origin;render();}
 const maybeDispatchNotification=()=>{},flushSpeech=()=>{};
 const localDictation=new window.AdvisorLocalDictation({voiceApi:window.desktopAPI.voice,advisorApi:api,encode:window.VoiceAudio.encodePcm16Wav,address:()=>({epoch:state.conversationEpoch,accountGeneration:state.accountGeneration,settingsRevision:state.settings.revision,projectId:roleChat.projectId}),onState:value=>{const fell=localDictationState.recording&&value.waiting;localDictationState=value;render();if(value.enabled)void syncAvailability(value.recording?'active':'sleep');if(fell)void rearmLocalWake();},onError:showError,onSpeech:()=>window.AdvisorTts.setInputSpeaking(true)});
async function configureWake(config,start=false){
    const request=++wakeRequest;wakeReady=false;wakeBoundary=null;
    const result=await (start?api.wakeStart(config):api.wakeMode(config));
    if(request!==wakeRequest)return;
    wakeBoundary=result;wakeReady=result?.ready===true;
    // Capture starts before the model is ready. Its first utterance-start can
    // therefore be skipped; continuing frames would retain that unknown ID.
    // Begin a fresh audio boundary after every acknowledged detector mode.
    if(wakeReady)audioTap?.port.postMessage({type:"gate",enabled:config.mode==="activity"&&Boolean(config.pausePhrase)});
  }
function pumpLiveContext(){liveContext.pump(command=>liveChannel.send(JSON.stringify(command)),{active:liveSessionId&&liveChannel?.readyState==="open"&&!liveStarting&&!liveClosing,busy:liveActivity.busy()||liveEvents?.pendingBackend>0,paused:pauseRequested||sleeping});}
async function rearmLocalWake(){
    if(!localDictation.enabled||!wakeReady)return;
    const generation=localStartGeneration;
    try{await configureWake(wakeConfig("dictation"));render();}
    catch(error){if(generation===localStartGeneration&&localDictation.enabled&&error.code!=="WAKE_SUPERSEDED"){await fullStop();showError(`Не удалось восстановить детектор: ${error.message}`);}}
  }
function releaseLiveTransport(){
    if(modeCloseRequest){const request=modeCloseRequest;modeCloseRequest=null;request.reject(new Error("Live не подтвердил закрытие. Режим не изменён."));}
    failNotification();
    audioTap?.port.postMessage({type:"gate",enabled:false});
    clearTimeout(liveCloseTimer);liveCloseTimer=null;clearInterval(idleTimer);idleTimer=null;
    clearTimeout(inputControlTimer);inputControlTimer=null;inputControl=null;inputMuted=false;inputCommands.clear();inputCommandSequence=0;inputConfirmedSequence=0;pauseRequested=false;liveActivity.reset();
    liveStarting=false;liveClosing=false;liveSessionId=null;liveEvents=null;liveContext.reset();
    const channel=liveChannel;liveChannel=null;channel?.close?.();
    const peer=realtimePeer;realtimePeer=null;peer?.close?.();
    voiceOutput?.disconnect();voiceOutput=null;readySessionId=null;
  }
async function releaseCapture(){
    stopLocalWakeConfirmation();
    unwatchMicrophone();microphoneMuted=false;
    clearTimeout(wakeTestTimer);wakeTestTimer=null;
    wakeReady=false;wakeBoundary=null;wakeRequest++;
    const stream=realtimeStream;realtimeStream=null;for(const track of stream?.getTracks?.()||[])track.stop();
    audioSettings=null;inputLevel=0;
    audioSource?.disconnect();audioTap?.disconnect();audioSink?.disconnect();audioDestination?.disconnect();
    for(const track of audioDestination?.stream?.getTracks?.()||[])track.stop();
    audioSource=null;audioTap=null;audioSink=null;audioDestination=null;
    const context=audioContext,outputContext=playbackContext;audioContext=null;playbackContext=null;
    let cleanupTimer;
    try{await Promise.race([Promise.all([context?.close?.(),api.wakeStop()]),new Promise((_,reject)=>{cleanupTimer=setTimeout(()=>reject(Error('Завершение аудиозахвата не подтверждено.')),7000);})]);}
    finally{clearTimeout(cleanupTimer);}
  }
  async function fullStop(){transportGeneration++;if(testFinish)await testFinish({matched:false,cancelled:true,message:'Проверка отменена.'});if(trainingFinish)await trainingFinish();localStartGeneration++;localDictationStarting=false;clearInterval(localDictationTimer);localDictationTimer=null;await localDictation.stop();failNotification();voiceArmed=false;sleeping=false;sleepReason=null;pendingWakeNotification=null;notificationInFlight=null;announcedNotificationIds.clear();clearTimeout(notificationTimer);notificationTimer=null;wakeTesting=false;wakeResuming=false;microphone.cancel();releaseLiveTransport();const cleanup=releaseCapture();render();await syncAvailability("off");await cleanup;}
async function attachAudioTap(){
    unwatchMicrophone();
    const stream=realtimeStream,track=stream.getAudioTracks()[0];
    const onMute=()=>{if(realtimeStream===stream){microphoneMuted=track.muted;render();}};
    const onEnded=()=>{
      if(realtimeStream!==stream)return;
      if(liveSessionId)void suspendVoice("Микрофон отключён. Подключите его и возобновите Live.",{captureLost:true});
      else void fullStop().then(()=>showError("Микрофон отключён. Подключите его и повторите включение."));
    };
    microphoneMuted=Boolean(track?.muted);
    for(const event of ["mute","unmute"])track?.addEventListener(event,onMute);
    track?.addEventListener("ended",onEnded);
    unwatchMicrophone=()=>{
      for(const event of ["mute","unmute"])track?.removeEventListener(event,onMute);
      track?.removeEventListener("ended",onEnded);
    };
    audioSettings=realtimeStream.getAudioTracks()[0]?.getSettings?.()||{};render();
    // Capture must keep its clock even when no speaker device is available.
    audioContext=new AudioContext({sinkId:{type:"none"}});
    await audioContext.audioWorklet.addModule("ui/advisor-audio-worklet.js");
    audioSource=audioContext.createMediaStreamSource(realtimeStream);
    audioTap=new AudioWorkletNode(audioContext,"advisor-audio-tap",{numberOfInputs:1,numberOfOutputs:1,outputChannelCount:[1]});
    audioDestination=audioContext.createMediaStreamDestination();
    audioSink=audioContext.createGain();audioSink.gain.value=0;
    const tap=audioTap;
    audioTap.port.onmessage=event=>{
      if(audioTap!==tap)return;
      if(event.data?.type==="level"){
        inputLevel=event.data.rms;
        // Use the onset threshold, rather than the stronger dictation-speech
        // threshold, so a quiet first syllable can interrupt the ready clip.
        
        render();return;
      }
      if(event.data?.type==="command-decision"){
        const command=event.data.event;
        if(event.data.accepted&&wakeReady&&command.generation===wakeBoundary?.generation&&command.mode===wakeBoundary?.mode&&command.configuredPhrase===wakeBoundary?.phrase){
          if(command.type==="pause-requested")requestVoicePause();else resumeVoiceInput(command);
        }
        return;
      }
      if(localDictation.enabled&&event.data?.type==="utterance-start")localDictation.beginUtterance(event.data.utteranceId);
      if(localDictation.enabled&&event.data?.type==="audio")localDictation.audio(event.data.data,event.data);
      if(wakeReady)api.wakeAudio(event.data);
    };
    audioSource.connect(audioTap);audioTap.connect(audioDestination);audioTap.connect(audioSink).connect(audioContext.destination);
    await audioContext.resume();
  }
function startIdleClock(){
    clearInterval(idleTimer);lastActivityAt=Date.now();liveActivity.touch();
    idleTimer=setInterval(()=>{
      if(!voiceArmed||liveStarting||liveClosing||state?.live?.state!=="active")return;
      const outputLevel=voiceOutput?.sampleLevel?.()||0;if(outputLevel>.0005)window.AdvisorTts.setInputSpeaking(true);liveActivity.sampleAudio(outputLevel);notificationDelivery.sampleAudio(outputLevel);finishObservedNotification();
      const busy=liveActivity.tick(),idleMs=(state?.settings?.liveIdleSeconds||DEFAULT_IDLE_SECONDS)*1000;pumpLiveContext();
      if(pauseRequested&&!liveActivity.jobs.size&&!liveEvents?.pendingBackend&&!inputControl){sleepReason="manual";stopVoice("sleep");}
      else if(!pauseRequested&&!inputControl&&liveActivity.canSleep(idleMs)){sleepReason="idle";stopVoice("sleep");}
      else{maybeDispatchNotification();render();}
    },250);
  }
function setLiveInput(muted){
    if(!liveSessionId||liveChannel?.readyState!=="open"||liveClosing)return;
    if(inputControl?.muted===muted||(!inputControl&&inputMuted===muted))return;
    clearTimeout(inputControlTimer);const id=crypto.randomUUID();inputControl={id,muted,sequence:++inputCommandSequence};inputCommands.set(id,inputControl);if(inputCommands.size>32)inputCommands.delete(inputCommands.keys().next().value);
    try{liveChannel.send(JSON.stringify({type:muted?"session.input_audio.mute":"session.input_audio.unmute",event_id:id}));}
    catch(error){inputControl=null;showError(`Не удалось переключить вход Live: ${error.message}`);return;}
    inputControlTimer=setTimeout(()=>{if(inputControl?.id!==id)return;inputControl=null;inputMuted=null;showError("Live не подтвердил переключение входящего звука. Поручение сохранено; повторите команду или выключите голос кнопкой.");},5000);
    render();
  }
function observeLiveControl(event){
    const command=inputCommands.get(event.client_event_id);if(!command)return;
    if(event.type==="session.input_audio.muted"||event.type==="session.input_audio.unmuted"){
      const muted=event.type==="session.input_audio.muted";if(muted!==command.muted)return;
      if(command.sequence>=inputConfirmedSequence){inputConfirmedSequence=command.sequence;inputMuted=muted;}
      if(inputControl?.id===event.client_event_id){clearTimeout(inputControlTimer);inputControlTimer=null;inputControl=null;}
      applyLiveInput();render();
    }else if(event.type==="error"){
      if(inputControl?.id!==event.client_event_id)return;
      clearTimeout(inputControlTimer);inputControlTimer=null;inputControl=null;showError(`Не удалось переключить вход Live: ${event.error?.message||"команда отклонена"}`);
    }
  }
function requestVoicePause(){
    if(!voiceArmed||sleeping||liveStarting||liveClosing||!liveSessionId)return;
    pauseRequested=true;sleeping=true;sleepReason="manual";pendingWakeNotification=null;void syncAvailability("sleep");
    failNotification();applyLiveInput();applyVoiceVolume();setLiveInput(true);
    render();
  }
function applyLiveInput(){
    // Only the outbound stream is disabled. The original capture continues to
    // feed local recognition while paused or waiting for an unmute ACK.
    const enabled=!pauseRequested&&!sleeping&&inputMuted===false&&!inputControl;
    for(const track of audioDestination?.stream?.getAudioTracks?.()||[])track.enabled=enabled;
  }
function resumePausedVoice(){
    if(!voiceArmed||liveStarting||liveClosing)return;
    if(sleeping&&liveSessionId){sleeping=false;pauseRequested=false;sleepReason=null;setLiveInput(false);applyLiveInput();void syncAvailability('active');render();return;}
    if(sleeping){sleeping=false;sleepReason=null;wakeResuming=true;void startVoice();return;}
    if(!pauseRequested&&!inputMuted&&!inputControl)return;
    pauseRequested=false;sleepReason=null;liveActivity.touch();setLiveInput(false);applyLiveInput();applyVoiceVolume();render();maybeDispatchNotification();
  }
function resumeVoiceInput(event){
    if(!voiceArmed||!wakeReady||!state?.settings?.wakePhrase||liveStarting||liveClosing||event?.configuredPhrase!==state?.settings?.wakePhrase)return;
    resumePausedVoice();
  }
function signalReady(){
    wakeResuming=false;
    if(liveReadyConfirmation==="chime"){const context=ensurePlaybackContext();void context.resume().catch(error=>showError(error.message));window.AdvisorAudioOutput.playAdvisorReadyChime(context,voiceVolume);}
  }
function waitForNotification(eventId){
    clearTimeout(notificationTimer);notificationTimer=setTimeout(()=>{
      notificationTimer=null;if(notificationInFlight?.eventId!==eventId)return;
      // A delegated tool may legitimately take longer than the delivery timeout.
      if(liveActivity.busy()){waitForNotification(eventId);return;}
      failNotification();showError("Окончание озвучки не подтверждено. Уведомление осталось в событиях; повтор доступен вручную.");
    },45000);
  }
function failNotification(){
    const pending=notificationInFlight;notificationInFlight=null;notificationDelivery.reset();clearTimeout(notificationTimer);notificationTimer=null;
    if(pending)void api.finishLiveNotification({sourceId:pending.sourceId,attemptId:pending.eventId,outcome:"uncertain"}).catch(error=>showError(`Не удалось сохранить исход озвучки: ${error.message}`));
  }
function finishObservedNotification(){
    if(!notificationInFlight)return;if(notificationInFlight.interrupted){failNotification();return;}
    if(!notificationDelivery.complete({backendBusy:liveActivity.jobs.size>0}))return;
    const pending=notificationInFlight;notificationInFlight=null;notificationDelivery.reset();clearTimeout(notificationTimer);notificationTimer=null;
    void api.finishLiveNotification({sourceId:pending.sourceId,attemptId:pending.eventId,outcome:"observed-quiet-tail"}).catch(error=>showError(`Не удалось сохранить окончание озвучки: ${error.message}`));
  }
function applyVoiceVolume(){voiceOutput?.setVolume(voiceVolume);}
function attachVoiceOutput(stream){
    voiceOutput?.disconnect();
    const output=window.AdvisorAudioOutput.connectAdvisorRemoteOutput(ensurePlaybackContext(),stream,voiceVolume,{monitorContext:audioContext});voiceOutput=output;
    void output.ready.catch(error=>{if(voiceOutput!==output)return;showError(`Не удалось воспроизвести голос Live: ${error.message}`);sleepReason||="error";stopVoice("sleep");});
  }
async function enterSleep(){
    if(!voiceArmed)return;
    await syncAvailability("sleep");
    sleeping=true;sleepReason||="idle";streamText="";render();
    // Verification is a recognition diagnostic, not permission to stay enabled.
    // Missing/unavailable local wake must never turn a pause into a manual stop.
    if(!state?.settings?.wakePhrase||!realtimeStream){wakeReady=false;wakeBoundary=null;wakeRequest++;await api.wakeStop().catch(()=>{});render();return;}
    try{await configureWake(wakeConfig("wake"),!wakeReady);if(voiceArmed)render();}
    catch(error){if(!voiceArmed)return;wakeReady=false;wakeBoundary=null;showError(`На паузе. Локальное ожидание недоступно: ${error.message}. Возобновить Live можно кнопкой.`);}
  }
async function suspendVoice(message,{captureLost=false}={}){
    releaseLiveTransport();
    if(captureLost)await releaseCapture();
    if(!voiceArmed)return;
    sleepReason||="error";await enterSleep();if(voiceArmed)showError(message,{origin:"live-connection"});
  }
async function onLiveEvent(event,sessionId=liveSessionId){
    if(!sessionId||sessionId!==liveSessionId)return;
    liveContext.observe(event);
    
    if(event.type==="session.closed"){
      await api.liveEvent({sessionId,event});
      const shouldSleep=voiceArmed,closedRequest=modeCloseRequest?.sessionId===sessionId?modeCloseRequest:null;if(closedRequest)modeCloseRequest=null;
      releaseLiveTransport();streamText="";
      if(shouldSleep)await enterSleep();else await fullStop();
      render();closedRequest?.resolve();return;
    }
    const outgoing=await api.liveEvent({sessionId,event});
    if(sessionId!==liveSessionId)return;
    liveActivity.outgoing(outgoing,event);
    for(const command of outgoing||[])if(liveChannel?.readyState==="open")liveChannel.send(JSON.stringify(command));
    if(event.type==="session.started"&&readySessionId!==sessionId){readySessionId=sessionId;streamText="";if(errorOrigin==="live-connection"){errorText="";errorOrigin=null;}startIdleClock();signalReady();pendingWakeNotification=null;render();}
    notificationDelivery.observe(event,{continuation:(outgoing||[]).some(command=>command.type==="response.create")});
    if(notificationInFlight?.interrupted)failNotification();
    if(event.type==="session.input_transcript.delta"||event.type==="session.output_transcript.delta")lastActivityAt=Date.now();
    if(event.type==="error")showError(`OpenAI Live: ${event.error?.message||"ошибка сеанса"}`);
    if(event.type==="response.event"&&["response.failed","response.incomplete"].includes(event.event?.type))showError(`Запрос ассистента не завершён: ${event.event?.response?.error?.message||event.event?.response?.incomplete_details?.reason||"ошибка backend"}`);
  }
async function startVoice(){
    if(state?.settings?.conversationMode==="codex-wake")return startLocalDictation();
    if(liveStarting||liveSessionId)return;const startRevision=commandRevision,startTransport=transportGeneration;const assertStart=()=>{if(startRevision!==commandRevision||startTransport!==transportGeneration)throw Object.assign(Error("Голосовая команда отменена."),{code:"MICROPHONE_CANCELLED"});};
    voiceArmed=true;sleeping=false;sleepReason=null;liveStarting=true;closePurpose="user";liveActivity.reset();pauseRequested=false;inputMuted=false;
    streamText="Подключаю OpenAI Live…";render();
    try{
      if(!realtimeStream){
        realtimeStream=await requestMicrophone();
        const capture=realtimeStream;
        for(const track of capture.getAudioTracks())track.addEventListener("ended",()=>{if(realtimeStream!==capture)return;if(wakeTesting){void fullStop().then(()=>showError("Микрофон отключился."));}else if(voiceArmed){void api.abandonLive({reason:"microphone_lost"}).catch(()=>{});void suspendVoice("Микрофон отключился. Ассистент на паузе; подключите микрофон и возобновите Live кнопкой.",{captureLost:true});}});
        await attachAudioTap();if(typeof assertStart!=="undefined")assertStart();
      }
      if(wakeReady){await configureWake(wakeConfig("activity"));assertStart();}
      else{
        try{await configureWake(wakeConfig("activity"),true);if(typeof assertStart!=="undefined")assertStart();}
        catch(error){wakeReady=false;showError(`Локальное ожидание пока недоступно: ${error.message}`);}
      }
      const peer=new RTCPeerConnection();realtimePeer=peer;peer.addTransceiver("audio",{direction:"sendrecv"});
      audioTap.port.postMessage({type:"gate",enabled:Boolean(wakeReady&&state?.settings?.pausePhrase)});
      applyLiveInput();for(const track of audioDestination.stream.getAudioTracks())peer.addTrack(track,audioDestination.stream);
      liveChannel=peer.createDataChannel("oai-events");
      const events=new window.AdvisorLiveEvents({handle:onLiveEvent,onError:(error,event,sessionId)=>{if(sessionId!==liveSessionId)return;if(event.type==="response.event")liveActivity.failed(event);showError(`Ошибка обработки Live: ${error.message}`);}});liveEvents=events;
      liveChannel.addEventListener("message",({data})=>{if(realtimePeer!==peer)return;try{const event=JSON.parse(data),sessionId=liveSessionId;observeLiveControl(event);liveActivity.observe(event);void events.dispatch(event,sessionId);}catch(_){}});
      liveChannel.addEventListener("close",()=>{if(realtimePeer===peer&&liveSessionId&&!liveClosing){void api.abandonLive({reason:"connection_lost"}).catch(()=>{});void suspendVoice("Live-соединение прервалось. Ассистент остаётся на паузе.");}});
      peer.ontrack=event=>{if(realtimePeer!==peer)return;try{attachVoiceOutput(event.streams[0]||new MediaStream([event.track]));}catch(error){showError(`Не удалось подключить звук Live: ${error.message}`);sleepReason||="error";stopVoice("sleep");}};
      const offer=await peer.createOffer();await peer.setLocalDescription(offer);if(typeof assertStart!=="undefined")assertStart();await waitIce(peer);if(typeof assertStart!=="undefined")assertStart();
      const result=await api.startLive({offerSdp:peer.localDescription.sdp,notificationWake:Boolean(pendingWakeNotification)});assertStart();liveSessionId=result.sessionId;liveReadyConfirmation=result.readyConfirmation||"chime";liveContext.begin(result.contextToken);
      await peer.setRemoteDescription({type:"answer",sdp:result.answerSdp});liveStarting=false;streamText="";await syncAvailability("active");render();
    }catch(error){if(error.code==="MICROPHONE_CANCELLED")return;if(liveSessionId)void api.abandonLive({reason:"startup_failed"}).catch(()=>{});await suspendVoice(`OpenAI Live недоступен: ${error.message}. Ассистент на паузе; повторите подключение кнопкой.`);}
  }
function stopVoice(purpose="user"){
    if(liveClosing)return;
    closePurpose=purpose;if(purpose==="user"){voiceArmed=false;void syncAvailability("off");}
    if(sleeping&&!modeCloseRequest){if(purpose==="user")void fullStop();return;}
    liveClosing=true;
    if(!liveChannel||liveChannel.readyState!=="open"){
      void api.abandonLive({reason:purpose}).catch(()=>{});
      if(voiceArmed)void suspendVoice("Live-канал недоступен. Ассистент остаётся на паузе.");else void fullStop();return;
    }
    liveChannel.send(JSON.stringify({type:"session.close",event_id:crypto.randomUUID()}));
    streamText="Завершаю Live-разговор…";render();
    liveCloseTimer=setTimeout(()=>{const changingMode=Boolean(modeCloseRequest);void api.abandonLive({reason:"finalization_timeout"}).catch(()=>{});if(voiceArmed)void suspendVoice("Live завершён без подтверждения итогового времени сеанса. Ассистент остаётся на паузе.");else void fullStop().then(()=>{if(!changingMode)showError("Live завершён без подтверждения итогового времени сеанса.");});},15000);
  }
async function startLocalDictation(){
    if(localDictation.enabled||localDictationStarting)return;
    localDictationStarting=true;const generation=++localStartGeneration,epoch=state.conversationEpoch,account=state.accountGeneration;
    const current=()=>{if(generation!==localStartGeneration||state.settings.conversationMode!=="codex-wake"||state.conversationEpoch!==epoch||state.accountGeneration!==account)throw Object.assign(Error("Подключение локального обращения отменено."),{code:"LOCAL_DICTATION_CANCELLED"});};render();
    try{
      if(!localWakeAddress(state.settings).phrase)throw Error("Сначала задайте фразу обращения в настройках Ассистента.");
      await voiceRecorder?.cancel();current();
      const acquired=await requestMicrophone();try{current();}catch(error){for(const track of acquired.getTracks())track.stop();throw error;}realtimeStream=acquired;await attachAudioTap();if(typeof assertStart!=="undefined")assertStart();current();
      await configureWake(wakeConfig("dictation"),true);current();voiceArmed=true;
      localDictation.shortSilenceMs=(state.settings.localSegmentSilenceSeconds||2)*1000;localDictation.longSilenceMs=(state.settings.localListenSilenceSeconds||60)*1000;
      const address=localWakeAddress(state.settings);
      localDictation.start(address.phrase,address.engine);localDictationTimer=setInterval(()=>localDictation.tick(),250);render();
      if(!state.settings.localWakeEnabled||!state.settings.codexEnabled)await updateBehavior({codexEnabled:true,localWakeEnabled:true});
      await syncAvailability("sleep");
      void api.resumeWakeQueue().catch(error=>showError(error.message));
    }catch(error){const cancelled=generation!==localStartGeneration||["LOCAL_DICTATION_CANCELLED","MICROPHONE_CANCELLED"].includes(error.code);if(generation===localStartGeneration){await fullStop();if(!cancelled)showError(error.message);}}
    finally{if(generation===localStartGeneration)localDictationStarting=false;render();}
  }
function stopLocalWakeConfirmation(){
    const playing=localWakeConfirmation;localWakeConfirmation=null;
    if(playing){try{playing.source.stop();}catch(_){}playing.output.disconnect();}
  }
function playLocalWakeConfirmation(){
    const choice=state.settings.liveReadyConfirmation;if(state.settings.dnd||choice==='none'||voiceVolume===0)return;
    const generation=localStartGeneration,current=()=>generation===localStartGeneration&&localDictation.active&&!state.settings.dnd;
    if(choice==='speech')void window.AdvisorTts.play({cue:'listening'},{volume:voiceVolume,isCurrent:current}).catch(showError);
    else window.AdvisorAudioOutput.playAdvisorReadyChime(ensurePlaybackContext(),voiceVolume);
  }
async function closeForModeChange(){
    if(liveStarting||liveClosing||wakeTesting)throw new Error("Дождитесь окончания подключения или закрытия Live перед переходом.");
    if(liveActivity.jobs.size||liveEvents?.pendingBackend)throw new Error("Дождитесь завершения текущего инструмента Live перед переходом.");
    if(!liveSessionId){if(voiceArmed||sleeping)await fullStop();return;}
    const confirmation=new Promise((resolve,reject)=>{modeCloseRequest={sessionId:liveSessionId,resolve,reject};});
    stopVoice("user");await confirmation;
  }
function onWake(event){
    if(wakeTesting&&wakeBoundary&&event.generation===wakeBoundary.generation){
      if(event.type==='test-match'||event.mode==='dictation'&&event.type==='detected')void testFinish?.({matched:true,message:'Фраза распознана. Можно сохранить настройки.'});
      else if(event.type==='stopped')void testFinish?.({matched:false,message:event.message||'Детектор остановился.'});
      return;
    }
    if(localDictation.enabled){
      if(event.generation===wakeBoundary?.generation&&event.mode===wakeBoundary?.mode&&
        event.configuredPhrase===wakeBoundary?.phrase&&event.type==="detected"&&localDictation.wake(event))
        playLocalWakeConfirmation();
      if(event.type==="stopped"&&event.generation===wakeBoundary?.generation)void fullStop().then(()=>showError("Локальный детектор остановился. Режим обращения выключен."));
      return;
    }

    if(!wakeReady||!wakeBoundary||event.generation!==wakeBoundary.generation||event.mode!==wakeBoundary.mode||event.configuredPhrase!==wakeBoundary.phrase)return;
    if(event.type==="activity"&&voiceArmed&&!sleeping){lastActivityAt=Date.now();if(!pauseRequested&&!inputMuted)liveActivity.touch();}
    if(event.type==="gate-pass"||event.type==="gate-suppress"&&event.utteranceId===undefined)audioTap?.port.postMessage({type:"decision",utteranceId:event.utteranceId,value:event.type==="gate-pass"?"pass":"suppress"});
    if(["pause-requested","resume-requested","detected"].includes(event.type)){
      if(event.utteranceId!==undefined)audioTap?.port.postMessage({type:"command",event});
      else if(event.type==="pause-requested")requestVoicePause();else resumeVoiceInput(event);
    }
    if(event.type==="stopped"&&voiceArmed&&!liveClosing){wakeReady=false;wakeBoundary=null;audioTap?.port.postMessage({type:"gate",enabled:false});wakeFeedback="Локальный распознаватель остановился; автопробуждение недоступно.";showError(sleeping?"Ассистент на паузе. Локальное распознавание остановилось; возобновить Live можно кнопкой.":"Локальное распознавание остановилось. Голосовая пауза временно недоступна; выключить Live можно кнопкой.");}
  }
 const spoken=new Set();
 function deliverSpeech(event){
  const current=()=>state&&state.availability!=='off'&&state.accountGeneration===event.accountGeneration&&state.conversationEpoch===event.conversationEpoch&&!state.settings.dnd&&state.settings.liveVolumePercent!==0&&(!liveSessionId||Boolean(event.notificationId));
  const key=JSON.stringify([event.accountGeneration,event.conversationEpoch,event.notificationId||event.turnId]);if(!current()||spoken.has(key))return;spoken.add(key);while(spoken.size>256)spoken.delete(spoken.values().next().value);
  const cue=event.notificationId?({completed:'completed',question:'question',error:'attention','analysis-result':'answer'}[event.notificationType]):null;
  void window.AdvisorTts.play({text:event.text,cuePrefix:cue,kind:event.notificationId?'notification':'response',notificationId:event.notificationId,notificationType:event.notificationType},{key,volume:voiceVolume,isCurrent:current}).then(result=>{if(result?.played&&event.notificationId)return api.finishSpokenNotification({sourceId:event.notificationId,conversationEpoch:event.conversationEpoch,accountGeneration:event.accountGeneration});}).catch(showError);
 }
 async function suspendCapture(){transportGeneration++;localStartGeneration++;microphone.cancel();clearInterval(localDictationTimer);localDictationTimer=null;await localDictation.stop();voiceArmed=false;releaseLiveTransport();await releaseCapture();render();}
 async function runWakeTest(settings){
  if(testFinish)throw Error('Проверка уже запущена.');
  const captureRevision=commandRevision;wakeTesting=true;wakeFeedback='Подключаю детектор…';render();
  return new Promise((resolve,reject)=>{
   const deadline=Date.now()+85000;let timer=setTimeout(()=>void finish({matched:false,message:'Проверка не завершилась за отведённое время.'}),85000),finished=false;
   const finish=async result=>{if(finished)return;finished=true;clearTimeout(timer);testFinish=null;wakeTesting=false;wakeFeedback=result.message;try{await suspendCapture();resolve(result);}catch(error){reject(error);}};testFinish=finish;
   void(async()=>{try{
    realtimeStream=await requestMicrophone();if(finished||captureRevision!==commandRevision){for(const t of realtimeStream.getTracks())t.stop();return;}
    await attachAudioTap();if(finished||captureRevision!==commandRevision)return;
    const address=localWakeAddress(settings);await configureWake({mode:settings.conversationMode==='codex-wake'?'dictation':'test',...address,verification:true},true);
    if(finished||captureRevision!==commandRevision)return;wakeFeedback='Скажите обращение в течение 12 секунд…';render();clearTimeout(timer);timer=setTimeout(()=>void finish({matched:false,message:'Фраза не распознана. Попробуйте произнести её ещё раз.'}),Math.max(1,Math.min(12000,deadline-Date.now())));
   }catch(error){await finish({matched:false,message:String(error.message||error)});}})();
  });
 }
 async function recordTraining({limit=5}={}){
  if(trainingRecorder||testFinish)throw Error('Микрофон уже занят проверкой.');
  if(!Number.isInteger(limit)||limit<1||limit>5)throw Error('Нужно от одного до пяти повторов.');
  return new Promise((resolve,reject)=>{
   const samples=[];let finished=false,timer;
   const segmenter=new window.WakeSampleSegmenter({limit,onSample:audio=>{samples.push(window.VoiceAudio.encodePcm16Wav([audio]));if(samples.length===limit)void finish();},onReject:message=>{wakeFeedback=message;render();}});
   const recorder=new window.VoiceAudio.WavRecorder({maxDurationSeconds:45,onAudioChunk:chunk=>segmenter.push(chunk),onLimit:()=>void finish()});trainingRecorder=recorder;
   const finish=async failure=>{if(finished)return;finished=true;clearTimeout(timer);trainingFinish=null;trainingRecorder=null;segmenter.stop();try{await recorder.cancel();if(failure)reject(failure);else resolve({samples});}catch(error){reject(error);}};trainingFinish=()=>finish();
   timer=setTimeout(()=>void finish(),45000);void recorder.start().catch(error=>void finish(error));
  });
 }
 async function execute(action,payload){
  if(action==='off'){captureCleanup=fullStop().then(async()=>{await window.AdvisorTts.stop();window.AdvisorAudioArbiter.stop();});await captureCleanup;return {stopped:true,capture:false};}
  if(action==='on'||action==='resume'){const revision=commandRevision;await captureCleanup;if(revision!==commandRevision)throw Object.assign(Error('Подключение заменено новой командой.'),{code:'MICROPHONE_CANCELLED'});if(state.settings.conversationMode==='codex-wake'){if(localDictation.enabled){localDictation.wake();render();}else await startLocalDictation();}else await startVoice();return {started:true};}
  if(action==='sleep'){if(localDictation.enabled){localDictation.flush();localDictation.active=false;localDictation.ring=[];localDictation.ringSamples=0;localDictation.report();}else if(liveSessionId){sleeping=true;pauseRequested=true;setLiveInput(true);applyLiveInput();await syncAvailability('sleep');render();}return {sleep:true};}
  if(action==='lease'){await window.AdvisorTts.stop();window.AdvisorAudioArbiter.stop();await suspendCapture();return {capture:false};}
  if(action==='test')return runWakeTest(payload.settings||{});
  if(action==='cancel-test'){await testFinish?.({matched:false,cancelled:true,message:'Проверка отменена.'});return {cancelled:true};}
  if(action==='record-training')return recordTraining(payload);
  if(action==='stop-training'){await trainingFinish?.();return {stopped:true};}
  if(action==='end-lease'){if(payload.restore!=='off'&&state.settings.conversationMode!=='codex'){await startVoice();if(payload.restore==='sleep')await execute('sleep',{});}render();return {released:true};}
  if(action==='apply'){if(voiceArmed){await suspendCapture();await startVoice();}voiceVolume=state.settings.liveVolumePercent??100;applyVoiceVolume();return {applied:true};}
  if(action==='preview')return window.AdvisorTts.play(payload.request,{volume:payload.volume??voiceVolume,isCurrent:()=>true});
  if(action==='cancel-preview')return window.AdvisorTts.cancelPreview();
  if(action==='stop-preview')return window.AdvisorTts.stop();
  if(action==='volume'){voiceVolume=Math.max(0,Math.min(200,Number(payload.volume)||0));applyVoiceVolume();return {volume:voiceVolume};}
  if(action==='retry')return localDictation.retry();
  throw Error('Команда аудиослужбы ещё не подключена: '+action);
 }
 host.subscribe(message=>{
  if(message.type==='state'){
   const previous=state;state=message.state;voiceVolume=state.settings.liveVolumePercent??100;
   if(previous&&(previous.accountGeneration!==state.accountGeneration||previous.conversationEpoch!==state.conversationEpoch)){void fullStop();void window.AdvisorTts.stop();}
   else if(previous&&(state.settings.dnd&&!previous.settings.dnd||state.settings.liveVolumePercent===0&&previous.settings.liveVolumePercent!==0))void window.AdvisorTts.stop();
   liveContext.update(state.liveContext);applyVoiceVolume();pumpLiveContext();render();
  }else if(message.type==='cue-locale')window.AdvisorTts.setCueLocale(message.locale);
  else if(message.type==='address')roleChat.projectId=message.projectId||null;
  else if(message.type==='wake')onWake(message.event);
  else if(message.type==='reply')deliverSpeech(message.event);
  else if(message.type==='command'){
   commandRevision=Math.max(commandRevision,message.revision);
   if(message.revision!==commandRevision){void host.ack({id:message.id,revision:message.revision,error:{code:'ADVISOR_VOICE_STALE',message:'Команда отменена.'}});return;}
   void execute(message.action,message.payload||{}).then(async value=>{clearTimeout(reportTimer);reportTimer=null;await renderNow();return host.ack({id:message.id,revision:message.revision,value:value??null});},async error=>{clearTimeout(reportTimer);reportTimer=null;await renderNow();return host.ack({id:message.id,revision:message.revision,error:{code:error.code,message:error.message}});});
  }
 });
})();
