(() => {
  "use strict";
  const api = window.desktopAPI?.journal;
  const byId = id => document.getElementById(id);
  const controls = {
    enabled: byId("enabled"), persist: byId("persist"), level: byId("level"),
    search: byId("search"), filterLevel: byId("filterLevel"), filterCategory: byId("filterCategory")
  };
  let summary = {settings:{enabled:true,persistToFile:true,level:"work"},projectRoot:null};
  let refreshTimer = null;
  let lastRefreshAt = 0;
  let diagnosticsRunning = false;
  const expandedEntries = new Set();
  const levels = {error:"Ошибка",important:"Важное",work:"Рабочее",diagnostic:"Диагностика"};
  const categories = {project:"Проект",canvas:"Капсулы и карта","code-map":"Карта кода",task:"Задачи",codex:"Codex",system:"Система",ui:"Интерфейс",application:"Приложение"};
  const escape = value => String(value ?? "").replace(/[&<>"']/g, char => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#039;"}[char]));
  const entryChevron = open => `<svg class="entry-chevron" viewBox="0 0 12 12" aria-hidden="true"><path d="${open?"M2.75 4.25 6 7.25 9.25 4.25":"M4.25 2.75 7.25 6 4.25 9.25"}"/></svg>`;
  const currentFilters = () => ({text:controls.search.value,level:controls.filterLevel.value,category:controls.filterCategory.value,limit:1000});
  const compactPath = value => { const text = String(value || ""); const parts = text.split(/[\\/]/).filter(Boolean); return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : text; };
  const selectedDiagnosticChecks = () => [...document.querySelectorAll("[data-diagnostic-check]:checked")].map(input => input.dataset.diagnosticCheck);
  function renderDiagnosticResults(progress = {}) {
    const results = Array.isArray(progress.results) ? progress.results : [];
    const panel = byId("diagnosticResults");
    const running = progress.running === true;
    panel.hidden = !running && !results.length && !progress.error;
    panel.innerHTML = results.map(result => `<div class="diagnostic-result ${result.status === "pass" ? "pass" : result.status === "fail" ? "fail" : "running"}" title="${escape(result.message)}"><b>${escape(result.label)}</b> — ${escape(result.message)}</div>`).join("")
      + (running && !results.length ? '<div class="diagnostic-result running"><b>Подготовка</b> — запускаем выбранные проверки…</div>' : "")
      + (progress.error ? `<div class="diagnostic-result fail"><b>Не выполнено</b> — ${escape(progress.error)}</div>` : "");
    const passed = results.filter(result => result.status === "pass").length;
    const failed = results.filter(result => result.status === "fail").length;
    byId("diagnosticsSummary").textContent = running
      ? `Выполняется: готово ${results.length}…`
      : progress.error
        ? String(progress.error)
        : results.length
          ? `Завершено: ${passed} пройдено, ${failed} ошибок. Подробности записаны ниже в журнале.`
          : "Проверяет проект и интерфейс вручную, результаты сохраняются в журнале.";
  }
  function detailModel(entry) {
    const rows = [];
    const data = entry.data && typeof entry.data === "object" ? entry.data : null;
    if (entry.projectRoot) rows.push(["Проект", compactPath(entry.projectRoot), entry.projectRoot]);
    if (entry.taskId) rows.push(["Задача", entry.taskId]);
    if (entry.capsuleId) rows.push(["Капсула", entry.capsuleId]);
    if (data?.id) rows.push(["Место", `#${data.id}`]);
    if (data?.view) rows.push(["Экран", data.view]);
    if (data?.durationMs !== undefined) rows.push(["Длительность", `${data.durationMs} мс`]);
    const hasDetails = rows.length > 0 || Boolean(data && Object.keys(data).length);
    return {rows, data, hasDetails};
  }
  function render(entries) {
    const list = byId("list");
    if (!entries.length) { list.innerHTML='<div class="empty">Записей по выбранным условиям пока нет.<br>Нажмите «Тест записи» или включите «Подробную диагностику».</div>'; return; }
    list.innerHTML = entries.map(entry => {
      const time = new Date(entry.at).toLocaleTimeString("ru-RU",{hour:"2-digit",minute:"2-digit",second:"2-digit"});
      const model = detailModel(entry);
      const isOpen = model.hasDetails && expandedEntries.has(entry.id);
      const rowContext = [entry.taskId && `Задача ${entry.taskId}`, entry.capsuleId && `Капсула ${entry.capsuleId}`].filter(Boolean).join(" · ");
      const detailRows = [["Событие", entry.action || "event"], ["Время", new Date(entry.at).toLocaleString("ru-RU")], ...model.rows]
        .map(([label, value, title]) => `<div class="detail-row"><span>${escape(label)}</span><b${title ? ` title="${escape(title)}"` : ""}>${escape(value)}</b></div>`).join("");
      const payload = model.data && Object.keys(model.data).length ? `<div class="raw-data-title">Технические данные</div><pre class="data">${escape(JSON.stringify(model.data,null,2))}</pre>` : "";
      const detail = model.hasDetails ? `<section class="entry-detail-panel"${isOpen ? "" : " hidden"}><div class="details-grid">${detailRows}</div>${payload}</section>` : "";
      const toggle = model.hasDetails ? `<button class="entry-toggle" type="button" aria-label="${isOpen ? "Скрыть" : "Показать"} детали события" aria-expanded="${isOpen}">${entryChevron(isOpen)}</button>` : "";
      return `<article class="entry ${escape(entry.level)}${isOpen ? " is-expanded" : ""}" data-entry-id="${escape(entry.id)}" data-has-details="${model.hasDetails ? "true" : "false"}"${model.hasDetails ? ` tabindex="0" role="button" aria-expanded="${isOpen}"` : ""}><time>${time}</time><span class="level">${escape(levels[entry.level]||entry.level)}</span><span class="category">${escape(categories[entry.category]||entry.category)}</span><div class="message"><strong>${escape(entry.message||entry.action)}</strong>${rowContext ? `<span class="row-context">${escape(rowContext)}</span>` : ""}</div>${toggle}${detail}</article>`;
    }).join("");
  }
  async function refresh() {
    if (!api) return;
    summary = await api.get();
    const entries = await api.list(currentFilters());
    controls.enabled.checked = Boolean(summary.settings.enabled);
    controls.persist.checked = Boolean(summary.settings.persistToFile);
    controls.level.value = summary.settings.level;
    controls.persist.disabled = !summary.settings.enabled;
    controls.level.disabled = !summary.settings.enabled;
    byId("metrics").innerHTML = `<span>Сеанс <b>${summary.total||0}</b></span><span>В списке <b>${entries.length}</b></span><span>Ошибки <b>${summary.counts?.error||0}</b></span><span>Важное <b>${summary.counts?.important||0}</b></span><span>Диагностика <b>${summary.counts?.diagnostic||0}</b></span>`;
    const fileActive = summary.settings.enabled && summary.settings.persistToFile;
    byId("persistenceDot").classList.toggle("off", !fileActive);
    byId("persistenceText").textContent = !summary.settings.enabled ? "Сбор журнала выключен" : summary.settings.persistToFile ? "Запись в файл приложения включена" : "Только память текущего сеанса";
    byId("storagePath").textContent = summary.settings.enabled && summary.settings.persistToFile ? (summary.logsDirectory || "") : "";
    lastRefreshAt = Date.now();
    render(entries);
  }
  function schedule() { clearTimeout(refreshTimer); refreshTimer = setTimeout(() => refresh().catch(console.error), 60); }
  async function updateSettings(patch) { await api.updateSettings(patch); await refresh(); }
  controls.enabled.addEventListener("change", () => updateSettings({enabled:controls.enabled.checked}).catch(console.error));
  controls.persist.addEventListener("change", () => updateSettings({persistToFile:controls.persist.checked}).catch(console.error));
  controls.level.addEventListener("change", () => updateSettings({level:controls.level.value}).catch(console.error));
  [controls.search,controls.filterLevel,controls.filterCategory].forEach(control => control.addEventListener(control===controls.search?"input":"change",schedule));
  byId("refresh").addEventListener("click", () => refresh().catch(console.error));
  byId("runDiagnostics").addEventListener("click", async () => {
    const checks = selectedDiagnosticChecks();
    if (!checks.length) {
      renderDiagnosticResults({error:"Выберите хотя бы одну проверку."});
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
      renderDiagnosticResults({error:error?.message || "Не удалось выполнить диагностику."});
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
    if (toggle) { toggle.innerHTML = entryChevron(open); toggle.setAttribute("aria-expanded", String(open)); toggle.setAttribute("aria-label", open ? "Скрыть детали события" : "Показать детали события"); }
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
  api?.onCodeMapDiagnosticsProgress?.(progress => {
    if (diagnosticsRunning) renderDiagnosticResults(progress);
  });
  setInterval(() => { if (!document.hidden && Date.now()-lastRefreshAt > 1500) refresh().catch(()=>{}); }, 2000);
  refresh().catch(console.error);
})();
