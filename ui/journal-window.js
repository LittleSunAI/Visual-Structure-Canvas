(() => {
  "use strict";
  const api = window.desktopAPI?.journal;
  const productApi=window.desktopAPI?.projectLogging;
  const byId = id => document.getElementById(id);
  const i18n=window.CanvasI18n,locale=window.CanvasAuxiliaryLocale;
  const text=(part,args={})=>locale.t('journal.'+part,args),bind=(element,part,args={})=>locale.bind(element,'journal.'+part,args);
  const date=(value,options)=>new Date(value).toLocaleString(i18n?.getState().applied?.locale||'ru',options);
  const controls = {
    enabled: byId("enabled"), persist: byId("persist"), level: byId("level"),
    search: byId("search"), filterLevel: byId("filterLevel"), filterCategory: byId("filterCategory")
  };
  let summary = {settings:{enabled:true,persistToFile:true,level:"work"},projectRoot:null};
  let settingsSave=Promise.resolve(),settingsError="";
  let refreshTimer = null;
  let lastRefreshAt = 0;
  let diagnosticsRunning = false;
  let productPointId=null;
  const expandedEntries = new Set();
  const levels = {error:"Ошибка",important:"Важное",work:"Рабочее",diagnostic:"Диагностика"};
  const categories = {project:"Проект",canvas:"Капсулы и карта","code-map":"Карта кода",task:"Задачи",codex:"Codex",system:"Система",ui:"Интерфейс",application:"Приложение",errors:"Ошибки",lifecycle:"Жизненный цикл",actions:"Действия",data:"Данные",external:"Внешние операции",performance:"Производительность",security:"Доступ и безопасность",domain:"Предметные события","project-checks":"Проверка проекта",release:"Обновления"};
  for(const [domain,values]of [['level',levels],['category',categories]])for(const key of Object.keys(values))Object.defineProperty(values,key,{enumerable:true,get:()=>text(domain+'.'+key)});
  const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[char]));
  const entryChevron = open => `<svg class="entry-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="${open?"M2.75 4.25 6 7.25 9.25 4.25":"M4.25 2.75 7.25 6 4.25 9.25"}"/></svg>`;
  const currentFilters = () => ({text:controls.search.value,level:controls.filterLevel.value,category:controls.filterCategory.value,limit:1000});
  const compactPath = value => { const text = String(value || ""); const parts = text.split(/[\\/]/).filter(Boolean); return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : text; };
  const valueText = value => value&&typeof value==="object"?Object.entries(value).slice(0,6).map(([key,item])=>`${key}: ${item}`).join(" · "):String(value);
  const selectedDiagnosticChecks = () => [...document.querySelectorAll("[data-diagnostic-check]:checked")].map(input => input.dataset.diagnosticCheck);
  const diagnosticLabels={storage:"Хранилище",tree:"Дерево проекта",index:"Индекс и капсулы",read:"Чтение исходника",interface:"Интерфейс карты"};
  // External products and historical user messages retain their original text.
  // Canvas events opt in only by exact category, action and native caption.
  const applicationMessages=[
    ["ui","journal-opened","windowOpened","Открыто отдельное окно журнала."],
    ["ui","workspace-view-transition","workspaceViewChanged","Переключён основной слой проекта."],
    ["ui","code-representation-transition","codeViewChanged","Переключено представление кода."],
    ["project","connected","projectConnected","Проект подключён через рабочий интерфейс."],
    ["project","opened","projectOpened","Проект открыт."],
    ["project","opened","projectStorageRepaired","Папка подключена, профиль Canvas восстановлен."],
    ["project","saved","projectSaved","Проект сохранён."],
    ["project","capsule-document-read","capsuleDocumentRead","Прочитан технический документ капсулы."],
    ["project","capsule-document-created","capsuleDocumentCreated","Создан технический документ капсулы."],
    ["project","capsule-document-written","capsuleDocumentUpdated","Обновлён документ капсулы."],
    ["project","capsule-document-added","capsuleDocumentAdded","К капсуле добавлен самостоятельный документ."],
    ["code-map","prepare-started","codeMapPrepareStarted","Подготовка хранилища карты кода."],
    ["code-map","prepared","codeMapPrepared","Хранилище карты кода подготовлено."],
    ["code-map","prepare-failed","codeMapPrepareFailed","Не удалось подготовить карту кода."],
    ["code-map","scan-started","codeMapScanStarted","Начато сканирование исходного кода."],
    ["code-map","scanned","codeMapScanned","Карта кода обновлена."],
    ["code-map","scan-failed","codeMapScanFailed","Не удалось просканировать код."],
    ["code-map","scan-cancelled","codeMapScanCancelled","Применение результата сканирования отменено пользователем."],
    ["code-map","folders-refreshed","codeMapFoldersRefreshed","Быстро обновлена структура папок и файлов без сканирования кода."],
    ["code-map","project-item-created","codeMapFolderCreated","Создана папка проекта."],
    ["code-map","project-item-created","codeMapFileCreated","Создан файл проекта."],
    ["code-map","project-item-moved","codeMapFolderMoved","Папка проекта перемещена."],
    ["code-map","project-item-moved","codeMapFileMoved","Файл проекта перемещён."],
    ["project","external-project-json-changed","projectExternalChangeApplied","Внешнее изменение project.json передано на обновление карты."],
    ["project","external-project-json-change-failed","projectExternalChangeFailed","Не удалось подготовить внешнее изменение project.json."],
    ["project","external-project-json-watch-failed","projectFileWatchFailed","Наблюдение за project.json остановлено с ошибкой."],
    ["code-map","project-item-trashed","codeMapItemTrashed","Объект проекта отправлен в корзину после отдельного подтверждения."],
    ["code-map","description-turn-history-unavailable","codeMapDescriptionHistoryFailed","Не удалось сохранить дополнительную запись хода Карты кода."],
    ["code-map","description-job-started","codeMapFileDescriptionStarted","Запущена расшифровка файлов и папок карты кода."],
    ["code-map","description-job-started","codeMapInsightStarted","Запущена отдельная расшифровка назначения кода."],
    ["code-map","description-job-completed","codeMapFileDescriptionCompleted","Расшифровка карты кода завершена."],
    ["code-map","description-job-completed","codeMapFileDescriptionCompletedWithErrors","Расшифровка завершена с отдельными ошибками."],
    ["code-map","code-insight-job-completed","codeMapInsightCompleted","Расшифровка назначения кода завершена."],
    ["code-map","code-insight-job-completed","codeMapInsightCompletedWithErrors","Расшифровка кода завершена с отдельными ошибками."],
    ["code-map","description-job-failed","codeMapDescriptionFailed","Расшифровка карты кода завершилась ошибкой."],
    ["code-map","description-job-stopped","codeMapDescriptionStopped","Расшифровка карты кода остановлена."],
    ["code-map","description-job-completed","codeMapFileDescriptionCompleted","Р Р°СЃС€РёС„СЂРѕРІРєР° РєР°СЂС‚С‹ РєРѕРґР° Р·Р°РІРµСЂС€РµРЅР°."],
    ["code-map","description-job-completed","codeMapFileDescriptionCompletedWithErrors","Р Р°СЃС€РёС„СЂРѕРІРєР° Р·Р°РІРµСЂС€РµРЅР° СЃ РѕС‚РґРµР»СЊРЅС‹РјРё РѕС€РёР±РєР°РјРё."],
    ["code-map","description-job-paused","codeMapDescriptionPaused","Расшифровка карты кода остановлена."],
    ["project-checks","recovery-failed","projectCheckRecoveryFailed","Не удалось восстановить проверку проекта."],
    ["project-checks","startup-recovery-failed","projectCheckStartupRecoveryFailed","Не удалось восстановить проверку проекта и применить retention."],
    ["release","update-check-failed","updateCheckFailed","Не удалось проверить обновления."],
    ["release","update-available","updateAvailable","Найдена новая версия приложения."],
    ["release","update-downloaded","updateDownloaded","Обновление загружено и будет установлено после закрытия приложения."],
  ];
  const applicationEventKey=(category,action,message)=>JSON.stringify([category,action,message]);
  const applicationCaptions=new Map(applicationMessages.map(([category,action,key,message])=>[
    applicationEventKey(category,action,message),key
  ]));
  const interfaceEventCaptions={
    click:["Нажатие: ","clicked","элемент интерфейса","interfaceElement"],
    changed:["Изменён элемент: ","changed","интерфейс","interface"],
    key:["Клавиша: ","keyPressed"]
  };
  function bindApplicationEntry(row,entry){
    if(byId("journalSource").value!=="canvas")return;
    const target=row.querySelector('.message > strong');
    const key=applicationCaptions.get(applicationEventKey(entry.category,entry.action,entry.message));
    if(key){bind(target,'applicationEvent.'+key);return;}
    if(entry.category!=="ui"||entry.level!=="diagnostic"||typeof entry.data?.tag!=="string"||!Object.hasOwn(interfaceEventCaptions,entry.action))return;
    const [prefix,caption,fallback,fallbackKey]=interfaceEventCaptions[entry.action];
    if(typeof entry.message!=="string"||!entry.message.startsWith(prefix))return;
    const label=entry.message.slice(prefix.length);
    if(!label||entry.action==="key"&&!['Escape','Enter','Tab'].includes(label))return;
    bind(target,'interfaceEvent.'+caption,()=>({label:label===fallback?text('interfaceEvent.'+fallbackKey):label}));
  }
  const diagnosticMessages={
    "diagnostic-started":[["Запущена ручная диагностика карты кода.","started"]],
    "diagnostic-finished":[["Диагностика карты кода завершена с ошибками.","finishedWithErrors"],["Диагностика карты кода успешно завершена.","finished"]]
  };
  function bindDiagnosticEntry(row,entry){
    if(entry.category!=="code-map"||byId("journalSource").value!=="canvas")return;
    const target=row.querySelector('.message > strong');
    const known=Object.hasOwn(diagnosticMessages,entry.action)?diagnosticMessages[entry.action]:[];
    const message=known.find(([source])=>source===entry.message);
    if(message){bind(target,'diagnosticEvent.'+message[1]);return;}
    const match=/^diagnostic-(storage|tree|index|read|interface)-(passed|failed)$/u.exec(entry.action);
    if(!match)return;
    const [,check,outcome]=match;
    if(entry.message!==`Диагностика карты кода: ${diagnosticLabels[check]} ${outcome==='passed'?'пройдена':'не пройдена'}.`)return;
    bind(target,'diagnosticEvent.check.'+outcome,()=>({check:text('diagnosticResult.label.'+check)}));
  }
  const localizedFailures=new Set(["storageUnavailable","treeUnavailable","invalidIndex","noCapsules","noSource","invalidSource","interfaceUnavailable","interfaceEmpty"]);
  function bindDiagnosticRow(row,result){
    if(Object.hasOwn(diagnosticLabels,result.key))bind(row.querySelector('b'),'diagnosticResult.label.'+result.key);
    const key=result.presentation?.key,duration=result.presentation?.duration;
    const passed=result.status==='pass'&&key==='passed'&&Number.isSafeInteger(duration)&&duration>=0;
    if(!passed&&(result.status!=='fail'||!localizedFailures.has(key)))return;
    const part='diagnosticResult.'+key,args=passed?{duration}:{};
    bind(row.querySelector('[data-diagnostic-message]'),part,args);
    i18n?.bind(row,'journal.'+part,{args,attribute:'title'});
  }
  function renderDiagnosticResults(progress = {}) {
    const results = Array.isArray(progress.results) ? progress.results : [];
    const panel = byId("diagnosticResults");
    const running = progress.running === true;
    const hasError=Boolean(progress.error||progress.errorKey);
    panel.hidden = !running && !results.length && !hasError;
    panel.innerHTML = results.map(result => `<div class="diagnostic-result ${result.status === "pass" ? "pass" : result.status === "fail" ? "fail" : "running"}" data-diagnostic-result="${escape(result.key)}" data-diagnostic-duration="${escape(result.presentation?.duration)}" title="${escape(result.message)}"><b>${escape(result.label)}</b> — <span data-diagnostic-message>${escape(result.message)}</span></div>`).join("")
      + (running && !results.length ? '<div class="diagnostic-result running"><b data-aux-key="journal.preparing"></b> — <span data-aux-key="journal.launching"></span></div>' : "")
      + (hasError ? `<div class="diagnostic-result fail"><b data-aux-key="journal.failed"></b> — ${progress.errorKey?`<span data-aux-key="journal.${progress.errorKey}"></span>`:escape(progress.error)}</div>` : "");
    const passed = results.filter(result => result.status === "pass").length;
    const failed = results.filter(result => result.status === "fail").length;
    if(progress.errorKey)bind(byId('diagnosticsSummary'),progress.errorKey);
    else if(progress.error)bind(byId('diagnosticsSummary'),'literal',{value:String(progress.error)});
    else bind(byId('diagnosticsSummary'),running?'running':results.length?'completed':'diagnosticHelp',{count:results.length,passed,failed});
    locale.bindMarked(panel);
    for(const [index,row]of [...panel.querySelectorAll('[data-diagnostic-result]')].entries())bindDiagnosticRow(row,results[index]);
  }
  function detailModel(entry) {
    const rows = [];
    const data = entry.data && typeof entry.data === "object" ? entry.data : null;
    if (entry.projectRoot) rows.push(['category.project', compactPath(entry.projectRoot), entry.projectRoot]);
    if (entry.taskId) rows.push(['task', entry.taskId]);
    if (entry.capsuleId) rows.push(['capsule', entry.capsuleId]);
    if (data?.id) rows.push(['place', `#${data.id}`]);
    if (data?.view) rows.push(['screen', data.view]);
    if (data?.durationMs !== undefined) rows.push(['duration', text('milliseconds',{value:data.durationMs})]);
    const hasDetails = rows.length > 0 || Boolean(data && Object.keys(data).length);
    return {rows, data, hasDetails};
  }
  function render(entries) {
    const list = byId("list");
    if (!entries.length) { list.innerHTML='<div class="empty"><span data-aux-key="journal.emptyTitle"></span><br><span data-aux-key="journal.emptyHelp"></span></div>';locale.bindMarked(list);return; }
    list.innerHTML = entries.map(entry => {
      const time = new Date(entry.at).toLocaleTimeString(i18n?.getState().applied?.locale||'ru',{hour:"2-digit",minute:"2-digit",second:"2-digit"});
      const model = detailModel(entry);
      const isOpen = model.hasDetails && expandedEntries.has(entry.id);
      const rowContext = [entry.taskId && `<span data-aux-key="journal.task"></span> ${escape(entry.taskId)}`, entry.capsuleId && `<span data-aux-key="journal.capsule"></span> ${escape(entry.capsuleId)}`].filter(Boolean).join(" · ");
      const detailRows = [['event', entry.action || "event"], ['time', date(entry.at)], ...model.rows]
        .map(([label, value, title]) => `<div class="detail-row"><span data-aux-key="journal.${label}"></span><b${title ? ` title="${escape(title)}"` : ""}>${escape(value)}</b></div>`).join("");
      const payload = model.data && Object.keys(model.data).length ? `<div class="raw-data-title" data-aux-key="journal.technical"></div><pre class="data">${escape(JSON.stringify(model.data,null,2))}</pre>` : "";
      const detail = model.hasDetails ? `<section class="entry-detail-panel"${isOpen ? "" : " hidden"}><div class="details-grid">${detailRows}</div>${payload}</section>` : "";
      const toggle = model.hasDetails ? `<button class="entry-toggle" type="button" data-aux-aria="journal.${isOpen?'hide':'show'}" aria-expanded="${isOpen}">${entryChevron(isOpen)}</button>` : "";
      const isProduct=byId("journalSource").value==="product",values=isProduct?Object.entries(entry.data?.values||{}):[];
      const preview=isProduct?`<span class="product-values">${values.length?escape(values.slice(0,3).map(([key,value])=>`${key}: ${valueText(value)}`).join("  ·  ")):entry.data?.summary?'<span data-repeated-count></span>':'<span data-aux-key="journal.noValues"></span>'}</span>`:"";
      const chips=isProduct&&byId("productView").value==="detailed"&&values.length?`<div class="product-value-chips">${values.slice(0,8).map(([key,value])=>`<span><b>${escape(key)}</b> ${escape(valueText(value))}</span>`).join("")}</div>`:"";
      return `<article class="entry ${escape(entry.level)}${isOpen ? " is-expanded" : ""}" data-entry-id="${escape(entry.id)}" data-has-details="${model.hasDetails ? "true" : "false"}"${model.hasDetails ? ` tabindex="0" role="button" aria-expanded="${isOpen}"` : ""}><time>${time}</time><span class="level"${Object.hasOwn(levels,entry.level)?` data-aux-key="journal.level.${escape(entry.level)}"`:''}>${escape(levels[entry.level]||entry.level)}</span><span class="category"${Object.hasOwn(categories,entry.category)?` data-aux-key="journal.category.${escape(entry.category)}"`:''}>${escape(categories[entry.category]||entry.category)}</span><div class="message"><strong>${escape(entry.message||entry.action)}</strong>${rowContext ? `<span class="row-context">${rowContext}</span>` : ""}${preview}</div>${toggle}${chips}${detail}</article>`;
    }).join("");
    locale.bindMarked(list);
    for(const [index,row]of [...list.querySelectorAll('.entry')].entries()){
      const entry=entries[index];bind(row.querySelector('time'),'literal',()=>({value:new Date(entry.at).toLocaleTimeString(i18n?.getState().applied?.locale||'ru',{hour:'2-digit',minute:'2-digit',second:'2-digit'})}));
      bindDiagnosticEntry(row,entry);
      bindApplicationEntry(row,entry);
      bind(row.querySelectorAll('.detail-row b')[1],'literal',()=>({value:date(entry.at)}));
      if(entry.data?.durationMs!==undefined)bind(row.querySelector('.detail-row:last-child b'),'milliseconds',{value:entry.data.durationMs});
      if(row.querySelector('[data-repeated-count]'))bind(row.querySelector('[data-repeated-count]'),'repeated',{count:entry.data?.repeated||0});
    }
  }
  async function refresh() {
    if (!api) return;
    if(byId("journalSource").value==="product"){
      document.querySelector('.journal-app').classList.add('product-mode');
      try{
        const overview=await productApi.overview(),filter=controls.filterCategory.value;
        const productCategories=[...new Set(overview.knownCategories||[])];
        const categoryControl=controls.filterCategory,current=categoryControl.value;
        categoryControl.innerHTML='<option value="" data-aux-key="journal.allCategories"></option>'+productCategories.map(value=>`<option value="${escape(value)}"${Object.hasOwn(categories,value)?` data-aux-key="journal.category.${escape(value)}"`:''}>${escape(categories[value]||value)}</option>`).join('');locale.bindMarked(categoryControl);
        categoryControl.value=productCategories.includes(current)?current:'';
        const result=await productApi.events({limit:200,pointId:productPointId,category:categoryControl.value||null,query:controls.search.value||''});
        const entries=result.items.map((item,index)=>({id:`${item.sessionId}:${item.timestamp}:${item.pointId}:${index}`,at:item.timestamp,level:item.severity==='error'?'error':'work',category:item.category,action:item.details?.eventType||item.pointId,message:item.details?.eventType||item.pointId,projectRoot:overview.projectRoot,data:{pointId:item.pointId,sessionId:item.sessionId,processId:item.processId,...item.details}}));
        byId("metrics").innerHTML=`<span><span data-aux-key="journal.projectMetric"></span> <b>${escape(overview.projectRoot?.split(/[\\/]/).filter(Boolean).at(-1)||'')}</b></span><span><span data-aux-key="journal.shown"></span> <b>${entries.length}</b></span>${productPointId?`<button id="clearPointFilter" class="logging-button" type="button" data-aux-key="journal.clearPoint"></button>`:''}`;locale.bindMarked(byId('metrics'));
        byId("persistenceDot").classList.toggle("off",!overview.profile?.enabled);
        bind(byId('persistenceText'),!overview.profile?'notInstrumented':!overview.profile.enabled?'productOff':overview.eventFiles?'productReceived':'productWaiting');
        byId("storagePath").textContent=overview.storeRoot||'';
        lastRefreshAt=Date.now();render(entries);if(!entries.length){byId('list').innerHTML='<div class="empty"></div>';bind(byId('list').firstChild,!overview.profile?'noPoints':!overview.profile.enabled?'productDisabled':productPointId?'noPointEvents':'noProductEvents');}return;
      }catch(cause){byId('list').innerHTML='<div class="empty"></div>';bind(byId('list').firstChild,'productReadFailed',{error:cause.message||String(cause)});return;}
    }
    document.querySelector('.journal-app').classList.remove('product-mode');
    summary = await api.get();
    const entries = await api.list(currentFilters());
    controls.enabled.checked = Boolean(summary.settings.enabled);
    controls.persist.checked = Boolean(summary.settings.persistToFile);
    controls.level.value = summary.settings.level;
    controls.persist.disabled = !summary.settings.enabled;
    controls.level.disabled = !summary.settings.enabled;
    byId("metrics").innerHTML = `<span><span data-aux-key="journal.session"></span> <b>${summary.total||0}</b></span><span><span data-aux-key="journal.inList"></span> <b>${entries.length}</b></span><span><span data-aux-key="journal.errors"></span> <b>${summary.counts?.error||0}</b></span><span><span data-aux-key="journal.level.important"></span> <b>${summary.counts?.important||0}</b></span><span><span data-aux-key="journal.level.diagnostic"></span> <b>${summary.counts?.diagnostic||0}</b></span>`;locale.bindMarked(byId('metrics'));
    const fileActive = summary.settings.enabled && summary.settings.persistToFile;
    byId("persistenceDot").classList.toggle("off", !fileActive);
    bind(byId('persistenceText'),settingsError?'saveFailed':!summary.settings.enabled?'collectionOff':summary.settings.persistToFile?'fileOn':'memoryOnly',{error:settingsError});
    byId("persistenceText").style.color=settingsError?"#ffdce3":"";
    byId("storagePath").textContent = summary.settings.enabled && summary.settings.persistToFile ? (summary.logsDirectory || "") : "";
    lastRefreshAt = Date.now();
    render(entries);
  }
  function schedule() { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => refresh().catch(console.error), 60); }
  function updateSettings(patch) {const next=settingsSave.catch(()=>{}).then(async()=>{await api.updateSettings(patch);settingsError="";await refresh();});settingsSave=next;void next.catch(async error=>{settingsError=error.message||String(error);await refresh().catch(()=>{});});return next;}
  controls.enabled.addEventListener("change", () => void updateSettings({enabled:controls.enabled.checked}));
  controls.persist.addEventListener("change", () => void updateSettings({persistToFile:controls.persist.checked}));
  controls.level.addEventListener("change", () => void updateSettings({level:controls.level.value}));
  [controls.search,controls.filterLevel,controls.filterCategory].forEach(control => control.addEventListener(control===controls.search?"input":"change",schedule));
  byId("journalSource").addEventListener("change",()=>{productPointId=null;controls.filterCategory.value='';refresh().catch(console.error);});
  byId("productView").addEventListener("change",()=>refresh().catch(console.error));
  byId("metrics").addEventListener("click",event=>{if(event.target.closest('#clearPointFilter')){productPointId=null;refresh().catch(console.error);}});
  byId("refresh").addEventListener("click", () => refresh().catch(console.error));
  byId("runDiagnostics").addEventListener("click", async () => {
    const checks = selectedDiagnosticChecks();
    if (!checks.length) {
      renderDiagnosticResults({errorKey:'needCheck'});
      return;
    }
    diagnosticsRunning = true;
    byId("runDiagnostics").disabled = true;
    renderDiagnosticResults({running:true,results:[]});
    try {
      const result = await api.runCodeMapDiagnostics(checks);
      renderDiagnosticResults({running:false,results:result?.results || []});
      await refresh();
    } catch (error) {
      renderDiagnosticResults(error?.message?{error:error.message}:{errorKey:'diagnosticFailed'});
    } finally {
      diagnosticsRunning = false;
      byId("runDiagnostics").disabled = false;
    }
  });
  byId("testRecord").addEventListener("click", async () => {
    await api.record({level:"important",category:"system",action:"journal-test",message:"Тестовая запись создана из окна журнала.",data:{createdAt:new Date().toISOString(),mode:summary.settings.level}});
    await refresh();
  });
  byId("clear").addEventListener("click", async () => { await api.clearMemory(); await refresh(); });
  byId("export").addEventListener("click", async () => { await api.exportJson(); });
  byId("list").addEventListener("click", event => {
    const entry = event.target.closest(".entry[data-has-details='true']");
    if (!entry || event.target.closest(".raw-data, a, input, select")) return;
    const id = entry.dataset.entryId;
    if (expandedEntries.has(id)) expandedEntries.delete(id); else expandedEntries.add(id);
    applyExpandedState(entry);
  });
  byId("list").addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    const entry = event.target.closest(".entry[data-has-details='true']");
    if (!entry) return;
    event.preventDefault();
    const id = entry.dataset.entryId;
    if (expandedEntries.has(id)) expandedEntries.delete(id); else expandedEntries.add(id);
    applyExpandedState(entry);
  });
  function applyExpandedState(entry) {
    const open = expandedEntries.has(entry.dataset.entryId);
    entry.classList.toggle("is-expanded", open);
    entry.setAttribute("aria-expanded", String(open));
    const panel = entry.querySelector(".entry-detail-panel");
    const toggle = entry.querySelector(".entry-toggle");
    if (panel) panel.hidden = !open;
    if (toggle) { toggle.innerHTML = entryChevron(open); toggle.setAttribute("aria-expanded", String(open));toggle.dataset.auxAria='journal.'+(open?'hide':'show');locale.bindMarked(entry); }
  }
  document.addEventListener("click", event => {
    if (!summary.settings.enabled || summary.settings.level !== "diagnostic") return;
    const target = event.target.closest("button,summary,input,select") || event.target;
    if (!target || target.id === "testRecord") return;
    if (target.closest?.("#list")) return;
    const label = (target.getAttribute?.("aria-label")||target.getAttribute?.("title")||target.textContent||target.id||target.tagName||"").replace(/\s+/g," ").trim().slice(0,100);
    api.record({level:"diagnostic",category:"ui",action:"journal-click",message:`Действие в журнале: ${label||"элемент интерфейса"}`,data:{id:target.id||null,tag:target.tagName||null}}).catch(()=>{});
  }, true);
  api?.subscribe?.(() => schedule());
  api?.onOpenContext?.(context=>{byId('journalSource').value=context.source==='product'?'product':'canvas';productPointId=context.source==='product'?context.pointId||null:null;controls.filterCategory.value='';refresh().catch(console.error);});
  api?.onCodeMapDiagnosticsProgress?.(progress => {
    if (diagnosticsRunning) renderDiagnosticResults(progress);
  });
  setInterval(() => { if (!document.hidden && Date.now()-lastRefreshAt > 1500) refresh().catch(()=>{}); }, 2000);
  refresh().catch(console.error);
})();
