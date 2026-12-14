(()=>{
  "use strict";
  const api=window.desktopAPI?.projectChecks,tasksApi=window.desktopAPI?.tasks,$=id=>document.getElementById(id);
  if(!api)return;
  const locale=window.CanvasAuxiliaryLocale,prefix="aux.workflowCenter.";
  function bindDraftDefault(field,key){
    let lastDefault=field.defaultValue,edited=false;
    field.addEventListener("input",()=>{edited=true;});
    const update=()=>{
      if(edited||field.value!==lastDefault)return;
      lastDefault=locale.t(prefix+key);
      field.defaultValue=lastDefault;
      field.value=lastDefault;
    };
    update();
    window.CanvasI18n.subscribe(update);
  }
  if(locale){
    bindDraftDefault($("projectCheckTitle"),"checkTitleDefault");
    bindDraftDefault($("projectCheckInstruction"),"checkGoalDefault");
  }
  if(!$("projectCheckResume")){
    const button=document.createElement("button");
    button.id="projectCheckResume";button.type="button";button.textContent="Resume";
    $("projectCheckPause")?.after(button);
    locale?.bind(button,"aux.workflowCenter.resume");
  }
  const esc=value=>String(value??"").replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  const labels={
    draft:"Черновик","preparing-check":"Предпроверка материалов","reviewing-check-brief":"Уточнение задания",
    "mapping-scope":"Построение охвата","analyzing-parts":"Смысловое разделение","reviewing-scope":"Review охвата",
    "preparing-plan":"Подготовка плана","reviewing-plan":"Review плана","waiting-permission":"Ожидает разрешения",
    auditing:"Проверка","reviewing-audit":"Review находок","grouping-fixes":"Группировка находок",
    "reviewing-findings":"Согласование находок","deep-fix-analysis":"Анализ исправлений",
    "reviewing-fix-plan":"Review плана исправлений","preparing-fix-specifications":"Подготовка спецификаций",
    "preparing-campaign":"Подготовка campaign",fixing:"Исправление","integration-verify":"Интеграционная проверка",
    reauditing:"Финальная перепроверка",complete:"Завершено",attention:"Требует внимания",
    paused:"Пауза",stopped:"Остановлено","recovery-required":"Требуется восстановление"
  };
  const modeLabel=value=>value==="quick"?"Быстрая":value==="semantic"?"По смысловым частям":"Пошаговая";
  function systemCaption(part,fallback,args={}){
    const key=prefix+part;
    return `<span data-aux-key="${key}" data-aux-args="${esc(JSON.stringify(args))}">${esc(locale?.t(key,args)??fallback)}</span>`;
  }
  function paintSystem(id,html){
    const node=$(id);
    node.innerHTML=html;
    locale?.bindMarked(node);
  }
  const phaseCaption=value=>Object.hasOwn(labels,value)?systemCaption("checkPhase."+value,labels[value]):esc(value);
  const checkMode=value=>value==="quick"?"quick":value==="semantic"?"semantic":"structured";
  const findingSeverity={critical:"Критическая",high:"Высокая",medium:"Средняя",low:"Низкая",info:"Информация"};
  const findingConfidence={high:"Высокая",medium:"Средняя",low:"Низкая"};
  const findingStates={active:"Активная","false-positive":"Ложная",deferred:"Отложена",excluded:"Исключена","fixed-needs-recheck":"Исправлена, нужна перепроверка",verified:"Подтверждена"};
  function enumCaption(group,values,value){
    return Object.hasOwn(values,value)?systemCaption(group+"."+value,values[value]):esc(value);
  }
  const mapCoverage={symbol:"Символ",included:"В охвате",excluded:"Исключён",unsupported:"Не поддерживается",unreadable:"Не удалось прочитать",truncated:"Прочитан частично"};
  let overview={sessions:[],checkers:[]},selected=null,focusedFindingId=null,pendingScope={scopeKind:"whole-project",capsuleIds:[],groupIds:[]},loading=false;
  const operationAlert=document.createElement("div");
  operationAlert.className="error-banner";
  operationAlert.setAttribute("role","alert");
  operationAlert.hidden=true;
  $("projectCheckFindings").before(operationAlert);
  let unbindOperationAlert=()=>{};
  let operationErrorField=null;
  function showOperationError(error){
    unbindOperationAlert();
    operationErrorField=null;
    operationAlert.hidden=!error;
    if(!error){operationAlert.textContent="";operationAlert.removeAttribute("title");return;}
    const diagnostic=String(error.message||error);
    const detail=diagnostic.replace(/^Error invoking remote method '[^']+': [\w.]+:\s*/u,"");
    const review=window.ProjectCheckReviewError.parse(error);
    operationAlert.title=diagnostic;
    operationAlert.textContent=review?.text||detail;
    const invalidKey=Object.hasOwn(jsonFieldLabels,error.field)?jsonFieldLabels[error.field]:null;
    if(invalidKey)operationErrorField=error.field;
    const key=invalidKey?prefix+"jsonArrayExpected":review?.key||prefix+"checkOperationFailure";
    const args=invalidKey?()=>({field:locale.t(prefix+invalidKey)}):{detail};
    unbindOperationAlert=locale?.bind(operationAlert,key,args)||(()=>{});
  }
  const routeKey=()=>`vsc-workspace-route-v2:${selected?.projectId||window.desktopAPI?.workspace?.binding?.()?.projectId||"global"}:project-checks`;
  const persistRoute=()=>{try{if(selected?.sessionId)localStorage.setItem(routeKey(),JSON.stringify({sessionId:selected.sessionId}));}catch(_){}};
  const jsonFieldLabels=Object.freeze({
    projectCheckCommandArgv:"commandArgv",projectCheckServices:"services",projectCheckCleanup:"cleanup"
  });
  for(const id of Object.keys(jsonFieldLabels))$(id).addEventListener("input",event=>{
    if(!event.target.hasAttribute("aria-invalid"))return;
    try {if(!Array.isArray(JSON.parse(event.target.value.trim()||"[]")))return;}catch(_){return;}
    event.target.removeAttribute("aria-invalid");
    if(operationErrorField===id)showOperationError(null);
  });
  function jsonInput(id){
    const field=$(id),source=field.value.trim();
    if(!source)return [];
    let diagnostic;
    try {
      const value=JSON.parse(source);
      if(Array.isArray(value))return value;
      diagnostic=`${id} должен содержать JSON-массив.`;
    }catch(error){diagnostic=error.message;}
    field.setAttribute("aria-invalid","true");
    field.focus();
    throw Object.assign(new Error(diagnostic),{field:id});
  }
  const command=(type,extra={})=>api.command({type,sessionId:selected.sessionId,expectedRevision:selected.revision,commandId:crypto.randomUUID(),...extra});
  function renderList(){
    $("projectCheckCount").textContent=String(overview.sessions.length);
    $("projectCheckList").innerHTML=overview.sessions.length?overview.sessions.map(item=>`<article class="ordinary-chat-card${selected?.sessionId===item.sessionId?" active":""}"><button type="button" class="ordinary-chat-select" data-project-check-session="${esc(item.sessionId)}"><strong>${esc(item.title)}</strong><small>${systemCaption("checkMode."+checkMode(item.mode),modeLabel(item.mode))} · ${phaseCaption(item.phase)}</small></button></article>`).join(""):'<div class="empty-list" data-aux-key="aux.workflowCenter.noCheckSessions">Сессий проверки пока нет</div>';
  }
  function renderAnalysisGroup(group){
    const analysis=group.analysis||{};
    const decision=(selected.decisions||[]).find(item=>item.groupId===group.groupId);
    const options=(analysis.options||[]).map(option=>{
      const risks=option.risks?.length
        ? systemCaption("optionRisks"," (риски: "+option.risks.join("; ")+")",{risks:option.risks.join("; ")})
        : "";
      return `<label class="check-analysis-option"><input type="radio" name="decision-${esc(group.groupId)}" value="${esc(option.optionId)}" ${option.recommended?"checked":""}>
        <span>${esc(option.title)} — ${esc(option.description)}${risks}</span></label>`;
    }).join("");
    const commonRisks=analysis.risks?.length
      ? `<p>${systemCaption("analysisRisks","Общие риски: "+analysis.risks.join("; "),{risks:analysis.risks.join("; ")})}</p>`
      : "";
    const questions=(selected.fixAnalysis?.questions||[]).filter(item=>item.groupId===group.groupId)
      .map(item=>`<p><strong data-aux-key="aux.workflowCenter.question">Вопрос:</strong> ${esc(item.text)} <small>${esc(item.rationale)}</small></p>`).join("");
    return `<article data-analysis-group="${esc(group.groupId)}">
      <strong>${esc(group.key)}</strong><p>${esc(analysis.summary||"")}</p><small>${esc(analysis.rootCause||"")}</small>
      ${options}${commonRisks}${questions}
      <textarea data-decision-text="${esc(group.groupId)}" placeholder="Зафиксируйте решение и ответы" data-aux-placeholder="aux.workflowCenter.decisionNotes" aria-label="Зафиксируйте решение и ответы" data-aux-aria="aux.workflowCenter.decisionNotes">${esc(decision?.text||"")}</textarea>
      <button data-record-decision="${esc(group.groupId)}" data-aux-key="aux.workflowCenter.saveDecision">Сохранить DecisionRecord</button>
    </article>`;
  }
  function renderPlan(){
    const panel=$("projectCheckPlanPanel");if(!selected){panel.innerHTML="";return;}
    if(selected.phase==="attention"&&selected.result?.reason==="canvas-scope-changed"){
      const delta=selected.canvasScopeDelta||{},items=[
        ["addedCapsules","Добавленные капсулы",delta.addedCapsuleIds],
        ["removedCapsules","Удалённые капсулы",delta.removedCapsuleIds],
        ["changedCapsules","Изменённые капсулы",delta.changedCapsuleIds],
        ["addedGroups","Добавленные группы",delta.addedGroupIds],
        ["removedGroups","Удалённые группы",delta.removedGroupIds],
        ["changedGroups","Изменённые группы",delta.changedGroupIds]
      ].filter(([, ,values])=>values?.length);
      panel.innerHTML=`<h3>${systemCaption("scopeDeltaTitle","Выбор на карте изменился")}</h3>
        <p>${systemCaption("scopeDeltaHelp","Проверка прежнего выбора не запускалась.")}</p>
        ${items.map(([key,label,values])=>`<div><strong>${systemCaption(key,label)}</strong>: ${esc(values.join(", "))}</div>`).join("")}
        <button class="primary" data-project-action="accept-canvas-scope-delta">${systemCaption("acceptScopeDelta","Принять текущий выбор и продолжить")}</button>`;
    }else if(selected.phase==="reviewing-scope"){
      const paths=selected.scope.kind==="selection"?selected.implementationMap?.proposedPaths||[]:(selected.inventory?.entries||[]).filter(item=>item.kind==="file"&&item.coverage==="included").map(item=>item.path);
      panel.innerHTML=`<h3 data-aux-key="aux.workflowCenter.reviewCoverage">Проверьте охват</h3>
        <p>${systemCaption("reviewScopeCounts",`Файлов: ${paths.length}. Неподдерживаемые и нечитаемые области остаются видимыми пробелами.`,{count:paths.length})}</p>
        <div class="project-check-path-review">${paths.map(path=>`<label><input type="checkbox" data-scope-path="${esc(path)}" checked> ${esc(path)}</label>`).join("")}</div>
        <button class="primary" data-project-action="review-scope" data-aux-key="aux.workflowCenter.confirmCoverage">Подтвердить охват</button>`;
    }else if(selected.phase==="reviewing-plan"){
      panel.innerHTML=`<h3 data-aux-key="aux.workflowCenter.atomicCriteria">Атомарные критерии</h3><div class="project-check-criteria">${(selected.criteriaPlan?.criteria||[]).map(item=>`<article><strong>${esc(item.title||item.criterionId)}</strong><small>${esc(item.checkerId)} · ${esc(item.method)} · ${esc(item.state)}${item.blockedReason?` · ${esc(item.blockedReason)}`:""} · ${esc(item.passCondition)}</small>${item.specification?`<pre>${esc(JSON.stringify(item.specification,null,2))}</pre>`:""}</article>`).join("")}</div><button class="primary" data-project-action="review-plan" data-aux-key="aux.workflowCenter.confirmPlan">Подтвердить план</button>`;
    }else if(selected.phase==="waiting-permission"){
      const quick=Boolean(selected.pendingQuickMutations),methods=selected.dynamicPlan?.methods||[];
      const methodNames=methods.map(item=>item.method).join(", ");
      const hint=quick
        ? systemCaption("quickChangesReview","Предложенные локальные правки будут записаны через QuickPassJournal.")
        : systemCaption("executionMethods","Исполняемые методы: "+methodNames,{methods:methodNames});
      panel.innerHTML=`<h3 data-aux-key="aux.workflowCenter.separatePermission">Требуется отдельное разрешение</h3>
        <p>${hint}</p>${quick?"":`<pre>${esc(JSON.stringify(methods,null,2))}</pre>`}
        <button class="primary" data-project-action="${quick?"grant-quick":"grant-dynamic"}">${systemCaption("grantShownPlan","Разрешить показанный план")}</button>`;
    }else if(selected.phase==="reviewing-audit"){
      panel.innerHTML='<h3 data-aux-key="aux.workflowCenter.findingsReady">Находки готовы к анализу</h3><p data-aux-key="aux.workflowCenter.writeGuard">Код остаётся read-only до review общего плана, campaign grant и baseline.</p><button class="primary" data-project-action="begin-analysis" data-aux-key="aux.workflowCenter.beginFixAnalysis">Начать анализ исправлений</button>';
    }else if(selected.phase==="deep-fix-analysis"){
      panel.innerHTML='<h3 data-aux-key="aux.workflowCenter.deepAnalysisDecisions">Глубокий анализ и решения</h3>'
        +(selected.fixAnalysis?.groups||[]).map(renderAnalysisGroup).join("")
        +'<button class="primary" data-project-action="finish-analysis" data-aux-key="aux.workflowCenter.createGlobalPlan">Сформировать глобальный план</button>';
    }else if(selected.phase==="reviewing-fix-plan"){
      const steps=(selected.implementationPlan?.steps||[]).map((step,index)=>`<article data-fix-step="${esc(step.stepId)}">
        <div class="check-fix-step-controls">
          <label><input type="checkbox" data-step-include checked> ${systemCaption("fixPlanInclude","Включить")}</label>
          <label>${systemCaption("fixPlanOrder","Порядок")} <input type="number" data-step-order min="1" value="${index+1}"></label>
        </div>
        <label>${systemCaption("fixPlanTitle","Название")} <input data-step-title value="${esc(step.title)}"></label>
        <label>${systemCaption("fixPlanWritePaths","Пути записи")}<textarea data-step-write-set>${esc((step.writeSet||[]).join("\n"))}</textarea></label>
        <small>${systemCaption("fixPlanStepStatus",`Шагов проверки: ${step.checks.length} · откат ${step.rollbackUnit}`,{count:step.checks.length,rollback:step.rollbackUnit})}</small>
      </article>`).join("");
      panel.innerHTML=`<h3>${systemCaption("reviewFixPlan","Проверьте план исправлений")}</h3>
        <p>${systemCaption("reviewFixPlanHelp","До выдачи разрешения измените порядок, исключите шаг или проверьте существующие и новые относительные пути записи.")}</p>
        ${steps}<div class="project-check-actions check-fix-plan-actions">
          <button data-project-action="return-fix-analysis">${systemCaption("backToFixAnalysis","Вернуться к анализу исправлений")}</button>
          <button class="primary" data-project-action="review-edited-fix-plan">${systemCaption("confirmEditedFixPlan","Подтвердить изменённый план")}</button>
        </div>`;
    }else if(selected.phase==="preparing-campaign"){
      panel.innerHTML='<h3 data-aux-key="aux.workflowCenter.beforeFirstWrite">Перед первой записью</h3><p data-aux-key="aux.workflowCenter.beforeWriteHelp">Будут созданы campaign grant и проверенный baseline всего project root.</p><button class="primary" data-project-action="start-campaign" data-aux-key="aux.workflowCenter.startFixCampaign">Создать baseline и начать</button>';
    }else if(selected.phase==="fixing"){
      panel.innerHTML='<h3 data-aux-key="aux.workflowCenter.smallSteps">Мини-шаги</h3>'+((selected.implementationPlan?.steps||[]).map(step=>`<article><strong>${esc(step.title)}</strong><small>${esc(step.state)}</small>${step.state==="planned"||step.state==="revise"?`<button data-run-step="${esc(step.stepId)}">${systemCaption("executeFixStep","Выполнить шаг")}</button>`:""}</article>`).join(""));
    }else if(selected.phase==="integration-verify"){
      panel.innerHTML='<h3 data-aux-key="aux.workflowCenter.integrationChecksDone">Интеграционная проверка завершена</h3><button class="primary" data-project-action="final-recheck" data-aux-key="aux.workflowCenter.recheckAll">Перепроверить весь выбранный набор</button>';
    }else if(selected.phase==="paused"&&selected.result?.reason==="campaign-concurrent-edit"){
      const conflicts=selected.result.conflicts||[];
      panel.innerHTML=`<h3 data-aux-key="aux.workflowCenter.externalChange">Обнаружено внешнее изменение</h3><p data-aux-key="aux.workflowCenter.externalEditHelp">Чужая версия файла сохранена: проверка ничего поверх неё не записала. Верните файл к ожидаемой версии и нажмите «Продолжить» либо отмените проверку с предварительным просмотром восстановления.</p>${conflicts.map(item=>`<article><strong>${item.path?esc(item.path):systemCaption("unknownPath","неизвестный путь")}</strong><small>${systemCaption("fixConflictStep",`${item.code} · шаг ${item.stepId}`,{code:item.code,step:item.stepId})}</small></article>`).join("")}`;
    }else if(selected.phase==="attention"&&selected.quickSeries?.stopReason==="scope-delta-required"){
      panel.innerHTML=`<h3>${systemCaption("quickScopeDeltaTitle","Изменение охвата быстрой проверки")}</h3>
        <p>${systemCaption("quickScopeDeltaHelp","Проход запросил дополнительные пути. Проверьте их перед выдачей нового разрешения.")}</p>
        <div class="project-check-path-review">${(selected.quickScopeDelta?.requestedPaths||[]).map(value=>`<label><input type="checkbox" data-quick-delta-path="${esc(value)}" checked> ${esc(value)}</label>`).join("")}</div>
        <button class="primary" data-project-action="approve-scope-delta">${systemCaption("approveQuickScopeDelta","Подтвердить изменение охвата")}</button>`;
    }else if(selected.phase==="attention"&&selected.quickSeries?.stopReason==="needs-decision"){
      panel.innerHTML='<h3 data-aux-key="aux.workflowCenter.decisionRequired">Требуется решение</h3><p data-aux-key="aux.workflowCenter.quickPassStoppedHelp">Оставшиеся быстрые проходы остановлены. Контекст и тот же ChatCheckConversation будут сохранены.</p><button class="primary" data-project-action="transition-structured" data-aux-key="aux.workflowCenter.continueStructured">Продолжить как структурированное исправление</button>';
    }else if(["complete","attention"].includes(selected.phase)&&selected.report){
      const report=selected.report;
      const disclaimer=window.ProjectUILabels.hasDefaultCheckDisclaimer(report)
        ? systemCaption("reportDisclaimer",report.disclaimer)
        : esc(report.disclaimer);
      panel.innerHTML='<h3 data-aux-key="aux.workflowCenter.finalReport">Итоговый отчёт</h3><p>'+disclaimer+'</p><button data-project-action="pin-report" data-aux-key="aux.workflowCenter.pinEvidence">Закрепить evidence</button>';
    }else panel.innerHTML="";
    const recovery=[];
    if(selected.quickPassJournal?.state==="committed"&&selected.quickPassJournal?.rollback?.state!=="rolled-back")recovery.push('<button data-project-action="rollback-quick" data-aux-key="aux.workflowCenter.rollbackQuickCheck">Rollback quick pass</button>');
    if(selected.baseline?.state==="verified")recovery.push('<button data-project-action="restore-baseline" data-aux-key="aux.workflowCenter.restoreBaseline">Restore baseline…</button>');
    if(selected.report)recovery.push('<button data-project-action="export-report" data-aux-key="aux.workflowCenter.exportCheckReport">Export JSON report</button>','<button data-project-action="delete-evidence-now" data-aux-key="aux.workflowCenter.removeRawEvidence">Удалить raw evidence сейчас</button>');
    recovery.push('<button data-project-action="cancel-session" data-aux-key="aux.workflowCenter.cancelEntireCheck">Cancel entire check…</button>');
    panel.insertAdjacentHTML("beforeend",`<div class="project-check-recovery-actions">${recovery.join("")}</div>`);
  }
  function renderMap(){
    const projection=selected?.auditMap,nodes=projection?.nodes||[],markers=projection?.markers||[],markerByNode=new Map(markers.filter(item=>item.nodeId).map(item=>[item.nodeId,item]));
    const empty=$("projectCheckMapEmpty");
    empty.hidden=nodes.length>0;
    if(!nodes.length){
      const recordedCoverage=selected?.inventory?.coverage;
      const heading=empty.querySelector("h2"),hint=empty.querySelector("p");
      heading.innerHTML=recordedCoverage?systemCaption("checkMapMissing","Для этой проверки карта не создана"):systemCaption("noCoverage","Охват ещё не построен");
      hint.innerHTML=recordedCoverage?systemCaption("checkCoverageInRail","Сводка охвата и находки доступны справа."):systemCaption("beforeCheck","До запуска проект остаётся нетронутым.");
      locale?.bindMarked(empty);
    }
    const map=$("projectCheckMapNodes");
    map.innerHTML=nodes.map((item,index)=>{
      const marker=markerByNode.get(item.id),isSymbol=item.kind==="symbol";
      const label=isSymbol?item.qualifiedName||item.name:item.path.split("/").pop();
      const status=marker?enumCaption("findingSeverity",findingSeverity,marker.severity):
        enumCaption("mapCoverage",mapCoverage,isSymbol?"symbol":item.coverage);
      return `<button type="button" class="project-check-map-node${marker?" finding":""}${marker?.findingId===focusedFindingId?" focused":""}" style="--map-index:${index}" data-map-id="${esc(item.id)}" data-map-path="${esc(item.path)}" ${marker?`data-finding-id="${esc(marker.findingId)}"`:""}><strong>${esc(label)}</strong><small>${esc(item.path)}${item.startLine?`:${esc(item.startLine)}`:""}</small><span>${status}</span></button>`;
    }).join("");
    locale?.bindMarked(map);
    $("projectCheckMapLinks").innerHTML=(projection?.connections||[]).slice(0,500).map(()=>'<line x1="0" y1="0" x2="0" y2="0"></line>').join("");
  }
  function evidenceState(finding,evidence,anchor){
    const inventoryFile=(selected?.inventory?.entries||[]).find(item=>item.path===anchor?.path),generationCurrent=Number(evidence?.observedGeneration)===Number(selected?.generation),fingerprintCurrent=!evidence?.projectFingerprint||evidence.projectFingerprint===selected?.inventory?.fingerprint,hashCurrent=!anchor?.fileHash||inventoryFile?.hash===anchor.fileHash,evidenceHashCurrent=!evidence?.fileHash||inventoryFile?.hash===evidence.fileHash;
    return {current:Boolean(evidence&&evidence.available!==false&&generationCurrent&&fingerprintCurrent&&hashCurrent&&evidenceHashCurrent&&anchor?.state!=="stale"),inventoryFile};
  }
  function renderEvidence(){
    const host=$("projectCheckEvidence"),finding=(selected?.findings||[]).find(item=>item.findingId===focusedFindingId);if(!finding){host.hidden=true;host.innerHTML="";return;}
    const proofs=(finding.evidenceIds||[]).map(id=>(selected.evidence||[]).find(item=>item.evidenceId===id)).filter(Boolean);
    const anchor=(finding.anchors||[])[0]||null,primary=proofs[0]||null,state=evidenceState(finding,primary,anchor);
    const status=state.current
      ? systemCaption("findingEvidenceCurrent","Актуальное evidence")
      : systemCaption("findingEvidenceStale","Evidence устарело или недоступно");
    const evidenceId=primary?.evidenceId;
    const observed=primary?.observedGeneration??"—",current=selected.generation??"—";
    const file=anchor?.path||primary?.path;
    let body;
    if(primary?.available===false){
      const reason=primary.tombstone?.reason||"retention",hash=primary.tombstone?.hash||"—";
      body=systemCaption("evidenceRemoved",`Удалено: ${reason}; hash ${hash}`,{reason,hash});
    }else{
      const content=typeof primary?.preview==="string"?primary.preview:
        primary?.preview?JSON.stringify(primary.preview,null,2):primary?.excerpt||primary?.summary||primary?.claim||undefined;
      body=content===undefined?systemCaption("evidenceBodyMissing","Raw-содержимое не сохранено в проекции."):esc(content);
    }
    host.hidden=false;host.dataset.evidenceState=state.current?"current":"stale";
    host.innerHTML=`<header><div><strong>${status}</strong><small>${esc(finding.claim)}</small></div>
      <button type="button" data-close-evidence aria-label="Закрыть" data-aux-aria="action.close">×</button></header>
      <dl><div><dt>${systemCaption("evidenceId","ID доказательства")}</dt><dd>${evidenceId?esc(evidenceId):systemCaption("evidenceNotFound","не найдено")}</dd></div>
      <div><dt>${systemCaption("evidenceGeneration","Поколение")}</dt><dd>${systemCaption("evidenceCurrentGeneration",`${observed} / текущее ${current}`,{observed,current})}</dd></div>
      <div><dt data-aux-key="aux.workflowCenter.file">Файл</dt><dd>${file?esc(file):systemCaption("evidenceUnmapped","не сопоставлено")}${anchor?.line?`:${esc(anchor.line)}`:""}</dd></div>
      <div><dt>${systemCaption("evidenceFileHash","Хеш файла")}</dt><dd>${esc(anchor?.fileHash||primary?.fileHash||"—")}</dd></div></dl><pre>${body}</pre>`;
    document.querySelectorAll("[data-finding-id]").forEach(node=>node.classList.toggle("focused",node.dataset.findingId===focusedFindingId));
    if(state.current&&anchor?.path){const marker=(selected.auditMap?.markers||[]).find(item=>item.findingId===finding.findingId&&item.anchor.state==="current"),node=marker?.nodeId?document.querySelector(`[data-map-id="${CSS.escape(marker.nodeId)}"]`):document.querySelector(`[data-map-path="${CSS.escape(anchor.path)}"]`);node?.classList.add("focused");node?.scrollIntoView?.({block:"nearest",inline:"nearest"});}
    locale?.bindMarked(host);
  }
  function renderChat(){
    const messages=selected?.quickSeries?.messages||selected?.chatConversation?.messages||[];
    $("projectCheckChatMeta").textContent=selected?.quickSeries?`${selected.quickSeries.completedPasses}/${selected.quickSeries.totalPasses} · ${selected.quickSeries.conversationId}`:(selected?.chatConversation?.conversationId||"coordination");
    $("projectCheckChatMessages").innerHTML=messages.length?messages.map(item=>`<article data-role="${esc(item.role)}"><strong>${item.role==="user"?systemCaption("check","Проверка"):systemCaption("agent","Агент")}</strong><p>${esc(item.text)}</p></article>`).join(""):'<div class="empty-list" data-aux-key="aux.workflowCenter.checkChatEmpty">Сообщения появятся после прохода или при обсуждении находки.</div>';
  }
  function renderSession(){
    const has=Boolean(selected);$("projectCheckSetup").hidden=has;$("projectCheckWorkbench").hidden=!has;
    if(!has){
      $("projectCheckFindings").innerHTML='<div class="empty-list" data-aux-key="aux.workflowCenter.checkSelectOrCreate">Создайте черновик или выберите сессию.</div>';
      paintSystem("projectCheckRailSummary",systemCaption("draftNoRead","Черновик не запускает чтение проекта"));return;
    }
    paintSystem("projectCheckPhase",phaseCaption(selected.phase));
    $("projectCheckSelectedTitle").textContent=selected.title;
    const coverage=selected.inventory?.coverage,quick=selected.quickSeries;
    const parts=[systemCaption("checkFullMode."+checkMode(selected.mode),modeLabel(selected.mode)+" проверка")];
    if(quick)parts.push(systemCaption("checkPassProgress",`проходы ${quick.completedPasses}/${quick.totalPasses}`,{completed:quick.completedPasses||0,total:quick.totalPasses||0}));
    if(coverage)parts.push(systemCaption("coveredCount",`охвачено ${coverage.included||0}`,{count:coverage.included||0}));
    paintSystem("projectCheckSummary",parts.join(" · "));
    $("projectCheckLaunch").hidden=selected.phase!=="draft";$("projectCheckLaunch").disabled=loading;$("projectCheckPause").hidden=!["mapping-scope","auditing","preparing-campaign","fixing","reauditing"].includes(selected.phase);$("projectCheckResume").hidden=selected.phase!=="paused";$("projectCheckStop").hidden=["complete","attention","stopped"].includes(selected.phase);
    const tabs=[["checkSetup","Подготовка"],["scope","Охват"],["plan","План"],["check","Проверка"],["findings","Находки"],["analysis","Анализ"],["fix","Исправление"],["conclusion","Итог"]];
    paintSystem("projectCheckSections",tabs.map(([part,fallback])=>systemCaption(part,fallback)).join(""));
    renderPlan();renderMap();renderChat();renderEvidence();
    const findings=selected.findings||[];
    const gaps=(coverage?.unsupported||0)+(coverage?.unreadable||0)+(coverage?.truncated||0);
    paintSystem("projectCheckRailSummary",coverage?systemCaption("findingsAndGaps",`Находок: ${findings.length} · пробелов: ${gaps}`,{findings:findings.length,gaps}):systemCaption("checkNotStarted","Проверка ещё не запускалась"));
    $("projectCheckFindings").innerHTML=findings.length?findings.map(item=>{
      const anchor=item.anchors?.[0];
      const location=anchor?.path
        ? esc(anchor.line?`${anchor.path}:${anchor.line}`:anchor.path)
        : systemCaption("findingUnmapped","Без привязки к файлу");
      const metadata=[
        enumCaption("findingSeverity",findingSeverity,item.severity),
        enumCaption("findingConfidence",findingConfidence,item.confidence),
        enumCaption("findingState",findingStates,item.state||"active"),
        location
      ].filter(Boolean).join(" · ");
      return `<article class="project-check-finding${item.findingId===focusedFindingId?" focused":""}" data-severity="${esc(item.severity)}" data-finding-id="${esc(item.findingId)}"><button type="button" data-focus-finding="${esc(item.findingId)}"><strong>${esc(item.claim)}</strong><small>${metadata}</small></button><div class="project-check-finding-actions">${["active","false-positive","deferred","excluded"].map(value=>`<button type="button" data-finding-disposition="${value}" ${item.state===value?"disabled":""}>${systemCaption("findingDisposition."+value,value)}</button>`).join("")}</div></article>`;
    }).join(""):'<div class="empty-list" data-aux-key="aux.workflowCenter.noFindings">Находок пока нет. Непроверенные области показываются отдельно и не считаются успехом.</div>';
  }
  function renderCatalog(){
    const host=$("projectCheckCheckerList");
    if(!host||selected)return;
    const previous=host.querySelectorAll('input[name="projectChecker"]');
    const checked=new Set(previous.length
      ? [...previous].filter(input=>input.checked).map(input=>input.value)
      : ["security","performance","reliability"]);
    const i18n=window.CanvasI18n;
    host.innerHTML='<legend data-aux-key="aux.workflowCenter.reviewers">Проверяющие</legend>'+overview.checkers.map(item=>{
      const key=i18n?.getState().applied?window.ProjectUILabels?.checkerKey(item):null;
      const presentation=key?`data-aux-title="${key}.description"`:"";
      const title=key?`<span data-aux-key="${key}.title">${esc(item.title)}</span>`:esc(item.title);
      return `<label title="${esc(item.description)}" ${presentation}><input type="checkbox" name="projectChecker" value="${esc(item.checkerId)}" ${checked.has(item.checkerId)?"checked":""}> ${title} <small>v${esc(item.version)}</small></label>`;
    }).join("");
  }
  const methodReasons={
    "direct-egress-isolation-unavailable":"missingNetworkIsolation",
    "dns-rebinding-proof-unavailable":"missingDnsProtection",
    "visual-capture-unavailable":"missingVisualCapture",
    "method-adapter-unavailable":"missingMethodAdapter"
  };
  const methodTitleBindings=new WeakMap();
  function renderMethodAvailability(){
    for(const input of document.querySelectorAll('input[name="projectCheckMethod"]')){
      const state=overview.methodAvailability?.[input.value]||{available:input.value==="static-read",reason:"method-adapter-unavailable"};
      const label=input.closest("label");
      methodTitleBindings.get(label)?.();
      input.disabled=!state.available;
      if(!input.disabled){
        label.removeAttribute("title");
        delete label.dataset.methodRestriction;
        continue;
      }
      input.checked=false;
      label.dataset.methodRestriction=state.reason||"";
      const part=Object.hasOwn(methodReasons,state.reason)?methodReasons[state.reason]:"methodUnavailable";
      const args=part==="methodUnavailable"?{reason:state.reason||"—"}:{};
      const key=prefix+part;
      label.title=locale?.t(key,args)??`Недоступно: ${state.reason}`;
      methodTitleBindings.set(label,window.CanvasI18n?.bind(label,key,{args,attribute:"title"}));
    }
  }
  function render(){
    renderList();renderCatalog();renderMethodAvailability();renderSession();
    if(locale)for(const id of ["projectCheckList","projectCheckCheckerList","projectCheckPlanPanel","projectCheckChatMessages","projectCheckFindings"]){
      const host=$(id);
      if(host)locale.bindMarked(host);
    }
  }
  async function refresh(){try{overview=await api.overview();if(selected){const summary=overview.sessions.find(item=>item.sessionId===selected.sessionId);selected=summary?await api.session(summary.sessionId):null;}render();}catch(error){showOperationError(error);}}
  function openDraft(navigation={}){
    showOperationError(null);
    selected=null;focusedFindingId=null;
    pendingScope={scopeKind:navigation.scopeKind==="selection"?"selection":"whole-project",capsuleIds:Array.isArray(navigation.capsuleIds)?navigation.capsuleIds:[],groupIds:Array.isArray(navigation.groupIds)?navigation.groupIds:[]};
    const capsules=pendingScope.capsuleIds.length,groups=pendingScope.groupIds.length;
    paintSystem("projectCheckScopeNote",pendingScope.scopeKind==="selection"?systemCaption("checkSelectedScope",`Область: капсулы ${capsules}, группы ${groups}. Канонический состав будет перечитан в main process.`,{capsules,groups}):systemCaption("wholeProjectScope","Область: весь подключённый проект."));
    render();
  }
  async function selectSession(id){showOperationError(null);try{selected=await api.session(id);persistRoute();render();}catch(error){showOperationError(error);}}
  async function act(operation){if(loading)return;showOperationError(null);loading=true;render();try{selected=await operation();persistRoute();await refresh();}catch(error){showOperationError(error);}finally{loading=false;render();}}
  async function interrupt(type){showOperationError(null);try{selected=await command(type);await refresh();}catch(error){showOperationError(error);}}
  $("projectCheckList").onclick=event=>{const button=event.target.closest("[data-project-check-session]");if(button)void selectSession(button.dataset.projectCheckSession);};$("projectCheckNew").onclick=()=>openDraft();
  let unbindPassCaption=()=>{};
  function renderPassCaption(){
    const mode=document.querySelector('input[name="projectCheckMode"]:checked')?.value;
    $("projectCheckPassesLabel").hidden=mode==="structured";
    const part=mode==="semantic"?"semanticPasses":"passCount";
    unbindPassCaption();
    unbindPassCaption=locale?.bind($("projectCheckPassesCaption"),prefix+part)||(()=>{});
  }
  document.querySelectorAll('input[name="projectCheckMode"]').forEach(input=>input.onchange=renderPassCaption);
  renderPassCaption();
  $("projectCheckCreate").onclick=()=>act(()=>api.create({mode:document.querySelector('input[name="projectCheckMode"]:checked')?.value||"structured",title:$("projectCheckTitle").value,instruction:$("projectCheckInstruction").value,goal:$("projectCheckInstruction").value,comments:$("projectCheckComments").value,exclusions:$("projectCheckExclusions").value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean),checkerIds:[...document.querySelectorAll('input[name="projectChecker"]:checked')].map(x=>x.value),allowedMethods:[...document.querySelectorAll('input[name="projectCheckMethod"]:checked')].map(x=>x.value),network:$("projectCheckNetwork").value,visual:$("projectCheckVisual").value,endpoints:$("projectCheckEndpoints").value.split(/\r?\n/).map(x=>x.trim()).filter(Boolean),dynamic:{command:{argv:jsonInput("projectCheckCommandArgv"),cwd:$("projectCheckCommandCwd").value,services:jsonInput("projectCheckServices"),cleanup:jsonInput("projectCheckCleanup")},http:{url:$("projectCheckHttpUrl").value,httpMethod:$("projectCheckHttpMethod").value,services:jsonInput("projectCheckServices"),cleanup:jsonInput("projectCheckCleanup")},visual:{url:$("projectCheckVisualUrl").value,htmlPath:$("projectCheckVisualHtmlPath").value,services:jsonInput("projectCheckServices"),cleanup:jsonInput("projectCheckCleanup")}},totalPasses:Number($("projectCheckPasses").value)||2,...pendingScope}));
  $("projectCheckImportChecker").onclick=()=>$("projectCheckImportFile").click();$("projectCheckImportFile").onchange=async event=>{const file=event.target.files?.[0];if(!file)return;showOperationError(null);loading=true;try{await api.command({type:"import-checker",sessionId:"",commandId:crypto.randomUUID(),name:file.name,extension:file.name.slice(file.name.lastIndexOf(".")),content:await file.text()});await refresh();}catch(error){showOperationError(error);}finally{event.target.value="";loading=false;}};
  $("projectCheckLaunch").onclick=()=>act(()=>command("launch"));$("projectCheckPause").onclick=()=>void interrupt("pause");$("projectCheckResume").onclick=()=>void interrupt("resume");$("projectCheckStop").onclick=()=>void interrupt("stop");
  $("projectCheckPlanPanel").onclick=event=>{const action=event.target.closest("[data-project-action]")?.dataset.projectAction,step=event.target.closest("[data-run-step]")?.dataset.runStep,decisionGroup=event.target.closest("[data-record-decision]")?.dataset.recordDecision;if(step)return void act(()=>command("run-campaign-step",{stepId:step}));if(decisionGroup){const host=event.target.closest("[data-analysis-group]"),optionId=host.querySelector(`input[name="decision-${CSS.escape(decisionGroup)}"]:checked`)?.value||null,text=host.querySelector(`[data-decision-text="${CSS.escape(decisionGroup)}"]`)?.value||"";return void act(()=>command("record-decision",{groupId:decisionGroup,optionId,text,questionIds:(selected.fixAnalysis?.questions||[]).filter(item=>item.groupId===decisionGroup).map(item=>item.questionId)}));}if(action==="accept-canvas-scope-delta")return void act(()=>command("accept-canvas-scope-delta"));if(action==="review-scope")return void act(()=>command("review-scope",{paths:[...document.querySelectorAll("[data-scope-path]:checked")].map(x=>x.dataset.scopePath)}));if(action==="review-plan")return void act(()=>command("review-plan"));if(action==="grant-dynamic")return void act(()=>command("grant",{grantType:"dynamic-execution",capabilities:(selected.dynamicPlan?.methods||[]).map(x=>x.method),endpoints:selected.setup.endpoints,dataClasses:selected.setup.dataClasses}));if(action==="grant-quick")return void act(async()=>{const granted=await command("grant",{grantType:"quick-write",capabilities:["quick-write"],dataClasses:selected.setup.dataClasses});selected=granted;return command("apply-quick-mutations",{grantId:granted.grants.at(-1).grantId});});if(action==="begin-analysis")return void act(()=>command("begin-fix-analysis"));if(action==="finish-analysis")return void act(()=>command("finish-fix-analysis"));if(action==="review-fix-plan")return void act(()=>command("review-fix-plan"));if(action==="start-campaign")return void act(async()=>{const granted=await command("grant",{grantType:"fix-campaign",planHash:selected.fixPlan.hash,capabilities:["fix-campaign"],dataClasses:selected.setup.dataClasses});selected=granted;return command("start-campaign",{grantId:granted.grants.at(-1).grantId});});if(action==="final-recheck")return void act(()=>command("final-recheck"));if(action==="transition-structured")return void act(()=>command("transition-to-structured"));if(action==="pin-report")return void act(()=>command("pin-report",{pinned:true}));};
  $("projectCheckPlanPanel").addEventListener("click",event=>{const action=event.target.closest("[data-project-action]")?.dataset.projectAction;if(!action)return;
    if(action==="accept-canvas-scope-delta")return void act(()=>command("accept-canvas-scope-delta"));
    if(action==="review-edited-fix-plan"){const steps=[...document.querySelectorAll("[data-fix-step]")].filter(host=>host.querySelector("[data-step-include]")?.checked).sort((a,b)=>Number(a.querySelector("[data-step-order]")?.value||0)-Number(b.querySelector("[data-step-order]")?.value||0)).map(host=>{const original=(selected.implementationPlan?.steps||[]).find(item=>item.stepId===host.dataset.fixStep);return {...original,title:host.querySelector("[data-step-title]")?.value||original.title,writeSet:(host.querySelector("[data-step-write-set]")?.value||"").split(/\r?\n/).map(value=>value.trim()).filter(Boolean)};});return void act(()=>command("review-fix-plan",{steps}));}
    if(action==="return-fix-analysis")return void act(()=>command("return-to-fix-analysis"));
    if(action==="approve-scope-delta")return void act(()=>command("approve-quick-scope-delta",{paths:[...document.querySelectorAll("[data-quick-delta-path]:checked")].map(input=>input.dataset.quickDeltaPath)}));
    if(action==="rollback-quick")return void act(()=>command("rollback-quick-pass"));
    if(action==="restore-baseline")return void act(()=>command("restore-baseline",{confirmed:true}));
    if(action==="export-report")return void act(async()=>{const exported=await command("export-report"),blob=new Blob([exported.json],{type:"application/json"}),url=URL.createObjectURL(blob),link=document.createElement("a");link.href=url;link.download=`project-check-${selected.sessionId}.json`;link.click();URL.revokeObjectURL(url);return selected;});
    if(action==="delete-evidence-now")return void act(()=>command("delete-evidence-now"));
    if(action==="cancel-session")return void act(()=>command("cancel-session",{confirmed:true}));
  });
  const focusFinding=id=>{focusedFindingId=id;renderEvidence();$("projectCheckChat").classList.add("expanded");};
  $("projectCheckEvidence").onclick=event=>{if(event.target.closest("[data-close-evidence]")){focusedFindingId=null;renderEvidence();document.querySelectorAll("[data-finding-id]").forEach(node=>node.classList.remove("focused"));}};
  const decisionDialog=$("projectCheckDispositionDialog"),decisionReason=$("projectCheckDispositionReason");
  let pendingDecision=null;
  decisionDialog.addEventListener("close",()=>{
    const decision=pendingDecision,reason=decisionReason.value.trim();
    pendingDecision=null;
    decisionReason.value="";
    if(decisionDialog.returnValue!=="save"||!reason||!decision||selected?.sessionId!==decision.sessionId)return;
    void act(()=>command("set-finding-disposition",{
      expectedRevision:decision.expectedRevision,findingId:decision.findingId,
      disposition:decision.disposition,reason,author:"user"
    }));
  });
  $("projectCheckFindings").onclick=event=>{
    const disposition=event.target.closest("[data-finding-disposition]")?.dataset.findingDisposition;
    const id=event.target.closest("[data-finding-id]")?.dataset.findingId;
    if(disposition&&id&&selected){
      if(decisionDialog.open||loading)return;
      pendingDecision={sessionId:selected.sessionId,expectedRevision:selected.revision,findingId:id,disposition};
      paintSystem("projectCheckDispositionTarget",enumCaption("findingState",findingStates,disposition));
      decisionDialog.returnValue="";
      decisionDialog.showModal();
      return;
    }
    if(id)focusFinding(id);
  };
  $("projectCheckMapNodes").onclick=event=>{const id=event.target.closest("[data-finding-id]")?.dataset.findingId;if(id)focusFinding(id);};
  api.subscribe(()=>void refresh());tasksApi?.subscribeNavigation?.(navigation=>{if(navigation?.mode!=="projectChecks")return;$("projectChecksModeTab").click();if(navigation.createDraft)openDraft(navigation);else if(navigation.sessionId)void selectSession(navigation.sessionId).catch(()=>refresh());});
  window.ProjectChecksCenter={refresh,openDraft};
})();
