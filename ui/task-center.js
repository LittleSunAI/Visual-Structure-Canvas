(() => {
  const api = window.desktopAPI?.tasks;
  const codex = window.desktopAPI?.codex;
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  const STATUS = {draft:"Черновик",queued:"В очереди",running:"В работе",paused:"На паузе",waiting:"Ждёт решения",completed:"Готово",cancelled:"Отменена",failed:"Ошибка",interrupted:"Остановлена",superseded:"Заменена"};
  const LEVEL = {idea:"Идея",work:"Рабочий",full:"Полный"};
  const VERIFY = {none:"Без проверки",quick:"Быстрая",standard:"Стандартная",full:"Полная"};
  const STAGE_STATUS = {pending:"Ожидает",ready:"Готов к запуску",running:"Выполняется",pause_requested:"Останавливается",paused:"На паузе",waiting_user:"Ждёт решения",completed:"Готово",skipped:"Пропущен",failed:"Ошибка",interrupted:"Остановлен",cancelled:"Отменён",blocked:"Заблокирован"};
  const ACTION_LABEL={codex:"Умная память",llm:"Запрос LLM",renameCapsule:"Изменение проекта"};
  const MODEL_GROUP_FIELDS = {
    intake:{model:"settingsIntakeModel",reasoning:"settingsIntakeReasoning"},
    context:{model:"settingsContextModel",reasoning:"settingsContextReasoning"},
    analysis:{model:"settingsAnalysisModel",reasoning:"settingsAnalysisReasoning"},
    plan:{model:"settingsPlanModel",reasoning:"settingsPlanReasoning"},
    execution:{model:"settingsExecutionModel",reasoning:"settingsExecutionReasoning"},
    verification:{model:"settingsVerificationModel",reasoning:"settingsVerificationReasoning"},
    finalize:{model:"settingsFinalizeModel",reasoning:"settingsFinalizeReasoning"}
  };
  const CUSTOM_TEMPLATE_FIELDS = Object.fromEntries(Object.entries(MODEL_GROUP_FIELDS).map(([group]) => [group, {model:`${group}Model`,reasoning:`${group}Reasoning`} ]));
  let overview = null;
  let detail = null;
  let selectedId = null;
  let selectedStageId = null;
  let currentTab = "task";
  let attachments = [];
  let templates = {builtin:[],custom:[]};
  let busy = false;
  let sessionStartedAt = Date.now();
  let loadVersion = 0;
  let settingsCatalog = {models:[]};
  let settingsDefaults = null;
  let settingsManagedMode = null;
  let settingsTemplateId = null;

  function formatTokens(usage) {
    if (!usage || !Number.isFinite(Number(usage.totalTokens))) return "—";
    return new Intl.NumberFormat("ru-RU").format(Number(usage.totalTokens));
  }
  function formatDuration(ms) {
    if (ms === null || ms === undefined || ms === "" || !Number.isFinite(Number(ms))) return "—";
    const seconds = Math.max(0, Math.round(Number(ms) / 1000));
    if (seconds < 60) return `${seconds} с`;
    const minutes = Math.floor(seconds / 60);
    return `${minutes} мин ${seconds % 60} с`;
  }
  function formatDate(value) {
    const time = Date.parse(value || "");
    return Number.isFinite(time) ? new Intl.DateTimeFormat("ru-RU",{day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit",second:"2-digit"}).format(time) : "—";
  }
  function progressLabel(task){
    if(!task?.progress?.total)return `${formatTokens(task?.usage)} ток.`;
    const unit=task.action==="llm"?(String(task.operationType||"").includes("description")?"объектов":"запросов"):"шагов";
    return `${task.progress.completed}/${task.progress.total} ${unit}`;
  }
  function notify(error) {
    const toast = $("toast");
    toast.textContent = error?.message || String(error);
    toast.hidden = false;
    clearTimeout(notify.timer);
    notify.timer = setTimeout(() => { toast.hidden = true; }, 5000);
  }
  function allTemplates() { return [...(templates.builtin || []),...(templates.custom || [])]; }
  function selectedSettingsTemplate() { return allTemplates().find(item => item.id === settingsTemplateId) || allTemplates()[0] || null; }
  function templateGroups(template) {
    const primary=template?.primary || {modelId:"gpt-5.6-terra",reasoningEffort:"medium"};
    const groups=template?.groups || {},legacyAnalysis=groups.analysis||primary,legacyImplementation=groups.implementation||legacyAnalysis,legacyReview=groups.review||legacyImplementation;
    return {intake:groups.intake||legacyAnalysis,context:groups.context||legacyAnalysis,analysis:groups.analysis||legacyAnalysis,plan:groups.plan||legacyImplementation,execution:groups.execution||legacyImplementation,verification:groups.verification||legacyReview,finalize:groups.finalize||legacyReview};
  }
  function replaceOptions(select,items,selected) {
    select.replaceChildren();
    for(const item of items){const option=document.createElement("option");option.value=item.value;option.textContent=item.label;select.append(option);}
    if(selected&&!items.some(item=>item.value===selected)){const option=document.createElement("option");option.value=selected;option.textContent=selected;select.prepend(option);}
    select.value=selected&&[...select.options].some(item=>item.value===selected)?selected:(select.options[0]?.value||"");
  }
  function modelChoices(selected="") {
    const models=new Map();
    for(const model of settingsCatalog.models || [])models.set(model.id,model.displayName || model.id);
    for(const template of allTemplates())for(const pair of Object.values(templateGroups(template)))if(pair?.modelId)models.set(pair.modelId,models.get(pair.modelId)||pair.modelId);
    for(const id of ["gpt-5.6-luna","gpt-5.6-terra","gpt-5.6-sol"])if(!models.has(id))models.set(id,id);
    if(selected&&!models.has(selected))models.set(selected,selected);
    return [...models].map(([value,label])=>({value,label}));
  }
  function reasoningChoices(modelId,selected="") {
    const model=(settingsCatalog.models || []).find(item=>item.id===modelId);
    const values=(model?.supportedReasoningEfforts || []).map(item=>item.reasoningEffort || item.id || item).filter(Boolean);
    const unique=[...new Set(values.length?values:["low","medium","high","xhigh"] )];
    if(selected&&!unique.includes(selected))unique.push(selected);
    return unique.map(value=>({value,label:value}));
  }
  function fillReasoning(group,selected="") { const fields=MODEL_GROUP_FIELDS[group],model=$(fields.model).value;replaceOptions($(fields.reasoning),reasoningChoices(model,selected),selected); }
  function fillModelGroup(group,pair={}) {
    const fields=MODEL_GROUP_FIELDS[group],model=pair.modelId || "gpt-5.6-terra",reasoning=pair.reasoningEffort || "medium";
    replaceOptions($(fields.model),modelChoices(model),model);fillReasoning(group,reasoning);
  }
  function fillCustomTemplateGroup(group,pair={}) {
    const fields=CUSTOM_TEMPLATE_FIELDS[group],model=pair.modelId||"gpt-5.6-terra",reasoning=pair.reasoningEffort||"medium";
    replaceOptions($(fields.model),modelChoices(model),model);replaceOptions($(fields.reasoning),reasoningChoices(model,reasoning),reasoning);
  }
  async function openCustomTemplateDialog() {
    await loadSettingsCatalog();
    const source=allTemplates().find(item=>item.id===detail?.task?.modelTemplateId)||selectedSettingsTemplate()||allTemplates().find(item=>item.id==="builtin-ordinary")||allTemplates()[0];
    const groups=templateGroups(source);for(const group of Object.keys(CUSTOM_TEMPLATE_FIELDS))fillCustomTemplateGroup(group,groups[group]);
    $("templateName").value=source?.builtin?`${source.name} — свой`:source?.name||"Мой шаблон";
    $("templateDialog").showModal();
  }
  function collectModelGroups() {
    return Object.fromEntries(Object.entries(MODEL_GROUP_FIELDS).map(([group,fields])=>[group,{modelId:$(fields.model).value,reasoningEffort:$(fields.reasoning).value}]));
  }
  function setTaskSettingsTab(tab="tasks") {
    const allowed=["general","templates","tasks"],next=allowed.includes(tab)?tab:"tasks";
    document.querySelectorAll("[data-settings-tab]").forEach(button=>{const active=button.dataset.settingsTab===next;button.setAttribute("aria-selected",String(active));button.tabIndex=active?0:-1;});
    document.querySelectorAll("[data-settings-page]").forEach(page=>{page.hidden=page.dataset.settingsPage!==next;});
  }
  function renderSettingsTemplate() {
    const template=selectedSettingsTemplate();if(!template)return;
    settingsTemplateId=template.id;$("settingsTemplateSelect").value=template.id;
    $("settingsTemplateName").value=template.builtin?`${template.name} — настройки проекта`:template.name;
    $("settingsTemplateNote").textContent=template.builtin?"Это встроенный шаблон. Если изменить модели, будет создан отдельный вариант только для текущего проекта.":"Это проектный шаблон. Сохранение обновит его настройки.";
    const groups=templateGroups(template);for(const group of Object.keys(MODEL_GROUP_FIELDS))fillModelGroup(group,groups[group]);
  }
  async function loadSettingsCatalog() {
    let state=await codex?.getChatState?.().catch(()=>null);
    if(!(state?.modelCatalog?.models||[]).length)state=await codex?.loadModels?.().catch(()=>state);
    settingsCatalog=state?.modelCatalog || {models:[]};
  }
  async function openTaskSettings({tab="tasks",templateId=null}={}) {
    $("taskSettingsStatus").textContent="Загрузка настроек…";$("taskSettingsStatus").classList.remove("success");
    setTaskSettingsTab(tab);if(!$("taskSettingsDialog").open)$("taskSettingsDialog").showModal();
    try{
      const [nextTemplates,defaults,managed]=await Promise.all([api.modelTemplates(),api.defaults(),codex.getManagedMode(),loadSettingsCatalog()]);
      templates=nextTemplates;settingsDefaults=defaults;settingsManagedMode=managed;
      replaceOptions($("settingsTemplateSelect"),allTemplates().map(item=>({value:item.id,label:`${item.name}${item.builtin?" · встроенный":" · проектный"}`})),templateId||managed.modelTemplateId||defaults.modelTemplateId);
      settingsTemplateId=$("settingsTemplateSelect").value;
      $("settingsExecutionLevel").value=managed.executionLevel||defaults.executionLevel||"work";
      $("settingsVerification").value=managed.verification||defaults.verification||"standard";
      $("settingsManualVerification").value=managed.manualVerification?"on":"off";
      renderSettingsTemplate();setTaskSettingsTab(tab);$("taskSettingsStatus").textContent="";
    }catch(error){$("taskSettingsStatus").textContent="";notify(error);}
  }
  async function saveTaskSettings() {
    if(busy)return;const selected=selectedSettingsTemplate();if(!selected)return;
    setBusy(true);$("saveTaskSettings").disabled=true;$("taskSettingsStatus").textContent="Сохранение…";$("taskSettingsStatus").classList.remove("success");
    try{
      const groups=collectModelGroups(),current=templateGroups(selected);
      const groupsChanged=Object.keys(MODEL_GROUP_FIELDS).some(group=>groups[group].modelId!==current[group]?.modelId||groups[group].reasoningEffort!==current[group]?.reasoningEffort);
      let templateId=selected.id;
      if(!selected.builtin||groupsChanged){
        const saved=await api.saveModelTemplate({id:selected.builtin?`project-${selected.id.replace(/^builtin-/,"")}`:selected.id,name:$("settingsTemplateName").value.trim()||`${selected.name} — настройки проекта`,groups});
        templateId=saved.id;
      }
      const shared={executionLevel:$("settingsExecutionLevel").value,modelTemplateId:templateId,verification:$("settingsVerification").value};
      const [defaults,managed]=await Promise.all([api.updateDefaults(shared),codex.setManagedMode({...shared,manualVerification:$("settingsManualVerification").value==="on"})]);
      settingsDefaults=defaults;settingsManagedMode=managed;templates=await api.modelTemplates();settingsTemplateId=templateId;
      replaceOptions($("settingsTemplateSelect"),allTemplates().map(item=>({value:item.id,label:`${item.name}${item.builtin?" · встроенный":" · проектный"}`})),templateId);renderSettingsTemplate();
      $("taskSettingsStatus").textContent="Настройки сохранены";$("taskSettingsStatus").classList.add("success");await refresh();
    }catch(error){$("taskSettingsStatus").textContent="";notify(error);}
    finally{$("saveTaskSettings").disabled=false;setBusy(false);}
  }
  function setBusy(value) {
    busy = value;
    renderToolbar();
  }
  function selectedSummary() { return overview?.tasks?.find(task => task.id === selectedId) || null; }
  function renderToolbar() {
    const task = selectedSummary();
    const trackedLlm = task?.action === "llm";
    $("startTask").disabled = busy || !task || trackedLlm || !["draft","queued","paused","waiting","failed","interrupted"].includes(task.status);
    $("pauseTask").disabled = busy || !task || (trackedLlm ? task.status !== "running" : !["running","queued","waiting","failed","interrupted","draft"].includes(task.status));
    $("stopTask").disabled = busy || !task || (trackedLlm ? task.status !== "running" : ["completed","cancelled","superseded"].includes(task.status));
    $("activeCount").textContent = overview?.dispatcher?.active?.length || 0;
    $("sessionTokens").textContent = formatTokens(overview?.usage);
    $("projectName").textContent = overview?.projectRoot || "Проект не выбран";
  }
  function filteredTasks() {
    const text = $("search").value.trim().toLowerCase();
    const status = $("statusFilter").value;
    return (overview?.tasks || []).filter(task => (!status || task.status === status) && (!text || `${task.title} ${task.description}`.toLowerCase().includes(text)));
  }
  function renderList() {
    const tasks = filteredTasks();
    $("taskCount").textContent = `${tasks.length}`;
    $("taskList").innerHTML = tasks.length ? tasks.map(task => `
      <article class="task-card ${task.id === selectedId ? "selected" : ""}" data-id="${esc(task.id)}">
        <div class="task-card-head"><i class="status-dot ${esc(task.status)}"></i><h3>${esc(task.title)}</h3><span>${task.priority === "critical" ? "!" : ""}</span></div>
        <p>${esc(task.description || "Без описания")}</p>
        <div class="task-card-meta"><span>${esc(task.operationLabel||ACTION_LABEL[task.action]||LEVEL[task.executionLevel]||task.executionLevel)}</span><span>·</span><span>${esc(task.action==="llm"?(task.modelId||"модель"):VERIFY[task.verification]||task.verification)}</span><span>·</span><span>${esc(task.reasoningEffort || "—")}</span></div>
        ${Number.isFinite(task.progress?.percent) ? `<div class="mini-progress"><i style="width:${task.progress.percent}%"></i></div>` : ""}
        <div class="task-card-foot"><span class="model-chip">${esc(task.modelId || task.modelTemplateId || "Модель не задана")}</span><span>${progressLabel(task)}</span></div>
      </article>`).join("") : `<div class="empty-tab">Задач по этому фильтру нет.</div>`;
  }
  function renderHeader() {
    if (!detail) {
      $("taskHeader").hidden = true;
      $("emptyState").hidden = false;
      $("taskDetail").hidden = true;
      [...$("tabs").querySelectorAll("button[data-tab]")].forEach(button=>button.disabled=true);
      return;
    }
    const task = detail.summary;
    $("taskHeader").hidden = false;
    $("emptyState").hidden = true;
    $("taskDetail").hidden = false;
    [...$("tabs").querySelectorAll("button[data-tab]")].forEach(button=>button.disabled=false);
    $("detailStatus").className = `status-pill ${task.status}`;
    $("detailStatus").textContent = STATUS[task.status] || task.status;
    $("detailPriority").textContent = task.action==="llm"?`Тип: ${task.operationLabel||"Запрос LLM"}`:`Приоритет: ${task.priority || "normal"}`;
    $("detailTitle").textContent = task.title;
    $("detailDescription").textContent = task.description || "Без описания";
    $("detailLevel").previousElementSibling.textContent=task.action==="llm"?"Операция":"Выполнение";
    $("detailLevel").textContent = task.action==="llm"?(task.operationLabel||"Запрос LLM"):(LEVEL[task.executionLevel] || task.executionLevel);
    $("detailModel").textContent = task.modelId || task.modelTemplateId || "—";
    $("detailReasoning").textContent = task.reasoningEffort || "—";
    $("detailVerification").previousElementSibling.textContent=task.action==="llm"?"Источник":"Проверка";
    $("detailVerification").textContent = task.action==="llm"?(task.source||"LLM"):(VERIFY[task.verification] || task.verification);
    $("detailTokens").textContent = formatTokens(detail.usage);
    $("detailTime").textContent = formatDuration(detail.timing?.durationMs);
  }
  function renderTaskOverview() {
    const task=detail.task, progress=task.action==="llm"?(task.execution?.progress||{}):(detail.plan?.progress || {}), checks=detail.checks || {};
    const locked=["running","completed","cancelled","superseded"].includes(task.status)?"disabled":"";
    if(task.action==="llm")return `<div class="dashboard-grid">
      <section class="metric-grid">
        <article class="metric-card"><span>Операция</span><strong>${esc(task.payload?.operationLabel||"Запрос к модели")}</strong><small>${esc(STATUS[task.status]||task.status)}</small></article>
        <article class="metric-card"><span>Прогресс</span><strong>${progress.total?`${progress.completed||0} из ${progress.total}`:(task.status==="completed"?"Завершено":"Выполняется")}</strong><small>${Number.isFinite(progress.percent)?`${progress.percent}% выполнено`:"Один запрос"}</small></article>
        <article class="metric-card"><span>Модель</span><strong>${esc(detail.summary.modelId||"—")}</strong><small>Reasoning: ${esc(detail.summary.reasoningEffort||"—")}</small></article>
        <article class="metric-card"><span>Использование</span><strong>${formatTokens(detail.usage)} ток.</strong><small>${esc(task.payload?.source||"LLM")}</small></article>
      </section>
      <section class="panel task-editor"><h2>Запрос к модели</h2><p class="section-note">Это журнал реального обращения к модели. Для повторения запустите исходное действие в чате или карте кода.</p><div class="kv"><span>Название</span><b>${esc(task.title)}</b><span>Описание</span><b>${esc(task.description||"—")}</b><span>Текущий объект</span><b>${esc(progress.current||"—")}</b><span>Тип</span><b>${esc(task.payload?.operationType||"llm-request")}</b></div></section>
    </div>`;
    return `<div class="dashboard-grid">
      <section class="metric-grid">
        <article class="metric-card"><span>Текущий этап</span><strong>${esc((detail.stages||[]).find(item=>item.id===detail.process?.activeStageId)?.title || "Ожидает запуска")}</strong><small>${esc(STATUS[task.status]||task.status)}</small></article>
        <article class="metric-card"><span>План</span><strong>${progress.total ? `${progress.completed} из ${progress.total}` : "Ещё не создан"}</strong><small>${Number.isFinite(progress.percent)?`${progress.percent}% выполнено`:"Появится после анализа"}</small></article>
        <article class="metric-card"><span>Проверки</span><strong>${checks.passed||0} успешно</strong><small>${checks.failed||0} ошибок · ${checks.total||0} всего</small></article>
        <article class="metric-card"><span>Участие</span><strong>${checks.participation==="user_and_ai"?"Пользователь + ИИ":"Только ИИ"}</strong><small>Политика формирования проверок</small></article>
      </section>
      <section class="panel task-editor"><h2>Карточка глобальной задачи</h2><p class="section-note">Это цель целиком. Подробный порядок работы находится отдельно во вкладке «План».</p>
        <div class="task-edit-grid"><label>Название<input id="editTaskTitle" value="${esc(task.title)}" ${locked}></label><label>Приоритет<select id="editTaskPriority" ${locked}><option value="low" ${task.priority==="low"?"selected":""}>Низкий</option><option value="normal" ${task.priority==="normal"?"selected":""}>Обычный</option><option value="high" ${task.priority==="high"?"selected":""}>Высокий</option><option value="critical" ${task.priority==="critical"?"selected":""}>Критический</option></select></label><label class="wide">Описание<textarea id="editTaskDescription" ${locked}>${esc(task.description||"")}</textarea></label></div>
        <div class="panel-actions"><button class="primary" data-action="save-task" ${locked}>Сохранить карточку</button></div>
      </section>
      <section class="panel workspace-panel"><h2>Рабочие данные задачи</h2><div class="kv"><span>ID карточки</span><b>${esc(task.id)}</b><span>Внутренняя задача</span><b>${esc(detail.workspace?.internalTaskId||"ещё не создана")}</b><span>Ревизия пакета</span><b>${esc(detail.workspace?.agentPackRevision||"—")}</b></div><div class="panel-actions"><button data-open="${esc(detail.workspace?.path||"")}">Открыть рабочую папку</button>${detail.workspace?.internalTaskPath?`<button data-open="${esc(detail.workspace.internalTaskPath)}">Открыть внутреннюю TASK</button>`:""}</div></section>
    </div>`;
  }
  function renderPlan() {
    const plan=detail.plan || {steps:[]}, progress=plan.progress || {}, locked=["running","completed","cancelled","superseded"].includes(detail.task.status)?"disabled":"";
    if(detail.task.action==="llm")return `<div class="panel"><h2>Один запрос вместо плана</h2><p class="section-note">Это отдельное обращение к модели, поэтому многоэтапный план здесь не создаётся. Ход массовой операции фиксируется общим счётчиком, а фактический запрос — одним этапом во вкладке «Этапы ИИ».</p><div class="kv"><span>Операция</span><b>${esc(detail.task.payload?.operationLabel||"Запрос к модели")}</b><span>Обработано</span><b>${esc(detail.task.execution?.progress?.total?`${detail.task.execution.progress.completed} из ${detail.task.execution.progress.total}`:"один запрос")}</b></div></div>`;
    return `<div class="panel"><div class="section-head"><div><h2>План выполнения · ревизия ${esc(plan.revision||0)}</h2><p class="section-note">План создан умной памятью и хранится отдельно от исходного ответа модели.</p></div><button data-action="edit-plan" ${locked}>Изменить план</button></div>
      ${progress.total?`<div class="plan-progress"><div><span>Выполнено ${progress.completed} из ${progress.total}</span><b>${progress.percent}%</b></div><i><u style="width:${progress.percent}%"></u></i></div>`:""}
      ${(plan.steps||[]).length?`<ol class="plan-list">${plan.steps.map((step,index)=>`<li class="plan-step ${esc(step.status||"pending")}"><span class="step-index">${index+1}</span><div><strong>${esc(step.title)}</strong>${step.description?`<p>${esc(step.description)}</p>`:""}<small>${esc(STAGE_STATUS[step.status]||step.status||"Ожидает")}</small></div></li>`).join("")}</ol>`:`<div class="empty-tab">Умная память ещё не сформировала план. После этапа анализа здесь появится реальный список шагов.</div>`}
      ${plan.summary?`<details><summary>Исходное резюме планирования</summary><div class="code">${esc(plan.summary)}</div></details>`:""}
    </div>`;
  }
  function renderStages() {
    const stages = detail.stages || detail.process?.stages || [];
    if (!selectedStageId || !stages.some(stage => stage.id === selectedStageId)) selectedStageId = detail.process?.activeStageId || stages[0]?.id;
    const selected = stages.find(stage => stage.id === selectedStageId) || stages[0];
    return `<div class="process-grid">
      <section class="route">${stages.map((stage,index) => `
        <article class="stage ${esc(stage.status)} ${stage.id === selectedStageId ? "selected" : ""}" data-stage="${esc(stage.id)}">
          <div class="stage-marker">${stage.status === "completed" ? "✓" : index + 1}</div>
          <div class="stage-body"><h3>${esc(stage.title)}</h3><p>${esc(STAGE_STATUS[stage.status] || stage.status)} · ${esc(stage.actualModelId || stage.requestedModelId || stage.modelId || "модель —")} · ${formatTokens(stage.usage)} ток.</p></div>
        </article>`).join("")}</section>
      <section class="panel">
        ${selected ? `<h2>${esc(selected.title)}</h2>
          ${selected.error ? `<div class="error-banner">${esc(selected.error)}</div>` : ""}
          <div class="kv"><span>Состояние</span><b>${esc(STAGE_STATUS[selected.status] || selected.status)}</b><span>Роль</span><b>${esc(selected.roleId || "—")}</b><span>Запланированная модель</span><b>${esc(selected.requestedModelId || selected.modelId || "—")}</b><span>Фактически использована</span><b>${esc(selected.actualModelId || "ещё не запускалась")}</b><span>Reasoning</span><b>${esc(selected.actualReasoningEffort || selected.requestedReasoningEffort || "—")}</b><span>Thread</span><b>${esc(selected.threadId||"—")}</b><span>Начало</span><b>${formatDate(selected.startedAt)}</b><span>Окончание</span><b>${formatDate(selected.finishedAt)}</b><span>Длительность</span><b>${formatDuration(selected.durationMs)}</b><span>Токены</span><b>${formatTokens(selected.usage)}</b></div>
          <h3>Итог этапа</h3><div class="code">${esc(selected.summary || "Этап ещё не сформировал отдельный результат.")}</div>` : `<div class="empty-tab">Маршрут пока не сформирован.</div>`}
      </section>
    </div>`;
  }
  function renderMemory() {
    const files=detail.materials?.attachments||[],capsules=detail.materials?.capsuleIds||[];
    return `<div class="panel"><h2>Память и материалы задачи</h2>${detail.memory?.length ? `<div class="data-list">${detail.memory.map(item => `<div class="data-row"><div><strong>${esc(item.title)}</strong><small>${esc(item.path)}</small></div><span>${esc(item.kind)}</span><button data-open="${esc(item.path)}">Открыть</button></div>`).join("")}</div>` : `<div class="empty-tab compact">Документы памяти ещё не созданы.</div>`}<h3>Привязанные капсулы (${capsules.length})</h3>${capsules.length?`<div class="chip-list">${capsules.map(id=>`<span>${esc(id)}</span>`).join("")}</div>`:`<p class="section-note">Капсулы не выбраны.</p>`}<h3>Снимки файлов (${files.length})</h3>${files.length?`<div class="data-list">${files.map(file=>`<div class="data-row"><div><strong>${esc(file.name)}</strong><small>${esc(file.snapshotPath)}</small></div><span>${new Intl.NumberFormat("ru-RU").format(file.size||0)} байт</span><button data-open="${esc(file.snapshotPath)}">Открыть</button></div>`).join("")}</div>`:`<p class="section-note">Файлы не прикреплены.</p>`}</div>`;
  }
  function renderModels() {
    const task = detail.task;
    if(task.action==="llm")return `<div class="panel"><h2>Модель запроса</h2><p class="section-note">Здесь зафиксирована модель, которая фактически обслужила этот запрос. Историческую запись нельзя менять задним числом.</p><div class="kv"><span>Модель</span><b>${esc(detail.summary.modelId||"—")}</b><span>Reasoning</span><b>${esc(detail.summary.reasoningEffort||"—")}</b><span>Токены</span><b>${formatTokens(detail.usage)}</b><span>Источник</span><b>${esc(task.payload?.source||"LLM")}</b></div></div>`;
    const options = [...templates.builtin,...templates.custom].map(item => `<option value="${esc(item.id)}" ${item.id === task.modelTemplateId ? "selected" : ""}>${esc(item.name)}</option>`).join("");
    const archived=["completed","cancelled","superseded"].includes(task.status),locked=archived?"disabled":"";
    const optionHtml=(items,selected)=>items.map(item=>`<option value="${esc(item.value)}" ${item.value===selected?"selected":""}>${esc(item.label)}</option>`).join("");
    return `<div class="panel"><h2>Распределение моделей по этапам</h2>
      <p class="section-note model-route-explanation">Каждая строка отвечает за свой этап: модель «План» составляет план, «Выполнение» меняет проект, а модели проверки оценивают результат. Уже запущенные этапы зафиксированы; изменения применяются только к будущим.</p>
      <div class="model-route-toolbar">
        <label>Основа маршрута<select id="taskModelTemplate" ${locked}>${options}</select></label>
        <div class="model-route-summary"><strong id="modelRouteStatus">Маршрут применён · ревизия ${Number(task.agentPackRevision||1)}</strong><small>Измените нужные строки и подтвердите всё одной кнопкой.</small></div>
        <button data-action="new-template" ${locked}>＋ Свой шаблон</button>
        <button class="primary" data-action="apply-model-route" disabled>Применить модели</button>
      </div>
      <div class="model-route-list">${detail.models.map(item => {const model=item.requestedModelId||item.modelId||"gpt-5.6-terra",reasoning=item.requestedReasoningEffort||item.reasoningEffort||"medium",disabled=item.editable&&!archived?"":"disabled";return `<article class="model-route-row" data-model-route="${esc(item.stageId)}"><div><strong>${esc(item.stageTitle)}</strong><small>${esc(STAGE_STATUS[item.status]||item.status)} · ${esc(item.roleId||"роль не назначена")}</small>${item.actualModelId?`<em>Фактически: ${esc(item.actualModelId)} · ${esc(item.actualReasoningEffort||"—")}</em>`:""}</div><label>Модель<select data-stage-model="${esc(item.stageId)}" data-original="${esc(model)}" ${disabled}>${optionHtml(modelChoices(model),model)}</select></label><label>Reasoning<select data-stage-reasoning="${esc(item.stageId)}" data-original="${esc(reasoning)}" ${disabled}>${optionHtml(reasoningChoices(model,reasoning),reasoning)}</select></label></article>`;}).join("")}</div></div>`;
  }
  function markModelRouteDirty(stageId=null) {
    if(stageId)document.querySelector(`[data-model-route="${stageId}"]`)?.classList.add("dirty");
    const button=document.querySelector('[data-action="apply-model-route"]');if(button)button.disabled=false;
    const status=$("modelRouteStatus");if(status){status.textContent="Есть неприменённые изменения";status.classList.add("dirty");}
  }
  function renderChecks() {
    const value = detail.checks;
    if(detail.task.action==="llm")return `<div class="panel"><h2>Проверки не требуются</h2><p class="section-note">Эта карточка фиксирует сам факт обращения к модели, его состояние, маршрут и результат. Она не является задачей на изменение проекта, поэтому отдельный этап проверки не запускается.</p></div>`;
    const locked = ["running","completed","cancelled","superseded"].includes(detail.task.status) ? "disabled" : "";
    return `<div class="panel"><div class="section-head"><div><h2>${esc(VERIFY[value.level] || value.level)}</h2><p class="section-note">${value.participation==="user_and_ai"?"Разрешены автоматические проверки и обоснованные действия пользователя.":"Только проверки, которые ИИ может выполнить самостоятельно."}</p></div></div>
      <div class="settings-strip"><label>Уровень проверки<select id="taskVerification" ${locked}><option value="none" ${value.level==="none"?"selected":""}>Без проверки</option><option value="quick" ${value.level==="quick"?"selected":""}>Быстрая</option><option value="standard" ${value.level==="standard"?"selected":""}>Стандартная</option><option value="full" ${value.level==="full"?"selected":""}>Полная</option></select></label><span></span><span></span><span></span><button class="primary" data-action="save-verification" ${locked}>Сохранить</button></div>
      <section class="metric-grid compact-metrics"><article class="metric-card"><span>Всего</span><strong>${value.total}</strong></article><article class="metric-card"><span>Успешно</span><strong>${value.passed}</strong></article><article class="metric-card"><span>Ошибки</span><strong>${value.failed}</strong></article><article class="metric-card"><span>Пользователь</span><strong>${value.user}</strong></article></section>
      <h3>Команды и доказательства</h3>${value.items.length ? `<div class="check-list">${value.items.map(check => `<article class="check-row ${esc(check.status)}"><span class="check-actor">${check.actor==="user"?"Человек":"ИИ"}</span><div><strong>${esc(check.title)}</strong><small>${esc(check.command||check.details||"Доказательство сохранено в квитанции")}</small></div><b>${esc(check.status)}</b></article>`).join("")}</div>` : `<div class="empty-tab">Результаты проверки пока отсутствуют. Ничего не дорисовано искусственно.</div>`}</div>`;
  }
  function renderHistory() {
    return detail.history?.length ? `<div class="panel">${detail.history.map(item => `<div class="history-row"><time>${formatDate(item.at)}</time><div><strong>${esc(item.type || "событие")}</strong>${item.reason ? `<div>${esc(item.reason)}</div>` : ""}</div></div>`).join("")}</div>` : `<div class="empty-tab">История пока пуста.</div>`;
  }
  function renderResult() {
    const result = detail.result;
    if (!result) return `<div class="empty-tab">Итог задачи появится после анализа или выполнения.</div>`;
    return `<div class="panel"><h2>Итог задачи</h2>${result.error ? `<div class="error-banner">${esc(result.error)}</div>` : ""}<div class="result-summary">${esc(result.summary || "Итог без текстового резюме.")}</div><h3>Машинные данные</h3><div class="code">${esc(JSON.stringify(result,null,2))}</div></div>`;
  }
  function renderTab() {
    if (!detail) return;
    const renderers = {task:renderTaskOverview,plan:renderPlan,stages:renderStages,checks:renderChecks,models:renderModels,memory:renderMemory,history:renderHistory,result:renderResult};
    $("tabContent").innerHTML = (renderers[currentTab] || renderTaskOverview)();
  }
  function render() { renderToolbar(); renderList(); renderHeader(); renderTab(); }
  async function refresh({keepDetail=true}={}) {
    const version = ++loadVersion;
    try {
      const [nextOverview,nextTemplates] = await Promise.all([api.overview(),allTemplates().length?Promise.resolve(templates):api.modelTemplates()]);
      if (version !== loadVersion) return;
      const nextSelectedId = selectedId && nextOverview.tasks.some(task => task.id === selectedId) ? selectedId : nextOverview.tasks[0]?.id || null;
      const nextDetail = nextSelectedId && keepDetail ? await api.detail(nextSelectedId) : nextSelectedId ? await api.detail(nextSelectedId) : null;
      if (version !== loadVersion) return;
      overview = nextOverview;
      templates = nextTemplates;
      selectedId = nextSelectedId;
      detail = nextDetail;
      render();
    } catch (error) {
      if (version !== loadVersion) return;
      overview = null; detail = null; render(); notify(error);
    }
  }
  async function selectTask(id) {
    const version = ++loadVersion;
    selectedId = id;
    selectedStageId = null;
    const nextDetail = await api.detail(id);
    if (version !== loadVersion) return;
    detail = nextDetail;
    render();
  }
  async function command(action) {
    const task = selectedSummary();
    if (!task || busy) return;
    setBusy(true);
    try {
      if (action === "start") {
        if (task.status === "waiting") await api.approveExecution(task.id);
        else if (["failed","interrupted","paused"].includes(task.status)) await api.retry(task.id);
        else await api.sendToCodex(task.id);
      }
      if (action === "pause") await api.pause(task.id);
      if (action === "stop") await api.stop(task.id);
      await refresh();
    } catch (error) { notify(error); }
    finally { setBusy(false); }
  }
  async function loadTemplates() {
    templates = await api.modelTemplates();
    $("modelTemplate").innerHTML = [...templates.builtin,...templates.custom].map(item => `<option value="${esc(item.id)}">${esc(item.name)}</option>`).join("");
  }
  async function openNewTask() {
    try {
      const defaults = await api.defaults();
      await loadTemplates();
      $("taskForm").reset();
      $("executionLevel").value = defaults.executionLevel || "work";
      $("modelTemplate").value = defaults.modelTemplateId || "builtin-ordinary";
      $("verification").value = defaults.verification || "standard";
      $("model").value = defaults.modelId || "";
      $("reasoning").value = defaults.reasoningEffort || "";
      attachments = [];
      $("filesNote").textContent = "Файлы не выбраны";
      $("taskDialog").showModal();
    } catch (error) { notify(error); }
  }
  async function saveTask(status) {
    const title = $("title").value.trim();
    const description = $("description").value.trim();
    if (!title || !description) { notify(new Error("Заполните название и описание задачи.")); return; }
    setBusy(true);
    try {
      const task = await api.create({title,description,status,priority:$("priority").value,executionLevel:$("executionLevel").value,modelTemplateId:$("modelTemplate").value,verification:$("verification").value,modelId:$("model").value.trim()||null,reasoningEffort:$("reasoning").value.trim()||null,attachments});
      $("taskDialog").close();
      selectedId = task.id;
      await refresh();
    } catch (error) { notify(error); }
    finally { setBusy(false); }
  }

  $("taskList").addEventListener("click", event => {
    const card = event.target.closest(".task-card");
    if (card) selectTask(card.dataset.id).catch(notify);
  });
  document.addEventListener("click",event=>{
    const closeButton=event.target.closest("[data-dialog-close]");if(!closeButton)return;
    event.preventDefault();
    const dialog=closeButton.closest("dialog");if(dialog?.open)dialog.close("cancel");
  });
  $("tabs").addEventListener("click", event => {
    const button = event.target.closest("button[data-tab]");
    if (!button) return;
    currentTab = button.dataset.tab;
    [...$("tabs").children].forEach(item => item.classList.toggle("active", item === button));
    renderTab();
  });
  $("tabContent").addEventListener("click", event => {
    const stage = event.target.closest("[data-stage]");
    if (stage) { selectedStageId = stage.dataset.stage; renderTab(); return; }
    const open = event.target.closest("[data-open]");
    if (open) window.desktopAPI.openFile(open.dataset.open).catch(notify);
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (action === "save-task") {
      setBusy(true);
      api.update(selectedId,{title:$("editTaskTitle").value.trim(),description:$("editTaskDescription").value.trim(),priority:$("editTaskPriority").value})
        .then(()=>refresh()).catch(notify).finally(()=>setBusy(false));
    }
    if (action === "edit-plan") {
      $("planRevision").value=String(detail.plan?.revision||0);
      $("planSteps").value=(detail.plan?.steps||[]).map((step,index)=>`${index+1}. ${step.title}`).join("\n");
      $("planDialog").showModal();
    }
    if (action === "new-template") openCustomTemplateDialog().catch(notify);
    if (action === "apply-model-route") {
      const routes=[...document.querySelectorAll("[data-stage-model]:not(:disabled)")].map(select=>({stageId:select.dataset.stageModel,modelId:select.value,reasoningEffort:document.querySelector(`[data-stage-reasoning="${select.dataset.stageModel}"]`)?.value||"medium"}));
      setBusy(true);
      api.updateStageRoutes(selectedId,{modelTemplateId:$("taskModelTemplate").value,routes})
        .then(() => refresh()).catch(notify).finally(()=>setBusy(false));
    }
    if (action === "save-verification") {
      setBusy(true);
      api.update(selectedId,{verification:$("taskVerification").value})
        .then(() => refresh()).catch(notify).finally(() => setBusy(false));
    }
  });
  $("tabContent").addEventListener("change",event=>{
    const templateSelect=event.target.closest("#taskModelTemplate");
    if(templateSelect){
      const template=allTemplates().find(item=>item.id===templateSelect.value),groups=templateGroups(template);
      document.querySelectorAll("[data-stage-model]:not(:disabled)").forEach(modelSelect=>{
        const stageId=modelSelect.dataset.stageModel,pair=groups[stageId]||groups.analysis||{},model=pair.modelId||modelSelect.value,reasoningValue=pair.reasoningEffort||"medium";
        replaceOptions(modelSelect,modelChoices(model),model);
        const reasoning=document.querySelector(`[data-stage-reasoning="${stageId}"]`);if(reasoning)replaceOptions(reasoning,reasoningChoices(model,reasoningValue),reasoningValue);
        markModelRouteDirty(stageId);
      });
      markModelRouteDirty();return;
    }
    const modelSelect=event.target.closest("[data-stage-model]");
    if(modelSelect){
      const stageId=modelSelect.dataset.stageModel,reasoning=document.querySelector(`[data-stage-reasoning="${stageId}"]`),selected=reasoning?.value||"medium";
      if(reasoning)replaceOptions(reasoning,reasoningChoices(modelSelect.value,selected),selected);
      markModelRouteDirty(stageId);return;
    }
    const reasoningSelect=event.target.closest("[data-stage-reasoning]");if(reasoningSelect)markModelRouteDirty(reasoningSelect.dataset.stageReasoning);
  });
  let searchRenderTimer = null;
  $("search").addEventListener("input", () => {
    clearTimeout(searchRenderTimer);
    searchRenderTimer = setTimeout(renderList, 70);
  });
  $("statusFilter").addEventListener("change", renderList);
  $("newTask").onclick = openNewTask;
  $("startTask").onclick = () => command("start");
  $("pauseTask").onclick = () => command("pause");
  $("stopTask").onclick = () => command("stop");
  $("chooseProject").onclick = async () => { try { const result = await api.chooseProject(); if (!result.canceled) { selectedId = null; await refresh(); } } catch (error) { notify(error); } };
  $("refresh").onclick = () => refresh();
  $("taskSettings").onclick = () => openTaskSettings({tab:"tasks"});
  $("taskSettingsTabs").addEventListener("click",event=>{const button=event.target.closest("[data-settings-tab]");if(button)setTaskSettingsTab(button.dataset.settingsTab);});
  $("settingsTemplateSelect").addEventListener("change",()=>{settingsTemplateId=$("settingsTemplateSelect").value;renderSettingsTemplate();});
  for(const [group,fields] of Object.entries(MODEL_GROUP_FIELDS))$(fields.model).addEventListener("change",()=>fillReasoning(group,$(fields.reasoning).value));
  for(const [group,fields] of Object.entries(CUSTOM_TEMPLATE_FIELDS))$(fields.model).addEventListener("change",()=>replaceOptions($(fields.reasoning),reasoningChoices($(fields.model).value,$(fields.reasoning).value),$(fields.reasoning).value));
  $("saveTaskSettings").onclick=saveTaskSettings;
  $("addFiles").onclick = async () => { try { attachments = [...attachments,...await window.desktopAPI.chooseFiles()]; $("filesNote").textContent = `Выбрано: ${attachments.length}`; } catch (error) { notify(error); } };
  $("saveDraft").onclick = () => saveTask("draft");
  $("saveQueue").onclick = () => saveTask("queued");
  $("savePlan").onclick = async () => {
    const steps=$("planSteps").value.split(/\r?\n/).map(line=>line.replace(/^\s*(?:\d+[.)]|[-*•])\s*/,"").trim()).filter(Boolean).map((title,index)=>({position:index+1,title,status:"pending"}));
    if(!steps.length){notify(new Error("Добавьте хотя бы один шаг плана."));return;}
    setBusy(true);
    try{await api.updatePlan(selectedId,{revision:Number($("planRevision").value||0),steps});$("planDialog").close();await refresh();}
    catch(error){notify(error);}finally{setBusy(false);}
  };
  $("saveTemplate").onclick = async () => {
    try {
      const saved = await api.saveModelTemplate({name:$("templateName").value,groups:{
        intake:{modelId:$("intakeModel").value,reasoningEffort:$("intakeReasoning").value},
        context:{modelId:$("contextModel").value,reasoningEffort:$("contextReasoning").value},
        analysis:{modelId:$("analysisModel").value,reasoningEffort:$("analysisReasoning").value},
        plan:{modelId:$("planModel").value,reasoningEffort:$("planReasoning").value},
        execution:{modelId:$("executionModel").value,reasoningEffort:$("executionReasoning").value},
        verification:{modelId:$("verificationModel").value,reasoningEffort:$("verificationReasoning").value},
        finalize:{modelId:$("finalizeModel").value,reasoningEffort:$("finalizeReasoning").value}
      }});
      $("templateDialog").close();
      templates = await api.modelTemplates();
      if (currentTab === "models") {
        renderTab();
        $("taskModelTemplate").value = saved.id;
        $("taskModelTemplate").dispatchEvent(new Event("change",{bubbles:true}));
      }
    } catch (error) { notify(error); }
  };
  let refreshTimer = null;
  api?.subscribe(() => {
    if(busy)return;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => refresh().catch(() => {}), 160);
  });
  api?.subscribeNavigation(navigation=>{if(navigation?.dialog==="settings")openTaskSettings({tab:navigation.tab||"tasks",templateId:navigation.templateId||null});});
  codex?.subscribeToStatus(status => {
    const online = ["ready","authenticated","connected"].includes(status?.phase);
    $("codexDot").classList.toggle("online", online);
    $("codexState").textContent = online ? "Codex готов" : "Codex";
  });
  setInterval(() => {
    const active = overview?.dispatcher?.active?.[0];
    $("sessionTime").textContent = active ? formatDuration(Date.now() - Date.parse(active.startedAt)) : formatDuration(Date.now() - sessionStartedAt);
  },1000);
  refresh();
})();
