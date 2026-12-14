(() => {
  const api = window.desktopAPI?.codex, $ = id => document.getElementById(id);
  const localize=(node,key,options)=>{if(window.CanvasI18n?.getState().applied)window.CanvasI18n.bind(node,key,options);};
  const localized=(key,fallback,args={})=>window.CanvasI18n?.getState().applied?window.CanvasI18n.t(key,args):fallback;
  const leftSidebarImplementationTab = $("leftSidebarImplementationTab");
  const appShell = $("appShell"), workspaceBody = $("workspaceBody"), leftSidebar = $("leftSidebar"), divider = $("codexChatDivider"), panelToggle = $("toggleCodexChat"), chatPanel = $("codexChatPanel"), chatPanelHome = chatPanel.parentElement, chatHeader = chatPanel.querySelector(".codex-chat-header"), controlStrip = chatPanel.querySelector(".codex-chat-control-strip"), leftHeaderSlot = $("codexLeftHeaderSlot"), chatLeft = chatPanel.querySelector(".codex-chat-left"), chatLeftHome = chatLeft.parentElement, composer = chatPanel.querySelector(".codex-composer"), history = $("codexChatHistory"), chatEndSentinel = $("codexChatEndSentinel"), chatScrollOverlay = $("codexChatScrollOverlay"), chatScrollButton = $("codexChatScrollToEnd"), input = $("codexChatInput"), inputResizeHandle = $("codexInputResizeHandle"), status = $("codexChatStatus"), error = $("codexChatError"), send = $("codexChatSend"), stop = $("codexChatStop"), login = $("codexChatLogin"), attach = $("codexChatAttach"), compactModel = $("codexCompactModel"), compactReasoning = $("codexCompactReasoning"), compactCommentary = $("codexCompactCommentary"), compactAccess = $("codexCompactAccess"), compactTask = $("codexCompactTask"), compactMemory = $("codexCompactMemory"), compactSettings = $("codexCompactSettings"), compactStatus = $("codexCompactStatus"), headerCompactModel = $("codexHeaderCompactModel"), headerCompactReasoning = $("codexHeaderCompactReasoning"), headerCompactCommentary = $("codexHeaderCompactCommentary"), headerCompactAccess = $("codexHeaderCompactAccess"), headerCompactTask = $("codexHeaderCompactTask"), pendingQueue = $("codexPendingQueue"), composerContext = $("codexComposerContext"), implementationContextBar = $("codexImplementationContext"), replyContextBar = $("codexReplyContext"), composerCapsules = $("codexComposerCapsules"), composerAttachments = $("codexComposerAttachments"), leftSidebarElementsTab = $("leftSidebarElementsTab"), leftSidebarCodexTab = $("leftSidebarCodexTab");
  const managedTaskControls=$("codexManagedTaskControls"),managedStart=$("codexManagedStart"),managedPause=$("codexManagedPause"),managedStop=$("codexManagedStop"),managedRestart=$("codexManagedRestart");
  const workflowStageCapsule=$("codexWorkflowStageCapsule"),workflowStageIcon=$("codexWorkflowStageIcon"),workflowStageTitle=$("codexWorkflowStageTitle"),workflowStageDetail=$("codexWorkflowStageDetail");
  const normalSettingsGroup = chatPanel.querySelector(".codex-chat-models"), modelSelect = $("codexModel"), reasoningSelect = $("codexReasoning"), commentaryModeSelect = $("codexCommentaryMode"), accessSelect = $("codexAccess"), fullAccessConfirm = $("codexFullAccessConfirm"), fullAccessMessage = $("codexFullAccessMessage"), fullAccessAccept = $("codexFullAccessAccept"), fullAccessCancel = $("codexFullAccessCancel"), codeStats = $("codexCodeStats");
  const usageSummary=$("codexUsageSummary"),usageSpent=$("codexUsageSpent"),usageRemaining=$("codexUsageRemaining"),usagePopover=$("codexUsagePopover"),usageUpdated=$("codexUsageUpdated"),usageOverview=$("codexUsageOverview"),usageTasks=$("codexUsageTasks"),usageReset=$("codexUsageReset");
  const managedModeButton = $("codexManagedMode"), managedOptions = $("codexManagedOptions"), managedModelTemplateSettings = $("codexSmartMemorySettings"), smartTaskSelect=$("codexSmartTaskSelect"), smartNewTask=$("codexSmartNewTask");
  const projectRulesButton=$("codexProjectRules");
  const restartDialog=$("codexRestartDialog"),restartTitle=$("codexRestartTitle"),restartClose=$("codexRestartClose"),restartContinue=$("codexRestartContinue"),restartConfirm=$("codexRestartConfirm");
  const titleButton = $("codexCurrentTitle"), headerNew = $("codexHeaderNew"), headerHistory = $("codexHeaderHistory"), historyOverlay = $("codexHistoryOverlay"), historyOverlayBody = $("codexHistoryOverlayBody"), historyOverlayClose = $("codexHistoryOverlayClose");
  const historyOverlayHome = historyOverlay.parentElement;
  const humanCheckOverlay=$("workflowHumanCheck"),humanCheckTitle=$("workflowHumanCheckTitle"),humanCheckAction=$("workflowHumanCheckAction"),humanCheckExpected=$("workflowHumanCheckExpected"),humanCheckDecision=$("workflowHumanCheckDecision"),humanCheckRemark=$("workflowHumanCheckRemark"),humanCheckCommentPanel=$("workflowHumanCheckCommentPanel"),humanCheckComment=$("workflowHumanCheckComment"),humanCheckContinue=$("workflowHumanCheckContinue"),humanCheckSend=$("workflowHumanCheckSend"),humanCheckBack=$("workflowHumanCheckBack"),humanCheckSkip=$("workflowHumanCheckSkip");
  const activeContextButton=$("codexActiveContextButton"),activeContextCount=$("codexActiveContextCount"),activeContextModal=$("codexActiveContextModal"),activeContextClose=$("codexActiveContextClose"),activeContextList=$("codexActiveContextList"),activeContextSummary=$("codexActiveContextSummary"),activeContextClear=$("codexActiveContextClear"),materialTabs=$("codexMaterialTabs"),materialLockNote=$("codexMaterialLockNote"),materialInspector=$("codexMaterialInspector"),materialInspect=$("codexMaterialInspect"),attachImplementationDocs=$("codexAttachImplementationDocs");
  const heightControls=$("codexChatHeightControls"),heightMax=$("codexChatHeightMax"),heightRestore=$("codexChatHeightRestore");
  const LAYOUT_KEY = "companion_architecture_codex_chat_layout_v6", PREVIOUS_LAYOUT_KEY = "companion_architecture_codex_chat_layout_v5", LEGACY_LAYOUT_KEY = "companion_architecture_codex_chat_layout_v4", MESSAGE_WIDTH_RATIOS_KEY = "companion_architecture_codex_message_width_ratios_v3", PREVIOUS_MESSAGE_WIDTHS_KEY = "companion_architecture_codex_message_widths_v2", LEGACY_MESSAGE_WIDTHS_KEY = "companion_architecture_codex_message_widths_v1", DEFAULT_DOCUMENT_TITLE = document.title, LABELS = {disconnected:"не подключён", connecting:"подключение", ready:"готов", sending:"отправка", generating:"генерация ответа", stopped:"остановлено", error:"ошибка"};
  const MIN_INPUT_HEIGHT = 86, MIN_HISTORY_HEIGHT = 38, MIN_CANVAS_HEIGHT = 18;
  let layout = {open:true,height:280,normalHeight:280,heightMode:"normal",leftTab:"codex"}, resize = null, inputResize = null, messageResize = null, messageResizeFrame = null, messageWidths = {user:760,assistant:760,assistantText:760}, messageWidthRatios={user:null,assistant:null,assistantText:null}, messageWidthRatiosNeedMigration=false, latestState = null, latestTransportState = null, retainedConversationTranscript = null, awaitingFullAccess = false, fullAccessResolve = null, historyOverlayOpen = false, historyLoading = false, canvasSelection = window.getCanvasCodexSelection?.() || {selectedCapsuleIds:[],nodes:[],connections:[]}, managedMode = {enabled:false,preset:"balanced",projectRoot:null,activeTask:null}, managedModeLoading = false, managedModeReady=false, managedModeAutoRefreshFailedRoot="", managedTaskViewReady=false, managedTaskView=null, workflowRefreshEpoch=0, localError = "", currentWorkflow=null, workflowOverview={tasks:[],counts:{},selectedTaskId:null,newTaskSlot:true}, replyContext=null;
  let excludedCapsules = new Set(),excludedGroups=new Set(), visibleNotification = "", dismissedNotification = "", notificationTimer = null, nextNotificationTone = "", managedModeUpdateQueue = Promise.resolve(), managedModeUpdatePending = 0, managedModeUpdateEpoch = 0,humanCheckKey=null,pendingQueueRenderKey="",modelSyncPromise=null;
  let selectorRenderKey="",attachmentRenderKey="",implementationRenderKey="",historyOverlayRenderKey="",activeContextRenderKey="",activeContextModalOpen=false,activeMaterialTab="all",materialInspectorOpen=false,scheduledVisualState=null,scheduledVisualMode="none",visualRenderFrame=null,visualRenderFallbackTimer=null,workflowImplementationPackageId=null,managedModeRefreshPromise=null,managedModeRefreshPending=false;
  let implementationDocuments=[],implementationDocumentsLoading=false,implementationDocumentsError="",selectedImplementationDocumentIds=new Set();
  let pendingRestartConfirmation=null,restartResolving=false,managedTaskControlBusy=null,usagePopoverOpen=false,usageResetConfirm=false,usageResetBusy=false,approvalOverlay=null,approvalDialogId=null,approvalDialogBusy=false,stopUiPending=false,sendPreparationInFlight=false;
  let ordinaryTransferController=null,ordinaryAdvisorTransferController=null,ordinaryOutgoingController=null,ordinaryLibraryController=null;
  const ordinaryTransferButton=document.createElement('button');ordinaryTransferButton.type='button';ordinaryTransferButton.className='codex-managed-mode';ordinaryTransferButton.dataset.ordinaryChatTransfer='';ordinaryTransferButton.textContent='Передать во Внедрение';
  const ordinaryAdvisorTransferButton=document.createElement('button');ordinaryAdvisorTransferButton.type='button';ordinaryAdvisorTransferButton.className='codex-managed-mode';ordinaryAdvisorTransferButton.dataset.ordinaryAdvisorTransfer='';ordinaryAdvisorTransferButton.textContent='Передать Ассистенту';
  const ordinaryTransferActions=document.createElement('div'),ordinaryTransferPending=document.createElement('details'),ordinaryTransferPendingTitle=document.createElement('summary'),ordinaryTransferPendingBody=document.createElement('div');ordinaryTransferPending.className='ordinary-transfer-pending';ordinaryTransferPending.dataset.ordinaryTransferPending='';ordinaryTransferPendingTitle.className='codex-managed-mode';ordinaryTransferPendingTitle.title='Незавершённые передачи этого проекта; исходный чат может быть другим.';ordinaryTransferPendingBody.className='ordinary-transfer-pending-body';ordinaryTransferPendingBody.setAttribute('role','menu');ordinaryTransferPending.append(ordinaryTransferPendingTitle,ordinaryTransferPendingBody);ordinaryTransferPending.hidden=true;ordinaryTransferActions.append(ordinaryTransferButton,ordinaryAdvisorTransferButton,ordinaryTransferPending);ordinaryTransferPending.addEventListener('keydown',event=>{if(event.key==='Escape'&&ordinaryTransferPending.open){event.preventDefault();event.stopPropagation();ordinaryTransferPending.open=false;ordinaryTransferPendingTitle.focus();}});document.addEventListener('pointerdown',event=>{if(ordinaryTransferPending.open&&!ordinaryTransferPending.contains(event.target))ordinaryTransferPending.open=false;},true);
  const queueActionsInFlight=new Set();
  function implementationTaskMatches(task,context){
    if(!task||!context?.packageId||task.implementationPackageId!==context.packageId)return false;
    const sessionId=String(context.implementationSessionId||"").trim();
    return !sessionId||task.implementationSessionId===sessionId;
  }
  const CHAT_NEAR_BOTTOM_PX = 24, CHAT_BOTTOM_EPSILON_PX = 2;
  let chatUserDetached = false, chatPreviousScrollTop = 0, chatEndVisible = true, chatEndCorrectionFrame = null, chatScrollOverlayFrame = null, chatUserReturnFrame = null, chatTouchStartY = null, chatScrollbarPointerActive = false, initialChatHydrationPending = true, adaptiveHeaderFrame = null;
  const messageRenderRecords=new Map();
  try {
    const currentLayout = JSON.parse(localStorage.getItem(LAYOUT_KEY) || "null");
    if (currentLayout) Object.assign(layout, currentLayout);
    else {
      const previousLayout = JSON.parse(localStorage.getItem(PREVIOUS_LAYOUT_KEY) || "null");
      if (previousLayout) Object.assign(layout, previousLayout);
      else {
        const legacyLayout = JSON.parse(localStorage.getItem(LEGACY_LAYOUT_KEY) || "null");
        if (legacyLayout) {
          Object.assign(layout, legacyLayout);
          layout.height = Math.max(150, (Number(legacyLayout.height) || 280) - 4);
        } else layout.height = 276;
      }
    }
  } catch (_) { layout = {open:true,height:276,normalHeight:276,heightMode:"normal",leftTab:"codex"}; }
  layout.heightMode = layout.heightMode === "maximum" ? "maximum" : "normal";
  layout.normalHeight = Number.isFinite(Number(layout.normalHeight)) ? Number(layout.normalHeight) : (Number(layout.height) || 276);
  if (!["elements","codex","implementation"].includes(layout.leftTab) ||
    layout.leftTab === "implementation" && (!leftSidebarImplementationTab || leftSidebarImplementationTab.hidden)) layout.leftTab = "codex";
  try {
    const storedRatios=JSON.parse(localStorage.getItem(MESSAGE_WIDTH_RATIOS_KEY)||"null");
    if(storedRatios){
      for(const key of Object.keys(messageWidthRatios)){const value=Number(storedRatios?.[key]);if(Number.isFinite(value)&&value>0&&value<=1)messageWidthRatios[key]=value;}
    }else{
      const currentWidths=localStorage.getItem(PREVIOUS_MESSAGE_WIDTHS_KEY),storedWidths=JSON.parse(currentWidths||localStorage.getItem(LEGACY_MESSAGE_WIDTHS_KEY)||"{}");
      for(const key of Object.keys(messageWidths)){const value=Number(storedWidths?.[key]);if(Number.isFinite(value)&&value>=260)messageWidths[key]=Math.round(value);}
      if(!currentWidths&&!Number.isFinite(Number(storedWidths?.assistantText)))messageWidths.assistantText=Math.min(760,messageWidths.assistant);
      messageWidthRatiosNeedMigration=true;
    }
  } catch (_) {messageWidthRatiosNeedMigration=true;}
  const saveLayout = () => { try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch (_) {} };
  const messageWidthHistories=new Set([history]);
  const applyMessageWidthStyles = () => {for(const target of messageWidthHistories){const maximum=messageWidthLimit(target);for(const [role,property]of Object.entries({user:'--codex-user-message-width',assistant:'--codex-assistant-message-width',assistantText:'--codex-assistant-text-width'})){const width=messageResize?.resizeHistory===target?messageWidths[role]:Math.max(260,Math.min(maximum,maximum*(messageWidthRatios[role]||1)));target.style.setProperty(property,`${width}px`);}}};
  function normalizedMessageWidthRatio(value){return Math.max(.05,Math.min(1,Number(value)||1));}
  function ensureMessageWidthRatios(maxWidth=messageWidthLimit(history)){
    for(const key of Object.keys(messageWidthRatios))if(!Number.isFinite(messageWidthRatios[key]))messageWidthRatios[key]=normalizedMessageWidthRatio((Number(messageWidths[key])||760)/maxWidth);
    if(messageWidthRatiosNeedMigration){messageWidthRatiosNeedMigration=false;saveMessageWidths();}
  }
  function applyMessageWidths(){const maxWidth=messageWidthLimit(history);ensureMessageWidthRatios(maxWidth);for(const key of Object.keys(messageWidths))messageWidths[key]=Math.round(Math.max(260,Math.min(maxWidth,maxWidth*messageWidthRatios[key])));applyMessageWidthStyles();}
  function chatDistanceFromBottom() { return Math.max(0, history.scrollHeight - history.clientHeight - history.scrollTop); }
  function updateChatScrollOverlay() {
    const distance = chatDistanceFromBottom(), away = !chatEndVisible || distance > CHAT_BOTTOM_EPSILON_PX;
    chatScrollOverlay?.classList.toggle("is-away", away);
    chatScrollOverlay?.classList.toggle("is-near-bottom", distance <= CHAT_NEAR_BOTTOM_PX);
    if (chatScrollButton) {
      chatScrollButton.disabled = false;
      chatScrollButton.tabIndex = 0;
      chatScrollButton.dataset.atEnd = String(!away);
    }
  }
  function scheduleChatScrollOverlayUpdate() {
    if (chatScrollOverlayFrame !== null) return;
    chatScrollOverlayFrame = requestAnimationFrame(() => { chatScrollOverlayFrame = null; updateChatScrollOverlay(); });
  }
  function correctChatToEnd() {
    if (chatUserDetached) return;
    history.scrollTop = history.scrollHeight;
    chatPreviousScrollTop = history.scrollTop;
    scheduleChatScrollOverlayUpdate();
  }
  function scheduleChatEndCorrection() {
    if (chatEndCorrectionFrame !== null) return;
    chatEndCorrectionFrame = requestAnimationFrame(() => { chatEndCorrectionFrame = null; correctChatToEnd(); });
  }
  function detachChatFollow() {
    if (chatEndCorrectionFrame !== null) { cancelAnimationFrame(chatEndCorrectionFrame); chatEndCorrectionFrame = null; }
    if (chatUserReturnFrame !== null) { cancelAnimationFrame(chatUserReturnFrame); chatUserReturnFrame = null; }
    chatUserDetached = true;
    scheduleChatScrollOverlayUpdate();
  }
  function requestChatScroll() {
    chatUserDetached = false;
    correctChatToEnd();
    scheduleChatEndCorrection();
  }
  function requestOutgoingMessageScroll() { requestChatScroll(); }
  function scheduleUserReturnToChatEnd() {
    if (chatUserReturnFrame !== null) cancelAnimationFrame(chatUserReturnFrame);
    chatUserReturnFrame = requestAnimationFrame(() => {
      chatUserReturnFrame = null;
      if (chatDistanceFromBottom() > CHAT_BOTTOM_EPSILON_PX) return;
      chatUserDetached = false;
      chatPreviousScrollTop = history.scrollTop;
      scheduleChatScrollOverlayUpdate();
    });
  }
  function focusComposer() { try { input.focus({preventScroll:true}); } catch (_) { input.focus(); } }
  const adaptiveHeaderSteps = [
    "is-compact-title",
    "is-compact-idea-meta",
    "is-compact-commentary",
    "is-compact-reasoning",
    "is-compact-idea-controls",
    "is-compact-model",
    "is-compact-access",
    "is-compact-task",
    "is-compact-memory",
    "is-compact-extreme",
    "is-compact-ultra",
    "is-compact-minimal"
  ];
  function setAdaptiveHeaderDensity(density) {
    adaptiveHeaderSteps.forEach((className,index)=>controlStrip.classList.toggle(className,index<density));
    controlStrip.dataset.density=String(density);
  }
  function adaptiveHeaderOverflows() {
    if (!controlStrip.clientWidth) return false;
    const stripBox=controlStrip.getBoundingClientRect(),headerBox=(composer.classList.contains("shared-chat-composer")?composer:chatHeader).getBoundingClientRect(),panelBox=chatPanel.getBoundingClientRect(),style=getComputedStyle(controlStrip);
    const left=Math.max(0,stripBox.left+parseFloat(style.paddingLeft||0),headerBox.left,panelBox.left);
    const right=Math.min(window.innerWidth,stripBox.right-parseFloat(style.paddingRight||0),headerBox.right,panelBox.right);
    if(right-left<1)return true;
    return controlStrip.scrollWidth>controlStrip.clientWidth+1||[...controlStrip.children].filter(element=>!element.hidden&&getComputedStyle(element).display!=="none").some(element=>{const box=element.getBoundingClientRect();return box.left<left-1||box.right>right+1;});
  }
  function updateAdaptiveHeader() {
    adaptiveHeaderFrame=null;
    if (!controlStrip?.isConnected) return;
    if(composer.classList.contains("shared-chat-composer")){setAdaptiveHeaderDensity(0);return;}
    if (document.documentElement.dataset.codexPanelLayout==="left") { setAdaptiveHeaderDensity(0); return; }
    let density=0;
    setAdaptiveHeaderDensity(density);
    while(density<adaptiveHeaderSteps.length&&adaptiveHeaderOverflows())setAdaptiveHeaderDensity(++density);
    appShell.style.setProperty("--codex-controls-height",`${Math.ceil(chatHeader.scrollHeight)}px`);
  }
  function scheduleAdaptiveHeader() {
    if(adaptiveHeaderFrame!==null)return;
    adaptiveHeaderFrame=requestAnimationFrame(updateAdaptiveHeader);
  }
  function handleChatHistoryScroll() {
    chatPreviousScrollTop = history.scrollTop;
    scheduleChatScrollOverlayUpdate();
  }
  function handleChatWheelIntent(event) { if (event.deltaY < 0) detachChatFollow(); else if (event.deltaY > 0) scheduleUserReturnToChatEnd(); }
  function handleChatKeyIntent(event) {
    if (["ArrowUp","PageUp","Home"].includes(event.key) || (event.key === " " && event.shiftKey)) detachChatFollow();
    else if (["ArrowDown","PageDown","End"].includes(event.key) || event.key === " ") scheduleUserReturnToChatEnd();
  }
  function handleChatPointerIntent(event) {
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    const bounds=history.getBoundingClientRect(),scrollbarWidth=Math.max(12,history.offsetWidth-history.clientWidth);
    if(event.clientX>=bounds.right-scrollbarWidth){chatScrollbarPointerActive=true;detachChatFollow();}
  }
  function handleChatPointerEnd() { if(!chatScrollbarPointerActive)return;chatScrollbarPointerActive=false;scheduleUserReturnToChatEnd(); }
  function handleChatTouchStart(event) { chatTouchStartY=event.touches?.[0]?.clientY??null; }
  function handleChatTouchMove(event) { const current=event.touches?.[0]?.clientY;if(Number.isFinite(current)&&Number.isFinite(chatTouchStartY)){if(current>chatTouchStartY+.5)detachChatFollow();else if(current<chatTouchStartY-.5)scheduleUserReturnToChatEnd();}chatTouchStartY=current??chatTouchStartY; }
  window.requestCodexChatScroll = requestChatScroll;
  window.addEventListener("codex-chat-scroll-request", () => requestChatScroll());
  const saveMessageWidths = () => { try { localStorage.setItem(MESSAGE_WIDTH_RATIOS_KEY, JSON.stringify(Object.fromEntries(Object.entries(messageWidthRatios).map(([key,value])=>[key,Number(normalizedMessageWidthRatio(value).toFixed(6))])))); } catch (_) {} };
  const invoke = async (method, ...args) => { if (api?.[method]) { const result = await api[method](...args); render(result); return result; } };
  function captureMaterialOrigin(){
    const target=(latestTransportState||latestState)?.composerMaterialTarget;
    if(!target)throw Error('Чат ещё загружается. Дождитесь готовности перед прикреплением.');
    return {target:structuredClone(target),binding:{...(window.desktopAPI?.workspace?.binding?.()||{})},ideaRoute:ideaArchitectRouteActive()};
  }
  function materialOriginCurrent(origin){
    if(!origin||!chatPanel.isConnected||!chatPanel.getClientRects().length)return false;
    const target=(latestTransportState||latestState)?.composerMaterialTarget,binding=window.desktopAPI?.workspace?.binding?.()||{};
    return binding.projectId===origin.binding.projectId&&binding.contextEpoch===origin.binding.contextEpoch&&ideaArchitectRouteActive()===origin.ideaRoute&&JSON.stringify(target)===JSON.stringify(origin.target);
  }
  function materialConversationCurrent(origin){
    if(!origin||!chatPanel.isConnected||!chatPanel.getClientRects().length)return false;
    const current=captureMaterialOrigin(),conversation=target=>{const {queueTarget,queueOwner,...rest}=target;return rest;};
    return current.binding.projectId===origin.binding.projectId&&current.binding.contextEpoch===origin.binding.contextEpoch&&current.ideaRoute===origin.ideaRoute&&JSON.stringify(conversation(current.target))===JSON.stringify(conversation(origin.target));
  }
  async function invokeMaterial(method,args=[],origin=null){
    try{origin ||= captureMaterialOrigin();if(!materialOriginCurrent(origin))return;const result=await api[method](...args,origin.target);if(materialOriginCurrent(origin))render(result);return result;}
    catch(error){if(!origin||materialOriginCurrent(origin)){localError=error.userMessage||error.message||'Материал не прикреплён.';render(latestState);}return null;}
  }
  const ORDINARY_FULL_ACCESS_MESSAGE = "Полный доступ даёт Codex доступ к файлам и командам до перезапуска приложения. Дополнительные подтверждения Codex для команд, файлов и сети не запрашиваются.";
  function settleFullAccessConfirmation(accepted) {
    const resolve = fullAccessResolve;
    fullAccessResolve = null;
    awaitingFullAccess = false;
    fullAccessMessage.textContent = ORDINARY_FULL_ACCESS_MESSAGE;
    if (latestState) render(latestState);
    resolve?.(Boolean(accepted));
  }
  function requestFullAccessConfirmation({message = ORDINARY_FULL_ACCESS_MESSAGE} = {}) {
    if (fullAccessResolve) settleFullAccessConfirmation(false);
    return new Promise(resolve => {
      fullAccessResolve = resolve;
      awaitingFullAccess = true;
      fullAccessMessage.textContent = String(message || ORDINARY_FULL_ACCESS_MESSAGE);
      if (latestState) render(latestState);
    });
  }
  window.requestCodexFullAccessConfirmation = requestFullAccessConfirmation;
  function normalizedProjectRoot(value) { return String(value || "").replace(/\\/g,"/").replace(/\/+$/u,"").toLocaleLowerCase(); }
  function managedModeMatchesProject(state = latestTransportState || latestState) {
    const current=normalizedProjectRoot(state?.currentProjectDirectory),managed=normalizedProjectRoot(managedMode.projectRoot);
    return Boolean(managedModeReady&&current&&managed&&current===managed);
  }
  const LEGACY_SMART_MEMORY_MAIN_ROUTE=false;
  function managedModeEnabledForState(state = latestTransportState || latestState) { return Boolean(LEGACY_SMART_MEMORY_MAIN_ROUTE&&managedModeMatchesProject(state)&&managedMode.enabled); }
  function ideaArchitectRouteActive() { return Boolean(window.ideaArchitectChatRoute?.isActive?.()); }
  function normalizeManagedConversationTarget(value) {
    return {kind:"managed-task",taskId:String(value?.taskId||value?.id||"").trim()||null,runId:String(value?.runId||value?.selectedRunId||"").trim()||null,dialogContextId:String(value?.dialogContextId||value?.dialogContextDiagnostic?.contextId||"").trim()||null};
  }
  function managedConversationTargetComplete(value) { const target=normalizeManagedConversationTarget(value);return Boolean(target.taskId&&target.runId&&target.dialogContextId); }
  function managedConversationTargetEmpty(value) { const target=normalizeManagedConversationTarget(value);return Boolean(!target.taskId&&!target.runId&&!target.dialogContextId); }
  function managedConversationTargetFromCandidates(candidates=[],newTaskSlot=false) {
    for(const candidate of candidates){
      const target=normalizeManagedConversationTarget(candidate);
      if(managedConversationTargetEmpty(target))continue;
      return {...target,ready:managedConversationTargetComplete(target)};
    }
    return {...normalizeManagedConversationTarget(null),ready:Boolean(newTaskSlot)};
  }
  function managedConversationTargetReady(value,newTaskSlot=workflowOverview.newTaskSlot) { return managedConversationTargetComplete(value)||(Boolean(newTaskSlot)&&managedConversationTargetEmpty(value)); }
  function visibleConversationTarget(state = latestState) {
    if(ideaArchitectRouteActive()){
      const target=window.ideaArchitectChatRoute?.target?.()||null;
      const scope=(latestTransportState||state)?.ideaArchitectScope||state?.ideaArchitectScope||null;
      return target?.ready===false?target:{
        kind:"idea-architect",
        ready:Boolean(target?.workspaceId&&target?.stage),
        workspaceId:target?.workspaceId||scope?.workspaceId||null,
        stage:target?.stage||scope?.stage||null,
        technicalWorkspaceId:target?.technicalWorkspaceId??scope?.technicalWorkspaceId??null,
        threadId:scope?.threadId||null
      };
    }
    if(state?.taskTimelineMode===true&&managedModeEnabledForState(state)){
      return managedConversationTargetFromCandidates([
        state?.conversationTarget,
        managedTaskView,
        currentWorkflow
      ],workflowOverview.newTaskSlot===true);
    }
    return {kind:"ordinary",threadId:(latestTransportState||state)?.activeThreadId||null};
  }
  function sameConversationTarget(left,right){
    if(!left||!right||left.kind!==right.kind)return false;
    if(left.kind==="idea-architect")return String(left.workspaceId||"")===String(right.workspaceId||"")&&String(left.stage||"")===String(right.stage||"")&&String(left.technicalWorkspaceId||"")===String(right.technicalWorkspaceId||"");
    if(left.kind==="managed-task")return String(left.taskId||"")===String(right.taskId||"")&&String(left.runId||"")===String(right.runId||"")&&String(left.dialogContextId||"")===String(right.dialogContextId||"");
    return String(left.threadId||"")===String(right.threadId||"");
  }
  const routeDrafts=window.CodexComposerDrafts?.create({
    capture:()=>({text:input.value,reply:replyContext,start:input.selectionStart,end:input.selectionEnd,scroll:input.scrollTop}),
    restore:saved=>{input.value=saved?.text||"";replyContext=saved?.reply||null;input.setSelectionRange(saved?.start||0,saved?.end||0);input.scrollTop=saved?.scroll||0;renderReplyContext();}
  });
  function bindRouteDraft(state){
    if(!routeDrafts)return;
    const ideaActive=ideaArchitectRouteActive(),key=window.CodexComposerDrafts.keyFor({projectRoot:state.currentProjectDirectory,ideaActive,target:ideaActive?window.ideaArchitectChatRoute.target():null,nativeIdeaScope:state.ideaArchitectScope});
    routeDrafts.bind(key,{adoptInitial:!ideaActive&&!state.ideaArchitectScope});
    composer.dataset.codexDraftProject=state.currentProjectDirectory||"";
    composer.dataset.codexDraftOwner=key?ideaActive?"idea-architect":"ordinary":"pending";
  }
  function syncComposerContext() { composerContext.hidden = managedTaskControls.hidden && workflowStageCapsule.hidden && implementationContextBar.hidden && replyContextBar.hidden && composerCapsules.hidden && composerAttachments.hidden && usageSummary.hidden; }
  function showNotification(message,{persistent=false,action=null,identity="",textKey=null,textArgs={},technicalMessage=null}={}) {
    const tone = nextNotificationTone || "error";
    nextNotificationTone = "";
    const text = String(message || "").trim();
    if (!text) {
      visibleNotification = "";
      dismissedNotification = "";
      clearTimeout(notificationTimer);
      error.classList.remove("is-visible");
      error.replaceChildren();
      error.removeAttribute("data-tone");
      return;
    }
    const notificationKey = JSON.stringify([tone,text,persistent,action?.label||'',identity,textKey,textArgs,technicalMessage]);
    if (notificationKey === dismissedNotification) return;
    dismissedNotification = "";
    if (notificationKey === visibleNotification) return;
    visibleNotification = notificationKey;
    clearTimeout(notificationTimer);
    const copy=document.createElement("span");
    copy.textContent=text;
    if(technicalMessage)copy.title=technicalMessage;
    if(textKey)window.CanvasI18n?.bind(copy,textKey,{args:textArgs});
    error.replaceChildren(copy);
    if(action?.label&&typeof action.run==="function"){
      const button=document.createElement("button");button.type="button";button.textContent=action.label;button.onclick=async()=>{button.disabled=true;try{await action.run();}finally{button.disabled=false;}};error.append(button);
    }
    const dismiss=document.createElement("button");dismiss.type="button";dismiss.className="codex-notification-dismiss";dismiss.textContent="×";dismiss.setAttribute("aria-label","Закрыть уведомление");dismiss.title="Закрыть уведомление";
    window.CanvasI18n?.bind(dismiss,'codex.dismissNotice',{attribute:'aria-label'});
    window.CanvasI18n?.bind(dismiss,'codex.dismissNotice',{attribute:'title'});
    dismiss.onclick=()=>{dismissedNotification=notificationKey;visibleNotification="";clearTimeout(notificationTimer);error.classList.remove("is-visible");error.replaceChildren();error.removeAttribute("data-tone");};
    error.append(dismiss);
    error.dataset.tone = tone;
    error.setAttribute("role", tone === "error" ? "alert" : "status");
    error.classList.add("is-visible");
    if(!persistent)notificationTimer = setTimeout(() => { error.classList.remove("is-visible"); error.replaceChildren(); error.removeAttribute("data-tone"); visibleNotification = ""; }, 5000);
  }
  function isLeftDocked() { return document.documentElement.dataset.codexPanelLayout === "left"; }
  function isEmbeddedHeader() { return hasEmbeddedControlStrip() || isLeftDocked(); }
  function composerFixedHeight() { return Math.max(0, composer.offsetHeight - input.offsetHeight); }
  function hasEmbeddedControlStrip() { return document.documentElement.dataset.codexPanelLayout === "center"; }
  function minimumChatHeight() { return Math.max(150, Math.ceil(composerFixedHeight() + MIN_INPUT_HEIGHT + MIN_HISTORY_HEIGHT + (isEmbeddedHeader() ? chatHeader.offsetHeight : 0) + 3)); }
  function maximumChatHeight(minimum = minimumChatHeight()) { return Math.max(minimum, workspaceBody.clientHeight - MIN_CANVAS_HEIGHT); }
  function clampChatHeight(value) { const minimum = minimumChatHeight(); return Math.max(minimum, Math.min(maximumChatHeight(minimum), Number(value) || minimum)); }
  function syncHeightControls() {
    const maximum = layout.heightMode === "maximum";
    heightControls.hidden = isLeftDocked() || !layout.open;
    heightControls.dataset.mode = maximum ? "maximum" : "normal";
    heightMax.disabled = maximum;
    heightRestore.disabled = !maximum;
  }
  function animateHeightChange() {
    if (document.documentElement.dataset.uiAnimations !== "on" || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
    workspaceBody.classList.remove("codex-height-jump");
    void workspaceBody.offsetHeight;
    workspaceBody.classList.add("codex-height-jump");
    clearTimeout(animateHeightChange.timer);
    animateHeightChange.timer = setTimeout(() => workspaceBody.classList.remove("codex-height-jump"), 190);
  }
  function setHeightMode(mode) {
    if (isLeftDocked() || !layout.open || !["normal","maximum"].includes(mode) || layout.heightMode === mode) return;
    if (mode === "maximum") layout.normalHeight = clampChatHeight(layout.height);
    layout.heightMode = mode;
    animateHeightChange();
    applyLayout();
    saveLayout();
  }
  function syncPanelLayoutBounds() {
    const bounds = workspaceBody.getBoundingClientRect();
    appShell.style.setProperty("--codex-center-left", `${Math.max(0, bounds.left)}px`);
    appShell.style.setProperty("--codex-center-right", `${Math.max(0, window.innerWidth - bounds.right)}px`);
    scheduleAdaptiveHeader();
  }
  function applyLeftSidebarTabs() {
    const leftDocked = isLeftDocked(), codexActive = leftDocked && layout.leftTab === "codex";
    const implementationActive = Boolean(leftSidebarImplementationTab && !leftSidebarImplementationTab.hidden) &&
      (leftDocked ? layout.leftTab === "implementation" : appShell.classList.contains("implementation-space-mode"));
    appShell.classList.toggle("codex-left-docked", leftDocked);
    appShell.classList.toggle("codex-left-chat-active", codexActive);
    appShell.classList.toggle("implementation-left-tools-active", implementationActive);
    leftSidebarElementsTab?.setAttribute("aria-selected", String(!codexActive && !implementationActive));
    leftSidebarImplementationTab?.setAttribute("aria-selected", String(implementationActive));
    leftSidebarCodexTab?.setAttribute("aria-selected", String(codexActive));
  }
  function placeChatPanel(leftDocked) {
    const target = leftDocked ? leftSidebar : chatPanelHome;
    if (target && chatPanel.parentElement !== target) target.appendChild(chatPanel);
  }
  function placeLeftChatHeader(leftDocked) {
    if(composer.classList.contains("shared-chat-composer")){leftHeaderSlot.hidden=true;return;}
    const target = leftDocked ? leftHeaderSlot : chatLeftHome;
    if(leftDocked){if(target&&chatLeft.parentElement!==target)target.appendChild(chatLeft);}
    else if(target)target.insertBefore(chatLeft,normalSettingsGroup);
    leftHeaderSlot.hidden = !leftDocked;
  }
  function placeHistoryOverlay(leftDocked) {
    const target = leftDocked ? leftSidebar : historyOverlayHome;
    if (target && historyOverlay.parentElement !== target) target.appendChild(historyOverlay);
  }
  function setLeftSidebarTab(tab) {
    if (!["elements","codex","implementation"].includes(tab) ||
      tab === "implementation" && (!leftSidebarImplementationTab || leftSidebarImplementationTab.hidden)) return;
    layout.leftTab = tab;
    if (tab !== "codex") historyOverlayOpen = false;
    applyLayout();
    render(latestState);
    saveLayout();
    if (tab === "codex") { requestChatScroll("end"); requestAnimationFrame(focusComposer); }
  }
  function applyLayout() {
    syncPanelLayoutBounds();
    const leftDocked = isLeftDocked();
    const embedded = hasEmbeddedControlStrip();
    placeChatPanel(leftDocked);
    placeLeftChatHeader(leftDocked);
    placeHistoryOverlay(leftDocked);
    applyLeftSidebarTabs();
    workspaceBody.classList.toggle("codex-collapsed", leftDocked ? false : !layout.open);
    appShell.classList.toggle("codex-collapsed", leftDocked ? false : !layout.open);
    if(!leftDocked&&layout.open&&workspaceBody.clientHeight>0)layout.height=layout.heightMode==="maximum"?maximumChatHeight():clampChatHeight(layout.normalHeight);
    workspaceBody.style.setProperty("--codex-height", `${layout.height}px`);
    appShell.style.setProperty("--codex-height", `${layout.height}px`);
    appShell.style.setProperty("--codex-controls-height", `${Math.ceil(chatHeader.scrollHeight)}px`);
    const toggleLabel = layout.open
      ? (embedded ? "Свернуть панель Codex полностью" : "Свернуть историю и поле ввода")
      : (embedded ? "Развернуть панель Codex" : "Развернуть историю и поле ввода");
    panelToggle.setAttribute("aria-label", toggleLabel);
    panelToggle.title = toggleLabel;
    panelToggle.setAttribute("aria-expanded", String(layout.open));
    syncHeightControls();
    limitInputHeight();
    scheduleAdaptiveHeader();
  }
  function inputHeightLimit() { return Math.max(composer.classList.contains("shared-chat-composer")?52:MIN_INPUT_HEIGHT, Math.floor(chatPanel.clientHeight - composerFixedHeight() - MIN_HISTORY_HEIGHT - (isEmbeddedHeader() ? chatHeader.offsetHeight : 0) - 3)); }
  function limitInputHeight() { if(composer.classList.contains("shared-chat-composer")){window.SharedChatView?.get(composer)?.resize();return;} const maxHeight = inputHeightLimit(); input.style.maxHeight = `${maxHeight}px`; if (input.offsetHeight > maxHeight) input.style.height = `${maxHeight}px`; }
  function isFileCapsule(node) { return Boolean(node?.fileCapsule || node?.fileTemplate); }
  function selectedContext() {
    const selected = new Set((canvasSelection.selectedCapsuleIds || []).filter(id => !excludedCapsules.has(String(id))));
    const nodes = (canvasSelection.nodes || []).filter(node => selected.has(String(node.id)));
    // A regular capsule provides its description only. Files travel solely with their own file-capsule.
    const contextNodes = nodes.map(node => isFileCapsule(node) ? node : {...node, attachments:[]});
    const groups=(canvasSelection.groups||[]).filter(group=>!excludedGroups.has(String(group.id)));
    const allowedGroupIds=new Set(groups.flatMap(group=>[group.id,...(group.nestedGroupIds||[])]).map(String));
    return {...canvasSelection, groups,selectedGroupIds:(canvasSelection.selectedGroupIds||[]).map(String).filter(id=>allowedGroupIds.has(id)),selectedCapsuleIds: contextNodes.map(node => String(node.id)), nodes:contextNodes, includeAttachedMaterials:contextNodes.some(node => isFileCapsule(node) && (node.attachments || []).length)};
  }
  function chip(item, removable = false) {
    const node = document.createElement("span");
    node.className = "codex-attachment-chip";
    node.title = `${item.name} · ${item.kind || item.origin || "файл"}${item.openPath ? " · открыть просмотр" : ""}`;
    node.textContent = `${item.kind === "group" ? "▣" : item.kind === "image" ? "🖼" : item.kind === "document" ? "📄" : "📎"} ${item.name}`;
    if (item.openPath) {
      node.classList.add("is-link","is-previewable");
      node.tabIndex = 0;
      node.setAttribute("role","button");
      node.setAttribute("aria-label",`Открыть ${item.name}`);
      const open = async event => {
        event?.stopPropagation?.();
        const previewed = await window.ContentViewer?.openFile?.(item.openPath,{title:item.name});
        if (!previewed) await window.desktopAPI.openFile(item.openPath);
      };
      node.onclick = open;
      node.onkeydown = event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(event); } };
    }
    if (removable) {
      const button = document.createElement("button");
      button.textContent = "×";
      button.onclick = event => { event.stopPropagation(); void invokeMaterial("removeAttachment",[item.id]); };
      node.append(button);
    }
    return node;
  }
  function renderCanvasContext() {
    const context = selectedContext();
    composerCapsules.replaceChildren(); composerCapsules.hidden = !context.nodes.length&&!context.groups.length;
    if (context.nodes.length||context.groups.length) {
      const label = document.createElement("span"), clear = document.createElement("button");
      const documentCount = context.nodes.filter(isFileCapsule).reduce((count, node) => count + (node.attachments || []).length, 0);
      const groups=context.groups||[];
      label.textContent = groups.length===1
        ? `▣ ${groups[0].title} · ${context.nodes.length} капсул${documentCount?` · ${documentCount} файлов`:""}`
        : groups.length>1
          ? `▣ Группы · ${groups.length} · ${context.nodes.length} капсул${documentCount?` · ${documentCount} файлов`:""}`
          : `▣ Капсулы · ${context.nodes.length}${documentCount ? ` · 📎 ${documentCount}` : ""}`;
      label.dataset.compact = `▣${context.nodes.length}${documentCount ? ` · 📎${documentCount}` : ""}`;
      label.title = groups.length?groups.map(group=>`${(group.path||[group.title]).join(" → ")}\n${group.description||""}`).join("\n\n"):context.nodes.map(node => node.title || "Без названия").join("\n");
      clear.type = "button"; clear.textContent = "×"; clear.title = "Исключить капсулы только из текущего сообщения";
      clear.onclick = () => { context.nodes.forEach(node => excludedCapsules.add(String(node.id)));context.groups.forEach(group=>excludedGroups.add(String(group.id))); renderCanvasContext(); };
      composerCapsules.append(label, clear);
    }
    syncComposerContext();
  }
  function renderMessageContext(message, parent) { const context = message.canvasContext; if (!context?.capsules?.length) return; const box = document.createElement("div"); box.className = "codex-message-attachments"; (context.groups||[]).forEach(group=>box.append(chip({name:group.title,kind:"group"}))); if(!(context.groups||[]).length)context.capsules.forEach(capsule => box.append(chip({name:capsule.title, kind:"capsule"}))); (context.materials || []).forEach(material => box.append(chip(material))); parent.append(box); if (message.warnings?.length) { const warning = document.createElement("div"); warning.className = "codex-context-warning"; warning.textContent = message.warnings.join(" "); parent.append(warning); } }
  function renderMessageImplementationPackage(message,parent){const value=message?.implementationPackage;if(!value)return;const details=document.createElement("details"),summary=document.createElement("summary"),documents=document.createElement("div"),stage=value.sourceStage||"TECHNICAL",revision=value.sourceRevision??value.technicalRevision??0,label=stage==="IDEA"?"Идея":stage.startsWith("PLAN_")?"План":"Техника";details.className="codex-message-implementation-package";summary.textContent=`◆ ${label} rev ${revision} · ${value.documentCount||value.documents?.length||0} документов`;summary.title=`Проверенный пакет ${value.packageId}`;documents.className="codex-message-implementation-documents";for(const documentValue of value.documents||[]){const button=document.createElement("button"),name=document.createElement("strong"),purpose=document.createElement("small");button.type="button";button.className=documentValue.canonical?"canonical":"";name.textContent=documentValue.relativePath;purpose.textContent=`${documentValue.purpose||"Документ проверенной фазы"}${documentValue.canonical?" · передан полностью":" · доступен по ссылке"}`;button.append(name,purpose);button.onclick=event=>{event.preventDefault();event.stopPropagation();openMaterialFile(documentValue.openPath,documentValue.relativePath);};documents.append(button);}details.append(summary,documents);parent.append(details);}
  function compactMessageText(value, limit = 96) { const text = String(value || "").replace(/\s+/g, " ").trim(); return text.length <= limit ? text : `${text.slice(0, limit - 1).trimEnd()}…`; }
  function sourceRoleLabel(role) { return role === "user" ? "Пользователь" : "Codex"; }
  function asDate(value) { if (value === null || value === undefined || value === "") return null; const numeric = typeof value === "number" ? value : Number(value); const date = Number.isFinite(numeric) ? new Date(Math.abs(numeric) < 100_000_000_000 ? numeric * 1000 : numeric) : new Date(value); return Number.isNaN(date.getTime()) ? null : date; }
  function fullDateTime(value) { const date = asDate(value); return date ? `${date.toLocaleDateString("ru-RU", {day:"2-digit", month:"2-digit", year:"numeric"})} ${date.toLocaleTimeString("ru-RU", {hour:"2-digit", minute:"2-digit", second:"2-digit"})}` : ""; }
  function messageDateTime(value) { const date = asDate(value); return date ? `${date.toLocaleDateString("ru-RU", {day:"2-digit", month:"2-digit"})} · ${date.toLocaleTimeString("ru-RU", {hour:"2-digit", minute:"2-digit"})}` : ""; }
  function addMessageTimestamp(item, value) { const text = messageDateTime(value); if (!text || item.classList.contains("system")) return; const timestamp = document.createElement("time"); timestamp.className = "codex-message-timestamp"; timestamp.dateTime = asDate(value).toISOString(); timestamp.textContent = text; timestamp.title = fullDateTime(value); item.append(timestamp); }
  function chatTimeline(thread) { const created = fullDateTime(thread?.createdAt), updated = fullDateTime(thread?.updatedAt); return [created ? `создано ${created}` : "", updated ? `изменено ${updated}` : ""].filter(Boolean).join(" · "); }
  function replySource(message) { const text = String(message?.text || "").trim(); return message?.id && text ? {messageId:String(message.id), role:message.role === "user" ? "user" : "assistant", text} : null; }
  function scrollToMessage(messageId) { const target = [...history.querySelectorAll("[data-message-id]")].find(item => item.dataset.messageId === String(messageId)); if (target) { target.scrollIntoView({block:"center",behavior:"smooth"}); target.classList.add("reply-source-highlight"); setTimeout(() => target.classList.remove("reply-source-highlight"), 900); } }
  function renderReplyContext() { replyContextBar.replaceChildren(); replyContextBar.hidden = !replyContext; if (!replyContext) { syncComposerContext(); return; } const label = document.createElement("span"); label.textContent = "↩ Ответ"; label.dataset.compact = "↩"; label.title = "Перейти к сообщению, на которое готовится ответ"; label.onclick = () => scrollToMessage(replyContext.messageId); const clear = document.createElement("button"); clear.type = "button"; clear.textContent = "×"; clear.title = "Убрать связь с сообщением"; clear.setAttribute("aria-label", clear.title); clear.onclick = () => { replyContext = null; renderReplyContext(); focusComposer(); }; replyContextBar.append(label, clear); syncComposerContext(); }
  async function copyMessageText(message) { const text = String(message?.text || "").trim(); if (!text) return; try { await navigator.clipboard.writeText(text); } catch (_) { const area = document.createElement("textarea"); area.value = text; area.style.position = "fixed"; area.style.opacity = "0"; document.body.append(area); area.select(); document.execCommand("copy"); area.remove(); } showNotification("Сообщение скопировано."); }
  function addMessageActions(item, message) { const source = replySource(message); if (!source || message.streaming) return; item.classList.add("has-message-actions"); const actions = document.createElement("div"); actions.className = "codex-message-actions"; const makeButton = (symbol, label, action) => { const button = document.createElement("button"); button.type = "button"; button.textContent = symbol; button.title = label; button.setAttribute("aria-label", label); button.onclick = event => { event.stopPropagation(); action(); }; return button; }; actions.append(makeButton("⧉", "Скопировать сообщение", () => copyMessageText(message)), makeButton("↩", "Ответить на это сообщение", () => { replyContext = source; renderReplyContext(); focusComposer(); })); item.append(actions); }
  function renderMessageReplyReference(message, parent) { const reply = message?.replyTo; if (!reply?.messageId || !reply?.text) return; const link = document.createElement("button"); link.type = "button"; link.className = "codex-message-reply-link"; link.textContent = "↩ Ответ"; link.title = "Перейти к исходному сообщению"; link.onclick = () => scrollToMessage(reply.messageId); parent.append(link); }
  function renderManagedTaskLink(message, parent) { const task = message?.managedTask; if (!task?.id) return; const link = document.createElement("button"); link.type = "button"; link.className = "codex-managed-task-link"; link.textContent = "Открыть задачу"; link.onclick = event => { event.stopPropagation(); window.desktopAPI?.tasks?.openCenter({taskId:task.id}); }; parent.append(link); }
  function renderTaskBadge(message,parent){if(!message?.taskId)return;const badge=document.createElement("button");badge.type="button";badge.className="codex-task-badge";badge.textContent=message.taskLabel||message.taskId;badge.title="Открыть задачу в Центре управления";badge.onclick=event=>{event.stopPropagation();window.desktopAPI?.tasks?.openCenter({taskId:message.taskId});};parent.prepend(badge);}
  function messageWidthLimit(resizeHistory = history) { const style = getComputedStyle(resizeHistory); return Math.max(260, resizeHistory.clientWidth - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0)); }
  function messageInnerWidth(item) { const style = getComputedStyle(item), bounds = item.getBoundingClientRect(); return Math.max(260, bounds.width - parseFloat(style.paddingLeft || 0) - parseFloat(style.paddingRight || 0) - parseFloat(style.borderLeftWidth || 0) - parseFloat(style.borderRightWidth || 0)); }
  function lockMessageResizeScroll(resizeHistory = history) { const previousOverflowAnchor = resizeHistory.style.overflowAnchor, scrollTop = resizeHistory.scrollTop; resizeHistory.style.overflowAnchor = "none"; resizeHistory.classList.add("message-width-resizing"); return {resizeHistory,previousOverflowAnchor,scrollTop}; }
  function capsuleViewportAnchor(resizeHistory, preferredItem) { const viewport = resizeHistory.getBoundingClientRect(), style = getComputedStyle(resizeHistory), viewportTop = viewport.top + parseFloat(style.paddingTop || 0), children = [...resizeHistory.children]; let anchor = children.find(child => child.getBoundingClientRect().bottom > viewportTop + .5) || preferredItem || children.at(-1) || null; if (!anchor?.isConnected) anchor = preferredItem?.isConnected ? preferredItem : null; return {viewportAnchor:anchor,viewportAnchorTop:anchor?.getBoundingClientRect().top ?? viewportTop}; }
  function beginMessageResize(event, role) { if(event.button!==0)return;applyMessageWidths();const handle = event.currentTarget, item = handle.closest(".codex-message,[data-shared-message]"), resizeHistory = handle.closest(".codex-chat-history,.shared-chat-history,.advisor-content") || history, max = messageWidthLimit(resizeHistory), currentWidth=Math.min(max,item?.getBoundingClientRect().width||Number(messageWidths[role])||760), scroll = lockMessageResizeScroll(resizeHistory), anchor = capsuleViewportAnchor(resizeHistory,item); messageResize = {handle,item,kind:"capsule",role,pointerId:event.pointerId,messageId:item?.dataset.messageId || "",startX:event.clientX,startWidth:currentWidth,previewWidth:currentWidth,moved:false,originalRatios:{...messageWidthRatios},minWidth:260,maxWidth:max,pendingClientX:event.clientX,deferredRender:null,...anchor,...scroll}; handle.setPointerCapture(event.pointerId); event.stopPropagation(); event.preventDefault(); }
  function beginAssistantTextResize(event, item) { if(event.button!==0)return;applyMessageWidths();const handle = event.currentTarget, guide = item.querySelector(".codex-message-text-width-guide"), handleBounds = handle.getBoundingClientRect(); if (!guide) return; const resizeHistory = item.closest(".codex-chat-history,.shared-chat-history,.advisor-content") || history, maxWidth = messageInnerWidth(item), currentWidth = Math.min(maxWidth,parseFloat(getComputedStyle(resizeHistory).getPropertyValue("--codex-assistant-text-width"))||760), marker = document.createElement("span"), scroll = lockMessageResizeScroll(resizeHistory), viewportAnchor = capsuleViewportAnchor(resizeHistory,item), edge = handle.classList.contains("bottom") ? "bottom" : "top", anchorY = event.clientY; marker.className = "codex-message-text-width-drag-marker"; marker.style.left = `${handleBounds.left+handleBounds.width/2}px`; marker.style.top = `${anchorY}px`; document.body.append(marker); messageResize = {handle,kind:"text",role:"assistant",pointerId:event.pointerId,item,guide,edge,messageId:item.dataset.messageId || "",anchorY,startX:event.clientX,startWidth:currentWidth,previewWidth:currentWidth,moved:false,originalRatios:{...messageWidthRatios},marker,markerStartX:handleBounds.left+handleBounds.width/2,minWidth:260,maxWidth,pendingClientX:event.clientX,deferredRender:null,...viewportAnchor,...scroll}; item.classList.add("text-width-resizing"); handle.setPointerCapture(event.pointerId); event.stopPropagation(); event.preventDefault(); }
  function preserveLiveResizeViewport() { if (!messageResize || (messageResize.kind !== "capsule" && messageResize.kind !== "text")) return; const resizeHistory = messageResize.resizeHistory, anchor = messageResize.viewportAnchor; if (!resizeHistory || !anchor?.isConnected) return; const delta = anchor.getBoundingClientRect().top-messageResize.viewportAnchorTop; if (Math.abs(delta) > .01) resizeHistory.scrollTop += delta; }
  function applyAssistantTextResizePreview() { if (messageResize?.kind !== "text" || !Number.isFinite(messageResize.pendingClientX)) return; const clientX = messageResize.pendingClientX, next = Math.round(Math.max(messageResize.minWidth,Math.min(messageResize.maxWidth,messageResize.startWidth+clientX-messageResize.startX))), delta = next-messageResize.startWidth; messageResize.pendingClientX = null; messageResize.previewWidth = next; messageResize.guide.style.transform = ""; messageResize.marker.style.left = `${messageResize.markerStartX+delta}px`; messageWidths.assistantText = next; applyMessageWidthStyles(); preserveLiveResizeViewport(); }
  function applyCapsuleResizePreview() { if (messageResize?.kind !== "capsule" || !Number.isFinite(messageResize.pendingClientX)) return; const clientX = messageResize.pendingClientX, direction = messageResize.role === "assistant" ? 1 : -1, next = Math.round(Math.max(messageResize.minWidth,Math.min(messageResize.maxWidth,messageResize.startWidth+direction*(clientX-messageResize.startX)))); messageResize.pendingClientX = null; messageResize.previewWidth = next; messageWidths[messageResize.role] = next; applyMessageWidthStyles(); preserveLiveResizeViewport(); }
  function scheduleMessageResize(clientX) { if (!messageResize) return; messageResize.pendingClientX = clientX;if(Number.isFinite(clientX)&&Math.abs(clientX-messageResize.startX)>=3)messageResize.moved=true; if (messageResizeFrame !== null) return; messageResizeFrame = requestAnimationFrame(() => { messageResizeFrame = null; if (messageResize?.kind === "text") applyAssistantTextResizePreview(); else applyCapsuleResizePreview(); }); }
  function updateMessageResize(event) { if (!messageResize||event.pointerId!==messageResize.pointerId) return; scheduleMessageResize(event.clientX); }
  function endMessageResize(event) { if (!messageResize||Number.isFinite(event?.pointerId)&&event.pointerId!==messageResize.pointerId) return; const completed = messageResize, resizeHistory = completed.resizeHistory || history,cancelled=event?.type==="pointercancel"||event?.type==="lostpointercapture"||event?.type==="blur"; if (messageResizeFrame !== null) { cancelAnimationFrame(messageResizeFrame); messageResizeFrame = null; } if(!cancelled&&completed.moved){if (completed.kind === "text") applyAssistantTextResizePreview(); else applyCapsuleResizePreview();preserveLiveResizeViewport();messageWidthRatios[completed.kind==="text"?"assistantText":completed.role]=normalizedMessageWidthRatio(completed.previewWidth/messageWidthLimit(resizeHistory));}else messageWidthRatios={...completed.originalRatios}; const deferred = completed.deferredRender, previousOverflowAnchor = completed.previousOverflowAnchor; if (completed.kind === "text") { completed.guide.style.transform = ""; completed.item?.classList.remove("text-width-resizing"); completed.marker?.remove(); } messageResize = null;applyMessageWidths();if(!cancelled&&completed.moved)saveMessageWidths(); if (deferred) renderMessages(deferred.messages,deferred.commentaryMode); resizeHistory.style.overflowAnchor = previousOverflowAnchor; resizeHistory.classList.remove("message-width-resizing"); }
  function resetAssistantTextWidth(event) { event.stopPropagation();messageWidthRatios.assistantText=normalizedMessageWidthRatio(760/messageWidthLimit(event.currentTarget?.closest(".codex-chat-history,.shared-chat-history,.advisor-content")||history));applyMessageWidths();saveMessageWidths(); }
  function addAssistantTextResizeHandle(item) { const guide = document.createElement("div"); guide.className = "codex-message-text-width-guide"; for (const edge of ["top","bottom"]) { const handle = document.createElement("div"); handle.className = `codex-message-text-width-handle ${edge}`; handle.title = "Потяните: ширина обычного текста в ответах Codex. Таблицы и код используют всю капсулу"; handle.setAttribute("aria-hidden", "true"); handle.addEventListener("pointerdown", event => beginAssistantTextResize(event, item)); handle.addEventListener("pointermove", updateMessageResize); ["pointerup", "pointercancel", "lostpointercapture"].forEach(type => handle.addEventListener(type, endMessageResize)); handle.addEventListener("dblclick", resetAssistantTextWidth); guide.append(handle); localize(handle,'chat.resizeAnswerText',{attribute:'title'}); } item.append(guide); }
  function addMessageResizeHandle(item, role) { if (role !== "user" && role !== "assistant" || item.querySelector(".codex-message-width-handle")) return; const handle = document.createElement("div"); handle.className = `codex-message-width-handle ${role}`; handle.title = role === "user" ? "Потяните: ширина всех ваших сообщений" : "Потяните: ширина всех ответов Codex"; handle.setAttribute("aria-hidden", "true"); handle.addEventListener("pointerdown", event => beginMessageResize(event, role)); handle.addEventListener("pointermove", updateMessageResize); ["pointerup", "pointercancel", "lostpointercapture"].forEach(type => handle.addEventListener(type, endMessageResize)); item.append(handle); localize(handle,role==='user'?'chat.resizeUserMessages':'chat.resizeAnswers',{attribute:'title'}); if (role === "assistant" && (item.classList.contains("formatted")||item.hasAttribute("data-shared-message"))) addAssistantTextResizeHandle(item); }
  function renderMessages(messages, commentaryMode = "concise") { const previousScrollTop = history.scrollTop, followLatest = history.scrollHeight - history.scrollTop - history.clientHeight <= 24; history.replaceChildren(); applyMessageWidths(); const visible = messages.map(message => { if (commentaryMode === "none" && (message.commentary || message.activityProgress || message.reasoningSummary)) return null; if (message.activityProgress) { const text = commentaryMode === "detailed" ? message.detailedText : message.conciseText; if (!text) return null; return {...message, text}; } return message; }).filter(Boolean); if (!visible.length) { const empty = document.createElement("div"); empty.className = "codex-message system"; empty.textContent = "Новый чат\nНачните новый разговор с Codex"; history.append(empty); } visible.forEach(message => { const item = document.createElement("div"); item.dataset.messageId = String(message.id || ""); item.className = `codex-message ${message.role}${message.stopped ? " stopped" : ""}${message.failed ? " failed" : ""}${message.commentary ? " commentary" : ""}${message.activityProgress ? " activity-progress" : ""}${message.reasoningSummary ? " reasoning-summary" : ""}`; item.textContent = message.text || (message.streaming ? "…" : ""); addMessageTimestamp(item, message.createdAt); if (message.attachments?.length) { const files = document.createElement("div"); files.className = "codex-message-attachments"; message.attachments.forEach(file => files.append(chip(file))); item.append(files); } renderMessageReplyReference(message, item); renderMessageContext(message, item); renderManagedTaskLink(message, item); addMessageResizeHandle(item, message.role); addMessageActions(item, message); history.append(item); }); history.scrollTop = followLatest ? history.scrollHeight : Math.min(previousScrollTop, Math.max(0, history.scrollHeight - history.clientHeight)); }
  function renderCodeStats(value = {}, active = false) { const files = Number(value.files) || 0, additions = Number(value.additions) || 0, deletions = Number(value.deletions) || 0, changed = files > 0 || additions > 0 || deletions > 0; codeStats.textContent = changed ? `Файлы ${files} · +${additions} −${deletions}` : "Код · нет данных"; codeStats.title="Правки из отчёта текущего диалога Codex. Отсутствие отчёта не означает отсутствие изменений проекта."; localize(codeStats,changed?'codex.codeStats':'chat.codeUnavailable',{args:{files,additions,deletions}});localize(codeStats,'codex.codeStatsHelp',{attribute:'title'});codeStats.classList.toggle("has-changes", changed); codeStats.classList.toggle("is-active", active); }
  const tokenNumber=new Intl.NumberFormat("ru-RU",{maximumFractionDigits:0}),percentNumber=new Intl.NumberFormat("ru-RU",{minimumFractionDigits:0,maximumFractionDigits:1});
  function formatTokens(value,short=false){const amount=Number(value);if(!Number.isFinite(amount))return "—";if(short&&amount>=1000)return `${percentNumber.format(amount/1000)}k`;return tokenNumber.format(amount);}
  function formatPercent(value){const amount=Number(value);return Number.isFinite(amount)?`${percentNumber.format(amount)}%`:"—";}
  function spendText(spend,compact=false){if(spend?.kind==="spent")return `−${formatPercent(spend.percent)}`;if(spend?.kind==="unchanged")return compact?"без изменений":"без изменений";if(spend?.kind==="refreshed")return compact?"лимит обновлён":"лимит обновлён";if(spend?.kind==="overlap")return compact?"—":"не определено";if(spend?.kind==="empty")return "—";return "обновляется…";}
  function resetCountdown(resetsAt){const seconds=Number(resetsAt)*1000-Date.now();if(!Number.isFinite(seconds)||seconds<=0)return "скоро";const minutes=Math.ceil(seconds/60000),hours=Math.floor(minutes/60),tail=minutes%60;return hours?`${hours} ч${tail?` ${tail} мин`:""}`:`${minutes} мин`;}
  function limitWindowLabel(minutes){const duration=Number(minutes);if(!Number.isFinite(duration)||duration<=0)return "";if(duration<60)return `${Math.round(duration)} мин`;if(duration%60===0&&duration<1440)return `${duration/60} ч`;if(duration%1440===0)return `${duration/1440} дн`;return `${Math.round(duration/60)} ч`;}
  function compactUsageStatistics(statistics){return {...(statistics||{}),rateLimit:statistics?.shortRateLimit||statistics?.rateLimit||{}};}
  function hasRemainingLimit(rate){return rate?.status==='ready'&&rate.stale!==true&&typeof rate.remainingPercent==='number'&&Number.isFinite(rate.remainingPercent)&&rate.remainingPercent>=0&&rate.remainingPercent<=100;}
  function renderCompactLimitLabel(statistics){const view=window.SharedChatPresentation.limits(statistics||{});usageSpent.hidden=true;usageRemaining.textContent=view.summary+' ▾';usageSummary.title=view.title;usageSummary.setAttribute("aria-label",view.title);localize(usageRemaining,'codex.quotaCompact',{args:()=>({value:window.SharedChatPresentation.limits(statistics||{}).summary})});for(const attribute of ['title','aria-label'])localize(usageSummary,'codex.quotaTitle',{attribute,args:()=>({value:window.SharedChatPresentation.limits(statistics||{}).title})});}
  function compactDuration(value){const ms=Number(value);if(!Number.isFinite(ms)||ms<0)return "";const seconds=Math.max(1,Math.round(ms/1000)),minutes=Math.floor(seconds/60),tail=seconds%60;return minutes?`${minutes} мин${tail?` ${tail} с`:""}`:`${seconds} с`;}
  function taskTime(value){const date=new Date(value);return Number.isNaN(date.getTime())?"—":date.toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit"});}
  function taskState(task){if(task.status==="running")return "Выполняется";if(task.status==="stopped")return "Остановлено";if(task.status==="error")return "Ошибка";return "Выполнено";}
  function taskContextText(task){const context=task?.context||{},parts=[];if(context.capsules?.length)parts.push(`${context.capsules.length} капс.`);if(context.groups?.length)parts.push(`${context.groups.length} гр.`);if(context.files?.length)parts.push(context.files.slice(0,2).join(", ")+(context.files.length>2?` +${context.files.length-2}`:""));return parts.join(" · ")||"Без вложений";}
  function relativeUpdate(value){const at=Date.parse(value||"");if(!Number.isFinite(at))return "";const minutes=Math.max(0,Math.floor((Date.now()-at)/60000));return minutes<1?"обновлено сейчас":minutes<60?`обновлено ${minutes} мин назад`:`обновлено ${Math.floor(minutes/60)} ч назад`;}
  function metric(label,value,detail="",{limitReset=false}={}){const item=document.createElement("div"),small=document.createElement("small"),strong=document.createElement("strong");item.className="codex-usage-metric";small.textContent=label;strong.textContent=value;if(detail){const em=document.createElement("em");em.textContent=detail;if(limitReset)em.dataset.sharedLimitReset="true";else em.textContent=` · ${detail}`;strong.append(em);}item.append(small,strong);return item;}
  function positionUsagePopover(){if(!usagePopoverOpen)return;const panel=chatPanel.getBoundingClientRect(),trigger=usageSummary.getBoundingClientRect(),available=Math.max(190,Math.min(520,Math.floor(trigger.top-12))),width=Math.max(280,Math.min(500,panel.width-20));usagePopover.style.width=`${width}px`;usagePopover.style.maxHeight=`${available}px`;usagePopover.style.right="auto";usagePopover.style.left=`${Math.max(8,Math.min(trigger.right-width,window.innerWidth-width-8))}px`;usagePopover.style.bottom=`${Math.max(10,Math.round(window.innerHeight-trigger.top+6))}px`;}
  let usageCountdownTimer=null;
  function closeUsagePopover(){clearInterval(usageCountdownTimer);usageCountdownTimer=null;usagePopoverOpen=false;usageResetConfirm=false;if(usagePopover.matches?.(":popover-open"))usagePopover.hidePopover();usagePopover.hidden=true;usageSummary.setAttribute("aria-expanded","false");}
  function renderUsageReset(statistics){const reset=statistics?.reset||{},available=Number(reset.availableCount)||0;usageReset.replaceChildren();usageReset.hidden=!(available>0||["running","success","error","unavailable"].includes(reset.status));if(usageReset.hidden)return;if(reset.status!=="idle"&&reset.message){const line=document.createElement("div");line.className="codex-usage-reset-line codex-usage-reset-message";line.dataset.state=reset.status;line.textContent=reset.message;usageReset.append(line);if(reset.status==="error"&&available>0){const retry=document.createElement("button");retry.type="button";retry.textContent="Повторить";retry.onclick=()=>{usageResetConfirm=true;renderUsageReset(statistics);};line.append(retry);}return;}if(usageResetConfirm){const line=document.createElement("div"),copy=document.createElement("strong"),cancel=document.createElement("button"),confirm=document.createElement("button");line.className="codex-usage-reset-confirm";copy.textContent="Использовать один доступный сброс?";cancel.type=confirm.type="button";cancel.textContent="Отмена";confirm.textContent="Сбросить";confirm.className="danger";cancel.onclick=()=>{usageResetConfirm=false;renderUsageReset(statistics);};confirm.onclick=async()=>{if(usageResetBusy)return;usageResetBusy=true;confirm.disabled=cancel.disabled=true;confirm.textContent="Сбрасываем…";try{await api?.resetRateLimit?.();}finally{usageResetBusy=false;usageResetConfirm=false;}};line.append(copy,cancel,confirm);usageReset.append(line);return;}const line=document.createElement("div"),label=document.createElement("span"),button=document.createElement("button");line.className="codex-usage-reset-line";label.textContent=`Доступно сбросов: ${available}`;button.type="button";button.textContent="Сбросить лимит";button.onclick=()=>{usageResetConfirm=true;renderUsageReset(statistics);};line.append(label,button);usageReset.append(line);}
  function renderUsageStatistics(statistics){const limitView=window.SharedChatPresentation.limits(statistics||{}),limitMetrics=limitView.windows.map((row,index)=>{const node=metric(row.label,row.value||"—",row.detail,{limitReset:true});node.dataset.sharedLimitIndex=String(index);return node;}),rate=statistics?.rateLimit||{},tasks=statistics?.thread?.tasks||[],latest=tasks[0]||null,status=rate.status||"loading";usageSummary.hidden=false;usageSummary.dataset.state=status;usageSpent.textContent=spendText(statistics?.lastSpend,true);usageRemaining.textContent=hasRemainingLimit(rate)?`Осталось ${formatPercent(rate.remainingPercent)}`:status==="loading"?"Лимиты…":status==="stale"?"Данные устарели":"Лимиты недоступны";usageUpdated.textContent=[relativeUpdate(rate.updatedAt),rate.stale?"данные устарели":null].filter(Boolean).join(" · ");const lastTurn=metric("Последний ход",latest?.usage?.last?.totalTokens!==null&&latest?.usage?.last?.totalTokens!==undefined?`${formatTokens(latest.usage.last.totalTokens)} токенов`:"—",spendText(latest?.spend)),currentChat=metric("Текущий чат",`${formatTokens(statistics?.thread?.totalTokens||0)} токенов`),contextMetric=metric("Контекст",statistics?.thread?.contextTokens!==null&&statistics?.thread?.modelContextWindow?`${formatTokens(statistics.thread.contextTokens,true)} / ${formatTokens(statistics.thread.modelContextWindow,true)}`:"—");usageOverview.replaceChildren(...limitMetrics,lastTurn,currentChat,contextMetric);usageTasks.replaceChildren();if(!tasks.length){const empty=document.createElement("div");empty.className="codex-usage-empty";empty.textContent="Статистика появится после первого ответа.";usageTasks.append(empty);}else for(const task of tasks){const item=document.createElement("article"),time=document.createElement("span"),title=document.createElement("strong"),cost=document.createElement("span"),context=document.createElement("span"),state=document.createElement("span"),result=document.createElement("span");item.className="codex-usage-task";time.className="codex-usage-task-time";title.className="codex-usage-task-title";cost.className="codex-usage-task-cost";context.className="codex-usage-task-context";state.className="codex-usage-task-state";result.className="codex-usage-task-result";time.textContent=taskTime(task.startedAt);title.textContent=task.title||"Запрос Codex";title.title=task.title||"";cost.textContent=task.status==="running"?"…":[task.usage?.last?.totalTokens!==null&&task.usage?.last?.totalTokens!==undefined?`${formatTokens(task.usage.last.totalTokens)} токенов`:"токены…",spendText(task.spend)].join(" · ");context.textContent=taskContextText(task);context.title=[...(task.context?.capsules||[]).map(entry=>entry.title),...(task.context?.groups||[]).map(entry=>entry.title),...(task.context?.files||[])].join(" · ");state.textContent=[taskState(task),compactDuration(task.durationMs)].filter(Boolean).join(" · ");state.dataset.state=task.status||"completed";result.textContent=task.resultSummary||"";result.title=task.resultSummary||"";item.append(time,title,cost,context,state,result);usageTasks.append(item);}renderUsageReset(statistics);if(usagePopoverOpen)requestAnimationFrame(positionUsagePopover);syncComposerContext();}
  function toggleUsagePopover(){usagePopoverOpen=!usagePopoverOpen;usagePopover.hidden=!usagePopoverOpen;if(usagePopoverOpen&&typeof usagePopover.showPopover==="function"){usagePopover.setAttribute("popover","manual");usagePopover.showPopover();}else if(usagePopover.matches?.(":popover-open"))usagePopover.hidePopover();usageSummary.setAttribute("aria-expanded",String(usagePopoverOpen));if(usagePopoverOpen){const statistics=compactUsageStatistics(latestState?.statistics);renderUsageStatistics(statistics);renderCompactLimitLabel(statistics);positionUsagePopover();clearInterval(usageCountdownTimer);usageCountdownTimer=setInterval(()=>{const view=window.SharedChatPresentation.limits(compactUsageStatistics(latestState?.statistics));for(const node of usageOverview.querySelectorAll("[data-shared-limit-index]")){const text=node.querySelector("em");if(text)text.textContent=view.windows[Number(node.dataset.sharedLimitIndex)].detail;}},60000);}else{clearInterval(usageCountdownTimer);usageCountdownTimer=null;usageResetConfirm=false;}}
  function option(value, label, selected) { const node = document.createElement("option"); node.value = value; node.textContent = label; node.selected = selected; return node; }
  function localizeSelectors(state=latestState||{}){
    const i18n=window.CanvasI18n;if(!i18n?.getState().applied)return;
    localize(modelSelect,'codex.model',{attribute:'title'});localize(reasoningSelect,'codex.reasoning',{attribute:'title'});
    const empty=modelSelect.querySelector('option[value=""]');if(empty)localize(empty,state.modelCatalog?.status==='loading'?'codex.modelsLoading':'codex.modelsUnavailable');
    for(const option of reasoningSelect.options){if(!option.value)localize(option,'codex.default');else if(['low','medium','high','xhigh','max','ultra'].includes(option.value))localize(option,'models.rawEffort.'+option.value);}
    for(const option of commentaryModeSelect.options)if(['none','concise','detailed'].includes(option.value))localize(option,'codex.commentary.'+option.value);
    localize(commentaryModeSelect,'codex.commentary',{attribute:'aria-label'});localize(commentaryModeSelect,'codex.commentaryValue',{attribute:'title',args:()=>({value:i18n.t('codex.commentary.'+(['none','concise','detailed'].includes(commentaryModeSelect.value)?commentaryModeSelect.value:'concise'))})});
    for(const option of accessSelect.options){if(['none','readOnly','workspaceWrite','fullAccess'].includes(option.value))localize(option,'codex.access.'+option.value);else if(option.value==='ideaArchitect')localize(option,state.ideaArchitectScope?.accessMode==='fullAccess'?'codex.access.fullAccess':'codex.access.readOnly');}
    localize(accessSelect,state.ideaArchitectScope?state.ideaArchitectScope.accessMode==='fullAccess'?'codex.ideaAccessFull':'codex.ideaAccessPartial':'codex.accessTitle',{attribute:'title'});
    for(const [button,key]of [[headerCompactModel,'codex.model'],[headerCompactReasoning,'codex.reasoning'],[headerCompactCommentary,'codex.commentary'],[headerCompactAccess,'codex.accessTitle']])localize(button,key,{attribute:'aria-label'});
  }
  window.CanvasI18n?.subscribe(()=>localizeSelectors());
  function renderSelectors(state) {
    const catalog = state.modelCatalog || {status:"idle",models:[]}, models = catalog.models || [];
    const nextRenderKey=JSON.stringify([catalog.status,catalog.selectedModelId,catalog.selectedReasoningEffort,models,state.accessMode,state.commentaryMode,state.ideaArchitectScope,awaitingFullAccess]);
    if(nextRenderKey===selectorRenderKey)return;
    selectorRenderKey=nextRenderKey;
    modelSelect.replaceChildren();
    if (!models.length) modelSelect.append(option("", catalog.status === "loading" ? "Загрузка моделей…" : "Модели недоступны", true));
    else models.forEach(model => modelSelect.append(option(model.id, model.displayName, model.id === catalog.selectedModelId)));
    modelSelect.disabled = !models.length;
    const model = models.find(item => item.id === catalog.selectedModelId), efforts = model?.supportedReasoningEfforts || [];
    reasoningSelect.replaceChildren();
    if (!efforts.length) reasoningSelect.append(option("", "По умолчанию", true));
    else efforts.forEach(effort => reasoningSelect.append(option(effort.reasoningEffort, effort.reasoningEffort, effort.reasoningEffort === catalog.selectedReasoningEffort)));
    reasoningSelect.disabled = !efforts.length;
    accessSelect.querySelector('option[value="ideaArchitect"]')?.remove();
    accessSelect.value = state.accessMode || "none";
    commentaryModeSelect.value = state.commentaryMode || "concise";
    commentaryModeSelect.title = `Комментарии хода: ${commentaryModeSelect.selectedOptions[0]?.textContent || "Краткие"}`;
    commentaryModeSelect.setAttribute("aria-label", "Комментарии хода");
    accessSelect.disabled = false;
    accessSelect.classList.toggle("full-access", state.accessMode === "fullAccess");
    fullAccessConfirm.hidden = !awaitingFullAccess;
    if(state.ideaArchitectScope){
      const ideaAccess=state.ideaArchitectScope.accessMode==="fullAccess";
      accessSelect.append(option("ideaArchitect",ideaAccess?"⚠ Полный доступ":"🛡 Только чтение",true));
      accessSelect.disabled=true;
      accessSelect.title=ideaAccess?"Idea Architect имеет полный доступ":"Idea Architect читает подключённый проект и записывает документы текущей стадии";
    }else accessSelect.title="Права Codex к проекту";
    localizeSelectors(state);
    window.dispatchEvent(new CustomEvent("codex:model-selection-rendered",{detail:{
      modelId:catalog.selectedModelId || "",
      modelName:model?.displayName || catalog.selectedModelId || "",
      reasoningEffort:catalog.selectedReasoningEffort || "",
      models:models.map(item=>({id:item.id,displayName:item.displayName || item.id,supportedReasoningEfforts:item.supportedReasoningEfforts || []}))
    }}));
  }
  function renderCompactControls(state) {
    const catalog = state.modelCatalog || {models:[]}, model = (catalog.models || []).find(item => item.id === catalog.selectedModelId), access = state.accessMode || "none", memoryOn=managedModeEnabledForState(state);
    compactModel.title = `Модель: ${model?.displayName || catalog.selectedModelId || "не выбрана"}`;
    compactModel.dataset.label = model?.displayName || "GPT";
    compactReasoning.title = `Reasoning: ${catalog.selectedReasoningEffort || "по умолчанию"}`;
    compactReasoning.dataset.label = catalog.selectedReasoningEffort || "auto";
    compactCommentary.title = `Комментарии: ${state.commentaryMode || "concise"}`;
    compactCommentary.dataset.label = state.commentaryMode === "concise" ? "кратко" : (state.commentaryMode || "комм.");
    compactAccess.title = `Доступ: ${access}`;
    compactAccess.dataset.access = access;
    compactAccess.dataset.label = access === "none" ? "без доступа" : (access === "workspaceWrite" ? "запись" : "полный доступ");
    compactAccess.hidden = memoryOn && !state.ideaArchitectScope;
    compactTask.hidden = !memoryOn || Boolean(state.ideaArchitectScope);
    const compactTaskLabel=smartTaskSelect.selectedOptions?.[0]?.textContent?.trim() || "Новая задача";
    compactTask.title = `Задача: ${compactTaskLabel}`;
    compactTask.dataset.label = compactTaskLabel;
    compactTask.disabled = !memoryOn;
    compactMemory.title = state.currentProjectDirectory ? "Открыть Внедрение" : "Сначала откройте проект";
    compactMemory.dataset.label = "Внедрение";
    compactMemory.classList.remove("is-active");
    compactMemory.setAttribute("aria-pressed", "false");
    compactMemory.disabled=!state.currentProjectDirectory;
    compactSettings.dataset.label = "настройки";
    compactSettings.setAttribute("aria-pressed", String(chatPanel.classList.contains("compact-settings-expanded")));
    compactStatus.textContent = LABELS[state.phase] || state.phase || "не подключён";
    compactStatus.dataset.phase = state.phase || "disconnected";
    compactStatus.title = `Статус: ${compactStatus.textContent}`;
    if(state.ideaArchitectScope){const ideaAccess=state.ideaArchitectScope.accessMode==="fullAccess";compactAccess.dataset.access=ideaAccess?"fullAccess":"partial";compactAccess.dataset.label=ideaAccess?"полный":"частичный";compactAccess.title=ideaAccess?"Доступ Idea Architect: полный":"Доступ Idea Architect: документы фазы — запись, проект — чтение, интернет доступен";}
    const modelLabel=model?.displayName||catalog.selectedModelId||"GPT",reasoningLabel=catalog.selectedReasoningEffort||"по умолчанию",commentaryLabel=state.commentaryMode||"concise",accessLabel=accessSelect.selectedOptions?.[0]?.textContent?.trim()||access,taskLabel=smartTaskSelect.selectedOptions?.[0]?.textContent?.trim()||"Новая задача";
    headerCompactModel.textContent="GPT";headerCompactModel.title=`Модель: ${modelLabel}`;headerCompactModel.disabled=modelSelect.disabled;
    headerCompactReasoning.textContent="◇";headerCompactReasoning.title=`Уровень reasoning: ${reasoningLabel}`;headerCompactReasoning.disabled=reasoningSelect.disabled;
    headerCompactCommentary.textContent="💬";headerCompactCommentary.title=`Комментарии: ${commentaryLabel}`;headerCompactCommentary.disabled=commentaryModeSelect.disabled;
    headerCompactAccess.textContent="🛡";headerCompactAccess.title=`Доступ: ${accessLabel}`;headerCompactAccess.disabled=accessSelect.disabled;
    headerCompactTask.textContent="▣";headerCompactTask.title=`Открыть в Центре управления: ${taskLabel}`;headerCompactTask.disabled=!memoryOn;
    scheduleAdaptiveHeader();
  }
  function renderManagedMode(state) {
    const enabled=false;
    refreshOrdinaryTransferButton(state);
    managedModeButton.setAttribute("aria-pressed","false");
    managedModeButton.textContent="Внедрение";
    managedModeButton.disabled=!state.currentProjectDirectory;
    managedModeButton.title=state.currentProjectDirectory?"Открыть отдельный режим Внедрения":"Сначала откройте проект";
    const ideaArchitectActive=Boolean(state.ideaArchitectScope);
    headerNew.hidden=ideaArchitectActive||ideaArchitectRouteActive();
    normalSettingsGroup.hidden = enabled&&!ideaArchitectActive;
    managedOptions.hidden=true;
    if(smartTaskSelect){
      const selected=currentWorkflow?.id||"",taskOptions=selected?[option(selected,`${currentWorkflow.title} · ${currentWorkflow.phaseLabel||currentWorkflow.phase}`,true)]:[];
      if(selected===""){const placeholderLabel=workflowOverview.newTaskSlot?"Новая задача · выбрана":"Чат задачи открывается из Центра управления",placeholder=option("",placeholderLabel,true);placeholder.disabled=true;taskOptions.push(placeholder);}
      smartTaskSelect.replaceChildren(...taskOptions);
      smartTaskSelect.value=selected;
      smartTaskSelect.disabled=true;
      smartTaskSelect.title="Текущая задача. Остальные чаты задач открываются через Центр управления.";
    }
    if(smartNewTask)smartNewTask.disabled=managedModeLoading||!enabled||workflowOverview.newTaskSlot;
    if(projectRulesButton)projectRulesButton.disabled=!window.desktopAPI?.userRules;
    managedModelTemplateSettings.disabled=managedModeLoading||!state.currentProjectDirectory;
    managedModelTemplateSettings.title=state.currentProjectDirectory?"Настройки Внедрения":"Сначала откройте проект";
  }
  async function refreshManagedMode() {
    if (!api?.getManagedMode) return managedMode;
    if(managedModeUpdatePending>0){managedModeRefreshPending=true;await managedModeUpdateQueue.catch(()=>null);return managedMode;}
    if(managedModeRefreshPromise){managedModeRefreshPending=true;return managedModeRefreshPromise;}
    const requestEpoch=managedModeUpdateEpoch,requestedProjectRoot=normalizedProjectRoot((latestTransportState||latestState)?.currentProjectDirectory);
    managedModeLoading = true;
    managedModeRefreshPromise=(async()=>{try {
      const loaded=await api.getManagedMode(),wasEnabled=managedMode.enabled;
      if(requestEpoch===managedModeUpdateEpoch&&loaded){managedMode=loaded;managedModeReady=true;managedModeAutoRefreshFailedRoot="";if(loaded.enabled&&!wasEnabled)managedTaskViewReady=false;if(loaded.enabled)await refreshWorkflow();}
      localError = "";
      return managedMode;
    } catch (caught) {
      managedModeAutoRefreshFailedRoot=requestedProjectRoot;
      localError = caught?.message || "Не удалось прочитать состояние сложного режима.";
      return managedMode;
    } finally {
      managedModeReady=true;
      managedModeLoading = managedModeUpdatePending > 0;
      if (latestTransportState||latestState) render(latestTransportState||latestState);
    }})();
    try{return await managedModeRefreshPromise;}
    finally{managedModeRefreshPromise=null;if(managedModeRefreshPending){managedModeRefreshPending=false;queueMicrotask(()=>refreshManagedMode());}}
  }
  function recoverableManagedSessionError(caught){const code=String(caught?.code||""),message=String(caught?.message||caught||"");return ["MANAGED_SESSION_INVALID","MANAGED_ACCOUNT_GENERATION_MISMATCH"].includes(code)||/Managed-сессия недействительна или истекла|MANAGED_SESSION_INVALID|MANAGED_ACCOUNT_GENERATION_MISMATCH/u.test(message);}
  const composerNotice=(part,message)=>({message,key:'codex.composer.'+part});
  class ComposerFailure extends Error {
    constructor(part,message,code){
      super(message);
      this.notice=composerNotice(part,message);
      if(code)this.code=code;
    }
  }
  function managedSessionFailureMessage(caught){
    if(caught?.code==="CANVAS_CHAT_SAVE_CANCELLED"&&caught.presentation?.key==="codex.error.canvasSaveCancelled")return {message:caught.message,key:caught.presentation.key};
    if(caught instanceof ComposerFailure)return caught.notice;
    if(recoverableManagedSessionError(caught))return composerNotice('managedReconnectFailed',"Не удалось восстановить защищённое соединение с задачей. Сообщение сохранено — повторите отправку.");
    return caught?.message||composerNotice('sendFailed',"Не удалось отправить сообщение.");
  }
  async function ensureManagedSession(){
    if(!managedMode.enabled)return null;
    const expiresAt=Number(managedMode.managedSessionExpiresAt||0);
    if(managedMode.managedSession&&expiresAt-Date.now()>30000)return managedMode.managedSession;
    await refreshManagedMode();
    if(!managedMode.managedSession)throw new ComposerFailure('managedReconnectFailed',"Не удалось восстановить защищённое соединение с задачей. Сообщение сохранено — повторите отправку.","MANAGED_SESSION_REFRESH_FAILED");
    return managedMode.managedSession;
  }
  function renderAttachments(attachments) { const mutationLocked=Boolean(latestState?.materialLibrary?.mutationLocked),nextRenderKey=JSON.stringify({items:(attachments||[]).map(item=>[item.id,item.name,item.kind,item.openPath]),mutationLocked}); if(nextRenderKey===attachmentRenderKey)return; attachmentRenderKey=nextRenderKey; composerAttachments.replaceChildren(); composerAttachments.hidden = !attachments.length; if (attachments.length) { const label = document.createElement("span"), clear = document.createElement("button"); label.textContent = `📎 Файлы · ${attachments.length}`; label.dataset.compact = `📎${attachments.length}`; label.title = attachments.map(item => item.name || "Файл").join("\n"); clear.type = "button"; clear.textContent = "×"; clear.disabled=mutationLocked;clear.title = mutationLocked?(latestState.materialLibrary.mutationLockReason||"Во время выполнения удаление заблокировано"):"Убрать все прикреплённые файлы"; clear.onclick = () => invokeMaterial("clearAttachments"); composerAttachments.append(label, clear); } activeContextRenderKey="";if(activeContextModalOpen)renderActiveContext();syncComposerContext(); }
  function renderImplementationContext(value) {
    const key=JSON.stringify(value?{packageId:value.packageId,implementationSessionId:value.implementationSessionId,sourceStage:value.sourceStage,sourceRevision:value.sourceRevision,technicalRevision:value.technicalRevision,initialDelivered:value.initialDelivered,documents:(value.documents||[]).map(item=>[item.relativePath,item.contentHash])}:null);
    if(key===implementationRenderKey)return;
    implementationRenderKey=key;
    implementationContextBar.replaceChildren();
    implementationContextBar.hidden=true;
    activeContextRenderKey="";
    if(activeContextModalOpen)renderActiveContext();
    syncComposerContext();
  }
  function activeContextIcon(entry){if(entry.kind==="group")return "▣";const kinds=entry.mediaKinds||[];if(kinds.includes("image"))return "▧";if(kinds.includes("video"))return "▶";if(kinds.includes("audio"))return "♪";if(kinds.includes("pdf"))return "PDF";if(kinds.includes("text")||entry.entityType==="text-card")return "≡";return entry.entityType==="file-capsule"?"▤":"◈";}
  function activeContextType(entry){if(entry.kind==="group")return "Группа капсул";if(entry.entityType==="file-capsule")return "Файл-капсула";if(entry.entityType==="text-card")return "Текстовая карточка";return "Капсула";}
  async function openProjectedMaterial(item){if(item.owner==="canvas"){closeActiveContext();window.focusCanvasContextEntry?.(item.kind,item.ownerId);return;}await window.desktopAPI.materials.open({owner:item.owner,ownerId:item.ownerId,queueId:item.queueId||null,taskId:managedTaskView?.taskId||null,contextKind:item.contextKind||null,contextId:item.contextId||null});}
  function materialSection(title,description){const section=document.createElement("section"),header=document.createElement("header"),heading=document.createElement("strong"),copy=document.createElement("small"),body=document.createElement("div");section.className="codex-material-section";heading.textContent=title;copy.textContent=description;body.className="codex-material-section-body";header.append(heading,copy);section.append(header,body);activeContextList.append(section);return body;}
  function materialEntry({item,onOpen=null,onRemove=null}){const card=document.createElement("div"),iconNode=document.createElement("span"),copy=document.createElement("span"),name=document.createElement("strong"),details=document.createElement("small"),badges=document.createElement("span");card.className=`codex-material-entry${item.scopes?.includes("queue")?" pending":""}${item.openable===false?" unavailable":""}`;iconNode.className="codex-material-entry-icon";iconNode.textContent=item.icon||"▤";copy.className="codex-material-entry-copy";name.textContent=item.title;details.textContent=[item.detail,item.lifetime].filter(Boolean).join(" · ");copy.append(name,details);if(onOpen){copy.tabIndex=0;copy.setAttribute("role","button");copy.onclick=onOpen;copy.onkeydown=event=>{if(event.key==="Enter"||event.key===" "){event.preventDefault();onOpen();}};}card.append(iconNode,copy);badges.className="codex-material-badges";for(const label of item.badges||[]){const badge=document.createElement("span");badge.className="codex-material-entry-badge neutral";badge.textContent=label;badges.append(badge);}if(onRemove||item.blockedReason){const remove=document.createElement("button");remove.type="button";remove.className="codex-active-context-remove";remove.textContent="×";remove.disabled=!onRemove;remove.title=onRemove?"Убрать из контекста":item.blockedReason||"Удаление недоступно";remove.setAttribute("aria-label",`${remove.title}: ${item.title}`);if(onRemove)remove.onclick=event=>{event.stopPropagation();onRemove(remove);};badges.append(remove);}card.append(badges);return card;}
  async function loadImplementationDocuments(){if(implementationDocumentsLoading)return;implementationDocumentsLoading=true;implementationDocumentsError="";activeContextRenderKey="";renderActiveContext();try{implementationDocuments=await api?.listImplementationDocuments?.()||[];const available=new Set(implementationDocuments.map(item=>item.id));selectedImplementationDocumentIds=new Set([...selectedImplementationDocumentIds].filter(id=>available.has(id)));}catch(caught){implementationDocuments=[];implementationDocumentsError=caught?.message||"Не удалось прочитать документы подготовки внедрения.";}finally{implementationDocumentsLoading=false;activeContextRenderKey="";renderActiveContext();}}
  function closeActiveContext(){activeContextModalOpen=false;ordinaryLibraryController?.render({show:false});activeContextModal.hidden=true;activeContextButton.setAttribute("aria-expanded","false");activeContextButton.focus();}
  function openActiveContext(){activeContextModalOpen=true;activeContextRenderKey="";renderActiveContext();activeContextModal.hidden=false;activeContextButton.setAttribute("aria-expanded","true");activeContextClose.focus();ordinaryLibraryController?.refresh();if(activeMaterialTab==="outgoing")ordinaryOutgoingController?.read();}
  function renderActiveContext(){
    const library=latestState?.materialLibrary||{mode:managedMode.enabled?"managed":"ordinary",items:[],counts:{all:0},mutationLocked:false},baseItems=library.items||[],items=[...baseItems],shownCanvasDocuments=new Set();for(const contextItem of baseItems.filter(item=>item.owner==="canvas"||(item.owner==="task"&&item.scopes?.includes("canvas"))))for(const documentValue of window.getCanvasContextEntryDocuments?.(contextItem.kind,contextItem.ownerId)||[]){if(shownCanvasDocuments.has(documentValue.id))continue;shownCanvasDocuments.add(documentValue.id);items.push({materialId:`canvas-document:${documentValue.id}`,owner:"canvas-document",ownerId:documentValue.id,title:documentValue.name||"Файл Canvas",kind:documentValue.kind||"document",icon:"▤",scopes:[...(contextItem.scopes||[]),"canvas"],badges:["Canvas",library.mode==="managed"?"задача":"контекст"],detail:`Файл капсулы · ${documentValue.capsuleTitle||documentValue.capsuleId}`,lifetime:contextItem.lifetime,openable:true,removable:false,blockedReason:"Файл управляется через прикреплённую капсулу.",contextKind:contextItem.kind,contextId:contextItem.ownerId});}const total=items.length;
    activeContextCount.textContent=String(total);activeContextButton.dataset.pending=items.some(item=>item.scopes?.includes("draft")||item.scopes?.includes("queue"))?"true":"false";activeContextButton.title=`Библиотека прикреплённых файлов · всего ${total}`;activeContextButton.setAttribute("aria-label",`Открыть библиотеку прикреплённых файлов · всего ${total}`);
    if(!activeContextModalOpen)return;
    let outgoingOrigin=null;try{outgoingOrigin=ordinaryTransferOrigin();}catch{}
    ordinaryLibraryController?.render({show:!!outgoingOrigin&&activeContextModalOpen});
    const key=JSON.stringify({outgoingOrigin,outgoingRevision:ordinaryOutgoingController?.revision(),tab:activeMaterialTab,inspector:materialInspectorOpen,library,implementationDocuments,implementationDocumentsLoading,implementationDocumentsError,selected:[...selectedImplementationDocumentIds]});if(key===activeContextRenderKey)return;activeContextRenderKey=key;activeContextList.replaceChildren();materialTabs.replaceChildren();
    const tabs=[{id:"all",label:"Все",scope:null},{id:"draft",label:"К отправке",scope:"draft"},{id:"outgoing",label:"Для передачи",scope:null},{id:"chat",label:"Чат",scope:"chat"},{id:"task",label:"Задача",scope:"task"},{id:"canvas",label:"Canvas",scope:"canvas"},{id:"impl",label:"Проработки",scope:null}];
    for(const tab of tabs){const count=tab.id==="outgoing"?(outgoingOrigin?ordinaryOutgoingController?.state(outgoingOrigin).value?.items?.length:0)||0:tab.id==="impl"?implementationDocuments.length:tab.scope?items.filter(item=>item.scopes?.includes(tab.scope)).length:total,button=document.createElement("button");button.type="button";button.textContent=tab.id==="outgoing"&&(!outgoingOrigin||!ordinaryOutgoingController?.state(outgoingOrigin).value?.exists)?tab.label:tab.id==="impl"&&!implementationDocuments.length&&!implementationDocumentsLoading?tab.label:`${tab.label} · ${count}`;button.hidden=(tab.id==="outgoing"&&(!outgoingOrigin||!ordinaryOutgoingController))||(tab.id==="chat"&&library.mode==="managed")||(tab.id==="task"&&library.mode!=="managed")||(tab.id==="impl"&&library.mode==="managed");button.setAttribute("aria-selected",String(activeMaterialTab===tab.id));button.onclick=()=>{activeMaterialTab=tab.id;materialInspectorOpen=false;activeContextRenderKey="";renderActiveContext();if(tab.id==="impl")loadImplementationDocuments();if(tab.id==="outgoing")ordinaryOutgoingController?.read();};materialTabs.append(button);}
    if((activeMaterialTab==="outgoing"&&(!outgoingOrigin||!ordinaryOutgoingController))||(activeMaterialTab==="chat"&&library.mode==="managed")||(activeMaterialTab==="task"&&library.mode!=="managed")||(activeMaterialTab==="impl"&&library.mode==="managed"))activeMaterialTab="all";
    materialLockNote.hidden=!library.mutationLocked;materialLockNote.textContent=library.mutationLockReason||"Во время выполнения прикреплённые файлы и контекст доступны только для просмотра.";
    if(activeMaterialTab==="outgoing"){attachImplementationDocs.hidden=materialInspect.hidden=activeContextClear.hidden=materialInspector.hidden=true;ordinaryOutgoingController.render(activeContextList,{idle:!latestState?.hasActiveTurn&&!latestState?.turnReconciliation&&!latestState?.editingQueuedMessage});activeContextSummary.textContent="Материалы конкретного разговора";return;}
    const implementationTab=activeMaterialTab==="impl";
    attachImplementationDocs.hidden=!implementationTab;materialInspect.hidden=implementationTab;activeContextClear.hidden=implementationTab;
    if(implementationTab){
      materialInspector.hidden=true;
      const attachedNames=new Set((latestState?.attachments||[]).map(item=>String(item.name||"").toLowerCase()));
      if(implementationDocumentsLoading){const empty=document.createElement("div");empty.className="codex-active-context-empty";empty.textContent="Читаю список проработок…";activeContextList.append(empty);}
      else if(implementationDocumentsError){const empty=document.createElement("div");empty.className="codex-active-context-empty";empty.textContent=implementationDocumentsError;activeContextList.append(empty);}
      else if(!implementationDocuments.length){const empty=document.createElement("div");empty.className="codex-active-context-empty";empty.textContent="Проработок пока нет. Здесь появятся файлы .md из папки документов подготовки внедрения.";activeContextList.append(empty);}
      else implementationDocuments.forEach((documentValue,index)=>{const attached=attachedNames.has(String(documentValue.name||"").toLowerCase()),row=document.createElement("label"),checkbox=document.createElement("input"),copy=document.createElement("span"),title=document.createElement("strong"),details=document.createElement("small"),badge=document.createElement("span");row.className=`codex-impl-document${attached?" attached":""}`;checkbox.type="checkbox";checkbox.checked=selectedImplementationDocumentIds.has(documentValue.id);checkbox.disabled=attached||library.mutationLocked;checkbox.onchange=()=>{if(checkbox.checked)selectedImplementationDocumentIds.add(documentValue.id);else selectedImplementationDocumentIds.delete(documentValue.id);activeContextRenderKey="";renderActiveContext();};copy.className="codex-impl-document-copy";title.textContent=documentValue.title||documentValue.name;const modified=documentValue.modifiedAt?new Intl.DateTimeFormat("ru-RU",{dateStyle:"short",timeStyle:"short"}).format(new Date(documentValue.modifiedAt)):"";details.textContent=[documentValue.name,modified].filter(Boolean).join(" · ");copy.append(title,details);badge.className="codex-impl-document-badge";badge.textContent=attached?"Прикреплено":index===0?"Последняя":"MD";row.append(checkbox,copy,badge);activeContextList.append(row);});
      const selectedCount=[...selectedImplementationDocumentIds].filter(id=>!attachedNames.has(String(implementationDocuments.find(item=>item.id===id)?.name||"").toLowerCase())).length;attachImplementationDocs.textContent=`Прикрепить выбранное · ${selectedCount}`;attachImplementationDocs.disabled=library.mutationLocked||implementationDocumentsLoading||selectedCount===0;attachImplementationDocs.title=library.mutationLocked?(library.mutationLockReason||"Во время выполнения прикрепление заблокировано"):"Добавить выбранные проработки к следующему сообщению";activeContextSummary.textContent=`Проработок: ${implementationDocuments.length}`;
      return;
    }
    materialInspect.hidden=false;activeContextClear.hidden=false;attachImplementationDocs.hidden=true;
    const filtered=activeMaterialTab==="all"?items:items.filter(item=>item.scopes?.includes(activeMaterialTab));
    const body=filtered.length?materialSection(activeMaterialTab==="all"?"Всё прикреплённое":"Содержимое раздела",library.mode==="managed"?"Постоянные ссылки текущей задачи":"Только текущий обычный чат"):null;
    for(const item of filtered){const onOpen=item.openable?()=>openProjectedMaterial(item).catch(caught=>{localError=caught?.message||"Не удалось открыть элемент.";render(latestState);}):item.owner==="canvas"?()=>openProjectedMaterial(item):null,onRemove=item.removable?async button=>{button.disabled=true;try{const confirmed=!item.requiresConfirmation||confirm(`Удалить обязательный источник «${item.title}» из задачи?`);if(!confirmed)return;const next=await window.desktopAPI.materials.remove({owner:item.owner,ownerId:item.ownerId,queueId:item.queueId||null,kind:item.kind,taskId:managedTaskView?.taskId||null,confirmed});localError="";if(item.owner==="task")await refreshWorkflow();else if(next?.phase)render(next);}catch(caught){localError=caught?.message||"Не удалось убрать из контекста.";render(latestState);}finally{button.disabled=false;}}:null;body?.append(materialEntry({item,onOpen,onRemove}));}
    if(!filtered.length){const empty=document.createElement("div");empty.className="codex-active-context-empty";empty.textContent=total?"В этом разделе ничего нет.":"Пока ничего не прикреплено.\nДобавьте файл, капсулу или группу к следующему сообщению.";activeContextList.append(empty);}
    materialInspector.hidden=!materialInspectorOpen;if(materialInspectorOpen){const persistent=items.filter(item=>item.scopes?.includes("chat")||item.scopes?.includes("task")),next=items.filter(item=>item.scopes?.includes("draft"));materialInspector.replaceChildren();const title=document.createElement("strong"),copy=document.createElement("div"),list=document.createElement("ul");title.textContent="Фактический контекст";copy.textContent=library.mode==="managed"?`Задаче постоянно доступны ссылки: ${persistent.length}. В следующее сообщение добавлено: ${next.length}. Полные файлы читаются агентом по необходимости.`:`В следующее сообщение уйдёт: ${next.length}. Для будущего перехода в Умную память доступны ссылки чата: ${persistent.length}.`;for(const item of items){const li=document.createElement("li");li.textContent=`${item.title} — ${(item.badges||[]).join(", ")}`;list.append(li);}materialInspector.append(title,copy,list);}
    activeContextSummary.textContent=`Всего элементов: ${total} · к отправке: ${items.filter(item=>item.scopes?.includes("draft")).length} · постоянных: ${items.filter(item=>item.scopes?.includes("chat")||item.scopes?.includes("task")).length}`;activeContextClear.textContent="Очистить контекст канваса";activeContextClear.disabled=library.mutationLocked||!items.some(item=>item.owner==="draft"||item.owner==="canvas");activeContextClear.title=library.mutationLocked?(library.mutationLockReason||"Во время выполнения очистка заблокирована"):"Очистить черновые вложения и активный Canvas Context";
  }
  function queuePauseText(reason,ownerMode=null) { return reason === "restored-uncertain" ? "Отправка была прервана перезапуском. Проверьте первое сообщение и нажмите «Продолжить очередь»" : reason === "error" ? "Очередь приостановлена после ошибки" : reason === "mode" ? ownerMode==="idea-architect"?"Очередь ждёт возврата в эту фазу Idea Architect":"Очередь ждёт возврата в обычный чат" : "Очередь приостановлена после остановки"; }
  function renderPendingQueue(state) {
    const items = state.pendingMessages || [];
    const renderKey=JSON.stringify({items:items.map(item=>[item.id,item.text,item.attachments?.length||0,item.capsuleCount||0,item.groupCount||0,item.hasReply,item.canSteer,item.editing,item.delivering,item.dispatchHeld,item.deliveryState,item.deliveryError,queueActionsInFlight.has(item.id)]),paused:Boolean(state.queuePaused),reason:state.queuePauseReason||null,active:Boolean(state.hasActiveTurn)});
    if(renderKey===pendingQueueRenderKey)return;
    pendingQueueRenderKey=renderKey;
    pendingQueue.replaceChildren();
    pendingQueue.hidden = !items.length;
    if (!items.length) return;
    if (state.queuePaused) {
      const status = document.createElement("div"), label = document.createElement("span"), resume = document.createElement("button");
      status.className = "codex-pending-queue-status";
      label.textContent = queuePauseText(state.queuePauseReason,state.queueOwnerMode);
      resume.type = "button"; resume.textContent = "Продолжить очередь";
      resume.onclick = async () => { try { await invoke("resumeChatQueue",visibleConversationTarget(state)); localError = ""; } catch (caught) { localError = caught?.message || "Не удалось продолжить очередь."; render(latestState); } };
      status.append(label, resume); pendingQueue.append(status);
    }
    items.forEach((item, index) => {
      const card = document.createElement("div"), order = document.createElement("span"), body = document.createElement("div"), text = document.createElement("span"), meta = document.createElement("span"), actions = document.createElement("div"), now = document.createElement("button"), edit = document.createElement("button"), remove = document.createElement("button");
      card.className = `codex-pending-item${item.editing ? " editing" : ""}${item.delivering?" delivering":""}${item.deliveryState?` state-${item.deliveryState}`:""}`; card.dataset.queueId = item.id;
      order.className = "codex-pending-index"; order.textContent = String(index + 1);
      body.className = "codex-pending-body"; text.className = "codex-pending-text"; meta.className = "codex-pending-meta";
      text.textContent = item.text || (item.capsuleCount ? "Контекст Canvas" : "Сообщение с вложениями");
      const deliveryLabel=item.dispatchHeld||item.deliveryState==="held"?"проверка не завершена":item.deliveryState==="saving"?"сохраняется…":item.deliveryState==="dispatching"?"досылается…":item.deliveryState==="failed"?"не отправлено":!item.canSteer?"следующим ходом":"в очереди";
      const details = [deliveryLabel,item.attachments?.length ? `файлов: ${item.attachments.length}` : "", item.capsuleCount ? `капсул: ${item.capsuleCount}` : "", item.groupCount ? `групп: ${item.groupCount}` : "", item.hasReply ? "ответ на сообщение" : ""].filter(Boolean);
      meta.textContent = details.length ? details.join(" · ") : "следующий отдельный запрос";
      if(item.deliveryError)meta.title=item.deliveryError;
      body.append(text, meta); actions.className = "codex-pending-actions";
      now.type = "button"; now.textContent = item.dispatchHeld ? "Повторить проверку" : "Дослать сейчас";
      now.disabled = item.dispatchHeld ? item.deliveryState==="saving"||queueActionsInFlight.has(item.id) : !item.canSteer || !state.hasActiveTurn || item.delivering || item.deliveryState==="saving" || queueActionsInFlight.has(item.id);
      now.title = item.dispatchHeld ? "Проверить безопасность и разрешить отправку этого сообщения" : !item.canSteer ? "Файлы и капсулы отправятся отдельным следующим ходом" : state.hasActiveTurn ? "Добавить текст в текущий ответ" : "Текущий ответ уже завершён";
      now.onclick = async () => { if(queueActionsInFlight.has(item.id))return;queueActionsInFlight.add(item.id);now.disabled=true;const target=visibleConversationTarget(state);try { if(item.dispatchHeld){const approved=await queueOutgoingSafetyReview(item.text,{selectedCapsuleCount:item.capsuleCount},item.attachments||[]);if(!approved){localError="Проверка отменена. Сообщение осталось в очереди и не будет отправлено без разрешения.";render(latestState);return;}const operation=api?.releaseQueuedMessage(item.id,target);requestOutgoingMessageScroll();const next=await operation;if(next){localError="";render(next);}return;}card.classList.add("delivering");meta.textContent="досылается…";const operation=api?.steerQueuedMessage(item.id,target);requestOutgoingMessageScroll();const next=await operation; if (next) { localError = ""; render(next); } } catch (caught) { localError = caught?.message || (item.dispatchHeld?"Не удалось завершить проверку сообщения.":"Не удалось дослать сообщение."); render(latestState); } finally {queueActionsInFlight.delete(item.id);pendingQueueRenderKey="";if(latestState)renderPendingQueue(latestState);} };
      edit.type = "button"; edit.className = "codex-pending-edit"; edit.textContent = item.editing ? "↶" : "✎"; edit.title = item.editing ? "Отменить редактирование и вернуть сообщение в очередь" : "Редактировать это сообщение, сохранив место в очереди";
      edit.disabled=Boolean(item.delivering||item.dispatchHeld||item.deliveryState==="saving");
      edit.onclick=async()=>{const target=visibleConversationTarget(state);let origin;try{origin=captureMaterialOrigin();if(!sameConversationTarget(target,visibleConversationTarget(latestTransportState||latestState)))return;if(item.editing){clearSentComposer();const next=await api.cancelQueuedMessageEdit(item.id,target);if(!materialConversationCurrent(origin))return;if(next)render(next);focusComposer();return;}if((input.value.trim()||(latestState?.attachments||[]).length)&&!confirm("Заменить текущий черновик сообщением из очереди?"))return;if(latestState?.attachments?.length)await api.clearAttachments(origin.target);if(!materialConversationCurrent(origin))return;const next=await api.beginQueuedMessageEdit(item.id,target);if(!materialConversationCurrent(origin))return;const draft=next?.editingQueuedMessage;if(!draft)return;input.value=draft.text||"";replyContext=draft.payload?.replyTo||null;canvasSelection=draft.payload?.canvasContext||{selectedCapsuleIds:[],nodes:[],connections:[]};excludedCapsules=new Set();localError="";render(next);renderReplyContext();renderCanvasContext();focusComposer();}catch(caught){if(!origin||materialConversationCurrent(origin)){localError=caught?.message||"Не удалось открыть сообщение для редактирования.";render(latestState);}}};
      remove.type = "button"; remove.className = "codex-pending-remove"; remove.textContent = "×"; remove.title = "Убрать из очереди"; remove.setAttribute("aria-label", remove.title);
      remove.disabled=Boolean(item.delivering||item.deliveryState==="saving");
      remove.onclick = async () => { try { await invoke("removeQueuedMessage", item.id,visibleConversationTarget(state)); localError = ""; } catch (caught) { localError = caught?.message || "Не удалось убрать сообщение из очереди."; render(latestState); } };
      actions.append(now, edit, remove); card.append(order, body, actions); pendingQueue.append(card);
    });
  }
  function loadHistoryOverlay(options) {
    historyLoading = true;
    renderHistoryOverlay(latestState || {history:{threads:[]}});
    const request=api?.listChats?.(options); if(!request||typeof request.then!=="function"){historyLoading=false;return Promise.resolve(null);} return request.then(state => { historyLoading = false; if (state) render(state); return state; }).catch(caught => { historyLoading = false; localError = caught?.message || "Не удалось загрузить список чатов."; render(latestState); });
  }
  function renderHistoryOverlay(state) {
    historyOverlay.hidden = !historyOverlayOpen;
    if (!historyOverlayOpen) { historyOverlayRenderKey=""; return; }
    const nextRenderKey=JSON.stringify([historyLoading,state.history,state.restoreNotice?.requiresSelection,state.restoreNotice?.userMessage]);
    if(nextRenderKey===historyOverlayRenderKey)return;
    historyOverlayRenderKey=nextRenderKey;
    historyOverlayBody.replaceChildren();
    if (state.restoreNotice?.requiresSelection) {
      const notice = document.createElement("div"); notice.className = "codex-history-recovery";
      const title = document.createElement("strong"); title.textContent = "Выберите чат Codex Desktop";
      const text = document.createElement("span"); text.textContent = state.restoreNotice.userMessage;
      notice.append(title, text); historyOverlayBody.append(notice);
    }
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
      const card = document.createElement("article"); card.className = `codex-history-card${thread.taskGroup ? " task-group" : ""}`; card.dataset.threadId = thread.id || ""; if (thread.taskId) card.dataset.taskId = thread.taskId;
      const open = document.createElement("button"); open.className = "codex-history-open";
      const title = document.createElement("strong"); title.textContent = thread.name || thread.preview || "Новый чат"; title.title = title.textContent;
      const preview = document.createElement("span"); preview.className = "preview"; preview.textContent = thread.preview || "Открыть чат";
      const heading = document.createElement("span"); heading.className = "codex-history-title-row"; heading.append(title); if (thread.taskGroup) { const badge = document.createElement("small"); badge.className = "codex-history-task-badge"; badge.textContent = "Задача"; heading.append(badge); card.title = `Объединённая история задачи · ${thread.linkedThreadCount || thread.linkedThreadIds?.length || 1}`; } const timeline = chatTimeline(thread); if (timeline) { const metadata = document.createElement("time"); metadata.className = "codex-history-timeline"; metadata.textContent = timeline; metadata.title = timeline; heading.append(metadata); } open.append(heading, preview);
      open.onclick = async () => { historyOverlayOpen = false; renderHistoryOverlay(state); await invoke("openChat", thread.id); requestChatScroll("end"); };
      const actions = document.createElement("div"); actions.className = "codex-history-card-actions";
      const actionButton = (symbol, label, handler) => { const button = document.createElement("button"); button.type = "button"; button.textContent = symbol; button.title = label; button.setAttribute("aria-label", label); button.onclick = event => { event.stopPropagation(); handler(); }; return button; };
      if (thread.taskGroup) actions.append(actionButton("▣", "Открыть задачу в Центре управления", () => window.desktopAPI?.tasks?.openCenter({taskId:thread.taskId})));
      else actions.append(
          actionButton("✎", "Переименовать", () => { const name = prompt("Название чата", thread.name || thread.preview || ""); if (name?.trim()) runAction(() => api?.renameThread(thread.id, name.trim())); }),
          state.history?.archived
            ? actionButton("↥", "Восстановить", () => runAction(() => api?.unarchiveChat(thread.id)))
            : actionButton("⇩", "Архивировать", () => runAction(() => api?.archiveThread(thread.id))),
          actionButton("×", "Удалить", () => { if (confirm(`Удалить чат «${thread.name || thread.preview || "без названия"}»?`)) runAction(() => api?.deleteThread(thread.id)); })
        );
      card.append(open, actions); historyOverlayBody.append(card);
    });
  }
  function renderHumanCheck(task){
    currentWorkflow=task||null;
    const check=task?.activeHumanCheck||task?.pendingHumanCheck||null;
    humanCheckOverlay.hidden=!check;
    if(!check){humanCheckKey=null;return;}
    if(humanCheckKey!==check.key){humanCheckKey=check.key;humanCheckComment.value="";humanCheckDecision.hidden=false;humanCheckCommentPanel.hidden=true;}
    humanCheckTitle.textContent=check.title||"Проверка результата";
    humanCheckAction.textContent=check.action||"";
    humanCheckExpected.textContent=check.expected||"";
  }
  function timelineMessages(records){return (records||[]).filter(record=>record.kind!=="status").map(record=>({id:record.messageId,role:record.kind,text:record.body,createdAt:record.createdAt,taskId:record.taskId,taskLabel:record.taskLabel,taskTimeline:true}));}
  function isolateManagedTransportState(state,activeTurnId=null){return {...state,phase:activeTurnId?"generating":"ready",error:null,restoreNotice:null,localRecovery:{enabled:false,dirty:false,pendingTurnIds:[]},turnReconciliation:null,threadRuntimeStatus:null,stopRequested:false,waitingOnApproval:false,pendingMessages:[],queuePaused:false,queuePauseReason:null,queueDraining:false,editingQueuedMessage:false,canQueueOrdinary:false,canEnqueueOrdinary:false,canQueueIdeaArchitect:false,canEnqueueIdeaArchitect:false};}
  function waitingManagedState(state){return {...isolateManagedTransportState(state),__smartMemoryProjection:true,messages:[],currentThreadTitle:"Умная память",taskTimelineMode:true,conversationTarget:{kind:"managed-task",taskId:null,runId:null,dialogContextId:null,ready:false},hasActiveTurn:false,activeTurnId:null,approvals:[],implementationContext:null,documentReferences:[],activeCanvasContext:{entries:[],totalCount:0,pendingCount:0}};}
  function projectManagedTaskState(state){
    if(!state)return state;
    if(ideaArchitectRouteActive()||state.ideaArchitectScope)return state;
    if(!managedModeEnabledForState(state))return state;
    if(!managedTaskViewReady)return waitingManagedState(state);
    if(!managedTaskView?.canProject)return state;
    const taskLibrary=managedTaskView.materialLibrary||{schemaVersion:1,mode:"managed",ownerId:managedTaskView.taskId||null,items:[],counts:{all:0},mutationLocked:false},lockReason=taskLibrary.mutationLockReason||"Дождитесь завершения активной части Умной памяти.",draftItems=(state.materialLibrary?.items||[]).filter(item=>item.owner==="draft").map(item=>taskLibrary.mutationLocked?{...item,removable:false,blockedReason:lockReason}:item),materialLibrary={...taskLibrary,items:[...(taskLibrary.items||[]),...draftItems]};materialLibrary.counts={all:materialLibrary.items.length,draft:draftItems.length,chat:0,task:(taskLibrary.items||[]).length,canvas:materialLibrary.items.filter(item=>item.scopes?.includes("canvas")).length,queue:0};
    const activeTurnId=String(managedTaskView.activeTurnId||""),threadIds=new Set((managedTaskView.threadIds||[]).filter(Boolean).map(String));
    const approvals=(state.managedApprovals||[]).filter(approval=>(activeTurnId&&String(approval.turnId||"")===activeTurnId)||(approval.threadId&&threadIds.has(String(approval.threadId))));
    return {...isolateManagedTransportState(state,managedTaskView.activeTurnId),__smartMemoryProjection:true,messages:managedTaskView.messages||[],currentThreadTitle:managedTaskView.title||"Умная память",taskTimelineMode:true,conversationTarget:{kind:"managed-task",taskId:managedTaskView.taskId||null,runId:managedTaskView.runId||null,dialogContextId:managedTaskView.dialogContextId||null},hasActiveTurn:Boolean(managedTaskView.activeTurnId),activeTurnId:managedTaskView.activeTurnId||null,approvals,waitingOnApproval:Boolean(approvals.length),operationProjection:{operation:managedTaskView.operation||null,queueCount:0},implementationMemoryTaskId:managedTaskView.taskId||null,implementationContext:null,documentReferences:[],activeCanvasContext:{entries:[],totalCount:0,pendingCount:0},materialLibrary};
  }
  function showRestartConfirmation(value){
    if(!value?.intentId||restartResolving)return;
    if(pendingRestartConfirmation?.intentId===value.intentId&&restartDialog.open)return;
    pendingRestartConfirmation=value;restartTitle.textContent=value.title||currentWorkflow?.title||"Текущая задача";
    if(!restartDialog.open)restartDialog.showModal();
  }
  async function resolveRestartConfirmation(confirmed){
    if(restartResolving||!pendingRestartConfirmation)return;
    restartResolving=true;const pending=pendingRestartConfirmation;pendingRestartConfirmation=null;
    restartContinue.disabled=true;restartConfirm.disabled=true;if(restartDialog.open)restartDialog.close();
    try{await window.desktopAPI.workflow.resolveRestart(pending.taskId,pending.intentId,confirmed);localError="";await refreshWorkflow();}
    catch(caught){if(caught?.code!=="STALE_INTENT")localError=caught?.message||"Не удалось обработать подтверждение перезапуска.";}
    finally{restartResolving=false;restartContinue.disabled=false;restartConfirm.disabled=false;if(latestState)render(latestState);}
  }
  function renderManagedTaskControls(state,approvals=[],reconciliation=null){
    const task=currentWorkflow,managedEnabled=managedModeEnabledForState(state),commands=task?.allowedCommands||{},busy=Boolean(managedTaskControlBusy),blocked=Boolean(approvals.length||reconciliation),pauseScheduled=Boolean(task?.pauseAfterCurrentTurn),primaryCommand=commands.continue?"continue":commands.start?"start":null;
    managedTaskControls.hidden=false;managedTaskControls.dataset.enabled=String(managedEnabled);managedTaskControls.setAttribute("aria-disabled",String(!managedEnabled));
    managedStart.dataset.command=primaryCommand||"";
    const primaryTitle=!managedEnabled?"Доступно после включения умной памяти":!task?"Сначала создайте задачу":primaryCommand==="continue"?"Продолжить задачу":primaryCommand==="start"?"Запустить задачу":"Запуск или продолжение сейчас недоступны";
    managedStart.title=primaryTitle;managedStart.setAttribute("aria-label",primaryTitle);
    managedStart.disabled=busy||blocked||!managedEnabled||!primaryCommand;managedPause.disabled=busy||blocked||!managedEnabled||!commands.pauseAfterTurn||pauseScheduled;managedStop.disabled=busy||blocked||!managedEnabled||!commands.interrupt;managedRestart.disabled=busy||blocked||!managedEnabled||!commands.restart;
    managedStart.classList.toggle("is-active",Boolean(primaryCommand)&&managedTaskControlBusy===primaryCommand);managedStop.classList.toggle("is-active",managedTaskControlBusy==="interrupt");managedRestart.classList.toggle("is-active",managedTaskControlBusy==="restart");managedPause.classList.toggle("is-scheduled",pauseScheduled||managedTaskControlBusy==="pauseAfterTurn");
    managedPause.title=pauseScheduled?"Пауза после текущего хода уже запланирована":"Поставить на паузу после текущего хода";managedPause.setAttribute("aria-label",managedPause.title);
    syncComposerContext();
  }
  function renderWorkflowStageCapsule(state){
    const memoryEnabled=managedModeEnabledForState(state),taskView=window.WorkflowStagePresentation?.presentWorkflowStage?.(currentWorkflow),view=taskView||{tone:"paused",icon:"◇",title:memoryEnabled?"Новая задача":"Умная память",detail:memoryEnabled?"не запущена":"выключена",label:memoryEnabled?"Новая задача · не запущена":"Умная память · выключена",subject:"",lastObservedAt:null};
    workflowStageCapsule.hidden=false;
    workflowStageCapsule.dataset.state=view.tone;workflowStageIcon.textContent=view.icon;workflowStageTitle.textContent=view.title;workflowStageDetail.textContent=view.detail||"";
    const observedAt=new Date(view.lastObservedAt||""),observed=Number.isNaN(observedAt.getTime())?"":`Состояние подтверждено: ${observedAt.toLocaleString("ru-RU",{hour:"2-digit",minute:"2-digit",day:"2-digit",month:"2-digit"})}`;
    workflowStageCapsule.title=[currentWorkflow?.title,view.label,view.subject,observed,"Нажмите, чтобы открыть Центр управления"].filter(Boolean).join("\n");
    workflowStageCapsule.setAttribute("aria-label",`Открыть этап задачи: ${view.label}`);syncComposerContext();
  }
  async function runManagedTaskControl(command){
    const task=currentWorkflow,workflow=window.desktopAPI?.workflow;if(!task?.id||managedTaskControlBusy||!workflow)return;
    managedTaskControlBusy=command;if(latestState)render(latestState);
    try{
      let result=null;
      if(command==="start")result=await workflow.start(task.id);
      else if(command==="continue")result=await workflow.continue(task.id);
      else if(command==="pauseAfterTurn")result=await workflow.pauseAfterTurn(task.id,true);
      else if(command==="interrupt")result=await workflow.interrupt(task.id);
      else if(command==="restart"){result=await workflow.restart(task.id,task.runRevision);showRestartConfirmation({...result,title:task.title});}
      localError="";await refreshWorkflow();return result;
    }catch(caught){localError=caught?.message||"Не удалось выполнить действие задачи.";}
    finally{managedTaskControlBusy=null;if(latestState)render(latestState);}
  }
  managedStart.onclick=()=>{const command=managedStart.dataset.command;if(command)runManagedTaskControl(command);};managedPause.onclick=()=>runManagedTaskControl("pauseAfterTurn");managedStop.onclick=()=>runManagedTaskControl("interrupt");managedRestart.onclick=()=>runManagedTaskControl("restart");workflowStageCapsule.onclick=()=>{const taskId=currentWorkflow?.id||currentWorkflow?.taskId;window.desktopAPI?.tasks?.openCenter(taskId?{taskId}:{mode:"managed"});};
  async function refreshWorkflow(){
    const refreshEpoch=++workflowRefreshEpoch,transport=latestTransportState||latestState;
    if(!window.desktopAPI?.workflow||!transport?.currentProjectDirectory){workflowOverview={tasks:[],counts:{},selectedTaskId:null,newTaskSlot:true};managedTaskView={canProject:true,taskId:null,title:"Умная память · Новая задача",messages:[],operation:null};managedTaskViewReady=true;return renderHumanCheck(null);}
    try{
      const [selectedActive,overview,timeline]=await Promise.all([window.desktopAPI.workflow.active(),window.desktopAPI.workflow.overview(),window.desktopAPI.workflow.timeline()]);
      if(refreshEpoch!==workflowRefreshEpoch)return;
      const active=selectedActive;
      workflowOverview=overview||workflowOverview;renderHumanCheck(null);currentWorkflow=active||null;
      if(active?.pendingRestart)showRestartConfirmation({...active.pendingRestart,title:active.title});
      const relevantTimeline=active?timeline.filter(item=>item.taskId===active.id):[];
      const threadIds=[active?.dialogContextDiagnostic?.contextId,...(active?.workerContextDiagnostics||[]).map(item=>item?.contextId)].filter(Boolean);
      managedTaskView={canProject:true,packageId:active?.implementationPackageId||null,implementationSessionId:active?.implementationSessionId||null,taskId:active?.id||null,runId:active?.runId||null,dialogContextId:active?.dialogContextId||null,title:active?.title?`Умная память · ${active.title}`:"Умная память · Новая задача",messages:timelineMessages(relevantTimeline),operation:active?.operation||null,activeTurnId:active?.activeTurnId||null,threadIds,materialLibrary:active?.materialLibrary||{schemaVersion:1,mode:"managed",ownerId:active?.id||null,items:[],counts:{all:0},mutationLocked:false}};managedTaskViewReady=true;
      if(managedModeEnabledForState(latestTransportState||latestState)&&(latestTransportState||latestState))render(latestTransportState||latestState);
    }catch(_){if(refreshEpoch===workflowRefreshEpoch){managedTaskView={canProject:true,taskId:null,title:"Умная память",messages:[],operation:null};managedTaskViewReady=true;}renderHumanCheck(null);}
  }
  function syncModelOnWindowOpen(){
    if(!api?.loadModels||document.visibilityState === "hidden")return modelSyncPromise;
    if(modelSyncPromise)return modelSyncPromise;
    modelSyncPromise=api.loadModels().then(state=>{if(state)render(state);return state;}).catch(()=>null).finally(()=>{modelSyncPromise=null;});
    return modelSyncPromise;
  }
  function ordinaryQueueTurn(state = latestState) {
    if(ideaArchitectRouteActive())return Boolean(state?.canQueueIdeaArchitect);
    return Boolean(state?.taskTimelineMode!==true&&state?.canQueueOrdinary);
  }
  function ordinaryQueueAvailable(state = latestState) {
    if(ideaArchitectRouteActive())return Boolean(state?.canEnqueueIdeaArchitect);
    return Boolean(state?.taskTimelineMode!==true&&state?.canEnqueueOrdinary);
  }
  const operationActionLabels={check:"Проверить",stop:"Остановить",resume:"Продолжить",repeat:"Повторить",close:"Закрыть"};
  function runOperationAction(operation){if(!operation?.action)return;const request=api?.operationAction?.(operation.operationId,operation.action);if(!request||typeof request.then!=="function"){localError="Канал управления операцией недоступен.";render(latestState);return;}request.then(next=>{if(next?.phase)render(next);}).catch(caught=>{localError=caught?.message||"Действие операции не выполнено.";render(latestState);});}
  function operationAlertForState(state){
    const reconciliation=state?.turnReconciliation||null;
    if(reconciliation&&reconciliation.status!=="checking")return {message:"Завершение ответа не подтверждено. Ответ остаётся активным до подтверждения Codex; очередь не будет запущена по догадке.",action:null};
    const operation=state?.operationProjection?.operation||null;
    if(!operation)return null;
    const needsAttention=operation.state==="indeterminate"||["error","lost"].includes(operation.result);
    if(!needsAttention)return null;
    const label=operationActionLabels[operation.action]||null;
    return {message:[operation.label,operation.explanation].filter(Boolean).join(". "),action:label?{label,run:()=>runOperationAction(operation)}:null};
  }
  function approvalDetail(approval,count){
    const command=Array.isArray(approval?.command)?approval.command.join(" "):typeof approval?.command==="string"?approval.command:"";
    const files=Array.isArray(approval?.files)?approval.files.length:approval?.files&&typeof approval.files==="object"?Object.keys(approval.files).length:0;
    const permission=approval?.permissionSummary,permissionText=permission?[permission.network?"сеть":null,permission.read?`чтение: ${permission.read}`:null,permission.write?`запись: ${permission.write}`:null,permission.entries?`пути: ${permission.entries}`:null].filter(Boolean).join(", "):"";
    const network=approval?.networkApprovalContext,networkText=network?.host?`${network.protocol||"network"}://${network.host}${network.port?`:${network.port}`:""}`:"";
    return [approval?.reason,command?`команда: ${command}`:null,networkText?`сеть: ${networkText}`:null,permissionText?`доступ: ${permissionText}`:null,files?`файлов: ${files}`:null,approval?.grantRoot?`корень: ${approval.grantRoot}`:null,approval?.cwd?`cwd: ${approval.cwd}`:null,count>1?`ещё запросов: ${count-1}`:null].filter(Boolean).join(" · ");
  }
  function renderApprovalOverlay(approvals=[]){
    const approval=approvals[0]||null;
    if(!approval){if(approvalOverlay){approvalOverlay.remove();approvalOverlay=null;approvalDialogId=null;approvalDialogBusy=false;}return;}
    if(!approvalOverlay){
      approvalOverlay=document.createElement("div"); approvalOverlay.className="productivity-overlay codex-approval-overlay"; approvalOverlay.setAttribute("data-codex-approval","true");
      const dialog=document.createElement("section"); dialog.className="productivity-dialog codex-approval-dialog"; dialog.setAttribute("role","alertdialog"); dialog.setAttribute("aria-modal","true"); approvalOverlay.append(dialog); document.body.append(approvalOverlay);
    }
    const dialog=approvalOverlay.firstElementChild, approvalId=String(approval.id), detailText=approvalDetail(approval,approvals.length);
    if(approvalDialogId===approvalId&&approvalDialogBusy)return;
    approvalDialogId=approvalId;
    const header=document.createElement("header"),heading=document.createElement("div"),title=document.createElement("h2"),subtitle=document.createElement("p"),body=document.createElement("div"),message=document.createElement("p"),footer=document.createElement("footer");
    title.textContent="Требуется разрешение Codex"; subtitle.textContent="Ответ приостановлен до вашего решения."; heading.append(title,subtitle); header.append(heading);
    message.textContent=detailText||"Codex запросил разрешение на действие."; body.className="productivity-dialog-body"; body.append(message);
    const available=Array.isArray(approval.availableDecisions)?approval.availableDecisions:null,choices=[{label:"Разрешить",decision:"accept"},{label:"На сеанс",decision:"acceptForSession"},{label:"Отклонить",decision:"decline"},...((available?.includes("cancel")&&!available.includes("decline"))?[{label:"Отмена",decision:"cancel"}]:[])].filter(choice=>!available||available.includes(choice.decision));
    const buttons=choices.map(choice=>{const button=document.createElement("button");button.type="button";button.textContent=choice.label;button.disabled=approvalDialogBusy;button.onclick=async()=>{if(approvalDialogBusy)return;approvalDialogBusy=true;buttons.forEach(item=>{item.disabled=true;});try{await decideApproval(approval,choice.decision,buttons);}finally{approvalDialogBusy=false;}};footer.append(button);return button;});
    footer.className="codex-approval-actions"; dialog.replaceChildren(header,body,footer); buttons.forEach(button=>{button.disabled=approvalDialogBusy;});
  }
  async function decideApproval(approval,decision,buttons){
    for(const button of buttons)button.disabled=true;
    try{const next=await api?.decideApproval(approval.id,decision);if(next){localError="";render(next);}}
    catch(caught){for(const button of buttons)button.disabled=false;localError=caught?.message||"Не удалось ответить на запрос разрешения.";render(latestState);}
  }
  function transportStateIsOlder(state,reference){
    const nextRevision=Number(state?.stateRevision),referenceRevision=Number(reference?.stateRevision);
    if(Number.isSafeInteger(nextRevision)&&Number.isSafeInteger(referenceRevision))return nextRevision<referenceRevision;
    const next=Date.parse(state?.updatedAt||""),current=Date.parse(reference?.updatedAt||"");
    return Number.isFinite(next)&&Number.isFinite(current)&&next<current;
  }
  function completeChatTransportState(state){
    return Boolean(state&&Object.prototype.hasOwnProperty.call(state,"activeThreadId")&&Array.isArray(state.messages)&&state.modelCatalog&&typeof state.modelCatalog==="object");
  }
  function staleTransportState(state){return transportStateIsOlder(state,latestTransportState);}
  function retainConfirmedConversationTranscript(state){
    if(!state||state.__smartMemoryProjection)return state;
    const threadId=String(state.activeThreadId||""),messages=Array.isArray(state.messages)?state.messages:[];
    if(!threadId){retainedConversationTranscript=null;return state;}
    if(messages.length){retainedConversationTranscript={threadId,messages};return state;}
    if(retainedConversationTranscript?.threadId===threadId&&retainedConversationTranscript.messages.length)return {...state,messages:retainedConversationTranscript.messages,transcriptRetained:true};
    return state;
  }
  function mountNativeSharedComposer(state=latestState||{}){
    const shared=window.SharedChatView;if(!shared)return;
    window.VoiceRecorder?.setOwner?.(input,state.composerMaterialTarget||null);
    chatPanel.classList.add('has-shared-composer');
    const nativeVoice=document.getElementById('codexVoiceRecord');
    if(!activeContextButton.dataset.sharedNativeLibrary){const icon=document.createElementNS('http://www.w3.org/2000/svg','svg');icon.setAttribute('viewBox','0 0 24 24');icon.setAttribute('aria-hidden','true');icon.innerHTML='<path d="M4 4h4v16H4zM11 4h4v16h-4zM18 5l3-1 3 15-3 1z" fill="none" stroke="currentColor" stroke-width="1.7"/>';activeContextButton.replaceChildren(icon,activeContextCount);activeContextButton.dataset.sharedNativeLibrary='true';}
    const managed=managedModeEnabledForState(state);
    shared.mount({root:composer,bounds:chatPanel,form:composer,input,key:'native-codex-composer',kind:ideaArchitectRouteActive()||state.ideaArchitectScope?'idea-architect':managed?'managed-memory':'ordinary',history,
      attach,libraryControl:activeContextButton,closeLibrary:closeActiveContext,voice:nativeVoice,cancel:document.getElementById('codexVoiceCancel'),retry:document.getElementById('codexVoiceRetry'),voiceStatus:document.getElementById('codexVoiceStatus'),send,
      roleLabelKey:ideaArchitectRouteActive()?'codex.role.'+(['FOUNDATION','IDEA','TECHNICAL','PLAN_STANDARD','PLAN_DETAILED'].includes(window.ideaArchitectChatRoute?.target()?.stage||state.ideaArchitectScope?.stage)?(window.ideaArchitectChatRoute?.target()?.stage||state.ideaArchitectScope?.stage):'default'):null,roleLabel:ideaArchitectRouteActive()?({FOUNDATION:'Основание',IDEA:'Идея',TECHNICAL:'Техническая проработка',PLAN_STANDARD:'План',PLAN_DETAILED:'Подробный план'}[window.ideaArchitectChatRoute?.target()?.stage||state.ideaArchitectScope?.stage]||'Проработка идей'):null,
      actions:ideaArchitectRouteActive()?null:!managed&&visibleConversationTarget(state)?.kind==='ordinary'&&ordinaryTransferController?ordinaryTransferActions:managedModeButton,context:[error,pendingQueue,fullAccessConfirm,login,...(managed?[workflowStageCapsule]:[])],materials:document.getElementById('codexComposerMaterials'),footerLeft:chatLeft,footerSettings:normalSettingsGroup,information:[codeStats,usageSummary],
      executionButtons:managed?{continue:managedStart,pause:managedPause,interrupt:managedStop}:undefined,localStop:stop,
      execution:ideaArchitectRouteActive()?window.ideaArchitectChatRoute.execution?.():null,onExecution:action=>{if(ideaArchitectRouteActive())return window.ideaArchitectChatRoute.controlExecution?.(action);}
    });
    managedTaskControls.hidden=true;managedRestart.hidden=true;
  }
  function render(state) {
    if (!state) return;
    // Idea Architect actions return a compact operation result after their
    // document commit. It is not a chat snapshot and must never replace the
    // subscribed transport state (or the visible transcript becomes empty).
    if(!state.__smartMemoryProjection&&!completeChatTransportState(state))return;
    if(!state.__smartMemoryProjection&&staleTransportState(state))return;
    if(!state.__smartMemoryProjection)state=retainConfirmedConversationTranscript(state);
    if(!state.__smartMemoryProjection){latestTransportState=state;if(state.taskTimelineMode&&managedModeEnabledForState(state)){const resultTask=state.smartMemoryTaskConversation?.task||null,target=managedConversationTargetFromCandidates([state.conversationTarget,resultTask,currentWorkflow,managedTaskView],false),taskId=target.taskId||state.smartMemoryTaskConversation?.taskId||state.implementationMemoryTaskId||null;managedTaskView={canProject:true,taskId,runId:target.runId,dialogContextId:target.dialogContextId,title:currentWorkflow?.title?`Умная память · ${currentWorkflow.title}`:"Умная память",messages:state.messages||[],operation:state.operationProjection?.operation||null,activeTurnId:currentWorkflow?.activeTurnId||null,threadIds:managedTaskView?.threadIds||[],materialLibrary:currentWorkflow?.materialLibrary||managedTaskView?.materialLibrary||null};managedTaskViewReady=managedConversationTargetComplete(target);}}
    state=projectManagedTaskState(latestTransportState||state);
    latestState = state;
    bindRouteDraft(state);
    if (state.restoreNotice?.requiresSelection) historyOverlayOpen = true;
    const nextImplementationPackageId=state.implementationContext?`${state.implementationContext.packageId||""}:${state.implementationContext.implementationSessionId||""}`:null;
    if(nextImplementationPackageId!==workflowImplementationPackageId){workflowImplementationPackageId=nextImplementationPackageId;queueMicrotask(()=>refreshWorkflow());}
    if(!managedModeMatchesProject(state)){
      managedModeReady=false;managedTaskViewReady=false;currentWorkflow=null;
      const currentRoot=normalizedProjectRoot(state.currentProjectDirectory);
      if(!managedModeLoading&&currentRoot!==managedModeAutoRefreshFailedRoot)refreshManagedMode();
    }
    status.textContent = sendPreparationInFlight?"подготовка":LABELS[state.phase] || state.phase;
    const hasDefaultTitle=!state.currentThreadTitle || Boolean(state.ordinaryDraftId && !state.implementationContext);
    titleButton.textContent=hasDefaultTitle ? "Новый чат" : state.currentThreadTitle;
    const projectPath = state.currentProjectDirectory || ""; document.title = projectPath ? `${projectPath} — ${DEFAULT_DOCUMENT_TITLE}` : DEFAULT_DOCUMENT_TITLE;
    const localRecoveryWarning=state.localRecovery?.dirty?"Codex уже принял ход, но аварийная локальная копия не записалась. Ход не отправляется повторно; после восстановления диска история будет сверена с Codex.":"",operationAlert=operationAlertForState(state),ordinaryNotification=(localError?.message||localError)||state.error?.userMessage||localRecoveryWarning||state.restoreNotice?.userMessage||state.modelCatalog?.notice||"",notification=ordinaryNotification||operationAlert?.message||"";
    if (!localError && !state.error?.userMessage && (state.restoreNotice?.userMessage||localRecoveryWarning||operationAlert?.message)) nextNotificationTone = "warning";
    const persistentNotification=Boolean(state.restoreNotice?.userMessage||localRecoveryWarning)||(!ordinaryNotification&&Boolean(operationAlert));
    const providerError=!localError&&state.error?.userMessage?state.error:null;
    let providerCaption=window.CanvasCodexErrors?.lookup(providerError)||null;
    if(providerCaption&&window.CanvasI18n?.getState().applied){try{window.CanvasI18n.t(providerCaption.key,providerCaption.args);}catch{providerCaption=null;}}
    showNotification(notification,{persistent:persistentNotification,action:!ordinaryNotification?operationAlert?.action:null,
      identity:state.turnReconciliation?.turnId||state.operationProjection?.operation?.operationId||"",textKey:localError?.key||providerCaption?.key||null,textArgs:localError?.args||providerCaption?.args||{},
      technicalMessage:localError?.technicalMessage||providerError?.technicalMessage||null});
    const visibleMessages=(state.messages||[]).filter(message=>!message.taskStatus&&!message.operationWarning);
    renderSelectors(state); renderManagedMode(state); renderCompactControls(state); renderMessages(visibleMessages, state.commentaryMode || "concise"); renderApprovalOverlay(state.approvals||[]); renderManagedTaskControls(state,state.approvals||[],state.turnReconciliation||null); renderWorkflowStageCapsule(state); renderPendingQueue(state); renderAttachments(state.attachments || []); renderImplementationContext(state.implementationContext || null); renderActiveContext(state.activeCanvasContext || {}); renderHistoryOverlay(state);
    const foundationLocked=Boolean(state.ideaArchitectScope?.locked&&state.ideaArchitectScope?.stage==="FOUNDATION");
    if(stopUiPending&&!state.hasActiveTurn)stopUiPending=false;
    const managedEnabled=managedModeEnabledForState(state),ideaComposer=ideaArchitectRouteActive(),managedComposer=managedEnabled&&state.taskTimelineMode===true,managedRouteRestoring=Boolean(managedComposer&&!managedConversationTargetReady(visibleConversationTarget(state),workflowOverview.newTaskSlot===true)),addressedWorkflow=currentWorkflow,busy = ["connecting","sending","generating"].includes(state.phase), canStop = Boolean(state.hasActiveTurn), stopping=Boolean(state.stopRequested||stopUiPending), queueTurn = ordinaryQueueTurn(state), queueAvailable=ordinaryQueueAvailable(state), ordinaryComposer=Boolean(!managedComposer&&!ideaComposer&&!state.ideaArchitectScope), selectedTaskActive=Boolean(managedComposer&&addressedWorkflow&&["analysis","implementation","step-verification","named-verification","final-verification","waiting-overlap"].includes(addressedWorkflow.phase)), phaseOperationLocked=Boolean(ideaComposer&&state.ideaArchitectOperation),routeRestoring=Boolean(ideaComposer&&!visibleConversationTarget(state)?.ready),busyWithoutTurn=busy&&!queueAvailable&&!ordinaryComposer&&!ideaComposer,selectionRequired=Boolean(state.restoreNotice?.requiresSelection);
    const transition=ideaComposer&&window.IdeaArchitectUI?.currentStage?.()==="TECHNICAL"?window.IdeaArchitectUI?.vm?.transitionProgress:null;
    const transitionLocked=Boolean(transition?.phase==="CHAT"&&transition.technicalWorkspaceId===window.IdeaArchitectUI?.technicalWorkspaceId);
    const compactStatistics=compactUsageStatistics(state.statistics);renderCodeStats(state.codeStats, canStop);renderUsageStatistics(compactStatistics);renderCompactLimitLabel(compactStatistics); input.disabled = selectionRequired||foundationLocked||phaseOperationLocked||transitionLocked||routeRestoring||managedRouteRestoring||busyWithoutTurn||selectedTaskActive; send.disabled = sendPreparationInFlight||selectionRequired||foundationLocked||phaseOperationLocked||transitionLocked||routeRestoring||managedRouteRestoring||busyWithoutTurn||selectedTaskActive; send.hidden = false; attach.disabled = sendPreparationInFlight||selectionRequired||foundationLocked||phaseOperationLocked||transitionLocked||routeRestoring||managedRouteRestoring||selectedTaskActive||(busy&&!queueAvailable&&!ordinaryComposer&&!ideaComposer); attach.hidden = false; stop.disabled = !canStop||stopping; stop.hidden = !canStop; stop.textContent=stopping?"■ Останавливаю…":"■ Остановить";stop.title=stopping?"Ожидание подтверждения остановки от Codex":"Остановить ответ";stop.setAttribute("aria-label",stop.title);
    send.textContent=sendPreparationInFlight?"Подготавливаю…":state.editingQueuedMessage?"Сохранить ✓":queueTurn?"В очередь ↑":canStop?"Дослать ↗":"Отправить ↑"; send.title=sendPreparationInFlight?"Проверяем сообщение и сохраняем проект":state.editingQueuedMessage?"Обновить это сообщение на прежнем месте в очереди":queueTurn?"Добавить отдельное сообщение в очередь":"Отправить сообщение";
    input.placeholder=foundationLocked?"Чат станет доступен после старта Фазы 1":routeRestoring?"Восстанавливаю проработку…":managedRouteRestoring?"Подготавливаю новый чат Умной памяти…":selectedTaskActive?"Выбранная задача выполняется — дождитесь паузы":managedComposer?`Сообщение для задачи: ${addressedWorkflow?.title||(state.implementationContext?"технический пакет":"Новая задача")}`:queueTurn?"Следующее сообщение в очередь…":canStop?"Уточните выполняемый запрос…":"Напишите сообщение Codex…"; login.hidden = state.error?.code !== "authentication_required";
    if(transitionLocked)input.placeholder=transition.canContinue?"Нажмите «Продолжить переход» на полотне":"Технический диалог запускается…";
    const sendKey=sendPreparationInFlight?'codex.sendPreparing':state.editingQueuedMessage?'codex.saveQueued':queueTurn?'codex.enqueue':canStop?'codex.steer':'action.send';send.dataset.i18nSendKey=sendKey;send.dataset.i18nSendKind=sendPreparationInFlight?'pending':state.editingQueuedMessage?'check':'send';
    const sendHelpKey=sendPreparationInFlight?'codex.sendPreparingHelp':state.editingQueuedMessage?'codex.saveQueuedHelp':queueTurn?'codex.enqueueHelp':'codex.sendHelp';
    for(const attribute of ['title','aria-label'])localize(send,sendHelpKey,{attribute});
    for(const attribute of ['title','aria-label'])localize(stop,stopping?'codex.stopWaiting':'codex.stop',{attribute});
    const placeholderKey=transitionLocked?(transition.canContinue?'continueTransition':'transition'):foundationLocked?'foundation':routeRestoring?'restoring':managedRouteRestoring?'memory':selectedTaskActive?'taskActive':managedComposer?'task':queueTurn?'queue':canStop?'followUp':'default';
    localize(input,'codex.placeholder.'+placeholderKey,{attribute:'placeholder',args:()=>({title:addressedWorkflow?.title||localized(state.implementationContext?'codex.technicalPackage':'nav.newTask',state.implementationContext?'технический пакет':'Новая задача')})});
    localize(status,'codex.status',{args:()=>({value:sendPreparationInFlight?localized('codex.preparingStatus','подготовка'):Object.hasOwn(LABELS,state.phase)?localized('codex.phase.'+state.phase,LABELS[state.phase]):state.phase})});
    localize(titleButton,hasDefaultTitle?'codex.newChat':'codex.title',{args:{title:state.currentThreadTitle}});
    mountNativeSharedComposer(state);
  }
  function renderTransientState(state) {
    if(!state)return;
    if(!state.__smartMemoryProjection)state=retainConfirmedConversationTranscript(state);
    if(!state.__smartMemoryProjection)latestTransportState=state;
    const projected=projectManagedTaskState(latestTransportState||state);
    latestState=projected;
    const visibleMessages=(projected.messages||[]).filter(message=>!message.taskStatus&&!message.operationWarning);
    renderMessages(visibleMessages,projected.commentaryMode||"concise");
    renderCodeStats(projected.codeStats,Boolean(projected.hasActiveTurn));
    if(state.__renderTransientStatistics&&projected.statistics){const compactStatistics=compactUsageStatistics(projected.statistics);renderUsageStatistics(compactStatistics);renderCompactLimitLabel(compactStatistics);}
  }
  function scheduleVisualRender(state,{transientOnly=false}={}) {
    if(!state)return;
    if(!state.__smartMemoryProjection){
      if(transportStateIsOlder(state,latestTransportState)||transportStateIsOlder(state,scheduledVisualState))return;
      if(state.composerMaterialTarget)window.VoiceRecorder?.setOwner?.(input,state.composerMaterialTarget);
    }
    scheduledVisualState=state;
    if(!transientOnly)scheduledVisualMode="full";
    else if(scheduledVisualMode==="none")scheduledVisualMode="transient";
    if(visualRenderFrame!==null||visualRenderFallbackTimer!==null)return;
    const flush=()=>{if(visualRenderFrame!==null)cancelAnimationFrame(visualRenderFrame);if(visualRenderFallbackTimer!==null)clearTimeout(visualRenderFallbackTimer);visualRenderFrame=null;visualRenderFallbackTimer=null;const next=scheduledVisualState,mode=scheduledVisualMode;scheduledVisualState=null;scheduledVisualMode="none";if(mode==="transient")renderTransientState(next);else render(next);};
    visualRenderFrame=requestAnimationFrame(flush);
    visualRenderFallbackTimer=setTimeout(flush,48);
  }
  let patchResyncPromise=null;
  function resyncChatAfterPatchGap(){
    if(patchResyncPromise)return patchResyncPromise;
    patchResyncPromise=Promise.resolve(api?.getChatState?.()).then(state=>{if(state)scheduleVisualRender(state);return state;}).catch(()=>null).finally(()=>{patchResyncPromise=null;});
    return patchResyncPromise;
  }
  function applyChatPatch(patch){
    // A full semantic state may already be queued for the next animation frame.
    // Build on that state (or on an earlier queued patch), never on the last
    // rendered state, otherwise a transient patch can resurrect stale fields.
    const pendingTransport=scheduledVisualState&&!scheduledVisualState.__smartMemoryProjection?scheduledVisualState:null;
    const base=pendingTransport&&!transportStateIsOlder(pendingTransport,latestTransportState)?pendingTransport:latestTransportState;
    if(!patch||!base||String(patch.threadId||"")!==String(base.activeThreadId||""))return;
    const current=Number(base.transientRevision)||0,nextRevision=Number(patch.revision)||0;
    if(nextRevision<=current)return;
    if(nextRevision!==current+1){resyncChatAfterPatchGap();return;}
    const messages=(base.messages||[]).map(message=>({...message}));
    for(const update of patch.messages||[]){
      const message=update?.message;if(!message?.id)continue;
      const existing=messages.findIndex(item=>String(item.id)===String(message.id));
      if(existing>=0)messages[existing]={...messages[existing],...message};
      else messages.splice(Math.max(0,Math.min(messages.length,Number(update.index)||0)),0,{...message});
    }
    const next={...base,messages,transientRevision:nextRevision};
    delete next.__renderTransientStatistics;
    if(Object.prototype.hasOwnProperty.call(patch,"codeStats"))next.codeStats=patch.codeStats;
    if(Object.prototype.hasOwnProperty.call(patch,"statistics")){next.statistics=patch.statistics;next.__renderTransientStatistics=true;}
    scheduleVisualRender(next,{transientOnly:true});
  }
  async function approveOutgoingMessage(text, context, attachments=latestState?.attachments||[]) {
    const selectedCapsuleCount=Math.max(0,Number(context?.selectedCapsuleCount ?? context?.selectedCapsuleIds?.length)||0);
    const preflight=await window.desktopAPI.aiSafety.messagePreflight({text,attachments,selectedCapsuleCount,modelId:modelSelect.value,reasoningEffort:reasoningSelect.value});
    const reviewed=await window.ProductivitySuite.reviewMessagePreflight(preflight);if(!reviewed)return false;
    // A clean preflight is already the authorization decision. Only an
    // explicit human override of warnings needs the second approval IPC.
    if(!reviewed.automatic)await window.desktopAPI.aiSafety.approve({approvalId:preflight.approvalId,confirmed:reviewed.confirmed});
    return true;
  }
  function queueOutgoingSafetyReview(text,context,attachments){
    return approveOutgoingMessage(text,context,attachments);
  }
  function hasComposerCanvasContext(context){return Boolean(context?.selectedCapsuleIds?.length||context?.selectedGroupIds?.length||context?.groups?.length);}
  function outgoingCanvasContext(context){return hasComposerCanvasContext(context)?context:null;}
  function clearSentComposer() {
    input.value = ""; replyContext = null; renderReplyContext(); excludedCapsules = new Set();excludedGroups=new Set(); window.clearCanvasCodexSelection?.(); canvasSelection=window.getCanvasCodexSelection?.()||{selectedCapsuleIds:[],nodes:[],connections:[]}; renderCanvasContext();
  }
  async function ideaArchitectDeliveryCommitted(delivery){
    if(!delivery?.clientRequestId||typeof window.ideaArchitectChatRoute?.messageStatus!=="function")return false;
    try{return (await window.ideaArchitectChatRoute.messageStatus({...delivery.target,clientRequestId:delivery.clientRequestId}))?.committed===true;}
    catch(_){return false;}
  }
  async function sendMessage() {
    if(latestState?.ideaArchitectScope?.locked||sendPreparationInFlight)return;
    const text = input.value.trim(), context = selectedContext(), replyTo = replyContext;
    let submittedTarget=visibleConversationTarget(latestState);
    const editingQueue = latestState?.editingQueuedMessage;
    if (editingQueue) {
      if (!text && !(latestState?.attachments || []).length && !hasComposerCanvasContext(context)) return focusComposer();
      const snapshot = {text:input.value, replyTo, context};
      clearSentComposer(); renderAttachments([]);
      requestOutgoingMessageScroll();
      try {
        const next=await api.saveQueuedMessageEdit(editingQueue.id,{text,canvasContext:latestState?.queueOwnerMode==="idea-architect"?null:context,replyTo},visibleConversationTarget(latestState));
        if(next?.queueEditError)throw next.queueEditError;
        localError="";
        if(next)render(next);
      }
      catch (caught) {
        if (!input.value) { input.value=snapshot.text; replyContext=snapshot.replyTo; canvasSelection=snapshot.context; renderReplyContext(); renderCanvasContext(); }
        const presentation=window.CanvasCodexErrors?.lookup(caught);
        localError=presentation?{message:caught.userMessage,...presentation,technicalMessage:caught.technicalMessage}:
          caught?.message||caught?.technicalMessage||composerNotice('queueSaveFailed',"Не удалось сохранить сообщение очереди.");
        render(latestState);
      }
      focusComposer(); return;
    }
    if (!text && !(latestState?.attachments || []).length && !hasComposerCanvasContext(context)) return;
    const outgoingSnapshot={text:input.value,replyTo,context,attachments:(latestState?.attachments||[]).map(item=>({...item}))};
    sendPreparationInFlight=true;send.disabled=true;attach.disabled=true;send.textContent="Подготавливаю…";status.textContent="подготовка";
    const finishPreparation=({dispatched=false}={})=>{if(!sendPreparationInFlight)return;sendPreparationInFlight=false;if(dispatched){send.textContent="Отправлено ✓";status.textContent="отправка";}else if(latestState)render(latestState);};
    let ideaArchitectDelivery=null;
    try {
      if(ideaArchitectRouteActive()){
        const attachments=(latestState?.attachments||[]).map(item=>({...item})),safetyReview=queueOutgoingSafetyReview(text,context,attachments);
        if(!await safetyReview){if(!input.value){input.value=outgoingSnapshot.text;replyContext=outgoingSnapshot.replyTo;canvasSelection=outgoingSnapshot.context;renderReplyContext();renderCanvasContext();}return focusComposer();}
        const conversationTarget=visibleConversationTarget(latestState);
        if(!sameConversationTarget(submittedTarget,conversationTarget))throw new ComposerFailure('conversationChanged',"Открыт другой разговор. Сообщение осталось в поле ввода и не было отправлено.");
        if(!conversationTarget?.ready)throw new ComposerFailure('ideaRestoring',"Проработка идеи ещё восстанавливается. Сообщение осталось в поле ввода.");
        const clientRequestId=globalThis.crypto?.randomUUID?.()||`idea-${Date.now()}-${Math.random().toString(16).slice(2)}`;ideaArchitectDelivery={clientRequestId,target:conversationTarget};
        const operation=window.ideaArchitectChatRoute.send({text,replyTo,clientRequestId});if(!operation||typeof operation.then!=="function")throw new ComposerFailure('ideaChannelUnavailable',"Канал проработки идеи недоступен.");clearSentComposer();renderAttachments([]);requestOutgoingMessageScroll();finishPreparation({dispatched:true});
        const next=await operation;if(!next)return;localError="";if(completeChatTransportState(next))render(next);if(next.phase==="error"&&!await ideaArchitectDeliveryCommitted(ideaArchitectDelivery)&&!input.value){input.value=outgoingSnapshot.text;replyContext=outgoingSnapshot.replyTo;canvasSelection=outgoingSnapshot.context;renderReplyContext();renderCanvasContext();}focusComposer();return;
      }
      if(submittedTarget?.kind==="managed-task"&&!managedConversationTargetReady(submittedTarget,workflowOverview.newTaskSlot===true)){
        localError=composerNotice('managedPreparing',"Подготавливаю новый чат Умной памяти…");render(latestState);
        await refreshManagedMode();
        submittedTarget=visibleConversationTarget(latestState);
        if(!managedConversationTargetReady(submittedTarget,workflowOverview.newTaskSlot===true))throw new ComposerFailure('managedPreparingRetry',"Новый чат Умной памяти ещё создаётся. Сообщение сохранено — повторите отправку после завершения подготовки.","MANAGED_CONVERSATION_TARGET_NOT_READY");
      }
      const attachments=(latestState?.attachments||[]).map(item=>({...item}));
      const persistOperation=Promise.resolve().then(()=>window.persistProjectForChat?.());
      persistOperation?.catch(()=>{});
      const safetyReview=queueOutgoingSafetyReview(text,context,attachments);
      if(!await safetyReview){if(!input.value){input.value=outgoingSnapshot.text;replyContext=outgoingSnapshot.replyTo;canvasSelection=outgoingSnapshot.context;renderReplyContext();renderCanvasContext();}return focusComposer();}
      const conversationTarget=visibleConversationTarget(latestState);
      if(!sameConversationTarget(submittedTarget,conversationTarget))throw new ComposerFailure('conversationChanged',"Открыт другой разговор. Сообщение осталось в поле ввода и не было отправлено.");
      const clientRequestId=globalThis.crypto?.randomUUID?.()||`message-${Date.now()}-${Math.random().toString(16).slice(2)}`,sendAsManaged=managedModeEnabledForState(latestState)&&conversationTarget?.kind==="managed-task"&&latestState?.taskTimelineMode===true;
      const managedPayload={text, canvasContext:outgoingCanvasContext(context), replyTo, conversationTarget, source:sendAsManaged?"managed-composer":"ordinary-composer", taskId:sendAsManaged?(conversationTarget.taskId||null):null, runId:sendAsManaged?(conversationTarget.runId||null):null, threadId:sendAsManaged?(conversationTarget.dialogContextId||null):conversationTarget?.threadId||null, managedSession:null, accountGeneration:managedMode.accountGeneration??null,clientRequestId,messageId:clientRequestId};
      // The operation promise owns save, address recheck and dispatch. Creating
      // it is the local acceptance point, so the composer can clear while a
      // slow durable save remains visibly in the "preparing" state.
      const operation=(async()=>{
        await persistOperation;
        if(sendAsManaged){
          managedPayload.managedSession=await ensureManagedSession();
          const confirmedTarget=visibleConversationTarget(latestState);
          if(!sameConversationTarget(conversationTarget,confirmedTarget))throw new ComposerFailure('managedAddressChangedPreparing',"Выбранная задача изменилась во время подготовки отправки. Сообщение сохранено и не было отправлено.","MANAGED_ADDRESS_CHANGED");
        }
        const unavailable=()=>new ComposerFailure('codexChannelUnavailable',"Канал отправки Codex недоступен.");
        const dispatched=sendAsManaged?api?.sendManagedMessage(managedPayload):api?.sendChatMessage(managedPayload);
        if(!dispatched||typeof dispatched.then!=="function")throw unavailable();
        finishPreparation({dispatched:true});
        try{return await dispatched;}
        catch(caught){
          if(!sendAsManaged||!recoverableManagedSessionError(caught))throw caught;
          localError=composerNotice('managedReconnecting',"Восстанавливаю соединение с выбранной задачей…");render(latestState);
          await refreshManagedMode();
          const refreshed=managedMode.activeTask||null;
          const addressUnchanged=String(refreshed?.id||"")===String(managedPayload.taskId||"")&&String(refreshed?.runId||"")===String(managedPayload.runId||"")&&String(refreshed?.dialogContextId||"")===String(managedPayload.threadId||"");
          if(!addressUnchanged)throw new ComposerFailure('managedAddressChangedRecovering',"Выбранная задача изменилась во время восстановления. Сообщение сохранено и не было отправлено.","MANAGED_ADDRESS_CHANGED");
          managedPayload.managedSession=await ensureManagedSession();
          managedPayload.accountGeneration=managedMode.accountGeneration??null;
          const retried=api?.sendManagedMessage(managedPayload);
          if(!retried||typeof retried.then!=="function")throw unavailable();
          return retried;
        }
      })();
      clearSentComposer();renderAttachments([]);requestOutgoingMessageScroll();focusComposer();const next=await operation;
      if (!next) return; localError = ""; render(next);
      showRestartConfirmation(next.smartMemoryTaskConversation?.restartConfirmation);
      await refreshWorkflow();
      if(next.phase==="error"&&!input.value){input.value=outgoingSnapshot.text;replyContext=outgoingSnapshot.replyTo;canvasSelection=outgoingSnapshot.context;renderReplyContext();renderCanvasContext();}
    } catch (caught) { const committed=await ideaArchitectDeliveryCommitted(ideaArchitectDelivery);if(committed){localError="";const refreshed=await api?.getChatState?.().catch(()=>null);if(refreshed)render(refreshed);}else{if(!input.value){input.value=outgoingSnapshot.text;replyContext=outgoingSnapshot.replyTo;canvasSelection=outgoingSnapshot.context;renderReplyContext();renderCanvasContext();}localError=managedSessionFailureMessage(caught);render(latestState);} }
    finally{finishPreparation();}
    focusComposer();
  }
  panelToggle.addEventListener("click", event => { event.stopPropagation(); layout.open = !layout.open; applyLayout(); saveLayout(); if (layout.open) requestChatScroll("end"); });
  heightMax.addEventListener("click",()=>setHeightMode("maximum"));
  heightRestore.addEventListener("click",()=>setHeightMode("normal"));
  divider.addEventListener("pointerdown", event => {
    if (!layout.open) return;
    resize = {startY:event.clientY,height:layout.height,moved:false};
    divider.classList.add("is-resizing");
    divider.setPointerCapture(event.pointerId);
  });
  divider.addEventListener("pointermove", event => {
    if (!resize) return;
    const nextHeight = clampChatHeight(resize.height + resize.startY - event.clientY);
    if (Math.abs(nextHeight-layout.height) < .5) return;
    resize.moved = true;
    layout.heightMode = "normal";
    layout.normalHeight = nextHeight;
    layout.height = nextHeight;
    applyLayout();
  });
  ["pointerup","pointercancel"].forEach(type => divider.addEventListener(type, () => {
    if (!resize) return;
    resize = null;
    divider.classList.remove("is-resizing");
    saveLayout();
  }));
  inputResizeHandle.addEventListener("pointerdown", event => { if(composer.classList.contains("shared-chat-composer"))return; inputResize = {startY:event.clientY,height:input.offsetHeight}; inputResizeHandle.setPointerCapture(event.pointerId); event.preventDefault(); }); inputResizeHandle.addEventListener("pointermove", event => { if (inputResize) { input.style.height = `${Math.max(MIN_INPUT_HEIGHT, Math.min(inputHeightLimit(), inputResize.height + inputResize.startY - event.clientY))}px`; if(!chatUserDetached)correctChatToEnd(); } }); ["pointerup","pointercancel"].forEach(type => inputResizeHandle.addEventListener(type, () => { inputResize = null; }));
  const openSelect = select => { if (select?.disabled) return; try { select.showPicker?.(); } catch (_) { select.focus(); select.click(); } };
  attachImplementationDocs.onclick=async()=>{const ids=[...selectedImplementationDocumentIds];if(!ids.length)return;let origin;try{origin=captureMaterialOrigin();}catch{return;}attachImplementationDocs.disabled=true;try{const next=await api?.attachImplementationDocuments?.(ids,origin.target);if(!materialOriginCurrent(origin))return;selectedImplementationDocumentIds.clear();localError="";if(next)render(next);closeActiveContext();}catch(caught){if(materialOriginCurrent(origin)){localError=caught?.message||"Не удалось прикрепить выбранные проработки.";activeContextRenderKey="";render(latestState);}}finally{if(materialOriginCurrent(origin)){activeContextRenderKey="";renderActiveContext();}}};
  const openCurrentManagedTaskInCenter=()=>window.desktopAPI?.tasks?.openCenter({mode:"managed",taskId:currentWorkflow?.id||workflowOverview.selectedTaskId||null});
  send.onclick = sendMessage; stop.onclick = async () => { if(stop.disabled)return;const target=visibleConversationTarget(latestState);stopUiPending=true;stop.disabled=true;stop.textContent="■ Останавливаю…";stop.title="Ожидание подтверждения остановки от Codex";stop.setAttribute("aria-label",stop.title);try{if(target?.kind==="managed-task")await runManagedTaskControl("interrupt");else await invoke("stopChatTurn",target);localError="";}catch(caught){stopUiPending=false;localError=caught?.message||"Не удалось остановить ответ Codex.";render(latestState);}}; login.onclick = () => api?.startLogin(); attach.onclick = () => invokeMaterial("chooseAttachments"); compactModel.onclick = () => openSelect(modelSelect); compactReasoning.onclick = () => openSelect(reasoningSelect); compactCommentary.onclick = () => openSelect(commentaryModeSelect); compactAccess.onclick = () => openSelect(accessSelect); compactTask.onclick = openCurrentManagedTaskInCenter; compactMemory.onclick = () => managedModeButton.click(); compactSettings.onclick = () => { chatPanel.classList.toggle("compact-settings-expanded"); renderCompactControls(latestState || {}); limitInputHeight(); }; activeContextButton.onclick=openActiveContext;activeContextClose.onclick=closeActiveContext;activeContextModal.onclick=event=>{if(event.target===activeContextModal)closeActiveContext();};materialInspect.onclick=()=>{materialInspectorOpen=!materialInspectorOpen;materialInspect.textContent=materialInspectorOpen?"Скрыть состав":"Что будет передано";activeContextRenderKey="";renderActiveContext();};activeContextClear.onclick=async()=>{let origin;try{origin=captureMaterialOrigin();}catch{return;}activeContextClear.disabled=true;try{const next=await api?.clearAddedContext(origin.target);if(!materialOriginCurrent(origin))return;if(next){localError="";render(next);}}catch(caught){if(materialOriginCurrent(origin)){localError=caught?.message||"Не удалось очистить добавленный контекст.";activeContextRenderKey="";render(latestState);}}};window.addEventListener("keydown",event=>{if(event.key==="Escape"&&activeContextModalOpen&&!activeContextModal.hidden){event.preventDefault();event.stopImmediatePropagation();closeActiveContext();}},true); titleButton.onclick = focusComposer; const resetNewChatComposer=()=>{input.value="";replyContext=null;renderReplyContext();excludedCapsules=new Set();excludedGroups=new Set();window.clearCanvasCodexSelection?.();canvasSelection=window.getCanvasCodexSelection?.()||{selectedCapsuleIds:[],nodes:[],connections:[]};renderCanvasContext();}; const makeNewChat = async () => { if(ideaArchitectRouteActive())return false;const next=await invoke("newChat");if(next?.phase==="error")return false;resetNewChatComposer();requestChatScroll("end");return true; }; headerNew.onclick = makeNewChat; const openHistory = () => { historyOverlayOpen = true; loadHistoryOverlay({archived:false}); }; headerHistory.onclick = openHistory; historyOverlayClose.onclick = () => { historyOverlayOpen = false; historyLoading = false; render(latestState); };
  headerCompactModel.onclick=()=>openSelect(modelSelect);headerCompactReasoning.onclick=()=>openSelect(reasoningSelect);headerCompactCommentary.onclick=()=>openSelect(commentaryModeSelect);headerCompactAccess.onclick=()=>openSelect(accessSelect);headerCompactTask.onclick=openCurrentManagedTaskInCenter;
  restartConfirm.onclick=()=>resolveRestartConfirmation(true);restartContinue.onclick=()=>resolveRestartConfirmation(false);restartClose.onclick=()=>resolveRestartConfirmation(false);restartDialog.addEventListener("cancel",event=>{event.preventDefault();resolveRestartConfirmation(false);});
  modelSelect.onchange = () => invoke("updateSettings", {modelId:modelSelect.value}); reasoningSelect.onchange = () => invoke("updateSettings", {reasoningEffort:reasoningSelect.value}); commentaryModeSelect.onchange = () => invoke("updateSettings", {commentaryMode:commentaryModeSelect.value}); accessSelect.onchange = async () => { const next=accessSelect.value; if (next === "fullAccess") { const accepted=await requestFullAccessConfirmation(); if(accepted)await invoke("updateSettings", {accessMode:"fullAccess",confirmFullAccess:true}); else if(latestState)render(latestState); } else { if(fullAccessResolve)settleFullAccessConfirmation(false); await invoke("updateSettings", {accessMode:next}); } }; fullAccessAccept.onclick = () => settleFullAccessConfirmation(true); fullAccessCancel.onclick = () => settleFullAccessConfirmation(false);
  async function updateManagedMode(patch) {
    managedModeUpdateEpoch += 1;managedModeUpdatePending += 1;managedModeLoading = true; render(latestState);
    if(patch.enabled===true)managedTaskViewReady=false;
    const operation=managedModeUpdateQueue.then(()=>api.setManagedMode(patch));
    managedModeUpdateQueue=operation.catch(()=>null);
    try { managedMode = await operation;managedModeReady=true;managedModeAutoRefreshFailedRoot="";if(managedMode.enabled)await refreshWorkflow(); localError = ""; }
    catch (caught) { localError = caught?.message || "Не удалось сохранить настройки умной памяти."; }
    finally { managedModeUpdatePending -= 1;managedModeLoading = managedModeUpdatePending > 0; render(latestState); }
  }
  function ordinaryTransferOrigin(){
    const value=latestTransportState||latestState||{},conversationTarget=visibleConversationTarget(value),binding={...(window.desktopAPI?.workspace?.binding?.()||{})};
    if(conversationTarget?.kind!=='ordinary'||!binding.projectId||!value.currentProjectDirectory||!conversationTarget.threadId&&!value.ordinaryDraftId)throw Error('Откройте обычный чат проекта перед передачей.');
    return {binding,conversationTarget,draftId:conversationTarget.threadId?null:value.ordinaryDraftId,title:value.currentThreadTitle||'Материалы чата'};
  }
  function ordinaryTransferCurrent(origin){
    try{const current=ordinaryTransferOrigin();return chatPanel.isConnected&&chatPanel.getClientRects().length>0&&current.binding.projectId===origin.binding.projectId&&current.binding.contextEpoch===origin.binding.contextEpoch&&sameConversationTarget(current.conversationTarget,origin.conversationTarget)&&current.draftId===origin.draftId;}catch{return false;}
  }
  if(window.OrdinaryChatOutgoing&&api?.outgoingWorkspaceReadonly&&api?.ensureOutgoingWorkspace&&api?.openOutgoingWorkspace)ordinaryOutgoingController=window.OrdinaryChatOutgoing.create({api,capture:ordinaryTransferOrigin,isCurrent:ordinaryTransferCurrent,onChange:()=>{activeContextRenderKey="";renderActiveContext();}});
  if(window.OrdinaryChatLibrary&&api?.libraryStateReadonly&&api?.libraryPreviewReadonly&&api?.clearChatLibrary)ordinaryLibraryController=window.OrdinaryChatLibrary.create({host:$("codexLibraryActions"),api,capture:ordinaryTransferOrigin,isCurrent:ordinaryTransferCurrent,onChange:()=>{activeContextRenderKey="";if(activeMaterialTab==="outgoing")ordinaryOutgoingController?.read();renderActiveContext();}});
  function refreshOrdinaryTransferPending(){
    if(!ordinaryTransferController&&!ordinaryAdvisorTransferController)return;if(ordinaryTransferController?.busy||ordinaryAdvisorTransferController?.busy){ordinaryTransferPending.hidden=true;ordinaryTransferPending.open=false;return;}let current,pending;try{current=ordinaryTransferOrigin();const groups=[{controller:ordinaryTransferController,name:'Внедрение',labelKey:'app.implementation'},{controller:ordinaryAdvisorTransferController,name:'Ассистент',labelKey:'app.assistant'}].filter(item=>item.controller).map(item=>({...item,page:item.controller.pending(current.binding.projectId)}));pending={items:groups.flatMap(group=>group.page.items.map(item=>({...item,title:group.name+' · '+item.title,sourceTitle:item.title,destinationKey:group.labelKey,controller:group.controller}))),partial:groups.some(group=>group.page.partial)};}catch(error){ordinaryTransferPending.hidden=true;return;}ordinaryTransferPendingBody.replaceChildren();ordinaryTransferPending.hidden=!pending.items.length&&!pending.partial;if(ordinaryTransferPending.hidden){ordinaryTransferPending.open=false;return;}ordinaryTransferPendingTitle.textContent='Передачи · '+pending.items.length+(pending.partial?'+':'');localize(ordinaryTransferPendingTitle,'chat.transfer.pendingCount',{args:{count:pending.items.length,partial:pending.partial?'+':''}});
    for(const item of pending.items){const row=document.createElement('div'),resume=document.createElement('button'),forget=document.createElement('button');row.className='ordinary-transfer-pending-row';resume.type=forget.type='button';resume.dataset.ordinaryTransferResume=item.key;resume.textContent=item.title;localize(resume,'chat.transfer.pendingTitle',{args:()=>({destination:window.CanvasI18n.t(item.destinationKey),title:item.sourceTitle})});resume.title=item.valid?'Продолжить прежнюю передачу из этого чата':'Сохранённая запись не подтверждена';resume.disabled=!!(ordinaryTransferController?.busy||ordinaryAdvisorTransferController?.busy)||!item.valid;resume.onclick=async()=>{ordinaryTransferPending.open=false;const origin=ordinaryTransferOrigin();try{await item.controller.resume(item.key);}catch(error){if(ordinaryTransferCurrent(origin)){localError=error.message||'Прежняя передача не подтверждена.';render(latestState);}}};forget.textContent='×';forget.title='Убрать только запись из этого списка. Созданные задачи и файлы сохранятся.';forget.setAttribute('aria-label','Убрать запись о передаче');forget.disabled=!!(ordinaryTransferController?.busy||ordinaryAdvisorTransferController?.busy);forget.onclick=()=>{try{item.controller.forget(item.key);}catch(error){localError=error.message;render(latestState);}};localize(resume,item.valid?'chat.transfer.resumeHelp':'chat.transfer.unconfirmed',{attribute:'title'});localize(forget,'chat.transfer.forgetHelp',{attribute:'title'});localize(forget,'chat.transfer.forget',{attribute:'aria-label'});row.append(resume,forget);ordinaryTransferPendingBody.append(row);}
    if(pending.partial){const note=document.createElement('small');note.textContent='Показана часть записей. Остальные доступны в исходных чатах.';localize(note,'chat.transfer.partial');ordinaryTransferPendingBody.append(note);}
  }
  function refreshOrdinaryTransferButton(value){
    refreshOrdinaryTransferPending();const busy=ordinaryTransferController?.busy===true||ordinaryAdvisorTransferController?.busy===true;ordinaryTransferButton.textContent=busy?'Передача…':'Передать во Внедрение';ordinaryTransferButton.disabled=busy||!value?.currentProjectDirectory||Boolean(value.hasActiveTurn||value.turnReconciliation||value.editingQueuedMessage)||!value.activeThreadId&&!value.ordinaryDraftId;ordinaryTransferButton.setAttribute('aria-busy',String(busy));ordinaryAdvisorTransferButton.disabled=ordinaryTransferButton.disabled||!ordinaryAdvisorTransferController;ordinaryAdvisorTransferButton.textContent=ordinaryAdvisorTransferController?.busy?'Передача…':'Передать Ассистенту';ordinaryAdvisorTransferButton.title='Передать отправленную переписку и материалы в обычный разговор Ассистента и поставить поручение в его очередь. Ручная пауза очереди сохраняется; неотправленный текст остаётся здесь.';ordinaryTransferButton.title='Открыть новую задачу Внедрения с отправленной перепиской и материалами. Выполнение запускается отдельно; неотправленный текст остаётся здесь.';
    localize(ordinaryTransferButton,busy?'chat.transfer.busy':'chat.transfer.workflow');localize(ordinaryAdvisorTransferButton,ordinaryAdvisorTransferController?.busy?'chat.transfer.busy':'chat.transfer.advisor');
    localize(ordinaryTransferButton,'chat.transfer.workflowHelp',{attribute:'title'});localize(ordinaryAdvisorTransferButton,'chat.transfer.advisorHelp',{attribute:'title'});localize(ordinaryTransferPendingTitle,'chat.transfer.pendingHelp',{attribute:'title'});
  }
  if(window.OrdinaryChatTransfer&&api?.transferPreviewReadonly&&api?.capturedTransferReadonly&&api?.createTransferBundle&&window.desktopAPI?.projectCenter?.receiveChatTransfer){
    ordinaryTransferController=window.OrdinaryChatTransfer.create({api:window.desktopAPI,storage:localStorage,capture:ordinaryTransferOrigin,isCurrent:ordinaryTransferCurrent,onBusy:()=>refreshOrdinaryTransferButton(latestTransportState||latestState),onPending:()=>refreshOrdinaryTransferPending(),open:async(route,origin)=>{if(!ordinaryTransferCurrent(origin))throw Object.assign(Error('Открыт другой разговор.'),{code:'CHAT_TRANSFER_VIEW_CHANGED'});if(typeof window.openProjectWorkflowWorkspace!=='function')throw Error('Открытие Внедрения пока недоступно.');return window.openProjectWorkflowWorkspace(route,{throwOnFailure:true,source:'ordinary-chat-transfer'});}});
    ordinaryTransferButton.onclick=async()=>{if(ordinaryAdvisorTransferController?.busy)return;let origin;try{origin=ordinaryTransferOrigin();await ordinaryTransferController.run();}catch(error){if(origin&&ordinaryTransferCurrent(origin)&&error.code!=='CHAT_TRANSFER_VIEW_CHANGED'){localError=error.message||'Передача не подтверждена. Повторите действие для проверки прежней команды.';render(latestState);}}};
  }
  if(window.OrdinaryChatTransfer&&api?.receiveAdvisorTransfer){
    ordinaryAdvisorTransferController=window.OrdinaryChatTransfer.create({destination:'advisor',api:window.desktopAPI,storage:localStorage,capture:ordinaryTransferOrigin,isCurrent:ordinaryTransferCurrent,onBusy:()=>refreshOrdinaryTransferButton(latestTransportState||latestState),onPending:()=>refreshOrdinaryTransferPending(),open:async(_route,origin)=>{if(!ordinaryTransferCurrent(origin))throw Object.assign(Error('Открыт другой разговор.'),{code:'CHAT_TRANSFER_VIEW_CHANGED'});if(typeof window.openCanvasAssistant!=='function')throw Error('Открытие Ассистента пока недоступно.');return window.openCanvasAssistant({conversationEpoch:_route.conversationEpoch});}});
    ordinaryAdvisorTransferButton.onclick=async()=>{if(ordinaryTransferController?.busy)return;let origin;try{origin=ordinaryTransferOrigin();await ordinaryAdvisorTransferController.run();}catch(error){if(origin&&ordinaryTransferCurrent(origin)&&error.code!=='CHAT_TRANSFER_VIEW_CHANGED'){localError=error.message||'Приём Ассистентом не подтверждён.';render(latestState);}}};
  }
  managedModeButton.onclick=async()=>{if(!latestState?.currentProjectDirectory){localError="Сначала откройте проект.";return render(latestState);}await window.openProjectWorkflowWorkspace?.();};
  managedModelTemplateSettings.onclick = () => window.desktopAPI?.workflow?.openSettings();
  const makeManagedNewTask=async()=>{try{if(!await makeNewChat())return;managedTaskViewReady=false;render(latestState);await window.desktopAPI?.workflow?.newTask();await refreshManagedMode();requestChatScroll("end");focusComposer();}catch(caught){localError=caught?.message||"Не удалось открыть новую задачу.";render(latestState);}};
  headerNew.onclick=async()=>managedModeEnabledForState(latestState)?makeManagedNewTask():makeNewChat();
  headerHistory.onclick=()=>managedModeEnabledForState(latestState)?window.desktopAPI?.tasks?.openCenter({taskId:workflowOverview.selectedTaskId}):openHistory();
  if(smartNewTask)smartNewTask.onclick=makeManagedNewTask;
  humanCheckContinue.onclick=async()=>{if(!currentWorkflow)return;await window.desktopAPI.workflow.resolveHumanCheck(currentWorkflow.id,"passed");humanCheckComment.value="";await refreshWorkflow();};
  humanCheckSkip.onclick=async()=>{if(!currentWorkflow)return;await window.desktopAPI.workflow.resolveHumanCheck(currentWorkflow.id,"skipped");humanCheckComment.value="";await refreshWorkflow();};
  humanCheckRemark.onclick=()=>{humanCheckDecision.hidden=true;humanCheckCommentPanel.hidden=false;humanCheckComment.focus();};
  humanCheckBack.onclick=()=>{humanCheckCommentPanel.hidden=true;humanCheckDecision.hidden=false;humanCheckRemark.focus();};
  humanCheckSend.onclick=async()=>{const comment=humanCheckComment.value.trim();if(!currentWorkflow||!comment)return humanCheckComment.focus();humanCheckSend.disabled=true;try{await window.desktopAPI.workflow.commentHumanCheck(currentWorkflow.id,comment);humanCheckComment.value="";humanCheckCommentPanel.hidden=true;humanCheckDecision.hidden=false;await refreshWorkflow();}catch(caught){localError=caught?.message||"Не удалось отправить замечание.";render(latestState);}finally{humanCheckSend.disabled=false;}};
  window.addEventListener("keydown",event=>{if(event.key==="Escape"&&!humanCheckOverlay.hidden){event.preventDefault();event.stopImmediatePropagation();}},true);
  projectRulesButton.onclick=()=>window.CanvasUserRules?.open();
  input.onkeydown = event => { if(event.isComposing||event.keyCode===229||event.repeat)return;if(latestState?.ideaArchitectScope?.locked){event.preventDefault();return;} if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); sendMessage(); } }; input.onpaste = event => { if(latestState?.ideaArchitectScope?.locked){event.preventDefault();return;} const image = [...(event.clipboardData?.items || [])].find(item => item.type.startsWith("image/")); if (image) { let origin;try{origin=captureMaterialOrigin();}catch{return;}const reader = new FileReader(); reader.onload = () => {if(materialOriginCurrent(origin))void invokeMaterial('addClipboardImage',[reader.result],origin);}; reader.readAsDataURL(image.getAsFile()); } }; input.ondragover = event => {if(latestState?.ideaArchitectScope?.locked)return;event.preventDefault();}; input.ondrop = event => { event.preventDefault(); if(latestState?.ideaArchitectScope?.locked)return; const paths = [...event.dataTransfer.files].map(file => window.desktopAPI.getFilePath(file)).filter(Boolean); if (paths.length) void invokeMaterial("addAttachments",[paths]); };
  usageSummary.addEventListener("click",event=>{event.stopPropagation();toggleUsagePopover();});
  document.addEventListener("pointerdown",event=>{if(usagePopoverOpen&&!usagePopover.contains(event.target)&&!usageSummary.contains(event.target))closeUsagePopover();},true);
  document.addEventListener("keydown",event=>{if(event.key==="Escape"&&usagePopoverOpen)closeUsagePopover();});
  window.addEventListener("canvas-selection-changed", event => { canvasSelection = event.detail || {selectedCapsuleIds:[],nodes:[],connections:[]}; const available = new Set((canvasSelection.selectedCapsuleIds || []).map(String)),availableGroups=new Set((canvasSelection.groups||[]).map(group=>String(group.id))); excludedCapsules = new Set([...excludedCapsules].filter(id => available.has(id)));excludedGroups=new Set([...excludedGroups].filter(id=>availableGroups.has(id))); renderCanvasContext(); });
  api?.subscribeToChatState?.(scheduleVisualRender);
  api?.subscribeToChatPatch?.(applyChatPatch);
  window.addEventListener("vsc-idea-architect-route-changed",()=>{window.VoiceRecorder?.cancelForInput?.(input);if(latestTransportState||latestState)scheduleVisualRender(latestTransportState||latestState);});
  window.addEventListener("vsc-selected-project-committed",()=>window.VoiceRecorder?.cancelForInput?.(input));
  const initialStateRequest=api?.getChatState?.();
  if(initialStateRequest&&typeof initialStateRequest.then==="function")initialStateRequest.then(render).catch(()=>{});
  const initialChatRestoreRequest=(async()=>{
    const current=await api?.getChatState?.();
    return current?.ideaArchitectScope||current?.implementationContext?current:api?.restoreChat?.();
  })();
  syncModelOnWindowOpen();
  Promise.resolve(initialChatRestoreRequest).then(state => {
    if (state) render(state);
    if (initialChatHydrationPending) { initialChatHydrationPending = false; requestChatScroll("end"); }
  }).catch(()=>{if(initialChatHydrationPending){initialChatHydrationPending=false;requestChatScroll("end");}});
  refreshManagedMode();
  refreshWorkflow();
  const refreshOnForeground=()=>{syncModelOnWindowOpen();if(latestState?.currentProjectDirectory)refreshManagedMode();};
  window.addEventListener("focus",refreshOnForeground); document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="visible")refreshOnForeground();});
  let managedRefreshTimer=null;window.desktopAPI?.workflow?.subscribe?.(()=>{clearTimeout(managedRefreshTimer);managedRefreshTimer=setTimeout(()=>{refreshManagedMode();refreshWorkflow();},80);});
  const chatPanelObserver=new ResizeObserver(limitInputHeight);chatPanelObserver.observe(chatPanel);
  const messageWidthObserver=new ResizeObserver(()=>{if(!messageResize)applyMessageWidths();});messageWidthObserver.observe(history);
  const adaptiveHeaderObserver=new ResizeObserver(scheduleAdaptiveHeader);adaptiveHeaderObserver.observe(controlStrip);adaptiveHeaderObserver.observe(chatHeader);
  const adaptiveHeaderContentObserver=new MutationObserver(scheduleAdaptiveHeader);adaptiveHeaderContentObserver.observe(controlStrip,{childList:true,subtree:true});
  const chatBoundsObserver=new ResizeObserver(syncPanelLayoutBounds);chatBoundsObserver.observe(workspaceBody);if(leftSidebar)chatBoundsObserver.observe(leftSidebar);const rightSidebar=$("inspector");if(rightSidebar)chatBoundsObserver.observe(rightSidebar);
  const chatChromeObserver=new ResizeObserver(()=>{appShell.style.setProperty("--codex-controls-height",`${Math.ceil(chatHeader.scrollHeight)}px`);if(!layout.open)return;const nextHeight=layout.heightMode==="maximum"?maximumChatHeight():clampChatHeight(layout.normalHeight);if(nextHeight!==layout.height){layout.height=nextHeight;workspaceBody.style.setProperty("--codex-height",`${layout.height}px`);appShell.style.setProperty("--codex-height",`${layout.height}px`);}syncHeightControls();limitInputHeight();});chatChromeObserver.observe(chatHeader);chatChromeObserver.observe(composer);
  window.addEventListener("resize",()=>{syncPanelLayoutBounds();applyLayout();positionUsagePopover();});
  window.addEventListener("canvas:side-panels-resized",()=>{syncPanelLayoutBounds();scheduleAdaptiveHeader();});
  window.addEventListener("codex:panel-layout-changed",event=>{placeChatPanel(event.detail?.layout === "left");requestAnimationFrame(()=>{syncPanelLayoutBounds();applyLayout();});});
  const originalCopyMessageText = copyMessageText;
  copyMessageText = async message => { nextNotificationTone = "success"; return originalCopyMessageText(message); };
  leftSidebarElementsTab?.addEventListener("click", () => {
    if (leftSidebarImplementationTab && !leftSidebarImplementationTab.hidden)
      window.dispatchEvent(new CustomEvent("implementation-map:tool-tab-click", {detail: {spaceId: "ideas"}}));
    else setLeftSidebarTab("elements");
  });
  leftSidebarImplementationTab?.addEventListener("click", () => {
    if (!leftSidebarImplementationTab.hidden)
      window.dispatchEvent(new CustomEvent("implementation-map:tool-tab-click", {detail: {spaceId: "implementation"}}));
  });
  leftSidebarCodexTab?.addEventListener("click", () => {
    if (leftSidebarImplementationTab && !leftSidebarImplementationTab.hidden)
      window.dispatchEvent(new CustomEvent("implementation-map:codex-tab-click"));
    else setLeftSidebarTab("codex");
  });
  window.addEventListener("implementation-map:preferences", event => {
    if (event.detail?.projectId !== window.desktopAPI?.workspace?.binding?.()?.projectId) return;
    const tab = event.detail?.visibleLeftTab;
    if (["elements", "implementation", "codex"].includes(tab)) setLeftSidebarTab(tab);
  });
  window.addEventListener("codex:panel-layout-changed", event => {
    if (event.detail?.layout === "left" && !appShell.classList.contains("codex-left-docked")) {
      layout.leftTab = "codex";
      saveLayout();
      applyLayout();
    }
  });
  function codexMarkdown(value) {
    if (window.SafeMarkdown?.render) return window.SafeMarkdown.render(value,{tableWrapperClass:"markdown-table-wrap codex-markdown-table"});
    return `<p>${String(value ?? "").replace(/[&<>\"]/g, character => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"})[character]).replace(/\r?\n/g,"<br>")}</p>`;
  }
  function visibleMessages(messages,commentaryMode) { return messages.map(message => { if (commentaryMode === "none" && (message.commentary || message.activityProgress || message.reasoningSummary)) return null; if (message.activityProgress) { const text = commentaryMode === "detailed" ? message.detailedText : message.conciseText; if (!text) return null; return {...message,text}; } return message; }).filter(Boolean); }
  function messageVisualMetadata(message) { return JSON.stringify([message.role,Boolean(message.stopped),Boolean(message.failed),Boolean(message.commentary),Boolean(message.activityProgress),Boolean(message.progressMessage),message.activityType||null,Boolean(message.reasoningSummary),Boolean(message.streaming),message.createdAt||null,message.attachments||[],message.implementationPackage||null,message.replyTo||null,message.canvasContext||null,message.warnings||[],message.managedTask||null,message.taskId||null,message.taskLabel||null,message.outboxQueueId||null,message.outboxState||null,message.outboxError||null]); }
  function outboxStatusText(message){return message.outboxState==="saving"?"Сохраняется…":message.outboxState==="dispatching"?"Досылается…":message.outboxState==="failed"?"Не отправлено":message.outboxState==="queued"?"В очереди":"";}
  function buildMessageNode(message,key) {
    const item = document.createElement("div"); item.dataset.messageId = String(message.id || ""); item.dataset.codexRenderKey=key; item.className = `codex-message ${message.role}${message.stopped ? " stopped" : ""}${message.failed ? " failed" : ""}${message.commentary ? " commentary" : ""}${message.activityProgress ? " activity-progress" : ""}${message.reasoningSummary ? " reasoning-summary" : ""}${message.outboxQueueId ? " outbox" : ""}${message.outboxState ? ` outbox-${message.outboxState}` : ""}`;
    // Parsing the whole growing Markdown document on every 50 ms streaming
    // patch is quadratic for long answers and can freeze Chromium long enough
    // to look like a lost connection. Keep streaming updates as lightweight
    // pre-wrapped text; format the completed message once.
    const formatted = message.role === "assistant" && !message.streaming && !message.activityProgress && !message.reasoningSummary;
    if (formatted) { item.classList.add("formatted"); const body = document.createElement("div"); body.className = "codex-message-content"; body.innerHTML = codexMarkdown(message.text || (message.streaming ? "…" : "")); item.append(body); item.__codexEnhanceBody=body; } else item.textContent = message.text || (message.streaming ? "…" : "");
    const outcome=window.SharedChatPresentation?.commandOutcomeCaption?.(message);
    if(outcome){
      const caption=document.createElement("span");
      caption.dataset.codexCommandOutcome=outcome.key;
      caption.textContent=item.textContent;
      item.replaceChildren(caption);
      window.CanvasI18n?.bind(caption,outcome.key,{args:outcome.args});
    }
    renderTaskBadge(message,item);addMessageTimestamp(item, message.createdAt);
    if (message.attachments?.length) { const files = document.createElement("div"); files.className = "codex-message-attachments"; message.attachments.forEach(file => files.append(chip(file))); item.append(files); }
    const outboxText=outboxStatusText(message);if(outboxText){const delivery=document.createElement("small");delivery.className="codex-message-delivery-state";delivery.textContent=outboxText;delivery.title=message.outboxError||outboxText;delivery.setAttribute("role","status");item.append(delivery);}
    renderMessageImplementationPackage(message,item);renderMessageReplyReference(message, item); renderMessageContext(message, item); renderManagedTaskLink(message, item); addMessageResizeHandle(item, message.role); addMessageActions(item, message);
    return item;
  }
  function renderMessages(messages, commentaryMode = "concise") {
    if (messageResize) { messageResize.deferredRender = {messages,commentaryMode}; applyMessageWidthStyles(); return; }
    if (chatEndSentinel.parentElement !== history) history.append(chatEndSentinel);
    const previousScrollTop = history.scrollTop, followLatest = !chatUserDetached;
    let previousAnchorKey="",previousAnchorTop=null;
    if(!followLatest){const viewport=history.getBoundingClientRect(),viewportTop=viewport.top+parseFloat(getComputedStyle(history).paddingTop||0),previousAnchor=[...history.children].find(child=>child!==chatEndSentinel&&child.getBoundingClientRect().bottom>viewportTop+.5)||null;previousAnchorKey=previousAnchor?.dataset?.codexRenderKey||"";previousAnchorTop=previousAnchor?.getBoundingClientRect().top;}
    applyMessageWidths();
    const visible=visibleMessages(messages,commentaryMode),desired=[],nextRecords=new Map();
    if(!visible.length){let empty=history.querySelector('[data-codex-render-key="__empty"]');if(!empty){empty=document.createElement("div");empty.className="codex-message system";empty.dataset.codexRenderKey="__empty";}const locked=latestState?.ideaArchitectScope?.locked&&latestState?.ideaArchitectScope?.stage==="FOUNDATION",text=locked?"Фаза 0 · чат откроется после старта\nСоберите основание идеи на полотне и нажмите «Начать разработку идеи».":"Новый чат\nНачните новый разговор с Codex";if(empty.textContent!==text)empty.textContent=text;localize(empty,locked?'codex.emptyFoundation':'codex.empty');desired.push(empty);}
    visible.forEach((message,index)=>{const key=String(message.id||`__anonymous_${index}`),metadata=messageVisualMetadata(message),previous=messageRenderRecords.get(key);let node;if(previous&&previous.text===message.text&&previous.metadata===metadata)node=previous.node;else node=buildMessageNode(message,key);desired.push(node);nextRecords.set(key,{node,text:message.text,metadata,streaming:Boolean(message.streaming)});});
    const streamingCompleted=[...nextRecords].some(([key,record])=>messageRenderRecords.get(key)?.streaming&&!record.streaming);
    let cursor=history.firstElementChild;
    for(const node of desired){if(node===cursor){cursor=cursor.nextElementSibling;continue;}history.insertBefore(node,cursor);}
    const retained=new Set([...desired,chatEndSentinel]);[...history.children].forEach(node=>{if(!retained.has(node))node.remove();});history.append(chatEndSentinel);
    for(const record of nextRecords.values()){if(record.node.__codexEnhanceBody){const body=record.node.__codexEnhanceBody;delete record.node.__codexEnhanceBody;window.ContentViewer?.enhance?.(body,{fitTables:!record.streaming});}}
    messageRenderRecords.clear();for(const [key,record] of nextRecords)messageRenderRecords.set(key,record);
    const nextAnchor=previousAnchorKey?desired.find(node=>node.dataset.codexRenderKey===previousAnchorKey):null;
    if(followLatest){correctChatToEnd();if(streamingCompleted)scheduleChatEndCorrection();}else if(nextAnchor&&Number.isFinite(previousAnchorTop))history.scrollTop+=nextAnchor.getBoundingClientRect().top-previousAnchorTop;else history.scrollTop=Math.min(previousScrollTop,Math.max(0,history.scrollHeight-history.clientHeight));
    chatPreviousScrollTop = history.scrollTop;
    scheduleChatScrollOverlayUpdate();
  }
  window.__codexMarkdown = codexMarkdown;
  window.__codexAttachmentChip = chip;
  window.__codexAddMessageResizeHandle = addMessageResizeHandle;
  window.CodexMessageSizing={register(target){
    if(!target||target===history)return ()=>{};
    messageWidthHistories.add(target);
    const decorate=()=>{for(const item of target.querySelectorAll('.codex-message,.ui-design-message,.autotests-message,.testing-chat-message,.cleanup-message,.logging-message,.content-channel-message,.advisor-message')){
      if(item.matches('.system,.error')||item.classList.contains('testing-chat-message')&&!item.matches('.assistant,.user'))continue;
      const role=item.dataset.messageRole||(item.classList.contains('user')?'user':'assistant');
      item.dataset.sharedMessage=role;for(const body of item.children)if(body.tagName==='DIV'&&!body.matches('.codex-message-width-handle,.codex-message-text-width-guide')&&body.textContent.trim()&&[...body.childNodes].every(node=>node.nodeType===3||node.nodeName==='BR'))body.classList.add('shared-chat-plain-text');
      if(!item.querySelector('.codex-message-width-handle')){
        const textNodes=[...item.childNodes].filter(n=>n.nodeType===3&&n.textContent.trim());
        if(textNodes.length){const readable=document.createElement('span');readable.className='shared-chat-plain-text';item.insertBefore(readable,textNodes[0]);for(const node of textNodes)readable.append(node);}
        addMessageResizeHandle(item,role);
      }
    }applyMessageWidths();};
    const observer=new MutationObserver(decorate);observer.observe(target,{childList:true,subtree:true});
    const size=new ResizeObserver(()=>applyMessageWidths());size.observe(target);decorate();
    return ()=>{observer.disconnect();size.disconnect();if(messageResize?.resizeHistory===target)endMessageResize({type:'pointercancel'});messageWidthHistories.delete(target);};
  }};

  window.__codexRenderMessagesForTest = renderMessages;
  window.__codexScheduleVisualRenderForTest = scheduleVisualRender;
  window.__codexRetainConfirmedConversationTranscriptForTest=retainConfirmedConversationTranscript;
  window.CodexConversationNavigation={
    openOrdinarySettings:async threadId=>{
      const state=await api.getChatState();
      if(state?.activeThreadId!==threadId||state?.ideaArchitectScope||state?.taskTimelineMode===true&&managedModeEnabledForState(state))throw Error('Настройки относятся к другому видимому разговору.');
      render(state);
      const target=visibleConversationTarget();
      if(target.kind!=='ordinary'||target.threadId!==threadId)throw Error('Обычный разговор ещё не готов к открытию настроек.');
      layout.open=true;layout.leftTab='codex';saveLayout();applyLayout();
      chatPanel.classList.add('compact-settings-expanded');renderCompactControls(state);limitInputHeight();
      return {opened:true,threadId,scope:'application-ordinary-defaults'};
    },
    capture:()=>({ordinaryThreadId:(latestTransportState||latestState)?.ordinaryThreadId||null,taskId:managedTaskView?.taskId||currentWorkflow?.id||workflowOverview.selectedTaskId||null,runId:managedTaskView?.runId||currentWorkflow?.runId||null,dialogContextId:managedTaskView?.dialogContextId||currentWorkflow?.dialogContextId||null}),
    restoreSmartMemory:async()=>{await window.openProjectWorkflowWorkspace?.({}, {persist:false,transition:false});return null;},
    activateSmartMemory:async()=>{if(!latestState?.currentProjectDirectory)throw new Error("Сначала откройте проект.");await window.openProjectWorkflowWorkspace?.();return null;}
  };
  history.addEventListener("scroll", handleChatHistoryScroll, {passive:true});
  history.addEventListener("wheel",handleChatWheelIntent,{passive:true});
  history.addEventListener("keydown",handleChatKeyIntent);
  history.addEventListener("pointerdown",handleChatPointerIntent,{passive:true});
  window.addEventListener("pointerup",handleChatPointerEnd,{passive:true});
  window.addEventListener("pointercancel",handleChatPointerEnd,{passive:true});
  window.addEventListener("blur",event=>{if(messageResize)endMessageResize(event);});
  history.addEventListener("touchstart",handleChatTouchStart,{passive:true});
  history.addEventListener("touchmove",handleChatTouchMove,{passive:true});
  history.addEventListener("touchend",()=>{chatTouchStartY=null;},{passive:true});
  chatScrollButton?.addEventListener("click", () => requestChatScroll("end"));
  const chatEndObserver = new IntersectionObserver(entries => {
    const entry = entries.find(value => value.target === chatEndSentinel);
    if (!entry) return;
    chatEndVisible = entry.isIntersecting && entry.intersectionRatio >= .99;
    scheduleChatScrollOverlayUpdate();
  }, {root:history,threshold:[0,.99,1]});
  chatEndObserver.observe(chatEndSentinel);
  scheduleChatScrollOverlayUpdate();
  scheduleAdaptiveHeader();
  mountNativeSharedComposer();limitInputHeight(); applyLayout(); renderCanvasContext();
})();
