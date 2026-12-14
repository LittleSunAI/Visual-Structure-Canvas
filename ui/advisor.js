"use strict";

(()=>{
  const api=window.desktopAPI?.advisor;if(!api)return;
  window.AdvisorTts={play:(request,options={})=>api.voiceCommand({action:'preview',request,volume:options.volume}),stop:()=>api.voiceCommand({action:'stop-preview'}),setInputSpeaking(){}};
  const byId=id=>document.getElementById(id),cabinet=byId("advisorCabinet"),content=byId("advisorContent"),input=byId("advisorInput"),voiceSettings=byId("advisorVoiceSettings"),voiceSettingsButton=byId("advisorVoiceSettingsOpen");
  const chatState=new window.AdvisorChatState();
  const messageQueueBox=byId("advisorMessageQueue");
  
  const liveActivity=new window.AdvisorLiveActivity();
  const liveContext=new window.AdvisorLiveContext();
  byId("advisorRoleBar").prepend(byId("advisorNewConversation"));
  window.attachAdvisorHelp(cabinet);
  const notificationDelivery=new window.AdvisorNotificationDelivery();
  let playbackContext=null;
  const ensurePlaybackContext=()=>playbackContext||(playbackContext=new AudioContext());
  let pauseRequested=false,inputMuted=false,inputControl=null,inputControlTimer=null,inputCommandSequence=0,inputConfirmedSequence=0,inputCommands=new Map(),audioSettings=null,inputLevel=0;
  let manualSubmitting=false;let state=null,activeTab="chat",renderedTab=null,chatNodes=new Map(),streamText="",errorText="",seenStateError="",previousFocus=null,realtimePeer=null,realtimeStream=null,liveChannel=null,liveSessionId=null,liveCloseTimer=null,liveStarting=false,liveClosing=false,liveEvents=null,settingsSave=Promise.resolve(),readySessionId=null,liveReadyConfirmation="chime",voiceVolume=100,voiceOutput=null;
  let voiceArmed=false,sleeping=false,sleepReason=null,wakeReady=false,wakeTesting=false,wakeTestTimer=null,wakeFeedback="",wakeResuming=false,audioContext=null,audioSource=null,audioTap=null,audioSink=null,audioDestination=null,idleTimer=null,lastActivityAt=0,closePurpose="user",pendingWakeNotification=null,notificationInFlight=null,notificationTimer=null,announcedNotificationIds=new Set();
  const DEFAULT_IDLE_SECONDS=45,DEFAULT_NOTIFICATIONS={speak:{question:true,error:true,completed:true,started:false,stage:false,progress:false,"analysis-result":true},detail:"important",wakePriority:"high",errorAnalysis:"ask"};
  let wakeBoundary=null,wakeRequest=0;
  let localDictationTimer=null,localDictationState={enabled:false},localDictationStarting=false,localStartGeneration=0,localWakeConfirmation=null;
  const localWakeAddress=settings=>settings?.conversationMode==="codex-wake"&&settings.localWakeEngine==="openwakeword"?{engine:"openwakeword",modelId:settings.localWakeModelId||"hey_jarvis",phrase:settings.localWakeModelPhrase||"hey jarvis"}:{engine:"vosk",phrase:settings?.wakePhrase||""};
  const localDictation={enabled:false,setAddressPhrase(){},retry(){return api.voiceCommand({action:'retry'});}};
  const localRetry=document.createElement("button");localRetry.type="button";localRetry.textContent="Повторить распознавание";window.CanvasAdvisorLocale?.caption(localRetry,"advisor.retryRecognition");localRetry.hidden=true;byId("advisorRoleBar").append(localRetry);localRetry.addEventListener("click",()=>localDictation.retry());


  async function configureWake(config,start=false){return api.voiceCommand({action:'apply'});}
  let voiceSettingsDraft=null,voiceSettingsSaving=false,analystModels=[],wakeModels=[];
  const loadWakeModels=async()=>{wakeModels=await api.listWakeModels();return wakeModels;};
  const wakeTraining=new window.WakeTrainingDialog({
    api,voiceApi:window.desktopAPI.voice,stopVoice:()=>api.voiceCommand({action:"begin-lease",kind:"training"}),
    onModel:model=>{
      if(voiceSettingsDraft){
        voiceSettingsDraft.localWakeModelId=model.id;
        voiceSettingsDraft.localWakeModelPhrase=model.phrase;
        voiceSettingsDraft.localWakeEngine="openwakeword";
        wakeFeedback={key:"voice.wakeTraining.readyToTest",text:"Модель обучена. Нажмите «Проверить распознавание», затем произнесите обращение."};
      }
      void loadWakeModels().then(render).catch(error=>{wakeFeedback=error.message;render();});
    }
  });
  let modeSwitching=false,modeCloseRequest=null;
  const roleChat=new window.AdvisorRoleChat({api,content,input,onError:message=>showError(message),onChange:()=>{render();saveChatPreference();}});
  const materialSelection=document.createElement("div");materialSelection.className="advisor-material-selection";materialSelection.id="advisorMaterialSelection";materialSelection.hidden=true;byId("advisorComposer").before(materialSelection);
  const usageBadge=document.createElement("span");
  usageBadge.className="advisor-usage-badge";
  usageBadge.setAttribute("role","status");
  const recordEditor=new window.AdvisorRecordEditor({root:cabinet,api,getState:()=>state,onSaved:refresh});
  const questionList=new window.AdvisorQuestionList({api,getState:()=>state,editor:recordEditor,onSaved:refresh,onError:showError});
  const voiceRecorder=window.VoiceRecorder?.attach({button:byId("advisorVoiceRecord"),cancelButton:byId("advisorVoiceCancel"),retryButton:byId("advisorVoiceRetry"),input,status:byId("advisorVoiceStatus")});
  roleChat.beforeAddressChange=()=>voiceRecorder?.cancel();
  let errorCaption=null;
  function setChatError(message,key=null){
    errorText=String(message);
    errorCaption=key;
  }
  function showError(message,{key=null}={}){
    setChatError(message,key);streamText="";activeTab="chat";render();
  }
  const readableError=message=>String(message).replace(/^Error invoking remote method '[^']+': [\w.]+:\s*/u,"");
  const settingsError=error=>error.code==="STALE_REVISION"?"Настройки изменились. Закройте и снова откройте настройки; свежие значения не перезаписаны.":readableError(error.message||error);
  function queueSetting(action){const next=settingsSave.catch(()=>{}).then(action);settingsSave=next;void next.catch(error=>{showError(`Настройка не сохранена: ${settingsError(error)}`);void refresh();});return next;}
  const time=value=>{try{return window.CanvasI18n.formatDate(new Date(value),{dateStyle:"short",timeStyle:"short"});}catch(_){return "";}};
  const node=(tag,className,text)=>{const value=document.createElement(tag);if(className)value.className=className;if(text!==undefined)value.textContent=String(text);return value;};
  window.openCanvasAssistant=async({conversationEpoch=null}={})=>{const next=await api.getState();acceptState(next);if(conversationEpoch!==null&&state?.conversationEpoch!==conversationEpoch)throw Object.assign(Error('Материалы приняты прежним разговором Ассистента. Новый разговор не подменяет получателя; прежняя очередь сохранена.'),{code:'ADVISOR_TRANSFER_ADDRESS_CHANGED'});await restoreChatPreference();roleChat.switch('advisor');await open('chat',{restore:false});saveChatPreference();return {opened:true};};
  let initiallyPresentedChatGeneration=null;
  async function open(tab=null,{restore=true}={}){if(restore)await restoreChatPreference();previousFocus=document.activeElement;if(tab)activeTab=tab;const firstChatOpen=activeTab==='chat'&&initiallyPresentedChatGeneration!==state?.accountGeneration;render();cabinet.hidden=false;if(firstChatOpen){content.scrollTop=content.scrollHeight;initiallyPresentedChatGeneration=state?.accountGeneration;}requestAnimationFrame(()=>input?.focus());}
  const ttsApi=window.desktopAPI.voice;
  const ttsStatus=byId("advisorTtsStatus");let ttsStatusLocale=null,wakeStatusLocale=null,contextStatusLocale=null,focusLocale=null,focusTitleLocale=null;
  function setTtsStatus(text,key=null,args={},detail=""){
    ttsStatusLocale?.();ttsStatusLocale=null;
    ttsStatus.textContent=text;
    ttsStatus.title=detail;
    ttsStatus.dataset.tone=detail?"error":"";
    if(key)ttsStatusLocale=window.CanvasAdvisorLocale?.bind(ttsStatus,key,{args});
  }
  let ttsDraftRevision=0;let ttsDraftLoaded=false,ttsDraftChanged=false,ttsDraftSerial=0;
  let ttsAvailable={},ttsInstalling=false;
  function selectVoicePage(name){
    for(const button of voiceSettings.querySelectorAll("[data-advisor-voice-tab]"))
      button.setAttribute("aria-pressed",String(button.dataset.advisorVoiceTab===name));
    for(const page of voiceSettings.querySelectorAll("[data-advisor-voice-page]"))
      page.hidden=page.dataset.advisorVoicePage!==name;
    voiceSettings.querySelector(".advisor-voice-settings-body").scrollTop=0;
  }
  function readTtsControls(){
    return {
      ttsEnabled:byId("voiceTtsEnabled").checked,
      speakResponses:byId("voiceTtsResponses").checked,
      ttsProvider:byId("voiceTtsProvider").value,
      ttsSpeaker:byId("voiceTtsSpeaker").value.trim()||"xenia",ttsPiperModelId:byId("voiceTtsPiperModel").value
    };
  }
  function renderTtsAvailability(){
    const provider=byId("voiceTtsProvider").value;
    byId("voiceTtsSpeaker").closest("label").hidden=provider!=="silero";byId("voiceTtsPiperModel").closest("label").hidden=provider!=="piper";
    byId("voiceTtsTest").disabled=!ttsAvailable[provider]||ttsInstalling;
    byId("voiceTtsInstall").hidden=Boolean(ttsAvailable.piper&&ttsAvailable.silero)||ttsInstalling;
    byId("voiceTtsCancelInstall").hidden=!ttsInstalling;
    setTtsStatus(ttsInstalling?"Устанавливаю голосовой комплект…":ttsAvailable[provider]?"Голосовой комплект установлен.":"Выберите папку проверенного комплекта Piper и Silero. Нужно около 1 ГБ.",ttsInstalling?"advisor.tts.installing":ttsAvailable[provider]?"advisor.tts.installed":"advisor.tts.selectFolder");
  }
  function loadTtsDraft(){
    const serial=++ttsDraftSerial;
    ttsDraftLoaded=ttsDraftChanged=false;
    setTtsStatus("Загрузка настроек…","advisor.tts.loading");
    const controls=voiceSettings.querySelector(".advisor-voice-tts-controls");
    controls.inert=true;
    void ttsApi.getState().then(({settings,revision,ttsAvailable:available,ttsInstalling:installing})=>{
      if(serial!==ttsDraftSerial)return;
      ttsDraftRevision=revision??0;
      byId("voiceTtsEnabled").checked=settings.ttsEnabled;
      byId("voiceTtsResponses").checked=settings.speakResponses;
      byId("voiceTtsProvider").value=settings.ttsProvider;
      byId("voiceTtsSpeaker").value=settings.ttsSpeaker;byId("voiceTtsPiperModel").value=settings.ttsPiperModelId||"ru_RU-denis-medium";
      ttsAvailable=available;
      ttsInstalling=installing;
      renderTtsAvailability();
      ttsDraftLoaded=true;
      controls.inert=false;
    }).catch(()=>{if(serial===ttsDraftSerial)setTtsStatus("Настройки озвучки недоступны.","advisor.tts.unavailable");});
  }
  voiceSettings.addEventListener("click",event=>{
    const tab=event.target.closest("[data-advisor-voice-tab]");
    if(tab)selectVoicePage(tab.dataset.advisorVoiceTab);
  });
  voiceSettings.querySelector(".advisor-voice-tts-controls").addEventListener("input",()=>{if(ttsDraftLoaded)ttsDraftChanged=true;});
  byId("voiceTtsTest").addEventListener("click",async()=>{
    const {ttsProvider,ttsSpeaker,ttsPiperModelId}=readTtsControls();
    const serial=ttsDraftSerial;
    const current=()=>voiceSettings.open&&serial===ttsDraftSerial;
    setTtsStatus("Готовлю образец…","advisor.tts.preparing");
    try{
      const result=await window.AdvisorTts.play({sample:true,provider:ttsProvider,speaker:ttsSpeaker,modelId:ttsPiperModelId},{volume:voiceVolume,isCurrent:current});
      if(!current())return;
      setTtsStatus(result?.played?`Образец проигран · подготовка ${((result.synthesisMs||0)/1000).toFixed(1)} с`:"Образец отменён.",result?.played?"advisor.tts.played":"advisor.tts.cancelled",()=>({seconds:window.CanvasI18n?.getState().applied?.locale==="ru"?((result.synthesisMs||0)/1000).toFixed(1):window.CanvasI18n.formatNumber((result.synthesisMs||0)/1000,{minimumFractionDigits:1,maximumFractionDigits:1})}));
    }catch(error){if(current())setTtsStatus("Не удалось воспроизвести образец голоса.","advisor.tts.sampleFailed",{},settingsError(error));}
  });
  byId("voiceTtsStop").addEventListener("click",()=>void window.AdvisorTts.stop());
  byId("voiceTtsProvider").addEventListener("change",renderTtsAvailability);
  byId("voiceTtsInstall").addEventListener("click",async()=>{
    if(ttsInstalling)return;
    ttsInstalling=true;
    renderTtsAvailability();
    let failure=null;
    try{ttsAvailable=(await ttsApi.installTts()).ttsAvailable;}
    catch(error){failure=error;}
    finally{
      ttsInstalling=false;
      renderTtsAvailability();
      if(failure){
        if(failure.name==="AbortError"||/abort/i.test(failure.message))setTtsStatus("Установка отменена.","advisor.tts.installCancelled");
        else setTtsStatus("Не удалось установить комплект озвучки.","advisor.tts.installFailed",{},settingsError(failure));
      }
    }
  });
  byId("voiceTtsCancelInstall").addEventListener("click",()=>void ttsApi.cancelTtsInstallation());
  ttsApi.onTtsInstallProgress(({copied,total})=>{
    if(ttsInstalling&&voiceSettings.open)setTtsStatus(`Установка · ${Math.round(copied/1e6)} из ${Math.round(total/1e6)} МБ`,"advisor.tts.progress",{copied:Math.round(copied/1e6),total:Math.round(total/1e6)});
  });
  voiceSettings.addEventListener("cancel",event=>{event.preventDefault();setVoiceSettingsOpen(false);});
  function setVoiceSettingsOpen(value){
    if(voiceSettingsSaving||value&&(!state||voiceSettings.open||modeSwitching||localDictationStarting||liveStarting||liveClosing))return;
    if(value){const settings=state?.settings||{};voiceSettingsDraft={conversationMode:settings.conversationMode||"live",advisorModelId:settings.advisorModelId||"gpt-6-luna",advisorReasoningEffort:settings.advisorReasoningEffort||"high",wakePhrase:settings.wakePhrase||"",wakePhraseVerified:Boolean(settings.wakePhraseVerified),pausePhrase:settings.pausePhrase??"советник пауза",liveIdleSeconds:settings.liveIdleSeconds||DEFAULT_IDLE_SECONDS,liveReadyConfirmation:settings.liveReadyConfirmation||"chime",liveVolumePercent:settings.liveVolumePercent??100,analystModelId:settings.analystModelId||"gpt-6-luna",analystReasoningEffort:settings.analystReasoningEffort||"high",notifications:{...DEFAULT_NOTIFICATIONS,...settings.notifications,speak:{...DEFAULT_NOTIFICATIONS.speak,...settings.notifications?.speak}}};wakeFeedback="";void api.listAnalystModels().then(models=>{analystModels=models||[];if(!voiceSettings.hidden)render();}).catch(error=>{if(!voiceSettings.hidden)showError(`Список моделей Аналитика недоступен: ${error.message}`);});}
    else{void api.voiceCommand({action:"cancel-preview"});if(wakeTesting)void api.voiceCommand({action:"cancel-test"});voiceSettingsDraft=null;wakeFeedback="";voiceVolume=state?.settings?.liveVolumePercent??100;applyVoiceVolume();}
    if(value)Object.assign(voiceSettingsDraft,{expectedRevision:state.settings.revision,profileId:state.settings.profileId,memoryEnabled:state.settings.memoryEnabled,historyRetention:{...state.settings.historyRetention},localSegmentSilenceSeconds:state.settings.localSegmentSilenceSeconds||2,localListenSilenceSeconds:state.settings.localListenSilenceSeconds||60});
    if(value){voiceSettingsDraft.localWakeEngine=state.settings.localWakeEngine||"vosk";voiceSettingsDraft.localWakeModelId=state.settings.localWakeModelId||"hey_jarvis";voiceSettingsDraft.localWakeModelPhrase=state.settings.localWakeModelPhrase||"hey jarvis";void loadWakeModels().then(render).catch(error=>{wakeFeedback=error.message;render();});}
    voiceSettings.hidden=!value;
    voiceSettingsButton.setAttribute("aria-expanded",String(value));
    if(value){
      selectVoicePage("models");
      loadTtsDraft();
      voiceSettings.showModal();
    }else{
      ++ttsDraftSerial;
      voiceSettings.close();
    }
    render();
    if(value)byId("advisorConversationMode").focus();else voiceSettingsButton.focus();
  }
  window.CanvasAssistantHelpPresentation=()=>{const wasHidden=cabinet.hidden;render();cabinet.hidden=false;return ()=>{if(wasHidden)cabinet.hidden=true;};};
  function close(){if(voiceSettingsSaving)return;void voiceRecorder?.cancel();if(!voiceSettings.hidden)setVoiceSettingsOpen(false);cabinet.hidden=true;previousFocus?.focus?.();}
  function showResultImage(image){
    const dialog=node("dialog","advisor-result-dialog"),closeButton=node("button","", "Закрыть"),picture=node("img");closeButton.type="button";picture.src=image.dataUrl;picture.alt=image.title;
    dialog.dataset.accountGeneration=String(state.accountGeneration);dialog.append(closeButton,picture);document.body.append(dialog);closeButton.addEventListener("click",()=>dialog.close());dialog.addEventListener("close",()=>dialog.remove(),{once:true});dialog.showModal();closeButton.focus();
  }
  async function loadResultImages(card,eventId){
    const button=card._advisorResultButton,generation=state.accountGeneration;button.disabled=true;window.CanvasAdvisorLocale.caption(button,"advisor.results.loading");
    try{
      const result=await api.readResultImages({eventId});if(!card.isConnected||state.accountGeneration!==generation)return;
      const gallery=node("div","advisor-result-images");
      for(const image of result.images){if(!/^data:image\/(png|jpeg|webp);base64,/u.test(image.dataUrl))continue;const open=node("button","advisor-result-image"),picture=node("img");open.type="button";open.title=image.title;picture.src=image.dataUrl;picture.alt=image.title;picture.loading="lazy";open.append(picture);open.addEventListener("click",()=>showResultImage(image));gallery.append(open);}
      if(!gallery.children.length)gallery.append(localizedNode("small","","results.empty"));
      else if(result.images.some(image=>!image.acceptedVersionKnown))gallery.append(localizedNode("small","","results.unaccepted"));
      if(!result.coverage.complete)gallery.append(localizedNode("small","","results.partial"));
      card._advisorResultGallery?.remove();card._advisorResultGallery=gallery;card.append(gallery);window.CanvasAdvisorLocale.caption(button,"advisor.results.refresh");
    }catch(error){window.CanvasAdvisorLocale.caption(button,"advisor.results.unavailable",{args:{error:error.message}});}finally{button.disabled=false;}
  }
  const presentation=(key,args={})=>window.CanvasI18n.t("advisor."+key,args);
  const localizedNode=(tag,className,key,args={})=>{const element=node(tag,className);window.CanvasAdvisorLocale.bind(element,"advisor."+key,{args});return element;};
  function queuedMessageStatus(event){
    if(event.queueState==="uncertain")return presentation("queue.uncertain");
    if(state.availability==="off")return presentation("queue.off");
    if(state.messageQueue.paused?.[`advisor:${state.conversationEpoch}`])return presentation("queue.paused");
    if(state.busy&&state.activeInputId!==event.eventId){
      const background=state.activeInputId?.startsWith("notification:")||state.activeInputId?.startsWith("autonomy:");
      return background?presentation("queue.background"):presentation("queue.previous");
    }
    return event.queueState==="sending"?presentation("queue.sending"):presentation("queue.waiting");
  }
  function renderChat(){
    const search=byId("advisorSearch").value.toLowerCase();
    const events=chatState.conversationEvents().filter(event=>!search||String(event.text||"").toLowerCase().includes(search));
    const items=events.map((event,index)=>{
      const attention=event.sourceRefs?.find(ref=>ref.kind==="canvas-attention");
      const text=event.kind==="system"&&attention?attention.summary:
        event.kind==="system"&&event.text?.startsWith("Новое событие Canvas")?presentation("chat.background"):event.text||event.kind;
      const meta=event.queueState?queuedMessageStatus(event):
        event.status==="live"?presentation("chat.live"):event.status==="streaming"?presentation("chat.responding"):
        attention?presentation("chat.notification",{time:time(event.queuedAt||event.finalizedAt),status:event.status}):`${time(event.queuedAt||event.finalizedAt)} · ${event.status}`;
      return {
        key:`event:${event.eventId||event.sequence||index}`,
        className:`advisor-message ${attention?"notification ":""}${event.kind==="userMessage"?"user":event.kind==="assistantMessage"?"assistant":"system"}`,
        text,meta,resultEventId:event.sourceRefs?.some(ref=>ref.kind==="native-result-images")?event.eventId:null
      };
    });
    if(streamText)items.push({key:"stream",className:"advisor-message assistant",text:streamText,meta:presentation("chat.responding")});
    if(localDictation.enabled&&localDictationState.notice)items.push({key:"voice-notice",className:"advisor-message system",text:localDictationState.notice,meta:presentation(localDictationState.failed?"chat.retryVoice":"chat.microphone")});
    if(errorText||errorCaption)items.push({
      key:"error",className:"advisor-message error",
      text:errorCaption?presentation(errorCaption,{detail:readableError(errorText)}):errorText,
      diagnostic:errorCaption?errorText:null,meta:presentation("chat.error"),dismiss:true
    });
    if(!items.length)items.push({key:"empty",className:"advisor-empty",text:"Здесь будет единая история глобального ассистента."});
    const nearBottom=content.scrollHeight-content.scrollTop-content.clientHeight<80,nextNodes=new Map();
    for(const [index,item] of items.entries()){
      let card=chatNodes.get(item.key);
      if(!card){card=node(item.key==="empty"?"div":"article",item.className);card._advisorBody=node("div","",item.text);card.append(card._advisorBody);if(item.meta){card._advisorMeta=node("small","",item.meta);card.append(card._advisorMeta);}if(item.dismiss){const dismiss=node("button","advisor-error-dismiss","×");dismiss.type="button";window.CanvasAdvisorLocale.bind(dismiss,"advisor.chat.dismissError",{attribute:"title"});window.CanvasAdvisorLocale.bind(dismiss,"advisor.chat.dismissError",{attribute:"aria-label"});dismiss.addEventListener("click",()=>{setChatError("");render();});card.append(dismiss);}}
      if(card.className!==item.className)card.className=item.className;
      if(card._advisorBody.textContent!==item.text)card._advisorBody.textContent=item.text;
      if(item.key==="error"){
        if(item.diagnostic&&item.diagnostic!==readableError(item.diagnostic))card._advisorBody.title=item.diagnostic;
        else card._advisorBody.removeAttribute("title");
      }
      if(card._advisorMeta&&card._advisorMeta.textContent!==item.meta)card._advisorMeta.textContent=item.meta;
      if(item.key==="empty")window.CanvasAdvisorLocale?.bind(card._advisorBody,"advisor.emptyChat");
      if(card._advisorResultAccount!==state.accountGeneration){card._advisorResultGallery?.remove();card._advisorResultGallery=null;card._advisorResultAccount=state.accountGeneration;}
      if(item.resultEventId&&!card._advisorResultButton){const button=localizedNode("button","advisor-result-load","results.open");button.type="button";button.addEventListener("click",()=>loadResultImages(card,item.resultEventId));card._advisorResultButton=button;card.append(button);}
      if(content.children[index]!==card)content.insertBefore(card,content.children[index]||null);
      nextNodes.set(item.key,card);
    }
    while(content.children.length>items.length)content.lastChild.remove();
    chatNodes=nextNodes;if(nearBottom)content.scrollTop=content.scrollHeight;
  }
  function entriesFor(tab){const documentValue=state?.documents?.[tab];if(tab==="memory"&&documentValue?.sections)return Object.entries(documentValue.sections).flatMap(([section,entries])=>(entries||[]).filter(e=>!e.archivedAt&&e.state!=="archived").map(entry=>({...entry,_section:section})));return (documentValue?.entries||[]).filter(e=>!e.archivedAt&&e.state!=="archived");}
  function renderDocument(){
    if(activeTab==="materials"){
      for(const item of state.materials||[]){const card=node("article","advisor-document-entry");card.append(node("strong","",item.name),localizedNode("div","","documents.materialMeta",()=>({kind:item.kind,size:window.CanvasI18n.formatNumber(item.size/1024,{minimumFractionDigits:1,maximumFractionDigits:1}),project:item.projectId||presentation("documents.generalMaterial")})),node("small","",`ID: ${item.id}`));const analyze=localizedNode("button","advisor-open-author","documents.analyze");analyze.type="button";analyze.addEventListener("click",async()=>{await voiceRecorder?.cancel();activeTab="chat";renderedTab=null;roleChat.prepareMaterial(item);render();});card.append(analyze);content.append(card);}if(!content.children.length)content.append(localizedNode("div","advisor-empty","documents.attachHint"));return;
    }
    if(activeTab==="history"){
      const selected=chatState.archiveView;
      if(selected){const toolbar=node('div','advisor-record-actions'),back=localizedNode('button','advisor-open-author',"documents.back");back.type='button';back.addEventListener('click',()=>{chatState.closeArchive();render();});toolbar.append(back,node('small','',selected.data?.createdAt?time(selected.data.createdAt):presentation('documents.loading')));content.append(toolbar);if(selected.loading){content.append(localizedNode('div','advisor-empty',"documents.loadingArchive"));return;}for(const event of window.AdvisorChatState.orderEvents(selected.data.events)){if(!['userMessage','assistantMessage'].includes(event.kind))continue;content.append(node('article','advisor-message '+(event.kind==='userMessage'?'user':'assistant'),event.text));}return;}
      for(const archive of state.conversationArchives||[]){const row=node('div','advisor-record-actions'),button=localizedNode('button','advisor-open-author',"documents.openConversation");button.type='button';button.addEventListener('click',async()=>{const token=chatState.beginArchive(archive.id);render();try{const result=await api.readConversationArchive({archiveId:archive.id});if(activeTab==='history'&&chatState.acceptArchive(token,result))render();}catch(error){if(chatState.archiveView?.request===token.request)showError(error.message);}});row.append(localizedNode("span","","documents.date",()=>({date:time(archive.createdAt)})),button);content.append(row);}if(!content.children.length)content.append(localizedNode('div','advisor-empty',"documents.noArchives"));return;
    }
    const editable=["notes","observations","memory","questions","permissions","prohibitions"].includes(activeTab),documentName=activeTab;
    if(editable){const add=localizedNode("button","advisor-open-author","documents.add");add.id="advisorAddRecord";add.type="button";add.addEventListener("click",()=>recordEditor.open(documentName));content.append(add);}
    const entries=entriesFor(activeTab);if(!entries.length){content.append(localizedNode("div","advisor-empty","documents.empty"));return;}
    for(const entry of entries){
      const card=node("article","advisor-document-entry");card.append(node("strong","",entry.title||entry.formulation||entry.statement||entry.outcome||entry.id||"Запись"));
      const detail=entry.reason||entry.nextStep||entry.normalCondition||entry.text||entry.description||entry.applicability;if(detail)card.append(node("div","",detail));
      if(entry.kind==="work-item"){
        card.append(localizedNode("small","","documents.workMeta",()=>({project:entry.projectName||presentation("generalQuestion"),state:presentation(entry.launchResult?.runId?"documents.launched":entry.intentRevision?"documents.intentReady":"documents.recorded"),check:entry.intentCheck?.verdict?presentation("documents.check",{verdict:entry.intentCheck.verdict}):""})));
        const author=entries.find(value=>value.id===entry.authorAssignmentId);
        if(author?.threadId){const openAuthor=localizedNode("button","advisor-open-author","documents.openAnalyst");openAuthor.type="button";openAuthor.addEventListener("click",async()=>{await voiceRecorder?.cancel();roleChat.switch("analyst");activeTab="chat";roleChat.choose(author.id);render();});card.append(openAuthor);}
        if(entry.launchResult?.taskId){const openRun=localizedNode("button","advisor-open-author","documents.openWorkflow");openRun.type="button";openRun.addEventListener("click",async()=>window.desktopAPI.tasks.openCenter({mode:"projects",projectId:entry.projectId,taskId:entry.launchResult.taskId}));card.append(openRun);}
      }
      if(entry.kind==="advisor-analysis"){
        card.append(localizedNode("small","","documents.analystMeta",()=>({project:entry.projectName||presentation("generalQuestion"),state:entry.state||presentation("documents.unknown")})));if(entry.error)card.append(node("div","",entry.error));if(entry.result)card.append(node("div","",entry.result));
        if(entry.threadId){const openAuthor=localizedNode("button","advisor-open-author","documents.openChat");openAuthor.type="button";openAuthor.addEventListener("click",async()=>{await voiceRecorder?.cancel();roleChat.switch("analyst");activeTab="chat";roleChat.choose(entry.id);render();});card.append(openAuthor);}
      }
      if(editable){const scope=entry.scope||{projectId:entry.projectId,workItemId:entry.workItemId},project=state.overview?.projects?.find(p=>p.projectId===scope.projectId);card.append(localizedNode("small","","documents.scopeStatus",()=>({scope:scope.workItemId?presentation("record.workScope",{name:scope.workItemId}):scope.projectId?presentation("record.project",{name:project?.name||scope.projectId}):presentation("record.global"),state:entry.state?" · "+(["new","planned","resolved","dismissed"].includes(entry.state)?presentation("record."+entry.state):entry.state):"",confidence:entry.confidence?" · "+(["suspected","confirmed"].includes(entry.confidence)?presentation("record."+entry.confidence):entry.confidence):""})));if(entry.origin!=="product-default"){const actions=node("div","advisor-record-actions"),edit=localizedNode("button","advisor-open-author","documents.edit"),archive=localizedNode("button","advisor-open-author","documents.archive");edit.type=archive.type="button";edit.addEventListener("click",()=>recordEditor.open(documentName,entry));archive.addEventListener("click",async()=>{try{await api.archiveRecord({document:documentName,entryId:entry.id,section:entry._section,expectedRevision:state.documents[documentName].revision});await refresh();}catch(error){showError(error.message);}});actions.append(edit,archive);card.append(actions);}}
      if(entry._section)card.append(["userAndAgreements","environment","verifiedPractices"].includes(entry._section)?localizedNode("small","","record."+entry._section):node("small","",entry._section));content.append(card);
    }
  }
  function renderActivity(){
    const items=state?.activityInbox?.items||[];
    if(!items.length){content.append(localizedNode("div","advisor-empty","activity.empty"));return;}
    for(const item of items){
      const card=node("article",`advisor-document-entry advisor-activity-${item.priority}`);card.append(node("strong","",item.text||item.type));
      const projectName=state?.overview?.projects?.find(project=>project.projectId===item.projectId)?.name||item.projectId;
      card.append(node("small","",`${item.priority} · ${time(item.at)}${projectName?` · ${projectName}`:""}`));
      if(item.projectId&&item.taskId){const openRun=localizedNode("button","advisor-open-author","activity.openTask");openRun.type="button";openRun.addEventListener("click",()=>window.desktopAPI.tasks.openCenter({mode:"projects",projectId:item.projectId,taskId:item.taskId}));card.append(openRun);}
      if(item.notificationAttempt?.state==="uncertain"){const retry=localizedNode("button","advisor-open-author","activity.retry");retry.type="button";retry.addEventListener("click",async()=>{try{await api.retryLiveNotification({sourceId:item.sourceId});announcedNotificationIds.delete(item.sourceId);if(voiceArmed&&sleeping&&sleepReason==="idle"){pendingWakeNotification=item.sourceId;sleeping=false;void startVoice();}await refresh();}catch(error){showError(error.message);}});card.append(retry);}
      if(item.type!=="question"){const dismiss=localizedNode("button","advisor-open-author","activity.seen");dismiss.type="button";dismiss.addEventListener("click",async()=>{try{await api.markActivityDelivered({sourceId:item.sourceId});}catch(error){showError(presentation("activity.markFailed",{error:error.message}));}});card.append(dismiss);}
      content.append(card);
    }
  }
  function renderScopes(){const box=byId("advisorScopes");box.replaceChildren();const scopes=state?.scopes?.grants||[];if(!scopes.length){const empty=node("span","","Внешние папки не подключены.");window.CanvasAdvisorLocale?.bind(empty,"advisor.noFolders");box.append(empty);}for(const scope of scopes){const row=node("div","advisor-scope"),label=node("span","",scope.canonicalRoot);label.title=scope.canonicalRoot;const remove=node("button","","×");remove.type="button";remove.title="Отключить";window.CanvasAdvisorLocale?.bind(remove,"advisor.detach",{attribute:"title"});remove.addEventListener("click",async()=>{await api.detachScope({grantId:scope.grantId,expectedScopeRevision:state.scopes.revision});});row.append(label,remove);box.append(row);}}
  function renderOverview(){const box=byId("advisorOverview");box.replaceChildren();const overview=state?.overview,projects=overview?.projects||[];box.append(node("span","",`${projects.length} проектов · ${overview?.completeness||"нет данных"}`));for(const project of projects.slice(0,8))box.append(node("span","",`${project.freshness==="fresh"?"●":"◐"} ${project.name}`));}
  function renderLiveControls(liveState){
    if(voiceSettingsDraft&&!voiceSettingsDraft.materialModels)voiceSettingsDraft.materialModels=JSON.parse(JSON.stringify(state.settings.materialModels||{}));
    const voiceConfig=voiceSettingsDraft||state?.settings||{};
    byId("advisorConversationMode").value=voiceConfig.conversationMode||"live";
    const advisorModels=analystModels.length?analystModels:[{id:voiceConfig.advisorModelId||"gpt-6-luna",supportedReasoningEfforts:[voiceConfig.advisorReasoningEffort||"high"]}],advisorModel=byId("advisorModel");
    if(advisorModel.dataset.catalog!==JSON.stringify(advisorModels)){advisorModel.replaceChildren(...advisorModels.map(model=>{const option=node("option","",model.displayName||model.id);option.value=model.id;return option;}));advisorModel.dataset.catalog=JSON.stringify(advisorModels);}
    advisorModel.value=voiceConfig.advisorModelId||"gpt-6-luna";const advisorEfforts=advisorModels.find(model=>model.id===advisorModel.value)?.supportedReasoningEfforts||[],advisorEffort=byId("advisorEffort");
    if(advisorEffort.dataset.catalog!==JSON.stringify(advisorEfforts)){advisorEffort.replaceChildren(...advisorEfforts.map(value=>{const option=node("option","",value);option.value=value;return option;}));advisorEffort.dataset.catalog=JSON.stringify(advisorEfforts);}advisorEffort.value=voiceConfig.advisorReasoningEffort||"high";
    const selectedModel=voiceConfig.analystModelId||"gpt-6-luna",modelSelect=byId("advisorAnalystModel"),availableModels=analystModels.length?analystModels:[{id:selectedModel,displayName:selectedModel,supportedReasoningEfforts:[voiceConfig.analystReasoningEffort||"high"]}];
    if(modelSelect.dataset.catalog!==JSON.stringify(availableModels)){modelSelect.replaceChildren(...availableModels.map(model=>{const option=node("option","",model.displayName||model.id);option.value=model.id;return option;}));modelSelect.dataset.catalog=JSON.stringify(availableModels);}
    modelSelect.value=selectedModel;const efforts=availableModels.find(model=>model.id===selectedModel)?.supportedReasoningEfforts||[],effortSelect=byId("advisorAnalystEffort"),choices=efforts.length?efforts:[voiceConfig.analystReasoningEffort||"high"];
    if(effortSelect.dataset.choices!==JSON.stringify(choices)){effortSelect.replaceChildren(...choices.map(effort=>{const option=node("option","",effort);option.value=effort;return option;}));effortSelect.dataset.choices=JSON.stringify(choices);}
    effortSelect.value=voiceConfig.analystReasoningEffort||"high";
    for(const [kind,prefix]of [["document","advisorDocument"],["image","advisorImage"]]){const selected=voiceConfig.materialModels?.[kind]||{modelId:selectedModel,effort:voiceConfig.analystReasoningEffort||"high"},modelControl=byId(`${prefix}Model`),effortControl=byId(`${prefix}Effort`);if(modelControl.dataset.catalog!==JSON.stringify(availableModels)){modelControl.replaceChildren(...availableModels.map(model=>{const option=node("option","",model.displayName||model.id);option.value=model.id;return option;}));modelControl.dataset.catalog=JSON.stringify(availableModels);}modelControl.value=selected.modelId;const choices=availableModels.find(model=>model.id===selected.modelId)?.supportedReasoningEfforts||[selected.effort];if(effortControl.dataset.catalog!==JSON.stringify(choices)){effortControl.replaceChildren(...choices.map(effort=>{const option=node("option","",effort);option.value=effort;return option;}));effortControl.dataset.catalog=JSON.stringify(choices);}effortControl.value=selected.effort;modelControl.disabled=effortControl.disabled=voiceSettingsSaving||wakeTesting;}
    const active=liveState==="active",busy=liveState==="connecting"||liveState==="closing"||liveState==="testing",label=liveState==="sleep"?"Выключить голос · на паузе":active?"Выключить голос":liveState==="testing"?"Проверяю фразу…":liveState==="connecting"?"Подключаю Live…":liveState==="closing"?"Завершаю Live…":"Включить Live";
    byId("advisorLiveFileScope").value=state?.settings?.liveFileScope||"attached_projects";
    for(const button of [byId("advisorVoice"),byId("advisorLiveToggle")]){button.dataset.state=liveState;button.dataset.transport=liveSessionId?"connected":"closed";button.disabled=busy;button.setAttribute("aria-pressed",String(active||liveState==="sleep"));button.setAttribute("aria-busy",String(busy));}
    byId("advisorVoice").setAttribute("aria-label",label);byId("advisorLiveToggleLabel").textContent=label;
    const liveLabelKey="advisor.live."+(liveState==="sleep"?"offPaused":active?"off":liveState==="testing"?"testing":liveState==="connecting"?"connecting":liveState==="closing"?"closing":"on");window.CanvasAdvisorLocale?.bind(byId("advisorVoice"),liveLabelKey,{attribute:"aria-label"});window.CanvasAdvisorLocale?.bind(byId("advisorLiveToggleLabel"),liveLabelKey);
    byId("advisorLiveResume").hidden=liveState!=="sleep"||state.settings.conversationMode!=="live";
    byId("advisorLiveResume").disabled=liveStarting||liveClosing;
    const localWakeMode=voiceConfig.conversationMode==="codex-wake",wakeAddress=localWakeAddress(voiceConfig);
    byId("advisorWakeEngineField").hidden=!localWakeMode;
    byId("advisorWakeEngine").value=localWakeMode?wakeAddress.engine:"vosk";
    byId("advisorWakePhraseField").hidden=wakeAddress.engine==="openwakeword";
    byId("advisorWakeModelField").hidden=wakeAddress.engine!=="openwakeword";
    const wakeSelect=byId("advisorWakeModel"),signature=JSON.stringify(wakeModels.map(row=>[row.id,row.name,row.available]));
    if(wakeSelect.dataset.catalog!==signature&&wakeModels.length){wakeSelect.replaceChildren(...wakeModels.map(row=>{const option=node("option",null,row.name);option.value=row.id;option.disabled=!row.available;return option;}));wakeSelect.dataset.catalog=signature;}
    wakeSelect.value=wakeAddress.modelId||"hey_jarvis";
    wakeSelect.disabled=voiceSettingsSaving||wakeTesting;
    byId("advisorWakeTrain").hidden=wakeAddress.engine!=="openwakeword";
    byId("advisorWakeTrain").disabled=voiceSettingsSaving||wakeTesting;
    byId("advisorWakeEngine").disabled=voiceSettingsSaving||wakeTesting;
    if(document.activeElement!==byId("advisorWakePhrase"))byId("advisorWakePhrase").value=voiceConfig.wakePhrase||"";
    if(document.activeElement!==byId("advisorPausePhrase"))byId("advisorPausePhrase").value=voiceConfig.pausePhrase??"советник пауза";
    byId("advisorIdleSeconds").value=String(voiceConfig.liveIdleSeconds||DEFAULT_IDLE_SECONDS);
    byId("advisorSegmentSilence").value=String(voiceConfig.localSegmentSilenceSeconds||2);byId("advisorListenSilence").value=String(voiceConfig.localListenSilenceSeconds||60);
    byId("advisorReadyConfirmation").value=voiceConfig.liveReadyConfirmation||"chime";
    if(document.activeElement!==byId("advisorVolume")){voiceVolume=voiceConfig.liveVolumePercent??100;byId("advisorVolume").value=String(voiceVolume);}
    byId("advisorVolumeValue").value=`${voiceVolume}%`;applyVoiceVolume();
    const notifications=voiceConfig.notifications||DEFAULT_NOTIFICATIONS,notifyIds={question:"advisorNotifyQuestion",error:"advisorNotifyError",completed:"advisorNotifyCompleted",started:"advisorNotifyStarted",stage:"advisorNotifyStage",progress:"advisorNotifyProgress","analysis-result":"advisorNotifyAnalysis"};
    for(const [type,id] of Object.entries(notifyIds))byId(id).checked=Boolean(notifications.speak?.[type]);
    byId("advisorNotifyDetail").value=notifications.detail||"important";byId("advisorWakePriority").value=notifications.wakePriority||"high";byId("advisorErrorAnalysis").value=notifications.errorAnalysis||"ask";
    byId("advisorWakeTest").disabled=busy||active||sleeping;
    wakeStatusLocale?.();wakeStatusLocale=null;
    const wakeStatus=byId("advisorWakeStatus");
    wakeStatus.textContent=(wakeFeedback?.text||wakeFeedback)||(wakeAddress.engine==="openwakeword"?`Скажите «${wakeAddress.phrase}». Запрос после пробуждения можно произнести по-русски.`:voiceConfig.wakePhraseVerified?"Фраза проверена. После тишины ассистент будет ждать её локально.":voiceConfig.wakePhrase?"Фраза ещё не проверена. Проверка поможет убедиться, что распознаватель слышит её правильно; пауза не выключает ассистента.":"Фраза ещё не настроена.");
    if(wakeFeedback?.key)wakeStatusLocale=window.CanvasAdvisorLocale?.bind(wakeStatus,wakeFeedback.key);
    else if(!wakeFeedback)wakeStatusLocale=window.CanvasAdvisorLocale?.bind(wakeStatus,"advisor.wake."+(wakeAddress.engine==="openwakeword"?"modelPrompt":voiceConfig.wakePhraseVerified?"verified":voiceConfig.wakePhrase?"unverified":"unconfigured"),{args:{phrase:wakeAddress.phrase}});
    byId("advisorVoiceSettingsSave").disabled=voiceSettingsSaving||wakeTesting;byId("advisorVoiceSettingsSave").textContent=voiceSettingsSaving?"Сохраняю…":"Сохранить";window.CanvasAdvisorLocale?.caption(byId("advisorVoiceSettingsSave"),voiceSettingsSaving?"advisor.saving":"action.save");
    byId("advisorVoiceSettingsCancel").disabled=voiceSettingsSaving;byId("advisorVoiceSettingsClose").disabled=voiceSettingsSaving;
    for(const id of ["advisorConversationMode","advisorModel","advisorEffort","advisorWakePhrase","advisorSegmentSilence","advisorListenSilence","advisorPausePhrase","advisorIdleSeconds","advisorReadyConfirmation","advisorVolume","advisorAnalystModel","advisorAnalystEffort","advisorNotifyQuestion","advisorNotifyError","advisorNotifyCompleted","advisorNotifyStarted","advisorNotifyStage","advisorNotifyProgress","advisorNotifyAnalysis","advisorNotifyDetail","advisorWakePriority","advisorErrorAnalysis"])byId(id).disabled=voiceSettingsSaving||wakeTesting;
    renderAudioDiagnostics();
  }
  function mountSharedComposer(){
    const form=byId('advisorComposer'),shared=window.SharedChatView;if(!shared)return;
    byId('advisorNewConversation').hidden=roleChat.role!=='advisor';
    byId('advisorStop').disabled=byId('advisorStop').hidden;byId('advisorStop').title='Остановить ответ выбранного чата';
    const voice=byId('advisorVoiceRecord');voice.hidden=false;voice.disabled=Boolean(input.disabled||state?.settings?.conversationMode!=='codex');
    const usage=state?.textUsage;
    const format=count=>Number.isSafeInteger(count)?count.toLocaleString("ru-RU"):"—";
    usageBadge.textContent=usage?`Токены · ${format(usage.totalTokens)}`:"Токены · нет данных";
    usageBadge.title=usage?`Последний ответ · вход ${format(usage.inputTokens)} · выход ${format(usage.outputTokens)}`:"Нет подтверждённых данных о расходе последнего ответа";
    const localizedNumber=count=>Number.isSafeInteger(count)?window.CanvasI18n?.formatNumber(count)||format(count):"—";window.CanvasAdvisorLocale?.bind(usageBadge,usage?"advisor.tokens":"advisor.noTokens",{args:()=>({count:localizedNumber(usage?.totalTokens)})});window.CanvasAdvisorLocale?.bind(usageBadge,usage?"advisor.tokenDetail":"advisor.noTokenDetail",{attribute:"title",args:()=>({input:localizedNumber(usage?.inputTokens),output:localizedNumber(usage?.outputTokens)})});
    shared.mount({root:form,bounds:form.closest('.advisor-main'),history:content,form,input,key:'global-assistant-native',kind:'global-assistant',roles:byId('advisorRoles'),attach:byId('advisorAttachMaterials'),voice,cancel:byId('advisorVoiceCancel'),retry:byId('advisorVoiceRetry'),voiceStatus:byId('advisorVoiceStatus'),send:byId('advisorSend'),
      localStop:byId('advisorStop'),materials:materialSelection,footerLeft:byId('advisorRoleBar'),utilities:roleChat.role==="advisor"?usageBadge:null,codeScopeAvailable:false,onEnter:()=>{if(!input.disabled)form.requestSubmit();}});
    shared.get(form)?.setLoading(!state);
  }
  function render(){
    if(!state)return;
    for(const dialog of document.querySelectorAll(".advisor-result-dialog"))if(dialog.dataset.accountGeneration!==String(state.accountGeneration))dialog.close();
    const focus=state.currentFocus,focusNode=byId("advisorFocus");focusNode.textContent=focus?`Тема: ${focus.title||"Общий вопрос"}`:"";focusNode.title=focus?`${focus.projectName||"Общий вопрос"} · ${focus.title||""}`:"";focusNode.hidden=!focus;focusLocale?.();focusTitleLocale?.();focusLocale=focusTitleLocale=null;if(focus){focusLocale=window.CanvasAdvisorLocale?.bind(focusNode,"advisor.focus",{args:()=>({title:focus.title||window.CanvasI18n.t("advisor.generalQuestion")})});focusTitleLocale=window.CanvasAdvisorLocale?.bind(focusNode,"advisor.focusTitle",{attribute:"title",args:()=>({project:focus.projectName||window.CanvasI18n.t("advisor.generalQuestion"),title:focus.title||""})});}
    const stateError=state.lastError?`${state.lastError.code||"ERROR"}: ${state.lastError.message||"Неизвестная ошибка"}`:"";
    if(stateError&&stateError!==seenStateError){seenStateError=stateError;setChatError(stateError);}
    if(renderedTab!==activeTab){content.replaceChildren();chatNodes=new Map();renderedTab=activeTab;}
    document.querySelectorAll("#advisorTabs button").forEach(button=>button.setAttribute("aria-selected",String(button.dataset.tab===activeTab)));
    roleChat.update(state,activeTab==="chat"&&!cabinet.hidden);
    document.querySelectorAll("#advisorRoles button,#advisorTopRoles button").forEach(button=>button.setAttribute("aria-pressed",String(activeTab==="chat"&&button.dataset.role===roleChat.role)));
    if(activeTab==="chat"){if(roleChat.role==="advisor")renderChat();else roleChat.render();}else if(activeTab==="questions"){questionList.render(content);}else{delete content.dataset.advisorQuestions;content.replaceChildren();if(activeTab==="activity")renderActivity();else renderDocument();}
    const liveState=wakeTesting?"testing":pauseRequested?"sleep":liveClosing?"closing":liveStarting?"connecting":sleeping?"sleep":state.live?.state||"unavailable";
    renderLiveControls(liveState);
    if(["codex","codex-wake"].includes(state.settings.conversationMode)){
      const localMode=state.settings.conversationMode==="codex-wake",enabled=localMode?localDictation.enabled||localDictationStarting:state.availability!=="off",status=localDictationStarting?"connecting":localMode&&enabled?(localDictationState.recording?"active":"sleep"):enabled?"active":"unavailable",label=localMode?(enabled?"Выключить обращение":"Включить обращение"):(enabled?"Выключить Codex":"Включить Codex");
      byId("advisorVoice").dataset.state=status;byId("advisorVoice").disabled=modeSwitching;byId("advisorVoice").title=label;byId("advisorVoice").setAttribute("aria-label",label);byId("advisorVoice").setAttribute("aria-pressed",String(enabled));
      const statusLabel=localMode&&status==="sleep"?(wakeReady?`Жду: «${localWakeAddress(state.settings).phrase}»`:"Подключаю детектор…"):localMode&&status==="active"?"Слушаю":localMode&&status==="connecting"?"Подключаю микрофон…":label;
      const toggle=byId("advisorLiveToggle");
      toggle.dataset.state=status;toggle.disabled=modeSwitching;toggle.setAttribute("aria-pressed",String(enabled));
      toggle.setAttribute("aria-label",statusLabel===label?label:`${statusLabel} · ${label}`);
      toggle.title=statusLabel===label?label:`${statusLabel} · ${label}`;
      byId("advisorLiveToggleLabel").textContent=statusLabel;
      const actionKey="advisor."+(localMode?"wake":"codex")+"."+(enabled?"off":"on"),statusKey=localMode&&status==="sleep"?(wakeReady?"advisor.wake.waiting":"advisor.wake.connecting"):localMode&&status==="active"?"advisor.wake.listening":localMode&&status==="connecting"?"advisor.wake.microphone":actionKey,args={phrase:localWakeAddress(state.settings).phrase};window.CanvasAdvisorLocale?.bind(byId("advisorLiveToggleLabel"),statusKey,{args});for(const attribute of ["title","aria-label"]){window.CanvasAdvisorLocale?.bind(byId("advisorVoice"),actionKey,{attribute});window.CanvasAdvisorLocale?.bind(toggle,statusKey===actionKey?actionKey:"advisor.voiceStatusAction",{attribute,args:()=>({status:window.CanvasI18n.t(statusKey,args),action:window.CanvasI18n.t(actionKey)})});}
    }
    byId("advisorRoute").textContent=liveState==="sleep"?(wakeReady&&state.settings.wakePhrase?"Жду обращения локально":"На паузе · голосовое пробуждение недоступно · возобновите кнопкой"):liveState==="active"?"OpenAI Live · разговор идёт":liveState==="testing"?"Проверяю фразу локально":liveState==="connecting"?"OpenAI Live · подключение…":liveState==="closing"?"OpenAI Live · завершение…":"Текст · Codex";
    if(state.settings.conversationMode==="codex-wake")byId("advisorRoute").textContent=localDictationState.recording?"Слушаю · Codex":localDictation.enabled?(wakeReady?"Жду обращения локально · Codex":"Подключаю детектор…"):"Локальное обращение выключено";
    if(pauseRequested)byId("advisorRoute").textContent=`На паузе · ${wakeReady&&state.settings.wakePhrase?"слушаю команду локально":"голосовое пробуждение недоступно · возобновите кнопкой"}${liveActivity.jobs.size||liveEvents?.pendingBackend?" · поручение продолжается":""}`;
    if(liveState==="active")byId("advisorRoute").textContent=inputControl?"Возобновляю вход Live…":inputMuted?"Вход Live выключен · повторите обращение":`OpenAI Live · ${liveActivity.label()}`;
    byId("advisorLiveVoice").value=state.settings.liveVoice||"marin";
    byId("advisorProfile").value=state.settings.profileId;
    byId("advisorMemoryEnabled").checked=(voiceSettingsDraft||state.settings).memoryEnabled;
    byId("advisorProactivity").value=state.settings.proactivityMode==="onDemand"?"onDemand":"importantNotifications";
    byId("advisorDnd").checked=state.settings.dnd;
    const retained=(voiceSettingsDraft||state.settings).historyRetention;byId("advisorRetention").value=retained?.mode==="autoDelete"?String(retained.periodMonths):"keepUntilDeleted";
    byId("advisorProfile").value=(voiceSettingsDraft||state.settings).profileId;
    byId("advisorProfile").disabled=byId("advisorMemoryEnabled").disabled=byId("advisorRetention").disabled=voiceSettingsSaving||wakeTesting;
    byId("advisorLiveQuickSettings").hidden=state.settings.conversationMode!=="live";
    const configuredMode=(voiceSettingsDraft||state.settings).conversationMode;byId("advisorLiveSettings").hidden=configuredMode==="codex";byId("advisorContinuousSettings").hidden=configuredMode!=="live";byId("advisorDictationSettings").hidden=configuredMode!=="codex-wake";
    voiceSettingsButton.disabled=Boolean(modeSwitching||localDictationStarting||liveStarting||liveClosing||voiceSettingsSaving);
    for(const button of byId("advisorModes").querySelectorAll("button[data-mode]")){button.setAttribute("aria-pressed",String(button.dataset.mode===(state.settings.conversationMode||"live")));button.disabled=Boolean(state.busy||liveActivity.jobs.size||liveEvents?.pendingBackend||liveStarting||localDictationStarting||liveClosing||wakeTesting||voiceSettingsSaving||modeSwitching||!voiceSettings.hidden);}
    contextStatusLocale?.();contextStatusLocale=null;byId("advisorContextStatus").textContent=liveSessionId?liveContext.status().text:"Сохранённые договорённости будут переданы при следующем обращении.";if(!liveSessionId)contextStatusLocale=window.CanvasAdvisorLocale?.bind(byId("advisorContextStatus"),"advisor.context.next");
    byId("advisorSend").textContent=state.busy?"В очередь ↑":"Отправить ↑";byId("advisorSend").disabled=manualSubmitting||["active","connecting","closing"].includes(liveState);
    byId("advisorStop").hidden=!state.busy;
    input.placeholder=liveState==="active"?"Остановите Live, чтобы писать в текстовый чат Codex":"Спросить глобального ассистента…";
    input.disabled=roleChat.role==="advisor"&&["active","connecting","closing"].includes(liveState);
    byId("advisorVoiceRecord").hidden=state.settings.conversationMode!=="codex";
    byId("advisorNewConversation").disabled=state.busy||["active","connecting","closing"].includes(liveState);
    const unread=state.questionView?.total||0;
    byId("advisorQuestionCount").textContent=String(unread);byId("advisorBadge").hidden=!unread;byId("advisorBadge").textContent=String(unread);
    renderScopes();renderOverview();renderMessageQueue();renderMaterialSelection();
    if(activeTab==="chat"&&roleChat.role!=="advisor")roleChat.render();
  byId("advisorSend").dataset.i18nSendKey=state.busy?"advisor.queueLabel":"action.send";
  if(roleChat.role==="advisor")window.CanvasAdvisorLocale?.bind(input,liveState==="active"?"advisor.liveInputPlaceholder":"advisor.inputPlaceholder",{attribute:"placeholder"});
  mountSharedComposer();window.CanvasAdvisorLocale?.refresh();
  }
  function renderMessageQueue(){
    const box=messageQueueBox,queue=state?.messageQueue||{entries:[],paused:{}},items=queue.entries.filter(item=>item.role===roleChat.role&&(item.role==="advisor"||item.assignmentId===roleChat.address));
    const historyButton=document.querySelector('#advisorTabs [data-tab="history"]');historyButton.textContent=items.length?`История · ${items.length}`:"История";historyButton.title=items.length?"История разговоров и сохранённые сообщения":"История разговоров";window.CanvasAdvisorLocale?.caption(historyButton,items.length?"advisor.historyCount":"nav.history",{args:{count:items.length}});window.CanvasAdvisorLocale?.bind(historyButton,items.length?"advisor.queuedHistoryTitle":"advisor.historyTitle",{attribute:"title"});
    box.replaceChildren();box.hidden=!items.length||activeTab!=="history"||Boolean(chatState.archiveView);
    if(box.hidden){box.remove();return;}
    box.append(localizedNode("strong","","savedQueue.title"));content.prepend(box);
    for(const key of new Set(items.map(item=>item.role==="advisor"?`advisor:${item.epoch}`:`analyst:${item.assignmentId}`))){
      const oldConversation=key.startsWith("advisor:")&&key!==`advisor:${state.conversationEpoch}`;
      if(oldConversation||queue.paused[key]){const status=node("div"),waitingForSwitch=queue.restartHolds?.[key]&&state.availability==="off",caption=oldConversation||waitingForSwitch?localizedNode("span","",oldConversation?"savedQueue.old":"savedQueue.wait"):node("span","",queue.paused[key]);status.append(caption);box.append(status);if(!oldConversation&&!waitingForSwitch){const resume=localizedNode("button","","savedQueue.resume");resume.type="button";resume.disabled=items.some(item=>item.state==="uncertain");if(resume.disabled)window.CanvasAdvisorLocale.bind(resume,"advisor.savedQueue.check",{attribute:"title"});resume.addEventListener("click",()=>api.controlMessageQueue({action:"resume",key}).catch(error=>showError(error.message)));status.append(resume);}}
    }
    for(const item of items){const row=node("div"),label=localizedNode("span","","savedQueue."+(item.state==="pending"?"pending":item.state==="sending"?"sending":"uncertain"),{message:item.text.slice(0,160)}),remove=node("button","","×");remove.type="button";remove.disabled=item.state==="sending";window.CanvasAdvisorLocale.bind(remove,"advisor.savedQueue.remove",{attribute:"title"});remove.addEventListener("click",()=>api.controlMessageQueue({action:"remove",id:item.id}).catch(error=>showError(error.message)));row.append(label,remove);box.append(row);}
  }
  function renderMaterialSelection(){materialSelection.replaceChildren();const ids=roleChat.selectedMaterials();materialSelection.hidden=activeTab!=="chat"||!ids.length;for(const id of ids){const item=(state.materials||[]).find(v=>v.id===id),label=node("span","",item?.name||id),remove=node("button","","×");remove.type="button";window.CanvasAdvisorLocale.bind(remove,"advisor.materials.remove",{attribute:"title"});remove.addEventListener("click",()=>roleChat.removeMaterial(id));materialSelection.append(label,remove);}}
  function acceptState(next){
    if(!chatState.acceptSnapshot(next))return;
    const previous=state;
    state=chatState.state;
    if(previous&&previous.accountGeneration!==state.accountGeneration){roleChat.reset();restoredChatGeneration=null;}
    if(previous&&(state.conversationEpoch!==previous.conversationEpoch||state.accountGeneration!==previous.accountGeneration||
      state.availability==="off"&&previous.availability!=="off"||state.settings.dnd&&!previous.settings.dnd||state.settings.liveVolumePercent===0&&previous.settings.liveVolumePercent!==0))
      void window.AdvisorTts.stop();
    if(liveSessionId&&!liveStarting&&!liveClosing&&state.live?.sessionId!==liveSessionId){
      const invalidated=state.live?.reason==="context_changed";
      if(invalidated&&liveChannel?.readyState==="open")try{liveChannel.send(JSON.stringify({type:"session.close",event_id:crypto.randomUUID()}));}catch(_){}
      failNotification();
      releaseLiveTransport();
      if(invalidated)void fullStop().catch(error=>showError(error.message));
    }
    liveContext.update(state.liveContext);render();pumpLiveContext();flushSpeech();
  }
  function pumpLiveContext(){}
  let wakeStartupChecked=false;
  async function refresh(){
    try{
      acceptState(await api.getState());
      if(!wakeStartupChecked&&state?.settings){
        wakeStartupChecked=true;
        // Opening Canvas restores data; only the user's switch activates it.
      }
    }catch(error){showError(`Не удалось обновить состояние: ${error.message}`);}
  }
  async function updateBehavior(patch){if(!state)return;return queueSetting(()=>api.setBehavior(patch));}
  byId("advisorOpen").addEventListener("click",()=>open());byId("advisorClose").addEventListener("click",close);byId("advisorQuestions").addEventListener("click",()=>{activeTab="questions";render();});
  voiceSettingsButton.addEventListener("click",()=>setVoiceSettingsOpen(voiceSettings.hidden));
  byId("advisorVoiceSettingsClose").addEventListener("click",()=>setVoiceSettingsOpen(false));
  byId("advisorVoiceSettingsCancel").addEventListener("click",()=>setVoiceSettingsOpen(false));
  byId('advisorVoiceSettingsSave').addEventListener('click',async()=>{
    if(!voiceSettingsDraft||voiceSettingsSaving||wakeTesting)return;
    const payload={behavior:JSON.parse(JSON.stringify(voiceSettingsDraft)),...(ttsDraftChanged?{voice:{settings:readTtsControls(),expectedRevision:ttsDraftRevision}}:{})};
    voiceSettingsSaving=true;render();
    try{
      const result=await api.saveVoiceSettings(payload);
      await refresh();
      if(!result.saved){
        if(result.stages.behavior.status==='committed'&&voiceSettingsDraft)voiceSettingsDraft.expectedRevision=state.settings.revision;
        if(result.stages.voice.status==='committed'){ttsDraftRevision=result.stages.voice.revision;ttsDraftChanged=false;}
        throw Error(result.message+' Сохранение: '+Object.entries(result.stages).map(([key,value])=>key+' — '+value.status).join('; '));
      }
      ttsDraftChanged=false;voiceSettingsSaving=false;setVoiceSettingsOpen(false);
    }catch(error){voiceSettingsSaving=false;showError('Настройки: '+settingsError(error));render();}
  });
  const waitIce=peer=>peer.iceGatheringState==="complete"?Promise.resolve():new Promise((resolve,reject)=>{const timer=setTimeout(()=>{cleanup();reject(new Error("Не удалось подготовить WebRTC offer."));},10000),changed=()=>{if(peer.iceGatheringState==="complete"){cleanup();resolve();}},cleanup=()=>{clearTimeout(timer);peer.removeEventListener("icegatheringstatechange",changed);};peer.addEventListener("icegatheringstatechange",changed);});

  const wakeConfig=mode=>({mode,...(mode==="dictation"?localWakeAddress(state?.settings):{phrase:state?.settings?.wakePhrase||""}),pausePhrase:state?.settings?.pausePhrase??"советник пауза"});
  async function rearmLocalWake(){}
  let lastAudioSettings,lastAudioMuted;
  function renderAudioDiagnostics(){
    byId("advisorInputLevel").value=Math.min(1,inputLevel*4);
    if(lastAudioSettings===audioSettings&&lastAudioMuted===microphoneMuted)return;
    lastAudioSettings=audioSettings;
    lastAudioMuted=microphoneMuted;
    const key=microphoneMuted?"muted":audioSettings?"settings":"disconnected";
    const flag=value=>value===true?"on":value===false?"off":"unreported";
    const {noiseSuppression,echoCancellation:echo,autoGainControl}=audioSettings||{};
    const flagText=value=>window.CanvasI18n.t("advisor.audioDiagnostics."+value);
    window.CanvasAdvisorLocale?.bind(byId("advisorAudioDiagnostics"),"advisor.audioDiagnostics."+key,
      key==="settings"?{args:()=>({
        noise:flagText(flag(noiseSuppression)),
        echo:flagText(echo==="all"?"allAudio":echo==="remote-only"?"remoteAudio":flag(echo)),
        gain:flagText(flag(autoGainControl))
      })}:undefined);
  }
  function releaseLiveTransport(){}
  let unwatchMicrophone=()=>{},microphoneMuted=false;
  async function releaseCapture(){}
  async function fullStop(){return api.voiceCommand({action:'off'});}
  async function attachAudioTap(){}
  function startIdleClock(){}
  function setLiveInput(muted){}
  function observeLiveControl(event){}
  function requestVoicePause(){return api.voiceCommand({action:'sleep'});}
  function applyLiveInput(){}
  function resumePausedVoice(){return api.voiceCommand({action:'resume'});}
  function resumeVoiceInput(event){}
  function signalReady(){}
  function maybeDispatchNotification(){}
  function waitForNotification(eventId){}
  function failNotification(){}
  function finishObservedNotification(){}
  let sentVoiceVolume=null;function applyVoiceVolume(){if(sentVoiceVolume===voiceVolume)return;sentVoiceVolume=voiceVolume;void api.voiceCommand({action:'volume',volume:voiceVolume}).catch(()=>{sentVoiceVolume=null;});}
  function attachVoiceOutput(stream){}
  async function enterSleep(){return api.voiceCommand({action:'sleep'});}
  async function suspendVoice(message,{captureLost=false}={}){}
  async function onLiveEvent(event,sessionId=liveSessionId){}
  async function startVoice(){return api.voiceCommand({action:'on'});}
  function stopVoice(purpose="user"){return api.voiceCommand({action:purpose==='sleep'?'sleep':'off'});}
  async function startLocalDictation(){return api.voiceCommand({action:'on'});}
  let availabilityPending=null;
  async function syncAvailability(next){if(availabilityPending?.state===next)return availabilityPending.promise;if(!availabilityPending&&state?.availability===next)return;const request={state:next};request.promise=api.setAvailability({state:next}).catch(error=>showError(error.message)).finally(()=>{if(availabilityPending===request)availabilityPending=null;});availabilityPending=request;return request.promise;}
  async function toggleLive(){return api.voiceCommand({action:'toggle'}).catch(error=>showError(error.message));}
  function stopLocalWakeConfirmation(){}
  function playLocalWakeConfirmation(){}
  async function closeForModeChange(){return api.voiceCommand({action:'off'});}
  byId("advisorVoice").addEventListener("click",toggleLive);byId("advisorLiveToggle").addEventListener("click",toggleLive);
  byId("advisorLiveResume").addEventListener("click",resumePausedVoice);
  byId("advisorTabs").addEventListener("click",event=>{const button=event.target.closest("button[data-tab]");if(!button)return;activeTab=button.dataset.tab;render();});byId("advisorSearch").addEventListener("input",render);
  byId("advisorProfile").addEventListener("change",event=>{if(voiceSettingsDraft)voiceSettingsDraft.profileId=event.target.value;});
  byId("advisorMemoryEnabled").addEventListener("change",event=>{if(voiceSettingsDraft)voiceSettingsDraft.memoryEnabled=event.target.checked;});byId("advisorProactivity").addEventListener("change",event=>updateBehavior({proactivityMode:event.target.value}).catch(refresh));byId("advisorDnd").addEventListener("change",event=>updateBehavior({dnd:event.target.checked}).catch(refresh));
  byId("advisorLiveVoice").addEventListener("change",event=>updateBehavior({liveVoice:event.target.value}).catch(refresh));
  byId("advisorWakePhrase").addEventListener("input",event=>{if(!voiceSettingsDraft)return;wakeFeedback="";voiceSettingsDraft.wakePhrase=event.target.value;voiceSettingsDraft.wakePhraseVerified=false;render();});
  byId("advisorWakeEngine").addEventListener("change",event=>{if(!voiceSettingsDraft)return;wakeFeedback="";voiceSettingsDraft.localWakeEngine=event.target.value;render();});
  byId("advisorWakeModel").addEventListener("change",event=>{if(!voiceSettingsDraft)return;const model=wakeModels.find(row=>row.id===event.target.value);if(!model)return;voiceSettingsDraft.localWakeModelId=model.id;voiceSettingsDraft.localWakeModelPhrase=model.phrase;wakeFeedback="";render();});
  byId("advisorWakeTrain").addEventListener("click",()=>void wakeTraining.open().catch(error=>{wakeFeedback=error.message;render();}));
  byId("advisorPausePhrase").addEventListener("input",event=>{if(voiceSettingsDraft)voiceSettingsDraft.pausePhrase=event.target.value;});
  byId("advisorIdleSeconds").addEventListener("change",event=>{if(voiceSettingsDraft)voiceSettingsDraft.liveIdleSeconds=Number(event.target.value);});
  byId("advisorSegmentSilence").addEventListener("change",event=>{if(voiceSettingsDraft)voiceSettingsDraft.localSegmentSilenceSeconds=Number(event.target.value);});
  byId("advisorListenSilence").addEventListener("change",event=>{if(voiceSettingsDraft)voiceSettingsDraft.localListenSilenceSeconds=Number(event.target.value);});
  byId("advisorReadyConfirmation").addEventListener("change",event=>{if(voiceSettingsDraft)voiceSettingsDraft.liveReadyConfirmation=event.target.value;});
  byId("advisorVolume").addEventListener("input",event=>{voiceVolume=Number(event.target.value);if(voiceSettingsDraft)voiceSettingsDraft.liveVolumePercent=voiceVolume;byId("advisorVolumeValue").value=`${voiceVolume}%`;applyVoiceVolume();});
  byId("advisorConversationMode").addEventListener("change",event=>{if(voiceSettingsDraft){voiceSettingsDraft.conversationMode=event.target.value;render();}});
  byId("advisorModel").addEventListener("change",event=>{if(!voiceSettingsDraft)return;voiceSettingsDraft.advisorModelId=event.target.value;const model=analystModels.find(value=>value.id===event.target.value);voiceSettingsDraft.advisorReasoningEffort=model?.supportedReasoningEfforts?.includes(voiceSettingsDraft.advisorReasoningEffort)?voiceSettingsDraft.advisorReasoningEffort:model?.defaultReasoningEffort||model?.supportedReasoningEfforts?.[0]||"high";render();});
  byId("advisorEffort").addEventListener("change",event=>{if(voiceSettingsDraft)voiceSettingsDraft.advisorReasoningEffort=event.target.value;});
  byId("advisorAnalystModel").addEventListener("change",event=>{if(!voiceSettingsDraft)return;voiceSettingsDraft.analystModelId=event.target.value;const model=analystModels.find(item=>item.id===event.target.value);voiceSettingsDraft.analystReasoningEffort=model?.supportedReasoningEfforts?.includes(voiceSettingsDraft.analystReasoningEffort)?voiceSettingsDraft.analystReasoningEffort:(model?.defaultReasoningEffort||model?.supportedReasoningEfforts?.[0]||"high");render();});
  byId("advisorAnalystEffort").addEventListener("change",event=>{if(voiceSettingsDraft)voiceSettingsDraft.analystReasoningEffort=event.target.value;});
  for(const [type,id] of Object.entries({question:"advisorNotifyQuestion",error:"advisorNotifyError",completed:"advisorNotifyCompleted",started:"advisorNotifyStarted",stage:"advisorNotifyStage",progress:"advisorNotifyProgress","analysis-result":"advisorNotifyAnalysis"}))byId(id).addEventListener("change",event=>{if(voiceSettingsDraft)voiceSettingsDraft.notifications.speak[type]=event.target.checked;});
  byId("advisorNotifyDetail").addEventListener("change",event=>{if(voiceSettingsDraft)voiceSettingsDraft.notifications.detail=event.target.value;});
  byId("advisorWakePriority").addEventListener("change",event=>{if(voiceSettingsDraft)voiceSettingsDraft.notifications.wakePriority=event.target.value;});
  byId("advisorErrorAnalysis").addEventListener("change",event=>{if(voiceSettingsDraft)voiceSettingsDraft.notifications.errorAnalysis=event.target.value;});
  byId('advisorWakeTest').addEventListener('click',async()=>{if(!voiceSettingsDraft||wakeTesting)return;wakeTesting=true;wakeFeedback='Подключаю детектор…';render();try{const result=await api.voiceCommand({action:'test',settings:{...voiceSettingsDraft}});wakeFeedback=result.message||'';if(result.matched&&voiceSettingsDraft?.localWakeEngine==='vosk')voiceSettingsDraft.wakePhraseVerified=true;}catch(error){wakeFeedback=settingsError(error);}finally{wakeTesting=false;render();}});
  byId("advisorLiveFileScope").addEventListener("change",event=>updateBehavior({liveFileScope:event.target.value}).catch(refresh));
  byId("advisorAttachFolder").addEventListener("click",()=>api.attachFolder({expectedScopeRevision:state.scopes.revision}).catch(refresh));byId("advisorStop").addEventListener("click",()=>api.stop({role:roleChat.role,assignmentId:roleChat.role==="analyst"?roleChat.address:null}).catch(error=>showError(error.message)));
  byId("advisorRetention").addEventListener("change",event=>{const value=event.target.value;if(voiceSettingsDraft)voiceSettingsDraft.historyRetention={mode:value==="keepUntilDeleted"?"keepUntilDeleted":"autoDelete",...(value==="keepUntilDeleted"?{}:{periodMonths:Number(value)})};});
  byId("advisorExport").addEventListener("click",()=>api.exportTimeline().catch(error=>showError(error.message,{key:"operations.exportError"})));
  byId("advisorNewConversation").addEventListener("click",async()=>{try{await voiceRecorder?.cancel();if(!voiceArmed&&state.settings.conversationMode!=="codex")await fullStop();await api.newConversation();streamText="";setChatError("");await refresh();}catch(error){showError(error.message,{key:"operations.newConversationError"});}});
  for(const [kind,prefix]of [["document","advisorDocument"],["image","advisorImage"]]){byId(`${prefix}Model`).addEventListener("change",event=>{if(!voiceSettingsDraft)return;const model=analystModels.find(item=>item.id===event.target.value);voiceSettingsDraft.materialModels[kind]={modelId:event.target.value,effort:model?.defaultReasoningEffort||model?.supportedReasoningEfforts?.[0]||"high"};render();});byId(`${prefix}Effort`).addEventListener("change",event=>{if(voiceSettingsDraft)voiceSettingsDraft.materialModels[kind]={modelId:byId(`${prefix}Model`).value,effort:event.target.value};});}
  byId("advisorAttachMaterials").addEventListener("click",async()=>{try{const key=roleChat.key(),target=roleChat.role==="analyst"?{assignmentId:roleChat.address}:roleChat.role==="executor"?{workItemId:roleChat.address}:{projectId:roleChat.projectId};const result=await api.attachMaterials(target);if(result.added?.length){const text=`Прикреплены материалы: ${result.added.map(item=>`${item.name} (ID: ${item.id})`).join(", ")}.`;if(key===roleChat.key())input.value+=`${input.value?"\n":""}${text}`;else roleChat.drafts.set(key,`${roleChat.drafts.get(key)||""}\n${text}`.trim());await refresh();}}catch(error){showError(`Не удалось прикрепить материалы: ${error.message}`);}});
  byId("advisorFullReset").addEventListener("click",async()=>{
    try{
      const preview=await api.previewFullReset();
      if(preview.blocked){showError("",{key:"operations.resetBlocked"});return;}
      if(!window.confirm(presentation("operations.resetConfirm")))return;
      await voiceRecorder?.cancel();
      await api.confirmFullReset({previewId:preview.previewId,scopeDigest:preview.scopeDigest,decision:"confirm"});
      await refresh();
    }catch(error){showError(error.message,{key:"operations.resetError"});}
  });
  const selectRole=async event=>{const button=event.target.closest("button[data-role]");if(!button)return;await voiceRecorder?.cancel();roleChat.switch(button.dataset.role);activeTab="chat";renderedTab=null;render();saveChatPreference();};byId("advisorRoles").addEventListener("click",selectRole);byId("advisorTopRoles").addEventListener("click",selectRole);
  byId("advisorModes").addEventListener("click",async event=>{const button=event.target.closest("button[data-mode]");if(!button||button.disabled||modeSwitching||button.dataset.mode===state.settings.conversationMode)return;const expectedRevision=state.settings.revision;modeSwitching=true;render();try{await voiceRecorder?.cancel();await closeForModeChange();await queueSetting(()=>api.setBehavior({conversationMode:button.dataset.mode,localWakeEnabled:false,expectedRevision}));await refresh();}catch(error){showError(error.code==="STALE_REVISION"?settingsError(error):error.message,{key:"operations.modeError"});}finally{modeSwitching=false;render();}});
  voiceSettings.addEventListener("click",event=>{const button=event.target.closest("button[data-rule-tab]");if(!button)return;setVoiceSettingsOpen(false);activeTab=button.dataset.ruleTab;renderedTab=null;render();});
  byId("advisorComposer").addEventListener("submit",async event=>{event.preventDefault();const text=input.value.trim();if(!text||manualSubmitting)return;if(roleChat.role!=="advisor"&&activeTab==="chat"){try{await roleChat.send(text);}catch(error){showError(`Ошибка: ${error.message}`);}return;}const key=roleChat.key(),projectId=roleChat.projectId;manualSubmitting=true;render();try{await api.enqueueMessage({role:"advisor",clientMessageId:crypto.randomUUID(),text,projectId});if(key===roleChat.key()&&input.value.trim()===text){input.value="";roleChat.drafts.delete(key);}else if(roleChat.drafts.get(key)?.trim()===text)roleChat.drafts.delete(key);}catch(error){showError(`Ошибка: ${error.message}`);}finally{manualSubmitting=false;render();}});
  input.addEventListener("keydown",event=>{if(event.isComposing||event.keyCode===229||event.repeat)return;if(!window.SharedChatView&&event.key==="Enter"&&!event.shiftKey){event.preventDefault();byId("advisorComposer").requestSubmit();}});cabinet.addEventListener("keydown",event=>{if(event.key==="Escape"){event.preventDefault();if(!voiceSettings.hidden)setVoiceSettingsOpen(false);else close();}});cabinet.addEventListener("click",event=>{if(event.target===cabinet&&voiceSettings.hidden)close();});
  // Repaint retained chat cards only; language changes never send or reorder events.
  window.CanvasI18n.subscribe(()=>{if(state&&activeTab==="chat"&&roleChat.role==="advisor")renderChat();});
  api.subscribe(acceptState);
  const handledAudioEvents=new Set(),pendingSpeech=new Map(),presentedNotifications=new Set();
  api.subscribeMessage?.(value=>{
    if(chatState.acceptMessage(value)){render();ackPresentedNotifications();}
    if(value.event?.kind==="system")setTimeout(()=>{render();ackPresentedNotifications();flushSpeech();},Math.max(0,(chatState.presentationAt.get(value.event.eventId)||Date.now())-Date.now())+1);
    const pending=pendingSpeech.get(value.event?.eventId);
    if(pending){pendingSpeech.delete(value.event.eventId);deliverSpeech(pending);}
  });
  function deliverSpeech(event){}
  function ackPresentedNotifications(){
    for(const event of chatState.conversationEvents()){
      const sourceId=event.sourceRefs?.find(ref=>ref.kind==="canvas-attention")?.sourceId;
      if(!sourceId||presentedNotifications.has(sourceId))continue;
      presentedNotifications.add(sourceId);
      void api.acknowledgeNotification?.({sourceId,conversationEpoch:state.conversationEpoch,accountGeneration:state.accountGeneration}).catch(()=>{presentedNotifications.delete(sourceId);});
    }
  }
  function flushSpeech(){}
  

  api.subscribeStream(event=>{if(chatState.acceptCodexStream(event))render();});
  api.subscribeLiveTranscript(event=>{if(event.role==="user"&&event.delta)window.AdvisorTts.setInputSpeaking(true);chatState.acceptTranscript(event);render();});
  
    let voiceStateSignature='';
  function acceptVoiceState(value){
    byId('advisorOverlayToggle').setAttribute('aria-pressed',String(value.overlayEnabled===true));
    const {inputLevel:level,...stable}=value,signature=JSON.stringify(stable);inputLevel=level||0;if(signature===voiceStateSignature){renderAudioDiagnostics();return;}voiceStateSignature=signature;
    localDictation.enabled=Boolean(value.local?.enabled);localDictationState=value.local||{enabled:false};localDictationStarting=Boolean(value.connecting&&value.mode==='codex-wake');
    voiceArmed=Boolean(value.voiceArmed);sleeping=Boolean(value.sleeping);wakeReady=Boolean(value.wakeReady);liveSessionId=value.liveSessionId||null;liveStarting=Boolean(value.connecting&&value.mode==='live');liveClosing=Boolean(value.closing);audioSettings=value.audioSettings||null;inputLevel=value.inputLevel||0;
    if(value.feedback)wakeFeedback=value.feedback;if(value.error&&(errorCaption||value.error!==errorText))setChatError(value.error);
    if(state)render();
  }
  byId('advisorOverlayToggle').addEventListener('click',()=>void api.overlayCommand({action:'toggle'}).catch(error=>showError(error.message)));api.subscribeOpenChat(()=>void open('chat'));
  api.subscribeVoiceState(acceptVoiceState);void api.getVoiceState().then(acceptVoiceState).catch(()=>{});
  let restoredChatGeneration=null,restoredChatKey=null,persistedChatSignature='',chatPreferenceTimer=null;
  async function restoreChatPreference(){
    if(!state)return;const generation=state.accountGeneration;
    try{const preferences=await api.getUiPreferences();if(state.accountGeneration!==generation||restoredChatGeneration===generation&&restoredChatKey===preferences.accountKey)return;const chat=preferences.lastChat,entries=state.documents.assignments.entries,projects=new Set(state.overview.projects.map(p=>p.projectId));
      if(chat&&['advisor','analyst','executor'].includes(chat.role)&&(!chat.projectId||projects.has(chat.projectId))&&(chat.role==='advisor'||entries.some(e=>e.id===chat.address&&(chat.role==='analyst'?e.kind==='advisor-analysis':e.kind==='work-item')))){
        roleChat.restore(chat);
      }
      restoredChatGeneration=generation;restoredChatKey=preferences.accountKey;persistedChatSignature='';void api.voiceCommand({action:"address",projectId:roleChat.projectId}).catch(()=>{});
    }catch(error){showError('Не удалось восстановить выбранный чат: '+settingsError(error));}
  }
  function saveChatPreference(){
    if(!state||restoredChatGeneration!==state.accountGeneration)return;const chat={role:roleChat.role,address:roleChat.address,threadId:roleChat.threadId||null,projectId:roleChat.projectId},signature=JSON.stringify(chat);if(signature===persistedChatSignature)return;void api.voiceCommand({action:'address',projectId:roleChat.projectId}).catch(()=>{});persistedChatSignature=signature;clearTimeout(chatPreferenceTimer);const generation=state.accountGeneration;
    chatPreferenceTimer=setTimeout(()=>{void api.saveUiPreferences({chat,expectedAccountGeneration:generation}).catch(()=>{persistedChatSignature='';});},150);
  }

  mountSharedComposer();
  byId("advisorCapsule").hidden=false;refresh();
})();


