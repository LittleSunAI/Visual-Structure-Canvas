(() => {
  const api = window.desktopAPI?.codex, $ = id => document.getElementById(id);
  const appShell = $("appShell"), workspaceBody = $("workspaceBody"), divider = $("codexChatDivider"), panelToggle = $("toggleCodexChat"), chatPanel = $("codexChatPanel"), chatHeader = chatPanel.querySelector(".codex-chat-header"), composer = chatPanel.querySelector(".codex-composer"), history = $("codexChatHistory"), input = $("codexChatInput"), inputResizeHandle = $("codexInputResizeHandle"), status = $("codexChatStatus"), error = $("codexChatError"), send = $("codexChatSend"), stop = $("codexChatStop"), login = $("codexChatLogin"), attach = $("codexChatAttach"), strip = $("codexAttachmentStrip"), contextBar = $("codexCanvasContext"), topOverlay = $("codexChatTopOverlay");
  const normalSettingsGroup = chatPanel.querySelector(".codex-chat-models"), modelSelect = $("codexModel"), reasoningSelect = $("codexReasoning"), accessSelect = $("codexAccess"), fullAccessConfirm = $("codexFullAccessConfirm"), fullAccessAccept = $("codexFullAccessAccept"), fullAccessCancel = $("codexFullAccessCancel");
  const managedModeButton = $("codexManagedMode"), managedOptions = $("codexManagedOptions"), managedProfileSelect = $("codexManagedProfile"), managedModelTemplateSelect = $("codexModelTemplate"), managedVerificationSelect = $("codexVerificationProfile"), managedManualVerificationSelect = $("codexManualVerification"), managedModelTemplateSettings = $("codexModelTemplateSettings");
  const titleButton = $("codexCurrentTitle"), headerNew = $("codexHeaderNew"), headerHistory = $("codexHeaderHistory"), historyOverlay = $("codexHistoryOverlay"), historyOverlayBody = $("codexHistoryOverlayBody"), historyOverlayClose = $("codexHistoryOverlayClose");
  const LAYOUT_KEY = "companion_architecture_codex_chat_layout_v5", PREVIOUS_LAYOUT_KEY = "companion_architecture_codex_chat_layout_v4", MESSAGE_WIDTHS_KEY = "companion_architecture_codex_message_widths_v1", OWN_MODEL_TEMPLATE_ID = "custom:own", DEFAULT_DOCUMENT_TITLE = document.title, LABELS = {disconnected:"не подключён", connecting:"подключение", ready:"готов", sending:"отправка", generating:"генерация ответа", stopped:"остановлено", error:"ошибка"};
  const MIN_INPUT_HEIGHT = 52, MIN_HISTORY_HEIGHT = 38, MIN_CANVAS_HEIGHT = 150;
  let layout = {open:true,height:280}, resize = null, inputResize = null, messageResize = null, messageWidths = {user:760,assistant:760}, latestState = null, awaitingFullAccess = false, historyOverlayOpen = false, historyLoading = false, canvasSelection = window.getCanvasCodexSelection?.() || {selectedCapsuleIds:[],nodes:[],connections:[]}, includeMaterials = false, managedMode = {enabled:false,executionLevel:"work",modelTemplateId:"builtin-ordinary",verification:"standard",manualVerification:false,projectRoot:null}, managedModeLoading = false, localError = "";
  let excludedCapsules = new Set(), excludedMaterials = new Set(), visibleNotification = "", notificationTimer = null, managedModeUpdateQueue = Promise.resolve(), managedModeUpdatePending = 0, managedModeUpdateEpoch = 0, managedTemplateCatalog = {builtin:[],custom:[]};
  try {
    const currentLayout = JSON.parse(localStorage.getItem(LAYOUT_KEY) || "null");
    if (currentLayout) Object.assign(layout, currentLayout);
    else {
      const previousLayout = JSON.parse(localStorage.getItem(PREVIOUS_LAYOUT_KEY) || "null");
      if (previousLayout) {
        Object.assign(layout, previousLayout);
        layout.height = Math.max(150, (Number(previousLayout.height) || 280) - 4);
      } else layout.height = 276;
    }
  } catch (_) { layout = {open:true,height:276}; }
  try { messageWidths = {...messageWidths, ...JSON.parse(localStorage.getItem(MESSAGE_WIDTHS_KEY) || "{}")} } catch (_) {}
  const saveLayout = () => { try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch (_) {} };
  const applyMessageWidths = () => { history.style.setProperty("--codex-user-message-width", `${messageWidths.user}px`); history.style.setProperty("--codex-assistant-message-width", `${messageWidths.assistant}px`); };
  const saveMessageWidths = () => { try { localStorage.setItem(MESSAGE_WIDTHS_KEY, JSON.stringify(messageWidths)); } catch (_) {} };
  const invoke = async (method, ...args) => { if (api?.[method]) { const result = await api[method](...args); render(result); return result; } };
  const materialKey = item => `${item.ownerCapsuleId || ""}:${item.id || item.relativePath || item.name}`;
  function syncTopOverlay() { topOverlay.hidden = strip.hidden && contextBar.hidden; }
  function showNotification(message) {
    const text = String(message || "").trim();
    if (!text) { visibleNotification = ""; return; }
    if (text === visibleNotification) return;
    visibleNotification = text;
    clearTimeout(notificationTimer);
    error.textContent = text;
    error.classList.add("is-visible");
    notificationTimer = setTimeout(() => { error.classList.remove("is-visible"); error.textContent = ""; }, 5000);
  }
  function composerFixedHeight() { return Math.max(0, composer.offsetHeight - input.offsetHeight); }
  function hasEmbeddedControlStrip() { return document.documentElement.dataset.codexPanelLayout === "center"; }
  function minimumChatHeight() { return Math.max(150, Math.ceil(composerFixedHeight() + MIN_INPUT_HEIGHT + MIN_HISTORY_HEIGHT + (hasEmbeddedControlStrip() ? chatHeader.offsetHeight : 0) + 3)); }
  function maximumChatHeight(minimum = minimumChatHeight()) { return Math.max(minimum, workspaceBody.clientHeight - MIN_CANVAS_HEIGHT); }
  function clampChatHeight(value) { const minimum = minimumChatHeight(); return Math.max(minimum, Math.min(maximumChatHeight(minimum), Number(value) || minimum)); }
  function syncPanelLayoutBounds() {
    const bounds = workspaceBody.getBoundingClientRect();
    appShell.style.setProperty("--codex-center-left", `${Math.max(0, bounds.left)}px`);
    appShell.style.setProperty("--codex-center-right", `${Math.max(0, window.innerWidth - bounds.right)}px`);
  }
  function applyLayout() {
    syncPanelLayoutBounds();
    const embedded = hasEmbeddedControlStrip();
    workspaceBody.classList.toggle("codex-collapsed", !layout.open);
    appShell.classList.toggle("codex-collapsed", !layout.open);
    if(layout.open&&workspaceBody.clientHeight>0)layout.height=clampChatHeight(layout.height);
    workspaceBody.style.setProperty("--codex-height", `${layout.height}px`);
    appShell.style.setProperty("--codex-height", `${layout.height}px`);
    appShell.style.setProperty("--codex-controls-height", `${Math.ceil(chatHeader.scrollHeight)}px`);
    const toggleLabel = layout.open
      ? (embedded ? "Свернуть панель Codex полностью" : "Свернуть историю и поле ввода")
      : (embedded ? "Развернуть панель Codex" : "Развернуть историю и поле ввода");
    panelToggle.setAttribute("aria-label", toggleLabel);
    panelToggle.title = toggleLabel;
    panelToggle.setAttribute("aria-expanded", String(layout.open));
    limitInputHeight();
  }
  function inputHeightLimit() { return Math.max(MIN_INPUT_HEIGHT, Math.floor(chatPanel.clientHeight - composerFixedHeight() - MIN_HISTORY_HEIGHT - (hasEmbeddedControlStrip() ? chatHeader.offsetHeight : 0) - 3)); }
  function limitInputHeight() { const maxHeight = inputHeightLimit(); input.style.maxHeight = `${maxHeight}px`; if (input.offsetHeight > maxHeight) input.style.height = `${maxHeight}px`; }
  function selectedContext() {
    const selected = new Set((canvasSelection.selectedCapsuleIds || []).filter(id => !excludedCapsules.has(String(id))));
    const nodes = (canvasSelection.nodes || []).filter(node => selected.has(String(node.id)));
    return {...canvasSelection, selectedCapsuleIds: nodes.map(node => String(node.id)), nodes, includeAttachedMaterials: includeMaterials, excludedMaterialKeys: [...excludedMaterials]};
  }
  function contextMaterials(context) {
    const seen = new Set();
    const items = context.nodes.flatMap(node => (node.attachments || []).map(asset => ({...asset, ownerCapsuleId:node.id, ownerCapsuleTitle:node.title, extension:(asset.name || asset.relativePath || "").match(/\.[^.]+$/)?.[0]?.toLowerCase() || ""})));
    return items.filter(item => {
      const key = materialKey(item); if (seen.has(key) || excludedMaterials.has(key)) return false; seen.add(key); return true;
    });
  }
  function chip(item, removable = false) { const node = document.createElement("span"); node.className = "codex-attachment-chip"; node.title = `${item.name} · ${item.kind || item.origin || "файл"}`; node.textContent = `${item.kind === "image" ? "🖼" : item.kind === "document" ? "📄" : "📎"} ${item.name}`; if (removable) { const button = document.createElement("button"); button.textContent = "×"; button.onclick = () => invoke("removeAttachment", item.id); node.append(button); } return node; }
  function renderCanvasContext() {
    const context = selectedContext(); contextBar.replaceChildren(); contextBar.hidden = !context.nodes.length; if (!context.nodes.length) { syncTopOverlay(); return; }
    const title = document.createElement("div"); title.className = "codex-context-title"; title.textContent = "Выбранный контекст";
    const chips = document.createElement("div"); chips.className = "codex-context-chips";
    context.nodes.forEach(node => { const item = document.createElement("span"), label = document.createElement("span"), meta = document.createElement("small"), remove = document.createElement("button"); item.className = "codex-context-chip"; item.title = `${node.title || "Без названия"}${node.description ? `\n${node.description}` : ""}`; label.textContent = node.title || "Без названия"; meta.textContent = node.category || node.type || ""; remove.textContent = "×"; remove.title = "Исключить только из текущего сообщения"; remove.onclick = () => { excludedCapsules.add(String(node.id)); renderCanvasContext(); }; item.append(label); if (meta.textContent) item.append(meta); item.append(remove); chips.append(item); });
    const options = document.createElement("label"); options.className = "codex-context-options"; const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.checked = includeMaterials; checkbox.onchange = () => { includeMaterials = checkbox.checked; renderCanvasContext(); }; options.append(checkbox, document.createTextNode("Материалы капсул"));
    const materials = document.createElement("div"); materials.className = "codex-context-materials"; const list = contextMaterials(context); materials.hidden = !includeMaterials; if (includeMaterials) { const heading = document.createElement("div"); heading.className = "codex-context-title"; heading.textContent = `Материалы капсул · ${list.length}`; materials.append(heading); list.forEach(item => { const material = document.createElement("span"), remove = document.createElement("button"), isImage = [".png",".jpg",".jpeg",".webp"].includes(item.extension); material.className = `codex-context-material${isImage ? " image" : ""}`; material.title = `${item.name}\nКапсула: ${item.ownerCapsuleTitle || "—"}\nПуть: ${item.projectCopyPath || item.relativePath || "—"}${item.size ? `\n${Math.round(item.size / 1024)} КБ` : ""}`; if (isImage && item.sourcePath) { const preview = document.createElement("img"); preview.className = "codex-context-material-thumb"; preview.alt = item.name; preview.src = `file:///${String(item.sourcePath).replace(/\\/g, "/")}`; preview.title = "Открыть изображение"; preview.onclick = () => window.desktopAPI?.openFile(item.sourcePath); material.append(preview); } material.append(document.createTextNode(item.name)); remove.textContent = "×"; remove.title = "Исключить только из текущего сообщения"; remove.onclick = () => { excludedMaterials.add(materialKey(item)); renderCanvasContext(); }; material.append(remove); materials.append(material); }); }
    contextBar.append(title, chips, options, materials); syncTopOverlay();
  }
  function renderMessageContext(message, parent) { const context = message.canvasContext; if (!context?.capsules?.length) return; const box = document.createElement("div"); box.className = "codex-message-attachments"; context.capsules.forEach(capsule => box.append(chip({name:capsule.title, kind:"capsule"}))); (context.materials || []).forEach(material => box.append(chip(material))); parent.append(box); if (message.warnings?.length) { const warning = document.createElement("div"); warning.className = "codex-context-warning"; warning.textContent = message.warnings.join(" "); parent.append(warning); } }
  function messageWidthLimit() { const style = getComputedStyle(history); return Math.max(260, history.clientWidth - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0)); }
  function beginMessageResize(event, role) { const handle = event.currentTarget; const max = messageWidthLimit(); messageResize = {handle, role, startX:event.clientX, startWidth:Math.min(max, Number(messageWidths[role]) || 760)}; handle.setPointerCapture(event.pointerId); event.preventDefault(); }
  function updateMessageResize(event) { if (!messageResize) return; const direction = messageResize.role === "assistant" ? 1 : -1; const max = messageWidthLimit(); messageWidths[messageResize.role] = Math.round(Math.max(260, Math.min(max, messageResize.startWidth + direction * (event.clientX - messageResize.startX)))); applyMessageWidths(); }
  function endMessageResize() { if (!messageResize) return; messageResize = null; saveMessageWidths(); }
  function addMessageResizeHandle(item, role) { if (role !== "user" && role !== "assistant") return; const handle = document.createElement("div"); handle.className = `codex-message-width-handle ${role}`; handle.title = role === "user" ? "Потяните: ширина всех ваших сообщений" : "Потяните: ширина всех ответов Codex"; handle.setAttribute("aria-hidden", "true"); handle.addEventListener("pointerdown", event => beginMessageResize(event, role)); handle.addEventListener("pointermove", updateMessageResize); ["pointerup", "pointercancel"].forEach(type => handle.addEventListener(type, endMessageResize)); item.append(handle); }
  function renderMessages(messages) { history.replaceChildren(); applyMessageWidths(); if (!messages.length) { const empty = document.createElement("div"); empty.className = "codex-message system"; empty.textContent = "Новый чат\nНачните новый разговор с Codex"; history.append(empty); } messages.forEach(message => { const item = document.createElement("div"); item.className = `codex-message ${message.role}${message.stopped ? " stopped" : ""}`; item.textContent = message.text || (message.streaming ? "…" : ""); if (message.attachments?.length) { const files = document.createElement("div"); files.className = "codex-message-attachments"; message.attachments.forEach(file => files.append(chip(file))); item.append(files); } renderMessageContext(message, item); addMessageResizeHandle(item, message.role); history.append(item); }); history.scrollTop = history.scrollHeight; }
  function option(value, label, selected) { const node = document.createElement("option"); node.value = value; node.textContent = label; node.selected = selected; return node; }
  function renderSelectors(state) {
    const catalog = state.modelCatalog || {status:"idle",models:[]}, models = catalog.models || [];
    modelSelect.replaceChildren();
    if (!models.length) modelSelect.append(option("", catalog.status === "loading" ? "Загрузка моделей…" : "Модели недоступны", true));
    else models.forEach(model => modelSelect.append(option(model.id, model.displayName, model.id === catalog.selectedModelId)));
    modelSelect.disabled = !models.length || managedMode.enabled;
    const model = models.find(item => item.id === catalog.selectedModelId), efforts = model?.supportedReasoningEfforts || [];
    reasoningSelect.replaceChildren();
    if (!efforts.length) reasoningSelect.append(option("", "По умолчанию", true));
    else efforts.forEach(effort => reasoningSelect.append(option(effort.reasoningEffort, effort.reasoningEffort, effort.reasoningEffort === catalog.selectedReasoningEffort)));
    reasoningSelect.disabled = !efforts.length || managedMode.enabled;
    accessSelect.value = state.accessMode || "none";
    accessSelect.disabled = managedMode.enabled;
    accessSelect.classList.toggle("full-access", state.accessMode === "fullAccess");
    fullAccessConfirm.hidden = !awaitingFullAccess || managedMode.enabled;
    window.dispatchEvent(new CustomEvent("codex:model-selection-rendered",{detail:{
      modelId:catalog.selectedModelId || "",
      modelName:model?.displayName || catalog.selectedModelId || "",
      reasoningEffort:catalog.selectedReasoningEffort || "",
      models:models.map(item=>({id:item.id,displayName:item.displayName || item.id,supportedReasoningEfforts:item.supportedReasoningEfforts || []}))
    }}));
  }
  function ensureManagedTemplateOption() {
    const id = managedMode.modelTemplateId || "builtin-ordinary";
    if (![...managedModelTemplateSelect.options].some(item => item.value === id)) managedModelTemplateSelect.append(option(id, `Модели: ${id.replace(/^custom:/, "")}`, true));
  }
  function allManagedTemplates() { return [...(managedTemplateCatalog.builtin || []),...(managedTemplateCatalog.custom || [])]; }
  function isEditableModelTemplate(id = managedMode.modelTemplateId) { return String(id || "").startsWith("custom:"); }
  function syncModelTemplateSettingsState(enabled = Boolean(managedMode.enabled)) {
    const editable = enabled && isEditableModelTemplate();
    managedModelTemplateSettings.disabled = managedModeLoading || !editable;
    managedModelTemplateSettings.title = editable ? "Настроить свой маршрут моделей" : "Выберите «Модели: своя», чтобы настроить маршрут";
  }
  async function refreshManagedTemplateOptions() {
    if(!managedMode.projectRoot||!window.desktopAPI?.tasks?.modelTemplates)return;
    try{
      const catalog=await window.desktopAPI.tasks.modelTemplates(),selected=managedMode.modelTemplateId||"builtin-ordinary";
      managedTemplateCatalog=catalog;
      const templates=[...(catalog.builtin||[]),...(catalog.custom||[]).filter(item=>item.id!==OWN_MODEL_TEMPLATE_ID)];
      managedModelTemplateSelect.replaceChildren(
        ...templates.map(item=>option(item.id,`Модели: ${item.name}`,item.id===selected)),
        option(OWN_MODEL_TEMPLATE_ID,"Модели: своя",selected===OWN_MODEL_TEMPLATE_ID)
      );
      ensureManagedTemplateOption();managedModelTemplateSelect.value=selected;
    }catch(_){ensureManagedTemplateOption();}
  }
  function renderManagedMode(state) {
    const enabled = Boolean(managedMode.enabled);
    managedModeButton.setAttribute("aria-pressed", String(enabled));
    managedModeButton.textContent = enabled ? "Умная память: ВКЛ" : "Умная память";
    managedModeButton.disabled = managedModeLoading || !state.currentProjectDirectory;
    managedModeButton.title = state.currentProjectDirectory ? (enabled ? "Умная память включена: сообщение станет задачей системы памяти" : "Включить умную память для этого проекта") : "Сначала откройте проект";
    normalSettingsGroup.hidden = enabled;
    managedOptions.hidden = !enabled;
    managedProfileSelect.value = managedMode.executionLevel || "work";
    ensureManagedTemplateOption();
    managedModelTemplateSelect.value = managedMode.modelTemplateId || "builtin-ordinary";
    managedVerificationSelect.value = managedMode.verification || "standard";
    managedManualVerificationSelect.value = managedMode.manualVerification ? "on" : "off";
    for (const control of [managedProfileSelect, managedModelTemplateSelect, managedVerificationSelect, managedManualVerificationSelect]) control.disabled = managedModeLoading || !enabled;
    syncModelTemplateSettingsState(enabled);
  }
  async function refreshManagedMode() {
    if (!api?.getManagedMode || managedModeLoading) return;
    const requestEpoch=managedModeUpdateEpoch;
    managedModeLoading = true;
    try {
      const loaded=await api.getManagedMode();
      if(requestEpoch===managedModeUpdateEpoch&&loaded)managedMode=loaded;
      if(requestEpoch===managedModeUpdateEpoch)await refreshManagedTemplateOptions();
      localError = "";
    } catch (caught) {
      localError = caught?.message || "Не удалось прочитать состояние сложного режима.";
    } finally {
      managedModeLoading = managedModeUpdatePending > 0;
      if (latestState) render(latestState);
    }
  }
  function renderAttachments(attachments) { strip.replaceChildren(); if (attachments.length) { const title = document.createElement("span"); title.className = "codex-attachment-title"; title.textContent = "Прикреплённые файлы"; strip.append(title); attachments.forEach(item => strip.append(chip(item, true))); const clear = document.createElement("button"); clear.className = "codex-attachments-clear"; clear.textContent = "Очистить"; clear.onclick = () => invoke("clearAttachments"); strip.append(clear); } strip.hidden = !attachments.length; topOverlay.classList.toggle("has-attachments", Boolean(attachments.length)); syncTopOverlay(); }
  function loadHistoryOverlay(options) {
    historyLoading = true;
    renderHistoryOverlay(latestState || {history:{threads:[]}});
    return api?.listChats(options).then(state => { historyLoading = false; if (state) render(state); return state; }).catch(caught => { historyLoading = false; localError = caught?.message || "Не удалось загрузить список чатов."; render(latestState); });
  }
  function renderHistoryOverlay(state) {
    historyOverlay.hidden = !historyOverlayOpen;
    if (!historyOverlayOpen) return;
    historyOverlayBody.replaceChildren();
    const toolbar = document.createElement("div"); toolbar.className = "codex-history-toolbar";
    const search = document.createElement("input"); search.placeholder = "Поиск чатов…"; search.value = state.history?.searchTerm || "";
    search.onkeydown = event => { if (event.key === "Enter") loadHistoryOverlay({archived:state.history?.archived, searchTerm:search.value}); };
    const archive = document.createElement("button"); archive.textContent = state.history?.archived ? "Активные" : "Архив";
    archive.onclick = () => loadHistoryOverlay({archived:!state.history?.archived});
    toolbar.append(search, archive); historyOverlayBody.append(toolbar);
    const threads = state.history?.threads || [];
    if (!threads.length && historyLoading) { const loading = document.createElement("div"); loading.className = "codex-history-empty"; loading.textContent = "Загрузка чатов…"; historyOverlayBody.append(loading); }
    if (!threads.length && !historyLoading) { const empty = document.createElement("div"); empty.className = "codex-history-empty"; empty.textContent = "Чатов пока нет."; historyOverlayBody.append(empty); }
    const runAction = async action => { try { const next = await action(); if (next) render(next); } catch (caught) { localError = caught?.message || "Не удалось изменить чат."; render(latestState); } };
    threads.forEach(thread => {
      const card = document.createElement("article"); card.className = "codex-history-card";
      const open = document.createElement("button"); open.className = "codex-history-open";
      const title = document.createElement("strong"); title.textContent = thread.name || thread.preview || "Новый чат";
      const preview = document.createElement("span"); preview.className = "preview"; preview.textContent = thread.preview || "Открыть чат";
      open.append(title, preview);
      open.onclick = () => { historyOverlayOpen = false; renderHistoryOverlay(state); invoke("openChat", thread.id); };
      const actions = document.createElement("div"); actions.className = "codex-history-card-actions";
      const actionButton = (symbol, label, handler) => { const button = document.createElement("button"); button.type = "button"; button.textContent = symbol; button.title = label; button.setAttribute("aria-label", label); button.onclick = event => { event.stopPropagation(); handler(); }; return button; };
      actions.append(
        actionButton("✎", "Переименовать", () => { const name = prompt("Название чата", thread.name || thread.preview || ""); if (name?.trim()) runAction(() => api?.renameThread(thread.id, name.trim())); }),
        state.history?.archived
          ? actionButton("↥", "Восстановить", () => runAction(() => api?.unarchiveChat(thread.id)))
          : actionButton("⇩", "Архивировать", () => runAction(() => api?.archiveThread(thread.id))),
        actionButton("×", "Удалить", () => { if (confirm(`Удалить чат «${thread.name || thread.preview || "без названия"}»?`)) runAction(() => api?.deleteThread(thread.id)); })
      );
      card.append(open, actions); historyOverlayBody.append(card);
    });
  }
  function render(state) { if (!state) return; latestState = state; if (state.currentProjectDirectory !== managedMode.projectRoot && !managedModeLoading) refreshManagedMode(); status.textContent = LABELS[state.phase] || state.phase; titleButton.textContent = state.currentThreadTitle || "Новый чат"; const projectPath = state.currentProjectDirectory || ""; document.title = projectPath ? `${projectPath} — ${DEFAULT_DOCUMENT_TITLE}` : DEFAULT_DOCUMENT_TITLE; showNotification(localError || state.error?.userMessage || state.modelCatalog?.notice || ""); renderSelectors(state); renderManagedMode(state); renderMessages(state.messages || []); renderAttachments(state.attachments || []); renderCanvasContext(); renderHistoryOverlay(state); const busy = ["connecting","sending","generating"].includes(state.phase), canStop = Boolean(state.hasActiveTurn); input.disabled = busy; send.disabled = busy; send.hidden = canStop; attach.disabled = busy; attach.hidden = canStop; stop.disabled = !canStop; stop.hidden = !canStop; login.hidden = state.error?.code !== "authentication_required"; }
  async function sendMessage() {
    const text = input.value.trim(), context = selectedContext();
    if (!text && !(latestState?.attachments || []).length && !context.selectedCapsuleIds.length) return;
    try {
      let approval=null;
      if(managedMode.enabled){
        const preflight=await window.desktopAPI.aiSafety.preflight({scope:{kind:"project",path:""},mode:"managed-task",modelId:modelSelect.value,reasoningEffort:reasoningSelect.value});
        approval=await window.ProductivitySuite.reviewManagedTaskPreflight(preflight);
        if(!approval)return input.focus();
        approval={approvalId:preflight.approvalId,confirmed:approval.confirmed};
      }else{
        const preflight=await window.desktopAPI.aiSafety.messagePreflight({text,attachments:latestState?.attachments||[],selectedCapsuleCount:context.selectedCapsuleIds.length,modelId:modelSelect.value,reasoningEffort:reasoningSelect.value});
        const reviewed=await window.ProductivitySuite.reviewMessagePreflight(preflight);if(!reviewed)return input.focus();
        await window.desktopAPI.aiSafety.approve({approvalId:preflight.approvalId,confirmed:reviewed.confirmed});
      }
      const next = managedMode.enabled ? await api?.sendManagedMessage({text, canvasContext:context,...approval}) : await api?.sendChatMessage({text, canvasContext:context});
      if (!next) return; localError = ""; render(next);
      if (next.phase !== "error") { input.value = ""; includeMaterials = false; excludedCapsules = new Set(); excludedMaterials = new Set(); renderCanvasContext(); }
    } catch (caught) { localError = caught?.message || "Не удалось отправить сообщение."; render(latestState); }
    input.focus();
  }
  panelToggle.addEventListener("click", event => { event.stopPropagation(); layout.open = !layout.open; applyLayout(); saveLayout(); }); divider.addEventListener("pointerdown", event => { if (layout.open) { resize = {startY:event.clientY,height:layout.height}; divider.classList.add("is-resizing");divider.setPointerCapture(event.pointerId); } }); divider.addEventListener("pointermove", event => { if (resize) { layout.height = clampChatHeight(resize.height + resize.startY - event.clientY); applyLayout(); } }); ["pointerup","pointercancel"].forEach(type => divider.addEventListener(type, () => { if (resize) { resize = null;divider.classList.remove("is-resizing");saveLayout(); } }));
  inputResizeHandle.addEventListener("pointerdown", event => { inputResize = {startY:event.clientY,height:input.offsetHeight}; inputResizeHandle.setPointerCapture(event.pointerId); event.preventDefault(); }); inputResizeHandle.addEventListener("pointermove", event => { if (inputResize) input.style.height = `${Math.max(MIN_INPUT_HEIGHT, Math.min(inputHeightLimit(), inputResize.height + inputResize.startY - event.clientY))}px`; }); ["pointerup","pointercancel"].forEach(type => inputResizeHandle.addEventListener(type, () => { inputResize = null; }));
  send.onclick = sendMessage; stop.onclick = () => invoke("stopChatTurn"); login.onclick = () => api?.startLogin(); attach.onclick = () => invoke("chooseAttachments"); titleButton.onclick = () => input.focus(); const makeNewChat = () => invoke("newChat"); headerNew.onclick = makeNewChat; const openHistory = () => { historyOverlayOpen = true; loadHistoryOverlay({archived:false}); }; headerHistory.onclick = openHistory; historyOverlayClose.onclick = () => { historyOverlayOpen = false; historyLoading = false; render(latestState); };
  modelSelect.onchange = () => invoke("updateSettings", {modelId:modelSelect.value}); reasoningSelect.onchange = () => invoke("updateSettings", {reasoningEffort:reasoningSelect.value}); accessSelect.onchange = () => { if (accessSelect.value === "fullAccess") { awaitingFullAccess = true; render(latestState); } else { awaitingFullAccess = false; invoke("updateSettings", {accessMode:accessSelect.value}); } }; fullAccessAccept.onclick = () => { awaitingFullAccess = false; invoke("updateSettings", {accessMode:"fullAccess",confirmFullAccess:true}); }; fullAccessCancel.onclick = () => { awaitingFullAccess = false; render(latestState); };
  async function updateManagedMode(patch) {
    managedModeUpdateEpoch += 1;managedModeUpdatePending += 1;managedModeLoading = true; render(latestState);
    const operation=managedModeUpdateQueue.then(()=>api.setManagedMode(patch));
    managedModeUpdateQueue=operation.catch(()=>null);
    try { managedMode = await operation; localError = ""; }
    catch (caught) { localError = caught?.message || "Не удалось сохранить настройки умной памяти."; }
    finally { managedModeUpdatePending -= 1;managedModeLoading = managedModeUpdatePending > 0; render(latestState); }
  }
  managedModeButton.onclick = async () => {
    if (!latestState?.currentProjectDirectory) { localError = "Сначала откройте проект для умной памяти."; return render(latestState); }
    await updateManagedMode({enabled:!managedMode.enabled});
  };
  managedProfileSelect.onchange = () => updateManagedMode({executionLevel:managedProfileSelect.value});
  managedModelTemplateSelect.onchange = async () => {
    const selectedId=managedModelTemplateSelect.value;
    if(selectedId!==OWN_MODEL_TEMPLATE_ID)return updateManagedMode({modelTemplateId:selectedId});
    try{
      managedModelTemplateSelect.disabled=true;managedModelTemplateSettings.disabled=true;
      let own=allManagedTemplates().find(item=>item.id===OWN_MODEL_TEMPLATE_ID);
      if(!own){
        const source=allManagedTemplates().find(item=>item.id===managedMode.modelTemplateId)||allManagedTemplates().find(item=>item.id==="builtin-ordinary")||allManagedTemplates()[0];
        own=await window.desktopAPI.tasks.saveModelTemplate({id:"own",name:"Своя",groups:source?.groups||{}});
        managedTemplateCatalog={...managedTemplateCatalog,custom:[...(managedTemplateCatalog.custom||[]).filter(item=>item.id!==own.id),own]};
      }
      await updateManagedMode({modelTemplateId:own.id});
      await refreshManagedTemplateOptions();
    }catch(caught){
      localError=caught?.message||"Не удалось создать свой маршрут моделей.";render(latestState);
    }
  };
  managedVerificationSelect.onchange = () => updateManagedMode({verification:managedVerificationSelect.value});
  managedManualVerificationSelect.onchange = () => updateManagedMode({manualVerification:managedManualVerificationSelect.value === "on"});
  managedModelTemplateSettings.onclick = () => {
    if(managedModelTemplateSettings.disabled||!isEditableModelTemplate())return;
    window.desktopAPI?.tasks?.openCenter({dialog:"settings",tab:"tasks",templateId:managedMode.modelTemplateId});
  };
  input.onkeydown = event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); sendMessage(); } }; input.onpaste = event => { const image = [...(event.clipboardData?.items || [])].find(item => item.type.startsWith("image/")); if (image) { const reader = new FileReader(); reader.onload = () => invoke("addClipboardImage", reader.result); reader.readAsDataURL(image.getAsFile()); } }; input.ondragover = event => event.preventDefault(); input.ondrop = event => { event.preventDefault(); const paths = [...event.dataTransfer.files].map(file => window.desktopAPI.getFilePath(file)).filter(Boolean); if (paths.length) invoke("addAttachments", paths); };
  window.addEventListener("canvas-selection-changed", event => { canvasSelection = event.detail || {selectedCapsuleIds:[],nodes:[],connections:[]}; const available = new Set((canvasSelection.selectedCapsuleIds || []).map(String)); excludedCapsules = new Set([...excludedCapsules].filter(id => available.has(id))); renderCanvasContext(); });
  api?.subscribeToChatState(render); api?.getChatState().then(render); api?.loadModels().then(render).then(() => api?.restoreChat()).then(state => { if (state) render(state); }); refreshManagedMode();
  let managedRefreshTimer=null;window.desktopAPI?.tasks?.subscribe?.(()=>{clearTimeout(managedRefreshTimer);managedRefreshTimer=setTimeout(()=>refreshManagedMode(),80);});
  const chatPanelObserver=new ResizeObserver(limitInputHeight);chatPanelObserver.observe(chatPanel);
  const chatBoundsObserver=new ResizeObserver(syncPanelLayoutBounds);chatBoundsObserver.observe(workspaceBody);
  const chatChromeObserver=new ResizeObserver(()=>{appShell.style.setProperty("--codex-controls-height",`${Math.ceil(chatHeader.scrollHeight)}px`);if(!layout.open)return;const nextHeight=clampChatHeight(layout.height);if(nextHeight!==layout.height){layout.height=nextHeight;workspaceBody.style.setProperty("--codex-height",`${layout.height}px`);appShell.style.setProperty("--codex-height",`${layout.height}px`);saveLayout();}limitInputHeight();});chatChromeObserver.observe(chatHeader);chatChromeObserver.observe(composer);
  window.addEventListener("resize",syncPanelLayoutBounds);
  window.addEventListener("codex:panel-layout-changed",()=>requestAnimationFrame(()=>{syncPanelLayoutBounds();applyLayout();}));
  limitInputHeight(); applyLayout(); renderCanvasContext();
})();
