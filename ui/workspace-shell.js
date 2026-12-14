"use strict";

(() => {
  const api=window.desktopAPI?.workspace,bridge=window.VscWorkspaceBridge;
  if(!api||!bridge)return;
  const app=document.getElementById("appShell"),slots=document.getElementById("workspaceProjectSlots"),projectsSurface=document.getElementById("workspaceProjectsSurface"),centerSurface=document.getElementById("workspaceControlCenterSurface"),projectsList=document.getElementById("workspaceProjectsList"),centerOverview=document.getElementById("workspaceCenterOverview"),capacity=document.getElementById("workspaceCapacity"),titleLabel=document.getElementById("windowTitleBarLabel"),scope=document.getElementById("workspaceCenterScope");
  const projectAreas=[document.getElementById("leftSidebar"),document.querySelector(".workspace"),document.querySelector(".inspector")].filter(Boolean);
  let workspace=null,catalog=[],selectedSnapshot=null,selectedProjectReady=false,uiSessionRevision=null,uiSessionSaveQueue=Promise.resolve(),projectSelectionInFlight=null,transitionToken=0,centerSession=null;
  const uiSessionRevisions=new Map();
  const sessionKey=binding=>`${binding.projectId}:${binding.contextEpoch}`;
  const esc=value=>String(value??"").replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[char]);
  const commandId=prefix=>`${prefix}-${crypto.randomUUID()}`;
  const project=id=>catalog.find(item=>String(item.projectId)===String(id))||{projectId:id,displayName:id};
  const tr=(key,fallback,args={})=>window.CanvasI18n?.getState().applied?window.CanvasI18n.t('workspace.'+key,args):fallback;
  const bind=(node,key,options)=>{if(window.CanvasI18n?.getState().applied)window.CanvasI18n.bind(node,'workspace.'+key,options);};
  const ownedErrorKey=Symbol('workspace-error-key');
  const ownedError=(key,message)=>Object.assign(new Error(message),{[ownedErrorKey]:key});
  function showError(key,label,error){
    const detail=String(error?.message||error);
    const localeKey=error?.[ownedErrorKey];
    bridge.toast?.(`${label}: ${detail}`,"error",{key:"workspace.error."+key,
      args:localeKey?()=>({detail:tr(localeKey,detail)}):{detail}});
  }
  function localize(){
    for(const [selector,key]of [['header small','heading'],['#workspaceProjectsTitle','projects'],['header p','intro'],['#workspaceOpenProjectButton','openProject']])bind(projectsSurface.querySelector(selector),key);
    const selected=workspace?.selectedProjectId?project(workspace.selectedProjectId):null,name=selected?(selected.displayName||selected.name||selected.projectId):'';
    bind(titleLabel,name?'selected':'noProject',{args:{name}});bind(titleLabel,name?'current':'noProjectHelp',{attribute:'title',args:{name}});
    for(const button of slots.querySelectorAll('[data-workspace-project]')){const id=button.dataset.workspaceProject,entry=project(id),slot=workspace?.slots?.[id],name=entry.displayName||entry.name||id;bind(button,'projectTitle',{attribute:'title',args:()=>({name,status:statusText(slot)})});const close=button.querySelector('[data-workspace-close],[data-workspace-cancel]');bind(close,slot?.state==='closing'?'cancelCloseNamed':'closeNamed',{attribute:'aria-label',args:{name}});}
    if(!catalog.length){bind(projectsList.querySelector('h2'),'empty');bind(projectsList.querySelector('p'),'emptyHelp');}
    for(const button of projectsList.querySelectorAll('[data-project-open]')){const id=button.dataset.projectOpen,entry=project(id),card=button.closest('article'),isOpen=(workspace?.openProjectIds||[]).includes(id),slot=workspace?.slots?.[id],missing=workspace?.unavailableEntries?.find(item=>String(item.projectId)===id);bind(button,isOpen?'goTo':'open');if(!entry.sourceRoot)bind(card.querySelector('p'),'locationHidden');bind(card.querySelector('.workspace-card-status'),missing?'unavailable':isOpen?slot?.state==='closing'?'closing':slot?.state==='opening'?'opening':'opened':'inCatalog',{args:{reason:missing?.reason}});for(const [selector,key]of [['[data-project-cancel]','cancelClose'],['[data-project-close]','closeTab'],['[data-project-relocate]','relocate'],['[data-project-remove]','removeFromList']])bind(card.querySelector(selector),key);}
    bind(scope.querySelector('option[value="all"]'),'allProjects');
  }
  window.CanvasI18n?.subscribe(localize);localize();
  const initials=value=>String(value||"Проект").trim().split(/\s+/).slice(0,2).map(part=>part[0]).join("").toLocaleUpperCase("ru-RU").slice(0,2);
  const color=id=>`hsl(${[...String(id)].reduce((sum,char)=>sum+char.charCodeAt(0),0)%360} 42% 46%)`;
  const ownerNames={"ordinary-chat":"Обычный чат","smart-memory":"Умная память","project-workflow":"Проектная задача","idea-architect":"Проработка идеи","project-check":"Проверка проекта","experimental-testing":"Тестирование","project-cleanup":"Очистка проекта",auxiliary:"Фоновая операция"};
  const statusNames={"waiting-user":"Требует внимания",error:"Ошибка",unconfirmed:"Статус не подтверждён","ready-unread":"Готово, не просмотрено",pausing:"Приостанавливается",running:"Выполняется","queued-resource":"Ждёт ресурса","queued-capacity":"Ждёт ёмкости",paused:"На паузе",stopped:"Остановлено",completed:"Готово",idle:"Нет работы"};
  function setTransition(active){
    app.dataset.workspaceTransition=String(Boolean(active));for(const area of projectAreas)area.inert=Boolean(active);
    // Keep navigation available; only actions against the unconfirmed project
    // are unavailable until its binding and snapshot have been applied.
    for(const control of document.querySelectorAll(".toolbar button,.toolbar input,.toolbar select"))if(!control.closest(".workspace-view-switch"))control.inert=Boolean(active);
  }
  function showSurface(kind){
    // The Center is an independent native modal, never a Canvas surface.
    // Read legacy saved surface without replacing the selected project view.
    const underlying=kind==="control-center"?(workspace?.selectedProjectId?"project":"projects"):kind;
    projectsSurface.hidden=underlying!=="projects";centerSurface.hidden=true;app.dataset.workspaceSurface=underlying;
    window.dispatchEvent(new CustomEvent("vsc-workspace-surface",{detail:{kind:underlying}}));
  }
  function statusText(slot){if(slot?.state==="closing")return tr('closing','Закрывается — место ещё занято');if(slot?.state==="opening")return tr('opening','Открывается');return tr('opened','Открыт');}
  function renderBar(){
    const ids=workspace?.openProjectIds||[];
    slots.innerHTML=ids.map(id=>{const entry=project(id),slot=workspace.slots[id],name=entry.displayName||entry.name||id,closing=slot?.state==="closing";return `<button type="button" class="workspace-project-slot${closing?" is-closing":""}" data-workspace-project="${esc(id)}" aria-selected="${workspace.selectedProjectId===id}" title="${esc(name)} · ${esc(statusText(slot))}" style="--project-color:${color(id)}"><span class="workspace-project-mark" aria-hidden="true">${esc(initials(name))}</span><span class="workspace-project-name">${esc(name)}</span><span class="workspace-project-close" ${closing?`data-workspace-cancel="${esc(id)}" aria-label="Отменить закрытие ${esc(name)}"`:`data-workspace-close="${esc(id)}" aria-label="Закрыть ${esc(name)}"`} role="button">${closing?"↶":"×"}</span></button>`;}).join("");
    const selected=workspace?.selectedProjectId?project(workspace.selectedProjectId):null;
    const selectedName=selected?(selected.displayName||selected.name||selected.projectId):"";
    titleLabel.textContent=selectedName?`Выбран: ${selectedName}`:"Проект не выбран";
    titleLabel.title=selectedName?`Текущий проект: ${selectedName}`:"Текущий проект не выбран";
    titleLabel.hidden=Boolean(selectedName);
    document.getElementById("workspaceProjectsButton").setAttribute("aria-pressed",String(workspace?.visibleSurface?.kind==="projects"));
    document.getElementById("workspaceControlCenterButton").removeAttribute("aria-pressed");document.getElementById("workspaceControlCenterButton").setAttribute("aria-haspopup","dialog");
    localize();
  }
  function renderProjects(){
    const open=new Set(workspace?.openProjectIds||[]),unavailable=new Map((workspace?.unavailableEntries||[]).map(item=>[item.projectId,item]));
    projectsList.innerHTML=catalog.length?catalog.map(entry=>{const id=String(entry.projectId),isOpen=open.has(id),closing=workspace?.slots[id]?.state==="closing",missing=unavailable.get(id),name=entry.displayName||entry.name||id;return `<article class="workspace-project-card" data-open="${isOpen}" data-selected="${workspace?.selectedProjectId===id}"><header><span class="workspace-project-mark" style="--project-color:${color(id)}">${esc(initials(name))}</span><h2 title="${esc(name)}">${esc(name)}</h2></header><p>${esc(entry.sourceRoot||"Расположение скрыто")}</p><span class="workspace-card-status${missing?" error":""}">${missing?`Недоступен: ${esc(missing.reason)}`:isOpen?statusText(workspace.slots[id]):"В каталоге"}</span><div class="workspace-card-actions"><button type="button" data-project-open="${esc(id)}">${isOpen?"Перейти":"Открыть"}</button>${isOpen?closing?`<button type="button" data-project-cancel="${esc(id)}">Отменить закрытие</button>`:`<button type="button" data-project-close="${esc(id)}">Закрыть вкладку</button>`:""}${missing?`<button type="button" data-project-relocate="${esc(id)}">Выбрать новое расположение</button><button type="button" data-project-remove="${esc(id)}">Убрать из списка</button>`:""}</div></article>`;}).join(""):'<article class="workspace-project-card"><h2>Проектов пока нет</h2><p>Откройте папку проекта, чтобы добавить её в рабочее пространство.</p></article>';
    localize();
  }
  function renderCapacity(snapshot){capacity.textContent=`Ёмкость ${Number(snapshot?.used)||0}/${Number(snapshot?.effectiveCapacity)||0} · свободно ${Number(snapshot?.available)||0}`;bind(capacity,'capacity',{args:{used:Number(snapshot?.used)||0,total:Number(snapshot?.effectiveCapacity)||0,available:Number(snapshot?.available)||0}});}
  async function refresh({center=false}={}){
    const [nextWorkspace,nextCatalog,nextCapacity]=await Promise.all([api.snapshot(),api.catalog(),api.capacity()]);workspace=nextWorkspace;catalog=nextCatalog;renderBar();renderProjects();renderCapacity(nextCapacity);showSurface(workspace.visibleSurface?.kind||"projects");
    scope.innerHTML='<option value="all">Все проекты</option>'+catalog.map(item=>`<option value="${esc(item.projectId)}">${esc(item.displayName||item.name||item.projectId)}</option>`).join("");
    localize();if(center)await window.desktopAPI.tasks.openCenter({mode:"global-control-center"});
  }
  function saveCurrentUiSession(){
    const binding=api.binding(),session=bridge.captureUiSession?.();
    if(!binding?.projectId||!session||workspace?.slots?.[binding.projectId]?.state!=="open")return Promise.resolve();
    const request={projectId:binding.projectId,contextEpoch:binding.contextEpoch,session};
    const operation=uiSessionSaveQueue.then(async()=>{
      const key=sessionKey(request),expectedRevision=uiSessionRevisions.has(key)?uiSessionRevisions.get(key):selectedSnapshot?.projectId===request.projectId&&selectedSnapshot?.contextEpoch===request.contextEpoch?uiSessionRevision:null;
      const saved=await api.saveUiSession({...request,expectedRevision});
      uiSessionRevisions.set(key,saved.revision);
      if(api.binding()?.projectId===request.projectId&&api.binding()?.contextEpoch===request.contextEpoch)uiSessionRevision=saved.revision;
      return saved;
    });
    uiSessionSaveQueue=operation.catch(()=>{});
    return operation;
  }
  window.saveCurrentWorkspaceUiSession=saveCurrentUiSession;
  function selectProject(projectId,{retry=true,coalesce=true}={}){
    const normalizedProjectId=String(projectId);
    if(coalesce&&projectSelectionInFlight?.projectId===normalizedProjectId)return projectSelectionInFlight.promise;
    const operation=selectProjectOnce(normalizedProjectId,{retry});
    if(coalesce){projectSelectionInFlight={projectId:normalizedProjectId,promise:operation};void operation.then(()=>{if(projectSelectionInFlight?.promise===operation)projectSelectionInFlight=null;},()=>{if(projectSelectionInFlight?.promise===operation)projectSelectionInFlight=null;});}
    return operation;
  }
  async function selectProjectOnce(projectId,{retry=true}={}){
    const token=++transitionToken;setTransition(true);
    bridge.beginProjectSelection?.({projectId,token});
    try{
      if(projectId===selectedSnapshot?.projectId&&projectId===workspace?.selectedProjectId&&selectedProjectReady){
        if(workspace.visibleSurface.kind!=="project"){
          const shown=await api.showSurface({kind:"project",commandId:commandId("surface"),expectedRevision:workspace.revision});
          workspace=shown.workspace||await api.snapshot();showSurface("project");renderBar();
        }
        await bridge.applyRequestedWorkspaceView?.(projectId);
        return;
      }
      if(selectedProjectReady){
        const saved=await bridge.saveBeforeLeavingProject?.();
        if(saved&&saved.saved!==true)throw ownedError('error.currentDraftSave','Не удалось сохранить черновик текущего проекта.');
        if(token!==transitionToken)return;
        // Capture the old project's UI synchronously; its addressed write does
        // not hold navigation or become a write to the newly selected project.
        void saveCurrentUiSession().catch(error=>{if(!["CLOSING_IN_PROGRESS","PROJECT_NOT_OPEN","STALE_PROJECT_CONTEXT"].includes(error?.code))showError("saveTabs","Положение вкладок не сохранено",error);});
      }
      selectedProjectReady=false;
      const result=await api.select({projectId,expectedRevision:workspace?.revision,commandId:commandId("select")});
      if(token!==transitionToken)return;
      const snapshot=result.selectedProjectSnapshot;
      if(!snapshot||snapshot.projectId!==String(projectId))throw new Error("Main process returned another project snapshot.");
      workspace=result.workspace;showSurface("project");renderBar();renderProjects();
      const applied=await bridge.applySelectedProjectSnapshot(snapshot);
      if(token!==transitionToken||applied?.superseded)return;
      selectedSnapshot=snapshot;selectedProjectReady=applied?.ready===true;uiSessionRevision=snapshot.slices?.uiSession?.revision??null;uiSessionRevisions.set(sessionKey(snapshot),uiSessionRevision);
    }catch(error){
      if(token!==transitionToken)return;
      if(retry&&error?.code==="STALE_REVISION"){await refresh();return selectProject(projectId,{retry:false,coalesce:false});}
      showError("switchProject","Не удалось переключить проект",error);
      await refresh().catch(()=>{});
    }finally{bridge.endProjectSelection?.({projectId,token});if(token===transitionToken)setTransition(false);}
  }
  async function setSurface(kind){
    if(kind==="control-center"){try{await window.desktopAPI.tasks.openCenter({mode:"global-control-center"});}catch(error){showError("openCenter","Не удалось открыть Центр",error);}return;}
    try{await saveCurrentUiSession();const result=await api.showSurface({kind,commandId:commandId("surface"),expectedRevision:workspace?.revision});workspace=result.workspace||await api.snapshot();showSurface(kind);renderBar();}
    catch(error){showError("openSection","Не удалось открыть раздел",error);await refresh().catch(()=>{});}
  }
  async function closeProject(projectId){
    try{
      if(selectedSnapshot?.projectId===projectId&&selectedProjectReady){
        const saved=await bridge.saveBeforeLeavingProject?.();
        if(saved&&saved.saved!==true)throw ownedError('error.draftSave','Не удалось сохранить черновик проекта.');
      }
      const result=await api.close({projectId,commandId:commandId("close"),expectedRevision:workspace?.revision});
      workspace=result.workspace||await api.snapshot();
      if(result.closed&&selectedSnapshot?.projectId===projectId){selectedSnapshot=null;selectedProjectReady=false;uiSessionRevision=null;}
      if(!result.closed){
        const reasons=(result.blockers||[]).map(item=>item.reason||item.adapterId).join(", ");
        const detail=reasons||"ожидается безопасная остановка";
        const args=()=>({detail:reasons||tr("waitingForSafeStop","ожидается безопасная остановка")});
        bridge.toast?.(`Проект остаётся открытым: ${detail}`,"warning",{key:"workspace.projectRemainsOpen",args});
      }
      await refresh();
      if(result.closed&&workspace.visibleSurface?.kind==="project"&&workspace.selectedProjectId&&workspace.selectedProjectId!==selectedSnapshot?.projectId)await selectProject(workspace.selectedProjectId);
    }catch(error){showError("closeProject","Не удалось закрыть проект",error);await refresh().catch(()=>{});}
  }
  async function cancelProjectClose(projectId){
    const closeId=workspace?.slots?.[projectId]?.closeId;
    if(!closeId)return;
    try{await api.cancelClose({projectId,closeId,commandId:commandId("cancel-close")});await refresh();}
    catch(error){showError("cancelClose","Не удалось отменить закрытие",error);await refresh().catch(()=>{});}
  }
  async function refreshCenter(){
    if(!centerSession)centerSession=await api.globalCenter.open(scope.value||"all");
    if(centerSession.scope!==scope.value)centerSession=await api.globalCenter.setScope(centerSession.centerSessionId,scope.value);
    const overview=await api.globalCenter.overview(centerSession.centerSessionId);centerSession={...centerSession,revision:overview.sessionRevision,scope:overview.scope};
    const cards=Object.values(overview.projects||{});centerOverview.innerHTML=`<article class="workspace-center-card"><header><h2>Общая ёмкость</h2></header><div class="workspace-center-metrics"><span><b>${overview.capacity.used}/${overview.capacity.effectiveCapacity}</b>занято</span><span><b>${overview.capacity.available}</b>свободно</span></div></article>`+cards.map(item=>{const projectId=item.project.projectId,name=item.project?.displayName||item.project?.name||projectId,owners=item.breakdown||[];return `<article class="workspace-center-card" data-center-project="${esc(projectId)}"><header><span class="workspace-project-mark" style="--project-color:${color(projectId)}">${esc(initials(name))}</span><h2>${esc(name)}</h2><button type="button" data-center-open-project="${esc(projectId)}">Открыть</button></header><p>${item.open?"Открыт":"Закрыт"} · ${esc(statusNames[item.status]||item.status||"Нет работы")}</p><div class="workspace-center-metrics"><span><b>${Number(owners.length)||0}</b>процессов</span><span><b>${esc(statusNames[item.status]||item.status||"Нет работы")}</b>главный статус</span></div><div class="workspace-center-owners">${owners.length?owners.map(owner=>`<div class="workspace-center-owner" data-center-owner="${esc(owner.ownerId)}"><div><strong>${esc(ownerNames[owner.ownerType]||owner.ownerType)}</strong><small>${esc(owner.ownerId)} · ${esc(statusNames[owner.status]||owner.status)}</small></div><div>${["running","queued-capacity","queued-resource","pausing"].includes(owner.status)?`<button type="button" data-center-action="pause" data-project-id="${esc(projectId)}" data-owner-type="${esc(owner.ownerType)}" data-owner-id="${esc(owner.ownerId)}">Пауза</button><button type="button" data-center-action="stop" data-project-id="${esc(projectId)}" data-owner-type="${esc(owner.ownerType)}" data-owner-id="${esc(owner.ownerId)}">Стоп</button>`:""}<button type="button" data-center-open-owner="${esc(owner.ownerId)}" data-project-id="${esc(projectId)}" data-owner-type="${esc(owner.ownerType)}" data-task-id="${esc(owner.taskId||"")}" data-thread-id="${esc(owner.threadId||"")}">Перейти</button></div></div>`).join(""):'<p class="workspace-center-empty">Активных процессов нет</p>'}</div></article>`;}).join("")+((overview.degraded||[]).length?`<article class="workspace-center-card"><h2>Частично недоступно</h2><p>${esc(overview.degraded.map(item=>ownerNames[item.ownerType]||item.ownerType).join(", "))}</p></article>`:"");
  }
  async function commandCenterOwner(button){
    const target={projectId:button.dataset.projectId,ownerType:button.dataset.ownerType,ownerId:button.dataset.ownerId},detail=await api.globalCenter.detail(centerSession.centerSessionId,target);
    const action=button.dataset.centerAction;if(!detail.allowedActions?.includes(action))throw new Error("Действие уже недоступно: состояние процесса изменилось.");
    const result=await api.globalCenter.command(centerSession.centerSessionId,{...target,action,commandId:commandId(`center-${action}`),expectedSessionRevision:centerSession.revision,expectedRevision:detail.revision});
    centerSession={...centerSession,revision:result.sessionRevision};await refreshCenter();
  }
  async function openCenterOwner(button){
    await selectProject(button.dataset.projectId);
    if(button.dataset.ownerType==="ordinary-chat"&&button.dataset.threadId)await window.desktopAPI.tasks.openThread(button.dataset.threadId);
    else await window.desktopAPI.tasks.openCenter(button.dataset.taskId?{taskId:button.dataset.taskId}:{mode:button.dataset.ownerType});
  }
  slots.addEventListener("click",event=>{const cancel=event.target.closest("[data-workspace-cancel]");if(cancel){event.stopPropagation();void cancelProjectClose(cancel.dataset.workspaceCancel);return;}const close=event.target.closest("[data-workspace-close]");if(close){event.stopPropagation();void closeProject(close.dataset.workspaceClose);return;}const button=event.target.closest("[data-workspace-project]");if(button)void selectProject(button.dataset.workspaceProject);});
  projectsList.addEventListener("click",event=>{const open=event.target.closest("[data-project-open]");if(open)void selectProject(open.dataset.projectOpen);const cancel=event.target.closest("[data-project-cancel]");if(cancel)void cancelProjectClose(cancel.dataset.projectCancel);const close=event.target.closest("[data-project-close]");if(close)void closeProject(close.dataset.projectClose);const relocate=event.target.closest("[data-project-relocate]");if(relocate)void api.relocate({projectId:relocate.dataset.projectRelocate,commandId:commandId("relocate")}).then(result=>{if(!result.canceled)return refresh();}).catch(error=>showError("relocateProject","Не удалось перепривязать проект",error));const remove=event.target.closest("[data-project-remove]");if(remove)void api.removeReference({projectId:remove.dataset.projectRemove,commandId:commandId("remove-reference"),expectedRevision:workspace?.revision}).then(()=>refresh()).catch(error=>showError("removeReference","Не удалось убрать ссылку",error));});
  document.getElementById("workspaceProjectsButton").addEventListener("click",()=>void setSurface("projects"));
  document.getElementById("workspaceControlCenterButton").addEventListener("click",()=>void setSurface("control-center"));
  document.getElementById("workspaceOpenProjectButton").addEventListener("click",()=>document.getElementById("openProject")?.click());
  scope.addEventListener("change",()=>{centerSession=null;void refreshCenter();});
  centerOverview.addEventListener("click",event=>{const action=event.target.closest("[data-center-action]");if(action){void commandCenterOwner(action).catch(error=>showError("changeOperation","Не удалось изменить процесс",error));return;}const owner=event.target.closest("[data-center-open-owner]");if(owner){void openCenterOwner(owner).catch(error=>showError("openOperation","Не удалось перейти к процессу",error));return;}const projectButton=event.target.closest("[data-center-open-project]");if(projectButton)void selectProject(projectButton.dataset.centerOpenProject);});
  api.subscribe(next=>{
    workspace=next;renderBar();renderProjects();showSurface(next.visibleSurface?.kind||"projects");
    // dataset values are strings: "false" is truthy. Compare the actual flag,
    // and use the applied snapshot rather than a possibly refreshed catalog.
    if(next.visibleSurface?.kind==="project"&&next.selectedProjectId&&selectedSnapshot?.projectId!==next.selectedProjectId&&projectSelectionInFlight?.projectId!==next.selectedProjectId&&app.dataset.workspaceTransition!=="true")void selectProject(next.selectedProjectId);
  });
  window.desktopAPI.onProjectEvent?.(event=>{if(selectedSnapshot&&event.projectId===selectedSnapshot.projectId&&event.contextEpoch===selectedSnapshot.contextEpoch)window.dispatchEvent(new CustomEvent("vsc-selected-project-event",{detail:event}));});
  let nativeNavigationSequence=0;
  window.desktopAPI.onWorkspaceNavigation?.(target=>{
    if(!target?.projectId)return;const sequence=++nativeNavigationSequence,navigation=target.centerNavigation;
    const run=async()=>{let result,message;try{await selectProject(target.projectId);if(sequence!==nativeNavigationSequence||api.binding()?.projectId!==target.projectId)throw Error("Переход заменён новым выбором проекта.");if(!navigation)return;result=await bridge.openNativeControlCenterRoute(navigation.destination);}
      catch(error){message=String(error?.message||error);showError("openTool","Не удалось открыть инструмент",message);}
      if(navigation)await api.completeNavigation({key:navigation.key,projectId:target.projectId,area:navigation.destination.area,opened:result?.opened===true,message}).catch(error=>bridge.toast?.(error.message,"error"));
    };void run();
  });
  window.addEventListener("vsc-project-opened",()=>void refresh().catch(()=>{}));
  const restoreInitialWorkspace=()=>void refresh().then(()=>{if(["project","control-center"].includes(workspace?.visibleSurface?.kind)&&workspace.selectedProjectId&&(!selectedProjectReady||selectedSnapshot?.projectId!==workspace.selectedProjectId)&&projectSelectionInFlight?.projectId!==workspace.selectedProjectId)void selectProject(workspace.selectedProjectId);}).catch(error=>showError("restoreWorkspace","Не удалось восстановить рабочее пространство",error));
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",restoreInitialWorkspace,{once:true});else queueMicrotask(restoreInitialWorkspace);
})();
