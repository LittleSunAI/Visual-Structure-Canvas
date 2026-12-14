(() => {
  "use strict";
  const legacyApi=window.desktopAPI.workflow,controlApi=window.desktopAPI.controlCenter||null,tasksApi=window.desktopAPI.tasks,codexApi=window.desktopAPI.codex,$=id=>document.getElementById(id);
  let centerSessionId=null;
  const centerCommand=(type,taskId,payload={})=>{const card=(overview.tasks||[]).find(item=>item.id===taskId),selected=detail?.id===taskId?detail:null,commandPayload={...payload},revisionlessCommand=type==="pause-after-turn"||type==="interrupt"||type==="resolve-restart",expectedRunRevision=revisionlessCommand?null:commandPayload.expectedRunRevision??selected?.runRevision??card?.runRevision??null;delete commandPayload.expectedRunRevision;return controlApi.command(centerSessionId,{commandId:crypto.randomUUID(),centerSessionId,type,taskId,expectedTaskRevision:revisionlessCommand?null:selected?.revision??card?.taskRevision??null,expectedRunRevision,payload:commandPayload});};
  const api={
    overview:()=>controlApi?controlApi.overview(centerSessionId):legacyApi.overview(), detail:id=>controlApi?controlApi.detail(centerSessionId,id):legacyApi.detail(id), section:(id,name,options={})=>controlApi?controlApi.section(centerSessionId,id,name,options):legacyApi.detail(id),
    openSettings:()=>legacyApi.openSettings(),
    openTaskChat:id=>controlApi?centerCommand("open-task-chat",id):legacyApi.openTaskChat(id), start:id=>controlApi?centerCommand("start",id):legacyApi.start(id), continue:id=>controlApi?centerCommand("continue",id):legacyApi.continue(id),
    pauseAfterTurn:(id,enabled=true)=>controlApi?centerCommand("pause-after-turn",id,{enabled}):legacyApi.pauseAfterTurn(id,enabled), interrupt:id=>controlApi?centerCommand("interrupt",id):legacyApi.interrupt(id),
    restart:(id,expectedRunRevision=null)=>controlApi?centerCommand("restart",id,{expectedRunRevision}):legacyApi.restart(id,expectedRunRevision),
    resolveRestart:(id,intentId,confirmed)=>controlApi?centerCommand("resolve-restart",id,{intentId,confirmed}):legacyApi.resolveRestart(id,intentId,confirmed),
    close:id=>controlApi?centerCommand("close",id):legacyApi.close(id), resolveHumanCheck:(id,action)=>controlApi?centerCommand("human-check",id,{action}):legacyApi.resolveHumanCheck(id,action),
    commentHumanCheck:(id,comment)=>controlApi?centerCommand("human-comment",id,{comment}):legacyApi.commentHumanCheck(id,comment),
    updateStep:(id,stepNumber,text)=>controlApi?centerCommand("update-step",id,{stepNumber,text}):legacyApi.updateStep(id,stepNumber,text),
    updateRoute:(id,routeId,route)=>controlApi?centerCommand("update-route",id,{routeId,route}):legacyApi.updateRoute(id,routeId,route),
    selectStep:(id,stepId)=>controlApi?centerCommand("select-step",id,{stepId}):legacyApi.selectStep(id,stepId),
    verifyScope:(id,payload)=>controlApi?centerCommand("verify-scope",id,{payload}):legacyApi.verifyScope(id,payload), reanalyze:id=>controlApi?centerCommand("reanalyze",id):legacyApi.reanalyze(id),
    openMaterial:(id,reference)=>controlApi?controlApi.openMaterial(centerSessionId,id,reference):Promise.reject(new Error("Control Plane material API is unavailable")), subscribe:callback=>controlApi?controlApi.subscribe(callback):legacyApi.subscribe(callback)
  };
  const labels={preset:{fast:"Быстро",balanced:"Сбалансированно",deep:"Глубоко",custom:"Свой"},implementationMode:{whole:"Одним потоком",steps:"По смысловым шагам"},verificationLevel:{none:"Без проверки",quick:"Быстрая",work:"Рабочая",full:"Полная"},verificationParticipation:{ai:"Только ИИ",user_ai:"Пользователь + ИИ"},agentMode:{solo:"Solo",free:"Free"},accessMode:{readOnly:"Только чтение (legacy)",workspaceWrite:"Весь проект",fullAccess:"Полный доступ к компьютеру"}};
  const statusLabels={discussion:"Обсуждение",waiting:"Ждёт пересечения",running:"В работе",confirming:"Статус уточняется",recovering:"Восстановление",paused:"Пауза","needs-attention":"Требует внимания",closed:"Закрыто",completed:"Готово"};
  const statusKeys={discussion:"discussion",waiting:"awaitOverlap",running:"inProgress",confirming:"statusPending",recovering:"recovery",paused:"pause","needs-attention":"attention",closed:"closed",completed:"done"};
  const phaseKeys={discussion:"discussion",analysis:"aux.smartMemorySettings.phaseAnalysis",implementation:"implementation","step-verification":"stepCheckLabel","named-verification":"namedVerification","waiting-overlap":"overlapWait","final-verification":"finalVerification",paused:"pause","needs-attention":"attention",completed:"done",closed:"closed"};
  const auditCaptions={
    "audit-functional":["auditFunctional","Проверка работоспособности"],
    "audit-spec":["auditSpec","Проверка соответствия требованиям"],
    "audit-safety":["auditSafety","Проверка безопасности и целостности"],
    "audit-performance":["auditPerformance","Проверка производительности и ресурсов"],
    "verification-plan":["auditVerificationPlan","Дополнительная проверка по плану проверки"]
  };
  const routeNames={analysisPlan:"Анализ и план",execution:"Выполнение",verification:"Проверка"};
  const routeKeys={analysisPlan:"aux.smartMemorySettings.phaseAnalysis",execution:"aux.smartMemorySettings.phaseExecution",verification:"check"};
  const settingKeys={
    preset:{fast:"aux.smartMemorySettings.presetFast",balanced:"aux.smartMemorySettings.presetBalanced",deep:"aux.smartMemorySettings.presetDeep",custom:"aux.smartMemorySettings.presetCustom"},
    implementationMode:{whole:"aux.smartMemorySettings.implementationWhole",steps:"aux.smartMemorySettings.implementationSteps"},
    verificationLevel:{none:"noVerification",quick:"quickVerification",work:"workingVerification",full:"fullVerification"},
    verificationParticipation:{ai:"aux.smartMemorySettings.participationAi",user_ai:"aux.smartMemorySettings.participationUserAi"},
    accessMode:{readOnly:"historicReadOnly",workspaceWrite:"aux.smartMemorySettings.accessProject",fullAccess:"aux.smartMemorySettings.accessFull"}
  };
  let overview={tasks:[],counts:{},projectionHealth:{state:"loading",errors:[]}},selectedId=null,detail=null,activeTab="task",models=[],stepEditing=null,refreshing=false,refreshPending=false,loadGeneration=0,centerMode="managed",ordinaryOverview={threads:[],queues:[]},selectedOrdinaryThreadId=null,queueEditingId=null,ordinaryChatRefreshKey="",pendingRestart=null,restartResolving=false,lastEventEpoch=null,lastEventSequence=null,pendingLifecycleAction=null;
  const esc=value=>String(value??"").replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);
  const locale=window.CanvasAuxiliaryLocale,bindings=new WeakMap();
  const captionKey=part=>part.startsWith("aux.")?part:"aux.workflowCenter."+part;
  const captionText=(part,fallback,args)=>locale?.t(captionKey(part),args)??fallback;
  function setValue(node,value){
    if(!node)return;
    bindings.get(node)?.();
    bindings.delete(node);
    node.textContent=value;
  }
  function setCaption(node,part,fallback,args={}){
    if(!node)return;
    bindings.get(node)?.();
    if(locale)bindings.set(node,locale.bind(node,captionKey(part),args));
    else node.textContent=fallback;
  }
  function caption(part,fallback,args={},numericNames=[]){
    const markers=numericNames.length?` data-aux-number-args="${esc(numericNames.join(" "))}"`:"";
    const values=numericNames.length&&locale?locale.formatArgs(args,numericNames):args;
    return `<span data-aux-key="${captionKey(part)}" data-aux-args="${esc(JSON.stringify(args))}"${markers}>${esc(captionText(part,fallback,values))}</span>`;
  }
  function captionAttribute(attribute,part,fallback){
    const marker=attribute==="aria-label"?"aria":attribute;
    return `${attribute}="${esc(captionText(part,fallback))}" data-aux-${marker}="${captionKey(part)}"`;
  }
  function enumCaption(keys,value,fallback=value){
    return Object.hasOwn(keys,value)?caption(keys[value],fallback):esc(fallback);
  }
  function setEnum(node,keys,value,fallback=value){
    if(Object.hasOwn(keys,value))setCaption(node,keys[value],fallback);
    else setValue(node,fallback);
  }
  function settingCaption(name,value){
    const fallback=Object.hasOwn(labels[name],value)?labels[name][value]:value;
    return enumCaption(settingKeys[name]||{},value,fallback);
  }
  function auditCaption(id,title){
    const native=Object.hasOwn(auditCaptions,id)?auditCaptions[id]:null;
    return native&&title===native[1]?caption(...native):esc(title);
  }
  function sequenceCaption(item){
    const {id,title,phase}=item;
    if(id==="plan"&&phase==="analysis"&&title==="Составление и рецензия плана")
      return caption("planDraftReview",title);
    if((id==="implementation"||id==="step-direct-implementation")&&phase==="implementation"&&title==="Прямое выполнение поручения")
      return caption("directExecution",title);
    if(id==="step-whole-implementation"&&phase==="implementation"&&title==="Выполнение полного принятого плана")
      return caption("wholeAcceptedPlan",title);
    if(phase==="analysis"&&Number.isInteger(item.pass)&&id==="analysis-"+item.pass&&title==="Анализ задачи · проход "+item.pass)
      return caption("analysisPass",title,{pass:item.pass});
    return phase==="verification"?auditCaption(id,title):esc(title);
  }
  function setSetting(node,name,value){
    const fallback=Object.hasOwn(labels[name],value)?labels[name][value]:value;
    setEnum(node,settingKeys[name]||{},value,fallback);
  }
  function setButtonCaption(node,part,fallback){
    if(!node)return;
    const i18n=window.CanvasI18n;
    if(!i18n?.getState().applied){
      node.title=fallback;
      node.setAttribute("aria-label",fallback);
    }
    for(const attribute of ["title","aria-label"])i18n?.bind(node,captionKey(part),{attribute});
  }
  function setUsageSummary(running=0,overlap=0,capacity=0){
    setCaption($("activeCount"),"usageSummary",`${running} / пересечения ${overlap} / лимит ${capacity}`,{running,overlap,capacity});
  }
  const numericLocale=()=>window.CanvasI18n?.getState().applied?.locale==="en"?"en-US":"ru-RU";
  const fmtNumber=value=>Number(value||0).toLocaleString(numericLocale());
  const fmtTime=value=>{const ms=Number(value||0);if(!ms)return "—";const seconds=Math.round(ms/1000);return seconds<60?`${seconds} с`:`${Math.floor(seconds/60)} мин ${seconds%60} с`;};
  const fmtDate=value=>{const date=new Date(value);return Number.isNaN(date.getTime())?"—":date.toLocaleString(numericLocale());};
  function paintFormattedValues(){
    for(const node of document.querySelectorAll("time[data-workflow-date]")){
      node.textContent=fmtDate(node.dataset.workflowDate);
    }
    for(const node of document.querySelectorAll("[data-workflow-number]")){
      node.textContent=fmtNumber(node.dataset.workflowNumber);
    }
    if(detail?.usage)$("detailTokens").textContent=detail.usage.totalTokens?fmtNumber(detail.usage.totalTokens):"—";
    const total=overview.statistics?.usage?.totalTokens;
    $("sessionTokens").textContent=fmtNumber(total)||"—";
  }
  window.CanvasI18n?.subscribe(paintFormattedValues);
  function ordinaryThread(threadId){return (ordinaryOverview.threads||[]).find(item=>item.id===threadId)||null;}
  function ordinaryThreadName(threadId){const thread=ordinaryThread(threadId);return thread?.name||thread?.preview||threadId;}
  function renderOrdinary(){
    const search=$("ordinaryChatSearch").value.trim().toLowerCase();
    const threads=(ordinaryOverview.threads||[]).filter(thread=>!search||`${thread.name||""} ${thread.preview||""}`.toLowerCase().includes(search));
    const selected=ordinaryThread(selectedOrdinaryThreadId);
    $("ordinaryChatCount").textContent=String((ordinaryOverview.threads||[]).length);
    const chatList=$("ordinaryChatList");
    chatList.innerHTML=threads.length?threads.map(thread=>{
      const queued=(ordinaryOverview.queues||[]).filter(item=>item.threadId===thread.id).length;
      const displayName=thread.name||thread.preview;
      const name=displayName?esc(displayName):caption("unnamedChat","Новый чат");
      const queueCaption=queued?" · "+caption("queuedCount",`в очереди ${queued}`,{count:queued}):"";
      return `<article class="ordinary-chat-card${thread.id===selectedOrdinaryThreadId?" active":""}" data-ordinary-thread="${esc(thread.id)}"><button type="button" class="ordinary-chat-select" data-select-ordinary-thread="${esc(thread.id)}" aria-pressed="${thread.id===selectedOrdinaryThreadId}"><strong>${name}</strong><small>${esc(thread.preview||thread.id)}${queueCaption}</small></button><button type="button" class="ordinary-chat-open" data-open-ordinary-thread="${esc(thread.id)}" ${captionAttribute("title","openThisChat","Открыть этот чат")}>${caption("openChat","Открыть чат ↗")}</button></article>`;
    }).join(""):`<div class="empty-list">${caption("noOrdinaryChats","Обычных чатов пока нет")}</div>`;
    const queues=selectedOrdinaryThreadId?(ordinaryOverview.queues||[]).filter(item=>item.threadId===selectedOrdinaryThreadId):[];
    const name=selected?.name||selected?.preview;
    if(name)setValue($("ordinarySelectedTitle"),name);
    else if(selected)setCaption($("ordinarySelectedTitle"),"unnamedChat","Новый чат");
    else setCaption($("ordinarySelectedTitle"),"selectChat","Выберите чат слева");
    if(selected?.preview)setValue($("ordinarySelectedPreview"),selected.preview);
    else if(selected)setCaption($("ordinarySelectedPreview"),"selectedChatQueue","Чат выбран. Справа показана его очередь.");
    else setCaption($("ordinarySelectedPreview"),"previewChatQueue","Нажатие на карточку только покажет его очередь справа.");
    $("ordinaryOpenSelected").disabled=!selected;
    if(selected){
      const threadName=ordinaryThreadName(selected.id);
      setCaption($("ordinaryQueueTitle"),"namedQueue",`Очередь · ${threadName}`,{threadName});
    }else setCaption($("ordinaryQueueTitle"),"messageQueue","Очередь сообщений");
    if(queues.length)setCaption($("ordinaryQueueSummary"),"messageCount",`${queues.length} сообщ.`,{count:queues.length});
    else setCaption($("ordinaryQueueSummary"),"noMessages","Нет сообщений");
    const queueList=$("ordinaryQueueList");
    queueList.innerHTML=queues.length?queues.map((item,index)=>{
      const paused=item.paused?" · "+caption("queuePaused","приостановлена"):"";
      const message=item.text?esc(item.text):caption("attachmentsOnly","Сообщение с вложениями");
      const attachments=item.attachments?.length?`<div class="ordinary-queue-files">${item.attachments.map(file=>`<span class="ordinary-file-chip"${file.openPath?` data-path="${esc(file.openPath)}"`:""}>${file.kind==="image"?"🖼":"📎"} ${esc(file.name)}</span>`).join("")}</div>`:"";
      return `<article class="ordinary-queue-card" data-queue-id="${esc(item.id)}"><small>${index+1} · ${esc(ordinaryThreadName(item.threadId))}${paused}</small><strong>${message}</strong>${attachments}<div class="ordinary-queue-actions"><button type="button" data-queue-edit="${esc(item.id)}" ${captionAttribute("title","edit","Редактировать")}>✎</button><button type="button" data-queue-delete="${esc(item.id)}" ${captionAttribute("title","delete","Удалить")}>×</button></div></article>`;
    }).join(""):`<div class="empty-list">${caption("emptyQueue","Для выбранного чата очередь пуста")}</div>`;
    locale?.bindMarked(chatList);
    locale?.bindMarked(queueList);
  }
  async function loadOrdinary(){try{ordinaryOverview=await codexApi.ordinaryDispatcherOverview();if(selectedOrdinaryThreadId&&!ordinaryOverview.threads.some(item=>item.id===selectedOrdinaryThreadId))selectedOrdinaryThreadId=null;if(!selectedOrdinaryThreadId)selectedOrdinaryThreadId=ordinaryOverview.activeThreadId||ordinaryOverview.threads[0]?.id||null;renderOrdinary();if(queueEditingId)renderQueueEditFiles();}catch(error){toast(error?.message||"Не удалось загрузить обычные чаты");}}
  function setCenterMode(mode){centerMode=mode==="ordinary"?"ordinary":mode==="projectChecks"?"projectChecks":"managed";document.body.classList.toggle("ordinary-mode",centerMode==="ordinary");document.body.classList.toggle("project-checks-mode",centerMode==="projectChecks");$("managedSidebar").hidden=centerMode!=="managed";$("ordinarySidebar").hidden=centerMode!=="ordinary";$("projectChecksSidebar").hidden=centerMode!=="projectChecks";$("managedDispatcher").hidden=centerMode!=="managed";$("ordinaryDispatcher").hidden=centerMode!=="ordinary";$("projectChecksDispatcher").hidden=centerMode!=="projectChecks";$("managedModeTab").classList.toggle("active",centerMode==="managed");$("ordinaryModeTab").classList.toggle("active",centerMode==="ordinary");$("projectChecksModeTab").classList.toggle("active",centerMode==="projectChecks");$("managedModeTab").setAttribute("aria-pressed",String(centerMode==="managed"));$("ordinaryModeTab").setAttribute("aria-pressed",String(centerMode==="ordinary"));$("projectChecksModeTab").setAttribute("aria-pressed",String(centerMode==="projectChecks"));if(centerMode==="ordinary")loadOrdinary();if(centerMode==="projectChecks")window.ProjectChecksCenter?.refresh?.();}
  async function openOrdinaryThread(threadId){if(!threadId)return;try{await tasksApi.openThread(threadId);}catch(error){toast(error?.message||"Не удалось открыть чат");}}
  function renderQueueEditFiles(){
    const item=ordinaryOverview.queues.find(candidate=>candidate.id===queueEditingId);
    const host=$("queueEditFiles");
    host.innerHTML=item?.attachments?.length?item.attachments.map(file=>`<span class="queue-edit-file">${file.kind==="image"?"🖼":"📎"} ${esc(file.name)}<button type="button" data-remove-queue-file="${esc(file.id)}" ${captionAttribute("aria-label","removeFile","Убрать файл")}>×</button></span>`).join(""):`<small>${caption("noAttachments","Файлы не прикреплены")}</small>`;
    locale?.bindMarked(host);
  }
  function openQueueEditor(queueId){const item=ordinaryOverview.queues.find(candidate=>candidate.id===queueId);if(!item)return;queueEditingId=queueId;$("queueEditText").value=item.text||"";renderQueueEditFiles();$("queueEditDialog").showModal();$("queueEditText").focus();}
  function toast(message){const node=$("toast");node.textContent=message;node.hidden=false;clearTimeout(toast.timer);toast.timer=setTimeout(()=>{node.hidden=true;},4200);}
  function option(value,text,selected=false){return `<option value="${esc(value)}"${selected?" selected":""}>${esc(text)}</option>`;}
  function modelOptions(selected){const all=[{id:"tier:low",displayName:"Низкий уровень"},{id:"tier:medium",displayName:"Средний уровень"},{id:"tier:high",displayName:"Высокий уровень"},...models.filter(item=>!String(item.id).startsWith("tier:"))];if(selected&&!all.some(item=>item.id===selected))all.unshift({id:selected,displayName:selected});return all.map(item=>option(item.id,item.displayName||item.id,item.id===selected)).join("");}
  function effortValues(modelId){const values=(models.find(item=>item.id===modelId)?.supportedReasoningEfforts||[]).map(item=>item.reasoningEffort||item).filter(Boolean);return values.length?values:["low","medium","high","xhigh"];}
  function filteredTasks(){const search=$("search").value.trim().toLowerCase(),status=$("statusFilter").value;return overview.tasks.filter(task=>(!status||task.status===status)&&(!search||`${task.title} ${task.phaseLabel} ${task.id}`.toLowerCase().includes(search)));}
  function renderList(){
    const values=filteredTasks();$("taskCount").textContent=String(overview.tasks.length);
    const list=$("taskList");
    list.innerHTML=values.length?values.map(task=>{
      const stage=enumCaption(statusKeys,task.status,statusLabels[task.status]||task.status);
      const phase=task.phaseLabel?enumCaption(phaseKeys,task.phase,task.phaseLabel):stage;
      const active=task.id===overview.currentTaskId?`<span class="current-task-mark">${caption("taskActive","Активная")}</span>`:"";
      return `<article class="task-card${task.id===selectedId?" selected":""}${task.id===overview.currentTaskId?" current":""}" data-task-id="${esc(task.id)}"><div class="task-card-head"><i class="status-dot ${esc(task.status)}"></i><h3>${esc(task.title)}</h3>${active}</div><p>${phase}</p><div class="task-card-meta"><span>${esc(task.id)}</span><span>•</span><span>${stage}</span></div><div class="task-card-foot"><span>${settingCaption("preset",task.settings?.preset||"")}</span><time data-workflow-date="${esc(task.updatedAt)}">${esc(fmtDate(task.updatedAt))}</time></div></article>`;
    }).join(""):`<div class="empty-list">${overview.tasks.length?caption("noResults","Ничего не найдено"):caption("noManagedTasks","Управляемых задач пока нет")}</div>`;
    locale?.bindMarked(list);
  }
  function renderHeader(){
    const has=Boolean(detail);$("taskHeader").hidden=!has;$("emptyState").hidden=has;$("taskDetail").hidden=!has;
    for(const button of $("tabs").querySelectorAll("button"))button.disabled=!has;
    if(!has)return;
    setEnum($("detailStatus"),statusKeys,detail.status,statusLabels[detail.status]||detail.status);
    $("detailStatus").className=`status-pill ${detail.status}`;
    if(detail.operation)setValue($("detailPhase"),`${detail.operation.icon} ${detail.operation.explanation}`);
    else setEnum($("detailPhase"),phaseKeys,detail.phase,detail.phaseLabel||detail.phase);
    $("detailTitle").textContent=detail.title;
    $("detailDescription").textContent=`${detail.id} · run ${detail.runId} · revision ${detail.revision}/${detail.runRevision}`;
    setSetting($("detailPreset"),"preset",detail.settings.preset||"—");
    setSetting($("detailImplementation"),"implementationMode",detail.settings.implementationMode);
    setSetting($("detailVerification"),"verificationLevel",detail.settings.verificationLevel);
    setCurrentPass($("detailPass"));
    $("detailTokens").textContent=detail.usage.totalTokens?fmtNumber(detail.usage.totalTokens):"—";
    $("detailTime").textContent=fmtTime(detail.usage.durationMs);
  }
  function setCurrentPass(node){
    if(detail.status==="completed")setCaption(node,"done","Готово");
    else if(detail.currentPassLabel)setValue(node,detail.currentPassLabel);
    else setEnum(node,phaseKeys,detail.phase,detail.phaseLabel||"—");
  }
  function renderToolbar(){
    const running=detail&&["running","confirming","recovering","waiting"].includes(detail.status),startable=detail?.status==="discussion",continuable=detail&&["paused","needs-attention"].includes(detail.status),closed=detail&&["completed","closed"].includes(detail.status);
    const pauseScheduled=Boolean(detail?.pauseAfterCurrentTurn);$("activateTask").disabled=!detail;setButtonCaption($("activateTask"),"openTaskChat","Открыть чат задачи");$("startTask").disabled=!startable;$("continueTask").disabled=!continuable;$("pauseTask").disabled=!running||pauseScheduled;$("pauseTask").classList.toggle("is-scheduled",pauseScheduled);setButtonCaption($("pauseTask"),pauseScheduled?"pauseScheduled":"pauseAfterTurn",pauseScheduled?"Пауза после текущего хода уже запланирована":"Поставить на паузу после текущего хода");$("stopTask").disabled=!running;$("restartTask").disabled=!detail;$("closeTask").disabled=!detail||closed;
    setUsageSummary(overview.counts?.running,overview.counts?.waiting,overview.counts?.capacityWaiting);
    $("sessionTokens").textContent=fmtNumber(overview.statistics?.usage?.totalTokens)||"—";
    $("sessionTime").textContent=fmtTime(overview.statistics?.usage?.durationMs);
  }
  function settingsKv(settings){
    const nativeCheckLabels={spec:"План",functional:"Работоспособность",safety:"Безопасность",performance:"Ресурсы"};
    const checkKeys={spec:"plan",functional:"aux.smartMemorySettings.checkFunctional",safety:"legacySafety",performance:"resources"};
    const selected=(settings.finalChecks||[]).map(id=>enumCaption(checkKeys,id,nativeCheckLabels[id]||id)).join(" · ");
    const enabled=value=>value?caption("enabled","Вкл."):caption("aux.smartMemorySettings.commentaryOff","Выкл.");
    return `<div class="kv"><span data-aux-key="aux.workflowCenter.preset">Пресет</span><b>${settingCaption("preset",settings.preset)}</b><span data-aux-key="aux.workflowCenter.implementation">Внедрение</span><b>${settingCaption("implementationMode",settings.implementationMode)}</b><span data-aux-key="aux.workflowCenter.stepCheckLabel">Проверка шага</span><b>${enabled(settings.stepCheckEnabled)}</b><span data-aux-key="aux.workflowCenter.finalChecksLabel">Финальные проверки</span><b>${selected||caption("none","Нет")}</b><span data-aux-key="aux.workflowCenter.thinkerChecks">Проверки Мыслителя</span><b>${enabled(settings.plannerChecksEnabled)}</b><span data-aux-key="aux.workflowCenter.participationLabel">Участие</span><b>${settingCaption("verificationParticipation",settings.verificationParticipation)}</b><span data-aux-key="aux.workflowCenter.agentsLabel">Агенты</span><b>${settingCaption("agentMode",settings.agentMode)}</b><span data-aux-key="aux.workflowCenter.accessLabel">Доступ</span><b>${settingCaption("accessMode",settings.accessMode)}</b></div>`;
  }
  function runtimeText(value,fallback="—"){return value==null||value===""?fallback:String(value);}
  function renderRuntimeProjection(projection){
    if(!projection)return `<section class="panel runtime-projection"><h2 data-aux-key="aux.workflowCenter.runtimeState">Состояние control plane</h2><p class="section-note" data-aux-key="aux.workflowCenter.noRuntime">Для этой задачи пока нет связанного runtime-owned состояния.</p></section>`;
    const state=projection.state||{},revisions=projection.revisions||{},transfer=projection.transfer||{},assignment=projection.assignment,attempt=projection.attempt,candidate=projection.candidate,pipeline=projection.pipeline,wait=state.wait||{},conflict=state.conflict||{};
    if(state.lightweight){
      const flow=state.lightweight,current=flow.current||{},steps=flow.steps||[],audits=flow.audits||[],defects=flow.defects||[],cycles=flow.fixCycles||[],effects=state.fileEffects||[];
      const rows=(items,empty)=>items.length?items.map(item=>`<div class="runtime-row"><span>${esc(item.label)}</span><b>${esc(item.state)}</b><small>${esc(item.note||"—")}</small></div>`).join(""):`<div class="runtime-empty">${esc(empty)}</div>`;
      const stepRows=rows(steps.map(item=>({label:item.title||item.stepId,state:item.status,note:item.stepId})),"Шаги появятся после принятия плана.");
      const auditRows=rows(audits.map(item=>({label:`Аудит ${item.auditId}`,state:item.status,note:item.candidateVersion==null?"кандидат ещё не зафиксирован":`версия ${item.candidateVersion}`})),"Аудиты ещё не настроены.");
      const defectRows=rows(defects.map(item=>({label:item.defectId,state:item.status,note:`${item.basis}: ${item.problem}`})),"Открытых дефектов нет.");
      const effectRows=rows(effects.map(item=>({label:item.target,state:item.state,note:item.stepId||item.operation})),"Файловых эффектов ещё нет.");
      return `<section class="panel runtime-projection" data-runtime-projection="readonly"><div class="section-head"><div><h2 data-aux-key="aux.workflowCenter.lightExecution">Лёгкий контур выполнения</h2><p class="section-note" data-aux-key="aux.workflowCenter.runtimeReadOnly">READ-ONLY backend-проекция: UI ничего не вычисляет и не меняет переходы.</p></div><span class="runtime-readonly">${esc(flow.owner||"lightweight-dispatcher")}</span></div><div class="runtime-grid"><div><h3 data-aux-key="aux.workflowCenter.currentOperation">Текущая операция</h3><div class="runtime-kv"><span data-aux-key="aux.workflowCenter.task">Задача</span><b>${esc(flow.taskState)}</b><span data-aux-key="aux.workflowCenter.role">Роль</span><b>${esc(current.role||"dispatcher")}</b><span data-aux-key="aux.workflowCenter.operation">Операция</span><b>${esc(current.kind||"—")}</b><span data-aux-key="aux.workflowCenter.stepOrAudit">Шаг / аудит</span><b>${esc(current.stepId||current.auditId||"—")}</b><span data-aux-key="aux.workflowCenter.plan">План</span><b>${esc(flow.plan?.status||"—")}</b></div>${flow.pause?.reason?`<small class="runtime-note">Пауза: ${esc(flow.pause.reason)}</small>`:""}</div><div><h3 data-aux-key="aux.workflowCenter.steps">Шаги</h3><div class="runtime-list">${stepRows}</div></div><div><h3 data-aux-key="aux.workflowCenter.finalAudits">Финальные аудиты</h3><div class="runtime-list">${auditRows}</div></div><div><h3 data-aux-key="aux.workflowCenter.defectsAndFixCycles">Дефекты и циклы исправлений</h3><div class="runtime-kv"><span data-aux-key="aux.workflowCenter.openDefects">Открыто</span><b>${esc(defects.filter(item=>item.status!=="resolved").length)}</b><span>Fix cycles</span><b>${esc(cycles.length)}</b><span data-aux-key="aux.workflowCenter.candidateVersion">Версия кандидата</span><b>${esc(flow.candidateVersion??0)}</b></div><div class="runtime-list">${defectRows}</div></div><div><h3 data-aux-key="aux.workflowCenter.fileEffects">Файловые эффекты</h3><div class="runtime-list">${effectRows}</div></div><div><h3 data-aux-key="aux.workflowCenter.revisionsAndStats">Ревизии и статистика</h3><div class="runtime-kv"><span>Task / Run</span><b>${esc(runtimeText(revisions.task))} / ${esc(runtimeText(revisions.run))}</b><span>Requirements / SourceSet</span><b>${esc(runtimeText(revisions.requirements))} / ${esc(runtimeText(revisions.sourceSet))}</b><span>Plan</span><b>${esc(runtimeText(revisions.plan))}</b><span>Transfer</span><b>${esc(runtimeText(transfer.revision))}</b></div></div></div></section>`;
    }
    const findings=(projection.findings||[]).flatMap(item=>item.findings||[]),incidents=projection.incidents||[],flags=[state.safeHold?"SAFE_HOLD":null,conflict.active?"CONFLICT":null,wait.phase?`WAIT: ${wait.phase}`:null].filter(Boolean);
    const checkRows=(projection.verdicts||[]).length?(projection.verdicts||[]).map(item=>`<div class="runtime-row"><span>${esc(item.stage||"CHECK")}</span><b>${esc(item.status)}</b><small>${esc(item.attemptId||item.resultRef||"—")}</small></div>`).join(""):'<div class="runtime-empty" data-aux-key="aux.workflowCenter.noFinalPipeline">Финальный pipeline ещё не создан.</div>';
    return `<section class="panel runtime-projection" data-runtime-projection="readonly"><div class="section-head"><div><h2 data-aux-key="aux.workflowCenter.runtimeState">Состояние control plane</h2><p class="section-note" data-aux-key="aux.workflowCenter.lifecycleReadOnly">Только проекция RunState и execution ledger; UI и legacy-документы не записывают lifecycle.</p></div><span class="runtime-readonly">READ-ONLY</span></div>${flags.length?`<div class="runtime-flags">${flags.map(flag=>`<span>${esc(flag)}</span>`).join("")}</div>`:""}<div class="runtime-grid"><div><h3>Assignment / Attempt</h3><div class="runtime-kv"><span>Assignment</span><b>${esc(runtimeText(assignment?.assignmentId))}</b><span>Attempt</span><b>${esc(runtimeText(attempt?.attemptId))}</b><span>Role / stage</span><b>${esc(runtimeText(assignment?.recipientRole))} · ${esc(runtimeText(assignment?.stage))}</b><span>Generation</span><b>${esc(runtimeText(attempt?.generation))}</b><span>Mutability</span><b>${esc(runtimeText(assignment?.mutability))}</b></div></div><div><h3>Transfer / pending delta</h3><div class="runtime-kv"><span>Transfer revision</span><b>${esc(runtimeText(transfer.revision))}</b><span>Route</span><b>${esc(runtimeText(transfer.route))}</b><span>Pending delta</span><b>${esc(transfer.pendingDelta?.status||"NONE")} · ${esc(transfer.pendingDelta?.count||0)}</b><span>Idea lineage</span><b>${esc(runtimeText(transfer.ideaLineageId))}</b></div></div><div><h3>Wait / conflict / recovery</h3><div class="runtime-kv"><span>Canonical stage</span><b>${esc(runtimeText(state.canonicalStage))}</b><span>Run status</span><b>${esc(runtimeText(state.runStatus))}</b><span>Wait</span><b>${esc(wait.phase||wait.capacity?.reason||wait.human?.key||"NONE")}</b><span>Conflict</span><b>${esc(conflict.active?"ACTIVE":"NONE")}</b><span>Recovery</span><b>${esc(state.recovery?.state||"IDLE")}</b></div>${state.recovery?.reason?`<small class="runtime-note">${esc(state.recovery.reason)}</small>`:""}</div><div><h3>Revisions</h3><div class="runtime-kv"><span>Task / Run</span><b>${esc(runtimeText(revisions.task))} / ${esc(runtimeText(revisions.run))}</b><span>Requirements / SourceSet</span><b>${esc(runtimeText(revisions.requirements))} / ${esc(runtimeText(revisions.sourceSet))}</b><span>Plan / baseline</span><b>${esc(runtimeText(revisions.plan))} / ${esc(revisions.baseline?.revision??"—")}</b></div></div><div><h3>Candidate / verdict / evidence</h3><div class="runtime-kv"><span>Candidate</span><b>${esc(runtimeText(candidate?.candidateId))} · rev ${esc(runtimeText(candidate?.candidateRevision))}</b><span>Root hash</span><b class="runtime-hash">${esc(runtimeText(candidate?.projectFingerprint?.rootHash))}</b><span>Pipeline</span><b>${esc(runtimeText(pipeline?.pipelineId))} · ${esc(runtimeText(pipeline?.status))}</b><span>Evidence records</span><b>${esc(projection.evidence?.length||0)}</b></div><div class="runtime-list">${checkRows}</div></div><div><h3>Findings / incidents / result</h3><div class="runtime-kv"><span>Findings</span><b>${esc(findings.length)}</b><span>Incidents</span><b>${esc(incidents.length)}</b><span>Result snapshot</span><b>${esc(projection.resultSnapshot?.immutable?"IMMUTABLE":"NOT PUBLISHED")}</b></div>${findings.length?`<div class="runtime-list">${findings.slice(-4).map(item=>`<div class="runtime-row"><span>${esc(item.severity||"FINDING")}</span><b>${esc(item.criterion||"—")}</b><small>${esc(item.summary||"—")}</small></div>`).join("")}</div>`:""}${incidents.length?`<div class="runtime-list">${incidents.slice(-3).map(item=>`<div class="runtime-row"><span>INCIDENT</span><b>${esc(item.type||item.class||"—")}</b><small>${esc(item.incidentId||item.reason||"—")}</small></div>`).join("")}</div>`:""}</div></div></section>`;
  }
  function renderTask(){const blockers=detail.overlap?.blockers||[],progress=detail.planProgress||{completed:0,total:0};return `<div class="tab-stack"><div class="metric-grid"><article class="metric-card"><span data-aux-key="aux.workflowCenter.state">Состояние</span><strong>${enumCaption(statusKeys,detail.status,statusLabels[detail.status]||detail.status)}</strong><small>${enumCaption(phaseKeys,detail.phase,detail.phaseLabel)}</small></article><article class="metric-card"><span data-aux-key="aux.workflowCenter.planSteps">Шаги плана</span><strong>${esc(progress.completed)} / ${esc(progress.total)}</strong><small>${progress.currentStepId?caption("currentStep",`Текущий: ${progress.currentStepId}`,{step:progress.currentStepId}) :progress.total>0&&progress.completed===progress.total?caption("allStepsCompleted","Все шаги завершены"):caption("awaitStart","Ожидают запуска")}</small></article><article class="metric-card"><span data-aux-key="aux.workflowCenter.part">Часть</span><strong>${detail.status==="completed"?caption("done","Готово"):esc(detail.currentPassLabel||detail.phaseLabel||"—")}</strong><small>${detail.activeTurnId?`Turn ${esc(detail.activeTurnId)}`:caption("noActiveTurn","Нет активного turn")}</small></article><article class="metric-card"><span data-aux-key="aux.workflowCenter.tokens">Токены</span><strong data-workflow-number="${esc(detail.usage.totalTokens||0)}">${fmtNumber(detail.usage.totalTokens)||"—"}</strong><small>${caption("tokenCounts",`${fmtNumber(detail.usage.inputTokens)} вход · ${fmtNumber(detail.usage.outputTokens)} выход`,{input:detail.usage.inputTokens||0,output:detail.usage.outputTokens||0},["input","output"])}</small></article><article class="metric-card"><span data-aux-key="aux.workflowCenter.modelTime">Время модели</span><strong>${esc(fmtTime(detail.usage.durationMs))}</strong><small>${caption("turnsDone",`${Number(detail.usage.turns||0)} завершённых ходов`,{count:Number(detail.usage.turns||0)})}</small></article></div><div class="dashboard-grid"><section class="panel"><div class="section-head"><div><h2 data-aux-key="aux.workflowCenter.logicalTask">Логическая задача</h2><p class="section-note" data-aux-key="aux.workflowCenter.timelineExplanation">Разговор находится в общей task-timeline; worker contexts скрыты и изолированы.</p></div><button data-action="open-task-chat" class="primary" data-aux-key="aux.workflowCenter.openChatLabel">Открыть чат</button></div><div class="kv"><span data-aux-key="aux.workflowCenter.taskId">ID задачи</span><b>${esc(detail.id)}</b><span>Run</span><b>${esc(detail.runId)}</b><span>Task revision</span><b>${esc(detail.revision)}</b><span>Run revision</span><b>${esc(detail.runRevision)}</b><span>SourceSet revision</span><b>${esc(detail.sourceSetRevision)}</b><span>Plan revision</span><b>${esc(detail.planRevision||"—")}</b></div>${detail.capacityWait?`<div class="error-banner">Техническая очередь model-turns, позиция ${esc(detail.capacityWait.position||"—")}. Это не пересечение задач; запуск продолжится автоматически.</div>`:""}${blockers.length?`<div class="error-banner">Ожидание: ${esc(blockers.map(item=>item.area||item.ownerTaskId||JSON.stringify(item)).join(" · "))}</div>`:""}</section><section class="panel"><h2 data-aux-key="aux.workflowCenter.taskSettingsSnapshot">Snapshot настроек задачи</h2>${settingsKv(detail.settings)}<p class="section-note">${caption("stepVerificationDetail","Step verification:")} ${settingCaption("verificationLevel",detail.settings.stepVerificationLevel)} · ${caption("futurePartSettings","новые настройки действуют со следующей not-started part.")}</p></section></div></div>`;}
  function renderPlan(){
    const steps=detail.steps||[];
    const list=steps.length?`<ol class="plan-list">${steps.map(step=>`<li class="plan-step ${esc(step.status)}"><span class="step-index">${step.number}</span><div><div class="section-head"><div><strong>${esc(step.title)}</strong><small>${esc(step.id)} · ${esc(step.status==="completed"?"Выполнен":step.status==="active"?"Текущий":"Будущий")}</small></div><div>${step.selectable?`<button class="link-button" data-select-step="${esc(step.id)}">Запустить с шага</button>`:""}</div></div><p>${esc(step.text.slice(0,420))}${step.text.length>420?"…":""}</p></div></li>`).join("")}</ol>`:`<div class="empty-tab compact" data-aux-key="aux.workflowCenter.stepsNotAccepted">Смысловые шаги появятся после принятия PLAN.json и файлов groups/*.json.</div>`;
    return `<div class="tab-stack"><section class="panel"><div class="section-head"><div><h2 data-aux-key="aux.workflowCenter.unifiedPlan">Единый план задачи</h2><p class="workflow-path">${esc(detail.planPath)}</p></div></div>${list}<details><summary>${detail.planFormat==="json"?caption("planMap","Карта PLAN.json"):caption("fullPlanText","Полный текст плана")}</summary><pre class="code">${detail.planMarkdown?esc(detail.planMarkdown):caption("planMissing","План ещё не создан")}</pre></details></section></div>`;
  }
  function sequence(){return (detail?.workflowSequence||[]).map(item=>({...item,title:item.title||item.label||item.id,tab:item.tab||((item.phase||"")==="implementation"?"plan":(item.phase||"")==="verification"?"checks":"workflow"),note:item.note||item.phase||""}));}
  function renderSequence(){const items=sequence();if(detail)setCurrentPass($("taskSequenceSummary"));else setCaption($("taskSequenceSummary"),"chooseTask","Выберите задачу");$("taskSequenceContent").innerHTML=items.length?items.map((item,index)=>`<article class="sequence-stage ${esc(item.status)}${["active","running"].includes(item.status)?" active":""}" data-sequence-tab="${esc(item.tab)}"><span class="sequence-index">${index+1}</span><div class="sequence-body"><strong>${sequenceCaption(item)}</strong><small>${esc(item.note)}</small></div></article>`).join(""):'<div class="sequence-empty" data-aux-key="aux.workflowCenter.noActiveSequence">Нет активной последовательности</div>';locale?.bindMarked($("taskSequenceContent"));}
  function renderWorkflow(){const items=sequence();return `<div class="phase-grid"><section class="panel"><h2 data-aux-key="aux.workflowCenter.sequence">Последовательность</h2><div class="phase-list">${items.map((item,index)=>`<article class="phase-item ${esc(item.status)}"><i>${index+1}</i><div><strong>${sequenceCaption(item)}</strong><small>${esc(item.note)} · ${esc(item.status)}</small></div></article>`).join("")}</div></section><section class="panel"><h2 data-aux-key="aux.workflowCenter.completedModelTurns">Завершённые ходы модели</h2>${detail.turns.length?`<div class="data-list">${detail.turns.map(turn=>`<div class="data-row"><div><strong>${esc(turn.phase)}${turn.pass?` ${turn.pass}`:""}${turn.step?` · шаг ${turn.step}`:""}</strong><small>${esc(turn.turnId)}</small></div><div><strong>${esc(turn.modelId||"—")}</strong><small>${esc(turn.reasoningEffort||"—")} · ${fmtNumber(turn.usage?.totalTokens||0)} токенов</small></div><small>${esc(fmtTime(turn.durationMs))}</small></div>`).join("")}</div>`:'<div class="empty-tab compact" data-aux-key="aux.workflowCenter.noCompletedTurns">Завершённых ходов пока нет.</div>'}</section></div>`;}
  function renderChecks(){const projection=detail?.checksProjection||{items:[]};const checks=(projection.items||[]).map(item=>({id:item.id,actor:item.contractId||"ИИ",title:item.title||item.id,note:(item.evidence||[]).map(value=>typeof value==="string"?value:(value.ref||value.kind||JSON.stringify(value))).join(" · ")||"Проверка",state:item.state||"pending"}));return `<section class="panel"><h2 data-aux-key="aux.workflowCenter.stepAndResultChecks">Проверки шагов и результата</h2><div class="check-list">${checks.length?checks.map(check=>`<article class="check-row ${esc(check.state)}"><span class="check-actor">${esc(check.actor)}</span><div><strong>${auditCaption(check.id,check.title)}</strong><small>${esc(check.note)}</small></div><b>${esc(check.state)}</b></article>`).join(""):'<div class="empty-tab compact" data-aux-key="aux.workflowCenter.noCompletedCheckSections">Проверочные части ещё не завершались.</div>'}</div></section>`;}
  function renderModels(){const standard=Object.keys(routeNames).map(routeId=>{const route=detail.settings.routes[routeId],state=detail.routeState[routeId],efforts=effortValues(route.modelId);return `<article class="model-route-row" data-route-row="${routeId}"><div><strong>${caption(routeKeys[routeId],routeNames[routeId])}</strong><small>${caption("requestedModel",`Запрошено: ${route.modelId} · ${route.reasoningEffort}`,{model:route.modelId,effort:route.reasoningEffort})}</small>${state.actual?`<em>${caption("actualModel",`Фактически: ${state.actual.modelId} · ${state.actual.reasoningEffort}`,{model:state.actual.modelId,effort:state.actual.reasoningEffort})}</em>`:""}</div>${state.editable?`<label>Модель<select data-route-model="${routeId}">${modelOptions(route.modelId)}</select></label><label>Reasoning<select data-route-effort="${routeId}">${efforts.map(value=>option(value,value,value===route.reasoningEffort)).join("")}</select></label><button data-save-route="${routeId}">Применить</button>`:`<span class="route-locked" data-aux-key="aux.workflowCenter.phaseStarted">Фаза уже началась</span>`}</article>`;}).join(""),routeId="stepCheckProfile",route=detail.settings.stepCheckProfile||detail.settings.routes.execution,state=detail.stepCheckProfileState||{configured:route,editable:false,actual:null},efforts=effortValues(route.modelId),step=`<article class="model-route-row" data-route-row="${routeId}"><div><strong data-aux-key="aux.workflowCenter.postStepCheck">Проверка после шага</strong><small>${caption("separateModel",`Отдельный профиль: ${route.modelId} · ${route.reasoningEffort}`,{model:route.modelId,effort:route.reasoningEffort})}</small>${state.actual?`<em>${caption("actualNow",`Фактически сейчас: ${state.actual.modelId} · ${state.actual.reasoningEffort}`,{model:state.actual.modelId,effort:state.actual.reasoningEffort})}</em>`:""}</div>${state.editable?`<label>Модель<select data-route-model="${routeId}">${modelOptions(route.modelId)}</select></label><label>Reasoning<select data-route-effort="${routeId}">${efforts.map(value=>option(value,value,value===route.reasoningEffort)).join("")}</select></label><button data-save-route="${routeId}">Применить</button>`:`<span class="route-locked" data-aux-key="aux.workflowCenter.sectionStarted">Текущая часть уже началась</span>`}</article>`;return `<section class="panel"><h2 data-aux-key="aux.workflowCenter.taskRoutesAndStepCheck">Три маршрута задачи и проверка шага</h2><p class="section-note model-route-explanation" data-aux-key="aux.workflowCenter.taskSnapshotHelp">Snapshot задачи не зависит от общих настроек. Проверка после шага — отдельный профиль, а не четвёртый маршрут жизненного цикла.</p><div class="model-route-list">${standard}${step}</div></section>`;}
  function memoryRows(items,label){return items.length?items.map(item=>{const value=typeof item==="string"?item:(item.locator?.value||item.path||item.sourceId),openable=Boolean(item?.sourceId)&&(item.kind==="file"||item.locator?.scheme==="project-path"||item.locator?.scheme==="external-path");return `<div class="memory-row"><span>${esc(label)} · ${esc(item.kind||"")}${item.role?` · ${esc(item.role)}`:""}</span><b class="workflow-path">${esc(value)}</b>${openable?`<button data-open-source="${esc(item.sourceId)}">Открыть</button>`:""}${item.unresolved?`<em>Не разрешён: ${esc(item.unresolvedReason)}</em>`:""}</div>`;}).join(""):`<div class="empty-tab compact" data-aux-key="aux.workflowCenter.noEntries">Нет записей</div>`;}
  function renderMemory(){return `<div class="tab-stack"><section class="panel"><h2 data-aux-key="aux.workflowCenter.versionedTaskMemory">Версионированная память задачи</h2><div class="kv"><span>Requirement revision</span><b>${esc(detail.requirements?.activeRevision||1)}</b><span>SourceSet revision</span><b>${esc(detail.sourceSetRevision)}</b><span>Plan revision</span><b>${esc(detail.planRevision||"—")}</b><span>Conversation records</span><b>${esc(detail.timeline?.filter(item=>item.kind!=="status").length||0)}</b></div><div class="memory-row"><span>PLAN.json</span><b class="workflow-path">${esc(detail.planPath)}</b><button data-open-material="plan" data-aux-key="aux.workflowCenter.open">Открыть</button></div></section><section class="panel"><h2 data-aux-key="aux.workflowCenter.liveSourceReferences">SourceSet · живые locators</h2><div class="memory-group">${memoryRows(detail.sources||[],"Источник")}</div></section><section class="panel"><h2>Settings history</h2><pre class="code">${esc(JSON.stringify(detail.settingsHistory||[],null,2))}</pre></section></div>`;}
  function renderHistory(){return `<section class="panel"><div class="section-head"><div><h2 data-aux-key="aux.workflowCenter.workflowHistory">История workflow</h2><p class="workflow-path">${esc(detail.eventPath)}</p></div></div>${detail.events.length?detail.events.map(event=>`<div class="history-row"><time data-workflow-date="${esc(event.at)}">${esc(fmtDate(event.at))}</time><div><strong class="event-type">${esc(event.type)}</strong><div class="event-data">${esc(Object.entries(event).filter(([key])=>!["at","type","taskId"].includes(key)).map(([key,value])=>`${key}: ${typeof value==="object"?JSON.stringify(value):value}`).join(" · "))}</div></div></div>`).join(""):'<div class="empty-tab compact" data-aux-key="aux.workflowCenter.noEvents">Событий пока нет.</div>'}${detail.historyHasMore?'<button type="button" data-history-more data-aux-key="aux.workflowCenter.olderEvents">Показать более ранние события</button>':""}</section>`;}
  function renderResult(){const done=detail.status==="completed";return `<div class="tab-stack"><section class="result-state"><strong>${done?caption("taskCompleted","Задача завершена"):enumCaption(statusKeys,detail.status,statusLabels[detail.status]||detail.status)}</strong><p>${done?caption("resultProvenance","Финальный результат и evidence привязаны к exact requirement/source/plan revisions и видны в общей task-timeline."):`${caption("currentPhase","Текущая фаза")} ${enumCaption(phaseKeys,detail.phase,detail.phaseLabel)}. ${caption("runStateSource","Lifecycle truth хранится только в RunState.")}`}</p><button class="primary" data-action="open-task-chat" data-aux-key="aux.workflowCenter.openTaskChat">Открыть чат задачи</button></section>${detail.result?`<section class="panel"><pre class="code">${esc(JSON.stringify(detail.result,null,2))}</pre></section>`:""}${detail.error?`<section class="error-banner">${esc(JSON.stringify(detail.error))}</section>`:""}</div>`;}
  const renderers={task:renderTask,plan:renderPlan,workflow:renderWorkflow,checks:renderChecks,models:renderModels,memory:renderMemory,history:renderHistory,result:renderResult};
  const sectionForTab={task:"core",plan:"plan",workflow:"workflow",checks:"checks",models:"models",memory:"memory",history:"history",result:"result"};
  function mergeSection(base,name,section){if(!section)return base;const loaded=new Set(base.loadedSections||["core"]),errors={...(base.sectionErrors||{})};loaded.add(name);delete errors[name];if(name==="plan")return {...base,planPath:section.planPath,planFormat:section.planFormat||"json",planMarkdown:section.planMarkdown,steps:section.steps||[],planProgress:section.progress||base.planProgress,loadedSections:[...loaded],sectionErrors:errors};if(name==="workflow")return {...base,workflowSequence:section.sequence||[],cursor:section.cursor||base.cursor,runtimeProjection:section.runtime||base.runtimeProjection,operation:section.operation||base.operation,turns:section.turns||[],loadedSections:[...loaded],sectionErrors:errors};if(name==="checks")return {...base,checksProjection:{items:section.items||[],pendingHumanChecks:section.pendingHumanChecks||[],activeHumanCheck:section.activeHumanCheck||null},loadedSections:[...loaded],sectionErrors:errors};if(name==="models")return {...base,settings:section.settings||base.settings,routeState:section.routes||{},stepCheckProfileState:section.stepCheck||null,loadedSections:[...loaded],sectionErrors:errors};if(name==="memory")return {...base,requirements:section.requirements,sources:section.sources||[],sourcePaths:section.sourcePaths||[],settingsHistory:section.settingsHistory||[],sourceSetRevision:section.sourceSetRevision??base.sourceSetRevision,planRevision:section.planRevision??base.planRevision,planPath:section.planPath||base.planPath,loadedSections:[...loaded],sectionErrors:errors};if(name==="history")return {...base,eventPath:section.eventPath,events:section.events||[],turns:section.turns||[],timeline:section.timeline||[],historyCursor:section.nextCursor||null,historyHasMore:Boolean(section.hasMore),loadedSections:[...loaded],sectionErrors:errors};if(name==="result")return {...base,result:section.result,error:section.error,humanCheckResults:section.humanChecks||{},loadedSections:[...loaded],sectionErrors:errors};return {...base,loadedSections:[...loaded],sectionErrors:errors};}
  async function hydrateDetail(id,core,tabs=[activeTab]){let next={...core,loadedSections:["core"],sectionErrors:{}};const names=[...new Set(["workflow",...tabs.map(tab=>sectionForTab[tab])])].filter(name=>name&&name!=="core");const reads=await Promise.allSettled(names.map(name=>api.section(id,name)));reads.forEach((read,index)=>{const name=names[index];if(read.status==="fulfilled")next=mergeSection(next,name,read.value);else next={...next,sectionErrors:{...(next.sectionErrors||{}),[name]:String(read.reason?.message||read.reason)}};});return next;}
  async function loadTabSection(tab){const name=sectionForTab[tab];if(!detail||!name||name==="core"||(detail.loadedSections||[]).includes(name)){renderTab();return;}const id=detail.id;try{const section=await api.section(id,name);if(detail?.id!==id)return;detail=mergeSection(detail,name,section);}catch(error){if(detail?.id===id)detail={...detail,sectionErrors:{...(detail.sectionErrors||{}),[name]:String(error?.message||error)}};}renderTab();}
  function renderTab(){for(const button of $("tabs").querySelectorAll("button"))button.classList.toggle("active",button.dataset.tab===activeTab);const sectionError=detail?.sectionErrors?.[sectionForTab[activeTab]];const content=detail?(sectionError?`<section class="panel error-banner"><h2 data-aux-key="aux.workflowCenter.sectionUnavailable">Раздел временно недоступен</h2><p>${esc(sectionError)}</p></section>`:(renderers[activeTab]||renderTask)()):"";$("tabContent").innerHTML=detail?`${content}${!sectionError&&["task","checks"].includes(activeTab)?renderRuntimeProjection(detail.runtimeProjection):""}`:"";locale?.bindMarked($("tabContent"));}
  function render(){
    if(overview.projectRoot)setValue($("projectName"),overview.projectRoot);
    else setCaption($("projectName"),"noProject","Проект не выбран");
    renderList();renderToolbar();renderHeader();renderTab();renderSequence();
  }
  async function ensureCenterSession(){if(!controlApi)return null;if(centerSessionId)return centerSessionId;if(typeof window.desktopAPI.currentProject==="function")await window.desktopAPI.currentProject();const session=await controlApi.openSession();centerSessionId=session.centerSessionId;return centerSessionId;}
  async function selectTask(id){const generation=++loadGeneration;selectedId=id;const core=id?await api.detail(id):null,next=core?await hydrateDetail(id,core):null;if(generation!==loadGeneration)return;detail=next;render();}
  async function load({keepSelection=true}={}){if(refreshing){refreshPending=true;return;}refreshing=true;const generation=++loadGeneration;overview={...overview,projectionHealth:{...(overview.projectionHealth||{}),state:overview.tasks.length?"stale":"loading"}};render();try{await ensureCenterSession();const nextOverview=await api.overview();if(generation!==loadGeneration)return;overview=nextOverview;const next=keepSelection&&overview.tasks.some(task=>task.id===selectedId)?selectedId:(overview.currentTaskId&&overview.tasks.some(task=>task.id===overview.currentTaskId)?overview.currentTaskId:overview.tasks[0]?.id||null);const core=next?await api.detail(next):null,nextDetail=core?await hydrateDetail(next,core):null;if(generation!==loadGeneration)return;detail=nextDetail;selectedId=next;render();if(detail?.pendingRestart&&!pendingRestart&&!restartResolving){pendingRestart={...detail.pendingRestart,title:detail.title};$("restartDialogTitle").textContent=detail.title;if(!$("restartDialog").open)$("restartDialog").showModal();}}catch(error){overview={...overview,projectionHealth:{state:"degraded",errors:[{message:String(error?.message||error)}]}};render();toast(error?.message||"Не удалось обновить Центр управления");}finally{refreshing=false;if(refreshPending){refreshPending=false;void load({keepSelection:true});}}}
  async function action(operation){try{await operation();await load();}catch(error){toast(error?.message||"Действие не выполнено");}}
  async function lifecycleAction(type,operation){if(pendingLifecycleAction||!detail)return;const taskId=detail.id;pendingLifecycleAction={taskId,type};if(type==="pause")detail={...detail,pauseAfterCurrentTurn:true};renderToolbar();try{await operation();toast(type==="pause"?"Пауза запланирована после текущего хода":"Остановка отправлена");await load();}catch(error){toast(error?.message||"Действие не выполнено");}finally{pendingLifecycleAction=null;renderToolbar();}}
  $("taskList").onclick=event=>{const card=event.target.closest("[data-task-id]");if(card)selectTask(card.dataset.taskId);};
  $("tabs").onclick=event=>{const button=event.target.closest("[data-tab]");if(!button||button.disabled)return;activeTab=button.dataset.tab;void loadTabSection(activeTab);};
  $("taskSequenceContent").onclick=event=>{const item=event.target.closest("[data-sequence-tab]");if(item){activeTab=item.dataset.sequenceTab;void loadTabSection(activeTab);}};
  $("search").oninput=renderList;$("statusFilter").onchange=renderList;
  $("refresh").onclick=()=>load();$("chooseProject").onclick=()=>action(()=>tasksApi.chooseProject());$("taskSettings").onclick=()=>api.openSettings();$("activateTask").onclick=()=>detail&&action(()=>api.openTaskChat(detail.id));
  $("startTask").onclick=()=>detail&&action(()=>api.start(detail.id));$("continueTask").onclick=()=>detail&&action(()=>api.continue(detail.id));$("pauseTask").onclick=()=>detail&&lifecycleAction("pause",()=>api.pauseAfterTurn(detail.id,true));$("stopTask").onclick=()=>detail&&lifecycleAction("stop",()=>api.interrupt(detail.id));$("restartTask").onclick=async()=>{if(!detail||restartResolving)return;try{pendingRestart=await api.restart(detail.id,detail.runRevision);$("restartDialogTitle").textContent=detail.title;$("restartDialog").showModal();await load();}catch(error){toast(error?.message||"Не удалось запросить перезапуск");}};$("closeTask").onclick=()=>detail&&action(()=>api.close(detail.id));
  $("tabContent").onclick=event=>{
    const selectStep=event.target.closest("[data-select-step]");if(selectStep){action(()=>api.selectStep(detail.id,selectStep.dataset.selectStep));return;}
    const edit=event.target.closest("[data-edit-step]");if(edit){const step=detail.steps.find(item=>item.number===Number(edit.dataset.editStep));if(step){stepEditing=step;$("stepDialogTitle").textContent=`Изменить шаг ${step.number}`;$("stepText").value=step.text;$("stepDialog").showModal();}return;}
    const source=event.target.closest("[data-open-source]");if(source){void api.openMaterial(detail.id,{kind:"source",sourceId:source.dataset.openSource}).catch(error=>toast(error?.message||"Не удалось открыть источник"));return;}const material=event.target.closest("[data-open-material]");if(material){void api.openMaterial(detail.id,{kind:material.dataset.openMaterial}).catch(error=>toast(error?.message||"Не удалось открыть материал"));return;}
    const historyMore=event.target.closest("[data-history-more]");if(historyMore){historyMore.disabled=true;api.section(detail.id,"history",{cursor:detail.historyCursor,limit:50}).then(section=>{detail={...detail,eventPath:section.eventPath||detail.eventPath,events:[...(detail.events||[]),...(section.events||[])],historyCursor:section.nextCursor||null,historyHasMore:Boolean(section.hasMore)};renderTab();}).catch(error=>toast(error?.message||"Не удалось загрузить историю"));return;}
    if(event.target.closest('[data-action="open-task-chat"]'))action(()=>api.openTaskChat(detail.id));
    const save=event.target.closest("[data-save-route]");if(save){const id=save.dataset.saveRoute,model=document.querySelector(`[data-route-model="${id}"]`),effort=document.querySelector(`[data-route-effort="${id}"]`);action(()=>api.updateRoute(detail.id,id,{modelId:model.value,reasoningEffort:effort.value}));}
  };
  $("tabContent").onchange=event=>{const model=event.target.closest("[data-route-model]");if(!model)return;const id=model.dataset.routeModel,effort=document.querySelector(`[data-route-effort="${id}"]`),current=effort.value,values=effortValues(model.value);effort.innerHTML=values.map(value=>option(value,value,value===current)).join("");if(!values.includes(current))effort.value=values[0];};
  const closeStep=()=>{$("stepDialog").close();stepEditing=null;};$("stepDialogClose").onclick=closeStep;$("stepCancel").onclick=closeStep;$("stepSave").onclick=()=>{if(!stepEditing)return;const number=stepEditing.number,text=$("stepText").value;closeStep();action(()=>api.updateStep(detail.id,number,text));};
  async function resolveRestart(confirmed){if(restartResolving||!pendingRestart)return;restartResolving=true;const value=pendingRestart;pendingRestart=null;if($("restartDialog").open)$("restartDialog").close();try{await api.resolveRestart(value.taskId,value.intentId,confirmed);await load();}catch(error){if(error?.code!=="STALE_INTENT")toast(error?.message||"Не удалось обработать перезапуск");}finally{restartResolving=false;}}
  $("restartDialogConfirm").onclick=()=>resolveRestart(true);$("restartDialogContinue").onclick=()=>resolveRestart(false);$("restartDialogClose").onclick=()=>resolveRestart(false);$("restartDialog").oncancel=event=>{event.preventDefault();resolveRestart(false);};
  $("managedModeTab").onclick=()=>setCenterMode("managed");$("ordinaryModeTab").onclick=()=>setCenterMode("ordinary");$("projectChecksModeTab").onclick=()=>setCenterMode("projectChecks");
  $("ordinaryChatSearch").oninput=renderOrdinary;
  $("ordinaryNewChat").onclick=async()=>{try{await tasksApi.newChat();await loadOrdinary();}catch(error){toast(error?.message||"Не удалось создать новый чат");}};
  $("ordinaryChatList").onclick=event=>{const open=event.target.closest("[data-open-ordinary-thread]");if(open){openOrdinaryThread(open.dataset.openOrdinaryThread);return;}const select=event.target.closest("[data-select-ordinary-thread]");if(!select)return;selectedOrdinaryThreadId=select.dataset.selectOrdinaryThread;renderOrdinary();};
  $("ordinaryOpenSelected").onclick=()=>openOrdinaryThread(selectedOrdinaryThreadId);
  $("ordinaryQueueList").onclick=async event=>{const file=event.target.closest("[data-path]");if(file){window.desktopAPI.openFile(file.dataset.path);return;}const edit=event.target.closest("[data-queue-edit]");if(edit){openQueueEditor(edit.dataset.queueEdit);return;}const remove=event.target.closest("[data-queue-delete]");if(remove&&confirm("Удалить только это сообщение из очереди?")){try{await codexApi.removeQueuedMessage(remove.dataset.queueDelete);await loadOrdinary();}catch(error){toast(error?.message||"Не удалось удалить сообщение");}}};
  const closeQueueEditor=()=>{$("queueEditDialog").close();queueEditingId=null;};$("queueEditClose").onclick=closeQueueEditor;$("queueEditCancel").onclick=closeQueueEditor;
  $("queueEditSave").onclick=async()=>{if(!queueEditingId)return;try{ordinaryOverview=await codexApi.updateQueuedMessage(queueEditingId,{text:$("queueEditText").value});closeQueueEditor();renderOrdinary();}catch(error){toast(error?.message||"Не удалось сохранить сообщение");}};
  $("queueAddFiles").onclick=async()=>{if(!queueEditingId)return;try{ordinaryOverview=await codexApi.chooseQueuedAttachments(queueEditingId);renderQueueEditFiles();renderOrdinary();}catch(error){toast(error?.message||"Не удалось прикрепить файлы");}};
  $("queueEditFiles").onclick=async event=>{const button=event.target.closest("[data-remove-queue-file]");if(!button||!queueEditingId)return;try{ordinaryOverview=await codexApi.removeQueuedAttachment(queueEditingId,button.dataset.removeQueueFile);renderQueueEditFiles();renderOrdinary();}catch(error){toast(error?.message||"Не удалось убрать файл");}};
  $("queueEditDialog").ondragover=event=>event.preventDefault();$("queueEditDialog").ondrop=async event=>{event.preventDefault();if(!queueEditingId)return;const paths=[...(event.dataTransfer?.files||[])].map(file=>window.desktopAPI.getFilePath(file)).filter(Boolean);if(!paths.length)return;try{ordinaryOverview=await codexApi.addQueuedAttachments(queueEditingId,paths);renderQueueEditFiles();renderOrdinary();}catch(error){toast(error?.message||"Не удалось прикрепить файлы");}};
  let navigationReady=false,pendingNativeNavigation=null,nativeNavigationGeneration=0;
  async function applyNativeNavigation(){
    if(!navigationReady||!pendingNativeNavigation)return;
    const navigation=pendingNativeNavigation,generation=++nativeNavigationGeneration;pendingNativeNavigation=null;
    try{
      if(navigation.tab!==undefined&&!Object.hasOwn(renderers,navigation.tab))throw Error("Неизвестная вкладка родного инструмента.");
      setCenterMode("managed");await ensureCenterSession();if(generation!==nativeNavigationGeneration)return;
      if(navigation.tab)activeTab=navigation.tab;
      await selectTask(navigation.taskId);if(generation!==nativeNavigationGeneration)return;
      if(detail?.id!==navigation.taskId)throw Error("Родной инструмент не загрузил выбранную задачу.");
      await loadTabSection(activeTab);
    }catch(error){toast(error?.message||"Не удалось открыть выбранную задачу.");}
  }
  tasksApi.subscribeNavigation(navigation=>{if(navigation?.mode!=="projects"&&navigation?.taskId){pendingNativeNavigation={taskId:navigation.taskId,...(navigation.tab?{tab:navigation.tab}:{})};void applyNativeNavigation();}});
  let refreshTimer=null;api.subscribe(event=>{if(event?.projectId&&overview.projectId&&event.projectId!==overview.projectId)return;const epoch=Number(event?.epoch),sequence=Number(event?.sequence);if(Number.isFinite(epoch)&&lastEventEpoch!==null&&epoch!==lastEventEpoch){lastEventSequence=null;}if(Number.isFinite(epoch))lastEventEpoch=epoch;if(Number.isFinite(sequence)&&lastEventSequence!==null&&sequence<=lastEventSequence)return;lastEventSequence=Number.isFinite(sequence)?sequence:lastEventSequence;clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>centerMode==="ordinary"?loadOrdinary():load(),80);});
  if(typeof window.setInterval==="function")window.setInterval(()=>{if(centerMode==="managed")void load();},5000);
  if(typeof window.addEventListener==="function")window.addEventListener("beforeunload",()=>{if(centerSessionId&&controlApi)void controlApi.closeSession(centerSessionId);});
  if(typeof window.desktopAPI.onProjectActivated==="function")window.desktopAPI.onProjectActivated(async()=>{
    navigationReady=false;nativeNavigationGeneration++;
    const previousSession=centerSessionId;
    centerSessionId=null;
    selectedId=null;
    detail=null;
    if(previousSession&&controlApi)await controlApi.closeSession(previousSession).catch(()=>{});
    if(centerMode==="managed")void load({keepSelection:false}).then(()=>{navigationReady=true;return applyNativeNavigation();});else{navigationReady=true;void applyNativeNavigation();if(centerMode==="projectChecks")window.ProjectChecksCenter?.refresh?.();}
  });
  codexApi.subscribeToChatState(state=>{if(centerMode!=="ordinary")return;const nextKey=JSON.stringify([state?.currentProjectDirectory||null,state?.activeThreadId||null,state?.currentThreadTitle||null,Boolean(state?.hasActiveTurn),(state?.pendingMessages||[]).map(item=>[item.id,item.text,item.attachments?.length||0,item.editing]),Boolean(state?.queuePaused),state?.queuePauseReason||null]);if(nextKey===ordinaryChatRefreshKey)return;ordinaryChatRefreshKey=nextKey;clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>loadOrdinary(),80);});
  codexApi.subscribeToStatus(state=>{const online=state?.phase==="ready"||state?.phase==="authenticated";$("codexDot").classList.toggle("online",online);if(online)setCaption($("codexState"),"codexConnected","Codex подключён");else setValue($("codexState"),"Codex");});
  const legacyRenderToolbar=renderToolbar;
  renderToolbar=function(){if(!detail?.allowedCommands){legacyRenderToolbar();return;}const c=detail.allowedCommands,pending=pendingLifecycleAction?.taskId===detail.id?pendingLifecycleAction.type:null,pauseScheduled=Boolean(detail.pauseAfterCurrentTurn)||pending==="pause";const stats=overview.statistics||{};const usage=stats.usage||{};$("activateTask").disabled=!detail;setButtonCaption($("activateTask"),"openTaskChat","Открыть чат задачи");$("startTask").disabled=!c.start;$("continueTask").disabled=!c.continue;$("pauseTask").disabled=!c.pauseAfterTurn||pauseScheduled||pending==="stop";$("pauseTask").classList.toggle("is-scheduled",pauseScheduled);setButtonCaption($("pauseTask"),pauseScheduled?"pauseScheduled":"pauseAfterTurn",pauseScheduled?"Пауза после текущего хода уже запланирована":"Поставить на паузу после текущего хода");$("stopTask").disabled=!c.interrupt||Boolean(pending);$("stopTask").classList.toggle("is-pending",pending==="stop");setButtonCaption($("stopTask"),pending==="stop"?"stoppingTask":"stopTask",pending==="stop"?"Останавливаю задачу…":"Остановить задачу");$("restartTask").disabled=!c.restart;$("closeTask").disabled=!c.close;setUsageSummary(stats.tasksByStatus?.running,stats.waits?.overlap,stats.waits?.capacity);$("sessionTokens").textContent=fmtNumber(usage.totalTokens)||"—";$("sessionTime").textContent=fmtTime(usage.durationMs);};
  const legacyRender=render;
  render=function(){
    legacyRender();
    if(detail)return;
    const health=overview.projectionHealth?.state,empty=$("emptyState");
    const heading=empty?.querySelector?.("h2"),paragraph=empty?.querySelector?.("p");
    if(health==="loading"){
      setCaption(heading,"loadingState","Загрузка состояния");
      setCaption(paragraph,"loadingTechnicalData","Получаю данные из технического Control Plane…");
    }else if(health&&health!=="live"){
      setCaption(heading,"stateUnavailable","Состояние Центра временно недоступно");
      setCaption(paragraph,"retryTechnicalData","Последние сохранённые данные сохранены; повторяю чтение технического состояния.");
    }else{
      setCaption(heading,"chooseTask","Выберите задачу");
      setCaption(paragraph,"managedEmpty","Задачи создаются в главном чате при включённой Умной памяти. Здесь видны RunState, план, SourceSet, проверки, пересечения и история.");
    }
  };
  (async()=>{try{const chat=await codexApi.loadModels();models=chat.modelCatalog?.models||[];}catch(_){}await load({keepSelection:false});navigationReady=true;await applyNativeNavigation();})();
})();
