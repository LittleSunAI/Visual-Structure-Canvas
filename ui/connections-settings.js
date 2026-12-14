(function(){
  "use strict";
  const api=window.desktopAPI?.connections;if(!api)return;
  const tr=(key,fallback,args={})=>window.CanvasI18n?.getState().applied?window.CanvasI18n.t(key,args):fallback;
  const providers={
    openai:{title:"OpenAI",input:document.getElementById("connectionOpenAIKey"),save:document.getElementById("connectionOpenAISave"),remove:document.getElementById("connectionOpenAIDelete"),status:document.getElementById("connectionOpenAIStatus")},
    openrouter:{title:"OpenRouter",input:document.getElementById("connectionOpenRouterKey"),save:document.getElementById("connectionOpenRouterSave"),remove:document.getElementById("connectionOpenRouterDelete"),status:document.getElementById("connectionOpenRouterStatus")}
  };
  const message=document.getElementById("connectionsSettingsMessage");
  const approvalInput=document.getElementById("implementationModelApproval");
  const approvalModel=document.getElementById("implementationModelApprovalModel");
  const approvalStatus=document.getElementById("implementationModelApprovalStatus");
  const approvalApi=window.desktopAPI?.implementationMap;
  const currentProjectId=()=>window.desktopAPI?.workspace?.binding?.()?.projectId||null;
  let approvalProjectId=null,approved=false,approvalOptions=[],approvalDrafts=new Map(),approvalSaved=new Map();
  let state=null,loadPromise=null,busy=false;
  let messageBinding=null;
  const setMessage=(text,tone="")=>{messageBinding?.();messageBinding=null;message.textContent=text||"";message.dataset.tone=tone;message.hidden=!text;};
  const setLocalizedMessage=(key,fallback,args={},tone="")=>{setMessage(tr(key,fallback,args),tone);if(window.CanvasI18n?.getState().applied)messageBinding=window.CanvasI18n.bind(message,key,{args});};
  function render(next=state,{preserveDrafts=false}={}){
    if(!next)return;const drafts=preserveDrafts?Object.fromEntries(Object.entries(providers).map(([id,item])=>[id,item.input.value])):{};state=next;
    for(const [id,controls] of Object.entries(providers))controls.input.value=drafts[id]||"";
    renderLabels(next);
  }
  function renderLabels(next){
    if(!next)return;
    for(const [id,controls] of Object.entries(providers)){
      const configured=Boolean(next.providers?.[id]?.configured);
      controls.input.placeholder=configured?tr('connections.keyPlaceholder',"Ключ сохранён и зашифрован — вставьте новый для замены"):id==="openai"?"sk-…":"sk-or-…";
      controls.status.textContent=configured?tr('connections.keySaved',"Ключ сохранён"):tr('connections.disconnected',"Не подключено");
      controls.status.dataset.configured=String(configured);
      controls.save.textContent=configured?tr('connections.replace',"Заменить"):tr('action.save',"Сохранить");
      controls.remove.disabled=!configured;
    }
  }
  function renderApproval(){
    const selected=approvalModel.value;
    approvalModel.disabled=!approvalProjectId||busy||!approvalOptions.length;
    approvalInput.disabled=!approvalProjectId||!selected||busy;
    approved=approvalSaved.get(selected)===true;
    approvalInput.checked=approvalDrafts.has(selected)?approvalDrafts.get(selected):approved;
    const original=approvalProjectId?`Проект: ${approvalProjectId}. ${selected?`Модель: ${selected}. Разрешение ${approved?"сохранено":"не предоставлено"}.`:"Нет совместимых моделей в каталоге."}`:"Выберите проект, чтобы управлять разрешением.";
    approvalStatus.textContent=tr(!approvalProjectId?'connections.selectProject':!selected?'connections.noCompatible':approved?'connections.approvalSaved':'connections.approvalMissing',original,{project:approvalProjectId,model:selected});
  }
  async function load(){
    if(loadPromise)return loadPromise;
    loadPromise=(async()=>{try{
      const projectId=currentProjectId();
      const [connections,models]=await Promise.all([api.getState(),projectId&&approvalApi?.listModels
        ?approvalApi.listModels(projectId):null]);
      if(currentProjectId()!==projectId)throw new Error(tr('connections.projectChanged',"Выбранный проект изменился. Откройте настройки заново."));
      if(projectId&&models?.ok!==true)throw new Error(tr('connections.catalogFailed',"Не удалось загрузить каталог моделей."));
      render(connections,{preserveDrafts:true});
      approvalProjectId=projectId;
      approvalOptions=(models?.value?.options||[]).filter(item=>item.compatible===true);
      approvalSaved=new Map(approvalOptions.map(item=>[item.modelId,item.approvedForProject===true]));
      approvalDrafts=new Map();
      const previous=approvalModel.value;
      approvalModel.replaceChildren(...approvalOptions.map(item=>new Option(item.label,item.modelId)));
      if(approvalOptions.some(item=>item.modelId===previous))approvalModel.value=previous;
      renderApproval();setMessage("");return state;
    }catch(error){approvalProjectId=null;approved=false;approvalOptions=[];renderApproval();setMessage(error?.message||tr('connections.loadFailed',"Не удалось загрузить подключения."),"error");throw error;}finally{loadPromise=null;}})();
    return loadPromise;
  }
  async function save(provider){
    if(busy)return false;
    const controls=providers[provider],key=controls.input.value,drafts=Object.fromEntries(Object.entries(providers).map(([id,item])=>[id,item.input.value]));
    if(!key.trim()){setLocalizedMessage('connections.insertKey',`Вставьте API-ключ ${controls.title}.`,{provider:controls.title},"error");controls.input.focus();return false;}
    busy=true;controls.save.disabled=true;setLocalizedMessage('connections.savingKey',`Сохраняю ключ ${controls.title}…`,{provider:controls.title},"");
    try{render(await api.save({provider,apiKey:key}));for(const [id,value] of Object.entries(drafts))if(id!==provider)providers[id].input.value=value;setLocalizedMessage('connections.savedKey',`API-ключ ${controls.title} сохранён и будет загружаться при каждом запуске.`,{provider:controls.title},"success");return true;}
    catch(error){setMessage(error?.message||tr('connections.saveKeyFailed',`Не удалось сохранить ключ ${controls.title}.`,{provider:controls.title}),"error");return false;}
    finally{busy=false;controls.save.disabled=false;}
  }
  async function remove(provider){
    if(busy)return false;
    const controls=providers[provider];
    if(!confirm(tr('connections.deleteConfirm',`Удалить сохранённый API-ключ ${controls.title}?`,{provider:controls.title})))return false;
    busy=true;controls.remove.disabled=true;setLocalizedMessage('connections.deletingKey',`Удаляю ключ ${controls.title}…`,{provider:controls.title},"");
    try{render(await api.remove({provider}));setLocalizedMessage('connections.deletedKey',`API-ключ ${controls.title} удалён.`,{provider:controls.title},"success");return true;}
    catch(error){setMessage(error?.message||tr('connections.deleteKeyFailed',`Не удалось удалить ключ ${controls.title}.`,{provider:controls.title}),"error");return false;}
    finally{busy=false;controls.remove.disabled=false;}
  }
  async function saveDrafts(){
    const drafts=Object.entries(providers).map(([provider,controls])=>({provider,controls,key:controls.input.value})).filter(item=>item.key.trim());
    if(approvalModel.value)approvalDrafts.set(approvalModel.value,approvalInput.checked);
    const changed=Boolean(approvalProjectId&&[...approvalDrafts].some(([id,value])=>value!==approvalSaved.get(id)));
    if(!drafts.length&&!changed)return;
    if(busy)throw new Error(tr('connections.saveBusy',"Сохранение API-ключа уже выполняется."));
    if(changed&&currentProjectId()!==approvalProjectId)throw new Error(tr('connections.projectChanged',"Выбранный проект изменился. Откройте настройки заново."));
    busy=true;approvalInput.disabled=true;for(const item of drafts)item.controls.save.disabled=true;
    try{
      for(const item of drafts)state=await api.save({provider:item.provider,apiKey:item.key});
      if(changed){
        if(currentProjectId()!==approvalProjectId)throw new Error(tr('connections.projectChanged',"Выбранный проект изменился. Откройте настройки заново."));
        for(const [modelId,value] of approvalDrafts)if(value!==approvalSaved.get(modelId)){
          const result=await approvalApi.setProjectApproval({projectId:approvalProjectId,modelId,approved:value});
          if(result?.ok!==true||result.value?.projectId!==approvalProjectId||
            result.value.modelId!==modelId||result.value.approved!==value)
            throw new Error(tr('connections.approvalFailed',"Не удалось сохранить разрешение для проекта."));
          approvalSaved.set(modelId,value);
        }
        approvalDrafts.clear();
      }
      if(drafts.length)render(state);
      renderApproval();setLocalizedMessage('connections.saved',"Подключения и разрешение проекта сохранены.",{},"success");
    }
    catch(error){setMessage(error?.message||tr('connections.saveFailed',"Не удалось сохранить API-ключ."),"error");throw error;}
    finally{busy=false;renderApproval();for(const item of drafts)item.controls.save.disabled=false;}
  }
  function resetDraft(){for(const controls of Object.values(providers))controls.input.value="";approvalDrafts.clear();renderApproval();setLocalizedMessage('connections.draftsCleared',"Введённые, но не сохранённые значения очищены.",{},"");}
  function cancelDraft(){for(const controls of Object.values(providers))controls.input.value="";approvalDrafts.clear();renderApproval();setMessage("");if(state)render(state);}
  approvalModel.addEventListener("change",renderApproval);
  approvalInput.addEventListener("change",()=>approvalDrafts.set(approvalModel.value,approvalInput.checked));
  for(const [provider,controls] of Object.entries(providers)){
    controls.save.addEventListener("click",()=>void save(provider));
    controls.remove.addEventListener("click",()=>void remove(provider));
    controls.input.addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();void save(provider);}});
  }
  window.connectionsSettingsController={load,saveDrafts,resetDraft,cancelDraft,hasChanges:()=>Object.values(providers).some(item=>Boolean(item.input.value.trim()))||[...approvalDrafts].some(([id,value])=>approvalSaved.get(id)!==value),isLoading:()=>Boolean(loadPromise)};
  window.CanvasI18n?.subscribe(()=>{renderLabels(state);renderApproval();});
})();
