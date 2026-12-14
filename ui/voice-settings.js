(function(){
  "use strict";
  const api=window.desktopAPI?.voice;if(!api)return;
  const $=id=>document.getElementById(id),panel=$("interfaceSettingsPanelVoice"),provider=$("voiceProvider"),language=$("voiceLanguage"),microphone=$("voiceMicrophone"),refreshMicrophones=$("voiceRefreshMicrophones"),glossary=$("voiceGlossary"),localModel=$("voiceLocalModel"),localActions=$("voiceLocalModelActions"),openaiModel=$("voiceOpenAIModel"),openrouterModel=$("voiceOpenRouterModel"),openrouterRefresh=$("voiceOpenRouterRefresh"),message=$("voiceSettingsMessage");
  let state=null,loading=false,loadPromise=null,savedDraft=null;
  const tr=(key,fallback,args={})=>window.CanvasI18n?.getState().applied?window.CanvasI18n.t('voice.'+key,args):fallback;
  const bind=(node,key,options)=>window.CanvasI18n?.getState().applied?window.CanvasI18n.bind(node,key,options):()=>{};
  const localModelLabels={'base-q5_1':'voice.model.base','small-q5_1':'voice.model.small'};
  const openaiModelLabels={'gpt-transcribe':'voice.model.gptTranscribe','gpt-4o-mini-transcribe':'voice.model.gptMiniTranscribe'};
  let messageBinding=null;
  provider.replaceChildren(...[["codex","ChatGPT — аккаунт Codex"],["local","Локальное распознавание"]].map(([value,label])=>{const item=document.createElement("option");item.value=value;item.textContent=label;return item;}));
  const setMessage=(text,tone="")=>{messageBinding?.();messageBinding=null;message.removeAttribute('title');message.textContent=text||"";message.dataset.tone=tone;message.hidden=!text;};
  const setKnownMessage=(key,fallback,args={},tone='')=>{setMessage(tr(key,fallback,args),tone);messageBinding=bind(message,'voice.'+key,{args});};
  function setKnownError(key,fallback,error,{reveal=false}={}){
    setKnownMessage(key,fallback,{},'error');
    if(error?.message)message.title=error.message;
    if(reveal&&message.getClientRects().length)message.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function localize(){
    if(!window.CanvasI18n?.getState().applied)return;
    for(const [control,key]of [[provider,'recognition'],[localModel,'localModel'],[openaiModel,'openaiModel'],[openrouterModel,'openrouterModel'],[language,'language'],[microphone,'microphone'],[glossary,'glossary']])bind(control.closest('label')?.querySelector('.interface-setting-head strong'),'voice.'+key);
    bind(provider.closest('label')?.querySelector('small'),'voice.localPrivacy');bind(microphone.closest('label')?.querySelector('small'),'voice.microphoneHelp');bind(glossary.closest('label')?.querySelector('small'),'voice.glossaryHelp');bind(glossary,'voice.glossaryPlaceholder',{attribute:'placeholder'});
    for(const item of provider.options)if(['codex','local'].includes(item.value))bind(item,'voice.provider.'+item.value);for(const item of language.options)if(['ru','auto'].includes(item.value))bind(item,'voice.language.'+item.value);
    for(const item of microphone.options){
      if(item.value==='default')bind(item,'voice.defaultMicrophone');
      else if(item.dataset.voiceSavedDevice)bind(item,'voice.savedMicrophone',{args:{id:item.value.slice(0,8)}});
      else if(item.dataset.voiceDeviceNumber)bind(item,'voice.unnamedMicrophone',{args:{number:item.dataset.voiceDeviceNumber}});
    }
    for(const [selector,key]of [['[data-voice-provider="openai"] .voice-privacy-note','openaiPrivacy'],['[data-voice-provider="openrouter"] .voice-privacy-note','openrouterPrivacy'],[':scope > .voice-privacy-note','recordingHelp']])bind(panel.querySelector(selector),'voice.'+key);
    for(const button of [refreshMicrophones,openrouterRefresh])bind(button,'action.refresh');
  }
  window.CanvasI18n?.subscribe(localize);localize();
  const option=(value,text,selected=false)=>{const item=document.createElement("option");item.value=value;item.textContent=text;item.selected=selected;return item;};
  function fill(select,items,selected,labels={}){
    select.replaceChildren(...items.map(item=>option(item.id,item.name,item.id===selected)));
    if(selected&&![...select.options].some(item=>item.value===selected))select.append(option(selected,selected,true));
    for(const choice of select.options){
      if(Object.hasOwn(labels,choice.value))window.CanvasI18n?.bind(choice,labels[choice.value]);
    }
  }
  function renderProviders(){for(const section of panel.querySelectorAll("[data-voice-provider]"))section.hidden=section.dataset.voiceProvider!==provider.value;}
  function statusText(value){if(value.state==="ready")return value.verified?tr('verified','Загружена и проверена'):tr('downloaded','Загружена');if(value.state==="downloading")return tr('downloading',`Загрузка ${Math.round((value.progress||0)*100)}%`,{percent:Math.round((value.progress||0)*100)});if(value.state==="corrupt")return tr('corrupt','Файл повреждён');return tr('missing','Не загружена');}
  function renderLocalActions(){
    const model=state?.catalog?.localModels?.find(item=>item.id===localModel.value);if(!model)return localActions.replaceChildren();const status=model.status||{state:"missing"},label=document.createElement("span"),primary=document.createElement("button"),secondary=document.createElement("button");label.className="voice-model-status";label.textContent=`${statusText(status)} · ${Math.round(model.bytes/1024/1024)} МБ`;
    primary.type="button";secondary.type="button";
    if(status.state==="downloading"){primary.textContent="Отменить загрузку";primary.onclick=async()=>{primary.disabled=true;try{await api.cancelModelDownload(model.id);}catch(error){primary.disabled=false;setKnownError('cancelFailed','Не удалось отменить загрузку.',error);}};secondary.hidden=true;}
    else if(status.state==="ready"){primary.textContent="Проверить";primary.onclick=()=>runModelAction(()=>api.verifyModel(model.id));secondary.textContent="Удалить";secondary.className="danger";secondary.onclick=()=>{const name=localModel.selectedOptions[0]?.textContent||model.name;if(confirm(tr('removeModel',`Удалить модель «${name}»?`,{name})))void runModelAction(()=>api.removeModel(model.id));};}
    else{primary.textContent=status.state==="corrupt"?"Скачать заново":"Скачать";primary.onclick=()=>runModelAction(()=>api.downloadModel(model.id));secondary.hidden=true;}
    localActions.replaceChildren(label,primary,secondary);
    bind(label,'voice.modelSize',{args:()=>({status:statusText(status),size:Math.round(model.bytes/1024/1024)})});bind(primary,'voice.'+(status.state==='downloading'?'cancelDownload':status.state==='ready'?'verify':status.state==='corrupt'?'redownload':'download'));if(status.state==='ready')bind(secondary,'action.delete');
  }
  function render(next=state,{preserveDraft=false}={}){
    if(!next)return;const draft=preserveDraft&&state?{settings:settingsFromControls()}:null;state=next;const settings=draft?.settings||next.settings;provider.value=settings.provider;language.value=settings.language;glossary.value=settings.glossary;fill(localModel,next.catalog.localModels,settings.localModelId,localModelLabels);fill(openaiModel,next.catalog.openaiModels,settings.openaiModelId,openaiModelLabels);fill(openrouterModel,next.catalog.openrouterModels,settings.openrouterModelId);selectMicrophone(settings.deviceId);renderProviders();renderLocalActions();if(!draft)savedDraft=JSON.stringify(settingsFromControls());
  }
  function selectMicrophone(selected){if(![...microphone.options].some(item=>item.value===selected)){const item=option(selected,selected==="default"?"Системный микрофон":`Сохранённый микрофон (${selected.slice(0,8)}…)`);if(selected!=='default')item.dataset.voiceSavedDevice='true';microphone.append(item);}microphone.value=selected;localize();}
  function applyDevices(devices){
    const selected=microphone.value||state?.settings?.deviceId||"default";
    const options=devices.filter(item=>item.deviceId).map(item=>{
      if(item.label)return option(item.deviceId,item.label);
      const choice=option(item.deviceId,`Микрофон ${item.number}`);
      choice.dataset.voiceDeviceNumber=String(item.number);
      return choice;
    });
    microphone.replaceChildren(option("default","Системный микрофон"),...options);
    selectMicrophone(selected);
  }
  async function refreshDevices(requestPermission=false){
    let stream=null;
    try{
      if(requestPermission)stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
      applyDevices(await window.VoiceAudio.microphoneDevices());
      if(requestPermission)setKnownMessage('devicesUpdated','Список микрофонов обновлён.',{},'success');
      return true;
    }catch(error){
      if(error?.name==='NotAllowedError')setKnownError('permissionDenied','Windows не разрешила доступ к микрофону.',error,{reveal:requestPermission});
      else setKnownError('devicesFailed','Не удалось получить список микрофонов.',error,{reveal:requestPermission});
      return false;
    }finally{
      for(const track of stream?.getTracks?.()||[])track.stop();
    }
  }
  async function runModelAction(action){if(loading)return;loading=true;setKnownMessage('modelWorking','Выполняю операцию с моделью…');try{render(await action(),{preserveDraft:true});setKnownMessage('modelDone','Операция с локальной моделью завершена.',{},'success');}catch(error){setKnownError('modelFailed','Операция с моделью не выполнена.',error,{reveal:true});}finally{loading=false;renderLocalActions();}}
  async function load(){if(loadPromise)return loadPromise;loadPromise=(async()=>{setKnownMessage('loading','Загружаю настройки…');try{state=await api.getState();render(state);if(await refreshDevices())setMessage("");return state;}catch(error){setKnownError('loadFailed','Не удалось загрузить настройки голоса.',error);throw error;}finally{loadPromise=null;}})();return loadPromise;}
  function settingsFromControls(){return {provider:provider.value,language:language.value,deviceId:microphone.value||"default",localModelId:localModel.value,openaiModelId:openaiModel.value,openrouterModelId:openrouterModel.value,glossary:glossary.value};}
  async function save(){
    if(!state)await load();else if(loadPromise)await loadPromise;
    setKnownMessage('saving','Сохраняю настройки…');state=await api.saveSettings({settings:settingsFromControls()});render(state);setMessage("");window.dispatchEvent(new CustomEvent("voice:settings-saved",{detail:state}));return state;
  }
  function resetDraft(){provider.value="local";language.value="ru";localModel.value="small-q5_1";openaiModel.value="gpt-transcribe";openrouterModel.value="openai/gpt-transcribe";glossary.value="";renderProviders();renderLocalActions();setKnownMessage('defaultsPrepared','Исходные голосовые настройки подготовлены. Ключи и модели не удаляются.');}
  async function refreshOpenRouter(){openrouterRefresh.disabled=true;setKnownMessage('loadingOpenRouter','Загружаю модели OpenRouter…');try{const result=await api.loadOpenRouterModels({}),selected=openrouterModel.value;fill(openrouterModel,result.models,selected);setKnownMessage('modelsFound',`Найдено моделей: ${result.models.length}.`,{count:result.models.length},'success');}catch(error){setKnownError('openrouterFailed','Не удалось загрузить модели OpenRouter.',error);}finally{openrouterRefresh.disabled=false;}}
  provider.addEventListener("change",renderProviders);localModel.addEventListener("change",renderLocalActions);refreshMicrophones.addEventListener("click",()=>void refreshDevices(true));openrouterRefresh.addEventListener("click",()=>void refreshOpenRouter());
  api.onModelProgress(progress=>{if(!state)return;const model=state.catalog.localModels.find(item=>item.id===progress.modelId);if(model){model.status=progress;renderLocalActions();}});window.addEventListener("voice:devices-changed",event=>applyDevices(event.detail||[]));window.addEventListener("voice:open-settings",()=>{document.getElementById("openInterfaceSettings")?.click();setTimeout(()=>document.getElementById("interfaceSettingsTabVoice")?.click(),0);});
  window.voiceSettingsController={load,save,resetDraft,hasChanges:()=>savedDraft!==null&&JSON.stringify(settingsFromControls())!==savedDraft,isLoading:()=>Boolean(loadPromise),cancelDraft:()=>{if(state)render(state);}};
})();
