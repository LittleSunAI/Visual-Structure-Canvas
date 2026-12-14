"use strict";

(()=>{
  const api=window.desktopAPI;
  if(!api)return;
  const shouldScheduleAutosave=window.ProjectSaveStatus?.shouldScheduleAutosave||((snapshot,lastAutosaveHash)=>Boolean(snapshot)&&snapshot!==lastAutosaveHash);
  const SAFE_MODE=new URLSearchParams(window.location.search).get("safeMode")==="1";
  const AUTOSAVE_DELAY_MS=window.ProjectSaveStatus?.AUTOSAVE_DELAY_MS||5*60*1000;
  const SOURCE_DRAFT_DELAY_MS=window.ProjectSaveStatus?.SOURCE_DRAFT_DELAY_MS||15*1000;
  const HISTORY_MAX_BYTES=SAFE_MODE?16*1024*1024:32*1024*1024;
  const HISTORY_MIN_ENTRIES=2;
  const HISTORY_CAPTURE_DELAY_MS=SAFE_MODE?10*1000:2*1000;
  const escapeHtml=value=>String(value??"").replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);
  const formatNumber=value=>(Number(value)||0).toLocaleString("ru-RU");
  const isEditable=target=>Boolean(target?.closest?.("input,textarea,select,[contenteditable=true],.monaco-editor"));
  let projectRoot="",durableProjectJson="",autosaveTimer=null,autosaveInFlight=null,sourceTimer=null,sourceSaveInFlight=null,sourceWriteLane=Promise.resolve(),sourceDraftGeneration=0,pendingSourceDraft=null,suppressCapture=false,lastAutosaveHash="";
  let undoStack=[],undoIndex=-1,captureTimer=null,captureIdleHandle=null;

  const toolbar=document.querySelector(".toolbar"),saveButton=document.getElementById("saveProject"),moreMenu=document.querySelector(".toolbar-menu.more .toolbar-popover");
  const status=document.createElement("span");status.className="productivity-status";status.dataset.state="saved";status.textContent="Сохранено";status.setAttribute("aria-hidden","true");
  saveButton?.append(status);
  const setStatus=(text,state="saved",key)=>{status.textContent=text;status.dataset.state=state;status.title=text;if(saveButton){saveButton.dataset.saveState=state;saveButton.title=`Сохранить проект · ${text}`;saveButton.setAttribute("aria-label",`Сохранить проект. ${text}`);}const i18n=window.CanvasI18n;if(i18n?.getState().applied){i18n.bind(status,'saveStatus.'+key);i18n.bind(status,'saveStatus.'+key,{attribute:'title'});const args=()=>({status:i18n.t('saveStatus.'+key)});if(saveButton){i18n.bind(saveButton,'saveStatus.buttonTitle',{attribute:'title',args});i18n.bind(saveButton,'saveStatus.buttonAria',{attribute:'aria-label',args});}}};
  setStatus("Сохранено","saved","saved");
  const menuAction=(id,label,key)=>{
    const button=document.createElement("button");
    button.id=id;button.type="button";button.textContent=label;moreMenu?.prepend(button);
    window.CanvasI18n?.bind(button,'shell.menu.'+key);
    return button;
  };
  const gitButton=menuAction("openGitChanges","Что изменилось","changes");
  const historyButton=menuAction("openActionHistory","История и восстановление","history");
  const commandsButton=menuAction("openCommandPalette","Палитра команд","commands");
  const helpButton=menuAction("openShortcutHelp","Горячие клавиши","shortcuts");
  const aboutButton=menuAction("openAboutRelease","О программе и обновления","aboutRelease");
  const aiSafetyButton=menuAction("openAiSafetySettings","Безопасность и лимиты ИИ","aiSafety");
  const accountSwitchButton=menuAction("openAccountSwitch","Аккаунты Codex","accounts");
  const emergencyCloseButton=menuAction("emergencyCloseCanvas","Закрыть Canvas сейчас","emergencyClose");
  emergencyCloseButton.title="Прервать ожидание остановки и закрыть Canvas";
  window.CanvasI18n?.bind(emergencyCloseButton,'shell.menu.emergencyCloseTitle',{attribute:'title'});
  emergencyCloseButton.addEventListener("click",()=>void api.closeAction("force"));
  api.release.onUpdateStatus?.(value=>{if(value?.status==="downloaded")toast("Обновление загружено. Оно установится после закрытия программы.");});

  function closeOverlay(overlay,value=null){
    if(!overlay?.isConnected)return;
    overlay.dispatchEvent(new CustomEvent("productivity-close",{detail:value}));overlay.remove();
  }
  function dialog({title,subtitle="",wide=false,body="",footer=""}){
    const overlay=document.createElement("div");overlay.className="productivity-overlay";overlay.innerHTML=`<section class="productivity-dialog${wide?" wide":""}" role="dialog" aria-modal="true" aria-labelledby="productivityDialogTitle"><header><div><h2 id="productivityDialogTitle">${escapeHtml(title)}</h2>${subtitle?`<p>${escapeHtml(subtitle)}</p>`:""}</div><button type="button" data-close aria-label="Закрыть">×</button></header><div class="productivity-dialog-body">${body}</div>${footer?`<footer>${footer}</footer>`:""}</section>`;
    overlay.addEventListener("pointerdown",event=>{if(event.target===overlay)closeOverlay(overlay);});
    overlay.querySelector("[data-close]")?.addEventListener("click",()=>closeOverlay(overlay));
    document.body.appendChild(overlay);overlay.querySelector("button,input,select")?.focus();return overlay;
  }
  function confirmDialog(options,{cancelOnProjectOpen=false,allowWorkspaceNavigation=false}={}){return new Promise(resolve=>{
    const overlay=dialog(options);let settled=false;
    const position=()=>{overlay.style.top=Math.ceil(document.querySelector(".toolbar")?.getBoundingClientRect().bottom||0)+"px";};
    const cleanup=()=>{window.removeEventListener("vsc-project-opened",abort);window.removeEventListener("vsc-workspace-navigation-requested",abort);window.removeEventListener("resize",position);};
    const finish=value=>{if(settled)return;settled=true;cleanup();resolve(value);closeOverlay(overlay,value);},abort=()=>finish(null);
    if(cancelOnProjectOpen)window.addEventListener("vsc-project-opened",abort,{once:true});
    if(allowWorkspaceNavigation){position();overlay.querySelector("[role=dialog]")?.setAttribute("aria-modal","false");window.addEventListener("resize",position);window.addEventListener("vsc-workspace-navigation-requested",abort,{once:true});}
    overlay.addEventListener("productivity-close",()=>{if(!settled){settled=true;cleanup();resolve(null);}},{once:true});
    overlay.querySelectorAll("[data-result]").forEach(button=>button.addEventListener("click",()=>finish(button.dataset.result)));
  });}

  function stableSnapshot(value=null){
    try{const snapshot=value===null?projectSnapshot():typeof value==="string"?JSON.parse(value):structuredClone(value);delete snapshot.exportedAt;return JSON.stringify(snapshot,null,2);}catch(error){return "";}
  }
  function currentSnapshot(){return stableSnapshot();}
  function captureHistory({force=false}={}){
    if(suppressCapture||!projectRoot)return;
    const snapshot=currentSnapshot();if(!snapshot)return;
    if(!force&&undoStack[undoIndex]===snapshot)return;
    if(undoIndex<undoStack.length-1)undoStack=undoStack.slice(0,undoIndex+1);
    undoStack.push(snapshot);if(undoStack.length>20)undoStack.shift();
    let bytes=undoStack.reduce((sum,item)=>sum+item.length*2,0);while(undoStack.length>HISTORY_MIN_ENTRIES&&bytes>HISTORY_MAX_BYTES){bytes-=undoStack[0].length*2;undoStack.shift();}
    undoIndex=undoStack.length-1;
    scheduleAutosave(snapshot);
  }
  function cancelCapture(){clearTimeout(captureTimer);captureTimer=null;if(captureIdleHandle!==null){if(window.cancelIdleCallback)window.cancelIdleCallback(captureIdleHandle);else clearTimeout(captureIdleHandle);}captureIdleHandle=null;}
  function scheduleCapture(){cancelCapture();captureTimer=setTimeout(()=>{captureTimer=null;if(window.requestIdleCallback)captureIdleHandle=window.requestIdleCallback(()=>{captureIdleHandle=null;captureHistory();},{timeout:SAFE_MODE?10_000:4_000});else captureIdleHandle=setTimeout(()=>{captureIdleHandle=null;captureHistory();},0);},HISTORY_CAPTURE_DELAY_MS);}
  function startAutosave(reason="idle"){
    if(autosaveInFlight)return autosaveInFlight;
    const snapshot=currentSnapshot();
    if(!projectRoot||!api.recovery||suppressCapture||!snapshot||snapshot===lastAutosaveHash)return Promise.resolve({saved:true,unchanged:true,snapshot});
    const targetProject=projectRoot;
    setStatus(reason==="before-close"?"Сохраняем последние изменения…":"Автосохранение…","saving",(reason==="before-close"?"lastSaving":"autosaving"));
    const operation=(async()=>{
      const result=await api.recovery.saveSnapshot({projectJson:snapshot,reason});
      if(projectRoot===targetProject){lastAutosaveHash=snapshot;setStatus(reason==="before-close"?"Последние изменения сохранены":result.saved?"Автосохранено":"Без изменений","draft",(reason==="before-close"?"lastSaved":(result.saved?"autosaved":"unchanged")));}
      return {saved:true,result,snapshot};
    })().catch(error=>{if(projectRoot===targetProject)setStatus("Ошибка автосохранения","error","autosaveError");throw error;});
    autosaveInFlight=operation;
    operation.finally(()=>{if(autosaveInFlight===operation){autosaveInFlight=null;if(projectRoot===targetProject&&currentSnapshot()!==lastAutosaveHash)scheduleAutosave();}}).catch(()=>{});
    return operation;
  }
  async function autosave(){try{await startAutosave("idle");}catch(error){} }
  async function flushProjectSnapshot(reason="before-close"){
    clearTimeout(autosaveTimer);autosaveTimer=null;cancelCapture();
    if(!projectRoot||!api.recovery)return {saved:true,skipped:true};
    while(true){
      if(autosaveInFlight){await autosaveInFlight;continue;}
      const snapshot=currentSnapshot();
      if(!snapshot)throw new Error("Не удалось подготовить состояние проекта для сохранения.");
      if(snapshot!==lastAutosaveHash){await startAutosave(reason);continue;}
      if(reason==="before-close"&&snapshot!==durableProjectJson){
        const result=await api.recovery.saveSnapshot({projectJson:snapshot,reason});
        return {saved:true,result,snapshot};
      }
      if(reason==="before-close"&&snapshot===durableProjectJson){
        // A draft which the user left for later is older than the state being
        // closed now. Preserve it in recovery history, but stop presenting it
        // as the current crash draft after a confirmed normal close.
        const result=await api.recovery.markDurable(durableProjectJson,{clearDraftBefore:new Date().toISOString()});
        return {saved:true,unchanged:true,result,snapshot};
      }
      return {saved:true,unchanged:true,snapshot};
    }
  }
  function scheduleAutosave(knownSnapshot=null){
    const snapshot=knownSnapshot||currentSnapshot();
    if(!shouldScheduleAutosave(snapshot,lastAutosaveHash)){clearTimeout(autosaveTimer);autosaveTimer=null;const durable=snapshot===durableProjectJson;setStatus(durable?"Сохранено":"Автосохранено",durable?"saved":"draft",(durable?"saved":"autosaved"));return;}
    setStatus("Есть изменения","dirty","dirty");
    if(autosaveTimer!==null)return;
    autosaveTimer=setTimeout(()=>{autosaveTimer=null;void autosave();},AUTOSAVE_DELAY_MS);
  }
  function restoreSnapshot(snapshot,{message="Состояние восстановлено"}={}){
    try{suppressCapture=true;state=JSON.parse(snapshot);clearSelection();renderNodes();updateTransform();suppressCapture=false;scheduleAutosave();toast(message);return true;}
    catch(error){suppressCapture=false;toast("Не удалось восстановить состояние.","error");return false;}
  }
  function undo(){if(undoIndex<=0)return;undoIndex--;restoreSnapshot(undoStack[undoIndex],{message:"Действие отменено"});}
  function redo(){if(undoIndex>=undoStack.length-1)return;undoIndex++;restoreSnapshot(undoStack[undoIndex],{message:"Действие возвращено"});}

  const originalRenderNodes=renderNodes;
  const originalRenderConnections=renderConnections;
  renderNodes=function(...args){const result=originalRenderNodes.apply(this,args);enhanceCanvasFocus();scheduleCapture();return result;};
  renderConnections=function(...args){const result=originalRenderConnections.apply(this,args);scheduleCapture();return result;};
  function enhanceCanvasFocus(){
    document.querySelectorAll(".node").forEach(element=>{if(element.tabIndex<0)element.tabIndex=0;if(!element.hasAttribute("role"))element.setAttribute("role","button");});
  }
  enhanceCanvasFocus();

  let projectOpenGeneration=0,recoveryNavigationIntent=0;
  window.addEventListener("vsc-workspace-navigation-requested",()=>{recoveryNavigationIntent+=1;});
  async function inspectRecovery(expectedGeneration){
    const expectedNavigationIntent=recoveryNavigationIntent;
    const stillCurrent=()=>expectedGeneration===projectOpenGeneration&&expectedNavigationIntent===recoveryNavigationIntent;
    if(!projectRoot)return;
    const report=await api.recovery.inspect({durableProjectJson});
    if(!stillCurrent())return;
    if(!report.recoverable){if(report.corruptCurrent)toast("Последний аварийный снимок повреждён и не может быть восстановлен.","error");return;}
    const recoveryMessage=report.fallbackUsed?"Последний снимок повреждён. Восстановлена предыдущая исправная версия.":"Последняя рабочая версия восстановлена";
    const entry=await api.recovery.read(report.draft.id);
    if(!stillCurrent()||!entry?.projectJson)return;
    const draftRevision=Number(JSON.parse(entry.projectJson).canvasRevision),durableRevision=Number(JSON.parse(durableProjectJson).canvasRevision);
    const revisionConflict=Number.isInteger(draftRevision)&&Number.isInteger(durableRevision)&&draftRevision<durableRevision;
    if(report.draft?.reason==="before-close"&&!revisionConflict){
      lastAutosaveHash=stableSnapshot(entry.projectJson);
      if(restoreSnapshot(entry.projectJson,{message:recoveryMessage})){captureHistory({force:true});setStatus("Автосохранено","draft","autosaved");window.dispatchEvent(new CustomEvent("vsc-project-recovery-restored"));}
      return;
    }
    const choice=await confirmDialog({title:revisionConflict?"Черновик и проект изменились отдельно":report.abnormalSession?"Восстановить проект после прошлого запуска?":"Найден более новый черновик",subtitle:revisionConflict?"Черновик создан на более старой версии. Основной проект сохранён, черновик остаётся доступен в истории.":"Основной файл проекта не изменён — восстановление сначала откроется только в программе.",body:`<div class="productivity-card productivity-warning"><h3>Аварийный черновик</h3><p>Сохранён: ${escapeHtml(new Date(report.draft.savedAt).toLocaleString("ru-RU"))}</p><p>${revisionConflict?"Вы можете продолжить с текущим проектом или открыть черновик для просмотра. Автоматически перезаписывать новый проект нельзя.":"Можно открыть его, оставить на потом или удалить только аварийную копию."}</p></div>`,footer:revisionConflict?'<button data-result="later">Продолжить с текущим проектом</button><button class="primary" data-result="restore">Открыть черновик</button>':'<button data-result="discard">Удалить черновик</button><button data-result="later">Позже</button><button class="primary" data-result="restore">Восстановить</button>'},{cancelOnProjectOpen:true,allowWorkspaceNavigation:true});
    if(!stillCurrent())return;
    if(choice==="restore"&&restoreSnapshot(entry.projectJson,{message:revisionConflict?"Открыт черновик предыдущей версии; основной проект не перезаписан.":report.fallbackUsed?recoveryMessage:"Черновик восстановлен. Для постоянной записи нажмите «Сохранить проект»."})){captureHistory({force:true});window.dispatchEvent(new CustomEvent("vsc-project-recovery-restored",{detail:{revisionConflict}}));}
    if(choice==="discard"){await api.recovery.discard();setStatus("Сохранено","saved","saved");}
  }
  window.addEventListener("vsc-project-opened",event=>{event.detail.durableProjectJson=stableSnapshot(event.detail.durableProjectJson)||currentSnapshot();});
  window.addEventListener("vsc-project-saved",event=>{event.detail.projectJson=stableSnapshot(event.detail.projectJson)||currentSnapshot();});
  window.addEventListener("vsc-project-opened",event=>{
    clearTimeout(autosaveTimer);clearTimeout(sourceTimer);cancelCapture();sourceDraftGeneration+=1;pendingSourceDraft=null;projectRoot=event.detail.projectRoot;durableProjectJson=event.detail.durableProjectJson||"";lastAutosaveHash=durableProjectJson;const opened=currentSnapshot();undoStack=opened?[opened]:[];undoIndex=undoStack.length-1;setStatus("Сохранено","saved","saved");const openedProjectRoot=projectRoot,openedGeneration=++projectOpenGeneration;void inspectRecovery(openedGeneration).catch(()=>{}).finally(()=>{if(openedGeneration===projectOpenGeneration)window.dispatchEvent(new CustomEvent("vsc-project-recovery-settled",{detail:{projectRoot:openedProjectRoot}}));});
  });
  window.addEventListener("vsc-project-saved",async event=>{durableProjectJson=event.detail.projectJson||currentSnapshot();lastAutosaveHash=durableProjectJson;if(!event.detail.durableAcknowledged)await api.recovery.markDurable(durableProjectJson);setStatus("Сохранено","saved","saved");captureHistory({force:true});});
  function startSourceDraftSave(){
    if(sourceSaveInFlight)return sourceSaveInFlight;
    const draft=pendingSourceDraft;if(!draft)return Promise.resolve({saved:true,unchanged:true});pendingSourceDraft=null;const targetProject=projectRoot;
    const operation=sourceWriteLane.then(()=>projectRoot===targetProject?api.recovery.saveSourceDraft({relativePath:draft.relativePath,content:draft.content}):{saved:false,skipped:true}).then(result=>{if(projectRoot===targetProject&&draft.generation===sourceDraftGeneration)setStatus("Черновик кода сохранён","draft","sourceDraftSaved");return {saved:true,result};}).catch(error=>{if(projectRoot===targetProject&&draft.generation===sourceDraftGeneration)setStatus("Ошибка черновика кода","error","sourceDraftError");throw error;});
    sourceWriteLane=operation.catch(()=>{});
    sourceSaveInFlight=operation;operation.finally(()=>{if(sourceSaveInFlight===operation)sourceSaveInFlight=null;}).catch(()=>{});return operation;
  }
  async function flushSourceDraft(){
    clearTimeout(sourceTimer);sourceTimer=null;
    if(typeof codeMapEditorIsDirty!=="undefined"&&codeMapEditorIsDirty&&codeMapActiveFile)pendingSourceDraft={relativePath:codeMapActiveFile,content:codeMapEditorValue(),generation:++sourceDraftGeneration};
    return drainPendingSourceDrafts();
  }
  async function drainPendingSourceDrafts(){
    while(sourceSaveInFlight||pendingSourceDraft){if(sourceSaveInFlight)await sourceSaveInFlight;else await startSourceDraftSave();}
    return {saved:true};
  }
  async function flushBeforeClose(){
    const [projectResult]=await Promise.all([flushProjectSnapshot("before-close"),flushSourceDraft()]);
    return projectResult;
  }
  window.addEventListener("vsc-source-dirty",event=>{
    clearTimeout(sourceTimer);sourceTimer=null;sourceDraftGeneration+=1;if(!event.detail.dirty){pendingSourceDraft=null;setStatus("Сохранено","saved","saved");return;}pendingSourceDraft={relativePath:event.detail.relativePath,content:event.detail.content,generation:sourceDraftGeneration};setStatus("Код изменён","dirty","sourceDirty");
    sourceTimer=setTimeout(()=>{sourceTimer=null;void flushSourceDraft().catch(()=>{});},SOURCE_DRAFT_DELAY_MS);
  });
  window.addEventListener("vsc-source-opened",async event=>{
    await drainPendingSourceDrafts().catch(()=>{});
    const draft=await api.recovery.readSourceDraft({relativePath:event.detail.relativePath,currentHash:event.detail.currentHash});if(!draft)return;
    const choice=await confirmDialog({title:"Найден черновик исходного файла",subtitle:event.detail.relativePath,body:`<div class="productivity-card productivity-warning"><h3>Несохранённый текст</h3><p>Аварийная копия создана ${escapeHtml(new Date(draft.savedAt).toLocaleString("ru-RU"))}.</p><p>Восстановление заполнит редактор, но не перезапишет файл без команды сохранения.</p></div>`,footer:'<button data-result="discard">Удалить черновик</button><button data-result="later">Позже</button><button class="primary" data-result="restore">Восстановить текст</button>'});
    if(choice==="restore"&&codeMapActiveFile===draft.relativePath){setCodeMapEditorValue(draft.content);codeMapEditorIsDirty=codeMapEditorValue()!==codeMapEditorOriginal;updateCodeMapEditorUi();setStatus("Черновик кода восстановлен","draft","sourceRestored");}
    if(choice==="discard")await api.recovery.discardSourceDraft(draft.relativePath);
  });
  window.addEventListener("blur",()=>{if(typeof codeMapEditorIsDirty!=="undefined"&&codeMapEditorIsDirty)void flushSourceDraft().catch(()=>{});});
  document.addEventListener("visibilitychange",()=>{if(document.visibilityState==="hidden"&&typeof codeMapEditorIsDirty!=="undefined"&&codeMapEditorIsDirty)void flushSourceDraft().catch(()=>{});});
  window.addEventListener("vsc-source-saved",event=>{
    clearTimeout(sourceTimer);sourceTimer=null;const generation=++sourceDraftGeneration,targetProject=projectRoot;pendingSourceDraft=null;
    const discard=sourceWriteLane.then(()=>projectRoot===targetProject?api.recovery.discardSourceDraft(event.detail.relativePath):{discarded:false,skipped:true});sourceWriteLane=discard.catch(()=>{});
    void discard.then(()=>{if(projectRoot===targetProject&&generation===sourceDraftGeneration)setStatus("Код сохранён","saved","sourceSaved");}).catch(()=>{});
  });

  async function showHistory(){
    if(!projectRoot){toast("Сначала откройте проект.","error");return;}
    const report=await api.recovery.inspect({durableProjectJson});
    const items=report.history.map(item=>`<button class="productivity-row" data-history-id="${escapeHtml(item.id)}"><span>${escapeHtml(new Date(item.savedAt).toLocaleString("ru-RU"))}</span><small>${escapeHtml(item.reason||"изменение")}</small></button>`).join("")||'<p>Сохранённых состояний пока нет.</p>';
    const overlay=dialog({title:"История и восстановление",subtitle:"Три циклических аварийных checkpoint. Явное сохранение проекта ими не удаляется.",body:`<div class="productivity-grid"><div class="productivity-card"><h3>Быстрая отмена</h3><p>В этой сессии: ${undoStack.length} состояний.</p><button data-undo ${undoIndex<=0?"disabled":""}>Отменить</button> <button data-redo ${undoIndex>=undoStack.length-1?"disabled":""}>Вернуть</button></div><div class="productivity-card"><h3>Аварийная копия</h3><p>${report.recoverable?"Есть более новое состояние.":"Основной проект и черновик согласованы."}</p></div></div><h3>Автоматические checkpoint</h3><div class="productivity-list">${items}</div>`});
    overlay.querySelector("[data-undo]")?.addEventListener("click",()=>{undo();closeOverlay(overlay);});overlay.querySelector("[data-redo]")?.addEventListener("click",()=>{redo();closeOverlay(overlay);});
    overlay.querySelectorAll("[data-history-id]").forEach(button=>button.addEventListener("click",async()=>{const entry=await api.recovery.read(button.dataset.historyId);if(entry?.projectJson&&restoreSnapshot(entry.projectJson,{message:"Выбранное состояние восстановлено"}))closeOverlay(overlay);}));
  }

  function relatedImpact(filePath){
    try{
      const files=codeMapDocument?.files||[],symbols=codeMapDocument?.symbols||[],edges=codeMapDocument?.edges||[],file=files.find(item=>item.path===filePath);if(!file)return [];
      const ids=new Set([file.id,...symbols.filter(item=>item.filePath===filePath).map(item=>item.id)]),related=new Set();
      for(const edge of edges){const other=ids.has(edge.from)?edge.to:ids.has(edge.to)?edge.from:null;if(!other)continue;const symbol=symbols.find(item=>item.id===other),target=files.find(item=>item.id===other)||files.find(item=>item.path===symbol?.filePath);if(target?.path&&target.path!==filePath)related.add(target.path);}
      return [...related].slice(0,12);
    }catch(error){return [];}
  }
  async function showGitChanges(){
    if(!projectRoot){toast("Сначала откройте проект.","error");return;}
    const host=document.getElementById("viewport"),existing=document.getElementById("gitChangesWorkspace");if(existing){existing.remove();return;}
    const refs=await api.git.refs();if(!refs.available){toast("В этой папке нет Git-репозитория или Git недоступен.","error");return;}
    const workspace=document.createElement("section");workspace.id="gitChangesWorkspace";workspace.className="git-workspace";workspace.innerHTML=`<div class="git-toolbar"><strong>Что изменилось</strong><label>От <select data-git-base><option value="HEAD">HEAD (${escapeHtml(refs.head)})</option>${refs.refs.filter(ref=>ref!=="HEAD").map(ref=>`<option value="${escapeHtml(ref)}">${escapeHtml(ref)}</option>`).join("")}</select></label><button data-git-refresh>Обновить</button><button data-git-close>Вернуться к карте</button></div><div class="git-content"><div class="git-list"><div class="git-empty">Считываем изменения…</div></div><pre class="git-diff">Выберите изменённый файл.</pre></div>`;host.appendChild(workspace);
    const placeGit=()=>{const hostBox=host.getBoundingClientRect(),bounds=window.CanvasUiKit?.bounds(host,host);if(bounds){workspace.style.left=Math.max(0,bounds.left-hostBox.left)+"px";workspace.style.right=Math.max(0,hostBox.right-bounds.right)+"px";}};
    const gitResize=new ResizeObserver(()=>{if(workspace.isConnected)placeGit();else gitResize.disconnect();});gitResize.observe(host);for(const node of [document.getElementById("leftDivider"),document.getElementById("rightDivider")])if(node)gitResize.observe(node);placeGit();
    const list=workspace.querySelector(".git-list"),diff=workspace.querySelector(".git-diff"),base=workspace.querySelector("[data-git-base]"),gitToolbar=workspace.querySelector(".git-toolbar"),targetLabel=document.createElement("label"),target=document.createElement("select");target.dataset.gitTarget="";target.innerHTML=`<option value="">Рабочая копия</option>${refs.refs.map(ref=>`<option value="${escapeHtml(ref)}">${escapeHtml(ref)}</option>`).join("")}`;targetLabel.append("До ",target);gitToolbar.insertBefore(targetLabel,workspace.querySelector("[data-git-refresh]"));
    const commitButton=document.createElement("button");commitButton.type="button";commitButton.textContent="Коммит / тег…";commitButton.title="Сравнить с конкретным хешем коммита или тегом";gitToolbar.insertBefore(commitButton,workspace.querySelector("[data-git-refresh]"));commitButton.addEventListener("click",()=>{const value=prompt("Хеш коммита, тег или другая Git-ссылка","")?.trim();if(!value)return;const option=document.createElement("option");option.value=value;option.textContent=value;base.appendChild(option);base.value=value;void refresh();});
    const loadDiff=async(button,item)=>{workspace.querySelectorAll(".git-change").forEach(row=>row.classList.toggle("active",row===button));diff.textContent="Загрузка сравнения…";try{const result=await api.git.diff({base:base.value,target:target.value||null,filePath:item.path});const impact=relatedImpact(item.path);diff.textContent=`${item.path}\n${impact.length?`\nМожет затронуть: ${impact.join(", ")}\n`:""}\n${result.content||"Различия отсутствуют или файл пока не отслеживается."}`;}catch(error){diff.textContent=error.message;}};
    const refresh=async()=>{list.innerHTML='<div class="git-empty">Считываем изменения…</div>';try{const result=await api.git.summary({base:base.value,target:target.value||null});if(!result.changes.length){list.innerHTML='<div class="git-empty">Изменений относительно выбранной версии нет.</div>';diff.textContent="Выбранные версии совпадают.";return;}list.innerHTML="";for(const item of result.changes){const button=document.createElement("button");button.className="git-change";button.dataset.status=item.status;button.innerHTML=`<span class="git-change-status">${escapeHtml(item.status)}</span><span class="git-change-path">${escapeHtml(item.path)}${item.previousPath?`<small>${escapeHtml(item.previousPath)} →</small>`:""}</span>`;button.addEventListener("click",()=>void loadDiff(button,item));list.appendChild(button);}list.firstElementChild?.click();}catch(error){list.innerHTML=`<div class="git-empty">${escapeHtml(error.message)}</div>`;}};
    workspace.querySelector("[data-git-close]").addEventListener("click",()=>{gitResize.disconnect();workspace.remove();});workspace.querySelector("[data-git-refresh]").addEventListener("click",refresh);base.addEventListener("change",refresh);target.addEventListener("change",refresh);void refresh();
  }

  const commands=[
    {title:"Открыть проект",hint:"Ctrl+O",run:()=>document.getElementById("openProject")?.click()},
    {title:"Сохранить проект",hint:"Ctrl+S",run:()=>saveProject()},
    {title:"Отменить действие",hint:"Ctrl+Z",run:undo},
    {title:"Вернуть действие",hint:"Ctrl+Y",run:redo},
    {title:"Что изменилось (Git)",hint:"",run:showGitChanges},
    {title:"История и восстановление",hint:"",run:showHistory},
    {title:"Карта идей",hint:"",run:()=>document.getElementById("ideaMapView")?.click()},
    {title:"Карта кода",hint:"",run:()=>document.getElementById("codeMapView")?.click()},
    {title:"Проработка идей",hint:"",run:()=>document.getElementById("ideaArchitectView")?.click()},
    {title:"Внедрение",hint:"",run:()=>document.getElementById("projectWorkflowView")?.click()},
    {title:"Проверка проекта",hint:"",run:()=>document.getElementById("projectChecksView")?.click()},
    {title:"Центр управления",hint:"",run:()=>document.getElementById("workspaceControlCenterButton")?.click()},
    {title:"Ассистент",hint:"",run:()=>document.getElementById("advisorOpen")?.click()},
    {title:"Настройки интерфейса",hint:"",run:()=>document.getElementById("openInterfaceSettings")?.click()},
    {title:"Журнал",hint:"",run:()=>document.getElementById("openJournal")?.click()},
    {title:"О программе и обновления",hint:"",run:showAbout},
    {title:"Безопасность и лимиты ИИ",hint:"",run:showAiSafetySettings},
    {title:"Горячие клавиши",hint:"F1",run:showShortcuts}
  ];
  function showCommandPalette(){
    const overlay=document.createElement("div");overlay.className="productivity-overlay";overlay.innerHTML='<section class="productivity-dialog command-dialog" role="dialog" aria-modal="true"><input class="command-input" aria-label="Команда" placeholder="Введите команду…"><div class="command-results"></div></section>';document.body.appendChild(overlay);
    const input=overlay.querySelector("input"),results=overlay.querySelector(".command-results");let filtered=[],active=0;
    const render=()=>{const query=input.value.trim().toLowerCase();filtered=commands.filter(item=>item.title.toLowerCase().includes(query));active=Math.min(active,Math.max(0,filtered.length-1));results.innerHTML=filtered.map((item,index)=>`<button class="command-item${index===active?" active":""}" data-command="${index}"><span>${escapeHtml(item.title)}</span><small>${escapeHtml(item.hint)}</small></button>`).join("")||'<div class="git-empty">Команда не найдена.</div>';results.querySelectorAll("[data-command]").forEach(button=>button.addEventListener("click",()=>{const item=filtered[Number(button.dataset.command)];closeOverlay(overlay);item?.run();}));};
    input.addEventListener("input",()=>{active=0;render();});input.addEventListener("keydown",event=>{if(event.key==="ArrowDown"){active=Math.min(filtered.length-1,active+1);render();event.preventDefault();}else if(event.key==="ArrowUp"){active=Math.max(0,active-1);render();event.preventDefault();}else if(event.key==="Enter"){closeOverlay(overlay);filtered[active]?.run();}else if(event.key==="Escape")closeOverlay(overlay);});overlay.addEventListener("pointerdown",event=>{if(event.target===overlay)closeOverlay(overlay);});render();input.focus();
  }
  function showShortcuts(){dialog({title:"Горячие клавиши",subtitle:"Все основные действия доступны без мыши.",body:`<div class="productivity-list"><div class="productivity-row"><span>Палитра команд</span><kbd class="kbd">Ctrl Shift P</kbd></div><div class="productivity-row"><span>Сохранить</span><kbd class="kbd">Ctrl S</kbd></div><div class="productivity-row"><span>Отменить / вернуть</span><kbd class="kbd">Ctrl Z / Ctrl Y</kbd></div><div class="productivity-row"><span>Поиск в текущей области</span><kbd class="kbd">Ctrl F</kbd></div><div class="productivity-row"><span>Переместить выбранную капсулу</span><kbd class="kbd">Alt + стрелки</kbd></div><div class="productivity-row"><span>Закрыть окно или режим Git</span><kbd class="kbd">Esc</kbd></div></div>`});}
  async function showAbout(){
    const info=await api.release.info();const overlay=dialog({title:"О программе и обновления",subtitle:"Сведения о сборке и безопасная диагностика.",body:`<div class="productivity-grid"><div class="productivity-card"><h3>${escapeHtml(info.name)}</h3><div class="productivity-metric">${escapeHtml(info.version)}</div><p>Сборка: ${escapeHtml(info.build)} · канал ${escapeHtml(info.channel)}</p></div><div class="productivity-card"><h3>Среда</h3><p>Electron ${escapeHtml(info.electron)}</p><p>${escapeHtml(info.platform)} · схема индекса ${escapeHtml(info.indexSchema)}</p></div></div><div class="productivity-card" style="margin-top:10px"><h3>Пакет диагностики</h3><p>Содержит версии, системные показатели и технические ошибки. Исходники, тексты файлов и секреты не включаются.</p></div>`,footer:'<button data-support>Сохранить диагностику</button><button data-update>Проверить обновления</button><button class="primary" data-close-footer>Готово</button>'});
    overlay.querySelector("[data-close-footer]").addEventListener("click",()=>closeOverlay(overlay));overlay.querySelector("[data-support]").addEventListener("click",async()=>{const result=await api.release.exportSupport();if(!result.canceled)toast("Пакет диагностики сохранён");});overlay.querySelector("[data-update]").addEventListener("click",async event=>{event.currentTarget.disabled=true;try{const result=await api.release.checkUpdate();toast(result.message||"Проверка обновлений запущена");}catch(error){toast(`Не удалось проверить обновления: ${error.message}`,"error");}finally{event.currentTarget.disabled=false;}});
  }

  async function showAiSafetySettings(){
    const settings=await api.aiSafety.settings();
    const overlay=dialog({title:"Безопасность и лимиты ИИ",subtitle:"Эти правила проверяются до каждой расшифровки.",body:`<div class="productivity-grid"><label class="productivity-card"><h3>Одна операция</h3><input data-ai-operation type="number" min="1000" step="1000" value="${settings.operationTokenLimit}"><p>Максимальная оценка токенов одного запуска.</p></label><label class="productivity-card"><h3>За день</h3><input data-ai-daily type="number" min="1000" step="1000" value="${settings.dailyTokenLimit}"><p>Общий лимит всех проектов за день.</p></label><label class="productivity-card"><h3>На проект</h3><input data-ai-project type="number" min="1000" step="1000" value="${settings.projectTokenLimit}"><p>Накопительный контроль расхода проекта.</p></label><label class="productivity-card"><h3>Секреты</h3><span><input data-ai-block type="checkbox" ${settings.blockOnSecrets?"checked":""}> Требовать отдельное подтверждение</span><p>Ключи и пароли не отправляются молча.</p></label></div><label class="productivity-card" style="display:block;margin-top:10px"><h3>Дополнительные исключения</h3><textarea data-ai-exclusions rows="5" style="width:100%" placeholder="По одной маске или части пути на строку">${escapeHtml((settings.customExclusions||[]).join("\n"))}</textarea><p>Например: private/, *.fixture, generated/</p></label>`,footer:'<button data-ai-settings-cancel>Отмена</button><button class="primary" data-ai-settings-save>Сохранить правила</button>'});
    overlay.querySelector("[data-ai-settings-cancel]").addEventListener("click",()=>closeOverlay(overlay));overlay.querySelector("[data-ai-settings-save]").addEventListener("click",async()=>{await api.aiSafety.updateSettings({operationTokenLimit:Number(overlay.querySelector("[data-ai-operation]").value),dailyTokenLimit:Number(overlay.querySelector("[data-ai-daily]").value),projectTokenLimit:Number(overlay.querySelector("[data-ai-project]").value),blockOnSecrets:overlay.querySelector("[data-ai-block]").checked,customExclusions:overlay.querySelector("[data-ai-exclusions]").value.split(/\r?\n/)});closeOverlay(overlay);toast("Правила безопасности ИИ сохранены");});
  }

  function aiPreflightPresentation(report,requestedKind=""){
    const kind=requestedKind||(
      report?.mode==="chat"?"message":
      report?.mode==="managed-task"?"task":
      "description"
    );
    if(kind==="message")return {
      kind,
      title:"Перед отправкой в Codex",
      subtitle:"Проверьте предупреждения безопасности перед отправкой сообщения.",
      primary:"Отправить",
      includedTitle:"Будет отправлено",
      includedUnit:"элемент",
      excludedTitle:"Требует внимания",
      excludedHint:"Вложения или данные, отмеченные правилами безопасности.",
      autoApprove:window.AiPreflightPolicy.shouldAutoApprove(report)
    };
    if(kind==="task")return {
      kind,
      title:"Перед запуском задачи",
      subtitle:"Проверьте объём проектного контекста и предупреждения перед передачей умной памяти.",
      primary:"Запустить задачу",
      includedTitle:"Будет доступно задаче",
      includedUnit:"файл",
      excludedTitle:"Исключено",
      excludedHint:"Служебные каталоги, секретные типы, пользовательские маски и слишком большие файлы.",
      autoApprove:window.AiPreflightPolicy.shouldAutoApprove(report)
    };
    return {
      kind:"description",
      title:"Перед запуском расшифровки",
      subtitle:"Проверьте объём, исключения и возможные секреты до отправки.",
      primary:"Запустить",
      includedTitle:"Будет обработано",
      includedUnit:"файл",
      excludedTitle:"Исключено",
      excludedHint:"Секретные типы, служебные каталоги, пользовательские маски и слишком большие файлы.",
      autoApprove:false
    };
  }
  function pluralizedCount(value,unit){
    const count=Math.max(0,Number(value)||0),last=count%10,lastTwo=count%100;
    if(unit==="элемент")return `${formatNumber(count)} ${last===1&&lastTwo!==11?"элемент":last>=2&&last<=4&&(lastTwo<10||lastTwo>=20)?"элемента":"элементов"}`;
    return `${formatNumber(count)} ${last===1&&lastTwo!==11?"файл":last>=2&&last<=4&&(lastTwo<10||lastTwo>=20)?"файла":"файлов"}`;
  }
  async function reviewAiPreflight(report,requestedKind=""){
    const presentation=aiPreflightPresentation(report,requestedKind);
    if(presentation.autoApprove)return {confirmed:false,automatic:true};
    const included=Array.isArray(report?.included)?report.included:[],excluded=Array.isArray(report?.excluded)?report.excluded:[],secrets=Array.isArray(report?.secrets)?report.secrets:[],limitWarnings=Array.isArray(report?.limitWarnings)?report.limitWarnings:[];
    const extensionRows=Object.entries(report?.extensions||{}).sort((a,b)=>b[1]-a[1]).slice(0,12).map(([ext,count])=>`<span class="badge">${escapeHtml(ext)} · ${count}</span>`).join(" ");
    const secretRows=secrets.map(item=>`<div class="productivity-row"><span>${escapeHtml(item.path)}</span><small>${escapeHtml(item.type)}</small></div>`).join("");
    return new Promise(resolve=>{
      const overlay=dialog({title:presentation.title,subtitle:presentation.subtitle,body:`<div class="productivity-grid"><div class="productivity-card"><h3>${presentation.includedTitle}</h3><div class="productivity-metric">${pluralizedCount(included.length,presentation.includedUnit)}</div><p>${extensionRows||"Только текст сообщения"}</p></div><div class="productivity-card"><h3>Оценка объёма</h3><div class="productivity-metric">≈ ${formatNumber(report?.estimatedTokens||0)} токенов</div><p>Вход: ${formatNumber(report?.estimatedInputTokens||0)} · ответ: ${formatNumber(report?.estimatedOutputTokens||0)}</p><p>${escapeHtml(report?.modelId||"модель по умолчанию")} · ${escapeHtml(report?.reasoningEffort||"reasoning по умолчанию")}</p></div><div class="productivity-card${excluded.length?" productivity-warning":""}"><h3>${presentation.excludedTitle}</h3><div class="productivity-metric">${formatNumber(excluded.length)}</div><p>${presentation.excludedHint}</p></div><div class="productivity-card${report?.blocked?" productivity-warning":""}"><h3>Контроль</h3><div class="productivity-metric">${secrets.length?`${secrets.length} предупреждений`:"Без явных секретов"}</div><p>${limitWarnings.length?escapeHtml(limitWarnings.join(", ")):"Лимиты не превышены"}</p></div></div>${secretRows?`<h3>Возможные секреты</h3><div class="productivity-list">${secretRows}</div>`:""}${report?.blocked?'<label class="productivity-confirm"><input type="checkbox" data-ai-confirm> <span>Я проверил предупреждения и всё равно разрешаю эту операцию.</span></label>':""}`,footer:`<button data-ai-cancel>Отмена</button><button class="primary" data-ai-start>${presentation.primary}</button>`});
      let settled=false;const finish=value=>{if(settled)return;settled=true;resolve(value);closeOverlay(overlay);};overlay.addEventListener("productivity-close",()=>{if(!settled){settled=true;resolve(null);}},{once:true});overlay.querySelector("[data-ai-cancel]").addEventListener("click",()=>finish(null));const start=overlay.querySelector("[data-ai-start]"),confirm=overlay.querySelector("[data-ai-confirm]");if(report.blocked){start.disabled=true;confirm.addEventListener("change",()=>start.disabled=!confirm.checked);}start.addEventListener("click",()=>finish({confirmed:Boolean(confirm?.checked)}));
    });
  }
  const reviewMessagePreflight=report=>reviewAiPreflight(report,"message");
  const reviewManagedTaskPreflight=report=>reviewAiPreflight(report,"task");

  document.addEventListener("keydown",event=>{
    if(event.key==="Escape"){const git=document.getElementById("gitChangesWorkspace");if(git){git.remove();event.preventDefault();return;}const overlay=document.querySelector(".productivity-overlay");if(overlay){closeOverlay(overlay);event.preventDefault();return;}}
    if((event.ctrlKey||event.metaKey)&&event.shiftKey&&event.key.toLowerCase()==="p"){event.preventDefault();showCommandPalette();return;}
    if(event.key==="F1"){event.preventDefault();showShortcuts();return;}
    if(isEditable(event.target))return;
    const focusedNode=document.activeElement?.closest?.(".node");
    if(focusedNode&&event.key==="Enter"){focusedNode.click();event.preventDefault();return;}
    if(focusedNode&&!event.altKey&&["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key)){
      const origin=focusedNode.getBoundingClientRect(),ox=origin.left+origin.width/2,oy=origin.top+origin.height/2,candidates=[...document.querySelectorAll(".node")].filter(item=>item!==focusedNode&&item.offsetParent!==null).map(item=>{const box=item.getBoundingClientRect(),x=box.left+box.width/2,y=box.top+box.height/2,dx=x-ox,dy=y-oy;return {item,dx,dy,distance:Math.hypot(dx,dy)};}).filter(value=>event.key==="ArrowLeft"?value.dx<0:event.key==="ArrowRight"?value.dx>0:event.key==="ArrowUp"?value.dy<0:value.dy>0).sort((a,b)=>(event.key==="ArrowLeft"||event.key==="ArrowRight"?Math.abs(a.dy)-Math.abs(b.dy):Math.abs(a.dx)-Math.abs(b.dx))*.7+a.distance-b.distance);candidates[0]?.item.focus();event.preventDefault();return;
    }
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="o"){event.preventDefault();document.getElementById("openProject")?.click();return;}
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="s"){event.preventDefault();void saveProject();return;}
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="z"){event.preventDefault();undo();return;}
    if((event.ctrlKey||event.metaKey)&&(event.key.toLowerCase()==="y"||(event.shiftKey&&event.key.toLowerCase()==="z"))){event.preventDefault();redo();return;}
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="f"){event.preventDefault();(workspaceView==="code"?document.getElementById("codeMapFileSearch"):document.getElementById("paletteSearch"))?.focus();return;}
    if(event.altKey&&["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key)){
      const element=document.activeElement?.closest?.(".node[data-id]");if(!element)return;const node=state.nodes.find(item=>item.id===element.dataset.id);if(!node)return;const amount=event.shiftKey?40:8;node.x+=event.key==="ArrowLeft"?-amount:event.key==="ArrowRight"?amount:0;node.y+=event.key==="ArrowUp"?-amount:event.key==="ArrowDown"?amount:0;renderNodes();element.focus();event.preventDefault();
    }
  });
  gitButton?.addEventListener("click",()=>void showGitChanges());historyButton?.addEventListener("click",()=>void showHistory());commandsButton?.addEventListener("click",showCommandPalette);helpButton?.addEventListener("click",showShortcuts);aboutButton?.addEventListener("click",()=>void showAbout());aiSafetyButton?.addEventListener("click",()=>void showAiSafetySettings());accountSwitchButton?.addEventListener("click",()=>void api.accountSwitch.openWindow());
  window.ProductivitySuite={reviewAiPreflight,reviewMessagePreflight,reviewManagedTaskPreflight,showGitChanges,showHistory,showCommandPalette,showAiSafetySettings,showAbout,undo,redo,flushBeforeClose};
})();
