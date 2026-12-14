(() => {
  "use strict";

  const api = window.desktopAPI?.implementationMap;
  const locale=window.CanvasImplementationLocale,loc=(element,part,args={},attribute)=>locale?.bind(element,part,args,attribute);
  const classes = window.ImplementationSpaceController;
  const navigationClass = window.ImplementationNavigation?.ImplementationNavigation;
  const projection = window.ImplementationProjectionClient;
  const canvas = window.ImplementationCanvasLayer;
  const host = document.getElementById("implementationCanvasLayer");
  const appShell = document.getElementById("appShell");
  const toolTab = document.getElementById("leftSidebarImplementationTab");
  const ideaTab = document.getElementById("ideaMapView");
  const switchHost = document.getElementById("ideaSpaceSwitch");
  const ideasButton = document.getElementById("ideaSpaceIdeas");
  const implementationButton = document.getElementById("ideaSpaceImplementation");
  const notice = document.getElementById("ideaSpaceNotice");
  const noticeText = document.getElementById("ideaSpaceStatus");
  const retryButton = document.getElementById("ideaSpaceRetry");
  const detailsPanel = document.getElementById("implementationInspectorPanel");
  const detailsTabs = document.getElementById("implementationInspectorTabs");
  const detailsBody = document.getElementById("implementationInspectorBody");
  const leftPanel = document.getElementById("implementationLeftPanel");
  const viewportElement = document.getElementById("viewport");
  const zoomLabel = document.getElementById("zoomLabel");
  const viewportTools = window.ImplementationViewport;
  if (!api?.getState || !classes?.ImplementationSpaceController || !navigationClass ||
    !projection?.loadImplementationProjection || !projection?.projectImplementationView ||
    !canvas?.renderImplementationCanvas || !host || !appShell || !toolTab ||
    !switchHost || !ideasButton || !implementationButton || !detailsPanel || !detailsTabs || !detailsBody) return;

  const currentProjectId = () => window.desktopAPI?.workspace?.binding?.()?.projectId || null;
  const roleNames = Object.freeze({outlineAuthor: "Составитель капсул", outlineReviewer: "Проверяющий состава",
    matcher: "Сверка старой карты", chapterAuthor: "План глав", chapterReviewer: "Проверяющий плана",
    documentAuthor: "Автор документа", technicalAuditor: "Технический аудитор",
    editorialAuditor: "Редакторский аудитор"});
  let authoredState = null;
  let authoredChatView = null;
  const stageNames = {starting:"Подготовка", "snapshot-ready":"Подготовлена копия проекта",
    "outline-review":"Проверка состава", "outline-ready":"Состав подготовлен", "targets-ready":"Выбраны капсулы",
    "chapter-review":"Проверка плана глав", "chapters-ready":"План глав подготовлен",
    "technical-review":"Техническая проверка", "editorial-review":"Редакторская проверка",
    "document-ready":"Документ подготовлен", complete:"Завершено"};
  const roleLabel = role => role === "outline-author" ? roleNames.outlineAuthor : role === "outline-reviewer" ? roleNames.outlineReviewer :
    role === "identity-matcher" ? roleNames.matcher : role.startsWith("capsule-author-") ? "Автор капсулы" :
    role.startsWith("chapter-reviewer-") ? roleNames.chapterReviewer : role.startsWith("technical-auditor-") ? roleNames.technicalAuditor :
    role.startsWith("editorial-auditor-") ? roleNames.editorialAuditor : role;
  const stageLabel = session => [stageNames[session.stage] || "Работа по коду",
    session.progress?.role ? roleLabel(session.progress.role) : "",
    session.progress?.key || "",
    session.progress?.total !== undefined ? `${session.progress.completed||0}/${session.progress.total}` : "",
    session.progress?.attempt ? `Проверка ${session.progress.attempt}` : ""].filter(Boolean).join(" · ");
  const authoredSettingsQueue = new window.AuthoredSettingsQueue(async (projectId, settings, expectedSettingsRevision) => {
    const response = await api.authoredSetSettings(projectId, settings, expectedSettingsRevision);
    if (!response?.ok) throw Object.assign(new Error(response?.error?.code === "CONFLICT" ? "Настройки карты уже изменились. Откройте их заново из Центра." : "Не удалось сохранить настройки карты: " + (response?.error?.code || "INTERNAL")), {code: response?.error?.code || "INTERNAL"});
    return response.value;
  });
  let selectedUpdateIds = new Set();
  let selectedUpdateProjectId = null;
  const available = () => eligibleIdeas();
  const inIdeaMap = () => !appShell.classList.contains("code-map-mode") &&
    ideaTab?.getAttribute("aria-selected") === "true";
  const binding = () => window.desktopAPI?.workspace?.binding?.();
  const sameBinding = (a, b) => Boolean(a && b && a.projectId &&
    Object.keys({...a, ...b}).every(key => a[key] === b[key]));
  let committedBinding = null, restoreContext = null, presentedBinding = null, navigationBinding = null, generation = 0;
  const eligibleIdeas = () => Boolean(sameBinding(committedBinding, binding()) &&
    typeof activeWorkspaceSection !== "undefined" && activeWorkspaceSection === "ideas" &&
    typeof workspaceView !== "undefined" && workspaceView === "ideas" && inIdeaMap() &&
    document.getElementById("workspaceProjectsSurface")?.hidden === true &&
    document.getElementById("workspaceControlCenterSurface")?.hidden === true &&
    !window.WorkspaceModeHost?.activeOwner);
  const currentRestore = context => Boolean(context && context === restoreContext &&
    context.generation === generation && sameBinding(context.binding, binding()) && eligibleIdeas());
  function syncNavigation() {
    const visible = eligibleIdeas();
    if (visible && !sameBinding(navigationBinding, binding())) {
      navigationBinding = {...binding()};
      ideasButton.setAttribute("aria-pressed", "true");
      implementationButton.setAttribute("aria-pressed", "false");
    }
    toolTab.hidden = !visible;
    switchHost.hidden = !visible;
  }
  let disposeNotice=()=>{};
  function showNotice(message = "", retry = false,localeKey=null) {
    if (!notice || !noticeText || !retryButton) return;
    notice.hidden = !message;
    noticeText.textContent = message;
    disposeNotice();disposeNotice=localeKey?loc(noticeText,localeKey)||(()=>{}):()=>{};
    retryButton.hidden = !retry;
  }
  function checkRestore(context) {
    if (currentRestore(context)) return;
    const error = new Error("Native restoration was cancelled."); error.code = "CANCELLED"; throw error;
  }
  function invalidateRestore() {
    const context = restoreContext;
    if (!context) return;
    restoreContext = null; generation += 1;
    navigation.generation += 1;
    if (context.controllerGeneration === controller.generation) controller.abortController?.abort();
    detailsGeneration += 1; viewportSequence += 1; clearTimeout(viewportTimer);
    pan = null; cardDrag = null;
    // Retire only the pending continuation. The mounted technical presentation
    // is retained for UI scope isolation and a subsequent guarded Ideas return.
    // Explicit native space/project navigation owns presentation teardown.
    syncNavigation();
    switchHost.setAttribute("aria-busy", "false");
    showNotice();
    detailsPanel.hidden = true;
    if (leftPanel) leftPanel.hidden = true;
  }
  function retireCodePresentation() {
    const now = binding();
    if (typeof workspaceView === "undefined" || workspaceView !== "code" ||
        typeof activeWorkspaceSection === "undefined" || activeWorkspaceSection !== "code" ||
        !appShell.classList.contains("code-map-mode") || window.WorkspaceModeHost?.activeOwner ||
        document.getElementById("workspaceProjectsSurface")?.hidden !== true ||
        document.getElementById("workspaceControlCenterSurface")?.hidden !== true ||
        !sameBinding(committedBinding, now) || !sameBinding(presentedBinding, now) ||
        controller.projectId !== now.projectId) return;
    // Code's committed layer owns the sidebar now. This native teardown is
    // distinct from cancelling a refresh while preserving retained UI content.
    navigation.close();
  }
  const currentCapsule = (projectId, capsule) => currentProjectId() === projectId &&
    controller.projectId === projectId && controller.graph?.capsules.some(item =>
      item.id === capsule.id && item.documentSha256 === capsule.documentSha256);
  let detailsGeneration = 0;
  function rightGroup(side, name, title, open = false) {
    const group = document.createElement("details"); group.open = open;
    const summary = document.createElement("summary"); summary.textContent = title; group.append(summary);
    if(['summary','progress','overview','structure','evidence'].includes(name))loc(summary,'group.'+name);
    summary.addEventListener("click", event => {
      event.preventDefault();
      group.open = !group.open;
      const projectId = controller.projectId, value = group.open;
      if (!projectId || currentProjectId() !== projectId) return;
      void saveViewPatch(projectId, preferences => {
        const accordions = {[side]: {[name]: value}};
        if (side === "rightUpdate") accordions.rightUpdateTouched =
          [...new Set([...(preferences.accordions?.rightUpdateTouched || []), name])];
        return {accordions};
      }).catch(failed);
    });
    return group;
  }
  function detailGroup(name, title, rows, open = false) {
    if (!rows.some(([, value]) => Boolean(value))) return null;
    const group = rightGroup("rightDetails", name, title, open);
    for (const [index,[label, value]] of rows.entries()) {
      if (!value) continue;
      const heading = document.createElement("strong"); heading.textContent = label;
      loc(heading,'detail.'+name+'.'+index);
      const body = document.createElement("p"); body.textContent = value;
      group.append(heading, body);
    }
    return group;
  }
  const outcomeLabels = Object.freeze({created: "Создано", updated: "Обновлено", removed: "Удалено",
    unchanged: "Без изменений", attention: "Требует внимания"});
  const statusLabels = Object.freeze({CURRENT: "Проверена", CURRENT_WITH_ATTENTION: "Требует внимания",
    MISSING_CHECKED_NOT_FULLY_VERIFIED: "Недостающее проверено, полная актуальность не подтверждена",
    NOT_CONFIRMED: "Актуальность не подтверждена"});
  const matchesCurrentMap = (candidate, graph) => Boolean(candidate) && graph?.lifecycle === "ready" &&
    candidate?.implementationSemanticRevision === graph.semanticRevision &&
    candidate?.implementationDigest === graph.implementationDigest;
  const effectiveMapResult = (state, graph) => {
    const retained = state?.lastSuccessfulResult?.result;
    const candidate = matchesCurrentMap(retained, graph) ? retained :
      matchesCurrentMap(state?.certificate, graph) ? state.certificate : null;
    const status = state?.effectiveMapStatus?.status;
    return status ? {...(candidate || {}), status} : null;
  };
  async function navigateToCapsule(projectId, capsuleId, graph) {
    if (currentProjectId() !== projectId || controller.projectId !== projectId ||
      !graph.capsules.some(item => item.id === capsuleId)) return;
    await controller.project({revealCapsuleId: capsuleId});
    await controller.select(capsuleId);
    const capsule = graph.capsules.find(item => item.id === capsuleId);
    if (capsule && viewportTools?.centerImplementationCapsule && viewportElement && technicalActive()) {
      changeTechnicalViewport(viewportTools.centerImplementationCapsule(capsule,
        controller.state.viewport.implementation, {
          screen: {width: viewportElement.clientWidth, height: viewportElement.clientHeight},
          card: {width: 336, height: 52},
          safeInset: technicalSafeInset()
        }));
    }
    await controller.setRightTab("details");
    void showSelection(projectId, capsuleId, graph);
  }
  function showSearch(projectId, graph) {
    const search = controller.search || {query: "", states: [], domainIds: []};
    const view = controller.projectView(graph, {...search, markers: controller.markers});
    const query = search.query.trim();
    const matches = query ? view.capsules.filter(item => !item.searchDimmed) : view.capsules;
    const info = document.createElement("p");
    info.textContent = query ? `Найдено капсул: ${view.matchCount}` :
      search.states.length || search.domainIds.length ? `Показано капсул: ${matches.length}` :
        "Введите запрос или выберите фильтр.";
    loc(info,query?'found':search.states.length||search.domainIds.length?'shown':'searchHint',{count:query?view.matchCount:matches.length});
    detailsBody.append(info);
    if (!matches.length) {
      const empty = document.createElement("p"); empty.textContent = "Ничего не найдено.";
      loc(empty,'notFound');
      detailsBody.append(empty);
      if (query || search.states.length || search.domainIds.length) {
        const reset = document.createElement("button"); reset.type = "button";
        reset.textContent = "Сбросить фильтры";
        loc(reset,'resetFilters');
        reset.addEventListener("click", () => {
          void saveViewPatch(projectId, {implementationSearch: {query: "", states: [], domainIds: []}}).then(async prefs => {
            if (!prefs || controller.projectId !== projectId) return;
            controller.search = prefs.implementationSearch;
            await controller.project(); renderLeftPanel();
            if (prefs.rightTab?.implementation === "search")
              void showSelection(projectId, prefs.selectedCapsule?.implementation || null, controller.graph);
          }).catch(failed);
        });
        detailsBody.append(reset);
      }
      return;
    }
    const byId = new Map(graph.groups.map(group => [group.id, group]));
    let ungrouped = "im-search-ungrouped";
    for (let suffix = 1; byId.has(ungrouped); suffix += 1) ungrouped = `im-search-ungrouped:${suffix}`;
    const roots = new Map();
    const rootIds = id => {
      if (roots.has(id)) return roots.get(id);
      const parents = byId.get(id)?.parentGroupIds || [];
      const result = parents.length ? [...new Set(parents.flatMap(rootIds))].sort() : [id];
      roots.set(id, result); return result;
    };
    const buckets = new Map();
    for (const capsule of matches) {
      const id = [...new Set(capsule.groupIds.flatMap(rootIds))].sort()[0] || ungrouped;
      if (!buckets.has(id)) buckets.set(id, []);
      buckets.get(id).push(capsule);
    }
    const expanded = new Set(controller.state?.viewPreferences?.accordions?.rightSearchExpandedDomainIds || []);
    for (const [id, capsules] of [...buckets].sort(([a], [b]) =>
      (byId.get(a)?.title || "Без области").localeCompare(byId.get(b)?.title || "Без области", "ru-RU") || a.localeCompare(b))) {
      const group = document.createElement("details"); group.open = expanded.has(id);
      const summary = document.createElement("summary");
      summary.textContent = `${byId.get(id)?.title || "Без области"} · ${capsules.length}`;
      loc(summary,'groupCount',()=>({title:byId.get(id)?.title||(locale?.active()?locale.t('ungrouped'):'Без области'),count:capsules.length}));
      group.append(summary); detailsBody.append(group);
      let shown = 0;
      const more = document.createElement("button"); more.type = "button"; more.textContent = "Показать ещё";
      loc(more,'more');
      const addRows = () => {
        more.remove();
        for (const capsule of capsules.slice(shown, shown + 50)) {
          const button = document.createElement("button"); button.type = "button";
          button.className = "implementation-inspector-result"; button.textContent = capsule.title;
          button.addEventListener("click", () => { void navigateToCapsule(projectId, capsule.id, graph).catch(failed); });
          group.append(button);
        }
        shown = Math.min(capsules.length, shown + 50);
        if (shown < capsules.length) group.append(more);
      };
      more.addEventListener("click", addRows);
      summary.addEventListener("click", event => {
        event.preventDefault(); group.open = !group.open;
        if (group.open && !shown) addRows();
        void saveViewPatch(projectId, preferences => {
          const ids = new Set(preferences.accordions?.rightSearchExpandedDomainIds || []);
          if (group.open) ids.add(id); else ids.delete(id);
          return {accordions: {rightSearchExpandedDomainIds: [...ids].sort()}};
        }).catch(failed);
      });
      if (group.open) addRows();
    }
  }
  function showUpdate(projectId, state, graph, token) {
    const authored = authoredState?.session;
    if (authored) {
      const summary = rightGroup("rightUpdate", "summary", "Итог",
        state.viewPreferences?.accordions?.rightUpdate?.summary ?? true);
      const status = document.createElement("p");
      status.textContent = authored.status === "SUCCEEDED"
        ? state.effectiveMapStatus?.status === "NOT_CONFIRMED" ? "Актуальность не подтверждена" :
          authored.command === "selected-update" ? "Выбранные капсулы обновлены" :
            authored.command === "add-missing" ? "Недостающее проверено" : "Карта обновлена" :
        authored.status === "RUNNING" ? "Выполняется" :
        authored.status === "WAITING" ? authored.error === "usage_limit_exceeded"
          ? "Ожидает доступного аккаунта Codex" : "Ожидает подключения Codex" :
        authored.status === "PAUSED" ? "На паузе" :
        authored.status === "STOPPED" ? "Остановлено" :
        authored.status === "RECOVERY_REQUIRED" ? "Требуется восстановление" :
        authored.status === "FAILED" ? `Ошибка: ${authored.error || "INTERNAL"}` : "Состояние неизвестно";
      loc(status,'literal',()=>({value:window.ImplementationMapPresentation.summary(authored,state,(key,args)=>locale.t(key,args))}));
      summary.append(status);
      if (["RUNNING", "WAITING", "PAUSED", "STOPPED"].includes(authored.status)) {
        const stage = document.createElement("p");
        stage.textContent = `Этап: ${stageLabel(authored)}`;
        loc(stage,'stageLine',()=>({stage:window.ImplementationMapPresentation.stage(authored,(key,args)=>locale.t(key,args))}));
        summary.append(stage);
      }
      const receipt = authored.result?.receipt;
      if (receipt) {
        const counts = document.createElement("p");
        counts.textContent = `Создано: ${receipt.created || 0} · Обновлено: ${receipt.updated || 0} · ` +
          `Без изменений: ${receipt.unchanged || 0} · Удалено: ${receipt.removed || 0}`;
        loc(counts,'countReceipt',{created:receipt.created||0,updated:receipt.updated||0,unchanged:receipt.unchanged||0,removed:receipt.removed||0});
        summary.append(counts);
      }
      detailsBody.append(summary);
      const threadEntries = Object.entries(authored.threadIds || authored.result?.threadIds || {});
      if (threadEntries.length && api.authoredConversation) {
        const chats = document.createElement("details"), heading = document.createElement("summary");
        heading.textContent = "Чаты участников"; chats.append(heading);
        loc(heading,'chats');
        const selected = authoredChatView?.projectId === projectId && authoredChatView.sessionId === authored.sessionId ? authoredChatView : null;
        chats.open = Boolean(selected);
        const select = document.createElement("select"); select.setAttribute("aria-label","Чат участника создания капсул");
        loc(select,'chatAccessible',{},'aria-label');
        for (const [role, id] of threadEntries) select.append(new Option(`${roleLabel(role)}${role.includes("-author-") || role.includes("-auditor-") || role.includes("-reviewer-") ? ` · ${role.split("-").slice(2).join("-")}` : ""}`, id));
        if (selected && threadEntries.some(([,id])=>id===selected.threadId)) select.value = selected.threadId;
        if(locale?.active())for(const [index,[role]]of threadEntries.entries())loc(select.options[index],'literal',()=>({value:window.ImplementationMapPresentation.role(role,(key,args)=>locale.t(key,args))+(role.includes('-author-')||role.includes('-auditor-')||role.includes('-reviewer-')?' · '+role.split('-').slice(2).join('-'):'')}));
        const button = document.createElement("button"); button.type = "button"; button.textContent = "Открыть / обновить";
        loc(button,'openRefresh');
        const body = document.createElement("div"); body.className = "implementation-role-chat";
        let disposeBody=()=>{};
        const render = view => {
          disposeBody();disposeBody=()=>{};
          body.replaceChildren();
          if (view?.truncated) { const notice = document.createElement("p"); notice.textContent="Показаны последние сообщения; длинные тексты сокращены.";loc(notice,'chatTruncated');body.append(notice); }
          for (const message of view?.messages || []) {
            const row = document.createElement("p"), label = document.createElement("strong"), text = document.createElement("span");
            label.textContent = message.role === "user" ? "Задание: " : "Ответ: "; text.textContent = message.text;
            loc(label,message.role==='user'?'chatTask':'chatResponse');
            row.append(label,text); body.append(row);
          }
          if (!body.childNodes.length) {body.textContent="Нажмите «Открыть / обновить», чтобы прочитать чат.";disposeBody=loc(body,'chatHint')||(()=>{});}
        };
        render(selected);
        button.addEventListener("click",()=>{const threadId=select.value;button.disabled=true;
          void api.authoredConversation({projectId,sessionId:authored.sessionId,threadId}).then(response=>{
            if (token!==detailsGeneration||currentProjectId()!==projectId||authoredState?.session?.sessionId!==authored.sessionId)return;
            if (!response?.ok) throw new Error(response?.error?.code || "Чат пока недоступен.");
            authoredChatView={projectId,...response.value};render(authoredChatView);
          }).catch(error=>{if(token===detailsGeneration){disposeBody();disposeBody=()=>{};body.textContent=error.message;}}).finally(()=>{button.disabled=false;});
        });
        select.addEventListener("change",()=>{body.textContent="Нажмите «Открыть / обновить», чтобы прочитать выбранный чат.";disposeBody=loc(body,'chatSelectedHint')||(()=>{});});
        chats.append(select,button,body);detailsBody.append(chats);
      }
      return;
    }
    const attempt = state.activeSession || state.lastAttempt;
    const result = [attempt?.result, state.lastSuccessfulResult?.result]
      .find(candidate => matchesCurrentMap(candidate, graph)) || null;
    const effective = effectiveMapResult(state, graph);
    const status = document.createElement("p");
    status.textContent = attempt?.runStatus === "RUNNING" ? "Выполняется" :
      attempt?.runStatus === "RECOVERY_REQUIRED" ? "Восстановление" :
        attempt?.runStatus === "CANCELLED" ? "Отменено" :
          attempt?.error ? "Последняя попытка завершилась ошибкой" :
            effective ? `${statusLabels[effective.status] || "Актуальность не подтверждена"} · ${new Date(effective.checkedAt).toLocaleString("ru-RU")}` :
              state.lifecycle === "absent" ? "Не обновлялась" : "Актуальность не подтверждена";
    const legacyStatus=()=>window.ImplementationMapPresentation.legacySummary({attempt,effective,state},(key,args)=>locale.t(key,args),value=>new Date(value).toLocaleString(window.CanvasI18n.getState().applied.locale));
    loc(status,'literal',()=>({value:legacyStatus()}));
    const updatePreferences = state.viewPreferences?.accordions?.rightUpdate || {};
    if (state.activeSession) {
      const progressGroup = rightGroup("rightUpdate", "progress", "Ход выполнения", updatePreferences.progress ?? true);
      const progress = document.createElement("p");
      const completed = state.activeSession.progress?.completed;
      const total = state.activeSession.progress?.total;
      progress.textContent = Number.isSafeInteger(completed) && Number.isSafeInteger(total)
        ? `${state.activeSession.progress.label || "Выполняется"} · ${completed}/${total}` : status.textContent;
      loc(progress,'literal',()=>({value:Number.isSafeInteger(completed)&&Number.isSafeInteger(total)?`${state.activeSession.progress.label||locale.t('running')} · ${completed}/${total}`:legacyStatus()}));
      progressGroup.append(progress); detailsBody.append(progressGroup);
    }
    const summary = rightGroup("rightUpdate", "summary", "Итог", updatePreferences.summary ?? true);
    summary.append(status);
    if (attempt?.error && effective?.status) {
      const mapStatus = document.createElement("p");
      mapStatus.textContent = `Карта: ${statusLabels[effective.status] || statusLabels.NOT_CONFIRMED}`;
      loc(mapStatus,'mapStatus',()=>({status:locale.t('status.'+(Object.hasOwn(statusLabels,effective.status)?effective.status:'NOT_CONFIRMED'))}));
      summary.append(mapStatus);
    }
    if (result) {
      const counts = document.createElement("p");
      counts.textContent = Object.entries(outcomeLabels).map(([kind, label]) =>
        `${label}: ${result.counts?.[kind] || 0}`).join(" · ");
      loc(counts,'literal',()=>({value:Object.keys(outcomeLabels).map(kind=>locale.t('outcome.'+kind)+': '+(result.counts?.[kind]||0)).join(' · ')}));
      summary.append(counts);
    }
    detailsBody.append(summary);
    if (!result) return;
    const sessionId = attempt?.result === result ? attempt.sessionId : state.lastSuccessfulResult?.sessionId;
    if (!sessionId) return;
    for (const [kind, label] of Object.entries(outcomeLabels)) {
      const count = result.counts?.[kind] || 0;
      if (!count) continue;
      const touched = state.viewPreferences?.accordions?.rightUpdateTouched || [];
      const open = kind === "attention" && !touched.includes(kind) ? true : updatePreferences[kind] ?? false;
      const group = rightGroup("rightUpdate", kind, `${label} · ${count}`, open);
      loc(group.querySelector?.('summary'),'groupCount',()=>({title:locale.t('outcome.'+kind),count}));
      detailsBody.append(group);
      let cursor = null, loaded = 0, loading = false, rows = [];
      const more = document.createElement("button"); more.type = "button"; more.textContent = "Показать ещё";
      loc(more,'more');
      const load = async () => {
        if (loading || token !== detailsGeneration || currentProjectId() !== projectId) return;
        loading = true; more.disabled = true;
        let restart = false;
        try {
          const response = await api.listOutcomes({projectId, sessionId, kind, cursor, limit: 50});
          if (token !== detailsGeneration || currentProjectId() !== projectId || !group.isConnected) return;
          if (!response?.ok && response?.error?.code === "INVALID_REQUEST" && cursor !== null) {
            for (const row of rows) row.remove();
            rows = []; loaded = 0; cursor = null; restart = true;
            return;
          }
          if (!response?.ok || response.value?.sessionId !== sessionId ||
            response.value.outcomeSetDigest !== result.outcomeSetDigest ||
            response.value.kind !== kind || !Array.isArray(response.value.items) ||
            response.value.items.length > 50 ||
            response.value.items.some(item => item.kind !== kind)) throw new Error("Invalid result page.");
          for (const item of response.value.items) {
            const capsule = graph.capsules.find(value => value.id === item.capsuleId);
            const row = document.createElement(capsule ? "button" : "p");
            row.textContent = capsule ? `${capsule.title} · ${item.grounds}` : item.grounds;
            if (capsule) { row.type = "button"; row.className = "implementation-inspector-result";
              row.addEventListener("click", () => { void navigateToCapsule(projectId, capsule.id, graph).catch(failed); }); }
            group.append(row); rows.push(row);
          }
          loaded += response.value.items.length;
          cursor = response.value.nextCursor;
          if (loaded > count || cursor && (!response.value.items.length || typeof cursor !== "string") ||
            !cursor && loaded !== count) throw new Error("Invalid result page.");
          if (cursor) group.append(more);
          else more.remove();
        } catch {
          if (token === detailsGeneration && group.isConnected) {
            const error = document.createElement("p"); error.textContent = "Не удалось загрузить результат.";
            loc(error,'resultFailed');
            group.append(error);
          }
        } finally {
          loading = false; more.disabled = false;
          if (restart) void load();
        }
      };
      group.addEventListener("toggle", () => { if (group.open && !loaded) void load(); });
      more.addEventListener("click", () => { more.remove(); void load(); });
    }
  }
  async function showSelection(projectId, capsuleId, graph) {
    const token = ++detailsGeneration;
    const context = restoreContext;
    if (!currentRestore(restoreContext) || currentProjectId() !== projectId || controller.projectId !== projectId) return;
    detailsPanel.hidden = false;
    detailsBody.replaceChildren();
    const tab = controller.state?.viewPreferences.rightTab?.implementation || "details";
    window.MapSidebarPanels?.syncImplementationSearch(tab);
    for (const button of detailsTabs.querySelectorAll("[data-implementation-tab]"))
      button.setAttribute("aria-selected", String(button.dataset.implementationTab === tab));
    if (tab === "search") { showSearch(projectId, graph); return; }
    if (tab === "update") { showUpdate(projectId, controller.state, graph, token); return; }
    const capsule = graph.capsules.find(item => item.id === capsuleId);
    if (!capsule) {
      detailsBody.textContent = graph.capsules.length
        ? "Выберите капсулу на полотне."
        : controller.state?.lifecycle === "absent"
          ? "Реализация ещё не обновлялась."
          : "На полотне пока нет капсул.";
      const empty=document.createElement('span');empty.textContent=detailsBody.textContent;detailsBody.replaceChildren(empty);
      loc(empty,graph.capsules.length?'selectCapsule':controller.state?.lifecycle==='absent'?'detailsAbsent':'detailsEmpty');
      return;
    }
    const heading = document.createElement("h2"); heading.textContent = capsule.title;
    const ownership = document.createElement("p"); ownership.textContent = "Описание по коду · только чтение";
    loc(ownership,'ownership');
    const read = document.createElement("button"); read.type = "button";
    read.className = "implementation-inspector-read"; read.textContent = "Читать TECHNICAL.md";
    loc(read,'readTechnical');
    read.dataset.helpId='realization.document';
    read.addEventListener("click", () => {
      if (currentCapsule(projectId, capsule))
        window.openCapsuleReader?.(capsule.id, "technical", {systemNode: capsule, projectId});
    });
    const target = document.createElement("button"); target.type = "button";
    target.dataset.helpId='realization.include';
    target.textContent = selectedUpdateIds.has(capsule.id) ? "Убрать из обновления" : "Включить в обновление";
    loc(target,selectedUpdateIds.has(capsule.id)?'exclude':'include');
    target.setAttribute("aria-pressed", String(selectedUpdateIds.has(capsule.id)));
    target.addEventListener("click", () => {
      if (selectedUpdateIds.has(capsule.id)) selectedUpdateIds.delete(capsule.id);
      else selectedUpdateIds.add(capsule.id);
      target.textContent = selectedUpdateIds.has(capsule.id) ? "Убрать из обновления" : "Включить в обновление";
      loc(target,selectedUpdateIds.has(capsule.id)?'exclude':'include');
      target.setAttribute("aria-pressed", String(selectedUpdateIds.has(capsule.id)));
      updateSelectedControls();
    });
    detailsBody.replaceChildren(heading, ownership, read, target);
    try {
      const result = await window.desktopAPI.capsuleDocuments.read(capsule.id, "technical");
      if (!currentRestore(context) || token !== detailsGeneration || !currentCapsule(projectId, capsule) ||
        controller.state?.viewPreferences.selectedCapsule?.implementation !== capsuleId) return;
      if (result.sha256 !== capsule.documentSha256) {
        const status = document.createElement("p"); status.textContent = "Документ изменился. Откройте карту снова.";
        loc(status,'documentChanged');
        detailsBody.append(status); return;
      }
      const rendered = document.createElement("div");
      rendered.innerHTML = window.SafeMarkdown?.render(result.content || "") || "";
      const sections = new Map();
      for (const section of rendered.querySelectorAll("h2")) {
        const parts = [];
        for (let node = section.nextElementSibling; node && node.tagName !== "H2"; node = node.nextElementSibling)
          parts.push(node.textContent.trim());
        sections.set(section.textContent.trim(), parts.filter(Boolean).join("\n"));
      }
      const detailsPreferences = controller.state.viewPreferences.accordions?.rightDetails || {};
      for (const group of [
        detailGroup("overview", "Обзор", [["Назначение", sections.get("Назначение")], ["Поведение", sections.get("Поведение")]], detailsPreferences.overview ?? true),
        detailGroup("structure", "Структура и связи", [["Границы", sections.get("Границы")], ["Состав", sections.get("Состав")], ["Связи", sections.get("Связи")]], detailsPreferences.structure ?? false),
        detailGroup("evidence", "Основания в коде", [["Основания", sections.get("Основания в коде")]], detailsPreferences.evidence ?? false)
      ]) if (group) detailsBody.append(group);
    } catch {
      if (currentRestore(context) && token === detailsGeneration && currentCapsule(projectId, capsule)) {
        const status = document.createElement("p"); status.textContent = "Не удалось прочитать подробности.";
        loc(status,'detailsFailed');
        detailsBody.append(status);
      }
    }
  }
  function showCapsuleOutline(projectId,capsule,article){
    if(!currentCapsule(projectId,capsule)||!article?.isConnected)return;
    article.classList.add('expanded');article.querySelector('.implementation-canvas-expand')?.setAttribute('aria-expanded','true');article.querySelector('.implementation-canvas-outline')?.remove();
    return openOutline(projectId,capsule,article);
  }
  async function openOutline(projectId, capsule, article) {
    if (!currentCapsule(projectId, capsule) || !article?.isConnected) return;
    const panel = document.createElement("section");
    panel.className = "implementation-canvas-outline";
    panel.setAttribute("aria-label", `Оглавление: ${capsule.title}`);
    loc(panel,'outlineAccessible',{title:capsule.title},'aria-label');
    panel.textContent = "Загрузка оглавления…";
    let disposePanel=loc(panel,'outlineLoading')||(()=>{});
    article.append(panel);
    const stillOpen = () => currentCapsule(projectId, capsule) && panel.isConnected &&
      article.classList.contains("expanded");
    try {
      const result = await window.desktopAPI.capsuleDocuments.read(capsule.id, "technical");
      if (!stillOpen()) return;
      if (result.sha256 !== capsule.documentSha256) {
        panel.textContent = "Документ обновился. Откройте карту снова.";
        disposePanel=loc(panel,'documentUpdated')||(()=>{});
        return;
      }
      if (!window.SafeMarkdown?.render || typeof window.buildCapsuleDocumentOutline !== "function")
        throw new Error("Оглавление недоступно.");
      const rendered = document.createElement("div");
      rendered.innerHTML = window.SafeMarkdown.render(result.content || "");
      const outline = window.buildCapsuleDocumentOutline(rendered, capsule.id, "technical");
      const headings = [...outline.querySelectorAll("h1,h2,h3,h4")];
      if (!headings.length) {
        panel.textContent = "Оглавление недоступно. Полный документ можно открыть кнопкой «Читать».";
        disposePanel=loc(panel,'outlineUnavailable')||(()=>{});
        return;
      }
      const search = document.createElement("input");
      search.type = "search"; search.placeholder = "Найти заголовок";
      search.setAttribute("aria-label", "Поиск по заголовкам");
      loc(search,'headingSearch',{},'placeholder');loc(search,'headingSearchAccessible',{},'aria-label');
      search.addEventListener("input", () => {
        const query = search.value.trim().toLocaleLowerCase("ru-RU");
        for (const heading of headings) heading.hidden = Boolean(query) &&
          !heading.textContent.toLocaleLowerCase("ru-RU").includes(query);
      });
      const openSection = event => {
        const link = event.target.closest("[data-capsule-section-key]");
        if (!link || !stillOpen()) return;
        window.openCapsuleReader?.(capsule.id, "technical", {systemNode: capsule, projectId,
          sectionKey: link.dataset.capsuleSectionKey});
      };
      outline.addEventListener("click", openSection);
      outline.addEventListener("keydown", event => {
        if (event.key !== "Enter" && event.key !== " ") return;
        if (!event.target.closest("[data-capsule-section-key]")) return;
        event.preventDefault();
        openSection(event);
      });
      disposePanel();panel.replaceChildren(search, outline);
    } catch {
      if (stillOpen()) {panel.textContent = "Оглавление недоступно. Полный документ можно открыть кнопкой «Читать».";disposePanel=loc(panel,'outlineUnavailable')||(()=>{});}
    }
  }
  const controller = new classes.ImplementationSpaceController({api, host, appShell, currentProjectId,
    loadProjection: projection.loadImplementationProjection,
    projectView: projection.projectImplementationView,
    render: canvas.renderImplementationCanvas,
    onSelect: (projectId, capsuleId) => {
      const context = restoreContext;
      if (currentRestore(context) && currentProjectId() === projectId)
        void guardedController(context).select(capsuleId).catch(error => { if (currentRestore(context)) failed(error); });
    },
    onSelection: (projectId, capsuleId, graph) => {
      if (currentRestore(restoreContext)) void showSelection(projectId, capsuleId, graph);
    },
    onOpenDocument: (projectId, capsule) => {
      if (!currentCapsule(projectId, capsule)) return;
      window.openCapsuleReader?.(capsule.id, "technical", {systemNode: capsule, projectId});
    },
    onOpenOutline: (projectId, capsule, article) => { void showCapsuleOutline(projectId, capsule, article); },
    onProjection: (projectId, graph) => {
      if (graph) {
        if (!currentRestore(restoreContext)) return;
        presentedBinding = {...restoreContext.binding};
      } else if (presentedBinding?.projectId === projectId) presentedBinding = null;
      window.dispatchEvent(new CustomEvent("implementation-map:projection-refreshed", {
        detail: {projectId, documents: graph ? new Map(graph.capsules.map(item => [item.id, item.documentSha256])) : null}
      }));
    }});
  // Per-call receivers keep internal navigation/controller awaits tied to their
  // original epoch without swapping shared API or controller state.
  function guardedController(context) {
    return new Proxy(controller, {
      get(target, key, receiver) {
        if (key === "api") return context.readApi || api;
        if (key === "currentProjectId") return () => currentRestore(context) ? context.binding.projectId : null;
        if (key === "open") return projectId => {
          checkRestore(context);
          const result = target.open.call(receiver, projectId);
          context.controllerGeneration = target.generation;
          return result;
        };
        if (key === "close") return () => { if (currentRestore(context)) target.close(); };
        return Reflect.get(target, key, target);
      },
      set: (target, key, value) => Reflect.set(target, key, value, target)
    });
  }
  const navigation = new navigationClass({api, controller, currentProjectId});
  function guardedNavigation(context) {
    return new Proxy(navigation, {
      get(target, key) {
        if (key === "controller") return guardedController(context);
        if (key === "currentProjectId") return () => currentRestore(context) ? context.binding.projectId : null;
        return Reflect.get(target, key, target);
      },
      set: (target, key, value) => Reflect.set(target, key, value, target)
    });
  }
  // Explicit Center navigation uses the same native space restore as the tool tab.
  // It does not start an authored-map job or reconcile an old session.
  window.openImplementationMapWorkspace=async(route={})=>{
    const projectId=currentProjectId();if(!available()||!eligibleIdeas())throw new Error("Карта внедрения недоступна в выбранном проекте.");
    await restore({spaceId:"implementation",options:{openTools:true,refreshSettings:route.view==="settings"}});
    if(route.view==="settings"){
      if(currentProjectId()!==projectId||controller.projectId!==projectId||!currentRestore(restoreContext)||restoreContext.pending||restoreContext.error||leftPanel?.hidden||!authoredState?.settings)throw new Error("Родные параметры карты ещё не готовы.");
      const models=leftControl("implementationModelChecks");models.open=true;
      const error=leftControl("implementationSettingsError");if(error){error.hidden=true;error.textContent="";}
      leftControl("implementationDepth").focus();
    }
    return currentProjectId()===projectId&&controller.projectId===projectId&&controller.state?.viewPreferences?.activeIdeaSpace==="implementation";
  };
  function activateSpace(spaceId, options) {
    if (!available() || !eligibleIdeas()) return;
    void restore({spaceId, options});
  }
  window.openIdeasMapSpaceForHelp=async()=>{if(!available()||!eligibleIdeas())return false;await restore({spaceId:'ideas'});return true;};
  function showSwitch(spaceId) {
    if (!["ideas", "implementation"].includes(spaceId)) return;
    if (!available() || !currentRestore(restoreContext)) return;
    ideasButton.setAttribute("aria-pressed", String(spaceId === "ideas"));
    implementationButton.setAttribute("aria-pressed", String(spaceId === "implementation"));
    switchHost.hidden = false;
  }
  const failed = error => {
    if (error?.code === "CANCELLED") return;
    if (eligibleIdeas()) {
      showNotice("Не удалось загрузить состояние карты.", true,'stateFailed');
      if (notice) notice.title = error?.message || "";
    }
    window.dispatchEvent(new CustomEvent("implementation-map:navigation-error", {
      detail: {code: typeof error?.code === "string" ? error.code : "INTERNAL",
        message: typeof error?.message === "string" ? error.message : ""}
    }));
  };

  let viewWrite = Promise.resolve(), searchTimer = null, searchSequence = 0, startPending = false;
  const recoveryAttempts = new Set();
  function recoverOnce(projectId, session) {
    if (session?.runStatus !== "RECOVERY_REQUIRED" || !session.sessionId || !api.reconcile) return;
    const key = `${projectId}\0${session.sessionId}`;
    if (recoveryAttempts.has(key)) return;
    recoveryAttempts.add(key);
    void Promise.resolve().then(() => api.reconcile({projectId, sessionId: session.sessionId})).then(async response => {
      if (!response?.ok) {
        const error = new Error(response?.error?.message || "Recovery failed.");
        error.code = response?.error?.code || "RECOVERY_REQUIRED"; throw error;
      }
      if (currentProjectId() === projectId && controller.projectId === projectId) {
        await controller.open(projectId);
        renderLeftPanel();
      }
    }).catch(failed);
  }
  let viewportTimer = null, viewportSequence = 0, pan = null, cardDrag = null;
  function previewCardDrag(drag, position) {
    drag.card.style.left = `${position.x}px`;
    drag.card.style.top = `${position.y}px`;
    const center = (item, moved) => {
      const size = item.size || {width: 336, height: 52};
      return {x: moved.x + size.width / 2, y: moved.y + size.height / 2};
    };
    for (const link of drag.links) {
      const from = center(link.from, link.from.id === drag.capsuleId ? position : link.from.position);
      const to = center(link.to, link.to.id === drag.capsuleId ? position : link.to.position);
      link.element.setAttribute("d", `M ${from.x} ${from.y} L ${to.x} ${to.y}`);
    }
  }
  const technicalActive = () => Boolean(currentRestore(restoreContext) && controller.projectId && controller.projectId === currentProjectId() &&
    appShell.classList.contains("implementation-space-mode") && inIdeaMap());
  function technicalSafeInset() {
    const viewport = viewportElement.getBoundingClientRect();
    const overlap = id => {
      const element = document.getElementById(id);
      if (!element || element.hidden || getComputedStyle(element).display === "none") return null;
      const rect = element.getBoundingClientRect();
      return rect.bottom > viewport.top && rect.top < viewport.bottom ? rect : null;
    };
    const left = overlap("leftSidebar"), right = overlap("inspector");
    return {top: switchHost.hidden ? 0 : switchHost.getBoundingClientRect().height + 12,
      left: left && left.left <= viewport.left + 1 ? Math.max(0, Math.min(viewport.width, left.right - viewport.left)) : 0,
      right: right && right.right >= viewport.right - 1 ? Math.max(0, Math.min(viewport.width, viewport.right - right.left)) : 0,
      bottom: 0};
  }
  function fitCurrentImplementation() {
    if (!technicalActive() || !controller.graph) return;
    const visible = controller.projectView(controller.graph, {...controller.search, markers: controller.markers}).capsules;
    const fit = viewportTools.fitVisibleImplementation(visible, {
      screen: {width: viewportElement.clientWidth, height: viewportElement.clientHeight},
      card: {width: 336, height: 52}, safeInset: technicalSafeInset()});
    if (fit) changeTechnicalViewport(fit);
  }
  function fitInitialTechnicalViewport() {
    const graph = controller.graph, state = controller.state;
    const current = state?.viewport?.implementation;
    if (!technicalActive() || !viewportTools?.fitVisibleImplementation || !viewportElement ||
      graph?.lifecycle !== "ready" || graph.semanticRevision !== 1 || !graph.capsules.length ||
      state.viewPreferences?.activeIdeaSpace !== "implementation" ||
      current?.x !== 0 || current.y !== 0 || current.zoom !== 1) return;
    const fit = viewportTools.fitVisibleImplementation(graph.capsules, {
      screen: {width: viewportElement.clientWidth, height: viewportElement.clientHeight},
      card: {width: 336, height: 52}, safeInset: technicalSafeInset(), maxZoom: 1});
    if (fit) changeTechnicalViewport(fit);
  }
  function displayTechnicalViewport() {
    if (!technicalActive()) return;
    const value = controller.state?.viewport?.implementation;
    if (!value) return;
    const scene = host.querySelector(".implementation-canvas-scene");
    if (scene) scene.style.transform = `translate(${value.x}px,${value.y}px) scale(${value.zoom})`;
    if (zoomLabel) zoomLabel.textContent = `${Math.round(value.zoom * 100)}%`;
  }
  function changeTechnicalViewport(value) {
    if (!technicalActive() || !value || ![value.x, value.y, value.zoom].every(Number.isFinite) ||
      value.zoom < 0.05 || value.zoom > 8) return;
    controller.state.viewport.implementation = value;
    displayTechnicalViewport();
    const projectId = controller.projectId, sequence = ++viewportSequence, context = restoreContext;
    clearTimeout(viewportTimer);
    // An absent space is virtual: navigation and presentation do not materialize Canvas.
    if (controller.state.lifecycle === "absent") return;
    viewportTimer = setTimeout(() => {
      if (!currentRestore(context) || sequence !== viewportSequence || !technicalActive() || controller.projectId !== projectId) return;
      void saveViewPatch(projectId, {viewport: {spaceId: "implementation", value}}).catch(error => {
        if (currentRestore(context)) failed(error);
      });
    }, 180);
  }
  if (viewportTools && viewportElement && window.ImplementationInputIsolation?.installImplementationInputIsolation) {
    const center = () => {
      const safe = technicalSafeInset();
      return {x: safe.left + (viewportElement.clientWidth - safe.left - safe.right) / 2,
        y: safe.top + (viewportElement.clientHeight - safe.top - safe.bottom) / 2};
    };
    const zoom = factor => {
      if (technicalActive()) changeTechnicalViewport(viewportTools.zoomImplementation(
        controller.state.viewport.implementation, factor, center()));
    };
    window.ImplementationInputIsolation.installImplementationInputIsolation({appShell, document,
      controls: {zoomIn: document.getElementById("zoomIn"), zoomOut: document.getElementById("zoomOut"),
        fit: document.getElementById("fitView")},
      onZoomIn: () => zoom(1.12), onZoomOut: () => zoom(1 / 1.12),
      onFit: fitCurrentImplementation});
    viewportElement.addEventListener("wheel", event => {
    if(window.CanvasUiKit?.isInteractive(event.target)){if(event.ctrlKey)event.preventDefault();return;}
      if (!technicalActive()) return;
      if (event.target.closest(".capsule-reader,.implementation-canvas-outline")) {
        event.stopPropagation();
        return;
      }
      event.preventDefault(); event.stopImmediatePropagation();
      const rect = viewportElement.getBoundingClientRect();
      changeTechnicalViewport(viewportTools.zoomImplementation(controller.state.viewport.implementation,
        event.deltaY < 0 ? 1.1 : 0.9, {x: event.clientX - rect.left, y: event.clientY - rect.top}));
    }, {capture: true, passive: false});
    viewportElement.addEventListener("pointerdown", event => {
    if(window.CanvasUiKit?.isInteractive(event.target)){return;}
      if (!technicalActive() || !(event.button === 1 || event.button === 0 && event.shiftKey) ||
        event.target.closest(".capsule-reader,.implementation-canvas-outline")) return;
      event.preventDefault(); event.stopImmediatePropagation();
      pan = {context: restoreContext, pointerId: event.pointerId, x: event.clientX, y: event.clientY,
        viewport: controller.state.viewport.implementation};
      viewportElement.setPointerCapture(event.pointerId);
    }, true);
    viewportElement.addEventListener("pointerdown", event => {
    if(window.CanvasUiKit?.isInteractive(event.target)){return;}
      if (!technicalActive() || event.button !== 0 || !(event.ctrlKey || event.metaKey)) return;
      const card = event.target.closest(".implementation-canvas-card");
      const id = card?.dataset.capsuleId;
      if (!id || !controller.graph?.capsules.some(item => item.id === id)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (selectedUpdateIds.has(id)) selectedUpdateIds.delete(id); else selectedUpdateIds.add(id);
      updateSelectedControls();
    }, true);
    viewportElement.addEventListener("pointerdown", event => {
    if(window.CanvasUiKit?.isInteractive(event.target)){return;}
      if (!technicalActive() || controller.graph?.lifecycle !== "ready" || event.button !== 0 ||
        event.shiftKey || event.ctrlKey || event.metaKey || !api.move) return;
      const card = event.target.closest(".implementation-canvas-card-button")?.closest(".implementation-canvas-card");
      const capsule = controller.graph.capsules.find(item => item.id === card?.dataset.capsuleId);
      if (!card || !capsule) return;
      event.preventDefault(); event.stopImmediatePropagation();
      const visible = controller.projectView(controller.graph, {...controller.search, markers: controller.markers});
      const nodes = new Map([...visible.capsules, ...visible.groups].map(item => [item.id, item]));
      const paths = new Map([...host.querySelectorAll(".implementation-canvas-connection")]
        .map(path => [path.dataset.connectionId, path]));
      const links = visible.connections.filter(link => link.from.id === capsule.id || link.to.id === capsule.id)
        .map(link => ({element: paths.get(link.id), from: nodes.get(link.from.id), to: nodes.get(link.to.id)}))
        .filter(link => link.element && link.from && link.to);
      cardDrag = {context: restoreContext, pointerId: event.pointerId, projectId: controller.projectId, capsuleId: capsule.id,
        card, origin: {...capsule.position}, x: event.clientX, y: event.clientY,
        viewport: controller.state.viewport.implementation, layoutRevision: controller.graph.layoutRevision,
        moved: false, links};
      viewportElement.setPointerCapture(event.pointerId);
    }, true);
    viewportElement.addEventListener("pointermove", event => {
      if (cardDrag?.pointerId === event.pointerId && currentRestore(cardDrag.context) && technicalActive()) {
        event.preventDefault(); event.stopImmediatePropagation();
        const deltaX = event.clientX - cardDrag.x, deltaY = event.clientY - cardDrag.y;
        if (Math.hypot(deltaX, deltaY) < 4 && !cardDrag.moved) return;
        cardDrag.moved = true;
        previewCardDrag(cardDrag, {x: cardDrag.origin.x + deltaX / cardDrag.viewport.zoom,
          y: cardDrag.origin.y + deltaY / cardDrag.viewport.zoom});
        return;
      }
      if (!pan || !currentRestore(pan.context) || pan.pointerId !== event.pointerId || !technicalActive()) return;
      event.preventDefault(); event.stopImmediatePropagation();
      changeTechnicalViewport(viewportTools.panImplementation(pan.viewport,
        {x: event.clientX - pan.x, y: event.clientY - pan.y}));
    }, true);
    const endPan = event => {
      if (!pan || !currentRestore(pan.context) || pan.pointerId !== event.pointerId) return;
      pan = null;
      if (viewportElement.hasPointerCapture?.(event.pointerId)) viewportElement.releasePointerCapture(event.pointerId);
    };
    const endCardDrag = event => {
      if (!cardDrag || !currentRestore(cardDrag.context) || cardDrag.pointerId !== event.pointerId) return;
      const drag = cardDrag; cardDrag = null;
      event.preventDefault(); event.stopImmediatePropagation();
      if (viewportElement.hasPointerCapture?.(event.pointerId)) viewportElement.releasePointerCapture(event.pointerId);
      if (!currentRestore(drag.context) || !technicalActive() || controller.projectId !== drag.projectId) return;
      if (!drag.moved || event.type === "pointercancel") {
        previewCardDrag(drag, drag.origin);
        if (event.type !== "pointercancel") void guardedController(drag.context).select(drag.capsuleId)
          .catch(error => { if (currentRestore(drag.context)) failed(error); });
        return;
      }
      const position = {x: drag.origin.x + (event.clientX - drag.x) / drag.viewport.zoom,
        y: drag.origin.y + (event.clientY - drag.y) / drag.viewport.zoom};
      void api.move({projectId: drag.projectId, requestId: `imc_${crypto.randomUUID()}`,
        capsuleId: drag.capsuleId, position, expectedLayoutRevision: drag.layoutRevision}).then(async response => {
        if (!currentRestore(drag.context)) return;
        if (!response?.ok) {
          const error = new Error(response?.error?.message || "Placement failed.");
          error.code = response?.error?.code || "INTERNAL"; throw error;
        }
        if (technicalActive() && controller.projectId === drag.projectId) await guardedController(drag.context).open(drag.projectId);
      }).catch(error => {
        if (!currentRestore(drag.context)) return;
        if (technicalActive() && controller.projectId === drag.projectId)
          void guardedController(drag.context).open(drag.projectId).catch(error => { if (currentRestore(drag.context)) failed(error); });
        failed(error);
      });
    };
    viewportElement.addEventListener("pointerup", endCardDrag, true);
    viewportElement.addEventListener("pointercancel", endCardDrag, true);
    viewportElement.addEventListener("pointerup", endPan, true);
    viewportElement.addEventListener("pointercancel", endPan, true);
  }
  function leftControl(id) { return document.getElementById(id); }
  function updateSelectedControls() {
    const scope = leftControl("implementationUpdateScope");
    const count = selectedUpdateIds.size;
    scope.querySelector('[value="selected"]').textContent = `Выбранные (${count})`;
    loc(scope.querySelector('[value="selected"]'),'selected',{count});
    scope.querySelector('[value="selected"]').disabled = count === 0;
    if (!count && scope.value === "selected") scope.value = "all";
    if (controller.graph) for (const card of host.querySelectorAll(".implementation-canvas-card")) {
      const selected = selectedUpdateIds.has(card.dataset.capsuleId);
      card.classList.toggle("implementation-update-target", selected);
      card.querySelector(".implementation-canvas-card-button")?.setAttribute("aria-pressed", String(selected));
    }
  }
  function updateProfileOptions(select,options){
    const existing=[...select.options];if(existing.length===options.length&&options.every((option,index)=>option.value===existing[index].value&&option.text===existing[index].text))return;
    select.replaceChildren(...options);
  }
  function renderAuthoredSettings() {
    const settings = authoredState?.settings, catalog = authoredState?.models;
    if (!settings || !catalog || !leftPanel) return;
    leftControl("implementationDepth").value = settings.depth;
    for (const role of Object.keys(roleNames)) {
      const model = leftControl(`implementationProfileModel-${role}`);
      const effort = leftControl(`implementationProfileEffort-${role}`);
      if (!model || !effort) continue;
      const selected = settings.profiles[role];
      updateProfileOptions(model,[new Option("Текущая модель Codex", "auto"),
        ...(catalog.models || []).map(item => new Option(item.displayName || item.name || item.id, item.id))]);
      model.value = selected.modelId;
      loc(model.querySelector?.('option[value="auto"]'),'currentModel');
      const effective = (catalog.models || []).find(item => item.id ===
        (selected.modelId === "auto" ? catalog.selectedModelId : selected.modelId));
      updateProfileOptions(effort,[new Option("Текущий Reasoning Codex", "auto"),
        ...(effective?.supportedReasoningEfforts || []).map(item => {
          const value = typeof item === "string" ? item : item.reasoningEffort;
          return new Option(value, value);
        })]);
      effort.value = selected.reasoningEffort;
      loc(effort.querySelector?.('option[value="auto"]'),'currentReasoning');
      for(const option of (window.CanvasI18n?effort.options:[]))if(option.value!=='auto'&&['low','medium','high','xhigh','max','ultra'].includes(option.value))window.CanvasI18n?.bind(option,'models.rawEffort.'+option.value);
    }
    for (const [key, suffix] of [["outline", "Outline"], ["chapters", "Chapters"],
      ["technical", "Technical"], ["editorial", "Editorial"]]) {
      const select = leftControl(`implementationAttempts${suffix}`);
      select.replaceChildren(new Option("До принятия (∞)", "all"),
        ...Array.from({length: 10}, (_, index) => new Option(String(index + 1), String(index + 1))));
      select.value = String(settings.attempts[key]);
      loc(select.querySelector?.('option[value="all"]'),'untilAccepted');
    }
    leftControl("implementationAuditTechnical").checked = settings.audits.technical;
    leftControl("implementationAuditEditorial").checked = settings.audits.editorial;
    leftControl("implementationAttemptsTechnical").disabled = !settings.audits.technical;
    leftControl("implementationAttemptsEditorial").disabled = !settings.audits.editorial;
  }
  async function saveAuthoredSettings(mutator) {
    const projectId = controller.projectId, captured = restoreContext;
    if (!projectId || !authoredState?.settings || !currentRestore(captured) || currentProjectId() !== projectId) return;
    const edited = authoredSettingsQueue.edit(projectId, authoredState.settings, mutator);
    authoredState.settings = edited.value;
    renderAuthoredSettings();
    try { await edited.saved; } catch(error) {
      if(currentRestore(captured)&&controller.projectId===projectId&&currentProjectId()===projectId){const notice=leftControl("implementationSettingsError");if(notice){notice.textContent=error.message;notice.hidden=false;}}
      throw error;
    }
    if (!currentRestore(captured) || controller.projectId !== projectId || currentProjectId() !== projectId) return;
    authoredState.settings = authoredSettingsQueue.value(projectId);
    const notice=leftControl("implementationSettingsError");if(notice){notice.hidden=true;notice.textContent="";}
    renderAuthoredSettings();
  }
  function renderLeftPanel() {
    if (!leftPanel) return;
    const active = available() && controller.projectId === currentProjectId() && Boolean(controller.graph);
    leftPanel.hidden = !active;
    if (!active) return;
    const prefs = controller.state?.viewPreferences;
    if (!prefs) return;
    const groups = prefs.accordions?.leftImplementation || {};
    for (const detail of leftPanel.querySelectorAll("[data-implementation-left-group]")) {
      const name = detail.dataset.implementationLeftGroup;
      detail.open = groups[name] ?? (name === "update");
    }
    const search = prefs.implementationSearch || {query: "", states: [], domainIds: []};
    if(document.activeElement!==leftControl("implementationSearchQuery"))leftControl("implementationSearchQuery").value = search.query;
    leftControl("implementationStateFilter").value = search.states[0] || "all";
    if (!leftControl("implementationStateFilter").value)
      leftControl("implementationStateFilter").value = "all";
    const domainSelect = leftControl("implementationDomainFilter");
    const selectedDomain = search.domainIds[0] || "all";
    domainSelect.replaceChildren(new Option("Все области", "all"),
      ...controller.graph.groups.map(group => new Option(group.title, group.id)));
    domainSelect.value = selectedDomain;
    loc(domainSelect.querySelector?.('option[value="all"]'),'allDomains');
    if (!domainSelect.value) domainSelect.value = "all";
    const count = Number(Boolean(search.query)) + Number(Boolean(search.states.length)) + Number(Boolean(search.domainIds.length));
    const countLabel = leftControl("implementationActiveFilterCount");
    countLabel.hidden = count === 0; countLabel.textContent = count ? String(count) : "";
    const attempt = controller.state.activeSession || controller.state.lastAttempt;
    const authored = authoredState?.session;
    const result = effectiveMapResult(controller.state, controller.graph);
    const status = authored?.status === "RUNNING" ? "Выполняется: " + stageLabel(authored) :
      authored?.status === "WAITING" ? authored.error === "usage_limit_exceeded"
        ? "Ожидает доступного аккаунта Codex" : "Ожидает подключения Codex" :
      authored?.status === "PAUSED" ? "На паузе" :
      authored?.status === "STOPPED" ? "Остановлено" :
      authored?.status === "RECOVERY_REQUIRED" ? "Требуется восстановление прежнего запуска" :
      authored?.status === "FAILED" ? `Ошибка: ${authored.error || "INTERNAL"}` :
      authored?.status === "CANCELLED" ? "Отменено" :
      authored?.status === "SUCCEEDED" ?
        controller.state.effectiveMapStatus?.status === "NOT_CONFIRMED" ? "Актуальность не подтверждена" :
          authored.command === "selected-update" ? "Выбранные капсулы обновлены" :
            authored.command === "add-missing" ? "Недостающее проверено" : "Карта обновлена" :
      attempt?.runStatus === "RUNNING" ? "Выполняется" :
      attempt?.runStatus === "RECOVERY_REQUIRED" ? "Восстановление" :
      attempt?.runStatus === "FAILED" ? "Ошибка" :
      attempt?.runStatus === "CANCELLED" ? "Отменено" :
      result?.status === "CURRENT_WITH_ATTENTION" ? "Требует внимания" :
      result?.status === "MISSING_CHECKED_NOT_FULLY_VERIFIED" ? "Недостающее проверено, полная актуальность не подтверждена" :
      result?.status === "NOT_CONFIRMED" ? "Актуальность не подтверждена" :
      result?.status === "CURRENT" ? `Проверена на ${new Date(result.checkedAt).toLocaleString("ru-RU")}` :
        controller.graph.lifecycle === "absent" ? "Не обновлялась" : "Актуальность не подтверждена";
    leftControl("implementationLeftStatus").textContent = status;
    const indicator = leftControl("implementationLeftStatusIndicator");
    indicator.title = status; indicator.setAttribute("aria-label", status);
    const statusArgs=()=>({value:window.ImplementationMapPresentation.left({authored,attempt,result,state:controller.state,graph:controller.graph},(key,args)=>locale.t(key,args),value=>new Date(value).toLocaleString(window.CanvasI18n.getState().applied.locale))});
    loc(leftControl('implementationLeftStatus'),'literal',statusArgs);loc(indicator,'literal',statusArgs,'title');loc(indicator,'literal',statusArgs,'aria-label');
    const session = controller.state.activeSession;
    if (session?.runStatus === "RECOVERY_REQUIRED") recoverOnce(controller.projectId, session);
    const running = authored?.status === "RUNNING";
    const settingsLocked = !authoredState?.settings || startPending || running || ["WAITING", "PAUSED", "RECOVERY_REQUIRED"].includes(authored?.status);
    leftControl("implementationUpdateMode").disabled = settingsLocked;
    leftControl("implementationUpdateScope").disabled = settingsLocked;
    leftControl("implementationDepth").disabled = settingsLocked;
    for (const control of [...leftControl("implementationModelChecks").querySelectorAll("input,select"),...leftControl("implementationRoleProfiles").querySelectorAll("input,select")])
      control.disabled = settingsLocked;
    if (!settingsLocked) {
      leftControl("implementationAttemptsTechnical").disabled = !authoredState?.settings?.audits.technical;
      leftControl("implementationAttemptsEditorial").disabled = !authoredState?.settings?.audits.editorial;
    }
    const updateUnavailable = !api.authoredStart || !authoredState?.models?.models?.length;
    for (const control of ["implementationUpdateStart", "implementationRebuild"]) {
      const button = leftControl(control);
      button.disabled = startPending || settingsLocked || updateUnavailable;
      button.title = updateUnavailable ? "Подключите Codex с доступной моделью" :
        settingsLocked || startPending ? "Дождитесь завершения текущего обновления" :
          authored?.status === "STOPPED" ? "Начать новое обновление вместо продолжения прежнего черновика" : "";
      if(updateUnavailable||settingsLocked||startPending||authored?.status==='STOPPED')loc(button,updateUnavailable?'needModel':settingsLocked||startPending?'waitUpdate':'replaceDraft',{},'title');else loc(button,'literal',{value:''},'title');
    }
    const progress = leftControl("implementationUpdateProgress");
    progress.hidden = !running;
    progress.textContent = running ? stageLabel(authored) : "";
    loc(progress,'literal',()=>({value:running?window.ImplementationMapPresentation.stage(authored,(key,args)=>locale.t(key,args)):''}));
    const cancel = leftControl("implementationUpdateCancel");
    cancel.hidden = !["RUNNING", "WAITING"].includes(authored?.status);
    cancel.disabled = cancel.hidden;
    const pause = leftControl("implementationUpdatePause");
    pause.hidden = !["RUNNING", "WAITING"].includes(authored?.status);
    pause.disabled = pause.hidden;
    const resume = leftControl("implementationResume");
    resume.hidden = !["WAITING", "PAUSED", "STOPPED", "RECOVERY_REQUIRED", "FAILED"].includes(authored?.status);
    resume.disabled = authored?.status === "RECOVERY_REQUIRED" && authored.error === "thread_start_unconfirmed";
    if (authored?.canResume === false) resume.hidden = true;
    leftControl("implementationArrangeButton").disabled = controller.graph.lifecycle !== "ready";
    updateSelectedControls();
  }
  function saveViewPatch(projectId, patchOrBuild) {
    const context = restoreContext;
    const write = viewWrite.then(async () => {
      if (!currentRestore(context) || currentProjectId() !== projectId || controller.projectId !== projectId) return null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const state = api.getState ? await api.getState(projectId) : null;
        if (!currentRestore(context)) return null;
        if (!state?.ok || state.value?.projectId !== projectId) throw new Error("Technical preferences unavailable.");
        if (currentProjectId() !== projectId || controller.projectId !== projectId) return null;
        const patch = typeof patchOrBuild === "function" ? patchOrBuild(state.value.viewPreferences) : patchOrBuild;
        const response = await api.setViewPreferences({projectId, patch,
          expectedPreferencesRevision: state.value.viewPreferences.revision});
        if (!currentRestore(context)) return null;
        if (response?.ok) {
          if (currentProjectId() === projectId && controller.projectId === projectId && controller.state)
            controller.state.viewPreferences = response.value.preferences;
          return response.value.preferences;
        }
        if (response?.error?.code !== "CONFLICT" || attempt === 1) {
          const error = new Error(response?.error?.message || "Technical preferences unavailable.");
          error.code = response?.error?.code || "INTERNAL"; throw error;
        }
      }
      return null;
    }).catch(error => {
      if (!currentRestore(context)) return null;
      throw error;
    });
    viewWrite = write.catch(() => {});
    return write;
  }
  if (leftPanel) {
    const profilesHost = leftControl("implementationRoleProfiles");
    for (const [role, label] of Object.entries(roleNames)) {
      const row = document.createElement("div");
      row.className = "implementation-profile-row";
      const heading = document.createElement("strong"); heading.textContent = label;
      loc(heading,'role.'+role);
      const model = document.createElement("select"); model.id = `implementationProfileModel-${role}`;
      model.setAttribute("aria-label", `${label}: модель`);
      loc(model,'roleModel',()=>({role:locale?.active()?locale.t('role.'+role):label}),'aria-label');
      const effort = document.createElement("select"); effort.id = `implementationProfileEffort-${role}`;
      effort.setAttribute("aria-label", `${label}: Reasoning`);
      loc(effort,'roleReasoning',()=>({role:locale?.active()?locale.t('role.'+role):label}),'aria-label');
      const modelLabel = document.createElement("label"); modelLabel.textContent = "Модель";
      modelLabel.append(model);
      locale?.label(model,'model');
      const effortLabel = document.createElement("label"); effortLabel.textContent = "Reasoning";
      effortLabel.append(effort);
      locale?.label(effort,'reasoning');
      model.addEventListener("change", () => {
        void saveAuthoredSettings(settings => {
          settings.profiles[role].modelId = model.value;
          settings.profiles[role].reasoningEffort = "auto";
        }).catch(failed);
      });
      effort.addEventListener("change", () => {
        void saveAuthoredSettings(settings => { settings.profiles[role].reasoningEffort = effort.value; })
          .catch(failed);
      });
      row.append(heading, modelLabel, effortLabel); profilesHost.append(row);
    }
    leftControl("implementationDepth").addEventListener("change", event => {
      void saveAuthoredSettings(settings => { settings.depth = event.target.value; }).catch(failed);
    });
    for (const [key, suffix] of [["outline", "Outline"], ["chapters", "Chapters"],
      ["technical", "Technical"], ["editorial", "Editorial"]])
      leftControl(`implementationAttempts${suffix}`).addEventListener("change", event => {
        void saveAuthoredSettings(settings => {
          settings.attempts[key] = event.target.value === "all" ? "all" : Number(event.target.value);
        }).catch(failed);
      });
    for (const [key, suffix] of [["technical", "Technical"], ["editorial", "Editorial"]])
      leftControl(`implementationAudit${suffix}`).addEventListener("change", event => {
        void saveAuthoredSettings(settings => { settings.audits[key] = event.target.checked; }).catch(failed);
      });
    leftControl("implementationUpdateMode").addEventListener("change", event => {
      const missing = event.target.value === "add-missing";
      leftControl("implementationUpdateScopeLabel").hidden = missing;
      if (missing) leftControl("implementationUpdateScope").value = "all";
    });
    for (const detail of leftPanel.querySelectorAll("[data-implementation-left-group]"))
      detail.addEventListener("toggle", () => {
        const projectId = controller.projectId, name = detail.dataset.implementationLeftGroup;
        if (!projectId || leftPanel.hidden || !controller.state?.viewPreferences?.accordions ||
          controller.state.viewPreferences.accordions.leftImplementation?.[name] === detail.open) return;
        void saveViewPatch(projectId, {accordions: {leftImplementation: {[name]: detail.open}}}).catch(failed);
      });
    const saveSearch = () => {
      const projectId = controller.projectId, sequence = ++searchSequence;
      if (!projectId || leftPanel.hidden) return;
      const query = leftControl("implementationSearchQuery").value.normalize("NFC");
      const state = leftControl("implementationStateFilter").value;
      const domain = leftControl("implementationDomainFilter").value;
      const next = {query, states: state === "all" ? [] : [state], domainIds: domain === "all" ? [] : [domain]};
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        if (sequence !== searchSequence || currentProjectId() !== projectId) return;
        void saveViewPatch(projectId, {implementationSearch: next}).then(async prefs => {
          if (!prefs || sequence !== searchSequence || controller.projectId !== projectId) return;
          controller.search = prefs.implementationSearch;
          await controller.project();
          renderLeftPanel();
          if (prefs.rightTab?.implementation === "search")
            void showSelection(projectId, prefs.selectedCapsule?.implementation || null, controller.graph);
        }).catch(failed);
      }, 180);
    };
    leftControl("implementationSearchQuery").addEventListener("input", saveSearch);
    leftControl("implementationStateFilter").addEventListener("change", saveSearch);
    leftControl("implementationDomainFilter").addEventListener("change", saveSearch);
    leftControl("implementationUpdateMode").addEventListener("change", event => {
      leftControl("implementationUpdateModeHint").textContent = event.target.value === "add-missing"
        ? "Добавит недостающее, сохранив существующее" : "Обновит состав и содержание по коду";
      loc(leftControl('implementationUpdateModeHint'),event.target.value==='add-missing'?'missingHint':'fullHint');
    });
    const startUpdate = async command => {
      const projectId = controller.projectId;
      if (startPending || !api.authoredStart || !projectId || currentProjectId() !== projectId ||
        controller.state?.activeSession && ["RUNNING", "RECOVERY_REQUIRED"].includes(controller.state.activeSession.runStatus) ||
        ["RUNNING", "WAITING", "PAUSED", "RECOVERY_REQUIRED"].includes(authoredState?.session?.status) ||
        !["full-update", "add-missing", "rebuild"].includes(command)) return;
      const selectedIds = command === "full-update" && leftControl("implementationUpdateScope").value === "selected"
        ? [...selectedUpdateIds] : [];
      if (command === "full-update" && leftControl("implementationUpdateScope").value === "selected") {
        if (!selectedIds.length) return;
        command = "selected-update";
      }
      startPending = true;
      const startButton = leftControl("implementationUpdateStart");
      const rebuildButton = leftControl("implementationRebuild");
      startButton.disabled = true; rebuildButton.disabled = true;
      renderLeftPanel();
      try {
        await authoredSettingsQueue.flush(projectId);
        if (currentProjectId() !== projectId || controller.projectId !== projectId) return;
        const requestId = `imr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
        const request = {projectId, command, selectedIds, requestId};
        let response;
        try { response = await api.authoredStart(request); }
        catch (error) {
          const observed = await api.authoredGetState(projectId);
          const session = observed?.value?.session;
          if (!observed?.ok || session?.requestId !== requestId || session?.command !== command ||
              JSON.stringify(session.selectedIds || []) !== JSON.stringify(selectedIds) ||
              !["RUNNING", "WAITING", "RECOVERY_REQUIRED"].includes(session.status)) throw error;
          response = {ok: true, value: session};
        }
        if (!response?.ok) {
          const error = new Error(response?.error?.message || "Update failed.");
          error.code = response?.error?.code || "INTERNAL"; throw error;
        }
        if (currentProjectId() !== projectId || controller.projectId !== projectId || !controller.state) return;
        authoredState.session = response.value;
        renderLeftPanel();
        if (controller.state.viewPreferences.rightTab?.implementation === "update")
          void showSelection(projectId,
            controller.state.viewPreferences.selectedCapsule?.implementation || null, controller.graph);
      } finally {
        startPending = false;
        if (currentProjectId() === projectId && controller.projectId === projectId) renderLeftPanel();
      }
    };
    leftControl("implementationUpdateStart").addEventListener("click", () => {
      const command = leftControl("implementationUpdateMode").value;
      void startUpdate(command).catch(failed);
    });
    leftControl("implementationRebuild").addEventListener("click", () => {
      void startUpdate("rebuild").catch(failed);
    });
    const interruptRun = method => {
      const projectId = controller.projectId, session = authoredState?.session;
      if (!projectId || currentProjectId() !== projectId || !["RUNNING", "WAITING"].includes(session?.status)) return;
      const button = leftControl(method === "pause" ? "implementationUpdatePause" : "implementationUpdateCancel");
      button.disabled = true;
      void api[method === "pause" ? "authoredPause" : "authoredCancel"]({projectId, sessionId: session.sessionId}).then(response => {
        if (!response?.ok) {
          const error = new Error(response?.error?.message || "Cancellation failed.");
          error.code = response?.error?.code || "INTERNAL"; throw error;
        }
      }).catch(failed).finally(() => {
        if (currentProjectId() === projectId && authoredState?.session?.sessionId === session.sessionId)
          renderLeftPanel();
      });
    };
    leftControl("implementationUpdatePause").addEventListener("click", () => interruptRun("pause"));
    leftControl("implementationUpdateCancel").addEventListener("click", () => interruptRun("cancel"));
    leftControl("implementationResume").addEventListener("click", () => {
      const projectId = controller.projectId, sessionId = authoredState?.session?.sessionId;
      if (!projectId || !sessionId) return;
      void api.authoredResume({projectId, sessionId}).then(response => {
        if (!response?.ok) throw new Error(response?.error?.code || "Продолжение недоступно.");
        if (currentProjectId() !== projectId || controller.projectId !== projectId || authoredState?.session?.sessionId !== sessionId) return;
        authoredState.session = response.value;
        renderLeftPanel();
      }).catch(failed);
    });
    const arrangeButton = leftControl("implementationArrangeButton"), arrangeMenu = leftControl("implementationArrangeMenu");
    arrangeButton.addEventListener("click", () => {
      arrangeMenu.hidden = !arrangeMenu.hidden;
      arrangeButton.setAttribute("aria-expanded", String(!arrangeMenu.hidden));
    });
    arrangeMenu.addEventListener("click", event => {
      const target = event.target.closest("[data-implementation-layout]");
      const projectId = controller.projectId;
      if (!target || !projectId || controller.graph?.lifecycle !== "ready") return;
      arrangeMenu.hidden = true; arrangeButton.setAttribute("aria-expanded", "false");
      void (async () => {
        const response = await api.arrange({projectId, requestId: `imc_${crypto.randomUUID()}`,
          layout: target.dataset.implementationLayout,
          expectedLayoutRevision: controller.graph.layoutRevision});
        if (!response?.ok) {
          const error = new Error(response?.error?.message || "Arrangement failed.");
          error.code = response?.error?.code || "INTERNAL"; throw error;
        }
        if (currentProjectId() === projectId && controller.projectId === projectId) {
          await controller.open(projectId); renderLeftPanel();
        }
      })().catch(failed);
    });
  }

  async function restore({spaceId, options} = {}) {
    syncNavigation();
    if (!eligibleIdeas()) { invalidateRestore(); retireCodePresentation(); return; }
    if (!spaceId && currentRestore(restoreContext) && restoreContext.pending) return;
    switchHost.setAttribute("aria-busy", "true");
    showNotice("Загрузка…",false,'loading');
    if (presentedBinding && !sameBinding(presentedBinding, binding()) &&
        controller.projectId === presentedBinding.projectId) {
      // The selected project is committed and eligible. Retire only the native
      // presentation still owned by the previous binding, before presenting B.
      navigation.close();
      detailsGeneration += 1; detailsPanel.hidden = true;
    }
    const context = {binding: {...binding()}, generation: ++generation, pending: true};
    restoreContext = context;
    const previousVerification = authoredState?.verification;
    const projectId = context.binding.projectId;
    if (selectedUpdateProjectId !== projectId) {
      selectedUpdateProjectId = projectId;
      selectedUpdateIds = new Set();
    }
    try {
      checkRestore(context);
      // A cancelled navigation may already have sent its CAS preference write.
      // Let that existing serialized operation settle before reading the next
      // presentation; its late continuation still cannot present or clean up.
      await navigation.pending;
      checkRestore(context);
      const [authoredResult, response] = await Promise.all([
        Promise.resolve().then(() => { checkRestore(context); return api.authoredGetState(projectId); })
          .then(value => ({value}), error => ({error})), api.getState(projectId)]);
      checkRestore(context);
      const authored = authoredResult.value;
      const authoredError = authoredResult.error || (authored?.ok === false ?
        Object.assign(new Error(authored.error?.message || "Authored state unavailable."),
          {code: authored.error?.code || "INTERNAL"}) : null);
      authoredState = null;
      if (authoredError) { context.warning = authoredError; failed(authoredError); }
      else if (authored?.ok !== true || authored.value?.projectId !== projectId)
        throw new TypeError("Authored state belongs to another project.");
      else authoredState = authored.value;
      if (authoredState) {
        authoredState.settings = authoredSettingsQueue.load(projectId, authoredState.settings, authoredState.settingsRevision, {refresh: options?.refreshSettings === true});
        renderAuthoredSettings();
      }
      checkRestore(context);
      if (!response?.ok) throw Object.assign(new Error(response?.error?.message || "Technical view state unavailable."),
        {code: response?.error?.code || "INTERNAL"});
      if (response.value?.projectId !== projectId ||
          !["ideas", "implementation"].includes(response.value.viewPreferences?.activeIdeaSpace))
        throw new TypeError("Technical view state belongs to another project.");
      const authoredRead = authoredError && response.value.lifecycle === "ready" ? undefined : async () => {
        checkRestore(context);
        if (authoredError) throw authoredError;
        return authored;
      };
      const readApi = Object.create(api);
      Object.defineProperty(readApi, "authoredGetState", {value: authoredRead});
      for (const key of ["getState", "getProjectionPage", "listOutcomes", "setViewPreferences"]) {
        if (typeof api[key] !== "function") continue;
        Object.defineProperty(readApi, key, {value: async (...args) => {
          checkRestore(context);
          const result = await api[key](...args);
          checkRestore(context); return result;
        }});
      }
      context.readApi = Object.freeze(readApi);
      checkRestore(context);
      toolTab.hidden = false;
      if (spaceId) {
        await guardedNavigation(context).activate(spaceId, options);
        checkRestore(context);
      } else if (response.value.viewPreferences.activeIdeaSpace === "implementation") {
        const state = response.value;
        if (controller.projectId === projectId && controller.graph &&
            JSON.stringify(controller.state?.viewPreferences) === JSON.stringify(state.viewPreferences) &&
            JSON.stringify(controller.state?.viewport) === JSON.stringify(state.viewport) &&
            JSON.stringify(previousVerification) === JSON.stringify(authoredState?.verification) &&
            controller.graph.implementationDigest === state.certificate?.implementationDigest) {
          showSwitch("implementation"); renderLeftPanel();
        } else await guardedNavigation(context).activate("implementation");
        checkRestore(context);
      } else if (controller.projectId === projectId) {
        // A persisted manual selection can arrive while this project's technical
        // layer is still mounted. Let native navigation retire that layer before
        // its preferences notification selects the manual surface.
        await guardedNavigation(context).activate("ideas");
        checkRestore(context);
      } else window.dispatchEvent(new CustomEvent("implementation-map:preferences", {
        detail: {projectId, activeIdeaSpace: "ideas",
          visibleLeftTab: response.value.viewPreferences?.visibleLeftTab}
      }));
    } catch (error) {
      if (currentRestore(context)) { context.error = error; failed(error); }
    } finally {
      if (currentRestore(context)) {
        context.pending = false;
        switchHost.setAttribute("aria-busy", "false");
        if (!context.error && !context.warning) showNotice();
      }
    }
  }

  window.addEventListener("implementation-map:tool-tab-click", event => {
    if (!["ideas", "implementation"].includes(event.detail?.spaceId)) return;
    activateSpace(event.detail.spaceId, {openTools: true});
  });
  window.addEventListener("implementation-map:codex-tab-click", () => {
    if (!available() || !currentRestore(restoreContext)) return;
    const context = restoreContext;
    void guardedNavigation(context).showCodex().catch(error => { if (currentRestore(context)) failed(error); });
  });
  window.addEventListener("implementation-map:preferences", event => {
    if (!currentRestore(restoreContext) || event.detail?.projectId !== currentProjectId()) return;
    if (event.detail.activeIdeaSpace !== "implementation") {
      detailsGeneration += 1; detailsPanel.hidden = true;
      viewportSequence += 1; clearTimeout(viewportTimer); pan = null; cardDrag = null;
      window.updateTransform?.();
    } else {
      displayTechnicalViewport();
    }
    showSwitch(event.detail.activeIdeaSpace);
    if (event.detail.activeIdeaSpace === "implementation") fitInitialTechnicalViewport();
    renderLeftPanel();
  });
  window.addEventListener("codex:panel-layout-changed", () => {
    const context = restoreContext;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (!currentRestore(context) || !technicalActive() || !controller.graph?.capsules.length || !viewportElement ||
        !viewportTools?.centerImplementationCapsule) return;
      const selectedId = controller.state?.viewPreferences?.selectedCapsule?.implementation;
      const capsule = controller.graph.capsules.find(item => item.id === selectedId) ||
        (controller.graph.capsules.length === 1 ? controller.graph.capsules[0] : null);
      if (!capsule) return;
      const card = [...host.querySelectorAll(".implementation-canvas-card")]
        .find(element => element.dataset.capsuleId === capsule.id);
      if (!card) return;
      const bounds = card.getBoundingClientRect(), viewport = viewportElement.getBoundingClientRect();
      const safe = technicalSafeInset();
      if (bounds.left >= viewport.left + safe.left && bounds.right <= viewport.right - safe.right &&
        bounds.top >= viewport.top + safe.top && bounds.bottom <= viewport.bottom - safe.bottom) return;
      changeTechnicalViewport(viewportTools.centerImplementationCapsule(capsule,
        controller.state.viewport.implementation, {
          screen: {width: viewportElement.clientWidth, height: viewportElement.clientHeight},
          card: {width: 336, height: 52}, safeInset: safe
        }));
    }));
  });
  if (typeof api.subscribe === "function" && window.ImplementationMapEventClient?.ImplementationMapEventClient) {
    const client = new window.ImplementationMapEventClient.ImplementationMapEventClient({currentProjectId,
      onEvent: envelope => {
        if (!available()) return;
        if (envelope.event.kind === "status") {
          if (controller.projectId !== envelope.projectId || !controller.state) return;
          controller.state.effectiveMapStatus = envelope.event.effectiveMapStatus;
          renderLeftPanel();
          if (controller.state.viewPreferences.rightTab?.implementation === "update")
            void showSelection(envelope.projectId,
              controller.state.viewPreferences.selectedCapsule?.implementation || null, controller.graph);
          return;
        }
        if (envelope.event.kind !== "session") return;
        const projectId = envelope.projectId, session = envelope.event.session;
        if (controller.projectId !== projectId || !controller.state) return;
        if (session.runStatus === "RUNNING" || session.runStatus === "RECOVERY_REQUIRED")
          controller.state.activeSession = session;
        else {
          controller.state.activeSession = null;
          controller.state.lastAttempt = session;
        }
        renderLeftPanel();
        if (session.runStatus === "SUCCEEDED") {
          void controller.open(projectId).then(() => {
            fitInitialTechnicalViewport(); renderLeftPanel();
          }).catch(failed);
        } else if (session.runStatus !== "RUNNING") {
          void api.getState(projectId).then(response => {
            if (!response?.ok || response.value?.projectId !== projectId ||
              currentProjectId() !== projectId || controller.projectId !== projectId) return;
            controller.state.effectiveMapStatus = response.value.effectiveMapStatus;
            renderLeftPanel();
            if (controller.state.viewPreferences.rightTab?.implementation === "update")
              void showSelection(projectId,
                controller.state.viewPreferences.selectedCapsule?.implementation || null, controller.graph);
          }).catch(failed);
        } else if (controller.state.viewPreferences.rightTab?.implementation === "update")
          void showSelection(projectId,
            controller.state.viewPreferences.selectedCapsule?.implementation || null, controller.graph);
      }});
    api.subscribe(payload => { client.accept(payload); });
  }
  api.onAuthoredEvent?.((_event, payload) => {
    const projectId = payload?.projectId;
    if (!projectId || projectId !== currentProjectId() || projectId !== controller.projectId ||
        !authoredState || !payload.session) return;
    authoredState.session = payload.session;
    renderLeftPanel();
    if (controller.graph && controller.state?.viewPreferences.rightTab?.implementation === "update")
      void showSelection(projectId,controller.state.viewPreferences.selectedCapsule?.implementation || null,controller.graph);
    if (payload.session.status === "SUCCEEDED") {
      void controller.open(projectId).then(() => {
        fitInitialTechnicalViewport();
        updateSelectedControls();
        renderLeftPanel();
      }).catch(failed);
    }
  });
  window.desktopAPI?.codeMap?.onSourceChanged?.(payload => {
    const projectId=payload?.projectId;
    if(!projectId || projectId!==currentProjectId() || controller.projectId!==projectId || !controller.state) return;
    void api.getState(projectId).then(response => {
      if(!response?.ok || response.value?.projectId!==projectId) return;
      if(controller.projectId!==projectId || currentProjectId()!==projectId) return;
      controller.state.knownSourceChangedAt=response.value.knownSourceChangedAt;
      controller.state.effectiveMapStatus=response.value.effectiveMapStatus;
      renderLeftPanel();
      if(controller.state.viewPreferences.rightTab?.implementation==="update")
        void showSelection(projectId,
          controller.state.viewPreferences.selectedCapsule?.implementation || null,controller.graph);
    }).catch(failed);
  });
  detailsTabs.addEventListener("click", event => {
    const context = restoreContext;
    const button = event.target.closest("[data-implementation-tab]");
    if (!currentRestore(context) || !button || !available() || !controller.graph || currentProjectId() !== controller.projectId) return;
    const tab = button.dataset.implementationTab;
    void guardedController(context).setRightTab(tab).then(() => {
      if (currentRestore(context) && currentProjectId() === controller.projectId)
        void showSelection(controller.projectId,
          controller.state.viewPreferences.selectedCapsule?.implementation || null, controller.graph);
    }).catch(error => { if (currentRestore(context)) failed(error); });
  });
  ideasButton.addEventListener("click", () => {
    activateSpace("ideas");
  });
  implementationButton.addEventListener("click", () => {
    activateSpace("implementation");
  });
  window.CanvasContextMenus?.register({id:"idea-realization",label:"Реализация идей",labelKey:"im.contextMenu",priority:30,
    roots:()=>[viewportElement,detailsBody],active:technicalActive,context:()=>[generation,controller.projectId,controller.graph?.semanticRevision],
    resolve:event=>{
      if(event.target.closest?.('.canvas-ui-overlay,.capsule-reader'))return false;
      const card=event.target.closest?.('.implementation-canvas-card');
      return {capsuleId:card?.dataset.capsuleId||(detailsBody.contains(event.target)?controller.state?.viewPreferences.selectedCapsule?.implementation:null),restore:restoreContext,projectId:controller.projectId};
    },items:ctx=>{
      const {command:nativeCommand,section}=window.CanvasContextMenuProviders,items=[];
      const menuKeys={'IM-01':'readTechnical','IM-02':'contextOutline','IM-03':'showDetails','IM-04':selectedUpdateIds.has(ctx.capsuleId)?'exclude':'include','IM-05':'search','IM-06':'fitVisible','IM-07':'myIdeas'};
      const command=(id,label,icon,run,extra={})=>nativeCommand(id,label,icon,run,{...extra,labelKey:'im.'+menuKeys[id]});
      const capsule=controller.graph?.capsules.find(row=>row.id===ctx.capsuleId);
      const checked=()=>{if(!currentRestore(ctx.restore)||!capsule||!currentCapsule(ctx.projectId,capsule))throw Error("Капсула реализации уже изменилась.");return capsule;};
      if(capsule){
        items.push(command("IM-01","Читать TECHNICAL.md","document",()=>window.openCapsuleReader?.(checked().id,"technical",{systemNode:capsule,projectId:ctx.projectId})));
        items.push(command("IM-02","Оглавление документа","outline",()=>{const fresh=checked(),article=host.querySelector(`[data-capsule-id="${CSS.escape(fresh.id)}"]`);if(article)return showCapsuleOutline(ctx.projectId,fresh,article);}));
        items.push(command("IM-03","Показать сведения","view",async()=>{checked();await guardedController(ctx.restore).select(capsule.id);if(currentRestore(ctx.restore)){await guardedController(ctx.restore).setRightTab("details");if(currentRestore(ctx.restore))await showSelection(ctx.projectId,capsule.id,controller.graph);}}));
        items.push(command("IM-04",selectedUpdateIds.has(capsule.id)?"Убрать из обновления":"Включить в обновление","check",()=>{checked();if(selectedUpdateIds.has(capsule.id))selectedUpdateIds.delete(capsule.id);else selectedUpdateIds.add(capsule.id);updateSelectedControls();},{checked:selectedUpdateIds.has(capsule.id)}));
        items.push({separator:true});
      }
      items.push(command("IM-05","Поиск капсул","search",async()=>{await guardedController(ctx.restore).setRightTab("search");if(currentRestore(ctx.restore))await showSelection(ctx.projectId,ctx.capsuleId||null,controller.graph);}));
      if(controller.graph?.capsules.length)items.push({...section("im:view","Вид","view",[command("IM-06","Уместить видимые капсулы в окне","fit",fitCurrentImplementation)]),labelKey:"im.view"});
      items.push(command("IM-07","Мои идеи","back",()=>activateSpace("ideas")));
      return items;
    }});
  retryButton?.addEventListener("click", () => {
    if (eligibleIdeas()) void restore();
  });
  window.addEventListener("vsc-selected-project-committed", event => {
    const now = binding();
    if (!now?.projectId || event.detail?.projectId &&
        (event.detail.projectId !== now.projectId || event.detail.contextEpoch !== now.contextEpoch)) return;
    if (!sameBinding(committedBinding, now)) invalidateRestore();
    committedBinding = {...now}; void restore();
  });
  window.addEventListener("canvas:workspace-view-changed", () => { void restore(); });
  window.addEventListener("canvas:workspace-section-changed", () => { void restore(); });
  window.addEventListener("vsc-workspace-navigation-requested", event => {
    if (event.detail?.key !== ideaTab.id && restoreContext?.pending) invalidateRestore();
  });
  window.addEventListener("vsc-workspace-surface", () => { void restore(); });
})();
